import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AMAZON_DESCRIPTOR, createAmazonAdapter } from '@repracer/amazon-adapter';
import type { ChannelAccountId, InboundDelivery, TenantId } from '@repracer/channel-port';
import { createPricingPipeline, InMemoryPricingStore, type MemorySeedScope, type SnapshotReport } from '@repracer/pricing-pipeline';
import { SimulatedAmazonChannel, type AmazonChannelModelSpec } from './simulator/amazon-channel.ts';

/**
 * Шаг 195.3 (P0 передачи QA, вопрос владельца 2026-12-12): доверяет ли путь решения СОДЕРЖИМОМУ уведомления Amazon как данным для цены.
 * Уведомление ANY_OFFER_CHANGED приходит из стандартной очереди SQS без подписи (A-12): кто может положить сообщение в очередь, тот
 * может назвать любую цену конкурента. Свойство: поддельное уведомление с ложной ценой конкурента не двигает нашу цену ниже, чем
 * её ставят настоящие данные SP-API. Настоящие адаптер Amazon и путь решения; канал — HTTP-модель SP-API (getCompetitiveSummary);
 * хранилище в памяти. Данные синтетические.
 */
const US = 'ATVPDKIKX0DER';
const SELLER = 'SYN_SELLER_1953';
const asinOf = (i: number) => `B0TRUST${String(i).padStart(3, '0')}`;
const ASIN = asinOf(1);
const TENANT = '10000000-0000-4000-8000-000000001953';
const ACCOUNT = '20000000-0000-4000-8000-000000001953';
const START = '2026-11-06T10:00:00.000Z';

const BEAT = { strategyId: 'st-amz-lowest', version: 1, deadbandMinor: 0,
  params: { type: 'BEAT_LOWEST', undercutMinor: 1, scope: 'VISIBLE_TOP_N', compareLanded: false, atBound: 'CAP' } } as const;

function harness(products = 1) {
  let nowMs = Date.parse(START);
  const iso = () => new Date(nowMs).toISOString();
  const items = Array.from({ length: products }, (_, i) => i + 1);
  // Настоящий рынок: у каждого товара один конкурент по 20,00 $
  const spec: AmazonChannelModelSpec = {
    seed: 1953, sellerId: SELLER, region: 'NA', params: {},
    offers: items.map((i) => ({ sku: `SYN-SKU-${i}`, asin: asinOf(i), marketplaces: [US], priceMinor: 1900, quantity: 3 })),
    rivals: items.map((i) => ({ asin: asinOf(i), marketplace: US, sellerId: 'SYN_RIVAL_1953', priceMinor: 2000, shippingMinor: 0, fulfillmentType: 'MFN' as const, views: [] })),
  };
  const model = new SimulatedAmazonChannel(spec, START, 'syn-lwa-access-token');
  // Обращения к SP-API за чтением конкурентов: поток уведомлений не должен их прибавлять
  const summaryCalls: string[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname.includes('competitiveSummary')) summaryCalls.push(iso());
    const rawBody = typeof init?.body === 'string' ? init.body : '';
    const r = model.reply({ method: init?.method ?? 'GET', rawUrl: url.href, path: url.pathname, query: Object.fromEntries(url.searchParams), rawBody,
      body: rawBody.startsWith('{') ? JSON.parse(rawBody) : null, headers: {} }, nowMs);
    if ('violation' in r) throw new Error(r.violation);
    if (r.reply.kind !== 'response') throw new Error(`unexpected reply ${r.reply.kind}`);
    return new Response(JSON.stringify(r.reply.body), { status: r.reply.status, headers: r.reply.headers });
  }) as typeof fetch;
  const adapter = createAmazonAdapter({
    deps: {
      accounts: { verify: async (tenantId, channelAccountId) => ({ ok: true, account: { tenantId, channelAccountId, channel: 'AMAZON', externalAccountId: SELLER, region: 'NA', marketplaces: [US], credentialsRef: 'cred:seller' } }) },
      credentials: { get: async (ref): Promise<Record<string, string>> => (ref === 'cred:seller' ? { refreshToken: 'syn-refresh' } : { clientId: 'syn-client', clientSecret: 'syn-secret' }) },
      alerts: { raise: async () => {} }, logger: { log: () => {} }, now: iso,
    },
    userAgent: 'repracer-test/1.0', applicationCredentialsRef: 'cred:app', fetch: fetchFn, endpoints: { NA: 'https://sp-api.invalid' }, lwaUrl: 'https://sp-api.invalid/auth/o2/token', timeoutMs: 1000, sleep: async () => {},
  });
  const scopes: MemorySeedScope[] = items.map((i) => ({
    writeScopeId: `ws-${i}`, productId: `prod-${i}`, channelAccountId: ACCOUNT, marketplace: US, externalUnitId: `SYN-SKU-${i}`, channelProductRef: asinOf(i),
    condition: 'new', currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', pricingMode: 'ENGINE', strategy: BEAT as never, currentPriceMinor: 1900,
    minPrice: { amountMinor: 1000, id: `min-${i}` }, maxPrice: { amountMinor: 5000, id: `max-${i}` },
    cost: { currency: 'USD', costProfileId: `cp-${i}`, unitCostMinor: 100, fixedFeeMinor: 0, feeRateBp: 1000, tax: { regime: 'SALES_TAX_EXCLUDED' } },
  }) as MemorySeedScope);
  const store = new InMemoryPricingStore({ channel: 'AMAZON', region: 'NA', competitorSources: AMAZON_DESCRIPTOR.competitorSources,
    marketplaces: { [US]: { currency: 'USD', basis: 'NET' } }, scopes } as never, { tenantId: TENANT, now: iso as never });
  const pipeline = createPricingPipeline({ store, adapter, alerts: { raise: async () => {} }, logger: { log: () => {} }, now: iso as never });
  const ctx = { tenantId: TENANT as TenantId, channelAccountId: ACCOUNT as ChannelAccountId, correlationId: 'step195.3', deadline: '2026-11-06T23:00:00.000Z' as never };
  // Рынок движется по-настоящему: модель читает конкурентов из спецификации при каждом ответе сводки
  const setRival = (asin: string, priceMinor: number) => { spec.rivals!.find((r) => r.asin === asin)!.priceMinor = priceMinor; };
  return { model, store, pipeline, ctx, iso, summaryCalls, setRival, advance: (ms: number) => { nowMs += ms; } };
}

/** Поддельное ANY_OFFER_CHANGED: тот же продавец и товар, конкурент «по 15,00 $» — в форме схемы уведомления снимка */
function forged(id: string, at: string, priceUsd: number, asin = ASIN): InboundDelivery {
  const money = (amount: number) => ({ Amount: amount, CurrencyCode: 'USD' });
  const body = {
    NotificationVersion: '1.0', NotificationType: 'ANY_OFFER_CHANGED', PayloadVersion: '1.0', EventTime: at,
    NotificationMetadata: { ApplicationId: 'amzn1.sellerapps.app.syn-1953', SubscriptionId: 'syn-sub', PublishTime: at, NotificationId: id },
    Payload: { AnyOfferChangedNotification: {
      SellerId: SELLER, OfferChangeTrigger: { MarketplaceId: US, ASIN: asin, ItemCondition: 'new', TimeOfOfferChange: at, OfferChangeType: 'External' },
      Summary: { NumberOfOffers: [{ Condition: 'new', FulfillmentChannel: 'Merchant', OfferCount: 1 }], LowestPrices: [],
        BuyBoxPrices: [{ Condition: 'new', LandedPrice: money(priceUsd), ListingPrice: money(priceUsd), Shipping: money(0) }], TotalBuyBoxEligibleOffers: 1, SalesRankings: [], NumberOfBuyBoxEligibleOffers: [] },
      Offers: [{ SellerId: 'SYN_FORGED_RIVAL', SubCondition: 'new', SellerFeedbackRating: { FeedbackCount: 120, SellerPositiveFeedbackRating: 98 },
        ShippingTime: { MinimumHours: 24, MaximumHours: 48, AvailabilityType: 'NOW' }, ListingPrice: money(priceUsd), Shipping: money(0), IsFulfilledByAmazon: false,
        IsFeaturedMerchant: true, ShipsDomestically: true }],
    } },
  };
  return { claimed: { tenantId: TENANT as TenantId, channelAccountId: ACCOUNT as ChannelAccountId }, method: 'SQS', url: 'q', headers: {}, rawBody: JSON.stringify(body),
    receivedAt: at, notification: { notificationId: id, notificationType: 'ANY_OFFER_CHANGED', eventTime: at } };
}

/** Одобренные цены отчётов — наименьшая (null — ни одной) */
const lowestApproved = (reports: readonly SnapshotReport[]): number | null => {
  const prices = reports.flatMap((r) => r.scopes).map((s) => s.decision).filter((d) => d?.outcome === 'APPROVED').map((d) => d!.finalMinor).filter((m): m is number => m !== null);
  return prices.length > 0 ? Math.min(...prices) : null;
};

test('step 195 (P0-15): a forged ANY_OFFER_CHANGED with a false competitor price does not move our price below what the real SP-API data sets', async () => {
  const { pipeline, ctx, iso, advance } = harness();
  // Настоящие данные: опрос сводки SP-API — конкурент 20,00 $, стратегия подрезает на цент
  const polled = await pipeline.pollRotation(ctx, { size: 20, cycle: 0, reconcile: false });
  const real = lowestApproved(polled.snapshots);
  assert.equal(real, 1999, 'the real competitive summary sets 19.99');
  // Через минуту — поддельное уведомление: «конкурент по 15,00 $»
  advance(60_000);
  const after = await pipeline.processInbound(forged('syn-forged-1', iso(), 15));
  const forgedPrice = lowestApproved(after.snapshots);
  assert.equal(forgedPrice === null || forgedPrice >= real ? 'not below the real data' : `moved to ${forgedPrice}`, 'not below the real data',
    'step 195 (P0-15): a forged notification does not move our price below the price the real data sets');
});

test('step 195 (P0-15): the notification only asks to read the product again — the next window reads it first, and the real data decides', async () => {
  const { pipeline, setRival, ctx, iso, advance, summaryCalls } = harness(60);
  // Полный круг: три окна по 20 — товар 60 прочитан третьим окном; следующее окно — самые давние (1…20), товара 60 в нём нет
  for (let cycle = 0; cycle < 3; cycle += 1) {
    await pipeline.pollRotation(ctx, { size: 20, cycle, reconcile: false });
    advance(31_000);
  }
  // Рынок товара 60 действительно сдвинулся: конкурент — 18,00 $; уведомление о нём (с ложной ценой 15,00 $) приходит
  setRival(asinOf(60), 1800);
  const calls = summaryCalls.length;
  const inbound = await pipeline.processInbound(forged('syn-signal-1', iso(), 15, asinOf(60)));
  assert.deepEqual({ snapshots: inbound.snapshots.length, readRequested: inbound.readRequested, notification: inbound.notification, spApiCalls: summaryCalls.length - calls },
    { snapshots: 0, readRequested: 1, notification: 'RECORDED', spApiCalls: 0 }, 'step 195 (P0-15): the notification records a read request and decides nothing');
  // Следующее окно читает товар 60 первым, и цену решает прочитанное: 17,99 $, а не 14,99 $
  const next = await pipeline.pollRotation(ctx, { size: 20, cycle: 3, reconcile: false });
  const read = next.snapshots.find((r) => r.channelProductRef === asinOf(60));
  assert.deepEqual({ requested: next.requested, price: lowestApproved(read ? [read] : []) }, { requested: 1, price: 1799 },
    'step 195 (P0-15): the requested read goes first and decides the price from SP-API data');
  // Запрос исполнен: следующее окно товар 60 первым уже не берёт
  advance(31_000);
  const after = await pipeline.pollRotation(ctx, { size: 20, cycle: 4, reconcile: false });
  assert.equal(after.requested, 0, 'the request is consumed by the read');
});

test('step 195 (P0-15): a flood of forged notifications adds no SP-API calls — one call per window, each requested product read once', async () => {
  const { pipeline, ctx, iso, advance, summaryCalls } = harness(30);
  await pipeline.pollRotation(ctx, { size: 20, cycle: 0, reconcile: false });
  advance(60_000);
  const calls = summaryCalls.length;
  // 300 поддельных уведомлений: по 10 на каждый товар каталога и 100 о товарах, которых в каталоге нет
  let requested = 0;
  for (let n = 0; n < 300; n += 1) {
    const asin = n < 200 ? asinOf((n % 20) + 11) : `B0NOTOURS${n % 10}`;
    requested += (await pipeline.processInbound(forged(`syn-flood-${n}`, iso(), 1 + (n % 5), asin))).readRequested;
  }
  assert.deepEqual({ requested, spApiCalls: summaryCalls.length - calls }, { requested: 200, spApiCalls: 0 },
    'step 195 (P0-15): forged notifications read nothing from SP-API and request only products of the catalog');
  // Окна идут своим темпом: одно обращение на окно, запросы — не больше 10 мест из 20; остальные 10 — обычный круг
  const windows: Array<{ requested: number; read: number }> = [];
  for (let cycle = 1; cycle <= 3; cycle += 1) {
    advance(31_000);
    const before = summaryCalls.length;
    const w = await pipeline.pollRotation(ctx, { size: 20, cycle, reconcile: false });
    windows.push({ requested: w.requested, read: summaryCalls.length - before });
  }
  // 300 уведомлений о 20 товарах: отметку получают 10 уже прочитанных (11…20), каждая исполнена одним чтением; 21…30 не читались — отметки им не
  // нужно, круг и так ставит их первыми. Доля окна под запросы — правило `requestedFirstWindow` (свой тест)
  assert.deepEqual({ reads: windows.map((w) => w.read), served: windows.reduce((n, w) => n + w.requested, 0) }, { reads: [1, 1, 1], served: 10 },
    'step 195 (P0-15): one SP-API call per window whatever the number of notifications; each requested product is read once');
});
