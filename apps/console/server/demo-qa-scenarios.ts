import { systemClock } from '@repracer/channel-port';
import type { PgPool, PgPricingStore } from '@repracer/pricing-store-pg';
import type { DemoUsScenario } from './demo-us.ts';

/**
 * Шаг 196 (P1 передачи QA Мердана, E1.30): отдельное демо-пространство «QA scenarios — Amazon US» с предложениями в каждом состоянии, которое
 * проверяет экран Offers: положительные случаи фильтров (E1.11…E1.16) и счётчики (E1.29). Четыре прежних демо-пространства не меняются —
 * Мердан записал по ним числа, и они должны совпасть после сброса (E1.31). Мир — тем же посевом, что лёгкие продавцы шага 91 (тень, amazon.com,
 * каталог клиента шага 176); состояния — теми же путями, что в работе: модель порта Amazon отдаёт правило Automate Pricing и рамки без
 * значений настоящему обнаружению, человек выключает автоцену и останавливает аккаунт функциями хранилища консоли, статус листинга — функцией
 * записи наблюдения. Данные синтетические.
 *
 * Товары amazon.com по номеру (номера 0…3 — те же особые товары, что у всех демо США: «только FBA», распродажа, рамки канала):
 */
export const QA_SCENARIO_PRODUCTS = {
  /** Рамки канала Min $16.00 выше нашего пола $14.00 (шаг 107) — «Below channel minimum»; у всех демо США */
  belowChannelMinimum: 3,
  /** Правило автоматического ценообразования Amazon у листинга [Р-115, Р-120] — «Automate Pricing on» */
  automatePricing: 4,
  /** Рамки Min/Max у листинга есть, значений адаптер не читает (A-30, Р-250) — «price limits unknown» */
  limitsUnknown: 5,
  /** Amazon перестал продавать листинг (шаг 114) — «Not buyable on Amazon» */
  notBuyable: 6,
  /** Автоцену выключил человек (шаг 118, Р-242) — «Turned off» */
  turnedOff: 7,
  /** Себестоимости нет — движок не включается [Р-131] — «Missing cost or fees» */
  missingCost: 8,
  /**
   * Шаг 196.4 (E1.11, E1.12, E1.13, E1.16): положительные случаи фильтров Setup, Money и держателя Buy Box — на QA-A их не было ни в одном
   * пространстве. Стратегия не назначена — правило умолчания не задано, как у нового предложения из канала (шаг 103) — «No strategy»
   */
  noStrategy: 9,
  /** Минимума и максимума нет — включить нельзя [Р-43] — «No minimum or maximum price» */
  noBounds: 10,
  /** Продавец поднял себестоимость выше нынешней цены (ввод на странице предложения, шаг 187) — «Price below break-even» (шаг 171) */
  belowBreakEven: 11,
  /** Amazon не показывает Buy Box ни у кого (Featured Offer нет) — держатель «No Buy Box» [Р-230] */
  noBuyBox: 12,
  /** Других продавцов у товара нет — Buy Box у нас: держатель «You» */
  soleSeller: 13,
} as const;
/** Шаг 196.4: предложений на главном аккаунте — особые товары 0…3 всех демо США и состояния 4…13 */
export const QA_MAIN_ACCOUNT_OFFERS = 14;

/** Второй аккаунт продавца на amazon.com — остановлен человеком целиком: «Stopped» у его предложений [Р-69] */
export const QA_STOPPED_ACCOUNT_OFFERS = 2;
export const QA_STOP_NOTE = 'QA scenario: the second seller account is stopped by the owner';
export const QA_TURN_OFF_NOTE = 'QA scenario: repricing turned off by the owner';

/** Сценарий посева amazon.com для `startDemoUsMarket` */
export function qaScenarioMarket(): DemoUsScenario {
  return {
    skus: new Map([
      [QA_SCENARIO_PRODUCTS.automatePricing, { automatedPricing: true }],
      [QA_SCENARIO_PRODUCTS.limitsUnknown, { channelBounds: { minMinor: null, maxMinor: null } }],
      [QA_SCENARIO_PRODUCTS.noBuyBox, { noFeaturedOffer: true }],
    ]),
    withoutCost: new Set([QA_SCENARIO_PRODUCTS.missingCost]),
    withoutStrategy: new Set([QA_SCENARIO_PRODUCTS.noStrategy]),
    withoutBounds: new Set([QA_SCENARIO_PRODUCTS.noBounds]),
    soleSeller: new Set([QA_SCENARIO_PRODUCTS.soleSeller]),
  };
}

/**
 * Состояния после посева и прожатой недели: выключение автоцены человеком, «не продаётся», второй аккаунт с остановкой человеком. Возвращает
 * аккаунт для списка витрин мира. «In progress» (запись в полёте) в тени не бывает по построению: запись рождается удержанной [Р-169], а боевой
 * аккаунт amazon.com база не примет, пока граница суток не подтверждена [Р-172] — этот счётчик проверяется на стенде с боевыми мирами (E1.29)
 */
export async function applyQaScenarios(input: {
  pools: { admin: PgPool };
  store: PgPricingStore;
  seeded: { tenantId: string; userId: string; ownerMembershipId: string };
  amazonAccountId: string;
}): Promise<{ channelAccountId: string; channel: string; marketplaces: string[]; haltRelease: 'MANUAL_ONLY' }> {
  const { pools, store, seeded } = input;
  const { inTenant } = await import('@repracer/pricing-store-pg');
  const { demoProduct } = await import('@repracer/contract-tests/live');
  const { randomUUID } = await import('node:crypto');
  const US = 'ATVPDKIKX0DER';
  const now = systemClock.now();

  const scopes = await inTenant(pools.admin, seeded.tenantId, async (tx) => (await tx.query(
    `SELECT ws.write_scope_id, om.external_sku, om.channel_product_ref
       FROM tenant_data.write_scope ws
       JOIN tenant_data.offer_mapping om ON om.tenant_id = ws.tenant_id AND om.price_write_scope_id = ws.write_scope_id
      WHERE ws.tenant_id = $1 AND ws.channel_account_id = $2 AND ws.field = 'PRICE'
      ORDER BY om.external_sku`, [seeded.tenantId, input.amazonAccountId])).rows as Array<{ write_scope_id: string; external_sku: string; channel_product_ref: string }>, seeded.userId);

  // Автоцену выключает владелец кнопкой «Turn off» — тем же путём хранилища, что консоль (журнал выключения, записка)
  await store.setPricingMode(seeded.tenantId, scopes[QA_SCENARIO_PRODUCTS.turnedOff]!.write_scope_id, 'OFF', seeded.userId, QA_TURN_OFF_NOTE);

  // Amazon перестал продавать листинг: наблюдение статуса — тем же путём, что обнаружение и уведомление LISTINGS_ITEM_STATUS_CHANGE
  const notBuyable = scopes[QA_SCENARIO_PRODUCTS.notBuyable]!;
  const listing = await store.recordListingStatus(seeded.tenantId, input.amazonAccountId, [{
    marketplace: US, externalSku: notBuyable.external_sku, channelProductRef: notBuyable.channel_product_ref, observedAt: now as never,
    source: 'DISCOVERY', sourceEventId: null, status: { buyable: false, discoverable: false, deleted: false },
    issues: { severities: ['ERROR'], enforcementActions: ['LISTING_SUPPRESSED'] },
  }]);
  if (listing.recorded !== 1) throw new Error(`QA scenarios: the not-buyable listing status was not recorded (${listing.recorded})`);

  /**
   * Шаг 196.4 (E1.12): продавец поднял себестоимость выше нынешней цены — вводом на странице предложения (шаг 187), тем же путём хранилища,
   * без второго фактора [Р-144]. $34.00 при комиссии 15 % — безубыточность $40.00: выше нынешней цены, ниже потолка $50.00 (не «пол выше
   * потолка»). В тени подъём к полу удержан — цена на витрине остаётся ниже безубыточности
   */
  const raised = await store.setOfferCost(seeded.tenantId, { writeScopeId: scopes[QA_SCENARIO_PRODUCTS.belowBreakEven]!.write_scope_id, currency: 'USD', unitCostMinor: 3400 },
    { membershipId: seeded.ownerMembershipId, userId: seeded.userId, mfa: false });
  if (raised.status !== 'SAVED') throw new Error(`QA scenarios: the unit cost of the below-break-even offer was not saved (${JSON.stringify(raised)})`);

  // Второй аккаунт продавца на amazon.com: две позиции, себестоимость, границы и стратегия — затем остановка аккаунта человеком
  const second = randomUUID();
  const suffix = seeded.tenantId.replace(/-/g, '').slice(0, 8).toUpperCase();
  await inTenant(pools.admin, seeded.tenantId, (tx) => tx.query(
    `INSERT INTO tenant_data.channel_account (tenant_id, channel_account_id, channel, region, external_account_id, marketplaces, credentials_ref, connected_by_membership_id)
     VALUES ($1, $2, 'AMAZON', 'NA', $3, $4, 'secret-ref:synthetic', $5)`, [seeded.tenantId, second, `A1SYNQASTOP${suffix}`, [US], seeded.ownerMembershipId]), seeded.userId);
  const n = (i: number) => String(i + 1).padStart(2, '0');
  await store.recordDiscoveredOffers(seeded.tenantId, second, Array.from({ length: QA_STOPPED_ACCOUNT_OFFERS }, (_, i) => ({
    marketplace: US, externalSku: `SYN-QA-STOP-${n(i)}`, externalUnitId: null, externalOfferId: null, channelProductRef: `B0QASTOP${n(i)}`,
    gtin: null, condition: 'new', fulfillment: 'MERCHANT',
  })) as never[]);
  await inTenant(pools.admin, seeded.tenantId, async (tx) => {
    const { rows } = await tx.query(
      `SELECT ws.write_scope_id, ws.product_id FROM tenant_data.write_scope ws
        WHERE ws.tenant_id = $1 AND ws.channel_account_id = $2 AND ws.field = 'PRICE' ORDER BY ws.write_scope_id`, [seeded.tenantId, second]);
    if (rows.length !== QA_STOPPED_ACCOUNT_OFFERS) throw new Error(`QA scenarios: ${rows.length} of ${QA_STOPPED_ACCOUNT_OFFERS} offers on the second account`);
    const { rows: [beat] } = await tx.query(
      `SELECT pricing_strategy_id FROM tenant_data.pricing_strategy WHERE tenant_id = $1 AND name = 'Beat the lowest by 1 cent' AND version = 1`, [seeded.tenantId]);
    if (!beat) throw new Error('QA scenarios: the strategy «Beat the lowest by 1 cent» is not seeded');
    const validFrom = new Date(systemClock.nowMs() - 86_400_000).toISOString();
    for (const [i, r] of rows.entries()) {
      await tx.query(
        `INSERT INTO tenant_data.cost_profile (tenant_id, product_id, channel_account_id, marketplace, version, valid_from, currency, purchase_cost_minor, source, created_by_membership_id)
         VALUES ($1, $2, $3, $4, 1, $5, 'USD', 500, 'MANUAL', $6)`, [seeded.tenantId, r.product_id, second, US, validFrom, seeded.ownerMembershipId]);
      await tx.query(
        `INSERT INTO channel_data.fee_estimate (tenant_id, write_scope_id, source, fee_model, fee_schedule_version, computed_at, valid_until)
         VALUES ($1, $2, 'FEE_SCHEDULE', '{"feeRateBp":1500,"fixedFeeMinor":0}', to_char($3::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM'), $3, $3::timestamptz + interval '400 days')`,
        [seeded.tenantId, r.write_scope_id, validFrom]);
      for (const [table, amount] of [['min_price', 1400], ['max_price', 5000]] as const) {
        await tx.query(
          `INSERT INTO tenant_data.${table} (tenant_id, scope_type, write_scope_id, currency, price_basis, amount_minor, is_active, version, created_by_membership_id)
           VALUES ($1, 'WRITE_SCOPE', $2, 'USD', 'NET', $3, true, 1, $4)`, [seeded.tenantId, r.write_scope_id, amount, seeded.ownerMembershipId]);
      }
      const product = demoProduct(180 + i);
      await tx.query(`UPDATE tenant_data.product SET title = $3, color = $4 WHERE tenant_id = $1 AND product_id = $2`, [seeded.tenantId, r.product_id, product.title, product.color]);
      await tx.query(
        `UPDATE tenant_data.write_scope SET pricing_mode = 'ENGINE', pricing_strategy_id = $3, pricing_strategy_version = 1 WHERE tenant_id = $1 AND write_scope_id = $2`,
        [seeded.tenantId, r.write_scope_id, beat.pricing_strategy_id]);
    }
  }, seeded.userId, { mfa: true });
  const stopped = await store.stopPricing(seeded.tenantId, {
    scope: 'CHANNEL_ACCOUNT', channelAccountId: second, marketplace: null, stoppedAt: now as never,
    stoppedByMembershipId: seeded.ownerMembershipId, stoppedByUserId: seeded.userId, note: QA_STOP_NOTE,
  });
  if (stopped.status !== 'STOPPED') throw new Error(`QA scenarios: the second account was not stopped (${stopped.status})`);
  return { channelAccountId: second, channel: 'AMAZON', marketplaces: [US], haltRelease: 'MANUAL_ONLY' };
}
