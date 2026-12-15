import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ATTENTION_FILTERS, ATTENTION_REASONS, OFFER_MONEY_FILTERS, OFFER_SETUP_FILTERS, type DecisionListView, type OverviewView, type ReadinessView, type ProductListView, type StatusLineView, type StopView, type StrategyListView } from '@repracer/console-model';
import { buildStandWorlds, pgStandJoinMember, pgStandUsers, STAND_AUDIENCE, STAND_EMAILS, STAND_ISSUER, type LiveWorld } from '@repracer/contract-tests/stand';
import { pgStoreFactory } from '@repracer/contract-tests/pg-store';
import { createAuthenticator, staticJwks } from '@repracer/identity';
import { PgIdentityDirectory } from '@repracer/identity/pg';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import { createPool } from '@repracer/pricing-store-pg';
import { decisionCause, DECISION_CAUSES, type DecisionCause } from '@repracer/pricing-pipeline';
import type { StandToken } from '../src/api-types.ts';
import { createStandApi } from '../server/stand-server.ts';
import { parseCsv } from '@repracer/cost-import';
import { runJob } from './run-jobs.ts';

/**
 * Шаг 67 (OQ-248): экраны больше не собирают каталог целиком — каждый называет единицы, которые покажет, и спрашивает базу о каталоге
 * только то, что ему нужно (страница, число и первые предложения, поиск, использование стратегий, влияние остановки, ценообразование
 * канала, первая единица по ключу снимка). Это ВТОРОЕ правило того же, что экран считал по каталогу в памяти, — и тест держит их
 * РАВНЫМИ: на каждом мире стенда, поднятом на PostgreSQL, каждый экран отвечает одинаково через обычный сервер и через сервер, который
 * строит экраны из каталога целиком (`fullCatalogScreens`). Номера неверной формы — тот же отказ, а не 500 приведения типа в базе.
 */
const PG_URL = process.env.REPRACER_PG_URL;
// Р-84: без базы тест не пропускается, а падает
if (!PG_URL) throw new Error('REPRACER_PG_URL is required: database tests do not skip (Р-84)');
const role = (r: string, max = 2) => createPool(PG_URL.replace('svc_app@', `${r}@`), { max, applicationName: 'repracer-screens-targeted' });
const pool = createPool(PG_URL, { max: 6, applicationName: 'repracer-screens-targeted' });
const pools = { scan: role('svc_dispatcher'), fx: role('svc_fx_loader', 1), onboarding: role('svc_onboarding', 1), admin: role('svc_admin', 4),
  bulk: role('svc_bulk_worker'), auth: role('svc_authenticator'), provisioning: role('svc_provisioning', 1) };
let worlds: LiveWorld[] = [];
let targeted: ReturnType<typeof createStandApi>;
let full: ReturnType<typeof createStandApi>;
/**
 * Ревью шага 67, находка 2: равенство двух путей ничего не доказывает, если точечный путь выключился (нет метода у обёртки хранилища,
 * опечатка в условии) — тогда оба сервера строят экраны из каталога целиком. Каждый API получает свои обёртки миров и считает, КАК строил:
 * миров из каталога целиком, миров из названных единиц, фактов и страниц базы
 */
type Calls = { wholeCatalog: number; namedUnits: number; facts: number; pages: number };
const calls = { targeted: { wholeCatalog: 0, namedUnits: 0, facts: 0, pages: 0 } as Calls, full: { wholeCatalog: 0, namedUnits: 0, facts: 0, pages: 0 } as Calls };
const counted = (live: LiveWorld, c: Calls): LiveWorld => ({
  ...live,
  view: (viewer, options) => { if (options?.scopeIds) c.namedUnits += 1; else c.wholeCatalog += 1; return live.view(viewer, options); },
  store: new Proxy(live.store, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || (prop !== 'consoleCatalogFacts' && prop !== 'consoleCatalogPage')) return value;
      return (...args: unknown[]) => { if (prop === 'consoleCatalogFacts') c.facts += 1; else c.pages += 1; return (value as (...a: unknown[]) => unknown).apply(target, args); };
    },
  }),
});

before(async () => {
  const directory = new PgIdentityDirectory(pools.auth as never);
  const memberUsers = await pgStandUsers(directory, pools.onboarding);
  worlds = await buildStandWorlds({
    storeFactory: pgStoreFactory(pool, pools.scan, pools.fx, { memberUsers, memberEmails: STAND_EMAILS, joinMember: pgStandJoinMember(pools.admin, directory),
      adminPool: pools.admin, provisioningPool: pools.provisioning, bulkWorkerPool: pools.bulk }),
  });
  const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  const identity = {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory }),
    simulator: { token: (a: { subject: string; email: string }) => issuer.token(a.subject, { email: a.email }), expiresInSeconds: 900 },
  };
  targeted = createStandApi(worlds.map((w) => counted(w, calls.targeted)), identity);
  full = createStandApi(worlds.map((w) => counted(w, calls.full)), identity, { fullCatalogScreens: true });
});
after(async () => {
  await pool.end();
  for (const p of Object.values(pools)) await p.end();
});

test('step 67 (OQ-248): every screen built from the units it names and the database facts equals the same screen built from the whole catalog, on every stand world', { timeout: 30 * 60_000 }, async () => {
  const r = await targeted({ method: 'POST', url: '/api/stand-issuer/token', body: { role: 'OWNER' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const auth = { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
  const seen = { worlds: 0, strategyScopes: 0, channelPricing: 0, stopImpact: 0, searchHits: 0, searchNarrowed: 0, decisions: 0, rejected: 0, dangerous: 0, feed: 0 };
  const compare = async (url: string) => {
    const [a, b] = await Promise.all([targeted({ method: 'GET', url, body: null, ...auth }), full({ method: 'GET', url, body: null, ...auth })]);
    assert.equal(a.status, b.status, `${url}: status — targeted ${a.status} ${JSON.stringify(a.body).slice(0, 300)}, whole catalog ${b.status}`);
    assert.deepEqual(a.body, b.body, `${url}: the targeted screen equals the screen built from the whole catalog`);
    return a;
  };
  for (const live of worlds) {
    if (!live.store.consoleCatalogFacts) continue;
    const api = (path: string) => `/api/worlds/${encodeURIComponent(live.id)}/${path}`;
    const products = (await compare(api('products?offset=0&limit=7'))).body as ProductListView;
    if (products.page.total === 0) continue;
    seen.worlds += 1;
    const firstId = products.rows[0]!.unit.writeScopeId;
    const unit = products.rows[0]!.unit;
    for (const path of ['products?offset=7&limit=7', 'products?offset=1000&limit=7', 'bounds?offset=0&limit=7', `bounds/${firstId}`, 'bounds/not-a-unit',
      'bounds/00000000-0000-4000-8000-000000000000', 'stock?offset=0&limit=7', 'shadow?offset=0&limit=7', 'jobs', 'compliance?offset=0&limit=7', 'compliance?offset=7&limit=7',
      'feed', `feed?writeScopeId=${firstId}`, 'feed?writeScopeId=not-a-unit', 'feed?writeScopeId=00000000-0000-4000-8000-000000000000',
      'decisions/not-a-decision', `decisions?offset=0&limit=5&writeScopeId=${firstId}`, 'decisions?offset=0&limit=5&writeScopeId=not-a-unit']) {
      await compare(api(path));
    }
    const strategies = (await compare(api('strategies?offset=0&limit=7'))).body as StrategyListView;
    await compare(api('strategies?offset=7&limit=7'));
    seen.strategyScopes += strategies.strategies.reduce((n, s) => n + s.scopeCount, 0);
    seen.channelPricing += strategies.channelPricingOffersTotal;
    const stop = (await compare(api('stop'))).body as StopView;
    seen.stopImpact += stop.storefronts.reduce((n, c) => n + c.impact.prices + c.impact.pendingWritesDropped, 0);
    // Поиск: пустой, по подписи (канал и витрина), по номеру единицы, по куску номера, по ссылке товара, мимо всего
    for (const q of ['', unit.label.slice(0, 6), unit.externalUnitId, unit.externalUnitId.slice(1, 4), unit.channelProductRef, unit.label.toUpperCase().slice(-5), 'zz-no-such-offer']) {
      const found = (await compare(api(`offers?q=${encodeURIComponent(q)}`))).body as { total: number };
      if (q !== '' && found.total > 0) seen.searchHits += 1;
      if (found.total > 0 && found.total < products.page.total) seen.searchNarrowed += 1;
    }
    const decisions = (await compare(api('decisions?offset=0&limit=5'))).body as DecisionListView;
    for (const d of decisions.items.slice(0, 2)) await compare(api(`decisions/${d.decisionId}`));
    seen.decisions += decisions.items.length;
    seen.rejected += ((await compare(api('rejected'))).body as { items: unknown[] }).items.length;
    for (const days of ['7', '30']) seen.dangerous += ((await compare(api(`dangerous?days=${days}`))).body as { items: unknown[] }).items.length;
    seen.feed += ((await compare(api('feed'))).body as { items: unknown[] }).items.length;
  }
  // Сравнение не пустое: каждое правило, переписанное запросом, встретило данные — иначе равенство было бы равенством пустот [Р-94]
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `every rule met data: ${k} = 0 (${JSON.stringify(seen)})`);
  // И пути действительно разные: точечный ни разу не собрал каталог целиком и спрашивал базу фактами и страницами, полный — наоборот
  assert.equal(calls.targeted.wholeCatalog, 0, `the targeted screens never load the whole catalog: ${JSON.stringify(calls)}`);
  assert.ok(calls.targeted.namedUnits > 0 && calls.targeted.facts > 0 && calls.targeted.pages > 0, `the targeted screens ask the database: ${JSON.stringify(calls)}`);
  assert.deepEqual([calls.full.namedUnits, calls.full.facts, calls.full.pages], [0, 0, 0], `the whole-catalog screens read the whole catalog only: ${JSON.stringify(calls)}`);
});

/**
 * Шаг 105 [Р-230]: колонки Buy Box на Offers, фильтры (держатель, витрина, поиск) и сортировка по колонкам — на PostgreSQL группы и порядок
 * по всему каталогу считает база (`consoleCatalogPage`), а страница из каталога целиком — правилом экрана (`buyboxFacts`) по снимку и
 * отрезкам каждой единицы. Равенство двух страниц на всех мирах стенда — это равенство SQL и правила экрана; сравнение не пусто: встречены
 * названный и неизвестный держатель, разрыв и доля
 */
test('step 105 (A) [Р-230], step 118: Offers with the Buy Box columns — every holder and repricing filter, storefront, search and sort of the database equals the screen rule on every stand world', { timeout: 30 * 60_000 }, async () => {
  const r = await targeted({ method: 'POST', url: '/api/stand-issuer/token', body: { role: 'OWNER' } });
  const auth = { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
  const compare = async (url: string) => {
    const [a, b] = await Promise.all([targeted({ method: 'GET', url, body: null, ...auth }), full({ method: 'GET', url, body: null, ...auth })]);
    assert.equal(a.status, b.status, `${url}: status — targeted ${a.status} ${JSON.stringify(a.body).slice(0, 300)}, whole catalog ${b.status}`);
    assert.deepEqual(a.body, b.body, `${url}: the database page equals the screen rule`);
    return a.body as { rows: Array<{ unit: { label: string }; buybox: { holder: { kind: string }; gapMinor: number | null; shareBp: number | null } }>;
      page: { total: number }; filters: { storefronts: Array<{ value: string }> } };
  };
  // Неизвестного держателя (Amazon, A-29) в мирах стенда на PostgreSQL нет — снимков Amazon у них нет; его группу и порядок базы на
  // PostgreSQL сверяет прогон демо США (`demo-us-live.pg.test.ts`, step 105 (A)), где amazon.com есть
  const seen = { worlds: 0, named: 0, gap: 0, share: 0, filtered: 0, storefronts: 0, pricing: 0, attention: 0 };
  for (const live of worlds) {
    if (!live.store.consoleCatalogFacts) continue;
    const api = (path: string) => `/api/worlds/${encodeURIComponent(live.id)}/${path}`;
    const all = await compare(api('products?offset=0&limit=200&bb=1'));
    if (all.page.total === 0) continue;
    seen.worlds += 1;
    for (const row of all.rows) {
      if (row.buybox.holder.kind === 'SELF' || row.buybox.holder.kind === 'OTHER') seen.named += 1;
      if (row.buybox.gapMinor !== null) seen.gap += 1;
      if (row.buybox.shareBp !== null) seen.share += 1;
    }
    for (const holder of ['SELF', 'OTHER', 'NONE', 'UNKNOWN', 'NO_DATA']) {
      const page = await compare(api(`products?offset=0&limit=200&bb=1&holder=${holder}`));
      if (page.page.total > 0 && page.page.total < all.page.total) seen.filtered += 1;
    }
    for (const key of ['holder', 'price', 'gap', 'share']) {
      for (const dir of ['asc', 'desc']) {
        await compare(api(`products?offset=0&limit=200&bb=1&sort=${key}&dir=${dir}`));
        // Страница сортировки — та же выборка базы, что и порядок целиком: вторая страница по три
        await compare(api(`products?offset=3&limit=3&bb=1&sort=${key}&dir=${dir}`));
      }
    }
    // Шаг 118: фильтр «Repricing» — режим единицы; базе и правилу экрана — одно правило (`PRICING_MODE_OF_FILTER`)
    for (const pricing of ['ON', 'OFF']) {
      const page = await compare(api(`products?offset=0&limit=200&bb=1&pricing=${pricing}`));
      if (page.page.total > 0 && page.page.total < all.page.total) seen.pricing += 1;
      await compare(api(`products?offset=0&limit=7&pricing=${pricing}&holder=OTHER&sort=gap&dir=asc`));
    }
    // Шаг 146 (#34): «требует внимания» — любая причина и каждая; базе и правилу экрана — одно правило (`attentionReasons`)
    for (const attention of ATTENTION_FILTERS) {
      const page = await compare(api(`products?offset=0&limit=200&attention=${attention}`));
      if (page.page.total > 0 && page.page.total < all.page.total) seen.attention += 1;
    }
    await compare(api(`products?offset=0&limit=5&bb=1&attention=ANY&sort=gap&dir=desc`));
    for (const sf of all.filters.storefronts) { await compare(api(`products?offset=0&limit=200&bb=1&storefront=${encodeURIComponent(sf.value)}`)); seen.storefronts += 1; }
    const word = all.rows[0]!.unit.label.split(/[ ,·]/).find((x) => x.length > 2) ?? '';
    await compare(api(`products?offset=0&limit=200&bb=1&q=${encodeURIComponent(word)}&sort=price&dir=desc&holder=OTHER`));
    // Колонки выключены — прежняя страница шага 66, фильтры работают и без колонок
    await compare(api(`products?offset=0&limit=7&q=${encodeURIComponent(word)}`));
  }
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `every rule met data: ${k} = 0 (${JSON.stringify(seen)})`);
});

/**
 * Шаг 146 (#34, ярус 1): строка состояния на PostgreSQL — итоги «требует внимания» считает база теми же фрагментами, что фильтр Offers;
 * без базы — правило экрана по каталогу целиком. Ответы двух серверов равны на каждом мире стенда; каждое число строки — ровно `page.total`
 * Offers по её ссылке (итог и каждая причина); остановки — действующие трёх видов на Stop pricing
 */
test('step 146 (#34): the status line — the database equals the screen rule on every stand world; every attention number is the Offers list it links to; stops are the active ones of Stop pricing', { timeout: 20 * 60_000 }, async () => {
  const r = await targeted({ method: 'POST', url: '/api/stand-issuer/token', body: { role: 'OWNER' } });
  const auth = { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
  const get = async <T>(url: string): Promise<T> => {
    const x = await targeted({ method: 'GET', url, body: null, ...auth });
    assert.equal(x.status, 200, `${url}: ${JSON.stringify(x.body).slice(0, 300)}`);
    return x.body as T;
  };
  const seen = { worlds: 0, attention: 0, stops: 0, reasons: new Set<string>() };
  for (const live of worlds) {
    if (!live.store.consoleCatalogFacts) continue;
    const api = (path: string) => `/api/worlds/${encodeURIComponent(live.id)}/${path}`;
    const [a, b] = await Promise.all([targeted({ method: 'GET', url: api('status'), body: null, ...auth }), full({ method: 'GET', url: api('status'), body: null, ...auth })]);
    assert.equal(a.status, 200, `${live.id}: ${JSON.stringify(a.body).slice(0, 300)}`);
    assert.deepEqual(a.body, b.body, `${live.id}: the status line — database = screen rule`);
    const st = a.body as StatusLineView;
    const total = async (filter: string) => (await get<ProductListView>(api(`products?offset=0&limit=1&attention=${filter}`))).page.total;
    assert.equal(await total('ANY'), st.attention.count, `${live.id}: «${st.attention.text}» is the Offers list it links to`);
    for (const reason of ATTENTION_REASONS) {
      const n = await total(reason);
      assert.equal(n, st.attention.reasons.find((x) => x.code === reason)?.count ?? 0, `${live.id}: ${reason} is the Offers list it links to`);
      if (n > 0) seen.reasons.add(reason);
    }
    const stop = await get<StopView>(api('stop'));
    assert.equal(st.stops.count, stop.kinds.reduce((n, k) => n + k.active, 0), `${live.id}: «${st.stops.text}» — the active stops of Stop pricing`);
    seen.worlds += 1;
    if (st.attention.count > 0) seen.attention += 1;
    if (st.stops.count > 0) seen.stops += 1;
  }
  assert.ok(seen.worlds > 0 && seen.attention > 0 && seen.stops > 0, `every part met data: ${JSON.stringify({ ...seen, reasons: [...seen.reasons] })}`);
  assert.ok(seen.reasons.size >= 2, `at least two reasons met data: ${[...seen.reasons].join(', ')}`);
});

/**
 * Шаг 170 (#35): чеклист готовности на PostgreSQL — факты считает база теми же фрагментами, что фильтры Offers (себестоимость, Automate
 * Pricing, рамки Amazon, автоцена, новый Setup), без базы — правило экрана; ответы двух серверов равны на каждом мире стенда. Число каждой
 * ссылки пункта — ровно `page.total` Offers по ней; число пункта рамок — функция стража перевода, и оно равно сумме его выборок. Фильтр Setup
 * сам по себе — база = правило экрана
 */
test('step 170 (#35): readiness — the database equals the screen rule on every stand world; every item number is the Offers selection it links to; Setup filters alike', { timeout: 20 * 60_000 }, async () => {
  const r = await targeted({ method: 'POST', url: '/api/stand-issuer/token', body: { role: 'OWNER' } });
  const auth = { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
  const both = async (url: string) => {
    const [a, b] = await Promise.all([targeted({ method: 'GET', url, body: null, ...auth }), full({ method: 'GET', url, body: null, ...auth })]);
    assert.equal(a.status, 200, `${url}: ${JSON.stringify(a.body).slice(0, 300)}`);
    assert.deepEqual(a.body, b.body, `${url}: database = screen rule`);
    return a.body;
  };
  const seen = { worlds: 0, items: 0, links: 0, setup: 0, codes: new Set<string>() };
  let created = 0;
  for (const live of worlds) {
    if (!live.store.consoleCatalogFacts) continue;
    const api = (path: string) => `/api/worlds/${encodeURIComponent(live.id)}/${path}`;
    const all = (await both(api('products?offset=0&limit=1'))) as ProductListView;
    if (all.page.total === 0) continue;
    seen.worlds += 1;
    /**
     * В мирах стенда у каждого предложения есть стратегия и границы: фильтру Setup не на чем различаться. Новое предложение из обнаружения
     * (штатный путь каталога, Р-179) рождается выключенным, без стратегии, границ и себестоимости — у первого мира с аккаунтом оно одно
     */
    if (created === 0) {
      const account = (await live.store.channelAccounts(live.tenantId)).find((x) => x.marketplaces.length > 0);
      if (account) {
        created = await live.store.recordDiscoveredOffers(live.tenantId, account.channelAccountId, [{ marketplace: account.marketplaces[0]!, externalSku: 'SYN-170-NEW',
          externalUnitId: 'SYN-170-NEW', externalOfferId: 'syn-170-offer', channelProductRef: 'SYN170REF', gtin: null, condition: 'NEW', fulfillment: 'MERCHANT' }]);
      }
    }
    // Каталог — после нового предложения: выборка Setup различает, только когда она не пуста и не весь каталог
    const catalog = ((await both(api('products?offset=0&limit=1'))) as ProductListView).page.total;
    for (const setup of OFFER_SETUP_FILTERS) {
      const page = (await both(api(`products?offset=0&limit=200&setup=${setup}`))) as ProductListView;
      if (page.page.total > 0 && page.page.total < catalog) seen.setup += 1;
    }
    const view = (await both(api('readiness'))) as ReadinessView;
    for (const account of view.accounts) {
      for (const item of [...account.blocks, ...account.advice]) {
        seen.codes.add(item.code);
        const offers = item.links.filter((l) => l.target[0] === 'products');
        if (offers.length === 0) continue;
        seen.items += 1;
        let sum = 0;
        for (const link of offers) {
          const page = (await both(api(`products?offset=0&limit=1&${link.target[2]}`))) as ProductListView;
          assert.equal(page.page.total, link.count, `${live.id} ${item.code}: the number is the Offers selection it links to — ${link.target[2]}`);
          sum += page.page.total;
          seen.links += 1;
        }
        assert.equal(item.count, sum, `${live.id} ${item.code}: the item number is the sum of its selections`);
      }
    }
  }
  assert.equal(created, 1, 'the new offer of discovery is in the catalog');
  assert.ok(seen.worlds > 0 && seen.items > 0 && seen.links > 0 && seen.setup >= 2, `every part met data: ${JSON.stringify({ ...seen, codes: [...seen.codes] })}`);
  for (const code of ['NO_STRATEGY', 'NO_BOUNDS', 'NO_UNIT_COST', 'OFFERS_OFF']) assert.ok(seen.codes.has(code), `${code} met data: ${[...seen.codes].join(', ')}`);
});

/**
 * Шаг 171 (#34, ярус 2): Daily Overview на PostgreSQL. Причины решений считает база выражением `DECISION_CAUSE_SQL` — оно равно правилу
 * `decisionCause` над теми же строками журнала (предыдущее решение предложения — по моменту и номеру); число каждой группы — `total` журнала с
 * фильтром этой причины того же окна; финансовые исключения — база = правило экрана (ответы двух серверов равны), число строки очереди —
 * `total` Offers с фильтром Money
 */
test('step 171 (#34): Overview — the database causes equal the rule over the same decisions; every number is the selection it links to; Money alike', { timeout: 20 * 60_000 }, async () => {
  const r = await targeted({ method: 'POST', url: '/api/stand-issuer/token', body: { role: 'OWNER' } });
  const auth = { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
  const both = async (url: string) => {
    const [a, b] = await Promise.all([targeted({ method: 'GET', url, body: null, ...auth }), full({ method: 'GET', url, body: null, ...auth })]);
    assert.equal(a.status, 200, `${url}: ${JSON.stringify(a.body).slice(0, 300)}`);
    assert.deepEqual(a.body, b.body, `${url}: database = screen rule`);
    return a.body;
  };
  const seen = { worlds: 0, groups: 0, causes: new Set<string>(), money: 0 };
  for (const live of worlds) {
    if (!live.store.consoleCatalogFacts) continue;
    const api = (path: string) => `/api/worlds/${encodeURIComponent(live.id)}/${path}`;
    const view = (await both(api('overview?period=24h'))) as OverviewView;
    seen.worlds += 1;
    // Правило над строками журнала: все решения буфера, предыдущее — по (момент, номер) предложения
    const since = new Date(Date.parse(live.clock.iso()) - 24 * 3_600_000).toISOString();
    const all = (await live.store.decisionPage(live.tenantId, { offset: 0, limit: 100_000 })).items;
    const ordered = [...all].sort((a, b) => Date.parse(a.decidedAt) - Date.parse(b.decidedAt) || (a.decisionId < b.decisionId ? -1 : a.decisionId > b.decisionId ? 1 : 0));
    const prevOf = new Map<string, { strategyId: string | null; strategyVersion: number | null } | null>();
    const lastByScope = new Map<string, { strategyId: string | null; strategyVersion: number | null }>();
    for (const d of ordered) { prevOf.set(d.decisionId, lastByScope.get(d.writeScopeId) ?? null); lastByScope.set(d.writeScopeId, { strategyId: d.strategyId ?? null, strategyVersion: d.strategyVersion ?? null }); }
    const expected = new Map<DecisionCause, { decisions: number; offers: Set<string> }>();
    for (const d of all.filter((x) => Date.parse(x.decidedAt) >= Date.parse(since))) {
      const c = decisionCause(d, prevOf.get(d.decisionId) ?? null);
      const e = expected.get(c) ?? { decisions: 0, offers: new Set<string>() };
      e.decisions += 1; e.offers.add(d.writeScopeId); expected.set(c, e);
    }
    const counted = await live.store.decisionCauses(live.tenantId, since as never);
    assert.deepEqual(counted, DECISION_CAUSES.flatMap((c) => { const e = expected.get(c); return e ? [{ cause: c, decisions: e.decisions, offers: e.offers.size }] : []; }),
      `${live.id}: causes by the database = the rule over the same decisions`);
    for (const g of view.changed.groups) {
      const page = (await both(api(`decisions?offset=0&limit=1&period=24h&cause=${g.cause}`))) as DecisionListView;
      assert.equal(page.page.total, g.decisions, `${live.id} ${g.cause}: the group is the journal of that cause`);
      seen.groups += 1; seen.causes.add(g.cause);
    }
    // Шаг 214 (D-07): распродажа — под «Worth knowing», число и выборка те же. Шаг 216: цена ниже безубыточности — причина строки состояния,
    // её ссылка — выборка «Needs attention». Шаг R2: строки — «Needs you» и «Worth knowing»; каждая строка с числом — выборка, куда ведёт
    for (const line of [...view.needs.items, ...view.worth]) {
      const query = line.target[1] === 'filter' ? line.target[2]! : line.target[1] === 'attention' ? `attention=${line.target[2]}` : null;
      if (query === null || line.count === null) continue;
      const page = (await both(api(`products?offset=0&limit=1&${query}`))) as ProductListView;
      assert.equal(page.page.total, line.count, `${live.id}: ${query} is the Offers selection it links to`);
      if (/money=|BELOW_BREAK_EVEN/.test(query)) seen.money += 1;
    }
    for (const money of OFFER_MONEY_FILTERS) await both(api(`products?offset=0&limit=50&money=${money}`));
  }
  assert.ok(seen.worlds > 0 && seen.groups > 0 && seen.causes.size >= 2 && seen.money > 0, `every part met data: ${JSON.stringify({ ...seen, causes: [...seen.causes] })}`);
});

/**
 * Шаг 105 [Р-230] (E3) на PostgreSQL: выгрузка конкурентов — строки страницы Competition каждого показанного предложения в порядке экрана
 * (снимок, сохранённый базой: у него нет доставки и продавца Buy Box — те же, что видит страница)
 */
test('step 105 (E3) [Р-230]: «Export competitors» on PostgreSQL is the Competition rows of every shown offer, in the screen order', { timeout: 10 * 60_000 }, async () => {
  const r = await targeted({ method: 'POST', url: '/api/stand-issuer/token', body: { role: 'OWNER' } });
  const auth = { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
  const get = async <T>(url: string): Promise<T> => {
    const x = await targeted({ method: 'GET', url, body: null, ...auth });
    assert.equal(x.status, 200, `${url}: ${JSON.stringify(x.body).slice(0, 300)}`);
    return x.body as T;
  };
  let compared = 0;
  for (const live of worlds) {
    if (!live.store.consoleCatalogFacts) continue;
    const api = (path: string) => `/api/worlds/${encodeURIComponent(live.id)}/${path}`;
    const shown = (await get<{ rows: Array<{ unit: { writeScopeId: string } }> }>(api('products?offset=0&limit=200&sort=gap&dir=desc'))).rows;
    const expected: string[][] = [];
    for (const row of shown) {
      const view = await get<{ state: string; rows: Array<{ seller: string; self: boolean; buyBox: boolean | null }> }>(api(`competition/${row.unit.writeScopeId}?period=7d`));
      if (view.state !== 'OK') continue;
      for (const c of view.rows) expected.push([row.unit.writeScopeId, c.self ? 'You' : c.seller === 'unnamed seller' ? '' : c.seller, c.self ? 'yes' : 'no', c.buyBox === true ? 'yes' : c.buyBox === false ? 'no' : '']);
    }
    if (expected.length === 0) continue;
    const created = await targeted({ method: 'POST', url: api('exports'), body: { screen: 'offer-competitors', format: 'csv', query: { sort: 'gap', dir: 'desc' } }, ...auth });
    assert.equal(created.status, 200, `${live.id}: ${JSON.stringify(created.body)}`);
    const jobId = (created.body as { jobId: string }).jobId;
    const job = await runJob(live, jobId, 'en');
    assert.equal(job.status, 'SUCCEEDED', `${live.id}: ${job.error ?? job.headline}`);
    const file = parseCsv((await live.store.bulkJobArtifact(live.tenantId, jobId))!.content).rows;
    const at = (h: string) => { const i = file[0]!.indexOf(h); assert.ok(i >= 0, `${h} in ${file[0]!.join(',')}`); return i; };
    const cols = ['write_scope_id', 'seller', 'is_you', 'holds_buy_box'].map(at);
    assert.deepEqual(file.slice(1).map((l) => cols.map((i) => l[i] ?? '')), expected, `${live.id}: the export is the Competition rows`);
    compared += expected.length;
  }
  assert.ok(compared > 0, 'competitor rows were compared on PostgreSQL');
});
