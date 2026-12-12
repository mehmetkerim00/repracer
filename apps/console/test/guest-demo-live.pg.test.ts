import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { existsSync } from 'node:fs';
import type { SessionView, StandToken, WorldSummary } from '../src/api-types.ts';
import { type DecisionListView, type DecisionTrace, type ProductListView } from '@repracer/console-model';
import { createIsolatedDatabase, type IsolatedDatabase } from '../../../packages/pricing-store-pg/test/isolated-db.ts';
import { startConsole, type RunningConsole } from '../server/console-service.ts';

/**
 * Р-159, Р-160 (шаг 37): путь ГОСТЯ через развёртываемую консоль — как браузер [Р-136, Р-142]. Поднимается ТОТ ЖЕ
 * процесс, который поднимает промышленный профиль (`startConsole`), и прогон ходит по нему по HTTP: страница, файл
 * сборки, кнопка «посмотреть демо», экраны и, наконец, «почему эта цена».
 *
 * Второе, что здесь проверяется, и оно важнее первого: чего гость НЕ МОЖЕТ. Отказ приходит от БАЗЫ, а не от интерфейса —
 * поэтому прогон зовёт те же адреса, что кнопки экрана, и утверждает код ответа и причину.
 *
 * Данные синтетические: демо-тенант на симуляторе Kaufland [Р-151].
 */

/** Предел ответа ЭКРАНА [шаг 29]: дольше — продавец считает, что консоль зависла */
const SCREEN_LIMIT_SECONDS = 10;
/**
 * Сколько гость ждёт ПЕРВОГО решения в только что поднятом демо. Мир живёт настоящим временем, такт планировщика — 30 с,
 * поэтому ноль здесь недостижим; предел назван, чтобы «демо показывает пустые экраны» было провалом, а не привычкой.
 */
const FIRST_DECISION_LIMIT_SECONDS = 180;
/**
 * Шаг 67 (Р-146): экран демо из 200 предложений линеен — доли секунды. Квадратичный план по каталогу на свежей статистике (демо поднято
 * только что, автоанализ ещё не прошёл) давал экрану товаров 4–10 с на машине разработчика и 19,2 с на CI (быстрый прогон шага 66) — предел
 * экрана в 10 с ловил это не всегда. Чтение экрана держится втрое строже предела, а не на его краю
 */
const DEMO_SCREEN_READ_SECONDS = 3;

let db: IsolatedDatabase;
let console_: RunningConsole;
let origin = '';
let consoleEnv: Record<string, string> = {};
let guest = '';
let worldId = '';
/** Путь гостя: сколько запросов и сколько времени от кнопки до объяснения цены */
const journey: Array<{ step: string; method: string; url: string; seconds: number; status: number }> = [];
let secondsUntilFirstDecision = 0;

async function walk<T>(step: string, method: string, path: string, options: { token?: string; body?: unknown } = {}): Promise<{ status: number; body: T; text: string }> {
  const started = process.hrtime.bigint();
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  journey.push({ step, method, url: path, seconds: Math.round(Number(process.hrtime.bigint() - started) / 1e6) / 1000, status: response.status });
  let body: T = undefined as T;
  try {
    body = JSON.parse(text) as T;
  } catch {
    // не JSON — страница или файл сборки: тело проверяется как текст
  }
  return { status: response.status, body, text };
}

before(async () => {
  /**
   * Интерфейс собирается ОТДЕЛЬНО (`npm run build -w apps/console`): процесс отдаёт файлы, а не собирает их. Прогон без
   * сборки проверял бы пустой каталог и молча терял смысл — поэтому он отказывается начинаться и говорит, чего не хватает.
   */
  const dist = new URL('../dist/index.html', import.meta.url);
  assert.ok(existsSync(dist), 'интерфейс не собран: `npm run build -w apps/console` — процесс отдаёт собранные файлы, а не исходники');
  db = await createIsolatedDatabase('guestdemo');
  /**
   * Окружение процесса — значениями: это режим стенда. В работе строки подключения приходят ФАЙЛАМИ, и именно так их
   * читает проверка конфигурации развёртывания (scripts/deploy-config-check.mjs) — здесь проверяется не она, а путь гостя.
   */
  const url = (login: Parameters<typeof db.url>[0]) => db.url(login);
  consoleEnv = {
    REPRACER_MODE: 'stand',
    // Шаг 87 [Р-214]: гость демо на симуляторе Kaufland — путь профиля eu (Европа заморожена, не удалена)
    REPRACER_MARKET_PROFILE: 'eu',
    REPRACER_CONSOLE_PORT: '0', REPRACER_CONSOLE_METRICS_PORT: '0',
    REPRACER_CONSOLE_DIST: new URL('../dist', import.meta.url).pathname,
    REPRACER_CONSOLE_PUBLIC_DEMO: 'on',
    // Р-127: отметку во внешнем сервисе прогон выключает ЯВНО — аккаунта сервиса у проекта нет (OQ-188)
    REPRACER_CONSOLE_HEARTBEAT: 'off',
    // Шаг 38: временный ключ гостевого издателя — прогон поднимает ОДИН экземпляр, и это сказано явно
    REPRACER_CONSOLE_GUEST_KEY: 'ephemeral',
    REPRACER_CONSOLE_APP_PG_URL: url('svc_app'), REPRACER_CONSOLE_ADMIN_PG_URL: url('svc_admin'),
    REPRACER_CONSOLE_AUTHENTICATOR_PG_URL: url('svc_authenticator'), REPRACER_CONSOLE_ONBOARDING_PG_URL: url('svc_onboarding'),
    REPRACER_CONSOLE_PROVISIONING_PG_URL: url('svc_provisioning'), REPRACER_CONSOLE_DISPATCHER_PG_URL: url('svc_dispatcher'),
    REPRACER_CONSOLE_STOCK_PG_URL: url('svc_stock'), REPRACER_CONSOLE_SCHEDULER_PG_URL: url('svc_scheduler'),
    REPRACER_CONSOLE_EXPORTER_PG_URL: url('svc_exporter'), REPRACER_CONSOLE_FX_LOADER_PG_URL: url('svc_fx_loader'),
    REPRACER_CONSOLE_BULK_WORKER_PG_URL: url('svc_bulk_worker'),
  };
  console_ = await startConsole(consoleEnv);
  origin = `http://127.0.0.1:${console_.port}`;
});

after(async () => {
  await console_?.close();
  await db?.drop();
  // Числа пути гостя — в журнал прогона: отчёт шага берёт их отсюда, а не пересказывает
  process.stdout.write(`${JSON.stringify({ guestJourney: journey, secondsUntilFirstDecision }, null, 1)}\n`);
});

/**
 * Шаг 57 (п. 5): одна реплика — гарантия, а не объявление. Вторая копия ТОГО ЖЕ процесса с тем же объявлением `REPRACER_CONSOLE_REPLICAS=1`
 * (так её дал бы `docker compose --scale` или ручной запуск рядом) отказывает при старте своей причиной, а первая продолжает отвечать
 */
test('step 57: a second console process on the same database refuses to start — the rate limiter lives in one process', async () => {
  // Шаг 58 (ревью шага 57, находка 3): отказ называет держателя — оператор отличает живой процесс от осиротевшей сессии; адрес — любой
  // (в CI база в контейнере, и адрес клиента — сеть Docker, а не 127.0.0.1: так быстрый CI шага 58 и покраснел)
  await assert.rejects(startConsole({ ...consoleEnv, REPRACER_CONSOLE_REPLICAS: '1' }),
    /^Error: CONSOLE_ALREADY_RUNNING: another console process holds the single-replica lock.*holder: pid \d+, repracer-console-app, from [0-9a-f.:]+, session since \d{4}-/);
  // Держатель, пропавший вместе с хостом, снимается сервером базы за минуту, а не за ~2 часа keepalive ОС
  assert.deepEqual(await console_.replicaLockKeepalive(), { idle: 30, interval: 10, count: 3 });
  assert.equal((await fetch(`${origin}/healthz`.replace(String(console_.port), String(console_.metricsPort)))).status, 200, 'the first console keeps serving');
});

test('Р-159: процесс отдаёт собранный интерфейс и говорит о своей работоспособности', async () => {
  const page = await walk<never>('index.html (страница)', 'GET', '/');
  assert.equal(page.status, 200, 'страница отдаётся тем же процессом, что API');
  assert.match(page.text, /<div id="root">/, 'это собранная страница консоли, а не заглушка');
  // Шаг 55 (ревью шага 53, находка 10): полная CSP — заголовком ОТВЕТА процесса, собранного `startConsole`, а не строкой функции: снятие
  // передачи политики в console-service.ts эта проверка видит
  for (const path of ['/', '/api/v1/worlds', '/api/no-such-route']) {
    const csp = (await fetch(`${origin}${path}`)).headers.get('content-security-policy') ?? '';
    for (const part of ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'"]) assert.ok(csp.includes(part), `${path}: ${part} in «${csp}»`);
  }

  // Файл сборки берётся из САМОЙ страницы: так проверяется, что отдаётся именно то, на что она ссылается
  const asset = /src="([^"]+\.js)"/.exec(page.text)?.[1];
  assert.ok(asset, `страница ссылается на файл сборки: ${page.text.slice(0, 200)}`);
  const script = await walk<never>('файл сборки', 'GET', asset!);
  assert.equal(script.status, 200);
  assert.ok(script.text.length > 10_000, `файл сборки не пуст: ${script.text.length} байт`);

  /**
   * Выход за каталог сборки — адрес, которым читают чужие файлы у плохо написанных серверов. `..` пишется В КОДИРОВКЕ:
   * обычный `/../` нормализуют и браузер, и fetch, и проверка молча превратилась бы в обычную навигацию (так ошиблась
   * первая редакция этого прогона). Цель выбрана существующая — `apps/console/package.json` лежит РЯДОМ с каталогом
   * сборки: наивный сервер отдал бы его содержимое.
   */
  const escape = await walk<never>('выход за каталог сборки', 'GET', '/%2e%2e%2fpackage.json');
  assert.equal(escape.status, 404, `файл рядом с каталогом сборки не отдаётся: ${escape.text.slice(0, 120)}`);
  assert.doesNotMatch(escape.text, /@repracer\/console/, 'ответ не содержит файла вне каталога сборки');

  const health = await fetch(`http://127.0.0.1:${console_.metricsPort}/healthz`);
  assert.equal(health.status, 200, '/healthz отвечает 200 на отдельном порту');
});

test('Р-160: гость проходит от кнопки «посмотреть демо» до экрана «почему эта цена» без регистрации', async () => {
  const anonymous = await walk<SessionView>('session (аноним)', 'GET', '/api/session');
  assert.equal(anonymous.status, 200);
  assert.equal(anonymous.body.user, null, 'аноним не представлен');
  assert.equal(anonymous.body.demoGuest, true, 'кнопка «посмотреть демо» есть — публичное демо включено');

  const issued = await walk<StandToken>('demo/guest (кнопка «посмотреть демо»)', 'POST', '/api/demo/guest', { body: {} });
  assert.equal(issued.status, 200, issued.text);
  guest = issued.body.accessToken;

  const session = await walk<SessionView>('session (гость)', 'GET', '/api/session', { token: guest });
  assert.ok(session.body.user, 'гость представлен своей сессией');

  const worlds = await walk<WorldSummary[]>('worlds (список миров)', 'GET', '/api/worlds', { token: guest });
  assert.equal(worlds.status, 200, worlds.text);
  assert.equal(worlds.body.length, 1, 'гостю виден РОВНО один мир — демо, и ничей больше');
  assert.equal(worlds.body[0]!.demo, true, 'мир помечен как демо [Р-151]');
  // Шаг 76 (ревью, находка 3): демо развёрнутой консоли пишет в бой — экран тени у него пуст, и мир открывается товарами, а не тенью
  assert.equal(worlds.body[0]!.landing, 'products', 'демо в бою не открывается пустым экраном тени');
  // Шаг 98 [Р-222]: у гостя техническая роль «только чтение», а не роль продукта — в списке миров подписи роли нет вовсе
  assert.equal(worlds.body[0]!.role, null, 'роль гостя не показывается');
  worldId = worlds.body[0]!.id;

  const products = await walk<ProductListView>('products (товары)', 'GET', `/api/worlds/${encodeURIComponent(worldId)}/products`, { token: guest });
  assert.equal(products.status, 200, products.text);
  assert.ok(products.body.rows.length > 0, 'каталог демо не пуст');

  /**
   * Первое решение появляется НЕ мгновенно: демо живёт настоящим временем [Р-151], такт планировщика — 30 секунд, и до
   * первого такта экран решений пуст. Сколько именно ждёт гость — измеряется здесь, а не предполагается: число уходит в
   * отчёт шага. Если оно вырастет, прогон покраснеет, а не промолчит.
   */
  const waitStarted = Date.now();
  let decisions = await walk<DecisionListView>('decisions (решения)', 'GET', `/api/worlds/${encodeURIComponent(worldId)}/decisions`, { token: guest });
  for (let i = 0; i < FIRST_DECISION_LIMIT_SECONDS && decisions.body.items.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    decisions = await walk<DecisionListView>('decisions (ожидание первого решения)', 'GET', `/api/worlds/${encodeURIComponent(worldId)}/decisions`, { token: guest });
  }
  secondsUntilFirstDecision = Math.round((Date.now() - waitStarted) / 100) / 10;
  assert.equal(decisions.status, 200, decisions.text);
  assert.ok(decisions.body.items.length > 0,
    `гость видит решения за ${FIRST_DECISION_LIMIT_SECONDS} с после подъёма демо, ждал ${secondsUntilFirstDecision} с`);

  const decisionId = decisions.body.items[0]!.decisionId;
  const why = await walk<DecisionTrace>('decisions/:id (почему эта цена)', 'GET', `/api/worlds/${encodeURIComponent(worldId)}/decisions/${decisionId}`, { token: guest });
  assert.equal(why.status, 200, why.text);
  assert.ok(why.body.steps.length >= 5, `объяснение показывает шаги решения: ${why.body.steps.length}`);

  const slowest = journey.filter((x) => !x.step.startsWith('decisions (ожидание')).reduce((a, b) => (a.seconds > b.seconds ? a : b));
  assert.ok(slowest.seconds <= SCREEN_LIMIT_SECONDS, `самый долгий шаг гостя: ${slowest.step} — ${slowest.seconds} с`);
  const slowReads = journey.filter((x) => x.method === 'GET' && x.url.startsWith('/api/worlds/') && !x.step.startsWith('decisions (ожидание') && x.seconds > DEMO_SCREEN_READ_SECONDS);
  assert.deepEqual(slowReads.map((x) => `${x.step}: ${x.seconds} s`), [], `экраны демо из 200 предложений — не дольше ${DEMO_SCREEN_READ_SECONDS} с`);
});

test('Р-160: гость не может НИЧЕГО изменить — отказывает база, а не интерфейс', async () => {
  const w = encodeURIComponent(worldId);
  // Остановка цен: право STOP_PRICING, которого у гостя нет
  const stop = await walk<{ error: { code: string } }>('stop (остановить цены)', 'POST', `/api/worlds/${w}/stop`,
    { token: guest, body: { target: { kind: 'TENANT' }, note: 'Gast versucht zu stoppen' } });
  assert.equal(stop.status, 403, stop.text);

  // Границы предложения: право MANAGE_PRICING
  const bounds = await walk<{ error: { code: string } }>('bounds/plan (экран различий границ)', 'POST', `/api/worlds/${w}/bounds/plan`,
    { token: guest, body: { offers: { all: true }, minPriceMinor: 100 } });
  assert.equal(bounds.status, 403, bounds.text);

  /**
   * Шаг 41 [Р-170, находка 5 ревью]: переключение режима записи. Маршрут появился позже гостя, и первая его редакция была
   * открыта любому вошедшему — гость демо получал от базы отказ 500-м кодом. Проверяется именно отказ в ПРАВЕ.
   */
  const mode = await walk<{ error: { code: string } }>('shadow/mode (включить боевой режим)', 'POST', `/api/worlds/${w}/shadow/mode`,
    { token: guest, body: { channelAccountId: '00000000-0000-4000-8000-000000000001', toMode: 'LIVE', typedConfirmation: 'x' } });
  assert.equal(mode.status, 403, mode.text);
  assert.equal(mode.body.error.code, 'FORBIDDEN', `переключение режима гостем: ${mode.text.slice(0, 200)}`);

  // Шаг 118: выключение автоцены одного предложения — право ENABLE_REPRICING, которого у гостя нет; кнопки у гостя нет, маршрут — 403
  const offers = await walk<ProductListView>('products (предложение для выключения автоцены)', 'GET', `/api/worlds/${w}/products?offset=0&limit=5`, { token: guest });
  const engineRow = offers.body.rows.find((r) => r.enabled.tone === 'ok');
  assert.ok(engineRow, `у демо есть предложение с включённой автоценой: ${offers.text.slice(0, 200)}`);
  assert.equal(engineRow.canDisable, false, 'гостю кнопка «Turn off» не предлагается');
  const off = await walk<{ error: { code: string } }>('scopes/disable (выключить автоцену)', 'POST', `/api/worlds/${w}/scopes/${encodeURIComponent(engineRow.unit.writeScopeId)}/disable`,
    { token: guest, body: { note: 'Gast versucht auszuschalten' } });
  assert.equal(off.status, 403, off.text);
  assert.equal(off.body.error.code, 'FORBIDDEN', `выключение автоцены гостем: ${off.text.slice(0, 200)}`);
  // Шаг 196.1 (D-04): снятие блока предложения — то же право; кнопки у гостя нет, маршрут — 403 раньше любой проверки состояния
  assert.equal(engineRow.canResume, false, 'гостю кнопка «Resume» не предлагается');
  const resume = await walk<{ error: { code: string } }>('scopes/resume (снять блок предложения)', 'POST', `/api/worlds/${w}/scopes/${encodeURIComponent(engineRow.unit.writeScopeId)}/resume`,
    { token: guest, body: {} });
  assert.equal(resume.status, 403, resume.text);
  assert.equal(resume.body.error.code, 'FORBIDDEN', `снятие блока гостем: ${resume.text.slice(0, 200)}`);

  /**
   * Выгрузка доказательной истории — задание, которое «ничего не меняет», и право на него есть у ЛЮБОГО наблюдателя
   * [Р-143]. Гостю его не даёт база (0124): иначе публичная кнопка запускала бы 27 МБ работы исполнителя на каждого
   * посетителя. Это единственный путь записи, который был открыт наблюдателю, — и именно поэтому он проверяется.
   */
  for (const [what, path, body, code] of [
    ['выгрузка доказательства', `/api/worlds/${w}/compliance/evidence`, { from: '2026-01-01', to: '2026-01-31' }, 'FORBIDDEN'],
    // Шаг 104 [Р-229]: выгрузка экрана — гостю недоступна своей причиной («Export is not available in the public demo»); страж базы — тот же
    ['выгрузка экрана', `/api/worlds/${w}/exports`, { screen: 'price-changes', format: 'csv', query: { period: '7d' } }, 'EXPORT_NOT_IN_DEMO'],
    ['предпросмотр стратегии', `/api/worlds/${w}/strategies/preview`, { draft: { name: 'Gast-Vorschau', params: { type: 'FIXED', priceMinor: 1500 } }, all: true }, 'FORBIDDEN'],
  ] as Array<[string, string, unknown, string]>) {
    const job = await walk<{ error: { code: string } }>(`jobs (${what})`, 'POST', path, { token: guest, body });
    // Утверждается ИМЕННО отказ в праве, а не «какой-нибудь отказ»: 400 от кривого тела и 404 от переименованного
    // маршрута зеленели бы так же (находка 7 ревью шага 37)
    assert.equal(job.status, 403, `${what}: ${job.status} ${job.text.slice(0, 200)}`);
    assert.equal(job.body.error.code, code, `${what}: код отказа — ${job.text.slice(0, 200)}`);
  }

  // И ни одной строки задания от гостя в базе не осталось
  const jobs = await walk<{ items: unknown[] }>('jobs (список заданий)', 'GET', `/api/worlds/${w}/jobs`, { token: guest });
  assert.equal(jobs.status, 200, jobs.text);
  assert.equal(jobs.body.items.length, 0, 'ни одно задание гостя не создалось');
});

/**
 * Шаг 104.1 [Р-146]: путь гостя развёртывания (`scripts/console-guest-walk.mjs`) ходил только в полном CI через прокси профиля
 * production — и разошёлся с маршрутами молча: шаг 104 убрал `feed/export`, сценарий ждал отказа в праве и получил 404, полный прогон
 * покраснел через час после быстрого. Здесь тот же сценарий идёт против той же консоли, что поднимает профиль (`startConsole`), на каждом
 * коммите. Стоит до теста предела выдачи: он исчерпывает гостей минуты
 */
test('step 104.1 [Р-146]: the deployment guest walk passes against this console — its routes cannot drift unseen', async () => {
  const { execFile } = await import('node:child_process');
  const script = new URL('../../../scripts/console-guest-walk.mjs', import.meta.url).pathname;
  const run = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [script, origin], { timeout: 240_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }));
  });
  assert.equal(run.code, 0, `the guest walk is red: ${run.stderr.split('\n').filter((l) => l.includes('GUEST WALK RED')).join(' | ') || run.stderr.slice(-600)}`);
  assert.match(run.stdout, /GUEST WALK: \d+ /, 'the walk printed its result line');
});

/**
 * Находка 5 ревью шага 37: маршрут гостя ПУБЛИЧНЫЙ, и каждый вызов пишет три строки в платформенные таблицы. Предел
 * выдачи — свойство демо: он назван числом, отвечает 429 и человеческим текстом, а не 500 и не молчанием.
 */
test('Р-160: выдача гостей ограничена и отказ назван словами', async () => {
  let issued = 0;
  let refused: { status: number; body: { error: { code: string; message: string } } } | null = null;
  // Предел — 60 в минуту; 61-й обязан получить отказ, а не сессию
  for (let i = 0; i < 61 && !refused; i++) {
    const r = await fetch(`${origin}/api/demo/guest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const body = JSON.parse(await r.text()) as { error: { code: string; message: string } };
    if (r.status === 200) issued += 1; else refused = { status: r.status, body };
  }
  assert.ok(refused, `предел выдачи гостей существует: выдано ${issued} подряд без отказа`);
  assert.equal(refused!.status, 429, 'отказ — «попробуйте позже», а не ошибка сервера');
  assert.equal(refused!.body.error.code, 'DEMO_BUSY');
  assert.match(refused!.body.error.message, /Gastzug|guest session/i, `отказ объяснён словами: ${refused!.body.error.message}`);
});
