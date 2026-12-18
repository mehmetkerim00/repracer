import { can, COMPETITOR_DERIVED_RULES, marginBpAtPrice, type BoundResolution, type StrategyDefinition } from '@repracer/pricing-model';
import { costInScopeCurrency, effectiveFloor } from './bounds.ts';
import { channelBoundsPill, channelBoundsUnread } from './channel-bounds.ts';
import type { Messages } from './i18n/index.ts';
import { listQuery, pageInfo, pageOf, type ListQuery, type PageInfo } from './page.ts';
import { gap, unitOf, type ConsoleScope, type ConsoleWrite, type Gap, type StandWorld, type StatusCell, type UnitRef } from './world.ts';
import type { AttentionFilter, AttentionReason, ConsoleCatalogPage, OfferMoneyFilter, OfferPricingFilterValue, OfferSetupFilter, ScopeDecisionStats } from '@repracer/pricing-pipeline';
// Шаг 168: одно правило «требует внимания» со строкой состояния (status-line берёт channelNotes отсюда — вызов во время работы, не при загрузке)
import { attentionReasonOfNote, attentionReasons } from './status-line.ts';
import { storefrontChoices, type BuyboxCells, type OfferHolderFilterValue, type OfferSort } from './offer-buybox.ts';

/** Экран A: товары с явными статусами; действующий пол — главный, min_price — его составляющая (шаг 12, F) */

export interface StrategyLabel {
  label: string;
  detail: string;
  /** Цена из данных конкурентов: её останавливает системная остановка канала [Р-51] */
  competitorDerived: boolean;
}

export interface FloorCell {
  amount: string;
  minor: number | null;
  /** Шаг 148 (#27, UX-04): пола нет — «Not set» словами; экран не ставит пустому значению моноширинный шрифт сумм */
  missing: boolean;
  /** Из чего складывается: min_price и цена минимальной маржи */
  parts: string;
  /** Шаг 213 (D-06, #19): короткая строка источника — на виду в строке Offers; полный текст (`parts`) — в раскрытии, когда он длиннее */
  short: string;
}

/** Шаг 162 (#27): пункт Health — тон, слова, пояснение и «что делать» (у заметок канала, шаг 96) */
export interface HealthItem {
  tone: StatusCell['tone']; text: string; detail?: string; short?: string;
  /** Шаг 188 (§2): у «что делать» бывает ссылка туда, где это задают, — у «нет себестоимости» страница предложения с вводом (шаг 187) */
  whatToDo?: { label: string; text: string; link?: { label: string; writeScopeId: string } };
  /** Шаг 174: пункт называет причину «требует внимания» строки — у жёлтой строки Health не пуст */
  reason?: AttentionReason;
}

/** Шаг 148 (#27, UX-05): чего не хватает для включения автоцены — окно отказа называет каждое со ссылкой */
export type MissingSetup = 'UNIT_COST' | 'MIN_PRICE' | 'MAX_PRICE';

export interface ProductRow {
  unit: UnitRef;
  currentPrice: string;
  /** Шаг 148 (#27, UX-04): цены ещё нет — «No price yet» словами, без шрифта сумм */
  currentPriceMissing: boolean;
  maxPriceMissing: boolean;
  missing: MissingSetup[];
  /** Шаг 148 (шаг 142): распродажа без действующей оценки комиссии — пометка «подписанный убыток может быть устаревшим» */
  feeExpired: string | null;
  floor: FloorCell;
  minPrice: string;
  /** Шаг 152: минимальной цены нет — слово, а не сумма */
  minPriceMissing: boolean;
  maxPrice: string;
  strategy: StrategyLabel;
  enabled: StatusCell;
  applying: StatusCell;
  lastChange: StatusCell;
  nextCheck: StatusCell;
  latestDecisionId: string | null;
  /** Решений в горячем буфере; null — статистика не запрашивалась (экран, которому она не нужна) */
  decisions: number | null;
  /** Можно ли включить репрайсинг (режим OFF и роль с правом включения) */
  canEnable: boolean;
  /** Шаг 118: можно ли выключить автоцену — движок включён и роль с тем же правом (владелец и менеджер) */
  canDisable: boolean;
  /**
   * Шаг 196.1 (D-04): снять блок предложения — человек с правом включения (владелец, менеджер), только у блока, причину которого продавец
   * устраняет сам в канале (список — в базе, признак `resumable` — её ответ); второй фактор проверяют сервер и база [Р-257]
   */
  canResume: boolean;
  /** Шаг 23: что канал делает с оффером сам — правило автоматического ценообразования [Р-120], выбытие из Featured Offer (PRICING_HEALTH) */
  channelNotes: ChannelNote[];
  /** Шаг 102 [Р-227]: пилюля «Clearance» — у предложения включён режим распродажи (пол ниже безубыточности намеренно) */
  clearance: string | null;
  /** Шаг 102 [Р-227]: пол выше потолка — пилюля и «цены заморожены: поднимите потолок или включите распродажу» */
  frozen: string | null;
  /** Шаг 107 [Р-233]: конфликт с рамками цены канала — «Below the channel minimum» / «Above the channel maximum»; null — конфликта нет */
  channelBounds: string | null;
  /** Шаг 162 (#27): маржа при текущей цене — функцией Gate; без цены — прочерк, без себестоимости — словами (обычным шрифтом) */
  margin: { text: string; missing: boolean; bp: number | null };
  /**
   * Шаг 162 (#27): Health — ошибки и блокировки строки одной колонкой: заметки канала (Automate Pricing, рамки канала, «не продаётся», Walmart,
   * PRICING_HEALTH — прежняя колонка «Issues from the channel» с их «что делать») и пометки строки (пол выше потолка, конфликт рамок, истёкшая
   * комиссия, распродажа). Важнейшая (stop) первой, остальные — «+N» с тем же содержимым; сказать нечего — null
   */
  health: (HealthItem & { more: HealthItem[] }) | null;
  /**
   * Шаг 168 (решение владельца): причины «требует внимания» — те, что считает строка состояния (`attentionReasons`); есть хоть одна — строка
   * Offers подсвечена. Пометки Health без такой причины (распродажа, истёкшая комиссия) строку не подсвечивают
   */
  attention: AttentionReason[];
  /** Шаг 103 [Р-228]: правило умолчания аккаунта не назначило стратегию новому предложению — причина словами, иначе null */
  notAssigned: string | null;
  /** Шаг 105 [Р-230]: колонки Buy Box — только когда зритель их включил (их считают по снимку и отрезкам; выключенные — не нужны) */
  buybox?: BuyboxCells | null;
}

/** Шаг 105 [Р-230]: фильтр строки Offers — витрина, держатель Buy Box, поиск; без фильтра — весь каталог */
export interface OfferFilter {
  storefront: string | null;
  /** Шаг 118: автоцена включена или выключена; null — все */
  pricing: OfferPricingFilterValue | null;
  /** Шаг 146 (#34): «требует внимания» — любая причина или одна; null — все */
  attention: AttentionFilter | null;
  /** Шаг 170 (#35): чего не хватает для включения — стратегии или границ; null — все. Необязательное: прежние вызовы его не передают */
  setup?: OfferSetupFilter | null;
  /** Шаг 171 (#34): финансовые исключения; null — все */
  money?: OfferMoneyFilter | null;
  holder: OfferHolderFilterValue | null;
  q: string;
}

/** AUTOMATED_PRICING и CHANNEL_BOUNDS — стратегию не назначит база (0082, Р-120); PRICING_HEALTH — только предупреждение */
export type ChannelNote = StatusCell & {
  code: 'AUTOMATED_PRICING' | 'CHANNEL_BOUNDS' | 'CHANNEL_BOUNDS_LIVE' | 'PRICING_HEALTH' | 'WALMART_UNPUBLISHED' | 'LISTING_NOT_BUYABLE';
  /** Шаг 96 (аудит А6): короткое «что делать» у пилюли — раскрывается по ссылке */
  whatToDo?: { label: string; text: string };
};

export interface ProductListView {
  worldId: string;
  now: string;
  totals: { total: number; enabled: number; applying: number; stopped: number; off: number };
  /**
   * Шаг 191 (E1): счётчики над таблицей — по текущему фильтру (те же числа, что строки таблицы); при фильтре `workspaceTotal` — итог всего
   * пространства рядом. Без фильтра — итоги каталога, `workspaceTotal` — null
   */
  counts: { total: number; enabled: number; applying: number; stopped: number; off: number; filtered: boolean; workspaceTotal: number | null };
  rows: ProductRow[];
  /** Р-136: страница показанных строк — каталог целевого клиента целиком в ответ не помещается */
  page: PageInfo;
  gaps: Gap[];
  /** Шаг 105 [Р-230]: фильтр строки и выбор витрин; сортировка по колонке Buy Box; сколько предложений прошли фильтр (без фильтра — null) */
  filters: OfferFilter & { storefronts: Array<{ value: string; label: string }> };
  sort: OfferSort | null;
  matched: number | null;
  buyboxShown: boolean;
}

export function strategyLabel(def: StrategyDefinition | null, currency: string, m: Messages): StrategyLabel {
  const s = m.ui.strategy;
  if (!def) return { label: s.none, detail: s.noneDetail, competitorDerived: false };
  const p = def.params;
  const money = (v: number) => m.money(v, currency);
  const tail = `${def.deadbandMinor > 0 ? `; ${s.deadband(money(def.deadbandMinor))}` : ''} (${s.version(def.version)})`;
  const atBound = (v: 'CAP' | 'HOLD') => (v === 'CAP' ? s.capAtBound : s.holdAtBound);
  // Р-91: подрез хранится 18 месяцев после замены версии стратегии; без него — «не хранится», а не «сравняться»
  const undercut = (u: number | undefined) => (u === undefined ? s.undercutNotKept : u > 0 ? s.undercut(money(u)) : s.match);
  const competitorDerived = COMPETITOR_DERIVED_RULES.has(p.type);
  /** Шаг 101 [Р-226]: ориентир и фильтр — в описании, только если они не по умолчанию типа (у прежних версий описание прежнее) */
  const choices = (anchor: string | undefined, fallback: string | null, competeWith: string | undefined): string => {
    const t = m.ui.strategies;
    const parts = [
      ...(anchor && fallback && anchor !== fallback ? [s.anchor(t.anchorsInline[anchor as keyof typeof t.anchorsInline] ?? anchor)] : []),
      ...(competeWith && competeWith !== 'ALL' ? [s.competeWith(t.competeWithInline[competeWith as keyof typeof t.competeWithInline] ?? competeWith)] : []),
    ];
    return parts.map((x) => `; ${x}`).join('');
  };
  switch (p.type) {
    case 'FIXED':
      return { label: s.fixed, detail: `${money(p.priceMinor)}${tail}`, competitorDerived };
    case 'TARGET_MARGIN':
      return { label: s.targetMargin, detail: `${s.marginOfNet(m.percentBp(p.targetMarginBp))}${tail}`, competitorDerived };
    case 'MATCH_BUYBOX':
      return {
        label: s.buybox,
        detail: `${undercut((p as { undercutMinor?: number }).undercutMinor)}${p.holdWhenWinning ? `; ${s.holdWhenWinning}` : ''}${choices(undefined, null, p.competeWith)}; ${atBound(p.atBound)}${tail}`,
        competitorDerived,
      };
    case 'BEAT_LOWEST':
      return {
        label: s.lowest,
        detail: `${undercut((p as { undercutMinor?: number }).undercutMinor)}, ${p.scope === 'MARKET' ? s.marketScope : s.visibleScope}${p.compareLanded ? `, ${s.landed}` : ''}${choices(p.anchor, 'LOWEST', p.competeWith)}; ${atBound(p.atBound)}${tail}`,
        competitorDerived,
      };
    // Шаг 97 [Р-219]: подрез и гандикап хранятся 18 месяцев после замены версии [Р-91]
    case 'WIN_BUYBOX': {
      const handicap = (p as { fulfillmentHandicapMinor?: number }).fulfillmentHandicapMinor;
      return {
        label: s.winBuybox,
        detail: `${undercut((p as { undercutMinor?: number }).undercutMinor)} ${s.winLanded}${handicap ? `, ${s.handicap(money(handicap))}` : ''}; `
          + `${p.creepUp ? s.creep(m.percentBp(p.creepStepBp)) : s.noCreep}${choices(p.anchor, 'BUYBOX', p.competeWith)}; ${atBound(p.atBound)}${tail}`,
        competitorDerived,
      };
    }
  }
}

/**
 * Шаг 103 [Р-228]: честная пометка «not assigned: …» — у предложения нет стратегии, и последнее слово о нём — правило умолчания аккаунта,
 * которое его не назначило (ценообразование канала, листинг без записи, стратегия недоступна на канале)
 */
export function notAssignedText(scope: { strategy: StrategyDefinition | null; assignment?: { outcome: string; reason: string | null } | null }, m: Messages): string | null {
  const a = scope.assignment;
  if (scope.strategy || !a || a.outcome !== 'NOT_ASSIGNED' || !a.reason) return null;
  const reasons = m.ui.connections.defaultStrategy.reasons as Record<string, string | undefined>;
  return m.ui.products.notAssigned(reasons[a.reason] ?? a.reason);
}

/**
 * Шаг 152 (#27, UX-04; скрин владельца): незаданная граница — «Not set» словами, а не «not set: not set»; граница в другой валюте или
 * базе — по-прежнему с причиной: она задана, но непригодна
 */
export function boundText(b: BoundResolution, currency: string, m: Messages): string {
  if (b.status === 'RESOLVED') return m.money(b.amountMinor, currency);
  return b.cause === 'MISSING' ? m.ui.products.notSet : m.ui.common.boundUnresolved(m.values[b.cause]);
}

const ACTIVE_WRITE = new Set(['PENDING', 'DISPATCHED', 'FAILED', 'ACCEPTED', 'BLOCKED']);

/**
 * Шаг 148 (#27, UX-03): `shadow` — аккаунт предложения в тени; «On» без оговорки — только в бою. Итоги каталога зовут без него: включённое
 * в тени — включённое
 */
/** Шаг 118: кто выключил автоцену предложения — имя, адрес или роль; одно правило у статуса и Health (шаг R5.2) */
function turnedOffBy(scope: ConsoleScope, m: Messages, world?: StandWorld): string | null {
  const sw = scope.pricingSwitch;
  if (scope.pricingMode !== 'OFF' || sw?.action !== 'OFF') return null;
  const role = world?.state.members.find((x) => x.membershipId === sw.membershipId)?.role;
  return sw.byName ?? (sw.byEmail ? world?.people?.[sw.byEmail] ?? sw.byEmail : role ? m.values[role as keyof typeof m.values] ?? role : m.ui.common.noValue);
}

export function enabledCell(scope: ConsoleScope, m: Messages, world?: StandWorld, shadow = false): StatusCell {
  const e = m.ui.enabled;
  if (scope.pricingMode === 'OFF') {
    // Шаг 118: выключил человек — кто и когда видно под пилюлей, записка — в подсказке
    const sw = scope.pricingSwitch;
    const who = turnedOffBy(scope, m, world);
    if (sw?.action === 'OFF' && who !== null) {
      const short = e.offBy(who, m.when(sw.at));
      return { tone: 'off', label: e.off, short, detail: sw.note ? e.offByNote(who, m.when(sw.at), sw.note) : short };
    }
    return { tone: 'off', label: e.off, detail: e.offDetail };
  }
  if (scope.pricingMode === 'KAUFLAND_SMART_PRICING') return { tone: 'off', label: e.smart, detail: e.smartDetail };
  // Р-69: остановка человеком — все цены, включая фиксированные и маржинальные
  if (scope.priceStop) {
    // Шаг 148 (#27, UX-03): в ячейке — кто и когда; полная фраза — подсказкой
    const role = world?.state.members.find((x) => x.membershipId === scope.priceStop!.stoppedByMembershipId)?.role;
    const who = role ? m.values[role as keyof typeof m.values] ?? role : m.ui.common.noValue;
    return { tone: 'stop', label: e.stopped, detail: e.stoppedDetail(m.values[scope.priceStop.scope], m.when(scope.priceStop.stoppedAt)), short: e.stoppedBy(who, m.when(scope.priceStop.stoppedAt)) };
  }
  // Р-118: недоверие каналу — все цены, включая фиксированные и маржинальные, до снятия человеком
  if (scope.channelDistrust) return { tone: 'stop', label: e.distrusted, detail: e.distrustedDetail(m.when(scope.channelDistrust.detectedAt)) };
  // Шаг 196.1 (D-04): блок Automate Pricing — одной фразой, что случилось и что сделать
  if (world && automatePricingBlocked(world, scope)) {
    const t = m.ui.channelNotes.automatedPricingBlocked;
    return { tone: 'stop', label: e.inactive(m.values[scope.status]), detail: t, short: t };
  }
  if (scope.status !== 'ACTIVE') return { tone: 'stop', label: e.inactive(m.values[scope.status]), detail: e.inactiveDetail };
  if (scope.channelHalt && scope.strategy && COMPETITOR_DERIVED_RULES.has(scope.strategy.params.type)) {
    return { tone: 'stop', label: e.halted, detail: e.haltedDetail(m.when(scope.channelHalt.haltedAt)) };
  }
  if (shadow) return { tone: 'shadow', label: e.onShadow, detail: e.onShadowDetail, short: e.onShadowShort };
  if (scope.channelHalt) return { tone: 'ok', label: e.on, detail: e.haltedButWorks };
  return { tone: 'ok', label: e.on, detail: e.onDetail };
}

export function applyingCell(scope: ConsoleScope, writes: readonly ConsoleWrite[], m: Messages): StatusCell {
  const a = m.ui.applying;
  const w = writes.filter((x) => x.writeScopeId === scope.writeScopeId && ACTIVE_WRITE.has(x.status)).sort((x, y) => y.version - x.version)[0];
  const money = (v: number) => m.money(v, scope.currency);
  const error = (code: string | null) => (code ? (m.values as Record<string, string | undefined>)[code] ?? code : a.noErrorCode);
  if (!w) return { tone: 'ok', label: a.idle, detail: a.idleDetail };
  switch (w.status) {
    case 'PENDING': return { tone: 'progress', label: a.queued(money(w.amountMinor)), detail: a.queuedDetail(m.when(w.createdAt)) };
    case 'DISPATCHED': return { tone: 'progress', label: a.dispatching(money(w.amountMinor)), detail: a.dispatchingDetail(m.when(w.dispatchedAt)) };
    case 'ACCEPTED': return { tone: 'progress', label: a.accepted(money(w.amountMinor)), detail: a.acceptedDetail(m.when(w.acceptedAt)) };
    case 'FAILED':
      return w.nextAttemptAt
        ? { tone: 'warn', label: a.retry(money(w.amountMinor)), detail: a.retryDetail(error(w.lastErrorCode), w.attemptCount + 1, m.when(w.nextAttemptAt)) }
        : { tone: 'stop', label: a.blocked(money(w.amountMinor)), detail: a.blockedDetail(error(w.lastErrorCode)) };
    default: return { tone: 'stop', label: a.blocked(money(w.amountMinor)), detail: m.ui.writeStatus[w.status as keyof typeof m.ui.writeStatus] ?? w.status };
  }
}

/**
 * Р-154: `writes` — только записи В ПОЛЁТЕ, применённая цена лежит в истории цен единицы (`scope.lastApplied`, по индексу).
 * Первая редакция шага 35 оставила здесь поиск APPLIED по записям в полёте — и столбец «последнее изменение» у всех
 * предложений навсегда показывал «нет» (ревью шага 35, находка 3).
 */
export function lastChangeCell(scope: ConsoleScope, writes: readonly ConsoleWrite[], m: Messages): StatusCell {
  const l = m.ui.lastChange;
  const accepted = writes
    .filter((x) => x.writeScopeId === scope.writeScopeId && x.status === 'ACCEPTED' && x.acceptedAt)
    .sort((x, y) => Date.parse(y.acceptedAt!) - Date.parse(x.acceptedAt!))[0];
  const applied = scope.lastApplied;
  // Принято каналом позже, чем применено: показываем принятое — оно новее, но применение ещё не подтверждено
  if (accepted && (!applied || Date.parse(accepted.acceptedAt!) > Date.parse(applied.acceptedAt))) {
    return { tone: 'progress', label: m.money(accepted.amountMinor, scope.currency), detail: l.acceptedOnly(m.when(accepted.acceptedAt)) };
  }
  if (!applied) return { tone: 'unknown', label: l.none, detail: l.noneDetail };
  return { tone: 'ok', label: m.money(applied.amountMinor, scope.currency), detail: l.applied(m.when(applied.acceptedAt)) };
}

/** Шаг 89: состояния публикации Walmart в журнале наблюдений канала (channel_data.offer_pricing_health) — коды проекта, не канала (W-10) */
export const WALMART_UNPUBLISHED = 'WALMART_UNPUBLISHED_UNCOMPETITIVE_PRICE';
export const WALMART_PUBLISHED = 'WALMART_PUBLISHED';

/** Шаг 23: наблюдения канала по офферу — последнее наблюдение ценообразования канала и последнее состояние PRICING_HEALTH */
/**
 * Пометка канала мешает назначить стратегию и включить движок — как база (0231): всё, кроме состояния PRICING_HEALTH и (шаг 127, Р-250) рамок
 * Amazon без прочитанных значений у аккаунта в тени — у них решения считаются, а новая цена удержана. В бою те же рамки — пометка
 * CHANNEL_BOUNDS_LIVE, и она блокирует (шаг 128)
 */
export function noteBlocksPricing(n: Pick<ChannelNote, 'code'>): boolean {
  return n.code !== 'PRICING_HEALTH' && n.code !== 'CHANNEL_BOUNDS';
}

/**
 * Шаг 196.1 (D-04) [Р-115]: предложение заблокировано, и причина блока — Amazon Automate Pricing (её называет база, 0245: остаётся той же, и
 * когда продавец уже выключил правило) — наш движок для него не работает ни в тени, ни в бою, снимает человек кнопкой Resume. Одна фраза —
 * на строке, в Health и в «Why didn't my price change?»
 */
export function automatePricingBlocked(_world: StandWorld, scope: ConsoleScope): boolean {
  return scope.status === 'BLOCKED' && scope.blockReason === 'CHANNEL_REPRICER_ACTIVE';
}

export function channelNotes(world: StandWorld, scope: ConsoleScope, m: Messages): ChannelNote[] {
  const n = m.ui.channelNotes;
  const notes: ChannelNote[] = [];
  const pricing = world.state.offerChannelPricing.find((o) => o.channelAccountId === scope.channelAccountId && o.marketplace === scope.marketplace && o.externalSku === scope.externalUnitId);
  // Шаг 196.1: блок по Automate Pricing называется и тогда, когда продавец уже выключил правило, а Resume ещё не нажат
  const blockedByAutomate = automatePricingBlocked(world, scope);
  if (blockedByAutomate) notes.push({ code: 'AUTOMATED_PRICING', tone: 'stop', label: n.automatedPricing, detail: n.automatedPricingBlocked, short: n.automatedPricingBlocked });
  else if (pricing?.automatedPricing) notes.push({ code: 'AUTOMATED_PRICING', tone: 'stop', label: n.automatedPricing, detail: n.automatedPricingDetail(m.when(pricing.observedAt)) });
  // Шаг 107 [Р-231]: рамки со значениями в валюте предложения — не блок; их конфликт — пилюля строки и блок страницы пола [Р-233].
  // Шаг 127 [Р-250]: рамки без значений — тоже не блок, а пометка «цена удержана»: решения считаются, новую цену не отправит адаптер
  if (pricing && channelBoundsUnread(pricing, scope.currency)) {
    // Шаг 128 (решение владельца по П1): у аккаунта в бою — отказ включения своей причиной, как до шага 127; в тени — пометка шага 127
    notes.push(pricing.accountLive
      ? { code: 'CHANNEL_BOUNDS_LIVE', tone: 'stop', label: n.channelBoundsLive, detail: n.channelBoundsLiveDetail(m.when(pricing.observedAt)) }
      : { code: 'CHANNEL_BOUNDS', tone: 'warn', label: n.channelBounds, detail: n.channelBoundsDetail(m.when(pricing.observedAt)) });
  }
  const health = world.state.pricingHealth.find((h) => h.channelAccountId === scope.channelAccountId && h.marketplace === scope.marketplace
    && h.channelProductRef === scope.channelProductRef && h.condition === scope.condition);
  /**
   * Шаг 89: Walmart снял листинг с публикации — правило неконкурентной цены (тот же товар заметно дешевле на другой площадке). Это
   * состояние предложения, а не просто заметка: на walmart.com его не видно. Движок цену за это не чинит — решение владельца; экран
   * говорит, что случилось и что сделать. Последняя строка «опубликован снова» снимает состояние
   */
  if (health?.issueType === WALMART_UNPUBLISHED) {
    const elsewhere = health.competitivePriceThreshold ? m.money(health.competitivePriceThreshold.amountMinor, health.competitivePriceThreshold.currency) : null;
    notes.push({
      code: 'WALMART_UNPUBLISHED', tone: 'stop', label: n.unpublished,
      detail: n.unpublishedDetail(m.when(health.occurredAt), elsewhere),
      short: n.unpublishedShort(m.when(health.occurredAt), elsewhere),
      whatToDo: { label: m.ui.products.whatToDo, text: m.ui.products.unpublishedWhatToDo(elsewhere) },
    });
  } else if (health && health.issueType !== WALMART_PUBLISHED) {
    notes.push({
      code: 'PRICING_HEALTH', tone: 'warn', label: n.pricingHealth(health.issueType),
      detail: n.pricingHealthDetail(m.when(health.occurredAt), health.competitivePriceThreshold ? m.money(health.competitivePriceThreshold.amountMinor, health.competitivePriceThreshold.currency) : null),
    });
  }
  /**
   * Шаг 114: Amazon не продаёт предложение — последний статус без BUYABLE из любого источника (уведомление, чтение после записи,
   * обнаружение). Это состояние предложения, как снятие с публикации Walmart: покупатель его не видит. Движок цену не меняет —
   * экран называет, что сказал Amazon, словами, и что сделать
   */
  const listing = (world.state.listingStatus ?? []).find((l) => l.channelAccountId === scope.channelAccountId && l.marketplace === scope.marketplace
    && l.externalSku === scope.externalUnitId);
  if (listing && !listing.buyable) {
    const enforcement = n.enforcement as Record<string, string | undefined>;
    const why = listing.enforcementActions && listing.enforcementActions.length > 0
      ? [...new Set(listing.enforcementActions.map((a) => enforcement[a] ?? n.enforcement.OTHER))].join(', ') : null;
    notes.push({
      code: 'LISTING_NOT_BUYABLE', tone: 'stop', label: n.notBuyable,
      detail: n.notBuyableDetail(m.when(listing.observedAt), n.listingSources[listing.source], why, listing.deleted),
      short: n.notBuyableShort(m.when(listing.observedAt), why),
      whatToDo: { label: m.ui.products.whatToDo, text: n.notBuyableWhatToDo },
    });
  }
  return notes;
}

/** Показанная страница каталога — те же правила, что у списка: по ней запрашивается статистика решений [Р-154] */
export function productPage(world: StandWorld, m: Messages, query?: ListQuery): { shown: ConsoleScope[]; page: PageInfo } {
  const { items: shown, page } = pageOf(world.state.scopes, listQuery(query), m);
  return { shown, page };
}

/**
 * Шаг 66 (ревью шага, находка 2): строки страницы — ровно те единицы, что выбрала база, и в её порядке. Мир, проигнорировавший список
 * единиц, отдал бы весь каталог, и «страница» стала бы каталогом целиком
 */
export function catalogRows(scopes: readonly ConsoleScope[], catalog: ConsoleCatalogPage): ConsoleScope[] {
  const byId = new Map(scopes.map((sc) => [sc.writeScopeId, sc]));
  return catalog.scopeIds.flatMap((id) => { const sc = byId.get(id); return sc ? [sc] : []; });
}

/**
 * Р-154: статистика решений — только для ПОКАЗАННЫХ строк, запросом по индексу единицы; каталог целиком её не несёт.
 * Экрану без неё (границы) передавать нечего — тогда столбец решений честно пуст, а не «0».
 */
/**
 * Шаг 175 (QA-A Testing 2.0, этап 4): предложение в выпадающем выборе — подпись, цвет товара и идентификатор в канале (ASIN, Walmart ID): у
 * вариантов одного товара (green / red) одинаковые названия, и без цвета и идентификатора их не различить. В `<option>` — только текст
 */
export function offerChoiceText(unit: Pick<UnitRef, 'label' | 'color' | 'channel' | 'channelProductRef' | 'gtin'>, m: Messages): string {
  const ids = m.ui.products.productId(unit.channel, unit.channelProductRef, unit.gtin);
  return [unit.label, unit.color, ids].filter((x): x is string => typeof x === 'string' && x !== '').join(' · ');
}

export function productList(world: StandWorld, m: Messages, query?: ListQuery, stats?: readonly ScopeDecisionStats[], catalog?: ConsoleCatalogPage,
  options: { filter?: OfferFilter; sort?: OfferSort | null; buybox?: ReadonlyMap<string, BuyboxCells> | null; writeModes?: ReadonlyMap<string, 'SHADOW' | 'LIVE'> | null } = {}): ProductListView {
  const { state } = world;
  const p = m.ui.products;
  /**
   * Р-136: строится только показанная страница. Шаг 66 (OQ-248): страницу и итоги может выбрать база — тогда в состоянии мира только
   * единицы страницы (в порядке каталога), а итоги по всему каталогу пришли числами
   */
  // Шаг 105: листается то, что прошло фильтр (`matched`); итоги — по всему каталогу
  const { shown, page } = catalog ? { shown: catalogRows(state.scopes, catalog), page: pageInfo({ ...listQuery(query), offset: catalog.offset }, catalog.matched ?? catalog.total, m) } : productPage(world, m, query);
  const statsById = new Map((stats ?? []).map((s) => [s.writeScopeId, s]));
  // «Применяется сейчас» считается по записям в полёте: они есть у немногих офферов, и это дешевле перебора каталога
  const scopesWithWrites = new Set(state.writes.map((w) => w.writeScopeId));
  const shownApplying = state.scopes.filter((sc) => scopesWithWrites.has(sc.writeScopeId))
    .filter((sc) => ['progress', 'warn'].includes(applyingCell(sc, state.writes, m).tone)).length;
  const rows = shown.map((scope): ProductRow => {
    const stat = statsById.get(scope.writeScopeId) ?? null;
    const floor = effectiveFloor(scope, world);
    const money = (v: number | null) => m.money(v, scope.currency);
    // Шаг 102 [Р-227]: источник пола — распродажа, безубыточность, минимальная маржа или минимальная цена
    const missing: MissingSetup[] = [
      ...(scope.cost === null ? ['UNIT_COST' as const] : []), ...(scope.bounds.min.status !== 'RESOLVED' ? ['MIN_PRICE' as const] : []),
      ...(scope.bounds.max.status !== 'RESOLVED' ? ['MAX_PRICE' as const] : []),
    ];
    const short = floor.aboveCeiling ? p.floorShort.frozen
      : floor.source === 'CLEARANCE' ? p.floorShort.clearance
      : floor.minMinor === null ? p.floorNoMin
        : floor.marginUnavailableCause ? p.floorShort.marginUnavailable
          : floor.source === 'BREAK_EVEN' ? p.floorShort.breakEven
            : floor.source === 'MARGIN' ? p.floorShort.margin
              : p.floorShort.min;
    const parts = floor.aboveCeiling ? p.frozenDetail
      : floor.source === 'CLEARANCE' ? p.floorFromClearance
      : floor.minMinor === null ? p.floorNoMin
        : floor.marginUnavailableCause ? p.floorMarginUnavailable(money(floor.minMinor), m.values[floor.marginUnavailableCause as keyof typeof m.values] ?? floor.marginUnavailableCause)
          : floor.source === 'BREAK_EVEN' ? p.floorFromBreakEven(money(floor.minMinor))
            : floor.source === 'MARGIN' ? p.floorFromMargin(m.percentBp(floor.minMarginBp!), money(floor.marginFloorMinor), money(floor.minMinor))
              : p.floorFromMin(money(floor.minMinor));
    // Шаг 162 (#27): маржа при текущей цене — та же функция, что у Gate и разбивки пола; себестоимость — в валюте предложения курсом ЕЦБ
    const margin = (() => {
      if (scope.currentPriceMinor === null) return { text: '–', missing: true, bp: null };
      const c = costInScopeCurrency(scope, world);
      if (!('cost' in c)) return { text: p.noUnitCost, missing: true, bp: null };
      const bp = marginBpAtPrice(c.cost, scope.currentPriceMinor);
      return bp === null ? { text: '–', missing: true, bp: null } : { text: m.percentBp(bp), missing: false, bp };
    })();
    const clearancePill = scope.clearance ? p.clearancePill : null;
    const frozenPill = floor.aboveCeiling ? p.floorAboveCeiling : null;
    const boundsPill = channelBoundsPill(world, scope, m);
    const feePill = scope.clearance && scope.cost === null ? p.feeExpired : null;
    const notes = channelNotes(world, scope, m);
    // Короткая строка тесной ячейки — та же, что была у колонки заметок канала (шаг 89); полное пояснение — подсказкой
    const noteItem = (n: ChannelNote): HealthItem => {
      const reason = attentionReasonOfNote(n.code);
      return { tone: n.tone, text: n.label, ...(n.detail ? { detail: n.detail } : {}), ...(n.short ? { short: n.short } : {}), ...(n.whatToDo ? { whatToDo: n.whatToDo } : {}), ...(reason ? { reason } : {}) };
    };
    // Шаг 174: причины внимания, у которых нет заметки канала, — своими пунктами Health; слова — те же, что у фильтра «Needs attention»
    const reasons = attentionReasons(world, scope, m);
    const reasonItem = (reason: 'NO_UNIT_COST' | 'TURNED_OFF' | 'BELOW_BREAK_EVEN', whatToDo: string, link?: string): HealthItem =>
      ({ tone: 'warn', text: p.filters.attentionValues[reason], whatToDo: { label: p.whatToDo, text: whatToDo, ...(link ? { link: { label: link, writeScopeId: scope.writeScopeId } } : {}) }, reason });
    const turnedOffItem = (): HealthItem => {
      const who = turnedOffBy(scope, m, world) ?? m.ui.common.noValue;
      const sw = scope.pricingSwitch!;
      const e = m.ui.enabled;
      return { ...reasonItem('TURNED_OFF', p.healthTurnedOff), text: e.offByWho(who), detail: sw.note ? e.offByNote(who, m.when(sw.at), sw.note) : e.offByNoNote(who, m.when(sw.at)) };
    };
    // Порядок важности: блокировки (stop) — пол выше потолка, затем блокирующие заметки канала; затем внимание — конфликт рамок, прочие заметки,
    // истёкшая комиссия, распродажа
    const marks: HealthItem[] = [
      ...(frozenPill ? [{ tone: 'stop' as const, text: frozenPill }] : []),
      ...notes.filter((n) => n.tone === 'stop').map(noteItem),
      ...(boundsPill ? [{ tone: 'warn' as const, text: boundsPill }] : []),
      ...notes.filter((n) => n.tone !== 'stop').map(noteItem),
      // Истёкшая оценка комиссии в распродаже — та же причина «нет себестоимости или комиссии», названная точнее: второго пункта нет
      ...(reasons.includes('NO_UNIT_COST') && !feePill ? [reasonItem('NO_UNIT_COST', p.healthNoUnitCost, p.healthNoUnitCostLink)] : []),
      // Шаг R5.2 (разбор владельца, п. 9): «Turned off» отличается от «Off» только тем, что его выключил человек, — пункт называет кого,
      // а подробности — когда и почему (записка) или что записки нет
      ...(reasons.includes('TURNED_OFF') ? [turnedOffItem()] : []),
      // Шаг 216: цена ниже безубыточности — причина строки состояния, своим пунктом Health (правило шага 174), ссылкой — на страницу пола
      ...(reasons.includes('BELOW_BREAK_EVEN') ? [reasonItem('BELOW_BREAK_EVEN', p.healthBelowBreakEven, p.healthBelowBreakEvenLink)] : []),
      ...(feePill ? [{ tone: 'warn' as const, text: feePill, ...(reasons.includes('NO_UNIT_COST') ? { reason: 'NO_UNIT_COST' as const } : {}) }] : []),
      ...(clearancePill ? [{ tone: 'warn' as const, text: clearancePill }] : []),
    ];
    return {
      margin,
      health: marks.length === 0 ? null : { ...marks[0]!, more: marks.slice(1) },
      attention: reasons,
      unit: unitOf(world, scope, m),
      // Шаг 148 (#27, UX-04): пустое — словами («No price yet», «Not set»), а не «no value» и «not set: not set»
      currentPrice: scope.currentPriceMinor === null ? p.noPriceYet : money(scope.currentPriceMinor),
      currentPriceMissing: scope.currentPriceMinor === null,
      floor: { amount: floor.minor === null ? p.notSet : money(floor.minor), minor: floor.minor, parts, short, missing: floor.minor === null },
      minPrice: boundText(scope.bounds.min, scope.currency, m),
      // Шаг 152: суммы нет — экран не ставит моноширинный шрифт (индекс Costs & floors)
      minPriceMissing: scope.bounds.min.status !== 'RESOLVED',
      maxPrice: scope.bounds.max.status === 'RESOLVED' ? boundText(scope.bounds.max, scope.currency, m) : p.notSet,
      maxPriceMissing: scope.bounds.max.status !== 'RESOLVED',
      missing,
      feeExpired: feePill,
      strategy: strategyLabel(scope.strategy, scope.currency, m),
      enabled: enabledCell(scope, m, world, options.writeModes?.get(scope.channelAccountId) === 'SHADOW'),
      applying: applyingCell(scope, state.writes, m),
      lastChange: lastChangeCell(scope, state.writes, m),
      nextCheck: { tone: 'unknown', label: m.ui.nextCheck.label, detail: m.ui.nextCheck.detail },
      latestDecisionId: stat?.latestDecisionId ?? null,
      decisions: stat ? stat.decisions : null,
      // Р-120 (ревью шага 23, находка 1): у предложения ценообразование канала — включение отклонит база, кнопки нет
      canEnable: scope.pricingMode === 'OFF' && can(world.viewer.role, 'ENABLE_REPRICING') && !channelNotes(world, scope, m).some(noteBlocksPricing),
      // Шаг 118: выключить можно всегда, когда движок включён — ценообразование канала выключению не мешает (как база, Р-120)
      canDisable: scope.pricingMode === 'ENGINE' && can(world.viewer.role, 'ENABLE_REPRICING'),
      // Шаг 196.1: кнопка — только у блока, причину которого продавец устраняет сам (список — в базе, признак — её ответ)
      canResume: scope.status === 'BLOCKED' && scope.resumable === true && can(world.viewer.role, 'ENABLE_REPRICING'),
      channelNotes: notes,
      clearance: clearancePill,
      frozen: frozenPill,
      channelBounds: boundsPill,
      notAssigned: notAssignedText(scope, m),
      ...(options.buybox ? { buybox: options.buybox.get(scope.writeScopeId) ?? null } : {}),
    };
  });
  // Итоги — по ВСЕМУ каталогу, а не по показанной странице: «включено 3 из 10 000» продавец читает как состояние дел
  const totals = catalog
    ? { total: catalog.total, enabled: catalog.enabled, applying: catalog.applying, stopped: catalog.stopped, off: catalog.off }
    : { ...catalogTotals(world, m), applying: shownApplying };
  const filtered = Boolean(options.filter && filterActive(options.filter) && catalog?.matchedCounts);
  return {
    worldId: world.id,
    now: m.when(world.now),
    totals,
    counts: filtered && catalog?.matchedCounts
      ? { total: catalog.matched, ...catalog.matchedCounts, filtered: true, workspaceTotal: catalog.total }
      : { ...totals, filtered: false, workspaceTotal: null },
    rows,
    page,
    gaps: [...((catalog ? catalog.pricingHealthIssues : state.pricingHealth.length > 0) ? [gap(m, 'PRICING_HEALTH_ISSUES')] : [])],
    filters: { ...(options.filter ?? NO_FILTER), storefronts: storefrontChoices(world, m) },
    sort: options.sort ?? null,
    matched: options.filter && filterActive(options.filter) && catalog ? catalog.matched : null,
    buyboxShown: Boolean(options.buybox),
  };
}

export const NO_FILTER: OfferFilter = { storefront: null, pricing: null, attention: null, setup: null, money: null, holder: null, q: '' };
export const filterActive = (f: OfferFilter): boolean => f.storefront !== null || f.pricing !== null || f.attention !== null || (f.setup ?? null) !== null || (f.money ?? null) !== null || f.holder !== null || f.q !== '';

/** Итоги каталога целиком — правило экрана Offers без базы; на PostgreSQL их считает база (`consoleCatalogPage`) */
export function catalogTotals(world: StandWorld, m: Messages, only?: ReadonlySet<string>): { total: number; enabled: number; applying: number; stopped: number; off: number } {
  const { state } = world;
  // Шаг 191 (E1): `only` — единицы, прошедшие фильтр Offers: счётчики над отфильтрованной таблицей — тем же правилом
  const scopes = only ? state.scopes.filter((sc) => only.has(sc.writeScopeId)) : state.scopes;
  const scopesWithWrites = new Set(state.writes.map((w) => w.writeScopeId));
  return {
    total: scopes.length,
    enabled: scopes.filter((sc) => enabledCell(sc, m).tone === 'ok').length,
    applying: scopes.filter((sc) => scopesWithWrites.has(sc.writeScopeId)).filter((sc) => ['progress', 'warn'].includes(applyingCell(sc, state.writes, m).tone)).length,
    stopped: scopes.filter((sc) => enabledCell(sc, m).tone === 'stop').length,
    off: scopes.filter((sc) => enabledCell(sc, m).tone === 'off').length,
  };
}

/**
 * Поиск предложения по подписи экрана, номеру единицы, ключу канала и EAN — правило без базы; на PostgreSQL то же правило — запросом
 * (`consoleCatalogFacts.search`, страница каталога шага 105). `q` — уже в нижнем регистре и без пробелов по краям
 */
export function offerMatchesSearch(world: StandWorld, scope: ConsoleScope, q: string, m: Messages): boolean {
  if (q === '') return true;
  const unit = unitOf(world, scope, m);
  return [unit.label, scope.externalUnitId, scope.channelProductRef, scope.gtin ?? ''].some((v) => String(v).toLowerCase().includes(q));
}
