export { catalogFirst, catalogTotal, channelOf, gap, GAP_CODES, scopeById, storefrontChip, storefrontName, uniqueGaps, unitOf, type StorefrontChip, type ConsoleDecision, type ConsoleHalt, type ConsoleIntent, type ConsoleScope, type ConsoleStop, type ConsoleWrite, type Gap, type GapCode, type StandAccount, type StandWorld, type StatusCell, type Tone, type UnitRef, type Viewer } from './world.ts';
export { SWATCHES, swatchOf, type Swatch } from './color.ts';
export { describe, explainabilityCatalogue, LIMIT_CODES, REASON_LIMITS, type ExplainabilityRow, type HumanReason, type LimitCode } from './explain.ts';
export { LOCALES, messagesFor, type Messages } from './i18n/index.ts';
export { humanDate, monthDay, nameTag, tableWhenParts, zoneName } from './i18n/shape.ts';
export type { Fmt, Locale, Template } from './i18n/types.ts';
/** Права по роли [OQ-125] — те же, что проверяют хранилище и БД */
export { can, EXTENDED_ROLES, holdsOwnerActions, offeredRoles, VISIBLE_ROLES, type MemberRole, type PricingAction } from '@repracer/pricing-model';
export { boundText, channelNotes, noteBlocksPricing, notAssignedText, offerChoiceText, productList, strategyLabel, type ChannelNote, type FloorCell, type MissingSetup, type ProductListView, type ProductRow, type StrategyLabel } from './products.ts';
export { decisionItems, decisionListView, type DecisionListView, decisionTrace, explanationOf, isDangerous, noChangeTitle, triggerChip, triggerPhrase, type DecisionListItem, type DecisionTrace, type ItemOutcome, type StepStatus, type TraceCompetitors, type TraceItem, type TraceStep, type TraceStepKey, type TraceSummary } from './trace.ts';
export { rejectedView, type RejectedItem, type RejectedKind, type RejectedView } from './rejected.ts';
export { decisionStatus, PRICE_STATUS_TONE, type PriceStatus } from './statuses.ts';
export { boundsView, costInScopeCurrency, effectiveFloor, priceBreakdown, type BoundsView, type EffectiveFloor, type MoneyLine, type PriceBreakdown } from './bounds.ts';
export { planStop, resumeDoneText, statusStops, stopDoneText, stopView, type AuditCard, type DistrustCard, type HaltCard, type StopKindRow, type StopCard, type StopImpact, type StopPlan, type StopTarget, type StopView, type TargetCard } from './stop.ts';
export { accountLabel, activeStrategyChoices, assignedByDefaultRule, CHANNEL_PRICING_SHOWN, currentStrategies, fingerprint, parseStrategyDraft, unmetText, previewToken, STRATEGY_PREVIEW_ROWS_SHOWN, STRATEGY_SCOPE_EXAMPLES, strategiesView, strategyPreviewView, type DraftProblem, type PreviewRow, type StrategyDraft, type StrategyListItem, type StrategyListView, type StrategyScopeItem, type StrategyPreviewView } from './strategies.ts';
export { boundsDiffView, orderedPlanRows, boundsPlanToken, boundsProblemsText, PROBLEM_OFFERS_SHOWN, DIFF_ROWS_SHOWN, expandBoundsEdit, MAX_SCOPES, parseAmountInput, parseBoundsEditRequest, parsePercentInput, type BoundAdjust, type BoundsDiffView, type BoundsEditRequest, type BoundsRequestProblem, type DiffFlag, type DiffRow } from './bounds-edit.ts';
export { OFFER_CHOICES } from './compliance.ts';
export { catalogPageOf, LIST_PAGE_DEFAULT, LIST_PAGE_MAX, listQuery, pageOf, parseListQuery, selectionAfterPaging, type ListQuery, type PageInfo } from './page.ts';
export { FEED_MAX_DAYS, FEED_PAGE_MAX, FEED_PERIODS_DAYS, SEARCH_FILTER_LIMIT, FEED_STATUS_GROUPS, parseFeedQuery, priceFeed, feedPageQuery, feedItemOf, type FeedItem, type FeedQuery, type FeedStatusGroup, type PriceFeedView } from './price-feed.ts';
export { dangerousReport, HOT_DECISIONS_DAYS, REPORT_PERIODS_DAYS, type DangerousItem, type DangerousReportView } from './dangerous-report.ts';
export { parsePeriod, PERIOD_PRESETS, periodDays, periodExactText, periodPhrase, periodRange, periodSearch, zonedDate, zonedDayStart, type Period, type PeriodPreset, type PeriodRange } from './period.ts';
export { complianceView, discountCheckView, historyDepthView, PRICE_EVIDENCE_HEADER, priceEvidenceRows, type ComplianceRow, type ComplianceView, type DiscountCheckView, type HistoryDepthView, type OfferDepthRow } from './compliance.ts';
// Шаг 99 [Р-224, Р-225]: импорты продавца — схемы колонок, шаблон, примерка с отпечатком, экран, отчёт и история
export {
  IMPORT_KIND_LIST, IMPORT_SCHEMAS, IMPORT_FILE_NAMES, IMPORT_ERRORS_SHOWN, IMPORT_CHANGES_SHOWN, IMPORT_REPORT_HEADER, importMapping, missingImportColumns, importDataRows,
  buildImportPlan, refineBoundsPlan, importTemplate, importCheckView, importReportRows, importProblemText, importHistoryView, importTargetsOffers, secondsOf, sheetColumnName, strategiesByName,
  type ImportKind, type ImportFieldName, type ImportMapping, type ImportPlan, type ImportPlanRow, type ImportRowError, type ImportProblem, type ImportPlanContext, type StockTarget,
  type ImportTemplate, type ImportCheckView, type ImportHistoryItem, type ImportHistoryView,
} from './imports.ts';
export { bulkJobsView, bulkJobView, canCancelBulkJob, CANCEL_ACTION, type BulkJobView, type BulkJobsView } from './jobs.ts';
export { csvOf, PRICE_FEED_CSV_HEADER, priceFeedFileName, priceFeedRowsOf } from './exports.ts';
export { onboardingView, type NextStep, type OnboardingView, type OnboardingStepView, type ChannelAccountView, type EnableResultView, type OnboardingPathChoice } from './onboarding.ts';
export { stockView, stockDivergencesView, stockReturnsView, stockTraps, syncPreview, type StockView, type StockRowView, type StockChannelCell, type StockTrap, type StockDivergencesView, type StockReturnsView, type StockReturnItem } from './stock.ts';
// Шаг 41 [Р-169…Р-171]: экран теневого режима — сводка, would-be изменения и включение боя
export { shadowView, shadowSummaryLines, shadowSummaryList, type ShadowSummaryRow, shadowChart, type ShadowChartView, liveRefusalText, SHADOW_PERIOD_DAYS, type ShadowView, type ShadowAccountView,
  type ShadowWriteView, type MarketplacePropertyView, type ShadowDigestView, type ShadowPeriodChoice, shadowDigestLetter, type ShadowDigestLetterInput } from './shadow.ts';
export { pageInfo, clampOffset } from './page.ts';
export { enabledCell, lastChangeCell, productPage, WALMART_PUBLISHED, WALMART_UNPUBLISHED } from './products.ts';
/** Р-154: окно отчёта об отклонённых — семь суток; счётчики и строки — по вмешательствам окна, не по буферу */
export { REJECTED_WINDOW_DAYS } from './rejected.ts';
export { connectionsView, dataSourceText, defaultStrategyView, type NotificationSourceInput, type DefaultStrategyInput, type DefaultStrategyOption, type DefaultStrategyView, accountState, channelLimitText, externalWritersView, OTHER_TOOLS_ANSWERS, type ConnectionsView, type ConnectionAccountView, type ConnectionChannelView, type ConnectionState, type ConnectableChannel, type OtherToolsAnswer, type OtherToolsView, type QuantityWritesView } from './connections.ts';
// Шаг 87 [Р-214]: профиль рынка развёртывания — каналы, витрины, языки и правило Omnibus, которые консоль предлагает
export { AMAZON_US_ONLY, CLIENT_CHANNELS, type ClientChannels, clientChannelsOf, tenantMarketScope, connectableInMarket, DEFAULT_MARKET_PROFILE, extendedRolesOf, isMarketProfile, localeInMarket, MARKET_PROFILES, marketProfileOf, marketScope, storefrontInMarket, US_STOREFRONTS, worldInMarket, type MarketProfile, type MarketScope } from './market.ts';
export { BUYBOX_SHARE_HORIZON_MS, BUYBOX_SHARE_KEEP_DAYS, buyboxDiagnosis, buyboxFacts, buyboxShare, COMPETITION_TOP_N, competitionRowOffers, competitionSummaryView, competitionView, couponLanded, landedOf, shareNamedBy, orderedOffers, competitorColumns, type CompetitorColumns, type BuyboxFacts, type BuyboxFactsInput, type BuyboxHolderKind, type BuyboxShare, type CompetitionInput, type CompetitionRow, type CompetitionSummaryView, type CompetitionView, type DiagnosisReason, type ShareSpan } from './competition.ts';
// Шаг 105 [Р-230]: сводка Buy Box на Offers
export { buyboxCells, matchesHolder, OFFER_HOLDER_FILTERS, OFFER_SHARE_PERIOD, OFFER_SORT_KEYS, offerBuyboxCells, offerHolderKind, offerSortValue, signedMoney, sortOffers, storefrontChoices, type BuyboxCells, type OfferHolderFilterValue, type OfferHolderKind, type OfferSort, type OfferSortKeyValue } from './offer-buybox.ts';
export { catalogTotals, filterActive, NO_FILTER, offerMatchesSearch, type OfferFilter } from './products.ts';
// Шаг 118: фильтр Offers по автоцене — значения из хранилища (одно правило у базы и экрана)
export { DECISION_CAUSES, OFFER_MONEY_FILTERS, OFFER_PRICING_FILTERS, OFFER_SETUP_FILTERS, type DecisionCause, type OfferMoneyFilter, type OfferPricingFilterValue, type OfferSetupFilter } from '@repracer/pricing-pipeline/store';
// Шаг 104 [Р-229]: выгрузка экранов в файл
export {
  amountText, AUDIT_KEEP_DAYS, IMPORTS_KEEP_DAYS, auditExportRows, changePercent, dateInZone, exportPeriodPart, decisionExportRows, EXPORT_ABOUT_SHEET, EXPORT_FORMATS, EXPORT_HEADERS, EXPORT_MAX_ROWS,
  EXPORT_NUMERIC_COLUMNS, EXPORT_SCREEN_TITLES, EXPORT_SCREENS, exportAboutLines, exportFileName, feedExportRows, importExportRows, isoInZone, offerExportRows, competitorExportRows, exportHeaders, OFFER_BUYBOX_HEADERS, protectionExportRows,
  stockExportRows, FILE_BRAND, fileNamePart, workspaceFilePart, brandedFileName, demoFileName, EXPORT_REPORT_NAMES, exportPeriodName, exportFilterParts, readableHeader, type ExportAbout, type ExportFormat, type ExportScreen,
} from './screen-export.ts';
export type { ExportRef } from './export-ref.ts';
export { auditCards } from './stop.ts';
export { sellerLink, type SellerLinkInput } from './seller-link.ts';
export { snapshotSourceText, sourceDelivery, SOURCE_KIND, type SourceDelivery } from './snapshot-source.ts';
export { channelBoundsConflicts, channelBoundsFacts, channelBoundsPill, channelBoundsView, channelBoundsUnread, channelPricingBlocks, type ChannelBoundsConflict, type ChannelBoundsFacts, type ChannelBoundsState, type ChannelBoundsView } from './channel-bounds.ts';
// Шаг 146 (#34, ярус 1): строка состояния продавца и причины «требует внимания» — одно правило у экрана и фильтра Offers
export { AGEING_SECONDS, ATTENTION_FILTERS, ATTENTION_REASONS, attentionCounts, attentionReasons, FRESH_SECONDS, freshnessItems, freshnessLevel, matchesAttention, statusLineView, type FreshnessItem,
  type AttentionCounts, type AttentionFilter, type AttentionReason, type FreshnessLevel, type FreshnessRow, type StatusLineInput, type StatusLineView, type StatusMode } from './status-line.ts';
export { workspaceStatusRow, type WorkspaceStatusRow } from './workspaces.ts';
export { unchangedView, type UnchangedState, type UnchangedView } from './unchanged.ts';
export { READINESS_OUR_SIDE, readinessFactsOf, readinessTone, readinessView, setupGaps, type AccountReadiness, type ReadinessAccountInput, type ReadinessClass, type ReadinessCode, type ReadinessInput, type ReadinessItem, type ReadinessLink, type ReadinessView } from './readiness.ts';
export { moneyCounts, moneyExceptions, overviewView, OVERVIEW_PERIODS, type OverviewCauseGroup, type OverviewInput, type OverviewItem, type OverviewKpi, type OverviewLayout, type OverviewLine, type OverviewPeriod, type OverviewView } from './overview.ts';
export { canPickMore, FILTER_KEYS, filterParamsOf, MAX_MATCHES, MAX_PICKED, NO_SELECTION, parseOfferSelection, removeMatch, sameFilter, selectAllMatching, selectionEmpty, toggleOffer, type OfferFilterParams, type OfferSelection } from './selection.ts';
