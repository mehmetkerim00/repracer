import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { overviewView, type OverviewInput } from './overview.ts';
import { statusLineView, type AttentionCounts, type StatusLineInput } from './status-line.ts';
import { decisionTrace } from './trace.ts';

/**
 * Шаг 214: дефекты честности D-07, D-08, D-10 (разбор снимков QA-A владельцем, 2026-12-15). Ожидания — из формулировок дефектов, а не из кода:
 * - D-07: строка состояния говорит «Nothing needs attention», значит «What needs action?» на Overview не перечисляет распродажу — она
 *   намеренная и действия не требует; распродажа видна ниже, в «Worth knowing» (как в эталоне трека R);
 * - D-08: два аккаунта Amazon на amazon.com — свежесть данных каждого подписана аккаунтом (правило D-05), а не дважды «amazon.com»;
 * - D-10: квитанция цены, удержанной тенью, — «$18.50 → $14.00 (−24.3%) · Not sent (shadow mode)», а не одна крупная $14.00.
 * Данные синтетические
 */

const en = messagesFor('en');
const NOW = '2026-12-15T12:00:00.000Z';

// ---------- D-07 ----------
const NONE: AttentionCounts = { any: 0, byReason: { NO_UNIT_COST: 0, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } };
const account = (id: string, name: string | null) => ({ channelAccountId: id, channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], authStatus: 'ACTIVE', writeMode: 'SHADOW' as const,
  displayName: name, externalAccountId: null });
const statusInput = (over: Partial<StatusLineInput> = {}): StatusLineInput => ({
  worldId: 'w', now: NOW, accounts: [account('a1', 'Main store')], tenantStop: null, activeStops: 0, freshness: [], attention: NONE, ...over,
});
const overviewInput = (money: { CLEARANCE: number; BELOW_BREAK_EVEN: number }): OverviewInput => ({
  worldId: 'w', period: { preset: '24h' }, status: statusLineView(statusInput(), en), causes: [], dangerous: 0, money,
  // Шаг R2 (трек R): Overview по эталону — окно периода, KPI и чеклист; здесь не нужны, пустыми
  now: '2026-11-18T12:00:00.000Z', timeZone: 'UTC', range: { since: '2026-11-17T12:00:00.000Z', until: '2026-11-18T12:00:00.000Z' }, visit: null, checks: { checks: 0, byHour: [] }, feed: { APPLIED: 0, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 0 }, floor: { count: 0, offers: 0, withoutFloor: [] }, readiness: null,
});

test('step 214 (D-07): the status line says nothing needs attention — «What needs action?» does not list clearance; clearance is under «Worth knowing»', () => {
  const st = statusLineView(statusInput(), en);
  assert.equal(st.attention.text, en.ui.statusLine.nothing, 'the status line: nothing needs attention');
  const v = overviewView(overviewInput({ CLEARANCE: 1, BELOW_BREAK_EVEN: 0 }), en);
  // Шаг R2 (изменённое ожидание, имена эталона): «What needs action?» — «Needs you», «Worth knowing» — свой список модели
  assert.deepEqual(v.needs.items.map((x) => x.text), [], 'clearance is on purpose — not an action');
  assert.equal(v.needs.empty, en.ui.overview.needsEmpty, 'the card says what the status line says');
  assert.deepEqual(v.worth.map((x) => [x.text, x.target]), [[en.ui.overview.money.CLEARANCE(1), ['products', 'filter', 'money=CLEARANCE']]],
    'clearance stays visible, with its count and link, under «Worth knowing»');
  // Контроль: цена ниже безубыточности — действие, остаётся в «What needs action?»
  // Шаг 216 (изменённое ожидание, решение владельца): цена ниже безубыточности — причина строки состояния; карточка говорит её словами строки
  const below = overviewView({ ...overviewInput({ CLEARANCE: 0, BELOW_BREAK_EVEN: 2 }),
    status: statusLineView(statusInput({ attention: { any: 2, byReason: { ...NONE.byReason, BELOW_BREAK_EVEN: 2 } } }), en) }, en);
  assert.deepEqual([below.needs.items.map((x) => x.text), below.worth.length], [[`2 ${en.ui.statusLine.reasonNames.BELOW_BREAK_EVEN}`], 0]);
  for (const l of LOCALES) {
    const m = messagesFor(l);
    assert.ok(m.ui.overview.worthTitle.length > 0, `${l}: the «Worth knowing» title`);
    if (l !== 'en') assert.notEqual(m.ui.overview.worthTitle, en.ui.overview.worthTitle, `${l}: in its own words`);
  }
});

// ---------- D-08 ----------
test('step 214 (D-08): two Amazon accounts on amazon.com — the freshness of each is labelled with the account (rule D-05); one account keeps the plain storefront', () => {
  const two = statusLineView(statusInput({
    accounts: [account('a1', 'Main store'), account('a2', 'Second store')],
    freshness: [
      { channelAccountId: 'a1', counted: 3, unread: 0, oldestAt: new Date(Date.parse(NOW) - 2 * 3_600_000).toISOString() },
      { channelAccountId: 'a2', counted: 2, unread: 0, oldestAt: new Date(Date.parse(NOW) - 60_000).toISOString() },
    ],
  }), en);
  assert.deepEqual(two.freshness.map((f) => [f.account, f.level]), [['amazon.com · Main store', 'STALE'], ['amazon.com · Second store', 'FRESH']],
    'stale and fresh at once are told apart by the account');
  assert.ok(two.freshness.every((f) => f.text.includes(f.account)), 'the line names the account');
  // Контроль: один аккаунт канала — подпись прежняя
  const one = statusLineView(statusInput({ freshness: [{ channelAccountId: 'a1', counted: 3, unread: 0, oldestAt: NOW }] }), en);
  assert.deepEqual(one.freshness.map((f) => f.account), ['amazon.com']);
});

// ---------- D-10 ----------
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
const verdict = (t: { headlinePrice: string | null; headlineNote?: string | null }) => [t.headlinePrice, t.headlineNote ?? null].filter(Boolean).join(' · ');

test('step 214 (D-10): a price held by shadow mode — the receipt header is «$18.50 → $14.00 (−24.3%) · Not sent · shadow mode», not one big $14.00', () => {
  // Шаг R4 (трек R): пометка — «Not sent · shadow mode» по спеке R4 (изменённое ожидание; суть D-10 — «было → стало» и «не отправлено» — прежняя)
  assert.equal(verdict(decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), en)), '$18.50 → $14.00 (−24.3%) · Not sent · shadow mode');
  // Цена магазина неизвестна (намерение старше трёх суток, слепка нет) — «было» не выдумывается, «не отправлено» — всё равно
  assert.equal(verdict(decisionTrace(world('SHADOW'), detail('SHADOW_HELD', false), en)), '$14.00 · Not sent · shadow mode');
  // Контроль: применённая цена — прежняя крупная цена без пометки
  assert.equal(verdict(decisionTrace(world('LIVE'), detail('APPLIED', true), en)), '$14.00');
  for (const l of LOCALES) {
    const t = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), messagesFor(l));
    assert.ok(t.headlineNote && t.headlineNote.length > 0, `${l}: the note`);
    if (l !== 'en') assert.notEqual(t.headlineNote, 'Not sent · shadow mode', `${l}: in its own words`);
  }
});
