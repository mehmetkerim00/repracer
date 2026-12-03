import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdapterCallContext, ChannelAdapter, FieldWrite, Instant } from '@repracer/channel-port';
import { DEFAULT_RETRY_POLICY } from '@repracer/write-dispatcher';
import { InMemoryPricingStore, type MemorySeedScope } from './memory-store.ts';
import { createPricingPipeline } from './index.ts';

/**
 * Шаг 192 [Р-258] в хранилище стенда — то же правило, что страж базы 0241 (`stop-superseded-step192.pg.test.ts`): запись, ждавшая в очереди
 * всю остановку, после снятия не уходит, а единица ждёт переоценки (STOP_HELD), пока остановка действует, — и решается заново после снятия.
 * Первая запись — «исход неизвестен»: остаётся в полёте, и вторая встаёт за ней. Данные синтетические.
 */
let nowMs = Date.parse('2026-12-03T10:00:00.000Z');
const clock = () => new Date(nowMs).toISOString() as Instant;
const scope: MemorySeedScope = {
  writeScopeId: 'ws', productId: 'p', channelAccountId: 'acc', marketplace: 'de', externalUnitId: '1920', channelProductRef: '1920', condition: 'new',
  currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', strategy: { strategyId: 'st', version: 1, params: { type: 'FIXED', priceMinor: 2000 }, deadbandMinor: 0 },
  currentPriceMinor: 1850, minPrice: { amountMinor: 1500, id: 'min' }, maxPrice: { amountMinor: 2500, id: 'max' },
  cost: { currency: 'EUR', costProfileId: 'cp', unitCostMinor: 100, fixedFeeMinor: 0, feeRateBp: 1000, tax: { regime: 'VAT_INCLUDED', vatRateBp: 1900 } },
};

test('step 192 [Р-258]: the stand store supersedes a write that waited through a stop and asks to decide the price again', async () => {
  const store = new InMemoryPricingStore({ channel: 'KAUFLAND', scopes: [scope] }, { now: clock });
  const sent: FieldWrite[] = [];
  let unknown = true;
  const adapter = {
    async planDispatch(_ctx: unknown, writes: readonly FieldWrite[]) {
      return { batches: writes.map((w) => ({ batchId: `b:${w.channelWriteId}`, operation: 'TEST', items: [w], budgetCharges: [], requestCount: 1 })), rejected: [] };
    },
    async dispatch(_ctx: unknown, batch: { batchId: string; items: FieldWrite[] }) {
      sent.push(...batch.items);
      const outcomes = batch.items.map((w) => unknown
        ? { channelWriteId: w.channelWriteId, status: 'OUTCOME_UNKNOWN', error: { class: 'TRANSIENT', code: 'TIMEOUT', scope: 'ITEM', message: 'synthetic', raiseAlert: false } }
        : { channelWriteId: w.channelWriteId, status: 'ACCEPTED', appliedImmediately: true });
      unknown = false;
      return { batchId: batch.batchId, outcomes, attemptsMade: 1 };
    },
    async readBack() {
      return { observations: [], failures: [] };
    },
  } as unknown as ChannelAdapter;
  const pipeline = createPricingPipeline({ store, adapter, alerts: { raise: async () => undefined }, logger: { log: () => undefined }, now: clock });
  const ctx = { tenantId: 't', channelAccountId: 'acc', correlationId: 'step192', deadline: '2026-12-03T11:00:00.000Z' } as unknown as AdapterCallContext;

  await pipeline.recompute(ctx, 'ws', { type: 'SCHEDULE' });
  const first = sent[0]!;
  nowMs += 1_000;
  const queued = await pipeline.recompute(ctx, 'ws', { type: 'SCHEDULE' });
  assert.ok(queued.channelWriteId && queued.channelWriteId !== first.channelWriteId, 'the second version waits behind the write in flight');

  const owner = { membershipId: 'membership-owner', userId: 'user-owner' };
  const stop = await store.stopPricing('t', { scope: 'STOREFRONT', channelAccountId: 'acc', marketplace: 'de', stoppedAt: clock(), stoppedByMembershipId: owner.membershipId, stoppedByUserId: owner.userId, note: 'Synthetic storefront stop, step 192' });
  assert.equal(stop.status, 'STOPPED');
  nowMs += 60_000;
  assert.equal((await store.releaseStop('t', stop.status === 'STOPPED' ? stop.stop.stopId : '', { ...owner, mfa: true, note: 'Synthetic resume, step 192', at: clock() })).status, 'RELEASED');
  nowMs += 60_000;
  // Канал применил первую запись (её исход был неизвестен) — слот свободен, диспетчер берёт вторую
  await store.recordReconciliation('t', first, { kind: 'APPLIED' }, clock(), DEFAULT_RETRY_POLICY);
  const r = await store.claimNext('t', 'ws', clock(), DEFAULT_RETRY_POLICY);
  assert.deepEqual(r.kind === 'ENDED' ? [r.status, r.reason.code, r.reason.params.stopKind] : r, ['DISCARDED_STALE', 'WRITE_SUPERSEDED_BY_STOP', 'PRICE_STOP'],
    'step 192: the write queued before the stop is not sent after the resume');
  assert.deepEqual((await store.listFloorRaiseScopes('t', 'acc', clock(), 10)).map((c) => [c.writeScopeId, c.after]), [['ws', 'STOP_HELD']],
    'the unit waits for a fresh decision');
  const before = sent.length;
  await pipeline.recomputeScheduled(ctx, { limit: 10 });
  assert.equal(sent.length, before, 'the price on the storefront is already the strategy price: decided again, nothing to send');
  assert.deepEqual(await store.listFloorRaiseScopes('t', 'acc', clock(), 10), [], 'the request is consumed by the fresh decision');
  assert.ok(!sent.some((w) => w.channelWriteId === queued.channelWriteId), 'the superseded write never reached the channel');
});
