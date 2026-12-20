import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe } from './explain.ts';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { onboardingView } from './onboarding.ts';
import { overviewView } from './overview.ts';
import { statusLineView } from './status-line.ts';
import { decisionTrace } from './trace.ts';

/**
 * Шаг R1c (трек R, спека 1.4): язык продавца — восемь переписываний «до → после» из разбора дизайн-критика. Ожидания — дословно из спеки
 * (утверждена владельцем 15.12.2026); переводы — своими словами каждого языка, без английского. Данные синтетические
 */
const en = messagesFor('en');

test('step R1c (1.4, item 1): the Overview window is one line — «Last 24 hours · from <date, time> UTC−5», no note about an earlier visit', () => {
  const m = messagesFor('en', { timeZone: 'America/New_York' });
  const status = statusLineView({ worldId: 'w', now: '2026-12-15T17:00:00.000Z', tenantStop: null, activeStops: 0, accounts: [], freshness: [],
    attention: { any: 0, byReason: { NO_UNIT_COST: 0, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } } }, m);
  // Шаг R2: окно — выбранный период с его началом; у 24 часов — ровно строка спеки 1.4, п. 1
  const v = overviewView({ worldId: 'w', period: { preset: '24h' }, now: '2026-12-15T17:00:00.000Z', timeZone: 'America/New_York',
    range: { since: '2026-12-14T17:00:00.000Z', until: '2026-12-15T17:00:00.000Z' }, visit: null, status, checks: { checks: 0, byHour: [] },
    feed: { APPLIED: 0, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 0 }, floor: { count: 0, offers: 0, withoutFloor: [] }, readiness: null,
    causes: [], dangerous: 0, money: { CLEARANCE: 0, BELOW_BREAK_EVEN: 0 } }, m);
  assert.equal(v.windowText, `Last 24 hours · from ${m.when('2026-12-14T17:00:00.000Z')}`);
  assert.match(v.windowText, /UTC−5$/);
  assert.equal('windowNote' in v, false, 'no note about an earlier visit');
});

test('step R1c (1.4, item 2): «Next step» says what to do — «connect a stock source (file or Inbound API)», not the done-state and «(0 of 1)»', () => {
  const step = (s: string, done: boolean) => ({ step: s, doneCount: done ? 1 : 0, totalCount: 1, done, awaiting: false });
  const v = onboardingView({ id: 'w', demo: false, viewer: { role: 'OWNER' } } as never,
    { scopeWriteScopeIds: null, path: 'STOCK', startedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' } as never,
    [step('TENANT', true), step('CHANNEL', true), step('STOCK_SOURCE', false), step('STOCK_SYNC', false)] as never, [], en);
  assert.equal(v.next.stock?.title, 'connect a stock source (file or Inbound API)');
  assert.equal(v.next.stock?.progress, null);
});

test('step R1c (1.4, items 3, 4, 6): shadow mode, Automate Pricing and a target capped at the minimum — in the words of the spec', () => {
  assert.equal(describe({ code: 'WRITE_HELD_IN_SHADOW', params: {} }, en).text, 'Shadow mode: prices are calculated, not sent. Start sending in Shadow mode.');
  assert.equal(en.ui.channelNotes.automatedPricingBlocked, 'Amazon Automate Pricing is on, so we don’t change this price. Turn it off in Seller Central, then Resume.');
  assert.equal(describe({ code: 'CAPPED_AT_MIN_PRICE', params: { targetMinor: 1249, minMinor: 1400, currency: 'USD' } }, en).text, 'Wanted $12.49, capped at your $14.00 minimum.');
});

test('step R1c (1.4, item 5): the sending station of a receipt held in shadow mode — «Not sent (shadow mode). Store price stays $18.50.»', () => {
  const decision = {
    decisionId: 'd-r1c', intentId: 'i-r1c', writeScopeId: 'ws-1', decidedAt: '2026-12-15T11:00:00.000Z', outcome: 'APPROVED', decisionClass: 'CHANGED', shadow: true,
    currency: 'USD', basis: 'NET', finalMinor: 1400, proposedMinor: 1400, rejectionReason: null, boundDeviationBp: null, noChangeReason: null,
    reason: { code: 'CAPPED_AT_MIN_PRICE', params: { targetMinor: 1249, minMinor: 1400, currency: 'USD' } }, explanation: null, checks: [], clearanceChangeId: null,
  };
  const scope = {
    writeScopeId: 'ws-1', productId: 'p-1', channelAccountId: 'acc-1', marketplace: 'ATVPDKIKX0DER', externalUnitId: 'SYN-SKU-R1C', channelProductRef: 'B0SYNR1C',
    condition: 'new', gtin: null, currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', productTitle: 'Plant pot', productSku: 'SYN-SKU-R1C',
    pricingMode: 'ENGINE', status: 'ACTIVE', currentPriceMinor: 1850, minMarginBp: null, cost: null, declaredCost: null, clearance: null, strategy: null,
    bounds: { currency: 'USD', basis: 'NET', min: { status: 'RESOLVED', amountMinor: 1400, sourceIds: ['m'] }, max: { status: 'RESOLVED', amountMinor: 5000, sourceIds: ['x'] } },
    feeEstimates: [], fees: [], channelNotes: [],
  };
  const world = {
    id: 'w', title: 'w', description: '', tenantId: 't', now: '2026-12-15T12:00:00.000Z', viewer: { role: 'OWNER' }, people: {},
    accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'] }],
    state: { scopes: [scope], writes: [], strategies: [], explanationRulesets: [], fxRates: [], members: [], divergenceCases: [], offerChannelPricing: [], pricingHealth: [], halts: [] },
  } as never;
  const intent = { intentId: 'i-r1c', writeScopeId: 'ws-1', createdAt: decision.decidedAt, currency: 'USD', currentMinor: 1850, reason: decision.reason, explanation: [decision.reason] };
  const write = { writeId: 'w-1', writeScopeId: 'ws-1', decisionId: 'd-r1c', version: 1, field: 'PRICE', amountMinor: 1400, currency: 'USD', status: 'SHADOW_HELD',
    attemptCount: 0, createdAt: decision.decidedAt, dispatchedAt: null, endReason: 'WRITE_HELD_IN_SHADOW', endParams: {} };
  const t = decisionTrace(world, { decision, intent, writes: [write] } as never, en);
  const sending = t.steps.find((s) => s.key === 'WRITE')!;
  // Шаг R4 (трек R): спека R4 — «Your store price stays $18.50.» (изменённое ожидание; название станции — прежнее, по 1.4 п. 5)
  assert.deepEqual([sending.title, sending.summary], ['Not sent (shadow mode)', 'Your store price stays $18.50.']);
  assert.equal(t.summary.sending, 'Your store price stays $18.50.');
});

test('step R1c (1.4, item 7): no decision in the period — «No price check in the last 7 days.», why it is skipped, and what starts a check in Details', () => {
  const u = en.ui.unchanged;
  assert.equal(u.none(en.ui.period.phrase['7d']), 'No price check in the last 7 days.');
  assert.equal(u.noneWhen, 'We skip an offer while its repricing is off, pricing is stopped, or its bounds can’t be computed.');
  assert.match(u.noneDetails, /^A check runs when /);
});

// Шаг R6a (решение владельца 2026-12-18/20): «SKUs» → «offers» — то же место, то же правило строки, слово по счёту предложений
test('step R1c (1.4, item 8), R6a: the floor line — «Your floor blocked 110 price cuts on 11 offers: $175.60 total gap, not profit»', () => {
  const r = en.ui.dangerous;
  assert.equal(r.floorHeadline(110, en.ui.period.phrase['7d'], ['$175.60'], 11), 'Your floor blocked 110 price cuts on 11 offers: $175.60 total gap, not profit');
  assert.equal(r.floorHeadline(1, en.ui.period.phrase['7d'], ['$3.05'], 1), 'Your floor blocked 1 price cut on 1 offer: $3.05 total gap, not profit');
});

test('step R1c (1.4): every language has the new texts — none of them is the English one', () => {
  const english = [describe({ code: 'WRITE_HELD_IN_SHADOW', params: {} }, en).text, en.ui.channelNotes.automatedPricingBlocked, en.ui.unchanged.noneWhen,
    en.ui.unchanged.noneDetails, en.ui.onboarding.next.todo.STOCK_SOURCE, en.ui.trace.titles.WRITE_SHADOW];
  for (const locale of LOCALES.filter((l) => l !== 'en')) {
    const m = messagesFor(locale);
    const texts = [describe({ code: 'WRITE_HELD_IN_SHADOW', params: {} }, m).text, m.ui.channelNotes.automatedPricingBlocked, m.ui.unchanged.noneWhen,
      m.ui.unchanged.noneDetails, m.ui.onboarding.next.todo.STOCK_SOURCE, m.ui.trace.titles.WRITE_SHADOW];
    texts.forEach((text, i) => assert.ok(text && text !== english[i], `${locale}: «${text}»`));
    assert.ok(m.ui.dangerous.floorHeadline(2, m.ui.period.phrase['7d'], ['$1.00'], 2).includes('$1.00'), `${locale}: the floor line names the amount`);
    assert.ok(m.ui.trace.shadowStore('$18.50').includes('$18.50'), `${locale}: the shadow station names the store price`);
  }
});

test('step R1c (1.4): one name for the receipt — «Why this price» everywhere; the English dictionary never says «receipt»', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('./i18n/en.ts', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');
  // Только тексты в кавычках: имена ключей (`openReceipt`) — не слова продавца
  const texts = [...source.matchAll(/'((?:[^'\\\n]|\\.)*)'|`([^`\n]*)`/g)].map((x) => x[1] ?? x[2] ?? '');
  assert.deepEqual(texts.filter((x) => /receipt/i.test(x)), [], 'no seller text calls it a receipt');
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    for (const text of [m.ui.unchanged.evidence, m.ui.unchanged.openReceipt]) assert.ok(text.includes(m.ui.trace.why), `${locale}: «${text}» names «${m.ui.trace.why}»`);
  }
});
