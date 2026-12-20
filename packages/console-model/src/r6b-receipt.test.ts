import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { decisionTrace } from './trace.ts';

/**
 * Шаг R6b (трек R, мелкое из разбора R5): строка записи квитанции начинается с цены и её судьбы, номер версии записи и попытки — мелкой
 * деталью («в детали»); тихая строка Stop pricing без системных остановок — словами продавца, без «halts» и «distrusted channels».
 * Ожидания — из разбора владельца, а не из кода. Данные синтетические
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


test('step R6b (track R): the write row of the receipt leads with the price and its fate; the write version and attempts are a detail', () => {
  const t = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), en);
  const row = t.steps.find((s) => s.key === 'WRITE')!.items.find((i) => i.value !== undefined)!;
  assert.deepEqual([row.label, row.value, row.detail], ['$14.00', en.ui.writeStatus.SHADOW_HELD, 'version 1 · 0 attempts']);
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const x = decisionTrace(world('LIVE'), detail('APPLIED', true), m).steps.find((s) => s.key === 'WRITE')!.items.find((i) => i.value !== undefined)!;
    assert.equal(x.label, m.money(1400, 'USD'), `${l}: the row starts with the price — ${x.label}`);
    assert.ok(!/\b1\b/.test(x.value ?? ''), `${l}: the value carries no version number — ${x.value}`);
    assert.ok(x.detail && /\b1\b/.test(x.detail) && /\b0\b/.test(x.detail), `${l}: the detail names version 1 and 0 attempts — ${x.detail}`);
  }
});

test('step R6b (track R): with no system stop, Stop pricing says so in seller words — not «storefront halts» and «distrusted channels»', () => {
  // Слова разделов системных остановок (их заголовки — по раскрытию «How the system stops prices»): тихая строка их не повторяет
  const jargon: Record<string, RegExp> = { en: /halt|distrust/i, de: /angehalten|misstrau|storefront/i, es: /suspend|no confiable/i, fr: /suspendu|défiance/i };
  for (const l of LOCALES) {
    const m = messagesFor(l);
    assert.ok(m.ui.stop.systemNone.length > 0 && !jargon[l]!.test(m.ui.stop.systemNone), `${l}: ${m.ui.stop.systemNone}`);
  }
  assert.equal(en.ui.stop.systemNone, 'The system has not stopped any prices.');
});
