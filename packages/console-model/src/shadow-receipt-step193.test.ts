import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { decisionTrace } from './trace.ts';

/**
 * Шаг 193 (п. 1, проверка QA-A владельцем 2026-12-04): квитанция решения тени «Already proposed in shadow mode» говорила «No change. The price
 * stayed: …» — будто движок ничего не хотел. На деле он снова пришёл к цене, которую тень уже держит. Финансовая честность: итог называет обе
 * суммы — что предложено и удержано тенью и какая цена в магазине. Данные синтетические
 */
const held = { code: 'SHADOW_ALREADY_PROPOSED', params: { proposedMinor: 1899, heldMinor: 1899, currency: 'USD' } } as const;
const decision = {
  decisionId: 'd-193', intentId: 'i-193', writeScopeId: 'ws-1', decidedAt: '2026-12-04T11:00:00.000Z', outcome: 'NO_CHANGE', decisionClass: 'NO_OP', shadow: true,
  currency: 'USD', basis: 'NET', finalMinor: null, proposedMinor: 2199, rejectionReason: null, boundDeviationBp: null, noChangeReason: 'SHADOW_ALREADY_PROPOSED',
  reason: { code: 'NO_CHANGE', params: {} }, explanation: null, checks: [], clearanceChangeId: null,
};
const scope = {
  writeScopeId: 'ws-1', productId: 'p-1', channelAccountId: 'acc-1', marketplace: 'ATVPDKIKX0DER', externalUnitId: 'SYN-SKU-193', channelProductRef: 'B0SYN193',
  condition: 'new', gtin: null, currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', productTitle: 'Plant pot', productSku: 'SYN-SKU-193',
  pricingMode: 'ENGINE', status: 'ACTIVE', currentPriceMinor: 2199, minMarginBp: null, cost: null, declaredCost: null, clearance: null, strategy: null,
  bounds: { currency: 'USD', basis: 'NET', min: { status: 'RESOLVED', amountMinor: 1000, sourceIds: ['m'] }, max: { status: 'RESOLVED', amountMinor: 5000, sourceIds: ['x'] } },
  feeEstimates: [], fees: [], channelNotes: [],
};
const world = {
  id: 'w', title: 'w', description: '', tenantId: 't', now: '2026-12-04T12:00:00.000Z', viewer: { role: 'OWNER' }, people: {},
  accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'] }],
  state: { scopes: [scope], writes: [], strategies: [], explanationRulesets: [], fxRates: [], members: [], divergenceCases: [], offerChannelPricing: [], pricingHealth: [], halts: [] },
} as never;
const intent = { intentId: 'i-193', writeScopeId: 'ws-1', createdAt: decision.decidedAt, currency: 'USD', currentMinor: 2199, reason: held, explanation: [held] };
const trace = (d: unknown, m = messagesFor('en')) => decisionTrace(world, d as never, m);

test('step 193 (item 1): a shadow decision that re-proposes the held price names both amounts — what shadow mode holds and what the store keeps', () => {
  const t = trace({ decision, intent, writes: [] });
  assert.equal(t.headline, 'Already proposed $18.99, held in shadow mode; your store price stays $21.99');
  assert.equal(t.summary.decision, t.headline, 'the summary card says the same');
  assert.doesNotMatch(t.headline, /The price stayed/);
});

test('step 193 (item 1): every language names both amounts, without a code', () => {
  const lines = new Set<string>();
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const line = trace({ decision, intent, writes: [] }, m).headline;
    assert.ok(line.includes(m.money(1899, 'USD')) && line.includes(m.money(2199, 'USD')), `${locale}: ${line}`);
    assert.doesNotMatch(line, /SHADOW_|undefined|null|NaN/, `${locale}: ${line}`);
    lines.add(line);
  }
  assert.equal(lines.size, LOCALES.length, 'every language has its own sentence');
});

test('step 193 (item 1): once the hot intent is gone the amounts are not invented; other «no change» reasons keep their sentence', () => {
  const old = trace({ decision, intent: null, writes: [] }).headline;
  assert.equal(old, 'Already proposed earlier, held in shadow mode; your store price did not change');
  const atTarget = trace({ decision: { ...decision, shadow: false, noChangeReason: 'ALREADY_AT_TARGET' }, intent: null, writes: [] }).headline;
  assert.match(atTarget, /^The price stayed: /);
});
