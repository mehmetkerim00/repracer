import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messagesFor, parsePeriod, periodDays, periodExactText, periodPhrase, periodRange, zonedDayStart } from './index.ts';

const q = (s: string) => parsePeriod(new URLSearchParams(s));

test('step 96: a period is a named preset or a calendar range — anything else is refused, not guessed', () => {
  assert.equal(q(''), undefined, 'no period — the route default');
  assert.deepEqual([q('period=24h'), q('period=7d'), q('period=30d')], [{ preset: '24h' }, { preset: '7d' }, { preset: '30d' }]);
  assert.deepEqual(q('from=2026-10-01&to=2026-10-05'), { from: '2026-10-01', to: '2026-10-05' });
  // Свободное число дней, неверная дата, конец раньше начала, половина диапазона, пресет вместе с диапазоном — отказ
  for (const bad of ['period=100000', 'period=7', 'from=2026-10-01', 'to=2026-10-05', 'from=2026-02-30&to=2026-03-01', 'from=2026-10-05&to=2026-10-01',
    'from=2026-10-01&to=2026-10-05&period=7d', 'from=1e3&to=2026-10-05', 'from= 2026-10-01&to=2026-10-05']) {
    assert.equal(q(bad), null, bad);
  }
});

test('step 96: custom dates are days of the workspace time zone, daylight saving time included', () => {
  // Нью-Йорк летом — UTC−4, зимой — UTC−5; Берлин летом — UTC+2
  assert.equal(new Date(zonedDayStart('2026-10-01', 'America/New_York')).toISOString(), '2026-10-01T04:00:00.000Z');
  assert.equal(new Date(zonedDayStart('2026-11-02', 'America/New_York')).toISOString(), '2026-11-02T05:00:00.000Z');
  assert.equal(new Date(zonedDayStart('2026-10-01', 'Europe/Berlin')).toISOString(), '2026-09-30T22:00:00.000Z');
  assert.equal(new Date(zonedDayStart('2026-10-01', 'UTC')).toISOString(), '2026-10-01T00:00:00.000Z');
  const now = '2026-10-15T16:00:00.000Z';
  // Диапазон — от полуночи первой даты до конца последней по часам пространства, не позже «сейчас»
  assert.deepEqual(periodRange({ from: '2026-10-01', to: '2026-10-05' }, now, 'America/New_York', 30),
    { since: '2026-10-01T04:00:00.000Z', until: '2026-10-06T04:00:00.000Z', clipped: false, maxDays: 30 });
  assert.equal(periodRange({ from: '2026-10-14', to: '2026-10-15' }, now, 'UTC', 30).until, now, 'the range ends now, not tomorrow midnight');
  // Пресет — назад от «сейчас»
  assert.deepEqual(periodRange({ preset: '24h' }, now, 'Europe/Berlin', 30), { since: '2026-10-14T16:00:00.000Z', until: now, clipped: false, maxDays: 30 });
  // Глубже хранения экрана — отрезано и названо
  const old = periodRange({ from: '2026-08-01', to: '2026-10-05' }, now, 'UTC', 30);
  assert.deepEqual([old.since, old.clipped], ['2026-09-15T16:00:00.000Z', true]);
  assert.equal(periodRange({ preset: '30d' }, now, 'UTC', 30).clipped, false, 'the 30-day preset fits a 30-day buffer');
  // Сутки окна по поясу — для графика
  assert.equal(periodDays(periodRange({ from: '2026-10-01', to: '2026-10-05' }, now, 'America/New_York', 30), 'America/New_York'), 5);
  assert.equal(periodDays(periodRange({ preset: '7d' }, now, 'UTC', 30), 'UTC'), 8, '7 × 24 hours back from 16:00 touch eight calendar days');
});

test('step 96: the phrase of a period speaks the screen language', () => {
  const en = messagesFor('en');
  const de = messagesFor('de');
  assert.equal(periodPhrase({ preset: '7d' }, en), 'in the last 7 days');
  assert.equal(periodPhrase({ preset: '24h' }, de), 'in den letzten 24 Stunden');
  assert.match(periodPhrase({ from: '2026-10-01', to: '2026-10-05' }, en), /^from Oct 1, 2026 to Oct 5, 2026$/);
  assert.match(periodPhrase({ from: '2026-10-01', to: '2026-10-05' }, de), /^vom 1\. Okt\. 2026 bis 5\. Okt\. 2026$/);
});

/**
 * Шаг 191 (отчёт Мердана 2 декабря, B): пресет «Today» — текущие календарные сутки в поясе пространства, от полуночи до «сейчас»; первым
 * в ряду Today | Last 24 hours | Last 7 days | Last 30 days
 */
test('step 191 (B): «Today» is the current calendar day of the workspace zone — from its midnight to now; it leads the presets', async () => {
  const { PERIOD_PRESETS } = await import('./index.ts');
  assert.deepEqual([...PERIOD_PRESETS], ['today', '24h', '7d', '30d']);
  assert.deepEqual(q('period=today'), { preset: 'today' });
  // 4 декабря 02:00 UTC — в Нью-Йорке ещё 3 декабря, 21:00: «сегодня» — с полуночи 3 декабря по Нью-Йорку (UTC−5)
  const ny = periodRange({ preset: 'today' }, '2026-12-04T02:00:00.000Z', 'America/New_York', 30);
  assert.deepEqual([ny.since, ny.until], ['2026-12-03T05:00:00.000Z', '2026-12-04T02:00:00.000Z']);
  // То же мгновение в Берлине — уже 4 декабря, 03:00: «сегодня» — с полуночи 4 декабря (UTC+1)
  const berlin = periodRange({ preset: 'today' }, '2026-12-04T02:00:00.000Z', 'Europe/Berlin', 30);
  assert.equal(berlin.since, '2026-12-03T23:00:00.000Z');
  assert.equal(periodRange({ preset: 'today' }, '2026-12-04T02:00:00.000Z', null, 30).since, '2026-12-04T00:00:00.000Z', 'no zone — the UTC day');
  for (const locale of ['en', 'de', 'es', 'fr'] as const) {
    const m = messagesFor(locale);
    assert.ok(m.ui.period.presetsLong.today && m.ui.period.phrase.today && m.ui.period.short.today, `${locale}: Today has its words`);
  }
  assert.equal(periodPhrase({ preset: 'today' }, messagesFor('en')), 'today');
});

/**
 * Шаг 195 (P0 передачи QA): точные границы «Today» и «Last 24 hours» в поясе пространства. Требование — из письма: «Today» — с
 * местной полуночи до «сейчас», «Last 24 hours» — ровно 24 часа назад от «сейчас», полночь и сутки с переходом на летнее время
 * в пояс входят. Окно базы — полуоткрытое [since, until), у пресета верх открыт (шаг 96), поэтому здесь проверяется начало окна.
 */
test('step 195 (P0): «Today» starts at the local midnight to the millisecond — on ordinary days and on 23- and 25-hour days', () => {
  const today = (now: string, tz: string) => periodRange({ preset: 'today' }, now, tz, 30).since;
  // Ровно местная полночь: «сегодня» — пустое окно, а не вчерашние сутки
  assert.equal(today('2026-12-04T05:00:00.000Z', 'America/New_York'), '2026-12-04T05:00:00.000Z');
  // Миллисекунда до полуночи — ещё вчерашние сутки целиком
  assert.equal(today('2026-12-04T04:59:59.999Z', 'America/New_York'), '2026-12-03T05:00:00.000Z');
  // Нью-Йорк, 8 марта 2026 — сутки в 23 часа (полночь — EST, конец — EDT); 1 ноября — 25 часов (полночь — EDT, конец — EST)
  assert.equal(today('2026-03-09T03:59:59.999Z', 'America/New_York'), '2026-03-08T05:00:00.000Z');
  assert.equal(today('2026-11-02T04:59:59.999Z', 'America/New_York'), '2026-11-01T04:00:00.000Z');
  // Лос-Анджелес и Берлин — те же переходы в своих поясах
  assert.equal(today('2026-11-02T07:59:59.999Z', 'America/Los_Angeles'), '2026-11-01T07:00:00.000Z');
  assert.equal(today('2026-03-29T21:59:59.999Z', 'Europe/Berlin'), '2026-03-28T23:00:00.000Z');
  assert.equal(today('2026-10-25T22:59:59.999Z', 'Europe/Berlin'), '2026-10-24T22:00:00.000Z');
  // Длина «сегодня» в последнюю миллисекунду суток: 23 часа, 25 часов, 24 часа
  const length = (now: string, tz: string) => (Date.parse(now) + 1 - Date.parse(today(now, tz))) / 3_600_000;
  assert.deepEqual([length('2026-03-09T03:59:59.999Z', 'America/New_York'), length('2026-11-02T04:59:59.999Z', 'America/New_York'),
    length('2026-12-04T04:59:59.999Z', 'America/New_York')], [23, 25, 24]);
});

test('step 195 (P0): «Last 24 hours» is exactly 86 400 000 ms back from now — across a daylight saving change too, not «the same clock time yesterday»', () => {
  const since = (now: string, tz: string) => periodRange({ preset: '24h' }, now, tz, 30).since;
  for (const [now, tz] of [['2026-12-04T17:00:00.000Z', 'America/New_York'], ['2026-11-01T17:00:00.000Z', 'America/New_York'],
    ['2026-03-08T17:00:00.000Z', 'America/New_York'], ['2026-10-25T12:00:00.000Z', 'Europe/Berlin']] as const) {
    assert.equal(Date.parse(now) - Date.parse(since(now, tz)), 86_400_000, `${tz} ${now}`);
  }
  // 1 ноября, полдень по Нью-Йорку (EST): 24 часа назад — 31 октября, 13:00 по местным часам (EDT), а не 12:00
  assert.equal(since('2026-11-01T17:00:00.000Z', 'America/New_York'), '2026-10-31T17:00:00.000Z');
  // На 25-часовых сутках «Today» длиннее «Last 24 hours», на 23-часовых — короче: это разные окна, и экран их не смешивает
  const today = periodRange({ preset: 'today' }, '2026-11-02T04:59:59.999Z', 'America/New_York', 30).since;
  const last24 = periodRange({ preset: '24h' }, '2026-11-02T04:59:59.999Z', 'America/New_York', 30).since;
  assert.ok(Date.parse(today) < Date.parse(last24), 'the 25-hour day starts before 24 hours ago');
});

/**
 * Шаг 200 (наблюдение Мердана #05): «Today» и «Last 24 hours» остаются оба; под полем — точный интервал тем же окном, что считает сервер,
 * в поясе пространства: «Today» — от местной полуночи до сейчас, «Last 24 hours» — ровно сутки назад до сейчас, свой диапазон — до последней
 * минуты последнего дня. 15:42 UTC 13 декабря — 10:42 в Нью-Йорке (UTC−5)
 */
test('step 200 (#05): under the period the exact interval — Today from the local midnight, Last 24 hours exactly a day back, a range to its last minute', () => {
  const now = '2026-12-13T15:42:30.000Z';
  const tz = 'America/New_York';
  const en = messagesFor('en', { timeZone: tz });
  const exact = (p: Parameters<typeof periodExactText>[0]) => periodExactText(p, now, tz, 90, en);
  assert.equal(exact({ preset: 'today' }), 'From Dec 13, 2026, 00:00 UTC−5 to now');
  assert.equal(exact({ preset: '24h' }), 'From Dec 12, 2026, 10:42 UTC−5 to now');
  assert.equal(exact({ preset: '7d' }), 'From Dec 6, 2026, 10:42 UTC−5 to now');
  assert.equal(exact({ from: '2026-12-01', to: '2026-12-07' }), 'From Dec 1, 2026, 00:00 UTC−5 to Dec 7, 2026, 23:59 UTC−5');
  assert.equal(exact({ from: '2026-12-10', to: '2026-12-13' }), 'From Dec 10, 2026, 00:00 UTC−5 to now', 'a range that ends today ends now');
  // Сутки перехода часов: 1 ноября 2026 в Нью-Йорке — 25 часов, конец дня — 23:59 по местным часам (UTC−5), начало — 00:00 (UTC−4)
  assert.equal(exact({ from: '2026-11-01', to: '2026-11-01' }), 'From Nov 1, 2026, 00:00 UTC−4 to Nov 1, 2026, 23:59 UTC−5');
  // Глубже хранения — от первого хранимого момента, а не от выбранного дня
  assert.equal(periodExactText({ from: '2026-09-01', to: '2026-09-02' }, now, tz, 30, en).startsWith('From Nov 13, 2026, 10:42 UTC−5'), true);
  assert.equal(periodExactText({ preset: 'today' }, now, tz, 90, messagesFor('fr', { timeZone: tz })).startsWith('Du '), true);
  assert.equal(periodExactText({ preset: 'today' }, now, tz, 90, messagesFor('es', { timeZone: tz })).endsWith(' hasta ahora'), true);
});
