import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { MemorySeedScope } from '@repracer/pricing-pipeline';
import type { CostInputs } from '@repracer/pricing-model';
import { PgPricingStore, seedPricingWorld, type SeededPricingWorld } from '../src/index.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг 195.3 (P0-15) [Р-259]: уведомление без подписи — только просьба перечитать товар. На PostgreSQL отметку ставит `requestCompetitorRead` (0244):
 * только товарам каталога аккаунта и только уже читанным (у нечитанного строки нет — круг и так ставит его первым); уведомление — в журнал
 * обработанных той же транзакцией, повтор не пишет ничего; окно круга ставит запрошенные первыми, не больше половины окна; отметку снимает чтение,
 * начатое после неё, а поставленная во время чтения остаётся. Данные синтетические
 */
const TENANT = '10000000-0000-4000-8000-000000001953';
const ACCOUNT = '20000000-0000-4000-8000-000000001953';
const COST: CostInputs = { currency: 'EUR', costProfileId: 'cp-1953', unitCostMinor: 500, fixedFeeMinor: 0, feeRateBp: 1500, tax: { regime: 'VAT_INCLUDED', vatRateBp: 1900 } };
const BEAT = { strategyId: 'st-beat', version: 1, params: { type: 'BEAT_LOWEST', undercutMinor: 1, scope: 'VISIBLE_TOP_N', compareLanded: false, atBound: 'CAP' }, deadbandMinor: 0 } as const;
const scope = (n: number): MemorySeedScope => ({
  writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: ACCOUNT, marketplace: 'de', externalUnitId: String(19500 + n),
  externalOfferId: `SYN-OFFER-1953-${n}`, channelProductRef: `19530${n}`, condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', strategy: BEAT,
  currentPriceMinor: 2400, cost: COST, minPrice: { amountMinor: 1800, id: `min-${n}` }, maxPrice: { amountMinor: 5000, id: `max-${n}` },
});

let db: IsolatedDatabase;
let world: SeededPricingWorld;
let store: PgPricingStore;

before(async () => {
  db = await createIsolatedDatabase('readrequest');
  world = await seedPricingWorld(db.pool('svc_app', 2), {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: db.pool('svc_admin', 2), fixtureTenantId: TENANT, fixtureChannelAccountId: ACCOUNT,
    marketplaces: ['de'], clock: new Date().toISOString(), seed: { scopes: [1, 2, 3, 4, 5, 6].map(scope) },
  });
  store = new PgPricingStore(db.pool('svc_app', 2));
});

after(async () => { await db?.drop(); });

const q = (n: number) => ({ marketplace: 'de', channelProductRef: `19530${n}`, condition: 'new' as const });
const at = (minutes: number) => new Date(Date.parse('2026-09-29T12:00:00.000Z') + minutes * 60_000).toISOString() as never;

test('step 195.3 (P0-15) [Р-259]: on PostgreSQL a notification asks to read products of the catalogue that were read before — first in the window, at most half; a repeated notification writes nothing', async () => {
  const account = world.ids.dbId(ACCOUNT);
  // Товары 1…4 уже читались; 5 и 6 — нет
  await store.markPolled(world.tenantId, account, [q(1), q(2), q(3), q(4)], at(0));
  const note = (id: string) => ({ channelAccountId: account, notificationId: id, notificationType: 'ANY_OFFER_CHANGED', eventTime: at(1), receivedAt: at(1) });
  // Товар 4 и 3 — в каталоге и читались; 5 — в каталоге, но не читался; чужого товара в каталоге нет
  const asked = await store.requestCompetitorRead(world.tenantId, account, [q(4), q(3), q(5), { marketplace: 'de', channelProductRef: 'NOT-OURS', condition: 'new' }], at(1), note('syn-1953-a'));
  assert.deepEqual(asked, { requested: 3 }, 'three products of the catalogue are asked for; a product outside the catalogue is not');
  assert.equal(await store.requestCompetitorRead(world.tenantId, account, [q(1)], at(2), note('syn-1953-a')), 'DUPLICATE_NOTIFICATION', 'a repeated notification writes nothing');
  const marks = await db.rows<{ channel_product_ref: string }>(
    `SELECT channel_product_ref FROM channel_data.competitor_poll_state WHERE read_requested_at IS NOT NULL ORDER BY channel_product_ref`);
  assert.deepEqual(marks.map((r) => r.channel_product_ref), ['195303', '195304'], 'step 195.3: only products read before carry the mark; the repeat added none to product 1');
  // Окно из 4: запрошенные 3 и 4 — первыми (половина окна), дальше круг: нечитанные 5 и 6
  const window = await store.pickRotationWindow(world.tenantId, account, 4, 0);
  assert.deepEqual({ queries: window.queries.map((x) => x.channelProductRef), requested: window.requested?.map((x) => x.channelProductRef) },
    { queries: ['195303', '195304', '195305', '195306'], requested: ['195303', '195304'] }, 'step 195.3: requested products first, the round goes on');
});

test('step 195.3 (P0-15) [Р-259]: on PostgreSQL the read that started after the request consumes it; a request made during the read stays', async () => {
  const account = world.ids.dbId(ACCOUNT);
  await store.markPolled(world.tenantId, account, [q(1), q(2)], at(10));
  await store.requestCompetitorRead(world.tenantId, account, [q(1)], at(11));
  await store.requestCompetitorRead(world.tenantId, account, [q(2)], at(13));
  // Чтение началось в 12-ю минуту и закончилось в 14-ю: запрос товара 1 исполнен, запрос товара 2 пришёл во время чтения и остаётся
  await store.markPolled(world.tenantId, account, [q(1), q(2)], at(14), at(12));
  const marks = await db.rows<{ channel_product_ref: string }>(
    `SELECT channel_product_ref FROM channel_data.competitor_poll_state WHERE channel_product_ref IN ('195301', '195302') AND read_requested_at IS NOT NULL`);
  assert.deepEqual(marks.map((r) => r.channel_product_ref), ['195302'], 'step 195.3: a request made during the read stays for the next window');
});
