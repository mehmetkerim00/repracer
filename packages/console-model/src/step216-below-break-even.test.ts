import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { moneyCounts, overviewView } from './overview.ts';
import { productList } from './products.ts';
import { attentionCounts, statusLineView, type StatusLineInput } from './status-line.ts';

/**
 * Шаг 216 (решение владельца 2026-12-16, тот же класс, что D-07): цена ниже безубыточности — причина строки состояния. Overview спрашивает
 * «What needs action?» и называет её, а строка состояния (первая строка каждого экрана) её не считала: у «QA scenarios» строка могла сказать
 * «Nothing needs attention», а карточка — «1 offer is priced below break-even». Ожидание — из решения: карточка 1 Overview — то же, что строка 1.
 * Правило одно с фильтром Money «Below break-even» (вне распродажи); распродажа — намеренный убыток (Р-227) — не причина. Данные синтетические
 */

const en = messagesFor('en');
const NOW = '2026-12-16T12:00:00.000Z';
const resolved = (amountMinor: number) => ({ status: 'RESOLVED', amountMinor, sourceIds: ['x'] });
const cost = (unitCostMinor: number) => ({ currency: 'USD', costProfileId: 'cp', unitCostMinor, fixedFeeMinor: 0, feeRateBp: 1500, tax: { regime: 'SALES_TAX_EXCLUDED' } });

function scope(id: string, over: Record<string, unknown> = {}) {
  return {
    writeScopeId: id, productId: `p-${id}`, channelAccountId: 'acc-1', marketplace: 'ATVPDKIKX0DER', externalUnitId: `SKU-${id}`, channelProductRef: `REF-${id}`,
    condition: 'new', gtin: null, currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', title: `Item ${id}`, sku: `SKU-${id}`,
    pricingMode: 'ENGINE', status: 'ACTIVE', currentPriceMinor: 1000, minMarginBp: null, cost: cost(500), declaredCost: { costProfileId: 'cp', currency: 'USD', unitCostMinor: 500 },
    clearance: null, strategy: null, priceStop: null, channelHalt: null, channelDistrust: null, pricingSwitch: null,
    bounds: { currency: 'USD', basis: 'NET', min: resolved(800), max: resolved(5000) }, feeEstimates: [], fees: [], ...over,
  };
}
function world(scopes: unknown[]) {
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb' }, people: {},
    accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'] }],
    state: { scopes, writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], halts: [], stops: [], distrusts: [],
      members: [{ membershipId: 'mb', role: 'OWNER' }], offerChannelPricing: [], pricingHealth: [], listingStatus: [] },
  } as never;
}
// Себестоимость $9.00 при комиссии 15 %: безубыточность $10.59 — цена $10.00 ниже неё
const BELOW = { cost: cost(900), declaredCost: { costProfileId: 'cp', currency: 'USD', unitCostMinor: 900 } };
const scopes = [
  scope('plain'),
  scope('below', BELOW),
  // Распродажа ниже безубыточности — намеренно (Р-227): не причина строки состояния, она в «Worth knowing»
  scope('clearance', { ...BELOW, clearance: { floorMinor: 400, enabledAt: NOW, enabledByMembershipId: 'mb', note: 'x', endsAt: null } }),
];
const statusInput = (w: ReturnType<typeof world>, m = en): StatusLineInput => ({
  worldId: 'w', now: NOW, accounts: [], tenantStop: null, activeStops: 0, freshness: [], attention: attentionCounts(w, m),
});

test('step 216: an offer priced below break-even is a reason of the status line — counted once, clearance is not', () => {
  const w = world(scopes);
  assert.equal(moneyCounts(w).BELOW_BREAK_EVEN, 1, 'the Money filter rule finds the offer below break-even (control)');
  const st = statusLineView(statusInput(w), en);
  assert.equal(st.attention.count, 1, `the status line counts the offer below break-even: ${st.attention.text}`);
  assert.deepEqual(st.attention.reasons.map((r) => [r.code, r.count, r.target]), [['BELOW_BREAK_EVEN', 1, ['products', 'attention', 'BELOW_BREAK_EVEN']]]);
});

test('step 216: card 1 of Overview is line 1 — «What needs action?» lists exactly the reasons of the status line', () => {
  const w = world(scopes);
  const status = statusLineView(statusInput(w), en);
  // Шаг R2 (трек R): окно периода, KPI и чеклист здесь не нужны — пустыми
  const v = overviewView({ worldId: 'w', period: { preset: '24h' }, status, causes: [], dangerous: 0, money: moneyCounts(w),
    now: '2026-11-18T12:00:00.000Z', timeZone: 'UTC', range: { since: '2026-11-17T12:00:00.000Z', until: '2026-11-18T12:00:00.000Z' }, visit: null, checks: { checks: 0, byHour: [] }, feed: { APPLIED: 0, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 0 }, floor: { count: 0, offers: 0, withoutFloor: [] }, readiness: null, }, en);
  // Шаг R2 (изменённое ожидание, имена эталона): карточка 1 — «Needs you»; ниже безубыточности — красная, с кнопкой проверки цен
  assert.deepEqual(v.needs.items.map((x) => [x.text, x.count]), status.attention.reasons.map((r) => [r.text, r.count]),
    `card 1: ${v.needs.items.map((x) => x.text).join(' | ')} — line 1: ${status.attention.reasons.map((r) => r.text).join(' | ')}`);
  const below = v.needs.items.find((x) => x.target[2] === 'BELOW_BREAK_EVEN');
  assert.deepEqual(below && [below.tone, below.button], ['stop', en.ui.overview.buttons.reviewPrices], 'below break-even: red, «Review prices»');
  assert.deepEqual(v.worth.map((x) => x.count), [1], 'clearance stays under «Worth knowing»');
});

test('step 216: every language names the reason — status line, Offers filter, Health — and the Offers row says why it is yellow', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    assert.ok((m.ui.statusLine.reasonNames.BELOW_BREAK_EVEN ?? '').trim() !== '', `${l}: status line name`);
    assert.equal(m.ui.products.filters.attentionValues.BELOW_BREAK_EVEN, m.ui.products.filters.moneyValues.BELOW_BREAK_EVEN, `${l}: one concept — one word with the Money filter`);
    const row = productList(world(scopes), m).rows.find((r) => r.unit.writeScopeId === 'below')!;
    assert.deepEqual(row.attention, ['BELOW_BREAK_EVEN'], `${l}: the row is marked for attention`);
    const health = row.health === null ? [] : [row.health, ...row.health.more];
    assert.deepEqual(health.flatMap((h) => (h.reason ? [h.reason] : [])), ['BELOW_BREAK_EVEN'], `${l}: Health names the reason`);
  }
});
