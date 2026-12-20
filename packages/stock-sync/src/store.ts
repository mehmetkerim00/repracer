import type { ImportRunInput, ImportRunRow } from '@repracer/pricing-pipeline';
import type { Instant, OrderLine } from '@repracer/channel-port';
import { belowMinimumToList } from './published.ts';

/** Участник, от чьего имени пишется административная запись [Р-97] */
export interface StockActor {
  membershipId: string;
  userId: string;
  mfa: boolean;
}

export type StockSourceMode = 'INTERNAL_POOL' | 'INBOUND_API';

export interface StockSourceRow {
  stockSourceId: string;
  mode: StockSourceMode;
  name: string;
  status: 'ACTIVE' | 'DISABLED';
  createdAt: Instant;
  /** О скольких товарах источник назвал число — строки пула; посчитанный ноль — тоже число (шаг 223) */
  products: number;
  /**
   * Когда источник в последний раз назвал число (шаг R7): файл — применением импорта, система продавца — временем `asOf` своего числа;
   * `null` — ни одного числа ещё не было. Списание нашим заказом числом источника не считается
   */
  lastFigureAt: Instant | null;
  /** У источника Inbound API есть действующий ключ (сам ключ не хранится — только отпечаток) */
  hasKey: boolean;
}

export type CreateStockSourceResult =
  /** Ключ Inbound API показывается ОДИН раз при создании: хранится только SHA-256 [0007] */
  | { status: 'CREATED'; stockSourceId: string; apiKey: string | null }
  | { status: 'FORBIDDEN' };

export interface StockImportRow {
  sku: string;
  quantity: number;
}

/** `AMBIGUOUS_SKU` — артикул подходит двум товарам: [Р-138] не угадывать, а показать продавцу */
export type StockImportUnmatchedReason = 'UNKNOWN_SKU' | 'BAD_QUANTITY' | 'DUPLICATE_SKU' | 'AMBIGUOUS_SKU';

export interface StockImportOutcome {
  status: 'APPLIED';
  /** Строк применено к товарам */
  matched: number;
  /** Товаров, у которых остаток ИЗМЕНИЛСЯ (движение записано); равные строки движения не создают */
  changed: number;
  unmatched: Array<{ sku: string; reason: StockImportUnmatchedReason }>;
  productIds: string[];
  /**
   * Все сопоставленные товары файла, изменившиеся и нет. Пересчёт идёт по ним (как у Inbound API — все узнанные): задание, убитое между
   * инвентаризацией и пересчётом, повторяется тем же файлом, и «изменившихся» уже нет — пересчёт по ним не случился бы никогда (хаос CI
   * 38957827994, семя 2054262221)
   */
  matchedProductIds: string[];
}

/**
 * Шаг 99 [Р-224]: товар глазами импорта остатков — чем продавец называет его в файле (SKU, EAN, номера у каналов) и сколько штук сейчас в
 * пуле источника (null — пула в источнике ещё нет). Шаблон показывает остаток, примерка сравнивает с ним файл
 */
export interface StockImportTarget {
  productId: string;
  sku: string | null;
  title: string | null;
  keys: string[];
  onHand: number | null;
}

/** Шаг 99 [Р-224]: строка применения — товар уже найден примеркой; `expectedOnHand` — остаток на примерке (null — пула не было) */
export interface StockApplyRow {
  productId: string;
  quantity: number;
  expectedOnHand: number | null;
}

export type StockApplyOutcome =
  | { status: 'APPLIED'; changed: number; productIds: string[]; run?: ImportRunRow }
  | { status: 'FORBIDDEN' | 'NOT_INTERNAL_POOL' }
  /** Остаток товара изменился после примерки — не применено ничего */
  | { status: 'CONFLICT'; productId: string };

export interface InboundStockRow {
  sku: string;
  quantity: number;
  /** Момент, на который источник знает остаток: более старое значение не заменяет более новое (INV-10) */
  asOf: Instant;
}

export interface InboundStockOutcome {
  applied: number;
  stale: number;
  unknownSkus: string[];
  productIds: string[];
  /**
   * Шаг 59 (ревью шага 58, находка 3): товары ВСЕХ узнанных строк, включая устаревшие. Пересчёт после присылки может отказать по пределу
   * ожидания очереди пересчётов (503); повтор той же присылки придёт устаревшим — и без этого списка не пересчитал бы ничего
   */
  recognizedProductIds: string[];
}

export interface EnableStockSyncInput {
  bufferUnits: number;
  maxQuantity: number | null;
  minQuantityToList: number;
  /**
   * INV-11: у канала с побочным эффектом записи остатка (Amazon EU — весь регион [Р-1]) синхронизация включается только
   * после подтверждения человеком; без подтверждения единицы создаются, но не включаются
   */
  acknowledgeSideEffects: boolean;
}

export type EnableStockSyncResult =
  | { status: 'ENABLED'; scopes: number; created: number; awaitingAck: number }
  | { status: 'NO_OFFERS' }
  /** Шаг 223: действующего источника остатков нет — отправлять в канал нечего, синхронизация не включается */
  | { status: 'NO_SOURCE' }
  | { status: 'FORBIDDEN' }
  /** Шаг 60 [Р-202]: владелец не подтвердил, что количество в этом канале не ведут другие инструменты — запись количества выключена */
  | { status: 'NOT_CONFIRMED'; otherTools: OtherTools | null };

/** Шаг 60 [Р-202]: обновляет ли другой инструмент остатки или цены в этом канале — ответ владельца */
export type OtherTools = 'NONE' | 'STOCK' | 'PRICES' | 'STOCK_AND_PRICES';

export interface QuantityWritesState { externalAccountId: string; otherTools: OtherTools | null; confirmed: boolean }

export type AnswerOtherToolsResult = { status: 'ANSWERED' } | { status: 'FORBIDDEN' | 'NOT_FOUND' } | { status: 'CONFLICT'; reason: 'QUANTITY_WRITES_CONFIRMED' };

export type ConfirmQuantityWritesResult =
  | { status: 'CONFIRMED' }
  | { status: 'FORBIDDEN' | 'NOT_OWNER' | 'NOT_FOUND' | 'ALREADY_CONFIRMED' | 'CONFIRMATION_MISMATCH' | 'ANSWER_FIRST' | 'OTHER_TOOL_MANAGES_STOCK' };

/** Шаг 61 [Р-202]: отзыв подтверждения — сколько единиц выключено и сколько неотправленных версий снято в той же транзакции */
export type RevokeQuantityWritesResult =
  /** inFlightWrites — версии, уже ушедшие в канал до отзыва: их не вернуть, и продавцу это говорится словами */
  | { status: 'REVOKED'; disabledScopes: number; discardedWrites: number; inFlightWrites: number }
  | { status: 'FORBIDDEN' | 'NOT_OWNER' | 'NOT_FOUND' | 'NOT_CONFIRMED' | 'CONFIRMATION_MISMATCH' };

/** Пересчёт: какие записи созданы. Отправляет их диспетчер [Р-64], не пересчёт */
export interface RecalculationOutcome {
  writes: Array<{ writeScopeId: string; quantity: number; version: number }>;
  /** Единицы, у которых значение не изменилось — записи нет */
  unchanged: number;
  /** Шаг 223: включённые единицы товаров, о которых источник остатков ничего не прислал, — записи нет, ноль не отправляется */
  withoutFigure: number;
}

export interface OrderLinesOutcome {
  created: number;
  consumed: number;
  released: number;
  /** Строки, чей оффер нам неизвестен: резервации нет, остаток не трогается */
  unknownOffers: number;
  /**
   * Р-157 (шаг 36): отгрузка по резервации, которую источник ещё не подтвердил. Списать пул нельзя [Р-25] — подтверждает
   * источник, — но и молчать нельзя: до шага 36 такая строка просто пропадала (остаток ревью шага 35, находка 13)
   */
  awaitingConfirmation: number;
  /** Шаг 59 [Р-199]: новых строк возврата — у внутреннего пула ждут решения человека, у Inbound API — сведения */
  returns: number;
  /**
   * Шаг 57 (ревью шага 56, находка 1): товары ВСЕХ сопоставленных строк, а не только изменённых этим вызовом. Запись резерваций и пересчёт —
   * разные транзакции: упади пересчёт, повтор того же окна резерваций уже не меняет, и список «изменённых» пуст — остаток в каналах остался бы
   * завышенным до следующей продажи этого товара. Пересчёт неизменённого товара записей не создаёт
   */
  productIds: string[];
}

/** Р-157: источник Inbound API сообщает «заказ учтён»; резервации этого заказа переходят в CONFIRMED_BY_SOURCE */
export interface ConfirmOrdersOutcome {
  /** Сколько резерваций подтверждено этим вызовом */
  confirmed: number;
  /** Заказы, чьи резервации уже подтверждены (и, возможно, списаны): повтор вызова безвреден */
  alreadyConfirmed: string[];
  /**
   * Заказы, резервации которых УЖЕ СНЯТЫ — отменены или освобождены по сроку. Для склада это не «уже подтверждено»:
   * резерва нет, товар мог уйти другому покупателю [находка 8 ревью шага 36]
   */
  releasedOrders: string[];
  /** Заказы, резерваций которых у этого источника нет вовсе */
  unknownOrders: string[];
}

export interface StockChannelRow {
  writeScopeId: string;
  channelAccountId: string;
  channel: string;
  /** Витрины, которые делят это значение (Kaufland: все витрины одного id_offer) */
  marketplaces: string[];
  syncEnabled: boolean;
  /** Что мы посчитали к публикации по правилу буфера — ещё до записи. Шаг 223: `null` — источник о товаре ничего не прислал, записи нет */
  published: number | null;
  /**
   * Шаг 138 (INV-01): сохранённые настройки аккаунта, по которым посчитано `published`, — экран называет источник каждой удержанной
   * штуки (буфер, потолок, порог выставления). Нет строки настроек — null
   */
  allocation?: { bufferUnits: number; maxQuantity: number | null; minQuantityToList: number } | null;
  /** Последняя запись в канал: в полёте или завершённая */
  sent: { quantity: number; status: string; at: Instant; version: number } | null;
  /** Последняя запись, которую канал ПОДТВЕРДИЛ обратным чтением (APPLIED) */
  confirmed: { quantity: number; at: Instant; /** Р-190: подтверждено только нашей записью у канала (eBay в бою без Browse) */ ownRecordOnly?: boolean } | null;
  /** Последняя завершённая запись не применена каналом или не ушла — расхождение «у нас / в канале» */
  divergence: { status: string; since: Instant; errorCode: string | null } | null;
  /** Побочный эффект записи по возможности канала [Р-153]: общая на регион / на id_offer; требует ли подтверждения */
  sideEffects: { requiresAck: boolean; acknowledged: boolean; text: string | null };
}

export interface StockRow {
  productId: string;
  sku: string;
  /** Шаг 69 (K8, OQ-249): название товара, если известно (из канала при обнаружении или от продавца) — подпись строки вместо голого SKU */
  title?: string | null;
  /** Шаг 112 [Р-238]: цвет товара словом продавца — колонкой выгрузки Inventory */
  color?: string | null;
  gtin: string | null;
  /**
   * Шаг 223 (D-09, вариант Б): `null` — источник о товаре ничего не прислал; посчитанный источником ноль — 0. Одно без другого: физический
   * остаток и доступное неизвестны вместе
   */
  onHand: number | null;
  reserved: number;
  available: number | null;
  channels: StockChannelRow[];
  /**
   * Шаг 52: количество, которым управляет КАНАЛ (Amazon FBA), у предложений товара — только для чтения, последнее наблюдение. В доступное
   * наше количество не входит и нашей записи не касается [Р-6]
   */
  channelManaged?: Array<{ channel: string; marketplace: string; quantity: number; observedAt: Instant }>;
  /** Шаг 159 (#26): каналы действующих предложений товара (KAUFLAND, AMAZON…) — фильтр «канал» экрана остатков, по алфавиту */
  offerChannels?: string[];
}

export interface StockSummary {
  products: number;
  withStock: number;
  /** Единиц записи остатка с включённой синхронизацией */
  synced: number;
  pendingWrites: number;
  diverged: number;
  openReservations: number;
}

export interface StockPage {
  items: StockRow[];
  /** Сколько товаров подходит под запрос (поиск и фильтр); без них — весь каталог */
  total: number;
  /** Сводка — по всему каталогу, без поиска и фильтра */
  summary: StockSummary;
}

/**
 * Шаг 69 (K8): страница экрана остатков. `search` — часть названия или SKU (без учёта регистра), `withReservations` — только товары с
 * открытыми резервациями (то же правило «зарезервировано», что у счёта доступного)
 */
export interface StockPageQuery {
  offset: number;
  limit: number;
  search?: string | null;
  withReservations?: boolean;
  /** Шаг 159 (#26): порядок — по доступному (по умолчанию, шаг 84.1) или по резервам; шаг 166 — по публикуемому, только с каналом */
  sort?: StockSort;
  /** Шаг 159 (#26): только товары с предложением этого канала (KAUFLAND, AMAZON, EBAY, WALMART) */
  channel?: string | null;
  /** Шаг 159 (#26): только товары, которые требуют внимания, — правило `stockNeedsAttention` */
  attention?: boolean;
}

export type StockSort = 'AVAILABLE' | 'RESERVED' | 'TO_PUBLISH';

/**
 * Шаг 166 (решение владельца по #26): публикуемое — число единицы записи количества, то есть канала, а не товара. Ключ порядка «по
 * публикуемому» — число ЕДИНСТВЕННОЙ включённой единицы выбранного канала; нет такой единицы или их несколько (два аккаунта, два региона)
 * — числа нет: максимум или сумма были бы выдуманным числом
 */
export function toPublishKey(row: Pick<StockRow, 'channels'>, channel: string): number | null {
  const lines = row.channels.filter((c) => c.channel === channel && c.syncEnabled);
  return lines.length === 1 ? lines[0]!.published : null;
}

/** Без канала порядка «по публикуемому» нет — отказ, а не тихая подмена другим порядком */
export const TO_PUBLISH_NEEDS_CHANNEL = 'TO_PUBLISH_NEEDS_CHANNEL';

/**
 * Порядок страницы остатков — одно правило у хранилища в памяти и у теста равенства с PostgreSQL. По доступному (шаг 84.1), по резервам
 * (шаг 159) или по публикуемому в канале (шаг 166: товары с числом — первыми, по убыванию; без числа — после); затем SKU байтово, как база
 */
export function compareStockRows(a: StockRow, b: StockRow, sort: StockSort | undefined, channel: string | null | undefined): number {
  // Шаг 223: доступное неизвестно (источник о товаре молчит) — после посчитанного нуля
  const available = (a.available === null ? 1 : 0) - (b.available === null ? 1 : 0) || (b.available ?? 0) - (a.available ?? 0);
  const byAvailable = available || b.reserved - a.reserved;
  let first = 0;
  if (sort === 'RESERVED') first = b.reserved - a.reserved || available;
  else if (sort === 'TO_PUBLISH') {
    if (!channel) throw new Error(TO_PUBLISH_NEEDS_CHANNEL);
    const ka = toPublishKey(a, channel);
    const kb = toPublishKey(b, channel);
    first = (ka === null ? 1 : 0) - (kb === null ? 1 : 0) || (kb ?? 0) - (ka ?? 0) || byAvailable;
  } else first = byAvailable;
  return first || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0) || (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0);
}

// Шаг 159, шаг 168: правило «товар требует внимания» (`stockNeedsAttention`) — в published.ts: его берёт и экран (подпуть без модулей Node)



export interface StockDivergenceRow {
  writeScopeId: string;
  productId: string;
  sku: string;
  channel: string;
  marketplaces: string[];
  sent: number;
  confirmed: number | null;
  status: string;
  errorCode: string | null;
  since: Instant;
}

/**
 * Порт хранилища остатков. Роли разделены [Р-90, Р-102]: административная роль заводит источники, ключи, буферы и
 * единицы записи (человеком, с аудитом); роль остатков `svc_stock` двигает пулы, резервации и записи количества [Р-105].
 */
export interface StockStore {
  stockSources(tenantId: string): Promise<StockSourceRow[]>;
  createStockSource(tenantId: string, input: { mode: StockSourceMode; name: string }, actor: StockActor): Promise<CreateStockSourceResult>;
  /** Файл продавца → внутренний пул: инвентаризация (STOCKTAKE) до целевого значения по каждому найденному товару */
  importStock(tenantId: string, stockSourceId: string, rows: readonly StockImportRow[], actor: StockActor): Promise<StockImportOutcome | { status: 'FORBIDDEN' | 'NOT_INTERNAL_POOL' }>;
  /** Шаг 99 [Р-224]: товары тенанта с остатком в пуле источника — шаблон и примерка импорта остатков */
  stockImportTargets(tenantId: string, stockSourceId: string): Promise<StockImportTarget[] | { status: 'NOT_INTERNAL_POOL' }>;
  /**
   * Шаг 99 [Р-224]: применение импорта остатков ровно по примерке — одной транзакцией, остатки сверяются с примеркой, строка журнала там же.
   * Возвращает `runRecorded: false`, если хранилище журнала не ведёт (в памяти журнал у хранилища цен)
   */
  applyStockImport(tenantId: string, stockSourceId: string, input: { rows: readonly StockApplyRow[]; run?: ImportRunInput },
    actor: StockActor & { bulkJobId?: string }): Promise<StockApplyOutcome>;
  /** Inbound API → пул источника: значение с более старым `asOf` не применяется */
  inboundStock(tenantId: string, stockSourceId: string, rows: readonly InboundStockRow[]): Promise<InboundStockOutcome>;
  /** Ключ Inbound API → тенант и источник; сам ключ сюда не попадает — только префикс и отпечаток */
  resolveInboundKey(keyPrefix: string, keySha256Hex: string): Promise<{ tenantId: string; stockSourceId: string } | null>;
  /**
   * Р-157: подтверждение заказа источником Inbound API. Освобождение по сроку [Р-25] остаётся СТРАХОВКОЙ, а не основным
   * путём: источник, который сообщил об учёте заказа, закрывает резервацию сразу.
   */
  confirmInboundOrders(tenantId: string, stockSourceId: string, orderRefs: readonly string[]): Promise<ConfirmOrdersOutcome>;
  /** Буфер аккаунта + единицы записи QUANTITY для активных предложений продавца + включение синхронизации [Р-6] */
  enableStockSync(tenantId: string, channelAccountId: string, input: EnableStockSyncInput, actor: StockActor): Promise<EnableStockSyncResult>;
  /** Пересчёт публикуемого количества и записи в канал для изменившихся единиц; null — все товары тенанта */
  recalculate(tenantId: string, productIds: readonly string[] | null, now: Instant, options?: { lockTimeoutMs?: number }): Promise<RecalculationOutcome>;
  /** Шаг 60 [Р-202]: состояние записи количества аккаунта — что набирать при подтверждении, ответ о других инструментах, подтверждено ли */
  quantityWritesState?(tenantId: string, channelAccountId: string): Promise<QuantityWritesState | null>;
  /** Шаг 60 [Р-202]: ответ владельца о других инструментах канала — автор и время ставит база */
  answerOtherTools?(tenantId: string, channelAccountId: string, answer: OtherTools, actor: StockActor): Promise<AnswerOtherToolsResult>;
  /** Шаг 60 [Р-202]: владелец подтверждает набранным идентификатором аккаунта, что количество в канале не ведут другие инструменты */
  confirmQuantityWrites?(tenantId: string, channelAccountId: string, typedConfirmation: string, actor: StockActor): Promise<ConfirmQuantityWritesResult>;
  /**
   * Шаг 61 [Р-202]: отзыв подтверждения — тем же порядком, что выдача (владелец, набранный идентификатор аккаунта, журнал, аудит).
   * Запись количества выключается сразу: синхронизация единиц аккаунта выключена, неотправленные версии сняты; включить снова — только
   * новым подтверждением
   */
  revokeQuantityWrites?(tenantId: string, channelAccountId: string, typedConfirmation: string, actor: StockActor): Promise<RevokeQuantityWritesResult>;
  /** Шаг 59 [Р-199]: возвраты — ждущие решения человека первыми, затем последние решённые и сведения по чужим пулам */
  listReturns?(tenantId: string, limit: number): Promise<OrderReturnRow[]>;
  /**
   * Шаг 59 [Р-199]: решение человека о возврате внутреннего пула — «принять на склад» (движение RETURN с автором) или «не принимать».
   * Права (каталог), человек и аудит — у базы
   */
  decideReturn?(tenantId: string, orderReturnId: string, decision: { accept: boolean; note: string | null }, actor: StockActor): Promise<DecideReturnOutcome>;
  /** Шаг 59 [Р-200]: источники Inbound API, молчащие сутки после подтверждения отгруженного заказа; каждая резервация — один раз */
  markSilentInboundSources?(tenantId: string): Promise<Array<{ stockSourceId: string; reservations: number; oldestConfirmedAt: Instant }>>;
  /** Строки заказов канала → резервации [Р-25]: OPEN — создаётся и подтверждается, SHIPPED — списывается, CANCELLED — освобождается */
  recordOrderLines(tenantId: string, channelAccountId: string, lines: readonly OrderLine[], now: Instant): Promise<OrderLinesOutcome>;
  /** Шаг 52: товары аккаунта, чья последняя запись количества упёрлась в бюджет правок прошлого дня витрины — пересчитать после смены суток */
  budgetRolledOverProducts?(tenantId: string, channelAccountId: string): Promise<string[]>;
  /** Шаг 84.1: порядок строк — по убыванию доступного, затем резервов, затем по SKU: экран открывается товарами, которые есть чем продавать */
  stockPage(tenantId: string, query: StockPageQuery): Promise<StockPage>;
  stockDivergences(tenantId: string, limit: number): Promise<StockDivergenceRow[]>;
}

/** Шаг 59 [Р-199]: строка возврата для экрана остатков */
export interface OrderReturnRow {
  orderReturnId: string;
  productId: string;
  sku: string;
  channel: string;
  channelOrderLineRef: string;
  quantity: number;
  /** INTERNAL_POOL — решает человек; иначе — только сведения, остаток ведёт источник [Р-6] */
  sourceMode: string;
  status: 'PENDING' | 'ACCEPTED' | 'DISMISSED' | 'INFO_ONLY';
  reportedAt: Instant;
  decidedAt: Instant | null;
  note: string | null;
}

export type DecideReturnOutcome =
  | { status: 'DECIDED'; productId: string; accepted: boolean }
  | { status: 'NOT_FOUND' | 'NOT_PENDING' | 'FORBIDDEN' };
