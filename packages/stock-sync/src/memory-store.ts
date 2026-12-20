import { randomUUID, createHash } from 'node:crypto';
import { systemClock } from '@repracer/channel-port';
import type { Instant, OrderLine } from '@repracer/channel-port';
import { availableOf, publishedQuantity, type StockAllocation } from './published.ts';
import { compareStockRows, TO_PUBLISH_NEEDS_CHANNEL } from './store.ts';

/** Шаг 98 [Р-222]: запись количества подтверждают и отзывают владелец или менеджер — как страж базы (0191) и `OWNER_LEVEL_ROLES` модели */
const OWNER_LEVEL: readonly string[] = ['OWNER', 'MANAGER'];
import type {
  AnswerOtherToolsResult, ConfirmOrdersOutcome, ConfirmQuantityWritesResult, RevokeQuantityWritesResult, OtherTools, QuantityWritesState, CreateStockSourceResult, DecideReturnOutcome, EnableStockSyncInput, EnableStockSyncResult, InboundStockOutcome, InboundStockRow, OrderLinesOutcome, RecalculationOutcome,
  OrderReturnRow, StockActor, StockChannelRow, StockDivergenceRow, StockImportOutcome, StockImportRow, StockPage, StockPageQuery, StockRow, StockSourceMode, StockSourceRow, StockStore,
  StockApplyOutcome, StockApplyRow, StockImportTarget,
} from './store.ts';
import type { ImportRunInput } from '@repracer/pricing-pipeline';
import { stockNeedsAttention } from './published.ts';

/** Запись «в полёте»: ещё не завершена. Тот же список, что у `PgStockStore`: PENDING, DISPATCHED, ACCEPTED */
const IN_FLIGHT = ['PENDING', 'DISPATCHED', 'ACCEPTED'];
/** Завершения, которые расхождением не являются: применено, вытеснено новой версией, удержано тенью [Р-169] */
const NOT_DIVERGED = ['APPLIED', 'SUPERSEDED', 'SHADOW_HELD'];

/** Предложение продавца, остаток которого ведём мы: то, что в базе — активная строка offer_mapping с MERCHANT */
export interface MemoryStockOffer {
  productId: string;
  sku: string;
  /** Шаг 69 (K8): название товара — для поиска и подписи строки экрана остатков */
  title?: string | null;
  /** Шаг 112 [Р-238]: цвет товара — колонкой выгрузки Inventory */
  color?: string | null;
  gtin?: string | null;
  channelAccountId: string;
  channel: string;
  marketplaces: string[];
  externalOfferId: string;
  /** Побочный эффект записи остатка у канала — по возможности канала (Amazon EU: регион) */
  requiresSideEffectsAck?: boolean;
  sideEffectsText?: string | null;
  /** Внешний идентификатор аккаунта в канале — его набирает владелец при подтверждении и отзыве [Р-202]; нет — идентификатор аккаунта */
  externalAccountId?: string;
}

/** `figureAt` — когда источник назвал число (шаг R7): у файла — применение, у системы продавца — `asOf` */
interface Pool { stockSourceId: string; mode: StockSourceMode; productId: string; onHand: number; asOf: Instant | null; figureAt?: Instant }
interface Scope { writeScopeId: string; offer: MemoryStockOffer; enabled: boolean; acknowledged: boolean; lastSent: number | null; version: number }
interface Write { writeScopeId: string; quantity: number; version: number; status: string; at: Instant; errorCode: string | null }
interface Reservation {
  key: string; productId: string; quantity: number; status: 'OPEN' | 'CONSUMED' | 'RELEASED';
  /** Р-25: у внутреннего пула источник — мы сами, резервация подтверждена сразу; у Inbound API её подтверждает источник [Р-157] */
  orderRef: string; stockSourceId: string | null; confirmed: boolean; shippedReported?: boolean;
  /** Шаг 59 [Р-200]: время подтверждения источником — отгруженное по Inbound API вычитается, пока источник не пришлёт остаток позже него */
  confirmedAt?: Instant; channelOrderLineRef?: string; channel?: string;
}

/** Шаг 59 [Р-199]: строка возврата — как `channel_data.order_return` */
export interface MemoryOrderReturn { reservationKey: string; productId: string; quantity: number; foreignPool: boolean; status: 'PENDING' | 'ACCEPTED' | 'DISMISSED' | 'INFO_ONLY'; reportedAt: Instant; decidedAt: Instant | null; note: string | null }

/**
 * Хранилище остатков в памяти — те же правила, что у базы, для стенда без PostgreSQL и юнит-тестов. Записи здесь никто
 * не отправляет (диспетчера в памяти нет): они остаются ждущими, и экран так и говорит.
 */
export class InMemoryStockStore implements StockStore {
  /** Шаг 59 [Р-199]: строки возврата */
  readonly returns: MemoryOrderReturn[] = [];
  private readonly sources = new Map<string, { row: StockSourceRow; keyPrefix?: string; keySha256?: string }>();
  private readonly pools: Pool[] = [];
  private readonly allocations = new Map<string, StockAllocation>();
  private readonly scopes = new Map<string, Scope>();
  private readonly writes: Write[] = [];
  private readonly reservations = new Map<string, Reservation>();
  private readonly canManage: (actor: StockActor) => boolean;

  private readonly offers: readonly MemoryStockOffer[];
  /** Тенант мира: ключ Inbound API принадлежит ему, и Р-31 требует сверки */
  private readonly tenantId: string;
  private readonly now: () => string;
  /** Роль участника — как членство в базе: подтверждает и отзывает запись количества только владелец [Р-202]; без роли — отказ */
  private readonly roleOf: (actor: StockActor) => string | null;
  constructor(offers: readonly MemoryStockOffer[], options: { canManage?: (actor: StockActor) => boolean; roleOf?: (actor: StockActor) => string | null; tenantId?: string; now?: () => string } = {}) {
    this.now = options.now ?? systemClock.now;
    this.offers = offers;
    this.tenantId = options.tenantId ?? 'memory';
    this.canManage = options.canManage ?? (() => true);
    this.roleOf = options.roleOf ?? (() => null);
  }

  async stockSources(): Promise<StockSourceRow[]> {
    return [...this.sources.values()].map(({ row }) => {
      const pools = this.pools.filter((p) => p.stockSourceId === row.stockSourceId);
      return { ...row, products: pools.length, lastFigureAt: pools.map((p) => p.figureAt ?? p.asOf).filter((at): at is Instant => at !== null).sort().at(-1) ?? null };
    });
  }

  async createStockSource(_tenantId: string, input: { mode: StockSourceMode; name: string }, actor: StockActor): Promise<CreateStockSourceResult> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    const stockSourceId = randomUUID();
    const apiKey = input.mode === 'INBOUND_API' ? `rpk_${randomUUID().replace(/-/g, '')}` : null;
    this.sources.set(stockSourceId, {
      row: { stockSourceId, mode: input.mode, name: input.name, status: 'ACTIVE', createdAt: this.now(), products: 0, lastFigureAt: null, hasKey: apiKey !== null },
      ...(apiKey ? { keyPrefix: apiKey.slice(0, 12), keySha256: createHash('sha256').update(apiKey).digest('hex') } : {}),
    });
    return { status: 'CREATED', stockSourceId, apiKey };
  }

  async importStock(_tenantId: string, stockSourceId: string, rows: readonly StockImportRow[], actor: StockActor): Promise<StockImportOutcome | { status: 'FORBIDDEN' | 'NOT_INTERNAL_POOL' }> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    const source = this.sources.get(stockSourceId);
    if (!source || source.row.mode !== 'INTERNAL_POOL') return { status: 'NOT_INTERNAL_POOL' };
    const out: StockImportOutcome = { status: 'APPLIED', matched: 0, changed: 0, unmatched: [], productIds: [], matchedProductIds: [] };
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.sku)) { out.unmatched.push({ sku: r.sku, reason: 'DUPLICATE_SKU' }); continue; }
      seen.add(r.sku);
      if (!Number.isSafeInteger(r.quantity) || r.quantity < 0) { out.unmatched.push({ sku: r.sku, reason: 'BAD_QUANTITY' }); continue; }
      const offer = this.offers.find((o) => o.sku === r.sku);
      if (!offer) { out.unmatched.push({ sku: r.sku, reason: 'UNKNOWN_SKU' }); continue; }
      out.matched += 1;
      out.matchedProductIds.push(offer.productId);
      let pool = this.pools.find((p) => p.stockSourceId === stockSourceId && p.productId === offer.productId);
      if (!pool) { pool = { stockSourceId, mode: 'INTERNAL_POOL', productId: offer.productId, onHand: 0, asOf: null, figureAt: this.now() as Instant }; this.pools.push(pool); }
      if (pool.onHand !== r.quantity) { pool.onHand = r.quantity; pool.figureAt = this.now() as Instant; out.changed += 1; out.productIds.push(offer.productId); }
    }
    return out;
  }

  async stockImportTargets(_tenantId: string, stockSourceId: string): Promise<StockImportTarget[] | { status: 'NOT_INTERNAL_POOL' }> {
    const source = this.sources.get(stockSourceId);
    if (!source || source.row.mode !== 'INTERNAL_POOL') return { status: 'NOT_INTERNAL_POOL' };
    const byProduct = new Map<string, StockImportTarget>();
    for (const o of this.offers) {
      const known = byProduct.get(o.productId);
      const keys = [o.sku, o.gtin ?? null].filter((k): k is string => typeof k === 'string' && k.trim() !== '');
      if (known) { known.keys = [...new Set([...known.keys, ...keys])]; continue; }
      const pool = this.pools.find((p) => p.stockSourceId === stockSourceId && p.productId === o.productId);
      byProduct.set(o.productId, { productId: o.productId, sku: o.sku, title: o.title ?? null, keys, onHand: pool ? pool.onHand : null });
    }
    return [...byProduct.values()];
  }

  async applyStockImport(_tenantId: string, stockSourceId: string, input: { rows: readonly StockApplyRow[]; run?: ImportRunInput }, actor: StockActor): Promise<StockApplyOutcome> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    const source = this.sources.get(stockSourceId);
    if (!source || source.row.mode !== 'INTERNAL_POOL') return { status: 'NOT_INTERNAL_POOL' };
    // Сначала сверка всех строк — применяется целиком или никак
    for (const r of input.rows) {
      const pool = this.pools.find((p) => p.stockSourceId === stockSourceId && p.productId === r.productId);
      if ((pool ? pool.onHand : null) !== r.expectedOnHand) return { status: 'CONFLICT', productId: r.productId };
    }
    const productIds: string[] = [];
    for (const r of input.rows) {
      let pool = this.pools.find((p) => p.stockSourceId === stockSourceId && p.productId === r.productId);
      // Шаг 223: первый ноль товара — тоже изменение, как в базе
      if (!pool || pool.onHand !== r.quantity) productIds.push(r.productId);
      if (!pool) { pool = { stockSourceId, mode: 'INTERNAL_POOL', productId: r.productId, onHand: 0, asOf: null }; this.pools.push(pool); }
      pool.onHand = r.quantity;
      pool.figureAt = this.now() as Instant;
    }
    // Журнал импортов в памяти ведёт хранилище цен: строку пишет обработчик задания (`run` здесь не записывается)
    return { status: 'APPLIED', changed: productIds.length, productIds };
  }

  async inboundStock(_tenantId: string, stockSourceId: string, rows: readonly InboundStockRow[]): Promise<InboundStockOutcome> {
    const out: InboundStockOutcome = { applied: 0, stale: 0, unknownSkus: [], productIds: [], recognizedProductIds: [] };
    for (const r of rows) {
      const offer = this.offers.find((o) => o.sku === r.sku);
      if (!offer) { out.unknownSkus.push(r.sku); continue; }
      out.recognizedProductIds.push(offer.productId);
      let pool = this.pools.find((p) => p.stockSourceId === stockSourceId && p.productId === offer.productId);
      if (!pool) { pool = { stockSourceId, mode: 'INBOUND_API', productId: offer.productId, onHand: 0, asOf: null }; this.pools.push(pool); }
      if (pool.asOf !== null && Date.parse(r.asOf) <= Date.parse(pool.asOf)) { out.stale += 1; continue; }
      pool.onHand = r.quantity; pool.asOf = r.asOf; out.applied += 1; out.productIds.push(offer.productId);
    }
    return out;
  }

  async resolveInboundKey(keyPrefix: string, keySha256Hex: string): Promise<{ tenantId: string; stockSourceId: string } | null> {
    for (const [stockSourceId, s] of this.sources) if (s.keyPrefix === keyPrefix && s.keySha256 === keySha256Hex && s.row.status === 'ACTIVE') return { tenantId: this.tenantId, stockSourceId };
    return null;
  }

  /** Р-157: источник сообщает «заказ учтён» — резервации этого заказа подтверждены; то же правило, что в базе */
  async confirmInboundOrders(_tenantId: string, stockSourceId: string, orderRefs: readonly string[]): Promise<ConfirmOrdersOutcome> {
    const out: ConfirmOrdersOutcome = { confirmed: 0, alreadyConfirmed: [], releasedOrders: [], unknownOrders: [] };
    for (const ref of [...new Set(orderRefs)]) {
      const mine = [...this.reservations.values()].filter((r) => r.orderRef === ref && r.stockSourceId === stockSourceId);
      if (mine.length === 0) { out.unknownOrders.push(ref); continue; }
      const open = mine.filter((r) => r.status === 'OPEN' && !r.confirmed);
      if (open.length === 0) {
        // Те же три случая, что в базе: подтверждён, снят или неизвестен [находка 8 ревью шага 36]
        if (mine.some((r) => r.confirmed || r.status === 'CONSUMED')) out.alreadyConfirmed.push(ref);
        else out.releasedOrders.push(ref);
        continue;
      }
      for (const r of open) {
        r.confirmed = true;
        r.confirmedAt = this.now() as Instant;
        out.confirmed += 1;
        // Отгрузка была до подтверждения — закрывается тем же вызовом
        if (r.shippedReported) { r.status = 'CONSUMED'; const pool = this.pools.find((p) => p.productId === r.productId && p.mode === 'INTERNAL_POOL'); if (pool) pool.onHand = Math.max(0, pool.onHand - r.quantity); }
      }
    }
    return out;
  }

  /** Шаг 60 [Р-202]: ответы о других инструментах и подтверждения записи количества — как в базе */
  readonly otherTools = new Map<string, OtherTools>();
  readonly quantityWritesConfirmed = new Set<string>();

  async answerOtherTools(_tenantId: string, channelAccountId: string, answer: OtherTools, actor: StockActor): Promise<AnswerOtherToolsResult> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    if (!this.offers.some((o) => o.channelAccountId === channelAccountId)) return { status: 'NOT_FOUND' };
    if ((answer === 'STOCK' || answer === 'STOCK_AND_PRICES') && this.quantityWritesConfirmed.has(channelAccountId)) return { status: 'CONFLICT', reason: 'QUANTITY_WRITES_CONFIRMED' };
    this.otherTools.set(channelAccountId, answer);
    return { status: 'ANSWERED' };
  }

  /** Внешний идентификатор аккаунта — у предложений мира; без него (миры без канала) набирается идентификатор аккаунта */
  private externalAccountIdOf(channelAccountId: string): string {
    return this.offers.find((o) => o.channelAccountId === channelAccountId && o.externalAccountId)?.externalAccountId ?? channelAccountId;
  }

  async quantityWritesState(_tenantId: string, channelAccountId: string): Promise<QuantityWritesState | null> {
    if (!this.offers.some((o) => o.channelAccountId === channelAccountId)) return null;
    return { externalAccountId: this.externalAccountIdOf(channelAccountId), otherTools: this.otherTools.get(channelAccountId) ?? null, confirmed: this.quantityWritesConfirmed.has(channelAccountId) };
  }

  /** Шаг 61 (отложенное шага 60): порядок проверок — как у стража базы (0160): право, владелец, состояние, ответ, набранный идентификатор */
  async confirmQuantityWrites(_tenantId: string, channelAccountId: string, typedConfirmation: string, actor: StockActor): Promise<ConfirmQuantityWritesResult> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    if (!this.offers.some((o) => o.channelAccountId === channelAccountId)) return { status: 'NOT_FOUND' };
    // Шаг 98 [Р-222]: как страж базы (0191) — владелец или менеджер
    if (!OWNER_LEVEL.includes(this.roleOf(actor) ?? '')) return { status: 'NOT_OWNER' };
    if (this.quantityWritesConfirmed.has(channelAccountId)) return { status: 'ALREADY_CONFIRMED' };
    const answer = this.otherTools.get(channelAccountId);
    if (!answer) return { status: 'ANSWER_FIRST' };
    // Шаг 62: как в базе — набранное проверяет страж журнала, а «остатки ведёт другой» отказывает страж аккаунта при применении, позже
    if (typedConfirmation.trim() !== this.externalAccountIdOf(channelAccountId)) return { status: 'CONFIRMATION_MISMATCH' };
    if (answer === 'STOCK' || answer === 'STOCK_AND_PRICES') return { status: 'OTHER_TOOL_MANAGES_STOCK' };
    this.quantityWritesConfirmed.add(channelAccountId);
    return { status: 'CONFIRMED' };
  }

  /** Шаг 61 [Р-202]: отзыв — как в базе: синхронизация единиц аккаунта выключена, неотправленные версии сняты */
  async revokeQuantityWrites(_tenantId: string, channelAccountId: string, typedConfirmation: string, actor: StockActor): Promise<RevokeQuantityWritesResult> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    if (!this.offers.some((o) => o.channelAccountId === channelAccountId)) return { status: 'NOT_FOUND' };
    if (!OWNER_LEVEL.includes(this.roleOf(actor) ?? '')) return { status: 'NOT_OWNER' };
    if (!this.quantityWritesConfirmed.has(channelAccountId)) return { status: 'NOT_CONFIRMED' };
    if (typedConfirmation.trim() !== this.externalAccountIdOf(channelAccountId)) return { status: 'CONFIRMATION_MISMATCH' };
    this.quantityWritesConfirmed.delete(channelAccountId);
    const scopes = [...this.scopes.values()].filter((sc) => sc.offer.channelAccountId === channelAccountId);
    let disabledScopes = 0;
    for (const scope of scopes) if (scope.enabled) { scope.enabled = false; disabledScopes += 1; }
    const ids = new Set(scopes.map((sc) => sc.writeScopeId));
    let discardedWrites = 0;
    for (const w of this.writes) {
      if (ids.has(w.writeScopeId) && (w.status === 'PENDING' || w.status === 'BLOCKED' || w.status === 'FAILED')) { w.status = 'DISCARDED_STALE'; discardedWrites += 1; }
    }
    const inFlightWrites = this.writes.filter((w) => ids.has(w.writeScopeId) && (w.status === 'DISPATCHED' || w.status === 'ACCEPTED')).length;
    return { status: 'REVOKED', disabledScopes, discardedWrites, inFlightWrites };
  }

  async enableStockSync(_tenantId: string, channelAccountId: string, input: EnableStockSyncInput, actor: StockActor): Promise<EnableStockSyncResult> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    const offers = this.offers.filter((o) => o.channelAccountId === channelAccountId);
    if (offers.length === 0) return { status: 'NO_OFFERS' };
    if (!this.quantityWritesConfirmed.has(channelAccountId)) return { status: 'NOT_CONFIRMED', otherTools: this.otherTools.get(channelAccountId) ?? null };
    // Шаг 223: как в базе (0246) — без источника остатков отправлять нечего
    if (![...this.sources.values()].some(({ row }) => row.status === 'ACTIVE')) return { status: 'NO_SOURCE' };
    this.allocations.set(channelAccountId, { bufferUnits: input.bufferUnits, maxQuantity: input.maxQuantity, minQuantityToList: input.minQuantityToList });
    let created = 0; let awaitingAck = 0;
    for (const offer of offers) {
      let scope = [...this.scopes.values()].find((s) => s.offer.externalOfferId === offer.externalOfferId && s.offer.channelAccountId === channelAccountId);
      if (!scope) { scope = { writeScopeId: randomUUID(), offer, enabled: false, acknowledged: false, lastSent: null, version: 0 }; this.scopes.set(scope.writeScopeId, scope); created += 1; }
      const needsAck = offer.requiresSideEffectsAck === true;
      if (needsAck && !input.acknowledgeSideEffects) { awaitingAck += 1; continue; }
      scope.acknowledged = needsAck;
      scope.enabled = true;
    }
    return { status: 'ENABLED', scopes: offers.length, created, awaitingAck };
  }

  /** Шаг 223: нет ни одного пула товара — источник о нём молчит, остаток неизвестен (`null`), а не ноль */
  private availableOfProduct(productId: string): { onHand: number | null; reserved: number; available: number | null } {
    // Только действующие источники: число выключенного источника числом не считается — как в базе
    const pools = this.pools.filter((p) => p.productId === productId && this.sources.get(p.stockSourceId)?.row.status === 'ACTIVE');
    const onHand = pools.length === 0 ? null : pools.reduce((a, p) => a + p.onHand, 0);
    // Шаг 59 [Р-200]: отгруженное по Inbound API вычитается, пока источник не пришлёт остаток с asOf позже подтверждения заказа — как в базе
    const inbound = this.pools.find((p) => p.productId === productId && p.mode === 'INBOUND_API');
    const held = (r: Reservation) => r.status === 'CONSUMED' && inbound !== undefined && r.stockSourceId === inbound.stockSourceId
      && (inbound.asOf === null || r.confirmedAt === undefined || Date.parse(inbound.asOf) <= Date.parse(r.confirmedAt));
    const reserved = [...this.reservations.values()].filter((r) => r.productId === productId && (r.status === 'OPEN' || held(r))).reduce((a, r) => a + r.quantity, 0);
    return { onHand, reserved, available: onHand === null ? null : availableOf(onHand, reserved) };
  }

  async recalculate(_tenantId: string, productIds: readonly string[] | null, now: Instant): Promise<RecalculationOutcome> {
    const out: RecalculationOutcome = { writes: [], unchanged: 0, withoutFigure: 0 };
    for (const scope of this.scopes.values()) {
      if (!scope.enabled || (productIds && !productIds.includes(scope.offer.productId))) continue;
      const allocation = this.allocations.get(scope.offer.channelAccountId);
      if (!allocation) continue;
      const { available } = this.availableOfProduct(scope.offer.productId);
      if (available === null) { out.withoutFigure += 1; continue; } // шаг 223: источник о товаре молчит — записи нет
      const q = publishedQuantity(available, allocation);
      if (scope.lastSent === q) { out.unchanged += 1; continue; }
      scope.version += 1; scope.lastSent = q;
      this.writes.push({ writeScopeId: scope.writeScopeId, quantity: q, version: scope.version, status: 'PENDING', at: now, errorCode: null });
      out.writes.push({ writeScopeId: scope.writeScopeId, quantity: q, version: scope.version });
    }
    return out;
  }

  async recordOrderLines(_tenantId: string, channelAccountId: string, lines: readonly OrderLine[], _now: Instant): Promise<OrderLinesOutcome> {
    const out: OrderLinesOutcome = { created: 0, consumed: 0, released: 0, unknownOffers: 0, awaitingConfirmation: 0, returns: 0, productIds: [] };
    for (const line of lines) {
      const offer = this.offers.find((o) => o.channelAccountId === channelAccountId && o.externalOfferId === line.identity.externalOfferId);
      if (!offer) { out.unknownOffers += 1; continue; }
      out.productIds.push(offer.productId); // шаг 57: как в базе — пересчёт у всех сопоставленных строк
      const key = `${channelAccountId}|${line.externalOrderLineRef}|${offer.productId}`;
      const existing = this.reservations.get(key);
      if (!existing) {
        if (line.status === 'CANCELLED' || line.status === 'RETURNED') continue;
        // Пул товара с наибольшим остатком — как в базе; от его источника зависит, кто подтверждает резервацию
        const pool = [...this.pools].filter((x) => x.productId === offer.productId).sort((a, b) => b.onHand - a.onHand)[0];
        this.reservations.set(key, {
          key, productId: offer.productId, quantity: line.quantity, status: 'OPEN', orderRef: line.externalOrderRef,
          stockSourceId: pool?.stockSourceId ?? null, confirmed: (pool?.mode ?? 'INTERNAL_POOL') === 'INTERNAL_POOL',
        });
        out.created += 1; out.productIds.push(offer.productId);
        if (line.status === 'SHIPPED') this.ship(key, out);
        continue;
      }
      // Шаг 59 [Р-199]: как в базе — возврат по отгруженной (или отгружаемой этой же строкой) резервации — строка возврата
      if (line.status === 'RETURNED') {
        if (existing.status === 'RELEASED') continue;
        if (existing.status === 'OPEN') this.ship(key, out);
        if (!this.returns.some((x) => x.reservationKey === key)) {
          const foreignPool = !existing.confirmed || this.pools.some((p) => p.productId === existing.productId && p.mode !== 'INTERNAL_POOL' && p.stockSourceId === existing.stockSourceId);
          this.returns.push({ reservationKey: key, productId: existing.productId, quantity: existing.quantity, foreignPool, status: foreignPool ? 'INFO_ONLY' : 'PENDING', reportedAt: this.now() as Instant, decidedAt: null, note: null });
          out.returns += 1;
        }
        continue;
      }
      if (existing.status !== 'OPEN') continue;
      if (line.status === 'SHIPPED') this.ship(key, out);
      else if (line.status === 'CANCELLED') { existing.status = 'RELEASED'; out.released += 1; out.productIds.push(existing.productId); }
    }
    out.productIds = [...new Set(out.productIds)];
    return out;
  }

  /** Отгрузка: резервация списана, остаток внутреннего пула уменьшен движением ORDER_SHIPPED — как триггер базы */
  private ship(key: string, out: OrderLinesOutcome): void {
    const r = this.reservations.get(key)!;
    // Р-157: пул списывает только ПОДТВЕРЖДЁННАЯ резервация; неподтверждённая — названное число, а не тишина
    if (!r.confirmed) { r.shippedReported = true; out.awaitingConfirmation += 1; return; }
    r.status = 'CONSUMED';
    const pool = this.pools.find((p) => p.productId === r.productId && p.mode === 'INTERNAL_POOL');
    if (pool) pool.onHand = Math.max(0, pool.onHand - r.quantity);
    out.consumed += 1; out.productIds.push(r.productId);
  }

  private channelRow(scope: Scope): StockChannelRow {
    const own = this.writes.filter((w) => w.writeScopeId === scope.writeScopeId).sort((a, b) => b.version - a.version);
    const last = own[0] ?? null;
    const confirmed = own.find((w) => w.status === 'APPLIED') ?? null;
    const allocation = this.allocations.get(scope.offer.channelAccountId) ?? { bufferUnits: 0, maxQuantity: null, minQuantityToList: 0 };
    const { available } = this.availableOfProduct(scope.offer.productId);
    // Расхождение — ОДНО правило на все три места, где оно показывается (строка, список, счётчик); в PostgreSQL то же
    // правило записано один раз в `PgStockStore.DIVERGED_SQL`: ПОСЛЕДНЯЯ запись завершена не применением и повтора нет. Шаг 64:
    // удержанное тенью в канал не уходило — это не расхождение
    const inFlight = own.some((w) => IN_FLIGHT.includes(w.status));
    const diverged = !inFlight && last !== null && !IN_FLIGHT.includes(last.status) && !NOT_DIVERGED.includes(last.status) ? last : null;
    return {
      writeScopeId: scope.writeScopeId, channelAccountId: scope.offer.channelAccountId, channel: scope.offer.channel, marketplaces: scope.offer.marketplaces,
      syncEnabled: scope.enabled, published: available === null ? null : publishedQuantity(available, allocation),
      // Шаг 138 (INV-01): настройки аккаунта, по которым посчитано число; без строки настроек — null, как в PostgreSQL
      allocation: this.allocations.get(scope.offer.channelAccountId) ?? null,
      sent: last ? { quantity: last.quantity, status: last.status, at: last.at, version: last.version } : null,
      confirmed: confirmed ? { quantity: confirmed.quantity, at: confirmed.at } : null,
      divergence: diverged ? { status: diverged.status, since: diverged.at, errorCode: diverged.errorCode } : null,
      sideEffects: { requiresAck: scope.offer.requiresSideEffectsAck === true, acknowledged: scope.acknowledged, text: scope.offer.sideEffectsText ?? null },
    };
  }

  async stockPage(_tenantId: string, query: StockPageQuery): Promise<StockPage> {
    if (query.sort === 'TO_PUBLISH' && !query.channel) throw new Error(TO_PUBLISH_NEEDS_CHANNEL);
    const products = [...new Map(this.offers.map((o) => [o.productId, o])).values()];
    // Шаг 84.1: порядок — как у PostgreSQL: по убыванию доступного, затем резервов, затем по SKU (байтово, как сортировка базы)
    const rows: StockRow[] = products.map((o) => ({
      productId: o.productId, sku: o.sku, title: o.title ?? null, color: o.color ?? null, gtin: o.gtin ?? null, ...this.availableOfProduct(o.productId),
      channels: [...this.scopes.values()].filter((s) => s.offer.productId === o.productId).map((s) => this.channelRow(s)),
      // Шаг 159 (#26): каналы предложений товара — фильтр «канал», как у PostgreSQL
      offerChannels: [...new Set(this.offers.filter((x) => x.productId === o.productId).map((x) => x.channel))].sort(),
    // Шаг 166: порядок — одно правило с PostgreSQL (`compareStockRows`); «по публикуемому» без канала — отказ
    })).sort((a, b) => compareStockRows(a, b, query.sort, query.channel));
    const channelRows = rows.flatMap((r) => r.channels);
    // Шаг 69 (K8): поиск по названию или SKU и фильтр «с резервациями» — тем же правилом, что у PostgreSQL
    const needle = query.search?.trim().toLowerCase() ?? '';
    const matched = rows.filter((r) => (needle === '' || r.sku.toLowerCase().includes(needle) || (r.title ?? '').toLowerCase().includes(needle))
      && (!query.withReservations || r.reserved > 0)
      // Шаг 159 (#26): канал предложения и «требует внимания» — одно правило с PostgreSQL (`stockNeedsAttention`)
      && (!query.channel || (r.offerChannels ?? []).includes(query.channel))
      && (!query.attention || stockNeedsAttention(r)));
    return {
      items: matched.slice(query.offset, query.offset + query.limit), total: matched.length,
      summary: {
        products: rows.length, withStock: rows.filter((r) => (r.onHand ?? 0) > 0).length, synced: channelRows.filter((c) => c.syncEnabled).length,
        pendingWrites: this.writes.filter((w) => IN_FLIGHT.includes(w.status)).length,
        diverged: channelRows.filter((c) => c.divergence !== null).length,
        openReservations: [...this.reservations.values()].filter((r) => r.status === 'OPEN').length,
      },
    };
  }

  async stockDivergences(_tenantId: string, limit: number): Promise<StockDivergenceRow[]> {
    const rows: StockDivergenceRow[] = [];
    for (const scope of this.scopes.values()) {
      const c = this.channelRow(scope);
      if (!c.divergence) continue;
      rows.push({ writeScopeId: scope.writeScopeId, productId: scope.offer.productId, sku: scope.offer.sku, channel: scope.offer.channel, marketplaces: scope.offer.marketplaces,
        sent: c.sent!.quantity, confirmed: c.confirmed?.quantity ?? null, status: c.divergence.status, errorCode: c.divergence.errorCode, since: c.divergence.since });
    }
    return rows.slice(0, limit);
  }
  /**
   * Шаг 59 [Р-199]: возвраты — ждущие решения первыми, как в базе. Идентификатор строки — UUID-вид отпечатка ключа резервации
   * (строка возврата одна на резервацию)
   */
  async listReturns(_tenantId: string, limit: number): Promise<OrderReturnRow[]> {
    const rows = this.returns.map((x): OrderReturnRow => {
      const [channelAccountId = '', lineRef = ''] = x.reservationKey.split('|');
      const reservation = this.reservations.get(x.reservationKey);
      const offer = this.offers.find((o) => o.productId === x.productId && o.channelAccountId === channelAccountId) ?? this.offers.find((o) => o.productId === x.productId);
      const source = reservation?.stockSourceId ? this.sources.get(reservation.stockSourceId)?.row.mode : undefined;
      return {
        orderReturnId: memoryReturnId(x.reservationKey), productId: x.productId, sku: offer?.sku ?? x.productId, channel: offer?.channel ?? '',
        channelOrderLineRef: lineRef, quantity: x.quantity, sourceMode: x.foreignPool ? (source ?? 'INBOUND_API') : 'INTERNAL_POOL',
        status: x.status, reportedAt: x.reportedAt, decidedAt: x.decidedAt, note: x.note,
      };
    });
    return [...rows.filter((r) => r.status === 'PENDING'), ...rows.filter((r) => r.status !== 'PENDING')].slice(0, Math.max(1, Math.min(limit, 500)));
  }

  /** Шаг 59 [Р-199]: «принять на склад» — остаток внутреннего пула растёт на количество возврата; «не принимать» — только решение */
  async decideReturn(_tenantId: string, orderReturnId: string, decision: { accept: boolean; note: string | null }, actor: StockActor): Promise<DecideReturnOutcome> {
    if (!this.canManage(actor)) return { status: 'FORBIDDEN' };
    const x = this.returns.find((r) => memoryReturnId(r.reservationKey) === orderReturnId);
    if (!x) return { status: 'NOT_FOUND' };
    if (x.status !== 'PENDING') return { status: 'NOT_PENDING' };
    if (decision.accept) {
      const reservation = this.reservations.get(x.reservationKey);
      let pool = this.pools.find((p) => p.productId === x.productId && p.mode === 'INTERNAL_POOL' && (!reservation?.stockSourceId || p.stockSourceId === reservation.stockSourceId));
      if (!pool) { pool = { stockSourceId: reservation?.stockSourceId ?? 'memory-return', mode: 'INTERNAL_POOL', productId: x.productId, onHand: 0, asOf: null }; this.pools.push(pool); }
      pool.onHand += x.quantity;
    }
    x.status = decision.accept ? 'ACCEPTED' : 'DISMISSED';
    x.decidedAt = this.now() as Instant;
    x.note = decision.note?.slice(0, 500) ?? null;
    return { status: 'DECIDED', productId: x.productId, accepted: decision.accept };
  }
}

/** Шаг 59 [Р-199]: идентификатор строки возврата в памяти — UUID-вид отпечатка ключа резервации (консоль принимает только UUID) */
function memoryReturnId(reservationKey: string): string {
  const h = createHash('sha256').update(reservationKey).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
