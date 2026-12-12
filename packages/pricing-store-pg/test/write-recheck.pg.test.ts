import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AlertSink, ChannelAdapter, FieldWrite } from '@repracer/channel-port';
import { convertMinor, storefrontPriceForMarginBp, type CostInputs } from '@repracer/pricing-model';
import { resolveMarginFloor } from '@repracer/price-gate';
import type { MemorySeedScope } from '@repracer/pricing-pipeline';
import { createWriteDispatcher, DEFAULT_RETRY_POLICY, type ScopeDispatchReport } from '@repracer/write-dispatcher';
import { inTenant, PgPricingStore, PgWriteQueueStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '../src/index.ts';
import { approved, commit, contextOf } from './drafts.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Р-83 на PostgreSQL: перед КАЖДОЙ отправкой цены в канал границы вычисляются заново, включая пол маржи. Между решением
 * и отправкой меняются себестоимость, курс ЕЦБ, ставка НДС, min_price — запись не уходит, поднимается алерт.
 * Путь — настоящий: фиксация решения хранилищем, запись в очереди за записью в полёте, диспетчер записей [Р-64] над
 * очередью PostgreSQL, канал-заглушка считает, что к нему пришло. Отдельная база: курс ЕЦБ — данные платформы.
 * Данные синтетические.
 */

const ACCOUNT = '20000000-0000-4000-8000-000000000083';
const US_ACCOUNT = '20000000-0000-4000-8000-000000000084';
const FIXED = { strategyId: 'st-fixed', version: 1, params: { type: 'FIXED', priceMinor: 1600 }, deadbandMinor: 0 } as const;
const DAY_MS = 86_400_000;
const now = () => new Date().toISOString();
const day = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

// Пол маржи 10 % при комиссии 10 %: EUR, НДС 19 % — себестоимость 10,00 € → пол 15,24 €; 11,00 € → 16,76 €
const eurCost = (unitCostMinor: number, vatRateBp = 1900): CostInputs => ({
  currency: 'EUR', costProfileId: `cp-${unitCostMinor}-${vatRateBp}`, unitCostMinor, fixedFeeMinor: 0, feeRateBp: 1000, tax: { regime: 'VAT_INCLUDED', vatRateBp },
});

function scope(n: number, over: Partial<MemorySeedScope> = {}): MemorySeedScope {
  return {
    writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: ACCOUNT, marketplace: 'de', externalUnitId: String(8300 + n),
    channelProductRef: `36283${n}`, condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', strategy: FIXED,
    currentPriceMinor: 1500, minPrice: { amountMinor: 500, id: `min-${n}` }, maxPrice: { amountMinor: 10_000, id: `max-${n}` },
    cost: eurCost(1000), guardrails: { minMarginBp: 1000 }, ...over,
  };
}

let db: IsolatedDatabase;
let pool: PgPool;
let world: SeededPricingWorld;
let store: PgPricingStore;
let queue: PgWriteQueueStore;
const sent: FieldWrite[] = [];
const alerts: Array<Parameters<AlertSink['raise']>[0]> = [];

before(async () => {
  db = await createIsolatedDatabase('r83');
  /**
   * Шаг 42 [Р-172]: боевой аккаунт на `amazon.com` база не принимает, пока не известна граница суток (A-03). Здесь
   * проверяется ПЕРЕСЧЁТ ПОЛА перед отправкой [Р-83] на витрине США, то есть нужна именно боевая запись, — поэтому
   * граница суток объявлена подтверждённой, КАК ЕСЛИ БЫ Amazon ответил. База изолированная: на другие прогоны это не
   * влияет, а сам факт «с ответом канала витрина США пишет» стоит проверить ровно один раз.
   */
  await db.superuser(`UPDATE platform.marketplace SET time_zone = 'America/Los_Angeles', time_zone_status = 'CONFIRMED',
                             time_zone_source = 'проба Р-83 на витрине США: граница суток объявлена подтверждённой, как если бы A-03 был закрыт'
                       WHERE marketplace = 'ATVPDKIKX0DER'`);
  pool = db.pool('svc_app');
  world = await seedPricingWorld(pool, { provisioningPool: db.pool('svc_provisioning', 1), adminPool: db.pool('svc_admin', 2),
    fixtureTenantId: '10000000-0000-4000-8000-000000000083', fixtureChannelAccountId: ACCOUNT, marketplaces: ['de'], clock: now(),
    fxLoaderPool: db.pool('svc_fx_loader', 1),
    seed: {
      scopes: [
        scope(1), // себестоимость
        scope(2, { cost: eurCost(1000, 700) }), // ставка НДС: 7 % → пол 13,50 €
        scope(3, { guardrails: {} }), // min_price (ограничения маржи нет; себестоимость объявлена — без неё ENGINE не включается, Р-131)
        // курс: USD, налог с продаж, себестоимость 10,00 € по 1,10 → 11,00 $ → пол 13,75 $; по 1,20 → 15,00 $
        scope(4, {
          channelAccountId: US_ACCOUNT, marketplace: 'ATVPDKIKX0DER', currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED',
          cost: { currency: 'EUR', costProfileId: 'cp-usd', unitCostMinor: 1000, fixedFeeMinor: 0, feeRateBp: 1000, tax: { regime: 'SALES_TAX_EXCLUDED' } },
        }),
        scope(5), // контроль: ничего не меняется — запись уходит
        scope(6), // себестоимость выросла между чтением контекста и фиксацией
        scope(7), // повтор после временной ошибки — тоже отправка
        scope(8), // Р-207: цена ровно на полу маржи — стратегия теперь ставит её туда сама
        scope(9), // Р-141 + Р-207: две оценки комиссии — пол стратегии по наибольшему полу, как у базы
        scope(10), // шаг 195 (P0-10): заблокированная единица записи — запись не уходит ни диспетчером, ни мимо него
        scope(11), // шаг 195 (P0-08b): потолок опустили между решением и отправкой — запись не уходит у самого диспетчера
        scope(12), // шаг 195 (P0-08b): оценка комиссии истекла между решением и отправкой — пол не вычисляется, запись не уходит
        scope(13, { // шаг 195.3 (P0-08b): курс ЕЦБ устарел (старше 6 дней) между решением и отправкой — пол не вычисляется, запись не уходит
          channelAccountId: US_ACCOUNT, marketplace: 'ATVPDKIKX0DER', currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED',
          cost: { currency: 'EUR', costProfileId: 'cp-usd-13', unitCostMinor: 1000, fixedFeeMinor: 0, feeRateBp: 1000, tax: { regime: 'SALES_TAX_EXCLUDED' } },
        }),
      ],
      accounts: [{ channelAccountId: US_ACCOUNT, channel: 'AMAZON', region: 'NA', marketplaces: ['ATVPDKIKX0DER'] }],
      marketplaces: { ATVPDKIKX0DER: { currency: 'USD', basis: 'NET' } },
      fxRates: [{ source: 'ECB', rateDate: day(-1), base: 'EUR', quote: 'USD', rateMicros: 1_100_000, availableFrom: new Date(Date.now() - 3_600_000).toISOString() }],
    },
  });
  store = new PgPricingStore(pool);
  queue = new PgWriteQueueStore(pool);
});

after(async () => {
  await db?.drop();
});

const adapter = {
  async planDispatch(_ctx: unknown, writes: readonly FieldWrite[]) {
    return { batches: writes.map((w) => ({ batchId: `b:${w.channelWriteId}`, operation: 'TEST', items: [w], budgetCharges: [], requestCount: 1 })), rejected: [] };
  },
  async dispatch(_ctx: unknown, batch: { batchId: string; items: FieldWrite[] }) {
    sent.push(...batch.items);
    return { batchId: batch.batchId, outcomes: batch.items.map((w) => ({ channelWriteId: w.channelWriteId, status: 'ACCEPTED', appliedImmediately: true })), attemptsMade: 1 };
  },
  async readBack() {
    return { observations: [], failures: [] };
  },
} as unknown as ChannelAdapter;

function dispatcher(clock: () => string = now) {
  return createWriteDispatcher({ store: queue, adapterFor: () => adapter, alerts: { raise: async (a) => { alerts.push(a); } }, now: clock });
}

const ws = (n: number) => world.ids.dbId(`ws-${n}`);

/** Первая цена уходит при фиксации и остаётся в полёте; вторая ждёт в очереди за ней */
/** Черновик решения, как его отдал бы Gate: курс перевода себестоимости — в решении [Р-61] */
async function draft(n: number, amountMinor: number) {
  const ctx = await contextOf(store, world.tenantId, ws(n));
  const d = approved(ctx, amountMinor);
  d.decision.fx = ctx.cost?.fx ?? null;
  return d;
}

async function queueBehindInFlight(n: number, first: number, second: number): Promise<{ inFlight: FieldWrite; pendingWriteId: string }> {
  const r1 = await commit(store, world.tenantId, await draft(n, first));
  assert.ok(r1.status === 'COMMITTED' && r1.decisions[0]!.write, `ws-${n}: first write is dispatched at commit: ${JSON.stringify(r1)}`);
  const r2 = await commit(store, world.tenantId, await draft(n, second));
  assert.ok(r2.status === 'COMMITTED' && r2.decisions[0]!.pendingWriteId, `ws-${n}: second write waits behind the in-flight one: ${JSON.stringify(r2)}`);
  return { inFlight: r1.decisions[0]!.write!, pendingWriteId: r2.decisions[0]!.pendingWriteId! };
}

async function finishInFlight(write: FieldWrite): Promise<void> {
  await queue.recordOutcome(world.tenantId, write, { channelWriteId: write.channelWriteId, status: 'ACCEPTED', appliedImmediately: true }, now(), DEFAULT_RETRY_POLICY);
}

async function writeRow(channelWriteId: string) {
  return inTenant(pool, world.tenantId, async (tx) => (await tx.query(
    `SELECT status, end_reason, end_params FROM tenant_data.channel_write WHERE tenant_id = $1 AND channel_write_id = $2
     UNION ALL
     SELECT final_status, end_reason, end_params FROM tenant_data.channel_write_history WHERE tenant_id = $1 AND channel_write_id = $2`,
    [world.tenantId, channelWriteId])).rows[0]);
}

/** Запись не ушла в канал, завершена перепроверкой границ, алерт поднят */
async function assertBlocked(report: ScopeDispatchReport, channelWriteId: string, label: string): Promise<void> {
  assert.ok(!sent.some((w) => w.channelWriteId === channelWriteId), `${label}: the write reached the channel: ${JSON.stringify(report.steps)}`);
  const ended = report.steps.find((s) => s.action === 'ENDED' && s.channelWriteId === channelWriteId);
  assert.ok(ended && ended.action === 'ENDED' && ended.reason.code === 'WRITE_BLOCKED_BY_BOUND_RECHECK', `${label}: ${JSON.stringify(report.steps)}`);
  const row = await writeRow(channelWriteId);
  assert.deepEqual([row?.status, row?.end_reason, row?.end_params?.violated], ['DISCARDED_STALE', 'WRITE_BLOCKED_BY_BOUND_RECHECK', 'FLOOR'], `${label}: ${JSON.stringify(row)}`);
  assert.ok(alerts.some((a) => a.code === 'PRICE_WRITE_NOT_SENT' && a.details.channelWriteId === channelWriteId), `${label}: no alert`);
}

test('Р-83 control: with nothing changed the queued write goes out after the in-flight one', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(5, 1600, 1610);
  await finishInFlight(inFlight);
  await dispatcher().dispatchScope(world.tenantId, ws(5));
  assert.ok(sent.some((w) => w.channelWriteId === pendingWriteId), 'the control write must be sent — otherwise the tests below prove nothing');
});

/**
 * Р-207 (шаг 72): стратегия, следующая за рынком, ставит цену РОВНО на пол маржи и поднимает до него цену ниже пола. Такая запись
 * должна уходить: перепроверка базы перед отправкой [Р-83] считает пол той же формулой, граница включена. Пол — тем же расчётом,
 * что у Gate и стратегии; на копейку выше — уже чужая цена, и запись, поставленная «на пол», ушла бы в отказ
 */
test('Р-207: a write exactly at the margin floor goes out — the database floor equals the strategy floor to the cent', async () => {
  const floor = storefrontPriceForMarginBp(eurCost(1000), 1000);
  assert.ok(floor.ok && floor.priceMinor === 1524, JSON.stringify(floor));
  const { inFlight, pendingWriteId } = await queueBehindInFlight(8, 1600, floor.priceMinor);
  await finishInFlight(inFlight);
  const report = await dispatcher().dispatchScope(world.tenantId, ws(8));
  assert.ok(sent.some((w) => w.channelWriteId === pendingWriteId && w.value.field === 'PRICE' && w.value.price.amountMinor === 1524), JSON.stringify(report.steps));
  // Отрицательный контроль: на цент ниже пола решение не фиксируется вовсе — пол той же формулой считает база при вставке решения
  const below = await commit(store, world.tenantId, await draft(8, floor.priceMinor - 1));
  assert.ok(below.status === 'CONTEXT_CHANGED' && below.reason.code === 'BELOW_MARGIN_FLOOR', JSON.stringify(below));
});

/**
 * Ревью шага 72, находка 1: контекст решения брал оценку комиссии по наибольшей СТАВКЕ, а база берёт наибольший ПОЛ по всем оценкам
 * [Р-141]. Тариф 10 % и комиссия продавца «0 % + 5,00 €» при себестоимости 10,00 € и НДС 19 %: по тарифу пол 15,24 €, по комиссии
 * продавца — 19,84 €. Стратегия ставит цену ровно на пол [Р-207] — пол ниже базового давал бы отказ базы на каждой оценке
 */
test('Р-207 + Р-141: with two fee estimates the decision context takes the higher margin floor, the same as the database', async () => {
  await db.superuser(`INSERT INTO channel_data.fee_estimate (tenant_id, write_scope_id, source, fee_model, computed_at, valid_until)
                      VALUES ($1, $2, 'SELLER_DECLARED', '{"feeRateBp": 0, "fixedFeeMinor": 500}'::jsonb, now(), now() + interval '30 days')`, [world.tenantId, ws(9)]);
  const ctx = await contextOf(store, world.tenantId, ws(9));
  const margin = resolveMarginFloor(ctx.cost, ctx.guardrails.minMarginBp, 'EUR');
  const [dbFloor] = await inTenant(pool, world.tenantId, async (tx) => (await tx.query(
    `SELECT margin_floor_minor::int AS margin FROM tenant_data.effective_price_floor($1, $2)`, [world.tenantId, ws(9)])).rows);
  assert.deepEqual([margin.kind === 'OK' ? margin.floorMinor : margin, dbFloor?.margin], [1984, 1984], 'the decision floor equals the database floor');
  const at = await commit(store, world.tenantId, await draft(9, 1984));
  assert.equal(at.status, 'COMMITTED', JSON.stringify(at));
  // Отрицательный контроль: пол по тарифу (15,24 €) ниже пола базы — решение на нём не фиксируется
  const tariff = await commit(store, world.tenantId, await draft(9, 1524));
  assert.ok(tariff.status === 'CONTEXT_CHANGED' && tariff.reason.code === 'BELOW_MARGIN_FLOOR', JSON.stringify(tariff));
});

test('Р-83: the unit cost rose between decision and dispatch — the margin floor blocks the write', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(1, 1600, 1610);
  await world.setCost('ws-1', eurCost(1100));
  await finishInFlight(inFlight);
  await assertBlocked(await dispatcher().dispatchScope(world.tenantId, ws(1)), pendingWriteId, 'cost');
});

test('Р-83: the VAT rate rose between decision and dispatch — the margin floor blocks the write', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(2, 1400, 1410);
  await world.setCost('ws-2', eurCost(1000, 1900));
  await finishInFlight(inFlight);
  await assertBlocked(await dispatcher().dispatchScope(world.tenantId, ws(2)), pendingWriteId, 'VAT');
});

test('Р-83: the ECB rate changed between decision and dispatch — the converted cost blocks the write', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(4, 1450, 1460);
  await db.pool('svc_fx_loader', 1).query(
    `INSERT INTO platform.fx_rate (source, rate_date, base_currency, quote_currency, rate, available_from, source_ref)
     VALUES ('ECB', $1, 'EUR', 'USD', 1.2, now(), 'r83 synthetic')`, [day(0)]);
  await finishInFlight(inFlight);
  await assertBlocked(await dispatcher().dispatchScope(world.tenantId, ws(4)), pendingWriteId, 'FX');
});

test('Р-83: min_price rose between decision and dispatch — the absolute floor blocks the write', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(3, 1600, 1610);
  await world.setBound('ws-3', 'min', { amountMinor: 1700, id: 'min-3-raised' });
  await finishInFlight(inFlight);
  await assertBlocked(await dispatcher().dispatchScope(world.tenantId, ws(3)), pendingWriteId, 'min_price');
});

/**
 * Шаг 195 (P0-08b передачи QA): потолок перепроверяет сам диспетчер, а не только смоук прямым UPDATE. Максимальную цену опустили ниже
 * ждущей записи между решением и отправкой — запись завершается перепроверкой границ (CEILING), в канал не уходит, поднимается алерт
 */
test('step 195 (P0-08b): max_price was lowered between decision and dispatch — the dispatcher itself does not send the write', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(11, 1600, 1610);
  // Владелец со вторым фактором: правка без него вошла бы в окно массовой правки (Р-135) и закрыла бы его соседним тестам файла
  await inTenant(db.pool('svc_admin', 1), world.tenantId, (tx) => tx.query(
    `INSERT INTO tenant_data.max_price (tenant_id, scope_type, write_scope_id, currency, price_basis, amount_minor, is_active, version, created_by_membership_id)
     VALUES ($1, 'WRITE_SCOPE', $2, 'EUR', 'GROSS', 1605, true,
             (SELECT max(version) + 1 FROM tenant_data.max_price WHERE tenant_id = $1 AND scope_type = 'WRITE_SCOPE' AND write_scope_id = $2), $3)`,
    [world.tenantId, ws(11), world.ownerMembershipId]), world.userId, { mfa: true });
  await finishInFlight(inFlight);
  const report = await dispatcher().dispatchScope(world.tenantId, ws(11));
  const row = await writeRow(pendingWriteId);
  // Факт — строкой: проверка мутаций читает фактическое значение утверждения
  const fact = `${sent.some((w) => w.channelWriteId === pendingWriteId) ? 'sent' : 'not sent'}; ${row?.status} ${row?.end_reason} ${row?.end_params?.violated}`;
  assert.equal(fact, 'not sent; DISCARDED_STALE WRITE_BLOCKED_BY_BOUND_RECHECK CEILING', 'step 195 (P0-08b): the dispatcher does not send a write above the lowered max_price');
  assert.ok(alerts.some((a) => a.code === 'PRICE_WRITE_NOT_SENT' && a.details.channelWriteId === pendingWriteId), `ceiling: no alert — ${JSON.stringify(report.steps)}`);
});

/**
 * Шаг 195 (P0-08b, Р-244): оценка комиссии истекла между решением и отправкой. Без действующей оценки пол маржи не вычисляется, и цена
 * замерзает (fail-closed): диспетчер завершает запись перепроверкой границ с причиной «нет оценки комиссии», в канал ничего не уходит.
 * Истечение — сокращением срока той же ролью и тем же путём, что посев оценки (upsert по источнику)
 */
test('step 195 (P0-08b): the fee estimate expired between decision and dispatch — the floor cannot be computed and the write does not go out', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(12, 1600, 1610);
  await inTenant(db.pool('svc_admin', 1), world.tenantId, (tx) => tx.query(
    `UPDATE channel_data.fee_estimate SET valid_until = now() - interval '1 millisecond' WHERE tenant_id = $1 AND write_scope_id = $2`,
    [world.tenantId, ws(12)]), world.userId);
  await finishInFlight(inFlight);
  const report = await dispatcher().dispatchScope(world.tenantId, ws(12));
  const row = await writeRow(pendingWriteId);
  const fact = `${sent.some((w) => w.channelWriteId === pendingWriteId) ? 'sent' : 'not sent'}; ${row?.status} ${row?.end_reason} ${row?.end_params?.violated} ${row?.end_params?.cause}`;
  assert.equal(fact, 'not sent; DISCARDED_STALE WRITE_BLOCKED_BY_BOUND_RECHECK FLOOR_UNRESOLVABLE FEE_ESTIMATE_MISSING',
    'step 195 (P0-08b): the dispatcher does not send a write once the fee estimate has expired');
  assert.ok(alerts.some((a) => a.code === 'PRICE_WRITE_NOT_SENT' && a.details.channelWriteId === pendingWriteId), `fee expiry: no alert — ${JSON.stringify(report.steps)}`);
});

/**
 * Шаг 195.3 (P0-08b передачи QA, Р-61): курс ЕЦБ устарел между решением и отправкой. Перевод себестоимости — по курсу не старше 6 дней;
 * старше — пол маржи не вычисляется, и цена замерзает (fail-closed), как при истёкшей оценке комиссии. Устаревание — как в работе, когда
 * загрузчик курсов остановился: самый свежий известный курс уходит на 8 суток назад (журнал курсов только на добавление — сдвиг суперпользователем
 * в обход стража неизменности, только в изолированной базе теста и с возвратом в finally, чтобы соседние тесты видели прежние курсы)
 */
test('step 195.3 (P0-08b): the ECB rate went stale between decision and dispatch — the floor cannot be computed and the write does not go out', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(13, 1600, 1610);
  const shift = (days: number) => db.superuser(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE platform.fx_rate SET rate_date = rate_date + ${days} WHERE source = 'ECB' AND base_currency = 'EUR' AND quote_currency = 'USD'; COMMIT;`);
  await shift(-8);
  try {
    await finishInFlight(inFlight);
    const report = await dispatcher().dispatchScope(world.tenantId, ws(13));
    const row = await writeRow(pendingWriteId);
    const fact = `${sent.some((w) => w.channelWriteId === pendingWriteId) ? 'sent' : 'not sent'}; ${row?.status} ${row?.end_reason} ${row?.end_params?.violated} ${row?.end_params?.cause}`;
    assert.equal(fact, 'not sent; DISCARDED_STALE WRITE_BLOCKED_BY_BOUND_RECHECK FLOOR_UNRESOLVABLE FX_RATE_STALE',
      'step 195.3 (P0-08b): the dispatcher does not send a write once the ECB rate is stale');
    assert.ok(alerts.some((a) => a.code === 'PRICE_WRITE_NOT_SENT' && a.details.channelWriteId === pendingWriteId), `fx stale: no alert — ${JSON.stringify(report.steps)}`);
  } finally {
    await shift(8);
  }
});

test('Р-83: a retry is a dispatch too — the cost rose after a transient channel error, the retry does not go out', async () => {
  const r = await commit(store, world.tenantId, approved(await contextOf(store, world.tenantId, ws(7)), 1610));
  assert.ok(r.status === 'COMMITTED' && r.decisions[0]!.write, JSON.stringify(r));
  const write = r.decisions[0]!.write!;
  await queue.recordOutcome(world.tenantId, write, {
    channelWriteId: write.channelWriteId, status: 'REJECTED', error: { class: 'TRANSIENT', code: 'RATE_LIMITED', scope: 'ITEM', message: 'synthetic', raiseAlert: false },
  }, now(), DEFAULT_RETRY_POLICY);
  await world.setCost('ws-7', eurCost(1100));
  const later = () => new Date(Date.now() + 600_000).toISOString();
  await assertBlocked(await dispatcher(later).dispatchScope(world.tenantId, ws(7)), write.channelWriteId, 'retry');
});

test('Р-83: the cost rose between reading the context and the commit — the decision is not committed and nothing is sent', async () => {
  const ctx = await contextOf(store, world.tenantId, ws(6));
  await world.setCost('ws-6', eurCost(1100));
  const r = await commit(store, world.tenantId, approved(ctx, 1610));
  assert.notEqual(r.status, 'COMMITTED', `the database accepted a price below the new margin floor: ${JSON.stringify(r)}`);
  const writes = await inTenant(pool, world.tenantId, async (tx) => (await tx.query(
    `SELECT count(*)::int AS n FROM tenant_data.channel_write WHERE tenant_id = $1 AND write_scope_id = $2`, [world.tenantId, ws(6)])).rows[0].n);
  assert.equal(writes, 0);
});

test('Р-83: the floor arithmetic in the database equals the code — margin price and cost conversion on 3000 random inputs each', async () => {
  let x = 83;
  const rnd = (n: number) => { x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return x % n; };
  const cases = Array.from({ length: 3000 }, () => ({
    cost: rnd(10) === 0 ? 0 : rnd(5_000_000), fee: rnd(10) === 0 ? 9999 : rnd(4000), tax: [0, 700, 1900, 2000, rnd(6000)][rnd(5)]!, margin: rnd(10) === 0 ? 9999 : rnd(9000),
  }));
  const { rows } = await pool.query(
    `SELECT tenant_data.price_for_margin_bp(c, f, t, m) AS price FROM unnest($1::bigint[], $2::bigint[], $3::bigint[], $4::int[]) WITH ORDINALITY u(c, f, t, m, i) ORDER BY i`,
    [cases.map((c) => c.cost), cases.map((c) => c.fee), cases.map((c) => c.tax), cases.map((c) => c.margin)]);
  let unattainable = 0;
  cases.forEach((c, i) => {
    const code = storefrontPriceForMarginBp({ currency: 'EUR', costProfileId: 'p', unitCostMinor: c.cost, fixedFeeMinor: 0, feeRateBp: c.fee, tax: { regime: 'VAT_INCLUDED', vatRateBp: c.tax } }, c.margin);
    const db = rows[i]!.price === null ? null : Number(rows[i]!.price);
    if (!code.ok) unattainable++;
    assert.equal(db, code.ok ? code.priceMinor : null, `case ${JSON.stringify(c)}`);
  });
  assert.ok(unattainable > 0 && unattainable < cases.length, `both outcomes are exercised (${unattainable} unattainable)`);

  const at = now();
  const fx = Array.from({ length: 3000 }, () => ({ amount: rnd(3_000_000), rate: 500_000 + rnd(1_500_000), toUsd: rnd(2) === 0 }));
  const { rows: converted } = await pool.query(
    `SELECT tenant_data.convert_cost_up(a, CASE WHEN u THEN 'EUR' ELSE 'USD' END, CASE WHEN u THEN 'USD' ELSE 'EUR' END, r) AS v
       FROM unnest($1::bigint[], $2::bigint[], $3::boolean[]) WITH ORDINALITY z(a, r, u, i) ORDER BY i`,
    [fx.map((f) => f.amount), fx.map((f) => f.rate), fx.map((f) => f.toUsd)]);
  fx.forEach((f, i) => {
    const quote = { source: 'ECB' as const, rateDate: at.slice(0, 10), base: 'EUR' as const, quote: 'USD', rateMicros: f.rate, availableFrom: at };
    const code = convertMinor(f.amount, f.toUsd ? 'EUR' : 'USD', f.toUsd ? 'USD' : 'EUR', [quote], at, 'UP');
    assert.ok(code.ok);
    assert.equal(Number(converted[i]!.v), code.amountMinor, `fx case ${JSON.stringify(f)}`);
  });
});

/**
 * Шаг 195 (P0 передачи QA, п. 10): заблокированное предложение не пишется. Единицу блокирует путь решения (неизвестная ошибка,
 * чужой репрайсер Р-115, рамки канала без значений Р-250, ответ не о том SKU Р-205). Требование из письма: «blocked offers are not
 * written». Две стороны: диспетчер такую запись не отправляет, а прямая отправка мимо диспетчера (роль диспетчера, тот же UPDATE,
 * что делает его захват) отказывает база своей причиной — страж `channel_write_before_update` [Р-94].
 */
test('step 195 (P0-10): a blocked write scope sends nothing — the dispatcher holds the write and a direct dispatch is refused by the database', async () => {
  const { inFlight, pendingWriteId } = await queueBehindInFlight(10, 1600, 1610);
  const dispatcherPool = db.pool('svc_dispatcher', 1);
  const asDispatcher = (sql: string, id: string) => inTenant(dispatcherPool, world.tenantId, async (tx) => {
    try {
      await tx.query(sql, [world.tenantId, id]);
      return 'accepted';
    } catch (error) {
      return (error as Error).message;
    }
  });
  // Канал отказал записи в полёте (временная ошибка — она ждёт повтора), затем путь решения блокирует единицу (его право —
  // только ACTIVE → BLOCKED, шаг 17); ждущая запись становится BLOCKED сама
  assert.equal(await asDispatcher(`UPDATE tenant_data.channel_write SET status = 'FAILED', last_error_code = 'KFL_TIMEOUT' WHERE tenant_id = $1 AND channel_write_id = $2`,
    inFlight.channelWriteId), 'accepted');
  await inTenant(pool, world.tenantId, (tx) => tx.query(
    `UPDATE tenant_data.write_scope SET status = 'BLOCKED' WHERE tenant_id = $1 AND write_scope_id = $2`, [world.tenantId, ws(10)]));
  const report = await dispatcher().dispatchScope(world.tenantId, ws(10));
  // Сообщение утверждения постоянное (метка проверки каталога мутаций), шаги диспетчера — в диагностике ниже
  if (sent.some((w) => w.channelWriteId === pendingWriteId || w.channelWriteId === inFlight.channelWriteId)) console.error(JSON.stringify(report.steps));
  assert.deepEqual(sent.filter((w) => w.channelWriteId === pendingWriteId || w.channelWriteId === inFlight.channelWriteId)
    .map((w) => (w.channelWriteId === pendingWriteId ? 'the queued write was sent' : 'the failed write was retried')), [],
  'step 195 (P0-10): the dispatcher sends nothing of a blocked scope');
  // Мимо диспетчера, тем же UPDATE, что делает его захват: повтор отказавшей записи и вывод ждущей из BLOCKED — отказ базы своей причиной
  const refused = [
    await asDispatcher(`UPDATE tenant_data.channel_write SET status = 'DISPATCHED', attempt_count = attempt_count + 1 WHERE tenant_id = $1 AND channel_write_id = $2`, inFlight.channelWriteId),
    await asDispatcher(`UPDATE tenant_data.channel_write SET status = 'PENDING' WHERE tenant_id = $1 AND channel_write_id = $2`, pendingWriteId),
  ];
  assert.deepEqual(refused.map((r) => r.replace(/^write_scope \S+ is /, 'write_scope … is ')),
    ['write_scope … is BLOCKED: write cannot proceed', 'write_scope … is BLOCKED: write cannot proceed'],
    'step 195 (P0-10): a direct dispatch of a write in a blocked scope');
  assert.deepEqual([(await writeRow(inFlight.channelWriteId))?.status, (await writeRow(pendingWriteId))?.status], ['FAILED', 'BLOCKED']);
});
