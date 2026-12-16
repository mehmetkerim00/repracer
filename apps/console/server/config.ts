import { readFileSync } from 'node:fs';
import { ConfigError, intFromEnv, requiredValue, secretFromEnv, type Env } from '@repracer/service-runtime';
import { type ClientChannels, clientChannelsOf, extendedRolesOf, marketProfileOf, marketScope, type MarketProfile } from '@repracer/console-model';

/**
 * Р-159 (шаг 37, OQ-221): консоль продавца — РАЗВОРАЧИВАЕМЫЙ процесс, а не только сервер стенда, запускаемый руками.
 * Конфигурация — тем же способом, что у планировщика, диспетчера и приёмника [Р-129]: значения переменными окружения,
 * секреты ФАЙЛАМИ. Строка подключения несёт пароль роли, поэтому приходит файлом [шаг 28, E].
 *
 * Ролей несколько, и каждая приходит своим файлом: у консоли нет одной «главной» роли [Р-90]. Экраны читают путь решения
 * (svc_app), остановки и границы пишет административная роль (svc_admin), вход спрашивает свою (svc_authenticator),
 * остатки — свою (svc_stock). Выводить их подстановкой из одной строки, как делает стенд, в работе нельзя: у ролей разные
 * пароли, и подстановка молча увела бы консоль под чужой ролью.
 */

export interface ConsoleConfig {
  /** Порт интерфейса и API: слушается внутри сети compose, наружу его выставляет обратный прокси [Р-158] */
  port: number;
  /** Порт работоспособности и метрик — отдельный: `/healthz` не должен зависеть от того, отвечает ли интерфейс */
  metricsPort: number;
  /** Каталог собранного интерфейса (`npm run build -w apps/console`) */
  distDir: string;
  /** Язык по умолчанию, пока браузер не выбрал свой [Р-72]; по умолчанию — первый язык профиля рынка */
  locale: 'de' | 'en' | 'es' | 'fr';
  /**
   * Шаг 87 [Р-214]: профиль рынка развёртывания (`REPRACER_MARKET_PROFILE`: us, eu, global; по умолчанию us) — какие каналы, витрины,
   * языки и правила консоль предлагает, и какое демо сеется: в us — американский продавец без Kaufland
   */
  market: MarketProfile;
  /**
   * Шаг 176 [Р-256]: каталог каналов клиентского тенанта (`REPRACER_CLIENT_CHANNELS`: amazon_us или all) — клиентские и пилотные тенанты
   * видят и подключают только amazon.com; демо — все витрины профиля. Умолчание — по профилю: us — amazon_us (рамка MVP Р-251: забытая
   * переменная не открывает клиенту других каналов), eu и global — all; amazon_us в профиле eu — противоречие, отказ при старте
   */
  clientChannels: ClientChannels;
  /**
   * Шаг 88 [Р-213]: флаг «расширенные роли» (`REPRACER_EXTENDED_ROLES`: on или off, по умолчанию off) — консоль предлагает две роли
   * (владелец и менеджер, шаг 98) или четыре (ещё администратор и оператор); назначенные роли работают в любом положении
   */
  extendedRoles: boolean;
  /**
   * Р-160: публичный демо-режим. `on` — на странице входа есть кнопка «посмотреть демо», и гость получает техническую роль «только чтение» (GUEST, шаг 98: не роль продукта)
   * в демо-тенанте без регистрации. `off` — кнопки нет и маршрут гостя отвечает 404.
   */
  publicDemo: boolean;
  /** Шаг 64: профиль США в демо — аккаунты eBay US и Amazon US в тени рядом с Kaufland (`REPRACER_CONSOLE_DEMO_US=on`) */
  demoUs: boolean;
  /** Шаг 68 (K7): сколько суток тени США прожать при посеве демо (`REPRACER_CONSOLE_DEMO_PRESS_DAYS`, 0…7; 0 — считать с запуска) */
  demoPressDays: number;
  /** Шаг 69 (K4): пояс показа демо-тенанта (`REPRACER_CONSOLE_DEMO_TIME_ZONE`, IANA); без него — пояс первой витрины демо */
  demoTimeZone: string | null;
  /** Каждые сколько часов демо-мир пересеивается заново (Р-160): демо, в котором продавец что-то «сломал», показывать нельзя */
  demoReseedHours: number;
  /**
   * Закрытый ключ гостевого издателя (PEM, EC P-256). `null` — временный ключ в памяти процесса, и тогда экземпляр
   * обязан быть ОДИН: две реплики с разными ключами дают гостю случайные 401 (находка 1 ревью шага 37).
   */
  guestKeyPem: string | null;
  /** Строки подключения по ролям: ключ — имя роли без `svc_` */
  pgUrls: Readonly<Record<ConsoleRole, string>>;
  /** Вход настоящих продавцов [Р-78]: поставщик identity. Без него работает только гость демо */
  oidc: { issuer: string; audience: string; jwksUrl: string; clientId: string; scope: string;
    /** Только режим стенда: где на самом деле отвечает модель поставщика (имя издателя — https, модель — на петле) */
    discoveryBase?: string } | null;
  /** Шаг 44 [Р-180]: промышленный профиль — поднимается ТОЛЬКО с настоящим поставщиком identity */
  profile: 'production' | 'default';
  /**
   * Шаг 53 (OWASP A04): ограничение частоты запросов на клиента в минуту. Шаг 218: источник адреса клиента — явно
   * (`REPRACER_CONSOLE_CLIENT_ADDRESS`): socket — адрес сокета, cloudflare — только `CF-Connecting-IP` (пилот за туннелем), proxy —
   * последний адрес `X-Forwarded-For`, дописанный нашим Caddy (промышленный профиль)
   */
  rateLimit: { authorizedPerMinute: number; anonymousPerMinute: number; clientAddress: ClientAddressSource };
  /**
   * Р-127: отметка во внешнем сервисе. Консоль — такой же разворачиваемый процесс, как планировщик: остановившуюся
   * консоль публичного демо не заметит НИКТО, кроме посетителя, который просто уйдёт. Выключение — только явное.
   */
  heartbeatUrl: string | null;
  /** Шаг 164: запрос API дольше стольких миллисекунд — строка журнала `SLOW_REQUEST` (`REPRACER_SLOW_REQUEST_MS`, по умолчанию 2000, `off` — без строк) */
  slowRequestMs: number | null;
}

/**
 * Роли подключения консоли. Список закрытый и назван здесь: процесс, которому понадобилась роль сверх списка, обязан
 * объявить её здесь — тогда её увидят и compose, и проверка конфигурации развёртывания (scripts/deploy-config-check.mjs).
 */
export const CONSOLE_ROLES = [
  'app', 'admin', 'authenticator', 'onboarding', 'provisioning', 'dispatcher', 'stock', 'scheduler', 'exporter', 'fx_loader', 'bulk_worker',
] as const;
export type ConsoleRole = (typeof CONSOLE_ROLES)[number];

const OIDC_VARS = ['REPRACER_CONSOLE_OIDC_ISSUER', 'REPRACER_CONSOLE_OIDC_AUDIENCE', 'REPRACER_CONSOLE_OIDC_JWKS_URL', 'REPRACER_CONSOLE_OIDC_CLIENT_ID'] as const;
/** Издатели, которые настоящим поставщиком не являются: имитатор стенда и локальные адреса [Р-180] */
const NOT_A_PROVIDER = /^https?:\/\/(identity\.stand\.repracer\.test|localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/;

// Секрет только из файла, кроме режима стенда [шаг 28, E] — тот же разбор, что у остальных процессов
const secret = (env: Env, name: string, read: (path: string) => string) => secretFromEnv(env, name, read);
const required = requiredValue;

export function loadConsoleConfig(env: Env = process.env, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): ConsoleConfig {
  let market: MarketProfile;
  try { market = marketProfileOf(env.REPRACER_MARKET_PROFILE); } catch (error) { throw new ConfigError(`CONFIG_INVALID: ${(error as Error).message}`); }
  const locale = env.REPRACER_CONSOLE_LOCALE ?? marketScope(market).locales[0]!;
  if (locale !== 'de' && locale !== 'en' && locale !== 'es' && locale !== 'fr') throw new ConfigError('CONFIG_INVALID: REPRACER_CONSOLE_LOCALE must be de, en, es or fr');
  // Шаг 87: язык развёртывания — язык профиля; немецкий первый экран в профиле us без переключателя назад — противоречие конфигурации
  if (!marketScope(market).locales.includes(locale)) {
    throw new ConfigError(`CONFIG_INVALID: REPRACER_CONSOLE_LOCALE=${locale} is not a language of the market profile ${market} (${marketScope(market).locales.join(', ')})`);
  }

  let clientChannels: ClientChannels;
  try { clientChannels = clientChannelsOf(env.REPRACER_CLIENT_CHANNELS, market === 'us' ? 'AMAZON_US' : 'ALL'); } catch (error) { throw new ConfigError(`CONFIG_INVALID: ${(error as Error).message}`); }
  if (clientChannels === 'AMAZON_US' && market === 'eu') {
    throw new ConfigError('CONFIG_INVALID: REPRACER_CLIENT_CHANNELS=amazon_us needs a market profile with amazon.com (us or global), not eu');
  }

  const pgUrls = {} as Record<ConsoleRole, string>;
  for (const role of CONSOLE_ROLES) {
    const name = `REPRACER_CONSOLE_${role.toUpperCase()}_PG_URL`;
    pgUrls[role] = required(secret(env, name, read), name);
  }

  const present = OIDC_VARS.filter((v) => env[v]);
  let oidc: ConsoleConfig['oidc'] = null;
  if (present.length > 0) {
    const missing = OIDC_VARS.filter((v) => !env[v]);
    if (missing.length > 0) throw new ConfigError(`CONFIG_MISSING: ${missing.join(', ')} (вход у поставщика настраивается целиком или не настраивается вовсе)`);
    // Поставщик отвечает по https: токен и ключи по открытому каналу — это раздача чужих сессий
    // Модель поставщика прогона слушает http на петле — это допустимо только в режиме стенда
    const stand = env.REPRACER_MODE === 'stand';
    // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- привязанный к началу литеральный префикс — линейно; значение — конфигурация процесса
    if (!stand && (!/^https:\/\//.test(env.REPRACER_CONSOLE_OIDC_ISSUER!) || !/^https:\/\//.test(env.REPRACER_CONSOLE_OIDC_JWKS_URL!))) {
      throw new ConfigError('CONFIG_INVALID: REPRACER_CONSOLE_OIDC_ISSUER and REPRACER_CONSOLE_OIDC_JWKS_URL must be https URLs');
    }
    oidc = { issuer: env.REPRACER_CONSOLE_OIDC_ISSUER!, audience: env.REPRACER_CONSOLE_OIDC_AUDIENCE!, jwksUrl: env.REPRACER_CONSOLE_OIDC_JWKS_URL!,
      clientId: env.REPRACER_CONSOLE_OIDC_CLIENT_ID!, scope: env.REPRACER_CONSOLE_OIDC_SCOPE || 'openid email profile',
      ...(stand && env.REPRACER_CONSOLE_OIDC_DISCOVERY_BASE ? { discoveryBase: env.REPRACER_CONSOLE_OIDC_DISCOVERY_BASE } : {}) };
  }
  /**
   * Р-180 (шаг 44): промышленный профиль без настоящего входа продавцов не поднимается. Отказ — ПРИ СТАРТЕ и своей
   * причиной, а не 500 при первом входе: процесс, в который продавец войти не может, выглядел бы работающим.
   */
  const profile = env.REPRACER_PROFILE === 'production' ? 'production' as const : 'default' as const;
  if (profile === 'production') {
    if (!oidc) throw new ConfigError('CONFIG_MISSING: REPRACER_CONSOLE_OIDC_* — промышленный профиль поднимается только с настоящим поставщиком identity (Р-180)');
    if (env.REPRACER_MODE === 'stand') throw new ConfigError('CONFIG_INVALID: REPRACER_MODE=stand в промышленном профиле — режим стенда пускает имитатор входа (Р-180)');
    if (NOT_A_PROVIDER.test(oidc.issuer) || NOT_A_PROVIDER.test(oidc.jwksUrl)) {
      throw new ConfigError('CONFIG_INVALID: REPRACER_CONSOLE_OIDC_ISSUER — имитатор или локальный адрес, а не поставщик identity (Р-180)');
    }
  }

  let extendedRoles: boolean;
  try { extendedRoles = extendedRolesOf(env.REPRACER_EXTENDED_ROLES); } catch (error) { throw new ConfigError(`CONFIG_INVALID: ${(error as Error).message}`); }

  const publicDemo = env.REPRACER_CONSOLE_PUBLIC_DEMO === 'on';
  /**
   * Ключ гостевого издателя — из файла секретов, как все ключи. Временный ключ в памяти разрешён только ЯВНО
   * (`REPRACER_CONSOLE_GUEST_KEY=ephemeral`) и означает «экземпляр один»: молчаливое умолчание здесь — это гость,
   * получающий 401 на каждом втором запросе, как только рядом встанет вторая реплика.
   */
  const guestKeyPem = !publicDemo || env.REPRACER_CONSOLE_GUEST_KEY === 'ephemeral'
    ? null
    : requiredValue(secret(env, 'REPRACER_CONSOLE_GUEST_KEY', read), 'REPRACER_CONSOLE_GUEST_KEY (or REPRACER_CONSOLE_GUEST_KEY=ephemeral для одного экземпляра)');
  /**
   * Процесс, который не пускает ни продавца, ни гостя, поднимать незачем: он ответит 401 на всё и будет выглядеть работающим.
   * Поэтому одно из двух обязано быть настроено, и отказ называет оба пути.
   */
  if (!publicDemo && !oidc) {
    throw new ConfigError('CONFIG_MISSING: REPRACER_CONSOLE_PUBLIC_DEMO=on или вход у поставщика (REPRACER_CONSOLE_OIDC_*): консоль без единого пути входа не запускается');
  }

  const heartbeatOff = env.REPRACER_CONSOLE_HEARTBEAT === 'off';
  const heartbeatUrl = heartbeatOff ? null : required(secret(env, 'REPRACER_CONSOLE_HEARTBEAT_URL', read), 'REPRACER_CONSOLE_HEARTBEAT_URL (or REPRACER_CONSOLE_HEARTBEAT=off)');
  if (heartbeatUrl && !heartbeatUrl.startsWith('https://')) throw new ConfigError('CONFIG_INVALID: REPRACER_CONSOLE_HEARTBEAT_URL must be https');

  /**
   * Шаг 54 (п. 3): счётчик частоты запросов живёт в памяти процесса — у второй реплики свой, и предел на адрес фактически удваивается.
   * Пока общего счётчика нет, конфигурация, заявляющая больше одной реплики, — отказ при старте своей причиной. Общий счётчик —
   * отдельным решением, когда вторая реплика реально понадобится. Вторую копию через `docker compose --scale` не даст и развёртывание:
   * порт консоли закреплён на хосте (127.0.0.1:4319, deploy/console)
   */
  const replicas = intFromEnv(env, 'REPRACER_CONSOLE_REPLICAS', 1, 1, 64);
  if (replicas > 1) {
    throw new ConfigError(`CONFIG_INVALID: REPRACER_CONSOLE_REPLICAS=${replicas} — нужен общий счётчик частоты: ограничитель запросов консоли живёт в памяти процесса, и у каждой реплики он свой (шаг 54)`);
  }

  return {
    heartbeatUrl,
    // 0 — порт выдаёт система: так живой прогон поднимает ТОТ ЖЕ процесс, не занимая заранее известный порт
    port: intFromEnv(env, 'REPRACER_CONSOLE_PORT', 4319, 0, 65_535),
    metricsPort: intFromEnv(env, 'REPRACER_CONSOLE_METRICS_PORT', 9467, 0, 65_535),
    distDir: requiredValue(env.REPRACER_CONSOLE_DIST, 'REPRACER_CONSOLE_DIST'),
    locale,
    market,
    clientChannels,
    extendedRoles,
    publicDemo,
    demoUs: env.REPRACER_CONSOLE_DEMO_US === 'on',
    demoPressDays: intFromEnv(env, 'REPRACER_CONSOLE_DEMO_PRESS_DAYS', 0, 0, 7),
    demoTimeZone: demoTimeZoneOf(env.REPRACER_CONSOLE_DEMO_TIME_ZONE),
    // Сутки по умолчанию: демо переживает рабочий день целиком, а следы вчерашних гостей не копятся
    demoReseedHours: intFromEnv(env, 'REPRACER_CONSOLE_DEMO_RESEED_HOURS', 24, 1, 24 * 30),
    guestKeyPem,
    pgUrls,
    oidc,
    profile,
    slowRequestMs: slowRequestMsOf(env.REPRACER_SLOW_REQUEST_MS),
    rateLimit: {
      authorizedPerMinute: intFromEnv(env, 'REPRACER_CONSOLE_RATE_AUTHORIZED', 600, 10, 100_000),
      anonymousPerMinute: intFromEnv(env, 'REPRACER_CONSOLE_RATE_ANONYMOUS', 120, 10, 100_000),
      clientAddress: clientAddressSourceOf(env),
    },
  };
}

/**
 * Шаг 164: порог журнала медленных запросов — у стенда и развёрнутой консоли одним правилом. Не задано — 2 с; `off` — выключено явно;
 * иначе целое число миллисекунд от 100 до 10 минут, кривое значение — отказ при старте
 */
export function slowRequestMsOf(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return 2000;
  if (raw.trim() === 'off') return null;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 100 || n > 600_000) throw new ConfigError(`REPRACER_SLOW_REQUEST_MS must be off or whole milliseconds from 100 to 600000, got ${raw}`);
  return n;
}

/** Шаг 69 (K4): пояс показа демо — имя IANA или пусто; неверное имя — отказ старта, а не тихий UTC (известность пояса проверит база) */
function demoTimeZoneOf(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === '') return null;
  if (!/^(UTC|[A-Z][A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2})$/.test(raw.trim())) throw new ConfigError(`REPRACER_CONSOLE_DEMO_TIME_ZONE must be an IANA time zone, got ${raw}`);
  return raw.trim();
}

/** Шаг 218: источник адреса клиента для ограничения частоты */
export type ClientAddressSource = 'socket' | 'cloudflare' | 'proxy';

/**
 * Шаг 218 (P0 владельца): источник адреса клиента. Прежняя `REPRACER_CONSOLE_TRUST_PROXY=on` доверяла ПЕРВОМУ адресу `X-Forwarded-For`,
 * а его выбирает клиент; старая настройка не работает молча — отказ при старте своей причиной.
 */
export function clientAddressSourceOf(env: Readonly<Record<string, string | undefined>>): ClientAddressSource {
  if (env.REPRACER_CONSOLE_TRUST_PROXY !== undefined) {
    throw new ConfigError('CONFIG_INVALID: REPRACER_CONSOLE_TRUST_PROXY is replaced by REPRACER_CONSOLE_CLIENT_ADDRESS (socket, cloudflare or proxy) — the first X-Forwarded-For address is chosen by the client (step 218)');
  }
  const v = env.REPRACER_CONSOLE_CLIENT_ADDRESS ?? 'socket';
  if (v !== 'socket' && v !== 'cloudflare' && v !== 'proxy') throw new ConfigError('CONFIG_INVALID: REPRACER_CONSOLE_CLIENT_ADDRESS must be socket, cloudflare or proxy');
  return v;
}
