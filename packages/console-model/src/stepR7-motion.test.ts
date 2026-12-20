import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { resumeDoneText, stopDoneText } from './stop.ts';

/**
 * Шаг R7 (трек R, движение, п. 8): подтверждение действия называет точную область — сколько предложений и где. Снятие говорит правду и тогда,
 * когда цены всё ещё стоят: их держит другая остановка. Данные синтетические
 */
const A1 = 'acc-amazon', E1 = 'acc-ebay', US = 'ATVPDKIKX0DER';
const scope = (n: number, channelAccountId: string, marketplace: string, pricingMode = 'ENGINE') => ({ writeScopeId: `ws-${n}`, channelAccountId, marketplace, pricingMode });
function world(stops: unknown[] = [], over: Record<string, unknown> = {}) {
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: '2026-12-20T12:00:00.000Z', viewer: { role: 'OWNER', membershipId: 'mb-owner' }, people: {},
    accounts: [{ channelAccountId: A1, channel: 'AMAZON', marketplaces: [US] }, { channelAccountId: E1, channel: 'EBAY', marketplaces: ['EBAY_US'] }],
    state: { scopes: [scope(1, A1, US), scope(2, A1, US), scope(3, A1, US, 'OFF'), scope(4, E1, 'EBAY_US')],
      writes: [{ writeScopeId: 'ws-1', status: 'PENDING', nextAttemptAt: null }], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], stops, halts: [], distrusts: [], haltReviews: [],
      offerChannelPricing: [], pricingHealth: [], listingStatus: [], members: [], ...over },
  } as never;
}
const stop = (over: Record<string, unknown>) => ({ stopId: 's1', scope: 'STOREFRONT', channelAccountId: A1, marketplace: US, stoppedAt: '2026-12-20T09:00:00.000Z',
  stoppedByMembershipId: 'mb-owner', note: 'n', releasedAt: null, releasedByMembershipId: null, releaseNote: null, ...over });
const amazon = { kind: 'STOREFRONT', channelAccountId: A1, marketplace: US } as const;

test('step R7 (track R): the stop confirmation names the number of offers and the storefront, and says that prices stay', () => {
  const m = messagesFor('en');
  assert.equal(stopDoneText(world([], { writes: [] }), amazon, m), 'Stopped 2 offers on amazon.com. Prices stay.');
  assert.equal(stopDoneText(world(), amazon, m), 'Stopped 2 offers on amazon.com. Prices stay. 1 queued price update is not sent.');
  assert.equal(stopDoneText(world([], { writes: [] }), { kind: 'TENANT' }, m), 'Stopped 3 offers in the whole workspace. Prices stay.');
  assert.equal(stopDoneText(world([], { writes: [] }), { kind: 'CHANNEL_ACCOUNT', channelAccountId: E1 }, m), 'Stopped 1 offer in the eBay account. Prices stay.');
  // Ни одного включённого предложения — не «Stopped 0 offers»
  assert.equal(stopDoneText(world([], { scopes: [scope(1, A1, US, 'OFF')], writes: [] }), amazon, m), 'The stop on amazon.com is on. No offer was being repriced there.');
});

test('step R7 (track R): the resume confirmation names the scope, and what still holds the prices', () => {
  const m = messagesFor('en');
  const s = stop({});
  assert.equal(resumeDoneText(world([s]), s as never, m), 'Repricing is on again for 2 offers on amazon.com.');
  const all = stop({ stopId: 's2', scope: 'TENANT', channelAccountId: null, marketplace: null });
  assert.equal(resumeDoneText(world([s, all]), s as never, m), 'The stop on amazon.com is lifted, but prices stay. Still stopped: the whole workspace.', 'a wider stop still holds the storefront');
  assert.equal(resumeDoneText(world([s, all]), all as never, m), 'Repricing is on again in the whole workspace. Still stopped: amazon.com.', 'a narrower stop keeps its storefront');
  // Снятая остановка ничего не держит; система (недоверие каналу, остановка витрины) — держит и названа
  assert.equal(resumeDoneText(world([stop({ stopId: 's0', releasedAt: '2026-12-20T10:00:00.000Z' }), all]), all as never, m), 'Repricing is on again for 3 offers in the whole workspace.');
  const halt = { haltId: 'h1', channelAccountId: E1, marketplace: 'EBAY_US', reasonCode: 'MASS_SHIFT', haltedAt: '2026-12-20T09:00:00.000Z', nextReviewAt: '2026-12-20T09:30:00.000Z', releasedAt: null, releasedKind: null };
  assert.equal(resumeDoneText(world([all], { halts: [halt] }), all as never, m), 'Repricing is on again in the whole workspace. Prices that follow competitors still wait: the system halted ebay.com.');
});

test('step R7 (track R): the confirmations say the same in every language — the number, the place and the other stop', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const s = stop({});
    const all = stop({ stopId: 's2', scope: 'TENANT', channelAccountId: null, marketplace: null });
    for (const text of [stopDoneText(world(), amazon, m), resumeDoneText(world([s]), s as never, m), m.ui.strategies.assignedDone('Buy Box', 2, ['amazon.com'])]) {
      assert.match(text, /\b2\b/, `${l}: the number — ${text}`);
      assert.match(text, /amazon\.com/, `${l}: the place — ${text}`);
      assert.match(text, /[.]$/, `${l}: a sentence — ${text}`);
    }
    assert.ok(resumeDoneText(world([s, all]), s as never, m).includes(m.ui.stop.wholeTenant), `${l}: the stop that still holds the prices`);
    assert.ok(m.ui.strategies.assignedDone('Buy Box', 12, ['amazon.com', 'ebay.com']).includes('amazon.com, ebay.com'), `${l}: every storefront of the assignment`);
  }
  assert.equal(messagesFor('en').ui.strategies.assignedDone('Buy Box', 12, ['amazon.com']), 'Assigned “Buy Box” to 12 offers on amazon.com.');
});
