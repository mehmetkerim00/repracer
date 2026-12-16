import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { MemorySeedScope } from '@repracer/pricing-pipeline';
import { inTenant, PgPricingStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '../src/index.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг 217.4 [Р-146]: тот же класс, что шаг 217.2 нашёл в связи предложений с единицами остатка. PostgreSQL 16.16 (CVE-2026-116327,
 * коммит fad84559) считает нелекпруфную функцию над колонкой внешней строки (параметр подзапроса или LATERAL) утечкой: под FORCE RLS
 * такое условие не идёт в индекс. Разбор шага (функции базы, политики RLS, представления и выполненный тестами SQL приложения) нашёл
 * ещё одно место — сводку конкурентов страницы Competition: `x.condition = lower(m.condition)` внутри LATERAL.
 *
 * Правило: под RLS чтение журнала снимков в COMPETITION_SUMMARY_SQL ищет и по состоянию — `condition` в условии индекса, а не в фильтре
 * (иначе `ORDER BY received_at DESC LIMIT 1` сортирует все снимки товара). Последовательный просмотр выключен на время EXPLAIN, первичный ключ журнала
 * в изолированной базе снят — путь по индексу один, и план не зависит от объёма: проверяется, ЧТО может идти в индекс. Контроль — прежняя форма на этом же сервере: с 16.16 состояние у неё
 * в фильтре, до 16.16 — в условии индекса.
 */
const KAUFLAND = '20000000-0000-4000-8000-000000002174';
const TENANT = '10000000-0000-4000-8000-000000002174';

const OLD_COMPETITION_SUMMARY_SQL = `
  SELECT l.snapshot, l.source, l.observed_at
    FROM tenant_data.offer_mapping m JOIN LATERAL (
      SELECT x.snapshot, x.source, x.observed_at FROM channel_data.competitor_snapshot_log x
       WHERE x.tenant_id = m.tenant_id AND x.channel_account_id = m.channel_account_id AND x.marketplace = m.marketplace
         AND x.channel_product_ref = m.channel_product_ref AND x.condition = lower(m.condition)
         AND (x.sanity_verdict = 'RECONCILIATION' OR (x.source = 'AMAZON_COMPETITIVE_SUMMARY' AND x.sanity_verdict = 'ACCEPT'))
       ORDER BY x.received_at DESC LIMIT 1) l ON true
   WHERE m.tenant_id = $1 AND m.price_write_scope_id = $2 AND m.status <> 'ENDED' LIMIT 1`;

let db: IsolatedDatabase;
let world: SeededPricingWorld;
let admin: PgPool;

const scope = (n: number): MemorySeedScope => ({
  writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: KAUFLAND, marketplace: 'de', externalUnitId: String(21740000 + n), externalOfferId: `SYN-2174-${n}`,
  channelProductRef: `2174${n}`, condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'OFF', strategy: null, currentPriceMinor: 1900,
});

before(async () => {
  db = await createIsolatedDatabase('leakyparams');
  admin = db.pool('svc_admin', 2);
  world = await seedPricingWorld(db.pool('svc_app'), {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: admin, fixtureTenantId: TENANT, fixtureChannelAccountId: KAUFLAND,
    marketplaces: ['de'], clock: new Date().toISOString(), seed: { scopes: [scope(1), scope(2)] },
  });
  // Единственный путь по индексу — индекс товара (тенант, аккаунт, витрина, товар, состояние, время): первичный ключ журнала (тенант, время
  // получения) снят в этой изолированной базе. Иначе выбор между индексами решают оценки объёма, и план не говорил бы о главном — может ли
  // условие по состоянию идти в индекс под RLS
  await db.superuser('ALTER TABLE channel_data.competitor_snapshot_log DROP CONSTRAINT competitor_snapshot_log_pkey');
});

after(async () => { await db.drop(); });

type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Cond'?: string; Filter?: string; Plans?: PlanNode[] };
const nodesOf = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(nodesOf)];

async function snapshotLogScans(sql: string): Promise<{ scans: PlanNode[]; version: number }> {
  return inTenant(admin, world.tenantId, async (tx) => {
    await tx.query('SET LOCAL enable_seqscan = off');
    const { rows: [plan] } = await tx.query(`EXPLAIN (FORMAT JSON) ${sql}`, [world.tenantId, world.ids.dbId('ws-1')]);
    const { rows: [v] } = await tx.query(`SELECT current_setting('server_version_num')::int AS n`);
    const root = (plan['QUERY PLAN'] as Array<{ Plan: PlanNode }>)[0]!.Plan;
    return { scans: nodesOf(root).filter((n) => (n['Relation Name'] ?? '').startsWith('competitor_snapshot_log')), version: Number(v.n) };
  }, world.userId);
}
const conditionInIndex = (n: PlanNode) => /\bcondition = /.test(n['Index Cond'] ?? '');

test('step 217.4 (CVE-2026-116327, PostgreSQL 16.16): under RLS the competition summary finds the latest snapshot by the index including the condition', async () => {
  const { scans, version } = await snapshotLogScans(PgPricingStore.COMPETITION_SUMMARY_SQL);
  assert.ok(scans.length > 0, 'the plan reads the snapshot journal');
  assert.deepEqual(scans.filter((n) => !conditionInIndex(n)), [], `the condition is an index condition of every journal scan (PostgreSQL ${version})`);

  // Контроль на этом же сервере: прежняя форма (lower() над колонкой внешней строки внутри LATERAL). С 16.16 её состояние — в фильтре
  const old = await snapshotLogScans(OLD_COMPETITION_SUMMARY_SQL);
  assert.ok(old.scans.length > 0, 'the previous form reads the snapshot journal');
  assert.equal(old.scans.every(conditionInIndex), version < 160016, `the previous form on PostgreSQL ${version}: ${JSON.stringify(old.scans.map((n) => [n['Index Cond'], n.Filter]))}`);
});
