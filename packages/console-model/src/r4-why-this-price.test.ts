import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { decisionTrace } from './trace.ts';

/**
 * Шаг R4 (трек R, спека «R4 Why this price», эталон WhyThisPrice): квитанция начинается с товара, сводка — «было → стало · Not sent ·
 * shadow mode» и «Your store price stays $18.50.», затем «What decided it» одной фразой. Ожидания — из спеки, а не из кода. Данные синтетические
 */
const en = messagesFor('en');
const NOW = '2026-12-15T12:00:00.000Z';
function world(writeMode: 'SHADOW' | 'LIVE') {
  const scope = {
    writeScopeId: 'ws-1', productId: 'p-1', channelAccountId: 'acc-1', marketplace: 'ATVPDKIKX0DER', externalUnitId: 'SYN-SKU-214', channelProductRef: 'B0SYN214',
    condition: 'new', gtin: null, currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', productTitle: 'Plant pot, green', productSku: 'SYN-SKU-214',
    pricingMode: 'ENGINE', status: 'ACTIVE', currentPriceMinor: 1850, minMarginBp: null, cost: null, declaredCost: null, clearance: null, strategy: null,
    bounds: { currency: 'USD', basis: 'NET', min: { status: 'RESOLVED', amountMinor: 1000, sourceIds: ['m'] }, max: { status: 'RESOLVED', amountMinor: 5000, sourceIds: ['x'] } },
    feeEstimates: [], fees: [], channelNotes: [],
  };
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER' }, people: {},
    accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], writeMode }],
    state: { scopes: [scope], writes: [], strategies: [], explanationRulesets: [], fxRates: [], members: [], divergenceCases: [], offerChannelPricing: [], pricingHealth: [], halts: [] },
  } as never;
}
const detail = (status: string, intent: boolean) => ({
  decision: {
    decisionId: 'd-1', intentId: 'i-1', writeScopeId: 'ws-1', decidedAt: '2026-12-15T11:00:00.000Z', outcome: 'APPROVED', decisionClass: 'CHANGED',
    currency: 'USD', basis: 'NET', finalMinor: 1400, proposedMinor: 1400, rejectionReason: null, boundDeviationBp: null, noChangeReason: null,
    reason: { code: 'FIXED_PRICE', params: { priceMinor: 1400, currency: 'USD' } }, explanation: null, checks: [], clearanceChangeId: null,
  },
  intent: intent ? { intentId: 'i-1', writeScopeId: 'ws-1', createdAt: '2026-12-15T11:00:00.000Z', currency: 'USD', currentMinor: 1850,
    reason: { code: 'FIXED_PRICE', params: { priceMinor: 1400, currency: 'USD' } }, explanation: [] } : null,
  writes: [{ channelWriteId: 'cw-1', writeScopeId: 'ws-1', field: 'PRICE', version: 1, amountMinor: 1400, status, attemptCount: 0, dispatchedAt: null, acceptedAt: null, endReason: null, endParams: {} }],
} as never);

test('step R4 (track R): the receipt opens with the product — the title is its name, the line under it says «Why this price · storefront · time»', () => {
  const t = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), en);
  assert.ok(t.unit && t.unit.name.length > 0);
  assert.equal(t.title, t.unit!.name, 'the title is the product name — the same name as in Offers');
  assert.notEqual(t.title, en.ui.trace.pageTitle);
  assert.equal(t.subline, `Why this price · amazon.com · ${t.decidedAt}`);
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const x = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), m);
    assert.equal(x.title, x.unit!.name, `${l}: the product name, not a page title`);
    assert.ok(x.subline.startsWith(`${m.ui.trace.pageTitle} · amazon.com · `), `${l}: ${x.subline}`);
  }
});

test('step R4 (track R): a price held by shadow mode — «$18.50 → $14.00 (−24.3%) · Not sent · shadow mode» and «Your store price stays $18.50.»', () => {
  const t = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), en);
  assert.equal([t.headlinePrice, t.headlineNote].join(' · '), '$18.50 → $14.00 (−24.3%) · Not sent · shadow mode');
  assert.equal(t.summary.sending, 'Your store price stays $18.50.');
  for (const l of LOCALES.filter((x) => x !== 'en')) {
    const m = messagesFor(l);
    const x = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), m);
    assert.ok(x.headlineNote && x.headlineNote !== t.headlineNote, `${l}: the note in its own words — ${x.headlineNote}`);
    assert.ok(x.summary.sending.includes(m.money(1850, 'USD')) && x.summary.sending !== t.summary.sending, `${l}: ${x.summary.sending}`);
  }
});

test('step R4 (track R): «What decided it» — one sentence, green for a price that was decided, every language has the block title', () => {
  const t = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), en);
  assert.ok(t.summary.decided.text.length > 0, 'the block says what decided the price');
  assert.equal(t.summary.decided.tone, 'ok');
  for (const l of LOCALES) {
    const m = messagesFor(l);
    assert.ok(m.ui.trace.decidedTitle.length > 0 && (l === 'en' || m.ui.trace.decidedTitle !== en.ui.trace.decidedTitle), `${l}: ${m.ui.trace.decidedTitle}`);
    assert.ok(m.ui.trace.stepsTitle(7).includes('7') && (l === 'en' || m.ui.trace.stepsTitle(7) !== en.ui.trace.stepsTitle(7)), `${l}: ${m.ui.trace.stepsTitle(7)}`);
    assert.ok(l === 'en' || m.ui.trace.decidingStep !== en.ui.trace.decidingStep, `${l}: ${m.ui.trace.decidingStep}`);
    assert.ok(m.ui.trace.tally(7, 9, 2, 0).includes('7') && m.ui.trace.tally(7, 9, 2, 0).includes('9'), `${l}: ${m.ui.trace.tally(7, 9, 2, 0)}`);
  }
  assert.equal(en.ui.trace.tally(12, 12, 0, 0), '12 of 12 passed');
  assert.equal(en.ui.trace.tally(7, 9, 2, 0), '7 of 9 passed, 2 skipped');
});
