import { DEFAULT_SCHEDULED_RECOMPUTE_SECONDS, type ChannelDescriptor, type PriceBasis } from '@repracer/channel-port';

/**
 * Витрины Amazon Release 1.0 [Р-56] — как строки platform.marketplace (0075): идентификаторы подтверждены страницей marketplace-ids,
 * валюта — справочник; база цены и налоговый режим — (проверить, A-02, OQ-102). Регион — по странице sp-api-endpoints.
 */
export const AMAZON_MARKETPLACES = {
  A1PA6795UKMFR9: { region: 'EU', country: 'DE', currency: 'EUR', basis: 'GROSS' as PriceBasis, timeZone: 'Europe/Berlin' },
  // Граница суток amazon.com НЕ УСТАНОВЛЕНА [Р-65, Р-172]: не пустая строка, а null — «значения нет» (A-03)
  ATVPDKIKX0DER: { region: 'NA', country: 'US', currency: 'USD', basis: 'NET' as PriceBasis, timeZone: null as string | null },
} as const;
export type AmazonMarketplaceId = keyof typeof AMAZON_MARKETPLACES;

export function marketplaceInfo(id: string | undefined) {
  return id && Object.prototype.hasOwnProperty.call(AMAZON_MARKETPLACES, id) ? AMAZON_MARKETPLACES[id as AmazonMarketplaceId] : null;
}

/** Страница listings-items-api-rate-limits (SHA-256 в SOURCE.md): «пара аккаунт–приложение» и «приложение»; срабатывает порог, достигнутый первым */
export const AMAZON_RATE_LIMITS = {
  patchListingsItem: { pair: { ratePerSecond: 5, burst: 5 }, application: { ratePerSecond: 500 } },
  getListingsItem: { pair: { ratePerSecond: 5, burst: 5 }, application: { ratePerSecond: 100 } },
  searchListingsItems: { pair: { ratePerSecond: 5, burst: 5 }, application: { ratePerSecond: 100 } },
  // Модель productPricing_2022-05-01 (Usage Plan): 0.033 rps, burst 1 — бюджет ПАРЫ продавец-приложение [Р-240]. Лимит приложения не документирован и
  // не предполагается (A-15): приравнять его к паре значило бы поделить один запрос в 30 секунд на всех продавцов, как у searchOrders ниже (ревью
  // шага 51, находка 4). Превышение покажет 429 канала при нашем темпе пары — провал работы своим кодом (SCHEDULER_JOB_FAILING: RATE_LIMITED)
  getCompetitiveSummary: { pair: { ratePerSecond: 0.033, burst: 1 }, application: null },
  // Шаг 51, снимок 2026-09-29 (Usage Plan в описании операции): searchOrders 0.0056 rps, burst 20; getInventorySummaries 2 rps, burst 2.
  // Лимит уровня приложения моделью не описан [A-23]. Ревью шага 51, находка 4: приравнять его к лимиту пары нельзя — это одно ведро на
  // ВСЕ аккаунты процесса, и уже два аккаунта с чтением заказов раз в 5 минут исчерпали бы его (заказы читались бы с отставанием в часы —
  // перепродажа). Держится только лимит пары; превышение лимита приложения канал покажет ответом 429
  searchOrders: { pair: { ratePerSecond: 0.0056, burst: 20 }, application: null },
  getInventorySummaries: { pair: { ratePerSecond: 2, burst: 2 }, application: null },
  // Шаг 117, снимок 2026-09-16 (Usage Plan в описании операций Reports 2021-06-30): createReport 0.0167 rps, burst 15; getReport 2 rps, burst 15;
  // getReportDocument 0.0167 rps, burst 15. Лимит приложения моделью не описан — как у операций выше, держится только лимит пары
  createReport: { pair: { ratePerSecond: 0.0167, burst: 15 }, application: null },
  getReport: { pair: { ratePerSecond: 2, burst: 15 }, application: null },
  getReportDocument: { pair: { ratePerSecond: 0.0167, burst: 15 }, application: null },
} as const;
export type AmazonOperation = keyof typeof AMAZON_RATE_LIMITS;

export const LISTINGS_BASE_PATH = '/listings/2021-08-01/items';
export const SOURCE_ANY_OFFER_CHANGED = 'AMAZON_ANY_OFFER_CHANGED';
export const SOURCE_COMPETITIVE_SUMMARY = 'AMAZON_COMPETITIVE_SUMMARY';
/** getCompetitiveSummary: до 20 запросов в пакете (CompetitiveSummaryRequestList.maxItems), lowestPricedOffers — до 20 предложений */
export const COMPETITIVE_SUMMARY_BATCH_MAX = 20;
export const COMPETITIVE_SUMMARY_PATH = '/batches/products/pricing/2022-05-01/items/competitiveSummary';
/** Параметр pageSize searchListingsItems: максимум 20 (модель) */
export const SEARCH_PAGE_MAX = 20;
/** Модель: quantity — integer, minimum 0; верхний предел не задан — (проверить) */
export const MAX_QUANTITY = 1_000_000;
/** Шаг 51: searchOrders (Orders 2026-01-01) — maxResultsPerPage 1…100 (модель) */
export const ORDERS_PATH = '/orders/2026-01-01/orders';
export const ORDERS_PAGE_MAX = 100;
/** Шаг 51: getInventorySummaries (FBA Inventory v1) — sellerSkus до 50, marketplaceIds ровно одна (модель) */
export const FBA_SUMMARIES_PATH = '/fba/inventory/v1/summaries';
export const FBA_SUMMARIES_SKUS_MAX = 50;

export const AMAZON_DESCRIPTOR: ChannelDescriptor = {
  channel: 'AMAZON',
  apiMode: 'AMAZON_LISTINGS_ITEMS',
  apiVersion: 'listings-items-2021-08-01 (snapshot 2026-09-16, commit 3659f968)',
  marketplaces: Object.entries(AMAZON_MARKETPLACES).map(([code, m]) => ({ code, currency: m.currency, priceBasis: m.basis, timeZone: m.timeZone })),
  fields: [
    {
      field: 'PRICE',
      writeScope: { kind: 'ACCOUNT_REGION_MARKETPLACE_SKU', keyTemplate: ['channel_account', 'region', 'marketplace', 'external_sku'] },
      // Один PATCH на SKU с несколькими витринами одного региона (marketplaceIds — массив в модели patchListingsItem)
      batch: { maxItems: Object.keys(AMAZON_MARKETPLACES).length, sameAcrossBatch: ['region', 'external_sku'] },
      processing: 'ASYNC',
      confirmation: [
        { kind: 'READBACK', operation: 'getListingsItem' },
        { kind: 'PUSH_EVENT', event: 'LISTINGS_ITEM_STATUS_CHANGE', reliability: 'BEST_EFFORT' },
      ],
      sideEffects: [],
      preconditions: [{ kind: 'PRICING_MODE', mode: 'ENGINE' }, { kind: 'OFFER_EXISTS_IN_CHANNEL' }],
      reversibility: { kind: 'REVERSIBLE' },
      valueLimits: { minAmountMinor: 1 },
      verification: 'DOCUMENTED',
    },
    {
      field: 'QUANTITY',
      writeScope: { kind: 'ACCOUNT_REGION_SKU', keyTemplate: ['channel_account', 'region', 'external_sku'] },
      batch: { maxItems: 1, sameAcrossBatch: ['region', 'external_sku'] },
      processing: 'ASYNC',
      confirmation: [{ kind: 'READBACK', operation: 'getListingsItem' }],
      sideEffects: [{ kind: 'SHARED_ACROSS_MARKETPLACES', linkedBy: 'REGION', note: 'Остаток MFN — одно значение на SKU в регионе [Р-1, A-01]' }],
      preconditions: [{ kind: 'OFFER_EXISTS_IN_CHANNEL' }],
      reversibility: { kind: 'REVERSIBLE' },
      valueLimits: { maxQuantity: MAX_QUANTITY },
      verification: 'DOCUMENTED',
    },
  ],
  rateLimits: Object.entries(AMAZON_RATE_LIMITS).flatMap(([operation, r]) => [
    { owner: 'SELLER_APPLICATION_OPERATION' as const, operation, requestsPerSecond: r.pair.ratePerSecond, burst: r.pair.burst, source: 'DOCUMENTED' as const },
    r.application === null
      ? { owner: 'APPLICATION' as const, operation, source: 'UNKNOWN' as const }
      : { owner: 'APPLICATION' as const, operation, requestsPerSecond: r.application.ratePerSecond, source: 'DOCUMENTED' as const },
  ]),
  capabilities: [],
  // Р-119: выборку для Р-52 брать не из чего: весь бюджет getCompetitiveSummary (0.033 rps) занят опросом по кругу [Р-240]
  haltRelease: { kind: 'MANUAL_ONLY', basis: 'Р-119: the whole getCompetitiveSummary budget (0.033 rps) goes to the rotation poll, a fresh independent sample cannot be taken' },
  // Р-124: модели SP-API 2026-09-16 (vendor/amazon/sp-api-models) не описывают истории цен оффера — полнота с подключения
  priceHistory: { kind: 'UNAVAILABLE', basis: 'SP-API models snapshot 2026-09-16 has no offer price history operation' },
  // Р-212 (шаг 74): ступень лестницы к полу — не чаще планового пересчёта; решение проекта, а не факт канала (шаг 75 — одна константа)
  scheduledRecomputeSeconds: DEFAULT_SCHEDULED_RECOMPUTE_SECONDS,
  competitorSources: [
    {
      source: SOURCE_ANY_OFFER_CHANGED,
      kind: 'PUSH',
      // «Any of the top 20 offers» — страница notification-type-values (ANY_OFFER_CHANGED); схема maxItems не задаёт
      completeness: { kind: 'TOP_N', n: 20 },
      conditions: ['new', 'used', 'collectible', 'refurbished', 'club'],
      // Шаг 97 (A-29): схема уведомления снимка (schemas/notifications/AnyOfferChangedNotification.json) держателя Buy Box не называет —
      // признака IsBuyBoxWinner в ней нет; цена Buy Box есть (Summary.BuyBoxPrices). Держатель — «неизвестен», а не «не наш»
      hasBuyboxWinner: false,
      hasBuyboxPrice: true,
      // Шаг 101: IsFulfilledByAmazon — обязательное поле предложения в схеме уведомления снимка
      hasFulfilment: true,
      hasOwnRank: false,
      hasShipping: true,
      typicalStalenessSeconds: null,
      availability: 'AVAILABLE',
      role: 'PRIMARY',
      // Шаг 195.3 (P0-15) [Р-259]: подписи у сообщения SQS нет (A-12) — уведомление только просит перечитать товар сводкой
      signalOnly: { readBy: SOURCE_COMPETITIVE_SUMMARY, basis: 'SQS message without a signature: authenticity rests on the queue policy only (A-12)' },
    },
    {
      // Шаг 115 [Р-240]: источник решений — окно каталога раз в 31 с на пару, пакет до 20 товаров; он же страхует уведомления там, где они приходят [Р-121, AMZ_C11]
      source: SOURCE_COMPETITIVE_SUMMARY,
      kind: 'PULL',
      completeness: { kind: 'TOP_N', n: 20 },
      conditions: ['new'],
      // featuredBuyingOptions — сегменты по членству Prime и месту покупателя, единого победителя нет: держатель — продавец большинства просмотров
      // [Р-235], цена — его предложения; большинства нет — цена самой большой группы и держатель неизвестен [Р-240, AMZ_C11]
      hasBuyboxWinner: true,
      hasBuyboxPrice: true,
      // Модель: fulfillmentType — обязательное поле предложения
      hasFulfilment: true,
      hasOwnRank: false,
      hasShipping: true,
      typicalStalenessSeconds: null,
      availability: 'AVAILABLE',
      role: 'PRIMARY',
      rotation: true,
      holderByViewShare: true,
    },
  ],
};
