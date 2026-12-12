import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { SELF_RESOLVABLE_BLOCK_REASONS, type MemorySeedScope } from '@repracer/pricing-pipeline';
import type { CostInputs } from '@repracer/pricing-model';
import { inTenant, PgPricingStore, seedPricingWorld, type SeededPricingWorld } from '../src/index.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг 196.1 (D-04, решение владельца 2026-12-13, вариант «б») [Р-115]: наблюдение «Amazon Automate Pricing включён» блокирует включённое
 * предложение так же, как путь записи в бою, — в тени и в бою одинаково: наш движок для такого предложения не работает. Блок ставит база
 * (триггер наблюдения ценообразования канала, 0245): только у предложения с включённым движком и активной единицей записи. Снимает блок
 * только человек — Resume (владелец или менеджер), событие аудита. Поправки владельца к 196.1: снятие — только со вторым фактором [Р-257] и
 * только при причине из списка базы, которую продавец устраняет сам в канале (сейчас Automate Pricing); остальные — отказ с названной
 * причиной, как до шага. Данные синтетические
 */
const TENANT = '10000000-0000-4000-8000-000000001961';
const ACCOUNT = '20000000-0000-4000-8000-000000001961';
const COST: CostInputs = { currency: 'EUR', costProfileId: 'cp-1961', unitCostMinor: 500, fixedFeeMinor: 0, feeRateBp: 1500, tax: { regime: 'VAT_INCLUDED', vatRateBp: 1900 } };
const BEAT = { strategyId: 'st-beat', version: 1, params: { type: 'BEAT_LOWEST', undercutMinor: 1, scope: 'VISIBLE_TOP_N', compareLanded: false, atBound: 'CAP' }, deadbandMinor: 0 } as const;
/** amazon.de: у Amazon ключ наблюдения ценообразования канала — витрина и SKU продавца (у Kaufland SKU нет) */
const DE = 'A1PA6795UKMFR9';
const scope = (n: number, over: Partial<MemorySeedScope> = {}): MemorySeedScope => ({
  writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: ACCOUNT, marketplace: DE, externalUnitId: `SYN-1961-${n}`,
  channelProductRef: `B0SYN1961${n}`, condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', strategy: BEAT,
  currentPriceMinor: 2400, cost: COST, minPrice: { amountMinor: 1800, id: `min-${n}` }, maxPrice: { amountMinor: 5000, id: `max-${n}` }, ...over,
});

let db: IsolatedDatabase;
let world: SeededPricingWorld;
let store: PgPricingStore;

before(async () => {
  db = await createIsolatedDatabase('automate196');
  world = await seedPricingWorld(db.pool('svc_app', 2), {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: db.pool('svc_admin', 2), fixtureTenantId: TENANT, fixtureChannelAccountId: ACCOUNT,
    fixtureChannel: 'AMAZON', fixtureRegion: 'EU', fixtureExternalAccountId: 'A1SYN1961AUTOMATE', marketplaces: [DE], clock: new Date().toISOString(),
    // 1 — включён; 2 — выключен (движок не работает и так); 3 — включён, Automate Pricing у него выключен
    seed: { scopes: [scope(1), scope(2, { pricingMode: 'OFF' }), scope(3)] },
  });
  store = new PgPricingStore(db.pool('svc_app', 2), { adminPool: db.pool('svc_admin', 2) });
});

after(async () => { await db?.drop(); });

/** Ключ наблюдения канала — витрина и SKU продавца из сопоставления предложения */
async function skuOf(n: number): Promise<{ marketplace: string; externalSku: string }> {
  const [r] = await db.rows<{ marketplace: string; external_sku: string }>(
    `SELECT om.marketplace, om.external_sku FROM tenant_data.offer_mapping om WHERE om.price_write_scope_id = $1`, [world.ids.dbId(`ws-${n}`)]);
  return { marketplace: r!.marketplace, externalSku: r!.external_sku };
}
async function statuses(): Promise<string> {
  const rows = await db.rows<{ n: string; status: string }>(
    `SELECT right(om.external_sku, 1) AS n, ws.status FROM tenant_data.write_scope ws
       JOIN tenant_data.offer_mapping om ON om.tenant_id = ws.tenant_id AND om.price_write_scope_id = ws.write_scope_id
      WHERE ws.write_scope_id = ANY ($1::uuid[]) ORDER BY om.external_sku`, [[1, 2, 3].map((n) => world.ids.dbId(`ws-${n}`))]);
  return rows.map((r) => r.status).join(' ');
}
const observe = async (n: number, automatedPricing: boolean) => store.recordOfferChannelPricing(world.tenantId, world.ids.dbId(ACCOUNT), [{
  ...(await skuOf(n)), automatedPricing, channelBounds: false, source: 'DISCOVERY', observedAt: new Date().toISOString() as never,
}]);

test('step 196.1 (D-04) [Р-115]: Automate Pricing seen on an enabled offer blocks it in the database; an offer that is off and an observation without Automate Pricing block nothing', async () => {
  await observe(1, true);
  await observe(2, true);
  await observe(3, false);
  // Факт — строкой: проверка мутаций читает фактическое значение утверждения
  assert.equal(await statuses(), 'BLOCKED ACTIVE ACTIVE', 'step 196.1 (D-04): Automate Pricing blocks the enabled offer');
});

/** Снять блок прямо в базе — сессией административного сервиса от человека, со вторым фактором или без; итог — строкой */
async function unblockDirect(n: number, mfa: boolean): Promise<string> {
  try {
    await inTenant(db.pool('svc_admin', 1), world.tenantId, (tx) => tx.query(
      `UPDATE tenant_data.write_scope SET status = 'ACTIVE' WHERE tenant_id = $1 AND write_scope_id = $2 AND status = 'BLOCKED'`,
      [world.tenantId, world.ids.dbId(`ws-${n}`)]), world.userId, { mfa });
    return 'resumed';
  } catch (error) {
    return `refused: ${(error as Error).message}`;
  }
}

/**
 * Блок по другой причине — как путь записи в бою: последняя запись цены завершена ошибкой канала, требующей человека (ответ канала о чужом
 * SKU, Р-205), единица заблокирована. Суперпользователь стенда, в обход стражей — только в изолированной базе теста
 */
async function blockForResponseMismatch(n: number): Promise<void> {
  const ws = world.ids.dbId(`ws-${n}`);
  await db.superuser(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO tenant_data.channel_write (tenant_id, write_scope_id, field, amount_minor, currency, price_basis, version, idempotency_key, origin, status,
                                           last_error_code, price_decision_id, dispatched_at)
    VALUES ('${world.tenantId}', '${ws}', 'PRICE', 2400, 'EUR', 'GROSS', 1, 'syn-196-1-mismatch-${n}', 'PRICE_DECISION', 'FAILED',
            'RESPONSE_MISMATCH', gen_random_uuid(), now());
    UPDATE tenant_data.write_scope SET status = 'BLOCKED' WHERE tenant_id = '${world.tenantId}' AND write_scope_id = '${ws}';
    COMMIT;`);
}

test('step 196.1 (2FA) [Р-257]: without a second factor the database refuses to resume a blocked offer', async () => {
  // Факт — строкой: проверка мутаций читает фактическое значение утверждения
  const outcome = (await unblockDirect(1, false)).replace(/^refused: .*requires a second factor.*$/, 'refused: second factor');
  assert.equal(outcome, 'refused: second factor', 'step 196.1 (2FA): the database refuses to resume without a second factor');
  assert.equal(await statuses(), 'BLOCKED ACTIVE ACTIVE', 'the offer stays blocked');
});

test('step 196.1 (cause): a block for a cause the seller cannot resolve in the channel is not resumed — not in the database, not by Resume', async () => {
  await blockForResponseMismatch(3);
  const [why] = await db.rows<{ reason: string | null }>(`SELECT tenant_data.write_scope_block_reason($1, $2) AS reason`, [world.tenantId, world.ids.dbId('ws-3')]);
  assert.equal(why!.reason, 'RESPONSE_MISMATCH', 'the database names the cause of the block');
  const outcome = (await unblockDirect(3, true)).replace(/^refused: .*blocked for (\S+) — not a cause the seller resolves.*$/, 'refused: $1');
  assert.equal(outcome, 'refused: RESPONSE_MISMATCH', 'step 196.1 (cause): the database refuses to resume a block the seller cannot resolve');
  assert.deepEqual(await store.resumeScope(world.tenantId, world.ids.dbId('ws-3'), { userId: world.userId, mfa: true }),
    { status: 'NOT_SELF_RESOLVABLE', reason: 'RESPONSE_MISMATCH' }, 'Resume names the cause and lifts nothing');
  assert.equal(await statuses(), 'BLOCKED ACTIVE BLOCKED');
});

test('step 196.1 (D-04): a person resumes an offer blocked by Automate Pricing — with a second factor, even after the next read shows it off; written to the audit log', async () => {
  const ws1 = world.ids.dbId('ws-1');
  assert.deepEqual(await store.resumeScope(world.tenantId, ws1, { userId: world.userId, mfa: false }), { status: 'MFA_REQUIRED' }, 'Resume without a second factor');
  // Продавец выключил правило в Seller Central, следующее чтение каталога это видит — причина блока та же, и Resume её снимает
  await observe(1, false);
  assert.deepEqual(await store.resumeScope(world.tenantId, ws1, { userId: world.userId, mfa: true }), { status: 'RESUMED' });
  assert.equal(await statuses(), 'ACTIVE ACTIVE BLOCKED', 'only the Automate Pricing block is lifted');
  const audit = await db.rows<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit.audit_event WHERE tenant_id = $1 AND entity_type = 'tenant_data.write_scope' AND entity_id = $2::uuid
        AND action = 'admin_change.update' AND changes -> 'columns' @> '["status"]'::jsonb AND actor_user_id = $3`,
    [world.tenantId, ws1, world.userId]);
  assert.equal(audit[0]!.n, '1', 'the resume is an audit event of the person who resumed');
  assert.deepEqual(await store.resumeScope(world.tenantId, ws1, { userId: world.userId, mfa: true }), { status: 'NOT_BLOCKED' }, 'an active offer has nothing to resume');
});

test('step 196.1: the list of causes the seller resolves lives in the database; the in-memory stand repeats it', async () => {
  const [r] = await db.rows<{ reasons: string[] }>(`SELECT security.self_resolvable_block_reasons() AS reasons`);
  assert.deepEqual(r!.reasons, [...SELF_RESOLVABLE_BLOCK_REASONS]);
});
