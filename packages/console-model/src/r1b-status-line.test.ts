import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { overviewView } from './overview.ts';
import { statusLineView, type StatusLineInput } from './status-line.ts';

/**
 * Шаг R1b (трек R, спека 1.3, утверждено владельцем 15.12.2026): строка состояния — единственный статус страницы. Одна запись на аккаунт
 * канала — подпись аккаунта (два аккаунта одного канала — по имени, правило D-05), режим и свежесть его данных вместе; одна плашка
 * внимания; на телефоне — сводка одной строкой. Дубль статуса — карточка «Is everything working?» на Overview — уходит. Данные синтетические
 */

const en = messagesFor('en');
const NOW = '2026-12-15T12:00:00.000Z';
const US = 'ATVPDKIKX0DER';
const ago = (seconds: number) => new Date(Date.parse(NOW) - seconds * 1000).toISOString();
const NONE = { any: 0, byReason: { NO_UNIT_COST: 0, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } };
type Acc = StatusLineInput['accounts'][number];
const acc = (id: string, writeMode: 'SHADOW' | 'LIVE', over: Partial<Acc> = {}): Acc => ({ channelAccountId: id, channel: 'AMAZON', marketplaces: [US], authStatus: 'ACTIVE', writeMode, ...over });
const input = (over: Partial<StatusLineInput> = {}): StatusLineInput => ({
  worldId: 'w', now: NOW, accounts: [acc('a1', 'SHADOW')], tenantStop: null, activeStops: 0, freshness: [], attention: NONE, ...over,
});

test('step R1b: one entry per connected channel account — its label, its mode and the age of its data together', () => {
  const v = statusLineView(input({
    accounts: [acc('a1', 'SHADOW'), acc('w1', 'LIVE', { channel: 'WALMART', marketplaces: ['WALMART_US'] }), acc('x1', 'SHADOW', { authStatus: 'AWAITING_ACCESS' })],
    freshness: [{ channelAccountId: 'a1', counted: 12, unread: 0, oldestAt: ago(5 * 60) }],
  }), en);
  // Аккаунт без доступа ничего не решает и не отправляет — его строки нет (он на Channels)
  assert.deepEqual(v.accounts.map((a) => [a.label, a.modeText, a.tone, a.data?.text ?? null]), [
    ['amazon.com', 'Shadow mode · nothing is sent', 'shadow', 'data · 5 min old'],
    ['walmart.com', 'Sending prices', 'ok', null],
  ]);
  assert.deepEqual(v.accounts[0]!.target, ['shadow']);
  assert.equal(v.accounts[0]!.data?.level, 'FRESH');
});

test('step R1b (D-05 on the status line): two accounts of one channel are told apart by the account name; stale data keeps its own label and effect', () => {
  const v = statusLineView(input({
    accounts: [acc('a1', 'SHADOW', { displayName: 'A1SYNMAIN' }), acc('a2', 'SHADOW', { displayName: null, externalAccountId: 'A2SYNSECOND' })],
    freshness: [{ channelAccountId: 'a1', counted: 12, unread: 0, oldestAt: ago(2 * 3600) }, { channelAccountId: 'a2', counted: 2, unread: 2, oldestAt: null }],
  }), en);
  assert.deepEqual(v.accounts.map((a) => a.label), ['amazon.com · A1SYNMAIN', 'amazon.com · A2SYNSECOND']);
  assert.deepEqual(v.accounts.map((a) => [a.data?.text, a.data?.levelText, a.data?.tone]), [
    ['data · 2 h old', 'Stale data', 'warn'],
    ['2 offers not read yet', 'Stale data', 'warn'],
  ]);
  assert.ok(v.accounts[0]!.data?.effect, 'stale data says what it does to prices');
});

test('step R1b: one attention plaque «N offers need you» leads to the filtered Offers; with nothing — a quiet line', () => {
  const some = statusLineView(input({ attention: { any: 5, byReason: { ...NONE.byReason, NO_UNIT_COST: 2, TURNED_OFF: 3 } } }), en).attention;
  assert.deepEqual([some.text, some.tone, some.target.join('/')], ['5 offers need you', 'warn', 'products/attention/ANY']);
  assert.equal(statusLineView(input({ attention: { any: 1, byReason: { ...NONE.byReason, NO_UNIT_COST: 1 } } }), en).attention.text, '1 offer needs you');
  const none = statusLineView(input(), en).attention;
  // Шаг R5.1 (п. 1): строка считает предложения — и ноль называет предложения
  assert.deepEqual([none.text, none.tone], ['No offers need you', 'off']);
});

test('step R1b: a stop of the whole workspace leads the line; the accounts then show their data, not a mode that sends nothing anyway', () => {
  const v = statusLineView(input({ accounts: [acc('a1', 'LIVE')], tenantStop: { by: 'Jamie Lee', stoppedAt: '2026-12-15T09:12:00.000Z' },
    freshness: [{ channelAccountId: 'a1', counted: 4, unread: 0, oldestAt: ago(60) }] }), en);
  assert.equal(v.mode.kind, 'STOPPED');
  assert.deepEqual(v.accounts.map((a) => [a.label, a.modeText, a.data?.text]), [['amazon.com', null, 'data · 1 min old']]);
});

test('step R1b: on a phone the line folds into one summary — the worst state first, then stops and what needs you', () => {
  const quiet = statusLineView(input(), en).summary;
  assert.deepEqual([quiet.text, quiet.tone], ['Shadow mode · nothing is sent · No active stops', 'shadow']);
  const busy = statusLineView(input({ activeStops: 1, attention: { any: 5, byReason: { ...NONE.byReason, TURNED_OFF: 5 } } }), en).summary;
  assert.deepEqual([busy.text, busy.tone], ['Shadow mode · nothing is sent · 1 active stop · 5 offers need you', 'stop']);
  const attention = statusLineView(input({ accounts: [acc('a1', 'LIVE')], attention: { any: 2, byReason: { ...NONE.byReason, TURNED_OFF: 2 } } }), en).summary;
  assert.deepEqual([attention.text, attention.tone], ['Sending prices · No active stops · 2 offers need you', 'warn']);
});

test('step R1b: every language has the new status texts — no English left on a German, Spanish or French line', () => {
  for (const locale of LOCALES.filter((l) => l !== 'en')) {
    const m = messagesFor(locale);
    const v = statusLineView(input({ freshness: [{ channelAccountId: 'a1', counted: 1, unread: 0, oldestAt: ago(300) }], attention: { any: 2, byReason: { ...NONE.byReason, TURNED_OFF: 2 } } }), m);
    for (const text of [v.accounts[0]!.modeText, v.accounts[0]!.data?.text, v.attention.text, v.summary.text]) {
      assert.ok(text && !/nothing is sent|need you|old$/.test(text), `${locale}: «${text}»`);
    }
  }
});

test('step R1b: Overview has no «Is everything working?» card — the status line above it is the one status of the page', () => {
  const v = overviewView({ worldId: 'w', period: { preset: '24h' }, now: '2026-12-15T17:00:00.000Z', timeZone: 'UTC', range: { since: '2026-12-14T17:00:00.000Z', until: '2026-12-15T17:00:00.000Z' },
    visit: null, status: statusLineView(input(), en), checks: { checks: 0, byHour: [] }, feed: { APPLIED: 0, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 0 },
    floor: { count: 0, offers: 0, withoutFloor: [] }, readiness: null, causes: [], dangerous: 0, money: { CLEARANCE: 0, BELOW_BREAK_EVEN: 0 } }, en);
  assert.equal('working' in v, false);
  // Шаг R2: карточек-вопросов нет — подзаголовок говорит, что каждое число открывает свою выборку (было «Three questions…» шага R1b)
  for (const [locale, words] of [['en', 'Your prices at a glance'], ['de', 'Ihre Preise auf einen Blick'], ['es', 'Sus precios de un vistazo'], ['fr', 'Vos prix en un coup d’œil']] as const) {
    assert.ok(messagesFor(locale).ui.app.subtitles.overview.startsWith(words), `${locale}: «${messagesFor(locale).ui.app.subtitles.overview}»`);
  }
});
