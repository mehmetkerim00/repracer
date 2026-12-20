import { classifyBoundIntervention } from '@repracer/pricing-model';
import type { InterventionSlice } from '@repracer/pricing-pipeline';
import { describe, type HumanReason } from './explain.ts';
import type { Messages } from './i18n/index.ts';
import type { ReasonEffectCode } from './i18n/shape.ts';
import type { ExportRef } from './export-ref.ts';
import { explanationOf } from './trace.ts';
import type { PriceStatus } from './statuses.ts';
import { gap, scopeById, unitOf, type Gap, type StandWorld, type Tone, type UnitRef } from './world.ts';

/**
 * Экран C: что остановили границы и другие рубежи. Р-73: «опасное» — отклонённое Gate с отклонением от границы больше 10 %.
 * Шаг 137 (BUG-03): статус строки — из одного словаря (`statuses.ts`). «Adjusted to limit» — только цель стратегии, поставленная на
 * границу (цена стала равна ей); отказ Gate — «Rejected» при любом отклонении (до шага отказ до 10 % назывался «corrected», и сводка его
 * так считала, хотя цена не менялась); паузы, остановки, перепроверка при отправке и отклонённые снимки — «Blocked».
 */

export type RejectedKind = 'GATE' | 'STRATEGY_CAP' | 'WRITE_RECHECK' | 'STOP' | 'INPUT' | 'HALT';

export interface ReasonEffect { text: string; action: 'COST' | null }

/** Действие продавца по причине: нет себестоимости — добавить её; опоздавшие данные — ничего */
const EFFECT_ACTION: Readonly<Record<ReasonEffectCode, ReasonEffect['action']>> = { OUT_OF_ORDER: null, NO_PLAUSIBILITY_ANCHOR: 'COST' };
const effectOf = (code: string, m: Messages): ReasonEffect | null =>
  (Object.hasOwn(EFFECT_ACTION, code) ? { text: m.reasonEffects[code as ReasonEffectCode], action: EFFECT_ACTION[code as ReasonEffectCode] } : null);

export interface RejectedItem {
  kind: RejectedKind;
  tone: Tone;
  at: string;
  unit: UnitRef | null;
  productRef: string | null;
  proposed: string | null;
  current: string | null;
  change: string | null;
  limit: string | null;
  /**
   * Шаг 96.2: цена, которая получилась: у поправки границей — сама граница, у отказа и остановки — прежняя цена (она осталась). Вместе с
   * `current` и `proposed` — одна история цены строки: «было → хотела стратегия → стало»
   */
  set: string | null;
  deviation: string | null;
  /** Шаг 137: статус строки — тем же словарём, что журнал решений и квитанция */
  status: PriceStatus;
  /** Р-73: отказ Gate больше 10 % за границей — опасное изменение (только у REJECTED) */
  dangerous: boolean;
  reason: HumanReason;
  /**
   * Шаг R7 (решение владельца): что случилось с ценой и нужно ли действие — строкой под причиной; `COST` — действие «добавьте себестоимость»,
   * ссылкой на страницу предложения. У причин без такой строки — null
   */
  effect: ReasonEffect | null;
  decisionId: string | null;
  /** Шаг 102 [Р-227]: пол (безубыточность или пол маржи) выше потолка — цены предложения заморожены; своя категория счётчиков */
  floorAboveCeiling?: boolean;
  /** Шаг 104 [Р-229]: сырьё строки — только для выгрузки */
  ref?: ExportRef;
}

export interface RejectedView {
  worldId: string;
  headline: string;
  summary: { dangerous: number; adjusted: number; rejected: number; unresolvable: number; floorAboveCeiling: number; limiterHolds: number; stops: number; inputRejects: number; halts: number };
  groups: Array<{ code: string; title: string; count: number }>;
  items: RejectedItem[];
  gaps: Gap[];
}

const BOUND_REJECTIONS = new Set(['BELOW_MIN_PRICE', 'BELOW_MARGIN_FLOOR', 'ABOVE_MAX_PRICE']);
const LIMITERS = new Set(['STEP_LIMIT', 'CHANGE_RATE_LIMIT']);

/** Окно отчёта: неделя. Раньше отчёт шёл по всему буферу решений (30 дней) — и по всем «без изменения» ради их отсева */
export const REJECTED_WINDOW_DAYS = 7;

/**
 * Р-154: отчёт строится по СРЕЗУ ВМЕШАТЕЛЬСТВ окна (`interventions`): решения не «без изменения», намерения с целью на
 * границе, записи, остановленные перепроверкой, отклонённые снимки. Девять из десяти решений сюда не попадают ещё в базе.
 */
export function rejectedView(world: StandWorld, slice: InterventionSlice, m: Messages, opts: { refs?: boolean } = {}): RejectedView {
  const ref = (r: ExportRef) => (opts.refs ? { ref: r } : {});
  const { state } = world;
  const r = m.ui.rejected;
  const rows: Array<RejectedItem & { sortAt: string }> = [];

  const hotIntents = new Map(slice.intents.map((i) => [i.intentId, i]));
  for (const d of slice.decisions) {
    const scope = scopeById(world, d.writeScopeId);
    const unit = scope ? unitOf(world, scope, m) : null;
    const money = (v: number | null | undefined) => m.money(v ?? null, d.currency);
    const e = explanationOf(world, d)?.value ?? null;
    // Цель стратегии поставлена на границу — «Adjusted to limit» (шаг 137). Цель выводит цену конкурента и в слепке не хранится
    // [Р-85]: берётся из горячего intent (3 дня, данные канала); intent уже удалён — цели нет, экран это показывает
    const hot = hotIntents.get(d.intentId) ?? null;
    for (const step of e?.strategy.steps ?? []) {
      if (step.code !== 'CAPPED_AT_MIN_PRICE' && step.code !== 'CAPPED_AT_MAX_PRICE' && step.code !== 'CAPPED_AT_MARGIN_FLOOR' && step.code !== 'CAPPED_AT_CLEARANCE_FLOOR') continue;
      const hotTarget = hot?.explanation.find((x) => x.code === step.code)?.params.targetMinor;
      const target = typeof hotTarget === 'number' ? hotTarget : null;
      const bound = Number(step.code === 'CAPPED_AT_MIN_PRICE' ? step.params.minMinor : step.code === 'CAPPED_AT_MARGIN_FLOOR' || step.code === 'CAPPED_AT_CLEARANCE_FLOOR' ? step.params.floorMinor : step.params.maxMinor);
      rows.push({
        kind: 'STRATEGY_CAP', tone: 'progress', at: m.when(d.decidedAt), sortAt: d.decidedAt, unit, productRef: null,
        proposed: money(target), current: money(e!.strategy.currentMinor), change: target === null ? null : m.change(e!.strategy.currentMinor, target),
        limit: step.code === 'CAPPED_AT_MIN_PRICE' ? r.limitMin(money(bound)) : step.code === 'CAPPED_AT_MARGIN_FLOOR' ? r.limitFloor(money(bound))
          : step.code === 'CAPPED_AT_CLEARANCE_FLOOR' ? r.limitClearance(money(bound)) : r.limitMax(money(bound)),
        set: money(bound), deviation: null, status: 'ADJUSTED_TO_LIMIT', dangerous: false, reason: describe(step, m), effect: null, decisionId: d.decisionId,
        ...ref({ at: d.decidedAt, currency: d.currency, was: e!.strategy.currentMinor, wanted: target, set: bound, bound, deviationBp: null }),
      });
    }
    if (d.outcome !== 'REJECTED' && d.outcome !== 'HELD') continue;
    const code = d.rejectionReason ?? d.reason.code;
    // Предложенная цена — столбец горячего решения (30 дней); в развёрнутом слепке ядра у цены из данных конкурентов её нет [Р-85]
    const proposed = d.proposedMinor ?? e?.strategy.proposedMinor ?? null;
    const params = d.reason.params;
    const isBound = BOUND_REJECTIONS.has(code);
    // Р-73: опасное — отказ Gate больше 10 % за границей. Шаг 137: отказ в пределах 10 % — тоже «Rejected», а не поправка: цена не менялась
    const dangerous = d.outcome === 'REJECTED' && isBound && d.boundDeviationBp !== null && classifyBoundIntervention(d.boundDeviationBp) === 'DANGEROUS';
    rows.push({
      kind: code === 'PRICING_STOPPED' ? 'STOP' : 'GATE',
      tone: dangerous ? 'stop' : d.outcome === 'HELD' ? 'warn' : isBound ? 'progress' : 'stop',
      at: m.when(d.decidedAt), sortAt: d.decidedAt, unit, productRef: null,
      proposed: proposed === null ? null : money(proposed), current: e ? money(e.strategy.currentMinor) : null,
      change: e && proposed !== null ? m.change(e.strategy.currentMinor, proposed) : null,
      limit: code === 'BELOW_MIN_PRICE' ? r.limitMin(money(params.minMinor as number))
        : code === 'BELOW_MARGIN_FLOOR' ? r.limitFloor(money(params.floorMinor as number))
          : code === 'ABOVE_MAX_PRICE' ? r.limitMax(money(params.maxMinor as number)) : null,
      // отказ Gate и остановка — цена осталась прежней
      set: e ? money(e.strategy.currentMinor) : null,
      ...(code === 'BOUND_UNRESOLVABLE' && params.cause === 'MARGIN_FLOOR_ABOVE_MAX_PRICE' ? { floorAboveCeiling: true } : {}),
      deviation: d.boundDeviationBp === null ? null : m.percentBp(d.boundDeviationBp),
      // Ревью шага 68, находка 1: причина Gate — из строки решения (полные параметры, 30 суток), а не из слепка без сумм
      status: d.outcome === 'HELD' ? 'BLOCKED' : 'REJECTED', dangerous,
      reason: describe(!e || e.gate.reason.code === d.reason.code ? d.reason : e.gate.reason, m), effect: null, decisionId: d.decisionId,
      ...ref({ at: d.decidedAt, currency: d.currency, was: e ? e.strategy.currentMinor : null, wanted: proposed, set: e ? e.strategy.currentMinor : null,
        bound: Number.isSafeInteger(code === 'BELOW_MIN_PRICE' ? params.minMinor : code === 'BELOW_MARGIN_FLOOR' ? params.floorMinor : code === 'ABOVE_MAX_PRICE' ? params.maxMinor : null)
          ? Number(code === 'BELOW_MIN_PRICE' ? params.minMinor : code === 'BELOW_MARGIN_FLOOR' ? params.floorMinor : params.maxMinor) : null,
        deviationBp: d.boundDeviationBp }),
    });
  }

  for (const w of slice.endedWrites) {
    const scope = scopeById(world, w.writeScopeId);
    rows.push({
      kind: w.endReason === 'PRICING_STOPPED' ? 'STOP' : 'WRITE_RECHECK', tone: 'stop', at: m.when(w.createdAt), sortAt: w.createdAt,
      unit: scope ? unitOf(world, scope, m) : null, productRef: null, proposed: m.money(w.amountMinor, w.currency),
      current: scope ? m.money(scope.currentPriceMinor, scope.currency) : null, change: scope ? m.change(scope.currentPriceMinor, w.amountMinor) : null,
      limit: null, set: scope ? m.money(scope.currentPriceMinor, scope.currency) : null, deviation: null, status: 'BLOCKED', dangerous: false,
      reason: describe({ code: w.endReason!, params: w.endParams }, m), effect: null, decisionId: w.decisionId,
      ...ref({ at: w.createdAt, currency: w.currency, was: scope ? scope.currentPriceMinor : null, wanted: w.amountMinor, set: scope ? scope.currentPriceMinor : null, bound: null, deviationBp: null }),
    });
  }

  for (const s of slice.rejectedSnapshots) {
    // Шаг 67 (OQ-248): у мира выбранных единиц первую единицу каталога по ключу снимка называет база
    const keyed = world.catalogFacts?.keyed;
    const scope = keyed
      ? (() => { const k = keyed.find((x) => x.marketplace === s.key.marketplace && x.channelProductRef === s.key.channelProductRef && x.condition === s.key.condition); return k ? scopeById(world, k.writeScopeId) : undefined; })()
      : state.scopes.find((x) => x.marketplace === s.key.marketplace && x.channelProductRef === s.key.channelProductRef && x.condition === s.key.condition);
    rows.push({
      kind: s.verdict === 'HALT_CHANNEL' ? 'HALT' : 'INPUT', tone: 'stop', at: m.when(s.receivedAt), sortAt: s.receivedAt,
      unit: scope ? unitOf(world, scope, m) : null, productRef: r.productRef(s.key.marketplace, s.key.channelProductRef),
      proposed: null, current: null, change: null, limit: null, set: null, deviation: null, status: 'BLOCKED', dangerous: false,
      reason: describe({ code: s.reasonCode, params: s.details }, m), effect: effectOf(s.reasonCode, m), decisionId: null,
      ...ref({ at: s.receivedAt, currency: null, was: null, wanted: null, set: null, bound: null, deviationBp: null }),
    });
  }

  rows.sort((a, b) => Date.parse(b.sortAt) - Date.parse(a.sortAt));
  const items: RejectedItem[] = rows.map(({ sortAt: _sortAt, ...item }) => item);
  const dangerous = items.filter((i) => i.dangerous).length;
  const adjusted = items.filter((i) => i.status === 'ADJUSTED_TO_LIMIT').length;
  const rejected = items.filter((i) => i.status === 'REJECTED').length;
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.reason.code, (counts.get(i.reason.code) ?? 0) + 1);

  return {
    worldId: world.id,
    headline: r.headline(adjusted, rejected, dangerous),
    summary: {
      dangerous, adjusted, rejected,
      unresolvable: items.filter((i) => i.reason.code === 'BOUND_UNRESOLVABLE' && !i.floorAboveCeiling).length,
      // Шаг 102 [Р-227]: пол выше потолка — цены заморожены законно, но продавцу видно и названо отдельно, а не «границы не вычисляются»
      floorAboveCeiling: items.filter((i) => i.floorAboveCeiling).length,
      limiterHolds: items.filter((i) => LIMITERS.has(i.reason.code)).length,
      stops: items.filter((i) => i.kind === 'STOP').length,
      inputRejects: items.filter((i) => i.kind === 'INPUT').length,
      halts: state.halts.length,
    },
    groups: [...counts].map(([code, count]) => ({ code, title: (m.titles as Record<string, string | undefined>)[code] ?? code, count })).sort((a, b) => b.count - a.count),
    items,
    gaps: slice.truncated ? [gap(m, 'INTERVENTIONS_TRUNCATED')] : [],
  };
}
