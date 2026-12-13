import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { StockView } from '@repracer/console-model';
import type { BoundsIndexView, JobCreatedResponse, StandToken } from '../src/api-types.ts';
import { DIFF_ROWS_SHOWN, LIST_PAGE_DEFAULT, type BoundsDiffView, type BulkJobView, type ImportCheckView, type ProductListView, type StatusLineView, type StopPlan, type StopView, type StrategyPreviewView } from '@repracer/console-model';
import { STAND_AUDIENCE, STAND_ISSUER, type LiveWorld } from '@repracer/contract-tests/stand';
import { createAuthenticator, MemoryIdentityDirectory, staticJwks } from '@repracer/identity';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import { inTenant, seedPricingWorld, PgChannelConnectStore, PgPricingStore, type PgPool, type SeededPricingWorld } from '@repracer/pricing-store-pg';
import { PgStockStore } from '@repracer/pricing-store-pg';
import { createPricingPipeline, type MemorySeedScope } from '@repracer/pricing-pipeline';
import { KAUFLAND_DESCRIPTOR } from '@repracer/kaufland-adapter';
import { createIsolatedDatabase, type IsolatedDatabase } from '../../../packages/pricing-store-pg/test/isolated-db.ts';
import { createStandApi, createStandServer } from '../server/stand-server.ts';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BulkWorkerConfig } from '../server/bulk-worker.ts';
import { fetchFile, setAccessToken, setApiOrigin } from '../src/api.ts';
import { confirmQuantityWritesAsOwner, connectionsOnly } from './quantity-writes.ts';
import { calibrate, onReferenceRunner, REFERENCE_RUNNER_SECONDS, runnerFactor, type Calibration } from './runner-calibration.ts';

/**
 * Р-136 (шаг 29): живой прогон ВСЕХ операций продавца ЧЕРЕЗ КОНСОЛЬ на объёме целевого клиента — 10 000 офферов. Не вызов
 * хранилища: те же HTTP-запросы, которыми ходит браузер, с теми же телами и тем же разбором ответа. Шаг 28 показал, зачем это
 * нужно: импорт себестоимости не проходил через консоль (тело запроса 64 КиБ ≈ 2 180 строк), а живой прогон этого не видел,
 * потому что звал хранилище напрямую. Утверждается наблюдаемое: что продавец получает и сколько это стоит. Данные синтетические.
 */

const TENANT = '10000000-0000-4000-8000-000000000291';
const ACCOUNT = '20000000-0000-4000-8000-000000000291';
/** Каталог целевого клиента: столько офферов у продавца, ради которого написан импорт [Р-134] */
const OFFERS = 10_000;
/** Предел ответа, после которого экран продавца в браузере перестаёт быть полезным: 8 МБ — уже минуты разбора и прокрутки */
const RESPONSE_LIMIT_BYTES = 8 * 1024 * 1024;
/** Предел ожидания живого ЭКРАНА: дольше — продавец считает, что консоль зависла */
const SCREEN_LIMIT_SECONDS = 10;
/**
 * Предел РАБОТЫ фонового задания [Р-139, OQ-206 закрыт]. Шаг 29 держал это в синхронном запросе и мерил его тем же пределом,
 * что и нажатие; шаг 30 разделил: НАЖАТИЕ (создание задания) обязано укладываться в предел экрана, а работа идёт фоном и
 * измеряется отдельно. Число — с запасом к измеренному на раннере CI (17,3 с у импорта против 8,3 с на машине разработчика).
 * Экран различий по всему каталогу считается так же: это не нажатие, а работа по 10 000 предложениям.
 *
 * Число выросло с 45 до 120 секунд осознанно: задание правки границ считает различия ЗАНОВО и сверяет их с тем экраном, который
 * видел человек, — это удваивает работу по каталогу. Пока продавец не ждёт ответа, а видит ход, такая цена честности оправдана.
 *
 * Шаг 205: секунды — ОПОРНОГО раннера. Работа задания делится на коэффициент раннера (эталонная нагрузка этого раннера ÷ опорного,
 * `runner-calibration.ts`): на одном коде предпросмотр шёл в CI от 60 до 107 с, и предел в настенных секундах мерил раннер,
 * а не код. Число 120 не менялось. Экран (SCREEN_LIMIT_SECONDS) — обещание продавцу в настоящих секундах и не пересчитывается
 */
const APPLY_LIMIT_SECONDS = 120;
/** Шаг 205: калибровки раннера — до заданий (конец подготовки) и после них (последний тест) */
const calibrations: Calibration[] = [];
/** Коэффициент раннера: во сколько раз он медленнее опорного (бóльшая из калибровок) */
const factor = () => runnerFactor(calibrations);
/** Проба шага 205: остальные виды эталона */
const probeCalibrations: Array<Record<string, unknown>> = [];
/** Операции, у которых предел другой: продавец ждёт их сознательно, видя ход */
const BULK_APPLY = /\(задание целиком\)$/;
/** Скачивание готового файла [OQ-202] — не экран: его не разбирает браузер и не показывает страница */
const FILE_DOWNLOAD = /скачивание/;

let db: IsolatedDatabase;
let pool: PgPool;
let admin: PgPool;
let world: SeededPricingWorld;
let handle: ReturnType<typeof createStandApi>;
let server: Server;
let origin: string;
let owner: { authorization: string; cookie: string };
/** Вход одним паролем — второго фактора у сессии нет [OQ-209] */
let passwordOnly: { authorization: string; cookie: string };
const measured: Array<{ operation: string; seconds: number; bytes: number; status: number; note: string }> = [];

/**
 * Р-142 (шаг 31): ПЕРЕХОД ПО ССЫЛКЕ — не то же, что запрос страницы. Браузер, открывая адрес по ссылке, в новой вкладке или
 * скачивая по `download`, заголовок `Authorization` НЕ ШЛЁТ: токен поставщика живёт только в памяти страницы [Р-78]. Прогон,
 * который шлёт заголовок сам, этого не видит — так шаг 30 и объявил OQ-202 закрытым, хотя скачать файл было нельзя.
 */
/** Запрос от имени продавца, вошедшего одним паролем [OQ-209] */
async function callAsPasswordOnly(method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ status: number; text: string }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${origin}${url}`, {
    method,
    headers: { authorization: passwordOnly.authorization, cookie: passwordOnly.cookie, ...(payload ? { 'content-type': 'application/json' } : {}) },
    ...(payload === undefined ? {} : { body: payload }),
  });
  return { status: r.status, text: await r.text() };
}

async function browserNavigate(url: string): Promise<{ status: number; text: string }> {
  const r = await fetch(`${origin}${url}`, { headers: { cookie: owner.cookie }, redirect: 'manual' });
  return { status: r.status, text: await r.text() };
}

/**
 * Скачивание файла ТЕМ ЖЕ кодом, которым его берёт страница (`apps/console/src/api.ts`). Прогон не собирает запрос сам и
 * потому не может послать заголовок, которого страница не послала бы, — это и есть Р-142.
 */
async function consoleDownload(operation: string, path: string): Promise<{ fileName: string; contentType: string; bytes: number; text: string }> {
  const started = process.hrtime.bigint();
  const file = await fetchFile(path, 'de');
  const seconds = Math.round(Number(process.hrtime.bigint() - started) / 1e6) / 1000;
  measured.push({ operation, seconds, bytes: file.bytes.byteLength, status: 200, note: file.fileName });
  return { fileName: file.fileName, contentType: file.contentType, bytes: file.bytes.byteLength, text: Buffer.from(file.bytes).toString('utf8') };
}

/**
 * Р-139 (шаг 30): фоновый исполнитель — НАСТОЯЩИЙ отдельный процесс. Не поток теста: сценарий «процесс убит посреди
 * применения» проверяется убийством процесса, а не имитацией. Аренда короткая, чтобы возобновление наступало в пределах теста.
 */
const LEASE_SECONDS = 5;
let workerConfigPath = '';
const workers: ChildProcess[] = [];

function startWorker(): ChildProcess {
  const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning',
    fileURLToPath(new URL('../server/bulk-worker.ts', import.meta.url))], {
    env: { ...process.env, BULK_WORKER_CONFIG: workerConfigPath }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', (chunk: Buffer) => console.error('bulk-worker:', chunk.toString().trim()));
  workers.push(child);
  return child;
}

/**
 * Ждать, пока задание дойдёт до состояния, которое видит продавец на экране хода. Шаг 205: срок ожидания по умолчанию — защита
 * от зависания, а не предел работы (его судит последний тест в секундах опорного раннера): дважды предел работы на ЭТОМ раннере
 */
async function pollJob(jobId: string, until: (job: BulkJobView) => boolean, limitSeconds = Math.ceil(2 * APPLY_LIMIT_SECONDS * factor())): Promise<BulkJobView> {
  const deadline = Date.now() + limitSeconds * 1000;
  for (;;) {
    const r = await call('GET', api('jobs', jobId));
    assert.equal(r.status, 200, r.text);
    const job = JSON.parse(r.text) as BulkJobView;
    if (until(job)) return job;
    if (Date.now() > deadline) throw new Error(`bulk job ${jobId} stayed ${job.status}/${job.headline} for ${limitSeconds}s`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Массовая операция глазами продавца: он создаёт задание и смотрит на ход. Замеряется то, что он и ощущает, — СКОЛЬКО ЖДАЛ
 * ответа на нажатие и сколько шло само задание. Это два разных числа, и в этом весь смысл Р-139.
 */
async function runBulkOperation(operation: string, url: string, body: unknown, note = ''): Promise<BulkJobView> {
  const created = await measure<JobCreatedResponse>(`${operation} (создание задания)`, 'POST', url, body, note);
  assert.equal(created.status, 200, JSON.stringify(created.body).slice(0, 300));
  const started = process.hrtime.bigint();
  const job = await pollJob(created.body.jobId, (j) => j.status === 'SUCCEEDED' || j.status === 'FAILED');
  measured.push({
    operation: `${operation} (задание целиком)`, seconds: Math.round(Number(process.hrtime.bigint() - started) / 1e6) / 1000,
    bytes: 0, status: job.status === 'SUCCEEDED' ? 200 : 500, note: job.headline,
  });
  assert.equal(job.status, 'SUCCEEDED', `${operation}: ${job.error ?? job.headline}`);
  return job;
}

/** Шаг 99 [Р-224]: примерка файла импорта — задание; итог — экран примерки */
async function checkFile(operation: string, kind: string, body: Record<string, unknown>, note = ''): Promise<{ jobId: string; job: BulkJobView; view: ImportCheckView }> {
  const job = await runBulkOperation(operation, api('imports', 'check'), { kind, ...body }, note);
  return { jobId: job.jobId, job, view: (job.result as { view: ImportCheckView }).view };
}
const applyBody = (kind: string, checked: { jobId: string; view: ImportCheckView }) => ({ kind, checkJobId: checked.jobId, checkToken: checked.view.token, confirmed: true });

function scope(n: number): MemorySeedScope {
  return {
    writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: ACCOUNT, marketplace: 'de', externalUnitId: `SKU-${n}`, externalOfferId: `OFFER-${n}`,
    channelProductRef: `3729${String(n).padStart(6, '0')}`, condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'OFF', strategy: null,
    currentPriceMinor: 1900, minPrice: { amountMinor: 1000, id: `min-${n}` }, maxPrice: { amountMinor: 9000, id: `max-${n}` },
  };
}

const WORLD_ID = 'live/console/10k';
const api = (screen: string, param?: string, query = '') => `/api/worlds/${encodeURIComponent(WORLD_ID)}/${screen}${param ? `/${param}` : ''}${query}`;

/**
 * Один запрос браузера с замером: сколько ждал продавец и сколько байт приехало на экран. Запрос идёт ЧЕРЕЗ НАСТОЯЩИЙ HTTP-сервер
 * стенда — с пределом тела, разбором JSON и кодами ответа [Р-136]: вызов обработчика напрямую не увидел бы ни 413, ни битого JSON,
 * а именно на этом шаг 28 и споткнулся (ревью шага 29, находка 1).
 */
async function call(method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ status: number; text: string; requestBytes: number }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(`${origin}${url}`, {
    method,
    headers: { ...owner.authorization ? { authorization: owner.authorization } : {}, cookie: owner.cookie, ...(payload ? { 'content-type': 'application/json' } : {}) },
    ...(payload === undefined ? {} : { body: payload }),
  });
  return { status: r.status, text: await r.text(), requestBytes: payload === undefined ? 0 : Buffer.byteLength(payload, 'utf8') };
}

async function measure<T>(operation: string, method: 'GET' | 'POST', url: string, body?: unknown, note = ''): Promise<{ status: number; body: T; seconds: number; bytes: number }> {
  const started = process.hrtime.bigint();
  const r = await call(method, url, body);
  const seconds = Math.round(Number(process.hrtime.bigint() - started) / 1e6) / 1000;
  const parsed = (() => { try { return JSON.parse(r.text) as T; } catch { return null as unknown as T; } })();
  measured.push({ operation, seconds, bytes: Buffer.byteLength(r.text, 'utf8'), status: r.status, note: note || (r.requestBytes > 0 ? `запрос ${Math.round(r.requestBytes / 1024)} КБ` : '') });
  return { status: r.status, body: parsed, seconds, bytes: Buffer.byteLength(r.text, 'utf8') };
}

before(async () => {
  db = await createIsolatedDatabase('consolelive');
  pool = db.pool('svc_app', 4);
  admin = db.pool('svc_admin', 4);
  world = await seedPricingWorld(pool, {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: admin, fixtureTenantId: TENANT, fixtureChannelAccountId: ACCOUNT,
    marketplaces: ['de'], clock: new Date().toISOString(),
    seed: { scopes: Array.from({ length: OFFERS }, (_, i) => scope(i + 1)) },
  });
  const store = new PgPricingStore(pool, { adminPool: admin, bulkWorkerPool: db.pool('svc_bulk_worker', 2) });
  const stock = new PgStockStore({ adminPool: admin, stockPool: db.pool('svc_stock', 2) });
  const now = new Date().toISOString();
  // Канал в этом прогоне не трогается: остановки и стратегии идут в базу. Любой вызов адаптера — ошибка прогона, а не тишина
  const channel = new Proxy({ descriptor: KAUFLAND_DESCRIPTOR } as Record<string, unknown>, {
    get: (target, key) => (key in target ? target[key as string] : () => { throw new Error(`живой прогон консоли обратился к каналу: ${String(key)}`); }),
  }) as never;
  const pipeline = createPricingPipeline({ store: store as never, adapter: channel, alerts: { raise: async () => undefined }, logger: { log: () => undefined }, now: () => now as never });
  // Мир консоли поверх засеянной базы: тот же путь, что у стенда, но каталог — целевого размера
  const live: LiveWorld = {
    id: WORLD_ID, title: 'Каталог целевого клиента', description: '10 000 предложений одного аккаунта', tenantId: world.tenantId,
    accounts: [{ channelAccountId: world.channelAccountId, channel: 'KAUFLAND', marketplaces: ['de'], haltRelease: 'SAMPLE' }],
    identityTenantId: world.tenantId, membershipAlias: (id) => id, failures: [],
    store: store as never, stock, pipeline: pipeline as never, clock: { iso: () => now, nowMs: () => Date.parse(now) } as never,
    callContext: (channelAccountId) => ({
      tenantId: world.tenantId as never, channelAccountId: channelAccountId as never, correlationId: 'console-live', deadline: now,
    }),
    view: async (viewer, options) => ({
      id: WORLD_ID, title: 'Каталог целевого клиента', description: '10 000 предложений одного аккаунта', tenantId: world.tenantId,
      now, accounts: [{ channelAccountId: world.channelAccountId, channel: 'KAUFLAND', marketplaces: ['de'], haltRelease: 'SAMPLE' }],
      viewer: { ...viewer }, state: await store.readConsoleState(world.tenantId, now as never, options),
    }) as never,
  };
  // Вход: пользователь и членство — настоящие, из засеянной базы; поставщик identity — имитатор стенда [Р-78]
  const directory = new MemoryIdentityDirectory();
  directory.link({ issuer: STAND_ISSUER, subject: 'live-owner' }, world.userId);
  directory.addMembership(world.userId, { tenantId: world.tenantId, membershipId: world.ownerMembershipId, role: 'OWNER' });
  const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  handle = createStandApi([live], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory }),
    // OQ-209 (шаг 31): второй фактор — параметр входа, иначе прогон не отличает операцию, которая его требует, от остальных
    simulator: {
      token: (_a, options) => issuer.token('live-owner', { email: 'owner@example.invalid', amr: options?.secondFactor === false ? ['pwd'] : ['pwd', 'otp'] }),
      expiresInSeconds: 900,
    },
  }, {
    // Шаг 60 [Р-202]: экран подключений мира — аккаунт из базы; на нём владелец подтверждает запись количества
    connect: (worldId) => (worldId === WORLD_ID ? connectionsOnly(new PgChannelConnectStore(admin)) : null),
  });
  server = createStandServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  owner = { authorization: '', cookie: 'repracer_locale=de' };
  const token = await call('POST', '/api/stand-issuer/token?locale=de', { role: 'OWNER' });
  assert.equal(token.status, 200, token.text);
  owner = { authorization: `Bearer ${(JSON.parse(token.text) as StandToken).accessToken}`, cookie: 'repracer_locale=de' };
  // Тот же продавец, вошедший ОДНИМ ПАРОЛЕМ: им проверяется, что второй фактор действительно спрашивают [OQ-209]
  const weak = await call('POST', '/api/stand-issuer/token?locale=de', { role: 'OWNER', secondFactor: false });
  assert.equal(weak.status, 200, weak.text);
  passwordOnly = { authorization: `Bearer ${(JSON.parse(weak.text) as StandToken).accessToken}`, cookie: 'repracer_locale=de' };
  // Консольный клиент работает вне браузера: ему нужен адрес стенда и тот же токен, что лежит в памяти страницы [Р-142]
  setApiOrigin(origin);
  setAccessToken((JSON.parse(token.text) as StandToken).accessToken);

  /**
   * Настройки фонового процесса: база и описание мира. Карта псевдонимов здесь не нужна и её тут НЕТ: этот мир говорит теми же
   * идентификаторами, что и база, — как будет в работе. Мир, говорящий псевдонимами сценария, дал бы процессу другой каталог,
   * и применение отказало бы «план изменился»: ровно это и показал первый прогон.
   */
  const config: BulkWorkerConfig = {
    pgUrl: db.url('svc_app'), leaseSeconds: LEASE_SECONDS, progressEverySeconds: 1, idleMs: 100,
    worlds: [{
      descriptor: {
        id: WORLD_ID, title: 'Каталог целевого клиента', description: '10 000 предложений одного аккаунта', tenantId: world.tenantId,
        accounts: [{ channelAccountId: world.channelAccountId, channel: 'KAUFLAND', marketplaces: ['de'], haltRelease: 'SAMPLE' }],
      },
      now: now as never,
    }],
  };
  workerConfigPath = join(mkdtempSync(join(tmpdir(), 'repracer-bulk-')), 'worker.json');
  writeFileSync(workerConfigPath, JSON.stringify(config), 'utf8');
  startWorker();
  // Шаг 205: калибровка раннера — после посева, перед первым замером, на той же базе
  calibrations.push(await calibrate(pool));
  for (const kind of ['TABLE', 'TRIP'] as const) probeCalibrations.push({ when: 'before', kind, ...(await calibrate(pool, kind)) });
});

after(async () => {
  // Шаг 205: рядом с замерами — калибровки и коэффициент раннера; у работы заданий — и секунды опорного раннера
  console.log(JSON.stringify({
    offers: OFFERS, cpu: cpus()[0]?.model ?? null, cores: cpus().length, referenceRunnerSeconds: REFERENCE_RUNNER_SECONDS, calibrations, probeCalibrations, factor: calibrations.length > 0 ? Math.round(factor() * 1000) / 1000 : null,
    operations: measured.map((x) => (BULK_APPLY.test(x.operation) && calibrations.length > 0 ? { ...x, onReferenceRunner: onReferenceRunner(x.seconds, factor()) } : x)),
  }, null, 1));
  for (const child of workers) child.kill('SIGKILL');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.drop();
});

test('Р-136: список товаров и список границ — экраны, с которых продавец начинает', async () => {
  const products = await measure<ProductListView>('products (список товаров)', 'GET', api('products'));
  assert.equal(products.status, 200);
  // Р-136: экран отдаёт страницу, а итоги считает по всему каталогу — иначе «включено 3 из 50» вместо «3 из 10 000»
  assert.equal(products.body.rows.length, LIST_PAGE_DEFAULT, 'показана страница, а не весь каталог');
  assert.equal(products.body.totals.total, OFFERS, 'итоги — по всему каталогу');
  assert.deepEqual([products.body.page.from, products.body.page.to, products.body.page.total, products.body.page.hasNext], [1, LIST_PAGE_DEFAULT, OFFERS, true]);
  const second = await measure<ProductListView>('products (вторая страница)', 'GET', api('products', undefined, `?offset=${LIST_PAGE_DEFAULT}`));
  assert.equal(second.body.page.from, LIST_PAGE_DEFAULT + 1, 'вторая страница начинается там, где кончилась первая');
  assert.notDeepEqual(second.body.rows[0]!.unit.writeScopeId, products.body.rows[0]!.unit.writeScopeId);
  const tooBig = await call('GET', api('products', undefined, '?limit=5000'));
  assert.equal(tooBig.status, 400, 'страница больше предела — отказ, а не молчаливая выдача каталога');
  // Шаг 105 [Р-230]: колонки Buy Box, сортировка по доле и фильтр держателя — база считает их по всему каталогу; тот же предел экрана
  const sorted = await measure<ProductListView>('products (колонки Buy Box, сортировка по доле)', 'GET', api('products', undefined, '?bb=1&sort=share&dir=desc'));
  assert.equal(JSON.stringify([sorted.status, sorted.body.rows.length, sorted.body.page.total]), JSON.stringify([200, LIST_PAGE_DEFAULT, OFFERS]), 'the whole catalog is sorted, a page is shown');
  assert.ok(sorted.body.rows.every((r) => r.buybox !== undefined), 'the rows carry the Buy Box columns');
  const noData = await measure<ProductListView>('products (фильтр держателя, сортировка по разрыву)', 'GET', api('products', undefined, '?bb=1&holder=NO_DATA&sort=gap'));
  assert.equal(noData.status, 200);
  assert.equal(noData.body.matched, noData.body.page.total, 'the page counts the offers that match the filter');
  const bounds = await measure<BoundsIndexView>('bounds (список границ)', 'GET', api('bounds'));
  assert.equal(bounds.status, 200);
  assert.equal(bounds.body.items.length, LIST_PAGE_DEFAULT);
  assert.equal(bounds.body.page.total, OFFERS);
});

test('Р-136: остальные экраны продавца — лента, решения, отчёт об опасных изменениях, комплаенс', async () => {
  const feed = await measure('feed (лента цен, первая страница)', 'GET', api('feed'));
  assert.equal(feed.status, 200, JSON.stringify(feed.body).slice(0, 200));
  const decisions = await measure('decisions (список решений)', 'GET', api('decisions'));
  assert.equal(decisions.status, 200, JSON.stringify(decisions.body).slice(0, 200));
  const dangerous = await measure('dangerous (опасные изменения за 7 суток)', 'GET', api('dangerous', undefined, '?days=7'));
  assert.equal(dangerous.status, 200, JSON.stringify(dangerous.body).slice(0, 200));
  const compliance = await measure('compliance (проверка Omnibus по каталогу)', 'GET', api('compliance'));
  assert.equal(compliance.status, 200, JSON.stringify(compliance.body).slice(0, 200));
  const stop = await measure('stop (экран остановок)', 'GET', api('stop'));
  assert.equal(stop.status, 200, JSON.stringify(stop.body).slice(0, 200));
  // Шаг 146 (#34): строку состояния запрашивает каждый экран — на каталоге целевого клиента она в пределе экрана, и её число «требует
  // внимания» — ровно выборка Offers по её ссылке
  const status = await measure<StatusLineView>('status (строка состояния)', 'GET', api('status'));
  assert.equal(status.status, 200, JSON.stringify(status.body).slice(0, 200));
  const attention = await measure<ProductListView>('products (требует внимания)', 'GET', api('products', undefined, '?attention=ANY'));
  assert.equal(attention.status, 200, JSON.stringify(attention.body).slice(0, 200));
  assert.equal(attention.body.page.total, status.body.attention.count, 'the status line number is the Offers list it links to');
});

test('Р-136: импорт себестоимости целого каталога — файл продавца через HTTP', async () => {
  const lines = ['Artikelnummer;Einstandspreis;Währung', ...Array.from({ length: OFFERS }, (_, i) => `SKU-${i + 1};${9 + (i % 40)},${String(i % 100).padStart(2, '0')};EUR`)];
  const content = Buffer.from(lines.join('\r\n'), 'utf8').toString('base64');
  const checked = await checkFile('imports/check COSTS (примерка 10 000 строк)', 'COSTS', { fileName: 'kosten.csv', content },
    `файл ${Math.round(Buffer.byteLength(content) / 1024)} КБ в base64`);
  assert.deepEqual([checked.view.counts.changed, checked.view.counts.rejected], [OFFERS, 0]);
  const job = await runBulkOperation('imports/apply COSTS (применение 10 000 строк)', api('imports', 'apply'), applyBody('COSTS', checked));
  // Шаг 99 (E): скорость — лицом; время считает база от нажатия до фиксации
  assert.match(job.headline, /^Fertig: 10000 Zeilen in \d+(,\d)? s angewendet\.$/, job.headline);
});

test('Р-136: массовая правка границ всего каталога', async () => {
  const ids = Array.from({ length: OFFERS }, (_, i) => world.ids.dbId(`ws-${i + 1}`));
  const request = (writeScopeIds: readonly string[]) => ({ request: { writeScopeIds, min: { kind: 'PERCENT', bp: 500 } } });
  // Каталог выбирается флагом, а не списком: перечисление 10 000 идентификаторов — 381 КБ и отказ 413 (ревью шага 29, находка 1)
  const all = { request: { all: true, min: { kind: 'PERCENT', bp: 500 } } };
  const listed = await measure('bounds/plan (каталог списком идентификаторов)', 'POST', api('bounds', 'plan'), request(ids));
  assert.equal(listed.status, 413, 'перечислять каталог в теле запроса нельзя — и это видно продавцу как отказ, а не как успех');
  /**
   * Задача D шага 31: экран различий по каталогу — задание, и применение ССЫЛАЕТСЯ на него. Прежде задание применения считало
   * весь набор заново только ради сверки токена: работа по каталогу делалась дважды, 44 секунды вместо двадцати.
   */
  const wholePlan = await runBulkOperation('bounds/plan (весь каталог, 10 000)', api('bounds', 'plan'), all);
  const whole = (wholePlan.result as { view: BoundsDiffView }).view;
  const appliedAll = await runBulkOperation('bounds/apply (весь каталог, 10 000)', api('bounds', 'apply'),
    { planJobId: wholePlan.jobId, planToken: whole.planToken, confirmed: true });
  assert.deepEqual([appliedAll.total, appliedAll.done], [OFFERS, OFFERS], 'ход задания назван числом предложений каталога');
  /**
   * Р-144, OQ-209 (шаг 31): тот же продавец, вошедший ОДНИМ ПАРОЛЕМ. Массовую правку ему не дают, правку ОДНОГО предложения —
   * дают: рутинная операция не наследует требования массовой. Без входа без второго фактора прогон этой разницы не видел.
   */
  const massByWeak = await callAsPasswordOnly('POST', api('bounds', 'apply'),
    { planJobId: wholePlan.jobId, planToken: whole.planToken, confirmed: true });
  assert.equal(massByWeak.status, 403, `массовая правка без второго фактора: ${massByWeak.text.slice(0, 200)}`);
  assert.match(massByWeak.text, /MFA_REQUIRED/);
  const onePlan = await callAsPasswordOnly('POST', api('bounds', 'plan'), request(ids.slice(0, 1)));
  assert.equal(onePlan.status, 200, onePlan.text.slice(0, 200));
  const oneJob = await pollJob(JSON.parse(onePlan.text).jobId as string, (j) => j.status === 'SUCCEEDED' || j.status === 'FAILED');
  assert.equal(oneJob.status, 'SUCCEEDED', oneJob.error ?? '');
  const oneApply = await callAsPasswordOnly('POST', api('bounds', 'apply'),
    { planJobId: oneJob.jobId, planToken: (oneJob.result as { view: BoundsDiffView }).view.planToken, confirmed: true });
  assert.equal(oneApply.status, 200, `правка одного предложения второго фактора не требует: ${oneApply.text.slice(0, 200)}`);
  const oneDone = await pollJob(JSON.parse(oneApply.text).jobId as string, (j) => j.status === 'SUCCEEDED' || j.status === 'FAILED');
  assert.equal(oneDone.status, 'SUCCEEDED', oneDone.error ?? '');

  // Сколько стоит одна порция — это цена правки частями, если продавец выбрал не весь каталог
  const batchPlan = await runBulkOperation('bounds/plan (порция, 500)', api('bounds', 'plan'), request(ids.slice(0, 500)));
  await runBulkOperation('bounds/apply (порция, 500)', api('bounds', 'apply'),
    { planJobId: batchPlan.jobId, planToken: (batchPlan.result as { view: BoundsDiffView }).view.planToken, confirmed: true });
  // Экран различий показывает первые строки и итог по всем — иначе ответ на каталог был 4,2 МБ
  assert.equal(whole.rows.length, DIFF_ROWS_SHOWN);
  assert.deepEqual([whole.shown.rows, whole.shown.of, whole.summary.scopes], [DIFF_ROWS_SHOWN, OFFERS, OFFERS]);
});

test('Р-136: стратегия — предпросмотр, включение на каталог и снятие', async () => {
  const scopeIds = Array.from({ length: OFFERS }, (_, i) => world.ids.dbId(`ws-${i + 1}`));
  const draft = { name: 'Каталог целевого клиента', params: { type: 'FIXED', priceMinor: 1500 } };
  const listed = await measure('strategies/preview (каталог списком идентификаторов)', 'POST', api('strategies', 'preview'), { draft, writeScopeIds: scopeIds });
  assert.equal(listed.status, 413, 'перечисление каталога в теле запроса не проходит — стратегия выбирается флагом «все»');
  /**
   * OQ-201 (шаг 30): предпросмотр идёт по ВСЕМУ каталогу, а не по выборке 500 из 10 000. Выборка была ценой синхронного
   * ответа: решение считается по каждому предложению, и в один ответ это не помещалось. Теперь это задание.
   */
  const wholeJob = await runBulkOperation('strategies/preview (весь каталог, 10 000)', api('strategies', 'preview'), { draft, all: true });
  const whole = (wholeJob.result as { view: StrategyPreviewView }).view;
  assert.deepEqual([whole.sample.shown, whole.sample.total, whole.sample.text], [OFFERS, OFFERS, null], 'посчитан весь каталог, а не выборка');
  assert.deepEqual([whole.shown.rows, whole.shown.of], [50, OFFERS], 'на экран идут первые строки, итоги — по всем');
  assert.equal(whole.summary.changes + whole.summary.unchanged + whole.summary.rejected + whole.summary.notEvaluated, OFFERS,
    'итоги предпросмотра сходятся по всему каталогу');
  const assignedAll = await runBulkOperation('strategies (назначение на весь каталог, 10 000)', api('strategies'),
    { draft, all: true, previewJobId: wholeJob.jobId, previewToken: whole.previewToken, confirmed: true });
  assert.match(assignedAll.headline, new RegExp(`${OFFERS} Angeboten`), 'стратегия назначена всем предложениям каталога');

  // Цена работы по частям: предпросмотр и назначение на порцию — то, что делает продавец, выбравший часть каталога
  const batchIds = scopeIds.slice(0, 200);
  await runBulkOperation('strategies/preview (порция, 200)', api('strategies', 'preview'), { draft, writeScopeIds: batchIds });
  const unassigned = await measure('strategies/unassign (снятие, 200)', 'POST', api('strategies', 'unassign'), { writeScopeIds: batchIds, confirmed: true });
  assert.equal(unassigned.status, 200, JSON.stringify(unassigned.body).slice(0, 300));
});

test('Р-136: kill switch и снятие остановки', async () => {
  const plan = await measure<StopPlan>('stop/plan (предупреждение о последствиях)', 'POST', api('stop', 'plan'), { target: { kind: 'TENANT' } });
  assert.equal(plan.status, 200, JSON.stringify(plan.body).slice(0, 300));
  const stopped = await measure<{ stop: StopView }>('stop (остановка всех цен)', 'POST', api('stop'),
    { target: { kind: 'TENANT' }, note: 'живой прогон каталога', confirmed: true });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body).slice(0, 300));
  const stopId = stopped.body.stop.stops.active[0]?.stopId;
  assert.ok(stopId, 'остановка видна на экране');
  const resumed = await measure('stops/:id/resume (снятие остановки)', 'POST', api('stops', `${stopId}/resume`), { note: 'живой прогон', confirmed: true });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body).slice(0, 300));
});

test('Р-136: экспорт доказательной истории цен за 30 суток по всему каталогу', async () => {
  // Суточная свёртка цен [Р-21] за 30 суток по каждому предложению: 300 000 строк — столько истории у клиента через месяц работы
  const seeded = process.hrtime.bigint();
  // Суточную свёртку пишет только закрытие суток — с шага 195 роль repracer_purger, а не административный сервис и не
  // роль процесса планировщика: посев идёт от неё
  await db.asPurger(world.tenantId, async (tx) => {
    await tx.query(
      `INSERT INTO tenant_data.price_daily (tenant_id, write_scope_id, price_type, price_day, currency, price_basis,
                                            day_tz, min_amount_minor, max_amount_minor, first_amount_minor, first_accepted_at,
                                            last_amount_minor, last_accepted_at, change_count, min_floor_minor)
       SELECT $1, s.write_scope_id, 'REGULAR', d::date, s.currency, s.price_basis, 'Europe/Berlin',
              1800, 2000, 1900, d + interval '8 hours', 1950, d + interval '20 hours', 2, 1000
         FROM tenant_data.write_scope s
         CROSS JOIN generate_series((now() - interval '30 days')::date, (now() - interval '1 day')::date, interval '1 day') AS d
        WHERE s.tenant_id = $1 AND s.field = 'PRICE'`, [world.tenantId]);
  });
  const [count] = await inTenant(admin, world.tenantId, async (tx) => (await tx.query('SELECT count(*)::int AS n FROM tenant_data.price_daily')).rows);
  measured.push({ operation: 'посев истории цен (30 суток × каталог)', seconds: Math.round(Number(process.hrtime.bigint() - seeded) / 1e6) / 1000, bytes: 0, status: 0, note: `${count.n} суток цен` });
  /**
   * Границы периода берутся у БАЗЫ, а не у Node [Р-128]. Сутки сеются её `now()::date`, и при часовом поясе сервера, отличном от
   * UTC, дата Node расходится с датой базы часть суток — прогон краснел бы вечером и зеленел утром. Скрытого входа «время
   * суток» в проверке быть не должно (находка шага 29 — три таких прогона).
   */
  const [days] = await inTenant(admin, world.tenantId, async (tx) => (await tx.query(
    `SELECT (now() - interval '30 days')::date::text AS from_day, (now() - interval '1 day')::date::text AS to_day`)).rows);
  const to = days.to_day as string;
  const from = days.from_day as string;
  /**
   * OQ-202 (шаг 30): каталог целиком за 30 суток — 300 000 строк. Шаг 29 отвечал на это отказом, потому что 28 МБ в ответе
   * экрана бесполезны. Задание готовит файл в базе, и отказ больше не нужен: продавец скачивает готовое.
   */
  const whole = await runBulkOperation('compliance/evidence (30 суток, весь каталог)', api('compliance', 'evidence'),
    { from, to }, `${count.n} суток цен в базе`);
  assert.equal(whole.artifact!.rows, 300_000, 'выгружены все сутки всех предложений каталога');
  /**
   * Р-142 (шаг 31): файл забирается ТЕМ ЖЕ кодом, которым его берёт страница, и проверяется, что переход по ссылке на тот же
   * адрес БЕЗ заголовка не отдаёт файл. Два утверждения, а не одно: первое — что продавец файл получает, второе — что файл не
   * лежит открыто по адресу, на который может уйти ссылка.
   */
  const byLink = await browserNavigate(api('jobs', `${whole.jobId}/artifact`));
  assert.equal(byLink.status, 401, 'переход по ссылке без заголовка файл не отдаёт — и не отдаёт его никому постороннему');
  const download = await consoleDownload('compliance/evidence (скачивание файла клиентом консоли)', api('jobs', `${whole.jobId}/artifact`));
  assert.equal(download.contentType, 'text/csv');
  // Шаг 200 (#06): имя по общему правилу — «TMPrice_<пространство>_PriceEvidence_<с>_to_<по>»
  assert.match(download.fileName, /^TMPrice_[A-Za-z0-9-]+_PriceEvidence_\d{4}-\d{2}-\d{2}(_to_\d{4}-\d{2}-\d{2})?\.csv$/, `имя файла приходит от сервера, а не придумано экраном: ${download.fileName}`);
  // Файл — это файл, а не JSON: он не проходит через разбор экрана и не обязан помещаться в предел ответа экрана
  assert.ok(download.bytes > RESPONSE_LIMIT_BYTES, `файл доказательства на каталог: ${Math.round(download.bytes / 1024 / 1024)} МБ`);
  // Доказательство по одному предложению — так им и пользуются в споре
  const oneOffer = world.ids.dbId('ws-1');
  const single = await runBulkOperation('compliance/evidence (30 суток, одно предложение)', api('compliance', 'evidence'),
    { from, to, writeScopeId: oneOffer });
  assert.equal(single.artifact!.rows, 30, 'в выгрузке 30 суток истории одного предложения');
});

/**
 * Р-142 (шаг 31), задача A: ВСЁ, что продавец уносит файлом, проверяется одним и тем же способом — тем кодом, которым файл
 * берёт страница, и с проверкой, что по ссылке без заголовка файл не отдаётся. Шаг 30 проверил так одно доказательство
 * Omnibus; двух других файлов не существовало вовсе — экран показывал выдержку, и это и есть находка.
 */
test('Р-142: отчёт об импорте и выгрузка ленты цен — файлы, и берутся они как в браузере', async () => {
  // --- Отчёт примерки: КАЖДАЯ ошибочная строка с причиной, а не первые на экране (шаг 99: файл с ошибками не применяется вовсе)
  const rows = 2_000;
  const lines = ['Artikelnummer;Einstandspreis;Währung',
    // Половина строк ложится на каталог, половина — нет: именно их продавцу и надо чинить в своей выгрузке
    ...Array.from({ length: rows }, (_, i) => (i % 2 === 0 ? `SKU-${i + 1};12,50;EUR` : `NICHT-IM-KATALOG-${i};12,50;EUR`))];
  const checked = await checkFile('imports/check COSTS (отчёт примерки)', 'COSTS', { fileName: 'report.csv', content: Buffer.from(lines.join('\r\n'), 'utf8').toString('base64') });
  assert.ok(checked.job.artifact, 'у примерки с ошибочными строками есть файл отчёта');
  assert.equal(checked.job.artifact!.rows, rows / 2, 'в отчёте КАЖДАЯ ошибочная строка, а не примеры');
  assert.equal(checked.view.errors.length, 200, 'экран показывает первые 200');

  const reportByLink = await browserNavigate(api('jobs', `${checked.jobId}/artifact`));
  assert.equal(reportByLink.status, 401, 'отчёт примерки по ссылке без заголовка не отдаётся');
  const report = await consoleDownload('imports (скачивание отчёта примерки клиентом консоли)', api('jobs', `${checked.jobId}/artifact`));
  assert.equal(report.contentType, 'text/csv');
  // Имя файла продавец видит в своих «Загрузках»: расширение исходной выгрузки не удваивается (`report.csv.csv`)
  // Шаг 200 (#06): «TMPrice_<пространство>_UnitCostsImportErrors_<имя загруженного файла>»
  assert.match(report.fileName, /^TMPrice_[A-Za-z0-9-]+_UnitCostsImportErrors_report\.csv$/, `имя файла отчёта: ${report.fileName}`);
  const reportLines = report.text.trim().split('\n');
  assert.equal(reportLines[0], 'line,sku,column,problem,problem_text');
  assert.equal(reportLines.length, checked.view.counts.rejected + 1, 'строк в файле столько же, сколько названо на ЭКРАНЕ примерки');
  assert.ok(reportLines[1]!.includes('NOT_FOUND'), `причина названа у каждой строки: ${reportLines[1]}`);

  /**
   * Выгрузка ленты цен: здесь измеряется ПУТЬ — нажатие, работа задания и скачивание тем же клиентом, что у страницы. Строк в
   * ленте этого мира нет и быть не может: цена пишется только по одобренному решению, а канал в живом прогоне консоли не
   * трогается [Р-136]. Поэтому СОДЕРЖИМОЕ файла проверяется там, где записи есть, — на мирах стенда
   * (`console.pg.test.ts`), и утверждение «в файле столько же, сколько на экране» стоит именно там (находка 2 ревью шага 31).
   */
  const feed = await measure<{ page: { total: number } }>('feed (лента, первая страница)', 'GET', api('feed'));
  assert.equal(feed.status, 200, JSON.stringify(feed.body).slice(0, 200));
  // Шаг 104 [Р-229]: выгрузка ленты — общей кнопкой «Export» экрана Price changes
  const feedJob = await runBulkOperation('exports (вся лента файлом)', api('exports'), { screen: 'price-changes', format: 'csv', query: {} });
  assert.equal(feedJob.artifact!.rows, feed.body.page.total, 'в файле столько записей, сколько лента насчитала по всему окну');

  const feedByLink = await browserNavigate(api('jobs', `${feedJob.jobId}/artifact`));
  assert.equal(feedByLink.status, 401, 'выгрузка ленты по ссылке без заголовка не отдаётся');
  const feedFile = await consoleDownload('exports (скачивание клиентом консоли)', api('jobs', `${feedJob.jobId}/artifact`));
  assert.equal(feedFile.text.trim().split('\n')[0], 'time,write_id,decision_id,channel,storefront,sku,offer,color,price_from,price_to,currency,change_percent,status,source,reason');
  // Шаг 200 (#06): «TMPrice_<пространство>_PriceChanges_AllKept_to_<дата>» — выгрузка без периода экрана берёт всё хранимое окно
  assert.match(feedFile.fileName, /^TMPrice_[A-Za-z0-9-]+_PriceChanges_AllKept_to_\d{4}-\d{2}-\d{2}\.csv$/, 'имя файла говорит о рабочем пространстве, экране и периоде');
});

/**
 * OQ-199 (шаг 30, задача G): объявленный предел импорта — 200 000 строк (`row_count <= 200000`, 0103), и до сих пор он был
 * ЧИСЛОМ БЕЗ ЗАМЕРА. Измеряется то, что растёт с числом строк ФАЙЛА: чтение, сопоставление колонок и поиск предложения по
 * ключу. Применение растёт с числом СОПОСТАВЛЕННЫХ строк, а их не может быть больше каталога — оно измерено отдельно.
 */
test('OQ-199: предел импорта в 200 000 строк — замер разбора и сопоставления', async () => {
  const ROWS = 200_000;
  // Первые 10 000 строк ложатся на каталог, остальные 190 000 — нет: так видно цену поиска ключа, которого в каталоге нет
  const lines = ['Artikelnummer;Einstandspreis;Währung',
    ...Array.from({ length: ROWS }, (_, i) => `SKU-${i + 1};${9 + (i % 40)},${String(i % 100).padStart(2, '0')};EUR`)];
  const content = Buffer.from(lines.join('\r\n'), 'utf8').toString('base64');
  const checked = await checkFile('imports/check COSTS (200 000 строк, предел базы)', 'COSTS', { fileName: 'limit.csv', content },
    `файл ${Math.round(Buffer.byteLength(content) / 1024 / 1024)} МБ в base64`);
  assert.equal(checked.view.counts.changed, OFFERS, 'к изменению — только строки каталога');
  assert.equal(checked.view.counts.total, ROWS, 'разобраны все строки файла: ошибочные названы, а не потеряны');
  assert.equal(checked.view.counts.rejected, ROWS - OFFERS);
  /**
   * Предел объявлен базой и должен быть достижим. Шаг 99: примерка — задание [Р-139], и мерится она пределом работы, а не экрана:
   * продавец смотрит на ход, а не ждёт ответа
   */
  const measuredCheck = measured.find((x) => x.operation.startsWith('imports/check COSTS (200 000 строк') && x.operation.endsWith('(задание целиком)'))!;
  const checkOnReference = onReferenceRunner(measuredCheck.seconds, factor());
  assert.ok(checkOnReference < APPLY_LIMIT_SECONDS,
    `примерка 200 000 строк: ${checkOnReference} с опорного раннера (${measuredCheck.seconds} с здесь, раннер ×${factor().toFixed(2)}) при пределе работы ${APPLY_LIMIT_SECONDS} с`);
});

/**
 * Р-139, Р-134: процесс убит ПОСРЕДИ применения. Это главный вопрос шага: продавец нажал «применить», а процесс умер — что он
 * видит и что осталось в базе. Ответ обязан быть один: в базе не осталось НИЧЕГО, экран говорит это словами, а задание
 * начинается заново и доходит до конца. Процесс здесь настоящий и убивается по-настоящему (SIGKILL): прерывание применения
 * посередине нельзя изобразить, его можно только устроить.
 */
test('Р-139: процесс убит на половине применения — в базе ничего, задание возобновляется и доходит до конца', async () => {
  // Своя себестоимость: по ней видно, применился импорт или нет. Значение отличается от всех прежних прогонов
  const marker = 777;
  const lines = ['Artikelnummer;Einstandspreis;Währung', ...Array.from({ length: OFFERS }, (_, i) => `SKU-${i + 1};${marker},00;EUR`)];
  const checked = await checkFile('imports/check COSTS (перед убийством процесса)', 'COSTS', { fileName: 'kill.csv', content: Buffer.from(lines.join('\r\n'), 'utf8').toString('base64') });
  assert.equal(checked.view.counts.changed, OFFERS);

  const costsWithMarker = async () => {
    const [row] = await inTenant(admin, world.tenantId, async (tx) => (await tx.query(
      'SELECT count(*)::int AS n FROM tenant_data.cost_profile WHERE tenant_id = $1 AND purchase_cost_minor = $2', [world.tenantId, marker * 100])).rows);
    return row.n as number;
  };
  assert.equal(await costsWithMarker(), 0, 'до задания этой себестоимости в базе нет');

  const created = await call('POST', api('imports', 'apply'), applyBody('COSTS', checked));
  assert.equal(created.status, 200, created.text.slice(0, 300));
  const jobId = (JSON.parse(created.text) as JobCreatedResponse).jobId;

  // Ждём, пока задание дойдёт до применения, и убиваем процесс ровно там. Шаг 99.1: применение импорта — одна транзакция, экран
  // в этой фазе говорит «в одном заходе» и крутит спиннер; ждём саму фазу, а не слово строки (CI 99.1 краснел на прежнем ожидании)
  const applying = await pollJob(jobId, (j) => j.status === 'RUNNING' && j.indeterminate);
  assert.equal(applying.headline, `${OFFERS} Zeilen werden in einem Zug angewendet — bis alle geschrieben sind, ändert sich nichts…`);
  assert.equal(applying.effect, 'In der Datenbank ist noch nichts geändert: der Vorgang wird vollständig oder gar nicht angewendet.');
  /**
   * Убийство должно прийтись на ОТКРЫТУЮ транзакцию применения, иначе «в базе ничего» верно и тогда, когда она ещё не
   * начиналась, — утверждение слабее заявленного поведения [Р-94, находка 14 ревью шага 30]. Спрашиваем у самой базы, идёт ли
   * прямо сейчас транзакция роли исполнителя по этому тенанту.
   */
  const applyingInDb = async () => {
    const [row] = await inTenant(admin, world.tenantId, async (tx) => (await tx.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name = 'repracer-bulk-svc_admin' AND state = 'idle in transaction' OR
              application_name = 'repracer-bulk-svc_admin' AND state = 'active'`)).rows);
    return row.n as number;
  };
  const deadline = Date.now() + 30_000;
  while (await applyingInDb() === 0) {
    if (Date.now() > deadline) throw new Error('транзакция применения не началась — убивать нечего');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const victim = workers[workers.length - 1]!;
  victim.kill('SIGKILL');
  await new Promise<void>((resolve) => victim.once('exit', () => resolve()));

  // Что видит продавец: аренда истекла — экран говорит «прервано», и говорит, что в базе ничего не изменено
  const interrupted = await pollJob(jobId, (j) => j.status === 'INTERRUPTED', LEASE_SECONDS * 4);
  assert.equal(interrupted.headline, 'Der Vorgang wurde unterbrochen und beginnt von vorn.');
  assert.equal(interrupted.effect, 'Der Prozess ist mitten im Anwenden ausgefallen. In der Datenbank ist nichts geändert — der Vorgang beginnt von vorn.');
  // Что осталось в базе: ничего. Применение — одна транзакция [Р-134], и убитый процесс её не завершил
  assert.equal(await costsWithMarker(), 0, 'половины применения в базе нет');

  // Новый процесс подбирает брошенное задание и доводит его до конца — со второй попытки
  startWorker();
  const finished = await pollJob(jobId, (j) => j.status === 'SUCCEEDED' || j.status === 'FAILED');
  assert.equal(finished.status, 'SUCCEEDED', finished.error ?? finished.headline);
  assert.equal(finished.attempts >= 2, true, `задание бралось заново: попыток ${finished.attempts}`);
  assert.equal(finished.effect, 'Die Änderungen stehen vollständig in der Datenbank.');
  assert.equal(await costsWithMarker(), OFFERS, 'после возобновления применён ВЕСЬ каталог, а не остаток');
});

/**
 * Р-153 (шаг 35): экраны остатков на каталоге целевого клиента. Файл остатков на 10 000 строк — заданием; включение
 * синхронизации создаёт 10 000 единиц записи остатка и 10 000 записей в канал одним нажатием; экран остатков и список
 * расхождений отвечают страницей и агрегатом. Канал в этом прогоне не трогается: записи остаются ждущими, и экран так и говорит.
 */
test('Р-153: остатки на 10 000 предложений — файл, включение синхронизации, экран и расхождения', async () => {
  const path = await measure<{ path: string }>('onboarding/path (остатки + репрайсинг)', 'POST', api('onboarding', 'path'), { path: 'STOCK_AND_PRICING' });
  assert.equal(path.status, 200, JSON.stringify(path.body));
  const source = await measure<{ stockSourceId: string; apiKey: string | null }>('stock/sources (внутренний пул)', 'POST', api('stock', 'sources'), { mode: 'INTERNAL_POOL', name: 'Zentrallager' });
  assert.equal(source.status, 200, JSON.stringify(source.body));
  const lines = ['Artikelnummer;Bestand', ...Array.from({ length: OFFERS }, (_, i) => `SKU-${i + 1};${(i * 7) % 50}`)];
  const content = Buffer.from(lines.join('\r\n'), 'utf8').toString('base64');
  const checked = await checkFile('imports/check STOCK (10 000 строк)', 'STOCK', { fileName: 'bestand.csv', content, stockSourceId: source.body.stockSourceId }, `файл ${Math.round(Buffer.byteLength(content) / 1024)} КБ в base64`);
  // Товаров с нулевым остатком движение не создаёт: строка «0» у пустого пула ничего не меняет
  const zeros = Array.from({ length: OFFERS }, (_, i) => (i * 7) % 50).filter((q) => q === 0).length;
  assert.deepEqual([checked.view.counts.changed, checked.view.counts.unchanged, checked.view.counts.rejected], [OFFERS - zeros, zeros, 0], JSON.stringify(checked.view.counts));
  const imported = await runBulkOperation('imports/apply STOCK (10 000 строк)', api('imports', 'apply'), applyBody('STOCK', checked));
  assert.match(imported.headline, new RegExp(`^Fertig: ${OFFERS - zeros} Zeilen in \\d+(,\\d)? s angewendet\\.$`), imported.headline);
  // Шаг 60 [Р-202]: запись количества — после подтверждения владельца на экране подключений, как у продавца
  await confirmQuantityWritesAsOwner((method, url, body) => measure(`connections ${method}`, method, url, body), api('connections'), world.channelAccountId);
  const enabledJob = await runBulkOperation('stock/enable (10 000 единиц)', api('stock', 'enable'), { channelAccountId: world.channelAccountId, bufferUnits: 1, maxQuantity: null, minQuantityToList: 0 });
  const enabled = (enabledJob.result as { view: { scopes: number; created: number; writes: number } }).view;
  assert.deepEqual([enabled.scopes, enabled.created, enabled.writes], [OFFERS, OFFERS, OFFERS]);
  const stock = await measure<StockView>('stock (первая страница)', 'GET', api('stock'));
  assert.equal(stock.status, 200);
  assert.deepEqual([stock.body.summary.products, stock.body.summary.synced, stock.body.summary.pendingWrites, stock.body.rows.length], [OFFERS, OFFERS, OFFERS, 50]);
  assert.ok(stock.body.rows.every((r) => r.channels.length === 1 && r.channels[0]!.syncEnabled && r.channels[0]!.published === Math.max(0, r.available - 1)), 'у каждой строки — единица канала с посчитанным количеством');
  const last = await measure<StockView>('stock (последняя страница)', 'GET', api('stock', undefined, '?offset=9950&limit=50'));
  assert.equal(last.body.rows.length, 50);
  const divergences = await measure<{ items: unknown[] }>('stock/divergences', 'GET', api('stock', 'divergences'));
  assert.deepEqual(divergences.body.items, [], 'записи ждут отправки — расхождений ещё нет');
  const onboarding = await measure<{ steps: Array<{ step: string; done: boolean }> }>('onboarding (после остатков)', 'GET', api('onboarding'));
  assert.deepEqual(onboarding.body.steps.filter((x) => x.step.startsWith('STOCK')).map((x) => x.done), [true, true], 'оба шага остатков выведены из данных как сделанные');
});

test('Р-136: ни одна операция консоли не выходит за пределы живого экрана', async () => {
  // Шаг 205: вторая калибровка — после всех заданий; раннер, замедлившийся к концу прогона, не делает честную работу красной
  calibrations.push(await calibrate(pool));
  for (const kind of ['TABLE', 'TRIP'] as const) probeCalibrations.push({ when: 'after', kind, ...(await calibrate(pool, kind)) });
  // Пределы — про ЗАПРОСЫ продавца. Посев данных прогона (status 0) в них не входит: это подготовка, а не экран
  const requests = measured.filter((x) => x.status > 0);
  assert.ok(requests.length >= 20, `замерены все операции продавца: ${requests.length}`);
  /**
   * Шаг 205: работа задания судится в секундах ОПОРНОГО раннера — эталонная нагрузка нашего кода не исполняет, поэтому код вдвое
   * медленнее даёт вдвое больше и здесь; экран — в настоящих секундах
   */
  const slow = requests.filter((x) => (BULK_APPLY.test(x.operation) ? onReferenceRunner(x.seconds, factor()) > APPLY_LIMIT_SECONDS : x.seconds > SCREEN_LIMIT_SECONDS));
  const heavy = requests.filter((x) => x.bytes > RESPONSE_LIMIT_BYTES && !FILE_DOWNLOAD.test(x.operation));
  assert.deepEqual(slow.map((x) => (BULK_APPLY.test(x.operation)
    ? `${x.operation}: ${onReferenceRunner(x.seconds, factor())} с опорного раннера (${x.seconds} с здесь, раннер ×${factor().toFixed(2)})`
    : `${x.operation}: ${x.seconds} с`)), [], 'экран отвечает за разумное время, задание — за время работы');
  assert.deepEqual(heavy.map((x) => `${x.operation}: ${Math.round(x.bytes / 1024)} КБ`), [], 'ответ экрана помещается в браузер');
  /**
   * Р-139: смысл шага — НАЖАТИЕ стало дешёвым. Утверждается это прямо: ни одно создание задания не ждёт дольше экрана, и
   * самая долгая работа заметно дольше самого долгого нажатия — иначе разделение было бы формальным.
   */
  const presses = requests.filter((x) => x.operation.includes('(создание задания)'));
  const jobs = requests.filter((x) => x.operation.includes('(задание целиком)'));
  assert.ok(presses.length >= 4 && jobs.length >= 4, `замерены все четыре массовые операции: ${presses.length}/${jobs.length}`);
  const slowestPress = Math.max(...presses.map((x) => x.seconds));
  assert.ok(slowestPress <= SCREEN_LIMIT_SECONDS, `самое долгое нажатие: ${slowestPress} с`);
  assert.ok(Math.max(...jobs.map((x) => x.seconds)) > slowestPress, 'работа действительно ушла в фон, а не осталась в запросе');
});
