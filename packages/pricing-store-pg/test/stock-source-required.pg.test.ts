import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { MemorySeedScope } from '@repracer/pricing-pipeline';
import { compareStockRows } from '@repracer/stock-sync';
import { DEFAULT_RETRY_POLICY } from '@repracer/write-dispatcher';
import { inTenant, PgStockStore, PgWriteQueueStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '../src/index.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг 223 (D-13): «нет записи» источника остатков — не ноль. Без действующего источника включение синхронизации отклоняют и хранилище, и база;
 * по товару, о котором источник ничего не прислал, запись количества не создаётся и не отправляется, а экран получает `null`, а не 0 (D-09,
 * вариант Б). Посчитанный источником ноль уходит в канал, как прежде. Данные синтетические.
 */

const KAUFLAND = '20000000-0000-4000-8000-000000002231';
const TENANT = '10000000-0000-4000-8000-000000002231';
const SYNC = { bufferUnits: 2, maxQuantity: null, minQuantityToList: 0, acknowledgeSideEffects: false };

let db: IsolatedDatabase;
let world: SeededPricingWorld;
let admin: PgPool;
let stockPool: PgPool;
let store: PgStockStore;

const scope = (n: number): MemorySeedScope => ({
  writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: KAUFLAND, marketplace: 'de', externalUnitId: String(2230 + n), externalOfferId: `SYN-OFFER-${n}`,
  channelProductRef: `22335${n}`, condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'OFF', strategy: null, currentPriceMinor: 1900,
});

before(async () => {
  db = await createIsolatedDatabase('stock_source_required');
  admin = db.pool('svc_admin', 3);
  stockPool = db.pool('svc_stock', 2);
  world = await seedPricingWorld(db.pool('svc_app'), {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: admin, fixtureTenantId: TENANT, fixtureChannelAccountId: KAUFLAND,
    marketplaces: ['de', 'at'], clock: new Date().toISOString(), seed: { scopes: [scope(1), scope(2), scope(3)] },
  });
  store = new PgStockStore({ adminPool: admin, stockPool });
  const account = world.ids.dbId(KAUFLAND);
  await store.answerOtherTools(world.tenantId, account, 'NONE', owner());
  await store.confirmQuantityWrites(world.tenantId, account, (await store.quantityWritesState(world.tenantId, account))!.externalAccountId, owner());
});

after(async () => { await db.drop(); });

const owner = () => ({ membershipId: world.ownerMembershipId, userId: world.userId, mfa: true });
const now = () => new Date().toISOString();
const asAdmin = <T>(run: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }) => Promise<T>) =>
  inTenant(admin, world.tenantId, run as never, world.userId, { mfa: true }) as Promise<T>;
const quantities = async () => asAdmin(async (tx) => (await tx.query(
  `SELECT p.sku, w.quantity, w.status FROM tenant_data.channel_write w
     JOIN tenant_data.write_scope s ON s.tenant_id = w.tenant_id AND s.write_scope_id = w.write_scope_id
     JOIN tenant_data.product p ON p.tenant_id = s.tenant_id AND p.product_id = s.product_id
    WHERE w.field = 'QUANTITY' ORDER BY p.sku, w.version`)).rows.map((r) => `${r.sku} → ${r.quantity}`));

test('step 223: the database itself refuses quantity sync without an active stock source', async () => {
  const account = world.ids.dbId(KAUFLAND);
  // Действующий буфер аккаунта есть и запись количества подтверждена: отказать может только правило об источнике
  const attempt = asAdmin(async (tx) => {
    await tx.query(`INSERT INTO tenant_data.stock_allocation (tenant_id, scope_type, channel_account_id, buffer_units, is_active, version, created_by_membership_id)
                    VALUES ($1, 'CHANNEL_ACCOUNT', $2, 1, true, 1, $3)`, [world.tenantId, account, world.ownerMembershipId]);
    return tx.query(
    `INSERT INTO tenant_data.write_scope (tenant_id, channel_account_id, channel, field, product_id, capability_id, capability_version, scope_kind, scope_key, status, quantity_sync_enabled)
     SELECT s.tenant_id, s.channel_account_id, s.channel, 'QUANTITY', s.product_id, c.capability_id, c.version, c.write_scope_kind,
            tenant_data.derive_scope_key(jsonb_build_object('external_offer_id', 'SYN-OFFER-OTHER-PATH'), c.write_scope_key_template), 'ACTIVE', true
       FROM tenant_data.write_scope s, platform.channel_capability c
      WHERE s.channel_account_id = $1 AND s.field = 'PRICE' AND c.channel = 'KAUFLAND' AND c.field = 'QUANTITY' AND c.status = 'ACTIVE' LIMIT 1`, [account]);
  });
  await assert.rejects(attempt, /no active stock source: quantity sync is not switched on \(step 223\)/);
});

test('step 223: without a stock source quantity sync is not switched on — the store refuses and nothing is queued for the channel', async () => {
  const account = world.ids.dbId(KAUFLAND);
  assert.deepEqual(await store.stockSources(world.tenantId), [], 'precondition: the workspace has no stock source');
  const refused = await store.enableStockSync(world.tenantId, account, SYNC, owner());
  // Что ушло бы в канал, если бы включение прошло: до шага — ноль по каждому товару
  await store.recalculate(world.tenantId, null, now());
  assert.deepEqual([refused.status, await quantities()], ['NO_SOURCE', []], 'no source — no sync and no quantity 0 to the channel');
  const [n] = await asAdmin(async (tx) => (await tx.query(`SELECT count(*)::int AS n FROM tenant_data.write_scope WHERE field = 'QUANTITY'`)).rows);
  assert.equal(n.n, 0, 'the refusal leaves no quantity units behind');
});

test('step 223: a product the source says nothing about gets no quantity write; a counted zero is sent; the first figure starts the sync', async () => {
  const account = world.ids.dbId(KAUFLAND);
  const created = await store.createStockSource(world.tenantId, { mode: 'INTERNAL_POOL', name: 'Lager' }, owner());
  const sourceId = (created as { stockSourceId: string }).stockSourceId;
  // Источник назвал 10 у товара 1 и ноль у товара 2; о товаре 3 — ни слова
  assert.equal((await store.importStock(world.tenantId, sourceId, [{ sku: '2231', quantity: 10 }, { sku: '2232', quantity: 0 }], owner())).status, 'APPLIED');
  assert.equal((await store.enableStockSync(world.tenantId, account, SYNC, owner())).status, 'ENABLED');
  await store.recalculate(world.tenantId, null, now());
  assert.deepEqual(await quantities(), ['syn-prod-1 → 8', 'syn-prod-2 → 0'], 'the silent product is not sent at all, the counted zero is');

  const page = await store.stockPage(world.tenantId, { offset: 0, limit: 10 });
  assert.deepEqual(page.items.map((r) => [r.sku, r.onHand, r.available, r.channels[0]!.published]),
    [['syn-prod-1', 10, 10, 8], ['syn-prod-2', 0, 0, 0], ['syn-prod-3', null, null, null]], 'no record is null, a counted zero is 0, and the silent product comes last');
  assert.deepEqual([...page.items].sort((a, b) => compareStockRows(a, b, undefined, null)).map((r) => r.sku), page.items.map((r) => r.sku), 'the database orders as the rule does');
  const byPublish = await store.stockPage(world.tenantId, { offset: 0, limit: 10, channel: 'KAUFLAND', sort: 'TO_PUBLISH' });
  assert.deepEqual(byPublish.items.map((r) => r.sku), [...page.items].sort((a, b) => compareStockRows(a, b, 'TO_PUBLISH', 'KAUFLAND')).map((r) => r.sku), 'and by «to publish» too');

  // Р-105: роль остатков не может поставить запись количества товару без записи источника — держит база, а не только пересчёт
  const silent = page.items.find((r) => r.sku === 'syn-prod-3')!.channels[0]!.writeScopeId;
  await assert.rejects(inTenant(stockPool, world.tenantId, async (tx) => tx.query(
    `INSERT INTO tenant_data.channel_write (tenant_id, write_scope_id, field, quantity, version, origin, idempotency_key) VALUES ($1, $2, 'QUANTITY', 0, 1, 'STOCK_RECALC', 'syn-223')`, [world.tenantId, silent])),
    /the stock source has no figure for product .* nothing is sent \(step 223\)/);

  // Первое число источника — обычная запись
  const third = await store.importStock(world.tenantId, sourceId, [{ sku: '2233', quantity: 5 }], owner());
  await store.recalculate(world.tenantId, (third as { matchedProductIds: string[] }).matchedProductIds, now());
  assert.deepEqual(await quantities(), ['syn-prod-1 → 8', 'syn-prod-2 → 0', 'syn-prod-3 → 3']);
});

/**
 * Последний рубеж — отправка (требование владельца 2026-12-20): правило о создании записи не видит того, что случилось, пока она ждала, и
 * записей, созданных мимо него. Перед КАЖДОЙ отправкой база ещё раз спрашивает, назвал ли число действующий источник, — ролью диспетчера,
 * которая остатков не читает. Отказ распознаётся: запись завершается своей причиной, обход не падает
 */
test('step 223: the last line — before every dispatch the database asks again for the figure of an active source, under the role of the dispatcher', async () => {
  const account = world.ids.dbId(KAUFLAND);
  const queue = new PgWriteQueueStore(db.pool('svc_app', 1));
  const unit = async (sku: string) => (await store.stockPage(world.tenantId, { offset: 0, limit: 10 })).items.find((r) => r.sku === sku)!;
  const claim = async (sku: string) => {
    const row = await unit(sku);
    const r = await queue.claimNext(world.tenantId, row.channels[0]!.writeScopeId, now(), DEFAULT_RETRY_POLICY);
    return r.kind === 'ENDED' ? [r.kind, r.field, r.status, r.reason.code, r.reason.params.productId === row.productId] : [r.kind];
  };
  // Источник выключен, пока запись ждала отправки
  await asAdmin(async (tx) => tx.query(`UPDATE tenant_data.stock_source SET status = 'DISABLED'`));
  assert.deepEqual(await claim('syn-prod-1'), ['ENDED', 'QUANTITY', 'DISCARDED_STALE', 'STOCK_FIGURE_MISSING', true], 'the waiting write does not leave');
  const off = await unit('syn-prod-1');
  assert.deepEqual([off.onHand, off.available, off.channels[0]!.published], [null, null, null], 'a figure of a source that is off is not a figure');
  assert.deepEqual((await store.recalculate(world.tenantId, null, now())).writes, [], 'and the recalculation queues nothing');
  // Источник снова действует: то же число ставится заново и уходит
  await asAdmin(async (tx) => tx.query(`UPDATE tenant_data.stock_source SET status = 'ACTIVE'`));
  await store.recalculate(world.tenantId, null, now());
  assert.deepEqual(await claim('syn-prod-1'), ['DISPATCH'], 'control: with an active source the same figure is sent');

  // Ноль, созданный мимо правила (до него или другим путём): строки пула у товара нет
  const [legacyProduct] = await asAdmin(async (tx) => (await tx.query(
    `INSERT INTO tenant_data.product (tenant_id, sku, title, kind) VALUES ($1, 'syn-prod-legacy', 'Legacy', 'SIMPLE') RETURNING product_id`, [world.tenantId])).rows);
  const silent = String(legacyProduct.product_id);
  const scopeId = '20000000-0000-4000-8000-000000002239';
  await db.superuser(`SET session_replication_role = replica;
    INSERT INTO tenant_data.write_scope (tenant_id, write_scope_id, channel_account_id, channel, field, product_id, capability_id, capability_version, scope_kind, scope_key, status, quantity_sync_enabled)
      SELECT '${world.tenantId}', '${scopeId}', '${account}', 'KAUFLAND', 'QUANTITY', '${silent}', c.capability_id, c.version, c.write_scope_kind, '["${account}", "SYN-LEGACY"]', 'ACTIVE', true
        FROM platform.channel_capability c WHERE c.channel = 'KAUFLAND' AND c.field = 'QUANTITY' AND c.status = 'ACTIVE' ORDER BY c.valid_from DESC LIMIT 1;
    INSERT INTO tenant_data.write_scope_sync_state (tenant_id, write_scope_id, latest_version_created) VALUES ('${world.tenantId}', '${scopeId}', 1);
    INSERT INTO tenant_data.channel_write (tenant_id, write_scope_id, field, quantity, version, origin, idempotency_key, status) VALUES ('${world.tenantId}', '${scopeId}', 'QUANTITY', 0, 1, 'STOCK_RECALC', 'syn-223-legacy', 'PENDING');
    SET session_replication_role = origin;`);
  const legacy = await queue.claimNext(world.tenantId, scopeId, now(), DEFAULT_RETRY_POLICY);
  assert.deepEqual(legacy.kind === 'ENDED' ? [legacy.kind, legacy.status, legacy.reason.code, legacy.reason.params.productId] : [legacy.kind],
    ['ENDED', 'DISCARDED_STALE', 'STOCK_FIGURE_MISSING', silent], 'a zero nobody counted never reaches the channel');
});

test('step 223: a source switched off does not count: sync is refused until a source is active again', async () => {
  const account = world.ids.dbId(KAUFLAND);
  await asAdmin(async (tx) => tx.query(`UPDATE tenant_data.write_scope SET quantity_sync_enabled = false WHERE channel_account_id = $1 AND field = 'QUANTITY'`, [account]));
  await asAdmin(async (tx) => tx.query(`UPDATE tenant_data.stock_source SET status = 'DISABLED'`));
  assert.equal((await store.enableStockSync(world.tenantId, account, SYNC, owner())).status, 'NO_SOURCE');
  await asAdmin(async (tx) => tx.query(`UPDATE tenant_data.stock_source SET status = 'ACTIVE'`));
  assert.equal((await store.enableStockSync(world.tenantId, account, SYNC, owner())).status, 'ENABLED');
});

/**
 * Шаг R7 (решение владельца 2026-12-20): Inventory называет, когда источник в последний раз назвал число. Файл — своей инвентаризацией, в том
 * числе одним посчитанным нулём; система продавца — временем «as of» своего числа; наш заказ, списавший остаток, числом источника не считается
 */
test('step R7 (track R): every stock source says when it last named a figure — our own order does not count; a new source named none', async () => {
  const source = async (id: string) => { const s = (await store.stockSources(world.tenantId)).find((x) => x.stockSourceId === id)!; return [s.products, s.lastFigureAt]; };
  const minutesOld = (at: unknown) => Math.round((Date.now() - Date.parse(String(at))) / 60_000);
  const create = async (mode: 'INTERNAL_POOL' | 'INBOUND_API') => (await store.createStockSource(world.tenantId, { mode, name: `R7 ${mode}` }, owner()) as { stockSourceId: string }).stockSourceId;
  const file = await create('INTERNAL_POOL');
  assert.deepEqual(await source(file), [0, null], 'a new source named no figure');

  // Посчитанный ноль — число: движения у него нет, время — заведение строки пула
  await store.importStock(world.tenantId, file, [{ sku: '2232', quantity: 0 }], owner());
  const [products, zeroAt] = await source(file);
  assert.deepEqual([products, minutesOld(zeroAt)], [1, 0], 'a counted zero is a figure');

  await store.importStock(world.tenantId, file, [{ sku: '2232', quantity: 5 }], owner());
  const inPast = (table: string, column: string, hours: number) => db.superuser(`SET session_replication_role = replica;
    UPDATE tenant_data.${table} SET ${column} = now() - interval '${hours} hours' WHERE ${table === 'stock_pool' ? '' : 'stock_pool_id IN (SELECT stock_pool_id FROM tenant_data.stock_pool WHERE '}stock_source_id = '${file}'${table === 'stock_pool' ? '' : ')'};
    SET session_replication_role = origin;`);
  // Инвентаризация была три часа назад; пул с тех пор менялся заказом час назад
  await inPast('stock_movement', 'recorded_at', 3);
  await inPast('stock_pool', 'updated_at', 1);
  assert.equal(minutesOld((await source(file))[1]), 180, 'the time of the stocktake, not of the order that shipped later');

  const system = await create('INBOUND_API');
  const asOf = new Date(Date.now() - 45 * 60_000).toISOString();
  await store.inboundStock(world.tenantId, system, [{ sku: '2233', quantity: 4, asOf }]);
  const [n, at] = await source(system);
  assert.deepEqual([n, minutesOld(at)], [1, 45], 'the «as of» of the seller system');
});
