import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BoundsView, DecisionListView, DecisionTrace, ShadowView } from '@repracer/console-model';
import type { StandToken } from '../src/api-types.ts';
import { STAND_AUDIENCE, STAND_ISSUER, type LiveWorld } from '@repracer/contract-tests/stand';
import { amazonLiveWorld, VirtualClock, type AmazonLiveWorld } from '@repracer/contract-tests/live';
import { noViewMajority } from '@repracer/contract-tests/simulator';
import { createAuthenticator, MemoryIdentityDirectory, staticJwks } from '@repracer/identity';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import { createShadowDigest } from '@repracer/alert-delivery/shadow-digest';
import { FakeMail } from '@repracer/alert-delivery/testing';
import { PgPricingStore, PgShadowDigestStore, PgShadowStore, PgStockStore, type PgPool } from '@repracer/pricing-store-pg';
import { createIsolatedDatabase, type IsolatedDatabase } from '../../../packages/pricing-store-pg/test/isolated-db.ts';
import { createStandApi, createStandServer } from '../server/stand-server.ts';

/**
 * Р-172, Р-173 (шаг 42): ВИТРИНА США живым прогоном через консоль [Р-136, Р-142].
 *
 * Что здесь проверяется и почему именно прогоном, а не тестом хранилища:
 *   1) продавец из ЕС торгует на amazon.com: цена в ДОЛЛАРАХ и НЕТТО [Р-58], себестоимость в ЕВРО, и пол маржи считается
 *      через курс ЕЦБ [Р-61]. Сценарий шага 9 был тестом хранилища; теперь он идёт через экраны;
 *   2) у amazon.com НЕ ИЗВЕСТНА граница суток [Р-65, A-03], поэтому боевой режим база не включает — а тень работает.
 *      Это и есть Р-172 в действии: неизвестное свойство держит запись, не показ;
 *   3) дайджест тени на английском несёт ДОЛЛАРЫ [Р-173] — суммы по каждой валюте отдельно [Р-71].
 *
 * Данные синтетические: модель порта Amazon [Р-113], конкуренты и товары сгенерированы.
 */

const WORLD = 'us/amazon';
/** amazon.com [Р-56]: идентификатор витрины подтверждён документацией SP-API (снимок 2026-09-16) */
const US_MARKETPLACE = 'ATVPDKIKX0DER';
const VIRTUAL_HOURS = Number(process.env.REPRACER_US_HOURS ?? 2);
const OFFERS = 40;
const SCREEN_LIMIT_SECONDS = 10;
/**
 * Шаг 115.2: одно предложение первого окна опроса — «Win the Buy Box» у товара, где просмотры делятся без большинства. Номер в мире — `B0LIVE<tag><i>`
 * [Р-235]: остальные предложения мира прежние
 */
const WIN_NO_MAJORITY = Array.from({ length: 20 }, (_, i) => i).find((i) => noViewMajority(`B0LIVE4200${String(i).padStart(2, '0')}`))!;
const WIN_NO_MAJORITY_STRATEGY = { strategyId: 'st-amz-win', version: 1, deadbandMinor: 0, params: { type: 'WIN_BUYBOX' as const, undercutMinor: 1, fulfillmentHandicapMinor: 0, creepUp: false, creepStepBp: 100, atBound: 'CAP' as const } };

let db: IsolatedDatabase;
let world: AmazonLiveWorld;
let clock: VirtualClock;
let server: Server;
let origin = '';
let owner: { authorization: string; cookie: string };
let observer: PgPool;
let deliveryPool: PgPool;
const mail = new FakeMail();
const measured: Array<{ operation: string; seconds: number; status: number }> = [];
const numbers: Record<string, unknown> = {};

const api = (screen: string, param?: string) => `/api/worlds/${encodeURIComponent(WORLD)}/${screen}${param ? `/${param}` : ''}`;

async function call<T>(operation: string, method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ status: number; body: T; seconds: number }> {
  const started = process.hrtime.bigint();
  const r = await fetch(`${origin}${url}`, {
    method,
    headers: { authorization: owner.authorization, cookie: owner.cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  const seconds = Math.round(Number(process.hrtime.bigint() - started) / 1e6) / 1000;
  measured.push({ operation, seconds, status: r.status });
  return { status: r.status, body: (text ? JSON.parse(text) : null) as T, seconds };
}

async function signIn(): Promise<void> {
  const token = await fetch(`${origin}/api/stand-issuer/token?locale=en`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'OWNER' }) });
  owner = { authorization: `Bearer ${((await token.json()) as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
}

/**
 * Ход мира. Решения на Amazon ведут снимки модели и опрос сводки [Р-240]: такт — это `betweenTicks()`: снимки модели (форма ANY_OFFER_CHANGED),
 * срок доставки которых наступил, идут путём решения как данные [Р-128]. Шаг 195.3 [Р-259]: в работе уведомление без подписи — только просьба
 * перечитать; перевод прогона на круг сводки — отложенное «195.3».
 *
 * Рядом — ОДИН опрос на такт: он держит утверждение «тень читает канал по-настоящему» [Р-171] и не нарушает предел
 * канала (один вызов на пять виртуальных минут против разрешённых 0,033 в секунду). Круг опроса планировщика — свой прогон,
 * tests/contract/src/amazon-summary-poll-live.pg.test.ts.
 */
async function advance(hours: number): Promise<void> {
  const pipeline = world.pipelineForDbIds();
  const endMs = clock.nowMs() + hours * 3_600_000;
  while (clock.nowMs() < endMs) {
    const ctx = { tenantId: world.seeded.tenantId, channelAccountId: world.seeded.channelAccountId, correlationId: 'us-shadow', deadline: clock.iso(120_000) };
    /**
     * Опрос идёт ПАКЕТОМ по всем предложениям: `getCompetitiveSummary` принимает до 20 ASIN в запросе (модель,
     * `CompetitiveSummaryRequestList.maxItems`), и ограничитель считает ЗАПРОСЫ, а не товары. Отказ
     * ограничителя — нормальный исход такта, а не ошибка прогона: он и есть жёсткое ограничение канала.
     */
    await pipeline.pollCompetitors(ctx as never,
      world.asins.map((asin) => ({ marketplace: US_MARKETPLACE, channelProductRef: asin, condition: 'new' })) as never,
      { delivery: 'POLL' } as never);
    await clock.sleep(5 * 60_000);
    await world.betweenTicks();
  }
}

before(async () => {
  db = await createIsolatedDatabase('usshadow');
  const appPool: PgPool = db.pool('svc_app', 4);
  const adminPool: PgPool = db.pool('svc_admin', 4);
  deliveryPool = db.pool('svc_alert_delivery', 1);
  clock = new VirtualClock(new Date(Date.now() - 3_600_000).toISOString());
  world = await amazonLiveWorld({
    // Конкурент двигает цену каждые 15 виртуальных минут: за час это даёт видимые предложения без единой записи
    tag: 4200, clock, offers: OFFERS, seed: 4200, lossShare: 0, priceChangeEveryHours: 0.25,
    us: true, engine: true, writeMode: 'SHADOW',
    appPool, adminPool, provisioningPool: db.pool('svc_provisioning', 1), dispatcherPool: db.pool('svc_dispatcher', 2),
    fxLoaderPool: db.pool('svc_fx_loader', 1),
    strategyOf: (i) => (i === WIN_NO_MAJORITY ? WIN_NO_MAJORITY_STRATEGY : undefined) as never,
  });
  const seeded = world.seeded;
  const store = new PgPricingStore(appPool, { adminPool, bulkWorkerPool: db.pool('svc_bulk_worker', 2) });
  const nowIso = () => clock.iso();
  const accounts = [{ channelAccountId: seeded.channelAccountId, channel: 'AMAZON', marketplaces: [US_MARKETPLACE], haltRelease: 'MANUAL_ONLY' as const }];
  const live: LiveWorld = {
    id: WORLD, title: 'amazon.com в тени', description: `${OFFERS} предложений в USD`, tenantId: seeded.tenantId,
    accounts, identityTenantId: seeded.tenantId, membershipAlias: (id) => id, failures: [],
    store: store as never, shadow: new PgShadowStore({ adminPool }),
    stock: new PgStockStore({ adminPool, stockPool: db.pool('svc_stock', 2) }),
    pipeline: world.pipelineForDbIds() as never, clock: { iso: nowIso, nowMs: () => clock.nowMs() } as never,
    callContext: (channelAccountId) => ({ tenantId: seeded.tenantId as never, channelAccountId: channelAccountId as never, correlationId: 'us-shadow', deadline: nowIso() }),
    view: async (viewer, options) => ({
      id: WORLD, title: 'amazon.com в тени', description: `${OFFERS} предложений в USD`, tenantId: seeded.tenantId, now: nowIso(),
      accounts, viewer: { ...viewer }, state: await store.readConsoleState(seeded.tenantId, nowIso() as never, options),
    }) as never,
  };
  const directory = new MemoryIdentityDirectory();
  directory.link({ issuer: STAND_ISSUER, subject: 'us-owner' }, seeded.userId);
  directory.addMembership(seeded.userId, { tenantId: seeded.tenantId, membershipId: seeded.ownerMembershipId, role: 'OWNER' });
  const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  server = createStandServer(createStandApi([live], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory }),
    // Второй фактор ЕСТЬ: отказ включения боя должен приходить от свойства витрины, а не от отсутствия фактора [Р-99]
    simulator: { token: () => issuer.token('us-owner', { email: 'owner@example.invalid', amr: ['pwd', 'otp'] }), expiresInSeconds: 3600 },
  }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await signIn();
  // Язык тенанта — английский: письмо про доллары уходит по-английски [Р-161]
  await adminPool.query(`SELECT set_config('app.tenant_id', $1, false)`, [seeded.tenantId]);
  const observerUrl = new URL(process.env.REPRACER_PG_ADMIN_URL!); observerUrl.pathname = `/${db.name}`;
  const { createPool } = await import('@repracer/pricing-store-pg');
  observer = createPool(observerUrl.toString(), { max: 1, applicationName: 'repracer-us-shadow-observer' });
  await observer.query(`UPDATE tenant_data.tenant SET locale = 'en' WHERE tenant_id = $1`, [seeded.tenantId]);
});

after(async () => {
  console.log(JSON.stringify({ us: { virtualHours: VIRTUAL_HOURS, numbers, operations: measured } }, null, 1));
  server?.close();
  await observer?.end();
  await db?.drop();
});

test('Р-172: у amazon.com не известна граница суток — бой закрыт, тень работает', async () => {
  const screen = await call<ShadowView>('экран тени', 'GET', `${api('shadow')}?offset=0&limit=50`);
  assert.equal(screen.status, 200, JSON.stringify(screen.body));
  assert.ok(screen.seconds < SCREEN_LIMIT_SECONDS, `экран тени: ${screen.seconds} с`);

  const properties = screen.body.properties;
  const unknown = properties.filter((p) => p.blocksLive);
  Object.assign(numbers, {
    properties: properties.map((p) => ({ marketplace: p.marketplace, property: p.propertyText, value: p.valueText, status: p.statusText, closesBy: p.closesByText, question: p.question })),
  });
  assert.equal(properties.length, 3, 'экран называет все три свойства витрины (Р-172)');
  assert.equal(unknown.length, 1, `ровно одно свойство неизвестно: ${JSON.stringify(unknown.map((p) => p.propertyText))}`);
  assert.match(unknown[0]!.propertyText, /Day boundary/, 'неизвестна граница суток');
  assert.equal(unknown[0]!.question, 'A-03', 'вопрос назван кодом');
  // Шаг 69 [Р-204]: граница суток закрывается неделей тени и проверкой команды платформы худшим окном — экран называет процесс
  assert.match(unknown[0]!.closesByText, /usually settled within a week of shadow mode/, 'закрывает его неделя тени и проверка команды платформы');
  // Шаг R5.1 (разбор владельца, п. 2; новое место): закрытый бой ДО нажатия называет чеклист готовности аккаунта в тени — одной фразой
  // продавца и только он; плашка над формой его не повторяет, кнопка неактивна
  const ready = await call<{ accounts: Array<{ channelAccountId: string; canSwitch: boolean; blocks: Array<{ code: string; text: string; links: unknown[] }> }> }>('чеклист готовности', 'GET', api('readiness'));
  const readyAccount = ready.body.accounts.find((a) => a.channelAccountId === world.seeded.channelAccountId);
  assert.ok(readyAccount && !readyAccount.canSwitch && readyAccount.blocks.some((x) => x.code === 'PROPERTY_UNKNOWN' && x.text.includes('amazon.com') && !x.text.includes('·') && x.links.length === 0),
    `экран говорит про закрытый бой ДО нажатия кнопки: ${JSON.stringify(readyAccount)}`);
  assert.equal(screen.body.liveBlockedText, null, 'один раз: плашка над формой чеклист не повторяет');

  // Включение боя владельцем со вторым фактором и верным подтверждением — отказ по свойству витрины
  const { rows: [acc] } = await observer.query(`SELECT external_account_id FROM tenant_data.channel_account WHERE channel_account_id = $1`, [world.seeded.channelAccountId]);
  const live = await call<{ error: { code: string; message: string } }>('включить бой на amazon.com', 'POST', api('shadow', 'mode'),
    { channelAccountId: world.seeded.channelAccountId, toMode: 'LIVE', typedConfirmation: acc!.external_account_id });
  assert.equal(live.status, 409, `бой на витрине с неизвестным свойством: ${JSON.stringify(live.body)}`);
  assert.equal(live.body.error.code, 'PROPERTY_UNKNOWN');
  assert.match(live.body.error.message, /Day boundary|day boundary/i, 'отказ называет СВОЙСТВО, а не «нельзя»');
  // Шаг 68 (K2): отказ перевода amazon.com в бой — словами: витрина, что не подтверждено, кто подтверждает; без ATVPDKIKX0DER и A-03
  assert.match(live.body.error.message, /amazon\.com/, live.body.error.message);
  assert.doesNotMatch(live.body.error.message, /ATVPDKIKX0DER|DAY_BOUNDARY|\bA-\d{2}\b|OQ-\d+|Р-\d+/, live.body.error.message);
  Object.assign(numbers, { liveRefusal: live.body.error.message });
});

test('Р-172, Р-61: движок работает в долларах, пол маржи — из себестоимости в евро через курс ЕЦБ', async () => {
  const started = Date.now();
  await advance(VIRTUAL_HOURS);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  measured.push({ operation: `${VIRTUAL_HOURS} виртуальных часа в тени (amazon.com)`, seconds, status: 200 });

  const { rows: [d] } = await observer.query(
    `SELECT count(*)::int AS n, count(*) FILTER (WHERE shadow)::int AS shadowed,
            count(DISTINCT currency)::int AS currencies, min(currency) AS currency
       FROM channel_data.price_decision WHERE tenant_id = $1`, [world.seeded.tenantId]);
  Object.assign(numbers, { decisions: Number(d!.n), shadowDecisions: Number(d!.shadowed), currency: d!.currency, seconds,
    // Если решений нет — причина видна в журнале мира, а не в догадках: прогон печатает её сам
    worldLog: world.events.slice(0, 6), portStats: world.port.stats });
  assert.ok(Number(d!.n) > 0, `решений за ${VIRTUAL_HOURS} виртуальных часа: ${d!.n}`);
  assert.equal(Number(d!.shadowed), Number(d!.n), 'все решения витрины США помечены тенью');
  assert.equal(Number(d!.currencies), 1, 'валюта решений одна');
  assert.equal(d!.currency, 'USD', 'решения приняты в ДОЛЛАРАХ: валюта — свойство единицы записи [Р-57]');

  // К каналу за это время не ушло ни одного изменяющего запроса: тень [Р-169]
  const applied = await observer.query(
    `SELECT count(*)::int AS n FROM tenant_data.channel_write_history WHERE tenant_id = $1 AND final_status = 'APPLIED'`, [world.seeded.tenantId]);
  const held = await observer.query(
    `SELECT count(*)::int AS n FROM tenant_data.channel_write_history WHERE tenant_id = $1 AND final_status = 'SHADOW_HELD'`, [world.seeded.tenantId]);
  Object.assign(numbers, { appliedWrites: Number(applied.rows[0]!.n), heldWrites: Number(held.rows[0]!.n), patchCalls: world.port.stats.patchCalls });
  assert.equal(Number(applied.rows[0]!.n), 0, 'ни одна запись не применена каналом');
  assert.equal(world.port.stats.patchCalls, 0, 'модель Amazon не получила НИ ОДНОГО patchListingsItem');
  /**
   * Положительный контроль счётчика (находка 17 ревью шага 42): ноль выше что-то значит, только если счётчик вообще растёт.
   * Одна запись, отданная модели НАПРЯМУЮ, мимо диспетчера и тени, обязана его сдвинуть. Идентификаторы — сценарные:
   * порт мира принимает тенанта и аккаунт посева (`amazonLiveWorld`, tag 4200), а не идентификаторы базы.
   */
  const asin = world.asins[0]!;
  await world.port.dispatch({ tenantId: '10000000-0000-4000-8000-000000004200' as never, channelAccountId: '20000000-0000-4000-8000-000000004200' as never,
    correlationId: 'patch-counter-control', deadline: clock.iso(60_000) as never }, {
    batchId: 'patch-counter-control', operation: 'patchListingsItem', budgetCharges: [], requestCount: 1,
    items: [{ channelWriteId: 'patch-counter-control' as never, version: 1, idempotencyKey: 'patch-counter-control', attemptNo: 1,
      writeScope: { writeScopeId: `ws-amz-${asin}` as never, field: 'PRICE', scopeKey: asin, identity: { marketplace: US_MARKETPLACE, externalSku: `SYN-SKU-${asin}`, channelProductRef: asin } },
      value: { field: 'PRICE', price: { amountMinor: 1900, currency: 'USD', basis: 'NET' } } }],
  });
  assert.equal(world.port.stats.patchCalls, 1, 'положительный контроль: запись, отданная модели напрямую, счётчик сдвигает');
  // Тень ЧИТАЕТ по-настоящему [Р-171]: ноль чтений означал бы, что конвейер просто стоял
  Object.assign(numbers, { summaryCalls: world.port.stats.summaryCalls, eventsDelivered: world.port.stats.eventsDelivered });
  assert.ok(world.port.stats.summaryCalls > 0, `чтений конкурентов у канала: ${world.port.stats.summaryCalls}`);
  assert.ok(Number(held.rows[0]!.n) > 0, `записей удержано тенью: ${held.rows[0]!.n}`);

  // Экран границ: пол маржи посчитан из себестоимости в ЕВРО по курсу ЕЦБ, и показан В ДОЛЛАРАХ [Р-61, Р-71]
  const { rows: [scope] } = await observer.query(
    `SELECT write_scope_id FROM tenant_data.write_scope WHERE tenant_id = $1 AND field = 'PRICE' ORDER BY created_at LIMIT 1`, [world.seeded.tenantId]);
  const bounds = await call<BoundsView>('экран границ', 'GET', api('bounds', scope!.write_scope_id as string));
  assert.equal(bounds.status, 200, JSON.stringify(bounds.body));
  Object.assign(numbers, { marginFloor: bounds.body.marginFloor, effectiveFloor: bounds.body.effectiveFloor });
  assert.ok(bounds.body.marginFloor.amount !== null, `пол маржи посчитан: ${JSON.stringify(bounds.body.marginFloor)}`);
  assert.match(bounds.body.marginFloor.amount, /\$/, 'пол маржи показан в ДОЛЛАРАХ, хотя себестоимость в евро');

  // «Почему эта цена»: все шаги решения и суммы в долларах
  const { rows: [decision] } = await observer.query(
    `SELECT price_decision_id FROM channel_data.price_decision WHERE tenant_id = $1 AND outcome = 'APPROVED' ORDER BY decided_at DESC LIMIT 1`, [world.seeded.tenantId]);
  assert.ok(decision, 'есть решение, изменившее цену: иначе объяснять нечего');
  const why = await call<DecisionTrace>('почему эта цена', 'GET', api('decisions', decision!.price_decision_id as string));
  assert.equal(why.status, 200, JSON.stringify(why.body));
  const text = JSON.stringify(why.body);
  assert.match(text, /\$/, 'суммы объяснения — в долларах');
  /**
   * Евро в объяснении витрины США есть РОВНО в одном месте и это главное доказательство Р-61: себестоимость объявлена в
   * евро, и экран показывает сам перевод — «€5.00 → $5.50». Валюта не домыслена: обе названы [Р-71], и курс виден
   * продавцу, а не спрятан в решении.
   */
  const conversion = /€\s?[\d.,]+\s?→\s?\$\s?[\d.,]+/.exec(text.replaceAll('\\u20ac', '€'));
  assert.ok(conversion, `экран показывает перевод себестоимости курсом ЕЦБ: ${text.slice(0, 400)}`);
  Object.assign(numbers, { costConversion: conversion[0] });
  Object.assign(numbers, { whySteps: why.body.steps.length, whySeconds: why.seconds });
  assert.ok(why.body.steps.length >= 5, `шагов объяснения: ${why.body.steps.length}`);
});

/**
 * Шаг 115.2 (решение владельца по докладу 115): причина удержания видна продавцу теми же экранами, что у NO_ELIGIBLE_COMPETITORS: журнал цен и квитанция, через
 * HTTP как браузер [Р-136]. Сумм в причине нет: цену решения показывает своя колонка
 */
test('шаг 115.2: стратегия без держателя — причина в журнале цен и в квитанции, словами, без кодов', async () => {
  const ws = world.seeded.ids.dbId(`ws-amz-${world.asins[WIN_NO_MAJORITY]}`);
  const list = await call<DecisionListView>('журнал решений предложения', 'GET', `${api('decisions')}?writeScopeId=${ws}&outcome=NO_CHANGE&offset=0&limit=50`);
  assert.equal(list.status, 200, JSON.stringify(list.body).slice(0, 300));
  const held = list.body.items.filter((d) => d.reason === 'No single Buy Box holder — kept');
  assert.ok(held.length > 0, `журнал называет причину: ${JSON.stringify(list.body.items.slice(0, 3))}`);
  // Шаг 116 [Р-241]: опрос и уведомления читают одно предложение часто, а причина одна: строк мало, и верхняя называет, сколько раз проверено то же состояние
  assert.ok(held.length <= 3, `повтор причины не плодит строк журнала: ${held.length}`);
  assert.match(held[0]!.checks ?? '', /^Same state on \d+ more checks?, last /, JSON.stringify(held[0]));
  const reasons = new Set<string>();
  for (const item of held.slice(0, 12)) {
    const receipt = await call<DecisionTrace>('квитанция удержания', 'GET', api('decisions', item.decisionId));
    assert.equal(receipt.status, 200, JSON.stringify(receipt.body).slice(0, 300));
    const step = receipt.body.steps.find((s) => s.key === 'STRATEGY');
    assert.equal(step?.items[0]?.label, 'No single Buy Box holder — kept', JSON.stringify(step));
    if (step?.items[0]?.reason) reasons.add(step.items[0].reason.text);
  }
  const text = [...reasons].join(' ');
  assert.match(text, /No seller has more than half of the views/, `снимок опроса с группами просмотров: ${text}`);
  assert.doesNotMatch(text, /BUYBOX_HOLDER|NO_MAJORITY|NOT_NAMED|Р-\d+|A-\d{2}/, text);
  Object.assign(numbers, { holderRequired: { decisions: held.length, reasons: [...reasons] } });
});

test('Р-173: недельный дайджест по-английски несёт ДОЛЛАРЫ и не обещает заработка', async () => {
  const digest = createShadowDigest({ store: new PgShadowDigestStore(deliveryPool), mail,
    // Прогон идёт на часах ТЕКУЩЕЙ недели: письмо о ней (в работе — о прошлой закрытой, находка 3 ревью шага 43)
    sinceDays: 0, now: () => clock.iso(), log: () => undefined });
  const outcome = await digest.send();
  Object.assign(numbers, { digest: outcome });
  assert.equal(outcome.letters, 1, `писем: ${JSON.stringify(outcome)}`);
  const letter = mail.sent[0]!;
  Object.assign(numbers, { digestSubject: letter.subject, digestText: letter.text });
  assert.match(letter.subject, /would have done/, 'письмо по-английски: язык — свойство тенанта [Р-161]');
  assert.doesNotMatch(letter.text, /€/, 'евро в письме витрины США нет');
  const savings = /\$\d+[.,]\d{2}/.exec(letter.text);
  assert.ok(savings, `в письме есть сумма в долларах: ${letter.text}`);
  // Шаг 144 (аудит UX, 1.3): оговорка — «не полученная прибыль», сумма — разница предложенных цен по событиям удержания
  assert.match(letter.text, /Not realized profit/, 'рядом с суммой — оговорка: это не прогноз выручки');
  assert.match(letter.text, /Your floor prevented \d+ price reductions?: \$[\d,]+\.\d{2} in aggregate proposed price differences/, 'события и сумма — честной фразой');

  // Р-174: у письма есть отметка доставки, и второй раз оно не уходит
  const { rows: [row] } = await observer.query(
    `SELECT delivered_at, delivery_kind, floor_savings FROM tenant_data.shadow_digest WHERE tenant_id = $1`, [world.seeded.tenantId]);
  assert.ok(row?.delivered_at, 'отметка доставки стоит');
  Object.assign(numbers, { digestDelivery: { kind: row!.delivery_kind, savings: row!.floor_savings } });
  const again = await digest.send();
  assert.deepEqual([again.letters, again.alreadySent], [0, 1], 'второе письмо за тот же период не уходит [Р-174]');
});
