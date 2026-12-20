import type { ExplanationRuleset as DictionaryRuleset, MemberRole } from '@repracer/pricing-model';
import { COMPETITOR_DERIVED_RULES } from '@repracer/pricing-model';
import {
  floorCauseFromDatabase, convertMinor, storefrontPriceForMarginBp, type FxQuote } from '@repracer/pricing-model';
import { DEFAULT_RETRY_POLICY, retryPolicyFor } from '@repracer/write-dispatcher';
import {
  type BulkJobArtifact, type BulkJobCreated, type BulkJobInput, type BulkJobOutcome, type BulkJobProgress, type BulkJobRow,
  type ConsoleListingStatusRow, type ListingStatusRecord, type NotificationSourceFacts, type RawInboundNotificationEntry,
} from '@repracer/pricing-pipeline';
import { insertListingStatus, insertRawNotification } from './inbound.ts';
import { DEFAULT_SCHEDULED_RECOMPUTE_SECONDS, offerIdentityOf, type CompetitorOffer, type CompetitorQuery, type CompetitorSnapshot, type DiscoveryCatalogNote, type FieldWrite, type Instant, type ListingStatusObservation, type PricingHealthObservation, type WriteOutcome, type WriteRetryRule } from '@repracer/channel-port';
import type { CrossChannelReference, DailyRange } from '@repracer/input-sanity';
import type { GuardrailSet } from '@repracer/price-gate';
import type { OmnibusPriorPrice } from '@repracer/pricing-model';
import type { AcceptedSnapshot, BoundResolution, CostInputs, DistrustRef, HaltRef, PriceBounds, PriceIntentDraft, Reason, StopRef, StrategyDefinition } from '@repracer/pricing-model';
import { randomUUID } from 'node:crypto';
import type {
  AdminActor,
  BoundsEditInput,
  BoundsEditResult,
  BoundsEditRow,
  StrategySaveInput,
  StrategySaveResult,
  BoundsRead,
  CommittedDecision,
  CostImportBatch,
  CostImportResult,
  OfferCostInput,
  OfferCostResult,
  ConsoleDecisionRow,
  ConsoleScopeRow,
  ResumeScopeResult,
  ConsoleState,
  ConsoleStopRow,
  StopRecord,
  StopRelease,
  StopResult,
  StoredSnapshotRef,
  DecisionToCommit,
  DispatchRecorded,
  EvaluationCommit,
  EvaluationCommitResult,
  EvaluationContext,
  HaltInfo,
  HaltRecord,
  NotificationLossCheck,
  NotificationLossVerdict,
  PollCandidate,
  HaltReviewRecord, HaltSampleObservation, HaltSampleReview,
  PriceScopeContext,
  PricingStore,
  ProductKey,
  ScopeEvaluationContext,
  ShiftWindow,
  SnapshotOutcome, ConsoleAuditRow, MemberRoleChangeResult, ConsoleIntentRow, ConsoleWriteRow, ConsoleRejectedSnapshotRow, DecisionPageQuery, DecisionPage, DecisionDetail, ScopeDecisionStats, ConsoleStateOptions, ConsoleCatalogPage, ConsoleCatalogFactsQuery, ConsoleCatalogFacts, InterventionSlice, FeedPageQuery, FeedPage, FeedPageItem, FeedStatusGroup, WorldCounters, ConsoleDistrustRow, ConsoleStrategyVersionRow, DiscountAnnouncementInput, DiscountAnnouncementRow, DiscountAnnounceResult, PriceEvidenceDay, StrategyAssignInput, StrategyUnassignInput, StrategyUnassignResult, ConsoleOfferChannelPricingRow, ConsolePricingHealthRow, InboundNotificationEntry, OfferChannelPricingObservation, DiscoveredCatalogOffer, DiscoveryStop, OnboardingProgressRow, OnboardingProgressInput, OnboardingStepStatus, ChannelAccountRow, ChannelObservation, FloorRaiseAfter, FloorRaiseCandidate, BuyboxHolderObservation, BuyboxSpanRow, CompetitionData, CompetitionDataRow, OfferPageFilter,
  BoundsImportResult, BoundsImportRowInput, ImportKind, ImportRunInput, ImportRunRow, StrategiesImportInput, StrategiesImportResult, ProductDetailsImportInput, ProductDetailsImportResult,
  ClearanceRef, ClearanceChangeRow, ClearanceEnableInput, ClearanceEnableResult, ClearanceDisableResult, ClearanceState, ClearanceEnded, FeeExpiryNotice,
  DefaultStrategyResult, DefaultStrategyRow, StrategyAssignmentRef, DefaultRuleReason, PricingSwitchRef } from '@repracer/pricing-pipeline';
import { ATTENTION_REASONS, CREEP_PAUSE_PERIODS, CREEP_STALE_PERIODS, DATA_QUALITY_CODES, DECISION_CAUSES, DECISION_OUTCOME_GROUPS, FLOOR_REJECTIONS, OFFER_MONEY_FILTERS, OVERVIEW_VISIT_GAP_MINUTES, FEED_IN_FLIGHT_STATUSES, FEED_NOT_SENT_STATUSES, INTERVENTION_SLICE_LIMIT, PRICING_MODE_OF_FILTER, requestedFirstWindow } from '@repracer/pricing-pipeline';
import type { AttentionCounts, AttentionFilter, AttentionReason, DecisionCauseCount, PriceChecks, FreshnessRow, OfferMoneyFilter, OfferSetupFilter, ReadinessFacts } from '@repracer/pricing-pipeline';
import { inSequence, inTenant, RollbackWith, type PgPool, type Tx } from './db.ts';
import { PgWriteQueueStore } from './write-queue.ts';
import { IMPORT_RUN_COLUMNS, importRunRow, insertImportRun } from './import-runs.ts';

/**
 * PricingStore на реальной схеме. Инварианты — в БД: RLS с FORCE, append-only, монотонность версий,
 * отложенная проверка границ, проверки при отправке. Хранилище их не дублирует, а переводит ошибки БД в причины.
 *
 * Р-59: оценка снимка — одно чтение контекста (одна транзакция, один запрос), одна транзакция фиксации и итог отправки.
 * Состояние предложения в схеме — канонический верхний регистр (offer_mapping.condition DEFAULT 'NEW'),
 * в порте канала — код канала в нижнем регистре.
 */

type Row = Record<string, any>;

export interface PgPricingStoreOptions {
  /**
   * Р-90: пул административного сервиса (роль repracer_admin) — остановки человеком и ручное снятие системной остановки.
   * Без него эти действия недоступны: путь решения работает ролью repracer_app, у которой прав на них нет.
   */
  adminPool?: PgPool;
  /**
   * Р-90, Р-139: пул фонового исполнителя массовых операций (роль repracer_bulk_worker) — аренда, ход и итог задания. Отдельная
   * роль, потому что это записи МАШИНЫ: ход меняется раз в секунду, и человека за ним нет. Создаёт задание административная
   * роль — от имени человека и в аудите.
   */
  bulkWorkerPool?: PgPool;
  /**
   * Только для замера шага 9: окно сдвига из журнала движений (DISTINCT ON по competitor_move, как в шаге 8)
   * вместо проекции competitor_move_latest [OQ-93]. В работе — projection.
   */
  shiftWindowSource?: 'projection' | 'move_log';
}

const dbCondition = (c: string) => c.toUpperCase();
/** Форма идентификатора базы — строка не этой формы не находится (вместо отказа приведения типа) */
const UUID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const portCondition = (c: string) => c.toLowerCase();
const iso = (v: string) => new Date(v).toISOString();

/** Шаг 97: правила цены из данных конкурентов — единственный список кода (`COMPETITOR_DERIVED_RULES`), а не своя копия */
const COMPETITOR_RULES = [...COMPETITOR_DERIVED_RULES];

/**
 * Строки единицы записи цены: предложение, единица, товар, версии записи, стратегия.
 * Р-91: подрез стратегии — из channel_data.pricing_strategy_undercut (18 месяцев после замены версии), не из вечной версии стратегии
 */
/**
 * Шаг 68 (K3): страны ЕС — правила Omnibus и §11 PAngV действуют там [Р-123]. Страну витрины знает справочник витрин (`platform.marketplace`);
 * у тенанта витрина ЕС — когда она есть у неотключённого аккаунта. Список стран — состав ЕС, а не «цена брутто»: НДС есть и вне ЕС (A-24)
 */
const EU_COUNTRIES = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'] as const;
const EU_STOREFRONTS_SQL = (tenant: string) => `EXISTS (SELECT 1 FROM tenant_data.channel_account a
                 JOIN platform.marketplace pm ON pm.channel = a.channel AND pm.marketplace = ANY (a.marketplaces)
                WHERE a.tenant_id = ${tenant} AND a.disconnected_at IS NULL AND pm.country IN (${EU_COUNTRIES.map((c) => `'${c}'`).join(', ')}))`;

/** Шаг 101 [Р-226]: ориентир и фильтр «Compete with» версии — из строки подреза; NULL — умолчание типа, в параметрах поля нет */
export function strategyChoice(r: { anchor?: string | null; compete_with?: string | null }): { anchor?: string; competeWith?: string } {
  return { ...(r.anchor ? { anchor: r.anchor } : {}), ...(r.compete_with ? { competeWith: r.compete_with } : {}) };
}

const SCOPE_COLUMNS = `
  s.write_scope_id, s.product_id, s.channel_account_id, s.channel, m.marketplace, m.region, m.external_unit_id, m.external_sku, m.external_listing_id, m.external_offer_id, m.channel_product_ref, m.condition,
  s.scope_key, p.gtin, p.sku AS label_sku, CASE WHEN p.title_channel_read_at IS NULL THEN p.title END AS label_title, s.currency, s.price_basis, s.tax_regime, s.pricing_mode, s.status, s.pricing_strategy_id, s.pricing_strategy_version, s.created_at,
  CASE WHEN ud.undercut_minor IS NULL THEN ps.params ELSE ps.params || jsonb_build_object('undercutMinor', ud.undercut_minor)
       -- Шаг 97 [Р-91]: гандикап «Win the Buy Box» — там же, где подрез
       || CASE WHEN ud.fulfillment_handicap_minor IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('fulfillmentHandicapMinor', ud.fulfillment_handicap_minor) END
       -- Шаг 101 [Р-226]: ориентир и фильтр «Compete with» — там же (решение владельца, 0195); NULL — умолчание типа
       || jsonb_strip_nulls(jsonb_build_object('anchor', ud.anchor, 'competeWith', ud.compete_with)) END AS strategy_params,
  ss.latest_version_accepted, ss.last_sent_amount_minor,
  -- Шаг 64 (живой прогон продавца из США): предложение тени — только у аккаунта В ТЕНИ. После перевода в бой оно в строке остаётся, и
  -- движок считал цену «уже предложенной тенью» — фиксированная цена eBay в бою не уходила никогда
  CASE WHEN (SELECT ca.write_mode FROM tenant_data.channel_account ca
              WHERE ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id) = 'SHADOW'
       THEN ss.last_shadow_amount_minor END AS last_shadow_amount_minor,
  -- Р-212 (шаг 74): последняя БОЕВАЯ ступень лестницы к полу за сутки — от неё пауза до следующей, и её цена отличает продолжение
  -- лестницы от новой; индекс price_decision_ladder_scope_idx (0182). Секции решений — по времени намерения: оно не раньше решения
  -- больше чем на срок намерения, и фильтр по нему отсекает старые секции (ревью шага 74)
  (SELECT json_build_object('at', ld.decided_at, 'final', ld.final_amount_minor) FROM channel_data.price_decision ld
    WHERE ld.tenant_id = s.tenant_id AND ld.write_scope_id = s.write_scope_id AND ld.ladder_from_minor IS NOT NULL AND NOT ld.shadow
      AND ld.decided_at > $2::timestamptz - interval '1 day' AND ld.decided_at <= $2::timestamptz
      AND ld.intent_created_at > $2::timestamptz - interval '2 days'
    ORDER BY ld.decided_at DESC LIMIT 1) AS last_ladder_step`;

/**
 * Шаг 97 [Р-219]: состояние подъёма «Win the Buy Box» — последний одобренный подъём, последний возврат после потери и последнее взятие
 * Buy Box за сутки, по горячим намерениям (3 суток) и их решениям; индекс price_intent_scope_idx. Отдельный запрос, а не колонка общего
 * списка единицы: три коррелированных подзапроса в общем списке удваивали ПЛАНИРОВАНИЕ каждого запроса контекста (10 → 20 мс на снимок, замер
 * поручения 2 по шагу 97) и раздували выражение, которое JIT компилирует в CI. Выполняется только когда среди единиц есть «Win the Buy Box»
 */
const CREEP_SQL = `
SELECT i.write_scope_id, i.created_at, d.decided_at, d.final_amount_minor, x ->> 'code' AS code, x -> 'params' AS params
  FROM channel_data.price_intent i
  JOIN channel_data.price_decision d ON d.tenant_id = i.tenant_id AND d.intent_created_at = i.created_at AND d.price_intent_id = i.price_intent_id
 CROSS JOIN LATERAL jsonb_array_elements(i.rationale -> 'explanation') x
 WHERE i.tenant_id = $1 AND i.write_scope_id = ANY ($3::uuid[]) AND i.rule_code = 'WIN_BUYBOX' AND d.outcome = 'APPROVED'
   AND i.created_at > $2::timestamptz - interval '1 day' AND i.created_at <= $2::timestamptz
   AND x ->> 'code' IN ('CREEP_UP', 'CREEP_STEP_BACK', 'BUYBOX_WIN_TARGET')`;

/** Подставляет состояние подъёма единицам «Win the Buy Box»; у прочих стратегий — без запроса */
/** Шаг 107: канал единицы, из строки контекста — у контекста оценки поля канала нет, а рамки цены канала называет только Amazon */
const channelOfContext = new WeakMap<ScopeEvaluationContext, string>();

/**
 * Шаг 107 [Р-233]: рамки цены, заданные продавцом в канале, по последнему наблюдению предложения единицы — только со значениями в валюте
 * единицы (иначе предложение заблокировано целиком, 0205). Отдельным простым проходом и только у единиц Amazon (рамки называет только он),
 * а не подзапросом общего запроса контекста: тот читается на каждую оценку и каждую единицу предпросмотра, и лишний подзапрос в нём —
 * планирование на каждое чтение (класс шага 97.1; первая редакция шага 107 — предпросмотр 10 000 предложений в CI с 125 до 147 с)
 */
const CHANNEL_BOUNDS_SQL = `
SELECT m.price_write_scope_id AS write_scope_id, o.channel_min_minor, o.channel_max_minor
  FROM tenant_data.offer_mapping m
  JOIN tenant_data.write_scope s ON s.tenant_id = m.tenant_id AND s.write_scope_id = m.price_write_scope_id
  JOIN LATERAL (SELECT x.channel_bounds, x.channel_min_minor, x.channel_max_minor, x.bounds_currency FROM channel_data.offer_channel_pricing x
                 WHERE x.tenant_id = m.tenant_id AND x.channel_account_id = m.channel_account_id AND x.marketplace = m.marketplace AND x.external_sku = m.external_sku
                 ORDER BY x.observed_at DESC, x.recorded_at DESC LIMIT 1) o ON true
 WHERE m.tenant_id = $1 AND m.price_write_scope_id = ANY ($2::uuid[]) AND m.external_sku IS NOT NULL
   AND o.channel_bounds AND o.bounds_currency = s.currency`;

/**
 * Шаг 196.1 (D-04, решение владельца 2026-12-13) [Р-115]: заблокированные единицы, причина блока которых — Amazon Automate Pricing, движок
 * не оценивает. Причину называет база (`tenant_data.write_scope_block_reason`, 0245) — то же правило у стража снятия и у кнопки Resume.
 * Только у заблокированных единиц Amazon: у остальных запроса нет вовсе
 */
const AUTOMATE_PRICING_BLOCKED_SQL = `
SELECT id AS write_scope_id FROM unnest($2::uuid[]) AS id
 WHERE tenant_data.write_scope_block_reason($1, id) = 'CHANNEL_REPRICER_ACTIVE'`;

async function withChannelBounds(tx: Tx, tenantId: string, contexts: ScopeEvaluationContext[]): Promise<void> {
  for (const c of contexts) { c.channelBounds = null; c.automatePricingBlocked = false; }
  const amazon = contexts.filter((c) => channelOfContext.get(c) === 'AMAZON');
  if (amazon.length === 0) return;
  const blocked = amazon.filter((c) => c.scope.status === 'BLOCKED');
  if (blocked.length > 0) {
    const { rows } = await tx.query(AUTOMATE_PRICING_BLOCKED_SQL, [tenantId, blocked.map((c) => c.scope.writeScopeId)]);
    const automated = new Set((rows as Row[]).map((r) => String(r.write_scope_id)));
    for (const c of blocked) c.automatePricingBlocked = automated.has(c.scope.writeScopeId);
  }
  const { rows } = await tx.query(CHANNEL_BOUNDS_SQL, [tenantId, amazon.map((c) => c.scope.writeScopeId)]);
  const byScope = new Map((rows as Row[]).map((r) => [String(r.write_scope_id), r]));
  for (const c of amazon) {
    const r = byScope.get(c.scope.writeScopeId);
    if (r) c.channelBounds = { minMinor: r.channel_min_minor === null ? null : Number(r.channel_min_minor), maxMinor: r.channel_max_minor === null ? null : Number(r.channel_max_minor) };
  }
}

/**
 * Шаг 116 [Р-241]: живая строка единицы — отдельным простым запросом, как подъём и рамки канала: подзапрос в общем запросе контекста стоил бы планирования на каждую оценку
 * (шаг 97.1). Строка записана в другом режиме аккаунта — состояние забыто, счётчик остаётся: решение в новом режиме не прячется за строкой прежнего
 */
async function withNoChange(tx: Tx, tenantId: string, contexts: ScopeEvaluationContext[]): Promise<void> {
  if (contexts.length === 0) return;
  const { rows } = await tx.query(
    `SELECT st.write_scope_id, CASE WHEN st.shadow = (ca.write_mode = 'SHADOW') THEN st.state END AS state, st.decided_at, st.repeats, st.last_evaluated_at
       FROM tenant_data.price_no_change_state st
       JOIN tenant_data.write_scope s ON s.tenant_id = st.tenant_id AND s.write_scope_id = st.write_scope_id
       JOIN tenant_data.channel_account ca ON ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id
      WHERE st.tenant_id = $1 AND st.write_scope_id = ANY ($2::uuid[])`,
    [tenantId, contexts.map((c) => c.scope.writeScopeId)]);
  const byScope = new Map(rows.map((r) => [r.write_scope_id as string, r]));
  for (const c of contexts) {
    const r = byScope.get(c.scope.writeScopeId);
    c.scope.noChange = r ? { state: r.state ?? null, decidedAt: iso(r.decided_at), repeats: Number(r.repeats), lastEvaluatedAt: iso(r.last_evaluated_at) } : null;
  }
}

async function withCreep(tx: Tx, tenantId: string, now: Instant, contexts: ScopeEvaluationContext[]): Promise<void> {
  // Состояние подъёма нужно только стратегии с подъёмом: шаг назад и пауза бывают только после ступени подъёма
  const win = contexts.filter((c) => c.scope.strategy?.params.type === 'WIN_BUYBOX' && c.scope.strategy.params.creepUp);
  if (win.length === 0) return;
  // Один простой проход по одобренным решениям «Win the Buy Box» за сутки; последнее по времени намерения каждого вида — в коде (замер
  // поручения 2 по шагу 97: три коррелированных подзапроса стоили ~11 мс планирования на каждую оценку)
  const { rows } = await tx.query(CREEP_SQL, [tenantId, now, win.map((c) => c.scope.writeScopeId)]);
  const latest = new Map<string, Row>();
  for (const r of rows as Row[]) {
    const k = `${r.write_scope_id}|${r.code}`;
    const prev = latest.get(k);
    if (!prev || Date.parse(iso(r.created_at)) > Date.parse(iso(prev.created_at))) latest.set(k, r);
  }
  for (const c of win) {
    const up = latest.get(`${c.scope.writeScopeId}|CREEP_UP`);
    const back = latest.get(`${c.scope.writeScopeId}|CREEP_STEP_BACK`);
    const take = latest.get(`${c.scope.writeScopeId}|BUYBOX_WIN_TARGET`);
    (c.scope as { creep: unknown }).creep = {
      lastUp: up ? { at: iso(up.decided_at), fromMinor: Number(up.params?.fromMinor), toMinor: Number(up.final_amount_minor) } : null,
      lastBack: back ? { at: iso(back.decided_at), lostAtMinor: Number(back.params?.lostAtMinor) } : null,
      lastTake: take ? { at: iso(take.decided_at) } : null,
    };
  }
}

const SCOPE_FROM = `
    FROM tenant_data.offer_mapping m
    JOIN tenant_data.write_scope s
      ON s.tenant_id = m.tenant_id AND s.write_scope_id = m.price_write_scope_id AND s.field = 'PRICE' AND s.status <> 'RETIRED'
    JOIN tenant_data.product p ON p.tenant_id = s.tenant_id AND p.product_id = s.product_id
    JOIN tenant_data.write_scope_sync_state ss ON ss.tenant_id = s.tenant_id AND ss.write_scope_id = s.write_scope_id
    LEFT JOIN tenant_data.pricing_strategy ps
      ON ps.tenant_id = s.tenant_id AND ps.pricing_strategy_id = s.pricing_strategy_id AND ps.version = s.pricing_strategy_version
    LEFT JOIN channel_data.pricing_strategy_undercut ud
      ON ud.tenant_id = ps.tenant_id AND ud.pricing_strategy_id = ps.pricing_strategy_id AND ud.version = ps.version
   WHERE m.tenant_id = $1 AND m.status <> 'ENDED'`;

/**
 * Шаг 146 (#34, ярус 1): причины «требует внимания» — условия по единице `s` и предложению `m` каталога (`SCOPE_FROM`). Одни и те же
 * фрагменты у фильтра Offers (`offerSelection`) и у итогов строки состояния (`consoleCatalogFacts.attention`): число в строке и выборка по
 * её ссылке — одно правило по построению. Правило экрана без базы — `attentionReasons` модели экранов; оно читает то же, что загрузчик
 * мира: последнее наблюдение ценообразования канала, последнее состояние публикации и статус листинга, себестоимость с действующей оценкой
 * комиссии (`cost` строки каталога), журнал выключения. Равенство на всех мирах стенда держит `console-screens-targeted.pg.test.ts`.
 * `now` — номер параметра момента (себестоимость и оценка комиссии действуют на момент)
 */
const LATEST_CHANNEL_PRICING = (cond: string) => `EXISTS (SELECT 1 FROM (SELECT x.automated_pricing, x.channel_bounds, x.bounds_currency FROM channel_data.offer_channel_pricing x
    WHERE x.tenant_id = m.tenant_id AND x.channel_account_id = s.channel_account_id AND x.marketplace = m.marketplace
      AND x.external_sku = coalesce(m.external_unit_id, m.external_sku, '')
    ORDER BY x.observed_at DESC, x.recorded_at DESC LIMIT 1) o WHERE ${cond})`;
// Момент — параметром запроса, и только у той причины, что его читает (лишний параметр PostgreSQL не принимает)
const ATTENTION_SQL: Readonly<Record<AttentionReason, (now: () => string) => string>> = {
    NO_UNIT_COST: (now) => `NOT (EXISTS (SELECT 1 FROM tenant_data.cost_profile cp
                                 WHERE cp.tenant_id = s.tenant_id AND cp.product_id = s.product_id AND cp.valid_from <= ${now()}::timestamptz
                                   AND (cp.channel_account_id IS NULL OR (cp.channel_account_id = s.channel_account_id AND cp.marketplace = m.marketplace)))
                    AND EXISTS (SELECT 1 FROM channel_data.fee_estimate fe
                                 WHERE fe.tenant_id = s.tenant_id AND fe.write_scope_id = s.write_scope_id AND fe.valid_until > ${now()}::timestamptz
                                   AND jsonb_typeof(fe.fee_model -> 'feeRateBp') = 'number' AND jsonb_typeof(fe.fee_model -> 'fixedFeeMinor') = 'number'))`,
    AUTOMATED_PRICING: () => LATEST_CHANNEL_PRICING('o.automated_pricing'),
    // Рамки Amazon без значений в валюте предложения — в тени и в бою (`channelBoundsUnread`, Р-250)
    CHANNEL_BOUNDS: () => LATEST_CHANNEL_PRICING('NOT o.automated_pricing AND o.channel_bounds AND o.bounds_currency IS DISTINCT FROM s.currency'),
    NOT_BUYABLE: () => `(EXISTS (SELECT 1 FROM (SELECT l.buyable FROM channel_data.listing_status l
                                           WHERE l.tenant_id = m.tenant_id AND l.channel_account_id = s.channel_account_id AND l.marketplace = m.marketplace
                                             AND l.external_sku = coalesce(m.external_unit_id, m.external_sku, '') AND l.buyable IS NOT NULL
                                           ORDER BY l.observed_at DESC, l.recorded_at DESC LIMIT 1) ls WHERE NOT ls.buyable)
                   OR EXISTS (SELECT 1 FROM (SELECT h.issue_type FROM channel_data.offer_pricing_health h
                                              WHERE h.tenant_id = m.tenant_id AND h.channel_account_id = s.channel_account_id AND h.marketplace = m.marketplace
                                                -- Шаг 168: состояние предложения — без учёта регистра, как у экрана и прочих чтений наблюдений (у Walmart «new», у предложения «NEW»)
                                                AND h.channel_product_ref = m.channel_product_ref AND lower(h.condition) = lower(m.condition)
                                              ORDER BY h.event_time DESC, h.recorded_at DESC LIMIT 1) ph
                               WHERE ph.issue_type = 'WALMART_UNPUBLISHED_UNCOMPETITIVE_PRICE'))`,
    // Выключил человек (Р-242): режим OFF и последняя строка журнала выключения — OFF
    TURNED_OFF: () => `(s.pricing_mode = 'OFF' AND (SELECT j.action FROM tenant_data.offer_pricing_switch j
                                               WHERE j.tenant_id = s.tenant_id AND j.write_scope_id = s.write_scope_id ORDER BY j.seq DESC LIMIT 1) = 'OFF')`,
    // Шаг 216: цена ниже безубыточности вне распродажи — то же выражение, что фильтр Money (одно правило, не копия)
    BELOW_BREAK_EVEN: (now) => MONEY_SQL.BELOW_BREAK_EVEN(now),
};
/**
 * Шаг 170 (#35): фильтр Setup Offers — чего не хватает для включения. Правило экрана: стратегии нет (`strategy` строки каталога — по
 * `pricing_strategy_id`) или минимальная либо максимальная цена не разрешается (`bounds.*.status` — последние версии уровней единицы и товара
 * той же валюты и базы, как `BOUNDS_ROWS`; то же — функции `effective_min_price` / `effective_max_price`)
 */
/**
 * Шаг 171 (#34): финансовые исключения фильтра Money — правило экрана: режим распродажи действует (`active_clearance`, как `clearance` строки
 * каталога), цена ниже безубыточности вне распродажи (текущая цена — как `currentPriceMinor` каталога, безубыточность — `break_even_floor`)
 */
const CURRENT_PRICE_SQL = `CASE WHEN ss.latest_version_accepted > 0 AND ss.last_sent_amount_minor IS NOT NULL THEN ss.last_sent_amount_minor
       ELSE (SELECT o.observed_amount_minor FROM channel_data.observed_channel_state o WHERE o.tenant_id = s.tenant_id AND o.write_scope_id = s.write_scope_id AND o.field = 'PRICE') END`;
const CLEARANCE_ON_SQL = (now: string) => `EXISTS (SELECT 1 FROM tenant_data.active_clearance(s.tenant_id, s.write_scope_id, ${now}::timestamptz))`;
const MONEY_SQL: Readonly<Record<OfferMoneyFilter, (now: () => string) => string>> = {
  CLEARANCE: (now) => CLEARANCE_ON_SQL(now()),
  BELOW_BREAK_EVEN: (now) => `(NOT ${CLEARANCE_ON_SQL(now())} AND (${CURRENT_PRICE_SQL}) < (SELECT b.floor_minor FROM tenant_data.break_even_floor(s.tenant_id, s.write_scope_id, ${now()}::timestamptz) b))`,
};

/**
 * Шаг 171 (#34): причина решения — правило `decisionCause` (pricing-pipeline) выражением над строкой решения `d`; предыдущее решение
 * предложения — по (момент, номер), индекс (tenant_id, write_scope_id, decided_at DESC) из 0117
 */
const DECISION_CAUSE_SQL = `CASE
    WHEN d.outcome = 'HELD' THEN 'STOPS'
    WHEN d.no_change_reason = ANY ('{${DATA_QUALITY_CODES.join(',')}}'::text[]) THEN 'DATA_QUALITY'
    WHEN d.rule_code = 'FLOOR_RAISE' OR d.rejection_reason = ANY ('{${FLOOR_REJECTIONS.join(',')}}'::text[])
      OR (d.outcome = 'APPROVED' AND d.final_amount_minor IS NOT NULL AND d.final_amount_minor = d.effective_floor_minor) THEN 'FLOOR_HOLDS'
    WHEN EXISTS (SELECT 1 FROM (SELECT p.pricing_strategy_id, p.pricing_strategy_version FROM channel_data.price_decision p
                                 WHERE p.tenant_id = d.tenant_id AND p.write_scope_id = d.write_scope_id
                                   AND (p.decided_at, p.price_decision_id) < (d.decided_at, d.price_decision_id)
                                 ORDER BY p.decided_at DESC, p.price_decision_id DESC LIMIT 1) prev
                  WHERE (prev.pricing_strategy_id, prev.pricing_strategy_version) IS DISTINCT FROM (d.pricing_strategy_id, d.pricing_strategy_version)) THEN 'STRATEGY_CHANGE'
    WHEN d.trigger_type = 'COST_CHANGE' THEN 'COST_CHANGE'
    WHEN d.trigger_type = 'COMPETITOR_CHANGE' THEN 'COMPETITORS'
    ELSE 'OTHER' END`;

const SETUP_SQL: Readonly<Record<OfferSetupFilter, string>> = {
  NO_STRATEGY: `s.pricing_strategy_id IS NULL`,
  NO_BOUNDS: `(tenant_data.effective_min_price(s.tenant_id, s.write_scope_id) IS NULL OR tenant_data.effective_max_price(s.tenant_id, s.write_scope_id) IS NULL)`,
};

function attentionWhere(filter: AttentionFilter, now: () => string): string {
  return filter === 'ANY' ? `(${ATTENTION_REASONS.map((r) => ATTENTION_SQL[r](now)).join(' OR ')})` : ATTENTION_SQL[filter](now);
}

/**
 * Шаг 67: каталог НАЗВАННЫХ единиц (страница экрана, найденные, примеры) — каждая таблица каталога ограничена своим списком: единица,
 * предложение и состояние — списком единиц, товар — списком их товаров. Тогда при любом порядке соединений и любой статистике каждая
 * таблица отдаёт не больше размера списка. Свободный план без статистики (свежий каталог: демо, новый тенант, первый импорт) соединял
 * предложения тенанта × товары тенанта и отбрасывал миллионы строк: мир страницы демо из 200 предложений — 1 999 950 строк и 10 с на 50
 * единицах. Закреплённый порядок соединений не помог — планировщик меняет стороны соединения местами: на 10 000 он взял внешними единицы
 * тенанта и на каждую заново сканировал его предложения (22 с на 50 единицах, живой прогон консоли). Хеш-соединения, как у каталога
 * целиком, прошли бы весь каталог ради страницы (ревью шага 66, находка 8)
 */
const listedScopes = (idsParam: string, productIdsParam: string) =>
  ` AND s.write_scope_id = ANY (${idsParam}::uuid[]) AND m.price_write_scope_id = ANY (${idsParam}::uuid[])` +
  ` AND ss.write_scope_id = ANY (${idsParam}::uuid[]) AND p.product_id = ANY (${productIdsParam}::uuid[])`;

/** Последние версии границ на обоих уровнях — как tenant_data.effective_min_price / effective_max_price; alias sc */
const BOUNDS_ROWS = `
  SELECT coalesce(json_agg(b), '[]') FROM (
    (SELECT 'min' AS bound, 'WRITE_SCOPE' AS level, x.min_price_id AS id, x.amount_minor, x.is_active FROM tenant_data.min_price x
      WHERE x.tenant_id = $1 AND x.scope_type = 'WRITE_SCOPE' AND x.write_scope_id = sc.write_scope_id ORDER BY x.version DESC LIMIT 1)
    UNION ALL
    (SELECT 'min', 'PRODUCT', x.min_price_id, x.amount_minor, x.is_active FROM tenant_data.min_price x
      WHERE x.tenant_id = $1 AND x.scope_type = 'PRODUCT' AND x.product_id = sc.product_id AND x.currency = sc.currency AND x.price_basis = sc.price_basis
      ORDER BY x.version DESC LIMIT 1)
    UNION ALL
    (SELECT 'max', 'WRITE_SCOPE', x.max_price_id, x.amount_minor, x.is_active FROM tenant_data.max_price x
      WHERE x.tenant_id = $1 AND x.scope_type = 'WRITE_SCOPE' AND x.write_scope_id = sc.write_scope_id ORDER BY x.version DESC LIMIT 1)
    UNION ALL
    (SELECT 'max', 'PRODUCT', x.max_price_id, x.amount_minor, x.is_active FROM tenant_data.max_price x
      WHERE x.tenant_id = $1 AND x.scope_type = 'PRODUCT' AND x.product_id = sc.product_id AND x.currency = sc.currency AND x.price_basis = sc.price_basis
      ORDER BY x.version DESC LIMIT 1)
  ) b`;

const HALT_WHERE = `
    FROM channel_data.pricing_halt h
   WHERE h.tenant_id = $1 AND h.channel_account_id = sc.channel_account_id AND h.released_at IS NULL
     AND (h.marketplace IS NULL OR h.marketplace = sc.marketplace)
   LIMIT 1`;
const ACTIVE_HALT = `SELECT h.pricing_halt_id ${HALT_WHERE}`;
const ACTIVE_HALT_JSON = `SELECT json_build_object('haltId', h.pricing_halt_id, 'reasonCode', h.reason_code, 'marketplace', h.marketplace, 'haltedAt', h.halted_at) ${HALT_WHERE}`;

/** Остановка по недоверию каналу [Р-118]: все цены; как channel_data.channel_distrust_for (0082) */
const DISTRUST_WHERE = `
    FROM channel_data.channel_distrust d
   WHERE d.tenant_id = $1 AND d.channel_account_id = sc.channel_account_id AND d.released_at IS NULL
     AND (d.marketplace IS NULL OR d.marketplace = sc.marketplace)
   ORDER BY d.detected_at
   LIMIT 1`;
const ACTIVE_DISTRUST = `SELECT d.channel_distrust_id ${DISTRUST_WHERE}`;
const ACTIVE_DISTRUST_JSON = `SELECT json_build_object('distrustId', d.channel_distrust_id, 'reasonCode', d.reason_code, 'marketplace', d.marketplace, 'detectedAt', d.detected_at) ${DISTRUST_WHERE}`;

/**
 * Шаг 73 (ревью, находка 1): единица под остановкой человеком [Р-69] или недоверием каналу [Р-118] переоценку по запросу не получает —
 * Gate всё равно удержал бы цену, а каждый заход оставлял бы решение; запрос ждёт снятия остановки. Как STOP_WHERE и DISTRUST_WHERE,
 * но по единице `s` без её витрины в строке
 */
const FLOOR_RAISE_NOT_HELD = `NOT EXISTS (SELECT 1 FROM tenant_data.price_stop st
                  WHERE st.tenant_id = s.tenant_id AND st.released_at IS NULL
                    AND (st.scope_type = 'TENANT' OR (st.channel_account_id = s.channel_account_id AND (st.scope_type = 'CHANNEL_ACCOUNT'
                         OR EXISTS (SELECT 1 FROM tenant_data.offer_mapping m
                                     WHERE m.tenant_id = s.tenant_id AND m.price_write_scope_id = s.write_scope_id AND m.marketplace = st.marketplace)))))
            AND NOT EXISTS (SELECT 1 FROM channel_data.channel_distrust d
                  WHERE d.tenant_id = s.tenant_id AND d.channel_account_id = s.channel_account_id AND d.released_at IS NULL
                    AND (d.marketplace IS NULL OR EXISTS (SELECT 1 FROM tenant_data.offer_mapping m
                                     WHERE m.tenant_id = s.tenant_id AND m.price_write_scope_id = s.write_scope_id AND m.marketplace = d.marketplace)))`;

/** Остановка человеком [Р-69, Р-70]: тенант — на любой аккаунт; аккаунт; витрина */
const STOP_WHERE = `
    FROM tenant_data.price_stop st
   WHERE st.tenant_id = $1 AND st.released_at IS NULL
     AND (st.scope_type = 'TENANT'
          OR (st.channel_account_id = sc.channel_account_id AND (st.scope_type = 'CHANNEL_ACCOUNT' OR st.marketplace = sc.marketplace)))
   ORDER BY CASE st.scope_type WHEN 'TENANT' THEN 0 WHEN 'CHANNEL_ACCOUNT' THEN 1 ELSE 2 END
   LIMIT 1`;
const ACTIVE_STOP = `SELECT st.price_stop_id ${STOP_WHERE}`;
const ACTIVE_STOP_JSON = `SELECT json_build_object('stopId', st.price_stop_id, 'scope', st.scope_type, 'channelAccountId', st.channel_account_id,
  'marketplace', st.marketplace, 'stoppedAt', st.stopped_at, 'stoppedBy', st.stopped_by_membership_id) ${STOP_WHERE}`;

/**
 * Контекст решения по единице записи; $1 — тенант, $2 — момент оценки.
 * Подзапросы по price_history ограничены тенантом и временем константами: секции месяц × hash отсекаются
 * при планировании (в шаге 8 условие соединения по tenant_id давало 24 мс планирования на 0,4 мс исполнения).
 */
/**
 * Р-154 (шаг 35): потоки консоли — решения, намерения, записи, отклонённые снимки, аудит — читаются НЕ целиком, а страницей,
 * окном или агрегатом. Столбцы и отображения строк общие для всех запросов, чтобы страница и окно не разошлись по форме.
 */
const INTENT_COLUMNS = `price_intent_id, created_at, write_scope_id, pricing_strategy_id, pricing_strategy_version, trigger_type, source_event_id,
  proposed_amount_minor, currency, price_basis, inputs, rationale, expires_at, rule_code, reference_amount_minor`;
/** Шаг 97 [Р-220]: горизонт отрезка держателя Buy Box — дыра между снимками длиннее — «нет данных»; самый редкий ярус опроса — сутки (Р-47) */
export const BUYBOX_SPAN_HORIZON_HOURS = 24;

const DECISION_COLUMNS = `d.*, nc.repeats AS live_repeats, nc.last_evaluated_at AS live_checked_at, ref.competitor_snapshot_id, ref.source AS ref_source, ref.observed_at AS ref_observed_at`;
const DECISION_FROM = `FROM channel_data.price_decision d
  LEFT JOIN channel_data.price_decision_snapshot_ref ref ON ref.tenant_id = d.tenant_id AND ref.price_decision_id = d.price_decision_id
  LEFT JOIN tenant_data.price_no_change_state nc ON nc.tenant_id = d.tenant_id AND nc.write_scope_id = d.write_scope_id AND nc.state IS NOT NULL AND nc.decided_at = d.decided_at`;
const WRITE_HOT_COLUMNS = `w.channel_write_id, w.write_scope_id, w.price_decision_id, w.amount_minor, w.currency, w.price_basis, w.version, w.status,
  w.attempt_count, w.created_at, w.dispatched_at, w.accepted_at, w.next_attempt_at, w.last_error_code, w.end_reason, w.end_params,
  w.superseded_by_write_id, coalesce(d.competitor_derived, false) AS competitor_derived, w.confirmed_by_own_record`;
const WRITE_HISTORY_COLUMNS = `h.channel_write_id, h.write_scope_id, h.price_decision_id, h.amount_minor, h.currency, h.price_basis, h.version, h.final_status AS status,
  h.attempt_count, h.created_at, h.dispatched_at, h.accepted_at, NULL::timestamptz AS next_attempt_at, h.last_error_code, h.end_reason, h.end_params,
  h.superseded_by_write_id, coalesce(d.competitor_derived, false) AS competitor_derived, h.confirmed_by_own_record`;
/** Момент записи для ленты: применена → отправлена → создана */
const WRITE_AT = (alias: string) => `coalesce(${alias}.accepted_at, ${alias}.dispatched_at, ${alias}.created_at)`;
/**
 * Шаг 145 (аудит UX, 1.2): у истории удержанная тенью запись стоит в момент своего повода, как на экране тени; по этому выражению
 * построены индексы ленты истории (0235). В горячей очереди удержанных нет — они рождаются завершёнными
 */
const WRITE_AT_HISTORY = (alias: string) =>
  `coalesce(${alias}.accepted_at, ${alias}.dispatched_at, CASE WHEN ${alias}.final_status = 'SHADOW_HELD' THEN ${alias}.trigger_received_at END, ${alias}.created_at)`;

function intentRow(r: Row): ConsoleIntentRow {
  return {
    intentId: r.price_intent_id, writeScopeId: r.write_scope_id, strategyId: r.pricing_strategy_id, strategyVersion: r.pricing_strategy_version,
    trigger: { type: r.trigger_type, ...(r.source_event_id ? { sourceEventId: r.source_event_id } : {}) }, ruleCode: r.rule_code,
    intentClass: r.rationale.intentClass, proposedMinor: r.proposed_amount_minor, currentMinor: r.rationale.currentMinor ?? null,
    referenceMinor: r.reference_amount_minor, currency: r.currency, basis: r.price_basis, reason: r.rationale.reason, explanation: r.rationale.explanation ?? [],
    inputs: r.inputs, createdAt: iso(r.created_at), expiresAt: iso(r.expires_at),
  } as PriceIntentDraft & { intentId: string };
}

function decisionRow(r: Row): ConsoleDecisionRow {
  return {
    decisionId: r.price_decision_id, intentId: r.price_intent_id, writeScopeId: r.write_scope_id, outcome: r.outcome,
    decisionClass: r.intent_class === 'NO_OP' ? 'NO_OP' : r.intent_class, finalMinor: r.final_amount_minor, currency: r.currency, basis: r.price_basis,
    effectiveFloorMinor: r.effective_floor_minor, effectiveCeilingMinor: r.effective_ceiling_minor, minPriceIds: r.min_price_ids, maxPriceIds: r.max_price_ids,
    guardrailIds: r.guardrail_ids, rejectionReason: r.rejection_reason,
    reason: { code: r.rejection_reason ?? (r.outcome === 'APPROVED' ? 'APPROVED' : 'NO_CHANGE'), params: r.reason_params },
    checks: r.checks, alert: null, decidedAt: iso(r.decided_at), fx: r.fx, boundDeviationBp: r.bound_deviation_bp ?? null, explanation: r.explanation,
    noChangeReason: r.no_change_reason ?? null, gateProfile: r.gate_profile ?? null, sanityRuleset: r.sanity_ruleset ?? null,
    // Шаг 116 [Р-241]: повторы до этой строки и, у последней строки единицы, повторы после неё
    repeatsBefore: Number(r.repeats_before ?? 0),
    noChangeLive: r.live_repeats === null || r.live_repeats === undefined ? null : { repeats: Number(r.live_repeats), lastEvaluatedAt: iso(r.live_checked_at) },
    strategyId: r.pricing_strategy_id ?? null, strategyVersion: r.pricing_strategy_version ?? null, ruleCode: r.rule_code, trigger: r.trigger_type,
    proposedMinor: r.proposed_amount_minor,
    snapshotRef: r.competitor_snapshot_id ? { competitorSnapshotId: r.competitor_snapshot_id, source: r.ref_source, observedAt: iso(r.ref_observed_at) } : null,
    competitorView: r.competitor_view ?? null,
    // Шаг 137 (BUG-03, INV-02): журнал решений называет одобренное в тени «Held in shadow mode», а не «Approved», будто цена ушла
    shadow: r.shadow === true,
    // Шаг 102 [Р-227]: решение в режиме распродажи называет строку включения
    clearanceChangeId: r.clearance_change_id ?? null,
  };
}

function writeRow(r: Row): ConsoleWriteRow {
  return {
    channelWriteId: r.channel_write_id, writeScopeId: r.write_scope_id, decisionId: r.price_decision_id, amountMinor: r.amount_minor, currency: r.currency,
    basis: r.price_basis, version: r.version, status: r.status, attemptCount: r.attempt_count, competitorDerived: r.competitor_derived, createdAt: iso(r.created_at),
    dispatchedAt: r.dispatched_at ? iso(r.dispatched_at) : null, acceptedAt: r.accepted_at ? iso(r.accepted_at) : null,
    nextAttemptAt: r.next_attempt_at ? iso(r.next_attempt_at) : null, lastErrorCode: r.last_error_code, endReason: r.end_reason,
    endParams: r.end_params ?? {}, supersededByWriteId: r.superseded_by_write_id, confirmedByOwnRecord: r.confirmed_by_own_record === true,
  };
}

function rejectedSnapshotRow(r: Row): ConsoleRejectedSnapshotRow {
  return {
    rejectedSnapshotId: r.rejected_snapshot_id,
    key: { channelAccountId: r.channel_account_id, marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: portCondition(r.condition) },
    source: r.source, ...(r.source_event_id ? { sourceEventId: r.source_event_id } : {}), observedAt: iso(r.observed_at), receivedAt: iso(r.received_at),
    verdict: r.verdict, reasonCode: r.reason_code, alarmClass: r.alarm_class, details: r.details, ruleset: r.ruleset_version,
  };
}

function auditRow(r: Row): ConsoleAuditRow {
  // Шаг 89: событие канала — из журнала наблюдений канала, а не из журнала аудита; актёр — канал
  if (r.action === 'channel.offer_unpublished') {
    return {
      eventId: r.audit_event_id, at: new Date(r.changes.at).toISOString(), action: r.action, actorType: 'SYSTEM', membershipId: null, role: null, entityType: 'offer_pricing_health',
      entityId: r.entity_id, scope: null, channelAccountId: r.changes.channelAccountId ?? null, marketplace: r.changes.marketplace ?? null, note: null,
      channel: r.changes.channel ?? null, offerName: r.changes.offerName ?? null,
      elsewhere: r.changes.elsewhereMinor === null || r.changes.elsewhereMinor === undefined || !r.changes.currency ? null
        : { amountMinor: Number(r.changes.elsewhereMinor), currency: r.changes.currency, basis: 'NET' },
    };
  }
  const roleChange = r.action === 'membership.role_changed';
  return {
    eventId: r.audit_event_id, at: new Date(r.changes.at).toISOString(), action: r.action, actorType: r.actor_type, membershipId: r.actor_membership_id,
    // Шаг 88 [Р-213]: у остановки роль автора в момент действия пишет триггер; у смены роли (триггер 0058 её не пишет) — роль автора сейчас
    role: roleChange ? r.actor_role ?? null : r.changes.role ?? null,
    entityType: r.entity_type, entityId: r.entity_id, scope: r.changes.scope ?? null, channelAccountId: r.changes.channelAccountId ?? null,
    marketplace: r.changes.marketplace ?? null, note: r.changes.note ?? null,
    ...(roleChange ? { roleFrom: r.changes.roleFrom ?? null, roleTo: r.changes.roleTo ?? null, memberEmail: r.member_email ?? null, memberName: r.member_name ?? null } : {}),
  };
}

/**
 * Шаг 53 (ревью шага 52, находка 13): последняя запись цены единицы упёрлась в бюджет правок, и он НЕ обновился (`renewed = false`) или
 * обновился (`renewed = true`) — прошли сутки витрины или время обновления, названное каналом. Выражения тенанта, единицы, «сейчас» и
 * «сегодня витрины» передаёт вызывающий: контекст оценки и выбор единиц расписания устроены по-разному
 */
/** Шаг 55 (ревью шага 53, находка 6): время, названное каналом, решает само — смена суток витрины не обновляет окно канала, которое ещё не прошло */
function priceBudgetExhaustedSql(o: { tenant: string; scope: string; now: string; today: string; renewed: boolean; extra?: string }): string {
  const renewedExpr = `((h.end_params ->> 'resetsAt') IS NOT NULL AND (h.end_params ->> 'resetsAt')::timestamptz <= ${o.now}
      OR (h.end_params ->> 'resetsAt') IS NULL AND h.budget_day IS NOT NULL AND h.budget_day < (${o.today}))`;
  return `SELECT h.end_params, h.budget_day FROM tenant_data.write_scope_sync_state ss
     JOIN tenant_data.channel_write_history h ON h.tenant_id = ss.tenant_id AND h.write_scope_id = ss.write_scope_id AND h.version = ss.latest_version_created
    WHERE ss.tenant_id = ${o.tenant} AND ss.write_scope_id = ${o.scope} AND h.field = 'PRICE' AND h.final_status = 'BUDGET_EXHAUSTED'
      AND ((h.end_params ->> 'resetsAt') IS NOT NULL OR h.budget_day IS NOT NULL)
      AND ${o.renewed ? '' : 'NOT '}${renewedExpr}${o.extra ? ` AND ${o.extra}` : ''}`;
}

const SCOPE_JSON = `json_build_object(
  'row', row_to_json(sc),
  'observed', (SELECT o.observed_amount_minor FROM channel_data.observed_channel_state o
                WHERE o.tenant_id = $1 AND o.write_scope_id = sc.write_scope_id AND o.field = 'PRICE'),
  'recent', ARRAY(SELECT h.amount_minor FROM tenant_data.price_history h
                   WHERE h.tenant_id = $1 AND h.write_scope_id = sc.write_scope_id
                     AND h.accepted_at > $2::timestamptz - interval '7 days' AND h.accepted_at <= $2::timestamptz
                   ORDER BY h.accepted_at DESC LIMIT 3),
  'inFlight', ARRAY(SELECT w.amount_minor FROM tenant_data.channel_write w
                     WHERE w.tenant_id = $1 AND w.write_scope_id = sc.write_scope_id AND w.field = 'PRICE'
                       AND w.status IN ('DISPATCHED', 'ACCEPTED', 'FAILED')),
  -- Р-154: последняя применённая цена — по индексу единицы и времени, а не перебором всех записей тенанта
  'lastApplied', (SELECT json_build_object('amountMinor', h.amount_minor, 'acceptedAt', h.accepted_at) FROM tenant_data.price_history h
                   WHERE h.tenant_id = $1 AND h.write_scope_id = sc.write_scope_id AND h.corrects_price_history_id IS NULL
                   ORDER BY h.accepted_at DESC, h.price_history_id DESC LIMIT 1),
  'changes', (SELECT count(*) FROM tenant_data.price_history h
               WHERE h.tenant_id = $1 AND h.write_scope_id = sc.write_scope_id AND h.corrects_price_history_id IS NULL
                 AND h.accepted_at >= $2::timestamptz - interval '1 hour' AND h.accepted_at <= $2::timestamptz),
  -- Шаг 53: пока бюджет последней записи цены не обновился, новое решение уйти некуда — оценка пропускается без решения
  'budgetExhausted', (SELECT json_build_object('resetsAt', x.end_params ->> 'resetsAt', 'budgetDay', x.budget_day)
                        FROM (${priceBudgetExhaustedSql({ tenant: '$1', scope: 'sc.write_scope_id', now: '$2::timestamptz',
                          today: `SELECT ($2::timestamptz AT TIME ZONE m.time_zone)::date FROM platform.marketplace m WHERE m.channel = sc.channel AND m.marketplace = sc.marketplace AND m.time_zone IS NOT NULL`,
                          renewed: false })}) x LIMIT 1),
  'bounds', (${BOUNDS_ROWS}),
  -- Шаг 102 [Р-227]: действующий режим распродажи — пол распродажи заменяет весь пол. Часы базы, как у пола перед каждой отправкой (Р-83)
  'clearance', (SELECT json_build_object('changeId', ac.clearance_change_id, 'floorMinor', ac.floor_minor, 'currency', ac.currency, 'endsAt', ac.ends_at,
                       'note', ac.note, 'enabledAt', ac.created_at, 'enabledBy', ac.created_by_membership_id)
                  FROM tenant_data.active_clearance($1, sc.write_scope_id, now()) ac),
  'halt', (${ACTIVE_HALT_JSON}),
  'distrust', (${ACTIVE_DISTRUST_JSON}),
  'stop', (${ACTIVE_STOP_JSON}),
  -- Почему единица не активна: последняя ошибка канала, требующая человека
  'blocking', (SELECT json_build_object('errorCode', w.last_error_code, 'since', coalesce(w.dispatched_at, w.created_at))
                 FROM tenant_data.channel_write w
                WHERE w.tenant_id = $1 AND w.write_scope_id = sc.write_scope_id AND w.field = 'PRICE' AND sc.status <> 'ACTIVE'
                  AND w.status IN ('FAILED', 'BLOCKED', 'ACCEPTED') AND w.next_attempt_at IS NULL AND w.last_error_code IS NOT NULL
                ORDER BY w.version DESC LIMIT 1),
  'cost', (SELECT json_build_object(
              'costProfileId', cp.cost_profile_id, 'currency', cp.currency,
              'unitCost', cp.purchase_cost_minor + cp.inbound_logistics_minor + cp.packaging_minor + cp.handling_minor + cp.outbound_shipping_minor + cp.other_fixed_minor,
              -- Р-138: пол считается по БОЛЬШЕЙ действующей оценке комиссии — как в базе (0106)
              'fee', (SELECT fe.fee_model FROM channel_data.fee_estimate fe
                       WHERE fe.tenant_id = $1 AND fe.write_scope_id = sc.write_scope_id AND fe.valid_until > $2::timestamptz
                         AND jsonb_typeof(fe.fee_model -> 'feeRateBp') = 'number' AND jsonb_typeof(fe.fee_model -> 'fixedFeeMinor') = 'number'
                       ORDER BY (fe.fee_model ->> 'feeRateBp')::bigint DESC, (fe.fee_model ->> 'fixedFeeMinor')::bigint DESC, fe.computed_at DESC LIMIT 1),
              -- Р-138: все действующие оценки с источниками — продавец видит и своё число, и тариф, когда они расходятся
              'feeEstimates', (SELECT coalesce(json_agg(json_build_object('source', fe.source, 'feeRateBp', fe.fee_model -> 'feeRateBp',
                                                                          'fixedFeeMinor', fe.fee_model -> 'fixedFeeMinor',
                                                                          'scheduleVersion', fe.fee_schedule_version)
                                                        ORDER BY fe.source), '[]'::json)
                                 FROM channel_data.fee_estimate fe
                                WHERE fe.tenant_id = $1 AND fe.write_scope_id = sc.write_scope_id AND fe.valid_until > $2::timestamptz))
             FROM tenant_data.cost_profile cp
            -- Р-61: себестоимость — в валюте возникновения; перевод в валюту единицы записи — при расчёте по курсу ЕЦБ
            WHERE cp.tenant_id = $1 AND cp.product_id = sc.product_id
              AND (cp.channel_account_id IS NULL OR (cp.channel_account_id = sc.channel_account_id AND cp.marketplace = sc.marketplace))
              AND cp.valid_from <= $2::timestamptz
            ORDER BY (cp.channel_account_id IS NOT NULL) DESC, cp.valid_from DESC, cp.version DESC LIMIT 1),
  -- Р-58: ставка НДС — только в режиме НДС; страна — из справочника витрин, а не из кода витрины
  'vatRateBp', CASE WHEN sc.tax_regime = 'VAT_INCLUDED' THEN tenant_data.effective_vat_rate_bp($1, sc.product_id,
                 (SELECT mk.country FROM platform.marketplace mk WHERE mk.channel = sc.channel AND mk.marketplace = sc.marketplace)) END,
  -- Р-61, Р-63: курсы ЕЦБ, загруженные к моменту решения, — последний на каждую валюту
  'fx', (SELECT coalesce(json_agg(json_build_object('source', f.source, 'rateDate', f.rate_date, 'base', f.base_currency, 'quote', f.quote_currency,
                  'rateMicros', (f.rate * 1000000)::bigint, 'availableFrom', f.available_from)), '[]')
           FROM (SELECT DISTINCT ON (x.quote_currency) x.source, x.rate_date, x.base_currency, x.quote_currency, x.rate, x.available_from
                   FROM platform.fx_rate x
                  WHERE x.source = 'ECB' AND x.available_from <= $2::timestamptz AND x.rate_date <= ($2::timestamptz)::date
                  ORDER BY x.quote_currency, x.rate_date DESC) f),
  'guardrails', (SELECT coalesce(json_agg(gg), '[]') FROM (
      SELECT DISTINCT ON (g.scope_type) g.guardrail_id, g.scope_type, g.min_margin_bp, g.max_step_change_bp, g.max_changes_per_hour, g.on_violation, g.is_active
        FROM tenant_data.guardrail g
       WHERE g.tenant_id = $1
         AND (g.scope_type = 'TENANT'
              OR (g.scope_type = 'CHANNEL_ACCOUNT' AND g.channel_account_id = sc.channel_account_id)
              OR (g.scope_type = 'PRODUCT' AND g.product_id = sc.product_id)
              OR (g.scope_type = 'WRITE_SCOPE' AND g.write_scope_id = sc.write_scope_id))
       ORDER BY g.scope_type, g.version DESC) gg)
)`;

/**
 * Шаг 99 [Р-225]: действующие границы и минимальная маржа предложений — как их видят Gate и экран: пол — наибольший из уровней,
 * потолок — наименьший (функции базы), маржа — наибольшая из последних действующих версий уровней
 */
async function effectiveBoundsAndMargin(tx: Tx, tenantId: string, ids: readonly string[]): Promise<Map<string, { minMinor: number | null; maxMinor: number | null; minMarginBp: number | null }>> {
  const { rows } = await tx.query(
    `SELECT s.write_scope_id, tenant_data.effective_min_price($1, s.write_scope_id) AS min, tenant_data.effective_max_price($1, s.write_scope_id) AS max,
            (SELECT max(g.min_margin_bp) FROM (
               SELECT DISTINCT ON (g.scope_type) g.min_margin_bp, g.is_active FROM tenant_data.guardrail g
                WHERE g.tenant_id = $1
                  AND (g.scope_type = 'TENANT'
                       OR (g.scope_type = 'CHANNEL_ACCOUNT' AND g.channel_account_id = s.channel_account_id)
                       OR (g.scope_type = 'PRODUCT' AND g.product_id = s.product_id)
                       OR (g.scope_type = 'WRITE_SCOPE' AND g.write_scope_id = s.write_scope_id))
                ORDER BY g.scope_type, g.version DESC) g WHERE g.is_active) AS margin
       FROM tenant_data.write_scope s WHERE s.tenant_id = $1 AND s.write_scope_id = ANY ($2::uuid[]) AND s.field = 'PRICE'`, [tenantId, ids]);
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return new Map(rows.map((r) => [String(r.write_scope_id), { minMinor: num(r.min), maxMinor: num(r.max), minMarginBp: num(r.margin) }]));
}

/** Новые версии границы уровня единицы записи — одной вставкой на таблицу, как у массовой правки (шаг 29) */
async function insertScopeBounds(tx: Tx, tenantId: string, membershipId: string, table: 'min_price' | 'max_price',
  targets: ReadonlyArray<{ writeScopeId: string; amountMinor: number }>): Promise<void> {
  if (targets.length === 0) return;
  await tx.query(
    `INSERT INTO tenant_data.${table} (tenant_id, scope_type, write_scope_id, currency, price_basis, amount_minor, is_active, version, created_by_membership_id)
     SELECT s.tenant_id, 'WRITE_SCOPE', s.write_scope_id, s.currency, s.price_basis, i.amount, true, coalesce(v.max_version, 0) + 1, $3
       FROM unnest($2::uuid[], $4::bigint[]) AS i(write_scope_id, amount)
       JOIN tenant_data.write_scope s ON s.tenant_id = $1 AND s.write_scope_id = i.write_scope_id AND s.field = 'PRICE'
       LEFT JOIN LATERAL (
         SELECT max(b.version) AS max_version FROM tenant_data.${table} b
          WHERE b.tenant_id = $1 AND b.scope_type = 'WRITE_SCOPE' AND b.write_scope_id = i.write_scope_id
       ) v ON true`,
    [tenantId, targets.map((t) => t.writeScopeId), membershipId, targets.map((t) => t.amountMinor)]);
}

/**
 * Шаг 99 [Р-225]: минимальная маржа по уровням — последняя версия каждого уровня (SCOPE_CONTEXT), только действующие. Своя — уровня
 * предложения; более широкая — наибольшая из уровней товара, аккаунта и тенанта (действует наибольшая из всех, как у Gate)
 */
function marginLevelsOf(guardrails: unknown): { ownMinMarginBp: number | null; widerMinMarginBp: number | null } {
  const active = ((guardrails ?? []) as Row[]).filter((g) => g.is_active && typeof g.min_margin_bp === 'number');
  const own = active.find((g) => g.scope_type === 'WRITE_SCOPE');
  const wider = active.filter((g) => g.scope_type !== 'WRITE_SCOPE').map((g) => g.min_margin_bp as number);
  return { ownMinMarginBp: own ? own.min_margin_bp as number : null, widerMinMarginBp: wider.length > 0 ? Math.max(...wider) : null };
}

/** Окно массового сдвига [Р-50]; $1 тенант, $2 момент, $3 аккаунт, $4 витрина, $5 товар, $6 состояние, $7 окно, $8/$9 пороги */
const WINDOW_PROJECTION = `
  SELECT json_build_object(
           'products', count(*),
           'moves', coalesce(json_agg(json_build_object(
                      'productRef', w.channel_product_ref || '|' || lower(w.condition), 'evaluatedAt', w.evaluated_at,
                      'moveBp', w.move_bp, 'sellerRef', w.seller_ref) ORDER BY w.evaluated_at)
                    FILTER (WHERE w.move_bp >= $8::int OR w.move_bp <= $9::int), '[]'))
    FROM channel_data.competitor_move_latest w
   WHERE w.tenant_id = $1 AND w.channel_account_id = $3 AND w.marketplace = $4
     AND w.evaluated_at >= $2::timestamptz - make_interval(secs => $7::int) AND w.evaluated_at <= $2::timestamptz
     AND NOT (w.channel_product_ref = $5 AND w.condition = $6)`;

const WINDOW_MOVE_LOG = `
  SELECT json_build_object(
           'products', count(*),
           'moves', coalesce(json_agg(json_build_object(
                      'productRef', w.channel_product_ref || '|' || lower(w.condition), 'evaluatedAt', w.evaluated_at,
                      'moveBp', w.move_bp, 'sellerRef', w.seller_ref) ORDER BY w.evaluated_at)
                    FILTER (WHERE w.move_bp >= $8::int OR w.move_bp <= $9::int), '[]'))
    FROM (SELECT DISTINCT ON (mv.channel_product_ref, mv.condition) mv.channel_product_ref, mv.condition, mv.evaluated_at, mv.move_bp, mv.seller_ref
            FROM channel_data.competitor_move mv
           WHERE mv.tenant_id = $1 AND mv.channel_account_id = $3 AND mv.marketplace = $4
             AND mv.evaluated_at >= $2::timestamptz - make_interval(secs => $7::int) AND mv.evaluated_at <= $2::timestamptz
             AND NOT (mv.channel_product_ref = $5 AND mv.condition = $6)
           ORDER BY mv.channel_product_ref, mv.condition, mv.evaluated_at DESC) w`;

const STATE_JSON = `json_build_object(
  'source', cs.source, 'sourceEventId', cs.source_event_id, 'observedAt', cs.observed_at, 'buyboxMinor', cs.buybox_amount_minor,
  'buyboxIsSelf', cs.buybox_is_self, 'buyboxShippingMinor', cs.buybox_shipping_minor, 'buyboxSellerRef', cs.buybox_seller_ref,
  'offers', cs.offers, 'completeness', cs.completeness, 'completenessN', cs.completeness_n,
  'currency', cs.currency, 'basis', cs.price_basis, 'suggestedMinor', cs.suggested_price_minor,
  'competitorSnapshotId', cs.competitor_snapshot_id, 'sanity', cs.sanity_summary)`;

function contextSql(window: string): string {
  return `
WITH sc AS (SELECT ${SCOPE_COLUMNS} ${SCOPE_FROM}
               AND m.channel_account_id = $3 AND m.marketplace = $4 AND m.channel_product_ref = $5 AND m.condition = $6)
SELECT
  (SELECT coalesce(json_agg(${SCOPE_JSON} ORDER BY sc.created_at, sc.write_scope_id), '[]') FROM sc) AS scopes,
  (SELECT json_build_object('currency', mk.currency, 'basis', mk.price_basis)
     FROM tenant_data.channel_account a JOIN platform.marketplace mk ON mk.channel = a.channel AND mk.marketplace = $4
    WHERE a.tenant_id = $1 AND a.channel_account_id = $3) AS storefront,
  (SELECT json_build_object('observedAt', cs.observed_at, 'buyboxMinor', cs.buybox_amount_minor, 'buyboxIsSelf', cs.buybox_is_self, 'offers', cs.offers,
            'lowestMinor', (SELECT min((o->'price'->>'amountMinor')::bigint) FROM jsonb_array_elements(cs.offers) o
                             WHERE NOT coalesce((o->>'isSelf')::boolean, false)))
     FROM channel_data.competitor_state cs
    WHERE cs.tenant_id = $1 AND cs.channel_account_id = $3 AND cs.marketplace = $4 AND cs.channel_product_ref = $5 AND cs.condition = $6) AS last_accepted,
  (SELECT coalesce(json_agg(json_build_object(
            'day', d.price_day, 'minMinor', least(d.buybox_min_minor, d.lowest_min_minor), 'maxMinor', greatest(d.buybox_max_minor, d.lowest_max_minor))
            ORDER BY d.price_day), '[]')
     FROM channel_data.competitor_price_daily d
    WHERE d.tenant_id = $1 AND d.channel_account_id = $3 AND d.marketplace = $4 AND d.channel_product_ref = $5 AND d.condition = $6
      AND d.price_day >= ($2::timestamptz - interval '30 days')::date) AS daily,
  (SELECT coalesce(json_agg(json_build_object(
            'channel', x.channel, 'marketplace', x.marketplace, 'referenceMinor', coalesce(x.buybox_amount_minor, x.lowest_landed_minor),
            'currency', x.currency, 'observedAt', x.observed_at)), '[]')
     FROM channel_data.competitor_state x
    WHERE x.tenant_id = $1 AND x.gtin = (SELECT sc.gtin FROM sc WHERE sc.gtin IS NOT NULL LIMIT 1)
      AND NOT (x.channel_account_id = $3 AND x.marketplace = $4 AND x.channel_product_ref = $5 AND x.condition = $6)
      AND x.observed_at >= $2::timestamptz - interval '7 days'
      AND coalesce(x.buybox_amount_minor, x.lowest_landed_minor) IS NOT NULL) AS cross_channel,
  (SELECT json_build_object('haltId', h.pricing_halt_id, 'haltedAt', h.halted_at, 'reasonCode', h.reason_code, 'marketplace', h.marketplace)
     FROM channel_data.pricing_halt h
    WHERE h.tenant_id = $1 AND h.channel_account_id = $3 AND h.released_at IS NULL AND (h.marketplace IS NULL OR h.marketplace = $4)
    LIMIT 1) AS halt,
  (${window}) AS shift_window`;
}

const SCOPE_BY_ID_SQL = `
WITH sc AS (SELECT ${SCOPE_COLUMNS} ${SCOPE_FROM} AND s.write_scope_id = $3 LIMIT 1)
SELECT (SELECT ${SCOPE_JSON} FROM sc) AS scope,
       (SELECT ${STATE_JSON} FROM channel_data.competitor_state cs JOIN sc
           ON cs.channel_account_id = sc.channel_account_id AND cs.marketplace = sc.marketplace
          AND cs.channel_product_ref = sc.channel_product_ref AND cs.condition = sc.condition
         WHERE cs.tenant_id = $1) AS state`;

const VERSION_SQL = `
SELECT sc.write_scope_id, sc.currency, sc.price_basis, (${BOUNDS_ROWS}) AS bounds, (${ACTIVE_HALT}) AS halt_id, (${ACTIVE_DISTRUST}) AS distrust_id, (${ACTIVE_STOP}) AS stop_id,
       (SELECT ac.clearance_change_id FROM tenant_data.active_clearance($1, sc.write_scope_id, now()) ac) AS clearance_id
  FROM (SELECT s.write_scope_id, s.product_id, s.currency, s.price_basis, s.channel_account_id, m.marketplace
          FROM tenant_data.write_scope s
          JOIN tenant_data.offer_mapping m ON m.tenant_id = s.tenant_id AND m.price_write_scope_id = s.write_scope_id AND m.status <> 'ENDED'
         WHERE s.tenant_id = $1 AND s.write_scope_id = ANY ($2::uuid[])) sc`;

/** Последние версии границ одной единицы; сохраняется для включения репрайсинга и замера */
export const PRICE_BOUNDS_SQL = `
SELECT sc.currency, sc.price_basis, (${BOUNDS_ROWS}) AS bounds
  FROM (SELECT s.write_scope_id, s.product_id, s.currency, s.price_basis FROM tenant_data.write_scope s
         WHERE s.tenant_id = $1 AND s.write_scope_id = $2 AND s.field = 'PRICE') sc`;

function toStrategy(r: Row): StrategyDefinition | null {
  if (!r.pricing_strategy_id || !r.strategy_params) return null;
  const { deadbandMinor, ...params } = r.strategy_params as Record<string, unknown>;
  return {
    strategyId: r.pricing_strategy_id,
    version: r.pricing_strategy_version,
    params: params as unknown as StrategyDefinition['params'],
    deadbandMinor: typeof deadbandMinor === 'number' ? deadbandMinor : 0,
  };
}

function toBounds(rows: Row[], currency: string, basis: 'GROSS' | 'NET'): PriceBounds {
  const resolve = (bound: 'min' | 'max'): BoundResolution => {
    const active = rows.filter((r) => r.bound === bound && r.is_active);
    if (active.length === 0) return { status: 'UNRESOLVABLE', cause: 'MISSING' };
    const amounts = active.map((r) => Number(r.amount_minor));
    return { status: 'RESOLVED', amountMinor: bound === 'min' ? Math.max(...amounts) : Math.min(...amounts), sourceIds: active.map((r) => r.id as string) };
  };
  return { currency, basis, min: resolve('min'), max: resolve('max') };
}

/** Шаг 102 [Р-227]: строки журнала режима распродажи — новые первыми; с именами авторов, если читает административный сервис */
async function clearanceChanges(tx: Tx, tenantId: string, by: { writeScopeId?: string; changeId?: string }, names = true): Promise<ClearanceChangeRow[]> {
  const { rows } = await tx.query(
    `SELECT c.clearance_change_id, c.action, c.floor_minor, c.currency, c.ends_at, c.note, c.created_by_membership_id, c.created_at
            ${names ? ', u.display_name AS by_name, u.email AS by_email' : ', NULL::text AS by_name, NULL::text AS by_email'}
       FROM tenant_data.clearance_change c
       ${names ? `LEFT JOIN tenant_data.membership mb ON mb.tenant_id = c.tenant_id AND mb.membership_id = c.created_by_membership_id
       LEFT JOIN platform.app_user u ON u.user_id = mb.user_id` : ''}
      WHERE c.tenant_id = $1 AND ($2::uuid IS NULL OR c.write_scope_id = $2) AND ($3::uuid IS NULL OR c.clearance_change_id = $3)
      ORDER BY c.seq DESC LIMIT 50`, [tenantId, by.writeScopeId ?? null, by.changeId ?? null]);
  return rows.map((r) => ({
    changeId: r.clearance_change_id, action: r.action, floorMinor: r.floor_minor === null ? null : Number(r.floor_minor), currency: r.currency ?? null,
    endsAt: r.ends_at ? iso(r.ends_at) : null, note: r.note ?? null, membershipId: r.created_by_membership_id ?? null,
    byName: r.by_name ?? null, byEmail: r.by_email ?? null, at: iso(r.created_at),
  }));
}

/** Шаг 118 (0222): последняя строка журнала выключения и включения автоцены каждой единицы — с именем человека */
async function pricingSwitchRefs(tx: Tx, tenantId: string, writeScopeIds: readonly string[]): Promise<Map<string, PricingSwitchRef>> {
  if (writeScopeIds.length === 0) return new Map();
  const { rows } = await tx.query(
    `SELECT DISTINCT ON (j.write_scope_id) j.write_scope_id, j.action, j.note, j.created_at, j.created_by_membership_id, u.display_name, u.email
       FROM tenant_data.offer_pricing_switch j
       LEFT JOIN tenant_data.membership mb ON mb.tenant_id = j.tenant_id AND mb.membership_id = j.created_by_membership_id
       LEFT JOIN platform.app_user u ON u.user_id = mb.user_id
      WHERE j.tenant_id = $1 AND j.write_scope_id = ANY($2::uuid[])
      ORDER BY j.write_scope_id, j.seq DESC`, [tenantId, [...writeScopeIds]]);
  return new Map(rows.map((r) => [String(r.write_scope_id), { action: r.action as 'OFF' | 'ON', note: r.note ?? null, at: iso(r.created_at),
    membershipId: String(r.created_by_membership_id), byName: r.display_name ?? null, byEmail: r.email ?? null }]));
}

/**
 * Шаг 103 [Р-228]: источник стратегии единиц — последняя строка журнала назначений (до момента `at`, если он задан: квитанция видит
 * назначение, действовавшее при решении). У правила умолчания — строка умолчания и человек, который его задал.
 *
 * Читаются только единицы, о которых хоть раз решало правило умолчания: экранам источник нужен только для «by default rule» и
 * «Not assigned», а у единицы без строки правила оба — нет. Без этого сужения полное состояние консоли на каталоге 50 000 читало журнал
 * назначений по каждой единице (задание `scale` полного CI шага 103: 9,53 → 10,45 с при пределе 10); строки правила находит частичный
 * индекс `strategy_assignment_rule_idx`
 */
async function assignmentRefs(tx: Tx, tenantId: string, writeScopeIds: readonly string[], at: string | null = null): Promise<Map<string, StrategyAssignmentRef>> {
  if (writeScopeIds.length === 0) return new Map();
  const { rows } = await tx.query(
    `WITH ruled AS (SELECT DISTINCT r.write_scope_id FROM tenant_data.strategy_assignment r
                     WHERE r.tenant_id = $1 AND r.default_strategy_change_id IS NOT NULL AND r.write_scope_id = ANY($2::uuid[]))
     SELECT DISTINCT ON (a.write_scope_id) a.write_scope_id, a.outcome, a.source, a.reason, a.pricing_strategy_id, a.pricing_strategy_version,
            a.channel_account_id, a.created_at, c.default_strategy_change_id AS rule_id, c.created_at AS rule_at, c.created_by_membership_id AS rule_by,
            u.display_name AS rule_by_name, u.email AS rule_by_email
       FROM ruled
       JOIN tenant_data.strategy_assignment a ON a.tenant_id = $1 AND a.write_scope_id = ruled.write_scope_id
       LEFT JOIN tenant_data.default_strategy_change c ON c.tenant_id = a.tenant_id AND c.default_strategy_change_id = a.default_strategy_change_id
       LEFT JOIN tenant_data.membership mb ON mb.tenant_id = c.tenant_id AND mb.membership_id = c.created_by_membership_id
       LEFT JOIN platform.app_user u ON u.user_id = mb.user_id
      WHERE ($3::timestamptz IS NULL OR a.created_at <= $3::timestamptz)
      ORDER BY a.write_scope_id, a.seq DESC`, [tenantId, [...writeScopeIds], at]);
  return new Map(rows.map((r) => [String(r.write_scope_id), {
    outcome: r.outcome, source: r.source, reason: (r.reason ?? null) as DefaultRuleReason | null,
    strategyId: r.pricing_strategy_id ?? null, version: r.pricing_strategy_version === null ? null : Number(r.pricing_strategy_version),
    channelAccountId: String(r.channel_account_id), at: iso(r.created_at),
    rule: r.rule_id ? { changeId: String(r.rule_id), setAt: iso(r.rule_at), setByMembershipId: String(r.rule_by), setByName: r.rule_by_name ?? null, setByEmail: r.rule_by_email ?? null } : null,
  } as StrategyAssignmentRef]));
}

function clearanceRefOf(c: ClearanceChangeRow): ClearanceRef {
  return { changeId: c.changeId, floorMinor: c.floorMinor ?? 0, currency: c.currency ?? '', endsAt: c.endsAt, note: c.note ?? '', enabledAt: c.at,
    enabledByMembershipId: c.membershipId, enabledByName: c.byName ?? null, enabledByEmail: c.byEmail ?? null };
}

function contextVersion(bounds: Row[], haltId: string | null, distrustId: string | null, stopId: string | null, clearanceId: string | null = null): string {
  // Шаг 102 [Р-227]: режим распродажи — часть контекста: включённый или выключенный между чтением и фиксацией меняет пол решения
  return `${bounds.map((r) => `${r.bound}:${r.level}:${r.id}`).sort().join('|')}|halt:${haltId ?? '-'}|distrust:${distrustId ?? '-'}|stop:${stopId ?? '-'}|clearance:${clearanceId ?? '-'}`;
}

/** Что изменилось в контексте решения между чтением и фиксацией — параметры BOUNDS_VERSION_CHANGED [Р-54] */
function contextChange(read: ScopeEvaluationContext, now: Row | undefined): Reason {
  const amount = (b: BoundResolution) => (b.status === 'RESOLVED' ? b.amountMinor : null);
  const currency = read.scope.currency;
  const fresh = now ? toBounds(now.bounds ?? [], currency, read.scope.basis) : null;
  const changed: string[] = [];
  if (!fresh || amount(fresh.min) !== amount(read.bounds.min) || fresh.min.status !== read.bounds.min.status) changed.push('MIN_PRICE');
  if (!fresh || amount(fresh.max) !== amount(read.bounds.max) || fresh.max.status !== read.bounds.max.status) changed.push('MAX_PRICE');
  if ((now?.halt_id ?? null) !== (read.channelHalt?.haltId ?? null)) changed.push('CHANNEL_HALT');
  if ((now?.distrust_id ?? null) !== (read.channelDistrust?.distrustId ?? null)) changed.push('CHANNEL_DISTRUST');
  if ((now?.stop_id ?? null) !== (read.priceStop?.stopId ?? null)) changed.push('PRICING_STOP');
  if ((now?.clearance_id ?? null) !== (read.clearance?.changeId ?? null)) changed.push('CLEARANCE');
  return {
    code: 'BOUNDS_VERSION_CHANGED',
    params: {
      attempt: 1, changed: changed.join(','), oldMinMinor: amount(read.bounds.min), newMinMinor: fresh ? amount(fresh.min) : null,
      oldMaxMinor: amount(read.bounds.max), newMaxMinor: fresh ? amount(fresh.max) : null, currency,
    },
  };
}

function toFxQuotes(v: unknown): FxQuote[] {
  return ((v ?? []) as Row[]).map((f) => ({
    source: 'ECB', rateDate: String(f.rateDate).slice(0, 10), base: 'EUR', quote: f.quote, rateMicros: Number(f.rateMicros), availableFrom: iso(f.availableFrom),
  }));
}

function toScopeContext(j: Row, now: Instant): ScopeEvaluationContext {
  const r = j.row as Row;
  const lastSent = r.last_sent_amount_minor === null ? null : Number(r.last_sent_amount_minor);
  const current: number | null = Number(r.latest_version_accepted) > 0 && lastSent !== null ? lastSent : j.observed === null ? null : Number(j.observed);
  const known = new Set<number>();
  for (const v of [current, ...(j.inFlight ?? []), ...(j.recent ?? [])]) if (v !== null && v !== undefined) known.add(Number(v));
  const scope: PriceScopeContext = {
    writeScopeId: r.write_scope_id,
    productId: r.product_id,
    channelAccountId: r.channel_account_id,
    marketplace: r.marketplace,
    externalUnitId: r.external_unit_id ?? r.external_sku ?? '',
    identity: offerIdentityOf({
      channel: r.channel, field: 'PRICE', region: r.region, marketplace: r.marketplace, externalSku: r.external_sku,
      // Шаг 47: у eBay предложение Inventory API — в идентичности записи цены (Р-164), как у диспетчера (write-queue.ts); без него
      // путь решения отправлял запись eBay без offerId, и адаптер отклонял её до обращения к каналу
      externalOfferId: r.external_offer_id, externalListingId: r.external_listing_id, externalUnitId: r.external_unit_id,
    }),
    channelProductRef: r.channel_product_ref ?? '',
    condition: portCondition(r.condition),
    scopeKey: r.scope_key,
    gtin: r.gtin ?? null,
    currency: r.currency,
    basis: r.price_basis,
    taxRegime: r.tax_regime,
    pricingMode: r.pricing_mode,
    status: r.status,
    strategy: toStrategy(r),
    currentPriceMinor: current,
    // Р-171 (шаг 41): в тени движок сравнивает предложение с уже удержанным, а не с неподвижной ценой витрины
    shadowLastProposedMinor: r.last_shadow_amount_minor === null || r.last_shadow_amount_minor === undefined ? null : Number(r.last_shadow_amount_minor),
    lastLadderStepAt: r.last_ladder_step ? iso((r.last_ladder_step as Row).at) : null,
    lastLadderStepFinalMinor: r.last_ladder_step ? Number((r.last_ladder_step as Row).final) : null,
    // Шаг 97: состояние подъёма «Win the Buy Box» подставляет `withCreep` отдельным запросом
    creep: null,
    productTitle: r.label_title ?? null, productSku: r.label_sku ?? null,
    knownPricesMinor: [...known],
  };
  const bounds = (j.bounds ?? []) as Row[];
  const c = j.cost as Row | null;
  // Р-61: себестоимость в валюте возникновения переводится в валюту единицы записи по курсу ЕЦБ на момент решения (вверх)
  const converted = c ? convertMinor(Number(c.unitCost), c.currency, r.currency, toFxQuotes(j.fx), now, 'UP') : null;
  const active = ((j.guardrails ?? []) as Row[]).filter((g) => g.is_active);
  const pick = (col: string, f: (...v: number[]) => number) => {
    const values = active.map((g) => g[col]).filter((v): v is number => typeof v === 'number');
    return values.length ? f(...values) : null;
  };
  const minMarginBp = pick('min_margin_bp', Math.max);
  // Шаг 102 [Р-227]: без минимальной маржи пол — безубыточность (маржа 0 %), если себестоимость объявлена; оценка комиссии — та же, что у базы
  const floorMarginBp = minMarginBp ?? (c ? 0 : null);
  /**
   * Ревью шага 72, находка 1 (Р-141, Р-207): оценка комиссии для пола — та, что даёт НАИБОЛЬШИЙ пол маржи, как в базе
   * (`tenant_data.effective_price_floor`, 0106), а не наибольшая ставка: «0 % + 5 €» дороже «10 %» на цене ниже 50 €. До Р-207
   * расхождение срабатывало редко; теперь стратегия ставит цену РОВНО на пол, и пол ниже базового давал бы отказ базы на каждой оценке.
   * Пол, не вычисляемый хоть по одной оценке, — та оценка и берётся: Gate откажет, как база (fail-closed). Без минимальной маржи —
   * прежний порядок по ставке
   */
  const estimates = ((c?.feeEstimates ?? []) as Row[])
    .filter((e) => Number.isSafeInteger(e.feeRateBp) && Number.isSafeInteger(e.fixedFeeMinor)) as Array<{ feeRateBp: number; fixedFeeMinor: number }>;
  const floorBy = (e: { feeRateBp: number; fixedFeeMinor: number }) => (converted?.ok && floorMarginBp !== null
    ? storefrontPriceForMarginBp({ currency: r.currency, costProfileId: 'floor', unitCostMinor: converted.amountMinor, fixedFeeMinor: e.fixedFeeMinor, feeRateBp: e.feeRateBp,
      tax: r.tax_regime === 'SALES_TAX_EXCLUDED' ? { regime: 'SALES_TAX_EXCLUDED' } : { regime: 'VAT_INCLUDED', vatRateBp: j.vatRateBp ?? null } }, floorMarginBp)
    : null);
  const byFloor = estimates.length > 0 && converted?.ok && floorMarginBp !== null
    ? estimates.map((e) => ({ e, floor: floorBy(e)! })).reduce((best, x) => (!best.floor.ok ? best : !x.floor.ok ? x : x.floor.priceMinor > best.floor.priceMinor ? x : best)).e
    : null;
  const fee = (byFloor ?? c?.fee ?? null) as { feeRateBp?: unknown; fixedFeeMinor?: unknown } | null;
  // Без действующей оценки комиссии маржа не вычисляется: себестоимость для маржи не отдаётся (fail-closed)
  const cost: CostInputs | null = c && converted?.ok && fee && Number.isSafeInteger(fee.feeRateBp) && Number.isSafeInteger(fee.fixedFeeMinor)
    ? {
        currency: r.currency, costProfileId: c.costProfileId, unitCostMinor: converted.amountMinor,
        fixedFeeMinor: fee.fixedFeeMinor as number, feeRateBp: fee.feeRateBp as number,
        tax: r.tax_regime === 'SALES_TAX_EXCLUDED' ? { regime: 'SALES_TAX_EXCLUDED' } : { regime: 'VAT_INCLUDED', vatRateBp: j.vatRateBp ?? null },
        fx: converted.fx,
      }
    : null;
  const guardrails: GuardrailSet = {
    guardrailIds: active.map((g) => g.guardrail_id),
    minMarginBp,
    maxStepChangeBp: pick('max_step_change_bp', Math.min),
    maxChangesPerHour: pick('max_changes_per_hour', Math.min),
    // CLAMP к границе запрещён [Р-44]: нарушение ограничения — удержание, если ни один уровень не требует отказа
    onViolation: active.some((g) => g.on_violation === 'REJECT') ? 'REJECT' : 'HOLD',
  };
  const halt = j.halt as Row | null;
  const stop = j.stop as Row | null;
  const blocking = j.blocking as Row | null;
  const channelHalt: HaltRef | null = halt ? { haltId: halt.haltId, reasonCode: halt.reasonCode, marketplace: halt.marketplace ?? null, haltedAt: iso(halt.haltedAt) } : null;
  const distrust = j.distrust as Row | null;
  const channelDistrust: DistrustRef | null = distrust
    ? { distrustId: distrust.distrustId, reasonCode: distrust.reasonCode, marketplace: distrust.marketplace ?? null, detectedAt: iso(distrust.detectedAt) } : null;
  const priceStop: StopRef | null = stop
    ? { stopId: stop.stopId, scope: stop.scope, channelAccountId: stop.channelAccountId ?? null, marketplace: stop.marketplace ?? null, stoppedAt: iso(stop.stoppedAt), stoppedByMembershipId: stop.stoppedBy }
    : null;
  const cl = j.clearance as Row | null;
  const clearance: ClearanceRef | null = cl
    ? { changeId: cl.changeId, floorMinor: Number(cl.floorMinor), currency: cl.currency, endsAt: cl.endsAt ? iso(cl.endsAt) : null, note: cl.note ?? '',
        enabledAt: iso(cl.enabledAt), enabledByMembershipId: cl.enabledBy ?? null }
    : null;
  const context: ScopeEvaluationContext = {
    scope,
    bounds: toBounds(bounds, scope.currency, scope.basis),
    contextVersion: contextVersion(bounds, channelHalt?.haltId ?? null, channelDistrust?.distrustId ?? null, priceStop?.stopId ?? null, clearance?.changeId ?? null),
    cost,
    unitCostMinor: converted?.ok ? converted.amountMinor : null,
    // Шаг 102 [Р-227]: себестоимость есть, оценки комиссии нет — безубыточность не вычисляется, Gate отказывает, как база (fail-closed)
    costUnavailableCause: converted && !converted.ok ? converted.cause : c && !cost ? 'FEE_ESTIMATE_MISSING' : null,
    costMissingCause: !c ? 'COST_PROFILE_MISSING' : converted && !converted.ok ? converted.cause : !cost ? 'FEE_ESTIMATE_MISSING' : null,
    guardrails,
    channelHalt,
    channelDistrust,
    priceStop,
    blocking: blocking ? { errorCode: blocking.errorCode, since: iso(blocking.since) } : null,
    changesInLastHour: Number(j.changes ?? 0),
    ...(j.budgetExhausted ? { budgetExhausted: { resetsAt: (j.budgetExhausted as Row).resetsAt ?? null, budgetDay: (j.budgetExhausted as Row).budgetDay ?? null } } : {}),
    clearance,
  };
  channelOfContext.set(context, String(r.channel));
  return context;
}

/** Шаг 107 [Р-233]: значения рамок канала из строки наблюдения; без валюты — не прочитаны (поля нет) */
function boundValuesOf(r: Row): { boundValues?: { minMinor: number | null; maxMinor: number | null; currency: string } } {
  return r.bounds_currency ? { boundValues: { minMinor: r.channel_min_minor === null ? null : Number(r.channel_min_minor),
    maxMinor: r.channel_max_minor === null ? null : Number(r.channel_max_minor), currency: String(r.bounds_currency) } } : {};
}

function toSnapshot(key: ProductKey, s: Row): AcceptedSnapshot {
  const money = (amountMinor: number) => ({ amountMinor, currency: s.currency, basis: s.basis });
  // competitor_state хранит только принятые снимки; валюта, база и подсказка канала — из проекции [OQ-94]
  return {
    marketplace: key.marketplace,
    channelProductRef: key.channelProductRef,
    condition: key.condition,
    source: s.source,
    ...(s.sourceEventId ? { sourceEventId: s.sourceEventId } : {}),
    observedAt: iso(s.observedAt),
    completeness: s.completeness === 'TOP_N' ? { kind: 'TOP_N', n: s.completenessN } : { kind: s.completeness },
    // Шаг 97: держатель Buy Box не назван каналом — null, а не «не наш». Шаг 105.1 (0203): доставка и продавец — только если канал их назвал
    ...(s.buyboxMinor !== null ? { buybox: {
      price: money(Number(s.buyboxMinor)), isSelf: s.buyboxIsSelf ?? null,
      ...(s.buyboxShippingMinor !== null && s.buyboxShippingMinor !== undefined ? { shipping: money(Number(s.buyboxShippingMinor)) } : {}),
      ...(s.buyboxSellerRef ? { sellerRef: s.buyboxSellerRef } : {}),
    } } : {}),
    ...(s.suggestedMinor !== null ? { channelSuggestedPrice: money(Number(s.suggestedMinor)) } : {}),
    offers: s.offers,
    sanityRuleset: 'stored',
  } as unknown as AcceptedSnapshot;
}

function dbReason(error: unknown, amountMinor: number | null, currency: string): Reason | null {
  const e = error as { code?: string; message?: string };
  if (e.code !== '23514') return null;
  const message = e.message ?? '';
  // Граница — из сообщения триггера БД (0030): «… effective min_price <amount>»; параметры — как у Gate, с валютой [Р-71]
  const bound = (name: string): number | null => {
    const m = new RegExp(`effective ${name} (-?\\d+)`).exec(message);
    return m ? Number(m[1]) : null;
  };
  const uuid = (table: string): string | null => new RegExp(`${table} ([0-9a-f-]{36})`).exec(message)?.[1] ?? null;
  // Р-83 (0051): пол при создании записи — min_price и пол маржи, вычисленные заново
  const floor = /is below effective price floor (\d+) \(min_price (\d+), margin floor (\d+|none), min margin (\d+|none) bp\)/.exec(message);
  if (floor) {
    const [floorMinor, minMinor] = [Number(floor[1]), Number(floor[2])];
    return floor[3] !== 'none' && Number(floor[3]) > minMinor
      ? { code: 'BELOW_MARGIN_FLOOR', params: { proposedMinor: amountMinor, floorMinor, minMinor, ...(floor[4] !== 'none' ? { minMarginBp: Number(floor[4]) } : {}), currency } }
      : { code: 'BELOW_MIN_PRICE', params: { proposedMinor: amountMinor, minMinor, source: 'DATABASE', currency } };
  }
  const unresolvable = /price floor of write_scope \S+ cannot be computed [^:]*: (\w+)/.exec(message);
  if (unresolvable) {
    const cause = floorCauseFromDatabase(unresolvable[1]!);
    return { code: 'BOUND_UNRESOLVABLE', params: { bound: unresolvable[1] === 'MIN_PRICE_MISSING' ? 'min' : 'margin_floor', cause } };
  }
  if (message.includes('below effective min_price')) return { code: 'BELOW_MIN_PRICE', params: { proposedMinor: amountMinor, minMinor: bound('min_price'), source: 'DATABASE', currency } };
  if (message.includes('above effective max_price')) return { code: 'ABOVE_MAX_PRICE', params: { proposedMinor: amountMinor, maxMinor: bound('max_price'), source: 'DATABASE', currency } };
  const stopId = uuid('price_stop');
  if (stopId) return { code: 'PRICING_STOPPED', params: { stopId, stage: 'DATABASE' } };
  const distrustId = uuid('channel_distrust');
  if (distrustId) return { code: 'CHANNEL_DISTRUSTED', params: { stage: 'DATABASE', distrustId } };
  const haltId = uuid('pricing_halt');
  if (haltId) return { code: 'CHANNEL_HALTED', params: { stage: 'DATABASE', haltId } };
  return null;
}

/**
 * Ревью шага 28, находка 10: стражи второго фактора отказывают тем же SQLSTATE, что и права роли (42501). Продавцу, у которого право
 * есть, «у вашей роли нет права» — неправда: ему нужно войти со вторым фактором. Отличаем по причине отказа, которую страж называет.
 */
function secondFactorRefused(error: unknown): boolean {
  const e = error as { code?: string; message?: string };
  return e.code === '42501' && /second factor/i.test(e.message ?? '');
}

/**
 * OQ-196 (шаг 33): за отказом «нужен второй фактор» стоят ДВА РАЗНЫХ правила, и продавцу важно знать, какое сработало.
 *
 * Первое — массовая правка: больше одного предложения одной транзакцией. Второе — окно [Р-135]: правок больше пяти за
 * десять минут, даже если каждая была по одному предложению. До шага 33 оба отказа приходили на экран одним кодом, и
 * продавец, честно поправивший ШЕСТОЕ предложение подряд, читал «правка больше чем одного предложения требует второго
 * фактора» — про операцию, которой он не делал. Совет из этого текста невыполним: делить нечего.
 */
function windowRefused(error: unknown): boolean {
  const e = error as { code?: string; message?: string };
  /**
   * Опознаётся ИМЕННО окно пяти правок. Текстом «within ten minutes» отказывают ДВА стража 0110, и второй — широкий
   * гардрейл («a guardrail of every offer was changed…»): он про изменение пола маржи у всего тенанта, а не про пять
   * предложений (находка 1 ревью шага 33). Сказать продавцу про пять предложений там, где он менял гардрейл, — это тот
   * самый дефект, ради которого OQ-196 и правился, просто в новой форме.
   */
  return e.code === '42501' && /offers changed within ten minutes/i.test(e.message ?? '');
}

const BULK_JOB_COLUMNS = `bulk_job_id, kind, status, params, phase, total_items, done_items, result, error_code, attempts,
  (lease_until IS NOT NULL AND lease_until <= now()) AS lease_expired,
  created_with_mfa, created_by_membership_id, created_by_user_id, created_at, started_at, finished_at, lease_owner, lease_until`;

/** Те же столбцы с именем таблицы: в запросе взятия задания рядом стоит CTE со своим `bulk_job_id` */
const BULK_JOB_COLUMNS_OF_J = BULK_JOB_COLUMNS.replace(/\blease_until IS NOT NULL AND lease_until\b/, 'j.lease_until IS NOT NULL AND j.lease_until')
  .split(/,(?![^(]*\))/).map((c) => (c.includes('(') ? c.trim() : `j.${c.trim()}`)).join(', ');

function toBulkJob(r: Row): BulkJobRow {
  return {
    jobId: String(r.bulk_job_id), kind: r.kind, status: r.status, params: r.params, phase: r.phase ?? null,
    totalItems: r.total_items === null ? null : Number(r.total_items), doneItems: Number(r.done_items),
    result: r.result ?? null, errorCode: r.error_code ?? null, attempts: Number(r.attempts),
    createdWithMfa: r.created_with_mfa === true, createdByMembershipId: String(r.created_by_membership_id),
    createdByUserId: String(r.created_by_user_id),
    createdAt: String(r.created_at), startedAt: r.started_at === null ? null : String(r.started_at),
    finishedAt: r.finished_at === null ? null : String(r.finished_at),
    leaseOwner: r.lease_owner ?? null, leaseUntil: r.lease_until === null ? null : String(r.lease_until),
    leaseExpired: r.lease_expired === true,
  };
}

/** Шаг 59 (ревью шага 58, находки 1–2): место чтения заказов аккаунта */
export interface OrderReadPosition { since: Instant; cursor: string | null; readFrom: Instant | null; cursorFailures: number }

export class PgPricingStore implements PricingStore {
  private readonly pool: PgPool;
  private readonly adminPool: PgPool | null;
  private readonly bulkWorkerPool: PgPool | null;
  private readonly contextQuery: string;
  private readonly writeQueue: PgWriteQueueStore;

  constructor(pool: PgPool, options: PgPricingStoreOptions = {}) {
    this.pool = pool;
    this.adminPool = options.adminPool ?? null;
    this.bulkWorkerPool = options.bulkWorkerPool ?? null;
    this.writeQueue = new PgWriteQueueStore(pool);
    this.contextQuery = contextSql(options.shiftWindowSource === 'move_log' ? WINDOW_MOVE_LOG : WINDOW_PROJECTION);
  }

  private tx<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return inTenant(this.pool, tenantId, fn);
  }

  private admin(action: string): PgPool {
    if (!this.adminPool) throw new Error(`${action} needs the administrative database role (Р-90): construct PgPricingStore with adminPool`);
    return this.adminPool;
  }

  private bulkWorker(action: string): PgPool {
    if (!this.bulkWorkerPool) throw new Error(`${action} needs the bulk worker database role (Р-139): construct PgPricingStore with bulkWorkerPool`);
    return this.bulkWorkerPool;
  }

  // --- оценка: транзакция 1 ----------------------------------------------------
  async loadEvaluationContext(tenantId: string, key: ProductKey, now: Instant, shift: ShiftWindow): Promise<EvaluationContext> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(this.contextQuery, [
        tenantId, now, key.channelAccountId, key.marketplace, key.channelProductRef, dbCondition(key.condition),
        shift.windowSeconds, Math.round(shift.minFactor * 10_000), Math.round(10_000 / shift.minFactor),
      ]);
      const r = rows[0]!;
      const scopes = (r.scopes as Row[]).map((j) => toScopeContext(j, now));
      await withCreep(tx, tenantId, now, scopes);
      await withChannelBounds(tx, tenantId, scopes);
      await withNoChange(tx, tenantId, scopes);
      const primary = scopes.find((s) => s.scope.pricingMode === 'ENGINE') ?? scopes[0] ?? null;
      const storefront = r.storefront as Row | null;
      const last = r.last_accepted as Row | null;
      const halt = r.halt as Row | null;
      const window = r.shift_window as { products: number; moves: Row[] };
      return {
        scopes,
        sanity: {
          now,
          // Витрина не описана в platform.marketplace — сверять не с чем: любой снимок отклоняется (fail-closed)
          expectedCurrency: primary?.scope.currency ?? storefront?.currency ?? '',
          expectedBasis: primary?.scope.basis ?? storefront?.basis ?? 'GROSS',
          unitCostMinor: primary?.unitCostMinor ?? null,
          crossChannel: (r.cross_channel as Row[]).map((x): CrossChannelReference => ({
            channel: x.channel, marketplace: x.marketplace, referenceMinor: Number(x.referenceMinor), currency: x.currency, observedAt: iso(x.observedAt),
          })),
          fxRates: toFxQuotes((r.scopes as Row[])[0]?.fx),
          competitorDaily: (r.daily as Row[]).map((d): DailyRange => ({ day: d.day, minMinor: Number(d.minMinor), maxMinor: Number(d.maxMinor) })),
          lastAccepted: last ? { observedAt: iso(last.observedAt), buyboxMinor: last.buyboxMinor ?? null, lowestMinor: last.lowestMinor ?? null, buyboxIsSelf: last.buyboxIsSelf ?? null } : null,
          ourPriceMinor: primary?.scope.currentPriceMinor ?? null,
          ourKnownPricesMinor: primary?.scope.knownPricesMinor ?? [],
          channel: {
            halt: halt ? { haltId: halt.haltId, haltedAt: iso(halt.haltedAt), reasonCode: halt.reasonCode, marketplace: halt.marketplace ?? null } : null,
            recentMoves: window.moves.map((m) => ({ productRef: m.productRef, evaluatedAt: iso(m.evaluatedAt), moveBp: m.moveBp, sellerRef: m.sellerRef ?? null })),
            windowProducts: Number(window.products),
          },
        },
        // Шаг 97 [Р-218]: предложения предыдущего принятого снимка — дифф «кто подвинул цену»
        previousAccepted: last ? { offers: (last.offers ?? []) as CompetitorOffer[] } : null,
      };
    });
  }

  async loadScopeContext(tenantId: string, writeScopeId: string, now: Instant) {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(SCOPE_BY_ID_SQL, [tenantId, now, writeScopeId]);
      const r = rows[0];
      if (!r?.scope) return null;
      const context = toScopeContext(r.scope, now);
      await withCreep(tx, tenantId, now, [context]);
      await withChannelBounds(tx, tenantId, [context]);
      await withNoChange(tx, tenantId, [context]);
      const s = context.scope;
      const snapshot = r.state ? toSnapshot({ channelAccountId: s.channelAccountId, marketplace: s.marketplace, channelProductRef: s.channelProductRef, condition: s.condition }, r.state) : null;
      const snapshotRef: StoredSnapshotRef | null = r.state?.competitorSnapshotId
        ? { competitorSnapshotId: r.state.competitorSnapshotId, source: r.state.source, observedAt: iso(r.state.observedAt), sanity: r.state.sanity ?? null }
        : null;
      return { context, snapshot, snapshotRef };
    });
  }

  // --- оценка: транзакция 2 ----------------------------------------------------
  async commitEvaluation(tenantId: string, input: EvaluationCommit): Promise<EvaluationCommitResult> {
    const writeScopeIds = [...new Set(input.decisions.map((d) => d.context.scope.writeScopeId))].sort();
    return this.tx<EvaluationCommitResult>(tenantId, async (tx) => {
      let current: DecisionToCommit | null = null;
      try {
        // OQ-171: журнал уведомления — первым в транзакции решения; повтор (и одновременный) ждёт уникальности и откатывается
        if (input.notification && !(await this.insertNotification(tx, tenantId, input.notification))) {
          throw new RollbackWith<EvaluationCommitResult>({ status: 'DUPLICATE_NOTIFICATION' });
        }
        if (writeScopeIds.length > 0) {
          // Решения по одной единице фиксируются по очереди (версия записи); FOR SHARE товара упорядочивает фиксацию
          // с изменением границ, которое берёт FOR UPDATE на товар в отложенной проверке [Р-54]. Права UPDATE на товар у пути
          // решения нет (Р-96): блокировку товара берёт функция базы (0065)
          await tx.query(
            `SELECT s.write_scope_id FROM tenant_data.write_scope s
              WHERE s.tenant_id = $1 AND s.write_scope_id = ANY ($2::uuid[])
              ORDER BY s.write_scope_id FOR NO KEY UPDATE OF s`,
            [tenantId, writeScopeIds],
          );
          await tx.query('SELECT tenant_data.lock_decision_products($1, $2::uuid[])', [tenantId, writeScopeIds]);
          // Версия контекста перечитывается уже под блокировкой
          const { rows } = await tx.query(VERSION_SQL, [tenantId, writeScopeIds]);
          const byScope = new Map(rows.map((r) => [r.write_scope_id as string, r]));
          for (const d of input.decisions) {
            const id = d.context.scope.writeScopeId;
            const r = byScope.get(id);
            if (!r || contextVersion(r.bounds, r.halt_id, r.distrust_id, r.stop_id, r.clearance_id) !== d.context.contextVersion) {
              throw new RollbackWith<EvaluationCommitResult>({ status: 'CONTEXT_CHANGED', writeScopeId: id, reason: contextChange(d.context, r) });
            }
          }
        }
        let rejectedSnapshotId: string | null = null;
        let divergenceCaseId: string | null = null;
        if (input.snapshot) ({ rejectedSnapshotId, divergenceCaseId } = await this.writeSnapshot(tx, tenantId, input.key, input.snapshot, input.now));
        const decisions: CommittedDecision[] = [];
        for (const d of input.decisions) {
          current = d;
          decisions.push(await this.writeDecision(tx, tenantId, d, input.now));
        }
        // Шаг 116 [Р-241]: оценка повторила последнюю строку журнала — растёт счётчик живой строки, журнал молчит
        for (const r of input.repeats ?? []) {
          await tx.query(
            `UPDATE tenant_data.price_no_change_state SET repeats = repeats + 1, last_evaluated_at = greatest(last_evaluated_at, $3::timestamptz)
              WHERE tenant_id = $1 AND write_scope_id = $2`, [tenantId, r.writeScopeId, r.at]);
        }
        return { status: 'COMMITTED', rejectedSnapshotId, divergenceCaseId, decisions };
      } catch (error) {
        if (error instanceof RollbackWith) throw error;
        const reason = current ? dbReason(error, current.decision.finalMinor, current.decision.currency) : null;
        if (reason && current) throw new RollbackWith<EvaluationCommitResult>({ status: 'CONTEXT_CHANGED', writeScopeId: current.context.scope.writeScopeId, reason });
        throw error;
      }
    });
  }

  private async writeSnapshot(tx: Tx, tenantId: string, key: ProductKey, s: SnapshotOutcome, now: Instant): Promise<{ rejectedSnapshotId: string | null; divergenceCaseId: string | null }> {
    const condition = dbCondition(key.condition);
    // Р-122 (0086): полный снимок — в журнал для выгрузки в ClickHouse, в той же транзакции, при любом вердикте
    if (s.log) {
      await tx.query(
        `INSERT INTO channel_data.competitor_snapshot_log (tenant_id, competitor_snapshot_id, received_at, observed_at, channel_account_id, channel, marketplace,
                                                          channel_product_ref, condition, source, source_event_id, sanity_verdict, delivery, snapshot)
         SELECT $1, $2, $3, $4, a.channel_account_id, a.channel, $6, $7, $8, $9, $10, $11, $13, $12::jsonb
           FROM tenant_data.channel_account a WHERE a.tenant_id = $1 AND a.channel_account_id = $5`,
        [tenantId, s.log.competitorSnapshotId, s.log.receivedAt, s.log.snapshot.observedAt, key.channelAccountId, key.marketplace, key.channelProductRef,
          s.log.snapshot.condition, s.log.snapshot.source, s.log.snapshot.sourceEventId ?? null, s.verdict, JSON.stringify(s.log.snapshot), s.log.delivery]);
    }
    if (s.lossCheck) await PgPricingStore.insertLossCheck(tx, tenantId, s.lossCheck);
    const snapshot = s.accepted?.snapshot ?? null;
    const competitors = snapshot ? snapshot.offers.filter((o) => !o.isSelf) : [];
    const lowestPrice = competitors.length ? Math.min(...competitors.map((o) => o.price.amountMinor)) : null;
    const lowestLanded = competitors.length
      ? Math.min(...competitors.map((o) => o.totalPrice?.amountMinor ?? o.price.amountMinor + (o.shipping?.amountMinor ?? 0)))
      : null;
    const buybox = snapshot?.buybox?.price.amountMinor ?? null;
    // История — цены конкурентов: наш собственный Buy Box в якорь не попадает [Р-49]
    // Шаг 97: держатель не назван — цена Buy Box может быть нашей и в историю конкурентов не идёт
    const competitorBuybox = snapshot?.buybox && snapshot.buybox.isSelf === false ? buybox : null;
    /**
     * Шаг 105.1 (0203): доставка и продавец Buy Box — только названное каналом. Доставка — в валюте цены Buy Box (проекция хранит одну
     * валюту); продавец — только у чужого держателя, длина — как у отрезков держателя (0188)
     */
    const bbShipping = snapshot?.buybox?.shipping;
    const buyboxShipping = bbShipping && bbShipping.currency === snapshot!.buybox!.price.currency && bbShipping.amountMinor >= 0 ? bbShipping.amountMinor : null;
    const buyboxSeller = snapshot?.buybox?.isSelf === false && snapshot.buybox.sellerRef ? snapshot.buybox.sellerRef.slice(0, 200) : null;
    const money =snapshot?.buybox?.price ?? snapshot?.offers[0]?.price ?? snapshot?.channelSuggestedPrice ?? null;
    const gtin = s.accepted?.gtin && /^[0-9]{8,14}$/.test(s.accepted.gtin) ? s.accepted.gtin : null;

    // Движение, проекция окна сдвига, проекция снимка и суточная история — одним оператором
    await tx.query(
      `WITH acct AS (SELECT channel FROM tenant_data.channel_account WHERE tenant_id = $1::uuid AND channel_account_id = $2::uuid),
       mv AS (
         INSERT INTO channel_data.competitor_move (tenant_id, channel_account_id, marketplace, channel_product_ref, condition, observed_at, evaluated_at, move_bp, verdict, seller_ref)
         SELECT $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::timestamptz, $7::timestamptz, $8::int, $9::text, $10::text WHERE $8::int IS NOT NULL
         RETURNING 1),
       latest AS (
         INSERT INTO channel_data.competitor_move_latest AS l (tenant_id, channel_account_id, marketplace, channel_product_ref, condition, observed_at, evaluated_at, move_bp, verdict, seller_ref)
         SELECT $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::timestamptz, $7::timestamptz, $8::int, $9::text, $10::text WHERE $8::int IS NOT NULL
         ON CONFLICT (tenant_id, channel_account_id, marketplace, channel_product_ref, condition) DO UPDATE SET
           observed_at = EXCLUDED.observed_at, evaluated_at = EXCLUDED.evaluated_at, move_bp = EXCLUDED.move_bp,
           verdict = EXCLUDED.verdict, seller_ref = EXCLUDED.seller_ref
         WHERE l.evaluated_at <= EXCLUDED.evaluated_at
         RETURNING 1),
       st AS (
         INSERT INTO channel_data.competitor_state AS cs
           (tenant_id, channel_account_id, channel, marketplace, channel_product_ref, condition, source, source_event_id, competitor_snapshot_id,
            observed_at, received_at, buybox_amount_minor, buybox_is_self, lowest_landed_minor, offer_count, offers, completeness, completeness_n, gtin,
            currency, price_basis, suggested_price_minor, sanity_summary, buybox_shipping_minor, buybox_seller_ref)
         SELECT $1::uuid, $2::uuid, acct.channel, $3::text, $4::text, $5::text, $11::text, $12::text, coalesce($27::uuid, gen_random_uuid()),
                $6::timestamptz, $7::timestamptz, $13::bigint, $14::boolean, $15::bigint, $16::int, $17::jsonb, $18::text, $19::int, $20::text,
                $21::text, $22::text, $23::bigint, $28::jsonb, $29::bigint, $30::text
           FROM acct WHERE $24::boolean
         ON CONFLICT (tenant_id, channel_account_id, marketplace, channel_product_ref, condition) DO UPDATE SET
           source = EXCLUDED.source, source_event_id = EXCLUDED.source_event_id, competitor_snapshot_id = EXCLUDED.competitor_snapshot_id,
           observed_at = EXCLUDED.observed_at, received_at = EXCLUDED.received_at, buybox_amount_minor = EXCLUDED.buybox_amount_minor,
           buybox_is_self = EXCLUDED.buybox_is_self, lowest_landed_minor = EXCLUDED.lowest_landed_minor, offer_count = EXCLUDED.offer_count,
           offers = EXCLUDED.offers, completeness = EXCLUDED.completeness, completeness_n = EXCLUDED.completeness_n,
           gtin = coalesce(EXCLUDED.gtin, cs.gtin), currency = EXCLUDED.currency, price_basis = EXCLUDED.price_basis,
           suggested_price_minor = EXCLUDED.suggested_price_minor, sanity_summary = EXCLUDED.sanity_summary,
           buybox_shipping_minor = EXCLUDED.buybox_shipping_minor, buybox_seller_ref = EXCLUDED.buybox_seller_ref
         -- Два снимка одного товара могут прийти одновременно: более старый не перезаписывает проекцию
         WHERE cs.observed_at <= EXCLUDED.observed_at
         RETURNING 1),
       dly AS (
         INSERT INTO channel_data.competitor_price_daily AS d
           (tenant_id, channel_account_id, channel, marketplace, channel_product_ref, condition, price_day,
            buybox_min_minor, buybox_max_minor, buybox_last_minor, lowest_min_minor, lowest_max_minor, lowest_last_minor, samples, updated_at)
         SELECT $1::uuid, $2::uuid, acct.channel, $3::text, $4::text, $5::text, ($6::timestamptz AT TIME ZONE 'UTC')::date,
                $25::bigint, $25::bigint, $25::bigint, $26::bigint, $26::bigint, $26::bigint, 1, $7::timestamptz
           FROM acct WHERE $24::boolean AND ($25::bigint IS NOT NULL OR $26::bigint IS NOT NULL)
         ON CONFLICT (tenant_id, channel_account_id, marketplace, channel_product_ref, condition, price_day) DO UPDATE SET
           buybox_min_minor = least(d.buybox_min_minor, EXCLUDED.buybox_min_minor),
           buybox_max_minor = greatest(d.buybox_max_minor, EXCLUDED.buybox_max_minor),
           buybox_last_minor = coalesce(EXCLUDED.buybox_last_minor, d.buybox_last_minor),
           lowest_min_minor = least(d.lowest_min_minor, EXCLUDED.lowest_min_minor),
           lowest_max_minor = greatest(d.lowest_max_minor, EXCLUDED.lowest_max_minor),
           lowest_last_minor = coalesce(EXCLUDED.lowest_last_minor, d.lowest_last_minor),
           samples = d.samples + 1, updated_at = EXCLUDED.updated_at
         RETURNING 1)
       SELECT (SELECT count(*) FROM mv) + (SELECT count(*) FROM latest) + (SELECT count(*) FROM st) + (SELECT count(*) FROM dly) AS n`,
      [tenantId, key.channelAccountId, key.marketplace, key.channelProductRef, condition, s.observedAt, now,
       s.move?.moveBp ?? null, s.verdict, s.move?.sellerRef ? s.move.sellerRef.slice(0, 200) : null,
       snapshot?.source ?? null, snapshot?.sourceEventId ?? null, buybox, snapshot?.buybox?.isSelf ?? null, lowestLanded,
       snapshot?.offers.length ?? null, snapshot ? JSON.stringify(snapshot.offers) : null, snapshot?.completeness.kind ?? null,
       snapshot?.completeness.kind === 'TOP_N' ? snapshot.completeness.n : null, gtin,
       money?.currency ?? null, money?.basis ?? null, snapshot?.channelSuggestedPrice?.amountMinor ?? null,
       Boolean(snapshot && money), competitorBuybox, lowestPrice,
       s.accepted?.competitorSnapshotId ?? null, s.accepted ? JSON.stringify(s.accepted.sanity) : null, buyboxShipping, buyboxSeller],
    );

    // Шаг 97 [Р-220]: отрезок держателя Buy Box — по принятому снимку источника, называющего держателя (правило — writeBuyboxSpan)
    if (s.buyboxHolder && s.accepted) await PgPricingStore.writeBuyboxSpan(tx, tenantId, key, condition, s.observedAt, s.buyboxHolder);

    let rejectedSnapshotId: string | null = null;
    if (s.rejected) {
      const { rows } = await tx.query(
        `INSERT INTO channel_data.rejected_competitor_snapshot
           (tenant_id, channel_account_id, channel, marketplace, channel_product_ref, condition, source, source_event_id,
            observed_at, received_at, verdict, reason_code, alarm_class, details, ruleset_version)
         SELECT $1, $2, a.channel, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
           FROM tenant_data.channel_account a WHERE a.tenant_id = $1 AND a.channel_account_id = $2
         RETURNING rejected_snapshot_id`,
        [tenantId, key.channelAccountId, key.marketplace, key.channelProductRef, condition, s.rejected.source, s.rejected.sourceEventId ?? null,
         s.rejected.observedAt, s.rejected.receivedAt, s.rejected.verdict, s.rejected.reasonCode, s.rejected.alarmClass,
         JSON.stringify(s.rejected.details ?? {}), s.rejected.ruleset],
      );
      rejectedSnapshotId = rows[0]?.rejected_snapshot_id ?? null;
    }
    if (s.halt) await this.insertHalt(tx, tenantId, s.halt, rejectedSnapshotId);

    let divergenceCaseId: string | null = null;
    if (s.divergence) {
      const { rows } = await tx.query(
        `INSERT INTO channel_data.divergence_case (tenant_id, write_scope_id, field, expected_amount_minor, observed_amount_minor, cause, opened_at)
         VALUES ($1, $2, 'PRICE', $3, $4, 'EXTERNAL_CHANGE', $5)
         ON CONFLICT (tenant_id, write_scope_id, field) WHERE status = 'OPEN' DO NOTHING
         RETURNING divergence_case_id`,
        [tenantId, s.divergence.writeScopeId, s.divergence.expectedMinor, s.divergence.observedMinor, s.divergence.observedAt],
      );
      divergenceCaseId = rows[0]?.divergence_case_id ?? null;
    }
    return { rejectedSnapshotId, divergenceCaseId };
  }

  private async insertHalt(tx: Tx, tenantId: string, halt: HaltRecord, rejectedSnapshotId: string | null): Promise<void> {
    // Одна действующая остановка на аккаунт и витрину (pricing_halt_active_uq): повтор — без ошибки
    await tx.query(
      `INSERT INTO channel_data.pricing_halt (tenant_id, channel_account_id, channel, marketplace, reason_code, rejected_snapshot_id, details, halted_at)
       SELECT $1, $2, a.channel, $3, $4, $5, $6, $7 FROM tenant_data.channel_account a WHERE a.tenant_id = $1 AND a.channel_account_id = $2
       ON CONFLICT (tenant_id, channel_account_id, (COALESCE(marketplace, '*'))) WHERE released_at IS NULL DO NOTHING`,
      [tenantId, halt.channelAccountId, halt.marketplace, halt.reasonCode, rejectedSnapshotId, JSON.stringify(halt.details ?? {}), halt.haltedAt],
    );
  }

  private async writeDecision(tx: Tx, tenantId: string, d: DecisionToCommit, now: Instant): Promise<CommittedDecision> {
    const { intent, decision, context } = d;
    const scope = context.scope;
    const { rows: [intentRow] } = await tx.query(
      `INSERT INTO channel_data.price_intent
         (tenant_id, created_at, write_scope_id, pricing_strategy_id, pricing_strategy_version, trigger_type, source_event_id,
          proposed_amount_minor, currency, price_basis, inputs, rationale, expires_at, rule_code, reference_amount_minor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING price_intent_id`,
      [tenantId, intent.createdAt, scope.writeScopeId, intent.strategyId, intent.strategyVersion, intent.trigger.type, intent.trigger.sourceEventId ?? null,
       intent.proposedMinor, intent.currency, intent.basis, JSON.stringify(intent.inputs),
       JSON.stringify({ intentClass: intent.intentClass, currentMinor: intent.currentMinor, currency: intent.currency, reason: intent.reason, explanation: intent.explanation }),
       intent.expiresAt, intent.ruleCode, intent.referenceMinor],
    );
    const intentId: string = intentRow!.price_intent_id;
    const cost = context.cost;
    const { rows: [decisionRow] } = await tx.query(
      `INSERT INTO channel_data.price_decision
         (tenant_id, intent_created_at, price_intent_id, write_scope_id, decided_at, outcome, final_amount_minor, currency, price_basis,
          effective_floor_minor, effective_ceiling_minor, min_price_ids, max_price_ids, guardrail_ids, cost_profile_id, fee_inputs, violations,
          rejection_reason, reason_params, checks, fx, explanation, bound_deviation_bp, no_change_reason, sanity_ruleset, gate_profile, ladder_from_minor, competitor_view,
          clearance_change_id, repeats_before)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid[], $13::uuid[], $14::uuid[], $15, $16, $17::text[], $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30)
       RETURNING price_decision_id`,
      [tenantId, intent.createdAt, intentId, scope.writeScopeId, decision.decidedAt, decision.outcome, decision.finalMinor, decision.currency, decision.basis,
       decision.effectiveFloorMinor, decision.effectiveCeilingMinor, decision.minPriceIds, decision.maxPriceIds, decision.guardrailIds,
       cost?.costProfileId ?? null,
       cost ? JSON.stringify({ unitCostMinor: cost.unitCostMinor, fixedFeeMinor: cost.fixedFeeMinor, feeRateBp: cost.feeRateBp, tax: cost.tax }) : null,
       decision.checks.filter((c) => !c.passed).map((c) => c.check), decision.rejectionReason,
       JSON.stringify(decision.reason.params ?? {}), JSON.stringify(decision.checks), decision.fx ? JSON.stringify(decision.fx) : null,
       // Р-68: слепок объяснения — в той же вставке; БД отклоняет его без формата или с данными канала. Р-74: у NO_OP — только код причины;
       // Р-75: ссылки слепка на справочник — столбцами с внешним ключом
       // Р-80: столбцы intent в решении заполняет триггер из price_intent — приложение их не передаёт
       decision.explanation ? JSON.stringify(decision.explanation) : null, decision.boundDeviationBp, decision.noChangeReason ?? null,
       // Р-208: ступень лестницы к полу — запись ниже пола база пропустит только как ступень выше нынешней цены (0180)
       decision.sanityRuleset ?? null, decision.gateProfile ?? null, decision.ladderFromMinor ?? null,
       // Шаг 97 [Р-218]: картина рынка — данные канала, живёт с решением 30 суток; форму и место (только цена из данных конкурентов) держит база (0187)
       d.competitorView ? JSON.stringify(d.competitorView) : null,
       // Шаг 102 [Р-227]: строка включения режима распродажи — пол решения база сверяет с действующим полом распродажи (0197)
       decision.clearanceChangeId ?? null,
       // Шаг 116 [Р-241]: сколько оценок схлопнуто после прошлой строки единицы
       decision.repeatsBefore ?? 0],
    );
    const decisionId: string = decisionRow!.price_decision_id;
    // Шаг 116 [Р-241]: живая строка — состояние этой строки журнала, счётчик заново, режим аккаунта на сейчас
    await tx.query(
      `INSERT INTO tenant_data.price_no_change_state (tenant_id, write_scope_id, state, decided_at, repeats, last_evaluated_at, shadow)
       SELECT $1, $2, $3, $4, 0, $5, ca.write_mode = 'SHADOW'
         FROM tenant_data.write_scope s JOIN tenant_data.channel_account ca ON ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id
        WHERE s.tenant_id = $1 AND s.write_scope_id = $2
       ON CONFLICT (tenant_id, write_scope_id) DO UPDATE SET state = EXCLUDED.state, decided_at = EXCLUDED.decided_at, repeats = 0,
         last_evaluated_at = EXCLUDED.last_evaluated_at, shadow = EXCLUDED.shadow`,
      [tenantId, scope.writeScopeId, d.noChangeState ?? null, decision.decidedAt, now]);
    // Ссылка на полный снимок — данные канала, 18 месяцев [Р-38, Р-68]; та же транзакция
    if (d.snapshotRef) {
      await tx.query(
        `INSERT INTO channel_data.price_decision_snapshot_ref (tenant_id, price_decision_id, decided_at, write_scope_id, competitor_snapshot_id, source, observed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [tenantId, decisionId, decision.decidedAt, scope.writeScopeId, d.snapshotRef.competitorSnapshotId, d.snapshotRef.source, d.snapshotRef.observedAt],
      );
    }
    if (decision.outcome !== 'APPROVED' || decision.finalMinor === null) return { writeScopeId: scope.writeScopeId, intentId, decisionId, write: null, pendingWriteId: null };

    // Версия — следующая за последней созданной; монотонность и вытеснение старых записей обеспечивают триггеры
    const { rows: [writeRow] } = await tx.query(
      `INSERT INTO tenant_data.channel_write
         (tenant_id, write_scope_id, field, amount_minor, currency, price_basis, version, origin, price_decision_id, trigger_received_at, budget_scope_key, budget_day)
       SELECT $1, $2, 'PRICE', $3, $4, $5, ss.latest_version_created + 1, 'PRICE_DECISION', $6, $7, s.budget_scope_key,
              -- Бюджет правок [Р-19]: день — текущий местный день витрины; неподтверждённый пояс отклоняет триггер (Р-65)
              CASE WHEN s.budget_scope_key IS NOT NULL THEN (
                SELECT (now() AT TIME ZONE m.time_zone)::date
                  FROM tenant_data.offer_mapping om JOIN platform.marketplace m ON m.channel = s.channel AND m.marketplace = om.marketplace
                 WHERE om.tenant_id = s.tenant_id AND om.price_write_scope_id = s.write_scope_id
                 ORDER BY om.created_at LIMIT 1) END
         FROM tenant_data.write_scope_sync_state ss
         JOIN tenant_data.write_scope s ON s.tenant_id = ss.tenant_id AND s.write_scope_id = ss.write_scope_id
        WHERE ss.tenant_id = $1 AND ss.write_scope_id = $2
       RETURNING channel_write_id, version, idempotency_key`,
      [tenantId, scope.writeScopeId, decision.finalMinor, decision.currency, decision.basis, decisionId, intent.createdAt],
    );
    // Проверка 3 из 3: перевод в отправку в той же транзакции — триггеры перепроверяют пол, потолок и остановку.
    // Запись в полёте у единицы — новая остаётся PENDING; завершение записи в полёте ставит событие scope.write.v1,
    // и её отправляет диспетчер [Р-64, 0036]
    // Шаг 47 [Р-19, Р-163]: списание попытки правки (edit_budget) может отказать — бюджет объекта за сутки витрины исчерпан. Отказ не
    // откатывает решение: точка сохранения, запись завершается BUDGET_EXHAUSTED с причиной — как у диспетчера (write-queue.ts)
    await tx.query('SAVEPOINT claim_write');
    let claimed;
    try {
      claimed = await tx.query(
        `UPDATE tenant_data.channel_write w SET status = 'DISPATCHED', attempt_count = attempt_count + 1, dispatched_at = $3
          WHERE w.tenant_id = $1 AND w.channel_write_id = $2 AND w.status = 'PENDING'
            AND NOT EXISTS (SELECT 1 FROM tenant_data.write_scope_sync_state ss
                             WHERE ss.tenant_id = w.tenant_id AND ss.write_scope_id = w.write_scope_id AND ss.in_flight_write_id IS NOT NULL)`,
        [tenantId, writeRow!.channel_write_id, now],
      );
      await tx.query('RELEASE SAVEPOINT claim_write');
    } catch (error) {
      const e = error as { code?: string; constraint?: string; message?: string };
      /**
       * Шаг 119 (P0-09): база закрыта для боевых записей (QA), тенант не демо. Решение остаётся, запись завершается своей причиной —
       * так же, как диспетчер (write-queue.ts); иначе на закрытой базе откатывалось бы каждое решение боевого аккаунта
       */
      const guarded = /live writes are forbidden on this database: channel account (\S+) of a non-demo tenant sends nothing/.exec(e.message ?? '');
      if (guarded) {
        await tx.query('ROLLBACK TO SAVEPOINT claim_write');
        const params = { channelAccountId: guarded[1]! };
        await tx.query(
          `UPDATE tenant_data.channel_write SET status = 'DISCARDED_STALE', end_reason = 'WRITE_LIVE_WRITES_FORBIDDEN', end_params = $3::jsonb
            WHERE tenant_id = $1 AND channel_write_id = $2`,
          [tenantId, writeRow!.channel_write_id, JSON.stringify(params)]);
        return {
          writeScopeId: scope.writeScopeId, intentId, decisionId, write: null, pendingWriteId: null,
          endedUnsent: { channelWriteId: writeRow!.channel_write_id, status: 'DISCARDED_STALE', reason: { code: 'WRITE_LIVE_WRITES_FORBIDDEN', params } },
        };
      }
      if (e.code !== '23514' || !(e.constraint ?? '').startsWith('edit_budget')) throw error;
      await tx.query('ROLLBACK TO SAVEPOINT claim_write');
      const { rows: [ended] } = await tx.query(
        `UPDATE tenant_data.channel_write
            SET status = 'BUDGET_EXHAUSTED', end_reason = 'WRITE_EDIT_BUDGET_EXHAUSTED',
                end_params = jsonb_strip_nulls(jsonb_build_object('source', 'DATABASE', 'budgetDay', to_char(budget_day, 'YYYY-MM-DD')))
          WHERE tenant_id = $1 AND channel_write_id = $2 RETURNING to_char(budget_day, 'YYYY-MM-DD') AS budget_day`,
        [tenantId, writeRow!.channel_write_id]);
      const budgetDay: string | null = ended?.budget_day ?? null;
      return {
        writeScopeId: scope.writeScopeId, intentId, decisionId, write: null, pendingWriteId: null,
        endedUnsent: { channelWriteId: writeRow!.channel_write_id, status: 'BUDGET_EXHAUSTED', reason: { code: 'WRITE_EDIT_BUDGET_EXHAUSTED', params: { source: 'DATABASE', ...(budgetDay ? { budgetDay } : {}) } } },
      };
    }
    /**
     * Находка 7 ревью шага 41: у теневой записи строки в очереди уже нет (её унёс в историю обработчик завершения), и
     * «не перевелась в отправку» означало «ждёт впереди идущей записи» — чужая причина на экране «почему эта цена».
     * Теперь путь решения различает эти два случая: тень называется тенью.
     */
    if (claimed.rowCount !== 1) {
      const { rows: [still] } = await tx.query(
        `SELECT status FROM tenant_data.channel_write WHERE tenant_id = $1 AND channel_write_id = $2`,
        [tenantId, writeRow!.channel_write_id]);
      if (!still) return { writeScopeId: scope.writeScopeId, intentId, decisionId, write: null, pendingWriteId: null, heldInShadow: true };
      return { writeScopeId: scope.writeScopeId, intentId, decisionId, write: null, pendingWriteId: writeRow!.channel_write_id };
    }
    return {
      writeScopeId: scope.writeScopeId, intentId, decisionId, pendingWriteId: null,
      write: {
        channelWriteId: writeRow!.channel_write_id as FieldWrite['channelWriteId'],
        writeScope: {
          writeScopeId: scope.writeScopeId as FieldWrite['writeScope']['writeScopeId'],
          field: 'PRICE',
          scopeKey: scope.scopeKey,
          identity: scope.identity,
        },
        version: writeRow!.version,
        idempotencyKey: writeRow!.idempotency_key,
        value: { field: 'PRICE', price: { amountMinor: decision.finalMinor, currency: scope.currency, basis: scope.basis } },
        attemptNo: 1,
      },
    };
  }

  // --- оценка: транзакция 3 ----------------------------------------------------
  async checkPriceBasis(tenantId: string, write: FieldWrite, observedMinor: number, now: Instant) {
    return this.writeQueue.checkPriceBasis(tenantId, write, observedMinor, now);
  }

  async recordEbayBatchOutcome(tenantId: string, channelAccountId: string, multiSkuAccepted: boolean): Promise<string> {
    return this.writeQueue.recordEbayBatchOutcome(tenantId, channelAccountId, multiSkuAccepted);
  }

  async recordDispatch(tenantId: string, write: FieldWrite, outcome: WriteOutcome, now: Instant, rule?: WriteRetryRule): Promise<DispatchRecorded> {
    // Те же правила, что у диспетчера [Р-64]: временная ошибка — повтор со сроком, неизвестный итог — сверка обратным чтением,
    // постоянная — завершение с причиной. Раньше отказ канала оставлял запись FAILED без продолжения.
    // Шаг 51: правило повтора канала (eBay: не больше двух повторов, только сбои инфраструктуры) — как у диспетчера
    return this.writeQueue.recordOutcome(tenantId, write, outcome, now, retryPolicyFor(DEFAULT_RETRY_POLICY, rule));
  }

  // --- включение репрайсинга ---------------------------------------------------

  async resolveBounds(tenantId: string, writeScopeId: string): Promise<BoundsRead> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(PRICE_BOUNDS_SQL, [tenantId, writeScopeId]);
      const r = rows[0];
      const bounds = (r?.bounds ?? []) as Row[];
      return { bounds: toBounds(bounds, r?.currency ?? '', r?.price_basis ?? 'GROSS'), version: contextVersion(bounds, null, null, null) };
    });
  }

  /**
   * Шаг 196.1 (D-04) [Р-115, Р-257]: снять блок предложения — человек сессии административного сервиса (правило шага 17: держать и снимать
   * блок — действие человека, `write_scope_path_status_guard`), со вторым фактором и только при причине из списка устранимых продавцом —
   * проверяет база (`write_scope_resume_guard`, 0245), её отказ переводится в итог. Событие аудита ставят триггеры административной записи
   */
  async resumeScope(tenantId: string, writeScopeId: string, actor: { userId: string; mfa: boolean }): Promise<ResumeScopeResult> {
    try {
      return await inTenant(this.admin('resumeScope'), tenantId, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE tenant_data.write_scope SET status = 'ACTIVE' WHERE tenant_id = $1 AND write_scope_id = $2 AND status = 'BLOCKED'`, [tenantId, writeScopeId]);
        return rowCount === 1 ? { status: 'RESUMED' } as const : { status: 'NOT_BLOCKED' } as const;
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      const message = (error as { message?: string }).message ?? '';
      if (/^resuming the blocked write scope .* requires a second factor/.test(message)) return { status: 'MFA_REQUIRED' };
      const cause = /^write scope \S+ is blocked for (.+?) — not a cause the seller resolves/.exec(message)?.[1];
      if (cause !== undefined) return { status: 'NOT_SELF_RESOLVABLE', reason: cause === 'an unknown cause' ? null : cause };
      throw error;
    }
  }

  async setPricingMode(tenantId: string, writeScopeId: string, mode: PriceScopeContext['pricingMode'], userId?: string, note?: string | null): Promise<void> {
    await inTenant(this.admin('setPricingMode'), tenantId, async (tx) => {
      /**
       * Шаг 118 (0222): переход между ENGINE и OFF — строкой журнала той же транзакцией (кто, когда, записка); выключить можно только включённое,
       * включить — только выключенное: это проверяет страж журнала. Членство — человека сессии
       */
      const { rows: [cur] } = await tx.query(`SELECT pricing_mode FROM tenant_data.write_scope WHERE tenant_id = $1 AND write_scope_id = $2`, [tenantId, writeScopeId]);
      const from = cur?.pricing_mode as string | undefined;
      // Включение пишется строкой, только если автоцену выключали журналом: первое включение (онбординг, массовое) — общим аудитом смены режима
      const lastOff = mode === 'ENGINE' && from === 'OFF' && (await tx.query(
        `SELECT action FROM tenant_data.offer_pricing_switch WHERE tenant_id = $1 AND write_scope_id = $2 ORDER BY seq DESC LIMIT 1`, [tenantId, writeScopeId])).rows[0]?.action === 'OFF';
      if (from !== undefined && ((from === 'ENGINE' && mode === 'OFF') || lastOff)) {
        const journal = await tx.query(
          `INSERT INTO tenant_data.offer_pricing_switch (tenant_id, write_scope_id, action, note, created_by_membership_id)
           SELECT $1, $2, $3, $4, m.membership_id FROM tenant_data.membership m
            WHERE m.tenant_id = $1 AND m.user_id = security.current_user_id() AND m.status = 'ACTIVE'`,
          [tenantId, writeScopeId, mode === 'OFF' ? 'OFF' : 'ON', note ?? null]);
        // Без членства человека сессии строки журнала нет — и смены режима тоже: «кто» обязателен
        if (journal.rowCount !== 1) throw new Error(`write_scope ${writeScopeId}: the session user has no active membership; pricing_mode is not changed`);
      }
      return tx.query(
      `UPDATE tenant_data.write_scope
          SET pricing_mode = $3::text,
              -- Р-77: стратегия остаётся при выключении; только Smart Pricing Kaufland её не имеет [Р-12]
              pricing_strategy_id = CASE WHEN $3::text <> 'KAUFLAND_SMART_PRICING' THEN pricing_strategy_id END,
              pricing_strategy_version = CASE WHEN $3::text <> 'KAUFLAND_SMART_PRICING' THEN pricing_strategy_version END
        WHERE tenant_id = $1 AND write_scope_id = $2`,
      [tenantId, writeScopeId, mode]);
    // Р-97: без пользователя сессии база смену режима не принимает
    }, userId);
  }

  // --- правка границ и стратегий из консоли (шаг 21) --------------------------------
  /**
   * Новые версии границ уровня единицы записи одной транзакцией административной роли от имени человека [Р-97]. Роль участника
   * проверяет база (security.require_person_for_admin_write, MANAGE_PRICING); действующие границы до и после — функции базы
   * effective_min_price и effective_max_price. PREVIEW выполняет то же и откатывает транзакцию.
   * Р-88: применение правки больше одной единицы требует второго фактора — проверяется здесь и базой (0078, в пределах одной транзакции;
   * правка, разбитая на транзакции административным сервисом, — принятый риск 17). Экран различий откатывает вставки каждого
   * предложения в своей точке сохранения и второго фактора не требует (находка 1 ревью шага 21).
   */
  async editBounds(tenantId: string, edits: readonly BoundsEditInput[], actor: AdminActor, mode: 'PREVIEW' | 'APPLY'): Promise<BoundsEditResult> {
    const ids = edits.map((e) => e.writeScopeId);
    const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
    if (duplicate) return { status: 'INVALID', writeScopeId: duplicate, cause: 'DUPLICATE_SCOPE' };
    for (const e of edits) {
      if (e.minMinor === undefined && e.maxMinor === undefined) return { status: 'INVALID', writeScopeId: e.writeScopeId, cause: 'NOTHING_TO_CHANGE' };
      if ([e.minMinor, e.maxMinor].some((v) => v !== undefined && (!Number.isSafeInteger(v) || v <= 0))) return { status: 'INVALID', writeScopeId: e.writeScopeId, cause: 'AMOUNT_INVALID' };
    }
    if (mode === 'APPLY' && new Set(ids).size > 1 && !actor.mfa && !actor.bulkJobId) return { status: 'MFA_REQUIRED' };
    const effective = async (tx: Tx, writeScopeId: string) => {
      const { rows: [r] } = await tx.query(
        `SELECT tenant_data.effective_min_price($1, $2) AS min, tenant_data.effective_max_price($1, $2) AS max`, [tenantId, writeScopeId]);
      return { minMinor: r?.min === null || r?.min === undefined ? null : Number(r.min), maxMinor: r?.max === null || r?.max === undefined ? null : Number(r.max) };
    };
    /** Действующие границы сразу многих предложений: один запрос вместо запроса на предложение [Р-136] */
    const effectiveAll = async (tx: Tx, scopeIds: readonly string[]) => {
      const { rows } = await tx.query(
        `SELECT t.id AS write_scope_id, tenant_data.effective_min_price($1, t.id) AS min, tenant_data.effective_max_price($1, t.id) AS max
           FROM unnest($2::uuid[]) AS t(id)`, [tenantId, scopeIds]);
      return new Map(rows.map((r) => [r.write_scope_id as string, {
        minMinor: r.min === null || r.min === undefined ? null : Number(r.min),
        maxMinor: r.max === null || r.max === undefined ? null : Number(r.max),
      }]));
    };
    const insertBounds = async (tx: Tx, table: 'min_price' | 'max_price', targets: readonly BoundsEditInput[]) => {
      const withAmount = targets.filter((e) => (table === 'min_price' ? e.minMinor : e.maxMinor) !== undefined);
      if (withAmount.length === 0) return;
      await tx.query(
        `INSERT INTO tenant_data.${table} (tenant_id, scope_type, write_scope_id, currency, price_basis, amount_minor, is_active, version, created_by_membership_id)
         SELECT s.tenant_id, 'WRITE_SCOPE', s.write_scope_id, s.currency, s.price_basis, i.amount, true, coalesce(v.max_version, 0) + 1, $3
           FROM unnest($2::uuid[], $4::bigint[]) AS i(write_scope_id, amount)
           JOIN tenant_data.write_scope s ON s.tenant_id = $1 AND s.write_scope_id = i.write_scope_id AND s.field = 'PRICE'
           LEFT JOIN LATERAL (
             SELECT max(b.version) AS max_version FROM tenant_data.${table} b
              WHERE b.tenant_id = $1 AND b.scope_type = 'WRITE_SCOPE' AND b.write_scope_id = i.write_scope_id
           ) v ON true`,
        [tenantId, withAmount.map((e) => e.writeScopeId), actor.membershipId,
          withAmount.map((e) => (table === 'min_price' ? e.minMinor! : e.maxMinor!))]);
    };
    try {
      return await inTenant(this.admin('editBounds'), tenantId, async (tx) => {
        const { rows: scopes } = await tx.query(
          `SELECT write_scope_id, currency FROM tenant_data.write_scope
            WHERE tenant_id = $1 AND write_scope_id = ANY ($2::uuid[]) AND field = 'PRICE'
            ORDER BY write_scope_id FOR NO KEY UPDATE`, [tenantId, ids]);
        const byScope = new Map(scopes.map((x) => [x.write_scope_id as string, x]));
        const rows: BoundsEditRow[] = [];
        for (const e of edits) {
          if (!byScope.has(e.writeScopeId)) throw new RollbackWith<BoundsEditResult>({ status: 'INVALID', writeScopeId: e.writeScopeId, cause: 'SCOPE_NOT_FOUND' });
        }
        const before = await effectiveAll(tx, ids);
        for (const e of edits) {
          const now = before.get(e.writeScopeId)!;
          if (now.minMinor !== e.expected.minMinor || now.maxMinor !== e.expected.maxMinor) {
            throw new RollbackWith<BoundsEditResult>({ status: 'CONFLICT', writeScopeId: e.writeScopeId, actual: now });
          }
        }
        /**
         * Р-136 (шаг 29), задача D шага 31: экран различий НИЧЕГО НЕ ВСТАВЛЯЕТ. Прежде он вставлял версии границ и откатывал
         * их — а без второго фактора ещё и по одной, в своей точке сохранения, потому что страж массовой правки больше одной
         * в транзакции не пропускает: на каталоге это 10 000 точек сохранения и 72 секунды.
         *
         * Действующая граница — максимум активных полов и минимум активных потолков; подставить предлагаемое значение вместо
         * уровня единицы записи можно прямо в запросе (`effective_*_price_with`). Один запрос на весь каталог, ни одной
         * записи, ни стража, ни аудита — и предпросмотр перестал зависеть от того, есть ли у сессии второй фактор.
         */
        if (mode === 'PREVIEW') {
          /**
           * Право на экран различий проверяется ЯВНО (шаг 31). Раньше его проверял отказ базы на вставку версии границы: пока
           * предпросмотр писал и откатывал, зритель упирался в право на запись. Предпросмотр перестал писать — и вместе с
           * записью исчезла бы проверка, если бы её не назвали здесь. Роль читается из членства, как и у всякого действия [Р-90].
           */
          const { rows: [permission] } = await tx.query(
            `SELECT security.pricing_permission(m.role, 'MANAGE_PRICING') AS allowed FROM tenant_data.membership m
              WHERE m.tenant_id = $1 AND m.membership_id = $2 AND m.user_id = $3 AND m.status = 'ACTIVE'`,
            [tenantId, actor.membershipId, actor.userId]);
          if (permission?.allowed !== true) throw new RollbackWith<BoundsEditResult>({ status: 'FORBIDDEN' });
          const { rows: computed } = await tx.query(
            `SELECT e.id AS write_scope_id,
                    tenant_data.effective_min_price_with($1, e.id, e.min) AS min,
                    tenant_data.effective_max_price_with($1, e.id, e.max) AS max
               FROM unnest($2::uuid[], $3::bigint[], $4::bigint[]) AS e(id, min, max)`,
            [tenantId, ids, edits.map((e) => e.minMinor ?? null), edits.map((e) => e.maxMinor ?? null)]);
          const afterById = new Map(computed.map((r) => [r.write_scope_id as string, {
            minMinor: r.min === null ? null : Number(r.min), maxMinor: r.max === null ? null : Number(r.max),
          }]));
          for (const e of edits) {
            const a = afterById.get(e.writeScopeId)!;
            if (a.minMinor !== null && a.maxMinor !== null && a.minMinor > a.maxMinor) {
              throw new RollbackWith<BoundsEditResult>({ status: 'INVALID', writeScopeId: e.writeScopeId, cause: 'MIN_ABOVE_MAX' });
            }
            rows.push({ writeScopeId: e.writeScopeId, currency: byScope.get(e.writeScopeId)!.currency, before: before.get(e.writeScopeId)!, after: a });
          }
          // Откатывать нечего: предпросмотр только читал. Транзакция закрывается как обычно, без точек сохранения
          return { status: 'PREVIEWED', rows } satisfies BoundsEditResult;
        } else {
          await insertBounds(tx, 'min_price', edits);
          await insertBounds(tx, 'max_price', edits);
          const after = await effectiveAll(tx, ids);
          for (const e of edits) {
            const a = after.get(e.writeScopeId)!;
            if (a.minMinor !== null && a.maxMinor !== null && a.minMinor > a.maxMinor) {
              throw new RollbackWith<BoundsEditResult>({ status: 'INVALID', writeScopeId: e.writeScopeId, cause: 'MIN_ABOVE_MAX' });
            }
            rows.push({ writeScopeId: e.writeScopeId, currency: byScope.get(e.writeScopeId)!.currency, before: before.get(e.writeScopeId)!, after: a });
          }
        }
        return { status: 'APPLIED', rows } satisfies BoundsEditResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      if (windowRefused(error)) return { status: 'MFA_REQUIRED', window: true };
      if (secondFactorRefused(error)) return { status: 'MFA_REQUIRED' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Шаг 99 [Р-224, Р-225]: импорт границ — нижняя и верхняя граница и минимальная маржа предложения, уровень единицы записи. Одна
   * транзакция вместе со строкой журнала: предложения блокируются, действующие значения сверяются с примеркой (`expected`), затем версии
   * границ и гардрейлов. Второй фактор — задания или сессии: больше одного предложения без него не пропустят стражи базы [Р-135]
   */
  async importBounds(tenantId: string, input: { rows: readonly BoundsImportRowInput[]; run?: ImportRunInput }, actor: AdminActor): Promise<BoundsImportResult> {
    const rows = input.rows;
    const ids = rows.map((r) => r.writeScopeId);
    const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
    if (duplicate) return { status: 'INVALID', writeScopeId: duplicate, cause: 'DUPLICATE_SCOPE' };
    for (const r of rows) {
      if (r.minMinor === undefined && r.maxMinor === undefined && r.minMarginBp === undefined) return { status: 'INVALID', writeScopeId: r.writeScopeId, cause: 'NOTHING_TO_CHANGE' };
      if ([r.minMinor, r.maxMinor].some((v) => v !== undefined && (!Number.isSafeInteger(v) || v <= 0))
        || (r.minMarginBp !== undefined && (!Number.isSafeInteger(r.minMarginBp) || r.minMarginBp < 0 || r.minMarginBp >= 10_000))) {
        return { status: 'INVALID', writeScopeId: r.writeScopeId, cause: 'AMOUNT_INVALID' };
      }
    }
    if (rows.length === 0) return { status: 'INVALID', writeScopeId: '', cause: 'NOTHING_TO_CHANGE' };
    if (rows.length > 1 && !actor.mfa && !actor.bulkJobId) return { status: 'MFA_REQUIRED' };
    try {
      return await inTenant(this.admin('importBounds'), tenantId, async (tx) => {
        const { rows: scopes } = await tx.query(
          `SELECT write_scope_id FROM tenant_data.write_scope
            WHERE tenant_id = $1 AND write_scope_id = ANY ($2::uuid[]) AND field = 'PRICE'
            ORDER BY write_scope_id FOR NO KEY UPDATE`, [tenantId, ids]);
        const known = new Set(scopes.map((x) => String(x.write_scope_id)));
        const missing = ids.find((id) => !known.has(id));
        if (missing) throw new RollbackWith<BoundsImportResult>({ status: 'INVALID', writeScopeId: missing, cause: 'SCOPE_NOT_FOUND' });
        const before = await effectiveBoundsAndMargin(tx, tenantId, ids);
        for (const r of rows) {
          const now = before.get(r.writeScopeId)!;
          if (now.minMinor !== r.expected.minMinor || now.maxMinor !== r.expected.maxMinor || now.minMarginBp !== r.expected.minMarginBp) {
            throw new RollbackWith<BoundsImportResult>({ status: 'CONFLICT', writeScopeId: r.writeScopeId });
          }
        }
        for (const table of ['min_price', 'max_price'] as const) {
          await insertScopeBounds(tx, tenantId, actor.membershipId, table,
            rows.flatMap((r) => { const v = table === 'min_price' ? r.minMinor : r.maxMinor; return v === undefined ? [] : [{ writeScopeId: r.writeScopeId, amountMinor: v }]; }));
        }
        const margins = rows.filter((r) => r.minMarginBp !== undefined);
        if (margins.length > 0) {
          // Новая версия гардрейла предложения: прочие поля действующей версии сохраняются, меняется только минимальная маржа
          await tx.query(
            `INSERT INTO tenant_data.guardrail (tenant_id, scope_type, write_scope_id, min_margin_bp, max_price_minor, currency, price_basis,
                                                max_step_change_bp, max_changes_per_hour, on_violation, is_active, version, created_by_membership_id)
             SELECT $1, 'WRITE_SCOPE', i.id, i.margin,
                    CASE WHEN p.is_active THEN p.max_price_minor END, CASE WHEN p.is_active THEN p.currency END, CASE WHEN p.is_active THEN p.price_basis END,
                    CASE WHEN p.is_active THEN p.max_step_change_bp END, CASE WHEN p.is_active THEN p.max_changes_per_hour END,
                    CASE WHEN p.is_active THEN p.on_violation ELSE 'HOLD' END, true, coalesce(p.version, 0) + 1, $4
               FROM unnest($2::uuid[], $3::int[]) AS i(id, margin)
               LEFT JOIN LATERAL (
                 SELECT g.* FROM tenant_data.guardrail g
                  WHERE g.tenant_id = $1 AND g.scope_type = 'WRITE_SCOPE' AND g.write_scope_id = i.id ORDER BY g.version DESC LIMIT 1
               ) p ON true`,
            [tenantId, margins.map((r) => r.writeScopeId), margins.map((r) => r.minMarginBp!), actor.membershipId]);
        }
        const after = await effectiveBoundsAndMargin(tx, tenantId, ids);
        for (const r of rows) {
          const a = after.get(r.writeScopeId)!;
          if (a.minMinor !== null && a.maxMinor !== null && a.minMinor > a.maxMinor) {
            throw new RollbackWith<BoundsImportResult>({ status: 'INVALID', writeScopeId: r.writeScopeId, cause: 'MIN_ABOVE_MAX' });
          }
        }
        const run = input.run && actor.bulkJobId ? await insertImportRun(tx, tenantId, input.run, actor.bulkJobId, actor) : undefined;
        return { status: 'APPLIED', offers: rows.length, ...(run ? { run } : {}) } satisfies BoundsImportResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      if (windowRefused(error)) return { status: 'MFA_REQUIRED', window: true };
      if (secondFactorRefused(error)) return { status: 'MFA_REQUIRED' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Шаг 99 [Р-225]: назначение стратегий из файла — у предложений разные стратегии, одной транзакцией. Стратегии предложений
   * сверяются с примеркой (`expected`, CONFLICT), доступность стратегии каналу и чужое ценообразование проверяет база (0082)
   */
  async importStrategies(tenantId: string, input: StrategiesImportInput, actor: AdminActor): Promise<StrategiesImportResult> {
    try {
      return await inTenant(this.admin('importStrategies'), tenantId, async (tx) => {
        await PgPricingStore.assertExpected(tx, tenantId, input.expected);
        const groups = new Map<string, { strategyId: string; version: number; ids: string[] }>();
        for (const a of input.assignments) {
          const key = `${a.strategyId}@${a.version}`;
          const g = groups.get(key) ?? { strategyId: a.strategyId, version: a.version, ids: [] };
          g.ids.push(a.writeScopeId);
          groups.set(key, g);
        }
        for (const g of groups.values()) {
          const { rows: [v] } = await tx.query(
            `SELECT 1 FROM tenant_data.pricing_strategy WHERE tenant_id = $1 AND pricing_strategy_id = $2 AND version = $3`, [tenantId, g.strategyId, g.version]);
          if (!v) throw new RollbackWith<StrategiesImportResult>({ status: 'INVALID', cause: 'STRATEGY_NOT_FOUND' });
          const { rowCount } = await tx.query(
            `UPDATE tenant_data.write_scope SET pricing_strategy_id = $2, pricing_strategy_version = $3
              WHERE tenant_id = $1 AND write_scope_id = ANY ($4::uuid[]) AND field = 'PRICE'`, [tenantId, g.strategyId, g.version, g.ids]);
          if (rowCount !== new Set(g.ids).size) throw new RollbackWith<StrategiesImportResult>({ status: 'INVALID', cause: 'SCOPE_NOT_FOUND' });
        }
        const run = input.run && actor.bulkJobId ? await insertImportRun(tx, tenantId, input.run, actor.bulkJobId, actor) : undefined;
        return { status: 'ASSIGNED', offers: input.assignments.length, ...(run ? { run } : {}) } satisfies StrategiesImportResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      const refusal = PgPricingStore.strategyRefusal(error);
      if (refusal) return refusal as StrategiesImportResult;
      throw error;
    }
  }

  /**
   * Шаг 112 [Р-238]: цвет товаров из импорта «Product details» — одной транзакцией вместе со строкой журнала. Цвет каждого товара
   * сверяется с примеркой (CONFLICT); форму значения держит база (`product_color_form`, 0209), право — страж административной записи
   * (каталог)
   */
  async importProductDetails(tenantId: string, input: ProductDetailsImportInput, actor: AdminActor): Promise<ProductDetailsImportResult> {
    try {
      return await inTenant(this.admin('importProductDetails'), tenantId, async (tx) => {
        const ids = [...new Set([...input.expected.map((e) => e.productId), ...input.rows.map((r) => r.productId)])];
        const { rows } = await tx.query(`SELECT product_id, color FROM tenant_data.product WHERE tenant_id = $1 AND product_id = ANY ($2::uuid[]) FOR UPDATE`, [tenantId, ids]);
        const now = new Map(rows.map((r) => [String(r.product_id), (r.color ?? null) as string | null]));
        const missing = ids.find((id) => !now.has(id));
        if (missing) throw new RollbackWith<ProductDetailsImportResult>({ status: 'INVALID', cause: 'PRODUCT_NOT_FOUND', productId: missing });
        const changed = input.expected.find((e) => now.get(e.productId) !== e.color);
        if (changed) throw new RollbackWith<ProductDetailsImportResult>({ status: 'CONFLICT', productId: changed.productId });
        await tx.query(
          `UPDATE tenant_data.product p SET color = r.color, updated_at = now()
             FROM unnest($2::uuid[], $3::text[]) AS r(product_id, color)
            WHERE p.tenant_id = $1 AND p.product_id = r.product_id`, [tenantId, input.rows.map((r) => r.productId), input.rows.map((r) => r.color)]);
        const run = input.run && actor.bulkJobId ? await insertImportRun(tx, tenantId, input.run, actor.bulkJobId, actor) : undefined;
        return { status: 'APPLIED', products: input.rows.length, ...(run ? { run } : {}) } satisfies ProductDetailsImportResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e.code === '42501') return { status: 'FORBIDDEN' };
      if (e.code === '23514' && e.constraint === 'product_color_form') return { status: 'INVALID', cause: 'COLOR_INVALID' };
      throw error;
    }
  }

  /** Шаг 99 [Р-224]: строка журнала вне применения — примерка или отказ; пишет задание, которое сейчас идёт */
  async recordImportRun(tenantId: string, run: ImportRunInput, actor: AdminActor & { bulkJobId: string }): Promise<ImportRunRow> {
    return inTenant(this.admin('recordImportRun'), tenantId, (tx) => insertImportRun(tx, tenantId, run, actor.bulkJobId, actor),
      actor.userId, { mfa: actor.mfa, bulkJobId: actor.bulkJobId });
  }

  async importRunOfJob(tenantId: string, bulkJobId: string): Promise<ImportRunRow | null> {
    if (!UUID_FORM.test(bulkJobId)) return null;
    return inTenant(this.admin('importRunOfJob'), tenantId, async (tx) => {
      const { rows: [r] } = await tx.query(`SELECT ${IMPORT_RUN_COLUMNS} FROM tenant_data.import_run WHERE tenant_id = $1 AND bulk_job_id = $2`, [tenantId, bulkJobId]);
      return r ? importRunRow(r) : null;
    });
  }

  /** Шаг 104 [Р-229]: журнал импортов вида за период — страница и итог; индекс `import_run_kind_recent_idx` (0193) */
  async importRunsPage(tenantId: string, query: { kind: ImportKind; since?: Instant; until?: Instant; offset: number; limit: number }): Promise<{ items: ImportRunRow[]; total: number }> {
    return inTenant(this.admin('importRunsPage'), tenantId, async (tx) => {
      const where = `tenant_id = $1 AND kind = $2 AND ($3::timestamptz IS NULL OR recorded_at >= $3::timestamptz) AND ($4::timestamptz IS NULL OR recorded_at < $4::timestamptz)`;
      const args = [tenantId, query.kind, query.since ?? null, query.until ?? null];
      const { rows: [c] } = await tx.query(`SELECT count(*)::int AS n FROM tenant_data.import_run WHERE ${where}`, args);
      const { rows } = await tx.query(`SELECT ${IMPORT_RUN_COLUMNS} FROM tenant_data.import_run WHERE ${where} ORDER BY recorded_at DESC, import_run_id OFFSET $5 LIMIT $6`,
        [...args, Math.max(0, query.offset), Math.max(1, query.limit)]);
      return { items: rows.map(importRunRow), total: Number(c.n) };
    });
  }

  async importRuns(tenantId: string, query: { kind: ImportKind; limit: number }): Promise<ImportRunRow[]> {
    return inTenant(this.admin('importRuns'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT ${IMPORT_RUN_COLUMNS} FROM tenant_data.import_run WHERE tenant_id = $1 AND kind = $2 ORDER BY recorded_at DESC, import_run_id LIMIT $3`,
        [tenantId, query.kind, Math.max(1, Math.min(200, query.limit))]);
      return rows.map(importRunRow);
    });
  }

  /**
   * Р-134, Р-135 (шаг 28): массовый импорт себестоимости. Предпросмотр только читает: он проверяет, что офферы на месте и валюта их,
   * и ничего не пишет. Применение — одна транзакция: пакет `cost_import` и все его строки; база отказывает, если строк пришло не
   * столько, сколько пакет объявил (частичного применения нет), и если у сессии нет второго фактора.
   */
  async importCosts(tenantId: string, batch: CostImportBatch, actor: AdminActor, mode: 'PREVIEW' | 'APPLY'): Promise<CostImportResult> {
    if (batch.rows.length === 0) return { status: 'INVALID', cause: 'NO_ROWS' };
    const ids = batch.rows.map((r) => r.writeScopeId);
    const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
    if (duplicate) return { status: 'INVALID', cause: 'DUPLICATE_SCOPE', writeScopeId: duplicate };
    for (const r of batch.rows) {
      const amounts = [r.unitCostMinor ?? 0, r.fixedFeeMinor ?? 0];
      if (amounts.some((v) => !Number.isSafeInteger(v) || v < 0)) return { status: 'INVALID', cause: 'AMOUNT_INVALID', writeScopeId: r.writeScopeId };
      // Шаг 99: строка без себестоимости несёт комиссию — иначе ей нечего применять
      if (r.unitCostMinor === undefined && r.fixedFeeMinor === undefined && r.feeRateBp === undefined) return { status: 'INVALID', cause: 'AMOUNT_INVALID', writeScopeId: r.writeScopeId };
      if (r.feeRateBp !== undefined && (!Number.isSafeInteger(r.feeRateBp) || r.feeRateBp < 0 || r.feeRateBp >= 10_000)) {
        return { status: 'INVALID', cause: 'AMOUNT_INVALID', writeScopeId: r.writeScopeId };
      }
    }
    if (mode === 'APPLY' && !actor.mfa && !actor.bulkJobId) return { status: 'MFA_REQUIRED' };
    try {
      return await inTenant(this.admin('importCosts'), tenantId, async (tx) => {
        // Область себестоимости — та же, что у пола маржи (0051): товар оффера, его аккаунт и витрина из привязки
        const { rows: scopes } = await tx.query(
          `SELECT s.write_scope_id, s.product_id, s.channel_account_id, s.currency,
                  (SELECT om.marketplace FROM tenant_data.offer_mapping om
                    WHERE om.tenant_id = s.tenant_id AND om.price_write_scope_id = s.write_scope_id
                    ORDER BY om.created_at LIMIT 1) AS marketplace
             FROM tenant_data.write_scope s
            WHERE s.tenant_id = $1 AND s.write_scope_id = ANY ($2::uuid[]) AND s.field = 'PRICE'
            ORDER BY s.write_scope_id FOR NO KEY UPDATE`, [tenantId, ids]);
        for (const r of batch.rows) {
          const scope = scopes.find((x) => x.write_scope_id === r.writeScopeId);
          if (!scope) throw new RollbackWith<CostImportResult>({ status: 'INVALID', cause: 'SCOPE_NOT_FOUND', writeScopeId: r.writeScopeId });
          if (scope.currency !== r.currency) throw new RollbackWith<CostImportResult>({ status: 'INVALID', cause: 'CURRENCY_MISMATCH', writeScopeId: r.writeScopeId });
        }
        const offers = new Set(batch.rows.map((r) => r.writeScopeId)).size;
        if (mode === 'PREVIEW') throw new RollbackWith<CostImportResult>({ status: 'PREVIEWED', rows: batch.rows.length, offers });
        /**
         * Шаг 99 [Р-224]: применяется ровно примерка. Предложения уже заблокированы выше, и их себестоимость и комиссия продавца сверяются
         * с тем, что видела примерка, — на те же часы мира (`asOf`), по которым она считалась. Изменилось — не применяется ничего
         */
        const withExpected = batch.rows.filter((r) => r.expected !== undefined);
        if (withExpected.length > 0) {
          // Часы мира примерки; без них — часы базы (`now()` в запросе), а не процесса
          /**
           * Одним запросом по уже заблокированным предложениям (товар, аккаунт, витрина прочитаны выше), а не подзапросом на строку: на
           * 10 000 строк коррелированный подзапрос стоил 20 с из 30 (живой прогон шага 99). Порядок выбора профиля — тот же, что у
           * контекста решения: сначала уровень аккаунта и витрины, затем самый поздний действующий
           */
          const target = new Map(scopes.map((x) => [String(x.write_scope_id), x]));
          const ids = withExpected.map((r) => r.writeScopeId);
          await tx.query('SET LOCAL enable_nestloop = off');
          const { rows: profiles } = await tx.query(
            `SELECT DISTINCT ON (i.ws) i.ws AS write_scope_id, cp.cost_profile_id
               FROM unnest($2::uuid[], $3::uuid[], $4::uuid[], $5::text[]) AS i(ws, product_id, account, marketplace)
               LEFT JOIN tenant_data.cost_profile cp ON cp.tenant_id = $1 AND cp.product_id = i.product_id
                     AND (cp.channel_account_id IS NULL OR (cp.channel_account_id = i.account AND cp.marketplace = i.marketplace))
                     AND cp.valid_from <= coalesce($6::timestamptz, now())
              ORDER BY i.ws, (cp.channel_account_id IS NOT NULL) DESC, cp.valid_from DESC, cp.version DESC`,
            [tenantId, ids, ids.map((id) => target.get(id)!.product_id), ids.map((id) => target.get(id)!.channel_account_id),
              ids.map((id) => target.get(id)!.marketplace ?? null), batch.asOf ?? null]);
          const { rows: fees } = await tx.query(
            `SELECT write_scope_id, fee_model FROM channel_data.fee_estimate
              WHERE tenant_id = $1 AND write_scope_id = ANY ($2::uuid[]) AND source = 'SELLER_DECLARED' AND valid_until > coalesce($3::timestamptz, now())`,
            [tenantId, ids, batch.asOf ?? null]);
          await tx.query('SET LOCAL enable_nestloop = on');
          const profileOf = new Map(profiles.map((c) => [String(c.write_scope_id), c.cost_profile_id === null ? null : String(c.cost_profile_id)]));
          const feeOf = new Map(fees.map((f) => [String(f.write_scope_id), f.fee_model as { feeRateBp?: number; fixedFeeMinor?: number }]));
          for (const r of withExpected) {
            const fee = feeOf.get(r.writeScopeId);
            const sellerFee = fee ? { feeRateBp: typeof fee.feeRateBp === 'number' ? fee.feeRateBp : null, fixedFeeMinor: typeof fee.fixedFeeMinor === 'number' ? fee.fixedFeeMinor : null } : null;
            const want = r.expected!;
            if ((profileOf.get(r.writeScopeId) ?? null) !== want.costProfileId
              || JSON.stringify(sellerFee) !== JSON.stringify(want.sellerFee === null ? null : { feeRateBp: want.sellerFee.feeRateBp, fixedFeeMinor: want.sellerFee.fixedFeeMinor })) {
              throw new RollbackWith<CostImportResult>({ status: 'CONFLICT', writeScopeId: r.writeScopeId });
            }
          }
        }
        // Шаг 99: строки только с комиссией себестоимости не пишут; пакет импорта — только у строк себестоимости (он объявляет их число)
        const costRows = batch.rows.filter((r) => r.unitCostMinor !== undefined);
        let importId: string | null = null;
        if (costRows.length > 0) {
          const { rows: [created] } = await tx.query(
            `INSERT INTO tenant_data.cost_import (tenant_id, created_by_membership_id, source_name, source_format, row_count, fingerprint, skipped_rows)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING cost_import_id`,
            [tenantId, actor.membershipId, batch.sourceName, batch.sourceFormat, costRows.length, batch.fingerprint, batch.skippedRows]);
          importId = String(created.cost_import_id);
        }
        /**
         * Р-136 (шаг 29): применение — ПАКЕТНЫМИ запросами, а не строкой на строку. Живой прогон через консоль показал 11,7 секунды
         * на 10 000 строк: столько продавец смотрит на «применяется…», не зная, случилось ли что-нибудь. Поиск области оффера тоже
         * был квадратичным (`scopes.find` внутри цикла, ревью шага 28, замечание 21) — теперь это отображение.
         */
        const byScope = new Map(scopes.map((x) => [x.write_scope_id as string, x]));
        const target = costRows.map((r) => ({ r, scope: byScope.get(r.writeScopeId)! }));
        if (target.length > 0) await tx.query(
          `INSERT INTO tenant_data.cost_profile (tenant_id, product_id, channel_account_id, marketplace, version, valid_from, currency,
                                                 purchase_cost_minor, inbound_logistics_minor, packaging_minor, handling_minor,
                                                 outbound_shipping_minor, other_fixed_minor, source, created_by_membership_id, cost_import_id)
           SELECT $1, i.product_id, i.channel_account_id, i.marketplace,
                  coalesce(p.max_version, 0) + row_number() OVER (PARTITION BY i.product_id, i.channel_account_id, i.marketplace ORDER BY i.ord),
                  now(), i.currency, i.unit_cost,
                  coalesce(p.inbound, 0), coalesce(p.packaging, 0), coalesce(p.handling, 0), coalesce(p.outbound, 0), coalesce(p.other_fixed, 0),
                  'IMPORT', $2, $3
             FROM unnest($4::uuid[], $5::uuid[], $6::text[], $7::text[], $8::bigint[])
                  WITH ORDINALITY AS i(product_id, channel_account_id, marketplace, currency, unit_cost, ord)
             LEFT JOIN LATERAL (
               SELECT max(c.version) AS max_version,
                      (array_agg(c.inbound_logistics_minor ORDER BY c.version DESC))[1] AS inbound,
                      (array_agg(c.packaging_minor ORDER BY c.version DESC))[1] AS packaging,
                      (array_agg(c.handling_minor ORDER BY c.version DESC))[1] AS handling,
                      (array_agg(c.outbound_shipping_minor ORDER BY c.version DESC))[1] AS outbound,
                      (array_agg(c.other_fixed_minor ORDER BY c.version DESC))[1] AS other_fixed
                 FROM tenant_data.cost_profile c
                WHERE c.tenant_id = $1 AND c.product_id = i.product_id
                  AND c.channel_account_id IS NOT DISTINCT FROM i.channel_account_id
                  AND c.marketplace IS NOT DISTINCT FROM i.marketplace
             ) p ON true`,
          [tenantId, actor.membershipId, importId,
            target.map((t) => t.scope.product_id), target.map((t) => t.scope.channel_account_id), target.map((t) => t.scope.marketplace),
            target.map((t) => t.r.currency), target.map((t) => t.r.unitCostMinor!)]);
        /**
         * Комиссия канала — оценка оффера [Р-32]: в файле её может не быть, и тогда прежняя оценка остаётся. Ревью шага 28,
         * находка 5: колонки в файле может быть ОДНА, и вторую составляющую тогда нельзя обнулять — она сливается с прежней.
         * Если ни одной составляющей нет ни в файле, ни в базе, пол маржи остаётся неcчитаемым (`FEE_ESTIMATE_MISSING`,
         * 0051) — это прежнее fail-closed поведение, а не заниженный пол. Версия называет пакет импорта: число набрано
         * продавцом в таблице, а не взято из тарифа в репозитории (OQ-197).
         */
        const withFee = batch.rows.filter((r) => r.fixedFeeMinor !== undefined || r.feeRateBp !== undefined);
        if (withFee.length > 0) {
          await tx.query(
            `INSERT INTO channel_data.fee_estimate (tenant_id, write_scope_id, source, fee_model, computed_at, valid_until)
             SELECT $1, i.write_scope_id, 'SELLER_DECLARED',
                    jsonb_strip_nulls(jsonb_build_object('feeRateBp', i.fee_rate_bp, 'fixedFeeMinor', i.fixed_fee_minor)),
                    now(), now() + interval '90 days'
               FROM unnest($2::uuid[], $3::int[], $4::bigint[]) AS i(write_scope_id, fee_rate_bp, fixed_fee_minor)
             ON CONFLICT (tenant_id, write_scope_id, source) DO UPDATE
               SET fee_model = channel_data.fee_estimate.fee_model || EXCLUDED.fee_model,
                   computed_at = EXCLUDED.computed_at, valid_until = EXCLUDED.valid_until`,
            [tenantId, withFee.map((r) => r.writeScopeId),
              withFee.map((r) => r.feeRateBp ?? null), withFee.map((r) => r.fixedFeeMinor ?? null)]);
        }
        // Шаг 99 [Р-224]: строка журнала — в той же транзакции: «применено» в журнале значит, что данные в базе
        const run = batch.run && actor.bulkJobId ? await insertImportRun(tx, tenantId, batch.run, actor.bulkJobId, actor) : undefined;
        return { status: 'APPLIED', importId, rows: batch.rows.length, offers, ...(run ? { run } : {}) } satisfies CostImportResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      if (windowRefused(error)) return { status: 'MFA_REQUIRED', window: true };
      if (secondFactorRefused(error)) return { status: 'MFA_REQUIRED' };
      const code = (error as { code?: string }).code;
      if (code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Шаг 187 (письмо Мердана 28.11, §5): себестоимость и комиссии ОДНОГО предложения — вводом на его странице. Тот же путь, что у применения
   * импорта: новая версия себестоимости (прочие составляющие — из последней версии той же области), оценка комиссии продавца сливается с
   * прежней (SELLER_DECLARED, 90 суток); подъём пола — триггерами базы [Р-210, Р-211]. Источник версии — MANUAL, пакета импорта нет. Второго
   * фактора правке одного предложения не нужно [Р-144]; окно массовой правки базы (0103) держит и этот путь — его отказ переводится в причину
   */
  async setOfferCost(tenantId: string, input: OfferCostInput, actor: AdminActor): Promise<OfferCostResult> {
    const amounts = [input.unitCostMinor, input.fixedFeeMinor].filter((v): v is number => v !== undefined);
    if (amounts.length === 0 && input.feeRateBp === undefined) return { status: 'INVALID', cause: 'NOTHING_TO_SAVE' };
    if (amounts.some((v) => !Number.isSafeInteger(v) || v < 0)) return { status: 'INVALID', cause: 'AMOUNT_INVALID' };
    if (input.feeRateBp !== undefined && (!Number.isSafeInteger(input.feeRateBp) || input.feeRateBp < 0 || input.feeRateBp >= 10_000)) return { status: 'INVALID', cause: 'AMOUNT_INVALID' };
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.writeScopeId)) return { status: 'INVALID', cause: 'SCOPE_NOT_FOUND' };
    try {
      return await inTenant(this.admin('setOfferCost'), tenantId, async (tx) => {
        const { rows: [scope] } = await tx.query(
          `SELECT s.write_scope_id, s.product_id, s.channel_account_id, s.currency,
                  (SELECT om.marketplace FROM tenant_data.offer_mapping om
                    WHERE om.tenant_id = s.tenant_id AND om.price_write_scope_id = s.write_scope_id ORDER BY om.created_at LIMIT 1) AS marketplace
             FROM tenant_data.write_scope s
            WHERE s.tenant_id = $1 AND s.write_scope_id = $2 AND s.field = 'PRICE' FOR NO KEY UPDATE`, [tenantId, input.writeScopeId]);
        if (!scope) return { status: 'INVALID', cause: 'SCOPE_NOT_FOUND' } as const;
        if (scope.currency !== input.currency) return { status: 'INVALID', cause: 'CURRENCY_MISMATCH' } as const;
        if (input.unitCostMinor === undefined) {
          const { rows: [has] } = await tx.query(`SELECT tenant_data.write_scope_has_cost($1, $2) AS ok`, [tenantId, input.writeScopeId]);
          if (has?.ok !== true) return { status: 'INVALID', cause: 'COST_REQUIRED' } as const;
        } else {
          await tx.query(
            `INSERT INTO tenant_data.cost_profile (tenant_id, product_id, channel_account_id, marketplace, version, valid_from, currency,
                                                   purchase_cost_minor, inbound_logistics_minor, packaging_minor, handling_minor,
                                                   outbound_shipping_minor, other_fixed_minor, source, created_by_membership_id)
             SELECT $1, $2, $3, $4, coalesce(p.max_version, 0) + 1, now(), $5, $6,
                    coalesce(p.inbound, 0), coalesce(p.packaging, 0), coalesce(p.handling, 0), coalesce(p.outbound, 0), coalesce(p.other_fixed, 0),
                    'MANUAL', $7
               FROM (SELECT max(c.version) AS max_version,
                            (array_agg(c.inbound_logistics_minor ORDER BY c.version DESC))[1] AS inbound,
                            (array_agg(c.packaging_minor ORDER BY c.version DESC))[1] AS packaging,
                            (array_agg(c.handling_minor ORDER BY c.version DESC))[1] AS handling,
                            (array_agg(c.outbound_shipping_minor ORDER BY c.version DESC))[1] AS outbound,
                            (array_agg(c.other_fixed_minor ORDER BY c.version DESC))[1] AS other_fixed
                       FROM tenant_data.cost_profile c
                      WHERE c.tenant_id = $1 AND c.product_id = $2
                        AND c.channel_account_id IS NOT DISTINCT FROM $3::uuid AND c.marketplace IS NOT DISTINCT FROM $4::text) p`,
            [tenantId, scope.product_id, scope.channel_account_id, scope.marketplace, input.currency, input.unitCostMinor, actor.membershipId]);
        }
        if (input.feeRateBp !== undefined || input.fixedFeeMinor !== undefined) {
          await tx.query(
            `INSERT INTO channel_data.fee_estimate (tenant_id, write_scope_id, source, fee_model, computed_at, valid_until)
             VALUES ($1, $2, 'SELLER_DECLARED', jsonb_strip_nulls(jsonb_build_object('feeRateBp', $3::int, 'fixedFeeMinor', $4::bigint)), now(), now() + interval '90 days')
             ON CONFLICT (tenant_id, write_scope_id, source) DO UPDATE
               SET fee_model = channel_data.fee_estimate.fee_model || EXCLUDED.fee_model,
                   computed_at = EXCLUDED.computed_at, valid_until = EXCLUDED.valid_until`,
            [tenantId, input.writeScopeId, input.feeRateBp ?? null, input.fixedFeeMinor ?? null]);
        }
        return { status: 'SAVED' } as const;
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      if (windowRefused(error)) return { status: 'MFA_REQUIRED', window: true };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Р-139 (шаг 30): массовая операция продавца — фоновое задание. Создаёт его человек и предъявляет второй фактор [Р-135];
   * применяет фоновый процесс, называя базе задание (`app.bulk_job_id`), — иначе стражи массового изменения его не пропустят.
   */
  async createBulkJob(tenantId: string, input: BulkJobInput, actor: AdminActor): Promise<BulkJobCreated> {
    try {
      return await inTenant(this.admin('createBulkJob'), tenantId, async (tx) => {
        const { rows: [row] } = await tx.query(
          `INSERT INTO tenant_data.bulk_job (tenant_id, kind, params, total_items, phase, created_by_membership_id)
           VALUES ($1, $2, $3::jsonb, $4, 'PREPARING', $5) RETURNING bulk_job_id, created_at`,
          [tenantId, input.kind, JSON.stringify(input.params), input.totalItems ?? null, actor.membershipId]);
        return { status: 'CREATED', jobId: String(row.bulk_job_id), createdAt: String(row.created_at) } satisfies BulkJobCreated;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      if (secondFactorRefused(error)) return { status: 'MFA_REQUIRED' };
      // P0003 — предел очереди тенанта (0111): это не ошибка, а состояние, и продавцу о нём говорят словами
      if ((error as { code?: string }).code === 'P0003') return { status: 'QUEUE_FULL' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Взять задание в работу: самое давнее ожидающее или прерванное, а также то, чья аренда истекла (процесс упал). Аренда — как у
   * периодических работ [Р-126]: перехват чужой живой аренды база отклоняет.
   */
  async claimBulkJob(tenantId: string, owner: string, leaseSeconds: number): Promise<BulkJobRow | null> {
    return inTenant(this.bulkWorker('claimBulkJob'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `WITH next AS (
           SELECT bulk_job_id FROM tenant_data.bulk_job
            WHERE tenant_id = $1 AND (status IN ('PENDING', 'INTERRUPTED') OR (status = 'RUNNING' AND lease_until <= now()))
            ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
         UPDATE tenant_data.bulk_job j
            SET status = 'RUNNING', lease_owner = $2, lease_until = now() + make_interval(secs => $3::int),
                started_at = coalesce(j.started_at, now()), attempts = j.attempts + 1, phase = 'PREPARING', done_items = 0
           FROM next WHERE j.tenant_id = $1 AND j.bulk_job_id = next.bulk_job_id
        RETURNING ${BULK_JOB_COLUMNS_OF_J}`, [tenantId, owner, leaseSeconds]);
      return rows.length === 0 ? null : toBulkJob(rows[0]!);
    }, undefined, { leaseOwner: owner });
  }

  /** Ход задания: пишется ОТДЕЛЬНОЙ транзакцией, поэтому переживает откат самой работы и виден продавцу во время применения */
  async updateBulkJobProgress(tenantId: string, jobId: string, owner: string, progress: BulkJobProgress): Promise<boolean> {
    return inTenant(this.bulkWorker('updateBulkJobProgress'), tenantId, async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE tenant_data.bulk_job
            SET phase = coalesce($4, phase), done_items = coalesce($5, done_items), total_items = coalesce($6, total_items),
                lease_until = now() + make_interval(secs => $7::int)
          WHERE tenant_id = $1 AND bulk_job_id = $2 AND lease_owner = $3 AND status = 'RUNNING'`,
        [tenantId, jobId, owner, progress.phase ?? null, progress.done ?? null, progress.total ?? null, progress.leaseSeconds ?? 60]);
      // Ноль строк — аренда уже не наша: задание взял другой процесс или оно завершено [находка 3 ревью шага 30]
      return (rowCount ?? 0) > 0;
    }, undefined, { leaseOwner: owner });
  }

  /** Итог задания: успех с результатом, отказ с причиной или возврат в очередь (процесс упал посреди применения) */
  async finishBulkJob(tenantId: string, jobId: string, owner: string, outcome: BulkJobOutcome): Promise<boolean> {
    return inTenant(this.bulkWorker('finishBulkJob'), tenantId, async (tx) => {
      if (outcome.status === 'INTERRUPTED') {
        const { rowCount } = await tx.query(
          `UPDATE tenant_data.bulk_job SET status = 'INTERRUPTED', lease_owner = NULL, lease_until = NULL, phase = NULL
            WHERE tenant_id = $1 AND bulk_job_id = $2 AND lease_owner = $3`, [tenantId, jobId, owner]);
        return (rowCount ?? 0) > 0;
      }
      const { rowCount } = await tx.query(
        `UPDATE tenant_data.bulk_job
            SET status = $4, result = $5::jsonb, error_code = $6, phase = 'DONE', finished_at = now(),
                lease_owner = NULL, lease_until = NULL
          WHERE tenant_id = $1 AND bulk_job_id = $2 AND lease_owner = $3`,
        [tenantId, jobId, owner, outcome.status, outcome.result === undefined ? null : JSON.stringify(outcome.result),
          outcome.status === 'FAILED' ? outcome.errorCode : null]);
      // Ноль строк — итог не записан: аренду отобрали, пока шла работа. Вызывающий обязан об этом узнать
      return (rowCount ?? 0) > 0;
    }, undefined, { leaseOwner: owner });
  }

  /** Задания тенанта: история для экрана — только свои [Р-16] */
  async listBulkJobs(tenantId: string, limit = 20): Promise<BulkJobRow[]> {
    return inTenant(this.admin('listBulkJobs'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT ${BULK_JOB_COLUMNS} FROM tenant_data.bulk_job WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`, [tenantId, limit]);
      return rows.map(toBulkJob);
    });
  }

  async bulkJob(tenantId: string, jobId: string): Promise<BulkJobRow | null> {
    return inTenant(this.admin('bulkJob'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT ${BULK_JOB_COLUMNS} FROM tenant_data.bulk_job WHERE tenant_id = $1 AND bulk_job_id = $2`, [tenantId, jobId]);
      return rows.length === 0 ? null : toBulkJob(rows[0]!);
    });
  }

  /** Файл, подготовленный заданием: доказательная история цен [OQ-202] */
  async saveBulkJobArtifact(tenantId: string, jobId: string, artifact: BulkJobArtifact, leaseOwner: string): Promise<void> {
    await inTenant(this.bulkWorker('saveBulkJobArtifact'), tenantId, async (tx) => {
      await tx.query(
        /**
         * Повтор задания перезаписывает свой файл (находка 7 ревью шага 30): процесс, убитый ПОСЛЕ записи файла и ДО записи
         * итога, оставлял строку, о которую следующая попытка разбивалась первичным ключом, — и продавец читал «23505».
         */
        `INSERT INTO tenant_data.bulk_job_artifact (tenant_id, bulk_job_id, file_name, content_type, content, sha256, rows_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, bulk_job_id) DO UPDATE
            SET file_name = excluded.file_name, content_type = excluded.content_type, content = excluded.content,
                sha256 = excluded.sha256, rows_count = excluded.rows_count, created_at = now()`,
        [tenantId, jobId, artifact.fileName, artifact.contentType, artifact.content, artifact.sha256, artifact.rows]);
    }, undefined, { leaseOwner });
  }

  // --- онбординг [Р-149], канал без доступов [Р-150] ---------------------------------------------------------------

  async onboardingProgress(tenantId: string): Promise<OnboardingProgressRow | null> {
    return inTenant(this.admin('onboardingProgress'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT scope_write_scope_ids, path, started_at, updated_at FROM tenant_data.onboarding_progress WHERE tenant_id = $1`, [tenantId]);
      const r = rows[0];
      return r === undefined ? null : {
        scopeWriteScopeIds: (r.scope_write_scope_ids as string[] | null) ?? null, path: (r.path as OnboardingProgressRow['path']) ?? null,
        startedAt: String(r.started_at), updatedAt: String(r.updated_at),
      };
    });
  }

  async saveOnboardingProgress(tenantId: string, input: OnboardingProgressInput, actor: AdminActor): Promise<'SAVED' | 'FORBIDDEN'> {
    try {
      await inTenant(this.admin('saveOnboardingProgress'), tenantId, async (tx) => {
        // Одна строка на тенанта; хранится сужение набора [Р-131] (список сужает, `null` снимает, `undefined` не трогает) и путь [Р-152]
        await tx.query(
          `INSERT INTO tenant_data.onboarding_progress (tenant_id, scope_write_scope_ids, path, updated_by_membership_id)
           VALUES ($1, $2, $4, $5)
           ON CONFLICT (tenant_id) DO UPDATE
             SET scope_write_scope_ids = CASE WHEN $3 THEN tenant_data.onboarding_progress.scope_write_scope_ids ELSE excluded.scope_write_scope_ids END,
                 path = coalesce(excluded.path, tenant_data.onboarding_progress.path),
                 updated_at = now(), updated_by_membership_id = excluded.updated_by_membership_id`,
          [tenantId, input.scopeWriteScopeIds ?? null, input.scopeWriteScopeIds === undefined, input.path ?? null, actor.membershipId]);
      }, actor.userId, { mfa: actor.mfa });
      return 'SAVED';
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return 'FORBIDDEN';
      throw error;
    }
  }

  /**
   * Шаг 69 (K1, K4): язык и пояс показа тенанта. Язык — `tenant.locale` (Р-161), пояс — заданный тенантом или пояс первой его витрины,
   * иначе UTC (`tenant_data.display_time_zone`, 0173). Только показ: внутри системы времена в UTC
   */
  async tenantDisplay(tenantId: string): Promise<{ locale: 'de' | 'en' | 'es' | 'fr'; timeZone: string; timeZoneSet: boolean }> {
    return inTenant(this.admin('tenantDisplay'), tenantId, async (tx) => {
      const { rows: [r] } = await tx.query(
        `SELECT t.locale, t.time_zone, tenant_data.display_time_zone(t.tenant_id) AS tz FROM tenant_data.tenant t WHERE t.tenant_id = $1`, [tenantId]);
      return { locale: (['en', 'es', 'fr'] as const).find((l) => l === r?.locale) ?? 'de', timeZone: String(r?.tz ?? 'UTC'), timeZoneSet: r?.time_zone !== null && r?.time_zone !== undefined };
    });
  }

  /**
   * Шаг 69 (K1, K4): язык и пояс показа меняет администратор тенанта — административной записью с автором и аудитом (страж 0066,
   * действие MANAGE_TENANT). `timeZone: null` — вернуть пояс по умолчанию (пояс витрины). Неизвестный пояс отклоняет база (0173)
   */
  async setTenantDisplay(tenantId: string, change: { locale?: 'de' | 'en' | 'es' | 'fr'; timeZone?: string | null }, actor: { userId: string; mfa: boolean }):
    Promise<{ status: 'SAVED' } | { status: 'TIME_ZONE_UNKNOWN' | 'LOCALE_UNKNOWN' | 'FORBIDDEN' }> {
    try {
      await inTenant(this.admin('setTenantDisplay'), tenantId, async (tx) => {
        if (change.locale !== undefined) await tx.query(`UPDATE tenant_data.tenant SET locale = $2 WHERE tenant_id = $1`, [tenantId, change.locale]);
        if (change.timeZone !== undefined) await tx.query(`UPDATE tenant_data.tenant SET time_zone = $2 WHERE tenant_id = $1`, [tenantId, change.timeZone]);
      }, actor.userId, { mfa: actor.mfa });
      return { status: 'SAVED' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/tenant_time_zone_known/.test(message)) return { status: 'TIME_ZONE_UNKNOWN' };
      if (/tenant_locale_known/.test(message)) return { status: 'LOCALE_UNKNOWN' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  async tenantIsDemo(tenantId: string): Promise<boolean> {
    return inTenant(this.admin('tenantIsDemo'), tenantId, async (tx) => {
      const { rows } = await tx.query(`SELECT demo FROM tenant_data.tenant WHERE tenant_id = $1`, [tenantId]);
      return rows[0]?.demo === true;
    });
  }

  async onboardingStatus(tenantId: string): Promise<OnboardingStepStatus[]> {
    return inTenant(this.admin('onboardingStatus'), tenantId, async (tx) => {
      const { rows } = await tx.query(`SELECT step, done_count, total_count, done, awaiting FROM tenant_data.onboarding_status($1)`, [tenantId]);
      return rows.map((r) => ({
        step: r.step as OnboardingStepStatus['step'], doneCount: Number(r.done_count), totalCount: Number(r.total_count),
        done: r.done === true, awaiting: r.awaiting === true,
      }));
    });
  }

  async scopesWithCost(tenantId: string): Promise<string[]> {
    return inTenant(this.admin('scopesWithCost'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT s.write_scope_id FROM tenant_data.write_scope s
          WHERE s.tenant_id = $1 AND s.field = 'PRICE' AND s.status <> 'RETIRED' AND tenant_data.write_scope_cost_ready($1, s.write_scope_id, now())
          ORDER BY s.write_scope_id`, [tenantId]);
      return rows.map((r) => r.write_scope_id as string);
    });
  }

  async channelAccounts(tenantId: string): Promise<ChannelAccountRow[]> {
    return inTenant(this.admin('channelAccounts'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT channel_account_id, channel, display_name, external_account_id, marketplaces, auth_status, access_blockers, write_mode
           FROM tenant_data.channel_account WHERE tenant_id = $1 AND disconnected_at IS NULL ORDER BY connected_at, channel_account_id`, [tenantId]);
      return rows.map((r) => ({
        channelAccountId: r.channel_account_id as string, channel: r.channel as string, displayName: (r.display_name as string | null) ?? null,
        externalAccountId: (r.external_account_id as string | null) ?? null,
        marketplaces: r.marketplaces as string[], authStatus: r.auth_status as ChannelAccountRow['authStatus'],
        accessBlockers: (r.access_blockers as ChannelAccountRow['accessBlockers']) ?? [],
        writeMode: r.write_mode === 'LIVE' ? 'LIVE' : 'SHADOW',
      }));
    });
  }

  async bulkJobArtifact(tenantId: string, jobId: string): Promise<BulkJobArtifact | null> {
    return inTenant(this.admin('bulkJobArtifact'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT file_name, content_type, content, sha256, rows_count FROM tenant_data.bulk_job_artifact
          WHERE tenant_id = $1 AND bulk_job_id = $2`, [tenantId, jobId]);
      const r = rows[0];
      return r === undefined ? null
        : { fileName: r.file_name, contentType: r.content_type, content: r.content, sha256: r.sha256, rows: Number(r.rows_count) };
    });
  }

  /** Готовые файлы списка заданий — только имена и размеры: содержимое в списке не нужно и весит десятки мегабайт */
  async bulkJobArtifactSummaries(tenantId: string, jobIds: readonly string[]): Promise<Map<string, { fileName: string; rows: number; sha256: string }>> {
    if (jobIds.length === 0) return new Map();
    return inTenant(this.admin('bulkJobArtifactSummaries'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT bulk_job_id, file_name, rows_count, sha256 FROM tenant_data.bulk_job_artifact
          WHERE tenant_id = $1 AND bulk_job_id = ANY ($2::uuid[])`, [tenantId, jobIds]);
      return new Map(rows.map((r) => [String(r.bulk_job_id), { fileName: r.file_name as string, rows: Number(r.rows_count), sha256: r.sha256 as string }]));
    });
  }

  /** OQ-207: отмена ожидающего задания — действие человека, поэтому административной ролью и от его имени [Р-97] */
  async cancelBulkJob(tenantId: string, jobId: string, actor: AdminActor): Promise<'CANCELLED' | 'NOT_WAITING' | 'FORBIDDEN'> {
    try {
      return await inTenant(this.admin('cancelBulkJob'), tenantId, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE tenant_data.bulk_job SET status = 'CANCELLED', finished_at = now()
            WHERE tenant_id = $1 AND bulk_job_id = $2 AND status = 'PENDING'`, [tenantId, jobId]);
        // Ноль строк — задание уже взято в работу или завершено: отменять нечего, и это не ошибка, а состояние
        return (rowCount ?? 0) > 0 ? 'CANCELLED' : 'NOT_WAITING';
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return 'FORBIDDEN';
      throw error;
    }
  }

  /** Р-120: наблюдения собственного ценообразования канала — путь обнаружения офферов, одна вставка */
  async recordOfferChannelPricing(tenantId: string, channelAccountId: string, observations: readonly OfferChannelPricingObservation[]): Promise<number> {
    if (observations.length === 0) return 0;
    return this.tx(tenantId, async (tx) => {
      const { rowCount } = await tx.query(
        `INSERT INTO channel_data.offer_channel_pricing (tenant_id, channel_account_id, channel, marketplace, external_sku, automated_pricing, channel_bounds,
                                                         channel_min_minor, channel_max_minor, bounds_currency, source, observed_at)
         SELECT $1, a.channel_account_id, a.channel, o.marketplace, o.external_sku, o.automated_pricing, o.channel_bounds,
                o.channel_min_minor, o.channel_max_minor, o.bounds_currency, o.source, o.observed_at
           FROM tenant_data.channel_account a
           CROSS JOIN jsonb_to_recordset($3::jsonb) AS o(marketplace text, external_sku text, automated_pricing boolean, channel_bounds boolean,
                                                         channel_min_minor bigint, channel_max_minor bigint, bounds_currency text, source text, observed_at timestamptz)
          WHERE a.tenant_id = $1 AND a.channel_account_id = $2`,
        [tenantId, channelAccountId, JSON.stringify(observations.map((o) => {
          // Шаг 107 [Р-233]: значения рамок — только у рамок и только названные; иначе «не прочитаны» (база держит ту же форму)
          const v = o.channelBounds && o.boundValues && (o.boundValues.minMinor !== null || o.boundValues.maxMinor !== null) ? o.boundValues : null;
          return {
            marketplace: o.marketplace, external_sku: o.externalSku, automated_pricing: o.automatedPricing, channel_bounds: o.channelBounds,
            channel_min_minor: v?.minMinor ?? null, channel_max_minor: v?.maxMinor ?? null, bounds_currency: v?.currency ?? null, source: o.source, observed_at: o.observedAt,
          };
        }))]);
      return rowCount ?? 0;
    });
  }

  /** Шаг 44 [Р-179]: каталог из обнаружения — функцией базы узкой роли (0134); тенант функция сверяет с сессией [Р-31] */
  async recordDiscoveredOffers(tenantId: string, channelAccountId: string, offers: readonly DiscoveredCatalogOffer[]): Promise<number> {
    if (offers.length === 0) return 0;
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT tenant_data.record_discovered_offers($1, $2, $3::jsonb) AS created', [tenantId, channelAccountId, JSON.stringify(offers.map((o) => ({
        marketplace: o.marketplace, external_sku: o.externalSku, external_unit_id: o.externalUnitId, external_offer_id: o.externalOfferId,
        channel_product_ref: o.channelProductRef, gtin: o.gtin, condition: o.condition, fulfillment: o.fulfillment,
        external_listing_id: o.externalListingId ?? null, listing_format: o.listingFormat ?? null, writable: o.writable ?? null,
        title: o.title ?? null,
      })))]);
      return Number(r!.created);
    });
  }

  /** Шаг 60 [Р-202]: наблюдения обхода — функцией роли каталога (0158): внешние правки цены и количества */
  async recordChannelObservations(tenantId: string, channelAccountId: string, items: ReadonlyArray<ChannelObservation>): Promise<number> {
    if (items.length === 0) return 0;
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT channel_data.record_channel_observations($1, $2, $3::jsonb) AS recorded', [tenantId, channelAccountId, JSON.stringify(items.map((i) => ({
        marketplace: i.marketplace, external_sku: i.externalSku, external_offer_id: i.externalOfferId, external_unit_id: i.externalUnitId,
        price_minor: i.priceMinor, currency: i.currency, quantity: i.quantity, observed_at: i.observedAt,
      })))]);
      return Number(r!.recorded);
    });
  }

  /** Шаг 52 (0144): количество, которым управляет канал, — функция роли каталога; предложения FBM она пропускает */
  async recordChannelQuantities(tenantId: string, channelAccountId: string, items: ReadonlyArray<{ marketplace: string; externalSku: string; quantity: number; observedAt: Instant }>): Promise<number> {
    if (items.length === 0) return 0;
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT channel_data.record_channel_quantities($1, $2, $3::jsonb) AS recorded', [tenantId, channelAccountId, JSON.stringify(items.map((i) => ({
        marketplace: i.marketplace, external_sku: i.externalSku, quantity: i.quantity, observed_at: i.observedAt,
      })))]);
      return Number(r!.recorded);
    });
  }

  /** Шаг 23: состояние PRICING_HEALTH оффера (0083) — данные канала, 18 месяцев */
  /** Шаг 56 (0150): место чтения заказов аккаунта — начало окна и курсор; функцией узкой роли */
  /** Шаг 56–59: место чтения заказов аккаунта — начало окна, курсор, начало чтения цепочки и отказы на курсоре (0156) */
  async orderReadPosition(tenantId: string, channelAccountId: string): Promise<OrderReadPosition | null> {
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT since, cursor, read_from, cursor_failures FROM tenant_data.order_read_position($1, $2)', [tenantId, channelAccountId]);
      const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)) as Instant;
      return r ? { since: iso(r.since), cursor: r.cursor === null ? null : String(r.cursor), readFrom: r.read_from === null ? null : iso(r.read_from), cursorFailures: Number(r.cursor_failures ?? 0) } : null;
    });
  }

  async saveOrderReadPosition(tenantId: string, channelAccountId: string, position: OrderReadPosition | null, at: Instant): Promise<void> {
    await this.tx(tenantId, async (tx) => {
      await tx.query('SELECT tenant_data.save_order_read_position($1, $2, $3, $4, $5, $6, $7)',
        [tenantId, channelAccountId, position?.since ?? null, position?.cursor ?? null, position?.readFrom ?? null, position?.cursorFailures ?? 0, at]);
    });
  }

  /** Шаг 55 (0148): курсор круга обнаружения аккаунта — функцией узкой роли, прав на таблицу у пути решения нет */
  async discoveryCircleCursor(tenantId: string, channelAccountId: string): Promise<string | null> {
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT tenant_data.discovery_circle_cursor($1, $2) AS cursor', [tenantId, channelAccountId]);
      return (r?.cursor as string | null) ?? null;
    });
  }

  async discoveryCircleState(tenantId: string, channelAccountId: string): Promise<{ cursor: string | null; circleStartedAt: Instant | null; lastCircleCompletedAt: Instant | null; lastStop: string | null } | null> {
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT * FROM tenant_data.discovery_circle_state($1, $2)', [tenantId, channelAccountId]);
      const iso = (v: unknown) => (v ? ((v instanceof Date ? v.toISOString() : String(v)) as Instant) : null);
      return r ? { cursor: (r.cursor as string | null) ?? null, circleStartedAt: iso(r.circle_started_at), lastCircleCompletedAt: iso(r.last_circle_completed_at), lastStop: (r.last_stop as string | null) ?? null } : null;
    });
  }

  async saveDiscoveryCircle(tenantId: string, channelAccountId: string, entry: { startedFrom: string | null; cursor: string | null; stop: DiscoveryStop; startedAt: Instant; at: Instant; noProgress: boolean }): Promise<'SAVED' | 'RESET'> {
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT tenant_data.save_discovery_circle($1, $2, $3, $4, $5, $6, $7, $8) AS result',
        [tenantId, channelAccountId, entry.startedFrom, entry.cursor, entry.stop, entry.startedAt, entry.at, entry.noProgress]);
      return r?.result === 'RESET' ? 'RESET' : 'SAVED';
    });
  }

  /** Шаг 117 (0220): источник каталога витрины — функцией узкой роли обнаружения; форму строки держит база */
  async recordDiscoveryCatalog(tenantId: string, channelAccountId: string, note: DiscoveryCatalogNote & { observedAt: Instant }): Promise<void> {
    await this.tx(tenantId, (tx) => tx.query('SELECT tenant_data.record_discovery_catalog($1, $2, $3, $4, $5, $6, $7, $8)',
      [tenantId, channelAccountId, note.marketplace, note.source, note.listed, note.fallbackReason, note.mayBeIncomplete, note.observedAt]));
  }

  /** Шаг 122 (П7, 0227): SKU отчёта, которых поиск не вернул, — функцией узкой роли обнаружения; число и первые 20 — у источника витрины */
  async recordDiscoveryNotFound(tenantId: string, channelAccountId: string, entry: { marketplace: string; skus: readonly string[] }): Promise<void> {
    if (entry.skus.length === 0) return;
    await this.tx(tenantId, (tx) => tx.query('SELECT tenant_data.record_discovery_not_found($1, $2, $3, $4::text[])',
      [tenantId, channelAccountId, entry.marketplace, [...entry.skus]]));
  }

  /** Шаг 55 (0148, OQ-240): вызов из суточной квоты приложения — счётчик общий для всех процессов, поэтому в базе */
  async reserveAppCall(channel: string, quota: string, dayLimit: number, at: Instant): Promise<boolean> {
    const { rows: [r] } = await this.pool.query('SELECT platform.reserve_channel_app_call($1, $2, $3, $4) AS granted', [channel, quota, dayLimit, at]);
    return r?.granted === true;
  }

  /** OQ-171: запись журнала уведомлений в переданной транзакции; false — уведомление уже записано */
  private async insertNotification(tx: Tx, tenantId: string, entry: InboundNotificationEntry): Promise<boolean> {
    const { rowCount } = await tx.query(
      `INSERT INTO channel_data.inbound_notification (tenant_id, channel_account_id, channel, notification_id, notification_type, event_time, received_at)
       SELECT $1, a.channel_account_id, a.channel, $3, $4, $5, $6 FROM tenant_data.channel_account a WHERE a.tenant_id = $1 AND a.channel_account_id = $2
       ON CONFLICT (tenant_id, channel, notification_id) DO NOTHING`,
      [tenantId, entry.channelAccountId, entry.notificationId, entry.notificationType, entry.eventTime, entry.receivedAt]);
    return (rowCount ?? 0) > 0;
  }

  async recordPricingHealth(tenantId: string, channelAccountId: string, health: PricingHealthObservation, notification?: InboundNotificationEntry): Promise<'RECORDED' | 'DUPLICATE_NOTIFICATION'> {
    return this.tx(tenantId, async (tx) => {
      if (notification && !(await this.insertNotification(tx, tenantId, notification))) return 'DUPLICATE_NOTIFICATION' as const;
      await tx.query(
        `INSERT INTO channel_data.offer_pricing_health (tenant_id, channel_account_id, channel, marketplace, channel_product_ref, condition, issue_type, event_time,
                                                        competitive_price_threshold_minor, currency, notification_id)
         SELECT $1, a.channel_account_id, a.channel, $3, $4, $5, $6, $7, $8, $9, $10 FROM tenant_data.channel_account a WHERE a.tenant_id = $1 AND a.channel_account_id = $2`,
        [tenantId, channelAccountId, health.marketplace, health.channelProductRef, health.condition, health.issueType, health.occurredAt,
          health.competitivePriceThreshold?.amountMinor ?? null, health.competitivePriceThreshold?.currency ?? null, health.sourceEventId]);
      return 'RECORDED' as const;
    });
  }

  /** Шаг 23: журнал обработанных уведомлений (0083) — уникальность по тенанту, каналу аккаунта и идентификатору уведомления */
  async wasNotificationProcessed(tenantId: string, channelAccountId: string, notificationId: string): Promise<boolean> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT 1 FROM channel_data.inbound_notification n JOIN tenant_data.channel_account a ON a.tenant_id = n.tenant_id AND a.channel = n.channel
          WHERE n.tenant_id = $1 AND a.channel_account_id = $2 AND n.notification_id = $3`, [tenantId, channelAccountId, notificationId]);
      return rows.length > 0;
    });
  }

  async markNotificationProcessed(tenantId: string, entry: InboundNotificationEntry): Promise<void> {
    await this.tx(tenantId, async (tx) => { await this.insertNotification(tx, tenantId, entry); });
  }

  /** Шаг 114: журнал сырья уведомлений (0213) — до пути решения; повтор доставки — REPEAT */
  async recordInboundNotification(tenantId: string, entry: RawInboundNotificationEntry): Promise<'NEW' | 'REPEAT'> {
    return this.tx(tenantId, (tx) => insertRawNotification(tx, tenantId, entry));
  }

  /** Шаг 114: статус листинга одним путём из трёх источников; у уведомления — журнал обработанных той же транзакцией (OQ-171) */
  async recordListingStatus(tenantId: string, channelAccountId: string, observations: readonly ListingStatusObservation[], notification?: InboundNotificationEntry): Promise<ListingStatusRecord> {
    return this.tx(tenantId, async (tx) => {
      if (notification && !(await this.insertNotification(tx, tenantId, notification))) return { recorded: 0, duplicateNotification: true, lostBuyable: [] };
      return { ...(await insertListingStatus(tx, tenantId, channelAccountId, observations)), duplicateNotification: false };
    });
  }

  /** Шаг 114: уведомления, дошедшие за сутки, — по журналу сырья (индекс `notification_journal_account_recent_idx`) */
  async notificationSources(tenantId: string, at: Instant): Promise<NotificationSourceFacts[]> {
    return this.tx(tenantId, async (tx) => {
      // Шаг 115 [Р-240]: и возраст данных опроса — по отметкам опроса аккаунта (`competitor_poll_state`, ключ — тенант и аккаунт)
      const { rows } = await tx.query(
        `SELECT a.channel_account_id,
                (SELECT max(j.received_at) FROM channel_data.notification_journal j WHERE j.tenant_id = a.tenant_id AND j.channel_account_id = a.channel_account_id) AS last_at,
                coalesce((SELECT jsonb_agg(jsonb_build_object('type', t.notification_type, 'count', t.n) ORDER BY t.notification_type)
                            FROM (SELECT j.notification_type, count(*) AS n FROM channel_data.notification_journal j
                                   WHERE j.tenant_id = a.tenant_id AND j.channel_account_id = a.channel_account_id AND j.received_at > $2::timestamptz - interval '24 hours'
                                   GROUP BY j.notification_type) t), '[]'::jsonb) AS recent,
                p.offers AS polled_offers, p.oldest_at AS polled_oldest_at
           FROM tenant_data.channel_account a
           LEFT JOIN LATERAL (SELECT count(*) AS offers, min(ps.last_polled_at) AS oldest_at FROM channel_data.competitor_poll_state ps
                               WHERE ps.tenant_id = a.tenant_id AND ps.channel_account_id = a.channel_account_id) p ON true
          WHERE a.tenant_id = $1
            AND (p.offers > 0 OR EXISTS (SELECT 1 FROM channel_data.notification_journal j WHERE j.tenant_id = a.tenant_id AND j.channel_account_id = a.channel_account_id))
          ORDER BY a.channel_account_id`, [tenantId, at]);
      return rows.map((r) => ({
        channelAccountId: r.channel_account_id, lastReceivedAt: r.last_at ? iso(r.last_at) : null,
        last24h: (r.recent as Array<{ type: string; count: number }>).map((x) => ({ notificationType: x.type, count: Number(x.count) })),
        polled: Number(r.polled_offers) > 0 ? { offers: Number(r.polled_offers), oldestAt: iso(r.polled_oldest_at) } : null,
      }));
    });
  }

  /** Шаг 115 [Р-121, Р-240]: индекс журнала — по аккаунту и времени; у аккаунта с уведомлениями ответ — первая же строка нужного вида */
  async notificationsFlowing(tenantId: string, channelAccountId: string, since: Instant): Promise<boolean> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT 1 FROM channel_data.notification_journal j
          WHERE j.tenant_id = $1 AND j.channel_account_id = $2 AND j.received_at > $3::timestamptz AND j.notification_type = 'ANY_OFFER_CHANGED' LIMIT 1`, [tenantId, channelAccountId, since]);
      return rows.length > 0;
    });
  }

  /** Находка 4 ревью шага 21: сохраняется то превью, что видел человек, — стратегии единиц с тех пор не менялись */
  private static async assertExpected(tx: Tx, tenantId: string, expected: StrategySaveInput['expected']): Promise<Row[]> {
    if (!expected) return [];
    const { rows: current } = await tx.query(
      `SELECT write_scope_id, pricing_strategy_id, pricing_strategy_version, pricing_mode FROM tenant_data.write_scope
        WHERE tenant_id = $1 AND write_scope_id = ANY ($2::uuid[]) AND field = 'PRICE' ORDER BY write_scope_id FOR NO KEY UPDATE`,
      [tenantId, expected.map((x) => x.writeScopeId)]);
    for (const x of expected) {
      const c = current.find((r) => r.write_scope_id === x.writeScopeId);
      if (!c) throw new RollbackWith({ status: 'INVALID', cause: 'SCOPE_NOT_FOUND' });
      if ((c.pricing_strategy_id ?? null) !== x.strategyId || (c.pricing_strategy_version === null ? null : Number(c.pricing_strategy_version)) !== x.version) {
        throw new RollbackWith({ status: 'CONFLICT', writeScopeId: x.writeScopeId });
      }
    }
    return current;
  }

  /** Отказы базы при назначении стратегии (0082, 0085) — в причины хранилища */
  private static strategyRefusal(error: unknown): StrategySaveResult | null {
    if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
    const message = String((error as Error).message ?? '');
    if (/is not available on channel/.test(message)) return { status: 'INVALID', cause: 'STRATEGY_UNAVAILABLE' };
    if (/cannot be assigned \(OQ-169\)/.test(message)) return { status: 'INVALID', cause: 'VERSION_NOT_ACTIVE' };
    const owned = /write_scope ([0-9a-f-]{36}) has channel-owned pricing/.exec(message);
    if (owned) return { status: 'INVALID', cause: 'CHANNEL_PRICING_ACTIVE', writeScopeId: owned[1]! };
    return null;
  }

  // --- Omnibus [Р-123] (шаг 24) --------------------------------------------------------
  private static omnibusRow(r: Row): OmnibusPriorPrice {
    const day = (v: unknown) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : v === null || v === undefined ? null : String(v));
    return {
      status: r.status, lowestMinor: r.lowest_minor === null ? null : Number(r.lowest_minor), windowFrom: day(r.window_from), windowTo: day(r.window_to),
      timeZone: r.day_tz ?? null, historySince: r.history_since ? iso(r.history_since) : null,
      historyDays: r.history_days === null || r.history_days === undefined ? 0 : Number(r.history_days), externalChanges: r.external_changes === null || r.external_changes === undefined ? 0 : Number(r.external_changes),
    };
  }

  async omnibusCheck(tenantId: string, writeScopeId: string, startsAt: Instant): Promise<OmnibusPriorPrice> {
    return inTenant(this.admin('omnibusCheck'), tenantId, async (tx) => {
      const { rows: [r] } = await tx.query('SELECT * FROM tenant_data.omnibus_lowest_prior_price($1, $2, $3)', [tenantId, writeScopeId, startsAt]);
      return PgPricingStore.omnibusRow(r);
    });
  }

  async announceDiscount(tenantId: string, input: DiscountAnnouncementInput, actor: AdminActor): Promise<DiscountAnnounceResult> {
    try {
      return await inTenant(this.admin('announceDiscount'), tenantId, async (tx) => {
        const { rows: [r] } = await tx.query(
          `INSERT INTO tenant_data.discount_announcement (tenant_id, write_scope_id, reference_price_minor, sale_price_minor, currency, starts_at, ends_at, created_by_membership_id, check_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OK')
           RETURNING discount_announcement_id, created_at, check_status, lowest_prior_minor, window_from, window_to, day_tz, covered_since, history_days, external_changes`,
          [tenantId, input.writeScopeId, input.referencePriceMinor, input.salePriceMinor, input.currency, input.startsAt, input.endsAt, actor.membershipId]);

        return {
          status: 'ANNOUNCED', announcement: {
            ...input, announcementId: r.discount_announcement_id, createdAt: iso(r.created_at), createdByMembershipId: actor.membershipId,
            check: PgPricingStore.omnibusRow({ status: r.check_status, lowest_minor: r.lowest_prior_minor, window_from: r.window_from, window_to: r.window_to, day_tz: r.day_tz, history_since: r.covered_since, history_days: r.history_days, external_changes: r.external_changes }),
          },
        } satisfies DiscountAnnounceResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      const message = String((error as Error).message ?? '');
      if (/is above the lowest price/.test(message)) return { status: 'VIOLATION', check: await this.omnibusCheck(tenantId, input.writeScopeId, input.startsAt) };
      if (/is not the currency of price write_scope/.test(message)) return { status: 'INVALID', cause: 'CURRENCY_MISMATCH' };
      if (/before the current storefront day/.test(message)) return { status: 'INVALID', cause: 'STARTS_BEFORE_TODAY' };
      if (/discount_announcement_prices/.test(message)) return { status: 'INVALID', cause: 'PRICES_INVALID' };
      if (/discount_announcement_period/.test(message)) return { status: 'INVALID', cause: 'PERIOD_INVALID' };
      if (/violates foreign key constraint/.test(message)) return { status: 'INVALID', cause: 'SCOPE_NOT_FOUND' };
      throw error;
    }
  }

  async discountAnnouncements(tenantId: string): Promise<DiscountAnnouncementRow[]> {
    return inTenant(this.admin('discountAnnouncements'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT discount_announcement_id, write_scope_id, reference_price_minor, sale_price_minor, currency, starts_at, ends_at, created_at, created_by_membership_id,
                check_status, lowest_prior_minor, window_from, window_to, day_tz, covered_since, history_days, external_changes
           FROM tenant_data.discount_announcement WHERE tenant_id = $1 ORDER BY starts_at DESC, created_at DESC`, [tenantId]);
      return rows.map((r): DiscountAnnouncementRow => ({
        announcementId: r.discount_announcement_id, writeScopeId: r.write_scope_id, referencePriceMinor: Number(r.reference_price_minor), salePriceMinor: Number(r.sale_price_minor),
        currency: r.currency, startsAt: iso(r.starts_at), endsAt: r.ends_at ? iso(r.ends_at) : null, createdAt: iso(r.created_at), createdByMembershipId: r.created_by_membership_id,
        check: PgPricingStore.omnibusRow({ status: r.check_status, lowest_minor: r.lowest_prior_minor, window_from: r.window_from, window_to: r.window_to, day_tz: r.day_tz, history_since: r.covered_since, history_days: r.history_days, external_changes: r.external_changes }),
      }));
    });
  }

  async priceEvidence(tenantId: string, range: { from: string; to: string; writeScopeIds?: string[] }): Promise<PriceEvidenceDay[]> {
    return inTenant(this.admin('priceEvidence'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `WITH scopes AS (
           SELECT s.write_scope_id, tenant_data.write_scope_time_zone(s.tenant_id, s.write_scope_id) AS tz, s.currency, s.price_basis
             FROM tenant_data.write_scope s
            WHERE s.tenant_id = $1 AND s.field = 'PRICE' AND ($4::uuid[] IS NULL OR s.write_scope_id = ANY ($4::uuid[]))),
         closed AS (
           SELECT d.write_scope_id, d.price_day AS day, d.day_tz AS tz, d.currency, d.price_basis, d.min_amount_minor AS min_minor, d.max_amount_minor AS max_minor,
                  d.first_amount_minor AS first_minor, d.last_amount_minor AS last_minor, d.change_count AS changes, 'CLOSED' AS source, d.corrected, d.correction_reason
             FROM tenant_data.price_daily_effective d JOIN scopes s ON s.write_scope_id = d.write_scope_id
            WHERE d.tenant_id = $1 AND d.price_type IN ('REGULAR', 'SALE') AND d.price_day BETWEEN $2::date AND $3::date),
         open AS (
           SELECT h.write_scope_id, (h.accepted_at AT TIME ZONE s.tz)::date AS day, s.tz, h.currency, h.price_basis,
                  min(h.amount_minor) AS min_minor, max(h.amount_minor) AS max_minor,
                  (array_agg(h.amount_minor ORDER BY h.accepted_at, h.price_history_id))[1] AS first_minor,
                  (array_agg(h.amount_minor ORDER BY h.accepted_at DESC, h.price_history_id DESC))[1] AS last_minor,
                  count(*)::int AS changes, 'OPEN' AS source, false AS corrected, NULL::text AS correction_reason
             FROM tenant_data.price_history h JOIN scopes s ON s.write_scope_id = h.write_scope_id AND s.tz IS NOT NULL
            WHERE h.tenant_id = $1 AND h.price_type IN ('REGULAR', 'SALE')
              AND NOT EXISTS (SELECT 1 FROM tenant_data.price_history c WHERE c.tenant_id = h.tenant_id AND c.corrects_price_history_id = h.price_history_id)
              AND (h.accepted_at AT TIME ZONE s.tz)::date BETWEEN $2::date AND $3::date
              AND NOT EXISTS (SELECT 1 FROM tenant_data.price_daily d WHERE d.tenant_id = h.tenant_id AND d.write_scope_id = h.write_scope_id
                                AND d.price_type = h.price_type AND d.price_day = (h.accepted_at AT TIME ZONE s.tz)::date)
            GROUP BY h.write_scope_id, (h.accepted_at AT TIME ZONE s.tz)::date, s.tz, h.currency, h.price_basis)
         SELECT * FROM closed UNION ALL SELECT * FROM open ORDER BY write_scope_id, day`,
        [tenantId, range.from, range.to, range.writeScopeIds ?? null]);
      const day = (v: unknown) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v));
      return rows.map((r): PriceEvidenceDay => ({
        writeScopeId: r.write_scope_id, day: day(r.day), timeZone: r.tz, currency: r.currency, basis: r.price_basis, minMinor: Number(r.min_minor), maxMinor: Number(r.max_minor),
        firstMinor: Number(r.first_minor), lastMinor: Number(r.last_minor), changes: Number(r.changes), source: r.source, corrected: r.corrected, correctionReason: r.correction_reason,
      }));
    });
  }

  async assignStrategyVersion(tenantId: string, input: StrategyAssignInput, actor: AdminActor): Promise<StrategySaveResult> {
    try {
      return await inTenant(this.admin('assignStrategyVersion'), tenantId, async (tx) => {
        await PgPricingStore.assertExpected(tx, tenantId, input.expected);
        const { rows: [v] } = await tx.query(
          `SELECT ps.version, ps.type, ps.params, u.undercut_minor, u.fulfillment_handicap_minor, u.anchor, u.compete_with FROM tenant_data.pricing_strategy ps
             LEFT JOIN channel_data.pricing_strategy_undercut u ON u.tenant_id = ps.tenant_id AND u.pricing_strategy_id = ps.pricing_strategy_id AND u.version = ps.version
            WHERE ps.tenant_id = $1 AND ps.pricing_strategy_id = $2 AND ps.version = $3`, [tenantId, input.strategyId, input.version]);
        if (!v) throw new RollbackWith<StrategySaveResult>({ status: 'INVALID', cause: 'STRATEGY_NOT_FOUND' });
        const { rowCount } = await tx.query(
          `UPDATE tenant_data.write_scope SET pricing_strategy_id = $2, pricing_strategy_version = $3
            WHERE tenant_id = $1 AND write_scope_id = ANY ($4::uuid[]) AND field = 'PRICE'`,
          [tenantId, input.strategyId, input.version, input.assignTo]);
        if (rowCount !== new Set(input.assignTo).size) throw new RollbackWith<StrategySaveResult>({ status: 'INVALID', cause: 'SCOPE_NOT_FOUND' });
        const { deadbandMinor, ...params } = v.params as Record<string, unknown>;
        return {
          status: 'SAVED', assigned: [...input.assignTo],
          strategy: {
            strategyId: input.strategyId, version: input.version, deadbandMinor: Number(deadbandMinor ?? 0),
            params: { ...params, type: v.type, ...(v.undercut_minor !== null ? { undercutMinor: Number(v.undercut_minor) } : {}),
              ...(v.fulfillment_handicap_minor !== null ? { fulfillmentHandicapMinor: Number(v.fulfillment_handicap_minor) } : {}),
              ...strategyChoice(v) } as unknown as StrategyDefinition['params'],
          },
        } satisfies StrategySaveResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      const refusal = PgPricingStore.strategyRefusal(error);
      if (refusal) return refusal;
      throw error;
    }
  }

  async unassignStrategy(tenantId: string, input: StrategyUnassignInput, actor: AdminActor): Promise<StrategyUnassignResult> {
    try {
      return await inTenant(this.admin('unassignStrategy'), tenantId, async (tx) => {
        await PgPricingStore.assertExpected(tx, tenantId, input.expected);
        const { rows } = await tx.query(
          `SELECT write_scope_id, pricing_mode FROM tenant_data.write_scope
            WHERE tenant_id = $1 AND write_scope_id = ANY ($2::uuid[]) AND field = 'PRICE' ORDER BY write_scope_id FOR NO KEY UPDATE`, [tenantId, input.writeScopeIds]);
        if (rows.length !== new Set(input.writeScopeIds).size) throw new RollbackWith<StrategyUnassignResult>({ status: 'INVALID', cause: 'SCOPE_NOT_FOUND' });
        const engine = rows.find((r) => r.pricing_mode === 'ENGINE');
        if (engine) throw new RollbackWith<StrategyUnassignResult>({ status: 'INVALID', cause: 'REPRICING_ENABLED', writeScopeId: engine.write_scope_id });
        await tx.query(
          `UPDATE tenant_data.write_scope SET pricing_strategy_id = NULL, pricing_strategy_version = NULL
            WHERE tenant_id = $1 AND write_scope_id = ANY ($2::uuid[]) AND field = 'PRICE'`, [tenantId, input.writeScopeIds]);
        return { status: 'UNASSIGNED', writeScopeIds: [...input.writeScopeIds] } satisfies StrategyUnassignResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  async saveStrategy(tenantId: string, input: StrategySaveInput, actor: AdminActor): Promise<StrategySaveResult> {
    if (input.name.trim().length === 0) return { status: 'INVALID', cause: 'NAME_REQUIRED' };
    try {
      return await inTenant(this.admin('saveStrategy'), tenantId, async (tx) => {
        await PgPricingStore.assertExpected(tx, tenantId, input.expected);
        let strategyId = input.strategyId;
        let version = 1;
        if (strategyId !== null) {
          const { rows: [r] } = await tx.query(
            `SELECT max(version) AS v FROM tenant_data.pricing_strategy WHERE tenant_id = $1 AND pricing_strategy_id = $2`, [tenantId, strategyId]);
          if (r?.v === null || r?.v === undefined) throw new RollbackWith<StrategySaveResult>({ status: 'INVALID', cause: 'STRATEGY_NOT_FOUND' });
          version = Number(r.v) + 1;
        } else {
          strategyId = randomUUID();
        }
        // Р-91: версия стратегии (вечная, архивируется с ядром) — без подреза; подрез — в таблице с 18-месячным сроком
        // Шаг 97: гандикап «Win the Buy Box» — там же, где подрез: вместе с ценой решения он раскрывал бы цену конкурента
        // Шаг 101 [Р-226]: ориентир и фильтр «Compete with» — тоже рядом с подрезом (решение владельца, 0195)
        const { undercutMinor, fulfillmentHandicapMinor, anchor, competeWith, ...stored } = input.params as Record<string, unknown>;
        await tx.query(
          `INSERT INTO tenant_data.pricing_strategy (tenant_id, pricing_strategy_id, version, name, type, params, triggers, status, created_by_membership_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', $8)`,
          [tenantId, strategyId, version, input.name.trim(), input.params.type, JSON.stringify({ ...stored, deadbandMinor: input.deadbandMinor }),
           ['COMPETITOR_CHANGE', 'COST_CHANGE', 'SCHEDULE'], actor.membershipId]);
        if (undercutMinor !== undefined) {
          await tx.query(`INSERT INTO channel_data.pricing_strategy_undercut (tenant_id, pricing_strategy_id, version, undercut_minor, fulfillment_handicap_minor, anchor, compete_with)
                          VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [tenantId, strategyId, version, undercutMinor, fulfillmentHandicapMinor ?? null, anchor ?? null, competeWith ?? null]);
        }
        if (input.assignTo.length > 0) {
          const { rowCount } = await tx.query(
            `UPDATE tenant_data.write_scope SET pricing_strategy_id = $2, pricing_strategy_version = $3
              WHERE tenant_id = $1 AND write_scope_id = ANY ($4::uuid[]) AND field = 'PRICE'`,
            [tenantId, strategyId, version, input.assignTo]);
          if (rowCount !== new Set(input.assignTo).size) throw new RollbackWith<StrategySaveResult>({ status: 'INVALID', cause: 'SCOPE_NOT_FOUND' });
        }
        return {
          status: 'SAVED', assigned: [...input.assignTo],
          strategy: { strategyId, version, params: { ...input.params }, deadbandMinor: input.deadbandMinor },
        } satisfies StrategySaveResult;
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      // Р-39, OQ-166, Р-120: назначение стратегии отклонила база (write_scope_strategy_guard, 0082)
      const refusal = PgPricingStore.strategyRefusal(error);
      if (refusal) return refusal;
      throw error;
    }
  }

  // --- остановки ------------------------------------------------------------------
  /** Системная остановка вне пути решения — для тестов БД (в работе её ставит проверка входов) */
  async haltChannel(tenantId: string, record: HaltRecord): Promise<void> {
    await this.tx(tenantId, (tx) => this.insertHalt(tx, tenantId, record, null));
  }

  // --- остановки человеком [Р-69, Р-70] ------------------------------------------
  /**
   * Последняя сводка конкурентов предложения (страница Competition, шаг 109). Шаг 217.4: PostgreSQL 16.16 (CVE-2026-116327) считает
   * нелекпруфную функцию над колонкой внешней строки утечкой. Прежняя форма сравнивала `x.condition = lower(m.condition)` ВНУТРИ LATERAL:
   * под FORCE RLS состояние выпадало из условий индекса журнала (товар аккаунта, состояние, время получения), и `ORDER BY … LIMIT 1`
   * сортировал все снимки товара. Теперь `lower()` — в материализованном CTE (подзапрос без ограждения планировщик развернул бы и вернул функцию внутрь), а LATERAL сравнивает готовую строку (равенство текста —
   * leakproof): одна строка с конца индекса. План держит тест «step 217.4» (leaky-params-plan.pg.test.ts).
   */
  static readonly COMPETITION_SUMMARY_SQL = `
    WITH m AS MATERIALIZED (
      SELECT m.tenant_id, m.channel_account_id, m.marketplace, m.channel_product_ref, lower(m.condition) AS condition
        FROM tenant_data.offer_mapping m
       WHERE m.tenant_id = $1 AND m.price_write_scope_id = $2 AND m.status <> 'ENDED')
    SELECT l.snapshot, l.source, l.observed_at
      FROM m JOIN LATERAL (
        SELECT x.snapshot, x.source, x.observed_at FROM channel_data.competitor_snapshot_log x
         WHERE x.tenant_id = m.tenant_id AND x.channel_account_id = m.channel_account_id AND x.marketplace = m.marketplace
           AND x.channel_product_ref = m.channel_product_ref AND x.condition = m.condition
           AND (x.sanity_verdict = 'RECONCILIATION' OR (x.source = 'AMAZON_COMPETITIVE_SUMMARY' AND x.sanity_verdict = 'ACCEPT'))
         ORDER BY x.received_at DESC LIMIT 1) l ON true
     LIMIT 1`;

  private static readonly STOP_COLUMNS = `price_stop_id, scope_type, channel_account_id, marketplace, stopped_at, stopped_by_membership_id, stop_note,
    released_at, released_by_membership_id, release_note`;

  private static stopRow(r: Row): ConsoleStopRow {
    return {
      stopId: r.price_stop_id, scope: r.scope_type, channelAccountId: r.channel_account_id ?? null, marketplace: r.marketplace ?? null,
      stoppedAt: r.stopped_at, stoppedByMembershipId: r.stopped_by_membership_id, note: r.stop_note,
      releasedAt: r.released_at ?? null, releasedByMembershipId: r.released_by_membership_id ?? null, releaseNote: r.release_note ?? null,
    };
  }

  /** Права проверяет триггер БД (aa_price_stop_role_guard): отказ по роли — FORBIDDEN */
  private static forbidden(error: unknown): boolean {
    return (error as { code?: string }).code === '42501';
  }

  async stopPricing(tenantId: string, record: StopRecord): Promise<StopResult> {
    const channelAccountId = record.scope === 'TENANT' ? null : record.channelAccountId;
    const marketplace = record.scope === 'STOREFRONT' ? record.marketplace : null;
    try {
      // Автор — пользователь сессии (app.user_id): триггер прав сверяет с ним членство (находка 4); сессия — административного сервиса (Р-90)
      return await inTenant(this.admin('stopPricing'), tenantId, async (tx) => {
        const { rows: [created] } = await tx.query(
          `INSERT INTO tenant_data.price_stop (tenant_id, scope_type, channel_account_id, marketplace, stopped_at, stopped_by_membership_id, stop_note)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (tenant_id, scope_type, (coalesce(channel_account_id, '00000000-0000-0000-0000-000000000000'::uuid)), (coalesce(marketplace, '*')))
             WHERE released_at IS NULL DO NOTHING
           RETURNING ${PgPricingStore.STOP_COLUMNS}`,
          [tenantId, record.scope, channelAccountId, marketplace, record.stoppedAt, record.stoppedByMembershipId, record.note.trim()],
        );
        if (created) return { status: 'STOPPED', stop: PgPricingStore.stopRow(created) } as StopResult;
        const { rows: [active] } = await tx.query(
          `SELECT ${PgPricingStore.STOP_COLUMNS} FROM tenant_data.price_stop
            WHERE tenant_id = $1 AND scope_type = $2 AND channel_account_id IS NOT DISTINCT FROM $3::uuid AND marketplace IS NOT DISTINCT FROM $4::text AND released_at IS NULL`,
          [tenantId, record.scope, channelAccountId, marketplace],
        );
        return { status: 'ALREADY_ACTIVE', stop: PgPricingStore.stopRow(active!) } as StopResult;
      }, record.stoppedByUserId);
    } catch (error) {
      if (PgPricingStore.forbidden(error)) return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  async releaseStop(tenantId: string, stopId: string, release: StopRelease): Promise<StopResult> {
    const adminPool = this.admin('releaseStop');
    try {
      return await inTenant(adminPool, tenantId, async (tx) => {
        const { rows: [released] } = await tx.query(
          `UPDATE tenant_data.price_stop SET released_at = $3, released_by_membership_id = $4, release_note = $5
            WHERE tenant_id = $1 AND price_stop_id = $2 AND released_at IS NULL
            RETURNING ${PgPricingStore.STOP_COLUMNS}`,
          [tenantId, stopId, release.at, release.membershipId, release.note.trim()],
        );
        return released ? { status: 'RELEASED', stop: PgPricingStore.stopRow(released) } as StopResult : { status: 'NOT_ACTIVE' } as StopResult;
      }, release.userId, { mfa: release.mfa });
    } catch (error) {
      // Р-88: отказ БД без второго фактора — отдельный итог, не «нет прав»
      if (/requires a second factor/.test((error as { message?: string }).message ?? '')) return { status: 'MFA_REQUIRED' };
      if (PgPricingStore.forbidden(error)) return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  // --- состояние для консоли [Р-67, Р-68] -------------------------------------------
  /**
   * Экраны консоли на рабочих данных: объяснение решения — из слепка (price_decision.explanation), а не из отчёта прогона.
   * Горячие окна: intent 3 дня, решение 30 дней (Р-28); дальше слепок доступен в ядре intent и архиве.
   */
  async readConsoleState(tenantId: string, now: Instant, options: ConsoleStateOptions = {}): Promise<ConsoleState> {
    return inTenant(this.admin('readConsoleState'), tenantId, async (tx) => {
      const q = async (sql: string, params: unknown[] = [tenantId]) => (await tx.query(sql, params)).rows;
      /**
       * Шаг 66 (OQ-248): каталог — только названных единиц (страница экрана). На 50 000 предложений каталог целиком — 41,5 МБ памяти
       * сервера и 6,4 с на КАЖДЫЙ запрос экрана, хотя экран показывает 50 строк. Справочники и состояния тенанта (остановки,
       * стратегии, курсы) малы и читаются целиком: экран без них не построить
       */
      // Шаг 67: номер не той формы (строка из запроса экрана) — не найден, а не отказ приведения типа
      const only = options.scopeIds ? options.scopeIds.filter((id) => UUID_FORM.test(id)) : null;
      /**
       * Каталог тенанта читается ЦЕЛИКОМ одним запросом, и верный план для него — хеш-соединения при любой статистике.
       * Сразу после загрузки каталога (новый тенант, демо, первый импорт) статистики у таблиц ещё нет, планировщик
       * оценивает каждую выборку в одну строку и соединяет предложения, единицы и товары вложенными циклами: на 200
       * предложениях это 8 млн проходов и 7,7 с, первая запись продавца на пути остатков отвечала до 11,6 с при пределе
       * экрана 10 с (найдено повторными прогонами шага 35, план — auto_explain). Коррелированные подзапросы по единице
       * это не затрагивает: они не соединения. Настройка возвращается сразу после запроса.
       */
      /**
       * Шаг 66 (ревью, находка 8): для страницы из полусотни единиц хеш-соединения прошли бы все предложения тенанта. Шаг 67: но и
       * свободный план страницы без статистики — квадрат (10–22 с на 50 единицах): каждая таблица каталога ограничена своим списком
       * (`listedScopes`), товары — списком товаров названных единиц, прочитанным точечно
       */
      const onlyProducts = only ? (await q(`SELECT DISTINCT product_id FROM tenant_data.write_scope WHERE tenant_id = $1 AND write_scope_id = ANY ($2::uuid[])`, [tenantId, only]))
        .map((r) => String(r.product_id)) : null;
      if (!only) await q(`SET LOCAL enable_nestloop = off`, []);
      // Шаг 68 (K10): SKU и название товара — подпись предложения на экране
      const [scopeJson] = await q(`WITH sc AS (SELECT ${SCOPE_COLUMNS}, p.sku AS product_sku, p.title AS product_title, p.color AS product_color ${SCOPE_FROM}${only ? listedScopes('$3', '$4') : ''})
        SELECT coalesce(json_agg(${SCOPE_JSON} ORDER BY sc.created_at, sc.write_scope_id), '[]') AS scopes FROM sc`, only ? [tenantId, now, only, onlyProducts] : [tenantId, now]);
      if (!only) await q(`SET LOCAL enable_nestloop = on`, []);
      const scopes = ((scopeJson?.scopes ?? []) as Row[]).map((j): ConsoleScopeRow => {
        const ctx = toScopeContext(j, now);
        const c = j.cost as Row | null;
        const fee = (c?.fee ?? null) as { feeRateBp?: number; fixedFeeMinor?: number } | null;
        const row = j.row as Row;
        return {
          ...ctx.scope, bounds: ctx.bounds, sku: row.product_sku ?? null, title: row.product_title ?? null,
          // Шаг 112 [Р-238]: цвет товара — слово продавца из импорта «Product details»
          color: row.product_color ?? null,
          // Себестоимость в валюте возникновения; без действующей оценки комиссии пол по марже не считается (как в решении)
          cost: c && fee && Number.isSafeInteger(fee.feeRateBp) && Number.isSafeInteger(fee.fixedFeeMinor)
            ? {
                currency: c.currency, costProfileId: c.costProfileId, unitCostMinor: Number(c.unitCost), fixedFeeMinor: fee.fixedFeeMinor!, feeRateBp: fee.feeRateBp!,
                tax: row.tax_regime === 'SALES_TAX_EXCLUDED' ? { regime: 'SALES_TAX_EXCLUDED' } : { regime: 'VAT_INCLUDED', vatRateBp: j.vatRateBp ?? null },
              }
            : null,
          minMarginBp: ctx.guardrails.minMarginBp, channelHalt: ctx.channelHalt, channelDistrust: ctx.channelDistrust, priceStop: ctx.priceStop,
          // Шаг 99 [Р-224]: себестоимость продавца — и без оценки комиссии; шаблон импорта и примерка сравнивают файл с ней
          declaredCost: c ? { costProfileId: String(c.costProfileId), currency: String(c.currency), unitCostMinor: Number(c.unitCost) } : null,
          // Шаг 99 [Р-225]: минимальная маржа уровня предложения и наибольшая из более широких — импорт маржи говорит, когда своя ничего не меняет
          ...marginLevelsOf(j.guardrails),
          lastApplied: j.lastApplied ? { amountMinor: Number((j.lastApplied as Row).amountMinor), acceptedAt: iso((j.lastApplied as Row).acceptedAt as string) } : null,
          // Шаг 102 [Р-227]: действующий режим распродажи и предел шага — пилюля, пол распродажи и «вернётся к полу за N шагов»
          clearance: ctx.clearance ?? null, maxStepChangeBp: ctx.guardrails.maxStepChangeBp,
          // Р-138: все действующие оценки комиссии с источниками — расхождение продавец должен видеть, а не угадывать
          feeEstimates: ((c?.feeEstimates ?? []) as Array<{ source: string; feeRateBp: number | null; fixedFeeMinor: number | null; scheduleVersion: string | null }>)
            .map((f) => ({ source: f.source, feeRateBp: f.feeRateBp ?? null, fixedFeeMinor: f.fixedFeeMinor ?? null, scheduleVersion: f.scheduleVersion ?? null })),
        };
      });
      // Шаг 103 [Р-228]: источник стратегии показанных единиц — отдельным запросом по журналу назначений, а не столбцом общего контекста
      // единицы (контекст читает и путь решения: колонка в нём стоила бы планирования каждой оценке, урок шага 97.1)
      const assignments = await assignmentRefs(tx, tenantId, scopes.map((sc) => sc.writeScopeId));
      for (const sc of scopes) sc.assignment = assignments.get(sc.writeScopeId) ?? null;
      // Шаг 118 (0222): последняя строка журнала автоцены показанных единиц — «Turned off by …» в статусе Offers
      const switches = await pricingSwitchRefs(tx, tenantId, scopes.map((sc) => sc.writeScopeId));
      for (const sc of scopes) sc.pricingSwitch = switches.get(sc.writeScopeId) ?? null;
      // Шаг 196.1: причина блока и «снимает ли её Resume» — функциями базы (0245), только у заблокированных показанных единиц
      const blocked = scopes.filter((sc) => sc.status === 'BLOCKED').map((sc) => sc.writeScopeId);
      const reasons = blocked.length === 0 ? new Map<string, Row>() : new Map((await q(
        `SELECT id AS write_scope_id, r.reason, coalesce(r.reason = ANY (security.self_resolvable_block_reasons()), false) AS resumable
           FROM unnest($2::uuid[]) AS id CROSS JOIN LATERAL (SELECT tenant_data.write_scope_block_reason($1, id) AS reason) r`, [tenantId, blocked]))
        .map((r) => [String(r.write_scope_id), r]));
      for (const sc of scopes) {
        const r = reasons.get(sc.writeScopeId);
        sc.blockReason = r ? (r.reason as string | null) ?? null : null;
        sc.resumable = r ? r.resumable === true : false;
      }
      // Р-154: только записи в полёте — одна на единицу; завершённые читаются лентой страницами
      const writes = (await q(`SELECT ${WRITE_HOT_COLUMNS} FROM tenant_data.channel_write w
                                 LEFT JOIN channel_data.price_decision d ON d.tenant_id = w.tenant_id AND d.price_decision_id = w.price_decision_id
                                WHERE w.tenant_id = $1 AND w.field = 'PRICE'${only ? ' AND w.write_scope_id = ANY($2::uuid[])' : ''} ORDER BY w.created_at, w.version`,
                              only ? [tenantId, only] : [tenantId])).map(writeRow);
      const halts = (await q(`SELECT pricing_halt_id, channel_account_id, marketplace, reason_code, details, halted_at, next_review_at, released_at, released_kind
                                FROM channel_data.pricing_halt WHERE tenant_id = $1 ORDER BY halted_at`))
        .map((r) => ({
          haltId: r.pricing_halt_id, channelAccountId: r.channel_account_id, marketplace: r.marketplace, reasonCode: r.reason_code, details: r.details,
          haltedAt: r.halted_at, nextReviewAt: r.next_review_at, releasedAt: r.released_at, releasedKind: r.released_kind,
        }));
      const haltReviews = (await q(`SELECT pricing_halt_id, kind, outcome, sample_size, failed_count, details, membership_id, note, reviewed_at
                                      FROM channel_data.pricing_halt_review WHERE tenant_id = $1 ORDER BY reviewed_at`))
        .map((r) => ({
          haltId: r.pricing_halt_id, kind: r.kind, outcome: r.outcome, sampleSize: r.sample_size, failedCount: r.failed_count, details: r.details,
          ...(r.membership_id ? { membershipId: r.membership_id } : {}), ...(r.note ? { note: r.note } : {}), at: r.reviewed_at,
        }));
      /**
       * Шаг 67 (п. 3): у мира со списком единиц — наблюдения только этих единиц. У мигрирующего продавца Amazon это строка на
       * предложение, и мир страницы из полусотни единиц читал все 50 000. Ключ — тот, по которому их сопоставляет экран
       * (`channelNotes`: аккаунт, витрина, номер единицы); список предложений с ценообразованием канала по всему каталогу экран
       * стратегий берёт фактами каталога
       */
      const onlyKeys = (cols: string, keys: string) => only
        ? ` AND (${cols}) IN (SELECT ${keys} ${SCOPE_FROM}${listedScopes('$2', '$3')})` : '';
      // Шаг 128 [Р-250]: с режимом аккаунта — в бою рамки без значений блокируют предложение (страж 0231), в тени — пометка
      const offerChannelPricing = (await q(`SELECT DISTINCT ON (channel_account_id, marketplace, external_sku)
                                                   channel_account_id, marketplace, external_sku, automated_pricing, channel_bounds,
                                                   channel_min_minor, channel_max_minor, bounds_currency, source, observed_at,
                                                   (SELECT a.write_mode = 'LIVE' FROM tenant_data.channel_account a
                                                     WHERE a.tenant_id = x.tenant_id AND a.channel_account_id = x.channel_account_id) AS account_live
                                              FROM channel_data.offer_channel_pricing x WHERE tenant_id = $1
                                                   ${onlyKeys('channel_account_id, marketplace, external_sku', `s.channel_account_id, m.marketplace, coalesce(m.external_unit_id, m.external_sku, '')`)}
                                             ORDER BY channel_account_id, marketplace, external_sku, observed_at DESC, recorded_at DESC`, only ? [tenantId, only, onlyProducts] : [tenantId]))
        .map((r): ConsoleOfferChannelPricingRow => ({
          channelAccountId: r.channel_account_id, marketplace: r.marketplace, externalSku: r.external_sku, automatedPricing: r.automated_pricing,
          channelBounds: r.channel_bounds, ...boundValuesOf(r), source: r.source, observedAt: iso(r.observed_at), accountLive: r.account_live === true,
        }));
      const pricingHealth = (await q(`SELECT DISTINCT ON (h.channel_account_id, h.marketplace, h.channel_product_ref, h.condition)
                                             h.channel_account_id, h.marketplace, h.channel_product_ref, h.condition, h.issue_type, h.event_time,
                                             h.competitive_price_threshold_minor, h.currency, m.price_basis
                                        FROM channel_data.offer_pricing_health h
                                        LEFT JOIN platform.marketplace m ON m.channel = h.channel AND m.marketplace = h.marketplace
                                       WHERE h.tenant_id = $1
                                             ${onlyKeys('h.channel_account_id, h.marketplace, h.channel_product_ref, lower(h.condition)', `s.channel_account_id, m.marketplace, coalesce(m.channel_product_ref, ''), lower(m.condition)`)}
                                       ORDER BY h.channel_account_id, h.marketplace, h.channel_product_ref, h.condition, h.event_time DESC, h.recorded_at DESC`, only ? [tenantId, only, onlyProducts] : [tenantId]))
        .map((r): ConsolePricingHealthRow => ({
          channelAccountId: r.channel_account_id, marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: r.condition, issueType: r.issue_type,
          occurredAt: iso(r.event_time),
          competitivePriceThreshold: r.competitive_price_threshold_minor !== null && r.currency && r.price_basis
            ? { amountMinor: Number(r.competitive_price_threshold_minor), currency: r.currency, basis: r.price_basis } : null,
        }));
      /**
       * Шаг 114: последний статус листинга предложения и принудительные действия последнего наблюдения проблем — пилюля «Not buyable on
       * Amazon». Ключ — как у ценообразования канала (номер единицы, иначе SKU); у мира страницы — только её единицы (шаг 67, п. 3)
       */
      const listingStatus = (await q(`SELECT DISTINCT ON (l.channel_account_id, l.marketplace, l.external_sku)
                                             l.channel_account_id, l.marketplace, l.external_sku, l.buyable, l.deleted, l.source, l.observed_at,
                                             (SELECT i.enforcement_actions FROM channel_data.listing_status i
                                               WHERE i.tenant_id = l.tenant_id AND i.channel_account_id = l.channel_account_id AND i.marketplace = l.marketplace
                                                 AND i.external_sku = l.external_sku AND i.severities IS NOT NULL
                                               ORDER BY i.observed_at DESC, i.recorded_at DESC LIMIT 1) AS enforcement_actions
                                        FROM channel_data.listing_status l
                                       WHERE l.tenant_id = $1 AND l.buyable IS NOT NULL
                                             ${onlyKeys('l.channel_account_id, l.marketplace, l.external_sku', `s.channel_account_id, m.marketplace, coalesce(m.external_unit_id, m.external_sku, '')`)}
                                       ORDER BY l.channel_account_id, l.marketplace, l.external_sku, l.observed_at DESC, l.recorded_at DESC`, only ? [tenantId, only, onlyProducts] : [tenantId]))
        .map((r): ConsoleListingStatusRow => ({
          channelAccountId: r.channel_account_id, marketplace: r.marketplace, externalSku: r.external_sku, buyable: r.buyable, deleted: r.deleted,
          source: r.source, observedAt: iso(r.observed_at), enforcementActions: r.enforcement_actions ?? null,
        }));
      const distrusts = (await q(`SELECT channel_distrust_id, channel_account_id, marketplace, reason_code, details, detected_at, released_at, released_by_membership_id, release_note
                                    FROM channel_data.channel_distrust WHERE tenant_id = $1 ORDER BY detected_at`))
        .map((r): ConsoleDistrustRow => ({
          distrustId: r.channel_distrust_id, channelAccountId: r.channel_account_id, marketplace: r.marketplace, reasonCode: r.reason_code, details: r.details,
          detectedAt: iso(r.detected_at), releasedAt: r.released_at ? iso(r.released_at) : null, releasedByMembershipId: r.released_by_membership_id, releaseNote: r.release_note,
        }));
      const stops = (await q(`SELECT ${PgPricingStore.STOP_COLUMNS} FROM tenant_data.price_stop WHERE tenant_id = $1 ORDER BY stopped_at`)).map(PgPricingStore.stopRow);
      const divergenceCases = (await q(`SELECT divergence_case_id, write_scope_id, expected_amount_minor, observed_amount_minor, cause, status
                                          FROM channel_data.divergence_case WHERE tenant_id = $1 AND field = 'PRICE'${only ? ' AND write_scope_id = ANY($2::uuid[])' : ''} ORDER BY opened_at`,
                                       only ? [tenantId, only] : [tenantId]))
        .map((r) => ({
          divergenceCaseId: r.divergence_case_id, writeScopeId: r.write_scope_id, expectedMinor: r.expected_amount_minor, observedMinor: r.observed_amount_minor,
          cause: r.cause, status: r.status,
        }));
      const fx = await q(`SELECT DISTINCT ON (x.quote_currency) to_char(x.rate_date, 'YYYY-MM-DD') AS rate_date, x.quote_currency, (x.rate * 1000000)::bigint AS rate_micros, x.available_from
                            FROM platform.fx_rate x WHERE x.source = 'ECB' AND x.available_from <= $1::timestamptz
                           ORDER BY x.quote_currency, x.rate_date DESC`, [now]);
      const members = (await q(`SELECT membership_id, user_id, role, status FROM tenant_data.membership WHERE tenant_id = $1 ORDER BY created_at`))
        .map((r) => ({ membershipId: r.membership_id, userId: r.user_id, role: r.role, status: r.status }));
      // Справочники слепка [Р-75]: версии стратегий тенанта и неизменяемые наборы правил и профили Gate
      /**
       * Шаг 68 (K11): подрез версии — из своей таблицы, пока он там есть (18 месяцев после замены версии [Р-91]). Без него строка
       * стратегии «почему эта цена» говорила «подрез не хранится (18 месяцев после замены версии)» о ДЕЙСТВУЮЩЕЙ версии
       */
      const strategies = (await q(`SELECT ps.pricing_strategy_id, ps.version, ps.params, u.undercut_minor, u.fulfillment_handicap_minor, u.anchor, u.compete_with FROM tenant_data.pricing_strategy ps
                                     LEFT JOIN channel_data.pricing_strategy_undercut u
                                       ON u.tenant_id = ps.tenant_id AND u.pricing_strategy_id = ps.pricing_strategy_id AND u.version = ps.version
                                    WHERE ps.tenant_id = $1 ORDER BY ps.pricing_strategy_id, ps.version`))
        .map((r): StrategyDefinition => {
          const { deadbandMinor, ...params } = r.params as Record<string, unknown>;
          return {
            strategyId: r.pricing_strategy_id, version: r.version, deadbandMinor: Number(deadbandMinor ?? 0),
            params: { ...params, ...(r.undercut_minor === null ? {} : { undercutMinor: Number(r.undercut_minor) }),
              ...(r.fulfillment_handicap_minor === null || r.fulfillment_handicap_minor === undefined ? {} : { fulfillmentHandicapMinor: Number(r.fulfillment_handicap_minor) }),
              ...strategyChoice(r) } as unknown as StrategyDefinition['params'],
          };
        });
      const strategyVersions = (await q(`SELECT pricing_strategy_id, version, name, status, created_at, created_by_membership_id
                                           FROM tenant_data.pricing_strategy WHERE tenant_id = $1 ORDER BY pricing_strategy_id, version`))
        .map((r): ConsoleStrategyVersionRow => ({
          strategyId: r.pricing_strategy_id, version: Number(r.version), name: r.name, status: r.status, createdAt: iso(r.created_at),
          createdByMembershipId: r.created_by_membership_id,
        }));
      const explanationRulesets = (await q(`SELECT ruleset_id, kind, definition FROM platform.explanation_ruleset ORDER BY ruleset_id`, []))
        .map((r) => ({ rulesetId: r.ruleset_id, kind: r.kind, definition: r.definition }) as DictionaryRuleset);
      const [tenantRow] = await q(`SELECT demo FROM tenant_data.tenant WHERE tenant_id = $1`);
      return {
        tenantId, demo: tenantRow?.demo === true, scopes, writes, halts, haltReviews, distrusts, offerChannelPricing, pricingHealth, listingStatus, stops, divergenceCases,
        fxRates: fx.map((f) => ({ source: 'ECB', rateDate: f.rate_date, base: 'EUR', quote: f.quote_currency, rateMicros: Number(f.rate_micros), availableFrom: f.available_from })),
        members, strategies, strategyVersions, explanationRulesets,
      };
    });
  }

  /**
   * Запросы по каталогу ЦЕЛИКОМ (страница каталога и её итоги, факты каталога) — хеш-соединения при любой статистике, как у каталога
   * состояния (шаг 35). Сразу после посева (демо, новый тенант, первый импорт) статистики у таблиц нет, планировщик ждёт по строке и
   * соединяет предложения, товары и единицы вложенными циклами: страница каталога демо из 200 предложений — 7 979 900 отброшенных
   * строк и 9,6 с, на CI экран товаров гостя шёл 19,2 с при пределе 10 (быстрый прогон шага 66). Действует до конца транзакции
   */
  private static async wholeCatalogPlan(tx: Tx): Promise<void> {
    await tx.query('SET LOCAL enable_nestloop = off');
  }

  /**
   * Шаг 66 (OQ-248): страница каталога и итоги по всему каталогу — одним обращением к базе. Состояние единицы — те же правила и те же
   * фрагменты, что у каталога состояния и у `enabledCell` экрана товаров: выключено (OFF, Smart Pricing), остановлено (остановка
   * человеком, недоверие каналу, единица не ACTIVE, системная остановка при стратегии из цен конкурентов), иначе включено.
   * Равенство с `enabledCell` на настоящем каталоге держит тест `console-catalog-page.pg.test.ts`
   */
  async consoleCatalogPage(tenantId: string, now: Instant, query: { offset: number; limit: number; offers?: OfferPageFilter }): Promise<ConsoleCatalogPage> {
    void now;
    return inTenant(this.admin('consoleCatalogPage'), tenantId, async (tx) => {
      await PgPricingStore.wholeCatalogPlan(tx);
      // Шаг 191 (E1): тот же счёт — по каталогу целиком (ids = null) и по прошедшим фильтр Offers (счётчики над отфильтрованной таблицей)
      const countsOf = async (ids: readonly string[] | null) => (await tx.query(
        `WITH sc AS (SELECT s.write_scope_id, s.channel_account_id, m.marketplace, s.pricing_mode, s.status, ps.params ->> 'type' AS strategy_type ${SCOPE_FROM}
                       AND ($3::uuid[] IS NULL OR s.write_scope_id = ANY ($3::uuid[]))),
              tone AS (
                SELECT sc.write_scope_id,
                       CASE WHEN sc.pricing_mode IN ('OFF', 'KAUFLAND_SMART_PRICING') THEN 'off'
                            WHEN EXISTS (${ACTIVE_STOP}) OR EXISTS (${ACTIVE_DISTRUST}) OR sc.status <> 'ACTIVE' THEN 'stop'
                            WHEN sc.strategy_type = ANY ($2::text[]) AND EXISTS (${ACTIVE_HALT}) THEN 'stop'
                            ELSE 'ok' END AS tone
                  FROM sc)
         SELECT count(*)::int AS total,
                count(*) FILTER (WHERE tone.tone = 'ok')::int AS enabled,
                count(*) FILTER (WHERE tone.tone = 'stop')::int AS stopped,
                count(*) FILTER (WHERE tone.tone = 'off')::int AS off,
                -- «Применяется» — как applyingCell экрана: последняя запись в полёте ждёт, ушла, принята или ждёт повтора
                (SELECT count(*) FROM (
                   SELECT DISTINCT ON (w.write_scope_id) w.status, w.next_attempt_at FROM tenant_data.channel_write w
                    WHERE w.tenant_id = $1 AND w.field = 'PRICE' AND w.status IN ('PENDING', 'DISPATCHED', 'FAILED', 'ACCEPTED', 'BLOCKED')
                      AND w.write_scope_id IN (SELECT write_scope_id FROM sc)
                    ORDER BY w.write_scope_id, w.version DESC) lw
                  WHERE lw.status IN ('PENDING', 'DISPATCHED', 'ACCEPTED') OR (lw.status = 'FAILED' AND lw.next_attempt_at IS NOT NULL))::int AS applying
                , EXISTS (SELECT 1 FROM channel_data.offer_pricing_health h WHERE h.tenant_id = $1) AS pricing_health
           FROM tone`, [tenantId, [...COMPETITOR_DERIVED_RULES], ids])).rows[0]!;
      const t = await countsOf(null);
      const total = Number(t!.total);
      // Шаг 105 [Р-230]: фильтр и порядок Offers — запросом по всему каталогу; без них — прежняя страница в порядке каталога
      const picked = query.offers ? await PgPricingStore.offerSelection(tx, tenantId, query.offers) : null;
      const selected = picked ? picked.ids : null;
      const matched = selected ? selected.length : total;
      // Страница за концом списка — последняя, как у `pageOf` (ревью шага 29, находка 13)
      const lastStart = matched === 0 ? 0 : Math.floor((matched - 1) / query.limit) * query.limit;
      const offset = Math.min(query.offset, lastStart);
      const scopeIds = selected ? selected.slice(offset, offset + query.limit)
        : (await tx.query(`SELECT s.write_scope_id ${SCOPE_FROM} ORDER BY s.created_at, s.write_scope_id LIMIT $2 OFFSET $3`, [tenantId, query.limit, offset])).rows.map((r) => String(r.write_scope_id));
      const f = selected ? await countsOf(selected) : null;
      return {
        scopeIds, offset, total, matched, ...(picked?.competitorRows !== undefined ? { competitorRows: picked.competitorRows } : {}),
        enabled: Number(t!.enabled), stopped: Number(t!.stopped), off: Number(t!.off), applying: Number(t!.applying),
        pricingHealthIssues: t!.pricing_health === true,
        ...(f ? { matchedCounts: { enabled: Number(f.enabled), stopped: Number(f.stopped), off: Number(f.off), applying: Number(f.applying) } } : {}),
      };
    });
  }

  /**
   * Шаг 105 [Р-230]: единицы Offers, прошедшие фильтр, в порядке экрана — все, не страница (по ним листается страница и считается «найдено»).
   * Держатель, цена Buy Box, разрыв и доля — правило `buyboxFacts` модели экранов, переписанное запросом по снимку, который хранит база
   * (`competitor_state`: у Buy Box — цена и «наш / не наш», без доставки и продавца), и отрезкам держателя за окно доли. Порядок предложений
   * снимка — как у страницы Competition: цена с доставкой (неизвестна — цена), продавец, место в ответе канала. Нет значения — в конце в обе
   * стороны, при равенстве — порядок каталога. Равенство с правилом экрана на всех мирах стенда держит `console-screens-targeted.pg.test.ts`
   */
  private static async offerSelection(tx: Tx, tenantId: string, f: OfferPageFilter): Promise<{ ids: string[]; competitorRows?: number }> {
    const params: unknown[] = [tenantId];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const where: string[] = [];
    if (f.storefront) where.push(`m.channel_account_id = ${p(f.storefront.channelAccountId)}::uuid AND m.marketplace = ${p(f.storefront.marketplace)}`);
    // Шаг 118: автоцена включена или выключена — режим единицы
    if (f.pricing) where.push(`s.pricing_mode = ${p(PRICING_MODE_OF_FILTER[f.pricing])}`);
    // Шаг 146 (#34): «требует внимания» — те же фрагменты, что итоги строки состояния
    if (f.attention) { const at = f.attention.now; let ref: string | null = null; where.push(attentionWhere(f.attention.filter, () => (ref ??= p(at)))); }
    // Шаг 170 (#35): чего не хватает для включения — те же фрагменты, что факты чеклиста готовности
    if (f.setup) where.push(SETUP_SQL[f.setup]);
    // Шаг 171 (#34): финансовые исключения — те же фрагменты, что итоги очереди «What needs action»
    if (f.money) { const at = f.money.now; let ref: string | null = null; where.push(MONEY_SQL[f.money.filter](() => (ref ??= p(at)))); }
    const search = f.search && f.search.q !== '' ? f.search : null;
    const label = search
      ? `, coalesce(m.external_unit_id, m.external_sku, '') AS unit, coalesce(m.channel_product_ref, '') AS ref, coalesce(p.gtin, '') AS gtin, coalesce(p.title, p.sku) AS product,
         CASE WHEN s.channel = 'KAUFLAND' AND m.marketplace ~ '^[a-z]{2}$' THEN 'kaufland.' || m.marketplace
              ELSE coalesce(${p(JSON.stringify(search.marketplaceWords))}::jsonb ->> m.marketplace, coalesce(${p(JSON.stringify(search.channelNames))}::jsonb ->> s.channel, ${p(search.unknownChannel)}) || ' ' || m.marketplace) END AS storefront`
      : '';
    // Поиск — тем же правилом, что поиск предложения (`consoleCatalogFacts.search`): подпись экрана, номер единицы, ключ канала, EAN
    const hit = search
      ? `(strpos(lower(replace(replace(${p(search.labelTemplate)}, '{p}', product), '{s}', storefront)), ${p(search.q)}) > 0
          OR strpos(lower(unit), $${params.length}) > 0 OR strpos(lower(ref), $${params.length}) > 0 OR strpos(lower(gtin), $${params.length}) > 0)`
      : 'true';
    const facts = f.holder !== undefined || f.sort !== undefined || f.countCompetitorRows === true;
    if (!facts) {
      const { rows } = await tx.query(
        `WITH sc AS (SELECT s.write_scope_id, s.created_at ${label} ${SCOPE_FROM} ${where.map((w) => `AND ${w}`).join(' ')})
         SELECT write_scope_id FROM sc WHERE ${hit} ORDER BY created_at, write_scope_id`, params);
      return { ids: rows.map((r) => String(r.write_scope_id)) };
    }
    const noData = p([...f.buybox.noDataAccounts]);
    const named = p([...f.buybox.namedAccounts]);
    const shared = p([...f.buybox.shareAccounts]);
    const sinceMs = p(Date.parse(f.buybox.since));
    const untilMs = p(Date.parse(f.buybox.until));
    const since = p(f.buybox.since);
    const until = p(f.buybox.until);
    const horizonMs = BUYBOX_SPAN_HORIZON_HOURS * 3_600_000;
    const holderCase = `CASE WHEN sc.channel_account_id = ANY (${noData}::uuid[]) THEN 'NO_DATA'
                             WHEN cs.write_scope_id IS NULL THEN 'NO_SNAPSHOT'
                             WHEN NOT (sc.channel_account_id = ANY (${named}::uuid[])) OR (cs.bb IS NOT NULL AND cs.bb_self IS NULL) THEN 'UNKNOWN'
                             WHEN cs.bb IS NULL THEN 'NONE' WHEN cs.bb_self THEN 'SELF' ELSE 'OTHER' END`;
    const sortExpr = !f.sort ? null
      : f.sort.key === 'holder' ? `CASE fx.holder WHEN 'SELF' THEN 0 WHEN 'OTHER' THEN 1 WHEN 'NONE' THEN 2 WHEN 'UNKNOWN' THEN 3 END`
        : f.sort.key === 'price' ? 'fx.price_minor' : f.sort.key === 'gap' ? 'fx.gap_minor' : 'fx.share_bp';
    const holderWhere = f.holder === undefined ? 'true' : f.holder === 'NO_DATA' ? `fx.holder IN ('NO_DATA', 'NO_SNAPSHOT')` : `fx.holder = ${p(f.holder)}`;
    const { rows } = await tx.query(
      `WITH sc0 AS (SELECT s.write_scope_id, s.created_at, s.channel_account_id, m.marketplace, m.channel_product_ref, m.condition ${label}
                      ${SCOPE_FROM} ${where.map((w) => `AND ${w}`).join(' ')}),
            sc AS (SELECT * FROM sc0 WHERE ${hit}),
            cs AS (SELECT sc.write_scope_id, c.buybox_amount_minor AS bb, c.buybox_is_self AS bb_self, c.buybox_shipping_minor AS bb_ship,
                          c.buybox_seller_ref AS bb_seller, c.offers
                     FROM sc JOIN channel_data.competitor_state c
                       ON c.tenant_id = $1 AND c.channel_account_id = sc.channel_account_id AND c.marketplace = sc.marketplace
                      AND c.channel_product_ref = sc.channel_product_ref AND c.condition = sc.condition),
            ofs AS (SELECT cs.write_scope_id, o.i AS ord, (o.v -> 'price' ->> 'amountMinor')::bigint AS price,
                           coalesce((o.v -> 'totalPrice' ->> 'amountMinor')::bigint,
                                    CASE WHEN jsonb_typeof(o.v -> 'shipping') = 'object'
                                         THEN (o.v -> 'price' ->> 'amountMinor')::bigint + (o.v -> 'shipping' ->> 'amountMinor')::bigint END) AS landed,
                           coalesce((o.v ->> 'isSelf')::boolean, false) AS is_self, (o.v ->> 'holdsBuyBox')::boolean IS TRUE AS holds,
                           coalesce(o.v ->> 'sellerRef', '') AS seller, cs.bb_seller
                      FROM cs, jsonb_array_elements(cs.offers) WITH ORDINALITY AS o(v, i)),
            ranked AS (SELECT ofs.*, row_number() OVER (PARTITION BY write_scope_id ORDER BY coalesce(landed, price), seller COLLATE "C", ord) AS rk FROM ofs),
            -- По единице одной группировкой (соединение по единице, а не подзапрос по каждой строке: на 10 000 предложений тот был 25–30 с):
            -- строки страницы Competition (первые 10 и наша ниже десятой), цена строки держателя, цена победителя с доставкой по
            -- предложению-держателю (первое чужое с признаком держателя в порядке ответа канала, иначе первое чужое с продавцом Buy Box —
            -- шаг 105.1), наша цена с доставкой (первая наша строка в порядке страницы)
            agg AS (SELECT write_scope_id,
                           count(*) FILTER (WHERE rk <= 10 OR is_self) AS competitor_rows,
                           (array_agg(coalesce(landed, price) ORDER BY rk) FILTER (WHERE holds AND (rk <= 10 OR is_self)))[1] AS holder_minor,
                           CASE WHEN bool_or(NOT is_self AND holds) THEN (array_agg(landed ORDER BY ord) FILTER (WHERE NOT is_self AND holds))[1]
                                ELSE (array_agg(landed ORDER BY ord) FILTER (WHERE NOT is_self AND seller = bb_seller))[1] END AS winner_landed,
                           (array_agg(landed ORDER BY rk) FILTER (WHERE is_self))[1] AS own_landed
                      FROM ranked GROUP BY write_scope_id),
            -- Доля Buy Box (buyboxShare): состояние действует до следующего отрезка, не дольше горизонта, внутри окна [since, until)
            spans AS (SELECT sc.write_scope_id, b.holder, floor(extract(epoch FROM b.started_at) * 1000)::bigint AS st, floor(extract(epoch FROM b.last_seen_at) * 1000)::bigint AS ls,
                             lead(floor(extract(epoch FROM b.started_at) * 1000)::bigint) OVER (PARTITION BY sc.write_scope_id ORDER BY b.started_at) AS nx
                        FROM sc JOIN channel_data.buybox_span b
                          ON b.tenant_id = $1 AND b.channel_account_id = sc.channel_account_id AND b.marketplace = sc.marketplace
                         AND b.channel_product_ref = sc.channel_product_ref AND b.condition = sc.condition
                       WHERE b.started_at < ${until}::timestamptz AND b.last_seen_at >= ${since}::timestamptz - interval '${BUYBOX_SPAN_HORIZON_HOURS} hours'),
            share AS (SELECT write_scope_id, CASE WHEN sum(ov) > 0 THEN round(sum(CASE WHEN holder = 'SELF' THEN ov ELSE 0 END)::numeric * 10000 / sum(ov))::int END AS share_bp
                        FROM (SELECT write_scope_id, holder, greatest(0, least(coalesce(nx, 9000000000000000), ls + ${horizonMs}, ${untilMs}::bigint) - greatest(st, ${sinceMs}::bigint)) AS ov FROM spans) y
                       GROUP BY write_scope_id),
            fx AS (
              SELECT sc.write_scope_id, sc.created_at, h.holder,
                     CASE WHEN h.holder = 'NO_DATA' THEN 0 ELSE coalesce(agg.competitor_rows, 0) END AS competitor_rows,
                     -- Шаг 105.1 (0203): цена Buy Box — с доставкой, если канал её назвал; разрыв — от цены победителя с доставкой: доставка Buy Box,
                     -- а без неё — строка держателя (правило экрана buyboxFacts)
                     CASE WHEN h.holder IN ('SELF', 'OTHER') THEN coalesce(agg.holder_minor, cs.bb + coalesce(cs.bb_ship, 0))
                          WHEN h.holder = 'UNKNOWN' THEN cs.bb + coalesce(cs.bb_ship, 0) END AS price_minor,
                     CASE WHEN h.holder = 'OTHER' AND agg.own_landed IS NOT NULL
                          THEN agg.own_landed - CASE WHEN cs.bb_ship IS NOT NULL THEN cs.bb + cs.bb_ship ELSE agg.winner_landed END END AS gap_minor,
                     -- Шаг 109 [Р-235]: доля — у аккаунтов, чей канал называет держателя основным источником или долями просмотров сверки
                     CASE WHEN sc.channel_account_id = ANY (${shared}::uuid[]) AND NOT (sc.channel_account_id = ANY (${noData}::uuid[])) THEN share.share_bp END AS share_bp
                FROM sc
                LEFT JOIN cs ON cs.write_scope_id = sc.write_scope_id
                LEFT JOIN agg ON agg.write_scope_id = sc.write_scope_id
                LEFT JOIN share ON share.write_scope_id = sc.write_scope_id
                CROSS JOIN LATERAL (SELECT ${holderCase} AS holder) h)
       SELECT fx.write_scope_id, fx.competitor_rows FROM fx WHERE ${holderWhere}
        ORDER BY ${sortExpr ? `${sortExpr} ${f.sort!.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, ` : ''}fx.created_at, fx.write_scope_id`, params);
    return {
      ids: rows.map((r) => String(r.write_scope_id)),
      ...(f.countCompetitorRows ? { competitorRows: rows.reduce((n, r) => n + Number(r.competitor_rows), 0) } : {}),
    };
  }

  /** Шаг 105 [Р-230]: снимок и отрезки многих единиц — те же, что `competitionSnapshot` и `buyboxSpans` поштучно, двумя запросами */
  async competitionData(tenantId: string, writeScopeIds: readonly string[], from: Instant, to: Instant): Promise<CompetitionDataRow[]> {
    const ids = [...new Set(writeScopeIds)].filter((id) => UUID_FORM.test(id));
    const out = new Map<string, CompetitionData>();
    if (ids.length === 0) return [];
    return inTenant(this.admin('competitionData'), tenantId, async (tx) => {
      const keys = `SELECT DISTINCT ON (o.price_write_scope_id) o.price_write_scope_id AS id, o.channel_account_id, o.marketplace, o.channel_product_ref, o.condition
                      FROM tenant_data.offer_mapping o WHERE o.tenant_id = $1 AND o.price_write_scope_id = ANY ($2::uuid[]) AND o.status <> 'ENDED'`;
      const [{ rows: snaps }, { rows: spans }] = await inSequence([
        () => tx.query(`WITH m AS (${keys}) SELECT m.id, m.channel_account_id, m.marketplace, m.channel_product_ref, m.condition, ${STATE_JSON} AS state
                    FROM m JOIN channel_data.competitor_state cs ON cs.tenant_id = $1 AND cs.channel_account_id = m.channel_account_id AND cs.marketplace = m.marketplace
                     AND cs.channel_product_ref = m.channel_product_ref AND cs.condition = m.condition`, [tenantId, ids]),
        () => tx.query(`WITH m AS (${keys}) SELECT m.id, b.holder, b.winner_seller_ref, b.started_at, b.last_seen_at, b.snapshots FROM channel_data.buybox_span b JOIN m
                     ON b.channel_account_id = m.channel_account_id AND b.marketplace = m.marketplace AND b.channel_product_ref = m.channel_product_ref AND b.condition = m.condition
                  WHERE b.tenant_id = $1 AND b.started_at < $4::timestamptz AND b.last_seen_at >= $3::timestamptz - interval '${BUYBOX_SPAN_HORIZON_HOURS} hours'
                  ORDER BY m.id, b.started_at`, [tenantId, ids, from, to]),
      ]);
      for (const id of ids) out.set(id, { snapshot: null, spans: [] });
      for (const r of snaps) {
        const snapshot = toSnapshot({ channelAccountId: r.channel_account_id, marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: r.condition }, r.state);
        out.get(String(r.id))!.snapshot = { snapshot, source: r.state.source, observedAt: iso(r.state.observedAt) };
      }
      for (const r of spans) {
        out.get(String(r.id))!.spans.push({ holder: r.holder, sellerRef: r.winner_seller_ref ?? null, startedAt: iso(r.started_at), lastSeenAt: iso(r.last_seen_at), snapshots: Number(r.snapshots) });
      }
      return [...out].map(([writeScopeId, d]) => ({ writeScopeId, ...d }));
    });
  }

  /**
   * Шаг 67 (OQ-248): то, что экран знает о каталоге ЦЕЛИКОМ, — запросами базы по тем же фрагментам, что каталог состояния
   * (`SCOPE_FROM`, порядок `created_at, write_scope_id`). Каждая часть — правило экрана, переписанное запросом: поиск предложения
   * (`offers`), использование стратегий и ценообразование канала (`strategiesView`), влияние остановки (`impactOf`), первая единица
   * по ключу снимка (`rejectedView`). Равенство с правилами экрана на всех мирах стенда держит `console-screens-targeted.pg.test.ts`
   */
  /**
   * Шаг 146 (#34): свежесть данных конкурентов по аккаунту — включённые предложения со стратегией из данных конкурентов, без чтения и самое
   * давнее последнее принятое чтение (`competitor_state`, ключ — аккаунт и товар). То же правило — у хранилища в памяти
   */
  async competitorFreshness(tenantId: string): Promise<FreshnessRow[]> {
    return inTenant(this.admin('competitorFreshness'), tenantId, async (tx) => {
      await PgPricingStore.wholeCatalogPlan(tx);
      const { rows } = await tx.query(
        `WITH sc AS (SELECT s.channel_account_id, m.marketplace, m.channel_product_ref, m.condition ${SCOPE_FROM}
                        AND s.pricing_mode = 'ENGINE' AND ps.params ->> 'type' = ANY ($2::text[]))
         SELECT sc.channel_account_id, count(*)::int AS counted, count(*) FILTER (WHERE c.observed_at IS NULL)::int AS unread, min(c.observed_at) AS oldest_at
           FROM sc LEFT JOIN channel_data.competitor_state c
             ON c.tenant_id = $1 AND c.channel_account_id = sc.channel_account_id AND c.marketplace = sc.marketplace
            AND c.channel_product_ref = sc.channel_product_ref AND c.condition = sc.condition
          GROUP BY sc.channel_account_id ORDER BY sc.channel_account_id`, [tenantId, [...COMPETITOR_DERIVED_RULES]]);
      return rows.map((r) => ({ channelAccountId: String(r.channel_account_id), counted: Number(r.counted), unread: Number(r.unread), oldestAt: r.oldest_at ? iso(r.oldest_at) : null }));
    });
  }

  async consoleCatalogFacts(tenantId: string, query: ConsoleCatalogFactsQuery): Promise<ConsoleCatalogFacts> {
    return inTenant(this.admin('consoleCatalogFacts'), tenantId, async (tx) => {
      await PgPricingStore.wholeCatalogPlan(tx);
      const ids = (rows: Row[]) => rows.map((r) => String(r.write_scope_id));
      const { rows: [t] } = await tx.query(`SELECT count(*)::int AS total FROM (SELECT 1 ${SCOPE_FROM}) x`, [tenantId]);
      const firstIds = query.first ? ids((await tx.query(`SELECT s.write_scope_id ${SCOPE_FROM} ORDER BY s.created_at, s.write_scope_id LIMIT $2`, [tenantId, query.first])).rows) : [];
      let search: ConsoleCatalogFacts['search'] = null;
      if (query.search) {
        const { q, limit, labelTemplate, marketplaceWords, channelNames, unknownChannel } = query.search;
        /**
         * Подпись экрана: `unitLabel(товар, витрина)` — шаблоном с подстановками; товар — название, иначе SKU (у товара он всегда есть),
         * витрина — словами по паре канала и витрины. Подстрока — strpos, без шаблонов LIKE
         */
        const { rows: [r] } = await tx.query(
          `WITH sc AS (SELECT s.write_scope_id, s.created_at, coalesce(m.external_unit_id, m.external_sku, '') AS unit, coalesce(m.channel_product_ref, '') AS ref,
                              coalesce(p.gtin, '') AS gtin, coalesce(p.title, p.sku) AS product,
                              CASE WHEN s.channel = 'KAUFLAND' AND m.marketplace ~ '^[a-z]{2}$' THEN 'kaufland.' || m.marketplace
                                   ELSE coalesce($7::jsonb ->> m.marketplace, coalesce($3::jsonb ->> s.channel, $4) || ' ' || m.marketplace) END AS storefront
                              ${SCOPE_FROM}),
                hit AS (SELECT write_scope_id, created_at FROM sc
                         WHERE $2 = '' OR strpos(lower(replace(replace($5, '{p}', product), '{s}', storefront)), $2) > 0
                            OR strpos(lower(unit), $2) > 0 OR strpos(lower(ref), $2) > 0 OR strpos(lower(gtin), $2) > 0)
           SELECT (SELECT count(*) FROM hit)::int AS total,
                  coalesce((SELECT array_agg(x.write_scope_id::text ORDER BY x.created_at, x.write_scope_id)
                              FROM (SELECT * FROM hit ORDER BY created_at, write_scope_id LIMIT $6) x), '{}') AS ids`,
          [tenantId, q, JSON.stringify(channelNames), unknownChannel, labelTemplate, limit, JSON.stringify(marketplaceWords)]);
        search = { ids: (r!.ids as string[]).map(String), total: Number(r!.total) };
      }
      let strategyUsage: ConsoleCatalogFacts['strategyUsage'] = null;
      if (query.strategyUsage) {
        // Стратегия у единицы — когда есть и ссылка, и её версия (как `toStrategy`)
        const { rows } = await tx.query(
          `WITH sc AS (SELECT s.write_scope_id, s.created_at, s.currency, s.pricing_strategy_id, s.channel, m.marketplace,
                              row_number() OVER (PARTITION BY s.pricing_strategy_id ORDER BY s.created_at, s.write_scope_id) AS rn
                         ${SCOPE_FROM} AND s.pricing_strategy_id IS NOT NULL AND ps.params IS NOT NULL)
           SELECT pricing_strategy_id, count(*)::int AS n,
                  array_agg(write_scope_id::text ORDER BY rn) FILTER (WHERE rn <= $2) AS examples,
                  min(currency) FILTER (WHERE rn = 1) AS first_currency,
                  -- шаг 78: по витринам — сводка карточки стратегии («200 offers · kaufland.de»)
                  (SELECT jsonb_agg(jsonb_build_object('channel', x.channel, 'marketplace', x.marketplace, 'count', x.c))
                     FROM (SELECT s2.channel, s2.marketplace, count(*)::int AS c FROM sc s2
                            WHERE s2.pricing_strategy_id = sc.pricing_strategy_id GROUP BY s2.channel, s2.marketplace) x) AS storefronts
             FROM sc GROUP BY pricing_strategy_id`, [tenantId, query.strategyUsage.examples]);
        strategyUsage = rows.map((r) => ({
          strategyId: String(r.pricing_strategy_id), count: Number(r.n), exampleIds: (r.examples ?? []) as string[], firstCurrency: String(r.first_currency),
          storefronts: ((r.storefronts ?? []) as Array<{ channel: string; marketplace: string; count: number }>).map((x) => ({ channel: String(x.channel), marketplace: String(x.marketplace), count: Number(x.count) })),
        }));
      }
      let stopImpact: ConsoleCatalogFacts['stopImpact'] = null;
      if (query.stopImpact) {
        // Как `impactOf`: включённые движком предложения цели и записи цены у них — ждущие или ждущие повтора
        const { rows } = await tx.query(
          // Ревью шага 67, находка 7: единица — один раз, как `Set` экрана, даже если у неё несколько действующих сопоставлений
          `WITH sc AS (SELECT DISTINCT s.write_scope_id, s.channel_account_id, m.marketplace, s.pricing_mode ${SCOPE_FROM}),
                pw AS (SELECT w.write_scope_id, count(*) AS n FROM tenant_data.channel_write w
                        WHERE w.tenant_id = $1 AND w.field = 'PRICE' AND (w.status = 'PENDING' OR (w.status = 'FAILED' AND w.next_attempt_at IS NOT NULL))
                        GROUP BY w.write_scope_id)
           SELECT sc.channel_account_id, sc.marketplace, count(*)::int AS engine, coalesce(sum(pw.n), 0)::int AS pending
             FROM sc LEFT JOIN pw ON pw.write_scope_id = sc.write_scope_id
            WHERE sc.pricing_mode = 'ENGINE'
            GROUP BY sc.channel_account_id, sc.marketplace`, [tenantId]);
        stopImpact = rows.map((r) => ({ channelAccountId: String(r.channel_account_id), marketplace: String(r.marketplace), enginePrices: Number(r.engine), pendingWrites: Number(r.pending) }));
      }
      let channelPricing: ConsoleCatalogFacts['channelPricing'] = null;
      if (query.channelPricing) {
        // Как экран стратегий: последнее наблюдение каждого предложения, с правилом или границами канала; порядок — витрина, SKU
        // Шаг 107 [Р-231]: рамки со значениями в валюте витрины — не в списке; правило канала (блок, страж 0230) и, с шага 127 [Р-250], рамки без
        // значений (не блок: решения считаются, новую цену удержит адаптер) — в списке, у каждой своя пометка
        const { rows } = await tx.query(
          `WITH latest AS (SELECT DISTINCT ON (channel_account_id, marketplace, external_sku)
                                  channel_account_id, channel, marketplace, external_sku, automated_pricing, channel_bounds,
                                  channel_min_minor, channel_max_minor, bounds_currency, source, observed_at,
                                  (SELECT a.write_mode = 'LIVE' FROM tenant_data.channel_account a
                                    WHERE a.tenant_id = x.tenant_id AND a.channel_account_id = x.channel_account_id) AS account_live
                             FROM channel_data.offer_channel_pricing x WHERE tenant_id = $1
                            ORDER BY channel_account_id, marketplace, external_sku, observed_at DESC, recorded_at DESC),
                flagged AS (SELECT l.*, row_number() OVER (PARTITION BY l.channel_account_id ORDER BY l.marketplace, l.external_sku) AS rn,
                                   count(*) OVER (PARTITION BY l.channel_account_id) AS total
                              FROM latest l LEFT JOIN platform.marketplace pm ON pm.channel = l.channel AND pm.marketplace = l.marketplace
                             WHERE l.automated_pricing OR (l.channel_bounds AND l.bounds_currency IS DISTINCT FROM pm.currency))
           SELECT * FROM flagged WHERE rn <= $2 ORDER BY channel_account_id, rn`, [tenantId, query.channelPricing.limit]);
        const byAccount = new Map<string, { channelAccountId: string; total: number; rows: ConsoleOfferChannelPricingRow[] }>();
        for (const r of rows) {
          const a = byAccount.get(r.channel_account_id) ?? { channelAccountId: String(r.channel_account_id), total: Number(r.total), rows: [] };
          a.rows.push({ channelAccountId: r.channel_account_id, marketplace: r.marketplace, externalSku: r.external_sku, automatedPricing: r.automated_pricing,
            channelBounds: r.channel_bounds, ...boundValuesOf(r), source: r.source, observedAt: iso(r.observed_at), accountLive: r.account_live === true });
          byAccount.set(r.channel_account_id, a);
        }
        channelPricing = [...byAccount.values()];
      }
      let keyed: ConsoleCatalogFacts['keyed'] = null;
      if (query.keys) {
        // Как отчёт отклонённых: ПЕРВАЯ единица каталога с той же витриной, ссылкой товара и состоянием
        const { rows } = await tx.query(
          `SELECT DISTINCT ON (k.marketplace, k.ref, k.cond) k.marketplace, k.ref, k.cond, x.write_scope_id
             FROM jsonb_to_recordset($2::jsonb) AS k(marketplace text, ref text, cond text)
             JOIN (SELECT s.write_scope_id, s.created_at, m.marketplace, coalesce(m.channel_product_ref, '') AS ref, lower(m.condition) AS cond ${SCOPE_FROM}) x
               ON x.marketplace = k.marketplace AND x.ref = k.ref AND x.cond = k.cond
            ORDER BY k.marketplace, k.ref, k.cond, x.created_at, x.write_scope_id`,
          [tenantId, JSON.stringify(query.keys.map((k) => ({ marketplace: k.marketplace, ref: k.channelProductRef, cond: k.condition })))]);
        keyed = rows.map((r) => ({ marketplace: String(r.marketplace), channelProductRef: String(r.ref), condition: String(r.cond), writeScopeId: String(r.write_scope_id) }));
      }
      let attention: AttentionCounts | null = null;
      if (query.attention) {
        // Шаг 146 (#34): итоги — теми же фрагментами, что фильтр Offers; «any» — предложения хотя бы с одной причиной
        const { rows: [r] } = await tx.query(
          `WITH sc AS (SELECT ${ATTENTION_REASONS.map((x) => `${ATTENTION_SQL[x](() => '$2')} AS ${x.toLowerCase()}`).join(', ')} ${SCOPE_FROM})
           SELECT count(*) FILTER (WHERE ${ATTENTION_REASONS.map((x) => x.toLowerCase()).join(' OR ')})::int AS any,
                  ${ATTENTION_REASONS.map((x) => `count(*) FILTER (WHERE ${x.toLowerCase()})::int AS ${x.toLowerCase()}`).join(', ')}
             FROM sc`, [tenantId, query.attention.now]);
        attention = { any: Number(r!.any), byReason: Object.fromEntries(ATTENTION_REASONS.map((x) => [x, Number(r![x.toLowerCase()])])) as Record<AttentionReason, number> };
      }
      let readiness: ReadinessFacts | null = null;
      if (query.readiness) {
        /**
         * Шаг 170 (#35): готовность витрин к бою — числа тех же выборок Offers (автоцена Off, причины «требует внимания», Setup) по витрине
         * аккаунта; рамки Amazon у включённых — причина и автоцена On (выборка ссылки), а число отказа — функция стража перевода по аккаунту
         */
        const { rows } = await tx.query(
          `WITH sc AS (SELECT m.channel_account_id, m.marketplace, s.pricing_mode,
                              ${ATTENTION_SQL.NO_UNIT_COST(() => '$2')} AS no_unit_cost, ${ATTENTION_SQL.AUTOMATED_PRICING(() => '$2')} AS automated_pricing,
                              ${ATTENTION_SQL.CHANNEL_BOUNDS(() => '$2')} AS channel_bounds, ${SETUP_SQL.NO_STRATEGY} AS no_strategy, ${SETUP_SQL.NO_BOUNDS} AS no_bounds
                         ${SCOPE_FROM})
           SELECT channel_account_id, marketplace, count(*)::int AS offers, count(*) FILTER (WHERE pricing_mode = 'OFF')::int AS off,
                  count(*) FILTER (WHERE no_unit_cost)::int AS no_unit_cost, count(*) FILTER (WHERE no_strategy)::int AS no_strategy,
                  count(*) FILTER (WHERE no_bounds)::int AS no_bounds, count(*) FILTER (WHERE automated_pricing)::int AS automated_pricing,
                  count(*) FILTER (WHERE channel_bounds AND pricing_mode = 'ENGINE')::int AS bounds_unread_on
             FROM sc GROUP BY channel_account_id, marketplace ORDER BY channel_account_id, marketplace`, [tenantId, query.readiness.now]);
        /**
         * Шаг 173.1: LATERAL по функции стража — вложенный цикл неизбежен. При отключённых вложенных циклах (`wholeCatalogPlan`) PostgreSQL
         * прибавляет к оценке штраф 10^10, оценка проходит пороги JIT, и PostgreSQL с LLVM компилирует оператор с оптимизацией: на QA-A —
         * 2 133 мс на ноль строк, весь чеклист готовности ~2 с. Оператор — по аккаунтам тенанта, не по каталогу: вложенные циклы — на нём одном
         */
        await tx.query('SET LOCAL enable_nestloop = on');
        const { rows: blocking } = await tx.query(
          `SELECT a.channel_account_id, b.total FROM tenant_data.channel_account a
             CROSS JOIN LATERAL (SELECT max(x.total)::int AS total FROM tenant_data.live_switch_blocking_offers(a.tenant_id, a.channel_account_id) x) b
            WHERE a.tenant_id = $1 AND b.total IS NOT NULL ORDER BY a.channel_account_id`, [tenantId]);
        await tx.query('SET LOCAL enable_nestloop = off');
        readiness = {
          storefronts: rows.map((r) => ({
            channelAccountId: String(r.channel_account_id), marketplace: String(r.marketplace), offers: Number(r.offers), off: Number(r.off),
            noUnitCost: Number(r.no_unit_cost), noStrategy: Number(r.no_strategy), noBounds: Number(r.no_bounds), automatedPricing: Number(r.automated_pricing),
            boundsUnreadOn: Number(r.bounds_unread_on),
          })),
          blockingBounds: blocking.map((r) => ({ channelAccountId: String(r.channel_account_id), total: Number(r.total) })),
        };
      }
      let money: Record<OfferMoneyFilter, number> | null = null;
      if (query.money) {
        // Шаг 171 (#34): финансовые исключения — теми же фрагментами, что фильтр Money Offers
        const { rows: [r] } = await tx.query(
          `WITH sc AS (SELECT ${OFFER_MONEY_FILTERS.map((x) => `${MONEY_SQL[x](() => '$2')} AS ${x.toLowerCase()}`).join(', ')} ${SCOPE_FROM})
           SELECT ${OFFER_MONEY_FILTERS.map((x) => `count(*) FILTER (WHERE ${x.toLowerCase()})::int AS ${x.toLowerCase()}`).join(', ')} FROM sc`, [tenantId, query.money.now]);
        money = Object.fromEntries(OFFER_MONEY_FILTERS.map((x) => [x, Number(r![x.toLowerCase()])])) as Record<OfferMoneyFilter, number>;
      }
      return { total: Number(t!.total), firstIds, search, strategyUsage, stopImpact, channelPricing, keyed, attention, readiness, money };
    });
  }

  // --- Р-154 (шаг 35): потоки — страницами, окнами, агрегатами -------------------------------------------------------

  async decisionPage(tenantId: string, query: DecisionPageQuery): Promise<DecisionPage> {
    return inTenant(this.admin('decisionPage'), tenantId, async (tx) => {
      /**
       * Условие у страницы и у счёта ОДНО, но номера подстановок у них свои: первая редакция переиспользовала текст с
       * `$4`, а счёту передавала `[tenant, null, null, scope]` — PostgreSQL отказывался ещё на разборе («не удалось
       * определить тип $2»), и страница решений по одному предложению отвечала 500 всегда (ревью шага 35, находка 2).
       * Индексы 0117: (tenant_id, decided_at DESC) и (tenant_id, write_scope_id, decided_at DESC).
       */
      /**
       * Шаг 96: условия фильтров собираются списком — у страницы и счёта свои номера подстановок (находка 2 ревью шага 35).
       * Окно по времени решения и группа исхода идут тем же индексом (tenant_id, decided_at DESC): исход — фильтр внутри окна
       */
      const conditions = (first: number) => {
        const where: string[] = ['d.tenant_id = $1'];
        const values: unknown[] = [];
        const add = (sql: (n: number) => string, value: unknown) => { values.push(value); where.push(sql(first + values.length - 1)); };
        if (query.writeScopeId) add((n) => `d.write_scope_id = $${n}`, query.writeScopeId);
        if (query.writeScopeIds) add((n) => `d.write_scope_id = ANY($${n}::uuid[])`, [...query.writeScopeIds]);
        if (query.since) add((n) => `d.decided_at >= $${n}::timestamptz`, query.since);
        if (query.until) add((n) => `d.decided_at < $${n}::timestamptz`, query.until);
        if (query.outcome) add((n) => `d.outcome = ANY($${n}::text[])`, [...DECISION_OUTCOME_GROUPS[query.outcome]]);
        // Шаг 171 (#34): причина решения — выражение правила `decisionCause`
        if (query.cause) add((n) => `(${DECISION_CAUSE_SQL}) = $${n}`, query.cause);
        return { sql: where.join(' AND '), values };
      };
      const page = conditions(4);
      const counted = conditions(2);
      const [{ rows }, { rows: [count] }] = await inSequence([
        () => tx.query(`SELECT ${DECISION_COLUMNS} ${DECISION_FROM} WHERE ${page.sql} ORDER BY d.decided_at DESC, d.price_decision_id DESC LIMIT $2 OFFSET $3`,
          [tenantId, query.limit, query.offset, ...page.values]),
        () => tx.query(`SELECT count(*)::int AS n FROM channel_data.price_decision d WHERE ${counted.sql}`, [tenantId, ...counted.values]),
      ]);
      return { items: rows.map(decisionRow), total: Number(count!.n) };
    });
  }

  /**
   * Шаг 172 (#34): визит Daily Overview (0237) — административной ролью именем человека: прошлый визит старше паузы — новый визит, момент ставит
   * база; ответ — визит до нынешнего. Пауза — по часам базы, как момент визита
   */
  async overviewVisit(tenantId: string, actor: { membershipId: string; userId: string; mfa: boolean }): Promise<{ previous: Instant | null }> {
    return inTenant(this.admin('overviewVisit'), tenantId, async (tx) => {
      const recent = async () => (await tx.query(
        `SELECT visited_at, visited_at > now() - make_interval(mins => $3) AS current FROM tenant_data.overview_visit
          WHERE tenant_id = $1 AND membership_id = $2 ORDER BY visited_at DESC LIMIT 2`, [tenantId, actor.membershipId, OVERVIEW_VISIT_GAP_MINUTES])).rows;
      const rows = await recent();
      if (rows[0]?.current === true) return { previous: rows[1] ? iso(rows[1].visited_at) : null };
      await tx.query('INSERT INTO tenant_data.overview_visit (tenant_id, membership_id) VALUES ($1, $2)', [tenantId, actor.membershipId]);
      return { previous: rows[0] ? iso(rows[0].visited_at) : null };
    }, actor.userId, { mfa: actor.mfa });
  }

  /** Шаг 171 (#34): решения окна по причине — строки журнала и уникальные предложения, тем же выражением, что фильтр причины */
  async decisionCauses(tenantId: string, since: Instant, until?: Instant): Promise<DecisionCauseCount[]> {
    return inTenant(this.admin('decisionCauses'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT cause, count(*)::int AS decisions, count(DISTINCT write_scope_id)::int AS offers
           FROM (SELECT d.write_scope_id, (${DECISION_CAUSE_SQL}) AS cause FROM channel_data.price_decision d
                  WHERE d.tenant_id = $1 AND d.decided_at >= $2::timestamptz AND ($3::timestamptz IS NULL OR d.decided_at < $3::timestamptz)) x
          GROUP BY cause`, [tenantId, since, until ?? null]);
      const by = new Map(rows.map((r) => [String(r.cause), r]));
      return DECISION_CAUSES.flatMap((cause) => { const r = by.get(cause); return r ? [{ cause, decisions: Number(r.decisions), offers: Number(r.offers) }] : []; });
    });
  }

  /** Шаг R2 (трек R): проверки цены окна с повторами [Р-241] — выражение плитки тени (shadow.ts) без условия «только тень»; график — по часам UTC */
  async priceChecks(tenantId: string, since: Instant, until?: Instant): Promise<PriceChecks> {
    // Без верхней границы — окно открыто сверху, как у журнала решений за пресет (шаг 96): `$3 IS NULL`
    const upper = until ?? null;
    return inTenant(this.admin('priceChecks'), tenantId, async (tx) => {
      const total = await tx.query(
        `SELECT (count(*) + coalesce(sum(d.repeats_before), 0))::int
                  + (SELECT coalesce(sum(st.repeats), 0)::int FROM tenant_data.price_no_change_state st
                      WHERE st.tenant_id = $1 AND st.last_evaluated_at >= $2 AND ($3::timestamptz IS NULL OR st.last_evaluated_at < $3)) AS checks
           FROM channel_data.price_decision d
          WHERE d.tenant_id = $1 AND d.decided_at >= $2 AND ($3::timestamptz IS NULL OR d.decided_at < $3)`, [tenantId, since, upper]);
      const hours = await tx.query(
        `SELECT to_char(date_trunc('hour', d.decided_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:00:00"Z"') AS hour, (count(*) + coalesce(sum(d.repeats_before), 0))::int AS checks
           FROM channel_data.price_decision d
          WHERE d.tenant_id = $1 AND d.decided_at >= $2 AND ($3::timestamptz IS NULL OR d.decided_at < $3)
          GROUP BY 1 ORDER BY 1`, [tenantId, since, upper]);
      return { checks: Number(total.rows[0]?.checks ?? 0), byHour: hours.rows.map((r) => ({ hour: String(r.hour) as Instant, checks: Number(r.checks) })) };
    });
  }

  /** Шаг 97 [Р-220]: отрезки держателя Buy Box единицы за период — и последний отрезок до него (его состояние действует с начала периода) */
  async buyboxSpans(tenantId: string, writeScopeId: string, from: Instant, to: Instant): Promise<BuyboxSpanRow[]> {
    if (!UUID_FORM.test(writeScopeId)) return [];
    return inTenant(this.admin('buyboxSpans'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `WITH m AS (SELECT o.channel_account_id, o.marketplace, o.channel_product_ref, o.condition FROM tenant_data.offer_mapping o
                     WHERE o.tenant_id = $1 AND o.price_write_scope_id = $2 AND o.status <> 'ENDED' LIMIT 1)
         SELECT b.holder, b.winner_seller_ref, b.started_at, b.last_seen_at, b.snapshots FROM channel_data.buybox_span b JOIN m
             ON b.channel_account_id = m.channel_account_id AND b.marketplace = m.marketplace AND b.channel_product_ref = m.channel_product_ref AND b.condition = m.condition
          WHERE b.tenant_id = $1 AND b.started_at < $4::timestamptz
            AND (b.last_seen_at >= $3::timestamptz - interval '${BUYBOX_SPAN_HORIZON_HOURS} hours')
          ORDER BY b.started_at`, [tenantId, writeScopeId, from, to]);
      return rows.map((r) => ({ holder: r.holder, sellerRef: r.winner_seller_ref ?? null, startedAt: iso(r.started_at), lastSeenAt: iso(r.last_seen_at), snapshots: Number(r.snapshots) }));
    });
  }

  /** Шаг 97 [Р-218]: последний принятый снимок товара единицы — нынешняя картина рынка страницы Competition */
  async competitionSnapshot(tenantId: string, writeScopeId: string): Promise<{ snapshot: CompetitorSnapshot; source: string; observedAt: Instant } | null> {
    if (!UUID_FORM.test(writeScopeId)) return null;
    return inTenant(this.admin('competitionSnapshot'), tenantId, async (tx) => {
      const { rows: [r] } = await tx.query(
        `SELECT m.channel_account_id, m.marketplace, m.channel_product_ref, m.condition, ${STATE_JSON} AS state
           FROM tenant_data.offer_mapping m JOIN channel_data.competitor_state cs
             ON cs.tenant_id = m.tenant_id AND cs.channel_account_id = m.channel_account_id AND cs.marketplace = m.marketplace
            AND cs.channel_product_ref = m.channel_product_ref AND cs.condition = m.condition
          WHERE m.tenant_id = $1 AND m.price_write_scope_id = $2 AND m.status <> 'ENDED' LIMIT 1`, [tenantId, writeScopeId]);
      if (!r) return null;
      const snapshot = toSnapshot({ channelAccountId: r.channel_account_id, marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: r.condition }, r.state);
      return { snapshot, source: r.state.source, observedAt: iso(r.state.observedAt) };
    });
  }

  async competitionSummary(tenantId: string, writeScopeId: string): Promise<{ snapshot: CompetitorSnapshot; source: string; observedAt: Instant } | null> {
    if (!UUID_FORM.test(writeScopeId)) return null;
    return inTenant(this.admin('competitionSummary'), tenantId, async (tx) => {
      // Индекс журнала (0086) — товар аккаунта по времени получения. Шаг 115 [Р-240]: сводка Amazon идёт путём решения — принятая, как у снимка сверки; последняя сводка товара
      // не дальше круга опроса от начала индекса: фильтр дешёв и при частых уведомлениях.
      // Журнал хранит состояние, как его назвал снимок (строчными), привязка — заглавными (dbCondition)
      const { rows: [r] } = await tx.query(PgPricingStore.COMPETITION_SUMMARY_SQL, [tenantId, writeScopeId]);
      return r ? { snapshot: r.snapshot as CompetitorSnapshot, source: r.source, observedAt: iso(r.observed_at) } : null;
    });
  }

  async decisionDetail(tenantId: string, decisionId: string): Promise<DecisionDetail | null> {
    // Шаг 67 (тест равенства экранов): номер из адреса не той формы — «не найдено» (404), а не 500 приведения типа в базе
    if (!UUID_FORM.test(decisionId)) return null;
    return inTenant(this.admin('decisionDetail'), tenantId, async (tx) => {
      const { rows: [d] } = await tx.query(`SELECT ${DECISION_COLUMNS} ${DECISION_FROM} WHERE d.tenant_id = $1 AND d.price_decision_id = $2`, [tenantId, decisionId]);
      if (!d) return null;
      const [{ rows: [i] }, { rows: writes }] = await inSequence([
        () => tx.query(`SELECT ${INTENT_COLUMNS} FROM channel_data.price_intent WHERE tenant_id = $1 AND write_scope_id = $2 AND price_intent_id = $3`,
          [tenantId, d.write_scope_id, d.price_intent_id]),
        () => tx.query(`SELECT * FROM (
                    SELECT ${WRITE_HOT_COLUMNS} FROM tenant_data.channel_write w LEFT JOIN channel_data.price_decision d ON d.tenant_id = w.tenant_id AND d.price_decision_id = w.price_decision_id
                     WHERE w.tenant_id = $1 AND w.price_decision_id = $2
                    UNION ALL
                    SELECT ${WRITE_HISTORY_COLUMNS} FROM tenant_data.channel_write_history h LEFT JOIN channel_data.price_decision d ON d.tenant_id = h.tenant_id AND d.price_decision_id = h.price_decision_id
                     WHERE h.tenant_id = $1 AND h.price_decision_id = $2) u ORDER BY version`, [tenantId, decisionId]),
      ]);
      // Шаг 102 [Р-227]: решение в режиме распродажи — строка включения с автором для квитанции
      const clearance = d.clearance_change_id ? (await clearanceChanges(tx, tenantId, { changeId: d.clearance_change_id }))[0] ?? null : null;
      // Шаг 103 [Р-228]: назначение стратегии, действовавшее в момент решения, — «assigned by default rule» в квитанции
      const assignment = (await assignmentRefs(tx, tenantId, [String(d.write_scope_id)], iso(d.decided_at))).get(String(d.write_scope_id)) ?? null;
      return { decision: decisionRow(d), intent: i ? intentRow(i) : null, writes: writes.map(writeRow),
        clearance: clearance && clearance.action === 'ENABLE' ? clearanceRefOf(clearance) : null, assignment };
    });
  }

  async scopeDecisionStats(tenantId: string, writeScopeIds: readonly string[]): Promise<ScopeDecisionStats[]> {
    if (writeScopeIds.length === 0) return [];
    return inTenant(this.admin('scopeDecisionStats'), tenantId, async (tx) => {
      // Только для показанных строк: на каталог целиком этот счёт стоил бы обхода всех решений тенанта [Р-154]
      const { rows } = await tx.query(
        `SELECT s.id AS write_scope_id,
                (SELECT d.price_decision_id FROM channel_data.price_decision d WHERE d.tenant_id = $1 AND d.write_scope_id = s.id ORDER BY d.decided_at DESC, d.price_decision_id DESC LIMIT 1) AS latest_id,
                (SELECT d.decided_at FROM channel_data.price_decision d WHERE d.tenant_id = $1 AND d.write_scope_id = s.id ORDER BY d.decided_at DESC, d.price_decision_id DESC LIMIT 1) AS latest_at,
                -- Шаг 116 [Р-241]: оценки, как плитки: строки, повторы, которые они несут, и повторы открытой строки
                (SELECT count(*) + coalesce(sum(d.repeats_before), 0) FROM channel_data.price_decision d WHERE d.tenant_id = $1 AND d.write_scope_id = s.id)::int
                  + coalesce((SELECT st.repeats FROM tenant_data.price_no_change_state st WHERE st.tenant_id = $1 AND st.write_scope_id = s.id), 0) AS n
           FROM unnest($2::uuid[]) AS s(id)`, [tenantId, [...writeScopeIds]]);
      return rows.map((r) => ({ writeScopeId: r.write_scope_id, latestDecisionId: r.latest_id ?? null, latestDecidedAt: r.latest_at ? iso(r.latest_at) : null, decisions: Number(r.n) }));
    });
  }

  async interventions(tenantId: string, from: Instant, to: Instant, options: { floorShadowOnly?: boolean } = {}): Promise<InterventionSlice> {
    return inTenant(this.admin('interventions'), tenantId, async (tx) => {
      const params = [tenantId, from, to];
      const limit = INTERVENTION_SLICE_LIMIT;
      // Частичные индексы 0117 отсекают «без изменения» и обычные намерения ещё в индексе — обходятся только вмешательства
      const [decisions, intents, ended, rejected, holds, totals] = await inSequence([
        // Свежие первыми и не больше предела: отчёт за 30 суток на живом каталоге иначе тянул бы сотни тысяч слепков
        () => tx.query(`SELECT ${DECISION_COLUMNS} ${DECISION_FROM}
                   WHERE d.tenant_id = $1 AND d.outcome <> 'NO_CHANGE' AND d.decided_at > $2::timestamptz AND d.decided_at <= $3::timestamptz
                   ORDER BY d.decided_at DESC, d.price_decision_id DESC LIMIT ${limit + 1}`, params),
        /**
         * Граница эпизода удержания — по ВСЕМ намерениям единицы окна (оконная функция), наружу идут только намерения на
         * границе. Полный обход намерений окна здесь неизбежен: он и есть определение эпизода; но наружу не уходит
         * девять десятых строк, а окно — три дня горячего буфера.
         */
        () => tx.query(`SELECT * FROM (
                    SELECT ${INTENT_COLUMNS},
                           (rationale -> 'reason' ->> 'code' = 'TARGET_OUTSIDE_BOUNDS_HOLD'
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_MIN_PRICE"}]'::jsonb
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_MAX_PRICE"}]'::jsonb
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_MARGIN_FLOOR"}]'::jsonb
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_CLEARANCE_FLOOR"}]'::jsonb) AS capped,
                           coalesce(lag(rationale -> 'reason' ->> 'code' = 'TARGET_OUTSIDE_BOUNDS_HOLD'
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_MIN_PRICE"}]'::jsonb
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_MAX_PRICE"}]'::jsonb
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_MARGIN_FLOOR"}]'::jsonb
                            OR rationale -> 'explanation' @> '[{"code": "CAPPED_AT_CLEARANCE_FLOOR"}]'::jsonb)
                              OVER (PARTITION BY write_scope_id ORDER BY created_at, price_intent_id), false) AS prev_capped
                      FROM channel_data.price_intent
                     WHERE tenant_id = $1 AND created_at > $2::timestamptz AND created_at <= $3::timestamptz) t
                   WHERE capped ORDER BY created_at LIMIT ${limit + 1}`, params),
        () => tx.query(`SELECT ${WRITE_HISTORY_COLUMNS} FROM tenant_data.channel_write_history h
                   LEFT JOIN channel_data.price_decision d ON d.tenant_id = h.tenant_id AND d.price_decision_id = h.price_decision_id
                   WHERE h.tenant_id = $1 AND h.field = 'PRICE' AND h.end_reason IN ('WRITE_BLOCKED_BY_BOUND_RECHECK', 'PRICING_STOPPED')
                     AND h.created_at > $2::timestamptz AND h.created_at <= $3::timestamptz
                   ORDER BY h.created_at DESC LIMIT ${limit + 1}`, params),
        () => tx.query(`SELECT rejected_snapshot_id, channel_account_id, marketplace, channel_product_ref, condition, source, source_event_id,
                         observed_at, received_at, verdict, reason_code, alarm_class, details, ruleset_version
                    FROM channel_data.rejected_competitor_snapshot
                   WHERE tenant_id = $1 AND received_at > $2::timestamptz AND received_at <= $3::timestamptz ORDER BY received_at DESC LIMIT ${limit + 1}`, params),
        /**
         * Шаг 144: удержания пола — эпизоды той же функцией, что экран тени и письмо; решение строки с наибольшей разницей — по
         * уникальному ключу (тенант, момент намерения, намерение)
         */
        () => tx.query(`SELECT e.write_scope_id, e.currency, e.clearance, e.shadow, e.started_at, e.below_minor, e.kept_minor, e.hold_reason, d.price_decision_id
                    FROM platform.floor_hold_episodes($1, $2::timestamptz, $3::timestamptz, $4) e
                    LEFT JOIN channel_data.price_decision d ON d.tenant_id = $1 AND d.intent_created_at = e.intent_created_at AND d.price_intent_id = e.price_intent_id
                   ORDER BY e.started_at DESC, e.write_scope_id LIMIT ${limit + 1}`, [...params, options.floorShadowOnly === true]),
        () => tx.query(`SELECT savings, events, skus, clearance_events FROM platform.floor_hold_totals($1, $2::timestamptz, $3::timestamptz, $4)`, [...params, options.floorShadowOnly === true]),
      ]);
      const truncated = [decisions.rows, intents.rows, ended.rows, rejected.rows, holds.rows].some((r) => r.length > limit);
      const t = totals.rows[0] ?? {};
      return {
        from, to, truncated,
        decisions: decisions.rows.slice(0, limit).map(decisionRow),
        intents: intents.rows.slice(0, limit).map((r) => ({ ...intentRow(r), episodeStart: r.prev_capped !== true })),
        endedWrites: ended.rows.slice(0, limit).map(writeRow),
        rejectedSnapshots: rejected.rows.slice(0, limit).map(rejectedSnapshotRow),
        floorHolds: holds.rows.slice(0, limit).map((r) => ({
          writeScopeId: r.write_scope_id as string, currency: r.currency as string, clearance: r.clearance === true, shadow: r.shadow === true,
          startedAt: iso(r.started_at) as Instant, belowMinor: Number(r.below_minor), keptMinor: r.kept_minor === null ? null : Number(r.kept_minor),
          holdReason: (r.hold_reason as { code: string; params: Record<string, unknown> } | null) ?? null, decisionId: (r.price_decision_id as string | null) ?? null,
        })),
        floorTotals: {
          savings: ((t.savings ?? []) as Array<{ currency: string; minor: number | string }>).map((x) => ({ currency: x.currency, minor: Number(x.minor) })),
          events: Number(t.events ?? 0), offers: Number(t.skus ?? 0), clearanceEvents: Number(t.clearance_events ?? 0),
        },
      };
    });
  }

  async feedPage(tenantId: string, now: Instant, query: FeedPageQuery): Promise<FeedPage> {
    return inTenant(this.admin('feedPage'), tenantId, async (tx) => {
      // Группы — правилом `feedGroupOf` порта хранилища (память — тем же правилом): удержанное тенью — своя группа (шаг 78)
      const groupSql = `CASE WHEN u.status = 'APPLIED' THEN 'APPLIED' WHEN u.status = 'SHADOW_HELD' THEN 'SHADOW_HELD'
                             WHEN u.status IN (${FEED_IN_FLIGHT_STATUSES.map((x) => `'${x}'`).join(', ')}) THEN 'IN_FLIGHT'
                             WHEN u.status IN (${FEED_NOT_SENT_STATUSES.map((x) => `'${x}'`).join(', ')}) THEN 'NOT_SENT' ELSE 'SUPERSEDED' END`;
      const since = query.since ?? (query.sinceDays ? new Date(Date.parse(now) - query.sinceDays * 86_400_000).toISOString() : null);
      // Шаг 96: верхняя граница окна — конец своего диапазона дат продавца; без неё — до конца ленты
      const until = query.until ?? null;
      const scoped = `WITH u AS (
          SELECT ${WRITE_HOT_COLUMNS}, ${WRITE_AT('w')} AS at FROM tenant_data.channel_write w
            LEFT JOIN channel_data.price_decision d ON d.tenant_id = w.tenant_id AND d.price_decision_id = w.price_decision_id
           WHERE w.tenant_id = $1 AND w.field = 'PRICE' AND ($2::uuid IS NULL OR w.write_scope_id = $2) AND ($3::timestamptz IS NULL OR ${WRITE_AT('w')} >= $3)
             AND ($4::timestamptz IS NULL OR ${WRITE_AT('w')} < $4) AND ($5::uuid[] IS NULL OR w.write_scope_id = ANY($5))
          UNION ALL
          SELECT ${WRITE_HISTORY_COLUMNS}, ${WRITE_AT_HISTORY('h')} FROM tenant_data.channel_write_history h
            LEFT JOIN channel_data.price_decision d ON d.tenant_id = h.tenant_id AND d.price_decision_id = h.price_decision_id
           WHERE h.tenant_id = $1 AND h.field = 'PRICE' AND ($2::uuid IS NULL OR h.write_scope_id = $2) AND ($3::timestamptz IS NULL OR ${WRITE_AT_HISTORY('h')} >= $3)
             AND ($4::timestamptz IS NULL OR ${WRITE_AT_HISTORY('h')} < $4) AND ($5::uuid[] IS NULL OR h.write_scope_id = ANY($5)))`;
      const base: unknown[] = [tenantId, query.writeScopeId ?? null, since, until, query.writeScopeIds ? [...query.writeScopeIds] : null];
      const groups: Record<FeedStatusGroup, number> = { APPLIED: 0, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 0 };
      const [counted, { rows }] = await inSequence([
        () => query.counts === false ? null : tx.query(`${scoped} SELECT ${groupSql} AS g, count(*)::int AS n FROM u GROUP BY 1`, base),
        () => tx.query(`${scoped} SELECT u.* FROM u WHERE ($6::text IS NULL OR ${groupSql} = $6) ORDER BY u.at DESC, u.version DESC LIMIT $7 OFFSET $8`,
          [...base, query.status ?? null, query.limit, query.offset]),
      ]);
      for (const c of counted?.rows ?? []) groups[c.g as FeedStatusGroup] = Number(c.n);
      const total = query.counts === false ? query.offset + rows.length : query.status ? groups[query.status] : Object.values(groups).reduce((a, b) => a + b, 0);
      // Решение и горячее намерение — только для строк страницы
      const decisionIds = [...new Set(rows.map((r) => r.price_decision_id).filter((x): x is string => typeof x === 'string'))];
      const decisions = new Map<string, ConsoleDecisionRow>();
      const currentByIntent = new Map<string, number | null>();
      if (decisionIds.length > 0) {
        const { rows: ds } = await tx.query(`SELECT ${DECISION_COLUMNS} ${DECISION_FROM} WHERE d.tenant_id = $1 AND d.price_decision_id = ANY($2::uuid[])`, [tenantId, decisionIds]);
        for (const d of ds) decisions.set(d.price_decision_id, decisionRow(d));
        const { rows: is } = await tx.query(
          `SELECT i.price_intent_id, i.rationale -> 'currentMinor' AS current FROM channel_data.price_intent i
             JOIN channel_data.price_decision d ON d.tenant_id = i.tenant_id AND d.write_scope_id = i.write_scope_id AND d.price_intent_id = i.price_intent_id
            WHERE i.tenant_id = $1 AND d.price_decision_id = ANY($2::uuid[])`, [tenantId, decisionIds]);
        for (const i of is) currentByIntent.set(i.price_intent_id, i.current === null || i.current === undefined ? null : Number(i.current));
      }
      return {
        items: rows.map((r): FeedPageItem => {
          const decision = r.price_decision_id ? decisions.get(r.price_decision_id) ?? null : null;
          return { write: writeRow(r), decision, intentCurrentMinor: decision ? currentByIntent.get(decision.intentId) ?? null : null, at: iso(r.at) as Instant };
        }),
        total, counts: groups,
      };
    });
  }

  async auditRecent(tenantId: string, limit: number): Promise<ConsoleAuditRow[]> {
    return inTenant(this.admin('auditRecent'), tenantId, async (tx) => {
      // Остановки в журнале аудита [Р-76]: время действия — из события, роль — в момент действия; свежие первыми, не весь журнал.
      // Шаг 88 [Р-213]: и смены ролей — второй частью: у остановок свой частичный индекс (0117), смены ролей редки и берутся по
      // индексу сущности; чья роль сменилась — адрес участника, кто сменил — роль автора
      const { rows } = await tx.query(
        `SELECT * FROM (
           (SELECT e.action, e.actor_type, e.actor_membership_id, e.entity_type, e.entity_id, e.changes, e.recorded_at, e.audit_event_id,
                   NULL::text AS actor_role, NULL::text AS member_email, NULL::text AS member_name
              FROM audit.audit_event e
             WHERE e.tenant_id = $1 AND e.entity_type IN ('price_stop', 'pricing_halt')
             ORDER BY e.changes ->> 'at' DESC, e.recorded_at DESC, e.audit_event_id DESC LIMIT $2)
           UNION ALL
           (SELECT e.action, e.actor_type, e.actor_membership_id, e.entity_type, e.entity_id, e.changes, e.recorded_at, e.audit_event_id,
                   am.role AS actor_role, u.email AS member_email, u.display_name AS member_name
              FROM audit.audit_event e
              LEFT JOIN tenant_data.membership am ON am.tenant_id = e.tenant_id AND am.membership_id = e.actor_membership_id
              LEFT JOIN tenant_data.membership tm ON tm.tenant_id = e.tenant_id AND tm.membership_id = e.entity_id
              LEFT JOIN platform.app_user u ON u.user_id = tm.user_id
             WHERE e.tenant_id = $1 AND e.entity_type = 'membership' AND e.action = 'membership.role_changed'
             ORDER BY e.changes ->> 'at' DESC, e.recorded_at DESC, e.audit_event_id DESC LIMIT $2)
           UNION ALL
           -- Шаг 89: события канала — Walmart снял предложение с публикации; предложение называется названием продавца или SKU
           (SELECT 'channel.offer_unpublished', 'SYSTEM', NULL::uuid, 'offer_pricing_health', h.offer_pricing_health_id,
                   jsonb_build_object('at', h.event_time, 'channel', h.channel,
                                      'channelAccountId', h.channel_account_id, 'marketplace', h.marketplace,
                                      'offerName', coalesce(p.title, om.external_sku, h.channel_product_ref),
                                      'elsewhereMinor', h.competitive_price_threshold_minor, 'currency', h.currency),
                   h.recorded_at, h.offer_pricing_health_id, NULL::text, NULL::text, NULL::text
              FROM channel_data.offer_pricing_health h
              LEFT JOIN tenant_data.offer_mapping om ON om.tenant_id = h.tenant_id AND om.channel_account_id = h.channel_account_id
                                                     AND om.marketplace = h.marketplace AND om.channel_product_ref = h.channel_product_ref AND om.status = 'ACTIVE'
              LEFT JOIN tenant_data.product p ON p.tenant_id = om.tenant_id AND p.product_id = om.product_id
             WHERE h.tenant_id = $1 AND h.issue_type = 'WALMART_UNPUBLISHED_UNCOMPETITIVE_PRICE'
             ORDER BY h.event_time DESC, h.recorded_at DESC LIMIT $2)
         ) a ORDER BY a.changes ->> 'at' DESC, a.recorded_at DESC, a.audit_event_id DESC LIMIT $2`, [tenantId, limit]);
      return rows.map(auditRow);
    });
  }

  /**
   * Шаг 104 [Р-229]: журнал аудита Stop pricing за период по времени действия — страница и итог. Те же три источника и тот же порядок,
   * что у `auditRecent`; период считается по времени действия (у события канала — времени события)
   */
  async auditPage(tenantId: string, query: { since?: Instant; until?: Instant; offset: number; limit: number }): Promise<{ items: ConsoleAuditRow[]; total: number }> {
    return inTenant(this.admin('auditPage'), tenantId, async (tx) => {
      const union = `SELECT * FROM (
           (SELECT e.action, e.actor_type, e.actor_membership_id, e.entity_type, e.entity_id, e.changes, e.recorded_at, e.audit_event_id,
                   NULL::text AS actor_role, NULL::text AS member_email, NULL::text AS member_name,
                   (e.changes ->> 'at')::timestamptz AS at_ts
              FROM audit.audit_event e
             WHERE e.tenant_id = $1 AND e.entity_type IN ('price_stop', 'pricing_halt')
            )
           UNION ALL
           (SELECT e.action, e.actor_type, e.actor_membership_id, e.entity_type, e.entity_id, e.changes, e.recorded_at, e.audit_event_id,
                   am.role AS actor_role, u.email AS member_email, u.display_name AS member_name,
                   (e.changes ->> 'at')::timestamptz AS at_ts
              FROM audit.audit_event e
              LEFT JOIN tenant_data.membership am ON am.tenant_id = e.tenant_id AND am.membership_id = e.actor_membership_id
              LEFT JOIN tenant_data.membership tm ON tm.tenant_id = e.tenant_id AND tm.membership_id = e.entity_id
              LEFT JOIN platform.app_user u ON u.user_id = tm.user_id
             WHERE e.tenant_id = $1 AND e.entity_type = 'membership' AND e.action = 'membership.role_changed'
            )
           UNION ALL
           -- Шаг 89: события канала — Walmart снял предложение с публикации; предложение называется названием продавца или SKU
           (SELECT 'channel.offer_unpublished', 'SYSTEM', NULL::uuid, 'offer_pricing_health', h.offer_pricing_health_id,
                   jsonb_build_object('at', h.event_time, 'channel', h.channel,
                                      'channelAccountId', h.channel_account_id, 'marketplace', h.marketplace,
                                      'offerName', coalesce(p.title, om.external_sku, h.channel_product_ref),
                                      'elsewhereMinor', h.competitive_price_threshold_minor, 'currency', h.currency),
                   h.recorded_at, h.offer_pricing_health_id, NULL::text, NULL::text, NULL::text, h.event_time
              FROM channel_data.offer_pricing_health h
              LEFT JOIN tenant_data.offer_mapping om ON om.tenant_id = h.tenant_id AND om.channel_account_id = h.channel_account_id
                                                     AND om.marketplace = h.marketplace AND om.channel_product_ref = h.channel_product_ref AND om.status = 'ACTIVE'
              LEFT JOIN tenant_data.product p ON p.tenant_id = om.tenant_id AND p.product_id = om.product_id
             WHERE h.tenant_id = $1 AND h.issue_type = 'WALMART_UNPUBLISHED_UNCOMPETITIVE_PRICE'
            )
         ) a WHERE ($2::timestamptz IS NULL OR a.at_ts >= $2::timestamptz) AND ($3::timestamptz IS NULL OR a.at_ts < $3::timestamptz)`;
      const args = [tenantId, query.since ?? null, query.until ?? null];
      const { rows: [c] } = await tx.query(`SELECT count(*)::int AS n FROM (${union}) w`, args);
      const { rows } = await tx.query(`${union} ORDER BY a.changes ->> 'at' DESC, a.recorded_at DESC, a.audit_event_id DESC OFFSET $4 LIMIT $5`,
        [...args, Math.max(0, query.offset), Math.max(1, query.limit)]);
      return { items: rows.map(auditRow), total: Number(c.n) };
    });
  }

  /**
   * Шаг 88 [Р-213]: смена роли участника — административная запись человека. Кто может, проверяет база (`membership_role_change_guard`:
   * другой действующий владелец или администратор, второй фактор, роль владельца — только владелец), событие с прежней и новой ролью
   * пишет триггер аудита (0058). Одна роль на человека: роль — один столбец членства, новая заменяет прежнюю
   */
  async changeMemberRole(tenantId: string, membershipId: string, role: MemberRole, actor: { userId: string; mfa: boolean }): Promise<MemberRoleChangeResult> {
    try {
      return await inTenant(this.admin('changeMemberRole'), tenantId, async (tx) => {
        const { rows: [m] } = await tx.query(`SELECT role FROM tenant_data.membership WHERE tenant_id = $1 AND membership_id = $2 AND status <> 'REVOKED'`, [tenantId, membershipId]);
        if (!m) return { status: 'NOT_FOUND' as const };
        if (m.role === role) return { status: 'UNCHANGED' as const };
        await tx.query(`UPDATE tenant_data.membership SET role = $3 WHERE tenant_id = $1 AND membership_id = $2`, [tenantId, membershipId, role]);
        return { status: 'CHANGED' as const };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/requires a second factor/.test(message)) return { status: 'MFA_REQUIRED' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  async worldCounters(tenantId: string, now: Instant): Promise<WorldCounters> {
    return inTenant(this.admin('worldCounters'), tenantId, async (tx) => {
      const { rows: [r] } = await tx.query(
        `SELECT (SELECT count(*) FROM tenant_data.write_scope s WHERE s.tenant_id = $1 AND s.field = 'PRICE' AND s.status <> 'RETIRED')::int AS scopes,
                (SELECT count(*) + coalesce(sum(d.repeats_before), 0) FROM channel_data.price_decision d WHERE d.tenant_id = $1 AND d.decided_at > $2::timestamptz - interval '1 day')::int
                  + (SELECT coalesce(sum(st.repeats), 0)::int FROM tenant_data.price_no_change_state st WHERE st.tenant_id = $1 AND st.last_evaluated_at > $2::timestamptz - interval '1 day') AS decisions_day,
                (SELECT count(*) FROM channel_data.price_decision d WHERE d.tenant_id = $1 AND d.outcome <> 'NO_CHANGE' AND d.decided_at > $2::timestamptz - interval '7 days')::int AS interventions_week,
                (SELECT count(*) FROM tenant_data.price_stop p WHERE p.tenant_id = $1 AND p.released_at IS NULL)::int AS stops,
                (SELECT count(*) FROM channel_data.pricing_halt h WHERE h.tenant_id = $1 AND h.released_at IS NULL)::int AS halts,
                (SELECT demo FROM tenant_data.tenant t WHERE t.tenant_id = $1) AS demo,
                ${EU_STOREFRONTS_SQL('$1')} AS eu`, [tenantId, now]);
      return { scopes: Number(r!.scopes), decisionsLastDay: Number(r!.decisions_day), interventionsLastWeek: Number(r!.interventions_week),
        activeStops: Number(r!.stops), activeHalts: Number(r!.halts), demo: r!.demo === true, euStorefronts: r!.eu === true };
    });
  }

  /**
   * Р-182 (шаг 45): список миров пользователя агентства — счётчики ВСЕХ его тенантов одним обращением к базе. Контекст
   * тенанта по-прежнему свой у каждого запроса (RLS не ослаблен): один текст из пар «контекст тенанта; счётчики» в одной
   * транзакции. Значения идут в текст литералами, поэтому идентификаторы и время проверяются здесь же. До Р-182 список из
   * 50 тенантов стоил 452 обращения.
   */
  async worldSummaries(tenantIds: readonly string[], now: Instant): Promise<Map<string, WorldCounters & { awaitingAccess: number; locale: 'de' | 'en' | 'es' | 'fr'; timeZone: string }>> {
    const out = new Map<string, WorldCounters & { awaitingAccess: number; locale: 'de' | 'en' | 'es' | 'fr'; timeZone: string }>();
    if (tenantIds.length === 0) return out;
    if (!tenantIds.every((t) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t))) throw new Error('tenant ids must be UUIDs');
    const at = new Date(now);
    if (Number.isNaN(at.getTime())) throw new Error('now must be an instant');
    const iso = at.toISOString();
    const statements = tenantIds.map((t) => `SELECT set_config('app.tenant_id', '${t}', true);
      SELECT '${t}'::uuid AS tenant_id,
             (SELECT count(*) FROM tenant_data.write_scope s WHERE s.tenant_id = '${t}' AND s.field = 'PRICE' AND s.status <> 'RETIRED')::int AS scopes,
             (SELECT count(*) + coalesce(sum(d.repeats_before), 0) FROM channel_data.price_decision d WHERE d.tenant_id = '${t}' AND d.decided_at > '${iso}'::timestamptz - interval '1 day')::int
               + (SELECT coalesce(sum(st.repeats), 0)::int FROM tenant_data.price_no_change_state st WHERE st.tenant_id = '${t}' AND st.last_evaluated_at > '${iso}'::timestamptz - interval '1 day') AS decisions_day,
             (SELECT count(*) FROM channel_data.price_decision d WHERE d.tenant_id = '${t}' AND d.outcome <> 'NO_CHANGE' AND d.decided_at > '${iso}'::timestamptz - interval '7 days')::int AS interventions_week,
             (SELECT count(*) FROM tenant_data.price_stop p WHERE p.tenant_id = '${t}' AND p.released_at IS NULL)::int AS stops,
             (SELECT count(*) FROM channel_data.pricing_halt h WHERE h.tenant_id = '${t}' AND h.released_at IS NULL)::int AS halts,
             (SELECT demo FROM tenant_data.tenant x WHERE x.tenant_id = '${t}') AS demo,
             (SELECT count(*) FROM tenant_data.channel_account a WHERE a.tenant_id = '${t}' AND a.disconnected_at IS NULL AND a.auth_status = 'AWAITING_ACCESS')::int AS awaiting,
             ${EU_STOREFRONTS_SQL(`'${t}'`)} AS eu,
             -- Шаг 69 (K1, K4): язык и пояс показа тенанта — оболочка консоли переключается на них в его мире
             (SELECT x.locale FROM tenant_data.tenant x WHERE x.tenant_id = '${t}') AS locale, tenant_data.display_time_zone('${t}') AS tz;`);
    const client = await this.admin('worldSummaries').connect();
    try {
      const results = await client.query(`BEGIN READ ONLY; ${statements.join('\n')} COMMIT;`) as unknown as Array<{ rows: Row[] }>;
      for (const result of results) {
        const r = result.rows?.[0];
        if (!r || r.tenant_id === undefined) continue;
        out.set(r.tenant_id as string, {
          scopes: Number(r.scopes), decisionsLastDay: Number(r.decisions_day), interventionsLastWeek: Number(r.interventions_week),
          activeStops: Number(r.stops), activeHalts: Number(r.halts), demo: r.demo === true, awaitingAccess: Number(r.awaiting), euStorefronts: r.eu === true,
          locale: r.locale === 'en' ? 'en' : 'de', timeZone: String(r.tz ?? 'UTC'),
        });
      }
      return out;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private static haltInfo(r: Row): HaltInfo {
    return {
      haltId: r.pricing_halt_id, channelAccountId: r.channel_account_id, marketplace: r.marketplace, reasonCode: r.reason_code,
      haltedAt: r.halted_at, reviewWindowSeconds: r.review_window_seconds, nextReviewAt: r.next_review_at,
    };
  }

  private static readonly HALT_COLUMNS = `pricing_halt_id, channel_account_id, marketplace, reason_code, halted_at, next_review_at,
    extract(epoch FROM review_window)::int AS review_window_seconds`;

  async listDueHalts(tenantId: string, channelAccountId: string, now: Instant): Promise<HaltInfo[]> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT ${PgPricingStore.HALT_COLUMNS} FROM channel_data.pricing_halt
          WHERE tenant_id = $1 AND channel_account_id = $2 AND released_at IS NULL AND next_review_at <= $3
            -- Р-52: выборкой проверяется только остановка по массовому сдвигу; ручную снимает только человек
            AND reason_code = 'CHANNEL_MASS_SHIFT'
          ORDER BY next_review_at`,
        [tenantId, channelAccountId, now],
      );
      return rows.map(PgPricingStore.haltInfo);
    });
  }

  async getHalt(tenantId: string, haltId: string): Promise<HaltInfo | null> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT ${PgPricingStore.HALT_COLUMNS} FROM channel_data.pricing_halt WHERE tenant_id = $1 AND pricing_halt_id = $2 AND released_at IS NULL`,
        [tenantId, haltId],
      );
      return rows[0] ? PgPricingStore.haltInfo(rows[0]) : null;
    });
  }

  /** Р-121: проверка потери уведомления — в транзакции снимка (фиксация оценки или снимок только для сверки) */
  private static async insertLossCheck(tx: Tx, tenantId: string, c: NotificationLossCheck): Promise<void> {
    await tx.query(
      `INSERT INTO channel_data.notification_loss_check (tenant_id, channel_account_id, channel, marketplace, channel_product_ref, condition, compared,
                                                         held_observed_at, held_minor, poll_snapshot_id, poll_observed_at, poll_minor, currency, due_at)
       SELECT $1, a.channel_account_id, a.channel, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
         FROM tenant_data.channel_account a WHERE a.tenant_id = $1 AND a.channel_account_id = $2`,
      [tenantId, c.channelAccountId, c.marketplace, c.channelProductRef, c.condition, c.compared, c.heldObservedAt, c.heldMinor, c.pollSnapshotId,
        c.pollObservedAt, c.pollMinor, c.currency, c.dueAt]);
  }

  /**
   * Шаг 97 [Р-220]: отрезок держателя Buy Box — продлевается тем же держателем и продавцом без дыры длиннее горизонта, иначе открывается
   * новый; более старый снимок отрезков не трогает (как проекцию снимка). Горизонт — самый редкий ярус опроса раз в сутки (Р-47). Шаг 109
   * [Р-235]: то же правило у снимка сверки, называющего держателя большинством просмотров
   */
  private static async writeBuyboxSpan(tx: Tx, tenantId: string, key: ProductKey, condition: string, observedAt: Instant, h: BuyboxHolderObservation): Promise<void> {
    await tx.query(
      `WITH last AS (
         SELECT b.buybox_span_id, b.holder, b.winner_seller_ref, b.last_seen_at FROM channel_data.buybox_span b
          WHERE b.tenant_id = $1 AND b.channel_account_id = $2 AND b.marketplace = $3 AND b.channel_product_ref = $4 AND b.condition = $5
          ORDER BY b.started_at DESC LIMIT 1 FOR UPDATE),
       ext AS (
         UPDATE channel_data.buybox_span b SET last_seen_at = $6, snapshots = b.snapshots + 1 FROM last
          WHERE b.tenant_id = $1 AND b.buybox_span_id = last.buybox_span_id AND last.holder = $7 AND last.winner_seller_ref IS NOT DISTINCT FROM $8
            AND $6::timestamptz >= last.last_seen_at AND $6::timestamptz - last.last_seen_at <= interval '${BUYBOX_SPAN_HORIZON_HOURS} hours'
          RETURNING 1)
       INSERT INTO channel_data.buybox_span (tenant_id, channel_account_id, marketplace, channel_product_ref, condition, holder, winner_seller_ref, started_at, last_seen_at)
       SELECT $1, $2, $3, $4, $5, $7, $8, $6, $6
        WHERE NOT EXISTS (SELECT 1 FROM ext) AND NOT EXISTS (SELECT 1 FROM last WHERE $6::timestamptz < last.last_seen_at)`,
      [tenantId, key.channelAccountId, key.marketplace, key.channelProductRef, condition, observedAt, h.holder,
       h.holder === 'OTHER' ? h.sellerRef?.slice(0, 200) ?? null : null],
    );
  }

  async recordReconciliationSnapshot(tenantId: string, entry: { channelAccountId: string; competitorSnapshotId: string; snapshot: CompetitorSnapshot; receivedAt: Instant;
    lossCheck?: NotificationLossCheck; buyboxHolder?: BuyboxHolderObservation }): Promise<void> {
    const { snapshot } = entry;
    await this.tx(tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO channel_data.competitor_snapshot_log (tenant_id, competitor_snapshot_id, received_at, observed_at, channel_account_id, channel, marketplace,
                                                          channel_product_ref, condition, source, source_event_id, sanity_verdict, delivery, snapshot)
         SELECT $1, $2, $3, $4, a.channel_account_id, a.channel, $6, $7, $8, $9, $10, 'RECONCILIATION', 'POLL', $11::jsonb
           FROM tenant_data.channel_account a WHERE a.tenant_id = $1 AND a.channel_account_id = $5`,
        [tenantId, entry.competitorSnapshotId, entry.receivedAt, snapshot.observedAt, entry.channelAccountId, snapshot.marketplace, snapshot.channelProductRef,
          snapshot.condition, snapshot.source, snapshot.sourceEventId ?? null, JSON.stringify(snapshot)]);
      if (entry.lossCheck) await PgPricingStore.insertLossCheck(tx, tenantId, entry.lossCheck);
      if (entry.buyboxHolder) {
        await PgPricingStore.writeBuyboxSpan(tx, tenantId, { channelAccountId: entry.channelAccountId, marketplace: snapshot.marketplace, channelProductRef: snapshot.channelProductRef,
          condition: snapshot.condition }, dbCondition(snapshot.condition), snapshot.observedAt, entry.buyboxHolder);
      }
    });
  }

  async heldCompetitorState(tenantId: string, key: ProductKey): Promise<{ observedAt: Instant; buyboxMinor: number | null; lowestMinor: number | null } | null> {
    return this.tx(tenantId, async (tx) => {
      const { rows: [r] } = await tx.query(
        `SELECT cs.observed_at, cs.buybox_amount_minor,
                (SELECT min((o->'price'->>'amountMinor')::bigint) FROM jsonb_array_elements(cs.offers) o WHERE NOT coalesce((o->>'isSelf')::boolean, false)) AS lowest
           FROM channel_data.competitor_state cs
          WHERE cs.tenant_id = $1 AND cs.channel_account_id = $2 AND cs.marketplace = $3 AND cs.channel_product_ref = $4 AND cs.condition = $5`,
        [tenantId, key.channelAccountId, key.marketplace, key.channelProductRef, dbCondition(key.condition)]);
      return r ? { observedAt: iso(r.observed_at), buyboxMinor: r.buybox_amount_minor === null ? null : Number(r.buybox_amount_minor), lowestMinor: r.lowest === null ? null : Number(r.lowest) } : null;
    });
  }

  async reviewNotificationLoss(tenantId: string, channelAccountId: string, at: Instant): Promise<NotificationLossVerdict[]> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query('SELECT * FROM channel_data.review_notification_loss($1, $2, $3)', [tenantId, channelAccountId, at]);
      return rows.map((r): NotificationLossVerdict => ({
        checkId: r.notification_loss_check_id, verdict: r.verdict, marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: r.condition,
        pollObservedAt: iso(r.poll_observed_at),
      }));
    });
  }

  async pickRotationWindow(tenantId: string, channelAccountId: string, size: number, cycle: number): Promise<{ queries: CompetitorQuery[]; total: number; competitive: number; requested: CompetitorQuery[] }> {
    return this.tx(tenantId, async (tx) => {
      /**
       * Офферы аккаунта с товаром канала. Шаг 55 (OQ-241): первыми — те, чья ПОСЛЕДНЯЯ СВЕРКА давнее (`competitor_poll_state`, её ставит
       * сама сверка; никогда не сверенные — первыми, отказавшие остаются давними). Не давность уведомления: оффер с частыми уведомлениями
       * тогда не сверялся бы часами (живой прогон планировщика: 228 минут), а круг — страховка как раз от потерянных уведомлений.
       * При равной давности — окно круга, как в памяти (`prioritizedWindow`, шаг 117)
       */
      /**
       * Шаг 117 (P0-16): товар конкурентный, если хоть одно его предложение ведёт движок стратегией из данных конкурентов (тот же признак, что у выборки снятия
       * остановки, шаг 26); окно — `prioritizedWindow`, одинаково в памяти и на PostgreSQL
       */
      const { rows } = await tx.query(
        `SELECT m.marketplace, m.channel_product_ref, m.condition, max(ps.last_polled_at) AS last_seen, max(ps.read_requested_at) AS requested_at,
                coalesce(bool_or(s.pricing_mode = 'ENGINE' AND st.type = ANY ($3::text[])), false) AS competitive
           FROM tenant_data.offer_mapping m
           LEFT JOIN channel_data.competitor_poll_state ps ON ps.tenant_id = m.tenant_id AND ps.channel_account_id = m.channel_account_id
                -- Ревью шага 55, находка 1: отметку ставит markPolled условием порта (нижний регистр), предложение хранит его верхним
                AND ps.marketplace = m.marketplace AND ps.channel_product_ref = m.channel_product_ref AND ps.condition = lower(m.condition)
           LEFT JOIN tenant_data.write_scope s ON s.tenant_id = m.tenant_id AND s.write_scope_id = m.price_write_scope_id
           LEFT JOIN tenant_data.pricing_strategy st
             ON st.tenant_id = s.tenant_id AND st.pricing_strategy_id = s.pricing_strategy_id AND st.version = s.pricing_strategy_version
          WHERE m.tenant_id = $1 AND m.channel_account_id = $2 AND m.status <> 'ENDED' AND m.channel_product_ref IS NOT NULL
          GROUP BY m.marketplace, m.channel_product_ref, m.condition`, [tenantId, channelAccountId, COMPETITOR_RULES]);
      const items = rows.map((r) => ({
        query: { marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: portCondition(r.condition) },
        lastSeenMs: r.last_seen ? Date.parse(r.last_seen instanceof Date ? r.last_seen.toISOString() : String(r.last_seen)) : null,
        competitive: r.competitive === true,
        requestedMs: r.requested_at ? Date.parse(r.requested_at instanceof Date ? r.requested_at.toISOString() : String(r.requested_at)) : null,
      }));
      // Шаг 195.3 (P0-15) [Р-259]: товары с запросом чтения — первыми, не больше половины окна; одинаково в памяти и на PostgreSQL
      const window = requestedFirstWindow(items, size, cycle);
      return { queries: window.queries, requested: window.requested, total: items.length, competitive: items.filter((x) => x.competitive).length };
    });
  }

  async listFloorRaiseScopes(tenantId: string, channelAccountId: string, now: Instant, limit: number): Promise<FloorRaiseCandidate[]> {
    return this.tx(tenantId, async (tx) => {
      // Запросы, поставленные базой (0180), — по ключу таблицы; лестницы — ступени тенанта за сутки по частичному индексу
      // price_decision_ladder_idx, у которых последнее решение единицы — ступень и записи в полёте нет
      const { rows } = await tx.query(
        // Время запроса — текстом с микросекундами: забор сравнивает «не новее прочитанного», а дата JS их теряет
        `SELECT r.write_scope_id, r.reason AS after, to_char(r.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS requested_at
           FROM tenant_data.floor_raise_request r
           JOIN tenant_data.write_scope s ON s.tenant_id = r.tenant_id AND s.write_scope_id = r.write_scope_id
          WHERE r.tenant_id = $1 AND s.channel_account_id = $2 AND s.pricing_mode = 'ENGINE' AND s.status = 'ACTIVE' AND ${FLOOR_RAISE_NOT_HELD}
         UNION ALL
         SELECT l.write_scope_id, NULL, NULL
           FROM (SELECT DISTINCT d.write_scope_id FROM channel_data.price_decision d
                  WHERE d.tenant_id = $1 AND d.ladder_from_minor IS NOT NULL AND d.decided_at > $3::timestamptz - interval '1 day') l
           JOIN tenant_data.write_scope s ON s.tenant_id = $1 AND s.write_scope_id = l.write_scope_id
           JOIN tenant_data.write_scope_sync_state ss ON ss.tenant_id = s.tenant_id AND ss.write_scope_id = s.write_scope_id
           -- Шаг 74: последнее одобренное ИЗМЕНЕНИЕ — ступень (за ним бывают «без изменения» паузы лестницы, Р-212)
           JOIN LATERAL (SELECT d.ladder_from_minor FROM channel_data.price_decision d
                          WHERE d.tenant_id = s.tenant_id AND d.write_scope_id = s.write_scope_id AND d.intent_class = 'CHANGED' AND d.outcome = 'APPROVED'
                          ORDER BY d.decided_at DESC LIMIT 1) last ON last.ladder_from_minor IS NOT NULL
          WHERE s.channel_account_id = $2 AND s.pricing_mode = 'ENGINE' AND s.status = 'ACTIVE' AND ss.in_flight_write_id IS NULL AND ${FLOOR_RAISE_NOT_HELD}
            -- В тени цена на витрине не движется: продолжать лестницу нечего, и каждый заход давал бы «уже предложено»
            AND EXISTS (SELECT 1 FROM tenant_data.channel_account ca
                         WHERE ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id AND ca.write_mode = 'LIVE')
          -- Продолжения лестниц — первыми: их немного, а очередь запросов (курс, гардрейл тенанта) бывает больше предела захода (ревью шага 74)
          ORDER BY 3 NULLS FIRST, 1 LIMIT $4`,
        [tenantId, channelAccountId, now, Math.max(0, limit)]);
      return rows.map((r) => ({ writeScopeId: String(r.write_scope_id), after: r.after ?? null, requestedAt: r.requested_at ?? null }));
    });
  }

  async requestFloorRaiseForPlatformInputs(tenantId: string, channelAccountId: string, now: Instant): Promise<number> {
    // Р-211: запросы по курсу ЕЦБ и НДС по умолчанию ставит функция базы в границе тенанта (0182); отметка аккаунта — у неё
    return this.tx(tenantId, async (tx) => Number((await tx.query(
      'SELECT tenant_data.request_floor_raise_for_platform_inputs($1, $2) AS n', [channelAccountId, now])).rows[0].n));
  }

  async consumeFloorRaise(tenantId: string, writeScopeId: string, after: FloorRaiseAfter, requestedAt: Instant): Promise<void> {
    await this.tx(tenantId, async (tx) => {
      await tx.query(`DELETE FROM tenant_data.floor_raise_request WHERE tenant_id = $1 AND write_scope_id = $2 AND reason = $3 AND requested_at <= $4::timestamptz`,
        [tenantId, writeScopeId, after, requestedAt]);
    });
  }

  async listScheduledScopes(tenantId: string, channelAccountId: string, now: Instant, limit: number, creepPaceSeconds = DEFAULT_SCHEDULED_RECOMPUTE_SECONDS): Promise<string[]> {
    return this.tx(tenantId, async (tx) => {
      // Стратегии без данных конкурентов — как strategy_unmet без требований (0082): фиксированная и маржинальная. Должна единица без
      // решения за 24 часа; последнее решение — по индексу price_decision_scope_time_idx (tenant, write_scope, decided_at DESC), новый не нужен
      const { rows } = await tx.query(
        `SELECT s.write_scope_id FROM tenant_data.write_scope s
           JOIN tenant_data.pricing_strategy ps
             ON ps.tenant_id = s.tenant_id AND ps.pricing_strategy_id = s.pricing_strategy_id AND ps.version = s.pricing_strategy_version
           LEFT JOIN LATERAL (SELECT d.decided_at, d.price_decision_id, d.outcome, d.no_change_reason FROM channel_data.price_decision d
                               WHERE d.tenant_id = s.tenant_id AND d.write_scope_id = s.write_scope_id
                               ORDER BY d.decided_at DESC LIMIT 1) last ON true
           -- Шаг 116 [Р-241]: повтор строки не пишет: таймер подъёма считает от последней ПРОВЕРКИ, а не от последней строки журнала
           LEFT JOIN tenant_data.price_no_change_state checked ON checked.tenant_id = s.tenant_id AND checked.write_scope_id = s.write_scope_id
          WHERE s.tenant_id = $1 AND s.channel_account_id = $2 AND s.field = 'PRICE' AND s.pricing_mode = 'ENGINE' AND s.status = 'ACTIVE'
            AND (
            /**
             * Шаг 97 [Р-219]: подъём «Win the Buy Box» — таймер ступени: единица с включённым подъёмом, у которой Buy Box наш по последнему
             * принятому снимку и решения не было дольше периода планового пересчёта. Без таймера ступень ждала бы нового снимка
             */
            (ps.type = 'WIN_BUYBOX' AND coalesce((ps.params ->> 'creepUp')::boolean, false)
             AND (last.decided_at IS NULL OR greatest(last.decided_at, checked.last_evaluated_at) <= $3::timestamptz - make_interval(secs => $5))
             /**
              * Ревью шага 97, находка (в1): только когда ступень возможна — иначе решение «без изменения» раз в период без конца. Аккаунт в
              * бою (в тени предложение удерживается и повторяется, как у лестницы); последнее решение — изменение цены или ожидание темпа и
              * паузы, а не максимум, отказ или удержание; не внутри паузы после шага назад (CREEP_PAUSE_PERIODS периодов)
              */
             AND EXISTS (SELECT 1 FROM tenant_data.channel_account ca
                          WHERE ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id AND ca.write_mode = 'LIVE')
             AND (last.outcome IS NULL OR last.outcome = 'APPROVED' OR (last.outcome = 'NO_CHANGE' AND last.no_change_reason IN ('CREEP_PACED', 'CREEP_PAUSED')))
             AND NOT EXISTS (SELECT 1 FROM channel_data.price_intent i
                               JOIN channel_data.price_decision d ON d.tenant_id = i.tenant_id AND d.intent_created_at = i.created_at AND d.price_intent_id = i.price_intent_id
                              WHERE i.tenant_id = s.tenant_id AND i.write_scope_id = s.write_scope_id AND i.rule_code = 'WIN_BUYBOX' AND d.outcome = 'APPROVED'
                                AND i.created_at > $3::timestamptz - make_interval(secs => $5 * $6) AND i.created_at <= $3::timestamptz
                                AND EXISTS (SELECT 1 FROM jsonb_array_elements(i.rationale -> 'explanation') x WHERE x ->> 'code' = 'CREEP_STEP_BACK'))
             AND EXISTS (SELECT 1 FROM tenant_data.offer_mapping om JOIN channel_data.competitor_state cs
                           ON cs.tenant_id = om.tenant_id AND cs.channel_account_id = om.channel_account_id AND cs.marketplace = om.marketplace
                          AND cs.channel_product_ref = om.channel_product_ref AND cs.condition = om.condition
                          WHERE om.tenant_id = s.tenant_id AND om.price_write_scope_id = s.write_scope_id AND om.status <> 'ENDED' AND cs.buybox_is_self
                            -- ревью шага 97 и решение владельца после 97.1: ступень вверх — по снимку не старше двух периодов, со старым движок
                            -- не оценивает, и заход был бы впустую
                            AND cs.observed_at >= $3::timestamptz - make_interval(secs => $5 * $7)))
            OR ps.type IN ('FIXED', 'TARGET_MARGIN')
            AND (last.decided_at IS NULL OR last.decided_at < $3::timestamptz - interval '24 hours'
                 -- Шаг 53: запись цены упёрлась в бюджет, и он обновился — единица должна сразу, а не через сутки от прошлого решения
                 OR EXISTS (${priceBudgetExhaustedSql({ tenant: 's.tenant_id', scope: 's.write_scope_id', now: '$3::timestamptz',
                      today: `SELECT ($3::timestamptz AT TIME ZONE m.time_zone)::date FROM tenant_data.offer_mapping om JOIN platform.marketplace m ON m.channel = s.channel AND m.marketplace = om.marketplace
                               WHERE om.tenant_id = s.tenant_id AND om.price_write_scope_id = s.write_scope_id AND m.time_zone IS NOT NULL ORDER BY om.created_at LIMIT 1`,
                      renewed: true,
                      // Ревью шага 53, находка 7: после обновления бюджета единица должна ОДИН раз — пока решения после отказа не было; иначе
                      // единица без новой версии (NO_OP, пропуск) выбиралась бы каждым заходом и первой, занимая предел
                      // Ревью шага 55, находка 8: «решения после отказа не было» — ПОСЛЕДНЕЕ решение единицы и есть то, что породило упёршуюся
                      // запись (сравнение по идентичности, а не по времени решения против времени завершения записи — это часы разных процессов)
                      extra: '(last.price_decision_id IS NULL OR h.price_decision_id IS NULL OR last.price_decision_id = h.price_decision_id)' })})
                 /**
                  * Шаг 64 (живой прогон продавца из США): последнее решение удержано ТЕНЬЮ, а аккаунт уже в бою — единица должна сразу. Иначе
                  * после перевода в бой цена канала без данных конкурентов (eBay) уходила бы только через сутки от теневого решения
                  */
                 OR (EXISTS (SELECT 1 FROM tenant_data.channel_account ca
                              WHERE ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id AND ca.write_mode = 'LIVE')
                     AND EXISTS (SELECT 1 FROM tenant_data.channel_write_history sh
                                  WHERE sh.tenant_id = s.tenant_id AND sh.price_decision_id = last.price_decision_id AND sh.final_status = 'SHADOW_HELD'))))
          ORDER BY last.decided_at ASC NULLS FIRST, s.write_scope_id
          LIMIT $4`, [tenantId, channelAccountId, now, Math.max(0, limit), creepPaceSeconds, CREEP_PAUSE_PERIODS, CREEP_STALE_PERIODS]);
      return rows.map((r) => r.write_scope_id as string);
    });
  }

  async listPollCandidates(tenantId: string, channelAccountId: string, now: Instant): Promise<PollCandidate[]> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(
        // Движения и охват наблюдений — одним проходом по окну 48 часов (Р-128: волатильность известна, если наблюдения старше суток)
        `SELECT p.marketplace, p.channel_product_ref, p.condition, ps.last_polled_at, w.moves, coalesce(w.volatility_known, false) AS volatility_known
           FROM (SELECT DISTINCT m.marketplace, m.channel_product_ref, m.condition FROM tenant_data.offer_mapping m
                  WHERE m.tenant_id = $1 AND m.channel_account_id = $2 AND m.status <> 'ENDED' AND m.channel_product_ref IS NOT NULL) p
           LEFT JOIN channel_data.competitor_poll_state ps
             ON ps.tenant_id = $1 AND ps.channel_account_id = $2 AND ps.marketplace = p.marketplace AND ps.channel_product_ref = p.channel_product_ref
            AND ps.condition = lower(p.condition)
           LEFT JOIN LATERAL (
             SELECT count(*) FILTER (WHERE mv.move_bp <> 10000)::int AS moves,
                    bool_or(mv.evaluated_at <= $3::timestamptz - interval '24 hours') AS volatility_known
               FROM channel_data.competitor_move mv
              WHERE mv.tenant_id = $1 AND mv.channel_account_id = $2 AND mv.marketplace = p.marketplace AND mv.channel_product_ref = p.channel_product_ref
                AND mv.condition = p.condition AND mv.evaluated_at >= $3::timestamptz - interval '48 hours') w ON true`, [tenantId, channelAccountId, now]);
      return rows.map((r): PollCandidate => ({
        query: { marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: portCondition(r.condition) },
        lastPolledAt: r.last_polled_at ? iso(r.last_polled_at) : null, changesLast30Days: Number(r.moves ?? 0) * 15, volatilityKnown: r.volatility_known === true,
      }));
    });
  }

  async markPolled(tenantId: string, channelAccountId: string, queries: readonly CompetitorQuery[], at: Instant, requestsUpTo?: Instant): Promise<void> {
    if (queries.length === 0) return;
    await this.tx(tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO channel_data.competitor_poll_state AS ps (tenant_id, channel_account_id, channel, marketplace, channel_product_ref, condition, last_polled_at)
         SELECT $1, a.channel_account_id, a.channel, q.marketplace, q.ref, q.condition, $4
           FROM tenant_data.channel_account a
           CROSS JOIN LATERAL jsonb_to_recordset($3::jsonb) AS q(marketplace text, ref text, condition text)
          WHERE a.tenant_id = $1 AND a.channel_account_id = $2
         ON CONFLICT (tenant_id, channel_account_id, marketplace, channel_product_ref, condition)
         DO UPDATE SET last_polled_at = greatest(ps.last_polled_at, EXCLUDED.last_polled_at),
           -- Шаг 195.3: запрос чтения, поставленный до начала этого чтения, исполнен; поставленный во время чтения остаётся
           read_requested_at = CASE WHEN $5::timestamptz IS NOT NULL AND ps.read_requested_at <= $5::timestamptz THEN NULL ELSE ps.read_requested_at END`,
        [tenantId, channelAccountId, JSON.stringify(queries.map((q) => ({ marketplace: q.marketplace, ref: q.channelProductRef, condition: q.condition }))), at, requestsUpTo ?? null]);
    });
  }

  /**
   * Шаг 195.3 (P0-15) [Р-259]: просьба уведомления без подписи перечитать товары. Считаются товары каталога аккаунта (предложение не завершено); отметку
   * получает строка товара, который уже читался, — у нечитанного строки нет, и круг и так ставит его первым. Уведомление — в журнал обработанных
   * той же транзакцией (OQ-171): повтор — ничего не записано
   */
  async requestCompetitorRead(tenantId: string, channelAccountId: string, queries: readonly CompetitorQuery[], at: Instant, notification?: InboundNotificationEntry):
    Promise<{ requested: number } | 'DUPLICATE_NOTIFICATION'> {
    return this.tx(tenantId, async (tx) => {
      if (notification && !(await this.insertNotification(tx, tenantId, notification))) return 'DUPLICATE_NOTIFICATION' as const;
      if (queries.length === 0) return { requested: 0 };
      const { rows } = await tx.query(
        `WITH known AS (
           SELECT DISTINCT q.marketplace, q.ref, q.condition
             FROM jsonb_to_recordset($3::jsonb) AS q(marketplace text, ref text, condition text)
             JOIN tenant_data.offer_mapping m ON m.tenant_id = $1 AND m.channel_account_id = $2 AND m.marketplace = q.marketplace
                  AND m.channel_product_ref = q.ref AND lower(m.condition) = q.condition AND m.status <> 'ENDED'),
         asked AS (
           UPDATE channel_data.competitor_poll_state ps SET read_requested_at = greatest(ps.read_requested_at, $4::timestamptz)
             FROM known k
            WHERE ps.tenant_id = $1 AND ps.channel_account_id = $2 AND ps.marketplace = k.marketplace AND ps.channel_product_ref = k.ref AND ps.condition = k.condition
           RETURNING 1)
         SELECT (SELECT count(*) FROM known)::int AS requested`,
        [tenantId, channelAccountId, JSON.stringify(queries.map((q) => ({ marketplace: q.marketplace, ref: q.channelProductRef, condition: q.condition }))), at]);
      return { requested: Number(rows[0].requested) };
    });
  }


  async pickReviewSample(tenantId: string, halt: HaltInfo, size: number): Promise<CompetitorQuery[]> {
    return this.tx(tenantId, async (tx) => {
      const { rows } = await tx.query(
        // Шаг 26 (живой режим, Р-128): сначала товары с ценой из данных конкурентов, затем остальные товары витрины. Выборка проверяет
        // данные канала, а не стратегии: витрина без таких стратегий не получала выборки, и остановка не снималась никогда
        `SELECT marketplace, channel_product_ref, condition FROM (
           SELECT DISTINCT ON (m.marketplace, m.channel_product_ref, m.condition) m.marketplace, m.channel_product_ref, m.condition,
                  (s.pricing_mode = 'ENGINE' AND ps.type = ANY ($4::text[])) AS competitor_derived
             FROM tenant_data.offer_mapping m
             LEFT JOIN tenant_data.write_scope s ON s.tenant_id = m.tenant_id AND s.write_scope_id = m.price_write_scope_id
             LEFT JOIN tenant_data.pricing_strategy ps
               ON ps.tenant_id = s.tenant_id AND ps.pricing_strategy_id = s.pricing_strategy_id AND ps.version = s.pricing_strategy_version
            WHERE m.tenant_id = $1 AND m.channel_account_id = $2 AND ($3::text IS NULL OR m.marketplace = $3::text)
              AND m.status <> 'ENDED' AND m.channel_product_ref IS NOT NULL
            ORDER BY m.marketplace, m.channel_product_ref, m.condition, competitor_derived DESC NULLS LAST) p
          ORDER BY competitor_derived DESC NULLS LAST, channel_product_ref
          LIMIT $5`,
        [tenantId, halt.channelAccountId, halt.marketplace, COMPETITOR_RULES, size],
      );
      return rows.map((r) => ({ marketplace: r.marketplace, channelProductRef: r.channel_product_ref, condition: portCondition(r.condition) }));
    });
  }

  private static async insertReview(tx: Tx, tenantId: string, haltId: string, review: HaltReviewRecord): Promise<void> {
    await tx.query(
      `INSERT INTO channel_data.pricing_halt_review
         (tenant_id, pricing_halt_id, kind, outcome, sample_size, failed_count, details, membership_id, note, reviewed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [tenantId, haltId, review.kind, review.outcome, review.sampleSize, review.failedCount, JSON.stringify(review.details ?? {}),
       review.membershipId ?? null, review.note ?? null, review.at],
    );
  }

  /** Р-118: снятие недоверия каналу — в сессии пользователя административного сервиса со вторым фактором; права и заметку сверяет база (0082) */
  /**
   * Шаг 102 [Р-227]: режим распродажи — строка журнала; кто, со вторым ли фактором, с подтверждением и запиской, в валюте ли единицы и не
   * выше ли потолка — решает база (0197). Отказ базы переводится в причину, а не в исключение: экран называет, чего не хватает
   */
  async enableClearance(tenantId: string, input: ClearanceEnableInput, actor: AdminActor): Promise<ClearanceEnableResult> {
    if (!input.acknowledged) return { status: 'INVALID', cause: 'ACK_REQUIRED' };
    if (input.note.trim() === '') return { status: 'INVALID', cause: 'NOTE_REQUIRED' };
    if (!Number.isSafeInteger(input.floorMinor) || input.floorMinor <= 0) return { status: 'INVALID', cause: 'FLOOR_INVALID' };
    if (!actor.mfa) return { status: 'MFA_REQUIRED' };
    try {
      return await inTenant(this.admin('enableClearance'), tenantId, async (tx) => {
        const { rows: [r] } = await tx.query(
          `INSERT INTO tenant_data.clearance_change (tenant_id, write_scope_id, action, floor_minor, currency, ends_at, note, acknowledged, created_by_membership_id)
           VALUES ($1, $2, 'ENABLE', $3, $4, $5, $6, $7, $8) RETURNING clearance_change_id`,
          [tenantId, input.writeScopeId, input.floorMinor, input.currency, input.endsAt, input.note.trim(), input.acknowledged, actor.membershipId]);
        return { status: 'ENABLED' as const, changeId: String(r.clearance_change_id) };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      const m = (error as Error).message;
      if (/acknowledg/.test(m)) return { status: 'INVALID', cause: 'ACK_REQUIRED' };
      if (/note is required/.test(m)) return { status: 'INVALID', cause: 'NOTE_REQUIRED' };
      if (/second factor/.test(m)) return { status: 'MFA_REQUIRED' };
      if (/priced in/.test(m)) return { status: 'INVALID', cause: 'CURRENCY_MISMATCH' };
      if (/must be positive and not above/.test(m)) return { status: 'INVALID', cause: 'FLOOR_INVALID' };
      if (/not in the future/.test(m)) return { status: 'INVALID', cause: 'ENDS_IN_PAST' };
      // Шаг 140 [Р-227]: безубыточность не посчитана — убыток на штуку не назвать (0233)
      if (/needs a computed break-even/.test(m)) return { status: 'INVALID', cause: 'BREAK_EVEN_UNKNOWN' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  async disableClearance(tenantId: string, input: { writeScopeId: string; note: string | null }, actor: AdminActor): Promise<ClearanceDisableResult> {
    try {
      return await inTenant(this.admin('disableClearance'), tenantId, async (tx) => {
        await tx.query(
          `INSERT INTO tenant_data.clearance_change (tenant_id, write_scope_id, action, note, created_by_membership_id) VALUES ($1, $2, 'DISABLE', $3, $4)`,
          [tenantId, input.writeScopeId, input.note?.trim() || null, actor.membershipId]);
        return { status: 'DISABLED' as const };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      // Действующего режима нет — отказывает страж журнала (0197): выключать нечего
      if (/is not active/.test((error as Error).message)) return { status: 'NOT_ACTIVE' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /** Шаг 103 [Р-228]: стратегия по умолчанию аккаунта — строкой журнала от имени человека; отказы базы — причинами словами экрана */
  async setDefaultStrategy(tenantId: string, channelAccountId: string, strategyId: string | null, actor: AdminActor): Promise<DefaultStrategyResult> {
    try {
      return await inTenant(this.admin('setDefaultStrategy'), tenantId, async (tx) => {
        const { rows: [r] } = await tx.query(
          `INSERT INTO tenant_data.default_strategy_change (tenant_id, channel_account_id, pricing_strategy_id, created_by_membership_id)
           VALUES ($1, $2, $3, $4) RETURNING default_strategy_change_id`, [tenantId, channelAccountId, strategyId, actor.membershipId]);
        return { status: 'SET' as const, changeId: String(r.default_strategy_change_id) };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      const e = error as { code?: string; message?: string };
      const message = e.message ?? '';
      if (e.code === '42501' || /is not the membership of the session user/.test(message)) return { status: 'FORBIDDEN' };
      const unavailable = /is not available on channel \S+ and cannot be the default: (\{.*\})$/.exec(message);
      if (unavailable) return { status: 'INVALID', cause: 'STRATEGY_UNAVAILABLE', unmet: JSON.parse(unavailable[1]!) as Record<string, string[]> };
      if (/has no active version/.test(message)) return { status: 'INVALID', cause: 'VERSION_NOT_ACTIVE' };
      if (/is disconnected/.test(message)) return { status: 'INVALID', cause: 'ACCOUNT_DISCONNECTED' };
      if (e.code === '23503') return { status: 'INVALID', cause: 'ACCOUNT_NOT_FOUND' };
      // Номер стратегии не той формы — такой стратегии нет (аккаунт сверяет консоль до вызова)
      if (e.code === '22P02') return { status: 'INVALID', cause: 'STRATEGY_NOT_FOUND' };
      throw error;
    }
  }

  /** Шаг 103 [Р-228]: действующее умолчание каждого аккаунта с автором и решениями правила по нему (назначено / не назначено по причинам) */
  async defaultStrategies(tenantId: string): Promise<DefaultStrategyRow[]> {
    return inTenant(this.admin('defaultStrategies'), tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT c.channel_account_id, c.default_strategy_change_id, c.pricing_strategy_id, c.created_at, c.created_by_membership_id,
                u.display_name, u.email,
                (SELECT ps.name FROM tenant_data.pricing_strategy ps WHERE ps.tenant_id = c.tenant_id AND ps.pricing_strategy_id = c.pricing_strategy_id
                  ORDER BY ps.version DESC LIMIT 1) AS strategy_name,
                (SELECT count(*) FROM tenant_data.strategy_assignment a
                  WHERE a.tenant_id = c.tenant_id AND a.default_strategy_change_id = c.default_strategy_change_id AND a.outcome = 'ASSIGNED')::int AS assigned,
                coalesce((SELECT json_agg(json_build_object('reason', x.reason, 'count', x.n) ORDER BY x.reason)
                            FROM (SELECT a.reason, count(*)::int AS n FROM tenant_data.strategy_assignment a
                                   WHERE a.tenant_id = c.tenant_id AND a.default_strategy_change_id = c.default_strategy_change_id AND a.outcome = 'NOT_ASSIGNED'
                                   GROUP BY a.reason) x), '[]') AS not_assigned
           FROM (SELECT DISTINCT ON (x.channel_account_id) x.* FROM tenant_data.default_strategy_change x
                  WHERE x.tenant_id = $1 ORDER BY x.channel_account_id, x.seq DESC) c
           LEFT JOIN tenant_data.membership mb ON mb.tenant_id = c.tenant_id AND mb.membership_id = c.created_by_membership_id
           LEFT JOIN platform.app_user u ON u.user_id = mb.user_id
          ORDER BY c.channel_account_id`, [tenantId]);
      return rows.map((r) => ({
        channelAccountId: String(r.channel_account_id), strategyId: r.pricing_strategy_id ?? null, strategyName: r.strategy_name ?? null,
        setAt: iso(r.created_at), setByMembershipId: String(r.created_by_membership_id), setByName: r.display_name ?? null, setByEmail: r.email ?? null,
        assigned: Number(r.assigned), notAssigned: (r.not_assigned as Array<{ reason: DefaultRuleReason; count: number }>),
      }));
    });
  }

  async clearanceOf(tenantId: string, writeScopeId: string): Promise<ClearanceState> {
    // Имена авторов читает административный сервис (люди — его данные); без него — история без имён
    const names = this.adminPool !== null;
    return inTenant(this.adminPool ?? this.pool, tenantId, async (tx) => {
      const { rows: [a] } = await tx.query(`SELECT clearance_change_id FROM tenant_data.active_clearance($1, $2, now())`, [tenantId, writeScopeId]);
      const history = await clearanceChanges(tx, tenantId, { writeScopeId }, names);
      const active = a ? history.find((h) => h.changeId === a.clearance_change_id) ?? null : null;
      return { active: active ? clearanceRefOf(active) : null, history };
    });
  }

  async expireClearances(tenantId: string, channelAccountId: string): Promise<ClearanceEnded[]> {
    return inTenant(this.pool, tenantId, async (tx) => {
      const { rows } = await tx.query('SELECT * FROM tenant_data.expire_clearance_floors($1)', [channelAccountId]);
      return rows.map((r) => ({ writeScopeId: r.write_scope_id, floorMinor: Number(r.floor_minor), currency: r.currency, endsAt: iso(r.ends_at), note: r.note ?? '' }));
    });
  }

  /**
   * Шаг 120 (P1-04): конец последней действующей оценки комиссии — тем же правилом формы, что у пола (0106: числовые ставка и фиксированная
   * часть); только включённые предложения — у выключенного цена не замерзает, её не двигают. Новые уведомления пишет журнал базы:
   * повтор того же предложения, момента и вида — не строка и не письмо. Время — часы базы, как у самой проверки срока в журнале
   */
  async noticeFeeExpiry(tenantId: string, channelAccountId: string, warnDays: number): Promise<FeeExpiryNotice[]> {
    return inTenant(this.pool, tenantId, async (tx) => {
      const { rows } = await tx.query(
        `WITH due AS (
           SELECT s.write_scope_id, max(fe.valid_until) AS until
             FROM tenant_data.write_scope s
             JOIN channel_data.fee_estimate fe ON fe.tenant_id = s.tenant_id AND fe.write_scope_id = s.write_scope_id
            WHERE s.tenant_id = $1 AND s.channel_account_id = $2 AND s.field = 'PRICE' AND s.pricing_mode = 'ENGINE' AND s.status <> 'RETIRED'
              AND jsonb_typeof(fe.fee_model -> 'feeRateBp') = 'number' AND jsonb_typeof(fe.fee_model -> 'fixedFeeMinor') = 'number'
            GROUP BY s.write_scope_id
           HAVING max(fe.valid_until) <= now() + make_interval(days => $3::int))
         INSERT INTO channel_data.fee_expiry_notice (tenant_id, write_scope_id, valid_until, kind)
         SELECT $1, d.write_scope_id, d.until, CASE WHEN d.until <= now() THEN 'EXPIRED' ELSE 'EXPIRING' END FROM due d
         ON CONFLICT DO NOTHING
         RETURNING write_scope_id, valid_until, kind,
                   -- Шаг 142: распродажа сейчас — её пол комиссии не требует, цена не замерзает; письмо о таком предложении — своё
                   EXISTS (SELECT 1 FROM tenant_data.active_clearance(tenant_id, write_scope_id, now())) AS clearance`,
        [tenantId, channelAccountId, warnDays]);
      return rows.map((r) => ({ writeScopeId: String(r.write_scope_id), validUntil: iso(r.valid_until), kind: r.kind as FeeExpiryNotice['kind'], clearance: r.clearance === true }));
    });
  }

  async releaseDistrust(tenantId: string, distrustId: string, release: { membershipId: string; userId: string; mfa: boolean; note: string; at: Instant }): Promise<'RELEASED' | 'NOT_ACTIVE'> {
    return inTenant(this.admin('releaseDistrust'), tenantId, async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE channel_data.channel_distrust SET released_at = $3, released_by_membership_id = $4, release_note = $5
          WHERE tenant_id = $1 AND channel_distrust_id = $2 AND released_at IS NULL`,
        [tenantId, distrustId, release.at, release.membershipId, release.note]);
      return rowCount === 1 ? 'RELEASED' as const : 'NOT_ACTIVE' as const;
    }, release.userId, { mfa: release.mfa });
  }

  async releaseHalt(tenantId: string, haltId: string, review: HaltReviewRecord): Promise<void> {
    // Р-52, находки 4, 12, Р-90: ручное снятие — в сессии пользователя административного сервиса со вторым фактором.
    // Автоматическое снятие путь решения не пишет: его вычисляет база по выборке (reviewHaltBySample, 0063)
    if (review.kind !== 'MANUAL_RELEASE') {
      throw new Error('an automatic halt release is computed by the database from the recorded sample (0063): use recordHaltSample and reviewHaltBySample');
    }
    await inTenant(this.admin('releaseHalt (manual)'), tenantId, async (tx) => {
      await PgPricingStore.insertReview(tx, tenantId, haltId, review);
      const { rowCount } = await tx.query(
        `UPDATE channel_data.pricing_halt
            SET released_at = $3, released_kind = 'MANUAL', released_by_membership_id = $4, release_note = $5
          WHERE tenant_id = $1 AND pricing_halt_id = $2 AND released_at IS NULL`,
        [tenantId, haltId, review.at, review.membershipId ?? null, review.note ?? null],
      );
      if (rowCount !== 1) throw new Error(`pricing halt ${haltId} is not active`);
    }, review.userId, { mfa: review.mfa === true });
  }

  /** Находка 2 ревью шага 16 [0063]: путь решения пишет только наблюдения выборки проверки остановки */
  async recordHaltSample(tenantId: string, haltId: string, samples: readonly HaltSampleObservation[], _now: Instant): Promise<void> {
    if (samples.length === 0) return;
    await this.tx(tenantId, (tx) => tx.query(
      `INSERT INTO channel_data.pricing_halt_sample (tenant_id, pricing_halt_id, channel_product_ref, observed_at, verdict, reason_code)
       SELECT $1, $2, x.ref, x.observed_at, x.verdict, x.reason FROM jsonb_to_recordset($3::jsonb) AS x(ref text, observed_at timestamptz, verdict text, reason text)`,
      [tenantId, haltId, JSON.stringify(samples.map((o) => ({ ref: o.channelProductRef, observed_at: o.observedAt, verdict: o.verdict, reason: o.reasonCode })))]));
  }

  /** Итог проверки выборки и автоматическое снятие — функция базы; срок и размер выборки она берёт сама, момент — не позже часов базы (0065) */
  async reviewHaltBySample(tenantId: string, haltId: string, now: Instant): Promise<HaltSampleReview> {
    return this.tx(tenantId, async (tx) => (await tx.query('SELECT channel_data.review_halt_by_sample($1, $2, $3) AS outcome', [tenantId, haltId, now])).rows[0].outcome as HaltSampleReview);
  }

  /** Состояние тенанта в форме InMemoryPricingStore.dump() — для ожиданий сценариев стенда */
  async dumpState(tenantId: string) {
    return inTenant(this.admin('dumpState'), tenantId, async (tx) => {
      const q = async (sql: string) => (await tx.query(sql, [tenantId])).rows;
      const scopes = await q(`SELECT s.write_scope_id, s.pricing_mode, ss.latest_version_accepted, ss.last_sent_amount_minor, o.observed_amount_minor
                                FROM tenant_data.write_scope s
                                JOIN tenant_data.write_scope_sync_state ss ON ss.tenant_id = s.tenant_id AND ss.write_scope_id = s.write_scope_id
                                LEFT JOIN channel_data.observed_channel_state o ON o.tenant_id = s.tenant_id AND o.write_scope_id = s.write_scope_id AND o.field = 'PRICE'
                               WHERE s.tenant_id = $1 AND s.field = 'PRICE' ORDER BY s.created_at, s.write_scope_id`);
      const rejected = await q(`SELECT verdict, reason_code, alarm_class, channel_product_ref, marketplace FROM channel_data.rejected_competitor_snapshot
                                 WHERE tenant_id = $1 ORDER BY created_at, received_at`);
      const halts = await q(`SELECT pricing_halt_id, channel_account_id, marketplace, reason_code, released_at, released_kind, next_review_at
                               FROM channel_data.pricing_halt WHERE tenant_id = $1 ORDER BY halted_at`);
      // Порядок вставки внутри одного виртуального момента — по xmin (каждая фиксация — отдельная транзакция)
      const reviews = await q(`SELECT kind, outcome, sample_size, failed_count FROM channel_data.pricing_halt_review
                                 WHERE tenant_id = $1 ORDER BY reviewed_at, xmin::text::bigint`);
      const intents = await q(`SELECT write_scope_id, rule_code, proposed_amount_minor FROM channel_data.price_intent
                                 WHERE tenant_id = $1 ORDER BY created_at, xmin::text::bigint`);
      const decisions = await q(`SELECT write_scope_id, outcome, intent_class, rejection_reason, final_amount_minor, reason_params, fx, bound_deviation_bp FROM channel_data.price_decision
                                   WHERE tenant_id = $1 ORDER BY decided_at, xmin::text::bigint, write_scope_id`);
      const writes = await q(`SELECT write_scope_id, amount_minor, version, status, end_reason, created_at FROM tenant_data.channel_write WHERE tenant_id = $1 AND field = 'PRICE'
                              UNION ALL
                              SELECT write_scope_id, amount_minor, version, final_status, end_reason, created_at FROM tenant_data.channel_write_history WHERE tenant_id = $1 AND field = 'PRICE'
                              ORDER BY created_at, version`);
      const stops = await q(`SELECT price_stop_id, scope_type, marketplace, released_at FROM tenant_data.price_stop WHERE tenant_id = $1 ORDER BY stopped_at`);
      const distrusts = await q(`SELECT channel_distrust_id, marketplace, reason_code, released_at FROM channel_data.channel_distrust WHERE tenant_id = $1 ORDER BY detected_at`);
      const ocp = await q(`SELECT marketplace, external_sku, automated_pricing, channel_bounds, source FROM channel_data.offer_channel_pricing WHERE tenant_id = $1 ORDER BY observed_at, external_sku`);
      const health = await q(`SELECT marketplace, channel_product_ref, issue_type, competitive_price_threshold_minor FROM channel_data.offer_pricing_health WHERE tenant_id = $1 ORDER BY recorded_at, event_time`);
      const snapshotLog = await q(`SELECT channel_product_ref, sanity_verdict, source, delivery FROM channel_data.competitor_snapshot_log WHERE tenant_id = $1 ORDER BY received_at, observed_at, channel_product_ref`);
      const lossChecks = await q(`SELECT c.channel_product_ref, c.compared, c.held_minor, c.poll_minor, v.verdict FROM channel_data.notification_loss_check c
                                    LEFT JOIN channel_data.notification_loss_verdict v ON v.tenant_id = c.tenant_id AND v.notification_loss_check_id = c.notification_loss_check_id
                                   WHERE c.tenant_id = $1 ORDER BY c.poll_observed_at, c.channel_product_ref`);
      const inbound = await q(`SELECT notification_id, notification_type FROM channel_data.inbound_notification WHERE tenant_id = $1 ORDER BY processed_at, notification_id`);
      const journal = await q(`SELECT notification_id, notification_type, envelope FROM channel_data.notification_journal WHERE tenant_id = $1 ORDER BY recorded_at, notification_id`);
      const listings = await q(`SELECT marketplace, external_sku, source, buyable, enforcement_actions FROM channel_data.listing_status WHERE tenant_id = $1 ORDER BY recorded_at, observed_at`);
      const cases = await q(`SELECT write_scope_id, expected_amount_minor, observed_amount_minor, cause, status FROM channel_data.divergence_case
                               WHERE tenant_id = $1 ORDER BY opened_at`);
      const states = await q(`SELECT marketplace, channel_product_ref, condition, observed_at, buybox_amount_minor, offers, currency, suggested_price_minor
                                FROM channel_data.competitor_state WHERE tenant_id = $1 ORDER BY marketplace, channel_product_ref`);
      return {
        scopes: scopes.map((s) => ({
          writeScopeId: s.write_scope_id, pricingMode: s.pricing_mode,
          currentPriceMinor: Number(s.latest_version_accepted) > 0 && s.last_sent_amount_minor !== null ? s.last_sent_amount_minor : s.observed_amount_minor ?? null,
        })),
        rejectedSnapshots: rejected.map((r) => ({ verdict: r.verdict, reasonCode: r.reason_code, alarmClass: r.alarm_class, key: { channelProductRef: r.channel_product_ref, marketplace: r.marketplace } })),
        halts: halts.map((h) => ({ haltId: h.pricing_halt_id, channelAccountId: h.channel_account_id, marketplace: h.marketplace, reasonCode: h.reason_code, releasedAt: h.released_at, releasedKind: h.released_kind, nextReviewAt: h.next_review_at })),
        haltReviews: reviews.map((r) => ({ kind: r.kind, outcome: r.outcome, sampleSize: r.sample_size, failedCount: r.failed_count })),
        stops: stops.map((r) => ({ stopId: r.price_stop_id, scope: r.scope_type, marketplace: r.marketplace, releasedAt: r.released_at })),
        distrusts: distrusts.map((d) => ({ distrustId: d.channel_distrust_id, marketplace: d.marketplace, reasonCode: d.reason_code, releasedAt: d.released_at, released: d.released_at !== null })),
        offerChannelPricing: ocp.map((o) => ({ marketplace: o.marketplace, externalSku: o.external_sku, automatedPricing: o.automated_pricing, channelBounds: o.channel_bounds, source: o.source })),
        pricingHealth: health.map((h) => ({ marketplace: h.marketplace, channelProductRef: h.channel_product_ref, issueType: h.issue_type, thresholdMinor: h.competitive_price_threshold_minor === null ? null : Number(h.competitive_price_threshold_minor) })),
        inboundNotifications: inbound.map((n) => ({ notificationId: n.notification_id, notificationType: n.notification_type })),
        notificationJournal: journal.map((n) => ({ notificationId: n.notification_id, notificationType: n.notification_type, envelope: n.envelope })),
        listingStatus: listings.map((l) => ({ marketplace: l.marketplace, externalSku: l.external_sku, source: l.source, buyable: l.buyable,
          enforcementActions: l.enforcement_actions ? [...(l.enforcement_actions as string[])].sort() : null })),
        snapshotLog: snapshotLog.map((l) => ({ channelProductRef: l.channel_product_ref, verdict: l.sanity_verdict, source: l.source, delivery: l.delivery })),
        lossChecks: lossChecks.map((c) => ({
          channelProductRef: c.channel_product_ref, compared: c.compared, heldMinor: c.held_minor === null ? null : Number(c.held_minor),
          pollMinor: c.poll_minor === null ? null : Number(c.poll_minor), verdict: c.verdict ?? null,
        })),
        intents: intents.map((i) => ({ writeScopeId: i.write_scope_id, ruleCode: i.rule_code, proposedMinor: i.proposed_amount_minor })),
        decisions: decisions.map((d) => ({ writeScopeId: d.write_scope_id, outcome: d.outcome, decisionClass: d.intent_class, rejectionReason: d.rejection_reason, finalMinor: d.final_amount_minor, reasonParams: d.reason_params, fx: d.fx, boundDeviationBp: d.bound_deviation_bp })),
        writes: writes.map((w) => ({ writeScopeId: w.write_scope_id, amountMinor: w.amount_minor, version: w.version, status: w.status, endReason: w.end_reason })),
        divergenceCases: cases.map((c) => ({ writeScopeId: c.write_scope_id, expectedMinor: c.expected_amount_minor, observedMinor: c.observed_amount_minor, cause: c.cause, status: c.status })),
        competitorState: Object.fromEntries(states.map((s) => [`${s.marketplace}|${s.channel_product_ref}|${portCondition(s.condition)}`, {
          observedAt: s.observed_at,
          buyboxMinor: s.buybox_amount_minor,
          lowestMinor: (s.offers as Array<{ isSelf?: boolean; price?: { amountMinor?: number } }>)
            .filter((o) => !o.isSelf && typeof o.price?.amountMinor === 'number')
            .reduce<number | null>((m, o) => (m === null || o.price!.amountMinor! < m ? o.price!.amountMinor! : m), null),
          currency: s.currency,
          suggestedMinor: s.suggested_price_minor,
        }])),
      };
    });
  }
}
