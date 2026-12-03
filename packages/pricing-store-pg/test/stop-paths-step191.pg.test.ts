import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { MemorySeedScope, StopRecord } from '@repracer/pricing-pipeline';
import { standUserOf } from '@repracer/pricing-pipeline';
import { DEFAULT_RETRY_POLICY } from '@repracer/write-dispatcher';
import { createPool, inTenant, PgPricingStore, PgWriteQueueStore, seedPricingWorld, type SeededPricingWorld } from '../src/index.ts';
import { approved, commit, contextOf, engineCost } from './drafts.ts';
import { requireEnv } from './isolated-db.ts';

/**
 * Шаг 191 (отчёт Мердана 2 декабря, раздел 4 — матрица C): остановка человеком держит цену НА СЕРВЕРЕ по каждому пути, а не только у
 * остановки всего пространства. Прежние тесты применения брали только TENANT; здесь — аккаунт и витрина:
 *  1. запись, поставленная в очередь ДО остановки, не уходит: диспетчер при захвате получает отказ стража `channel_write_stop_guard` и
 *     завершает её `PRICING_STOPPED` (стадия DISPATCH);
 *  2. повтор записи, отказавшей до остановки, не уходит;
 *  3. решение под остановкой аккаунта или витрины не фиксируется (CONTEXT_CHANGED, PRICING_STOPPED);
 *  4. перекрытие: снятие одной остановки оставляет действующей другую — цена держится, пока снята не последняя; держит самая широкая.
 * Данные синтетические.
 */

const url = requireEnv('REPRACER_PG_URL');
const pool = createPool(url, { max: 4, applicationName: 'repracer-stop-paths-191' });
const provisioning = createPool(url.replace('svc_app@', 'svc_provisioning@'), { max: 1, applicationName: 'repracer-test-provisioning' });
const admin = createPool(url.replace('svc_app@', 'svc_admin@'), { max: 2, applicationName: 'repracer-test-admin' });
const scanPool = createPool(url.replace('svc_app@', 'svc_dispatcher@'), { max: 2, applicationName: 'repracer-dispatcher-scan' });
after(async () => {
  await pool.end();
  await provisioning.end();
  await admin.end();
  await scanPool.end();
});

const ACCOUNT = '20000000-0000-4000-8000-000000000191';
const now = () => new Date().toISOString();
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();

function scope(n: number): MemorySeedScope {
  return {
    writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: ACCOUNT, marketplace: 'de', externalUnitId: String(19100 + n), channelProductRef: `36291${n}`,
    condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', cost: engineCost(), strategy: { strategyId: 'st', version: 1, params: { type: 'FIXED', priceMinor: 1900 }, deadbandMinor: 0 },
    currentPriceMinor: 1850, minPrice: { amountMinor: 1500, id: `min-${n}` }, maxPrice: { amountMinor: 2500, id: `max-${n}` },
  };
}

const seed = (tenantSuffix: string): Promise<SeededPricingWorld> => seedPricingWorld(pool, {
  provisioningPool: provisioning, adminPool: admin, fixtureTenantId: `10000000-0000-4000-8000-${tenantSuffix}`, fixtureChannelAccountId: ACCOUNT,
  marketplaces: ['de'], clock: now(), seed: { scopes: [scope(1)] },
});

function people(w: SeededPricingWorld) {
  const store = new PgPricingStore(pool, { adminPool: admin });
  const owner = { membershipId: w.ids.dbId('membership-owner'), userId: w.ids.dbId(standUserOf('membership-owner')) };
  const stop = async (scopeType: 'TENANT' | 'CHANNEL_ACCOUNT' | 'STOREFRONT'): Promise<string> => {
    const record: StopRecord = {
      scope: scopeType, channelAccountId: scopeType === 'TENANT' ? null : w.channelAccountId, marketplace: scopeType === 'STOREFRONT' ? 'de' : null,
      stoppedAt: now(), stoppedByMembershipId: owner.membershipId, stoppedByUserId: owner.userId, note: `Synthetic ${scopeType} stop, step 191`,
    };
    const r = await store.stopPricing(w.tenantId, record);
    assert.ok(r.status === 'STOPPED', JSON.stringify(r));
    return r.stop.stopId;
  };
  const resume = async (stopId: string) =>
    assert.equal((await store.releaseStop(w.tenantId, stopId, { ...owner, mfa: true, note: 'Synthetic resume, step 191', at: now() })).status, 'RELEASED');
  const decide = async (price = 1900) => commit(store, w.tenantId, approved(await contextOf(store, w.tenantId, w.ids.dbId('ws-1')), price));
  return { store, stop, resume, decide };
}

/** Строка записи: ждущая — в горячей очереди, завершённая — в истории записей */
const writeRow = (w: SeededPricingWorld, id: string) => inTenant(pool, w.tenantId, async (tx) => (await tx.query(
  `SELECT status, end_reason FROM tenant_data.channel_write WHERE tenant_id = $1 AND channel_write_id = $2
   UNION ALL SELECT final_status, end_reason FROM tenant_data.channel_write_history WHERE tenant_id = $1 AND channel_write_id = $2`, [w.tenantId, id])).rows[0]);

/** Окончание записи в полёте: канал принял и применил — слот единицы свободен, диспетчер берёт следующую */
const applied = (queue: PgWriteQueueStore, w: SeededPricingWorld, write: Parameters<PgWriteQueueStore['recordOutcome']>[1]) =>
  queue.recordOutcome(w.tenantId, write, { channelWriteId: write.channelWriteId, status: 'ACCEPTED', appliedImmediately: true } as never, now() as never, DEFAULT_RETRY_POLICY);

for (const [n, scopeType] of [['000000000191', 'CHANNEL_ACCOUNT'], ['000000000192', 'STOREFRONT']] as const) {
  test(`step 191 (C1, C3, C7): a write queued before a ${scopeType} stop is not sent — the dispatcher ends it PRICING_STOPPED; a new decision under the stop is not committed`, async () => {
    const w = await seed(n);
    const { stop, resume, decide } = people(w);
    const queue = new PgWriteQueueStore(pool, { scanPool });
    // Первая версия уходит сразу (путь решения отправляет свою запись сам); вторая, решённая, пока первая в полёте, ждёт в очереди
    const first = await decide(1900);
    assert.ok(first.status === 'COMMITTED' && first.decisions[0]!.write, JSON.stringify(first));
    const second = await decide(1950);
    const queuedId = second.status === 'COMMITTED' ? (second.decisions[0] as { pendingWriteId?: string }).pendingWriteId : undefined;
    assert.ok(queuedId, `the second version is queued — ${JSON.stringify(second)}`);
    assert.equal((await writeRow(w, queuedId)).status, 'PENDING', 'the second version waits in the queue');
    const stopId = await stop(scopeType);
    await applied(queue, w, first.decisions[0]!.write!);
    const claim = await queue.claimNext(w.tenantId, w.ids.dbId('ws-1'), now() as never, DEFAULT_RETRY_POLICY);
    assert.equal(claim.kind, 'ENDED', `step 191: the write queued before the ${scopeType} stop is not dispatched`);
    assert.deepEqual(claim.kind === 'ENDED' ? [claim.status, claim.reason.code, claim.reason.params.stopId, claim.reason.params.stage] : claim,
      ['DISCARDED_STALE', 'PRICING_STOPPED', stopId, 'DISPATCH'], 'the dispatcher ends it with the stop as its reason');
    const row = await writeRow(w, queuedId);
    assert.deepEqual([row.status, row.end_reason], ['DISCARDED_STALE', 'PRICING_STOPPED'], 'the write ends with its reason in the database');
    const held = await decide(2000);
    assert.ok(held.status === 'CONTEXT_CHANGED' && held.reason.code === 'PRICING_STOPPED', `step 191: no decision is committed under the ${scopeType} stop — ${JSON.stringify(held)}`);
    await resume(stopId);
    assert.equal((await decide(2000)).status, 'COMMITTED', 'after resume prices move again');
  });
}

test('step 191 (C7): a write that failed before a storefront stop is not retried while the stop holds', async () => {
  const w = await seed('000000000193');
  const { stop, decide } = people(w);
  const queue = new PgWriteQueueStore(pool, { scanPool });
  const committed = await decide();
  assert.ok(committed.status === 'COMMITTED' && committed.decisions[0]!.write);
  const write = committed.decisions[0]!.write!;
  // Канал отказал временно: запись ждёт повтора
  await queue.recordOutcome(w.tenantId, write, { channelWriteId: write.channelWriteId, status: 'REJECTED',
    error: { class: 'TRANSIENT', code: 'UNAVAILABLE', scope: 'ITEM', message: 'synthetic', raiseAlert: false } } as never, now() as never, DEFAULT_RETRY_POLICY);
  assert.equal((await writeRow(w, write.channelWriteId)).status, 'FAILED', 'the write waits for its retry');
  const stopId = await stop('STOREFRONT');
  const retry = await queue.claimNext(w.tenantId, w.ids.dbId('ws-1'), inMs(10 * 60_000) as never, DEFAULT_RETRY_POLICY);
  assert.equal(retry.kind, 'ENDED', 'step 191: the retry under the storefront stop is not sent');
  assert.deepEqual(retry.kind === 'ENDED' ? [retry.status, retry.reason.code, retry.reason.params.stopId] : retry,
    ['DISCARDED_STALE', 'PRICING_STOPPED', stopId], 'the retry ends with the stop as its reason');
});

test('step 191 (C2): overlapping stops — the widest one is named; resuming one leaves the other in force until the last is resumed', async () => {
  const w = await seed('000000000194');
  const { store, stop, resume, decide } = people(w);
  const storefront = await stop('STOREFRONT');
  const account = await stop('CHANNEL_ACCOUNT');
  const tenant = await stop('TENANT');
  assert.equal((await contextOf(store, w.tenantId, w.ids.dbId('ws-1'))).priceStop?.stopId, tenant, 'the widest stop holds and is named');
  await resume(tenant);
  const byAccount = await decide();
  assert.ok(byAccount.status === 'CONTEXT_CHANGED' && byAccount.reason.code === 'PRICING_STOPPED', 'step 191: resuming the workspace leaves the account stop in force');
  assert.equal((await contextOf(store, w.tenantId, w.ids.dbId('ws-1'))).priceStop?.stopId, account, 'now the account stop holds');
  await resume(account);
  const byStorefront = await decide();
  assert.ok(byStorefront.status === 'CONTEXT_CHANGED' && byStorefront.reason.code === 'PRICING_STOPPED', 'step 191: resuming the account leaves the storefront stop in force');
  await resume(storefront);
  assert.equal((await decide()).status, 'COMMITTED', 'the last stop resumed — prices move');
});
