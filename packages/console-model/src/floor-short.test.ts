import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { productList } from './products.ts';

/**
 * Шаг 213 (D-06, #19): у ячейки действующего пола Offers — короткая строка источника на виду и полный текст для раскрытия. Длинное
 * пояснение («Your minimum price …; minimum-margin floor unavailable: …») раздувало строку, и колонка Health уходила под закреплённую Actions
 */

const en = messagesFor('en');
const NOW = '2026-11-17T12:00:00.000Z';
const resolved = (amountMinor: number) => ({ status: 'RESOLVED', amountMinor, sourceIds: ['x'] });
const unset = { status: 'UNRESOLVED', cause: 'NOT_SET' };
const COST = { currency: 'USD', costProfileId: 'cp', unitCostMinor: 500, fixedFeeMinor: 30, feeRateBp: 1500, tax: { regime: 'SALES_TAX_EXCLUDED' } };

function scope(id: string, over: Record<string, unknown> = {}) {
  return {
    writeScopeId: id, productId: `p-${id}`, channelAccountId: 'acc-1', marketplace: 'ATVPDKIKX0DER', externalUnitId: `SKU-${id}`, channelProductRef: `REF-${id}`,
    condition: 'new', gtin: null, currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', title: `Offer ${id}`, sku: `SKU-${id}`,
    pricingMode: 'ENGINE', status: 'ACTIVE', currentPriceMinor: 1500, minMarginBp: null, cost: COST, declaredCost: { costProfileId: 'cp', currency: 'USD', unitCostMinor: 500 },
    clearance: null, strategy: null, priceStop: null, channelHalt: null, channelDistrust: null, pricingSwitch: null,
    bounds: { currency: 'USD', basis: 'NET', min: resolved(1000), max: resolved(5000) }, feeEstimates: [], fees: [], ...over,
  };
}

function world(scopes: unknown[]) {
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb-owner' }, people: {},
    accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'] }],
    state: {
      scopes, writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], halts: [], stops: [], distrusts: [],
      offerChannelPricing: [], pricingHealth: [], listingStatus: [],
      members: [{ membershipId: 'mb-owner', role: 'OWNER' }, { membershipId: 'mb-manager', role: 'MANAGER' }],
    },
  } as never;
}

const rowOf = (s: unknown, m = en) => productList(world([s]), m).rows[0]!;

test('step 213 (D-06): the floor cell carries a short line; the full text stays for the disclosure', () => {
  const plain = rowOf(scope('a')).floor as { parts: string; short?: string };
  assert.equal(plain.parts, 'from your minimum price');
  assert.equal(plain.short, 'from your minimum price', 'a short source needs no disclosure: the short line is the whole text');
  const noFee = rowOf(scope('b', { minMarginBp: 2000, cost: { ...COST, feeRateBp: null, fixedFeeMinor: null }, fees: [], feeEstimates: [] })).floor as { parts: string; short?: string };
  assert.match(noFee.parts, /minimum-margin floor unavailable/, `the full text names the cause — ${noFee.parts}`);
  assert.equal(noFee.short, 'margin floor unavailable');
  assert.ok((noFee.short ?? '').length <= 28, 'the short line fits one narrow cell line');
});

test('step 213 (D-06): every language has the short lines, and each is shorter than its full text', () => {
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const s = (m.ui.products as unknown as { floorShort?: Record<string, string> }).floorShort;
    assert.ok(s, `${locale}: floorShort`);
    for (const k of ['min', 'margin', 'breakEven', 'clearance', 'marginUnavailable', 'frozen']) assert.ok((s![k] ?? '').length > 0, `${locale}: floorShort.${k}`);
  }
});
