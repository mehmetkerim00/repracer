import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { describe } from './explain.ts';
import { rejectedView } from './rejected.ts';
import { stockTraps, stockView } from './stock.ts';

/**
 * Шаг R7 (решения владельца 2026-12-20): карточки аккаунтов Inventory различимы; без источника остатков — «No stock data yet», а не 0 и не
 * «сходится»; причины Protections говорят, что случилось с ценой и что делать. Данные синтетические
 */

const en = messagesFor('en');
const NOW = '2026-12-20T09:00:00.000Z';
const AMAZON = (channelAccountId: string, name: string | null) => ({ channelAccountId, channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], name });

function world(accounts: ReadonlyArray<Record<string, unknown>>, state: Record<string, unknown> = {}) {
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb' }, people: {}, accounts,
    state: { scopes: [], writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], halts: [], stops: [], distrusts: [],
      members: [{ membershipId: 'mb', role: 'OWNER' }], offerChannelPricing: [], pricingHealth: [], listingStatus: [], ...state },
  } as never;
}

test('step R7 (Inventory): two accounts of one channel — two different cards, each names its account; one account of a channel — the title as before', () => {
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const [a, b, walmart] = stockTraps(world([AMAZON('acc-1', 'A1SYNFIRST'), AMAZON('acc-2', 'A1SYNSECOND'), { channelAccountId: 'acc-3', channel: 'WALMART', marketplaces: ['WALMART_US'], name: 'syn-walmart' }]), m);
    assert.notEqual(a!.title, b!.title, `${locale}: two Amazon accounts — two titles`);
    assert.ok(a!.title.endsWith(' · A1SYNFIRST') && b!.title.endsWith(' · A1SYNSECOND'), `${locale}: the title names the account — ${a!.title} / ${b!.title}`);
    // Контроль: единственный аккаунт канала однозначен — имя не добавляется (то же правило, что у строки состояния)
    assert.ok(!walmart!.title.includes('syn-walmart'), `${locale}: the only Walmart account — no name in the title: ${walmart!.title}`);
  }
});

test('step R7 (Inventory): without a stock source the view has no figures to preview or compare — «No stock data yet» in every language; with a source there is no such line', () => {
  const page = { items: [], total: 0, summary: { products: 0, withStock: 0, synced: 0, pendingWrites: 0, diverged: 0, openReservations: 0 } };
  const source = { stockSourceId: 's1', name: 'Warehouse', mode: 'INTERNAL_POOL', products: 2, hasKey: false };
  assert.equal(stockView(world([AMAZON('acc-1', null)]), page as never, { offset: 0, limit: 50 }, [], en).noDataText, 'No stock data yet');
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const without = stockView(world([AMAZON('acc-1', null)]), page as never, { offset: 0, limit: 50 }, [], m).noDataText;
    assert.ok(without && without.trim() !== '' && !/\d/.test(without), `${locale}: a line without figures — ${without}`);
    assert.equal(stockView(world([AMAZON('acc-1', null)]), page as never, { offset: 0, limit: 50 }, [source] as never, m).noDataText, null, `${locale}: with a source — the figures themselves`);
  }
});

const LATE = { code: 'OUT_OF_ORDER', params: { lastAcceptedAt: '2026-12-20T08:55:00.000Z', observedAt: '2026-12-20T08:40:00.000Z' } };
const UNCHECKED = { code: 'NO_PLAUSIBILITY_ANCHOR', params: { competitorOffers: 3, historyDays: 0, minOffers: 5, minHistoryDays: 14, costDeclared: false } };
/** Слова разработчика, которых продавец в этих двух причинах не видит: «snapshot», «anchor», «out of order», «nothing to check against» и их переводы */
const JARGON = /snapshot|anchor|\bAnker\b|out of order|außer der Reihe|Vergleichsbasis|fuera de orden|con qué comparar|désordre|repère|nothing to check/i;

test('step R7 (Protections): «late data» and «not checked» say in plain words what happened to the price and whether to act — every language', () => {
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    for (const reason of [LATE, UNCHECKED]) {
      const r = describe(reason as never, m);
      assert.deepEqual(r.problems, [], `${locale} ${reason.code}: the text needs no missing value`);
      assert.ok(!JARGON.test(r.title) && !JARGON.test(r.text), `${locale} ${reason.code}: no developer words — «${r.title}» / «${r.text}»`);
    }
  }
  assert.equal(describe(LATE as never, en).title, 'Older competitor data skipped');
  assert.equal(describe(UNCHECKED as never, en).title, 'Competitor data could not be checked');
  const late = describe(LATE as never, en).text;
  const unchecked = describe(UNCHECKED as never, en).text;
  assert.ok(/price is not affected/.test(late) && /nothing to do/.test(late), late);
  assert.ok(/price stays as it is/.test(unchecked) && /Add the unit cost/.test(unchecked), unchecked);
});

test('step R7 (Protections): the row itself says it — the price and the action; a cost to add links the offer, late data asks for nothing; other reasons have no such line', () => {
  const scope = { writeScopeId: 'ws-1', channelAccountId: 'acc-1', marketplace: 'ATVPDKIKX0DER', externalUnitId: 'SYN-1', channelProductRef: 'B0SYN1', condition: 'NEW', gtin: null, title: 'Desk lamp', sku: 'SYN-1', currency: 'USD' };
  const snapshot = (reason: { code: string; params: Record<string, unknown> }, i: number) => ({ rawEventId: `e-${i}`, verdict: 'REJECT', receivedAt: NOW, channelAccountId: 'acc-1',
    key: { marketplace: 'ATVPDKIKX0DER', channelProductRef: 'B0SYN1', condition: 'NEW' }, reasonCode: reason.code, details: reason.params });
  const stale = { code: 'SNAPSHOT_TOO_OLD', params: { ageSeconds: 9000, maxAgeSeconds: 900 } };
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const w = world([AMAZON('acc-1', null)], { scopes: [scope] });
    const view = rejectedView(w, { from: NOW, to: NOW, truncated: false, decisions: [], intents: [], endedWrites: [], rejectedSnapshots: [LATE, UNCHECKED, stale].map(snapshot) } as never, m);
    const of = (code: string) => view.items.find((i) => i.reason.code === code)!;
    assert.deepEqual(of('OUT_OF_ORDER').effect, { text: m.reasonEffects.OUT_OF_ORDER, action: null }, `${locale}: late data — nothing to do`);
    assert.deepEqual(of('NO_PLAUSIBILITY_ANCHOR').effect, { text: m.reasonEffects.NO_PLAUSIBILITY_ANCHOR, action: 'COST' }, `${locale}: not checked — add the unit cost`);
    assert.equal(of('SNAPSHOT_TOO_OLD').effect, null, `${locale}: no line for a reason without one`);
  }
  assert.deepEqual([en.reasonEffects.OUT_OF_ORDER, en.reasonEffects.NO_PLAUSIBILITY_ANCHOR], ['Price not affected — nothing to do', 'Price unchanged — add the unit cost']);
});
