import { sellerLink } from './seller-link.ts';
import type { ConsoleAuditRow, ConsoleDecisionRow, FeedPageItem, ImportKind, ImportRunRow } from '@repracer/pricing-pipeline';
import type { StockRow } from '@repracer/stock-sync';
import type { CompetitorSnapshot } from '@repracer/channel-port';
import { fulfilmentKind } from '@repracer/pricing-model';
import { competitionRowOffers, landedOf, orderedOffers } from './competition.ts';
import { effectiveFloor } from './bounds.ts';
import type { DangerousItem, FloorHoldItem } from './dangerous-report.ts';
import type { ExportRef } from './export-ref.ts';
import type { Messages } from './i18n/index.ts';
import type { Period } from './period.ts';
import { importHistoryView, secondsOf } from './imports.ts';
import { feedItemOf } from './price-feed.ts';
import { strategyLabel, type ProductRow } from './products.ts';
import type { RejectedItem } from './rejected.ts';
import { auditCards } from './stop.ts';
import { decisionItems, explanationOf } from './trace.ts';
import { scopeById, storefrontName, type StandWorld, type UnitRef } from './world.ts';

/**
 * Шаг 104 [Р-229]: выгрузка экрана в файл — кнопка «Export (CSV / XLSX)» на экранах с данными. Что видишь, то и выгружаешь: строки файла
 * строятся из тех же строк, что экран (те же фильтры, период и порядок), сверх экрана — только сырьё для таблиц: момент — ISO 8601 в
 * поясе рабочего пространства, суммы — числом с точкой и отдельной колонкой валюты, состояния — кодами.
 *
 * Заголовки колонок — ВСЕГДА английские, независимо от языка интерфейса: на них держатся формулы и интеграции продавца. Тексты причин —
 * на языке рабочего пространства. Не больше 50 000 строк: больше — честный отказ «narrow the period», а не молча обрезанный файл.
 */

export const EXPORT_SCREENS = ['price-changes', 'decisions', 'stopped-by-people', 'prevented-by-rules', 'offers', 'offer-competitors', 'inventory', 'imports', 'audit-log'] as const;
export type ExportScreen = (typeof EXPORT_SCREENS)[number];
export const EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Потолок строк одной выгрузки: столько же держит база у файла выгрузки (0201) */
export const EXPORT_MAX_ROWS = 50_000;

/**
 * Глубина периода журналов, получивших поле Period на шаге 104 (решение владельца): журнал аудита живёт 18 месяцев (`audit.audit_event`,
 * 0012), журнал импортов — до закрытия тенанта (0193): календарь назад — на десять лет
 */
export const AUDIT_KEEP_DAYS = 548;
export const IMPORTS_KEEP_DAYS = 3650;

/** Название экрана в файле (лист «About this export») — английское, как заголовки */
export const EXPORT_SCREEN_TITLES: Readonly<Record<ExportScreen, string>> = {
  'price-changes': 'Price changes — prices sent', decisions: 'Price changes — all decisions', 'stopped-by-people': 'Protections — stopped by people',
  'prevented-by-rules': 'Protections — prevented by rules', offers: 'Offers', 'offer-competitors': 'Offers — competitors of the last snapshot', inventory: 'Inventory', imports: 'Import history', 'audit-log': 'Stop pricing — audit log',
};

const PROTECTION_HEADER = ['time', 'section', 'kind', 'decision_id', 'channel', 'storefront', 'sku', 'offer', 'color', 'price_was', 'price_wanted', 'price_set', 'bound',
  'currency', 'beyond_bound_percent', 'reason_code', 'reason'] as const;

/** Заголовки колонок по экранам — английские всегда (свойство держит тест на экранах ES и FR) */
export const EXPORT_HEADERS: Readonly<Record<ExportScreen, readonly string[]>> = {
  'price-changes': ['time', 'write_id', 'decision_id', 'channel', 'storefront', 'sku', 'offer', 'color', 'price_from', 'price_to', 'currency', 'change_percent', 'status', 'source', 'reason'],
  decisions: ['time', 'decision_id', 'channel', 'storefront', 'sku', 'offer', 'color', 'outcome', 'price', 'currency', 'reason'],
  'stopped-by-people': PROTECTION_HEADER,
  'prevented-by-rules': PROTECTION_HEADER,
  offers: ['write_scope_id', 'channel', 'storefront', 'sku', 'offer', 'color', 'current_price', 'floor', 'floor_source', 'min_price', 'max_price', 'currency', 'strategy', 'repricing', 'margin_percent', 'health'],
  // Шаг 105 [Р-230]: конкуренты последнего снимка по каждому показанному предложению — строки страницы Competition; шаг 107 [Р-232]:
  // страница продавца — только из идентификатора канала, иначе пусто
  'offer-competitors': ['write_scope_id', 'channel', 'storefront', 'sku', 'offer', 'color', 'snapshot_at', 'rank', 'seller', 'seller_url', 'is_you', 'holds_buy_box', 'landed_price', 'price',
    'shipping', 'currency', 'fulfilment'],
  inventory: ['product_id', 'sku', 'product', 'color', 'gtin', 'on_hand', 'reserved', 'available', 'channel_managed', 'channels'],
  imports: ['time', 'import_run_id', 'import', 'outcome', 'reason_code', 'reason', 'file', 'file_sha256', 'rows_total', 'rows_changed', 'rows_unchanged',
    'rows_rejected', 'duration_seconds', 'by'],
  // Шаг 191 (A4): `event_id` — своё у каждой строки; `correlation_id` — идентификатор остановки (снятия, недоверия, участника), общий у пары
  'audit-log': ['time', 'event_id', 'correlation_id', 'action', 'action_text', 'actor', 'subject', 'note', 'detail'],
};

/** Шаг 105 [Р-230]: колонки Buy Box выгрузки Offers — когда они включены на экране («что видишь, то и выгружаешь») */
export const OFFER_BUYBOX_HEADERS = ['buy_box_holder', 'buy_box_seller', 'buy_box_price', 'buy_box_price_landed', 'buy_box_gap', 'buy_box_share_7d', 'buy_box_snapshot_at'] as const;

/** Заголовки файла экрана: у Offers с включёнными колонками Buy Box — и они */
export function exportHeaders(screen: ExportScreen, options: { buybox?: boolean } = {}): readonly string[] {
  return screen === 'offers' && options.buybox ? [...EXPORT_HEADERS.offers, ...OFFER_BUYBOX_HEADERS] : EXPORT_HEADERS[screen];
}

/** Колонки чисел: в XLSX — числовые ячейки, чтобы формулы продавца считали */
export const EXPORT_NUMERIC_COLUMNS: readonly string[] = ['price_from', 'price_to', 'change_percent', 'price', 'price_was', 'price_wanted', 'price_set', 'bound',
  'beyond_bound_percent', 'margin_percent', 'current_price', 'floor', 'min_price', 'max_price', 'on_hand', 'reserved', 'available', 'channel_managed', 'rows_total', 'rows_changed',
  'rows_unchanged', 'rows_rejected', 'duration_seconds', 'buy_box_price', 'buy_box_gap', 'buy_box_share_7d', 'rank', 'landed_price', 'shipping'];

const pad = (n: number, w = 2) => String(Math.trunc(n)).padStart(w, '0');

/**
 * Момент — ISO 8601 в поясе рабочего пространства: «2026-10-20T03:04:00-04:00». Пояс не назван или UTC — «Z». Часов машины модель не
 * читает [Р-146]: момент — из данных
 */
export function isoInZone(instant: string | null | undefined, timeZone: string | null): string {
  if (!instant) return '';
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return '';
  const whole = Math.floor(d.getTime() / 1000) * 1000;
  if (!timeZone || timeZone === 'UTC') return new Date(whole).toISOString().replace('.000Z', 'Z');
  let parts: Record<string, string>;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(d).map((p) => [p.type, p.value]));
  } catch {
    // Пояс, которого не знает ICU среды, — UTC, как у экранов (ревью шага 69, находка 15)
    return new Date(whole).toISOString().replace('.000Z', 'Z');
  }
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offset = Math.round((local - whole) / 60_000);
  const sign = offset < 0 ? '-' : '+';
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${sign}${pad(Math.abs(offset) / 60)}:${pad(Math.abs(offset) % 60)}`;
}

/** Дата в поясе рабочего пространства — часть имени файла */
export function dateInZone(instant: string, timeZone: string | null): string {
  return isoInZone(instant, timeZone).slice(0, 10);
}

/**
 * Шаг 191 (A5): часть имени файла — выбранные дни окна [since, until) в поясе пространства. Конец окна исключительный: свой диапазон
 * «21–21» кончается полуночью 22-го, и прежнее имя брало эту дату («21_22»). Последний день — сутки момента на миллисекунду раньше конца;
 * окно без конца — до «сейчас»; без начала — «all»; один день — одна дата
 */
export function exportPeriodPart(since: string | null, until: string | null, now: string, timeZone: string | null): string {
  const last = until ? dateInZone(new Date(Date.parse(until) - 1).toISOString(), timeZone) : dateInZone(now, timeZone);
  const first = since ? dateInZone(since, timeZone) : 'all';
  return first === last ? first : `${first}_${last}`;
}

const fractionDigits = new Map<string, number>();
function digitsOf(currency: string): number {
  let d = fractionDigits.get(currency);
  if (d === undefined) {
    try {
      d = new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      d = 2;
    }
    fractionDigits.set(currency, d);
  }
  return d;
}

/** Сумма числом без локали: 1799 USD → «17.99» (точка, без разделителей групп); нет суммы — пустая ячейка */
export function amountText(minor: number | null | undefined, currency: string | null | undefined): string {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return '';
  const digits = currency ? digitsOf(currency) : 2;
  const neg = minor < 0;
  const abs = String(Math.abs(Math.trunc(minor))).padStart(digits + 1, '0');
  return `${neg ? '-' : ''}${digits > 0 ? `${abs.slice(0, -digits)}.${abs.slice(-digits)}` : abs}`;
}

/** Изменение в процентах числом: «-12.5»; без «было» — пусто */
export function changePercent(from: number | null, to: number | null): string {
  if (from === null || to === null || from === 0) return '';
  return (Math.round(((to - from) / from) * 1000) / 10).toFixed(1);
}

/** Базисные пункты → проценты числом: 1250 → «12.5» */
const percentOfBp = (bp: number | null | undefined) => (bp === null || bp === undefined ? '' : (bp / 100).toFixed(bp % 100 === 0 ? 0 : bp % 10 === 0 ? 1 : 2));

/**
 * Канал словом, витрина словом, SKU, подпись предложения — как на экране — и цвет товара словом (шаг 112 [Р-238]: своей колонкой, без
 * кружков; в подписи цвета нет)
 */
function unitCells(unit: UnitRef | null, m: Messages): string[] {
  if (!unit) return ['', '', '', '', ''];
  return [(m.values as Record<string, string | undefined>)[unit.channel] ?? unit.channel, storefrontName(unit.channel, unit.marketplace, m), unit.externalUnitId, unit.label, unit.color ?? ''];
}

// ------------------------------------------------------------------------------------------------- строки экранов

/** Price changes, вид «отправленные цены» — строки ленты в её порядке */
export function feedExportRows(world: StandWorld, m: Messages, timeZone: string | null, items: readonly FeedPageItem[]): string[][] {
  return items.map((item) => {
    const i = feedItemOf(world, m, item);
    const w = item.write;
    const from = item.intentCurrentMinor ?? (item.decision ? explanationOf(world, item.decision)?.value.strategy.currentMinor ?? null : null);
    // Шаг 145: что видишь — то и выгружаешь: момент строки — тот же, что на экране (у удержанной тенью — повод)
    return [isoInZone(item.at, timeZone), w.channelWriteId, w.decisionId ?? '', ...unitCells(i.unit, m),
      amountText(from, w.currency), amountText(w.amountMinor, w.currency), w.currency, changePercent(from, w.amountMinor), w.status, i.source, i.reason?.text ?? ''];
  });
}

/** Price changes, вид «все решения» — строки списка решений в его порядке */
export function decisionExportRows(world: StandWorld, m: Messages, timeZone: string | null, decisions: readonly ConsoleDecisionRow[]): string[][] {
  const items = decisionItems(world, decisions, m);
  return decisions.map((d, k) => {
    const i = items[k]!;
    return [isoInZone(d.decidedAt, timeZone), d.decisionId, ...unitCells(i.unit, m), d.outcome, amountText(d.finalMinor ?? d.proposedMinor, d.currency), d.currency, i.reason];
  });
}

/** Строка отчёта Protections: раздел (удержание пола, отказ Gate за границей, прочие правила или остановка человеком), сырьё — из модели отчёта */
function protectionRow(m: Messages, timeZone: string | null, section: string, kind: string, unit: UnitRef | null, ref: ExportRef | undefined,
  reason: { code: string; text: string }, decisionId: string | null): string[] {
  const c = ref?.currency ?? null;
  return [isoInZone(ref?.at, timeZone), section, kind, decisionId ?? '', ...unitCells(unit, m), amountText(ref?.was, c), amountText(ref?.wanted, c),
    amountText(ref?.set, c), amountText(ref?.bound, c), c ?? '', percentOfBp(ref?.deviationBp), reason.code, reason.text];
}

/**
 * Protections — ровно то, что на вкладке: у «Prevented by rules» — удержания пола, отказы Gate за границей и прочие правила (список
 * с фильтром причины экрана), у «Stopped by people» — остановленное человеком. Повторы на экране свёрнуты в «×N» — в файле каждая строка
 */
export function protectionExportRows(m: Messages, timeZone: string | null, parts: {
  floorHolds?: readonly FloorHoldItem[]; dangerous?: readonly DangerousItem[]; rejected: readonly RejectedItem[];
}): string[][] {
  return [
    ...(parts.floorHolds ?? []).map((i) => protectionRow(m, timeZone, 'floor_hold', i.kind, i.unit, i.ref, i.reason, i.decisionId)),
    ...(parts.dangerous ?? []).map((i) => protectionRow(m, timeZone, 'beyond_bound', 'GATE', i.unit, i.ref, i.reason, i.decisionId)),
    ...parts.rejected.map((i) => protectionRow(m, timeZone, i.kind === 'STOP' ? 'stopped_by_people' : 'rule', i.kind, i.unit, i.ref, i.reason, i.decisionId)),
  ];
}

/**
 * Offers — строки списка предложений в его порядке; суммы — из предложения мира, пол — тем же расчётом, что колонка Floor. Шаг 105: с
 * колонками Buy Box (строки несут их) — и они: код держателя, продавец, цена числом, с доставкой ли, разрыв со знаком, доля в процентах,
 * момент снимка; пусто — значения нет (прочерк экрана), а не ноль
 */
export function offerExportRows(world: StandWorld, m: Messages, rows: readonly ProductRow[], options: { buybox?: boolean; timeZone?: string | null } = {}): string[][] {
  return rows.map((r) => {
    const scope = scopeById(world, r.unit.writeScopeId);
    const base = (() => {
      if (!scope) return [r.unit.writeScopeId, ...unitCells(r.unit, m), '', '', '', '', '', '', '', '', '', ''];
      const floor = effectiveFloor(scope, world);
      const c = scope.currency;
      const bound = (b: typeof scope.bounds.min) => (b.status === 'RESOLVED' ? amountText(b.amountMinor, c) : '');
      return [scope.writeScopeId, ...unitCells(r.unit, m), amountText(scope.currentPriceMinor, c), amountText(floor.minor, c), floor.source ?? '',
        bound(scope.bounds.min), bound(scope.bounds.max), c, scope.strategy ? strategyLabel(scope.strategy, c, m).label : '', scope.pricingMode,
        // Шаг 162 (#27): маржа при текущей цене числом и все пометки Health — что видишь, то и выгружаешь [Р-229]
        percentOfBp(r.margin.bp), r.health ? [r.health.text, ...r.health.more].join('; ') : ''];
    })();
    if (!options.buybox) return base;
    const b = r.buybox;
    if (!b) return [...base, '', '', '', '', '', '', ''];
    return [...base, b.holder.kind, b.seller ?? '', amountText(b.priceMinor, b.currency), b.priceLanded === null ? '' : b.priceLanded ? 'yes' : 'no',
      amountText(b.gapMinor, b.currency), amountText(b.shareBp, null), b.observedAt ? isoInZone(b.observedAt, options.timeZone ?? null) : ''];
  });
}

/**
 * Шаг 105 [Р-230]: конкуренты последнего снимка — по каждому предложению строки страницы Competition (первые 10 по цене с доставкой и
 * наша строка ниже десятой) в их порядке: место, продавец («You» — наша строка; не назван — пусто), держит ли Buy Box (канал не говорит —
 * пусто), цена с доставкой (доставка не названа — пусто), цена, доставка, исполнение FBA / FBM (канал не назвал — пусто)
 */
export function competitorExportRows(m: Messages, timeZone: string | null,
  items: ReadonlyArray<{ unit: UnitRef; snapshot: { snapshot: CompetitorSnapshot; observedAt: string } | null; holderNamed: boolean; state: 'OK' | 'NO_COMPETITOR_DATA' | 'NO_SNAPSHOT' }>,
  demo = false): string[][] {
  return items.flatMap((x) => {
    if (x.state !== 'OK' || !x.snapshot) return [];
    return competitionRowOffers(orderedOffers(x.snapshot.snapshot)).map(({ offer: o, rank }) => {
      const k = fulfilmentKind(o.fulfillment);
      return [x.unit.writeScopeId, ...unitCells(x.unit, m), isoInZone(x.snapshot!.observedAt, timeZone), String(rank), o.isSelf ? 'You' : o.sellerRef ?? '',
        sellerLink({ channel: x.unit.channel, marketplace: x.unit.marketplace, sellerRef: o.sellerRef, self: o.isSelf, demo }) ?? '',
        o.isSelf ? 'yes' : 'no', o.holdsBuyBox === true ? 'yes' : x.holderNamed ? 'no' : '', amountText(landedOf(o), o.price.currency), amountText(o.price.amountMinor, o.price.currency),
        o.shipping ? amountText(o.shipping.amountMinor, o.shipping.currency) : '', o.price.currency, k === 'CHANNEL' ? 'FBA' : k === 'MERCHANT' ? 'FBM' : ''];
    });
  });
}

/**
 * Inventory — товары страницы остатков в её порядке; по каналу — витрины, посчитанное к публикации, отправленное и подтверждённое. Шаг 215
 * (D-09): у пространства без источника остатков чисел нет — ячейки физического остатка, резерваций и доступного пустые, как «—» экрана [Р-229].
 * Шаг 223 (вариант Б): то же — у товара, о котором источник ничего не прислал
 */
export function stockExportRows(m: Messages, items: readonly StockRow[], opts: { noSource?: boolean } = {}): string[][] {
  const figure = (r: StockRow, n: number | null) => (opts.noSource || r.onHand === null || n === null ? '' : String(n));
  return items.map((r) => [
    r.productId, r.sku, r.title ?? '', r.color ?? '', r.gtin ?? '', figure(r, r.onHand), figure(r, r.reserved), figure(r, r.available),
    String((r.channelManaged ?? []).reduce((sum, c) => sum + c.quantity, 0)),
    r.channels.map((c) => `${c.marketplaces.map((mk) => storefrontName(c.channel, mk, m)).join('+')}: published ${c.published ?? '-'}, sent ${c.sent?.quantity ?? '-'}, confirmed ${c.confirmed?.quantity ?? '-'}`).join('; '),
  ]);
}

/** Import history — строки журнала импортов вида в его порядке; кто — так же, как на экране */
export function importExportRows(world: StandWorld, m: Messages, timeZone: string | null, kind: ImportKind, runs: readonly ImportRunRow[]): string[][] {
  const view = importHistoryView(kind, runs, world, m);
  return runs.map((r, k) => [isoInZone(r.recordedAt, timeZone), r.runId, r.kind, r.outcome, r.reason ?? '', view.items[k]!.reason ?? '', r.fileName, r.fileSha256,
    String(r.rowsTotal), String(r.rowsChanged), String(r.rowsUnchanged), String(r.rowsRejected), String(secondsOf(r.durationMs)), view.items[k]!.who]);
}

/** Stop pricing — журнал аудита в его порядке; что и кто — теми же словами, что карточки журнала */
export function auditExportRows(world: StandWorld, m: Messages, timeZone: string | null, rows: readonly ConsoleAuditRow[]): string[][] {
  const cards = auditCards(world, rows, m);
  return rows.map((a, k) => {
    const c = cards[k]!;
    return [isoInZone(a.at, timeZone), a.eventId, a.entityId, a.action, c.action, c.actor, c.scope, c.note ?? '', c.detail ?? ''];
  });
}

// ------------------------------------------------------------------------------------------------- файл

/**
 * Шаг 200 (наблюдение Мердана #06): имя файла — одно правило у всех выгрузок: «TMPrice_<пространство>_<отчёт>_<период>[_<фильтры>]».
 * Части — через «_», слова внутри части — через «-»; имя говорит, что за отчёт, за какой период и с какими фильтрами, не открывая файла.
 * Пространство в имени — чтобы файлы агентства из разных пространств не путались; у главного демо его нет (как в примерах Мердана) —
 * демо называет метка DEMO, её ставит исполнитель [Р-151, Р-145]. Расширение ставит исполнитель по виду содержимого
 */
export const FILE_BRAND = 'TMPrice';

/** Часть имени: латиница и цифры, слова — через дефис; ни точки (исполнитель принял бы её за расширение), ни «_» (разделитель частей) */
export function fileNamePart(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

/**
 * Пространство частью имени: пустое — у главного демо (его называет метка DEMO); имя, от которого после латиницы ничего не осталось
 * (кириллица, иероглифы), — «Workspace», как прежнее правило шага 104, а не пропуск: иначе файл агентства теряет, чьё он
 */
export function workspaceFilePart(name: string): string {
  return name.trim() === '' ? '' : fileNamePart(name) || 'Workspace';
}

/** Имя из частей: бренд первым, пустые части пропускаются */
export function brandedFileName(parts: readonly string[]): string {
  return [FILE_BRAND, ...parts.map(fileNamePart).filter((x) => x !== '')].join('_');
}

/**
 * Метка демо — одна [Р-151]: «TMPrice_DEMO_…»; слово «Demo» в начале имени пространства после метки не повторяется («Demo store — Amazon US»
 * → «TMPrice_DEMO_Store-Amazon-US_…»). Имя не по правилу бренда (старые виды файлов) — приставкой «DEMO_», как прежде
 */
export function demoFileName(name: string): string {
  const brand = `${FILE_BRAND}_`;
  if (!name.startsWith(brand)) return `DEMO_${name}`;
  const rest = name.slice(brand.length).replace(/^demo(?:-|_(?=.))/i, '');
  return `${brand}DEMO_${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

/** Отчёт в имени файла — по экрану */
export const EXPORT_REPORT_NAMES: Readonly<Record<ExportScreen, string>> = {
  'price-changes': 'PriceChanges', decisions: 'AllDecisions', 'stopped-by-people': 'StoppedByPeople', 'prevented-by-rules': 'PreventedByRules', offers: 'Offers',
  'offer-competitors': 'OfferCompetitors', inventory: 'Inventory', imports: 'ImportHistory', 'audit-log': 'AuditLog',
};

/** Момент UTC частями имени: «2026-12-08», «174000Z» — как в примере Мердана «Last24Hours_2026-12-08_174000Z» */
function utcStamp(instant: string): [string, string] {
  const iso = new Date(Math.floor(Date.parse(instant) / 1000) * 1000).toISOString();
  return [iso.slice(0, 10), `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`];
}

/**
 * Период частями имени: «Today_<дата>», «Last24Hours_<дата>_<время>Z» (конец окна, UTC), «Last7Days_<с>_to_<по>», «Last30Days_<с>_to_<по>»,
 * свой диапазон — «<с>_to_<по>» (один день — одна дата), «Since_<дата>_<время>Z» (с прошлого визита), вся лента — «AllKept_to_<дата>»;
 * состояние на момент выгрузки (Offers, Inventory) — «AsOf_<дата>_<время>Z». Дни — в поясе пространства (шаг 191, A5), моменты — UTC
 */
export function exportPeriodName(window: { period: Period | null; since: string | null; until: string | null } | null, now: string, timeZone: string | null): string[] {
  if (window === null) return ['AsOf', ...utcStamp(now)];
  const p = window.period;
  const days = exportPeriodPart(window.since, window.until, now, timeZone).split('_');
  const fromTo = days.length === 1 ? days : [days[0]!, 'to', days[1]!];
  if (p && 'preset' in p) {
    if (p.preset === 'today') return ['Today', dateInZone(now, timeZone)];
    if (p.preset === '24h') return ['Last24Hours', ...utcStamp(now)];
    return [p.preset === '7d' ? 'Last7Days' : 'Last30Days', ...fromTo];
  }
  if (p && 'since' in p) return ['Since', ...utcStamp(window.since ?? p.since)];
  if (days[0] === 'all') return ['AllKept', 'to', days[1]!];
  return fromTo;
}

/** Фильтры, которые в имени не нужны: порядок и колонки не меняют, какие строки в файле */
const NAMELESS_FILTERS = new Set(['sort', 'buy_box_columns']);
const pascal = (code: string) => code.toLowerCase().split(/[_\s]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');

/** Фильтры экрана частями имени: «NeedsAttention-NoUnitCost», «Storefront-amazon-com», «Search-mug» */
export function exportFilterParts(filters: Readonly<Record<string, string>>): string[] {
  return Object.entries(filters).filter(([k, v]) => v !== '' && !NAMELESS_FILTERS.has(k))
    .map(([k, v]) => `${pascal(k)}-${/^[A-Z][A-Z0-9_]*$/.test(v) ? pascal(v) : fileNamePart(v)}`);
}

/** Имя файла выгрузки экрана; расширение ставит исполнитель по виду содержимого [Р-145] */
export function exportFileName(workspace: string, screen: ExportScreen, period: readonly string[], filters: Readonly<Record<string, string>> = {}): string {
  return brandedFileName([workspaceFilePart(workspace), EXPORT_REPORT_NAMES[screen], ...period, ...exportFilterParts(filters)]);
}

/**
 * Шаг 200 (#06): заголовки колонок — технические в CSV (их читают программы, они стабильны), читаемые в XLSX (его читает человек):
 * «decision_id» → «Decision ID», «change_percent» → «Change %», «buy_box_share_7d» → «Buy Box share 7d»
 */
const HEADER_WORDS: Readonly<Record<string, string>> = { id: 'ID', sku: 'SKU', url: 'URL', gtin: 'GTIN', sha256: 'SHA-256', percent: '%', '7d': '7d' };
export function readableHeader(header: string): string {
  const words = header.replace(/buy_box/g, 'Buy Box').split('_').filter(Boolean).map((w) => HEADER_WORDS[w] ?? w);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Что сказано в файле о выгрузке — лист «About this export» книги XLSX; английский, как заголовки */
export interface ExportAbout {
  workspace: string;
  screen: ExportScreen;
  /** Период экрана словами файла; null — состояние на момент выгрузки (Offers, Inventory) */
  period: { since: string | null; until: string | null } | null;
  filters: Readonly<Record<string, string>>;
  exportedBy: string;
  exportedAt: string;
  rows: number;
  timeZone: string | null;
}

export const EXPORT_ABOUT_SHEET = 'About this export';

export function exportAboutLines(a: ExportAbout): string[] {
  const filters = Object.entries(a.filters).filter(([, v]) => v !== '');
  const zone = a.timeZone && a.timeZone !== 'UTC' ? a.timeZone : 'UTC';
  return [
    EXPORT_ABOUT_SHEET,
    `Workspace: ${a.workspace}`,
    `Screen: ${EXPORT_SCREEN_TITLES[a.screen]}`,
    `Period: ${a.period ? `${a.period.since ? isoInZone(a.period.since, a.timeZone) : 'since the start of what is kept'} – ${a.period.until ? isoInZone(a.period.until, a.timeZone) : isoInZone(a.exportedAt, a.timeZone)}` : 'current state at the time of export'}`,
    `Filters: ${filters.length === 0 ? 'none' : filters.map(([k, v]) => `${k} = ${v}`).join('; ')}`,
    `Exported by: ${a.exportedBy}`,
    `Exported at: ${isoInZone(a.exportedAt, a.timeZone)}`,
    `Rows: ${a.rows}`,
    `Column headers are always in English. Times are ISO 8601 in the workspace time zone (${zone}). Amounts are numbers with a decimal point and a separate currency column. Status codes are in English; reason texts are in the workspace language.`,
  ];
}
