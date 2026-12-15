import type { DecisionCause, DecisionCauseCount, OfferMoneyFilter } from '@repracer/pricing-pipeline/store';
import { DECISION_CAUSES, OFFER_MONEY_FILTERS } from '@repracer/pricing-pipeline/store';
import { breakEvenOf } from './bounds.ts';
import type { Messages } from './i18n/index.ts';
import { periodPhrase, periodSearch, type Period } from './period.ts';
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
 * сохранённого. Раскладка Live заложена (`layout`), не построена — пилот в тени
 */

export type OverviewLayout = 'SHADOW' | 'LIVE';

export interface OverviewLine {
  text: string;
  tone: Tone;
  /** Части адреса экрана рабочего пространства (`href(worldId, ...target)`) */
  target: string[];
  /** Число строки — ровно `total` её выборки; null — строка не о числе (режим, свежесть) */
  count: number | null;
}

export interface OverviewCauseGroup extends OverviewLine {
  cause: DecisionCause;
  title: string;
  decisions: number;
  offers: number;
}

export interface OverviewView {
  worldId: string;
  /** «In the last 24 hours» — окно всех карточек */
  windowText: string;
  /** Почему окно такое: отметки визита ещё нет */
  /** Шаг R1c (спека 1.4, п. 1): у окна «последние 24 часа» заметки нет — начало окна названо в самой строке */
  windowNote: string | null;
  layout: OverviewLayout;
  /** У пространства в бою или смешанного — раскладка Live ещё не построена, сказано словами */
  liveNote: string | null;
  changed: { lead: string; groups: OverviewCauseGroup[]; empty: string | null; total: number };
  risk: { items: OverviewLine[]; empty: string | null };
  /** Шаг 214 (D-07): `items` — только то, что требует действия; распродажа намеренная — `worth` («Worth knowing»), как в эталоне трека R */
  action: { items: OverviewLine[]; empty: string | null; worth: OverviewLine[] };
}

export interface OverviewInput {
  worldId: string;
  period: Period;
  /** Шаг R1c: начало окна, которое посчитал сервер (`periodRange`) — строка окна называет его датой и временем в поясе пространства */
  since?: string;
  status: StatusLineView;
  causes: readonly DecisionCauseCount[];
  /** Опасные предложения окна, остановленные границами — число отчёта Protections того же периода */
  dangerous: number;
  money: Readonly<Record<OfferMoneyFilter, number>>;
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

export function overviewView(input: OverviewInput, m: Messages): OverviewView {
  const t = m.ui.overview;
  const phrase = periodPhrase(input.period, m);
  const window = periodSearch(input.period);
  const st = input.status;
  const layout: OverviewLayout = st.mode.kind === 'SENDING' || st.mode.kind === 'MIXED' ? 'LIVE' : 'SHADOW';
  // Шаг R1b (спека 1.3): карточки «Is everything working?» нет — строка состояния над Overview и есть статус страницы
  const groups = DECISION_CAUSES.flatMap((cause): OverviewCauseGroup[] => {
    const c = input.causes.find((x) => x.cause === cause);
    if (!c || c.decisions === 0) return [];
    return [{ cause, title: t.causes[cause], decisions: c.decisions, offers: c.offers, text: t.counted(c.decisions, c.offers), count: c.decisions,
      tone: cause === 'STOPS' || cause === 'DATA_QUALITY' ? 'warn' : 'off', target: ['feed', 'decisions', window, cause] }];
  });
  const total = groups.reduce((n, g) => n + g.decisions, 0);
  const stale = st.freshness.filter((f) => f.level === 'STALE');
  const risk: OverviewLine[] = [
    ...(input.dangerous > 0 ? [{ text: t.risk.dangerous(input.dangerous), tone: 'stop' as Tone, target: ['protections', 'rules', window], count: input.dangerous }] : []),
    ...stale.map((f) => ({ text: t.risk.stale(f.text), tone: 'stop' as Tone, target: f.target, count: null })),
  ];
  const moneyLine = (x: (typeof OFFER_MONEY_FILTERS)[number]): OverviewLine => ({
    text: t.money[x](input.money[x]), tone: (x === 'BELOW_BREAK_EVEN' ? 'stop' : 'warn') as Tone,
    target: ['products', 'filter', new URLSearchParams({ money: x }).toString()], count: input.money[x],
  });
  /**
   * Шаг 214 (D-07): «What needs action?» — то же, что строка состояния (причины «требует внимания»), и цена ниже безубыточности. Распродажа —
   * намеренный убыток (шаг 102): действия не требует, строка состояния её не считает — она в «Worth knowing», с тем же числом и выборкой
   */
  // Шаг 216 (решение владельца): цена ниже безубыточности — причина самой строки состояния; карточка 1 — ровно строка 1, второго счёта нет.
  // Тон — красный, как у прежней строки денег: каждая продажа — убыток
  const action: OverviewLine[] = st.attention.reasons.map((r) => ({ text: r.text, tone: (r.code === 'BELOW_BREAK_EVEN' ? 'stop' : 'warn') as Tone, target: r.target, count: r.count }));
  const worth: OverviewLine[] = input.money.CLEARANCE > 0 ? [moneyLine('CLEARANCE')] : [];
  return {
    // Шаг 172: окно от прошлого визита — своей заметкой; без визита — честные 24 часа
    worldId: input.worldId, layout,
    ...('since' in input.period ? { windowText: t.window(phrase), windowNote: t.windowSinceNote }
      : input.since ? { windowText: t.window24(m.when(input.since)), windowNote: null } : { windowText: t.window(phrase), windowNote: t.windowNote }),
    liveNote: layout === 'LIVE' ? t.liveNote : null,
    changed: { lead: layout === 'SHADOW' ? t.changedShadow(phrase) : t.changedLive(phrase), groups, total, empty: groups.length === 0 ? t.noChanges(phrase) : null },
    risk: { items: risk, empty: risk.length === 0 ? t.noRisk(phrase) : null },
    action: { items: action, empty: action.length === 0 ? t.noAction : null, worth },
  };
}
