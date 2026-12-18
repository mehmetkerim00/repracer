import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { stopView } from './stop.ts';

/**
 * Трек R, шаг R5 (спецификация, «R5 Shadow mode и Stop pricing»): строка состояния Stop pricing называет тень, а три карточки с одним и
 * тем же покрытием — одна строка «These cover the same N offers». Данные синтетические
 */

const NOW = '2026-12-18T12:00:00.000Z';
const US = 'ATVPDKIKX0DER';
type Acc = { channelAccountId: string; channel: string; marketplaces: string[]; writeMode?: 'SHADOW' | 'LIVE' };
const scope = (id: string, channelAccountId: string, marketplace = US) => ({ writeScopeId: id, channelAccountId, marketplace, pricingMode: 'ENGINE' });
function world(accounts: Acc[], scopes: unknown[], stops: unknown[] = []) {
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb-owner' }, people: {}, accounts,
    state: { scopes, writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], stops, halts: [], distrusts: [], haltReviews: [],
      offerChannelPricing: [], pricingHealth: [], listingStatus: [], members: [{ membershipId: 'mb-owner', role: 'OWNER' }] },
  } as never;
}
const ONE: Acc = { channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: [US], writeMode: 'SHADOW' };
const twelve = Array.from({ length: 12 }, (_, i) => scope(`ws-${i}`, 'acc-1'));
const storefrontStop = { stopId: 's-sf', scope: 'STOREFRONT', channelAccountId: 'acc-1', marketplace: US, stoppedAt: NOW, stoppedByMembershipId: 'mb-owner',
  note: 'Synthetic', releasedAt: null, releasedByMembershipId: null, releaseNote: null };

test('R5: the Stop pricing status line names shadow mode — all accounts, some accounts, none; four languages', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const h = m.ui.stop.headline;
    assert.deepEqual(stopView(world([ONE], twelve), [], m).headline, { tone: 'ok', text: h.runningShadow }, `${l}: every account in shadow`);
    const mixed = stopView(world([ONE, { channelAccountId: 'acc-2', channel: 'AMAZON', marketplaces: [US], writeMode: 'LIVE' }], twelve), [], m).headline;
    assert.deepEqual(mixed, { tone: 'ok', text: h.runningSomeShadow(1, 2) }, `${l}: one of two accounts in shadow`);
    assert.deepEqual(stopView(world([{ ...ONE, writeMode: 'LIVE' }], twelve), [], m).headline, { tone: 'ok', text: h.running }, `${l}: live — as before`);
    assert.notEqual(h.runningShadow, h.running, `${l}: the shadow line says more than «running»`);
  }
});

test('R5: one account, one storefront, the same offers — one line «These cover the same 12 offers» names all three; four languages', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const v = stopView(world([ONE], twelve), [], m);
    assert.equal(v.tenant.impact.prices, 12, `${l}: twelve offers on the engine`);
    const labels = [v.tenant.label, v.accounts[0]!.label, v.storefronts[0]!.label];
    assert.equal(v.sameCover, m.ui.stop.sameCover(12, labels), `${l}: the line — ${v.sameCover}`);
  }
});

test('R5: no «same cover» line when an account or storefront differs — a stop of its own, or other offers', () => {
  const m = messagesFor('en');
  assert.equal(stopView(world([ONE], twelve, [storefrontStop]), [], m).sameCover, null, 'a stop of the storefront itself — its card has its own Resume');
  const two: Acc = { channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: [US, 'A2EUQ1WTGCTBG2'], writeMode: 'SHADOW' };
  const split = [...twelve.slice(0, 7), ...twelve.slice(7).map((s) => ({ ...s, marketplace: 'A2EUQ1WTGCTBG2' }))];
  assert.equal(stopView(world([two], split), [], m).sameCover, null, 'two storefronts with 7 and 5 offers — the cards differ');
  assert.equal(stopView(world([ONE], []), [], m).sameCover, null, 'no offers on the engine — nothing to say «the same» about');
});
