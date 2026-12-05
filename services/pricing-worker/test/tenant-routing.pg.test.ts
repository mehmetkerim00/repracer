import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { AdapterCallContext, AdapterDependencies, ChannelAccountId, FieldWrite, TenantId } from '@repracer/channel-port';
import { verifyKauflandSignature } from '@repracer/kaufland-client';
import type { MemorySeedScope } from '@repracer/pricing-pipeline';
import { PgPricingStore, PgWriteQueueStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '@repracer/pricing-store-pg';
import { channelCredentialsProvider, credentialsFromFiles, pgAccountDirectory } from '@repracer/service-runtime';
import { createWriteDispatcher, DEFAULT_RETRY_POLICY } from '@repracer/write-dispatcher';
import { approved, commit, contextOf, engineCost } from '../../../packages/pricing-store-pg/test/drafts.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from '../../../packages/pricing-store-pg/test/isolated-db.ts';
import type { ObservedRequest } from '../../../tests/contract/src/harness/channel.ts';
import { SimulatedKauflandChannel } from '../../../tests/contract/src/simulator/kaufland-channel.ts';
import { loadWorkerConfig } from '../src/config.ts';
import { channelAdapters } from '../src/main.ts';

/**
 * Шаг 192.3 [Р-31]: запись тенанта A никогда не уходит через аккаунт канала или ключи тенанта B — даже когда диспетчер ОДИН на все тенанты
 * базы (обход очереди идёт ролью диспетчера по всем тенантам, шаг 192.2) и записи обоих тенантов уходят одновременно.
 *
 * Красный прогон шага 192.2 показал чужую запись в канале теста — это был стенд: тест отдавал диспетчеру одну подделку канала на любую пару
 * (тенант, аккаунт). Здесь проводка — ПРОИЗВОДСТВЕННАЯ, как в `startWorkerProcess`: `channelAdapters` точки входа, каталог аккаунтов
 * `pgAccountDirectory` (тенант из сообщения сверяется с базой под RLS), учётные данные — файлами по ссылке `credentials_ref` аккаунта,
 * настоящий адаптер и клиент Kaufland. Канал виден на границе HTTP (`fetch`): кто подписал запрос (HMAC ключами продавца) и какие unit в нём.
 * У каждого тенанта — свой аккаунт, свои ключи и свой продавец в модели канала. Данные синтетические.
 */

const KAUFLAND = 'https://sellerapi.kaufland.com/';
const TENANTS = [
  {
    name: 'A', tenantId: '10000000-0000-4000-8000-000000001931', accountId: '20000000-0000-4000-8000-000000001931',
    units: [931_001, 931_002, 931_003, 931_004], productBase: 9_310_000, priceMinor: 2010,
    credentialsRef: 'secret-ref:tenant-1931a', seller: { clientKey: 'syn-kfl-client-key-1931a', secretKey: 'syn-kfl-secret-key-1931a' },
  },
  {
    name: 'B', tenantId: '10000000-0000-4000-8000-000000001932', accountId: '20000000-0000-4000-8000-000000001932',
    units: [932_001, 932_002, 932_003, 932_004], productBase: 9_320_000, priceMinor: 2020,
    credentialsRef: 'secret-ref:tenant-1932b', seller: { clientKey: 'syn-kfl-client-key-1932b', secretKey: 'syn-kfl-secret-key-1932b' },
  },
] as const;
type TenantName = (typeof TENANTS)[number]['name'];

/** Запрос в канал глазами канала: чьими ключами подписан и каких unit касается */
interface SeenRequest { signedBy: TenantName | 'NOBODY'; method: string; path: string; units: number[]; startedMs: number; endedMs: number }

let db: IsolatedDatabase;
let appPool: PgPool;
let secretsDir = '';
const worlds = new Map<TenantName, SeededPricingWorld>();
const simulators = new Map<TenantName, SimulatedKauflandChannel>();
const seen: SeenRequest[] = [];
const violations: string[] = [];
const realFetch = globalThis.fetch;

function unitsOf(method: string, path: string, body: unknown): number[] {
  const one = /^\/v2\/units\/([0-9]+)$/.exec(path);
  if (one) return [Number(one[1])];
  if (method === 'POST' && path === '/v2/units/bulk' && Array.isArray(body)) return body.map((i: { id_unit?: number }) => Number(i.id_unit));
  return [];
}

/** Граница HTTP: продавец определяется ПОДПИСЬЮ запроса его ключами; ответ — модель канала этого продавца, с задержкой, чтобы запросы перекрывались */
async function kauflandEdge(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!rawUrl.startsWith(KAUFLAND)) return realFetch(input, init);
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
  const method = (init?.method ?? 'GET').toUpperCase();
  const rawBody = typeof init?.body === 'string' ? init.body : '';
  const url = new URL(rawUrl);
  let body: unknown;
  try { body = rawBody === '' ? undefined : JSON.parse(rawBody); } catch { body = rawBody; }
  const owner = TENANTS.find((t) => t.seller.clientKey === headers['shop-client-key']
    && verifyKauflandSignature({ method, uri: rawUrl, body: rawBody, timestamp: Number(headers['shop-timestamp']), secretKey: t.seller.secretKey }, headers['shop-signature'] ?? ''));
  const entry: SeenRequest = { signedBy: owner?.name ?? 'NOBODY', method, path: url.pathname, units: unitsOf(method, url.pathname, body), startedMs: Date.now(), endedMs: 0 };
  seen.push(entry);
  await new Promise((r) => setTimeout(r, 40));
  entry.endedMs = Date.now();
  if (!owner) return new Response(JSON.stringify({ type: 'about:blank', message: 'Unauthorized', errors: [] }), { status: 401, headers: { 'content-type': 'application/json' } });
  const request: ObservedRequest = { method, rawUrl, path: url.pathname, query: Object.fromEntries(url.searchParams.entries()), rawBody, body, headers };
  const result = simulators.get(owner.name)!.reply(request, Date.now());
  if ('violation' in result) {
    violations.push(`${owner.name}: ${result.violation}`);
    return new Response(JSON.stringify({ type: '/problems/contract-harness', message: 'not modelled', errors: [] }), { status: 418, headers: { 'content-type': 'application/json' } });
  }
  const { reply } = result;
  if (reply.kind === 'fault') throw new TypeError('fetch failed');
  const noBody = reply.status === 204 || reply.body === undefined;
  return new Response(noBody ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json', ...reply.headers } });
}

/** Конфигурация процесса — как в работе, значения синтетические (адаптеры читают из неё агента и ссылки приложений) */
function workerConfig() {
  const files: Record<string, string> = {
    '/run/secrets/app_pg_url': 'postgres://svc_app@db/repracer', '/run/secrets/dispatcher_pg_url': 'postgres://svc_dispatcher@db/repracer',
  };
  return loadWorkerConfig({
    REPRACER_KAFKA_BROKERS: 'redpanda-1:9092', REPRACER_APP_PG_URL_FILE: '/run/secrets/app_pg_url', REPRACER_DISPATCHER_PG_URL_FILE: '/run/secrets/dispatcher_pg_url',
    REPRACER_CHANNEL_SECRETS_DIR: secretsDir, REPRACER_KAUFLAND_FALLBACK_EMAIL: 'ops@example.invalid',
    REPRACER_AMAZON_APPLICATION_CREDENTIALS_REF: 'secret-ref:amazon-application', REPRACER_WORKER_HEARTBEAT: 'off',
  }, (p) => { const v = files[p]; if (v === undefined) throw new Error('no file'); return v; });
}

/** Зависимости адаптеров — ровно как в `startWorkerProcess`, без хранилища токенов (у Kaufland ключи — файлом) */
function processAdapters() {
  const alerts: string[] = [];
  const deps: AdapterDependencies = {
    accounts: pgAccountDirectory(appPool),
    credentials: channelCredentialsProvider({ files: credentialsFromFiles(secretsDir), vault: null, amazonApplication: null }),
    alerts: { raise: async (a) => { alerts.push(a.code); } },
    logger: { log: () => undefined },
    now: () => new Date().toISOString() as never,
  } as AdapterDependencies;
  return { adapterFor: channelAdapters(deps, workerConfig(), pgAccountDirectory(appPool)), alerts };
}

before(async () => {
  db = await createIsolatedDatabase('tenantrouting');
  appPool = db.pool('svc_app', 6);
  secretsDir = mkdtempSync(join(tmpdir(), 'repracer-channel-secrets-'));
  const nowIso = new Date().toISOString();
  for (const t of TENANTS) {
    const scopes = t.units.map((idUnit, i) => ({
      writeScopeId: `ws-${t.name}-${i}`, productId: `prod-${t.name}-${i}`, channelAccountId: t.accountId, marketplace: 'de',
      externalUnitId: String(idUnit), channelProductRef: String(t.productBase + i), condition: 'new', currency: 'EUR', basis: 'GROSS',
      pricingMode: 'ENGINE', cost: engineCost(), currentPriceMinor: 1850,
      strategy: { strategyId: 'st-fixed', version: 1, params: { type: 'FIXED', priceMinor: 2000 }, deadbandMinor: 0 },
      minPrice: { amountMinor: 1500, id: `min-${t.name}-${i}` }, maxPrice: { amountMinor: 2500, id: `max-${t.name}-${i}` },
    }) as MemorySeedScope);
    const world = await seedPricingWorld(appPool, {
      provisioningPool: db.pool('svc_provisioning', 1), adminPool: db.pool('svc_admin', 2), fixtureTenantId: t.tenantId,
      fixtureChannelAccountId: t.accountId, marketplaces: ['de'], clock: nowIso, seed: { scopes },
    });
    worlds.set(t.name, world);
    /**
     * Посев даёт каждому аккаунту одну и ту же ссылку `secret-ref:synthetic` — у двух тенантов были бы одни ключи, и тест не отличил бы
     * «ушло ключами A» от «ушло ключами B». Ссылка — своя у каждого аккаунта; значения сгенерированные, не ввод
     */
    assert.match(world.channelAccountId, /^[0-9a-f-]{36}$/);
    await db.superuser(`SET session_replication_role = replica;
      UPDATE tenant_data.channel_account SET credentials_ref = '${t.credentialsRef}' WHERE channel_account_id = '${world.channelAccountId}';`);
    writeFileSync(join(secretsDir, t.credentialsRef.replaceAll(':', '_')), JSON.stringify(t.seller), { mode: 0o600 });
    simulators.set(t.name, new SimulatedKauflandChannel({
      seed: t.productBase, webhookUrl: `https://hooks.example.invalid/kaufland/wh_tok_synthetic_${t.name}`,
      units: t.units.map((idUnit, i) => ({ idUnit, storefront: 'de', idOffer: `SYN-OFFER-${t.productBase + i}`, idProduct: t.productBase + i, listingPriceMinor: 1850, amount: 5 })),
      competitors: [], params: { buyBoxChanged: { delivered: false, debounceMs: 0, lossShare: 1 } },
    }, nowIso));
  }
  globalThis.fetch = kauflandEdge as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (secretsDir) rmSync(secretsDir, { recursive: true, force: true });
  await db?.drop();
});

test('step 192.3 [Р-31]: a write of tenant A never leaves through the account or the keys of tenant B — one dispatcher, writes of both tenants at once', async () => {
  const store = new PgPricingStore(appPool, { adminPool: db.pool('svc_admin', 2) });
  const queue = new PgWriteQueueStore(appPool, { scanPool: db.pool('svc_dispatcher', 2) });
  /** По записи на каждую единицу обоих тенантов ЖДЁТ в очереди: первая версия применена, вторая — новая цена тенанта */
  const waiting = new Map<string, { tenant: TenantName; tenantId: string; idUnit: number; channelWriteId: string }>();
  let writeOfA: FieldWrite | undefined;
  for (const t of TENANTS) {
    const world = worlds.get(t.name)!;
    for (const [i, idUnit] of t.units.entries()) {
      const ws = world.ids.dbId(`ws-${t.name}-${i}`);
      const first = await commit(store, world.tenantId, approved(await contextOf(store, world.tenantId, ws), 1900));
      const write = first.status === 'COMMITTED' ? first.decisions[0]!.write : undefined;
      assert.ok(write, `the first write of ${t.name}/${idUnit} is in flight`);
      writeOfA ??= t.name === 'A' ? write : undefined;
      const second = await commit(store, world.tenantId, approved(await contextOf(store, world.tenantId, ws), t.priceMinor));
      const queuedId = second.status === 'COMMITTED' ? (second.decisions[0] as { pendingWriteId?: string }).pendingWriteId : undefined;
      assert.ok(queuedId, `the second write of ${t.name}/${idUnit} waits in the queue`);
      await queue.recordOutcome(world.tenantId, write, { channelWriteId: write.channelWriteId, status: 'ACCEPTED', appliedImmediately: true } as never,
        new Date().toISOString() as never, DEFAULT_RETRY_POLICY);
      waiting.set(queuedId, { tenant: t.name, tenantId: world.tenantId, idUnit, channelWriteId: queuedId });
    }
  }

  // Один диспетчер на все тенанты базы — как в процессе; адаптеры — проводкой точки входа
  const { adapterFor, alerts } = processAdapters();
  const dispatcher = createWriteDispatcher({ store: queue, adapterFor, alerts: { raise: async (a) => { alerts.push(a.code); } }, now: () => new Date().toISOString() as never });
  const swept = await dispatcher.sweep({ pendingMinAgeMs: 0 });
  assert.ok(swept.due >= waiting.size, `one sweep took the writes of both tenants (due ${swept.due} of ${waiting.size})`);

  const writes = seen.filter((r) => r.method !== 'GET');
  const signedBy = (name: TenantName) => writes.filter((r) => r.signedBy === name).flatMap((r) => r.units).sort((a, b) => a - b);
  const state = () => JSON.stringify({ seen: seen.map((r) => [r.signedBy, r.method, r.path, r.units]), violations, alerts });
  assert.deepEqual(writes.filter((r) => r.signedBy === 'NOBODY').length, 0, `every write request is signed by the keys of one of the two sellers; ${state()}`);
  assert.deepEqual(signedBy('A'), [...TENANTS[0].units], `the keys of tenant A carried exactly the units of tenant A; ${state()}`);
  assert.deepEqual(signedBy('B'), [...TENANTS[1].units], `the keys of tenant B carried exactly the units of tenant B; ${state()}`);
  assert.deepEqual(violations, [], `each seller's channel knew every unit it was asked about; ${state()}`);
  // Одновременно: запрос одного продавца начался, пока шёл запрос другого — общий диспетчер отправлял обоих сразу
  const overlapped = writes.some((x) => writes.some((y) => x.signedBy !== y.signedBy && x.startedMs < y.endedMs && y.startedMs < x.endedMs));
  assert.ok(overlapped, `the writes of A and B were in the channel at the same time; ${state()}`);
  for (const w of waiting.values()) {
    const [row] = await db.rows<{ status: string }>(
      `SELECT status FROM tenant_data.channel_write WHERE channel_write_id = $1 UNION ALL SELECT final_status FROM tenant_data.channel_write_history WHERE channel_write_id = $1`, [w.channelWriteId]);
    assert.ok(row && row.status !== 'PENDING', `the waiting write of ${w.tenant}/${w.idUnit} was sent (${row?.status})`);
  }

  /**
   * Подделанная пара — тенант B с аккаунтом A (Р-31: тенант приходит в сообщении брокера и сверяется с базой). Кэш канала аккаунта у
   * `channelAdapters` уже прогрет обходом, поэтому сверку делает сам адаптер, открывая сессию: каталог под RLS тенанта B аккаунта A не видит.
   * Ни одного запроса в канал — ни ключами A, ни чьими-либо
   */
  assert.ok(writeOfA);
  const before = seen.length;
  const ctx: AdapterCallContext = {
    tenantId: worlds.get('B')!.tenantId as TenantId, channelAccountId: worlds.get('A')!.channelAccountId as ChannelAccountId,
    correlationId: 'step192.3:forged', deadline: new Date(Date.now() + 60_000).toISOString() as never,
  };
  const adapter = await adapterFor(ctx.tenantId, ctx.channelAccountId);
  const plan = await adapter.planDispatch(ctx, [writeOfA]);
  for (const batch of plan.batches) await adapter.dispatch(ctx, batch);
  assert.equal(seen.length - before, 0, 'a call naming tenant B with the account of tenant A reached the channel');
  // Кэш холодный — отказывает уже проводка процесса, до адаптера
  await assert.rejects(processAdapters().adapterFor(ctx.tenantId, ctx.channelAccountId), /ACCOUNT_UNUSABLE: NOT_FOUND/,
    'the process wiring refuses tenant B with the account of tenant A');
});
