import type { CompetitorOffer, CompetitorSnapshot, InboundDelivery, InboundResult, ListingStatusObservation, Money, PriceBasis, PricingHealthObservation } from '@repracer/channel-port';
import { logConservative } from './conservative.ts';
import { marketplaceInfo, SOURCE_ANY_OFFER_CHANGED } from './descriptor.ts';
import { channelError } from './errors.ts';
import { decimalToMinor } from './mapping.ts';
import { openSession, type AmazonAdapterOptions } from './session.ts';

/**
 * Уведомления ANY_OFFER_CHANGED (схема schemas/notifications/AnyOfferChangedNotification.json снимка, ключи с заглавной) и PRICING_HEALTH
 * (PricingHealthNotification.json, ключи со строчной; шаг 23). Доставка — очередь, без подписи [AMZ_C08]: подлинность — совпадение SellerId
 * уведомления с аккаунтом из сообщения [Р-31]. Повтор — тот же NotificationId: журнал приёмника (packages/amazon-notifications) и правило
 * «новее — побеждает» ядра. Данные предложений — Amazon Information ≤ 18 мес [Р-3]; идентификаторы продавцов не агрегируются [Р-10].
 */

interface Price { Amount?: unknown; CurrencyCode?: unknown }
/**
 * Шаг 114: уведомления листингов (notification-type-values; схема ListingsItemStatusChangeNotification.json снимка): ключи с заглавной.
 * LISTINGS_ITEM_STATUS_CHANGE 1.0 — Status (BUYABLE, DISCOVERABLE, DELETED; отсутствие флага — «нет»); LISTINGS_ITEM_ISSUES_CHANGE
 * 2023-12-13 — Severities (ERROR, WARNING, NONE) и EnforcementActions. Схемы ISSUES_CHANGE в снимке моделей нет — форма со страницы
 */
interface ListingNotification {
  NotificationType?: unknown;
  PayloadVersion?: unknown;
  EventTime?: unknown;
  NotificationMetadata?: { NotificationId?: unknown };
  Payload?: { SellerId?: unknown; SellerID?: unknown; MarketplaceId?: unknown; Asin?: unknown; Sku?: unknown; Status?: unknown; Severities?: unknown; EnforcementActions?: unknown };
}
const LISTING_STATUS_TYPES = new Set(['LISTINGS_ITEM_STATUS_CHANGE', 'LISTINGS_ITEM_STATUS_CHANGED']);
const LISTING_ISSUES_TYPE = 'LISTINGS_ITEM_ISSUES_CHANGE';
/** Перечисления значений — слова канала заглавными; список не длиннее дюжины */
const words = (v: unknown, max = 12): string[] | null => (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && /^[A-Z][A-Z_]{0,63}$/.test(x)) ? [...new Set(v as string[])] : null);
interface HealthMoney { amount?: unknown; currencyCode?: unknown }
interface PricingHealth {
  notificationType?: unknown;
  eventTime?: unknown;
  notificationMetadata?: { notificationId?: unknown };
  payload?: {
    sellerId?: unknown; issueType?: unknown;
    offerChangeTrigger?: { marketplaceId?: unknown; asin?: unknown; itemCondition?: unknown; timeOfOfferChange?: unknown };
    summary?: { referencePrice?: { competitivePriceThreshold?: HealthMoney } };
  };
}
/**
 * Шаг 97 [Р-221]: предложение — только поля схемы снимка. Признака «держит Buy Box» (`IsBuyBoxWinner`) в схеме ANY_OFFER_CHANGED НЕТ:
 * прежний разбор читал его, фикстуры его содержали, и дефект прятался (A-29). Держатель Buy Box в уведомлении не назван
 */
interface AocOffer {
  SellerId?: unknown; SubCondition?: unknown; ListingPrice?: Price; Shipping?: Price; IsFulfilledByAmazon?: unknown;
  ShippingTime?: { MinimumHours?: unknown; MaximumHours?: unknown };
  SellerFeedbackRating?: { SellerPositiveFeedbackRating?: unknown; FeedbackCount?: unknown };
}
/** Summary.BuyBoxPrices — цена Buy Box по состоянию товара: цена, доставка, landed; продавца нет */
interface AocBuyBoxPrice { Condition?: unknown; ListingPrice?: Price; Shipping?: Price; LandedPrice?: Price }
interface Notification {
  NotificationType?: unknown;
  NotificationMetadata?: { NotificationId?: unknown };
  Payload?: { AnyOfferChangedNotification?: {
    SellerId?: unknown; OfferChangeTrigger?: { MarketplaceId?: unknown; ASIN?: unknown; ItemCondition?: unknown; TimeOfOfferChange?: unknown };
    Summary?: { BuyBoxPrices?: AocBuyBoxPrice[] }; Offers?: AocOffer[];
  } };
}

function money(p: Price | undefined, basis: PriceBasis): Money | null {
  const minor = decimalToMinor(p?.Amount);
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- шаблон фиксированной длины ^[A-Z]{3}$ — линейно
  return minor === null || typeof p?.CurrencyCode !== 'string' || !/^[A-Z]{3}$/.test(p.CurrencyCode) ? null : { amountMinor: minor, currency: p.CurrencyCode, basis };
}

function days(hours: unknown): number | null {
  return typeof hours === 'number' && Number.isFinite(hours) && hours >= 0 ? Math.ceil(hours / 24) : null;
}

export async function handleInboundAmazon(options: AmazonAdapterOptions, delivery: InboundDelivery): Promise<InboundResult> {
  const ctx = { tenantId: delivery.claimed.tenantId, channelAccountId: delivery.claimed.channelAccountId, correlationId: `amz-inbound:${delivery.receivedAt}` };
  const opened = await openSession(options, ctx);
  if (!opened.ok) return { kind: 'REJECTED', error: opened.error, responseStatus: 404 };
  const { session } = opened;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(delivery.rawBody) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object');
  } catch {
    return { kind: 'REJECTED', error: channelError('VALIDATION', 'BATCH', 'notification body is not a JSON object'), responseStatus: 400 };
  }
  const aoc = raw as Notification;
  const ph = raw as PricingHealth;
  const li = raw as ListingNotification;
  const listingType = typeof li.NotificationType === 'string' && (LISTING_STATUS_TYPES.has(li.NotificationType) || li.NotificationType === LISTING_ISSUES_TYPE)
    ? (li.NotificationType === LISTING_ISSUES_TYPE ? 'LISTING_ISSUES' : 'LISTING_STATUS') : null;
  const type = aoc.NotificationType === 'ANY_OFFER_CHANGED' ? 'ANY_OFFER_CHANGED' : ph.notificationType === 'PRICING_HEALTH' ? 'PRICING_HEALTH' : listingType;
  const id = type === 'PRICING_HEALTH' ? ph.notificationMetadata?.notificationId : aoc.NotificationMetadata?.NotificationId;
  // Тот же допустимый вид, что у приёмника очереди (envelope.ts): иначе приёмник запишет уведомление обработанным, а адаптер его отклонит
  if (!type || typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(id)) {
    return { kind: 'REJECTED', error: channelError('VALIDATION', 'BATCH', 'only ANY_OFFER_CHANGED, PRICING_HEALTH or a listings item notification with a NotificationId is accepted'), responseStatus: 400 };
  }
  logConservative(options.deps.logger, ctx, 'AMZ_C08_NOTIFICATION_NOT_SIGNED', {});
  const sellerId = type === 'ANY_OFFER_CHANGED' ? aoc.Payload?.AnyOfferChangedNotification?.SellerId : type === 'PRICING_HEALTH' ? ph.payload?.sellerId
    // Таблица страницы у LISTINGS_ITEM_STATUS_CHANGE пишет «SellerID», схема и пример — «SellerId»
    : li.Payload?.SellerId ?? li.Payload?.SellerID;
  if (sellerId === undefined || sellerId !== session.sellerId) {
    await options.deps.alerts.raise({ code: 'AMAZON_NOTIFICATION_SELLER_MISMATCH', severity: 'CRITICAL', tenantId: ctx.tenantId, channelAccountId: ctx.channelAccountId,
      correlationId: ctx.correlationId, details: { notificationId: id } });
    return { kind: 'REJECTED', error: channelError('TENANT_MISMATCH', 'ACCOUNT', 'notification SellerId does not match the channel account', { raiseAlert: true }), responseStatus: 200 };
  }
  const marketplaceRaw = type === 'ANY_OFFER_CHANGED' ? aoc.Payload?.AnyOfferChangedNotification?.OfferChangeTrigger?.MarketplaceId
    : type === 'PRICING_HEALTH' ? ph.payload?.offerChangeTrigger?.marketplaceId : li.Payload?.MarketplaceId;
  const marketplace = typeof marketplaceRaw === 'string' ? marketplaceRaw : '';
  const info = marketplaceInfo(marketplace);
  const deliveryId = `amazon:${id}`;
  if (!info || !session.account.marketplaces.includes(marketplace)) {
    options.deps.logger.log({ level: 'WARN', code: 'AMZ_INBOUND_MARKETPLACE_NOT_ENABLED', message: 'notification for a store not enabled on the account is ignored',
      correlationId: ctx.correlationId, tenantId: ctx.tenantId, channelAccountId: ctx.channelAccountId, details: { marketplace } });
    return { kind: 'EVENTS', deliveryId, events: [], acknowledgeStatus: 200 };
  }
  const basis = info.basis as PriceBasis;
  if (type === 'LISTING_STATUS' || type === 'LISTING_ISSUES') return listingNotification(li, type, id, marketplace, deliveryId);
  return type === 'ANY_OFFER_CHANGED' ? anyOfferChanged(aoc, id, marketplace, basis, session.sellerId, deliveryId) : pricingHealth(ph, id, marketplace, basis, deliveryId);
}

/**
 * Шаг 114: статус или проблемы листинга — то же наблюдение, что у обратного чтения и обнаружения. Момент — EventTime (обязателен по
 * схеме); SKU обязателен; проблемы — только версия 2023-12-13, на неё и подписка (1.0 — «deprecated soon»). Неизвестное значение
 * статуса не отказ: отсутствие BUYABLE — «не покупается» по определению страницы, лишнее слово ничего не меняет
 */
function listingNotification(body: ListingNotification, type: 'LISTING_STATUS' | 'LISTING_ISSUES', id: string, marketplace: string, deliveryId: string): InboundResult {
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- класс символов без повтора и шаблоны фиксированной длины — линейно; длина SKU проверена до 200
  const p = body.Payload!;
  const sku = typeof p.Sku === 'string' && p.Sku.length > 0 && p.Sku.length <= 200 && !/[\u0000-\u001f]/.test(p.Sku) ? p.Sku : null;
  const observedAt = instantOf(body.EventTime);
  const refuse = (why: string): InboundResult => ({ kind: 'REJECTED', error: channelError('VALIDATION', 'BATCH', why, { raiseAlert: true }), responseStatus: 400 });
  if (!sku || !observedAt) return refuse('listings item notification lacks Sku or EventTime');
  const base = { marketplace, externalSku: sku, channelProductRef: asinOf(p.Asin), observedAt, source: 'NOTIFICATION' as const, sourceEventId: id };
  let listing: ListingStatusObservation;
  if (type === 'LISTING_STATUS') {
    const values = words(p.Status);
    if (!values) return refuse('LISTINGS_ITEM_STATUS_CHANGE: Status is not a list of status values');
    listing = { ...base, status: { buyable: values.includes('BUYABLE'), discoverable: values.includes('DISCOVERABLE'), deleted: values.includes('DELETED') }, issues: null };
  } else {
    if (body.PayloadVersion !== '2023-12-13') return refuse('LISTINGS_ITEM_ISSUES_CHANGE: only payload version 2023-12-13 is subscribed');
    const severities = words(p.Severities, 3);
    const actions = p.EnforcementActions === undefined ? [] : words(p.EnforcementActions);
    if (!severities || severities.length === 0 || !severities.every((v) => v === 'ERROR' || v === 'WARNING' || v === 'NONE') || !actions) {
      return refuse('LISTINGS_ITEM_ISSUES_CHANGE: Severities or EnforcementActions are not lists of known values');
    }
    listing = { ...base, status: null, issues: { severities, enforcementActions: actions } };
  }
  return { kind: 'EVENTS', deliveryId, events: [{ kind: 'LISTING_STATUS', listing }], acknowledgeStatus: 200 };
}

/** Шаг 97: рейтинг продавца — доля положительных отзывов (0–100) и их число; значение вне схемы не берётся */
function ratingOf(r: AocOffer['SellerFeedbackRating']): { rating?: { positivePct: number; count: number } } {
  const pct = r?.SellerPositiveFeedbackRating;
  const count = r?.FeedbackCount;
  return typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100 && Number.isSafeInteger(count) && (count as number) >= 0
    ? { rating: { positivePct: pct, count: count as number } } : {};
}

const asinOf = (v: unknown) => (typeof v === 'string' && /^[A-Z0-9]{10}$/.test(v) ? v : null);
const instantOf = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

function anyOfferChanged(body: Notification, id: string, marketplace: string, basis: PriceBasis, self: string, deliveryId: string): InboundResult {
  const n = body.Payload!.AnyOfferChangedNotification!;
  const trigger = n.OfferChangeTrigger;
  const asin = asinOf(trigger?.ASIN);
  const observed = instantOf(trigger?.TimeOfOfferChange);
  if (!asin || !observed) return { kind: 'REJECTED', error: channelError('VALIDATION', 'BATCH', 'notification lacks ASIN or TimeOfOfferChange', { raiseAlert: true }), responseStatus: 400 };
  const offers: CompetitorOffer[] = [];
  const condition = typeof trigger?.ItemCondition === 'string' ? trigger.ItemCondition.toLowerCase() : 'new';
  /**
   * Шаг 97 [Р-221]: цена Buy Box — Summary.BuyBoxPrices того же состояния товара; держатель неизвестен (`isSelf: null`): схема его не
   * называет, а угадывать «наш или нет» по совпадению цены нельзя
   */
  let buybox: CompetitorSnapshot['buybox'];
  const bbp = (Array.isArray(n.Summary?.BuyBoxPrices) ? n.Summary!.BuyBoxPrices! : [])
    .find((b) => typeof b?.Condition === 'string' && b.Condition.toLowerCase() === condition);
  if (bbp) {
    const price = money(bbp.ListingPrice, basis);
    const shipping = money(bbp.Shipping, basis);
    if (price && price.amountMinor > 0) buybox = { price, isSelf: null, ...(shipping ? { shipping } : {}) };
  }
  for (const o of Array.isArray(n.Offers) ? n.Offers : []) {
    const price = money(o.ListingPrice, basis);
    if (!price || price.amountMinor === 0) continue;
    const shipping = money(o.Shipping, basis);
    const isSelf = o.SellerId === self;
    const offer: CompetitorOffer = {
      isSelf, ...(typeof o.SellerId === 'string' && !isSelf ? { sellerRef: o.SellerId } : {}), price,
      ...(shipping ? { shipping, totalPrice: { ...price, amountMinor: price.amountMinor + shipping.amountMinor } } : {}),
      ...(typeof o.SubCondition === 'string' ? { condition: o.SubCondition.toLowerCase() } : {}),
      fulfillment: o.IsFulfilledByAmazon === true ? 'AFN' : 'MFN',
      deliveryDays: { min: days(o.ShippingTime?.MinimumHours), max: days(o.ShippingTime?.MaximumHours) },
      ...ratingOf(o.SellerFeedbackRating),
    };
    offers.push(offer);
  }
  const snapshot: CompetitorSnapshot = {
    marketplace, channelProductRef: asin, condition,
    source: SOURCE_ANY_OFFER_CHANGED, sourceEventId: id, observedAt: observed,
    completeness: { kind: 'TOP_N', n: Math.max(1, offers.length) }, ...(buybox ? { buybox } : {}), offers,
  };
  return { kind: 'EVENTS', deliveryId, events: [{ kind: 'COMPETITOR_SNAPSHOT', snapshot }], acknowledgeStatus: 200 };
}

/**
 * PRICING_HEALTH: оффер продавца не может быть Featured Offer из-за неконкурентной цены (notification-type-values). В решение о цене не
 * входит: состояние оффера для экрана товаров. issueType — строка без перечня значений в схеме; порог — summary.referencePrice.competitivePriceThreshold.
 */
function pricingHealth(body: PricingHealth, id: string, marketplace: string, basis: PriceBasis, deliveryId: string): InboundResult {
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- шаблоны фиксированной длины (^[A-Za-z0-9_]{1,64}$, ASIN из 10 знаков) — линейно
  const p = body.payload!;
  const asin = asinOf(p.offerChangeTrigger?.asin);
  const occurredAt = instantOf(p.offerChangeTrigger?.timeOfOfferChange) ?? instantOf(body.eventTime);
  const issueType = typeof p.issueType === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(p.issueType) ? p.issueType : null;
  if (!asin || !occurredAt || !issueType) {
    return { kind: 'REJECTED', error: channelError('VALIDATION', 'BATCH', 'PRICING_HEALTH lacks asin, timeOfOfferChange or issueType', { raiseAlert: true }), responseStatus: 400 };
  }
  const t = p.summary?.referencePrice?.competitivePriceThreshold;
  const health: PricingHealthObservation = {
    marketplace, channelProductRef: asin, condition: typeof p.offerChangeTrigger?.itemCondition === 'string' ? p.offerChangeTrigger.itemCondition.toLowerCase() : 'new',
    issueType, occurredAt, competitivePriceThreshold: money(t ? { Amount: t.amount, CurrencyCode: t.currencyCode } : undefined, basis), sourceEventId: id,
  };
  return { kind: 'EVENTS', deliveryId, events: [{ kind: 'PRICING_HEALTH', health }], acknowledgeStatus: 200 };
}
