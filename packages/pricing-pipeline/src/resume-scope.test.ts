import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InMemoryPricingStore, type MemorySeedScope } from './memory-store.ts';

/**
 * Шаг 196.1 (поправки владельца): хранилище стенда в памяти снимает блок предложения так же, как база (0245) — только со вторым фактором
 * [Р-257] и только при причине из списка устранимых продавцом в канале (Amazon Automate Pricing); блок по неизвестной причине — отказ с
 * названной причиной (null). Данные синтетические
 */
const ACCOUNT = 'acc-amazon';
const scope = (n: number, over: Partial<MemorySeedScope> = {}): MemorySeedScope => ({
  writeScopeId: `ws-${n}`, productId: `prod-${n}`, channelAccountId: ACCOUNT, marketplace: 'ATVPDKIKX0DER', externalUnitId: `SYN-SKU-${n}`, channelProductRef: `B0SYN0000${n}`,
  condition: 'new', currency: 'USD', basis: 'NET', pricingMode: 'ENGINE',
  strategy: { strategyId: 'st', version: 1, params: { type: 'FIXED', priceMinor: 1900 }, deadbandMinor: 0 } as never,
  currentPriceMinor: 1900, minPrice: { amountMinor: 1000, id: `min-${n}` }, maxPrice: { amountMinor: 5000, id: `max-${n}` }, ...over,
});

test('step 196.1: the in-memory stand resumes a block like the database — a second factor, and only an Automate Pricing block', async () => {
  // 1 — включён, Amazon сообщит Automate Pricing; 2 — заблокирован по причине, которой хранилище не знает
  const store = new InMemoryPricingStore({ channel: 'AMAZON', region: 'NA', scopes: [scope(1), scope(2, { status: 'BLOCKED' })] } as never);
  await store.recordOfferChannelPricing('t', ACCOUNT, [{ marketplace: 'ATVPDKIKX0DER', externalSku: 'SYN-SKU-1', automatedPricing: true, channelBounds: false,
    source: 'DISCOVERY', observedAt: '2026-12-13T10:00:00.000Z' as never }]);
  const person = { userId: 'user-owner' };
  const outcomes = [
    await store.resumeScope('t', 'ws-1', { ...person, mfa: false }),
    await store.resumeScope('t', 'ws-2', { ...person, mfa: true }),
    await store.resumeScope('t', 'ws-1', { ...person, mfa: true }),
    await store.resumeScope('t', 'ws-1', { ...person, mfa: true }),
  ];
  assert.deepEqual(outcomes, [
    { status: 'MFA_REQUIRED' }, { status: 'NOT_SELF_RESOLVABLE', reason: null }, { status: 'RESUMED' }, { status: 'NOT_BLOCKED' },
  ]);
});
