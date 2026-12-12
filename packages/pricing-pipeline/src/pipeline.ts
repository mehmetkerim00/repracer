import { randomUUID } from 'node:crypto';
import type {
  AdapterCallContext,
  AdapterLogger,
  AlertSink,
  ChannelAdapter,
  CompetitorQuery,
  CompetitorReadResult,
  CompetitorSnapshot,
  CompetitorSourceDescriptor,
  FieldWrite,
  IdentifiedObservation,
  InboundDelivery,
  InboundResult,
  Instant,
  WriteOutcome,
} from '@repracer/channel-port';
import { DEFAULT_SCHEDULED_RECOMPUTE_SECONDS, waitingForBudget as waitForChannelBudget } from '@repracer/channel-port';
import { assessShift, DEFAULT_SANITY_CONFIG, evaluateSnapshot, SANITY_RULESET, type AnchorName, type SanityCheck, type SanityConfig } from '@repracer/input-sanity';
import { decide, GATE_PROFILE, repricingWarnings, resolveMarginFloor, validateRepricingEnablement } from '@repracer/price-gate';
import {
  buildCompetitorView,
  holderByViewShare,
  withCompetitorFilter,
  buildExplanation,
  isCompetitorDerived,
  RAISE_AFTER,
  sellerActionFor,
  summarizeSanity,
  type AcceptedSnapshot,
  type SanitySummary,
  type AlarmClass,
  type PriceDecisionDraft,
  type PriceIntentDraft,
  type Reason,
  type StrategyDefinition,
  type TriggerType,
  type CompetitorView,
} from '@repracer/pricing-model';
import { competeWithOf, notEvaluatedIntent, runStrategy, strategyAvailability, type EngineInput } from '@repracer/strategy-engine';
import { channelRefusal, writeAlertCode, type DispatchStep, type WriteDispatcher } from '@repracer/write-dispatcher';
import { noChangeStateOf, repeatsNoChange } from './no-change.ts';
import { planPollingTiers } from './polling.ts';
import { FEE_EXPIRY_WARNING_DAYS, PIPELINE_WRITE_FIELD, type ClearanceEnded, type FeeExpiryNotice, type FloorRaiseAfter, type FloorRaiseCandidate, type PriceScopeContext, type ResumeScopeResult } from './store.ts';
import { listingNotBuyableAlerts } from './listing-status.ts';
import { comparedValue, DEFAULT_LOSS_GRACE_SECONDS, LOSS_GRACE_BASIS, reconcile, type HeldState } from './reconciliation.ts';
import type {
  HaltSampleObservation,
  InboundNotificationEntry,
  NotificationLossCheck,
  NotificationLossVerdict,
  SnapshotDelivery,
  CommittedDecision,
  DecisionToCommit,
  DispatchRecorded,
  EvaluationCommit,
  HaltInfo,
  PricingStore,
  ProductKey,
  DiscoveryStop,
  ScopeEvaluationContext,
  SnapshotOutcome,
  SnapshotRef,
  StopRecord,
  StopRelease,
  StopResult,
} from './store.ts';

/**
 * Сквозной путь решения о цене:
 *   событие → снимок → контекст одним чтением → проверка входов [Р-49, Р-50] → стратегия → Price Gate [Р-43, Р-44]
 *   → одна транзакция: снимок, intent, решение, запись с закреплённой версией контекста [Р-54] → адаптер канала → итог.
 * Р-59: не больше трёх транзакций на оценку. Изменился контекст — откат и повтор всей оценки; алерты и журнал —
 * только после успешной фиксации, чтобы повторы их не дублировали.
 */

export type Stage = 'SANITY' | 'SCOPE' | 'STRATEGY' | 'GATE' | 'COMMIT' | 'WRITE_RECHECK' | 'DISPATCH_PLAN' | 'DISPATCH';

export interface StageRecord {
  stage: Stage;
  outcome: string;
  reason?: Reason;
}

/**
 * Шаг 73 (ревью, находка 1): переоценку по запросу базы [Р-209, Р-210] нужно повторить — решение не зафиксировано (сбой фиксации,
 * смена контекста до последней попытки), оценка пропущена бюджетом правок или Gate удержал цену остановкой человеком, недоверием
 * каналу или частотой изменений. Отказ перепроверки пола базой при фиксации — суждение (алерт поднят), повторять его нечего
 */
export function floorRaiseRetryable(r: ScopeReport): boolean {
  if (r.stages.some((s) => s.stage === 'COMMIT' && (s.outcome === 'ERROR' || s.outcome === 'BOUNDS_CHANGED'))) return true;
  if (r.stages.some((s) => s.stage === 'SCOPE' && s.outcome === 'SKIPPED' && s.reason?.code === 'WRITE_EDIT_BUDGET_EXHAUSTED')) return true;
  const held = r.decision?.rejectionReason;
  // Шаг 74 [Р-212]: пауза лестницы — запрос ждёт следующей ступени, и её объяснение сохраняет повод (ревью шага 74, находка 7 по Р-212)
  if (r.intent?.reason.code === 'LADDER_PACED') return true;
  return held === 'PRICING_STOPPED' || held === 'CHANNEL_DISTRUSTED' || held === 'CHANGE_RATE_LIMIT';
}

export interface ScopeReport {
  writeScopeId: string;
  stages: StageRecord[];
  intentId?: string;
  intent?: PriceIntentDraft;
  decisionId?: string;
  decision?: PriceDecisionDraft;
  channelWriteId?: string;
  dispatch?: WriteOutcome;
  /** Шаги диспетчера, которому единица передана после итога записи [Р-64] */
  queue?: DispatchStep[];
  /** Сколько раз оценка повторена из-за смены контекста решения */
  boundsRetries?: number;
  /** Шаг 116 [Р-241]: состояние единицы то же, что у прошлой строки журнала: строки нет, счётчик живой строки вырос */
  noChangeRepeated?: boolean;
  /** Р-212 (шаг 74): решение — первая ступень лестницы к полу; после фиксации — уведомление владельцу */
  ladderStart?: {
    writeScopeId: string; offer: string; marketplace: string; currentMinor: number; floorMinor: number; steps: number; stepLimitBp: number;
    paceMinutes: number; currency: string;
  };
}

export interface SnapshotReport {
  marketplace: string;
  channelProductRef: string;
  condition: string;
  verdict: 'ACCEPT' | 'REJECT' | 'HALT_CHANNEL';
  reason?: Reason;
  alarmClass?: AlarmClass;
  warnings: Reason[];
  anchorsUsed: AnchorName[];
  /** Оценённый снимок — основание решения («почему эта цена», шаг 11) */
  snapshot?: CompetitorSnapshot;
  /** Все правила проверки входов: прошло, отклонено, пропущено — с пояснением */
  sanityChecks?: SanityCheck[];
  /** Версия набора правил проверки входов */
  ruleset?: string;
  divergenceCaseId?: string;
  engineInvocations: number;
  scopes: ScopeReport[];
  /** OQ-171: уведомление записано в журнал в транзакции снимка или оказалось повтором (ничего не записано) */
  notification?: 'RECORDED' | 'DUPLICATE';
  /** Р-121: итог сверки снимка опроса */
  reconciliation?: ReconciliationKind;
}

/** Превью стратегии до сохранения (шаг 21): что предложила бы стратегия и что решил бы Gate, без фиксации */
export interface StrategyPreview {
  writeScopeId: string;
  evaluatedAt: Instant;
  snapshotObservedAt: Instant | null;
  currentPriceMinor: number | null;
  currency: string;
  stages: StageRecord[];
  intent?: PriceIntentDraft;
  decision?: PriceDecisionDraft;
  /** Даёт ли канал данные, которые нужны стратегии [Р-39] */
  availability: ReturnType<typeof strategyAvailability>;
}

export interface HaltReviewReport {
  haltId: string;
  /** MANUAL_ONLY — канал не даёт выборки, остановку снимает только человек [Р-119] */
  outcome: 'RELEASED' | 'SAMPLE_FAILED' | 'NO_SAMPLE' | 'MANUAL_ONLY';
  sampleSize: number;
  failedCount: number;
  failures: Array<{ channelProductRef: string; reason: string }>;
  snapshots: SnapshotReport[];
}

export interface PollOptions {
  delivery?: 'POLL' | 'PUSH_FETCH';
  reconcile?: { graceSeconds?: number };
  /**
   * Шаг 195.3 (P0-15) [Р-259]: товары окна, прочитанные по запросу уведомления без подписи (ключ — витрина|товар|состояние): снимок — PUSH_FETCH и с прежним
   * состоянием не сверяется — уведомление пришло, а проверка потери открылась бы ложно
   */
  requested?: ReadonlySet<string>;
}

/** Р-121: итог сверки опроса */
export interface ReconciliationReport { matched: number; diverged: number; noBaseline: number; notNewer: number; uncovered: number; rejected: number; logged: number; failed: number }
export type ReconciliationKind = 'MATCH' | 'DIVERGED' | 'NO_BASELINE' | 'NOT_NEWER' | 'UNCOVERED' | 'REJECTED';
/** Шаг 115 [Р-121]: сколько молчания журнала уведомлений считается «подписки нет»: дольше проверка потери — ложная тревога, а не страховка */
const NOTIFICATIONS_FLOW_WINDOW_SECONDS = 7 * 86_400;

const RECONCILIATION_KEYS: Record<ReconciliationKind, keyof ReconciliationReport> = {
  MATCH: 'matched', DIVERGED: 'diverged', NO_BASELINE: 'noBaseline', NOT_NEWER: 'notNewer', UNCOVERED: 'uncovered', REJECTED: 'rejected',
};
const emptyReconciliation = (): ReconciliationReport => ({ matched: 0, diverged: 0, noBaseline: 0, notNewer: 0, uncovered: 0, rejected: 0, logged: 0, failed: 0 });

export interface PipelineDeps {
  store: PricingStore;
  adapter: ChannelAdapter;
  alerts: AlertSink;
  logger: AdapterLogger;
  now: () => Instant;
  /**
   * OQ-216 (шаг 35): пауза до `retryAt`, когда канал или клиентский бюджет адаптера просят подождать. По умолчанию —
   * настоящая; мир на виртуальных часах передаёт свою, двигающую время (иначе бюджет, считающий по этим часам, не
   * восполнится никогда).
   */
  sleep?: (ms: number) => Promise<void>;
  sanityConfig?: Partial<SanityConfig>;
  /** Сколько раз повторять оценку при смене контекста решения */
  maxBoundsRetries?: number;
  /**
   * Диспетчер записей [Р-64]. Путь решения сам отправляет только захваченную им запись; если после её итога в очереди ждёт
   * запись другой оценки, единица передаётся диспетчеру в этом же процессе. Без диспетчера такую запись отправит
   * экземпляр, получивший событие scope.write.v1, или обход.
   */
  dispatcher?: Pick<WriteDispatcher, 'dispatchScope'>;
}

const MAX_BOUNDS_RETRIES = 3;

type Effect =
  | { kind: 'alert'; code: string; severity: 'WARNING' | 'CRITICAL'; details: Record<string, string | number | boolean | null> }
  | { kind: 'log'; level: 'INFO' | 'WARN'; code: string; message: string; details: Record<string, string | number | boolean | null> };

interface ScopeEvaluation {
  report: ScopeReport;
  toCommit: DecisionToCommit | null;
  /** Шаг 116 [Р-241]: оценка повторила последнюю строку журнала единицы: строки нет, растёт счётчик живой строки */
  repeat?: { writeScopeId: string; at: Instant };
  invoked: number;
}


export function createPricingPipeline(deps: PipelineDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  /** OQ-216: ожидание клиентского бюджета — общее правило порта, а не своя копия у каждого, кто ходит в канал */
  const waitingForBudget = <T>(ctx: AdapterCallContext, call: () => Promise<T>): Promise<T> =>
    waitForChannelBudget(ctx, call, { now: deps.now, sleep });

  const { store, adapter, alerts, logger } = deps;
  const massShift = { ...DEFAULT_SANITY_CONFIG.massShift, ...deps.sanityConfig?.massShift };
  const shift = { windowSeconds: massShift.windowSeconds, minFactor: massShift.minFactor };
  const maxRetries = deps.maxBoundsRetries ?? MAX_BOUNDS_RETRIES;

  const alertBase = (ctx: AdapterCallContext) => ({ tenantId: ctx.tenantId, channelAccountId: ctx.channelAccountId, correlationId: ctx.correlationId });
  const emit = async (ctx: AdapterCallContext, effects: readonly Effect[]) => {
    for (const e of effects) {
      if (e.kind === 'alert') await alerts.raise({ ...alertBase(ctx), code: e.code, severity: e.severity, details: e.details as Record<string, string | number | boolean> });
      else logger.log({ level: e.level, code: e.code, message: e.message, correlationId: ctx.correlationId, tenantId: ctx.tenantId, channelAccountId: ctx.channelAccountId, details: e.details });
    }
  };

  /** Стратегия и Gate по одной единице записи — без обращений к хранилищу */
  function evaluateScope(
    sc: ScopeEvaluationContext, snapshot: AcceptedSnapshot | null, trigger: { type: TriggerType; sourceEventId?: string },
    now: Instant, effects: Effect[], stages: StageRecord[],
    source: { snapshotRef: SnapshotRef | null; sanity: SanitySummary | null; view?: CompetitorView | null },
    raise: { after: FloorRaiseAfter | null } = { after: null },
    purpose: 'COMMIT' | 'PREVIEW' = 'COMMIT',
  ): ScopeEvaluation {
    const { scope, bounds } = sc;
    const report: ScopeReport = { writeScopeId: scope.writeScopeId, stages };
    if (scope.pricingMode !== 'ENGINE' || !scope.strategy) {
      stages.push({ stage: 'SCOPE', outcome: 'SKIPPED', reason: { code: 'SCOPE_NOT_ENGINE', params: { mode: scope.pricingMode } } });
      return { report, toCommit: null, invoked: 0 };
    }
    /**
     * Шаг 196.1 (D-04, решение владельца 2026-12-13) [Р-115]: у предложения Amazon Automate Pricing, и единица заблокирована (обнаружением — 0245,
     * или записью в бою) — две автоматики на одну цену не работают: движок её не оценивает, решений и удержаний Gate нет ни в тени, ни в бою.
     * Продавец видит причину на предложении; блок снимает человек (Resume)
     */
    if (sc.automatePricingBlocked) {
      stages.push({ stage: 'SCOPE', outcome: 'SKIPPED', reason: { code: 'SCOPE_NOT_ACTIVE', params: { status: scope.status, mode: scope.pricingMode,
        blockedByErrorCode: 'CHANNEL_REPRICER_ACTIVE', blockedSince: sc.blocking?.since ?? null, action: sellerActionFor('CHANNEL_REPRICER_ACTIVE') } } });
      return { report, toCommit: null, invoked: 0 };
    }
    // Шаг 53: бюджет правок последней записи ещё не обновился — решение уйти некуда, и оно не создаётся (ни ядра, ни записи, ни алерта)
    if (sc.budgetExhausted) {
      stages.push({ stage: 'SCOPE', outcome: 'SKIPPED', reason: { code: 'WRITE_EDIT_BUDGET_EXHAUSTED', params: { source: 'CHANNEL',
        ...(sc.budgetExhausted.resetsAt ? { resetsAt: sc.budgetExhausted.resetsAt } : {}), ...(sc.budgetExhausted.budgetDay ? { budgetDay: String(sc.budgetExhausted.budgetDay).slice(0, 10) } : {}) } } });
      return { report, toCommit: null, invoked: 0 };
    }
    if (bounds.min.status !== 'RESOLVED' || bounds.max.status !== 'RESOLVED') {
      const bound = bounds.min.status !== 'RESOLVED' ? 'min' : 'max';
      const cause = bounds.min.status !== 'RESOLVED' ? bounds.min.cause : (bounds.max as { cause: string }).cause;
      stages.push({ stage: 'STRATEGY', outcome: 'SKIPPED', reason: { code: 'BOUND_UNRESOLVABLE', params: { bound, cause } } });
      effects.push({ kind: 'alert', code: 'PRICING_BOUND_UNRESOLVABLE', severity: 'CRITICAL', details: { writeScopeId: scope.writeScopeId, bound, cause } });
      return { report, toCommit: null, invoked: 0 };
    }
    // Р-207: стратегия встаёт на пол маржи и поднимает до него цену ниже пола — тем же расчётом, что у Gate; невычислимый пол
    // стратегии не передаётся, и отказ с причиной даёт Gate
    const margin = resolveMarginFloor(sc.cost, sc.guardrails.minMarginBp, scope.currency, sc.costUnavailableCause ?? null);
    // Шаг 102 [Р-227]: режим распродажи — пол распродажи заменяет весь пол; безубыточность — только для квитанции («−$6.12 за штуку»)
    const clearance = sc.clearance ?? null;
    const breakEven = clearance ? resolveMarginFloor(sc.cost, 0, scope.currency, sc.costUnavailableCause ?? null) : null;
    const engineInput: EngineInput = {
      writeScope: { writeScopeId: scope.writeScopeId, currency: scope.currency, basis: scope.basis },
      strategy: scope.strategy,
      snapshot,
      cost: sc.cost,
      bounds: {
        minMinor: bounds.min.amountMinor, maxMinor: bounds.max.amountMinor,
        marginFloor: margin.kind === 'OK' ? { amountMinor: margin.floorMinor, minMarginBp: margin.minMarginBp, source: margin.source } : null,
        clearance: clearance ? { floorMinor: clearance.floorMinor, breakEvenMinor: breakEven?.kind === 'OK' ? breakEven.floorMinor : null } : null,
      },
      // Р-208: подъём к полу больше предела шага — лестницей; Р-209…Р-211: повод переоценки без наблюдения конкурентов
      stepLimitBp: sc.guardrails.maxStepChangeBp,
      raiseAfter: raise.after,
      // Р-212: ступень лестницы — не чаще периода планового пересчёта канала, откуда бы ни пришла оценка
      ladderPace: { lastStepAt: scope.lastLadderStepAt ?? null, paceSeconds: adapter.descriptor?.scheduledRecomputeSeconds ?? DEFAULT_SCHEDULED_RECOMPUTE_SECONDS },
      // Шаг 97 [Р-219]: подъём «Win the Buy Box» — не чаще того же периода; после потери — пауза
      creep: scope.creep ?? null,
      // Шаг 107 [Р-233]: цена вне рамок, заданных продавцом в канале, не уходит (кроме движения к рамкам и распродажи ниже Min канала)
      channelBounds: sc.channelBounds ?? null,
      currentPriceMinor: scope.currentPriceMinor,
      // Р-171: в тени сравнение идёт и с уже удержанным предложением — иначе оно повторялось бы на каждом опросе
      ...(scope.shadowLastProposedMinor === null || scope.shadowLastProposedMinor === undefined ? {} : { shadowLastProposedMinor: scope.shadowLastProposedMinor }),
      now,
      trigger,
    };
    const result = runStrategy(engineInput);
    const notEvaluated = result.kind === 'NOT_EVALUATED';
    if (notEvaluated) {
      stages.push({ stage: 'STRATEGY', outcome: 'NOT_EVALUATED', reason: result.reason });
      // Предпросмотр показывает «не рассчитано» как есть. Неверные границы — своё состояние с алертом, а журнал — про решения о цене (решение владельца, Р-241)
      if (purpose === 'PREVIEW' || result.reason.code === 'BOUNDS_INVALID') return { report, toCommit: null, invoked: 1 };
    }
    // Шаг 116 [Р-241]: «не рассчитано» — решение «без изменения» со своей причиной, чтобы продавец видел, почему цена стоит
    const intent = notEvaluated ? notEvaluatedIntent(engineInput, result.reason) : result.intent;
    const decision = decide({
      intent,
      scope: {
        writeScopeId: scope.writeScopeId, currency: scope.currency, basis: scope.basis, pricingMode: scope.pricingMode, status: scope.status,
        channelHalt: sc.channelHalt, channelDistrust: sc.channelDistrust, priceStop: sc.priceStop, blocking: sc.blocking,
      },
      bounds,
      guardrails: sc.guardrails,
      cost: sc.cost,
      costUnavailableCause: sc.costUnavailableCause ?? null,
      changesInLastHour: sc.changesInLastHour,
      clearance: clearance ? { floorMinor: clearance.floorMinor } : null,
      now,
    });
    // Шаг 102 [Р-227]: решение называет строку включения — база сверяет её (своя единица, действует) и держит пол решения по ней
    decision.clearanceChangeId = clearance ? clearance.changeId : null;
    // Под остановкой «не рассчитано» строки не пишет: у остановки свой экран, а отказ Gate на каждое чтение ушёл бы в вечное ядро
    if (notEvaluated && decision.outcome !== 'NO_CHANGE') return { report, toCommit: null, invoked: 1 };
    decision.repeatsBefore = scope.noChange?.repeats ?? 0;
    // Р-74: у решения NO_OP слепка и ссылки на снимок нет — только код причины. Остальные решения — слепок в том же
    // решении и той же транзакции фиксации [Р-68]; повторяющиеся части — ссылками на справочники [Р-75]
    const noChange = decision.decisionClass === 'NO_OP';
    const usesSnapshot = !noChange && isCompetitorDerived(intent.ruleCode) && source.snapshotRef !== null;
    if (noChange) {
      decision.explanation = null;
      decision.gateProfile = null;
      decision.sanityRuleset = null;
      decision.noChangeReason = intent.reason.code;
    } else {
      // Р-80: слепок без данных, которые решение хранит столбцами; ссылки на справочники — столбцы
      const built = buildExplanation({
        snapshot: usesSnapshot ? { source: source.snapshotRef!.source } : null,
        sanity: usesSnapshot ? source.sanity : null,
        intent, decision, minMarginBp: sc.guardrails.minMarginBp, channelHalt: sc.channelHalt, channelDistrust: sc.channelDistrust, priceStop: sc.priceStop,
      }, GATE_PROFILE);
      decision.explanation = built.explanation;
      decision.gateProfile = built.gateProfile;
      decision.sanityRuleset = built.sanityRuleset;
    }
    if (!notEvaluated) stages.push({ stage: 'STRATEGY', outcome: intent.intentClass, reason: intent.reason });
    stages.push({ stage: 'GATE', outcome: decision.outcome, reason: decision.reason });
    report.intent = intent;
    report.decision = decision;
    /**
     * Шаг 116 [Р-241]: то же состояние, что у последней строки журнала, и суточный пульс не наступил — строки нет, намерения нет, удержания пола нет, алерта нет: растёт
     * счётчик живой строки. Запрос на переоценку отвечает строкой всегда: иначе его спрашивали бы снова. Цена конкурента в состояние не входит, иначе схлопывание мертво
     */
    const noChangeState = noChange ? noChangeStateOf(intent, decision) : null;
    if (noChangeState !== null && purpose === 'COMMIT' && raise.after === null && repeatsNoChange(scope.noChange, noChangeState, now)) {
      report.noChangeRepeated = true;
      return { report, toCommit: null, repeat: { writeScopeId: scope.writeScopeId, at: now }, invoked: 1 };
    }
    /**
     * Р-212: первая ступень лестницы (ступеней за сутки не было) — уведомление владельцу «подъём к полу X → Y, ~N ступеней»; поднимается
     * после фиксации и только если запись не удержана тенью: в тени цена на витрине не движется
     */
    // Старт — ступень не от цены, до которой дошла прошлая БОЕВАЯ ступень за сутки: продолжение лестницы начинается с цены своей прошлой
    // ступени, а новая лестница — с другой (вторая лестница тех же суток, первая боевая после тени — ревью шага 74, находка 2 по Р-212)
    const continues = scope.lastLadderStepFinalMinor !== null && scope.lastLadderStepFinalMinor !== undefined && scope.lastLadderStepFinalMinor === decision.ladderFromMinor;
    if (decision.outcome === 'APPROVED' && decision.ladderFromMinor !== null && decision.ladderFromMinor !== undefined && !continues
        && intent.reason.code === 'RAISED_TOWARD_FLOOR') {
      const p = intent.reason.params as { currentMinor: number; floorMinor: number; stepsLeft: number; stepLimitBp: number };
      report.ladderStart = {
        // Подпись — название товара или SKU продавца (как K10 консоли), а не код единицы канала; витрину словами добавит письмо
        writeScopeId: scope.writeScopeId, offer: scope.productTitle ?? scope.productSku ?? scope.externalUnitId, marketplace: scope.marketplace, currentMinor: p.currentMinor,
        floorMinor: p.floorMinor, steps: p.stepsLeft + 1, stepLimitBp: p.stepLimitBp, currency: scope.currency,
        paceMinutes: Math.round((adapter.descriptor?.scheduledRecomputeSeconds ?? DEFAULT_SCHEDULED_RECOMPUTE_SECONDS) / 60),
      };
    }
    if (decision.alert) {
      effects.push({ kind: 'alert', code: decision.alert.code, severity: decision.alert.severity, details: { writeScopeId: scope.writeScopeId, reason: decision.reason.code,
        // Шаг 102 [Р-227]: «пол выше потолка» — письмо называет предложение и что сделать (поднять потолок или включить распродажу)
        ...(decision.reason.code === 'BOUND_UNRESOLVABLE' && typeof decision.reason.params.cause === 'string'
          ? { cause: decision.reason.params.cause, offer: scope.productTitle ?? scope.productSku ?? scope.externalUnitId, marketplace: scope.marketplace } : {}) } });
    }
    // Шаг 97 [Р-218]: картина рынка — там же, где ссылка на снимок: цена из данных конкурентов и решение не «без изменения» (0187).
    // Шаг 101 [Р-226]: картина общая для товара, фильтр «Compete with» — у стратегии предложения: исключённые строки помечены, счёт — по снимку
    const view = usesSnapshot && snapshot ? withCompetitorFilter(source.view ?? null, snapshot.offers, competeWithOf(scope.strategy.params)) : null;
    return { report, toCommit: { context: sc, intent, decision, snapshotRef: usesSnapshot ? source.snapshotRef : null, competitorView: view, noChangeState }, invoked: 1 };
  }

  /** Отправка записей, уже переведённых в отправку транзакцией фиксации; итог — третья транзакция */
  async function dispatchCommitted(ctx: AdapterCallContext, committed: CommittedDecision, report: ScopeReport): Promise<void> {
    report.intentId = committed.intentId;
    report.decisionId = committed.decisionId;
    /**
     * Р-212: старт лестницы — один раз на лестницу, только у записи, которая пойдёт в канал: не в тени и не с исчерпанным бюджетом.
     * Уведомление поднимается ПОСЛЕ фиксации, а не внутри неё, осознанно (шаг 75, ревью шага 74, находка 11):
     *  - уведомлять можно только о ступени, которая пойдёт в канал; тень и бюджет решает транзакция фиксации, и путь знает их из её
     *    итога — до фиксации уведомлять не о чем;
     *  - приёмник алертов — отдельный порт со своим соединением (база ролью доставки, журнал процесса), в транзакцию фиксации он не входит,
     *    и его сбой не должен откатывать решение о цене: цена важнее письма;
     *  - цена потери — процесс умер между фиксацией и этой строкой: лестница идёт дальше без уведомления о старте (следующая ступень —
     *    продолжение, а не новый старт). Ступени при этом видны на экранах и в «почему эта цена»; вреда цене нет
     */
    if (report.ladderStart && committed.heldInShadow !== true && !committed.endedUnsent) {
      await alerts.raise({ ...alertBase(ctx), code: 'PRICE_LADDER_STARTED', severity: 'WARNING', details: report.ladderStart });
    }
    const write = committed.write;
    if (!write) {
      // Р-169: тень — своя причина с готовым текстом DE/EN, а не «ждёт впереди идущей записи» (находка 7 ревью шага 41)
      if (committed.heldInShadow === true) {
        report.stages.push({ stage: 'DISPATCH_PLAN', outcome: 'HELD_IN_SHADOW', reason: { code: 'WRITE_HELD_IN_SHADOW', params: {} } });
        return;
      }
      // Р-19, Р-163: бюджет правок в базе исчерпан при создании записи — решение сохранено, запись завершена без отправки (как диспетчер).
      // Шаг 119 (P0-09): так же — база закрыта для боевых записей (QA): причина своя, алерт тот же «не отправлено»
      if (committed.endedUnsent) {
        const ended = committed.endedUnsent;
        report.channelWriteId = ended.channelWriteId;
        report.stages.push({ stage: 'DISPATCH_PLAN', outcome: ended.status, reason: ended.reason as Reason });
        // Шаг 64 (ревью шага 63, находка 7): имя алерта — тем же помощником, что у диспетчера; путь решения пишет только цену
        await alerts.raise({ ...alertBase(ctx), code: writeAlertCode(PIPELINE_WRITE_FIELD, 'notSent'), severity: 'CRITICAL', details: {
          writeScopeId: committed.writeScopeId, channelWriteId: ended.channelWriteId, reason: ended.reason.code, status: ended.status } });
        return;
      }
      if (committed.pendingWriteId) {
        report.channelWriteId = committed.pendingWriteId;
        report.stages.push({ stage: 'DISPATCH_PLAN', outcome: 'QUEUED_BEHIND_IN_FLIGHT', reason: { code: 'WRITE_QUEUED_BEHIND_IN_FLIGHT', params: {} } });
      }
      return;
    }
    report.channelWriteId = write.channelWriteId;
    report.stages.push({ stage: 'WRITE_RECHECK', outcome: 'PASS' });
    const plan = await adapter.planDispatch(ctx, [write]);
    for (const rejected of plan.rejected) {
      const outcome: WriteOutcome = { channelWriteId: rejected.channelWriteId, status: 'REJECTED', error: rejected.error };
      report.dispatch = outcome;
      report.stages.push({ stage: 'DISPATCH_PLAN', outcome: 'REJECTED', reason: channelRefusal(rejected.error) as Reason });
      await handOff(ctx, write.writeScope.writeScopeId, await store.recordDispatch(ctx.tenantId, write, outcome, deps.now(), adapter.descriptor?.writeRetry), report);
    }
    for (const batch of plan.batches) {
      report.stages.push({ stage: 'DISPATCH_PLAN', outcome: 'PLANNED' });
      const res = await adapter.dispatch(ctx, batch);
      /**
       * Р-189 (E-22): своя отправка пути решения — одна запись, итога пакета разных SKU у неё не бывает; если адаптер его всё же сообщил,
       * он идёт в хранилище тем же путём, что у диспетчера. Сбой записи итога не роняет отправку.
       */
      if (res.ebayBatchOutcome) {
        try {
          await store.recordEbayBatchOutcome(ctx.tenantId, ctx.channelAccountId, res.ebayBatchOutcome.multiSkuAccepted);
        } catch (error) {
          await alerts.raise({ ...alertBase(ctx), code: 'EBAY_BATCH_OUTCOME_NOT_RECORDED', severity: 'WARNING', details: {
            channelAccountId: ctx.channelAccountId, multiSkuAccepted: res.ebayBatchOutcome.multiSkuAccepted, errorCode: String((error as { code?: unknown }).code ?? 'UNKNOWN') } });
        }
      }
      for (const outcome of res.outcomes) {
        report.dispatch = outcome;
        report.stages.push({
          stage: 'DISPATCH', outcome: outcome.status,
          ...(outcome.status === 'ACCEPTED' ? {} : { reason: channelRefusal(outcome.error) as Reason }),
        });
        const recorded = await store.recordDispatch(ctx.tenantId, write, outcome, deps.now(), adapter.descriptor?.writeRetry);
        // Р-116 на первой отправке: синхронный канал применил запись сразу, сверки диспетчером не будет (ревью шага 22, находка 1)
        if (outcome.status === 'ACCEPTED' && outcome.appliedImmediately) await checkBasis(ctx, write, outcome.observation, report);
        await handOff(ctx, write.writeScope.writeScopeId, recorded, report);
      }
    }
  }

  /** Цена покупателя против отправленной; расхождение на ставку НДС — остановка витрины хранилищем [Р-116], как диспетчер */
  async function checkBasis(ctx: AdapterCallContext, write: FieldWrite, observation: IdentifiedObservation | undefined, report: ScopeReport): Promise<void> {
    if (write.value.field !== 'PRICE' || !observation) return;
    const price = observation.effectivePrice ?? (observation.value.field === 'PRICE' ? observation.value.price : null);
    if (!price || price.currency !== write.value.price.currency || price.amountMinor === write.value.price.amountMinor) return;
    const distrust = await store.checkPriceBasis(ctx.tenantId, write, price.amountMinor, deps.now());
    if (!distrust) return;
    report.stages.push({ stage: 'DISPATCH', outcome: 'CHANNEL_DISTRUSTED', reason: distrust.reason as Reason });
    await alerts.raise({ ...alertBase(ctx), code: 'PRICING_CHANNEL_DISTRUSTED', severity: 'CRITICAL', details: {
      writeScopeId: write.writeScope.writeScopeId, channelWriteId: write.channelWriteId, distrustId: distrust.distrustId, distrustReason: 'PRICE_BASIS_MISMATCH',
      basisError: String(distrust.reason.params.basisError ?? ''), vatRateBp: Number(distrust.reason.params.vatRateBp ?? 0),
    } });
  }

  /** Единица освободилась, а в очереди ждёт запись другой оценки — отправку продолжает диспетчер [Р-64] */
  async function handOff(ctx: AdapterCallContext, writeScopeId: string, recorded: DispatchRecorded, report: ScopeReport): Promise<void> {
    // Те же алерты, что у диспетчера (afterRecorded): до шага 21 отказ канала «нужен человек» на пути решения блокировал единицу молча —
    // симулятор с лимитом правок (K-05) это показал
    const blockedCode = (recorded.reason as { params?: Record<string, unknown> } | null)?.params?.code;
    const details = { writeScopeId, channelWriteId: report.channelWriteId ?? '', reason: recorded.reason?.code ?? 'UNKNOWN',
      // Р-115: продавец видит, что именно у оффера в канале, а не только «заблокировано»
      ...(typeof blockedCode === 'string' ? { code: blockedCode } : {}) };
    if (recorded.scopeBlocked) {
      await alerts.raise({ ...alertBase(ctx), code: writeAlertCode(PIPELINE_WRITE_FIELD, 'scopeBlocked'), severity: 'CRITICAL', details });
    } else if (recorded.status === 'DISCARDED_STALE' || recorded.status === 'BUDGET_EXHAUSTED' || recorded.status === 'NOT_APPLIED') {
      // Шаг 52 (п. 8): исчерпанный бюджет правок — ожидаемое ограничение канала, значение уйдёт после смены суток витрины: WARNING (дайджест)
      // Путь решения пишет только цену; количество (CRITICAL) — диспетчер (ревью шага 52, находка 3)
      await alerts.raise({ ...alertBase(ctx), code: writeAlertCode(PIPELINE_WRITE_FIELD, 'notSent'), severity: recorded.status === 'BUDGET_EXHAUSTED' ? 'WARNING' : 'CRITICAL', details: { ...details, status: recorded.status } });
    }
    if (!deps.dispatcher || !recorded.queuedWaiting) return;
    const dispatched = await deps.dispatcher.dispatchScope(ctx.tenantId, writeScopeId);
    report.queue = [...(report.queue ?? []), ...dispatched.steps];
  }

  /**
   * Фиксация с повтором при смене контекста. build — одна попытка оценки: читает контекст и строит то, что фиксировать.
   * После последней неудачной попытки фиксируется только снимок (без решений), чтобы проекция конкурентов не отставала.
   */
  async function commitWithRetry<T extends { commit: EvaluationCommit; effects: Effect[]; reports: ScopeReport[] }>(
    ctx: AdapterCallContext, build: () => Promise<T>,
  ): Promise<{ attempt: T; committed: CommittedDecision[]; rejectedSnapshotId: string | null; divergenceCaseId: string | null } | 'DUPLICATE_NOTIFICATION' | null> {
    for (let attempt = 1; ; attempt++) {
      const built = await build();
      let result;
      try {
        result = await store.commitEvaluation(ctx.tenantId, built.commit);
      } catch (error) {
        for (const r of built.reports) if (r.decision) r.stages.push({ stage: 'COMMIT', outcome: 'ERROR' });
        await emit(ctx, [{ kind: 'alert', code: 'PRICING_COMMIT_FAILED', severity: 'CRITICAL', details: { error: String((error as Error).message).slice(0, 300) } }]);
        return null;
      }
      // OQ-171: уведомление уже обработано — транзакция откатана, ничего не записано
      if (result.status === 'DUPLICATE_NOTIFICATION') return 'DUPLICATE_NOTIFICATION';
      if (result.status === 'COMMITTED') {
        if (attempt > 1) for (const r of built.reports) if (r.decision) r.boundsRetries = attempt - 1;
        return { attempt: built, committed: result.decisions, rejectedSnapshotId: result.rejectedSnapshotId, divergenceCaseId: result.divergenceCaseId };
      }
      const report = built.reports.find((r) => r.writeScopeId === result.writeScopeId);
      if (attempt < maxRetries) continue;
      const conflict = result.reason.code === 'BOUNDS_VERSION_CHANGED';
      if (report) {
        report.boundsRetries = attempt;
        report.stages.push(conflict
          ? { stage: 'COMMIT', outcome: 'BOUNDS_CHANGED', reason: { code: 'BOUNDS_VERSION_CHANGED', params: { ...result.reason.params, attempt } } }
          : { stage: 'WRITE_RECHECK', outcome: 'BLOCKED', reason: result.reason });
      }
      const effects: Effect[] = [conflict
        ? { kind: 'alert', code: 'PRICING_COMMIT_CONFLICT', severity: 'WARNING', details: { writeScopeId: result.writeScopeId, attempts: attempt } }
        : { kind: 'alert', code: 'PRICE_WRITE_BLOCKED_BY_RECHECK', severity: 'CRITICAL', details: { writeScopeId: result.writeScopeId, reason: result.reason.code } }];
      // Снимок без решений: его проверка от контекста решения не зависит
      let fallback = null;
      if (built.commit.snapshot) {
        const snapshotOnly = await store.commitEvaluation(ctx.tenantId, { ...built.commit, decisions: [] });
        if (snapshotOnly.status === 'DUPLICATE_NOTIFICATION') return 'DUPLICATE_NOTIFICATION';
        if (snapshotOnly.status === 'COMMITTED') fallback = snapshotOnly;
      }
      await emit(ctx, [...built.effects.filter((e) => e.kind === 'log'), ...effects]);
      return fallback ? { attempt: { ...built, reports: built.reports }, committed: [], rejectedSnapshotId: fallback.rejectedSnapshotId, divergenceCaseId: fallback.divergenceCaseId } : null;
    }
  }

  /** Р-121: снимок источника PUSH или с записью уведомления — доставлен уведомлением; иначе — опрос */
  const sourcesOf = () => adapter.descriptor?.competitorSources ?? [];

  /** Валюта витрины из описания канала — для проверки потери без чтения контекста решения */
  const currencyOf = (marketplace: string) => adapter.descriptor?.marketplaces?.find((m) => m.code === marketplace)?.currency ?? null;

  /**
   * Р-121: проверка потери по снимку опроса. Сверяются только состояния, которые покрывает источник уведомлений канала: для состояния
   * без уведомлений каждое изменение было бы «потерей» (ревью шага 24, находка 3). Идентификатор проверки — идентификатор снимка в журнале
   * (находка 7)
   */
  function lossCheckFor(ctx: AdapterCallContext, snapshot: CompetitorSnapshot, held: HeldState | null, pollSnapshotId: string, now: Instant, graceSeconds: number):
    { kind: ReconciliationKind; check?: NotificationLossCheck } {
    const push = sourcesOf().find((c) => c.kind === 'PUSH' && c.conditions.includes(snapshot.condition));
    if (!push) return { kind: 'UNCOVERED' };
    const source = sourcesOf().find((c) => c.source === snapshot.source);
    const compared = comparedValue(push, source);
    const outcome = reconcile(held, snapshot, compared);
    if (outcome.kind !== 'DIVERGED') return { kind: outcome.kind };
    const currency = currencyOf(snapshot.marketplace) ?? snapshot.buybox?.price.currency ?? snapshot.offers[0]?.price.currency;
    if (!currency) return { kind: 'UNCOVERED' };
    const pollObservedAt = new Date(Date.parse(snapshot.observedAt)).toISOString();
    return {
      kind: 'DIVERGED',
      check: {
        channelAccountId: ctx.channelAccountId, marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef, condition: snapshot.condition,
        compared, heldObservedAt: held!.observedAt, heldMinor: outcome.heldMinor, pollSnapshotId, pollObservedAt, pollMinor: outcome.pollMinor, currency,
        dueAt: new Date(Math.max(Date.parse(now), Date.parse(pollObservedAt)) + graceSeconds * 1000).toISOString(),
      },
    };
  }

  const lossCheckOpened = (check: NotificationLossCheck): Effect => ({ kind: 'log', level: 'INFO', code: 'NOTIFICATION_LOSS_CHECK_OPENED', message: 'NOTIFICATION_LOSS_CHECK_OPENED',
    details: { marketplace: check.marketplace, channelProductRef: check.channelProductRef, compared: check.compared } });

  async function processSnapshot(ctx: AdapterCallContext, snapshot: CompetitorSnapshot, notification?: InboundNotificationEntry, delivery?: SnapshotDelivery,
    reconcileWith?: { graceSeconds: number }): Promise<SnapshotReport> {
    const how: SnapshotDelivery = delivery ?? (notification || sourcesOf().some((c) => c.kind === 'PUSH' && c.source === snapshot.source) ? 'PUSH' : 'POLL');
    const key: ProductKey = {
      channelAccountId: ctx.channelAccountId, marketplace: snapshot.marketplace,
      channelProductRef: snapshot.channelProductRef, condition: snapshot.condition,
    };
    let report!: SnapshotReport;
    let scopeReports: ScopeReport[] = [];

    const outcome = await commitWithRetry(ctx, async () => {
      const now = deps.now();
      const context = await store.loadEvaluationContext(ctx.tenantId, key, now, shift);
      const verdict = evaluateSnapshot(snapshot, context.sanity, deps.sanityConfig);
      report = {
        marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef, condition: snapshot.condition,
        verdict: verdict.verdict, warnings: verdict.warnings, anchorsUsed: verdict.anchorsUsed, engineInvocations: 0, scopes: [],
        snapshot, sanityChecks: verdict.checks, ruleset: verdict.ruleset,
      };
      // Р-72: журнал — коды и параметры, без текста
      const effects: Effect[] = verdict.warnings.map((w) => ({ kind: 'log', level: 'WARN', code: `INPUT_SANITY_${w.code}`, message: w.code, details: { channelProductRef: snapshot.channelProductRef } }));
      // Р-122: идентификатор снимка — один на запись в журнал и ссылку решения на снимок
      const competitorSnapshotId = randomUUID();
      const snapshotOutcome: SnapshotOutcome = {
        verdict: verdict.verdict, observedAt: snapshot.observedAt, move: verdict.move,
        log: { competitorSnapshotId, snapshot, receivedAt: now, delivery: how },
      };
      // Р-121: сверка — по прежнему состоянию из того же контекста, проверка — в той же транзакции, что снимок (Р-59, находка 4 ревью шага 24);
      // испорченный снимок опроса потерей не свидетельствует
      if (reconcileWith) {
        const r = verdict.verdict === 'ACCEPT' ? lossCheckFor(ctx, snapshot, context.sanity.lastAccepted, competitorSnapshotId, now, reconcileWith.graceSeconds) : { kind: 'REJECTED' as const };
        report.reconciliation = r.kind;
        if (r.check) {
          snapshotOutcome.lossCheck = r.check;
          effects.push(lossCheckOpened(r.check));
        }
      }
      const commit: EvaluationCommit = { key, now, snapshot: snapshotOutcome, decisions: [], ...(notification ? { notification } : {}) };
      scopeReports = [];

      if (verdict.verdict !== 'ACCEPT') {
        report.reason = verdict.reason;
        report.alarmClass = verdict.alarmClass;
        snapshotOutcome.rejected = {
          source: snapshot.source, ...(snapshot.sourceEventId ? { sourceEventId: snapshot.sourceEventId } : {}),
          observedAt: snapshot.observedAt, receivedAt: now, verdict: verdict.verdict, reasonCode: verdict.reason.code,
          alarmClass: verdict.alarmClass, details: verdict.reason.params, ruleset: verdict.ruleset,
        };
        if (verdict.verdict === 'HALT_CHANNEL') {
          snapshotOutcome.halt = { channelAccountId: ctx.channelAccountId, marketplace: snapshot.marketplace, reasonCode: 'CHANNEL_MASS_SHIFT', details: verdict.reason.params, haltedAt: now };
          effects.push({ kind: 'alert', code: 'PRICING_CHANNEL_HALTED', severity: 'CRITICAL', details: { marketplace: snapshot.marketplace, ...verdict.reason.params } });
        } else if (verdict.alert) {
          const unitScale = verdict.alarmClass === 'UNIT_SCALE';
          effects.push({
            kind: 'alert', code: unitScale ? 'COMPETITOR_UNIT_SCALE_SUSPECT' : 'COMPETITOR_SNAPSHOT_REJECTED', severity: unitScale ? 'CRITICAL' : 'WARNING',
            details: { reasonCode: verdict.reason.code, alarmClass: verdict.alarmClass, marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef },
          });
        }
        effects.push({ kind: 'log', level: 'WARN', code: `INPUT_SANITY_${verdict.verdict}`, message: verdict.reason.code, details: { reasonCode: verdict.reason.code, channelProductRef: snapshot.channelProductRef } });
        return { commit, effects, reports: scopeReports };
      }

      const primary = context.scopes.find((s) => s.scope.pricingMode === 'ENGINE') ?? context.scopes[0] ?? null;
      const sanity = summarizeSanity(verdict, SANITY_RULESET);
      const snapshotRef: SnapshotRef = { competitorSnapshotId, source: snapshot.source, observedAt: snapshot.observedAt };
      snapshotOutcome.accepted = { snapshot: verdict.snapshot, gtin: primary?.scope.gtin ?? null, competitorSnapshotId: snapshotRef.competitorSnapshotId, sanity };
      if (verdict.divergence && primary) {
        snapshotOutcome.divergence = {
          writeScopeId: primary.scope.writeScopeId, expectedMinor: verdict.divergence.ourPriceMinor, observedMinor: verdict.divergence.valueMinor, observedAt: snapshot.observedAt,
        };
      }
      if (context.scopes.length === 0) report.reason = { code: 'NO_SCOPE_FOR_PRODUCT', params: {} };
      const trigger = { type: 'COMPETITOR_CHANGE' as const, ...(snapshot.sourceEventId ? { sourceEventId: snapshot.sourceEventId } : {}) };
      // Шаг 97 [Р-218]: дифф против предыдущего ПРИНЯТОГО снимка того же товара — кто подвинул цену
      const view = buildCompetitorView(verdict.snapshot, context.previousAccepted ?? null);
      // Шаг 97 [Р-220]: держатель Buy Box — только когда источник его называет (Amazon ANY_OFFER_CHANGED — нет, A-29)
      const holderNamed = sourcesOf().some((c) => c.source === snapshot.source && c.hasBuyboxWinner);
      if (holderNamed && (!verdict.snapshot.buybox || verdict.snapshot.buybox.isSelf !== null)) {
        const bb = verdict.snapshot.buybox;
        snapshotOutcome.buyboxHolder = !bb ? { holder: 'NONE', sellerRef: null }
          : bb.isSelf ? { holder: 'SELF', sellerRef: null } : { holder: 'OTHER', sellerRef: bb.sellerRef ?? verdict.snapshot.offers.find((o) => o.holdsBuyBox && !o.isSelf)?.sellerRef ?? null };
      }
      for (const sc of context.scopes) {
        const evaluation = evaluateScope(sc, verdict.snapshot, trigger, now, effects, [{ stage: 'SANITY', outcome: 'ACCEPT' }], { snapshotRef, sanity, view });
        scopeReports.push(evaluation.report);
        report.engineInvocations += evaluation.invoked;
        if (evaluation.toCommit) commit.decisions.push(evaluation.toCommit);
        if (evaluation.repeat) (commit.repeats ??= []).push(evaluation.repeat);
      }
      return { commit, effects, reports: scopeReports };
    });

    report.scopes = scopeReports;
    if (outcome === 'DUPLICATE_NOTIFICATION') {
      report.scopes = [];
      report.notification = 'DUPLICATE';
      await emit(ctx, [{ kind: 'log', level: 'INFO', code: 'NOTIFICATION_DUPLICATE', message: 'NOTIFICATION_DUPLICATE', details: { notificationId: notification?.notificationId ?? null } }]);
      return report;
    }
    if (!outcome) {
      // Находка 8 ревью шага 24: фиксация не удалась — уведомление очереди не записано; исключение оставляет сообщение для повторной доставки
      if (notification) throw new Error('PRICING_COMMIT_FAILED: the notification is not recorded and stays in the queue for redelivery');
      return report;
    }
    if (notification) report.notification = 'RECORDED';
    if (outcome.divergenceCaseId && report.verdict === 'ACCEPT') {
      report.divergenceCaseId = outcome.divergenceCaseId;
      const d = outcome.attempt.commit.snapshot?.divergence;
      outcome.attempt.effects.push({ kind: 'log', level: 'WARN', code: 'DIVERGENCE_CASE_OPENED', message: 'DIVERGENCE_CASE_OPENED', details: { writeScopeId: d?.writeScopeId ?? null, observedMinor: d?.observedMinor ?? null, expectedMinor: d?.expectedMinor ?? null } });
    }
    await emit(ctx, outcome.attempt.effects);
    for (const committed of outcome.committed) {
      const r = scopeReports.find((x) => x.writeScopeId === committed.writeScopeId);
      if (r) await dispatchCommitted(ctx, committed, r);
    }
    return report;
  }

  /**
   * Опрос конкурентов. PUSH_FETCH — чтение по уведомлению без данных [Р-46]. reconcile [Р-121] — опрос сверяется с последним принятым
   * состоянием до его обработки: расхождение — проверка потери уведомления со сроком (вызывающий включает сверку, когда подписка на
   * уведомления активна; без подписки каждое изменение рынка было бы «потерей», шаг 115). Снимок источника только для сверки (роль RECONCILIATION)
   * пишется в журнал снимков и в решение не идёт
   */
  async function pollCompetitors(ctx: AdapterCallContext, queries: readonly CompetitorQuery[], options: PollOptions = {}) {
    const read = await adapter.readCompetitors(ctx, queries);
    const snapshots: SnapshotReport[] = [];
    const reconciliation = emptyReconciliation();
    const processingFailed: CompetitorQuery[] = [];
    const graceSeconds = options.reconcile?.graceSeconds ?? DEFAULT_LOSS_GRACE_SECONDS;
    const count = (kind: ReconciliationKind | undefined) => {
      if (kind) reconciliation[RECONCILIATION_KEYS[kind]] += 1;
    };
    for (const snapshot of read.snapshots) {
      const source = sourcesOf().find((c) => c.source === snapshot.source);
      if (source?.role === 'RECONCILIATION') {
        // Снимок только для сверки: лёгкое чтение прежнего состояния и одна транзакция — журнал и проверка; сбой одного товара не обрывает пакет
        try {
          const now = deps.now();
          const competitorSnapshotId = randomUUID();
          const key: ProductKey = { channelAccountId: ctx.channelAccountId, marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef, condition: snapshot.condition };
          const r = options.reconcile ? lossCheckFor(ctx, snapshot, await store.heldCompetitorState(ctx.tenantId, key), competitorSnapshotId, now, graceSeconds) : null;
          /**
           * Шаг 109 [Р-235]: источник называет предложения в Buy Box по сегментам с долей просмотров — держатель большинства просмотров (сумма
           * долей продавца > 50 %) пишет отрезок доли Buy Box в той же транзакции, как снимок источника, называющего держателя. Большинства
           * нет — держатель неизвестен, отрезка нет. Стратегии это не меняет: снимок сверки в решение не идёт
           */
          const majority = source.holderByViewShare ? holderByViewShare(snapshot.buyboxSegments ?? []) : null;
          await store.recordReconciliationSnapshot(ctx.tenantId, { channelAccountId: ctx.channelAccountId, competitorSnapshotId, snapshot, receivedAt: now, ...(r?.check ? { lossCheck: r.check } : {}),
            ...(majority ? { buyboxHolder: { holder: majority.holder, sellerRef: majority.sellerRef } } : {}) });
          count(r?.kind);
          reconciliation.logged += 1;
          if (r?.check) await emit(ctx, [lossCheckOpened(r.check)]);
        } catch (error) {
          reconciliation.failed += 1;
          await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'RECONCILIATION_SNAPSHOT_FAILED', message: 'RECONCILIATION_SNAPSHOT_FAILED',
            details: { marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef, error: String((error as Error).message).slice(0, 200) } }]);
        }
        continue;
      }
      // Ревью шага 25, находка 8: сбой обработки одного товара не обрывает пакет опроса
      try {
        const asked = options.requested?.has(`${snapshot.marketplace}|${snapshot.channelProductRef}|${snapshot.condition}`) ?? false;
        const report = await processSnapshot(ctx, snapshot, undefined, asked ? 'PUSH_FETCH' : options.delivery ?? 'POLL', options.reconcile && !asked ? { graceSeconds } : undefined);
        count(report.reconciliation);
        snapshots.push(report);
      } catch (error) {
        if (options.delivery === 'PUSH_FETCH') throw error;
        processingFailed.push({ marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef, condition: snapshot.condition });
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'COMPETITOR_SNAPSHOT_PROCESSING_FAILED', message: 'COMPETITOR_SNAPSHOT_PROCESSING_FAILED',
          details: { marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef, error: String((error as Error).message).slice(0, 200) } }]);
      }
    }
    return { snapshots, failures: read.failures, processingFailed, ...(options.reconcile ? { reconciliation } : {}) };
  }

  /** Р-52: свежая независимая выборка; прошла проверки — остановка снимается с записью в журнал */
  async function reviewHalt(ctx: AdapterCallContext, halt: HaltInfo, sampleSize: number): Promise<HaltReviewReport> {
    const tenantId = ctx.tenantId;
    const now = deps.now();
    const queries = await store.pickReviewSample(tenantId, halt, sampleSize);
    if (queries.length === 0) {
      await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'HALT_REVIEW_NO_SAMPLE', message: 'HALT_REVIEW_NO_SAMPLE', details: { haltId: halt.haltId } }]);
      return { haltId: halt.haltId, outcome: 'NO_SAMPLE', sampleSize: 0, failedCount: 0, failures: [], snapshots: [] };
    }
    const read = await adapter.readCompetitors(ctx, queries);
    const failures: HaltReviewReport['failures'] = read.failures.map((f) => ({ channelProductRef: f.query.channelProductRef, reason: f.error.code }));
    // Находка 2 ревью шага 16 [0063]: путь решения записывает только наблюдения выборки; итог и снятие вычисляет хранилище
    const samples: HaltSampleObservation[] = read.failures.map((f) => ({ channelProductRef: f.query.channelProductRef, observedAt: now, verdict: 'READ_FAILED', reasonCode: f.error.code }));
    const moves: Array<{ moveBp: number; sellerRef: string | null }> = [];
    for (const snapshot of read.snapshots) {
      const key: ProductKey = { channelAccountId: ctx.channelAccountId, marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef, condition: snapshot.condition };
      const context = await store.loadEvaluationContext(tenantId, key, now, shift);
      // Независимая выборка: без действующей остановки и без окна движений, которое её вызвало
      const verdict = evaluateSnapshot(snapshot, { ...context.sanity, channel: { halt: null, recentMoves: [] } }, deps.sanityConfig);
      if (verdict.move) moves.push({ moveBp: verdict.move.moveBp, sellerRef: verdict.move.sellerRef });
      if (verdict.verdict !== 'ACCEPT') failures.push({ channelProductRef: snapshot.channelProductRef, reason: verdict.reason.code });
      samples.push(verdict.verdict === 'ACCEPT'
        ? { channelProductRef: snapshot.channelProductRef, observedAt: snapshot.observedAt, verdict: 'ACCEPT', reasonCode: null }
        : { channelProductRef: snapshot.channelProductRef, observedAt: snapshot.observedAt, verdict: 'REJECT', reasonCode: verdict.reason.code });
    }
    const sampleShift = assessShift(moves, deps.sanityConfig?.massShift);
    if (sampleShift.parseErrorSuspected) {
      failures.push({ channelProductRef: '*', reason: 'CHANNEL_MASS_SHIFT' });
      samples.push({ channelProductRef: '*', observedAt: now, verdict: 'MASS_SHIFT', reasonCode: 'CHANNEL_MASS_SHIFT' });
    }
    const sampleSizeTaken = queries.length;
    await store.recordHaltSample(tenantId, halt.haltId, samples, now);
    const outcome = await store.reviewHaltBySample(tenantId, halt.haltId, now);

    if (outcome === 'SAMPLE_FAILED') {
      await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'HALT_REVIEW_FAILED', message: 'HALT_REVIEW_FAILED', details: { haltId: halt.haltId, sampleSize: sampleSizeTaken, failed: failures.length } }]);
      return { haltId: halt.haltId, outcome: 'SAMPLE_FAILED', sampleSize: sampleSizeTaken, failedCount: Math.min(failures.length, sampleSizeTaken), failures, snapshots: [] };
    }
    if (outcome !== 'RELEASED') {
      // Выборки не хватило (или остановка уже снята, или срок не наступил) — остановка остаётся до следующей проверки
      await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'HALT_REVIEW_NO_SAMPLE', message: 'HALT_REVIEW_NO_SAMPLE', details: { haltId: halt.haltId, outcome, sampleSize: sampleSizeTaken } }]);
      return { haltId: halt.haltId, outcome: 'NO_SAMPLE', sampleSize: sampleSizeTaken, failedCount: 0, failures, snapshots: [] };
    }
    await emit(ctx, [
      { kind: 'log', level: 'INFO', code: 'HALT_AUTO_RELEASED', message: 'HALT_AUTO_RELEASED', details: { haltId: halt.haltId, sampleSize: sampleSizeTaken } },
      { kind: 'alert', code: 'PRICING_CHANNEL_RESUMED', severity: 'WARNING', details: { haltId: halt.haltId, sampleSize: sampleSizeTaken, kind: 'AUTO' } },
    ]);
    // Выборка прошла — те же снимки идут обычным путём
    const snapshots: SnapshotReport[] = [];
    for (const snapshot of read.snapshots) snapshots.push(await processSnapshot(ctx, snapshot, undefined, 'SAMPLE'));
    return { haltId: halt.haltId, outcome: 'RELEASED', sampleSize: sampleSizeTaken, failedCount: 0, failures: [], snapshots };
  }

  return {
    processSnapshot,
    pollCompetitors,

    /**
     * Р-121: вердикты проверок потери уведомлений, срок которых наступил (вычисляет база). Подозрение на потерю — один CRITICAL-алерт на
     * вызов с числом и первыми товарами: при полной потере подписки алерт не множится на каждый товар
     */
    async reviewNotificationLoss(ctx: AdapterCallContext): Promise<{ delayed: number; lossSuspected: NotificationLossVerdict[] }> {
      const verdicts = await store.reviewNotificationLoss(ctx.tenantId, ctx.channelAccountId, deps.now());
      const lossSuspected = verdicts.filter((v) => v.verdict === 'LOSS_SUSPECTED');
      if (lossSuspected.length > 0) {
        await emit(ctx, [{ kind: 'alert', code: 'NOTIFICATION_LOSS_SUSPECTED', severity: 'CRITICAL', details: {
          count: lossSuspected.length, marketplaces: [...new Set(lossSuspected.map((v) => v.marketplace))].sort().join(','),
          sample: lossSuspected.slice(0, 5).map((v) => v.channelProductRef).join(','), firstPolledAt: lossSuspected[0]!.pollObservedAt,
          // OQ-175: срок уведомления — допущение; ложная тревога возможна, если канал задерживает уведомления дольше
          graceBasis: LOSS_GRACE_BASIS,
        } }]);
      }
      return { delayed: verdicts.length - lossSuspected.length, lossSuspected };
    },

    /**
     * Р-47, Р-126 (шаг 25): ярусный опрос планировщика. Ярус товара — по волатильности (planPollingTiers с бюджетом запросов аккаунта);
     * опрашиваются товары, у которых с последнего опроса прошёл интервал яруса, не больше maxQueries за вызов, сначала давно не опрошенные.
     * Время последнего опроса пишется только прочитанным товарам: отказ канала — товар опрашивается снова в следующем вызове
     */
    async pollDueCompetitors(ctx: AdapterCallContext, options: { budgetRequestsPerSecond: number; maxQueries: number; reconcile?: { graceSeconds?: number } }) {
      const now = deps.now();
      const candidates = await store.listPollCandidates(ctx.tenantId, ctx.channelAccountId, now);
      const keyOf = (q: CompetitorQuery) => `${q.marketplace}|${q.channelProductRef}|${q.condition}`;
      const plan = planPollingTiers(candidates.map((c) => ({ key: keyOf(c.query), changesLast30Days: c.changesLast30Days, volatilityKnown: c.volatilityKnown })), options.budgetRequestsPerSecond);
      const interval = new Map(plan.assignments.map((a) => [a.key, a.intervalSeconds]));
      const due = candidates
        .filter((c) => c.lastPolledAt === null || Date.parse(now) - Date.parse(c.lastPolledAt) >= (interval.get(keyOf(c.query)) ?? 86_400) * 1000)
        .sort((a, b) => (a.lastPolledAt === null ? 0 : Date.parse(a.lastPolledAt)) - (b.lastPolledAt === null ? 0 : Date.parse(b.lastPolledAt))
          || (keyOf(a.query) < keyOf(b.query) ? -1 : keyOf(a.query) > keyOf(b.query) ? 1 : 0))
        .slice(0, options.maxQueries);
      if (due.length === 0) return { candidates: candidates.length, due: 0, snapshots: [], failures: [], processingFailed: 0, plan: { coldTierExceedsBudget: plan.coldTierExceedsBudget, demoted: plan.demoted.length } };
      const polled = await pollCompetitors(ctx, due.map((c) => c.query), options.reconcile ? { reconcile: options.reconcile } : {});
      // Отказ канала — товар повторяется следующим вызовом; сбой обработки — отмечается опрошенным: постоянный сбой не опрашивает пакет каждую минуту
      const failed = new Set(polled.failures.map((f) => keyOf(f.query)));
      await store.markPolled(ctx.tenantId, ctx.channelAccountId, due.map((c) => c.query).filter((q) => !failed.has(keyOf(q))), now);
      return { candidates: candidates.length, due: due.length, ...polled, processingFailed: polled.processingFailed.length, plan: { coldTierExceedsBudget: plan.coldTierExceedsBudget, demoted: plan.demoted.length } };
    },

    /**
     * Шаг 115 [Р-240]: опрос по кругу (Amazon `getCompetitiveSummary` — окно до 20 товаров на запрос раз в 31 с, бюджет пары): очередное окно товаров
     * аккаунта, самые давние первыми; снимки идут путём решения. `reconcile` [Р-121] — окно ещё и страхует уведомления: вызывающий просит об этом там,
     * где уведомления приходят (`notificationsFlowing`). Отметка «опрошен»: прочитанный и отказавший поштучно — да (постоянный отказ не занимает окно
     * каждый раз, ревью шага 55, находка 2); окно, которое канал отклонил целиком и временно (429, сбой), — нет: оно повторяется первым, а не ждёт круга
     */
    async pollRotation(ctx: AdapterCallContext, options: { size: number; cycle: number; reconcile: boolean; graceSeconds?: number }) {
      // Находка 9 ревью шага 24: окно — по номеру вызова, который ведёт вызывающий, а не по часам: пропуск вызовов не пропускает товары
      // Шаг 195.3: момент выбора окна — запросы чтения не позже него этим чтением исполнены (поставленные во время чтения остаются)
      const pickedAt = deps.now();
      const { queries, total, competitive, requested = [] } = await store.pickRotationWindow(ctx.tenantId, ctx.channelAccountId, options.size, options.cycle);
      if (queries.length === 0) return { snapshots: [] as SnapshotReport[], failures: [] as CompetitorReadResult['failures'], processingFailed: 0, queries: 0, total, competitive, requested: 0, windowFailure: null };
      const asked = new Set(requested.map((q) => `${q.marketplace}|${q.channelProductRef}|${q.condition}`));
      const polled = await pollCompetitors(ctx, queries, { ...(options.reconcile ? { reconcile: { ...(options.graceSeconds ? { graceSeconds: options.graceSeconds } : {}) } } : {}), ...(asked.size > 0 ? { requested: asked } : {}) });
      const keyOf = (q: CompetitorQuery) => `${q.marketplace}|${q.channelProductRef}|${q.condition}`;
      // 429 у строки пакета — тот же отказ квоты, что у всего запроса: не свойство товара
      const beyondItem = polled.failures.filter((f) => f.error.scope !== 'ITEM' || f.error.code === 'RATE_LIMITED');
      const again = new Set(beyondItem.filter((f) => f.error.class === 'TRANSIENT').map((f) => keyOf(f.query)));
      await store.markPolled(ctx.tenantId, ctx.channelAccountId, queries.filter((q) => !again.has(keyOf(q))), deps.now(), pickedAt);
      return { ...polled, processingFailed: polled.processingFailed.length, queries: queries.length, total, competitive, requested: requested.length, windowFailure: beyondItem[0]?.error ?? null };
    },

    /**
     * Шаг 115 [Р-121, Р-240]: приходят ли уведомления о предложениях этого аккаунта — ANY_OFFER_CHANGED дошло до журнала сырья за семь суток. Без подписки
     * каждое движение рынка было бы «потерей»; подписка замолчала — неделю сверка кричит о потере (CRITICAL), и аккаунт становится опрашиваемым
     */
    async notificationsFlowing(ctx: AdapterCallContext): Promise<boolean> {
      const since = new Date(Date.parse(deps.now()) - NOTIFICATIONS_FLOW_WINDOW_SECONDS * 1000).toISOString();
      return (await store.notificationsFlowing?.(ctx.tenantId, ctx.channelAccountId, since as Instant)) ?? false;
    },

    /**
     * Уведомление: снимок с данными — сразу в путь; без данных — опрос ресурса [Р-46]; PRICING_HEALTH (шаг 23) — состояние оффера
     * для продавца и алерт, в решение о цене не входит
     */
    /**
     * OQ-171 (шаг 24): уведомление очереди (delivery.notification) записывается в журнал обработанных в той же транзакции, что первый
     * снимок или состояние PRICING_HEALTH. Повтор — notification DUPLICATE, ничего не записано. Если записать нечего (отказ адаптера,
     * витрина не подключена), журнал пишется отдельно: решения и снимка, с которыми он должен быть атомарен, нет
     */
    async processInbound(delivery: InboundDelivery): Promise<{ inbound: InboundResult; snapshots: SnapshotReport[]; pricingHealth: number; listingStatus: number; readRequested: number; notification: 'RECORDED' | 'DUPLICATE' | 'NONE' }> {
      const inbound = await adapter.handleInbound(delivery);
      const snapshots: SnapshotReport[] = [];
      let pricingHealth = 0;
      let listingStatus = 0;
      let readRequested = 0;
      const entry: InboundNotificationEntry | undefined = delivery.notification
        ? { channelAccountId: delivery.claimed.channelAccountId, ...delivery.notification, receivedAt: delivery.receivedAt }
        : undefined;
      let pending = entry;
      let notification: 'RECORDED' | 'DUPLICATE' | 'NONE' = 'NONE';
      const finish = async () => {
        if (pending) {
          await store.markNotificationProcessed(delivery.claimed.tenantId, pending);
          notification = 'RECORDED';
        }
        return { inbound, snapshots, pricingHealth, listingStatus, readRequested, notification };
      };
      if (inbound.kind !== 'EVENTS') return finish();
      const ctx: AdapterCallContext = {
        tenantId: delivery.claimed.tenantId,
        channelAccountId: delivery.claimed.channelAccountId,
        correlationId: `pipeline:${inbound.deliveryId}`,
        deadline: new Date(Date.parse(deps.now()) + 60_000).toISOString(),
      };
      for (const event of inbound.events) {
        const signal = event.kind === 'COMPETITOR_SNAPSHOT' ? sourcesOf().find((c) => c.source === event.snapshot.source)?.signalOnly : undefined;
        if (event.kind === 'COMPETITOR_SNAPSHOT' && signal) {
          /**
           * Шаг 195.3 (P0-15) [Р-259]: содержимое уведомления без подписи — не данные для цены. Ни снимка, ни решения, ни проекции: товар встаёт в
           * начало окна источника `readBy`, и цену решает прочитанное нами. Состояние, которого читающий источник не читает, — без запроса
           */
          const reader = sourcesOf().find((c) => c.source === signal.readBy);
          const query = { marketplace: event.snapshot.marketplace, channelProductRef: event.snapshot.channelProductRef, condition: event.snapshot.condition };
          const asked = await store.requestCompetitorRead(ctx.tenantId, ctx.channelAccountId, reader?.conditions.includes(query.condition) ? [query] : [], deps.now(), pending);
          if (asked === 'DUPLICATE_NOTIFICATION') return { inbound, snapshots, pricingHealth, listingStatus, readRequested, notification: 'DUPLICATE' as const };
          if (pending) {
            pending = undefined;
            notification = 'RECORDED';
          }
          readRequested += asked.requested;
          await emit(ctx, [{ kind: 'log', level: 'INFO', code: asked.requested > 0 ? 'COMPETITOR_READ_REQUESTED' : 'COMPETITOR_READ_NOT_REQUESTED', message: 'COMPETITOR_SIGNAL_ONLY',
            details: { source: event.snapshot.source, marketplace: query.marketplace, channelProductRef: query.channelProductRef, condition: query.condition } }]);
        } else if (event.kind === 'COMPETITOR_SNAPSHOT') {
          const report = await processSnapshot(ctx, event.snapshot, pending);
          if (report.notification === 'DUPLICATE') return { inbound, snapshots, pricingHealth, listingStatus, readRequested, notification: 'DUPLICATE' as const };
          if (report.notification === 'RECORDED') {
            pending = undefined;
            notification = 'RECORDED';
          }
          snapshots.push(report);
        } else if (event.kind === 'RESOURCE_CHANGED' && event.competitorQuery) snapshots.push(...(await pollCompetitors(ctx, [event.competitorQuery], { delivery: 'PUSH_FETCH' })).snapshots);
        else if (event.kind === 'PRICING_HEALTH') {
          const recorded = await store.recordPricingHealth(ctx.tenantId, ctx.channelAccountId, event.health, pending);
          if (recorded === 'DUPLICATE_NOTIFICATION') return { inbound, snapshots, pricingHealth, listingStatus, readRequested, notification: 'DUPLICATE' as const };
          if (pending) {
            pending = undefined;
            notification = 'RECORDED';
          }
          await emit(ctx, [{ kind: 'alert', code: 'OFFER_PRICING_HEALTH', severity: 'WARNING', details: { marketplace: event.health.marketplace, issueType: event.health.issueType } }]);
          pricingHealth += 1;
        } else if (event.kind === 'LISTING_STATUS') {
          /**
           * Шаг 114: статус листинга из уведомления — тот же путь, что у обратного чтения и обнаружения (recordListingStatus): одно
           * наблюдение, одно правило перехода. В решение о цене не входит; уведомление — в журнал обработанных той же транзакцией
           */
          const recorded = await store.recordListingStatus(ctx.tenantId, ctx.channelAccountId, [event.listing], pending);
          if (recorded.duplicateNotification) return { inbound, snapshots, pricingHealth, listingStatus, readRequested, notification: 'DUPLICATE' as const };
          if (pending) {
            pending = undefined;
            notification = 'RECORDED';
          }
          if (recorded.lostBuyable.length > 0) await emit(ctx, listingNotBuyableAlerts(recorded.lostBuyable));
          listingStatus += recorded.recorded;
        }
      }
      return finish();
    },

    /**
     * Шаг 21: превью стратегии на реальной единице записи до сохранения. Стратегия и Gate — те же функции, что у оценки, на последнем
     * принятом снимке товара и текущих границах, себестоимости, остановках; ничего не фиксируется, не пишется в канал, алертов нет.
     * Момент оценки — время снимка (иначе снимок почти всегда старше допуска стратегии); границы и себестоимость — текущие.
     */
    async previewStrategy(ctx: AdapterCallContext, writeScopeId: string, strategy: StrategyDefinition): Promise<StrategyPreview | null> {
      const loaded = await store.loadScopeContext(ctx.tenantId, writeScopeId, deps.now());
      if (!loaded) return null;
      const at = loaded.snapshot ? new Date(Date.parse(loaded.snapshot.observedAt) + 1_000).toISOString() : deps.now();
      const context: ScopeEvaluationContext = { ...loaded.context, scope: { ...loaded.context.scope, pricingMode: 'ENGINE', strategy } };
      const evaluation = evaluateScope(context, loaded.snapshot, { type: 'MANUAL' }, at, [], [], { snapshotRef: loaded.snapshotRef, sanity: loaded.snapshotRef?.sanity ?? null }, { after: null }, 'PREVIEW');
      return {
        writeScopeId,
        evaluatedAt: at,
        snapshotObservedAt: loaded.snapshot?.observedAt ?? null,
        currentPriceMinor: loaded.context.scope.currentPriceMinor,
        currency: loaded.context.scope.currency,
        stages: evaluation.report.stages,
        ...(evaluation.report.intent ? { intent: evaluation.report.intent } : {}),
        ...(evaluation.report.decision ? { decision: evaluation.report.decision } : {}),
        availability: strategyAvailability(strategy.params, adapter.descriptor.competitorSources ?? []),
      };
    },

    /**
     * Шаг 47: пересчёт по расписанию — цены, которые не зависят от конкурентов (фиксированная, маржинальная). Снимок конкурентов
     * их не будит, а на канале без данных конкурентов (eBay, Р-39) иначе не было бы ни одного решения. Сбой одной единицы не
     * останавливает остальные: он считается и возвращается.
     */
    async recomputeScheduled(ctx: AdapterCallContext, options: { limit?: number } = {}): Promise<{ scopes: number; changed: number; failed: number; firstError: string | null; raised: number }> {
      let changed = 0;
      let failed = 0;
      let raised = 0;
      let firstError: string | null = null;
      const failure = async (id: string, error: unknown) => {
        failed += 1;
        const name = String((error as { code?: string }).code ?? (error as Error).name ?? 'Error').slice(0, 60);
        firstError ??= name;
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'SCHEDULED_RECOMPUTE_FAILED', message: 'SCHEDULED_RECOMPUTE_FAILED', details: { writeScopeId: id, error: name } }]);
      };
      /**
       * Шаг 73: сначала — подъём к полу без наблюдения конкурентов. Запрос базы после роста себестоимости [Р-210] или после отказа
       * перепроверки пола по новому курсу [Р-209] — переоценка с поводом «после чего»; лестница в работе [Р-208] — следующая ступень.
       * Запрос снимается после переоценки (новый, поставленный за это время, остаётся)
       */
      // Р-211 (шаг 74): курс ЕЦБ и НДС по умолчанию, ставшие действующими, — запросы базы на переоценку единиц аккаунта (данные платформы).
      // Сбой здесь не останавливает заход: должные единицы и лестницы аккаунта пересчитываются и без него (ревью шага 74, находка 7)
      try {
        await store.requestFloorRaiseForPlatformInputs(ctx.tenantId, ctx.channelAccountId, deps.now());
      } catch (error) {
        const name = String((error as { code?: string }).code ?? (error as Error).name ?? 'Error').slice(0, 60);
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'FLOOR_INPUTS_REQUEST_FAILED', message: 'FLOOR_INPUTS_REQUEST_FAILED', details: { error: name } }]);
      }
      /**
       * Шаг 102 [Р-227]: режим распродажи с наступившей датой окончания — строку EXPIRE и запрос на переоценку ставит база; первый же
       * пересчёт ниже начинает подъём к расчётному полу. Владельцу — письмо «цена вернётся к полу примерно за N шагов»
       */
      let ended: ClearanceEnded[] = [];
      try {
        ended = await store.expireClearances(ctx.tenantId, ctx.channelAccountId);
      } catch (error) {
        const name = String((error as { code?: string }).code ?? (error as Error).name ?? 'Error').slice(0, 60);
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'CLEARANCE_EXPIRY_FAILED', message: 'CLEARANCE_EXPIRY_FAILED', details: { error: name } }]);
      }
      /**
       * Шаг 120 (P1-04): оценка комиссии живёт 90 суток, без неё пол не считается и цена замерзает. Владелец узнаёт заранее: за
       * FEE_EXPIRY_WARNING_DAYS суток — WARNING, в момент истечения — CRITICAL; одно письмо на аккаунт и вид, с числом предложений и
       * ближайшим сроком. Однократность держит журнал базы; сбой здесь заход не останавливает
       */
      let fees: FeeExpiryNotice[] = [];
      try {
        fees = await store.noticeFeeExpiry(ctx.tenantId, ctx.channelAccountId, FEE_EXPIRY_WARNING_DAYS);
      } catch (error) {
        const name = String((error as { code?: string }).code ?? (error as Error).name ?? 'Error').slice(0, 60);
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'FEE_EXPIRY_NOTICE_FAILED', message: 'FEE_EXPIRY_NOTICE_FAILED', details: { error: name } }]);
      }
      const feeDetails = async (list: readonly FeeExpiryNotice[]) => {
        const first = [...list].sort((a, b) => a.validUntil.localeCompare(b.validUntil))[0]!;
        // Подпись — как у письма о распродаже: название товара или SKU продавца; витрину словами добавит письмо
        const label = await store.loadScopeContext(ctx.tenantId, first.writeScopeId, deps.now()).then((l) => l?.context.scope ?? null).catch(() => null);
        return {
          offers: list.length, writeScopeId: first.writeScopeId, validUntil: first.validUntil,
          offer: label ? label.productTitle ?? label.productSku ?? label.externalUnitId : first.writeScopeId, ...(label ? { marketplace: label.marketplace } : {}),
          // Сколько суток осталось до первого срока — целыми, вверх: «через 3 дня», а не «через 2,4»
          days: Math.max(0, Math.ceil((Date.parse(first.validUntil) - Date.parse(deps.now())) / 86_400_000)),
        };
      };
      /**
       * Шаг 142 (решение владельца по строке «140»): у предложения в распродаже цена не замерзает — пол распродажи владелец назначил сам,
       * комиссия ему не нужна. Письма о заморозке его не называют («prices no longer change» было бы неправдой); владелец получает одно
       * WARNING распродажи — продажа идёт на его пол, а подтверждённый убыток на штуку мог устареть
       */
      const inClearance = fees.filter((f) => f.clearance);
      if (inClearance.length > 0) await alerts.raise({ ...alertBase(ctx), code: 'FEE_ESTIMATE_CLEARANCE', severity: 'WARNING', details: await feeDetails(inClearance) });
      const expiring = fees.filter((f) => f.kind === 'EXPIRING' && !f.clearance);
      if (expiring.length > 0) await alerts.raise({ ...alertBase(ctx), code: 'FEE_ESTIMATE_EXPIRING', severity: 'WARNING', details: await feeDetails(expiring) });
      const expired = fees.filter((f) => f.kind === 'EXPIRED' && !f.clearance);
      if (expired.length > 0) await alerts.raise({ ...alertBase(ctx), code: 'FEE_ESTIMATE_EXPIRED', severity: 'CRITICAL', details: await feeDetails(expired) });
      const reports = new Map<string, ScopeReport>();
      const raises = await store.listFloorRaiseScopes(ctx.tenantId, ctx.channelAccountId, deps.now(), options.limit ?? 1_000);
      // У единицы бывает два повода сразу (себестоимость и отказ перепроверки) — одна переоценка, снимаются оба (ревью шага 73, находка 2)
      const byScope = new Map<string, FloorRaiseCandidate[]>();
      for (const c of raises) byScope.set(c.writeScopeId, [...(byScope.get(c.writeScopeId) ?? []), c]);
      const done = new Set<string>(byScope.keys());
      for (const [writeScopeId, cs] of byScope) {
        // Шаг 192 [Р-258]: повод STOP_HELD — решить заново после остановки; объяснение подъёма называет только вход пола
        const after = cs.find((c): c is FloorRaiseCandidate & { after: FloorRaiseAfter } => c.after !== null && (RAISE_AFTER as readonly string[]).includes(c.after))?.after ?? null;
        try {
          // Повод оценки — «себестоимость» только у себестоимости; прочие входы — плановая проверка, а сам вход называет объяснение
          // подъёма (ревью шага 74, находка 2 по Р-211)
          const r = await this.recompute(ctx, writeScopeId, { type: after === 'COST_UPDATE' ? 'COST_CHANGE' : 'SCHEDULE' }, { raiseAfter: after });
          reports.set(writeScopeId, r);
          const committed = r.decision !== undefined && !r.stages.some((x) => x.stage === 'COMMIT' || (x.stage === 'WRITE_RECHECK' && x.outcome === 'BLOCKED'));
          if (committed && r.decision?.decisionClass === 'CHANGED') { changed += 1; raised += 1; }
          // Ревью шага 73, находка 1: запрос снимается только суждением — решение зафиксировано и не удержано остановкой, частотой или
          // бюджетом; сбой фиксации, пропуск по бюджету и удержание оставляют запрос до следующего захода (единицы под остановкой
          // выборка не берёт, пока остановка действует)
          if (!floorRaiseRetryable(r)) {
            for (const c of cs) if (c.after && c.requestedAt) await store.consumeFloorRaise(ctx.tenantId, writeScopeId, c.after, c.requestedAt);
          }
        } catch (error) {
          await failure(writeScopeId, error);
        }
      }
      const paceSeconds = adapter.descriptor?.scheduledRecomputeSeconds ?? DEFAULT_SCHEDULED_RECOMPUTE_SECONDS;
      for (const e of ended) {
        const reason = reports.get(e.writeScopeId)?.intent?.reason ?? null;
        const p = (reason?.params ?? {}) as { stepsLeft?: number; floorMinor?: number; currentMinor?: number };
        // «Примерно N шагов» — из первой ступени лестницы [Р-208]: она сама и оставшиеся; цена уже на полу или выше — шагов нет
        const steps = reason?.code === 'RAISED_TOWARD_FLOOR' ? Number(p.stepsLeft ?? 0) + 1 : reason?.code === 'RAISED_TO_FLOOR' ? 1 : 0;
        // Подпись — название товара или SKU продавца (как K10 консоли), а не код единицы канала; витрину словами добавит письмо
        const label = await store.loadScopeContext(ctx.tenantId, e.writeScopeId, deps.now()).then((l) => l?.context.scope ?? null).catch(() => null);
        await alerts.raise({
          ...alertBase(ctx), code: 'CLEARANCE_ENDED', severity: 'WARNING',
          details: {
            writeScopeId: e.writeScopeId, offer: label ? label.productTitle ?? label.productSku ?? label.externalUnitId : e.writeScopeId,
            ...(label ? { marketplace: label.marketplace } : {}), endedAt: e.endsAt, clearanceFloorMinor: e.floorMinor, currency: e.currency, steps,
            minutes: Math.max(0, steps - 1) * Math.round(paceSeconds / 60),
            ...(typeof p.floorMinor === 'number' ? { floorMinor: p.floorMinor } : {}), ...(typeof p.currentMinor === 'number' ? { currentMinor: p.currentMinor } : {}),
          },
        });
      }
      // Ревью шага 47, находка 5: только должные (без решения за 24 часа), не больше предела за заход, самые давние первыми.
      // Находка 6: запись, которой бюджет правок отказал, даёт CRITICAL PRICE_WRITE_NOT_SENT — при пересчёте раз в сутки не чаще раза в сутки
      // Шаг 97 [Р-219]: и единицы «Win the Buy Box» с включённым подъёмом — таймер ступени, тот же период, что у лестницы
      const ids = (await store.listScheduledScopes(ctx.tenantId, ctx.channelAccountId, deps.now(), options.limit ?? 1_000,
        adapter.descriptor?.scheduledRecomputeSeconds ?? DEFAULT_SCHEDULED_RECOMPUTE_SECONDS)).filter((id) => !done.has(id));
      for (const id of ids) {
        try {
          const r = await this.recompute(ctx, id, { type: 'SCHEDULE' });
          if (r.decision?.decisionClass === 'CHANGED') changed += 1;
        } catch (error) {
          // Сбой единицы не молчит: код в журнал, число — в итог работы (все должные упали — работа FAILED, пауза Р-132)
          await failure(id, error);
        }
      }
      return { scopes: ids.length + done.size, changed, failed, firstError, raised };
    },

    /** Пересчёт единицы без нового снимка: изменилась себестоимость, расписание, ручной запуск */
    async recompute(ctx: AdapterCallContext, writeScopeId: string, trigger: { type: TriggerType; sourceEventId?: string },
      options: { raiseAfter?: FloorRaiseAfter | null } = {}): Promise<ScopeReport> {
      let report: ScopeReport = { writeScopeId, stages: [] };
      const outcome = await commitWithRetry(ctx, async () => {
        const now = deps.now();
        const loaded = await store.loadScopeContext(ctx.tenantId, writeScopeId, now);
        const effects: Effect[] = [];
        if (!loaded) {
          report = { writeScopeId, stages: [{ stage: 'SCOPE', outcome: 'SKIPPED', reason: { code: 'SCOPE_NOT_ENGINE', params: { mode: null } } }] };
          return { commit: { key: { channelAccountId: ctx.channelAccountId, marketplace: '', channelProductRef: '', condition: '' }, now, decisions: [] }, effects, reports: [report] };
        }
        const { scope } = loaded.context;
        // Шаг 97: пересчёт без нового снимка — картина рынка по последнему принятому снимку, без диффа (сравнивать не с чем)
        const view = loaded.snapshot ? buildCompetitorView(loaded.snapshot, null) : null;
        const evaluation = evaluateScope(loaded.context, loaded.snapshot, trigger, now, effects, [], { snapshotRef: loaded.snapshotRef, sanity: loaded.snapshotRef?.sanity ?? null, view },
          { after: options.raiseAfter ?? null });
        report = evaluation.report;
        const key = { channelAccountId: scope.channelAccountId, marketplace: scope.marketplace, channelProductRef: scope.channelProductRef, condition: scope.condition };
        return { commit: { key, now, decisions: evaluation.toCommit ? [evaluation.toCommit] : [], ...(evaluation.repeat ? { repeats: [evaluation.repeat] } : {}) }, effects, reports: [report] };
      });
      // Пересчёт без уведомления: повтора уведомления здесь не бывает
      if (!outcome || outcome === 'DUPLICATE_NOTIFICATION') return report;
      await emit(ctx, outcome.attempt.effects);
      for (const committed of outcome.committed) await dispatchCommitted(ctx, committed, report);
      return report;
    },

    /**
     * Включение репрайсинга [Р-43]: без обеих границ режим не меняется. Маржинальная стратегия или пол по марже без
     * себестоимости — предупреждение до включения; включить можно только явно подтвердив его (шаг 12).
     */
    async enableRepricing(ctx: AdapterCallContext, writeScopeId: string, options: { acknowledgeWarnings?: boolean; userId?: string } = {}): Promise<{ enabled: boolean; problems: Reason[]; warnings: Reason[] }> {
      const loaded = await store.loadScopeContext(ctx.tenantId, writeScopeId, deps.now());
      if (!loaded) return { enabled: false, problems: [{ code: 'NO_SCOPE_FOR_PRODUCT', params: { writeScopeId } }], warnings: [] };
      const { scope, bounds } = loaded.context;
      // Р-131 (шаг 27): себестоимость — условие включения, а не предупреждение; то же правило проверяет база (0098)
      const problems = validateRepricingEnablement(bounds, scope.currency, scope.basis, scope.strategy,
        { declared: loaded.context.cost !== null, cause: loaded.context.costMissingCause ?? null });
      // Р-77: предупреждение решается по типу стратегии единицы записи; без стратегии включение отказывает (STRATEGY_MISSING)
      const warnings = scope.strategy
        ? repricingWarnings({ strategy: scope.strategy, minMarginBp: loaded.context.guardrails.minMarginBp, cost: loaded.context.cost, costMissingCause: loaded.context.costMissingCause ?? null })
        : [];
      const codes = (list: Reason[]) => list.map((p) => p.code).join(',');
      if (problems.length > 0) {
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'REPRICING_NOT_ENABLED', message: 'REPRICING_NOT_ENABLED', details: { writeScopeId, problems: codes(problems), warnings: codes(warnings) } }]);
        return { enabled: false, problems, warnings };
      }
      if (warnings.length > 0 && !options.acknowledgeWarnings) {
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'REPRICING_WARNINGS_NOT_ACKNOWLEDGED', message: 'REPRICING_WARNINGS_NOT_ACKNOWLEDGED', details: { writeScopeId, warnings: codes(warnings) } }]);
        return { enabled: false, problems: [], warnings };
      }
      try {
        await store.setPricingMode(ctx.tenantId, writeScopeId, 'ENGINE', options.userId);
      } catch (error) {
        // Р-120 (ревью шага 23, находка 1): у предложения действует ценообразование канала — база и двойник отказывают; продавцу — действие
        const code = /channel-owned pricing \((CHANNEL_REPRICER_ACTIVE|CHANNEL_BOUNDS_PRESENT)\)/.exec(String((error as Error).message))?.[1];
        if (!code) throw error;
        const problem: Reason = {
          code: 'SCOPE_NOT_ACTIVE',
          params: { status: scope.status, mode: scope.pricingMode, blockedByErrorCode: code, blockedSince: deps.now(), action: sellerActionFor(code) },
        };
        await emit(ctx, [{ kind: 'log', level: 'WARN', code: 'REPRICING_NOT_ENABLED', message: 'REPRICING_NOT_ENABLED', details: { writeScopeId, problems: problem.code, warnings: codes(warnings) } }]);
        return { enabled: false, problems: [problem], warnings };
      }
      return { enabled: true, problems: [], warnings };
    },

    /**
     * Шаг 118: выключение автоцены одного предложения — «вот этот SKU не трогай». Без второго фактора: забор не двигается (Р-225); записка — по
     * желанию. Выключить можно только включённое: режим OFF, строка журнала и аудит (кто и когда) — одной транзакцией хранилища. Записи, ещё не
     * ушедшие в канал, завершит страж отправки (режим не ENGINE); выключенное предложение движок не оценивает вовсе
     */
    async disableRepricing(ctx: AdapterCallContext, writeScopeId: string, options: { userId?: string; note?: string | null } = {}): Promise<{ disabled: boolean; mode: PriceScopeContext['pricingMode'] | null }> {
      const loaded = await store.loadScopeContext(ctx.tenantId, writeScopeId, deps.now());
      if (!loaded) return { disabled: false, mode: null };
      const mode = loaded.context.scope.pricingMode;
      if (mode !== 'ENGINE') return { disabled: false, mode };
      const note = options.note?.trim() ? options.note.trim() : null;
      await store.setPricingMode(ctx.tenantId, writeScopeId, 'OFF', options.userId, note);
      await emit(ctx, [{ kind: 'log', level: 'INFO', code: 'REPRICING_DISABLED', message: 'REPRICING_DISABLED', details: { writeScopeId } }]);
      return { disabled: true, mode: 'OFF' };
    },

    /**
     * Шаг 196.1 (D-04) [Р-115, Р-257]: снять блок предложения (Automate Pricing выключен в Seller Central) — человек со вторым фактором и
     * только при причине, которую продавец устраняет сам в канале (список — в базе); снова заблокировать может следующее наблюдение канала
     */
    async resumeRepricing(ctx: AdapterCallContext, writeScopeId: string, options: { userId: string; mfa: boolean }): Promise<ResumeScopeResult> {
      const result = await store.resumeScope(ctx.tenantId, writeScopeId, options);
      await emit(ctx, [{ kind: 'log', level: result.status === 'RESUMED' ? 'INFO' : 'WARN', code: result.status === 'RESUMED' ? 'REPRICING_RESUMED' : 'REPRICING_NOT_RESUMED',
        message: result.status === 'RESUMED' ? 'REPRICING_RESUMED' : 'REPRICING_NOT_RESUMED',
        details: { writeScopeId, status: result.status, ...(result.status === 'NOT_SELF_RESOLVABLE' ? { reason: result.reason ?? 'UNKNOWN' } : {}) } }]);
      return result;
    },

    /** Kill switch [Р-69, Р-70]: все изменения цен; права и заметку проверяют хранилище и БД */
    async stopPricing(ctx: AdapterCallContext, record: StopRecord): Promise<StopResult> {
      const result = await store.stopPricing(ctx.tenantId, record);
      if (result.status === 'STOPPED') {
        await emit(ctx, [{ kind: 'alert', code: 'PRICING_STOPPED_BY_PERSON', severity: 'CRITICAL', details: { stopId: result.stop.stopId, scope: result.stop.scope, marketplace: result.stop.marketplace } }]);
      }
      return result;
    },

    async resumePricing(ctx: AdapterCallContext, stopId: string, release: StopRelease): Promise<StopResult> {
      const result = await store.releaseStop(ctx.tenantId, stopId, release);
      if (result.status === 'RELEASED') {
        await emit(ctx, [{ kind: 'alert', code: 'PRICING_RESUMED_BY_PERSON', severity: 'WARNING', details: { stopId, scope: result.stop.scope } }]);
      }
      return result;
    },

    /** Р-52: проверить остановки аккаунта, у которых подошло окно */
    async reviewHalts(ctx: AdapterCallContext, sampleSize = 5): Promise<HaltReviewReport[]> {
      const due = await store.listDueHalts(ctx.tenantId, ctx.channelAccountId, deps.now());
      const reports: HaltReviewReport[] = [];
      // Р-119: у канала нет опроса конкурентов — выборку для Р-52 взять неоткуда. Это свойство канала: чтение не пробуется, провал
      // выборки не записывается, остановка ждёт человека (база возвращает MANUAL_ONLY и сама, 0082)
      if (adapter.descriptor.haltRelease.kind === 'MANUAL_ONLY') {
        for (const halt of due) {
          await emit(ctx, [{ kind: 'log', level: 'INFO', code: 'HALT_RELEASE_MANUAL_ONLY', message: 'HALT_RELEASE_MANUAL_ONLY', details: { haltId: halt.haltId, channel: adapter.descriptor.channel } }]);
          reports.push({ haltId: halt.haltId, outcome: 'MANUAL_ONLY', sampleSize: 0, failedCount: 0, failures: [], snapshots: [] });
        }
        return reports;
      }
      for (const halt of due) reports.push(await reviewHalt(ctx, halt, sampleSize));
      return reports;
    },

    /**
     * Р-120: обнаружение офферов аккаунта и наблюдение собственного ценообразования канала — до того, как продавец назначит стратегию.
     * Страницы — пока канал отдаёт курсор (не больше maxPages); наблюдения записываются хранилищем, назначение стратегии оферу с
     * действующим правилом отклоняет база (0082). Возвращает офферы с ценообразованием канала для экрана консоли.
     */
    async discoverOffers(ctx: AdapterCallContext, options: { pageLimit?: number; maxPages?: number; quotas?: Readonly<Record<string, number>>; deadlineMarginMs?: number;
      /** Шаг 56 (ревью шага 55, находка 4): не начинать НОВЫЙ круг раньше, чем через столько после закрытия прошлого; прерванный — продолжать сразу */
      circleEveryMs?: number } = {}): Promise<{
      offers: number; recorded: number; catalogued: number; withChannelPricing: Array<{ marketplace: string; externalSku: string; automatedPricing: boolean; channelBounds: boolean }>;
      stop: DiscoveryStop | 'NOT_DUE'; resumed: boolean; externalEdits?: number;
      /** Шаг 122 (П2): когда начат круг, которому принадлежит заход — работа продолжает незакрытый круг по лестнице от его возраста */
      circleStartedAt?: Instant | null;
    }> {
      /**
       * Шаг 55 (OQ-240; ревью шага 54, находка 9): обход — КРУГ. Заход продолжает с курсора, на котором остановился прошлый, и останавливается
       * сам: за `deadlineMarginMs` до срока вызова (по часам ядра, а не настоящим), перед страницей, на которую не хватает суточной квоты
       * приложения (`quotas`, имя квоты страницы называет адаптер), и на пределе страниц. Где остановился — записывается; каталог крупного
       * продавца обходится за несколько заходов, а не обрывается каждые сутки на одном месте. Страницы, которых квота приложения не
       * касается, бюджетом ядра не ограничиваются
       */
      const runStartedAt = deps.now();
      const state = (await store.discoveryCircleState?.(ctx.tenantId, ctx.channelAccountId)) ?? null;
      const startedFrom = state ? state.cursor : ((await store.discoveryCircleCursor?.(ctx.tenantId, ctx.channelAccountId)) ?? null);
      // Шаг 56: круг закрыт недавно, продолжать нечего — канал не трогаем; заход работы каждый час, круг — раз в `circleEveryMs`
      if (startedFrom === null && options.circleEveryMs !== undefined && state?.lastCircleCompletedAt
          && Date.parse(deps.now()) - Date.parse(state.lastCircleCompletedAt) < options.circleEveryMs) {
        return { offers: 0, recorded: 0, catalogued: 0, withChannelPricing: [], stop: 'NOT_DUE', resumed: false };
      }
      // Шаг 122 (П2): продолжение — круг начат раньше (момент знает хранилище круга); иначе этот заход и начинает круг
      const circleStartedAt: Instant | null = startedFrom !== null ? (state?.circleStartedAt ?? null) : runStartedAt;
      let cursor: string | undefined = startedFrom ?? undefined;
      let offers = 0;
      // Шаг 60 [Р-202]: новых внешних правок за заход — видно числом на экране подключений (сутки), здесь — в ответе захода
      let externalEdits = 0;
      let recorded = 0;
      let catalogued = 0;
      const withChannelPricing: Array<{ marketplace: string; externalSku: string; automatedPricing: boolean; channelBounds: boolean }> = [];
      // Шаг 53 (ревью шага 52, находка 6): все виденные курсоры; на повторе записанное остаётся, обход кончается с WARNING
      const seen = new Set<string>();
      /**
       * Шаг 54 (расчёт пиковых объёмов): предел — 5000 страниц (100 000 предложений при 20 на странице); упёрлись — WARNING с числом, а не
       * молчаливо обрезанный каталог. С шага 55 заход, упёршийся в предел, продолжается следующим заходом с того же места
       */
      const maxPages = options.maxPages ?? 5000;
      const margin = options.deadlineMarginMs ?? 60_000;
      let stop: DiscoveryStop | null = null;
      // Ревью шага 55, находка 3: запас до срока — не меньше двух самых долгих страниц захода (страница Inventory eBay — до 21 вызова)
      let longestPageMs = 0;
      let pagesRead = 0;
      try {
      for (let page = 0; stop === null; page++) {
        if (page >= maxPages) { stop = 'PAGE_LIMIT'; break; }
        if (Date.parse(ctx.deadline) - Date.parse(deps.now()) < Math.max(margin, 2 * longestPageMs)) { stop = 'DEADLINE'; break; }
        const quota = adapter.discoveryQuotaOf?.(cursor) ?? null;
        const dayLimit = quota ? options.quotas?.[quota] : undefined;
        if (quota && dayLimit !== undefined && store.reserveAppCall && !(await store.reserveAppCall(adapter.descriptor.channel, quota, dayLimit, deps.now()))) {
          stop = 'APP_QUOTA';
          break;
        }
        const pageStartedMs = Date.parse(deps.now());
        const result = await waitingForBudget(ctx, () => adapter.discoverOffers(ctx, { limit: options.pageLimit ?? 20, ...(cursor ? { cursor } : {}) }));
        longestPageMs = Math.max(longestPageMs, Date.parse(deps.now()) - pageStartedMs);
        offers += result.items.length;
        /**
         * Шаг 117 (P0-16): откуда круг взял каталог витрины — экран Channels; поиск, упёршийся в предел, — WARNING словами: каталог может быть виден
         * не полностью. Одна запись на витрину за круг (адаптер называет источник на первой странице витрины)
         */
        for (const note of result.catalogs ?? []) {
          await store.recordDiscoveryCatalog?.(ctx.tenantId, ctx.channelAccountId, { ...note, observedAt: deps.now() });
          if (note.mayBeIncomplete) {
            await emit(ctx, [{ kind: 'alert', code: 'AMAZON_CATALOG_MAY_BE_INCOMPLETE', severity: 'WARNING',
              details: { marketplace: note.marketplace, found: note.listed, reason: note.fallbackReason } }]);
          }
        }
        // Шаг 122 (П7, A-39): SKU отчёта, которых поиск не вернул, — у источника витрины (экран Channels), а не только в журнале процесса
        if (result.reportSkusNotFound && result.reportSkusNotFound.skus.length > 0) {
          await store.recordDiscoveryNotFound?.(ctx.tenantId, ctx.channelAccountId, result.reportSkusNotFound);
        }
        const observations = result.items.flatMap((o) => (o.channelPricing && o.identity.externalSku && o.identity.marketplace
          ? [{ marketplace: o.identity.marketplace, externalSku: o.identity.externalSku, ...o.channelPricing, source: 'DISCOVERY' as const, observedAt: deps.now() }]
          : []));
        recorded += await store.recordOfferChannelPricing(ctx.tenantId, ctx.channelAccountId, observations);
        // Шаг 114: статус листинга сводки витрины — то же наблюдение, что у уведомления; строка — только при изменении
        const listings = result.items.flatMap((o) => (o.listingStatus && o.identity.marketplace && o.identity.externalSku
          ? [{ marketplace: o.identity.marketplace, externalSku: o.identity.externalSku, channelProductRef: o.identity.channelProductRef ?? null, observedAt: deps.now(),
              source: 'DISCOVERY' as const, sourceEventId: null, ...o.listingStatus }] : []));
        if (listings.length > 0) {
          const listed = await store.recordListingStatus(ctx.tenantId, ctx.channelAccountId, listings);
          if (listed.lostBuyable.length > 0) await emit(ctx, listingNotBuyableAlerts(listed.lostBuyable));
        }
        // Шаг 44 [Р-179]: оффер канала становится каталогом тенанта — иначе после подключения продавцу нечего настраивать
        catalogued += await store.recordDiscoveredOffers(ctx.tenantId, ctx.channelAccountId, result.items.flatMap((o) => (o.identity.marketplace
          ? [{ marketplace: o.identity.marketplace, externalSku: o.identity.externalSku ?? null, externalUnitId: o.identity.externalUnitId ?? null,
              externalOfferId: o.identity.externalOfferId ?? null, channelProductRef: o.identity.channelProductRef ?? null, gtin: o.gtins[0] ?? null,
              condition: o.condition, fulfillment: o.fulfillment, ...(o.title ? { title: o.title } : {}),
              ...(o.listing ? { externalListingId: o.identity.externalListingId ?? null, listingFormat: o.listing.format, writable: o.listing.writable } : {}) }]
          : [])));
        // Шаг 52: количество, которым управляет канал (FBA), — наблюдение для экрана остатков; наша запись его не касается [Р-6]
        const managed = result.items.flatMap((o) => (o.fulfillment === 'CHANNEL' && o.currentQuantity !== undefined && o.identity.marketplace && o.identity.externalSku
          ? [{ marketplace: o.identity.marketplace, externalSku: o.identity.externalSku, quantity: o.currentQuantity, observedAt: deps.now() }] : []));
        if (managed.length > 0) await store.recordChannelQuantities?.(ctx.tenantId, ctx.channelAccountId, managed);
        /**
         * Шаг 60 [Р-202]: цена и количество, которые канал показывает у наших предложений (FBM), — наблюдения для диагностики двух писателей:
         * значение, которого мы не писали и которое не совпадает с нашей целью, база записывает внешней правкой (0158)
         */
        const seenValues = result.items.flatMap((o) => (o.fulfillment !== 'CHANNEL' && o.identity.marketplace && (o.currentPrice || o.currentQuantity !== undefined)
          ? [{ marketplace: o.identity.marketplace, externalSku: o.identity.externalSku ?? null, externalOfferId: o.identity.externalOfferId ?? null,
               externalUnitId: o.identity.externalUnitId ?? null, priceMinor: o.currentPrice?.amountMinor ?? null, currency: o.currentPrice?.currency ?? null,
               quantity: o.currentQuantity ?? null, observedAt: deps.now() }] : []));
        if (seenValues.length > 0) externalEdits += (await store.recordChannelObservations?.(ctx.tenantId, ctx.channelAccountId, seenValues)) ?? 0;
        for (const o of observations) {
          if (o.automatedPricing || o.channelBounds) withChannelPricing.push({ marketplace: o.marketplace, externalSku: o.externalSku, automatedPricing: o.automatedPricing, channelBounds: o.channelBounds });
        }
        if (!result.nextCursor) { cursor = undefined; stop = 'COMPLETED'; break; }
        /**
         * Шаг 117: канал готовит следующую страницу (отчёт в обработке) — тот же курсор, не петля. Ждём до `notBefore`, если после этого заход успеет
         * страницу; иначе заход кончается с курсором, и следующий продолжит с этого же места
         */
        if (result.notBefore) {
          cursor = result.nextCursor;
          const waitMs = Math.max(0, Date.parse(result.notBefore) - Date.parse(deps.now()));
          if (Date.parse(ctx.deadline) - Date.parse(deps.now()) - waitMs < Math.max(margin, 2 * longestPageMs)) { stop = 'DEADLINE'; break; }
          if (waitMs > 0) await sleep(waitMs);
          continue;
        }
        if (seen.has(result.nextCursor) || result.nextCursor === cursor) {
          // Петля курсора канала: круг считается закрытым (следующий заход начнёт с начала), прочитанное записано
          await emit(ctx, [{ kind: 'alert', code: 'CHANNEL_PAGE_CURSOR_REPEATED', severity: 'WARNING', details: { stage: 'DISCOVERY', pages: page + 1 } }]);
          cursor = undefined;
          stop = 'COMPLETED';
          break;
        }
        seen.add(result.nextCursor);
        cursor = result.nextCursor;
        pagesRead += 1;
      }
      } catch (error) {
        /**
         * Ревью шага 55, находка 3: заход, упавший посреди (отказ канала, срок вызова), сохраняет место последней прочитанной страницы —
         * прочитанное не пропадает как прогресс. Упал на самом месте продолжения, не прочитав ни страницы, — круг сбрасывается к началу:
         * страница, отказывающая всегда, не держит круг (и новые предложения первой фазы) на себе
         */
        if (pagesRead > 0 && cursor !== undefined) {
          await store.saveDiscoveryCircle?.(ctx.tenantId, ctx.channelAccountId, { startedFrom, cursor, stop: 'FAILED', startedAt: runStartedAt, at: deps.now(), noProgress: false });
        } else if (startedFrom !== null) {
          // Ревью шага 56, находка 6: отказ на месте продолжения считается; круг сбрасывается к началу только на третьем подряд
          const saved = await store.saveDiscoveryCircle?.(ctx.tenantId, ctx.channelAccountId, { startedFrom, cursor: startedFrom, stop: 'FAILED', startedAt: runStartedAt, at: deps.now(), noProgress: true });
          if (saved === 'RESET') {
            // Ревью шага 70, находка 3: у ChannelCallError код — в `.error.code`; прежнее чтение `.code` давало причину FAILED всегда
            const reason = (error as { error?: { code?: string } })?.error?.code ?? (error as { code?: string })?.code ?? 'FAILED';
            await emit(ctx, [{ kind: 'alert', code: 'DISCOVERY_CIRCLE_RESET', severity: 'WARNING', details: { reason: String(reason).slice(0, 60) } }]);
          }
        }
        throw error;
      }
      // Шаг 57 (ревью шага 55, находка 11): с хранилищем круга предел страниц — обычный ход круга (следующий заход продолжит с места),
      // и WARNING на каждом заходе учил бы его не замечать. Без хранилища хвост за пределом не прочитает никто — это и есть событие
      if (stop === 'PAGE_LIMIT' && !store.saveDiscoveryCircle) {
        await emit(ctx, [{ kind: 'alert', code: 'DISCOVERY_PAGE_LIMIT_REACHED', severity: 'WARNING', details: { pages: maxPages, offers } }]);
      }
      // Прерванный заход без единой страницы с начала круга курсора не имеет — записывать нечего, следующий начнёт с начала
      if (stop === 'COMPLETED' || cursor !== undefined) {
        await store.saveDiscoveryCircle?.(ctx.tenantId, ctx.channelAccountId, { startedFrom, cursor: stop === 'COMPLETED' ? null : cursor!, stop: stop!, startedAt: runStartedAt, at: deps.now(), noProgress: false });
      }
      // Шаг 127 [Р-250]: алерт — о чужом репрайсере (Automate Pricing): наш движок для таких предложений не работает. Рамки Min/Max без
      // прочитанных значений движок больше не останавливают — их видно пометкой на Offers, а запись держит адаптер
      const repricers = withChannelPricing.filter((o) => o.automatedPricing).length;
      if (repricers > 0) {
        await emit(ctx, [{ kind: 'alert', code: 'OFFERS_WITH_CHANNEL_PRICING', severity: 'WARNING', details: { offers: repricers } }]);
      }
      return { offers, recorded, catalogued, withChannelPricing, stop: stop!, resumed: startedFrom !== null, externalEdits, circleStartedAt };
    },

    /** Р-118: снятие остановки по недоверию каналу — только человек; права, второй фактор и заметку проверяют хранилище и БД */
    async releaseDistrust(ctx: AdapterCallContext, distrustId: string, actor: { membershipId: string; userId: string; mfa: boolean }, note: string): Promise<{ released: boolean }> {
      const result = await store.releaseDistrust(ctx.tenantId, distrustId, { ...actor, note, at: deps.now() });
      if (result !== 'RELEASED') return { released: false };
      await emit(ctx, [
        { kind: 'log', level: 'INFO', code: 'DISTRUST_RELEASED', message: 'DISTRUST_RELEASED', details: { distrustId, membershipId: actor.membershipId } },
        { kind: 'alert', code: 'PRICING_CHANNEL_TRUST_RESTORED', severity: 'WARNING', details: { distrustId } },
      ]);
      return { released: true };
    },

    /** Р-52: ручное снятие — без ограничения числа попыток, с обязательной заметкой */
    async releaseHaltManually(ctx: AdapterCallContext, haltId: string, actor: { membershipId: string; userId: string; mfa: boolean }, note: string): Promise<{ released: boolean }> {
      const halt = await store.getHalt(ctx.tenantId, haltId);
      if (!halt) return { released: false };
      await store.releaseHalt(ctx.tenantId, haltId, {
        kind: 'MANUAL_RELEASE', outcome: 'RELEASED', sampleSize: 0, failedCount: 0, details: {}, membershipId: actor.membershipId, userId: actor.userId, mfa: actor.mfa, note, at: deps.now(),
      });
      await emit(ctx, [
        { kind: 'log', level: 'INFO', code: 'HALT_MANUALLY_RELEASED', message: 'HALT_MANUALLY_RELEASED', details: { haltId, membershipId: actor.membershipId } },
        { kind: 'alert', code: 'PRICING_CHANNEL_RESUMED', severity: 'WARNING', details: { haltId, kind: 'MANUAL' } },
      ]);
      return { released: true };
    },
  };
}

export type PricingPipeline = ReturnType<typeof createPricingPipeline>;
