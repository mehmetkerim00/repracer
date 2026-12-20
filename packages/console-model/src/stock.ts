import { can } from '@repracer/pricing-model';
import type { OrderReturnRow, StockChannelRow, StockDivergenceRow, StockPage, StockRow, StockSort, StockSourceRow } from '@repracer/stock-sync';
// Шаг 160: правило публикуемого количества — подпутём без модулей Node (страница консоли, правило импортов шага 76)
import { belowMinimumToList, publishedQuantity, stockNeedsAttention } from '@repracer/stock-sync/published';
import type { Messages } from './i18n/index.ts';
import { pageInfo, type ListQuery, type PageInfo } from './page.ts';
import { accountNameIfAmbiguous, gap, storefrontChip, storefrontName, type Gap, type StandWorld, type StorefrontChip } from './world.ts';

/**
 * Р-153 (шаг 35): экран остатков. По товару — физический остаток, резервации, доступно; по каждому каналу — что мы
 * посчитали к публикации, что отправили и что канал ПОДТВЕРДИЛ; расхождения «у нас / в канале» — отдельным списком.
 * Ловушки каналов называются ДО записи — по возможности канала, а не по факту.
 */

export interface StockChannelCell {
  writeScopeId: string;
  channel: string;
  label: string;
  /** Шаг 111 [Р-237]: витрины строки — чипами в таблице; `label` словами — в подсказке и файлах */
  chips: StorefrontChip[];
  /** Одно значение на все эти витрины (Kaufland: id_offer; Amazon: регион) */
  sharedText: string | null;
  syncEnabled: boolean;
  /** Шаг 223: `null` — источник о товаре ничего не прислал, в канал не отправляется ничего */
  published: number | null;
  sentText: string;
  confirmedText: string;
  /**
   * Шаг 96.1: в строке — только канал · витрина, пилюля и «N to publish»; что значит состояние и метка времени — ОДИН раз над таблицей
   * (`StockView.legend`, `asOfText`), прежнее полное предложение — подсказкой строки (`detailText`). «Канал показывает N» — только
   * когда подтверждённое канала отличается от посчитанного: это данные строки, а не служебный текст
   */
  toPublishText: string | null;
  differsText: string | null;
  detailText: string;
  /** Состояние — для общей строки-легенды над таблицей */
  state: 'off' | 'awaiting' | 'diverged' | 'shadow' | 'synced' | 'sending' | 'idle' | 'unknown';
  /** Последний момент, о котором говорит строка (отправка или подтверждение) — для «as of» над таблицей */
  at: string | null;
  divergedText: string | null;
  awaitingAck: boolean;
  tone: 'ok' | 'progress' | 'stop' | 'off' | 'warn' | 'shadow';
  /** Шаг 79: состояние словом для пилюли — «in sync», «held by shadow mode», «diverged»; подробности — строкой ниже */
  statusText: string;
}

export interface StockRowView {
  productId: string;
  /** Шаг 69 (K8, OQ-249): подпись строки — название товара, иначе SKU; SKU — рядом */
  label: string;
  sku: string;
  gtin: string | null;
  /** Шаг 223: `null` — источник остатков о товаре ничего не прислал */
  onHand: number | null;
  reserved: number;
  available: number | null;
  /**
   * Шаг 215 (D-09, решение владельца — вариант А): числа строки словами для таблицы. У пространства без источника остатков чисел нет —
   * «—», а не 0: «нет записи» и «посчитано ноль» не путаются. Шаг 223 (вариант Б): так же у товара, о котором источник ничего не прислал
   */
  counts: { onHand: string; reserved: string; available: string };
  channels: StockChannelCell[];
  /**
   * Шаг 52: количество, которым управляет канал (Amazon FBA), — только для чтения [Р-6]. Шаг 96.1: в строке — коротко («Amazon ·
   * amazon.com — 12, managed by Amazon»), «only shown, we never change it» и время — один раз над таблицей и подсказкой строки
   */
  channelManaged: Array<{ text: string; detail: string }>;
  /** Шаг 168 (решение владельца): строка «требует внимания» — правилом фильтра Inventory (`stockNeedsAttention`): подсвечена только по причине */
  attention: boolean;
}

export interface StockTrap {
  channel: string;
  channelAccountId: string;
  /**
   * Шаг 94: плашка канала — заголовок (канал и витрины словами), суть в одну-две строки, подробности (`text`) — по раскрытию. Шаг R7: у пространства
   * два аккаунта канала — заголовок называет аккаунт, тем же правилом, что строка состояния (`accountNameIfAmbiguous`)
   */
  title: string;
  summary: string;
  text: string;
  requiresAck: boolean;
  /** Шаг 96 (аудит А8): подпись галочки называет саму нагрузку канала («ONE stock number … North America»), а не «нагрузку» */
  acknowledgeLabel: string;
}

export interface StockView {
  worldId: string;
  demo: boolean;
  intro: string;
  summary: StockPage['summary'];
  summaryText: string;
  /** Шаг 96.1: что значат состояния каналов на этой странице — по строке на состояние, один раз над таблицей */
  legend: string[];
  /** Шаг 96.1: «Channel figures as of …» — самый поздний момент, о котором говорят строки страницы */
  asOfText: string | null;
  rows: StockRowView[];
  page: PageInfo;
  /** Шаг 69 (K8): поиск и фильтр, которыми построена страница; `matchedText` — только когда они заданы */
  filter: {
    search: string; withReservations: boolean; matchedText: string | null; noneText: string | null;
    /** Шаг 159 (#26): канал предложения, «требует внимания», порядок; варианты канала — каналы аккаунтов мира словами */
    channel: string | null; attention: boolean; sort: StockSort; channelOptions: Array<{ value: string; label: string }>;
    /** Шаг 166 (решение владельца по #26): «по публикуемому» — только внутри канала; без канала подпись зовёт выбрать канал, с ним — где товары без числа */
    sortHint: string | null;
  };
  /** Шаг R7: `figureText` — когда источник в последний раз назвал число, «5 min ago», или «No figures yet»; `figureAtText` — точное время */
  sources: Array<StockSourceRow & { modeText: string; productsText: string; figureText: string; figureAtText: string | null }>;
  /** Шаг 215 (D-09): у пространства нет источника остатков — чисел в таблице нет («—»), экран говорит это пустым состоянием `emptyText` */
  noSource: boolean;
  emptyText: string | null;
  /** Шаг R7 (решение владельца): источника нет — вместо чисел превью синхронизации и сравнения с каналом одна строка; с источником — null */
  noDataText: string | null;
  /** Ловушки каналов аккаунтов мира — до включения синхронизации */
  traps: StockTrap[];
  canManage: boolean;
  /** Что экран показать не может — честно, как у остальных экранов */
  cannot: string;
  gaps: Gap[];
}

export interface StockDivergencesView {
  worldId: string;
  items: Array<StockDivergenceRow & { text: string; storefrontsText: string }>;
  none: string;
  cannot: string;
}

/** Ловушка канала по его возможности; текст — словарь, код — канал [Р-153] */
export function stockTraps(world: StandWorld, m: Messages): StockTrap[] {
  const t = m.ui.stock.traps;
  const name = (channel: string) => (m.values as Record<string, string | undefined>)[channel] ?? channel;
  return world.accounts.map((a) => ({
    channel: a.channel, channelAccountId: a.channelAccountId,
    title: [name(a.channel), storefronts(a.channel, a.marketplaces, m), accountNameIfAmbiguous(world, a.channelAccountId)].filter(Boolean).join(' · '),
    summary: a.channel === 'AMAZON' ? (a.marketplaces.includes('ATVPDKIKX0DER') ? t.summary.AMAZON_NA : t.summary.AMAZON) : a.channel === 'KAUFLAND' ? t.summary.KAUFLAND
      : a.channel === 'WALMART' ? t.summary.WALMART : t.summary.generic,
    // Шаг 64: у amazon.com — регион Северная Америка, а не ЕС: продавцу из США нельзя называть amazon.fr, .it, .es
    text: a.channel === 'AMAZON' ? (a.marketplaces.includes('ATVPDKIKX0DER') ? t.AMAZON_NA : t.AMAZON) : a.channel === 'KAUFLAND' ? t.KAUFLAND
      : a.channel === 'WALMART' ? t.WALMART : t.generic((m.values as Record<string, string | undefined>)[a.channel] ?? a.channel),
    requiresAck: a.channel === 'AMAZON',
    acknowledgeLabel: (a.channel === 'AMAZON' ? m.ui.stock.enable.acknowledgeOf[a.marketplaces.includes('ATVPDKIKX0DER') ? 'AMAZON_NA' : 'AMAZON'] : undefined) ?? m.ui.stock.enable.acknowledge,
  }));
}

const storefronts = (channel: string, marketplaces: readonly string[], m: Messages): string =>
  marketplaces.map((mp) => storefrontName(channel, mp, m)).join(', ');

/**
 * Шаг 138 (INV-01): к публикации — с расчётом: доступное минус буфер в силе, потолок и порог выставления. Источник каждой удержанной
 * штуки — на строке; правило то же, что `publishedQuantity` (stock-sync) и SQL хранилища
 */
function toPublishWithCalc(c: StockChannelRow, available: number | null, m: Messages): string {
  const s = m.ui.stock.channel;
  const a = c.allocation;
  if (c.published === null) return s.noFigure;
  if (!a || available === null) return s.toPublish(c.published);
  const afterBuffer = Math.max(0, available - a.bufferUnits);
  const capped = a.maxQuantity !== null && afterBuffer > a.maxQuantity;
  const belowMin = !capped && afterBuffer < a.minQuantityToList;
  return s.toPublishCalc({ published: c.published, available, buffer: a.bufferUnits, afterBuffer, cap: capped ? a.maxQuantity : null, min: belowMin ? a.minQuantityToList : null });
}

/**
 * Шаг 160 (#26): превью синхронизации до включения — что получит канал при введённых буфере, потолке и пороге: по первым товарам страницы
 * той же фразой расчёта, что строка (шаг 138), и итог по странице. Правило — `publishedQuantity`; неверный ввод (не целое, отрицательное) —
 * превью нет. Пустой потолок — без потолка. Шаг 223: товар, о котором источник остатков молчит (`available: null`), в канал не отправляется —
 * строка так и говорит, в сумму он не входит, итог называет, сколько таких
 */
export function syncPreview(rows: ReadonlyArray<{ label: string; available: number | null }>, input: { buffer: string; maxQuantity: string; minToList: string }, m: Messages,
  shown = 5): { lines: string[]; summary: string } | null {
  const whole = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : null);
  const bufferUnits = whole(input.buffer);
  const minQuantityToList = whole(input.minToList);
  const maxQuantity = input.maxQuantity.trim() === '' ? null : whole(input.maxQuantity);
  if (bufferUnits === null || minQuantityToList === null || (input.maxQuantity.trim() !== '' && maxQuantity === null)) return null;
  const a = { bufferUnits, maxQuantity, minQuantityToList };
  const s = m.ui.stock.channel;
  const calc = rows.map((r) => {
    const available = r.available;
    if (available === null) return { published: 0, text: `${r.label}: ${s.noFigure}` };
    const published = publishedQuantity(available, a);
    const afterBuffer = Math.max(0, available - bufferUnits);
    const capped = maxQuantity !== null && afterBuffer > maxQuantity;
    const belowMin = !capped && afterBuffer < minQuantityToList;
    return { published, text: `${r.label}: ${s.toPublishCalc({ published, available, buffer: bufferUnits, afterBuffer, cap: capped ? maxQuantity : null, min: belowMin ? minQuantityToList : null })}` };
  });
  const known = rows.flatMap((r) => (r.available === null ? [] : [r.available]));
  const t = m.ui.stock.enable;
  return {
    lines: calc.slice(0, shown).map((x) => x.text),
    summary: [t.previewSummary(known.length, calc.reduce((n, x) => n + x.published, 0), known.filter((n) => belowMinimumToList(n, a)).length),
      ...(known.length < rows.length ? [t.previewWithoutFigure(rows.length - known.length)] : [])].join(' '),
  };
}

export function channelCell(c: StockChannelRow, m: Messages, world: Pick<StandWorld, 'accounts'> | null = null, available: number | null = null): StockChannelCell {
  const s = m.ui.stock.channel;
  const channelName = (m.values as Record<string, string | undefined>)[c.channel] ?? c.channel;
  const awaitingAck = c.sideEffects.requiresAck && !c.sideEffects.acknowledged;
  const status = (v: string) => (m.ui.writeStatus as Record<string, string | undefined>)[v] ?? v;
  const sentText = !c.sent ? s.notSent : c.sent.status === 'SHADOW_HELD' ? s.heldInShadow(c.sent.quantity, m.when(c.sent.at)) : s.sent(c.sent.quantity, status(c.sent.status), m.when(c.sent.at));
  const confirmedText = c.confirmed ? `${s.confirmed(c.confirmed.quantity, m.when(c.confirmed.at))}${c.confirmed.ownRecordOnly ? ` — ${m.ui.ownRecordConfirmation}` : ''}` : s.notConfirmed;
  const sharedText = c.marketplaces.length > 1 ? s.shared(storefronts(c.channel, c.marketplaces, m)) : null;
  // Шаг 223: синхронизация включена, но источник о товаре молчит и в канал ещё ничего не уходило — «нет числа», а не «ещё не отправлено»
  const noFigure = c.syncEnabled && c.published === null && c.sent === null && c.divergence === null;
  const state: StockChannelCell['state'] = noFigure ? 'unknown' : !c.syncEnabled ? (awaitingAck ? 'awaiting' : 'off') : c.divergence ? 'diverged' : c.sent?.status === 'SHADOW_HELD' ? 'shadow'
    : c.sent && c.confirmed && c.sent.quantity === c.confirmed.quantity ? 'synced' : c.sent ? 'sending' : 'idle';
  const times = [c.sent?.at, c.confirmed?.at].filter((t): t is NonNullable<typeof t> => !!t).map(String).sort();
  return {
    // Шаг 69 (K10, K9): витрины — словами, как в подписи предложения, а не кодами (ATVPDKIKX0DER, EBAY_US)
    writeScopeId: c.writeScopeId, channel: c.channel, label: `${channelName} · ${storefronts(c.channel, c.marketplaces, m)}`,
    chips: c.marketplaces.map((mp) => storefrontChip(world, c.channel, mp, m)),
    sharedText,
    syncEnabled: c.syncEnabled, published: c.published,
    // Шаг 64: удержанное тенью не «отправлено» — в канал ничего не ушло [Р-169]
    sentText,
    // Р-190 (находка 9 ревью шага 49): подтверждение только нашей записью у канала названо словами
    confirmedText,
    // Шаг 223: числа нет — пилюля «no stock figure» и строка-легенда говорят это один раз, а не каждая строка [Р-146, шаг 96.1]
    toPublishText: c.syncEnabled && c.published !== null ? toPublishWithCalc(c, available, m) : null,
    differsText: c.syncEnabled && c.published !== null && c.confirmed && c.confirmed.quantity !== c.published ? s.channelShows(c.confirmed.quantity) : null,
    detailText: [sharedText, noFigure ? s.noFigure : c.syncEnabled ? `${c.published === null ? s.noFigure : c.allocation && available !== null ? toPublishWithCalc(c, available, m) : s.published(c.published)}; ${sentText}; ${confirmedText}` : awaitingAck ? s.awaitingAck : s.off].filter(Boolean).join('; '),
    state, at: times.at(-1) ?? null,
    divergedText: c.divergence ? s.diverged(status(c.divergence.status), m.when(c.divergence.since)) : null,
    awaitingAck,
    // Шаг R1a (спека 1.2): удержанное тенью — тоном тени, как тень на всех экранах; янтарный — ждёт подтверждения владельца
    tone: !c.syncEnabled ? (awaitingAck ? 'warn' : 'off') : c.divergence ? 'stop' : c.sent?.status === 'SHADOW_HELD' ? 'shadow'
      : c.sent && c.confirmed && c.sent.quantity === c.confirmed.quantity ? 'ok' : c.sent ? 'progress' : 'off',
    statusText: noFigure ? s.states.unknown : !c.syncEnabled ? (awaitingAck ? s.states.awaiting : s.states.off) : c.divergence ? s.states.diverged : c.sent?.status === 'SHADOW_HELD' ? s.states.shadow
      : c.sent && c.confirmed && c.sent.quantity === c.confirmed.quantity ? s.states.synced : c.sent ? s.states.sending : s.states.idle,
  };
}

/** Шаг 215 (D-09): числа нет — источника остатков у пространства нет; шаг 223 — или источник ничего не прислал о товаре */
const NO_FIGURE = '—';

export function stockView(world: StandWorld, page: StockPage, query: ListQuery, sources: readonly StockSourceRow[], m: Messages,
  filter: { search?: string | null; withReservations?: boolean; channel?: string | null; attention?: boolean; sort?: StockSort } = {}): StockView {
  const t = m.ui.stock;
  const search = filter.search?.trim() ?? '';
  const filtered = search !== '' || filter.withReservations === true || (filter.channel ?? null) !== null || filter.attention === true;
  const channelName = (channel: string) => (m.values as Record<string, string | undefined>)[channel] ?? channel;
  const noSource = sources.length === 0;
  const figure = (r: StockRow, n: number | null) => (noSource || r.onHand === null || n === null ? NO_FIGURE : String(n));
  const rows = page.items.map((r: StockRow): StockRowView => ({ productId: r.productId, label: r.title ?? r.sku, sku: r.sku, gtin: r.gtin, onHand: r.onHand, reserved: r.reserved, available: r.available,
    counts: { onHand: figure(r, r.onHand), reserved: figure(r, r.reserved), available: figure(r, r.available) },
    attention: stockNeedsAttention(r), channels: r.channels.map((c) => channelCell(c, m, world, r.available)),
    channelManaged: (r.channelManaged ?? []).map((c) => ({
      text: t.channel.managedShort(channelName(c.channel), storefrontName(c.channel, c.marketplace, m), c.quantity),
      detail: t.channel.managedByChannel(channelName(c.channel), storefrontName(c.channel, c.marketplace, m), c.quantity, m.when(c.observedAt)),
    })) }));
  return {
    worldId: world.id, demo: world.demo === true, intro: t.intro, summary: page.summary, summaryText: t.summary(page.summary),
    ...stockLegend(page, rows, m),
    filter: {
      search, withReservations: filter.withReservations === true,
      channel: filter.channel ?? null, attention: filter.attention === true, sort: filter.sort ?? 'AVAILABLE',
      sortHint: !filter.channel ? t.filter.sortHint.noChannel : filter.sort === 'TO_PUBLISH' ? t.filter.sortHint.withChannel : null,
      channelOptions: [...new Set(world.accounts.map((a) => a.channel))].sort().map((c) => ({ value: c, label: channelName(c) })),
      matchedText: filtered ? t.filter.matched(page.total, page.summary.products) : null,
      noneText: filtered && page.total === 0 ? t.filter.none : null,
    },
    rows,
    page: pageInfo(query, page.total, m),
    sources: sources.map((s) => ({
      ...s, modeText: t.sources.modes[s.mode], productsText: t.sources.products(s.products),
      figureText: s.lastFigureAt === null ? t.sources.noFigures
        // Часы системы продавца могут спешить: число «из будущего» — «just now»
        : t.sources.lastFigure(m.ui.products.buybox.age(Math.max(0, Math.floor((Date.parse(world.now) - Date.parse(s.lastFigureAt)) / 60_000)))),
      figureAtText: s.lastFigureAt === null ? null : m.when(s.lastFigureAt),
    })),
    noSource, emptyText: noSource ? m.ui.onboarding.empty.stock : null, noDataText: noSource ? t.noData : null,
    traps: stockTraps(world, m),
    canManage: can(world.viewer.role, 'MANAGE_CATALOG'),
    cannot: t.divergences.cannot,
    gaps: [gap(m, 'STOCK_CHANNEL_NOT_READ')],
  };
}

/**
 * Шаг 96.1: что значат состояния каналов страницы и на какой момент — один раз над таблицей. Прежде каждая строка повторяла одно и то же
 * служебное предложение («to publish: N; held by shadow mode: N would be sent (…) — nothing was sent; channel has not confirmed yet»);
 * теперь строка говорит только своё, а класс держит правило браузерного смоука «служебное предложение не повторяется в строках»
 */
function stockLegend(page: StockPage, rows: readonly StockRowView[], m: Messages): { legend: string[]; asOfText: string | null } {
  const l = m.ui.stock.channel.legend;
  const cells = rows.flatMap((r) => r.channels);
  const order: Array<StockChannelCell['state']> = ['shadow', 'synced', 'sending', 'idle', 'diverged', 'awaiting', 'unknown', 'off'];
  const present = new Set(cells.map((c) => c.state));
  const legend = order.filter((st) => present.has(st)).map((st) => l[st]);
  const managedAt = page.items.flatMap((r) => (r.channelManaged ?? []).map((c) => String(c.observedAt)));
  if (managedAt.length > 0) legend.push(l.managed);
  const latest = [...cells.map((c) => c.at).filter((t): t is string => t !== null), ...managedAt].sort().at(-1);
  return { legend, asOfText: latest ? m.ui.stock.channel.asOf(m.when(latest)) : null };
}

export function stockDivergencesView(world: StandWorld, rows: readonly StockDivergenceRow[], m: Messages): StockDivergencesView {
  const t = m.ui.stock.divergences;
  const status = (v: string) => (m.ui.writeStatus as Record<string, string | undefined>)[v] ?? v;
  return {
    worldId: world.id,
    items: rows.map((r) => ({ ...r, storefrontsText: storefronts(r.channel, r.marketplaces, m), text: t.row(r.sent, r.confirmed === null ? '—' : String(r.confirmed), status(r.status), m.when(r.since)) })),
    none: t.none, cannot: t.cannot,
  };
}

/**
 * Шаг 59 [Р-199]: возвраты. Возврат по отгруженной резервации сам в пул не попадает: товар мог вернуться повреждённым,
 * и на полку его ставит человек. У внутреннего пула строка ждёт решения («принять на склад» / «не принимать»); у источника
 * Inbound API — только сведения: остаток ведёт система продавца [Р-6], и возврат придёт от неё новым значением.
 */
export interface StockReturnItem {
  orderReturnId: string;
  productId: string;
  sku: string;
  channel: string;
  channelOrderLineRef: string;
  quantity: number;
  status: OrderReturnRow['status'];
  statusText: string;
  /** Строка ждёт решения человека — у неё две кнопки */
  pending: boolean;
  /** Только сведения: остаток ведёт источник продавца */
  infoOnly: boolean;
  /** Пояснение строки: что ждёт, кто решил и что это значит для остатка */
  text: string;
  note: string | null;
}

export interface StockReturnsView {
  worldId: string;
  intro: string;
  items: StockReturnItem[];
  pendingCount: number;
  pendingText: string;
  none: string;
  canDecide: boolean;
}

export function stockReturnsView(world: StandWorld, rows: readonly OrderReturnRow[], m: Messages): StockReturnsView {
  const t = m.ui.stock.returns;
  const channelName = (c: string) => (m.values as Record<string, string | undefined>)[c] ?? c;
  const items = rows.map((r): StockReturnItem => ({
    orderReturnId: r.orderReturnId, productId: r.productId, sku: r.sku, channel: channelName(r.channel), channelOrderLineRef: r.channelOrderLineRef, quantity: r.quantity,
    status: r.status, statusText: t.status[r.status], pending: r.status === 'PENDING', infoOnly: r.status === 'INFO_ONLY',
    text: r.status === 'PENDING' ? t.awaiting(r.quantity, m.when(r.reportedAt))
      : r.status === 'INFO_ONLY' ? t.infoOnly(r.quantity, m.when(r.reportedAt))
      : r.status === 'ACCEPTED' ? t.accepted(r.quantity, m.when(r.decidedAt))
      : t.dismissed(r.quantity, m.when(r.decidedAt)),
    note: r.note,
  }));
  const pendingCount = items.filter((x) => x.pending).length;
  return {
    worldId: world.id, intro: t.intro, items, pendingCount, pendingText: t.pendingCount(pendingCount), none: t.none,
    canDecide: can(world.viewer.role, 'MANAGE_CATALOG'),
  };
}
