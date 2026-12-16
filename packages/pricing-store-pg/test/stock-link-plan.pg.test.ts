import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { MemorySeedScope } from '@repracer/pricing-pipeline';
import { inTenant, PgStockStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '../src/index.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг 217.2 [Р-146]: PostgreSQL 16.16 закрыл CVE-2026-116327 (коммит fad84559 «Treat application of a leaky function to CaseTestExpr/Param
 * as leaky»): нелекпруфная функция над параметром внешнего запроса — утечка. У нас на каждой таблице FORCE RLS, и условие подзапроса
 * `s.scope_key = tenant_data.derive_scope_key(<колонки внешней строки>, …)` перестало идти в индекс: включение синхронизации остатка на
 * 10 000 предложений не кончалось за 4 минуты (CI шага 217.2, проба `pg_stat_activity` — запрос активен, ожиданий и блокировок нет).
 *
 * Правило: под RLS (роль административного сервиса, тенант сессии) поиск единицы QUANTITY в LINK_QUANTITY_SCOPES_SQL — по уникальному
 * индексу write_scope_key_uq ВМЕСТЕ с ключом: `scope_key` в условии индекса, а не в фильтре. Иначе индекс отдаёт все единицы аккаунта
 * (тенант, аккаунт, поле), и фильтр зовёт функцию на каждой — ровно то, что поймал CI. Контроль — прежняя форма на этом же сервере: с 16.16
 * ключ у неё в фильтре, до 16.16 — в условии индекса. Последовательный просмотр на время EXPLAIN выключен: проверяется, что МОЖЕТ идти в индекс.
 */
const KAUFLAND = '20000000-0000-4000-8000-000000002172';
const TENANT = '10000000-0000-4000-8000-000000002172';
const OFFERS = 1500;

const OLD_LINK_SQL = `
  WITH keyed AS MATERIALIZED (
    SELECT om.offer_mapping_id,
           (SELECT s.write_scope_id FROM tenant_data.write_scope s
             WHERE s.tenant_id = om.tenant_id AND s.channel_account_id = om.channel_account_id AND s.field = 'QUANTITY' AND s.status <> 'RETIRED'
               AND s.scope_key = tenant_data.derive_scope_key(jsonb_build_object('region', om.region, 'marketplace', om.marketplace,
                 'external_offer_id', om.external_offer_id, 'external_sku', om.external_sku, 'external_unit_id', om.external_unit_id,
                 'external_listing_id', om.external_listing_id), $3::text[])) AS write_scope_id
      FROM tenant_data.offer_mapping om
     WHERE om.tenant_id = $1 AND om.channel_account_id = $2 AND om.status = 'ACTIVE' AND om.fulfillment = 'MERCHANT' AND om.quantity_write_scope_id IS NULL)
  UPDATE tenant_data.offer_mapping om SET quantity_write_scope_id = k.write_scope_id
    FROM keyed k
   WHERE om.tenant_id = $1 AND om.offer_mapping_id = k.offer_mapping_id AND k.write_scope_id IS NOT NULL
     AND om.status = 'ACTIVE' AND om.quantity_write_scope_id IS NULL`;

let db: IsolatedDatabase;
let world: SeededPricingWorld;
let admin: PgPool;

const scope = (n: number): MemorySeedScope => ({
  writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: KAUFLAND, marketplace: 'de', externalUnitId: String(21720000 + n), externalOfferId: `SYN-2172-${n}`,
  channelProductRef: `2172${n}`, condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'OFF', strategy: null, currentPriceMinor: 1900,
});

before(async () => {
  db = await createIsolatedDatabase('stocklink');
  admin = db.pool('svc_admin', 2);
  world = await seedPricingWorld(db.pool('svc_app'), {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: admin, fixtureTenantId: TENANT, fixtureChannelAccountId: KAUFLAND,
    marketplaces: ['de'], clock: new Date().toISOString(), seed: { scopes: Array.from({ length: OFFERS }, (_, i) => scope(i + 1)) },
  });
  await db.superuser('ANALYZE tenant_data.write_scope');
  await db.superuser('ANALYZE tenant_data.offer_mapping');
});

after(async () => { await db.drop(); });

type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; 'Index Cond'?: string; Filter?: string; Plans?: PlanNode[] };
const nodesOf = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(nodesOf)];

async function writeScopeScans(sql: string): Promise<{ scans: PlanNode[]; version: number }> {
  return inTenant(admin, world.tenantId, async (tx) => {
    await tx.query('SET LOCAL enable_seqscan = off');
    const { rows: [cap] } = await tx.query(
      `SELECT write_scope_key_template FROM platform.channel_capability WHERE channel = 'KAUFLAND' AND field = 'QUANTITY' AND status = 'ACTIVE' ORDER BY valid_from DESC LIMIT 1`);
    const { rows: [plan] } = await tx.query(`EXPLAIN (FORMAT JSON) ${sql}`, [world.tenantId, world.ids.dbId(KAUFLAND), cap.write_scope_key_template]);
    const { rows: [v] } = await tx.query(`SELECT current_setting('server_version_num')::int AS n`);
    const root = (plan['QUERY PLAN'] as Array<{ Plan: PlanNode }>)[0]!.Plan;
    return { scans: nodesOf(root).filter((n) => n['Relation Name'] === 'write_scope'), version: Number(v.n) };
  }, world.userId);
}

test('step 217.2 (CVE-2026-116327, PostgreSQL 16.16): under RLS the quantity scope of each offer is found by the unique key index, not by scanning write_scope', async () => {
  const { scans, version } = await writeScopeScans(PgStockStore.LINK_QUANTITY_SCOPES_SQL);
  assert.ok(scans.length > 0, 'the plan reads write_scope');
  const keyInIndex = (n: PlanNode) => n['Index Name'] === 'write_scope_key_uq' && /\bscope_key = /.test(n['Index Cond'] ?? '');
  assert.deepEqual(scans.filter((n) => !keyInIndex(n)), [], `every read of write_scope looks the key up in write_scope_key_uq (PostgreSQL ${version})`);

  // Контроль на этом же сервере: прежняя форма (ключ — функцией внутри подзапроса). С 16.16 её условие по ключу — «утечка» и уходит в
  // фильтр; до 16.16 оно было условием индекса. Тест различает формы на той версии, где идёт
  const old = await writeScopeScans(OLD_LINK_SQL);
  assert.ok(old.scans.length > 0, 'the previous form reads write_scope');
  assert.equal(old.scans.every(keyInIndex), version < 160016, `the previous form on PostgreSQL ${version}: ${JSON.stringify(old.scans.map((n) => [n['Index Name'], n['Index Cond'], n.Filter]))}`);
});
