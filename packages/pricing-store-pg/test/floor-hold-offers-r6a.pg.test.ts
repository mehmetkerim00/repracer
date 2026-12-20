import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AdapterCallContext, ChannelAdapter, CompetitorSnapshot, FieldWrite } from '@repracer/channel-port';
import { createPricingPipeline, type MemorySeedScope } from '@repracer/pricing-pipeline';
import { createPool, inTenant, PgPricingStore, PgShadowStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '../src/index.ts';
import { engineCost } from './drafts.ts';
import { createIsolatedDatabase, requireEnv, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг R6a (трек R, решение владельца 2026-12-20): удержания пола считаются по ПРЕДЛОЖЕНИЯМ, а не по товарам — консоль везде говорит
 * «offers» (Protections, Overview, Shadow mode). До шага `platform.floor_hold_totals` считала `count(DISTINCT product_id)`: у товара на
 * двух витринах два удержания давали «1 SKU». Здесь у товара prod-1 два предложения (kaufland.de и kaufland.at), у prod-2 — одно: три
 * удержания на трёх предложениях двух товаров — счёт по предложениям (3) ≠ счёту по товарам (2). Функция правится только CREATE OR
 * REPLACE (столбец результата прежний — `skus`), данные не трогаются. План под RLS (класс шагов 217.2 и 217.4): счёт по предложениям не
 * читает таблиц, эпизоды окна — диапазоном индекса (тенант, время намерения). Данные синтетические
 */
const ACCOUNT = '20000000-0000-4000-8000-0000000006a0';
const TENANT = '10000000-0000-4000-8000-0000000006a0';
const HOUR = 3_600_000;
const START = Date.now() - 30 * HOUR;
let clock = START;
const iso = (ms: number) => new Date(ms).toISOString();
const now = () => iso(clock);

const BEAT = { strategyId: 'st-beat', version: 1, params: { type: 'BEAT_LOWEST', undercutMinor: 1, scope: 'VISIBLE_TOP_N', compareLanded: false, atBound: 'CAP' }, deadbandMinor: 0 } as const;
/** Предложение: товар, витрина и номер; у Kaufland ссылка товара общая для витрин, единица записи — своя [Р-35] */
const OFFERS = [{ n: 1, product: 'prod-1', marketplace: 'de' }, { n: 2, product: 'prod-1', marketplace: 'at' }, { n: 3, product: 'prod-2', marketplace: 'de' }] as const;
function scope(o: (typeof OFFERS)[number]): MemorySeedScope {
  return {
    writeScopeId: `ws-${o.n}`, productId: o.product, channelAccountId: ACCOUNT, marketplace: o.marketplace, externalUnitId: String(6600 + o.n),
    channelProductRef: o.product === 'prod-1' ? '66001' : '66002', condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', strategy: BEAT,
    cost: engineCost(), currentPriceMinor: 1950, minPrice: { amountMinor: 1000, id: `min-${o.n}` }, maxPrice: { amountMinor: 3000, id: `max-${o.n}` },
  };
}

let db: IsolatedDatabase;
let pool: PgPool;
let admin: PgPool;
let observer: PgPool;
let world: SeededPricingWorld;
let store: PgPricingStore;

const adapter = {
  descriptor: { channel: 'KAUFLAND', scheduledRecomputeSeconds: 900, competitorSources: [{ source: 'KAUFLAND_BUYBOX', kind: 'PULL', completeness: { kind: 'TOP_N', n: 10 },
    conditions: ['new'], hasBuyboxWinner: true, hasBuyboxPrice: true, hasFulfilment: true, hasOwnRank: true, hasShipping: true, typicalStalenessSeconds: null, availability: 'AVAILABLE', role: 'PRIMARY' }] },
  async planDispatch(_ctx: unknown, writes: readonly FieldWrite[]) {
    return { batches: writes.map((w) => ({ batchId: `b:${w.channelWriteId}`, operation: 'TEST', items: [w], budgetCharges: [], requestCount: 1 })), rejected: [] };
  },
  async dispatch(_ctx: unknown, batch: { batchId: string; items: FieldWrite[] }) {
    return { batchId: batch.batchId, outcomes: batch.items.map((w) => ({ channelWriteId: w.channelWriteId, status: 'ACCEPTED', appliedImmediately: true })), attemptsMade: 1 };
  },
  async readBack() { return { observations: [], failures: [] }; },
} as unknown as ChannelAdapter;
const eur = (amountMinor: number) => ({ amountMinor, currency: 'EUR', basis: 'GROSS' as const });
const market = (o: (typeof OFFERS)[number], competitor: number): CompetitorSnapshot => ({
  marketplace: o.marketplace, channelProductRef: o.product === 'prod-1' ? '66001' : '66002', condition: 'new', source: 'KAUFLAND_BUYBOX', observedAt: now() as never,
  completeness: { kind: 'TOP_N', n: 10 }, buybox: { price: eur(competitor), isSelf: false, shipping: eur(0), sellerRef: 'Harbor Goods' },
  offers: [{ rank: 1, sellerRef: 'Harbor Goods', isSelf: false, price: eur(competitor), shipping: eur(0), totalPrice: eur(competitor), holdsBuyBox: true },
    { rank: 2, isSelf: true, price: eur(1950), shipping: eur(0), totalPrice: eur(1950) }],
});

before(async () => {
  requireEnv('REPRACER_PG_ADMIN_URL');
  db = await createIsolatedDatabase('r6a');
  pool = db.pool('svc_app');
  admin = db.pool('svc_admin', 2);
  const url = new URL(process.env.REPRACER_PG_ADMIN_URL!); url.pathname = `/${db.name}`;
  observer = createPool(url.toString(), { max: 1, applicationName: 'repracer-r6a-observer' });
  const scheduler = db.pool('svc_scheduler', 1);
  for (let ms = START - 24 * HOUR; ms <= Date.now() + 24 * HOUR; ms += 24 * HOUR) await scheduler.query('SELECT maintenance.ensure_partitions($1::timestamptz)', [iso(ms)]);
  world = await seedPricingWorld(pool, { provisioningPool: db.pool('svc_provisioning', 1), adminPool: admin, writeMode: 'SHADOW',
    fixtureTenantId: TENANT, fixtureChannelAccountId: ACCOUNT, marketplaces: ['de', 'at'], clock: iso(START - HOUR), seed: { scopes: OFFERS.map(scope) } });
  store = new PgPricingStore(pool, { adminPool: admin });
  // Каждое предложение — одно удержание пола: конкурент ниже пола 10.00
  const p = createPricingPipeline({ store, adapter, alerts: { raise: async () => undefined }, logger: { log: () => undefined }, now: () => now() as never });
  const ctx = (): AdapterCallContext => ({ tenantId: world.tenantId as never, channelAccountId: world.ids.dbId(ACCOUNT) as never, correlationId: 'r6a', deadline: iso(Date.now() + 60_000) as never });
  for (const [i, o] of OFFERS.entries()) {
    clock = START + i * 60_000;
    await p.processSnapshot(ctx(), market(o, 900));
  }
});
after(async () => {
  await observer?.end();
  await db?.drop();
});

test('step R6a (track R): floor holds are counted by offers — a product on two storefronts is two offers, not one SKU', async () => {
  const since = iso(START - HOUR);
  const until = iso(Date.now() + HOUR);
  const { rows: [t] } = await observer.query(`SELECT events, skus FROM platform.floor_hold_totals($1, $2::timestamptz, $3::timestamptz, true)`, [world.tenantId, since, until]);
  const { rows: [byProduct] } = await observer.query(
    `SELECT count(DISTINCT ws.product_id)::int AS products FROM platform.floor_hold_episodes($1, $2::timestamptz, $3::timestamptz, true) e
       JOIN tenant_data.write_scope ws ON ws.tenant_id = $1 AND ws.write_scope_id = e.write_scope_id`, [world.tenantId, since, until]);
  assert.equal(byProduct.products, 2, 'the world: three holds on two products');
  assert.deepEqual({ events: Number(t.events), offers: Number(t.skus) }, { events: 3, offers: 3 }, 'three holds on three offers (the result column keeps its name)');
  // Экран тени и Protections — те же числа
  const page = await new PgShadowStore({ adminPool: admin }).shadowPage(world.tenantId, iso(START + 10 * 60_000) as never, { offset: 0, limit: 5, sinceDays: 2 });
  assert.deepEqual({ events: page.summary.floorSavingsHolds, offers: page.summary.floorHoldOffers }, { events: 3, offers: 3 }, 'the Shadow tile');
  const slice = await store.interventions(world.tenantId, since as never, until as never);
  assert.deepEqual({ events: slice.floorTotals.events, offers: slice.floorTotals.offers }, { events: 3, offers: 3 }, 'Protections and Overview');
});

test('step R6a (track R): the in-memory store counts offers the same way', async () => {
  const { InMemoryPricingStore } = await import('@repracer/pricing-pipeline');
  const mem = new InMemoryPricingStore({ scopes: OFFERS.map(scope), competitorSources: adapter.descriptor.competitorSources,
    accounts: [{ channelAccountId: ACCOUNT, channel: 'KAUFLAND', marketplaces: ['de', 'at'], writeMode: 'SHADOW' }] });
  const p = createPricingPipeline({ store: mem, adapter, alerts: { raise: async () => undefined }, logger: { log: () => undefined }, now: () => now() as never });
  for (const [i, o] of OFFERS.entries()) {
    clock = START + i * 60_000;
    await p.processSnapshot({ tenantId: world.tenantId as never, channelAccountId: ACCOUNT as never, correlationId: 'r6a', deadline: iso(Date.now() + 60_000) as never }, market(o, 900));
  }
  const slice = await mem.interventions(world.tenantId, iso(START - HOUR) as never, iso(Date.now() + HOUR) as never);
  assert.deepEqual({ events: slice.floorTotals.events, offers: slice.floorTotals.offers }, { events: 3, offers: 3 }, 'the same three holds on three offers as on PostgreSQL');
});

type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; 'Index Cond'?: string; Filter?: string; Plans?: PlanNode[] };
const nodesOf = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(nodesOf)];
/** Тело SQL-функции из каталога: имена параметров — позиционными, план — тем же текстом, что исполняет база */
async function bodyOf(fn: string): Promise<string> {
  const { rows: [r] } = await observer.query(`SELECT prosrc FROM pg_proc WHERE oid = $1::regprocedure`, [fn]);
  return String(r.prosrc).replace(/\bp_tenant_id\b/g, '$1').replace(/\bp_from\b/g, '$2::timestamptz').replace(/\bp_to\b/g, '$3::timestamptz').replace(/\bp_shadow_only\b/g, '$4::boolean');
}
async function planUnderRls(sql: string): Promise<PlanNode[]> {
  return inTenant(admin, world.tenantId, async (tx) => {
    await tx.query('SET LOCAL enable_seqscan = off');
    const { rows: [plan] } = await tx.query(`EXPLAIN (FORMAT JSON) ${sql}`, [world.tenantId, iso(START - HOUR), iso(Date.now() + HOUR), true]);
    return nodesOf((plan['QUERY PLAN'] as Array<{ Plan: PlanNode }>)[0]!.Plan);
  }, world.userId);
}
const OLD_OFFER_COUNT = `WITH e AS (SELECT * FROM platform.floor_hold_episodes($1, $2::timestamptz, $3::timestamptz, $4::boolean))
  SELECT (SELECT count(DISTINCT ws.product_id) FROM e JOIN tenant_data.write_scope ws ON ws.tenant_id = $1 AND ws.write_scope_id = e.write_scope_id WHERE NOT e.clearance)`;

test('step R6a (track R): the plan under RLS — the offer count reads no table, the episodes of the window come from the (tenant, time) index', async () => {
  const totals = await planUnderRls(await bodyOf('platform.floor_hold_totals(uuid,timestamptz,timestamptz,boolean)'));
  assert.deepEqual(totals.filter((n) => n['Relation Name']).map((n) => n['Relation Name']), [], 'the totals read only the episodes function — counting offers needs no join');
  // Контроль: прежний счёт по товарам соединял эпизоды с единицами записи
  const old = await planUnderRls(OLD_OFFER_COUNT);
  assert.ok(old.some((n) => n['Relation Name'] === 'write_scope'), 'control: the count by products read the write scopes');
  const episodes = (await planUnderRls(await bodyOf('platform.floor_hold_episodes(uuid,timestamptz,timestamptz,boolean)'))).filter((n) => n['Relation Name'] === 'floor_hold');
  assert.ok(episodes.length > 0, 'the episodes read the floor holds');
  for (const n of episodes) {
    assert.equal(n['Index Name'], 'floor_hold_tenant_time_idx', `the floor holds by the (tenant, time) index — ${JSON.stringify(n)}`);
    assert.match(n['Index Cond'] ?? '', /tenant_id = .*intent_created_at >= .*intent_created_at < /s, `tenant and the window are index conditions — ${n['Index Cond']}`);
  }
});
