import { sellerLink } from './seller-link.ts';
import { snapshotSourceText } from './snapshot-source.ts';
import type { DecisionDetail, DecisionPage } from '@repracer/pricing-pipeline';
import type { CompetitorView, ExpandedExplanation, ExpandedReason, ExplanationGap, Reason, StrategyDefinition, StrategyParams } from '@repracer/pricing-model';
import { classifyBoundIntervention, expandExplanation, explanationRowOf, STRATEGY_STALENESS_SECONDS } from '@repracer/pricing-model';
import { competitorColumns, type CompetitorColumns } from './competition.ts';
import { describe, type HumanReason } from './explain.ts';
import type { Messages } from './i18n/index.ts';
import { pageInfo, type ListQuery, type PageInfo } from './page.ts';
import { strategyLabel } from './products.ts';
import { channelBoundsFacts } from './channel-bounds.ts';
import { accountLabel } from './strategies.ts';
import { decisionStatus, PRICE_STATUS_TONE, type PriceStatus } from './statuses.ts';
import { channelOf, gap, scopeById, unitOf, uniqueGaps, type ConsoleDecision, type ConsoleWrite, type Gap, type StandWorld, type Tone, type UnitRef } from './world.ts';

/**
 * Экран B «почему эта цена» из неизменяемого слепка решения [Р-68]: снимок, проверка входов, якоря, стратегия, Gate,
 * запись, подтверждение канала. Работает одинаково на памяти и на PostgreSQL: отчёты прогона не нужны.
 * Слепок разворачивается справочниками [Р-75]; чего нет в справочнике — пробел, а не пустой шаг.
 * У решения NO_OP слепка нет [Р-74]: экран показывает код причины и называет, чего нет и почему.
 * Значения из данных канала в слепке не хранятся — шаг показывает пометку и срок ссылки на полный снимок.
 */

/** Шаг R5.1 (разбор владельца, п. 5): SHADOW — запись удержана тенью: нейтрально, не «замечание» (тень — не внимание, спека 1.2) */
export type StepStatus = 'OK' | 'STOP' | 'WARN' | 'SKIPPED' | 'UNKNOWN' | 'SHADOW';
export type ItemOutcome = 'PASS' | 'FAIL' | 'SKIPPED' | 'NOT_RUN' | 'INFO';
export type TraceStepKey = 'SNAPSHOT' | 'SANITY' | 'ANCHORS' | 'STRATEGY' | 'GATE' | 'WRITE' | 'CHANNEL';

export interface TraceItem {
  label: string;
  value?: string;
  /** Шаг R6b: служебная подробность строки (номер версии записи, попытки) — мелко, после значения */
  detail?: string;
  outcome?: ItemOutcome;
  reason?: HumanReason;
}

export interface TraceStep {
  key: TraceStepKey;
  title: string;
  status: StepStatus;
  summary: string;
  items: TraceItem[];
  gaps: Gap[];
  /** Шаг 97 [Р-218]: шаг снимка раскрывается в таблицу конкурентов того момента и «кто подвинул цену» */
  competitors?: TraceCompetitors;
  /** Шаг R4 (трек R): счёт проверок станции — «12 of 12 passed», «7 of 9 passed, 2 skipped»; null — у станции нет проверок с исходом */
  tally: string | null;
  /** Шаг R4: станция раскрыта сразу — снимок конкурентов, решающая станция и отправка; остальные свёрнуты в строку */
  open: boolean;
  /** Шаг R4: решающая станция — пометка «deciding step»: станция отказа или блока, иначе стратегия */
  deciding: boolean;
}

/** Станция до раскладки шага R4 — счёт, раскрытие и решающая станция выводятся из всех станций вместе */
type RawStep = Omit<TraceStep, 'tally' | 'open' | 'deciding'>;

/** Шаг 97 [Р-218]: картина рынка в квитанции: строки — то, что канал назвал; наша строка подсвечена; подвинувшиеся помечены «было → стало» */
export interface TraceCompetitors {
  /** Одна фраза-повод сверху квитанции: «Triggered by Harbor Goods: $18.00 → $17.50»; null — никто не двигался или таблицы нет (срок хранения истёк) */
  trigger: string | null;
  rows: Array<{
    seller: string; sellerUrl: string | null; self: boolean; landed: string; fulfilment: string | null; buyBox: boolean | null; rating: string | null;
    move: 'UP' | 'DOWN' | 'APPEARED' | 'GONE' | null; was: string | null; landedKnown: boolean;
    /** Шаг 109 [Р-234]: цена с купоном, если купон был в снимке этого решения (того же вида, что цена строки); null — купона нет */
    coupon: string | null;
    /** Шаг 101 [Р-226]: строка не участвовала в расчёте — словами («excluded by your filter»); строка остаётся, приглушённой */
    excluded: string | null;
  }>;
  /** Шаг 101 [Р-226]: шапка фильтра «Compete with» — «considered 3 of 5 offers» и отдельно исключённые с неизвестным исполнением */
  filter: { head: string; unknown: string | null } | null;
  /** Правило таблиц 96.2: колонки из одного значения — подписью */
  columns: CompetitorColumns;
  /** Подпись таблицы: «никто не двигался» — только когда повода нет; сроки хранения — в строке квитанции внизу (шаг R4) */
  note: string | null;
  /** Шаг R4: сколько хранятся детали (или что срок истёк) — часть строки сроков внизу квитанции */
  retention: string;
}

export interface DecisionTrace {
  worldId: string;
  decisionId: string;
  unit: UnitRef | null;
  decidedAt: string;
  /** Шаг R4 (трек R, эталон WhyThisPrice): заголовок страницы — название товара; без предложения — «Why this price» */
  title: string;
  /** Шаг R4: строка под заголовком — «Why this price · витрина · время решения» (ссылка на страницу пола — рядом, у экрана) */
  subline: string;
  /** Шаг R4: оговорки о сроках хранения одной строкой внизу; null — оговаривать нечего (у решения не было снимка) */
  retention: string | null;
  headline: string;
  /** Шаг 137 (BUG-03): статус решения тем же словарём, что Protections и журнал решений — одно слово для одного случая */
  status: { code: PriceStatus; label: string; tone: Tone };
  /** Шаг 81: итоговая цена одобренного решения — та же сумма, что во фразе итога; экран показывает её крупно. У остальных — null */
  headlinePrice: string | null;
  /**
   * Шаг 214 (D-10): пометка рядом с ценой — у цены, удержанной тенью, «Not sent (shadow mode)», и цена тогда «было → стало (изменение)»: одна
   * крупная сумма читалась как цена в магазине. У остальных — null
   */
  headlineNote: string | null;
  tone: Tone;
  /** Р-73: опасное изменение, остановленное границей */
  dangerous: boolean;
  /**
   * Шаг 102 [Р-227]: решение в режиме распродажи — пилюля в заголовке и строка «пол ниже безубыточности на X за штуку; включил, когда,
   * записка». Пол и убыток — из объяснения решения (вечно), кто и зачем — из журнала режима
   */
  clearance: { pill: string; line: string } | null;
  steps: TraceStep[];
  gaps: Gap[];
  /**
   * Шаг 147 (#24, Р-254): кратко — повод, предложенная цена, решение Price Gate и судьба цены; те же сводки, что у станций. Доказательства
   * (станции) свёрнуты, кроме отказа, паузы и станции со статусом STOP — тогда раскрыты, и станция, которая решила, помечена
   */
  summary: TraceSummary;
}

export interface TraceSummary {
  /** Кто подвинул цену (фраза шага 97) или повод стратегии словами; null — у решения без слепка повода нет */
  trigger: string | null;
  /** Цена, изменение и причина стратегии (без слова «Proposed» — оно подпись строки); «оставить цену» — сводка станции; null — станции нет */
  proposed: string | null;
  /** Сводка станции Price Gate; у «без изменения» и без станции — прежняя фраза итога */
  decision: string;
  /** Подтверждение канала, если оно было, иначе станция отправки; удержание рамками Amazon — в той же строке */
  sending: string;
  /** Станция, которая решила: Price Gate у отказа и паузы, иначе первая со статусом STOP; null — решили все в порядке */
  decidedBy: TraceStepKey | null;
  /** Шаг R4 (трек R): «What decided it» — одна фраза; тон — красный у отказа и блока, иначе зелёный */
  decided: { text: string; tone: Tone };
  /** Станций с замечанием или остановкой — подпись свёрнутого блока говорит, что внутри есть на что посмотреть */
  remarks: number;
}

export interface DecisionListItem {
  decisionId: string;
  unit: UnitRef | null;
  decidedAt: string;
  outcome: string;
  tone: Tone;
  price: string;
  reason: string;
  dangerous: boolean;
  /** Шаг 100 (E): кто подвинул цену — короткий чип в колонке Reason; полная фраза — подсказкой */
  trigger: { chip: string; full: string } | null;
  /** Шаг 116 [Р-241]: сколько проверок схлопнуто: после этой строки (последняя строка единицы) или до неё; повторы — не строки журнала */
  checks: string | null;
}

const OUTCOME_TONE: Readonly<Record<string, Tone>> = { APPROVED: 'ok', NO_CHANGE: 'off', REJECTED: 'stop', HELD: 'warn' };
/** Тон итога квитанции. Шаг R1a (спека 1.2): удержанная тенью цена — тоном тени, не янтарным */
export function traceTone(lastWriteStatus: string | null, outcome: string): Tone {
  return lastWriteStatus === 'APPLIED' ? 'ok' : lastWriteStatus === 'SHADOW_HELD' ? 'shadow' : OUTCOME_TONE[outcome] ?? 'unknown';
}

const ANCHORS: ReadonlyArray<{ name: string; rule: string; failCodes: string[] }> = [
  { name: 'COST', rule: 'COST_ANCHOR', failCodes: ['PRICE_BELOW_COST_ANCHOR', 'PRICE_ABOVE_COST_ANCHOR'] },
  { name: 'INTERNAL', rule: 'INTERNAL_ANCHOR', failCodes: ['SNAPSHOT_INTERNAL_OUTLIER'] },
  { name: 'CROSS_CHANNEL', rule: 'CROSS_CHANNEL_ANCHOR', failCodes: ['CROSS_CHANNEL_MISMATCH'] },
  { name: 'HISTORY', rule: 'HISTORY_ANCHOR', failCodes: ['OUTSIDE_HISTORY_BAND'] },
];

const BOUND_STOPS = new Set(['BELOW_MIN_PRICE', 'BELOW_MARGIN_FLOOR', 'ABOVE_MAX_PRICE']);

/** Срок ссылки на полный снимок — 18 месяцев от решения [Р-38] */
function snapshotRefUntil(decidedAt: string): string {
  const d = new Date(decidedAt);
  d.setUTCMonth(d.getUTCMonth() + 18);
  return d.toISOString();
}

/** Слепок решения со справочниками мира; null — у решения слепка нет (NO_OP) */
export function explanationOf(world: StandWorld, d: ConsoleDecision): { value: ExpandedExplanation; gaps: ExplanationGap[] } | null {
  // Р-80: итог Gate, ссылки и столбцы intent — из строки решения, остальное — из слепка и справочников
  return d.explanation ? expandExplanation(d.explanation, explanationRowOf(d, d), { rulesets: world.state.explanationRulesets, strategies: world.state.strategies }) : null;
}

/** Причина решения без изменения цены — только код [Р-74] */
export function noChangeTitle(d: ConsoleDecision, m: Messages): string | null {
  return d.noChangeReason ? (m.titles as Record<string, string | undefined>)[d.noChangeReason] ?? d.noChangeReason : null;
}

function strategyOf(e: ExpandedExplanation): StrategyDefinition | null {
  const p = e.strategy.params as Record<string, unknown>;
  if (!e.strategy.type || e.strategy.version === null || e.strategy.strategyId === null) return null;
  const { deadbandMinor, currency: _currency, ...params } = p;
  return { strategyId: e.strategy.strategyId, version: e.strategy.version, params: params as unknown as StrategyParams, deadbandMinor: Number(deadbandMinor ?? 0) };
}

/**
 * Решение владельца после шага 97.1: возраст снимка на момент решения — в квитанции. Старше свежести стратегии (15 минут) снимок бывает
 * только у ступени подъёма «Win the Buy Box» при нашем Buy Box — так и сказано
 */
export function readingAgeText(observedAt: string, decidedAt: string, m: Messages): string {
  const seconds = Math.max(0, (Date.parse(decidedAt) - Date.parse(observedAt)) / 1000);
  const minutes = Math.floor(seconds / 60);
  return seconds > STRATEGY_STALENESS_SECONDS ? m.ui.trace.ageQuiet(minutes) : m.ui.trace.ageValue(minutes);
}

/** Шаг 97 [Р-218]: «кто подвинул цену» одной фразой — та же, что в квитанции и (коротко) в строке журнала цен */
export function triggerPhrase(view: CompetitorView | null | undefined, currency: string, m: Messages): string | null {
  const tr = view?.trigger;
  if (!tr) return null;
  const c = m.ui.trace.competitors;
  const seller = tr.seller ?? c.unnamedSeller;
  const money = (v: number | undefined) => m.money(v ?? null, currency);
  return tr.move === 'APPEARED' ? c.triggerAppeared(seller, money(tr.nowMinor))
    : tr.move === 'GONE' ? c.triggerGone(seller, money(tr.wasMinor))
      : c.trigger(seller, money(tr.wasMinor), money(tr.nowMinor));
}

/**
 * Шаг 97 [Р-218]: чип «продавец, стрелка, цена» без длинных предложений (правила читаемости 96.2); полная фраза — подсказкой. Шаг 100 (E):
 * один чип у строки записи и у строки решения журнала цен
 */
export function triggerChip(view: CompetitorView | null | undefined, currency: string, m: Messages): { chip: string; full: string } | null {
  const tr = view?.trigger;
  if (!tr) return null;
  const c = m.ui.trace.competitors;
  const seller = tr.seller ?? c.unnamedSeller;
  const price = tr.move === 'GONE' ? m.money(tr.wasMinor ?? null, currency) : m.money(tr.nowMinor ?? null, currency);
  return { chip: c.chip[tr.move](seller, price), full: triggerPhrase(view, currency, m)! };
}

/** Шаг 97 [Р-218], шаг 101 [Р-226]: таблица конкурентов квитанции — строки, пометки фильтра и его шапка */
export function traceCompetitors(d: ConsoleDecision, world: StandWorld, m: Messages, until: string | null = null): TraceCompetitors {
  const c = m.ui.trace.competitors;
  const view = d.competitorView ?? null;
  if (!view) return { trigger: null, rows: [], columns: competitorColumns([], m), note: null, retention: c.expired(until), filter: null };
  const scope = scopeById(world, d.writeScopeId);
  const channel = channelOf(world, scope?.channelAccountId ?? '');
  const channelName = (m.values as Record<string, string | undefined>)[channel] ?? channel;
  const money = (v: number | null | undefined) => (v === null || v === undefined ? null : m.money(v, view.currency));
  const rows = view.offers.map((o) => ({
      seller: o.self ? c.you : o.seller ?? c.unnamedSeller, self: o.self,
      // Шаг 107 [Р-232]: страница продавца — только из идентификатора канала
      sellerUrl: sellerLink({ channel, marketplace: scope?.marketplace ?? '', sellerRef: o.seller, self: o.self, demo: world.state.demo }),
      landed: money(o.landedMinor ?? o.priceMinor)!,
      fulfilment: o.fulfilment === 'CHANNEL' ? m.ui.competition.fulfilment.channel(channelName) : o.fulfilment === 'MERCHANT' ? m.ui.competition.fulfilment.merchant : null,
      buyBox: o.holdsBuyBox ?? null,
      rating: o.ratingPct !== undefined && o.ratingCount !== undefined ? m.ui.competition.rating(m.percentBp(Math.round(o.ratingPct * 100)), o.ratingCount) : null,
      move: o.move ?? null, was: money(o.wasMinor), landedKnown: o.landedMinor !== undefined && o.landedMinor !== null,
      excluded: o.excluded ? c.excluded[o.excluded] : null,
      coupon: o.couponMinor === undefined || o.couponMinor >= o.priceMinor ? null
        : money(o.couponMinor + (o.landedMinor !== undefined && o.landedMinor !== null ? o.landedMinor - o.priceMinor : 0)),
    }));
  // Шаг 101 [Р-226]: фильтр — по всему снимку, а не по строкам картины (картина — до 21 строки, снимок — сколько назвал канал)
  const f = view.filter;
  const filter = f ? {
    head: c.filterHead(m.ui.strategies.competeWithInline[f.competeWith], f.considered, f.total),
    unknown: f.unknown > 0 ? c.filterUnknown(f.unknown) : null,
  } : null;
  // Повод — одной фразой сверху квитанции; никто не двигался — так и сказано в подписи таблицы, а не наверху
  const trigger = triggerPhrase(view, view.currency, m);
  // Шаг R4: сроки хранения — строкой квитанции внизу; у таблицы — только «никто не двигался»
  return { trigger, rows, columns: competitorColumns(rows, m), note: trigger ? null : c.noTrigger, retention: c.kept(until), filter };
}

export function isDangerous(d: ConsoleDecision): boolean {
  return d.rejectionReason !== null && BOUND_STOPS.has(d.rejectionReason) && d.boundDeviationBp !== null && classifyBoundIntervention(d.boundDeviationBp) === 'DANGEROUS';
}

/** Р-154: решение приходит одним запросом по идентификатору — с горячим намерением и записями по нему, а не поиском по всем */
/**
 * Шаг 103 [Р-228]: стратегию решения назначило правило умолчания аккаунта — квитанция говорит это и называет человека, задавшего
 * умолчание, и когда (последняя строка журнала назначений единицы на момент решения — та же стратегия и версия)
 */
function assignedByRule(detail: DecisionDetail, def: StrategyDefinition | null, world: StandWorld, m: Messages): TraceItem[] {
  const a = detail.assignment;
  if (!a || a.source !== 'DEFAULT_RULE' || a.outcome !== 'ASSIGNED' || !a.rule) return [];
  // Решение — по той же стратегии и версии, что назначило правило (иначе стратегию сменили после него)
  if (!def || a.strategyId !== def.strategyId || a.version !== def.version) return [];
  const account = world.accounts.find((x) => x.channelAccountId === a.channelAccountId);
  const who = a.rule.setByName ?? (a.rule.setByEmail ? world.people?.[a.rule.setByEmail] ?? a.rule.setByEmail : m.ui.trace.someone);
  return [{ label: m.ui.trace.assignedHow, value: m.ui.trace.assignedByDefault(account ? accountLabel(account, m) : m.ui.trace.someAccount, who, m.when(a.rule.setAt)) }];
}

export function decisionTrace(world: StandWorld, detail: DecisionDetail, m: Messages): DecisionTrace {
  const d = detail.decision;
  const t = m.ui.trace;
  const scope = scopeById(world, d.writeScopeId);
  const currency = d.currency;
  const money = (v: number | null) => m.money(v, currency);
  /**
   * Шаг 68 (K11): суммы канала вечное объяснение не хранит [Р-85], а горячее намерение того же решения держит всю цепочку расчёта с ними
   * 3 дня [Р-28]. Пока оно есть, причина показывается с настоящими суммами (цена Buy Box, шаг, цель); у решения старше — текстом без
   * них. Сопоставление — по коду причины: цепочка намерения и слепок построены из одного расчёта
   */
  const fresh = new Map<string, Reason['params']>();
  for (const r of detail.intent ? [detail.intent.reason, ...detail.intent.explanation] : []) if (!fresh.has(r.code)) fresh.set(r.code, r.params);
  /**
   * Ревью шага 68, находка 1: причина Gate у цены из данных конкурента теряет в слепке предложенную цену и отклонение
   * (`COMPETITOR_RULE_DERIVED_KEYS`), а строка решения держит их 30 суток [Р-28] — это та же причина из тех же столбцов
   */
  if (!fresh.has(d.reason.code)) fresh.set(d.reason.code, d.reason.params);
  const say = (r: ExpandedReason | Reason) => {
    const withheld = 'withheld' in r ? r.withheld : [];
    const full = withheld.length > 0 ? fresh.get(r.code) : undefined;
    return describe(full ? { code: r.code, params: full } : r, m);
  };
  const stillWithheld = (r: ExpandedReason | null | undefined) => (r?.withheld.length ?? 0) > 0 && !fresh.has(r!.code);
  const expanded = explanationOf(world, d);
  const e = expanded?.value ?? null;
  const steps: RawStep[] = [];
  const gaps: Gap[] = [];
  const withheldSomewhere = (reasons: Array<ExpandedReason | null | undefined>) => reasons.some((r) => stillWithheld(r));
  if (expanded && expanded.gaps.length > 0) gaps.push(gap(m, 'EXPLANATION_DICTIONARY_MISSING'));
  const kept = noChangeTitle(d, m);

  if (!e && d.decisionClass === 'NO_OP' && kept) {
    // Р-74: только код причины; остальные шаги называют, почему их нет
    gaps.push(gap(m, 'NO_OP_NOT_EXPLAINED'));
    // Шаг 153 (#29): почему деталей нет — полной фразой у первой станции, у следующих — коротко: одна фраза не повторяется на экране
    for (const key of ['SNAPSHOT', 'SANITY', 'ANCHORS'] as const) steps.push({ key, title: t.titles[key], status: 'UNKNOWN', summary: key === 'SNAPSHOT' ? t.noOpNotExplained : t.notKept, items: [], gaps: [] });
    // Шаг 107 [Р-233]: пока горячее намерение того же решения живо (3 дня, Р-28), причина «без изменения» — фразой с суммами (у удержания
    // вне рамок канала — обе суммы); у решения старше — только код [Р-74]
    const why = d.noChangeReason && fresh.has(d.noChangeReason) ? describe({ code: d.noChangeReason, params: fresh.get(d.noChangeReason)! }, m) : null;
    steps.push({ key: 'STRATEGY', title: t.titles.STRATEGY, status: 'OK', summary: t.keep(kept), items: why ? [{ label: kept, reason: why }] : [], gaps: [] });
    steps.push({ key: 'GATE', title: t.titles.GATE, status: 'UNKNOWN', summary: t.notKept, items: [], gaps: [] });
  } else if (!e) {
    gaps.push(gap(m, 'NO_EXPLANATION'));
    steps.push({ key: 'SNAPSHOT', title: t.titles.SNAPSHOT, status: 'UNKNOWN', summary: t.noExplanation, items: [], gaps: [] });
  } else {
    // 1. Снимок
    if (!e.snapshot) {
      steps.push({ key: 'SNAPSHOT', title: t.titles.SNAPSHOT, status: 'SKIPPED', summary: t.snapshotNotUsed, items: [], gaps: [] });
    } else {
      // Шаг 93: источник — словами словаря; неизвестный — общими словами «данные конкурентов канала», код источника на экран не выходит.
      // Шаг 143: и КАК пришёл снимок — уведомление, опрос, отчёт канала; у демо — симулятор
      const source = snapshotSourceText(e.snapshot.source, world.state.demo === true, m);
      const ref = d.snapshotRef;
      // Шаг 97 [Р-218]: картина рынка решения живёт с ним 30 суток — тогда пробела «предложения того момента» нет
      const competitors = traceCompetitors(d, world, m, ref ? m.when(snapshotRefUntil(d.decidedAt)) : null);
      const stepGaps: Gap[] = d.competitorView ? [] : [gap(m, 'SNAPSHOT_CONTENT')];
      if (!ref) stepGaps.push(gap(m, 'SNAPSHOT_REF_EXPIRED'));
      steps.push({
        key: 'SNAPSHOT', title: t.titles.SNAPSHOT, status: 'OK',
        summary: t.snapshotSummary(source, ref ? m.when(ref.observedAt) : t.refExpired),
        items: [
          { label: t.source, value: source },
          { label: t.observed, value: ref ? m.when(ref.observedAt) : t.refExpired },
          ...(ref ? [{ label: t.readingAge, value: readingAgeText(ref.observedAt, d.decidedAt, m) }] : []),
          // Шаг R4: срок полного снимка («kept until …») — в строке сроков внизу квитанции, а не пунктом станции
        ],
        gaps: stepGaps,
        competitors,
      });
    }

    // 2–3. Проверка входов и якоря — только для цены из данных снимка
    if (e.snapshot) {
      const s = e.sanity;
      if (!s) {
        steps.push({ key: 'SANITY', title: t.titles.SANITY, status: 'UNKNOWN', summary: t.sanityMissing, items: [], gaps: [] });
        steps.push({ key: 'ANCHORS', title: t.titles.ANCHORS, status: 'UNKNOWN', summary: t.sanityMissing, items: [], gaps: [] });
      } else {
        const items: TraceItem[] = s.checks.map((c) => ({
          label: (m.ui.rules as Record<string, string | undefined>)[c.rule] ?? (m.titles as Record<string, string | undefined>)[c.rule]
            ?? (m.noteTitles as Record<string, string | undefined>)[c.rule] ?? c.rule,
          outcome: c.outcome,
          ...(c.detail ? { reason: say(c.detail) } : {}),
        }));
        for (const w of s.warnings) items.push({ label: t.warning, outcome: 'INFO', reason: say(w) });
        const sanityGaps = withheldSomewhere([...s.checks.map((c) => c.detail), ...s.warnings]) ? [gap(m, 'CHANNEL_VALUES_WITHHELD')] : [];
        steps.push({
          key: 'SANITY', title: t.sanityTitle(s.ruleset), status: s.warnings.length > 0 ? 'WARN' : 'OK',
          summary: t.sanityAccepted(s.checks.length, s.warnings.length), items, gaps: sanityGaps,
        });
        const anchorItems: TraceItem[] = ANCHORS.map((a) => {
          const label = (m.ui.rules as Record<string, string>)[a.rule]!;
          const failed = s.checks.find((c) => a.failCodes.includes(c.rule));
          if (failed) return { label, outcome: 'FAIL', ...(failed.detail ? { reason: say(failed.detail) } : {}) };
          const check = s.checks.find((c) => c.rule === a.rule);
          if (!check) return { label, outcome: 'NOT_RUN', value: t.anchorNotRun };
          if (check.outcome === 'SKIPPED') return { label, outcome: 'SKIPPED', ...(check.detail ? { reason: say(check.detail) } : {}) };
          return { label, outcome: s.anchorsUsed.includes(a.name) ? 'PASS' : 'INFO', ...(check.detail ? { reason: say(check.detail) } : { value: t.anchorPassed }) };
        });
        const used = s.anchorsUsed.map((a) => (m.values as Record<string, string | undefined>)[a] ?? a);
        steps.push({
          key: 'ANCHORS', title: t.titles.ANCHORS, status: used.length > 0 ? 'OK' : 'WARN',
          summary: used.length > 0 ? t.anchorsUsed(used.join(', ')) : t.noAnchor, items: anchorItems, gaps: [],
        });
      }
    }

    // 4. Стратегия — версия и параметры из слепка
    const st = e.strategy;
    const def = strategyOf(e);
    const label = strategyLabel(def, currency, m);
    const reason = say(st.reason);
    steps.push({
      key: 'STRATEGY', title: t.titles.STRATEGY, status: 'OK',
      summary: st.intentClass === 'CHANGED' ? t.proposed(money(st.proposedMinor), m.change(st.currentMinor, st.proposedMinor), reason.text) : t.keep(reason.text),
      items: [
        { label: t.strategy, value: `${label.label}${m.colon}${label.detail}` },
        ...assignedByRule(detail, def, world, m),
        { label: t.trigger, value: (m.ui.triggers as Record<string, string | undefined>)[st.trigger] ?? st.trigger },
        { label: t.before, value: money(st.currentMinor) },
        // Шаг 137 (INV-03): в распродаже пол распродажи заменяет нижнюю границу — строка называет его, иначе $14–$50 здесь и $10–$50 у Gate
        // читаются как противоречие
        { label: t.boundsAtStrategy, value: ((range: string, cl) => (cl ? t.boundsInClearance(range, money(Number(cl.params.floorMinor))) : range))(
          `${money(st.boundsAtStrategy.minMinor)} – ${money(st.boundsAtStrategy.maxMinor)}`, st.steps.find((r) => r.code === 'CLEARANCE_FLOOR') ?? null) },
        ...st.steps.map((r): TraceItem => ({ label: t.step, outcome: 'INFO', reason: say(r) })),
      ],
      gaps: withheldSomewhere([st.reason, ...st.steps]) ? [gap(m, 'CHANNEL_VALUES_WITHHELD')] : [],
    });

    // 5. Price Gate
    const g = e.gate;
    // Находка 8: порядок проверок — из профиля Gate справочника; нет профиля — порядок неизвестен, а не подставлен из кода
    const checkLabel = (c: string) => (m.ui.gateChecks as Record<string, string | undefined>)[c] ?? c;
    const gateItems: TraceItem[] = [
      ...g.checks.map((c): TraceItem => ({ label: checkLabel(c.check), outcome: c.passed ? 'PASS' : 'FAIL', ...(c.detail ? { reason: say(c.detail) } : {}) })),
      ...g.notRun.map((c): TraceItem => ({ label: checkLabel(c), outcome: 'NOT_RUN', value: t.notRun })),
      ...(g.profileKnown ? [] : [{ label: t.gateOrderUnknown, value: g.profile ?? '—' }]),
      { label: t.floor, value: money(g.floorMinor) },
      { label: t.ceiling, value: money(g.ceilingMinor) },
    ];
    if (g.minMarginBp !== null) gateItems.push({ label: t.minMargin, value: m.percentBp(g.minMarginBp) });
    if (g.fx) gateItems.push({ label: t.fx, value: m.ui.bounds.fxText(m.rate(g.fx.rateMicros), g.fx.quote, g.fx.rateDate, m.money(g.fx.sourceAmountMinor, g.fx.from), m.money(g.fx.convertedAmountMinor, g.fx.to), g.fx.rounding === 'UP') });
    if (g.boundDeviationBp !== null) {
      gateItems.push({ label: t.deviation, value: t.deviationValue(m.percentBp(g.boundDeviationBp), classifyBoundIntervention(g.boundDeviationBp) === 'DANGEROUS') });
    }
    if (e.context.priceStop) gateItems.push({ label: t.priceStop, value: t.priceStopValue(m.values[e.context.priceStop.scope], m.when(e.context.priceStop.stoppedAt)) });
    if (e.context.channelHalt) gateItems.push({ label: t.channelHalt, value: t.channelHaltValue(m.when(e.context.channelHalt.haltedAt)) });
    steps.push({
      key: 'GATE', title: t.titles.GATE,
      status: !g.profileKnown ? 'UNKNOWN' : g.outcome === 'APPROVED' || g.outcome === 'NO_CHANGE' ? 'OK' : g.outcome === 'HELD' ? 'WARN' : 'STOP',
      summary: say(g.reason).text, items: gateItems, gaps: [],
    });
  }

  // 6–7. Запись и подтверждение канала
  const writes = [...detail.writes].sort((a, b) => a.version - b.version);
  // Шаг 127 [Р-250] (П1): у предложения рамки Amazon без прочитанных значений — решение посчитано, а цена удержана и в бою (её не отправит адаптер)
  const boundsHeld: TraceItem | null = d.outcome === 'APPROVED' && scope && channelBoundsFacts(world, scope).state === 'NOT_READ'
    ? { label: t.channelBoundsHeld.label, value: t.channelBoundsHeld.text(m.when(channelBoundsFacts(world, scope).observedAt!)) } : null;
  // Шаг R1c (спека 1.4, п. 5): удержанное тенью — «Store price stays $X»: цена магазина — та, от которой считало намерение (3 дня, Р-28)
  steps.push(writeStep(d, writes, m, boundsHeld, detail.intent?.currentMinor ?? e?.strategy.currentMinor ?? null));
  steps.push(channelStep(world, d, writes, m));

  const last = writes[writes.length - 1];
  const status = (s: string) => (m.ui.writeStatus as Record<string, string | undefined>)[s] ?? s;
  /**
   * Шаг 193 (п. 1, проверка QA-A владельцем): тень снова пришла к цене, которую уже держит, — это не «цена осталась», а «уже предложено и
   * удержано тенью, в магазине — прежняя». Суммы — из горячего намерения (3 дня, Р-28): удержанная — параметр причины, цена магазина — та,
   * от которой считало намерение. Без намерения сумм нет, и фраза их не выдумывает
   */
  const noChangeCode = e ? e.strategy.reason.code : d.noChangeReason;
  const shadowProposed = (): string => {
    const heldMinor = fresh.get('SHADOW_ALREADY_PROPOSED')?.heldMinor;
    const storeMinor = detail.intent?.currentMinor ?? e?.strategy.currentMinor ?? null;
    return t.headlineShadowProposed(typeof heldMinor === 'number' ? money(heldMinor) : null, typeof storeMinor === 'number' ? money(storeMinor) : null);
  };
  const headline = d.outcome === 'APPROVED'
    ? last?.status === 'APPLIED' ? t.headlineApplied(money(d.finalMinor)) : last ? t.headlineApproved(money(d.finalMinor), status(last.status)) : t.headlineNoWrite(money(d.finalMinor))
    : d.outcome === 'NO_CHANGE' ? noChangeCode === 'SHADOW_ALREADY_PROPOSED' ? shadowProposed() : t.headlineNoChange(e ? say(e.strategy.reason).text : kept ?? say(d.reason).text)
      : say(e?.gate.reason ?? d.reason).text;
  const clearanceStep = [...(e?.strategy.steps ?? []), ...(detail.intent?.explanation ?? [])].find((r) => r.code === 'CLEARANCE_FLOOR') ?? null;
  const cl = detail.clearance ?? null;
  const clWho = cl ? cl.enabledByName ?? (cl.enabledByEmail ? world.people?.[cl.enabledByEmail] ?? cl.enabledByEmail : null)
    ?? (m.values[world.state.members.find((x) => x.membershipId === cl.enabledByMembershipId)?.role as keyof typeof m.values] ?? m.ui.common.noValue) : null;
  const clearance = clearanceStep || cl ? {
    pill: t.clearancePill,
    line: [clearanceStep ? say(clearanceStep).text : null, cl ? `${t.clearanceBy(clWho!, m.when(cl.enabledAt), cl.note)}.` : null].filter((x): x is string => x !== null).join(' '),
  } : null;
  const statusCode = decisionStatus(d, last?.status ?? null);
  /**
   * Шаг 214 (D-10): удержанная тенью цена в магазин не ушла — шапка говорит «$18.50 → $14.00 (−24.3%) · Not sent (shadow mode)». «Было» — цена
   * магазина, от которой считало решение: из слепка или горячего намерения (3 суток, Р-28); нет ни того, ни другого — только итог, без выдумки
   */
  const verdictOf = (): { headlinePrice: string | null; headlineNote: string | null } => {
    if (d.outcome !== 'APPROVED') return { headlinePrice: null, headlineNote: null };
    if (last?.status !== 'SHADOW_HELD') return { headlinePrice: money(d.finalMinor), headlineNote: null };
    const fromMinor = e?.strategy.currentMinor ?? detail.intent?.currentMinor ?? null;
    const change = typeof fromMinor === 'number' ? m.change(fromMinor, d.finalMinor) : null;
    return {
      headlinePrice: typeof fromMinor === 'number' ? `${money(fromMinor)} → ${money(d.finalMinor)}${change ? ` (${change})` : ''}` : money(d.finalMinor),
      headlineNote: t.verdictShadow,
    };
  };
  // Предложение — без слова «Proposed» (оно — подпись строки): цена, изменение и причина стратегии; «оставить цену» — сводкой станции
  const proposedShort = e && e.strategy.intentClass === 'CHANGED'
    ? ((change) => `${money(e.strategy.proposedMinor)}${change ? ` (${change})` : ''}${m.colon}${say(e.strategy.reason).text}`)(m.change(e.strategy.currentMinor, e.strategy.proposedMinor)) : null;
  const reasonText = e && e.strategy.intentClass === 'CHANGED' ? say(e.strategy.reason).text : null;
  const summary = traceSummary(steps, statusCode, headline, e ? ((m.ui.triggers as Record<string, string | undefined>)[e.strategy.trigger] ?? e.strategy.trigger) : null, proposedShort, reasonText, m);
  const unit = scope ? unitOf(world, scope, m) : null;
  const decidedAt = m.when(d.decidedAt);
  /**
   * Шаг R4 (трек R, спека «R4 Why this price»): три оговорки о сроках хранения — пункт «Full market snapshot (kept 18 months)», подпись
   * таблицы конкурентов и заметка «Competitor prices in older decisions» — одной строкой внизу; заметка уходит из «Good to know»
   */
  const allGaps = uniqueGaps([...gaps, ...steps.flatMap((s) => s.gaps)]);
  const withheld = allGaps.find((g) => g.code === 'CHANNEL_VALUES_WITHHELD');
  const retention = [steps.find((x) => x.key === 'SNAPSHOT')?.competitors?.retention ?? null, withheld?.why ?? null].filter((x): x is string => !!x).join(' ');
  /**
   * Шаг R4: решающая станция — та, что решила (отказ, блок, станция STOP), иначе стратегия. Раскрыты сразу — снимок конкурентов, решающая
   * станция и отправка; остальные свёрнуты в строку со счётом проверок. Содержимое свёрнутых — в разметке, ничего не удаляется
   */
  const deciding: TraceStepKey | null = summary.decidedBy ?? (steps.some((x) => x.key === 'STRATEGY') ? 'STRATEGY' : null);
  const laid: TraceStep[] = steps.map((x) => ({
    ...x, tally: tallyOf(x.items, m), deciding: x.key === deciding,
    open: x.key === 'SNAPSHOT' || x.key === 'WRITE' || x.key === deciding || x.key === summary.decidedBy,
  }));
  return {
    worldId: world.id, decisionId: d.decisionId, unit, decidedAt, headline,
    title: unit?.name ?? t.pageTitle,
    subline: [t.pageTitle, unit?.storefront.full ?? null, decidedAt].filter((x): x is string => !!x).join(' · '),
    retention: retention || null,
    status: { code: statusCode, label: m.ui.statuses[statusCode], tone: PRICE_STATUS_TONE[statusCode] },
    ...verdictOf(), clearance,
    tone: traceTone(last?.status ?? null, d.outcome), dangerous: isDangerous(d), steps: laid,
    gaps: allGaps.filter((g) => g.code !== 'CHANNEL_VALUES_WITHHELD'), summary,
  };
}

/** Шаг R4: счёт проверок станции по исходу пунктов; пункты-сведения (INFO, без исхода) не считаются */
function tallyOf(items: readonly TraceItem[], m: Messages): string | null {
  const checks = items.filter((i) => i.outcome !== undefined && i.outcome !== 'INFO');
  if (checks.length === 0) return null;
  const count = (o: ItemOutcome) => checks.filter((i) => i.outcome === o).length;
  return m.ui.trace.tally(count('PASS'), checks.length, count('SKIPPED') + count('NOT_RUN'), count('FAIL'));
}

/**
 * Шаг 147 (#24): краткий вид квитанции из её же станций — второго расчёта нет. Повод: кто подвинул цену (таблица конкурентов станции снимка),
 * иначе повод стратегии словами. Судьба цены: подтверждение канала, если оно было, иначе станция отправки; удержание рамками Amazon (шаг 127) —
 * та же строка. Отказ и пауза раскрывают доказательства на Price Gate; станция со статусом STOP раскрывает их на себе
 */
function traceSummary(steps: readonly RawStep[], status: PriceStatus, headline: string, triggerWord: string | null, proposed: string | null, reasonText: string | null, m: Messages): TraceSummary {
  const t = m.ui.trace;
  const at = (key: TraceStepKey) => steps.find((x) => x.key === key);
  const write = at('WRITE');
  const channel = at('CHANNEL');
  const held = write?.items.find((i) => i.label === t.channelBoundsHeld.label);
  const fate = channel && channel.status !== 'SKIPPED' ? channel.summary : write?.summary ?? t.nothingSent;
  const stopped = steps.find((x) => x.status === 'STOP')?.key ?? null;
  const decidedBy: TraceStepKey | null = status === 'REJECTED' || status === 'BLOCKED' ? (at('GATE') ? 'GATE' : stopped) : stopped;
  const trigger = at('SNAPSHOT')?.competitors?.trigger ?? triggerWord;
  /**
   * Шаг R4 (трек R): «What decided it» — одна фраза. Отказ, блок и станция STOP — сводка станции, которая решила, красным; «без изменения» —
   * фраза итога; иначе — повод (кто подвинул цену) и причина стратегии, зелёным
   */
  const sentence = (x: string) => { const y = x.trim(); const z = y.charAt(0).toUpperCase() + y.slice(1); return /[.!?…]$/.test(z) ? z : `${z}.`; };
  const decided: TraceSummary['decided'] = decidedBy !== null ? { text: at(decidedBy)?.summary ?? headline, tone: 'stop' }
    : status === 'NO_CHANGE' ? { text: headline, tone: 'ok' }
    : { text: [trigger, reasonText ?? at('STRATEGY')?.summary ?? headline].filter((x): x is string => !!x).map(sentence).join(' '), tone: 'ok' };
  return {
    trigger,
    proposed: proposed ?? at('STRATEGY')?.summary ?? null,
    // «Без изменения» — фраза итога («No change: …»): у решения без слепка станция Gate говорит лишь, что детали не хранятся
    decision: status === 'NO_CHANGE' ? headline : at('GATE')?.summary ?? headline,
    sending: held?.value ? `${fate}. ${held.value}` : fate,
    decidedBy,
    decided,
    remarks: steps.filter((x) => x.status === 'WARN' || x.status === 'STOP').length,
  };
}

/**
 * Шаг 175 (QA-A Testing 2.0, этап 4): в тени станция отправки не называется «Sending to your store» — цена не уходит в магазин: «Not sent —
 * shadow mode». Решение тени — последняя запись удержана тенью или записи нет, а решение помечено тенью (`price_decision.shadow`)
 */
export function writeTitleOf(d: Pick<ConsoleDecision, 'shadow'>, writes: readonly Pick<ConsoleWrite, 'status'>[], m: Messages): string {
  const last = writes[writes.length - 1];
  const shadow = last ? last.status === 'SHADOW_HELD' : d.shadow === true;
  return shadow ? m.ui.trace.titles.WRITE_SHADOW : m.ui.trace.titles.WRITE;
}

function writeStep(d: ConsoleDecision, writes: readonly ConsoleWrite[], m: Messages, boundsHeld: TraceItem | null = null, storeMinor: number | null = null): RawStep {
  const t = { ...m.ui.trace, titles: { ...m.ui.trace.titles, WRITE: writeTitleOf(d, writes, m) } };
  const money = (v: number) => m.money(v, d.currency);
  const status = (s: string) => (m.ui.writeStatus as Record<string, string | undefined>)[s] ?? s;
  if (writes.length === 0) {
    if (d.outcome !== 'APPROVED') return { key: 'WRITE', title: t.titles.WRITE, status: 'SKIPPED', summary: t.nothingSent, items: [], gaps: [] };
    return { key: 'WRITE', title: t.titles.WRITE, status: boundsHeld ? 'WARN' : 'UNKNOWN', summary: t.writeMissing, items: boundsHeld ? [boundsHeld] : [], gaps: [] };
  }
  const items: TraceItem[] = boundsHeld ? [boundsHeld] : [];
  for (const w of writes) {
    // Шаг R6b (разбор R5): строка начинается с цены и её судьбы; номер версии записи и попытки — подробностью, мелко
    items.push({ label: money(w.amountMinor), value: t.writeDetail(status(w.status), w.dispatchedAt ? m.when(w.dispatchedAt) : null), detail: t.writeMeta(w.version, w.attemptCount) });
    if (w.endReason) items.push({ label: t.endReason, outcome: 'INFO', reason: describe({ code: w.endReason, params: w.endParams }, m) });
  }
  const last = writes[writes.length - 1]!;
  // Шаг R5.1 (спека 1.2): удержанное тенью — нейтральным «held · shadow», как пилюля режима; рамки Amazon при удержании — по-прежнему замечание
  const st: StepStatus = (last.status === 'APPLIED' || last.status === 'ACCEPTED') && !boundsHeld ? 'OK'
    : last.status === 'SHADOW_HELD' && !boundsHeld ? 'SHADOW'
    : ['PENDING', 'DISPATCHED', 'FAILED', 'SUPERSEDED', 'SHADOW_HELD', 'APPLIED', 'ACCEPTED'].includes(last.status) ? 'WARN' : 'STOP';
  const summary = last.status === 'SHADOW_HELD' ? storeMinor !== null ? t.shadowStore(money(storeMinor)) : t.shadowStoreUnknown : `${money(last.amountMinor)}: ${status(last.status)}`;
  return { key: 'WRITE', title: t.titles.WRITE, status: st, summary, items, gaps: [] };
}

function channelStep(world: StandWorld, d: ConsoleDecision, writes: readonly ConsoleWrite[], m: Messages): RawStep {
  const t = m.ui.trace;
  const last = writes[writes.length - 1];
  const money = (v: number) => m.money(v, d.currency);
  const items: TraceItem[] = world.state.divergenceCases
    .filter((c) => c.writeScopeId === d.writeScopeId && c.status === 'OPEN')
    .map((c) => ({ label: t.divergence, outcome: 'INFO' as const, reason: describe({ code: 'DIVERGENCE_CASE_OPENED', params: { observedMinor: c.observedMinor, expectedMinor: c.expectedMinor, currency: d.currency } }, m) }));
  // Шаг 153 (#29): «ничего не отправлено» говорит станция отправки; станции канала — ждать нечего
  if (!last) return { key: 'CHANNEL', title: t.titles.CHANNEL, status: 'SKIPPED', summary: d.outcome === 'APPROVED' ? t.replyNotShown : t.noReply, items, gaps: [] };
  switch (last.status) {
    case 'APPLIED': {
      // Р-190 (находка 9 ревью шага 49): подтверждено только нашей записью у канала — продавец видит это словами, а не «подтверждено»
      const own: TraceItem[] = last.confirmedByOwnRecord ? [{ label: m.ui.ownRecordConfirmation, outcome: 'INFO' }] : [];
      return { key: 'CHANNEL', title: t.titles.CHANNEL, status: items.length ? 'WARN' : 'OK', summary: t.channelApplied(money(last.amountMinor), m.when(last.acceptedAt)), items: [...items, ...own], gaps: [] };
    }
    case 'ACCEPTED': return { key: 'CHANNEL', title: t.titles.CHANNEL, status: 'WARN', summary: t.channelAccepted(money(last.amountMinor), m.when(last.acceptedAt)), items, gaps: [] };
    case 'DISPATCHED': return { key: 'CHANNEL', title: t.titles.CHANNEL, status: 'WARN', summary: t.channelWaiting(m.when(last.dispatchedAt)), items, gaps: [] };
    case 'NOT_APPLIED': return { key: 'CHANNEL', title: t.titles.CHANNEL, status: 'STOP', summary: t.channelNotApplied, items, gaps: [] };
    default: return { key: 'CHANNEL', title: t.titles.CHANNEL, status: 'SKIPPED', summary: t.channelNotConfirmed((m.ui.writeStatus as Record<string, string | undefined>)[last.status] ?? last.status), items, gaps: [] };
  }
}

export interface DecisionListView {
  items: DecisionListItem[];
  page: PageInfo;
  /** Шаг 96: начало периода отрезано буфером решений (30 дней) */
  clipped: boolean;
  /** Шаг 96 (Б11): поиск по мере ввода — сколько предложений нашлось и по скольким отфильтрован список */
  search: { total: number; shown: number } | null;
}

/**
 * Шаг 34 [Р-136, Р-151]: список решений отдаётся СТРАНИЦЕЙ. Демо-тенант показал, чего не видел ни один наполненный мир:
 * 150 включённых предложений дают 13 500 решений за три часа — 5,8 МБ одним ответом, а за сутки вышло бы за предел экрана
 * (8 МБ) в разы. Строки страницы собираются только для показанного: объяснение и текст причины — самое дорогое здесь.
 */
export function decisionListView(world: StandWorld, page: DecisionPage, query: ListQuery, m: Messages, clipped = false, search: { total: number; shown: number } | null = null): DecisionListView {
  // Р-154: страницу и итог отдаёт база; здесь — только строки показанного
  return { items: decisionItems(world, page.items, m), page: pageInfo(query, page.total, m), clipped, search };
}

export function decisionItems(world: StandWorld, decisions: readonly ConsoleDecision[], m: Messages): DecisionListItem[] {
  return decisions.map((d) => {
    const scope = scopeById(world, d.writeScopeId);
    const e = explanationOf(world, d)?.value ?? null;
    const reason = d.outcome === 'NO_CHANGE' && e ? e.strategy.reason : e?.gate.reason ?? d.reason;
    const kept = !e ? noChangeTitle(d, m) : null;
    return {
      decisionId: d.decisionId, unit: scope ? unitOf(world, scope, m) : null, decidedAt: m.when(d.decidedAt),
      // Шаг 137 (BUG-03, INV-02): статус строки — словарём статусов; одобренное в тени — «Held in shadow mode», а не «Approved», будто цена ушла
      outcome: m.ui.statuses[decisionStatus(d)], tone: PRICE_STATUS_TONE[decisionStatus(d)],
      // Находка 15: у NO_OP нет слепка — цена из столбца решения (предложенная цена intent) [Р-80]
      price: m.money(d.finalMinor ?? d.proposedMinor, d.currency), reason: kept ?? describe(reason, m).text, dangerous: isDangerous(d),
      trigger: triggerChip(d.competitorView, d.currency, m),
      checks: (d.noChangeLive?.repeats ?? 0) > 0 ? m.ui.trace.checkedSince(d.noChangeLive!.repeats, m.when(d.noChangeLive!.lastEvaluatedAt))
        : (d.repeatsBefore ?? 0) > 0 ? m.ui.trace.checkedBefore(d.repeatsBefore!) : null,
    };
  });
}
