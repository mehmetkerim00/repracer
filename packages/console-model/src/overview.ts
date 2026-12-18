import type { DecisionCause, DecisionCauseCount, FeedStatusGroup, OfferMoneyFilter, PriceChecks } from '@repracer/pricing-pipeline/store';
import { DECISION_CAUSES, OFFER_MONEY_FILTERS } from '@repracer/pricing-pipeline/store';
import { breakEvenOf } from './bounds.ts';
import type { Messages } from './i18n/index.ts';
import { periodDays, periodPhrase, periodSearch, type Period } from './period.ts';
import type { ReadinessCode, ReadinessView } from './readiness.ts';
import { shadowChart, type ShadowChartView } from './shadow.ts';
import type { StatusLineView } from './status-line.ts';
import type { ConsoleScope, StandWorld, Tone } from './world.ts';

/**
 * Шаг 171 (#34, ярус 2; решение владельца 2026-11-18): Daily Overview — первый пункт меню, четыре вопроса:
 *  - всё ли работает — части строки состояния (режим, остановки, свежесть) с их ссылками;
 *  - что изменилось и почему — решения окна по причине (`decisionCause`: одна причина на решение), решения и уникальные предложения, клик —
 *    журнал с фильтром причины того же окна;
 *  - где риск — опасные предложения, остановленные границами (Р-73), и аккаунты со старыми данными конкурентов;
 *  - что требует действия — причины «требует внимания» строки состояния и финансовые исключения (распродажа, цена ниже безубыточности).
 * Окно шага 171 — последние 24 часа (fallback владельца); «Since your last visit» — шаг 172. Никакой генерации текста: только группировка
 * сохранённого. Раскладка Live заложена (`layout`), не построена — пилот в тени.
 *
 * Шаг R2 (трек R, эталон Overview): под строкой состояния — заголовок с периодом Today / 24 hours / 7 days и строкой визита («since your last
 * visit: N new decisions» — визит больше не окно, а вторая строка); четыре карточки-KPI, каждая — ссылка в выборку с тем же числом; «Needs you» —
 * только действия, у каждого своя кнопка; «Worth knowing»; «What changed and why» — график проверок по дням, причины и строка риска.
 * Спецификация — docs/evidence/stepR2-overview.md
 */

export type OverviewLayout = 'SHADOW' | 'LIVE';

export interface OverviewLine {
  text: string;
  tone: Tone;
  /** Куда ведёт строка — части адреса экрана рабочего пространства */
  target: string[];
  /** Число строки — то же, что покажет выборка; null — строка не о количестве */
  count: number | null;
}

export interface OverviewCauseGroup extends OverviewLine {
  cause: DecisionCause;
  title: string;
  /** Шаг R5.1: пояснение строки — у «пола» оно называет разницу с карточкой «Your floor blocked» (решения против эпизодов удержания) */
  note: string | null;
  decisions: number;
  offers: number;
}

/** Шаг R2 (трек R): периоды Overview — эталон «Today / 24 hours / 7 days» */
export const OVERVIEW_PERIODS = ['today', '24h', '7d'] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

/** Шаг R2: карточка-KPI — ссылка целиком; число — то же, что в выборке, куда она ведёт */
export interface OverviewKpi {
  key: 'CHECKS' | 'HELD' | 'SENT' | 'FLOOR' | 'STOPS';
  label: string;
  value: string;
  note: string;
  tone: Tone;
  target: string[];
}

/** Шаг R2: пункт «Needs you» и «Worth knowing» — текст, подробность и своя кнопка */
export interface OverviewItem {
  text: string;
  detail: string | null;
  button: string;
  tone: Tone;
  target: string[];
  /** Число пункта — то же, что покажет выборка по кнопке; null — пункт не о количестве (шаг настройки) */
  count: number | null;
}

export interface OverviewView {
  worldId: string;
  period: OverviewPeriod;
  periods: Array<{ key: OverviewPeriod; label: string; selected: boolean }>;
  /** «Last 7 days · from Dec 8, 2026, 12:00 UTC−5» — окно, которым посчитано всё ниже */
  windowText: string;
  /** «since your last visit: N new decisions» — ссылкой в журнал решений от визита; прошлого визита нет — null */
  visit: { text: string; decisions: number; target: string[] } | null;
  layout: OverviewLayout;
  kpis: OverviewKpi[];
  needs: { items: OverviewItem[]; empty: string | null };
  worth: OverviewItem[];
  changed: {
    title: string;
    lead: string;
    /** Проверки цены по дням — у недели; у «сегодня» и суток графика нет */
    chart: ShadowChartView | null;
    groups: OverviewCauseGroup[];
    empty: string | null;
    total: number;
    risk: { title: string; none: string | null; items: OverviewLine[] };
  };
}

export interface OverviewInput {
  worldId: string;
  period: { preset: OverviewPeriod };
  now: string;
  timeZone: string | null;
  /** Окно периода — тем же `periodRange`, что у остальных экранов */
  range: { since: string; until: string };
  /** Прошлый визит человека и строки журнала решений от него; прошлого визита нет — null */
  visit: { since: string; decisions: number } | null;
  status: StatusLineView;
  checks: PriceChecks;
  /** Счётчики групп журнала цен окна — те же, что у журнала */
  feed: Readonly<Record<FeedStatusGroup, number>>;
  /** Удержания пола окна — отчёт Protections (эпизоды шага 144) */
  floor: { count: number; skus: number; withoutFloor: ReadonlyArray<{ currency: string; amount: string; minor: number }> };
  causes: readonly DecisionCauseCount[];
  /** Опасные предложения отчёта Protections того же периода */
  dangerous: number;
  money: Readonly<Record<OfferMoneyFilter, number>>;
  /** Чеклист готовности к бою (шаг 170); null — мир его не знает */
  readiness: ReadinessView | null;
}

/**
 * Шаг 171 (#34): финансовые исключения предложения — правило фильтра Money без базы: режим распродажи действует; цена ниже безубыточности
 * вне распродажи (как `MONEY_SQL` хранилища PostgreSQL)
 */
export function moneyExceptions(world: StandWorld, scope: ConsoleScope): OfferMoneyFilter[] {
  if (scope.clearance) return ['CLEARANCE'];
  const breakEven = breakEvenOf(scope, world);
  return scope.currentPriceMinor !== null && breakEven !== null && scope.currentPriceMinor < breakEven ? ['BELOW_BREAK_EVEN'] : [];
}

/** Итоги финансовых исключений по каталогу мира — правилом экрана; на PostgreSQL их считает база (`consoleCatalogFacts.money`) */
export function moneyCounts(world: StandWorld): Record<OfferMoneyFilter, number> {
  const out = Object.fromEntries(OFFER_MONEY_FILTERS.map((x) => [x, 0])) as Record<OfferMoneyFilter, number>;
  for (const scope of world.state.scopes) for (const x of moneyExceptions(world, scope)) out[x] += 1;
  return out;
}

/** Шаг R2: пункты чеклиста, которые делает продавец (кнопка — что сделать), и которые закрываем мы («on our side») */
const SELLER_STEPS: Readonly<Partial<Record<ReadinessCode, 'connect' | 'answer' | 'review'>>> = { NO_ACCESS: 'connect', OTHER_TOOL_UNANSWERED: 'answer', OTHER_TOOL: 'review', BOUNDS_UNREAD: 'review' };
const OUR_STEPS: ReadonlySet<ReadinessCode> = new Set(['PROPERTY_UNKNOWN', 'LIVE_WRITES_FORBIDDEN']);

export function overviewView(input: OverviewInput, m: Messages): OverviewView {
  const t = m.ui.overview;
  const nf = new Intl.NumberFormat(m.locale === 'de' ? 'de-DE' : 'en-US');
  const period: Period = input.period;
  const phrase = periodPhrase(period, m);
  const window = periodSearch(period);
  const st = input.status;
  const layout: OverviewLayout = st.mode.kind === 'SENDING' || st.mode.kind === 'MIXED' ? 'LIVE' : 'SHADOW';
  // Шаг R1b (спека 1.3): карточки «Is everything working?» нет — строка состояния над Overview и есть статус страницы
  const groups = DECISION_CAUSES.flatMap((cause): OverviewCauseGroup[] => {
    const c = input.causes.find((x) => x.cause === cause);
    if (!c || c.decisions === 0) return [];
    return [{ cause, title: t.causes[cause], note: cause === 'FLOOR_HOLDS' ? t.floorHoldsNote : null, decisions: c.decisions, offers: c.offers, text: t.counted(c.decisions, c.offers), count: c.decisions,
      tone: cause === 'STOPS' || cause === 'DATA_QUALITY' ? 'warn' : 'off', target: ['feed', 'decisions', window, cause] }];
  });
  const total = groups.reduce((n, g) => n + g.decisions, 0);
  const stale = st.freshness.filter((f) => f.level === 'STALE');
  const risk: OverviewLine[] = [
    ...(input.dangerous > 0 ? [{ text: t.risk.dangerous(input.dangerous), tone: 'stop' as Tone, target: ['protections', 'rules', window], count: input.dangerous }] : []),
    ...stale.map((f) => ({ text: t.risk.stale(f.text), tone: 'stop' as Tone, target: f.target, count: null })),
  ];
  /**
   * KPI: каждое число — тем же источником, что выборка ссылки. Проверки — с повторами [Р-241]; вторая карточка — удержанные тенью цены
   * (группа «Held by shadow mode» журнала) или, когда аккаунт отправляет цены, применённые (группа «Applied»); пол — эпизоды отчёта
   * Protections; остановки — строка состояния. Деньги — цветом текста: ни одна карточка не тона успеха (R1a, спека 1.2)
   */
  const floor = input.floor;
  const kpis: OverviewKpi[] = [
    { key: 'CHECKS', label: t.kpi.checks, value: nf.format(input.checks.checks), note: t.kpi.checksNote, tone: 'off', target: ['feed', 'decisions', window] },
    layout === 'SHADOW'
      ? { key: 'HELD', label: t.kpi.held, value: nf.format(input.feed.SHADOW_HELD), note: t.kpi.heldNote, tone: 'off', target: ['feed', 'held', window] }
      : { key: 'SENT', label: t.kpi.sent, value: nf.format(input.feed.APPLIED), note: t.kpi.sentNote, tone: 'off', target: ['feed', 'applied', window] },
    { key: 'FLOOR', label: t.kpi.floor, value: t.kpi.floorValue(floor.count, nf.format(floor.count)),
      note: floor.count > 0 ? t.kpi.floorNote(floor.skus, floor.withoutFloor.map((x) => x.amount).join(' + ')) : t.kpi.floorNone, tone: 'off', target: ['protections', 'rules', window] },
    { key: 'STOPS', label: t.kpi.stops, value: nf.format(st.stops.count), note: st.stops.count > 0 ? t.kpi.stopsSome : t.kpi.stopsNone,
      tone: st.stops.count > 0 ? 'stop' : 'off', target: ['stop'] },
  ];
  // «Needs you» — только действия продавца: причины строки состояния (#18), цена ниже безубыточности, шаги чеклиста, которые делает он
  const shadowAccounts = (input.readiness?.accounts ?? []).filter((a) => a.writeMode === 'SHADOW');
  const steps = shadowAccounts.flatMap((a) => [...a.blocks, ...a.advice]);
  const needs: OverviewItem[] = [
    // Шаг 216 (в main): цена ниже безубыточности — причина самой строки состояния, второго счёта нет; тон — красный (каждая продажа — убыток)
    ...st.attention.reasons.map((r) => ({ text: r.text, detail: null,
      button: r.code === 'NO_UNIT_COST' ? t.buttons.addCost : r.code === 'BELOW_BREAK_EVEN' ? t.buttons.reviewPrices : t.buttons.review,
      tone: (r.code === 'BELOW_BREAK_EVEN' ? 'stop' : 'warn') as Tone, target: r.target, count: r.count })),
    ...steps.flatMap((x): OverviewItem[] => {
      const kind = SELLER_STEPS[x.code];
      return kind ? [{ text: x.text, detail: null, button: t.buttons[kind], tone: (x.cls === 'BLOCKS' ? 'stop' : 'warn') as Tone, target: x.links[0]?.target ?? ['channels'], count: null }] : [];
    }),
  ];
  // «Worth knowing» — не требует действия: распродажа и шаги к бою, которые закрываем мы. Точка распродажи — янтарная: исключение из
  // «янтарный = нужно действие», намеренный убыток должен быть заметен (решение владельца 2026-12-15, шаг R1d; шаг 102)
  const ours = steps.filter((x) => OUR_STEPS.has(x.code));
  const worth: OverviewItem[] = [
    ...(input.money.CLEARANCE > 0 ? [{ text: t.money.CLEARANCE(input.money.CLEARANCE), detail: null, button: t.buttons.view, tone: 'warn' as Tone,
      target: ['products', 'filter', new URLSearchParams({ money: 'CLEARANCE' }).toString()], count: input.money.CLEARANCE }] : []),
    ...(ours.length > 0 ? [{ text: t.goLive(ours.length), detail: ours.map((x) => x.text).join(' '), button: m.ui.app.screens.shadow, tone: 'off' as Tone, target: ['shadow'], count: null }] : []),
  ];
  // График — проверки цены по суткам в поясе пространства, тем же правилом, что график тени; у «сегодня» и суток — не нужен
  const days = periodDays(input.range, input.timeZone);
  const chart = input.period.preset === '7d'
    ? { ...shadowChart(input.checks.byHour.map((h) => ({ hour: h.hour, decisions: h.checks })), input.range.until, days, m, input.timeZone, input.now), title: t.chartTitle, note: t.chartNote }
    : null;
  return {
    worldId: input.worldId, period: input.period.preset, layout,
    periods: OVERVIEW_PERIODS.map((key) => ({ key, label: t.periods[key], selected: key === input.period.preset })),
    // Спека 1.4, п. 1: «Last 24 hours · from <дата, время> UTC−5» — тем же видом у всех трёх периодов
    windowText: t.windowFrom(m.ui.period.presetsLong[input.period.preset], m.when(input.range.since)),
    visit: input.visit ? { text: t.visit(input.visit.decisions), decisions: input.visit.decisions, target: ['feed', 'decisions', periodSearch({ since: input.visit.since })] } : null,
    kpis,
    needs: { items: needs, empty: needs.length === 0 ? t.needsEmpty : null },
    worth,
    changed: {
      title: t.changedTitle, lead: layout === 'SHADOW' ? t.changedShadow(phrase) : t.changedLive(phrase), chart, groups, total,
      empty: groups.length === 0 ? t.noChanges(phrase) : null,
      risk: { title: t.riskTitle, none: risk.length === 0 ? t.riskNone : null, items: risk },
    },
  };
}
