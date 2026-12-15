import { systemClock } from '@repracer/channel-port';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildInfoFromEnv, channelApps, ConfigError, createHeartbeat, loadChannelAppsConfig, ProcessHealth, serveHealth, type Env } from '@repracer/service-runtime';
import { ephemeralKeyring, publicPart } from '@repracer/channel-oauth';
import { createChannelConnectService, readOnlyConnections } from './connect.ts';
import { createTenantWorlds } from './tenant-worlds.ts';
import { createAuthenticator, remoteJwks, remoteUserinfo, staticJwks, type Authenticator, type Principal } from '@repracer/identity';
import { createLocalIssuer } from '@repracer/identity/test-issuer';
import { createPool, PgChannelConnectStore, type PgPool } from '@repracer/pricing-store-pg';
import { PgIdentityDirectory } from '@repracer/identity/pg';
import { pgStandJoinMember, pgStandUsers, STAND_EMAILS } from '@repracer/contract-tests/stand';
import { createStandApi, consoleContentSecurityPolicy, createStandServer, type StandIdentity } from './stand-server.ts';
import { createStaticHandler } from './static.ts';
import { loadConsoleConfig, CONSOLE_ROLES, type ConsoleConfig, type ConsoleRole } from './config.ts';
import { startDemoWorld, type RunningDemoWorld } from './demo-world.ts';
import { acquireConsoleReplicaLock } from './single-replica.ts';

/**
 * Р-159 (шаг 37, OQ-221): консоль продавца как РАЗВОРАЧИВАЕМЫЙ процесс. До этого шага в репозитории был только сервер
 * стенда, который запускают руками, и промышленный профиль честно отвечал 503 вместо консоли.
 *
 * Что этот процесс делает: отдаёт собранный интерфейс и то же API, что стенд, держит `/healthz` и метрики на отдельном
 * порту и живёт за обратным прокси, который терминирует TLS [Р-158].
 *
 * Чего он НЕ делает и что названо прямо: тенанта продавца в нём завести нельзя — регистрации и подключения канала из
 * консоли ещё нет (OQ-213). Поэтому сегодня он поднимает ДЕМО-тенанта [Р-151] и пускает в него гостя [Р-160], а
 * продавец входит туда, где у него уже есть членство.
 */

/**
 * Издатель гостевых токенов. Это НЕ поставщик identity [Р-78]: у гостя нет учётной записи, и заводить её у поставщика
 * ради «посмотреть демо» значит просить человека зарегистрироваться, чтобы посмотреть демо без регистрации.
 *
 * Ключ приходит файлом секретов и одинаков у всех реплик; перезапуск сессии не рвёт. Временный ключ в памяти
 * разрешён только явно и означает «экземпляр один».
 *
 * Адрес издателя обязан быть https — этого требует проверка значения у привязки входа (0048). От настоящего поставщика
 * его отличает НЕ схема (он тоже https), а то, что эта строка закреплена в базе функцией `security.guest_issuer()`:
 * гостевое членство с чужим издателем база не создаёт.
 */
export const GUEST_ISSUER = 'https://guest.repracer.invalid';
const GUEST_AUDIENCE = 'repracer-console';
const GUEST_TOKEN_SECONDS = 3600;
/**
 * Сколько гостей демо выдаёт в минуту. Ограничение продукта, а не защита от злоумышленника: маршрут публичный, и без
 * предела он позволяет кому угодно писать строки в платформенные таблицы (находка 5 ревью шага 37). Шестьдесят в
 * минуту — это больше, чем бывает у демо, и меньше, чем нужно, чтобы его залить.
 */
const GUEST_SESSIONS_PER_MINUTE = 60;

function poolsFor(config: ConsoleConfig): Record<ConsoleRole, PgPool> {
  const out = {} as Record<ConsoleRole, PgPool>;
  // У каждой роли свой пул и своё имя в журнале базы: `pg_stat_activity` показывает, кто именно занял соединения
  const sizes: Partial<Record<ConsoleRole, number>> = { app: 8, admin: 4, authenticator: 2 };
  for (const role of CONSOLE_ROLES) out[role] = createPool(config.pgUrls[role], { max: sizes[role] ?? 2, applicationName: `repracer-console-${role}` });
  return out;
}

/**
 * Вход двумя путями сразу: продавец приходит с токеном поставщика, гость — с нашим. Оба проверяются ПОЛНОСТЬЮ (подпись,
 * издатель, получатель, сроки), и членства в обоих случаях читаются из базы при каждом запросе [Р-78].
 *
 * Издатель в токене читается БЕЗ проверки подписи — только чтобы выбрать проверяющего (находка 9 ревью шага 37).
 * Довериться ему нельзя и не нужно: выбранный проверяющий всё равно сверяет издателя сам, и подделать свой `iss` значит
 * лишь выбрать себе более строгую проверку. Зато публичное демо перестаёт зависеть от поставщика продавцов: пока
 * гостевые токены проверялись после провайдерских, недоступный JWKS ронял и гостя тоже.
 */
function issuerOf(authorization: string | undefined): string | null {
  const jwt = /^Bearer\s+([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? '')?.[1];
  if (!jwt) return null;
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString('utf8')) as { iss?: unknown };
    return typeof payload.iss === 'string' ? payload.iss : null;
  } catch {
    return null;
  }
}

function bothIssuers(seller: Authenticator | null, guest: Authenticator, onSellerFailure: (error: unknown) => void): Authenticator {
  return {
    async authenticate(authorization: string | undefined, idToken?: string): Promise<Principal | null> {
      if (issuerOf(authorization) === GUEST_ISSUER) return guest.authenticate(authorization);
      if (!seller) return guest.authenticate(authorization);
      try {
        return await seller.authenticate(authorization, idToken);
      } catch (error) {
        // Недоступный поставщик — не повод отвечать 500 гостю: его токен проверяется нашим ключом в памяти
        onSellerFailure(error);
        return guest.authenticate(authorization);
      }
    },
    // Приглашение принимает только вход у поставщика продавцов: гостевой токен демо в тенант не ведёт [Р-160, Р-178]
    async identify(authorization: string | undefined) {
      if (!seller || issuerOf(authorization) === GUEST_ISSUER) return null;
      return seller.identify(authorization);
    },
  };
}

/**
 * Запуск процесса. Окружение — параметр, а не только `process.env`: живой прогон поднимает ТОТ ЖЕ процесс на своей базе и
 * ходит по нему как браузер [Р-136, Р-142]. Прогон, зовущий обработчик мимо HTTP-слоя, не видит ни отдачи файлов, ни
 * предела тела, ни кодов ответа.
 */
export interface RunningConsole {
  port: number;
  metricsPort: number;
  demoTenantId: string | null;
  /** Шаг 58: серверные keepalive сессии блокировки одной реплики — как их видит база (ревью шага 57, находка 3) */
  replicaLockKeepalive(): Promise<{ idle: number; interval: number; count: number }>;
  close(): Promise<void>;
}

export async function startConsole(env: Env = process.env): Promise<RunningConsole> {
  const config = loadConsoleConfig(env);
  const health = new ProcessHealth();
  const pools = poolsFor(config);
  /**
   * Шаг 57 (п. 5): одна реплика — блокировкой в базе, до всего остального (посева демо, ограничителя, порта): вторая копия консоли
   * отказывает при старте своей причиной, как бы её ни запустили. Потерянное соединение блокировки — выход процесса с кодом 1
   */
  let closeForLostLock: () => Promise<void> = async () => undefined;
  // Шаг 59 (ревью шага 57, находка 4): блокировка, потерянная ВО ВРЕМЯ старта (посев демо — секунды), — отказ старта, а не консоль без неё
  let lostDuringStart: unknown = null;
  let replicaLock: Awaited<ReturnType<typeof acquireConsoleReplicaLock>>;
  try {
    replicaLock = await acquireConsoleReplicaLock(pools.app, (error) => {
      console.error(JSON.stringify({ level: 'ERROR', code: 'CONSOLE_REPLICA_LOCK_LOST', message: error instanceof Error ? error.message : String(error) }));
      lostDuringStart = error;
      void closeForLostLock().finally(() => { process.exitCode = 1; });
    });
  } catch (error) {
    await Promise.all(CONSOLE_ROLES.map((r) => pools[r].end()));
    throw error;
  }
  const assertLockHeld = () => {
    if (lostDuringStart !== null) throw new Error('CONSOLE_REPLICA_LOCK_LOST: the single-replica lock was lost while the console was starting');
  };
  // Ошибка старта после взятия блокировки (посев, занятый порт) отпускает блокировку и пулы — иначе они жили бы до выхода процесса
  let started = false;
  try {
  const directory = new PgIdentityDirectory(pools.authenticator as never);

  /**
   * Ключ гостевого издателя приходит ИЗВНЕ (шаг 38): пока он рождался в памяти, две реплики за прокси подписывали
   * разными ключами, и гость получал случайные 401. Временный ключ остаётся, но только по явному требованию.
   */
  const guestIssuer = createLocalIssuer({ issuer: GUEST_ISSUER, audience: GUEST_AUDIENCE, ...(config.guestKeyPem ? { privateKeyPem: config.guestKeyPem } : {}) });
  if (config.publicDemo && !config.guestKeyPem) {
    console.log(JSON.stringify({ level: 'WARN', code: 'GUEST_KEY_EPHEMERAL', message: 'ключ гостевого издателя временный: экземпляр консоли должен быть ОДИН, иначе гость получит 401 от соседней реплики' }));
  }
  const guestAuth = createAuthenticator({ issuer: GUEST_ISSUER, audience: GUEST_AUDIENCE, jwks: staticJwks(guestIssuer.jwks), directory });
  const sellerAuth = config.oidc
    // Шаг 45 [OQ-238]: второй фактор — из ID-токена клиента страницы, адрес для приглашения — из userinfo (снимок ZITADEL)
    ? createAuthenticator({ issuer: config.oidc.issuer, audience: config.oidc.audience, jwks: remoteJwks(config.oidc.jwksUrl), directory,
        idTokenAudience: config.oidc.clientId, userinfo: remoteUserinfo(config.oidc.discoveryBase ?? config.oidc.issuer) })
    : null;

  // Держатель, а не переменная: пересев меняет мир, а замыкания (гость, остановка) смотрят на ТЕКУЩИЙ
  const state: { demo: RunningDemoWorld | null } = { demo: null };
  let tag = 3700;
  // Список миров у процесса ОДИН и тот же объект: пересев заменяет его содержимое, а обработчик держит ту же ссылку
  const worlds: unknown[] = [];
  const memberUsers = await pgStandUsers(directory as never, pools.onboarding as never);
  // Окно выдачи гостей (находка 5 ревью шага 37)
  /**
   * Время выдачи гостей за последние 60 секунд — СКОЛЬЗЯЩЕЕ окно. Календарная минута (до шага 47) обнулялась на её границе:
   * на стыке двух минут проходило вдвое больше предела за секунду, а тест предела краснел, когда его 61 запрос пересекал
   * границу минуты (быстрый прогон CI шага 47) — скрытый вход «время на часах», как у прогонов шага 29.
   */
  const guestIssuedAt: number[] = [];

  const reseed = async (): Promise<void> => {
    const previous = state.demo;
    tag += 1;
    const started = await startDemoWorld({
      pools: { app: pools.app, admin: pools.admin, provisioning: pools.provisioning, dispatcher: pools.dispatcher, scheduler: pools.scheduler, exporter: pools.exporter, stock: pools.stock, bulkWorker: pools.bulk_worker },
      pgUrl: config.pgUrls.app,
      // Роли исполнителя заданий — ЯВНО: в работе строка подключения несёт пароль, и подстановка роли молча не сработала бы
      pgUrlsByRole: { admin: config.pgUrls.admin, bulk_worker: config.pgUrls.bulk_worker, stock: config.pgUrls.stock },
      tag, memberUsers, memberEmails: STAND_EMAILS,
      joinMember: pgStandJoinMember(pools.admin as never, directory as never),
      log: (m) => console.log(JSON.stringify({ level: 'INFO', code: 'CONSOLE_DEMO', message: m })),
      // Шаг 87 [Р-214]: профиль us — американский продавец без Kaufland (amazon.com и ebay.com); eu и global — прежнее демо
      market: config.market,
      usAccounts: config.demoUs,
      usPressDays: config.market === 'us' || config.demoUs ? config.demoPressDays : 0,
      // Шаг 69 (K1, K4): демо-тенант — на языке развёртывания и в поясе, заданном для демо (без него — пояс первой витрины)
      locale: config.locale, timeZone: config.demoTimeZone,
    });
    state.demo = started;
    worlds.length = 0;
    worlds.push(started.world);
    health.count('demo_seeded');
    /**
     * Старый мир останавливается ПОСЛЕ того, как новый встал: иначе между пересевом и готовностью нового демо гость
     * видел бы пустой список миров и решил бы, что консоль сломалась. Данные старого тенанта остаются в базе —
     * удаляет их удаление по сроку, которому демо-тенант не исключение.
     */
    previous?.stop();
  };

  if (config.publicDemo) await reseed();

  const identity: StandIdentity = {
    authenticator: bothIssuers(sellerAuth, guestAuth, (error) => {
      health.count('seller_identity_unavailable');
      console.error(JSON.stringify({ level: 'ERROR', code: 'IDENTITY_PROVIDER_UNAVAILABLE', message: error instanceof Error ? error.message : String(error) }));
    }),
    ...(config.publicDemo
      ? {
        guest: {
          async issue() {
            const tenantId = state.demo?.tenantId;
            if (!tenantId) throw new Error('DEMO_NOT_READY');
            const nowMs = systemClock.nowMs();
            while (guestIssuedAt.length > 0 && guestIssuedAt[0]! <= nowMs - 60_000) guestIssuedAt.shift();
            if (guestIssuedAt.length >= GUEST_SESSIONS_PER_MINUTE) {
              health.count('guest_rate_limited');
              throw new Error('GUEST_RATE_LIMIT');
            }
            guestIssuedAt.push(nowMs);
            const subject = `guest-${randomUUID()}`;
            // Членство гостя заводит БАЗА: здесь нет ни роли, ни прав — только адрес входа и тенант демо [Р-160]
            await pools.onboarding.query('SELECT security.create_demo_guest($1, $2, $3, $4)',
              [tenantId, GUEST_ISSUER, subject, `${subject}@demo.invalid`]);
            health.count('guest_session');
            // Второго фактора у гостя нет и быть не может: операций, которым он нужен, гостю не дано [Р-143, Р-160]
            return { accessToken: guestIssuer.token(subject, { email: `${subject}@demo.invalid`, amr: [], expiresInSeconds: GUEST_TOKEN_SECONDS }), expiresIn: GUEST_TOKEN_SECONDS };
          },
        },
      }
      : {}),
  };

  /**
   * Шаг 43 [Р-175]: подключение каналов продавцом. Приложения каналов и кольцо ключей читаются на СТАРТЕ: половина
   * настройки — отказ процесса, а не отказ на первом возврате продавца. Ненастроенный канал экран покажет «ожидает
   * доступа платформы» [Р-150]. Временное кольцо — только когда ни одного приложения нет: зашифровать им нечего.
   * Демо-тенант настоящий канал не подключает: служба у мира демо отсутствует.
   */
  const apps = loadChannelAppsConfig(env);
  // Шаг 221 [ADR-0078]: консоль только шифрует — закрытого ключа токенов у неё нет по построению, а не по договорённости
  if (apps.keyring && apps.keyring.privateKeys.size > 0) {
    throw new ConfigError('CONFIG_INVALID: the console never holds a private token key — give it REPRACER_CHANNEL_PUBLIC_KEY_FILE (ADR-0078)');
  }
  const demoConnect = readOnlyConnections(new PgChannelConnectStore(pools.admin));
  const connectService = createChannelConnectService({
    store: new PgChannelConnectStore(pools.admin), keyring: apps.keyring ?? publicPart(ephemeralKeyring('no-channel-apps')), providers: channelApps(apps),
    http: (url, init) => fetch(url, init),
    log: (event, fields) => console.log(JSON.stringify({ level: 'INFO', code: event.toUpperCase(), details: fields })),
  });
  /**
   * Шаг 44 [Р-178]: мир каждого тенанта пользователя — по членствам из базы. Демо остаётся своим миром гостевого пути;
   * список тенантов для мира строит база, и демо-тенанта в нём нет никогда.
   */
  // Задания тенантов продавцов ведёт ОТДЕЛЬНЫЙ процесс `bulk-worker` промышленного профиля (находка 8 ревью шага 44)
  const tenantWorlds = createTenantWorlds({ authenticator: pools.authenticator, app: pools.app, admin: pools.admin, bulkWorker: pools.bulk_worker, stock: pools.stock });
  // Шаг 121: сборку называет развёртывание (REPRACER_BUILD_SHA, REPRACER_BUILD_AT); кривая — отказ при старте
  const build = buildInfoFromEnv(env);
  const api = createStandApi(worlds as never, {
    ...identity,
    ...(config.oidc ? {
      oidc: { issuer: config.oidc.issuer, clientId: config.oidc.clientId, scope: config.oidc.scope },
      acceptInvitation: (token, v) => directory.acceptInvitation(token, { issuer: v.issuer, subject: v.subject }, v.email, v.emailVerified),
    } : {}),
  }, {
    // Шаг 64: у демо — подключения только для чтения: аккаунты и вопрос о других инструментах [Р-202] видны, подключать нечем
    connect: (worldId) => (worldId === state.demo?.world.id ? demoConnect : connectService),
    tenantWorlds: (principal) => tenantWorlds.worldsFor(principal),
    inbound: (prefix, sha) => tenantWorlds.inbound(prefix, sha),
    // Шаг 64 (ревью, находка 1): новый браузер без куки видит язык развёртывания — в регионе США английский
    defaultLocale: config.locale,
    // Шаг 87 [Р-214]: профиль рынка — что консоль предлагает: каналы и витрины подключения, языки, Omnibus
    market: config.market,
    // Шаг 176 [Р-256]: клиентский тенант — только amazon.com (демо — все витрины профиля)
    clientChannels: config.clientChannels,
    // Шаг 88 [Р-213]: три видимые роли или пять — флаг развёртывания
    extendedRoles: config.extendedRoles,
    // Шаг 121: какой код работает — в подвале страницы и в /healthz (сборку называет развёртывание)
    build,
  });
  // Шаг 53 (OWASP A04, A05): ограничение частоты и полная политика содержимого — адреса поставщика входа из конфигурации
  const server = createStandServer(api, config.locale, createStaticHandler(config.distDir), {
    rateLimit: config.rateLimit,
    slowRequestMs: config.slowRequestMs,
    contentSecurityPolicy: consoleContentSecurityPolicy(config.oidc ? [config.oidc.issuer, ...(config.oidc.discoveryBase ? [config.oidc.discoveryBase] : [])] : []),
    build,
  });
  const healthServer = await serveHealth(health, { port: config.metricsPort, prefix: 'repracer_console', staleAfterMs: 120_000, host: '0.0.0.0', build });
  health.alive();
  // Консоль слушает ВСЕ адреса контейнера: снаружи её выставляет только прокси, у самого процесса TLS нет [Р-158]
  assertLockHeld();
  await new Promise<void>((resolve) => server.listen(config.port, '0.0.0.0', () => {
    console.log(JSON.stringify({ level: 'INFO', code: 'CONSOLE_STARTED', message: `console on :${config.port}`, details: { publicDemo: config.publicDemo, seller: Boolean(config.oidc) } }));
    resolve();
  }));

  // Пересев по расписанию [Р-160]: демо, в котором кто-то «выключил репрайсинг всему каталогу», показывать следующему гостю нельзя
  if (config.publicDemo) {
    const timer = setInterval(() => {
      health.alive();
      void reseed().catch((error: unknown) => console.error(JSON.stringify({ level: 'ERROR', code: 'CONSOLE_DEMO_RESEED_FAILED', message: error instanceof Error ? error.message : String(error) })));
    }, config.demoReseedHours * 3_600_000);
    timer.unref();
  }
  // Процесс жив, пока жив сервер: отдельного цикла у консоли нет, поэтому отметка обновляется по времени
  const alive = setInterval(() => health.alive(), 30_000);
  alive.unref();

  /**
   * Р-127: остановившуюся консоль не заметит никто — посетитель просто уйдёт, а продавец решит, что «опять упало».
   * Поэтому процесс отмечается во внешнем сервисе, как планировщик, диспетчер и приёмник.
   */
  const heartbeat = config.heartbeatUrl ? createHeartbeat({ url: config.heartbeatUrl }) : null;
  const beat = async (): Promise<void> => {
    if (!heartbeat) return;
    try {
      await heartbeat.beat(health.healthy(120_000));
    } catch {
      // Сорванная отметка — не повод ронять консоль: внешний сервис заметит её отсутствие сам
      health.count('heartbeat_failed');
    }
  };
  const heartbeatTimer = setInterval(() => { void beat(); }, 60_000);
  heartbeatTimer.unref();
  void beat();

  const running: RunningConsole = {
    port: (server.address() as { port: number }).port,
    metricsPort: healthServer.port,
    demoTenantId: state.demo?.tenantId ?? null,
    replicaLockKeepalive: () => replicaLock.keepalive(),
    async close() {
      clearInterval(alive);
      clearInterval(heartbeatTimer);
      state.demo?.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await healthServer.close();
      await replicaLock.release();
      await Promise.all(CONSOLE_ROLES.map((r) => pools[r].end()));
    },
  };
  closeForLostLock = () => running.close();
  assertLockHeld();
  started = true;
  return running;
  } finally {
    if (!started) {
      await replicaLock.release();
      await Promise.all(CONSOLE_ROLES.map((r) => pools[r].end()));
    }
  }
}

export async function main(): Promise<void> {
  await startConsole();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
