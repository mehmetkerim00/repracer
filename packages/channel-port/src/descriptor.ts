import type { Channel, IdentityAttribute, PriceBasis, WriteField } from './primitives.ts';
import type { ChannelErrorCode } from './errors.ts';

/**
 * Самоописание адаптера. Это та же информация, что строка platform.channel_capability (ADR-0002):
 * ядро выводит единицы записи и бюджеты из описания, адаптер их не вычисляет.
 */
export interface ChannelDescriptor {
  channel: Channel;
  /** Совпадает с channel_capability.api_mode */
  apiMode: string;
  region?: string;
  /** Версия API/спецификации, по которой написан адаптер (Kaufland: 2.44.0) */
  apiVersion: string;
  marketplaces: MarketplaceDescriptor[];
  fields: FieldCapability[];
  rateLimits: RateLimitRule[];
  capabilities: OptionalCapability[];
  /** Источники данных о конкурентах и их полнота [Р-39, ADR-0007] */
  competitorSources?: CompetitorSourceDescriptor[];
  /**
   * Как снимается системная остановка витрины по массовому сдвигу [Р-52, Р-119]. SAMPLE — автоматически по свежей выборке опросом
   * конкурентов; MANUAL_ONLY — только человеком: канал не даёт опроса, выборку взять неоткуда. Свойство канала, а не пробел; совпадает с
   * platform.channel_behaviour (0082).
   */
  haltRelease: { kind: 'SAMPLE' | 'MANUAL_ONLY'; basis: string };
  /**
   * Р-124 (шаг 25): отдаёт ли канал историю наших цен оффера. При подключении оффера история запрашивается у канала, если он её отдаёт
   * (AVAILABLE, метод порта readPriceHistory); иначе полнота проверки Omnibus отсчитывается с даты подключения. Факт — из снимка
   * спецификации с основанием
   */
  priceHistory: { kind: 'AVAILABLE' | 'UNAVAILABLE'; basis: string };
  /**
   * Шаг 51: правило повтора ЗАПИСИ, которого требует канал; нет — общая политика ядра (write-dispatcher DEFAULT_RETRY_POLICY).
   * Ядро применяет его само [ADR-0006: адаптер не решает о повторах]: попыток одной версии не больше `maxAttempts` (включая
   * первую), и повторяется только временная ошибка из `retryOn`; прочие временные завершаются отказом канала без повтора.
   */
  writeRetry?: WriteRetryRule;
  /**
   * Р-212 (шаг 74): период планового пересчёта цен канала, секунды. Ступень лестницы к полу — не чаще него: наблюдения конкурентов
   * лестницу не ускоряют. Нет — `DEFAULT_SCHEDULED_RECOMPUTE_SECONDS` ядра. Решение проекта, а не факт канала
   */
  scheduledRecomputeSeconds?: number;
}

/** Р-212: период планового пересчёта по умолчанию — работа `scheduled-recompute` каждые 15 минут */
export const DEFAULT_SCHEDULED_RECOMPUTE_SECONDS = 900;

export interface WriteRetryRule {
  maxAttempts: number;
  /**
   * Коды временных ошибок с ОТВЕТОМ канала (у ошибки есть httpStatus), после которых запись повторяется. Шаг 52 (ревью шага 51, находка 9):
   * временная ошибка без ответа канала — таймаут, обрыв, отказ нашего бюджета или ошибка ядра до отправки — правилом канала не отсекается
   * и повторяется в пределах `maxAttempts`
   */
  retryOn: readonly { code: ChannelErrorCode }[];
  basis: string;
}

export interface CompetitorSourceDescriptor {
  /** Совпадает с channel_data.competitor_state.source */
  source: string;
  kind: 'PUSH' | 'PULL' | 'REPORT';
  completeness: { kind: 'TOP_N'; n: number } | { kind: 'CHEAPEST_ONLY' } | { kind: 'FULL' };
  conditions: string[];
  /** Источник называет держателя Buy Box (наш или чужой) — нужно стратегии «Win the Buy Box» и доле Buy Box (шаг 97) */
  hasBuyboxWinner: boolean;
  /**
   * Шаг 97: источник отдаёт цену Buy Box — нужно стратегии «Match the Buy Box». Отдельно от держателя: Amazon ANY_OFFER_CHANGED даёт
   * цену (Summary.BuyBoxPrices), но не держателя (A-29)
   */
  hasBuyboxPrice: boolean;
  /**
   * Шаг 101 [Р-226]: источник называет исполнение предложений (канал или продавец) — нужно фильтру «Compete with». Amazon ANY_OFFER_CHANGED —
   * IsFulfilledByAmazon (обязательное поле схемы), Kaufland /buybox — fulfillment_type; Walmart — нет (W-05)
   */
  hasFulfilment: boolean;
  hasOwnRank: boolean;
  hasShipping: boolean;
  /** null — зависит от расписания опроса или не документировано */
  typicalStalenessSeconds: number | null;
  /** EARLY_ACCESS — выдаётся каналом по запросу (Kaufland buy_box_changed, Р-45) */
  availability: 'AVAILABLE' | 'EARLY_ACCESS' | 'UNAVAILABLE';
  /** RECONCILIATION — только сверка, не вход стратегии (Р-36) */
  role: 'PRIMARY' | 'RECONCILIATION';
  /**
   * Шаг 109 [Р-235]: источник называет предложения в Buy Box по сегментам покупателей с долей просмотров (Amazon getCompetitiveSummary,
   * `featuredBuyingOptions`). Держатель — продавец, у которого сумма долей его сегментов больше половины; иначе неизвестен. Шаг 115 [Р-240]:
   * адаптер кладёт этого держателя и его цену в `buybox` снимка: у такого источника `hasBuyboxWinner` значит «называет большинством просмотров»
   */
  holderByViewShare?: boolean;
  /**
   * Шаг 115 [Р-240]: опрос по кругу вместо ярусного — квота мала (Amazon getCompetitiveSummary: 0.033 запроса в секунду на пару, пакет 20
   * товаров), и окно каталога читается одним запросом раз в период, самые давние первыми. Работа планировщика — `amazon-summary-poll`
   */
  rotation?: boolean;
  /**
   * Шаг 195.3 (P0-15) [Р-259]: содержимое уведомления этого источника канал не подписывает — подлинность держит только политика очереди
   * (Amazon ANY_OFFER_CHANGED приходит в SQS без подписи, A-12). Такое уведомление — только СИГНАЛ: цены и Buy Box из него в решение не
   * идут и проекцию не меняют; товар встаёт в начало окна источника `readBy` (опрос по кругу), не больше половины окна, и цену решает
   * прочитанное нами. Нет поля — содержимое — данные (вебхук Kaufland с проверенной подписью, Р-40)
   */
  signalOnly?: { readBy: string; basis: string };
}

export interface MarketplaceDescriptor {
  /** Код в идентичности оффера: A1PA6795UKMFR9, EBAY_DE, de, at, otto.de */
  code: string;
  currency: string;
  priceBasis: PriceBasis;
  /**
   * Граница «дня» для суточных свёрток и дневных бюджетов. `null` — граница НЕ УСТАНОВЛЕНА (amazon.com, EBAY_US: A-03,
   * OQ-112): общего значения для США нет, и подставлять его нельзя [Р-65, Р-172]. Пустая строка раньше играла эту роль
   * молча — читающий код видел «пояс есть, он пустой».
   */
  timeZone: string | null;
}

export type OptionalCapability = 'PUSH_SUBSCRIPTIONS' | 'LISTING_MIGRATION' | 'ASYNC_REPORTS' | 'COMPETITOR_PULL';

export type Verification = 'DOCUMENTED' | 'DECIDED' | 'TO_VERIFY';

export interface FieldCapability {
  field: WriteField;
  /** Единица записи поля: ключ из атрибутов идентичности в заданном порядке */
  writeScope: { kind: string; keyTemplate: IdentityAttribute[] };
  /** Сколько записей помещается в один вызов канала и какие атрибуты у записей пакета обязаны совпадать */
  batch: { maxItems: number; sameAcrossBatch: IdentityAttribute[] };
  processing: 'SYNC' | 'ASYNC';
  confirmation: ConfirmationMethod[];
  editBudget?: EditBudgetRule;
  sideEffects: SideEffect[];
  preconditions: Precondition[];
  reversibility: { kind: 'REVERSIBLE' } | { kind: 'CONDITIONAL'; condition: string } | { kind: 'IRREVERSIBLE'; what: string };
  valueLimits?: { minAmountMinor?: number; maxAmountMinor?: number; maxQuantity?: number };
  verification: Verification;
}

/** Бюджет правок объекта канала (eBay: 250 правок листинга в календарный день, Р-2, Р-19) */
export interface EditBudgetRule {
  /** Атрибут идентичности, по которому считается бюджет (eBay — external_listing_id) */
  budgetScope: IdentityAttribute;
  limit: number;
  period: 'CALENDAR_DAY';
  /** null — граница дня канала не подтверждена */
  dayBoundaryTimeZone: string | null;
  /** Р-19: неуспешные попытки тоже расходуют бюджет */
  countsFailedAttempts: boolean;
  /** Один бюджет на все поля объекта (цена и остаток) */
  sharedAcrossFields: boolean;
  /**
   * Шаг 39: доля лимита, недоступная цене, — как tenant_data.edit_budget (0008): цена не больше limit − quantityReserve −
   * unaccountedMargin, остаток может использовать весь лимит. Не задано — 0
   */
  quantityReserve?: number;
  unaccountedMargin?: number;
}

export interface RateLimitRule {
  /** Кому принадлежит квота: продавцу, приложению (общая для тенантов) или паре продавец × приложение × операция */
  owner: 'SELLER' | 'APPLICATION' | 'SELLER_APPLICATION_OPERATION';
  /** Операция канала; не задано — квота общая на все операции */
  operation?: string;
  requestsPerSecond?: number;
  burst?: number;
  requestsPerDay?: number;
  source: 'DOCUMENTED' | 'OBSERVED_HEADER' | 'UNKNOWN';
}

export type ConfirmationMethod =
  | { kind: 'SYNC_RESPONSE' }
  | { kind: 'READBACK'; operation: string }
  | { kind: 'PUSH_EVENT'; event: string; reliability: 'GUARANTEED_WITH_RETRIES' | 'BEST_EFFORT' }
  | { kind: 'SUBMISSION_STATUS'; operation: string }
  | { kind: 'REPORT'; report: string; freshness: string };

export type SideEffect =
  /** Одно значение поля действует на нескольких маркетплейсах: остаток Amazon EU (регион), остаток Kaufland (id_offer) */
  | { kind: 'SHARED_ACROSS_MARKETPLACES'; linkedBy: 'REGION' | 'CHANNEL_OFFER_LINK'; note: string }
  /** Запись включает собственный репрайсер канала (Kaufland minimum_price → Smart Pricing, Р-12) */
  | { kind: 'ACTIVATES_CHANNEL_REPRICER'; note: string }
  /** Значение может завершить листинг (eBay quantity = 0 без out-of-stock control) */
  | { kind: 'MAY_END_LISTING'; condition: string };

export type Precondition =
  /** eBay: листинг под Inventory API (после необратимой миграции, Р-2) */
  | { kind: 'LISTING_MANAGED_BY_WRITE_API' }
  /** Режим цены единицы записи [Р-12] */
  | { kind: 'PRICING_MODE'; mode: 'ENGINE' | 'KAUFLAND_SMART_PRICING' }
  | { kind: 'OFFER_EXISTS_IN_CHANNEL' };
