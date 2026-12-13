import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvOf } from './exports.ts';
import { amountText, changePercent, demoFileName, EXPORT_HEADERS, EXPORT_SCREENS, exportAboutLines, exportFileName, exportPeriodName, exportPeriodPart, isoInZone, readableHeader } from './screen-export.ts';
import { periodRange } from './period.ts';

/**
 * Шаг 104 [Р-229] на модели (данные синтетические): заголовки — английские и непустые у каждого экрана; время — ISO 8601 в поясе рабочего
 * пространства (летнее и зимнее смещение); суммы — числом с точкой по разрядности валюты; имя файла — «<workspace>-<screen>-<period>»;
 * лист «About this export» называет всё, что задаёт выгрузку; CSV не делает текстом отрицательное число
 */

test('step 104 [Р-229]: column headers are English, unique and present for every screen', () => {
  for (const screen of EXPORT_SCREENS) {
    const h = EXPORT_HEADERS[screen];
    assert.ok(h.length > 0 && new Set(h).size === h.length && h.every((x) => /^[a-z][a-z0-9_]*$/.test(x)), `${screen}: ${h.join(',')}`);
  }
});

test('step 104 [Р-229]: times are ISO 8601 with the workspace zone, amounts are numbers with a point by the currency digits', () => {
  assert.equal(isoInZone('2026-10-20T07:04:05.678Z', 'America/New_York'), '2026-10-20T03:04:05-04:00', 'summer time in New York');
  assert.equal(isoInZone('2026-12-20T07:04:05.000Z', 'America/New_York'), '2026-12-20T02:04:05-05:00', 'winter time in New York');
  assert.equal(isoInZone('2026-10-20T07:04:05.000Z', 'Europe/Berlin'), '2026-10-20T09:04:05+02:00');
  assert.equal(isoInZone('2026-10-20T07:04:05.000Z', null), '2026-10-20T07:04:05Z', 'no zone — UTC');
  assert.equal(isoInZone('2026-10-20T07:04:05.000Z', 'Not/AZone'), '2026-10-20T07:04:05Z', 'a zone ICU does not know — UTC, as on the screens');
  assert.equal(isoInZone(null, 'UTC'), '');
  assert.equal(JSON.stringify([amountText(1799, 'USD'), amountText(5, 'EUR'), amountText(-1250, 'EUR'), amountText(1500, 'JPY'), amountText(null, 'EUR')]),
    JSON.stringify(['17.99', '0.05', '-12.50', '1500', '']));
  assert.equal(JSON.stringify([changePercent(2000, 1750), changePercent(null, 1750), changePercent(0, 10)]), JSON.stringify(['-12.5', '', '']));
});

test('step 104 [Р-229]: «About this export» names the workspace, screen, period, filters, who, when and rows', () => {
  const lines = exportAboutLines({ workspace: 'Demo store', screen: 'decisions', period: { since: '2026-10-13T04:00:00.000Z', until: null }, filters: { outcome: 'REJECTED', search: '' },
    exportedBy: 'Alex Porter', exportedAt: '2026-10-20T14:00:00.000Z', rows: 37, timeZone: 'America/New_York' });
  assert.deepEqual(lines.slice(0, 8), ['About this export', 'Workspace: Demo store', 'Screen: Price changes — all decisions',
    'Period: 2026-10-13T00:00:00-04:00 – 2026-10-20T10:00:00-04:00', 'Filters: outcome = REJECTED', 'Exported by: Alex Porter', 'Exported at: 2026-10-20T10:00:00-04:00', 'Rows: 37']);
  assert.match(lines[8]!, /^Column headers are always in English\. Times are ISO 8601 in the workspace time zone \(America\/New_York\)\./);
  assert.equal(exportAboutLines({ workspace: 'W', screen: 'offers', period: null, filters: {}, exportedBy: 'x', exportedAt: '2026-10-20T14:00:00.000Z', rows: 0, timeZone: null })[3],
    'Period: current state at the time of export');
});

test('step 104 [Р-229]: CSV keeps a plain negative number a number; a value that starts like a formula still gets the apostrophe', () => {
  assert.equal(csvOf(['a', 'b', 'c'], [['-12.5', '=SUM(A1)', '-x']]), "a,b,c\n-12.5,'=SUM(A1),'-x\n");
});

/**
 * Шаг 191 (отчёт Мердана 2 декабря, A5): выгрузка за выбранный день 21 ноября называлась «…-2026-11-21_2026-11-22» — конец окна
 * исключительный (полночь следующих суток), а имя брало его дату. Имя — выбранные дни в поясе пространства: один день — одна дата
 */
test('step 191 (A5): the file name names the chosen days in the workspace zone — one day is one date; the exclusive end is not a day of its own', () => {
  const now = '2026-12-03T15:00:00.000Z';
  const part = (from: string, to: string, tz: string | null) => { const r = periodRange({ from, to }, now, tz, 90); return exportPeriodPart(r.since, r.until, now, tz); };
  assert.equal(part('2026-11-21', '2026-11-21', 'America/New_York'), '2026-11-21', 'one chosen day — one date, not «21_22»');
  assert.equal(part('2026-11-21', '2026-11-23', 'America/New_York'), '2026-11-21_2026-11-23', 'three days — first and last chosen day');
  assert.equal(part('2026-11-21', '2026-11-21', 'Europe/Berlin'), '2026-11-21', 'another zone, the same chosen day');
  assert.equal(part('2026-11-21', '2026-11-21', null), '2026-11-21', 'no zone — UTC days');
  // Окно без конца (пресет) — до «сейчас» включительно; без начала — «all»
  assert.equal(exportPeriodPart('2026-11-26T15:00:00.000Z', null, now, 'America/New_York'), '2026-11-26_2026-12-03');
  assert.equal(exportPeriodPart(null, null, now, 'America/New_York'), 'all_2026-12-03');
  // Сегодня в Нью-Йорке, когда в UTC уже завтра: «сейчас» — 2026-12-04 02:00 UTC — это 3 декабря в 21:00 по Нью-Йорку
  assert.equal(exportPeriodPart(null, null, '2026-12-04T02:00:00.000Z', 'America/New_York'), 'all_2026-12-03');
});

/**
 * Шаг 200 (наблюдение Мердана #06): имя называет отчёт, период и фильтры — «TMPrice_<пространство>_<отчёт>_<период>[_<фильтры>]»,
 * метка DEMO одна, у главного демо пространства в имени нет (как в примерах Мердана: «TMprice_DEMO_AuditLog_Today_2026-12-08.csv»)
 */
test('step 200 (#06): the file name names the report, the period and the filters; one DEMO mark', () => {
  const now = '2026-12-08T17:40:00.000Z';
  const tz = 'America/New_York';
  const name = (period: Parameters<typeof exportPeriodName>[0], filters: Record<string, string> = {}, ws = '') => exportFileName(ws, 'audit-log', exportPeriodName(period, now, tz), filters);
  // Примеры Мердана: Today — дата пространства; Last 24 hours — конец окна UTC; 30 дней — с и по
  assert.equal(demoFileName(name({ period: { preset: 'today' }, since: '2026-12-08T05:00:00.000Z', until: null })), 'TMPrice_DEMO_AuditLog_Today_2026-12-08');
  assert.equal(demoFileName(name({ period: { preset: '24h' }, since: '2026-12-07T17:40:00.000Z', until: null })), 'TMPrice_DEMO_AuditLog_Last24Hours_2026-12-08_174000Z');
  assert.equal(demoFileName(name({ period: { preset: '30d' }, since: '2026-11-08T17:40:00.000Z', until: null })), 'TMPrice_DEMO_AuditLog_Last30Days_2026-11-08_to_2026-12-08');
  assert.equal(name({ period: { preset: '7d' }, since: '2026-12-01T17:40:00.000Z', until: null }, {}, 'Blue Ridge Trading'), 'TMPrice_Blue-Ridge-Trading_AuditLog_Last7Days_2026-12-01_to_2026-12-08');
  // Свой диапазон — даты пространства, один день — одна дата (шаг 191, A5)
  assert.equal(name({ period: { from: '2026-11-21', to: '2026-11-21' }, since: '2026-11-21T05:00:00.000Z', until: '2026-11-22T05:00:00.000Z' }), 'TMPrice_AuditLog_2026-11-21');
  assert.equal(name({ period: { from: '2026-11-01', to: '2026-11-07' }, since: '2026-11-01T04:00:00.000Z', until: '2026-11-08T05:00:00.000Z' }), 'TMPrice_AuditLog_2026-11-01_to_2026-11-07');
  assert.equal(name({ period: { since: '2026-12-07T21:15:09.000Z' }, since: '2026-12-07T21:15:09.000Z', until: null }), 'TMPrice_AuditLog_Since_2026-12-07_211509Z');
  assert.equal(name({ period: null, since: null, until: null }), 'TMPrice_AuditLog_AllKept_to_2026-12-08', 'the whole feed');
  // Состояние на момент выгрузки и фильтры: коды — словами, порядок и колонки в имени не нужны
  assert.equal(exportFileName('Lakeside Home Goods', 'offers', exportPeriodName(null, now, tz), { storefront: 'amazon.com', needs_attention: 'NO_UNIT_COST', repricing: '', search: 'Plant pot, green', sort: 'price asc', buy_box_columns: 'on' }),
    'TMPrice_Lakeside-Home-Goods_Offers_AsOf_2026-12-08_174000Z_Storefront-amazon-com_NeedsAttention-NoUnitCost_Search-Plant-pot-green');
  // Одна метка демо: «Demo» в начале имени пространства после неё не повторяется; имя не по правилу бренда — приставкой, как прежде
  assert.equal(demoFileName('TMPrice_Demo-store-Amazon-US_Offers_AsOf_2026-12-08_174000Z'), 'TMPrice_DEMO_Store-Amazon-US_Offers_AsOf_2026-12-08_174000Z');
  assert.equal(demoFileName('TMPrice_Demolition-Supplies_Offers'), 'TMPrice_DEMO_Demolition-Supplies_Offers', 'a word that only starts with «demo» stays');
  assert.equal(demoFileName('price-feed'), 'DEMO_price-feed');
  // Буквы с диакритикой — простыми, знаки — дефисами; ни точки, ни «_» внутри части
  assert.equal(exportFileName('Tienda de demostración · Norte', 'inventory', ['AsOf', '2026-12-08', '174000Z']), 'TMPrice_Tienda-de-demostracion-Norte_Inventory_AsOf_2026-12-08_174000Z');
  for (const screen of EXPORT_SCREENS) assert.match(exportFileName('W', screen, ['Today', '2026-12-08']), /^TMPrice_W_[A-Z][A-Za-z]+_Today_2026-12-08$/, screen);
  // Имя не латиницей — «Workspace», а не пропуск: файл агентства не теряет, чьё он (как «workspace» шага 104)
  assert.equal(exportFileName('Массовый сдвиг', 'offers', ['AsOf', '2026-12-08', '174000Z']), 'TMPrice_Workspace_Offers_AsOf_2026-12-08_174000Z');
});

test('step 200 (#06): CSV keeps the technical headers; XLSX shows readable headings', () => {
  assert.deepEqual(EXPORT_HEADERS['audit-log'].map(readableHeader), ['Time', 'Event ID', 'Correlation ID', 'Action', 'Action text', 'Actor', 'Subject', 'Note', 'Detail']);
  assert.deepEqual(['change_percent', 'write_scope_id', 'buy_box_share_7d', 'holds_buy_box', 'file_sha256', 'sku', 'gtin', 'seller_url'].map(readableHeader),
    ['Change %', 'Write scope ID', 'Buy Box share 7d', 'Holds Buy Box', 'File SHA-256', 'SKU', 'GTIN', 'Seller URL']);
  // Каждый заголовок каждого экрана — читаемым: без «_», с заглавной
  for (const screen of EXPORT_SCREENS) for (const h of EXPORT_HEADERS[screen]) assert.match(readableHeader(h), /^[A-Z][^_]*$/, `${screen}: ${h}`);
});
