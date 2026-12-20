import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { overviewView, type OverviewInput } from './overview.ts';
import type { ReadinessView } from './readiness.ts';
import { statusLineView } from './status-line.ts';

/**
 * Шаг R2 (трек R, спека раздел 2, эталон Overview): заголовок с периодом и строкой визита, четыре карточки-KPI — каждая ссылка в свою
 * выборку с тем же числом, «Needs you» — только действия, у каждого своя кнопка, «Worth knowing», «What changed and why» с графиком.
 * Ожидания — из спеки и эталона (утверждены владельцем 15.12.2026); данные синтетические
 */
const NOW = '2026-12-15T17:00:00.000Z';
const SINCE = '2026-12-08T17:00:00.000Z';
const m = messagesFor('en', { timeZone: 'America/New_York' });

function status(attention: Partial<Record<'NO_UNIT_COST' | 'AUTOMATED_PRICING' | 'CHANNEL_BOUNDS' | 'NOT_BUYABLE' | 'TURNED_OFF' | 'BELOW_BREAK_EVEN', number>> = {}, activeStops = 0, mode: 'SHADOW' | 'LIVE' = 'SHADOW') {
  const byReason = { NO_UNIT_COST: 0, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0, ...attention };
  return statusLineView({ worldId: 'w', now: NOW, tenantStop: null, activeStops,
    accounts: [{ channelAccountId: 'a1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], writeMode: mode, authStatus: 'ACTIVE', label: 'amazon.com' }],
    freshness: [], attention: { any: Object.values(byReason).reduce((n, x) => n + x, 0), byReason } } as never, m);
}

function readiness(blocks: Array<{ code: string; cls: 'BLOCKS' | 'ADVISE'; text: string }>, writeMode: 'SHADOW' | 'LIVE' = 'SHADOW'): ReadinessView {
  const items = blocks.map((b) => ({ ...b, count: null, links: [{ label: '', target: ['channels', 'accounts'], count: null }] }));
  return { worldId: 'w', accounts: [{ channelAccountId: 'a1', writeMode, account: 'amazon.com', headline: '', fine: null, canSwitch: false,
    blocks: items.filter((x) => x.cls === 'BLOCKS'), advice: items.filter((x) => x.cls === 'ADVISE') }] } as never;
}

function input(over: Partial<OverviewInput> = {}): OverviewInput {
  return {
    worldId: 'w', period: { preset: '7d' }, now: NOW, timeZone: 'America/New_York', range: { since: SINCE, until: NOW },
    visit: { since: '2026-12-14T21:00:00.000Z', decisions: 148 },
    status: status(), checks: { checks: 2017, byHour: [{ hour: '2026-12-14T15:00:00Z', checks: 40 }, { hour: '2026-12-15T14:00:00Z', checks: 7 }] },
    feed: { APPLIED: 0, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 501 },
    floor: { count: 110, offers: 11, withoutFloor: [{ currency: 'USD', amount: '$175.60', minor: 17560 }] },
    causes: [{ cause: 'COMPETITORS', decisions: 131, offers: 12 }, { cause: 'FLOOR_HOLDS', decisions: 17, offers: 11 }],
    dangerous: 0, money: { CLEARANCE: 1, BELOW_BREAK_EVEN: 0 }, readiness: readiness([]),
    ...over,
  } as OverviewInput;
}

test('step R2: the header names the period and the last visit — «Last 7 days · from …» and «since your last visit: 148 new decisions»', () => {
  const v = overviewView(input(), m);
  assert.deepEqual(v.periods.map((p) => [p.key, p.label, p.selected]), [['today', 'Today', false], ['24h', '24 hours', false], ['7d', '7 days', true]]);
  assert.equal(v.windowText, `Last 7 days · from ${m.when(SINCE)}`);
  assert.equal(v.visit?.text, 'since your last visit: 148 new decisions');
  assert.deepEqual(v.visit?.target, ['feed', 'decisions', 'since=2026-12-14T21:00:00.000Z']);
  assert.equal(overviewView(input({ visit: null }), m).visit, null, 'no earlier visit — no second part');
  assert.equal(overviewView(input({ period: { preset: '24h' }, range: { since: '2026-12-14T17:00:00.000Z', until: NOW } }), m).windowText,
    `Last 24 hours · from ${m.when('2026-12-14T17:00:00.000Z')}`, 'spec 1.4, item 1 holds for 24 hours');
});

test('step R2: four KPI cards — price checks, would have changed, your floor blocked, active stops; each one a link to the same number', () => {
  const v = overviewView(input(), m);
  assert.deepEqual(v.kpis.map((k) => [k.key, k.label, k.value, k.note]), [
    ['CHECKS', 'Price checks', '2,017', 'every check the engine ran, repeats included'],
    ['HELD', 'Would have changed', '501', 'prices · not sent, shadow mode'],
    ['FLOOR', 'Your floor blocked', '110 cuts', 'on 11 offers · $175.60 total gap, not profit'],
    ['STOPS', 'Active stops', '0', 'pricing runs normally'],
  ]);
  assert.deepEqual(v.kpis.map((k) => k.target), [['feed', 'decisions', 'period=7d'], ['feed', 'held', 'period=7d'], ['protections', 'rules', 'period=7d'], ['stop']]);
  // Деньги — цветом текста, не тоном (R1a, спека 1.2): ни одна карточка не зелёная
  assert.ok(v.kpis.every((k) => k.tone !== 'ok'), 'no KPI reads as profit');
  const stopped = overviewView(input({ status: status({}, 2) }), m).kpis.find((k) => k.key === 'STOPS')!;
  assert.deepEqual([stopped.value, stopped.tone], ['2', 'stop']);
});

test('step R2: with an account sending prices the second card is «Prices sent» — the applied group of the price journal', () => {
  const v = overviewView(input({ status: status({}, 0, 'LIVE'), feed: { APPLIED: 37, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 0 } }), m);
  const second = v.kpis[1]!;
  assert.deepEqual([second.key, second.label, second.value, second.note, second.target], ['SENT', 'Prices sent', '37', 'applied in your store', ['feed', 'applied', 'period=7d']]);
});

test('step R2: «Needs you» is only what needs the seller, each with its own button; Amazon price limits, other tools and access come from the readiness checklist', () => {
  const v = overviewView(input({
    // Шаг 216 (в main): цена ниже безубыточности — причина строки состояния; её число — то же, что у фильтра Money
    status: status({ NO_UNIT_COST: 2, TURNED_OFF: 1, BELOW_BREAK_EVEN: 3 }), money: { CLEARANCE: 1, BELOW_BREAK_EVEN: 3 },
    readiness: readiness([
      { code: 'OTHER_TOOL_UNANSWERED', cls: 'ADVISE', text: 'Answer whether another tool changes prices or stock.' },
      { code: 'NO_UNIT_COST', cls: 'ADVISE', text: 'duplicate of the status line' },
      { code: 'PROPERTY_UNKNOWN', cls: 'BLOCKS', text: 'We confirm the amazon.com day boundary.' },
    ]),
  }), m);
  assert.deepEqual(v.needs.items.map((i) => i.button), ['Add cost', 'Review', 'Review prices', 'Answer']);
  assert.ok(v.needs.items[0]!.text.includes('2'), 'the status-line count');
  assert.ok(!v.needs.items.some((i) => i.text === 'duplicate of the status line'), 'a reason the status line already names is not repeated');
  assert.equal(v.needs.empty, null);
  assert.equal(overviewView(input(), m).needs.empty, 'Nothing needs you right now.');
});

test('step R2: «Worth knowing» — clearance and «Go live: N steps left, on our side»; a live account has no go-live line', () => {
  const v = overviewView(input({ readiness: readiness([{ code: 'PROPERTY_UNKNOWN', cls: 'BLOCKS', text: 'We confirm the amazon.com day boundary.' }]) }), m);
  assert.deepEqual(v.worth.map((i) => [i.button, i.target[0]]), [['View', 'products'], ['Shadow mode', 'shadow']]);
  assert.equal(v.worth[1]!.text, 'Go live: 1 step left, on our side');
  assert.equal(v.worth[1]!.detail, 'We confirm the amazon.com day boundary.');
  // Шаг R1d (решение владельца 2026-12-15): распродажа — янтарная и здесь (намеренный убыток заметен, шаг 102); шаги к бою — нейтральные
  assert.deepEqual(v.worth.map((i) => i.tone), ['warn', 'off'], 'clearance stays amber in «Worth knowing»; the go-live line is neutral');
  const live = overviewView(input({ money: { CLEARANCE: 0, BELOW_BREAK_EVEN: 0 }, readiness: readiness([{ code: 'PROPERTY_UNKNOWN', cls: 'BLOCKS', text: 'x' }], 'LIVE') }), m);
  assert.deepEqual(live.worth, []);
});

test('step R2: «What changed and why» — price checks per day for 7 days, the causes, and «Risky proposals or stale data: none»', () => {
  const v = overviewView(input(), m);
  // Неделя в поясе пространства задевает 8 суток: первые и последние неполные — тем же правилом, что график тени (шаги 96, 97.4)
  assert.equal(v.changed.chart?.points.length, 8, 'a bar per local day the week touches');
  assert.equal(v.changed.chart?.points.reduce((n, p) => n + p.value, 0), 47, 'the chart counts the checks of the window');
  assert.deepEqual(v.changed.groups.map((g) => [g.title, g.text]), [['Set by your floor', '17 decisions on 11 offers'], ['Competitors', '131 decisions on 12 offers']]);
  assert.deepEqual([v.changed.risk.title, v.changed.risk.none], ['Risky proposals or stale data', 'none']);
  assert.equal(overviewView(input({ period: { preset: 'today' } }), m).changed.chart, null, 'no one-bar chart for today');
  const risky = overviewView(input({ dangerous: 2 }), m);
  assert.equal(risky.changed.risk.none, null);
  assert.equal(risky.changed.risk.items.length, 1);
});

test('step R2: every language says it in its own words', () => {
  const en = overviewView(input(), m);
  for (const locale of LOCALES.filter((l) => l !== 'en')) {
    const x = overviewView(input(), messagesFor(locale, { timeZone: 'America/New_York' }));
    x.kpis.forEach((k, i) => { assert.notEqual(k.label, en.kpis[i]!.label, `${locale}: ${k.label}`); assert.notEqual(k.note, en.kpis[i]!.note, `${locale}: ${k.note}`); });
    assert.notEqual(x.visit?.text, en.visit?.text);
    assert.notEqual(x.needs.empty, en.needs.empty);
    assert.notEqual(x.changed.risk.title, en.changed.risk.title);
  }
});
