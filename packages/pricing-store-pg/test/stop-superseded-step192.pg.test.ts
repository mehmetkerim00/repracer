import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AdapterCallContext, ChannelAdapter, FieldWrite } from '@repracer/channel-port';
import { createPricingPipeline, standUserOf, type MemorySeedScope, type StopRecord } from '@repracer/pricing-pipeline';
import { DEFAULT_RETRY_POLICY } from '@repracer/write-dispatcher';
import { inTenant, PgPricingStore, PgWriteQueueStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '../src/index.ts';
import { randomUUID } from 'node:crypto';
import { approved, commit, contextOf, engineCost, explained } from './drafts.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг 192 [Р-258] (матрица C отчёта Мердана 2 декабря, п. 7; решение владельца 2026-12-03): запись цены, ждавшая в очереди ВСЮ остановку,
 * после снятия не уходит как есть. Диспетчер в это время её не трогал — впереди была запись в полёте или процесс стоял, — и до шага она
 * уходила после снятия с ценой, решённой по данным до остановки. Теперь:
 *  1. отправку отклоняет база (0241): остановка снята ПОСЛЕ создания записи — запись завершается `WRITE_SUPERSEDED_BY_STOP`, в канал не идёт;
 *  2. база ставит запрос на переоценку (STOP_HELD), и первый же пересчёт по расписанию решает цену заново обычным путём;
 *  3. повтор отказавшей записи под остановкой — `PRICING_STOPPED` (как шаг 191), но и он теперь пересчитывается после снятия; повтор, срок
 *     которого наступил уже после снятия, — тоже вытеснен остановкой.
 * Остановки — все три вида: человеком (тенант, аккаунт, витрина), недоверие каналу, системная (только цена из данных конкурентов).
 * Момент снятия — часы базы: часы консоли (в демо виртуальные) могут отставать или спешить, и правило от них не зависит.
 * Контроли: запись, созданная после снятия, уходит; цену не из данных конкурентов системная остановка не трогает. Данные синтетические.
 */

/**
 * Случаи — по одной единице на одном аккаунте (посев заводит один аккаунт на канал): тесты файла идут по очереди, и каждая остановка снята
 * раньше, чем следующий случай создаёт свои записи. Пересчёт по расписанию решает и единицы других случаев — утверждения смотрят на свою
 */
const ACCOUNT = '20000000-0000-4000-8000-000000001920';
const CASES = ['tenant', 'account', 'storefront', 'distrust', 'halt', 'retry', 'late', 'control'] as const;
type Case = (typeof CASES)[number];
const now = () => new Date().toISOString();
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
const FIXED = { strategyId: 'st-fixed', version: 1, params: { type: 'FIXED', priceMinor: 2000 }, deadbandMinor: 0 } as const;
const MATCH = { strategyId: 'st-match', version: 1, params: { type: 'MATCH_BUYBOX', undercutMinor: 1, holdWhenWinning: true, atBound: 'CAP' }, deadbandMinor: 0 } as const;

function scope(c: Case, strategy: MemorySeedScope['strategy'] = FIXED): MemorySeedScope {
  const n = CASES.indexOf(c) + 1;
  return {
    writeScopeId: `ws-${c}`, productId: `prod-${c}`, channelAccountId: ACCOUNT, marketplace: 'de', externalUnitId: String(19200 + n), channelProductRef: `39219${n}`,
    condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', cost: engineCost(), strategy,
    currentPriceMinor: 1850, minPrice: { amountMinor: 1500, id: `min-${c}` }, maxPrice: { amountMinor: 2500, id: `max-${c}` },
  };
}

let db: IsolatedDatabase;
let pool: PgPool;
let admin: PgPool;
let world: SeededPricingWorld;
let store: PgPricingStore;
let queue: PgWriteQueueStore;
let owner: { membershipId: string; userId: string };
const sent: FieldWrite[] = [];

before(async () => {
  db = await createIsolatedDatabase('step192');
  pool = db.pool('svc_app');
  admin = db.pool('svc_admin', 2);
  world = await seedPricingWorld(pool, {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: admin,
    fixtureTenantId: '10000000-0000-4000-8000-000000000192', fixtureChannelAccountId: ACCOUNT, marketplaces: ['de'], clock: now(),
    seed: { scopes: CASES.map((c) => scope(c, c === 'halt' ? MATCH : FIXED)) },
  });
  store = new PgPricingStore(pool, { adminPool: admin });
  queue = new PgWriteQueueStore(pool, { scanPool: db.pool('svc_dispatcher', 1) });
  owner = { membershipId: world.ids.dbId('membership-owner'), userId: world.ids.dbId(standUserOf('membership-owner')) };
  /**
   * У каждой единицы — свежее решение, применённое каналом (18,60 €): пересчёт по расписанию берёт единицу без решения за сутки, и без этого
   * первый же заход одного случая решил бы единицы следующих — их цена до остановки была бы уже 20,00 €, и «решить заново» давало бы
   * честное «уже на цели» вместо отправки
   */
  for (const c of CASES) {
    const r = await decide(c, 1860);
    assert.ok(r.status === 'COMMITTED' && r.decisions[0]!.write, JSON.stringify(r));
    await applied(r.decisions[0]!.write!);
  }
});

after(async () => {
  await db?.drop();
});

const ws = (c: Case) => world.ids.dbId(`ws-${c}`);
const account = (_c: Case) => world.channelAccountId;
/**
 * Решение одобрено и зафиксировано путём решения. Цена из данных конкурентов (единица «halt», Buy Box) несёт ссылку на снимок —
 * слепок решения из данных конкурентов без неё база не принимает (снимок синтетический, сам снимок пути решения не нужен)
 */
async function decide(c: Case, price: number) {
  const draft = approved(await contextOf(store, world.tenantId, ws(c)), price);
  if (c !== 'halt') return commit(store, world.tenantId, draft);
  const s = draft.context.scope;
  return store.commitEvaluation(world.tenantId, {
    key: { channelAccountId: s.channelAccountId, marketplace: s.marketplace, channelProductRef: s.channelProductRef, condition: s.condition }, now: now(),
    decisions: [explained(draft, { competitorSnapshotId: randomUUID(), source: 'KAUFLAND_BUYBOX', observedAt: now() })],
  });
}

/** Первая версия уходит сразу (путь решения отправляет свою запись сам) и остаётся в полёте; вторая ждёт за ней в очереди */
async function queuedBehindInFlight(c: Case): Promise<{ first: FieldWrite; queuedId: string }> {
  const first = await decide(c, 1900);
  assert.ok(first.status === 'COMMITTED' && first.decisions[0]!.write, JSON.stringify(first));
  const second = await decide(c, 1950);
  const queuedId = second.status === 'COMMITTED' ? (second.decisions[0] as { pendingWriteId?: string }).pendingWriteId : undefined;
  assert.ok(queuedId, `the second version waits in the queue — ${JSON.stringify(second)}`);
  return { first: first.decisions[0]!.write!, queuedId };
}

/** Канал принял и применил запись в полёте — слот единицы свободен, диспетчер берёт следующую */
const applied = (write: FieldWrite) =>
  queue.recordOutcome(world.tenantId, write, { channelWriteId: write.channelWriteId, status: 'ACCEPTED', appliedImmediately: true } as never, now() as never, DEFAULT_RETRY_POLICY);

async function stopPricing(scopeType: StopRecord['scope'], c: Case, stoppedAt = now()): Promise<string> {
  const r = await store.stopPricing(world.tenantId, {
    scope: scopeType, channelAccountId: scopeType === 'TENANT' ? null : account(c), marketplace: scopeType === 'STOREFRONT' ? 'de' : null,
    stoppedAt, stoppedByMembershipId: owner.membershipId, stoppedByUserId: owner.userId, note: `Synthetic ${scopeType} stop, step 192`,
  });
  assert.ok(r.status === 'STOPPED', JSON.stringify(r));
  return r.stop.stopId;
}
const resume = async (stopId: string, at = now()) =>
  assert.equal((await store.releaseStop(world.tenantId, stopId, { ...owner, mfa: true, note: 'Synthetic resume, step 192', at })).status, 'RELEASED');

/** Строка записи: ждущая — в горячей очереди, завершённая — в истории записей */
const writeRow = (id: string) => inTenant(pool, world.tenantId, async (tx) => (await tx.query(
  `SELECT status, end_reason, end_params FROM tenant_data.channel_write WHERE tenant_id = $1 AND channel_write_id = $2
   UNION ALL SELECT final_status, end_reason, end_params FROM tenant_data.channel_write_history WHERE tenant_id = $1 AND channel_write_id = $2`, [world.tenantId, id])).rows[0]);

/** Запросы на переоценку единицы — строкой (`none` — нет ни одного): проверка мутаций читает фактическое значение утверждения */
const requests = (c: Case) => inTenant(pool, world.tenantId, async (tx) => (await tx.query(
  `SELECT reason FROM tenant_data.floor_raise_request WHERE tenant_id = $1 AND write_scope_id = $2 ORDER BY reason`, [world.tenantId, ws(c)])).rows.map((r) => String(r.reason)).join(',') || 'none');

/** Диспетчер берёт следующую запись единицы — тем же захватом, что обход и событие `scope.write.v1` */
const claim = (c: Case, at = now()) => queue.claimNext(world.tenantId, ws(c), at as never, DEFAULT_RETRY_POLICY);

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
const pipeline = () => createPricingPipeline({ store, adapter, alerts: { raise: async () => undefined }, logger: { log: () => undefined }, now: () => now() as never });
const ctxOf = (c: Case): AdapterCallContext => ({ tenantId: world.tenantId as never, channelAccountId: account(c) as never, correlationId: 'step192', deadline: inMs(60_000) as never });
const sentTo = (c: Case) => sent.filter((w) => w.writeScope.writeScopeId === ws(c));

/** Пересчёт по расписанию — первый заход после снятия: решает цену заново и отправляет её обычным путём */
async function recomputedAfterResume(c: Case, supersededId: string): Promise<void> {
  const listed = await store.listFloorRaiseScopes(world.tenantId, account(c), now() as never, 10);
  assert.ok(listed.some((r) => r.writeScopeId === ws(c) && r.after === 'STOP_HELD'), `step 192: after the resume the scheduled recompute takes the unit — ${JSON.stringify(listed)}`);
  const before = sentTo(c).length;
  await pipeline().recomputeScheduled(ctxOf(c), { limit: 10 });
  const fresh = sentTo(c).slice(before);
  // Стратегия — фиксированная цена 20,00 €: цена на витрине 19,00 € (первая версия), решение заново — 20,00 €, а не 19,50 € из очереди
  assert.deepEqual(fresh.map((w) => (w.value as { price: { amountMinor: number } }).price.amountMinor), [2000], 'step 192: the price is decided again and sent');
  assert.ok(!sent.some((w) => w.channelWriteId === supersededId), 'the superseded write never reached the channel');
  assert.equal(await requests(c), 'none', 'the recompute consumes the request');
}

for (const [c, scopeType] of [['tenant', 'TENANT'], ['account', 'CHANNEL_ACCOUNT'], ['storefront', 'STOREFRONT']] as const) {
  test(`step 192 (1) [Р-258]: a write that waited in the queue through a ${scopeType} stop is not sent after the resume — it is superseded and the price is decided again`, async () => {
    const { first, queuedId } = await queuedBehindInFlight(c);
    // Витрина: часы консоли отстают на час (в демо часы мира виртуальные) — момент снятия всё равно берётся по часам базы
    const behind = c === 'storefront' ? (ms: number) => new Date(Date.now() - 3_600_000 + ms).toISOString() : null;
    const stopId = await stopPricing(scopeType, c, behind?.(0));
    assert.equal(await requests(c), 'none', 'nothing ended yet: the dispatcher has not touched the queued write');
    await resume(stopId, behind?.(60_000));
    await applied(first);
    const r = await claim(c);
    assert.equal(r.kind, 'ENDED', `step 192: the write queued before the ${scopeType} stop is not sent after the resume`);
    assert.deepEqual(r.kind === 'ENDED' ? [r.status, r.reason.code, r.reason.params.stopKind, r.reason.params.stopId] : r,
      ['DISCARDED_STALE', 'WRITE_SUPERSEDED_BY_STOP', 'PRICE_STOP', stopId], 'the dispatcher ends it with the stop as its reason');
    const row = await writeRow(queuedId);
    assert.deepEqual([row.status, row.end_reason, row.end_params?.stopId], ['DISCARDED_STALE', 'WRITE_SUPERSEDED_BY_STOP', stopId], 'the reason is in the database');
    assert.equal(await requests(c), 'STOP_HELD', 'step 192: the database asks to decide the price again');
    await recomputedAfterResume(c, queuedId);
  });
}

test('step 192 (1) [Р-258, Р-118]: a write that waited through a channel distrust is superseded after its release', async () => {
  const { first, queuedId } = await queuedBehindInFlight('distrust');
  const distrustId = await inTenant(pool, world.tenantId, async (tx) => String((await tx.query(
    `INSERT INTO channel_data.channel_distrust (tenant_id, channel_account_id, channel, marketplace, reason_code, details, detected_at)
     VALUES ($1, $2, 'KAUFLAND', 'de', 'PRICE_BASIS_MISMATCH', '{}', now()) RETURNING channel_distrust_id`, [world.tenantId, account('distrust')])).rows[0].channel_distrust_id));
  assert.equal(await store.releaseDistrust(world.tenantId, distrustId, { ...owner, mfa: true, note: 'Synthetic distrust release, step 192', at: now() }), 'RELEASED');
  await applied(first);
  const r = await claim('distrust');
  assert.equal(r.kind, 'ENDED', 'step 192: the write queued before the distrust is not sent after its release');
  assert.deepEqual(r.kind === 'ENDED' ? [r.reason.code, r.reason.params.stopKind, r.reason.params.stopId] : r, ['WRITE_SUPERSEDED_BY_STOP', 'CHANNEL_DISTRUST', distrustId]);
  assert.equal(await requests('distrust'), 'STOP_HELD');
  await recomputedAfterResume('distrust', queuedId);
});

test('step 192 (1) [Р-258, Р-51]: a competitor-derived write that waited through a system halt is superseded after the release', async () => {
  const { first, queuedId } = await queuedBehindInFlight('halt');
  const haltId = await inTenant(pool, world.tenantId, async (tx) => String((await tx.query(
    `INSERT INTO channel_data.pricing_halt (tenant_id, channel_account_id, channel, marketplace, reason_code, halted_at, review_window)
     VALUES ($1, $2, 'KAUFLAND', 'de', 'CHANNEL_MASS_SHIFT', now(), interval '30 minutes') RETURNING pricing_halt_id`, [world.tenantId, account('halt')])).rows[0].pricing_halt_id));
  await store.releaseHalt(world.tenantId, haltId, {
    kind: 'MANUAL_RELEASE', outcome: 'RELEASED', sampleSize: 0, failedCount: 0, details: {}, ...owner, mfa: true, note: 'Synthetic halt release, step 192', at: now(),
  });
  await applied(first);
  const r = await claim('halt');
  assert.equal(r.kind, 'ENDED', 'step 192: the competitor-derived write queued before the halt is not sent after its release');
  assert.deepEqual(r.kind === 'ENDED' ? [r.reason.code, r.reason.params.stopKind, r.reason.params.stopId] : r, ['WRITE_SUPERSEDED_BY_STOP', 'PRICING_HALT', haltId]);
  assert.equal((await writeRow(queuedId)).end_reason, 'WRITE_SUPERSEDED_BY_STOP');
});

test('step 192 (3) [Р-258]: a retry during a stop stays PRICING_STOPPED and is decided again after the resume; a retry due after the resume is superseded', async () => {
  // Отказ канала до остановки: запись ждёт повтора
  const committed = await decide('retry', 1900);
  assert.ok(committed.status === 'COMMITTED' && committed.decisions[0]!.write);
  const write = committed.decisions[0]!.write!;
  const transient = { channelWriteId: write.channelWriteId, status: 'REJECTED', error: { class: 'TRANSIENT', code: 'UNAVAILABLE', scope: 'ITEM', message: 'synthetic', raiseAlert: false } };
  await queue.recordOutcome(world.tenantId, write, transient as never, now() as never, DEFAULT_RETRY_POLICY);
  const stopId = await stopPricing('STOREFRONT', 'retry');
  const held = await claim('retry', inMs(10 * 60_000));
  assert.deepEqual(held.kind === 'ENDED' ? [held.reason.code, held.reason.params.stopId] : held, ['PRICING_STOPPED', stopId], 'the retry under the stop stays PRICING_STOPPED');
  assert.equal(await requests('retry'), 'STOP_HELD', 'step 192: a retry held by the stop asks to decide the price again');
  const whileStopped = await store.listFloorRaiseScopes(world.tenantId, account('retry'), now() as never, 10);
  assert.ok(!whileStopped.some((x) => x.writeScopeId === ws('retry')), 'while the stop holds the scheduled recompute leaves the unit alone');
  await resume(stopId);
  await recomputedAfterResume('retry', write.channelWriteId);

  // Повтор, срок которого наступил уже после снятия: диспетчер не трогал его всю остановку
  const again = await decide('retry', 1950);
  const second = again.status === 'COMMITTED' ? again.decisions[0]!.write : null;
  assert.ok(second, JSON.stringify(again));
  await queue.recordOutcome(world.tenantId, second, { ...transient, channelWriteId: second.channelWriteId } as never, now() as never, DEFAULT_RETRY_POLICY);
  const stop2 = await stopPricing('CHANNEL_ACCOUNT', 'retry');
  await resume(stop2);
  const late = await claim('retry', inMs(10 * 60_000));
  assert.equal(late.kind, 'ENDED', 'step 192: a retry due after the resume is superseded by the stop');
  assert.deepEqual(late.kind === 'ENDED' ? [late.reason.code, late.reason.params.stopId] : late, ['WRITE_SUPERSEDED_BY_STOP', stop2]);
  assert.ok(!sent.some((w) => w.channelWriteId === second.channelWriteId), 'the superseded retry never reached the channel');
});

test('step 192 (control): a write created after the resume goes out; a halt does not touch a price that is not competitor-derived', async () => {
  // Часы консоли спешат на час: снятие «в будущем» не делает вытесненной запись, созданную после него
  const stopId = await stopPricing('CHANNEL_ACCOUNT', 'late', inMs(3_600_000));
  await resume(stopId, inMs(3_660_000));
  const { first, queuedId } = await queuedBehindInFlight('late');
  await applied(first);
  const r = await claim('late');
  assert.equal(r.kind, 'DISPATCH', 'step 192 (control): a write created after the resume is sent');
  assert.equal(r.kind === 'DISPATCH' ? r.write.channelWriteId : null, queuedId);

  const c = await queuedBehindInFlight('control');
  const haltId = await inTenant(pool, world.tenantId, async (tx) => String((await tx.query(
    `INSERT INTO channel_data.pricing_halt (tenant_id, channel_account_id, channel, marketplace, reason_code, halted_at, review_window)
     VALUES ($1, $2, 'KAUFLAND', 'de', 'CHANNEL_MASS_SHIFT', now(), interval '30 minutes') RETURNING pricing_halt_id`, [world.tenantId, account('control')])).rows[0].pricing_halt_id));
  await store.releaseHalt(world.tenantId, haltId, {
    kind: 'MANUAL_RELEASE', outcome: 'RELEASED', sampleSize: 0, failedCount: 0, details: {}, ...owner, mfa: true, note: 'Synthetic halt release, step 192', at: now(),
  });
  await applied(c.first);
  const fixed = await claim('control');
  assert.equal(fixed.kind, 'DISPATCH', 'step 192 (control): Р-51 — a fixed price is not held by a system halt, before or after');
  assert.equal(fixed.kind === 'DISPATCH' ? fixed.write.channelWriteId : null, c.queuedId);
});
