import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { boundsView, describe, NO_SELECTION, EXPORT_HEADERS, EXPORT_MAX_ROWS, fileNamePart, messagesFor, readableHeader, type ConnectionsView, type EnableResultView, type OnboardingView, type StockView, type DecisionListView, type BulkJobView, type ComplianceView, type CompetitionView, type UnchangedView, type ReadinessView, type OverviewView, type ImportCheckView, type DiscountCheckView, type BoundsDiffView, type BoundsView, type DangerousReportView, type DecisionListItem, type DecisionTrace, type Locale, type PriceFeedView, type ProductListView, type RejectedView, type StopPlan, type StopView, type StrategyListView, type StrategyPreviewView } from '@repracer/console-model';
import { buildStandWorlds, memoryStandDirectory, STAND_ACCOUNTS, STAND_AUDIENCE, STAND_ISSUER, type LiveWorld } from '@repracer/contract-tests/stand';
import { createAuthenticator, staticJwks } from '@repracer/identity';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import type { BoundsIndexView, DiscountAnnounceResponse, EnableResult, JobCreatedResponse, SessionView, StandToken, WorldSummary } from '../src/api-types.ts';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { parseCsv, parseXlsx } from '@repracer/cost-import';
import { createStandApi, createStandServer, EVIDENCE_MAX_DAYS, resolveStandIdentityMode, standTokenSecondsOf } from '../server/stand-server.ts';
import type { AddressInfo } from 'node:net';
import { runJob, runPendingJobs } from './run-jobs.ts';
import { prepareStep107, SELLER107, SELLER_ID_107 } from './step107-world.ts';
import { colorsWorld } from './colors-world.ts';
import { execFile } from 'node:child_process';

/**
 * Интерфейс на мирах стенда (хранилище в памяти): вход через токен поставщика identity [Р-78] (на стенде — имитатор),
 * роли из членств при каждом запросе, права администратора и менеджера цен [OQ-129], журнал аудита остановок с автором —
 * пользователем токена [Р-76, находка 4], NO_OP без слепка [Р-74], тексты DE/EN [Р-72]. Экраны рендерятся теми же компонентами.
 */

const WORLDS = [
  'kaufland/pipeline/happy-path', 'kaufland/pipeline/above-max-price', 'kaufland/pipeline/fx-usd-floor-eur-cost', 'kaufland/pipeline/mass-shift-halt',
  'kaufland/pipeline/enable-margin-without-cost', 'kaufland/pipeline/kill-switch-tenant-stop',
  // Шаг 23: мир Amazon — недоверие каналу, Automate Pricing, PRICING_HEALTH
  'amazon/pipeline/console-channel-trust',
];
const root = fileURLToPath(new URL('..', import.meta.url));
const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
let handle: ReturnType<typeof createStandApi>;
let worlds: LiveWorld[] = [];
let vite: ViteDevServer | null = null;

before(async () => {
  worlds = await buildStandWorlds({ filter: (s) => WORLDS.includes(s.id) });
  handle = createStandApi(worlds, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(worlds) }),
    // Шаг 93: имя человека стенда — утверждением OIDC `name`, как у стенда и настоящего поставщика
    simulator: { token: (a) => issuer.token(a.subject, { email: a.email, extra: { name: a.displayName } }), expiresInSeconds: 900 },
  });
  vite = await createServer({ root, configFile: `${root}vite.config.ts`, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
});
after(async () => {
  await vite?.close();
});

const account = (role: string) => STAND_ACCOUNTS.find((a) => a.role === role)!;

/**
 * Р-139 (шаг 30): массовая операция отвечает ЗАДАНИЕМ, а не итогом. Тест выполняет его тем же обработчиком, которым занят
 * фоновый процесс, и смотрит на итог глазами экрана хода.
 */
const liveOf = (worldId: string) => worlds.find((w) => w.id === worldId)!;
const finishJob = (worldId: string, response: { status: number; body: unknown }, locale: 'de' | 'en' = 'de') => {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return runJob(liveOf(worldId), (response.body as JobCreatedResponse).jobId, locale);
};

/**
 * OQ-201 (шаг 30): предпросмотр стратегии — тоже задание: решение считается по каждому выбранному предложению. Экран берёт
 * готовый ответ из итога задания, а сохранение сверяется с ЭТИМ заданием — поэтому тест держит и то, и другое.
 */
async function previewOf(auth: Auth, worldId: string, body: Record<string, unknown>): Promise<{ jobId: string; view: StrategyPreviewView }> {
  const created = await call(auth, 'POST', api(worldId, 'strategies', 'preview'), body);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const jobId = (created.body as JobCreatedResponse).jobId;
  const job = await runJob(liveOf(worldId), jobId, 'en');
  assert.equal(job.status, 'SUCCEEDED', job.error ?? job.headline);
  return { jobId, view: (job.result as { view: StrategyPreviewView }).view };
}

/** Запрос браузера: токен поставщика в заголовке и язык в cookie (сессии у сервера нет) */
interface Auth { authorization: string; cookie: string }

/** Вход на стенде: токен имитатора поставщика для синтетического пользователя роли */
async function login(role: string, locale: Locale = 'en'): Promise<Auth> {
  const r = await handle({ method: 'POST', url: `/api/stand-issuer/token?locale=${locale}`, body: { role } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: `repracer_locale=${locale}` };
}

const call = (auth: Auth | string, method: 'GET' | 'POST', url: string, body?: unknown) =>
  handle({ method, url, body, ...(typeof auth === 'string' ? { authorization: auth } : auth) });
async function get<T>(auth: Auth, url: string): Promise<T> {
  const r = await call(auth, 'GET', url);
  assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const api = (id: string, ...parts: string[]) => `/api/worlds/${[id, ...parts].map(encodeURIComponent).join('/')}`;

async function html(module: string, component: string, props: Record<string, unknown>, locale: Locale = 'en'): Promise<string> {
  const components = (await vite!.ssrLoadModule('/src/components.tsx')) as { MessagesContext: { Provider: Parameters<typeof createElement>[0] } };
  const m = (await vite!.ssrLoadModule(module)) as Record<string, Parameters<typeof createElement>[0]>;
  const markup = renderToStaticMarkup(createElement(components.MessagesContext.Provider as never, { value: messagesFor(locale) } as never, createElement(m[component]!, props)));
  for (const bad of ['undefined', 'NaN', '[object Object]']) assert.ok(!markup.includes(bad), `${component}: "${bad}" rendered`);
  return markup;
}

test('Р-78: no password and no session — every request carries a provider token; missing, forged, expired, foreign or unlinked tokens are refused alike', async () => {
  assert.equal((await handle({ method: 'GET', url: '/api/worlds', body: undefined })).status, 401);
  const session = (await handle({ method: 'GET', url: '/api/session?locale=en', body: undefined })).body as SessionView;
  // Шаг 98 [Р-222]: вход предлагает две роли для людей; остальные — за флагом расширенных ролей (тест шага 88 ниже)
  assert.deepEqual([session.user, session.simulator?.map((a) => a.role)], [null, ['OWNER', 'MANAGER']]);

  const owner = await login('OWNER');
  // Шаг 93: сессия называет человека именем от поставщика (утверждение `name`), адрес остаётся рядом
  assert.deepEqual((await get<SessionView>(owner, '/api/session')).user, { subject: account('OWNER').subject, email: account('OWNER').email, name: 'Alex Porter' });
  assert.equal((await get<WorldSummary[]>(owner, '/api/worlds')).length, WORLDS.length);

  const refused = async (authorization: string, why: string) => {
    const r = await call(authorization, 'GET', '/api/worlds');
    assert.deepEqual([r.status, (r.body as { error: { code: string } }).error.code], [401, 'UNAUTHENTICATED'], why);
  };
  const [header, payload] = owner.authorization.slice('Bearer '.length).split('.');
  const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString());
  const forged = Buffer.from(JSON.stringify({ ...claims, sub: account('ADMIN').subject })).toString('base64url');
  await refused(`Bearer ${header}.${forged}.${owner.authorization.split('.')[2]}`, 'a payload changed after signing');
  await refused(`Bearer ${issuer.token(account('OWNER').subject, { expiresInSeconds: -120 })}`, 'an expired token');
  const foreign = createTestIssuer({ issuer: 'https://identity.other.test', audience: STAND_AUDIENCE });
  await refused(`Bearer ${foreign.token(account('OWNER').subject)}`, 'a token of another issuer');
  const otherKey = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  await refused(`Bearer ${otherKey.token(account('OWNER').subject)}`, 'the right issuer name signed with a key not in its JWKS');
  await refused(`Bearer ${issuer.token('stand-user-nobody')}`, 'a valid token of a subject without a linked user');
  await refused(owner.authorization.replace('Bearer ', 'Basic '), 'not a bearer token');
  const r = await handle({ method: 'POST', url: '/api/session', body: { email: account('OWNER').email, password: 'anything-at-all' } });
  assert.equal(r.status, 404, 'there is no password sign-in endpoint any more');
  assert.equal((await handle({ method: 'POST', url: '/api/stand-issuer/token', body: { role: 'ROOT' } })).status, 400);
});

test('stand API serves every screen of every world in German and English and refuses unknown addresses', async () => {
  // Шаг 98: наблюдателя нет — экраны читает менеджер остатков (у прежней роли только чтение цен и каталог)
  const auth = await login('INVENTORY_MANAGER');
  const list = await get<WorldSummary[]>(auth, '/api/worlds');
  assert.deepEqual(list.map((w) => w.id).sort(), [...WORLDS].sort());
  // OQ-204: `every` истинно на пустом списке — сперва утверждается, что списку есть что проверять
  assert.ok(list.length > 0 && list.every((w) => w.role === 'Inventory manager'), `миры менеджера остатков: ${JSON.stringify(list.map((w) => w.role))}`);
  for (const locale of ['de', 'en'] as const) {
    for (const w of list) {
      const q = `?locale=${locale}`;
      await get<ProductListView>(auth, api(w.id, 'products') + q);
      /**
       * Экран пути — первая вкладка консоли, и на стенде в памяти он врал (ревью шага 34, находка 8): у мира, который работает и
       * принимает решения, стоял «канал не подключён» — хранилище в памяти не видело собственный аккаунт мира.
       */
      const path = await get<OnboardingView>(auth, api(w.id, 'onboarding') + q);
      assert.ok(path.channels.some((c) => c.status === 'ACTIVE'), `${w.id}: у работающего мира есть подключённый канал`);
      // Р-152: путь не выбран — экран предлагает выбор из двух после тенанта и канала; шаг канала при этом сделан
      assert.deepEqual([path.path, path.choices.map((c) => c.path), path.steps.find((x) => x.step === 'CHANNEL')?.done], [null, ['STOCK', 'STOCK_AND_PRICING'], true], `${w.id}: выбор пути после подключённого канала`);
      // Экран остатков и расхождений — у каждого мира, на обоих языках
      const stock = await get<StockView>(auth, api(w.id, 'stock') + q);
      // Ловушка названа СОДЕРЖАНИЕМ, а не длиной строки: у каждого канала — своя область записи остатка [OQ-204, находка 19]
      // Шаг 64: английский интерфейс без ссылок на решения — факт ловушки назван словами
      // Шаг 79: ключ канала назван словами («offer ID»), а не именем поля API
      const trapFact: Record<string, RegExp> = { KAUFLAND: /offer ID|Angebots-ID/, AMAZON: /ONE value per SKU|EINE?N? Wert je SKU/ };
      assert.ok(stock.traps.length > 0, `${w.id}: у мира есть каналы — есть и ловушки`);
      for (const t of stock.traps) assert.match(t.text, trapFact[t.channel] ?? /Р-37|wider than/, `${w.id}: ловушка ${t.channel} называет свою область записи`);
      await get<unknown>(auth, api(w.id, 'stock', 'divergences') + q);
      assert.equal(path.demo, false, `${w.id}: мир сценария — не демо`);
      for (const d of (await get<DecisionListView>(auth, api(w.id, 'decisions') + q)).items) await get<DecisionTrace>(auth, api(w.id, 'decisions', d.decisionId) + q);
      await get<RejectedView>(auth, api(w.id, 'rejected') + q);
      for (const b of (await get<BoundsIndexView>(auth, api(w.id, 'bounds') + q)).items) {
        await get<BoundsView>(auth, api(w.id, 'bounds', b.writeScopeId) + q);
        // Шаг 97 [E]: страница Competition — у каждого предложения каждого мира; eBay конкурентов не даёт, Amazon держателя не называет (A-29)
        const c = await get<CompetitionView>(auth, `${api(w.id, 'competition', b.writeScopeId)}${q}&period=24h`);
        if (c.unit.channel === 'EBAY') assert.equal(c.state, 'NO_COMPETITOR_DATA', `${w.id}: eBay says it has no competitor data`);
        if (c.unit.channel === 'AMAZON' && c.state === 'OK') assert.equal(c.holder?.kind, 'UNKNOWN', `${w.id}: Amazon names no Buy Box holder`);
        if (c.unit.channel === 'AMAZON') assert.equal(c.share.available, false, `${w.id}: no share where the holder is unknown`);
      }
      await get<StrategyListView>(auth, api(w.id, 'strategies') + q);
      await get<PriceFeedView>(auth, api(w.id, 'feed') + q);
      await get<StopView>(auth, api(w.id, 'stop') + q);
    }
  }
  assert.equal((await call(auth, 'GET', api('no-such-world', 'products'))).status, 404);
  // Шаг 97: Competition — неизвестное предложение 404, неверный период 400
  assert.equal((await call(auth, 'GET', api(WORLDS[0]!, 'competition', 'ws-no-such-offer'))).status, 404);
  const anyScope = (await get<BoundsIndexView>(auth, api(WORLDS[0]!, 'bounds'))).items[0]!.writeScopeId;
  assert.equal((await call(auth, 'GET', `${api(WORLDS[0]!, 'competition', anyScope)}?period=90d`)).status, 400);
  const missing = await call(auth, 'GET', `${api(WORLDS[0]!, 'decisions', 'decision-9999')}?locale=de`);
  assert.deepEqual([missing.status, (missing.body as { error: { message: string } }).error.message], [404, 'Nicht gefunden.']);
});

test('Р-149, задача D: экран пути, итог включения и пустые состояния отрисовываются из словаря на обоих языках', async () => {
  const auth = await login('OWNER');
  const id = 'kaufland/pipeline/happy-path';
  for (const locale of ['de', 'en'] as const) {
    const m = messagesFor(locale);
    const view = await get<OnboardingView>(auth, `${api(id, 'onboarding')}?locale=${locale}`);
    const path = await html('/src/screens/Onboarding.tsx', 'OnboardingScreenView', { view, worldId: id, busy: false, onNarrow: () => {}, onEnable: () => {} }, locale);
    for (const step of view.steps) assert.ok(path.includes(step.title), `${locale}: шаг «${step.title}» на экране`);
    assert.ok(path.includes(view.resumeText), `${locale}: место продолжения названо`);

    // Итог включения с отказами: предложение названо, причина словами, остаток — числом (ревью шага 34, находка 3)
    const result: EnableResultView = {
      enabled: 3, already: 1, skipped: 60, byCode: [{ code: 'COST_REQUIRED', title: m.titles.COST_REQUIRED, count: 60 }],
      examples: [{ writeScopeId: 'ws-1', label: 'Kaufland de · unit 4101', reasons: [describe({ code: 'COST_REQUIRED', params: {} }, m).text] }],
    };
    const shown = await html('/src/screens/Onboarding.tsx', 'EnableResult', { result }, locale);
    for (const text of ['Kaufland de · unit 4101', m.titles.COST_REQUIRED, m.ui.onboarding.result.skipped(60), m.ui.onboarding.result.more(59)]) {
      assert.ok(shown.includes(text.replace(/&/g, '&amp;')), `${locale}: «${text}» в итоге включения`);
    }

    // Пустые состояния: таблица без строк объясняет себя и ведёт на путь, а не молчит
    const products = await get<ProductListView>(auth, `${api(id, 'products')}?locale=${locale}`);
    const emptyProducts = await html('/src/screens/Products.tsx', 'ProductsView', { view: { ...products, rows: [], page: { ...products.page, total: 0 } } }, locale);
    const strategies = await get<StrategyListView>(auth, `${api(id, 'strategies')}?locale=${locale}`);
    const emptyStrategies = await html('/src/screens/Strategies.tsx', 'StrategiesScreenView', { view: { ...strategies, strategies: [], scopes: [] }, worldId: id }, locale);
    for (const [screen, markup, text] of [['products', emptyProducts, m.ui.onboarding.empty.products], ['strategies', emptyStrategies, m.ui.onboarding.empty.strategies]] as const) {
      assert.ok(markup.includes(text), `${locale}: пустой экран ${screen} объясняет пустоту`);
      // Шаг 95 [Р-217]: путь подключения — верхний раздел Channels
      assert.ok(markup.includes(m.ui.onboarding.empty.startHere) && markup.includes('/channels"'), `${locale}: пустой экран ${screen} ведёт на путь`);
    }
  }
});

test('screens render from the dictionary: sign-in, products with the effective floor, why this price with a NO_OP gap, rejected, bounds, stop with the audit log', async () => {
  const auth = await login('OWNER');
  const id = 'kaufland/pipeline/happy-path';
  const products = await html('/src/screens/Products.tsx', 'ProductsView', { view: await get<ProductListView>(auth, api(id, 'products')) });
  // Шаг 79: «Next check» — колонка по выбору (у всех предложений «нет данных», по умолчанию скрыта); её название — в выборе колонок
  // Шаг R1c [Мердан] (спека 1.4): шапка колонки — «Floor», что это значит — подсказкой шапки
  for (const text of ['>Floor<', 'title="the highest of your minimum price, margin floor and break-even"', 'Next check', 'Status', '€17.75', 'Why this price']) assert.ok(products.includes(text), text);
  // Шаг 68 (K10): предложение — SKU продавца и витрина словами, а не «Kaufland de · unit 4101»; шаг 111 [Р-237]: витрина — чипом площадки,
  // полное имя — подсказкой и доступным именем, длинного «· kaufland.de» в строке нет
  // Шаг 112 [Р-238]: имя и чип — соседние элементы через 6 px (зазор — стиль, а не пробел в тексте)
  // Шаг R3b: длинное название обрезается «…» — у названия обёртка `.clip`
  assert.match(products, /<span class="unit-title">syn-[^ <]+<\/span>(?:<\/span>)?(?:<!-- -->)? <span class="storefront-tag" title="kaufland\.de"><span class="channel-chip" data-channel="KAUFLAND" data-letter="k" role="img" aria-label="kaufland\.de">/);
  // Шаг 112 [Р-238]: вторая строка — идентификатор товара в канале именем канала, слова «product» перед ним больше нет
  assert.match(products, /<div class="product-ref"><span class="channel-ids">Kaufland ID 362000001<\/span><\/div>/);
  assert.ok(!products.includes(' · kaufland.de'), 'длинного имени витрины в строке нет');
  assert.ok(!products.includes('unit 4101'), 'номер единицы канала не подпись предложения');

  const decisions = (await get<DecisionListView>(auth, api(id, 'decisions'))).items;
  // Шаг 137 (BUG-03): статус строки — словарём статусов; у аккаунта в бою одобренное — «Approved for sending»
  const approved = decisions.find((d) => d.outcome === 'Approved for sending')!;
  const trace = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: await get<DecisionTrace>(auth, api(id, 'decisions', approved.decisionId)) });
  // Шаг R1c [Мердан] (спека 1.4): станции квитанции — Data checks, Sanity checks, Safety checks
  for (const text of ['Why this price', 'Competitor snapshot', 'Data checks', 'Sanity checks', 'Strategy', 'Safety checks', 'Sending to your store', 'Channel confirmation']) {
    assert.ok(trace.includes(text), text);
  }
  const noChange = decisions.find((d) => d.outcome === 'No change')!;
  const kept = await get<DecisionTrace>(auth, api(id, 'decisions', noChange.decisionId));
  assert.ok(kept.gaps.some((g) => g.code === 'NO_OP_NOT_EXPLAINED'));
  const keptHtml = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: kept });
  for (const text of ['Not kept for decisions that did not change the price', 'Steps of a decision that kept the price']) assert.ok(keptHtml.includes(text), text);

  const rejected = await html('/src/screens/Rejected.tsx', 'RejectedScreenView', { view: await get<RejectedView>(auth, api('kaufland/pipeline/above-max-price', 'rejected')) });
  // Шаг 102 [Р-227]: себестоимость сценария «выше max_price» выросла до €15.00 — отклонение цели от потолка 14.92 %
  // Шаг 137 (BUG-03): отказ Gate — «Rejected», опасный — с пометкой «dangerous»
  for (const text of ['rejected 1 proposal, 1 of them dangerous', 'Rejected · dangerous', '14.92%']) assert.ok(rejected.includes(text), text);

  const usd = (await get<BoundsIndexView>(auth, api('kaufland/pipeline/fx-usd-floor-eur-cost', 'bounds'))).items.find((b) => b.label.includes('amazon.com'))!;
  const bounds = await html('/src/screens/Bounds.tsx', 'BoundsScreenView', { view: await get<BoundsView>(auth, api('kaufland/pipeline/fx-usd-floor-eur-cost', 'bounds', usd.writeScopeId)) });
  for (const text of ['Effective floor', '$17.79', 'ECB rate', 'add up to the price to the cent']) assert.ok(bounds.includes(text), text);

  const stop = await html('/src/screens/Stop.tsx', 'StopScreenView', { view: await get<StopView>(auth, api('kaufland/pipeline/mass-shift-halt', 'stop')), onStop: () => {}, onResume: () => {}, onRelease: () => {} });
  for (const text of ['Stop by a person', 'Storefront halts by the system', 'Stop the whole workspace', 'Audit log: stops, roles and channel events', 'Storefront halted by the system', 'with a note and two-factor authentication (2FA)']) assert.ok(stop.includes(text), text);

  const session = await get<SessionView>(auth, '/api/session?locale=de');
  const loginView = await html('/src/App.tsx', 'LoginView', { simulator: session.simulator, error: null, busy: false, onSignIn: () => {} }, 'de');
  for (const text of ['Anmelden', 'Identitätsanbieter', 'Anmelden als Inhaber']) assert.ok(loginView.includes(text), text);
  assert.ok(!loginView.includes('type="password"'), 'no password field (Р-78)');
});

test('step 88 (Р-213), step 98 (Р-222): sign-in offers two roles, four with the extended roles flag; earlier roles still sign in; the manager runs the stop crane but not people or channel accounts; a role change is in the audit log', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const identity = {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(worlds) }),
    simulator: { token: (a: (typeof STAND_ACCOUNTS)[number]) => issuer.token(a.subject, { email: a.email }), expiresInSeconds: 900 },
  };
  const extended = createStandApi(worlds, identity, { extendedRoles: true });
  const offered = ((await extended({ method: 'GET', url: '/api/session?locale=en', body: undefined })).body as SessionView).simulator?.map((a) => [a.role, a.label]);
  assert.deepEqual(offered, [['OWNER', 'Owner'], ['MANAGER', 'Manager'], ['ADMIN', 'Admin'], ['OPERATOR', 'Operator']]);
  // Прежние назначения работают и без флага: роль, которой нет в списке входа, входит и видит свои права
  const legacy = await login('PRICING_MANAGER');
  assert.equal((await get<StopView>(legacy, api(id, 'stop'))).permissions.canStop, true);

  const manager = await login('MANAGER');
  const stop = await get<StopView>(manager, api(id, 'stop'));
  // Шаг 98 [Р-222]: менеджер держит всё, что владелец, — стоп-кран, снятие недоверия каналу, аккаунты каналов
  assert.deepEqual([stop.permissions.canStop, stop.permissions.canResumeTenant, stop.permissions.canReleaseDistrust], [true, true, true], 'the manager owns the stop crane and the channel distrust');
  assert.equal((await get<ConnectionsView>(manager, api(id, 'connections'))).canManage, true, 'the manager manages channel accounts');
  const target = { kind: 'TENANT' };
  assert.equal((await call(manager, 'POST', api(id, 'stop'), { target, note: 'Manager pulls the stop crane', confirmed: true })).status, 200);
  const stopId = (await get<StopView>(manager, api(id, 'stop'))).stops.active[0]!.stopId;
  assert.equal((await call(manager, 'POST', api(id, 'stops', stopId, 'resume'), { note: 'Manager checked and resumes', confirmed: true })).status, 200);

  // Смена роли — событие журнала: кто, когда, прежняя → новая. Оператор ролей не меняет, без второго фактора не меняет никто; менеджер
  // меняет (шаг 98), но роль владельца не выдаёт
  const live = liveOf(id);
  const member = 'membership-inventory-manager';
  assert.deepEqual(await live.store.changeMemberRole(live.tenantId, member, 'MANAGER', { userId: 'user-operator', mfa: true }), { status: 'FORBIDDEN' });
  assert.deepEqual(await live.store.changeMemberRole(live.tenantId, member, 'MANAGER', { userId: 'user-owner', mfa: false }), { status: 'MFA_REQUIRED' });
  assert.deepEqual(await live.store.changeMemberRole(live.tenantId, member, 'OWNER', { userId: 'user-manager', mfa: true }), { status: 'FORBIDDEN' });
  assert.deepEqual(await live.store.changeMemberRole(live.tenantId, member, 'MANAGER', { userId: 'user-manager', mfa: true }), { status: 'CHANGED' });
  assert.deepEqual(await live.store.changeMemberRole(live.tenantId, member, 'INVENTORY_MANAGER', { userId: 'user-owner', mfa: true }), { status: 'CHANGED' });
  const owner = await login('OWNER');
  const audit = (await get<StopView>(owner, api(id, 'stop'))).audit.filter((a) => a.action === 'Role changed');
  assert.deepEqual(audit.map((a) => [a.actor, a.scope]), [['Owner (you)', 'Manager → Inventory manager'], ['Manager', 'Inventory manager → Manager']], 'newest first, author and old → new');
});

test('Р-69, Р-76, OQ-129: an inventory manager cannot stop; an operator stops; the operator and the pricing manager cannot resume a tenant stop, the admin can; every step is in the audit log', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const target = { kind: 'TENANT' };
  const viewer = await login('INVENTORY_MANAGER');
  assert.equal((await get<StopView>(viewer, api(id, 'stop'))).permissions.canStop, false);
  assert.equal((await call(viewer, 'POST', api(id, 'stop'), { target, note: 'Synthetic kill switch', confirmed: true })).status, 403);

  const operator = await login('OPERATOR');
  const plan = (await call(operator, 'POST', api(id, 'stop', 'plan'), { target })).body as StopPlan;
  assert.equal(plan.confirmTitle, 'Stop all price changes: the whole workspace?');
  assert.equal((await call(operator, 'POST', api(id, 'stop'), { target, note: 'short', confirmed: true })).status, 400);
  const stopped = await call(operator, 'POST', api(id, 'stop'), { target, note: 'Synthetic kill switch', confirmed: true });
  assert.deepEqual([stopped.status, (stopped.body as { message: string }).message], [200, 'Stopped 1 offer in the whole workspace. Prices stay.']);
  assert.equal((await call(operator, 'POST', api(id, 'stop'), { target, note: 'Synthetic kill switch', confirmed: true })).status, 409);
  const stoppedRows = (await get<ProductListView>(operator, api(id, 'products'))).rows;
  assert.ok(stoppedRows.length > 0 && stoppedRows.every((r) => r.enabled.label === 'Stopped'),
    `после остановки все строки остановлены: ${JSON.stringify(stoppedRows.map((r) => r.enabled.label))}`);

  const stopId = (await get<StopView>(operator, api(id, 'stop'))).stops.active[0]!.stopId;
  assert.equal((await call(operator, 'POST', api(id, 'stops', stopId, 'resume'), { note: 'Operator tries to resume', confirmed: true })).status, 403);
  const pricingManager = await login('PRICING_MANAGER');
  assert.equal((await get<StopView>(pricingManager, api(id, 'stop'))).permissions.canStop, true, 'a pricing manager may stop');
  assert.equal((await call(pricingManager, 'POST', api(id, 'stops', stopId, 'resume'), { note: 'Pricing manager tries to resume', confirmed: true })).status, 403);
  const admin = await login('ADMIN', 'de');
  const resumed = await call(admin, 'POST', api(id, 'stops', stopId, 'resume'), { note: 'Geprüft, wir setzen fort', confirmed: true });
  // Шаг R7 (трек R): подтверждение называет точную область — сколько предложений и где — на языке запроса
  assert.deepEqual([resumed.status, (resumed.body as { message: string }).message], [200, 'Das Repricing läuft wieder für 1 Angebot im gesamten Arbeitsbereich.']);

  // Находка 4: членство автора сверяется с пользователем токена — чужое членство не принимается ни хранилищем, ни БД
  const live = worlds.find((w) => w.id === id)!;
  const forged = await live.pipeline.stopPricing(live.callContext(live.accounts[0]!.channelAccountId), {
    scope: 'TENANT', channelAccountId: null, marketplace: null, stoppedAt: live.clock.iso(), stoppedByMembershipId: 'membership-owner', stoppedByUserId: 'user-operator',
    note: 'Operator writes as the owner',
  });
  assert.equal(forged.status, 'FORBIDDEN');
  const audit = (await get<StopView>(admin, `${api(id, 'stop')}?locale=en`)).audit;
  assert.deepEqual(audit.slice(0, 2).map((a) => [a.action, a.actor, a.scope, a.note]), [
    ['Pricing resumed', 'Admin (you)', 'the whole workspace', 'Geprüft, wir setzen fort'],
    ['Pricing stopped', 'Operator', 'the whole workspace', 'Synthetic kill switch'],
  ]);
});

test('Р-52: a system halt is released by an operator with a note; an inventory manager may not', async () => {
  const id = 'kaufland/pipeline/mass-shift-halt';
  const viewer = await login('INVENTORY_MANAGER');
  const halt = (await get<StopView>(viewer, api(id, 'stop'))).halts.active[0];
  assert.ok(halt, 'the world has an active halt');
  assert.equal((await call(viewer, 'POST', api(id, 'halts', halt.haltId, 'release'), { note: 'Synthetic halt release', confirmed: true })).status, 403);
  const operator = await login('OPERATOR');
  const released = await call(operator, 'POST', api(id, 'halts', halt.haltId, 'release'), { note: 'Synthetic halt release', confirmed: true });
  assert.equal(released.status, 200);
  const view = (released.body as { stop: StopView }).stop;
  assert.equal(view.halts.active.length, 0);
  assert.deepEqual([view.audit[0]!.action, view.audit[0]!.actor], ['Storefront halt released', 'Operator (you)']);
});

test('Р-131, G: without the declared cost the screen shows a requirement, not a warning that can be waved away', async () => {
  const id = 'kaufland/pipeline/enable-margin-without-cost';
  const operator = await login('OPERATOR', 'de');
  // 4702 — предложение сценария, которому себестоимость так и не объявили
  const scope = (await get<ProductListView>(operator, api(id, 'products'))).rows.find((r) => r.unit.writeScopeId.endsWith('4702'))!;
  const first = (await call(operator, 'POST', api(id, 'scopes', scope.unit.writeScopeId, 'enable'), { acknowledgeWarnings: false })).body as EnableResult;
  assert.deepEqual([first.enabled, first.problems.map((p) => p.code), first.warnings.map((w) => [w.code, w.problems])],
    [false, ['COST_REQUIRED'], [['MARGIN_WITHOUT_COST', []]]]);
  assert.equal(first.warnings[0]!.text, 'Hinweis: die Strategie Zielmarge und die Mindestmarge 15 % brauchen die Stückkosten, aber die Stückkosten sind nicht gesetzt. Bis dahin würde jeder Preis abgelehnt.');
  const dialog = await html('/src/screens/Products.tsx', 'EnableResultView', { unit: scope.unit.label, result: first, busy: false, error: null, onAcknowledge: () => {}, onClose: () => {} }, 'de');
  // Шаг 175: в окне причина — без повтора заголовка «Repricing nicht aktiviert»; суть — та же
  const prefix = messagesFor('de').ui.app.dialog.refusedTitle('');
  const essence = first.problems[0]!.text.slice(prefix.length);
  assert.ok(first.problems[0]!.text.startsWith(prefix) && dialog.includes(essence.charAt(0).toUpperCase() + essence.slice(1)), first.problems[0]!.text);
  // Р-131: подтверждения нет — кнопки «всё равно включить» на экране с препятствием не существует
  assert.equal(dialog.includes('Trotzdem aktivieren'), false, dialog);
  const acknowledged = (await call(operator, 'POST', api(id, 'scopes', scope.unit.writeScopeId, 'enable'), { acknowledgeWarnings: true })).body as EnableResult;
  assert.deepEqual([acknowledged.enabled, acknowledged.problems.map((p) => p.code)], [false, ['COST_REQUIRED']], 'acknowledging a warning does not declare a cost');
  const viewer = await login('INVENTORY_MANAGER');
  assert.equal((await call(viewer, 'POST', api(id, 'scopes', scope.unit.writeScopeId, 'enable'), { acknowledgeWarnings: true })).status, 403);
});

/**
 * Шаг 118 без базы: хранилище в памяти ведёт журнал, как 0222 — выключает человек сессии, записка по желанию; статус называет, кто выключил;
 * фильтр «Repricing» и окно — те же, что на PostgreSQL. Без права включения — 403, выключить невключённое — 409 словами
 */
test('step 118 (memory): turning automatic pricing off for one offer — the status names who, the filter finds it, the dialog says what happens', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const on = await get<ProductListView>(owner, `${api(id, 'products')}?pricing=ON`);
  const target = on.rows.find((r) => r.canDisable)!;
  assert.ok(target, `an offer that is on: ${on.rows.map((r) => r.enabled.label).join(', ')}`);
  const stranger = await login('INVENTORY_MANAGER');
  assert.equal((await call(stranger, 'POST', api(id, 'scopes', target.unit.writeScopeId, 'disable'), {})).status, 403, 'without the right to enable there is no turning off');
  const tooLong = await call(owner, 'POST', api(id, 'scopes', target.unit.writeScopeId, 'disable'), { note: 'x'.repeat(501) });
  assert.deepEqual([tooLong.status, (tooLong.body as { error: { code: string } }).error.code], [400, 'NOTE_TOO_LONG']);
  assert.equal((await call(owner, 'POST', api(id, 'scopes', target.unit.writeScopeId, 'disable'), { note: 'Hold for the photo shoot' })).status, 200);
  const again = await call(owner, 'POST', api(id, 'scopes', target.unit.writeScopeId, 'disable'), {});
  assert.deepEqual([again.status, (again.body as { error: { message: string } }).error.message], [409, 'Repricing is not on for this offer — there is nothing to turn off.']);
  const off = await get<ProductListView>(owner, `${api(id, 'products')}?pricing=OFF`);
  const row = off.rows.find((r) => r.unit.writeScopeId === target.unit.writeScopeId)!;
  assert.deepEqual([row.enabled.label, row.canDisable, off.filters.pricing], ['Off', false, 'OFF']);
  assert.match(row.enabled.short ?? '', /^Turned off by Owner, /, 'without a name in memory — the role of the member');
  assert.match(row.enabled.detail, /Note: Hold for the photo shoot$/);
  assert.equal(off.rows.every((r) => r.enabled.label === 'Off'), true, '«Repricing: Off» lists only offers that are off');
  const dialog = await html('/src/screens/Products.tsx', 'DisableView', { unit: target.unit.label, done: false, busy: false, error: null, onConfirm: () => {}, onClose: () => {} }, 'en');
  for (const text of ['Turn off repricing: ', 'Its current price stays in the channel', 'Note (optional)', 'Turn off']) assert.ok(dialog.includes(text), `${text}: ${dialog}`);
});

test('Р-134, Р-135 (шаг 28), шаг 99 [Р-224]: импорт себестоимости — примерка до применения, ошибки по строкам, файл с ошибкой не применяется', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER', 'de');
  const viewer = await login('INVENTORY_MANAGER');
  const products = await get<ProductListView>(owner, api(id, 'products'));
  const unit = products.rows[0]!.unit.externalUnitId;
  // Выгрузка продавца: разделитель «;», запятая в числе, одна строка про несуществующий оффер и одна без себестоимости
  const csv = [
    'Artikelnummer;Einstandspreis;Währung;Provision %',
    `${unit};10,50;EUR;15`,
    'A-DOES-NOT-EXIST;7,00;EUR;15',
  ].join('\n');
  const file = { kind: 'COSTS', fileName: 'kosten.csv', content: Buffer.from(csv, 'utf8').toString('base64') };
  assert.equal((await call(viewer, 'POST', api(id, 'imports', 'check'), file)).status, 403, 'у менеджера остатков импорта себестоимости нет');
  const checked = await finishJob(id, await call(owner, 'POST', api(id, 'imports', 'check'), file));
  assert.equal(checked.status, 'SUCCEEDED', checked.error ?? '');
  const view = (checked.result as { view: ImportCheckView }).view;
  // Продавец видит: как прочитан файл (чужие заголовки узнаны), что изменится и какие строки с ошибкой — номер строки и причина
  assert.deepEqual([view.source.format, view.source.delimiter], ['CSV', ';']);
  assert.deepEqual(view.counts, { total: 2, changed: 1, unchanged: 0, rejected: 1 });
  assert.deepEqual(view.errors.map((e) => e.line), [3]);
  assert.equal(view.mfaRequired, true);
  // Ревью шага 28, находка 6: массовый импорт — это файл продавца, и он доходит до сервера больше прежних 64 КиБ
  const bigCsv = ['Artikelnummer;Einstandspreis;Währung', ...Array.from({ length: 4000 }, (_, i) => `A-SYNTH-${i};10,50;EUR`)].join('\n');
  assert.ok(Buffer.from(bigCsv, 'utf8').toString('base64').length > 64 * 1024, 'файл заведомо больше прежнего предела тела запроса');
  const big = await finishJob(id, await call(owner, 'POST', api(id, 'imports', 'check'), { kind: 'COSTS', fileName: 'gross.csv', content: Buffer.from(bigCsv, 'utf8').toString('base64') }));
  assert.equal((big.result as { view: ImportCheckView }).view.counts.rejected, 4000, 'все её строки разобраны и названы с причиной');
  // Ревью шага 28, находка 8: колонку можно исправить — выбор продавца сильнее подсказки, и примерка строится заново
  const wrong = await finishJob(id, await call(owner, 'POST', api(id, 'imports', 'check'), { ...file, mapping: { unit_cost: 2 } }));
  const wrongView = (wrong.result as { view: ImportCheckView }).view;
  assert.equal(wrongView.fields.find((f) => f.field === 'unit_cost')?.columnIndex, 2, 'экран показывает выбор продавца');
  assert.deepEqual(view.fileColumns.map((c) => c.name), ['A', 'B', 'C', 'D'], 'колонки файла названы так же, как в таблице продавца');
  const screen = await html('/src/screens/Imports.tsx', 'ImportCheck', { view }, 'de');
  // На экране: таблица ошибок, правило «все или ни одной» и требование второго фактора
  for (const text of ['Zeilen mit Fehlern', 'alle oder keine', 'Zwei-Faktor-Authentifizierung (2FA)']) assert.ok(screen.includes(text), text);
  // Применение: подтверждение обязательно; файл с ошибкой не применяется вовсе — ни одной строки [Р-224]
  const apply = (auth: Auth, body: Record<string, unknown>) => call(auth, 'POST', api(id, 'imports', 'apply'), { kind: 'COSTS', checkJobId: checked.jobId, checkToken: view.token, ...body });
  assert.equal((await apply(owner, {})).status, 400, 'без подтверждения не применяется');
  const refused = await apply(owner, { confirmed: true });
  assert.deepEqual([refused.status, (refused.body as { error: { code: string } }).error.code], [409, 'HAS_ERRORS']);
  // Исправленный файл — одна строка без ошибок; вход одним паролем импорт не применяет [Р-135]
  const clean = await finishJob(id, await call(owner, 'POST', api(id, 'imports', 'check'), { ...file, content: Buffer.from(csv.split('\n').slice(0, 2).join('\n'), 'utf8').toString('base64') }));
  const cleanView = (clean.result as { view: ImportCheckView }).view;
  const passwordOnly = { authorization: `Bearer ${issuer.token(account('OWNER').subject, { email: account('OWNER').email, amr: ['pwd'] })}`, cookie: 'repracer_locale=de' };
  const withoutMfa = await call(passwordOnly, 'POST', api(id, 'imports', 'apply'), { kind: 'COSTS', checkJobId: clean.jobId, checkToken: cleanView.token, confirmed: true });
  assert.deepEqual([withoutMfa.status, (withoutMfa.body as { error: { code: string } }).error.code], [403, 'MFA_REQUIRED']);
  /**
   * Р-139 (шаг 30): применение — фоновое задание. Ответ несёт идентификатор задания, а не итог; до работы исполнителя в базе
   * ничего не изменено. Это и проверяется: сначала состояние задания «ничего не изменено», потом — итог со временем [шаг 99, E]
   */
  const created = await call(owner, 'POST', api(id, 'imports', 'apply'), { kind: 'COSTS', checkJobId: clean.jobId, checkToken: cleanView.token, confirmed: true });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const pending = (created.body as JobCreatedResponse).job!;
  assert.deepEqual([pending.status, pending.effect], ['PENDING', messagesFor('de').ui.jobs.effectPending],
    'до работы исполнителя задание ждёт, и экран говорит, что в базе ничего не изменено');
  const done = await finishJob(id, created);
  assert.equal(done.status, 'SUCCEEDED', done.error ?? '');
  assert.match(done.headline, /^Fertig: 1 Zeile in \d+(,\d)? s angewendet\.$/);
  assert.equal(done.effect, messagesFor('de').ui.jobs.effectApplied);
});

test('no endless spinner: a request that gets no answer ends with an error the screen can show', async () => {
  const { requestJson, ApiError } = (await vite!.ssrLoadModule('/src/api.ts')) as {
    requestJson: (path: string, init: { timeoutMs: number }) => Promise<unknown>;
    ApiError: new (...a: never[]) => Error;
  };
  const { errorText } = (await vite!.ssrLoadModule('/src/components.tsx')) as { errorText: (e: unknown, m: unknown) => string };
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  })) as unknown as typeof fetch;
  try {
    await assert.rejects(requestJson('/api/worlds', { timeoutMs: 50 }), (e: unknown) => e instanceof ApiError && /did not answer within 0\.05 s/.test(errorText(e, messagesFor('en'))));
  } finally {
    globalThis.fetch = realFetch;
  }
});

/**
 * Шаг 166 (решение владельца по #26): порядок «по публикуемому» — только внутри выбранного канала. С каналом экран и выгрузка его принимают;
 * без канала — отказ 400, а не тихая подмена другим порядком: число принадлежит каналу
 */
test('step 166: the stock screen and its export take sort=to_publish only with a channel', async () => {
  const auth = await login('OWNER');
  const w = (await get<WorldSummary[]>(auth, '/api/worlds'))[0]!.id;
  const channel = (await get<StockView>(auth, api(w, 'stock'))).filter.channelOptions[0]!.value;
  const within = await get<StockView>(auth, `${api(w, 'stock')}?channel=${channel}&sort=to_publish`);
  assert.deepEqual([within.filter.channel, within.filter.sort, within.filter.sortHint], [channel, 'TO_PUBLISH', messagesFor('en').ui.stock.filter.sortHint.withChannel]);
  const without = await call(auth, 'GET', `${api(w, 'stock')}?sort=to_publish`);
  assert.equal(without.status, 400, JSON.stringify(without.body));
  assert.equal((without.body as { error: { code: string } }).error.code, 'BAD_PAGE');
});

/**
 * Шаг 171 (#34, ярус 2): Daily Overview без базы — группы причин за 24 часа: число группы — `total` журнала решений с фильтром этой причины
 * того же окна; неверная причина и неверный фильтр Money — 400; гость читает Overview
 */
test('step 171 (#34): Overview without a database — every cause group is the journal of that cause in the same window; bad cause or Money is 400', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  // Шаг R2: период 24 часа — выбором заголовка; по умолчанию — 7 дней
  const view = await get<OverviewView>(owner, `${api(id, 'overview')}?period=24h`);
  assert.equal(view.period, '24h');
  assert.equal((await get<OverviewView>(owner, api(id, 'overview'))).period, '7d', 'the default period is 7 days');
  const badPeriod = await call(owner, 'GET', `${api(id, 'overview')}?period=30d`);
  assert.deepEqual([badPeriod.status, (badPeriod.body as { error: { code: string } }).error.code], [400, 'BAD_PERIOD'], 'only Today, 24 hours and 7 days');
  // Шаг R2 (эталон): четыре KPI-карточки, «Needs you», «What changed and why»; вопросов шага 171 больше нет
  assert.deepEqual(view.kpis.map((k) => k.key), ['CHECKS', view.kpis[1]!.key, 'FLOOR', 'STOPS']);
  assert.ok(view.changed.groups.length > 0, `the world has decisions in the last 24 hours: ${view.changed.empty}`);
  for (const g of view.changed.groups) {
    const page = await get<DecisionListView>(owner, `${api(id, 'decisions')}?offset=0&limit=1&period=24h&cause=${g.cause}`);
    assert.equal(page.page.total, g.decisions, `${g.cause}: the group is the journal of that cause`);
  }
  for (const url of [`${api(id, 'decisions')}?cause=EVERYTHING`, `${api(id, 'products')}?money=RICH`]) {
    const bad = await call(owner, 'GET', url);
    assert.deepEqual([bad.status, (bad.body as { error: { code: string } }).error.code], [400, 'BAD_PAGE'], url);
  }
  const markup = await html('/src/screens/Overview.tsx', 'OverviewView', { view }, 'en');
  const t = messagesFor('en').ui.overview;
  for (const q of [t.needsTitle, t.kpi.checks, view.changed.title, ...view.kpis.map((k) => k.value)]) assert.ok(markup.includes(q.replace(/'/g, '&#x27;')), q);
});

/**
 * Шаг 172 (#34): «Since your last visit» без базы — первое открытие Overview: прежнего визита нет, честные 24 часа; через два часа виртуальных
 * часов — новый визит, окно от прежнего, и ссылки групп несут тот же момент; журнал по ссылке — то же число
 */
test('step 172 (#34): Overview since the last visit — the first open is the last 24 hours, two hours later the window starts at the visit before', async () => {
  const id = 'kaufland/pipeline/above-max-price';
  const owner = await login('OWNER');
  const live = liveOf(id);
  const t = messagesFor('en').ui.overview;
  const url = `${api(id, 'overview')}?period=24h`;
  const first = await get<OverviewView>(owner, url);
  // Шаг R2 (эталон): окно — выбранный период; визит — второй строкой «since your last visit: N new decisions», без прежнего визита её нет
  assert.equal(first.visit, null, 'no earlier visit — no visit line');
  assert.match(first.windowText, /^Last 24 hours · from /);
  const visitedAt = live.clock.iso();
  assert.equal((await get<OverviewView>(owner, url)).visit, null, 'opened again within 30 minutes — the same visit');
  live.clock.advance(2 * 3_600_000);
  const later = await get<OverviewView>(owner, url);
  assert.ok(later.visit, 'two hours later — the visit before is named');
  assert.equal(later.visit!.text, t.visit(later.visit!.decisions));
  assert.deepEqual(later.visit!.target, ['feed', 'decisions', `since=${visitedAt}`], 'the line links to the journal from the visit before');
  const sinceVisit = await get<DecisionListView>(owner, `${api(id, 'decisions')}?offset=0&limit=1&since=${encodeURIComponent(visitedAt)}`);
  assert.equal(sinceVisit.page.total, later.visit!.decisions, 'N new decisions = the journal since the visit before');
  for (const g of later.changed.groups) {
    assert.equal(g.target[2], 'period=24h', `${g.cause}: the link carries the chosen period`);
    const page = await get<DecisionListView>(owner, `${api(id, 'decisions')}?offset=0&limit=1&period=24h&cause=${g.cause}`);
    assert.equal(page.page.total, g.decisions, `${g.cause}: the group is the journal of that window`);
  }
  const bad = await call(owner, 'GET', `${api(id, 'decisions')}?since=2026-13-01T00:00:00.000Z`);
  assert.equal(bad.status, 400, 'an impossible moment is a bad request, not an error');
});

/**
 * Шаг 170 (#35): чеклист готовности — правило экрана без базы: «не стоит» ведёт в выборку Offers с тем же числом (в том числе новый фильтр
 * Setup); неверное значение Setup — 400; гость и роль без права перевода читают чеклист, и он называет, почему им перевод недоступен
 */
test('step 170 (#35): readiness without a database — advice links are Offers selections of the same number; a bad Setup is 400; a role without the switch is told so', async () => {
  // Мир без себестоимости у предложения — советы с выборками; мир счастливого пути — роль без права перевода
  const id = 'kaufland/pipeline/enable-margin-without-cost';
  const owner = await login('OWNER');
  const view = await get<ReadinessView>(owner, api(id, 'readiness'));
  assert.ok(view.accounts.length > 0, 'the world has a channel account');
  let links = 0;
  for (const item of view.accounts.flatMap((a) => [...a.blocks, ...a.advice])) {
    for (const link of item.links.filter((l) => l.target[0] === 'products')) {
      const page = await get<ProductListView>(owner, `${api(id, 'products')}?offset=0&limit=1&${link.target[2]}`);
      assert.equal(page.page.total, link.count, `${item.code}: ${link.target[2]}`);
      links += 1;
    }
  }
  // Setup: правило экрана — у мира сценария все предложения со стратегией и границами; фильтр отвечает и пустой выборкой
  for (const setup of ['NO_STRATEGY', 'NO_BOUNDS']) assert.equal((await call(owner, 'GET', `${api(id, 'products')}?setup=${setup}`)).status, 200);
  const bad = await call(owner, 'GET', `${api(id, 'products')}?setup=EVERYTHING`);
  assert.deepEqual([bad.status, (bad.body as { error: { code: string } }).error.code], [400, 'BAD_PAGE']);
  const viewer = await login('OPERATOR');
  const theirs = await get<ReadinessView>(viewer, api('kaufland/pipeline/happy-path', 'readiness'));
  assert.ok(theirs.accounts.every((a) => a.blocks.some((x) => x.code === 'ROLE') && !a.canSwitch), `a role without the switch is told so: ${JSON.stringify(theirs.accounts.map((a) => a.blocks.map((x) => x.code)))}`);
  assert.ok(links > 0, `the world has advice that opens an Offers selection: ${JSON.stringify(view.accounts.map((a) => a.advice.map((x) => x.code)))}`);
});

/**
 * Шаг 169 (#36): «Why didn't my price change?» — ответ из сохранённых решений предложения за период: последнее решение журнала (тот же
 * фильтр предложения и период) и его квитанция; чужое предложение — 404, неверный период — 400, предложение без решений — «no decision»
 */
test('step 169 (#36): the answer is the latest stored decision of the offer — the receipt headline; unknown offer 404, bad period 400, no decisions — said so', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const decisions = await get<DecisionListView>(owner, `${api(id, 'decisions')}?period=30d`);
  const latest = decisions.items[0]!;
  assert.ok(latest?.unit, 'the world has a decision');
  const scopeId = latest.unit!.writeScopeId;
  const view = await get<UnchangedView>(owner, `${api(id, 'unchanged', scopeId)}?period=30d`);
  const ofOffer = await get<DecisionListView>(owner, `${api(id, 'decisions')}?period=30d&writeScopeId=${encodeURIComponent(scopeId)}`);
  const trace = await get<DecisionTrace>(owner, api(id, 'decisions', ofOffer.items[0]!.decisionId));
  assert.deepEqual([view.decisionId, view.headline, view.status?.label, view.history.length], [trace.decisionId, trace.headline, trace.status.label, ofOffer.items.length]);
  assert.equal(view.evidence?.decisionId, trace.decisionId, 'the receipt of the latest decision is the evidence');
  assert.equal((await call(owner, 'GET', `${api(id, 'unchanged', 'no-such-offer')}?period=30d`)).status, 404);
  const bad = await call(owner, 'GET', `${api(id, 'unchanged', scopeId)}?period=1y`);
  assert.deepEqual([bad.status, (bad.body as { error: { code: string } }).error.code], [400, 'BAD_PERIOD']);
  // Окно до хранения решений (30 суток) — пусто: решений нет, и ответ это говорит, не угадывая причину; глубина отрезана и названа
  const none = await get<UnchangedView>(owner, `${api(id, 'unchanged', scopeId)}?from=2020-01-01&to=2020-01-02`);
  assert.deepEqual([none.state, none.decisionId, none.evidence, none.history.length, none.noneText, none.clipped],
    ['NONE', null, null, 0, messagesFor('en').ui.unchanged.noneWhen, true]);
  const markup = await html('/src/screens/Unchanged.tsx', 'UnchangedView', { view, period: { preset: '30d' }, onPeriod: () => {} }, 'en');
  // Шаг R1c (спека 1.4): одно имя квитанции — «Show “Why this price”»
  for (const text of [view.headline, messagesFor('en').ui.unchanged.evidence, 'Decisions for this offer in this period']) assert.ok(markup.includes(text.replace(/&/g, '&amp;')), `${text}: ${markup.slice(0, 400)}`);
});

/**
 * Шаг 164 (решение владельца по таймауту Price changes на QA-A): медленный запрос оставляет строку журнала — метод, путь, значения только
 * безопасных параметров выборки, код, время и ушёл ли клиент, не дождавшись. Тела, токена и текста поиска в строке нет; быстрый — без строки
 */
test('step 164: a slow request leaves one journal line — path, safe query values, status, time and whether the client left; no body, token or search text', async () => {
  const lines: Array<{ level: string; code: string; details: Record<string, unknown> }> = [];
  const server = createStandServer(async (req) => {
    if (req.url.startsWith('/api/slow')) await new Promise((r) => setTimeout(r, 150));
    return { status: 200, body: { ok: true } };
  }, 'en', undefined, { slowRequestMs: 100, log: (line) => lines.push(line as never) });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fetch(`${base}/api/fast?period=7d`);
    await fetch(`${base}/api/slow/worlds/w1/decisions?period=7d&kind=WRITES&q=Plant%20pot`, {
      method: 'POST', headers: { authorization: 'Bearer secret-token-164', 'content-type': 'application/json' }, body: JSON.stringify({ note: 'private note 164' }),
    });
    // Клиент ушёл раньше ответа (как туннель по своему сроку): строка говорит это
    const gone = new AbortController();
    const left = fetch(`${base}/api/slow/worlds/w1/feed`, { signal: gone.signal }).catch(() => null);
    await new Promise((r) => setTimeout(r, 30));
    gone.abort();
    await left;
    await new Promise((r) => setTimeout(r, 250));
    assert.deepEqual(lines.map((l) => [l.level, l.code, l.details.method, l.details.path, l.details.query, l.details.status, l.details.clientLeft]), [
      ['WARN', 'SLOW_REQUEST', 'POST', '/api/slow/worlds/w1/decisions', { period: '7d', kind: 'WRITES', q: '…' }, 200, false],
      ['WARN', 'SLOW_REQUEST', 'GET', '/api/slow/worlds/w1/feed', {}, 200, true],
    ], JSON.stringify(lines));
    // Нижняя граница: медленная машина её не нарушит; верхней нет — это не замер
    assert.deepEqual(lines.filter((l) => !(Number(l.details.ms) >= 100)), [], 'the time is in milliseconds and over the threshold');
    assert.doesNotMatch(JSON.stringify(lines), /secret-token-164|private note 164|Plant/, 'no token, body or search text in the journal');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('finding 6: the sign-in mode of the stand is explicit — a partial OIDC configuration or a simulator next to OIDC settings refuses to start', () => {
  assert.deepEqual(resolveStandIdentityMode({ STAND_IDENTITY: 'simulator' }), { kind: 'simulator' });
  assert.deepEqual(resolveStandIdentityMode({ STAND_IDENTITY: 'oidc', OIDC_ISSUER: 'https://idp.example.test', OIDC_AUDIENCE: 'console', OIDC_JWKS_URL: 'https://idp.example.test/keys' }),
    { kind: 'oidc', issuer: 'https://idp.example.test', audience: 'console', jwksUrl: 'https://idp.example.test/keys' });
  assert.throws(() => resolveStandIdentityMode({}), /must be "simulator" or "oidc"/);
  assert.throws(() => resolveStandIdentityMode({ OIDC_ISSUER: 'https://idp.example.test', OIDC_AUDIENCE: 'console' }), /must be "simulator" or "oidc"/, 'no silent simulator');
  assert.throws(() => resolveStandIdentityMode({ STAND_IDENTITY: 'oidc', OIDC_ISSUER: 'https://idp.example.test', OIDC_AUDIENCE: 'console', OIDC_JWKS_URLL: 'x' }), /missing: OIDC_JWKS_URL/);
  assert.throws(() => resolveStandIdentityMode({ STAND_IDENTITY: 'simulator', OIDC_JWKS_URL: 'https://idp.example.test/keys' }), /refuses OIDC_JWKS_URL/);
  assert.throws(() => resolveStandIdentityMode({ STAND_IDENTITY: 'oidc', OIDC_ISSUER: 'http://idp.example.test', OIDC_AUDIENCE: 'c', OIDC_JWKS_URL: 'http://idp.example.test/k' }), /https/);
});


test('step 21: a strategy is saved only with the token of the preview shown; bounds are applied only with the token of the difference screen and a second factor for several offers', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const viewer = await login('INVENTORY_MANAGER');
  const draft = { name: 'Synthetic undercut', params: { type: 'MATCH_BUYBOX', undercutMinor: 10, holdWhenWinning: false, atBound: 'CAP' }, deadbandMinor: 0 };
  const list = await get<StrategyListView>(owner, api(id, 'strategies'));
  assert.equal(list.canEdit, true);
  assert.equal((await get<StrategyListView>(viewer, api(id, 'strategies'))).canEdit, false);
  const bad = await call(owner, 'POST', api(id, 'strategies', 'preview'), { draft: { ...draft, deadbandMinor: 'x' }, writeScopeIds: ['ws-price-de-4101'] });
  assert.deepEqual([bad.status, (bad.body as { error: { code: string; message: string } }).error.message], [400, 'Threshold: an amount like 19.99 or a percentage like 12.5']);
  const { jobId: previewJobId, view } = await previewOf(viewer, id, { draft, writeScopeIds: ['ws-price-de-4101'] });
  assert.equal(view.rows.length, 1, 'участник без права на цены вправе посчитать предпросмотр');
  assert.deepEqual([view.shown.rows, view.shown.of, view.sample.text], [1, 1, null], 'OQ-201: посчитано всё выбранное, а не выборка');
  const save = (auth: Auth, previewToken: string, confirmed = true, jobId: string | null = previewJobId) =>
    call(auth, 'POST', api(id, 'strategies'), { draft, writeScopeIds: ['ws-price-de-4101'], strategyId: null, previewJobId: jobId, previewToken, confirmed });
  assert.equal((await save(viewer, view.previewToken)).status, 403);
  assert.equal((await save(owner, view.previewToken, false)).status, 400);
  assert.equal((await save(owner, 'not-the-preview')).status, 409);
  assert.equal((await save(owner, view.previewToken, true, null)).status, 409, 'без предпросмотра сохранения нет');
  // Р-139 (шаг 30): сохранение с назначением — фоновое задание; токен предпросмотра сверяет сервер ДО его создания
  const saved = await finishJob(id, await save(owner, view.previewToken), 'en');
  assert.deepEqual([saved.status, saved.headline], ['SUCCEEDED', 'Done: version 1 assigned to 1 offer.']);
  // Находка 4 ревью шага 21: то же превью после сохранения устарело — стратегия единицы уже другая
  assert.equal((await save(owner, view.previewToken)).status, 409, 'finding 4: a preview older than the strategy of the offer is not saved');
  // Находка 3 ревью шага 21 [Р-39]: Kaufland не даёт полного списка предложений — «ниже всех на рынке» не назначается
  const market = { name: 'Synthetic market lowest', params: { type: 'BEAT_LOWEST', undercutMinor: 1, scope: 'MARKET', compareLanded: false, atBound: 'CAP' }, deadbandMinor: 0 };
  const marketPreview = await previewOf(owner, id, { draft: market, writeScopeIds: ['ws-price-de-4101'] });
  assert.ok(marketPreview.view.rows[0]!.unavailable, 'the preview shows the strategy as unavailable');
  const refused = await call(owner, 'POST', api(id, 'strategies'), { draft: market, writeScopeIds: ['ws-price-de-4101'], strategyId: null, previewJobId: marketPreview.jobId, previewToken: marketPreview.view.previewToken, confirmed: true });
  assert.deepEqual([refused.status, (refused.body as { error: { code: string } }).error.code], [400, 'STRATEGY_UNAVAILABLE'], 'finding 3: an unavailable strategy is not saved');
  const html1 = await html('/src/screens/Strategies.tsx', 'PreviewTable', { view });
  assert.ok(html1.includes('snapshot of '));

  // Правка границ: экран различий → применение; без экрана и с устаревшим токеном — отказ
  const request = { writeScopeIds: ['ws-price-de-4101'], min: { kind: 'SET', minor: 1600 } };
  assert.equal((await call(viewer, 'POST', api(id, 'bounds', 'plan'), { request })).status, 403);
  /**
   * Задача D шага 31: экран различий — тоже задание, и применение ССЫЛАЕТСЯ на него, а не пересылает запрос. Применяется ровно
   * то, что посчитано и показано, и считается это один раз, а не дважды.
   */
  const planJob = await finishJob(id, await call(owner, 'POST', api(id, 'bounds', 'plan'), { request }));
  assert.equal(planJob.status, 'SUCCEEDED', planJob.error ?? '');
  const diff = (planJob.result as { view: BoundsDiffView }).view;
  assert.deepEqual([diff.rows[0]!.minBefore, diff.rows[0]!.minAfter, diff.mfaRequired], ['€15.00', '€16.00', false]);
  const applyBody = (over: Record<string, unknown> = {}) => ({ planJobId: planJob.jobId, planToken: diff.planToken, confirmed: true, ...over });
  assert.equal((await call(owner, 'POST', api(id, 'bounds', 'apply'), applyBody({ planToken: 'stale' }))).status, 409,
    'устаревший токен экрана различий ловит запрос: сверка с посчитанным заданием дёшева');
  assert.equal((await call(owner, 'POST', api(id, 'bounds', 'apply'), applyBody({ planJobId: null }))).status, 409, 'без экрана различий применения нет');
  const applied = await finishJob(id, await call(owner, 'POST', api(id, 'bounds', 'apply'), applyBody()), 'en');
  assert.deepEqual([applied.status, applied.headline], ['SUCCEEDED', 'Successfully updated 1 offer.']);
  // Тот же экран различий после применения устарел: границы предложения уже другие, и хранилище отвечает CONFLICT
  const afterApply = await finishJob(id, await call(owner, 'POST', api(id, 'bounds', 'apply'), applyBody()));
  assert.equal(afterApply.status, 'FAILED', 'the difference screen is stale after applying');
  const diffHtml = await html('/src/screens/BoundsEdit.tsx', 'BoundsDiffTable', { view: diff }, 'de');
  assert.ok(diffHtml.includes('€15.00') && diffHtml.includes('min vorher'), 'amounts come from the server in the session language, labels from the dictionary of the page');

  const multi = 'kaufland/pipeline/fx-usd-floor-eur-cost';
  const mass = { writeScopeIds: (await get<BoundsIndexView>(owner, api(multi, 'bounds'))).items.map((i) => i.writeScopeId), min: { kind: 'PERCENT', bp: -500 } };
  const massPlanJob = await finishJob(multi, await call(owner, 'POST', api(multi, 'bounds', 'plan'), { request: mass }));
  const massPlan = (massPlanJob.result as { view: BoundsDiffView }).view;
  assert.equal(massPlan.mfaRequired, true);
  const massBody = { planJobId: massPlanJob.jobId, planToken: massPlan.planToken, confirmed: true };
  // Токен имитатора по умолчанию несёт второй фактор (pwd + otp); вход только паролем — без него
  const passwordOnly = { authorization: `Bearer ${issuer.token(account('OWNER').subject, { email: account('OWNER').email, amr: ['pwd'] })}`, cookie: 'repracer_locale=en' };
  const noMfa = await call(passwordOnly, 'POST', api(multi, 'bounds', 'apply'), massBody);
  assert.equal(noMfa.status, 403, JSON.stringify(noMfa.body));
  assert.equal((noMfa.body as { error: { code: string } }).error.code, 'MFA_REQUIRED');
  const withMfa = { authorization: `Bearer ${issuer.token(account('OWNER').subject, { email: account('OWNER').email, amr: ['pwd', 'otp'] })}`, cookie: 'repracer_locale=en' };
  const massJob = await finishJob(multi, await call(withMfa, 'POST', api(multi, 'bounds', 'apply'), massBody), 'en');
  // Р-135, Р-139: второй фактор предъявлен при СОЗДАНИИ задания — стражи массового изменения принимают его у применяющего процесса
  assert.equal(massJob.status, 'SUCCEEDED', massJob.error ?? '');

  /**
   * Р-144 (шаг 31): рутинная операция не наследует требования массовой. Тот же вход без второго фактора правит ОДНО
   * предложение — и это проходит: второго фактора эта правка не требовала и до фоновых заданий.
   */
  const onePlan = await finishJob(multi, await call(passwordOnly, 'POST', api(multi, 'bounds', 'plan'),
    { request: { writeScopeIds: [mass.writeScopeIds[0]], min: { kind: 'PERCENT', bp: -100 } } }), 'en');
  const oneApply = await call(passwordOnly, 'POST', api(multi, 'bounds', 'apply'),
    { planJobId: onePlan.jobId, planToken: (onePlan.result as { view: BoundsDiffView }).view.planToken, confirmed: true });
  assert.equal(oneApply.status, 200, `правка одного предложения второго фактора не требует: ${JSON.stringify(oneApply.body)}`);
  assert.equal((await finishJob(multi, oneApply, 'en')).status, 'SUCCEEDED');
});

test('step 21: the price feed and the report of dangerous changes stopped by the bounds (Р-73) are served and rendered in German and English', async () => {
  const viewer = await login('INVENTORY_MANAGER');
  const feed = await get<PriceFeedView>(viewer, api('kaufland/pipeline/happy-path', 'feed'));
  assert.ok(feed.items.length >= 1);
  const report = await get<DangerousReportView>(viewer, `${api('kaufland/pipeline/above-max-price', 'dangerous')}?days=30`);
  assert.equal(report.count, 1);
  assert.equal((await call(viewer, 'GET', `${api('kaufland/pipeline/above-max-price', 'dangerous')}?days=5`)).status, 400);
  for (const locale of ['de', 'en'] as const) {
    const auth = await login('INVENTORY_MANAGER', locale);
    const r = await get<DangerousReportView>(auth, `${api('kaufland/pipeline/above-max-price', 'dangerous')}?days=7`);
    const markup = await html('/src/screens/Dangerous.tsx', 'DangerousScreenView', { view: r }, locale);
    assert.ok(markup.includes(r.headline));
    assert.ok((await html('/src/screens/Feed.tsx', 'FeedScreenView', { view: await get<PriceFeedView>(auth, api('kaufland/pipeline/happy-path', 'feed')) }, locale)).includes(messagesFor(locale).ui.feed.pageTitle));
  }
});

test('step 23, B/C: the stop screen shows three kinds of stop; a channel distrust is released only by an owner or admin with a second factor and a note', async () => {
  const id = 'amazon/pipeline/console-channel-trust';
  const owner = await login('OWNER');
  const operator = await login('OPERATOR');
  const view = await get<StopView>(owner, api(id, 'stop'));
  assert.deepEqual(view.kinds.map((k) => [k.kind, k.active]), [['HUMAN', 0], ['SYSTEM_HALT', 0], ['CHANNEL_DISTRUST', 1]]);
  assert.equal(view.distrusts.active.length, 1);
  assert.equal(view.permissions.canReleaseDistrust, true);
  assert.equal((await get<StopView>(operator, api(id, 'stop'))).permissions.canReleaseDistrust, false, 'an operator may stop pricing but not trust the channel again');
  const card = view.distrusts.active[0]!;
  assert.match(card.holds, /all prices, including fixed and margin prices/);
  const markup = await html('/src/screens/Stop.tsx', 'StopScreenView', { view, onReleaseDistrust: () => {} });
  for (const text of ['Three kinds of stop', 'Channel distrust', 'Channel distrusted by the system', 'Trust again', 'wrong price basis']) assert.ok(markup.includes(text), text);

  const products = await get<ProductListView>(owner, api(id, 'products'));
  const row = (sku: string) => products.rows.find((r) => r.unit.externalUnitId === sku)!;
  assert.equal(row('SYN-SKU-8501').enabled.label, 'Held: channel distrusted');
  assert.deepEqual(row('SYN-SKU-8502').channelNotes.map((n) => n.code), ['AUTOMATED_PRICING']);
  assert.deepEqual(row('SYN-SKU-8501').channelNotes.map((n) => [n.code, n.label]), [['PRICING_HEALTH', 'Channel: BuyBoxDisqualification']]);
  assert.match(row('SYN-SKU-8501').channelNotes[0]!.detail, /competitive price threshold of the channel €19\.49/);

  const release = (auth: Auth, body: unknown) => call(auth, 'POST', api(id, 'distrusts', card.distrustId, 'release'), body);
  const note = 'Price basis checked in the synthetic channel account';
  assert.equal((await release(operator, { note, confirmed: true })).status, 403);
  const passwordOnly = { authorization: `Bearer ${issuer.token(account('OWNER').subject, { email: account('OWNER').email, amr: ['pwd'] })}`, cookie: 'repracer_locale=en' };
  const noMfa = await release(passwordOnly, { note, confirmed: true });
  assert.deepEqual([noMfa.status, (noMfa.body as { error: { code: string } }).error.code], [403, 'MFA_REQUIRED']);
  assert.equal((await release(owner, { note: 'short', confirmed: true })).status, 400);
  assert.equal((await release(owner, { note, confirmed: false })).status, 400);
  const released = await release(owner, { note, confirmed: true });
  assert.equal(released.status, 200, JSON.stringify(released.body));
  const after = (released.body as { stop: StopView }).stop;
  assert.deepEqual([after.distrusts.active.length, after.distrusts.history.length, after.kinds[2]!.active], [0, 1, 0]);
  assert.deepEqual(after.audit.slice(0, 1).map((a) => [a.action, a.actor, a.note]), [['Distrust of the channel released', 'Owner (you)', note]]);
  assert.equal((await release(owner, { note, confirmed: true })).status, 404, 'released twice');
});

/**
 * Шаг 191 (отчёт Мердана 2 и 3 декабря, A2 и E2) [Р-257]: Resume стоит в карточке остановленного аккаунта или витрины; снятие одной
 * остановки не снимает перекрывающую — карточка это говорит; права и второй фактор держит СЕРВЕР, а не только кнопка
 */
test('step 191 (A2, E2): Resume sits on the stopped account or storefront card; an overlapping stop stays and is named; no right — no button and 403; no 2FA — 403 for account and storefront', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const before = await get<StopView>(owner, api(id, 'stop'));
  const acct = before.accounts[0]!;
  const storefront = before.storefronts.find((s) => s.target.kind === 'STOREFRONT' && s.target.channelAccountId === (acct.target as { channelAccountId: string }).channelAccountId)!;
  const note = 'Synthetic stop for the resume placement check';
  for (const target of [acct.target, storefront.target]) {
    const r = await call(owner, 'POST', api(id, 'stop'), { target, note, confirmed: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const cardOf = (v: StopView, target: unknown) => [...v.accounts, ...v.storefronts].find((c) => JSON.stringify(c.target) === JSON.stringify(target))!;
  const stopped = await get<StopView>(owner, api(id, 'stop'));
  const sf = cardOf(stopped, storefront.target);
  assert.equal(sf.ownStop?.scope, 'STOREFRONT', 'the storefront card carries its own stop');
  assert.equal(sf.ownStop?.canResume, true, 'the owner resumes it from the card');
  assert.match(sf.stillStoppedBy ?? '', /Kaufland account/, 'the wider stop is named on the card — resuming this one leaves it');
  assert.equal(cardOf(stopped, acct.target).ownStop?.scope, 'CHANNEL_ACCOUNT');
  assert.equal(cardOf(stopped, acct.target).stillStoppedBy, null, 'nothing wider than the account stop');
  const markup = await html('/src/screens/Stop.tsx', 'StopScreenView', { view: stopped, onStop: () => {}, onResume: () => {} });
  const storefrontCard = markup.split('class="card target-card').find((c) => c.includes(sf.label) && c.includes(en.ui.stop.resume))!;
  assert.ok(storefrontCard, 'the Resume button is in the storefront card itself, not only under Active stops');

  // Роль без права: кнопки нет, и сервер отказывает сам
  const inventory = await login('INVENTORY_MANAGER');
  assert.equal(cardOf(await get<StopView>(inventory, api(id, 'stop')), storefront.target).ownStop?.canResume, false);
  const resume = (auth: Auth | string, stopId: string) => call(auth, 'POST', api(id, 'stops', stopId, 'resume'), { note: 'Synthetic resume after the check', confirmed: true });
  assert.equal((await resume(inventory, sf.ownStop!.stopId)).status, 403, 'no right — the server refuses');

  // Р-257: без второго фактора — отказ сервера у витрины и у аккаунта
  const passwordOnly = { authorization: `Bearer ${issuer.token(account('OWNER').subject, { email: account('OWNER').email, amr: ['pwd'] })}`, cookie: 'repracer_locale=en' };
  for (const stopId of [sf.ownStop!.stopId, cardOf(stopped, acct.target).ownStop!.stopId]) {
    const r = await resume(passwordOnly, stopId);
    assert.deepEqual([r.status, (r.body as { error?: { code: string } }).error?.code], [403, 'MFA_REQUIRED'], 'step 191: no 2FA — no resume of an account or a storefront stop');
  }

  // Снята остановка витрины — витрина всё ещё стоит по остановке аккаунта, и карточка это говорит
  assert.equal((await resume(owner, sf.ownStop!.stopId)).status, 200);
  const partly = cardOf(await get<StopView>(owner, api(id, 'stop')), storefront.target);
  assert.deepEqual([partly.ownStop, partly.coveredBy?.scope], [null, 'CHANNEL_ACCOUNT'], 'resuming the storefront stop does not resume the account stop');
  assert.equal((await resume(owner, cardOf(stopped, acct.target).ownStop!.stopId)).status, 200);
  assert.equal(cardOf(await get<StopView>(owner, api(id, 'stop')), storefront.target).coveredBy, null, 'both resumed — the storefront runs');
});

/**
 * Шаг 191 (отчёт Мердана 3 декабря, E1): счётчики статусов Offers — по текущему фильтру, те же числа, что строки таблицы; при фильтре
 * рядом — итог всего пространства. Без фильтра — итоги каталога, как прежде
 */
test('step 191 (E1): Offers counters follow the filter — the same numbers as the table rows; a filter also names the workspace total', async () => {
  const owner = await login('OWNER');
  let narrowed = 0;
  let sample: ProductListView | undefined;
  for (const id of ['kaufland/pipeline/happy-path', 'kaufland/pipeline/kill-switch-tenant-stop', 'amazon/pipeline/console-channel-trust']) {
    const all = await get<ProductListView>(owner, `${api(id, 'products')}?limit=200`);
    assert.deepEqual([all.counts.filtered, all.counts.workspaceTotal, all.counts.total], [false, null, all.totals.total], `${id}: no filter — the catalog totals`);
    for (const q of ['pricing=ON', 'pricing=OFF', 'attention=ANY']) {
      const v = await get<ProductListView>(owner, `${api(id, 'products')}?${q}&limit=200`);
      assert.ok(v.rows.length === v.page.total, `${id} ${q}: every matching row on one page — ${v.rows.length} of ${v.page.total}`);
      const tones = (t: string) => v.rows.filter((r) => r.enabled.tone === t).length;
      assert.deepEqual(
        { total: v.counts.total, enabled: v.counts.enabled, stopped: v.counts.stopped, off: v.counts.off, applying: v.counts.applying },
        { total: v.rows.length, enabled: tones('ok'), stopped: tones('stop'), off: tones('off'), applying: v.rows.filter((r) => ['progress', 'warn'].includes(r.applying.tone)).length },
        `${id} ${q}: the counters are the rows of the filtered table`);
      assert.deepEqual([v.counts.filtered, v.counts.workspaceTotal], [true, all.totals.total], `${id} ${q}: a filter names the workspace total beside`);
      if (v.counts.total > 0 && v.counts.total < all.totals.total) { narrowed += 1; sample ??= v; }
    }
  }
  assert.ok(narrowed > 0 && sample, 'at least one filter narrows the catalog — otherwise filtered equals the whole catalog [Р-94]');
  const markup = await html('/src/screens/Products.tsx', 'ProductsView', { view: sample });
  assert.ok(markup.includes('class="status-counters"'), 'the counters are separate items, not one line of text');
  assert.ok(markup.includes(en.ui.products.counters.ofWorkspace(sample.counts.workspaceTotal!)), 'the workspace total beside the filtered counters');
});

test('step 23, C/F: offers the channel prices itself are listed before a strategy; saving is blocked on screen and refused by the store', async () => {
  const id = 'amazon/pipeline/console-channel-trust';
  const owner = await login('OWNER');
  const list = await get<StrategyListView>(owner, api(id, 'strategies'));
  assert.deepEqual(list.channelPricingOffers.map((o) => o.label), ['SYN-SKU-8502 · amazon.de']);
  assert.deepEqual(list.scopes.filter((s) => !s.assignable).map((s) => s.unit.externalUnitId), ['SYN-SKU-8502']);
  assert.ok(list.strategies.length >= 1 && list.strategies.every((s) => s.draft.params.type === 'FIXED'));
  assert.ok(list.strategies.length > 0 && list.strategies.every((x) => x.versions.length >= 1), 'OQ-170: every strategy lists its versions');

  const ws = list.scopes.find((s) => s.unit.externalUnitId === 'SYN-SKU-8502')!.unit.writeScopeId;
  const draft = { name: 'Synthetic fixed', params: { type: 'FIXED', priceMinor: 2050 }, deadbandMinor: 0 };
  const preview = await previewOf(owner, id, { draft, writeScopeIds: [ws] });
  assert.match(preview.view.saveBlocked ?? '', /the channel prices these offers itself/);
  const refused = await call(owner, 'POST', api(id, 'strategies'), { draft, writeScopeIds: [ws], strategyId: null, previewJobId: preview.jobId, previewToken: preview.view.previewToken, confirmed: true });
  assert.deepEqual([refused.status, (refused.body as { error: { code: string } }).error.code], [400, 'CHANNEL_PRICING_ACTIVE']);

  const screen = await html('/src/screens/Strategies.tsx', 'StrategiesScreenView', { view: list, worldId: id, initialPreview: preview.view });
  // Шаг 96 (аудит А9): заголовок — «Offers priced by the channel itself»
  for (const text of ['Offers priced by the channel itself', 'cannot be assigned', 'New version', 'Cannot be saved: the channel prices these offers itself']) assert.ok(screen.includes(text), text);
  // Шаг 79: сохранение — основной кнопкой (не красной: это не остановка), и по-прежнему недоступно при заблокированном предпросмотре
  // Шаг 94: недоступная кнопка говорит почему — подсказкой при наведении и строкой под рядом кнопок
  // Шаг 96 (аудит Б14): главная кнопка — превью; «Save and assign» — вторая и недоступна, пока превью не разрешает сохранение
  assert.match(screen, /<button type="button" class="primary">Preview on these offers<\/button><button type="button" disabled="" title="Cannot be saved: the channel prices these offers itself[^"]*">Save and assign<\/button>/, 'preview first and primary; save second, disabled, and it says why');
  assert.match(screen, /<p class="field-caption form-hint" role="status">Cannot be saved: the channel prices these offers itself/, 'the reason stands under the buttons');
  const deScreen = await html('/src/screens/Strategies.tsx', 'StrategiesScreenView', { view: await get<StrategyListView>(await login('OWNER', 'de'), api(id, 'strategies')), worldId: id }, 'de');
  assert.ok(deScreen.includes('Angebote, die der Kanal selbst bepreist'));
});

test('step 23, F: bounds edit is offered only with the right; the feed filters and pages on the server', async () => {
  const id = 'kaufland/pipeline/fx-usd-floor-eur-cost';
  const owner = await login('OWNER');
  const viewer = await login('INVENTORY_MANAGER');
  const index = await get<BoundsIndexView>(owner, api(id, 'bounds'));
  assert.equal(index.canEdit, true);
  const viewerIndex = await get<BoundsIndexView>(viewer, api(id, 'bounds'));
  assert.equal(viewerIndex.canEdit, false);
  const noRight = await html('/src/screens/BoundsEdit.tsx', 'BoundsEditPanel', { worldId: id, selection: NO_SELECTION, selected: 0, canEdit: false });
  // Шаг 96 (Б18): кнопка экрана различий — «Preview changes»; проверка «без права её нет» сверяется с текстом словаря и с панелью,
  // где она есть, — иначе переименование делает её тавтологией (прежняя строка «Show the differences» зеленела бы всегда)
  assert.ok(noRight.includes('Your role may view bounds but not change them.') && !noRight.includes(messagesFor('en').ui.boundsEdit.plan));
  const panel = await html('/src/screens/BoundsEdit.tsx', 'BoundsEditPanel', { worldId: id, selection: NO_SELECTION, selected: 0, canEdit: true });
  assert.ok(panel.includes(messagesFor('en').ui.boundsEdit.plan), `control: with the right the panel offers «${messagesFor('en').ui.boundsEdit.plan}»`);
  for (const text of ['set to (amount)', 'change by (%)']) assert.ok(panel.includes(text), text);
  /**
   * Р-140, уточнён 2026-11-25 (шаг 177, #39): «всё» — по-прежнему весь каталог, а не показанная страница, но явным действием с числом;
   * выбор виден всегда, а листание и фильтр его больше не сбрасывают. Проверяется то, что читает продавец
   */
  const bar = await html('/src/screens/Selection.tsx', 'SelectionBar', { summary: { selected: 0, outsideView: 0, shownSelected: [], review: null }, selection: NO_SELECTION,
    onSelection: () => undefined, filter: {}, matching: index.page.total, storefronts: [], review: false, onReview: () => undefined }, 'en');
  const t177 = messagesFor('en').ui.selection;
  assert.ok(bar.includes(t177.selectAll(index.page.total)), 'the whole catalog is an explicit action with its number');
  assert.ok(bar.includes(t177.counter(0, 0)), 'nothing selected — said plainly, not by emptiness');
  assert.ok(!bar.includes('clears the selection'), 'paging and filters no longer clear the selection (Р-140 amended)');

  const feedId = 'kaufland/pipeline/happy-path';
  const all = await get<PriceFeedView>(viewer, api(feedId, 'feed'));
  assert.ok(all.page.total >= 1);
  const applied = await get<PriceFeedView>(viewer, `${api(feedId, 'feed')}?status=APPLIED`);
  assert.ok(applied.items.length > 0 && applied.items.every((i) => i.status === 'Applied'), JSON.stringify(applied.items.map((i) => i.status)));
  assert.deepEqual(applied.counts, all.counts, 'counts are per group, not per status filter');
  const one = await get<PriceFeedView>(viewer, `${api(feedId, 'feed')}?limit=1`);
  assert.deepEqual([one.items.length, one.page.from, one.page.to, one.page.total, one.page.hasNext], [1, 1, 1, all.page.total, all.page.total > 1]);
  for (const bad of ['status=ALL', 'days=5', 'limit=0', 'limit=201', 'offset=-1', 'writeScopeId=ws-unknown']) {
    assert.equal((await call(viewer, 'GET', `${api(feedId, 'feed')}?${bad}`)).status, 400, bad);
  }
  const markup = await html('/src/screens/Feed.tsx', 'FeedScreenView', { view: one, onQuery: () => {} });
  // Шаг 96: фильтры (вид, период, поиск, статус) стоят над перезагружаемой таблицей — у таблицы остаются страницы. Шаг 104 [Р-229]:
  // выгрузка — кнопкой «Export» в ряду фильтров; прежней «All N entries as a file» в полосе итогов таблицы нет
  for (const text of ['Older →', `1–1 of ${all.page.total}`]) assert.ok(markup.includes(text), text);
  assert.ok(!markup.includes('entries as a file'), 'the old export link is gone');
});

test('step 24, OQ-169/170: an existing strategy version is assigned without a new version after its preview; a strategy is removed only with repricing off; versions show author and status', async () => {
  const owner = await login('OWNER');
  const viewer = await login('INVENTORY_MANAGER');
  const id = 'kaufland/pipeline/fx-usd-floor-eur-cost';
  const list = await get<StrategyListView>(owner, api(id, 'strategies'));
  const original = list.strategies.find((x) => x.assignable)!;
  const target = list.scopes.find((x) => x.assignable && x.strategyId === original.strategyId)!;
  assert.ok(original && target);

  // OQ-170: новая версия, сохранённая человеком, показывает автора и статус
  const draft = { name: 'Synthetic author check', params: { type: 'FIXED', priceMinor: 2100 }, deadbandMinor: 0 };
  const p1 = await previewOf(owner, id, { draft, writeScopeIds: [target.unit.writeScopeId] });
  // Р-139 (шаг 30): сохранение и назначение идут заданием, поэтому список стратегий читается заново после его работы
  const savedJob = await finishJob(id, await call(owner, 'POST', api(id, 'strategies'), { draft, writeScopeIds: [target.unit.writeScopeId], strategyId: null, previewJobId: p1.jobId, previewToken: p1.view.previewToken, confirmed: true }), 'en');
  assert.equal(savedJob.status, 'SUCCEEDED', savedJob.error ?? '');
  const afterSave = await get<StrategyListView>(owner, api(id, 'strategies'));
  const created = afterSave.strategies.find((x) => x.name === 'Synthetic author check')!;
  assert.deepEqual(created.versions.map((v) => [v.version, v.status, v.author]), [[1, 'active', 'you']]);
  const markup = await html('/src/screens/Strategies.tsx', 'StrategiesScreenView', { view: afterSave, worldId: id });
  // Шаг 79: статус версии — пилюлей: «v1 [active] you · …»
  for (const text of ['>Assign<', 'v1 <span class="badge tone-ok">active</span> you · ']) assert.ok(markup.includes(text), text);

  // OQ-169: прежняя версия возвращается офферу без новой версии — после превью её параметров
  const item = afterSave.strategies.find((x) => x.strategyId === original.strategyId)!;
  const preview = await previewOf(owner, id, { draft: item.draft, writeScopeIds: [target.unit.writeScopeId] });
  const body = { strategyId: item.strategyId, version: item.version, writeScopeIds: [target.unit.writeScopeId], previewJobId: preview.jobId, previewToken: preview.view.previewToken, confirmed: true };
  assert.equal((await call(viewer, 'POST', api(id, 'strategies', 'assign'), body)).status, 403);
  assert.equal((await call(owner, 'POST', api(id, 'strategies', 'assign'), { ...body, previewToken: 'stale' })).status, 409);
  const assigned = await finishJob(id, await call(owner, 'POST', api(id, 'strategies', 'assign'), body), 'en');
  assert.deepEqual([assigned.status, assigned.headline], ['SUCCEEDED', `Done: version ${item.version} assigned to 1 offer.`]);
  const after = await get<StrategyListView>(owner, api(id, 'strategies'));
  const scopeAfter = after.scopes.find((x) => x.unit.writeScopeId === target.unit.writeScopeId)!;
  assert.deepEqual([scopeAfter.strategyId, scopeAfter.version], [item.strategyId, item.version]);
  assert.equal(after.strategies.find((x) => x.strategyId === item.strategyId)?.version, item.version, 'no new version was created');

  // Снять стратегию при включённом репрайсинге нельзя; при выключенном — можно
  const refused = await call(owner, 'POST', api(id, 'strategies', 'unassign'), { writeScopeIds: [target.unit.writeScopeId], confirmed: true });
  assert.deepEqual([refused.status, (refused.body as { error: { code: string } }).error.code], [400, 'REPRICING_ENABLED'], JSON.stringify(refused.body));
  // Продавец выключил репрайсинг оффера (подготовка мира: выключение — действие хранилища), затем стратегия снимается
  const live = worlds.find((w) => w.id === id)!;
  await live.store.setPricingMode(live.tenantId, target.unit.writeScopeId, 'OFF', account('OWNER').userAlias);
  const offList = await get<StrategyListView>(owner, api(id, 'strategies'));
  assert.equal(offList.scopes.find((x) => x.unit.writeScopeId === target.unit.writeScopeId)?.canUnassign, true);
  assert.equal((await call(viewer, 'POST', api(id, 'strategies', 'unassign'), { writeScopeIds: [target.unit.writeScopeId], confirmed: true })).status, 403);
  const removed = await call(owner, 'POST', api(id, 'strategies', 'unassign'), { writeScopeIds: [target.unit.writeScopeId], confirmed: true });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal((removed.body as { strategies: StrategyListView }).strategies.scopes.find((x) => x.unit.writeScopeId === target.unit.writeScopeId)?.strategyId, null);
});

test('step 24, Р-123: a discount is checked before it is announced; a prior price above the 30-day lowest is refused; announced discounts are rechecked; the price evidence is a CSV with its checksum', async () => {
  const owner = await login('OWNER');
  const viewer = await login('INVENTORY_MANAGER');
  const id = 'kaufland/pipeline/happy-path';
  const live = worlds.find((w) => w.id === id)!;
  const view = await get<ComplianceView>(owner, api(id, 'compliance'));
  assert.deepEqual([view.rows.length, view.canAnnounce, view.cannotCheck.length > 0], [0, true, true]);
  // Р-124 (шаг 25): модуль не гарантирует соответствие; у каждого оффера — глубина видимой истории
  assert.match(view.notAGuarantee, /^This module does not guarantee compliance\./);
  assert.equal(view.depth.length, view.offers.length);
  for (const d of view.depth) assert.match(d.depth.seen, /^We see (\d+ days? of price history for this offer \(since .+\)|no price history for this offer)\.$/);
  const scope = view.offers[0]!;
  const startsAt = new Date(Date.parse(live.clock.iso()) + 86_400_000).toISOString();
  const prior = await live.store.omnibusCheck(live.tenantId, scope.writeScopeId, startsAt);
  assert.ok(prior.lowestMinor !== null, 'the stand world has a price of ours before the discount');
  const lowest = prior.lowestMinor!;
  const discount = { writeScopeId: scope.writeScopeId, referencePriceMinor: lowest + 1, salePriceMinor: lowest - 100, startsAt, endsAt: null };

  // Предупреждение до записи: просмотр вправе проверить, но не объявить
  const warned = await call(viewer, 'POST', api(id, 'compliance', 'check'), discount);
  assert.equal(warned.status, 200, JSON.stringify(warned.body));
  const check = warned.body as DiscountCheckView;
  assert.deepEqual([check.verdict, check.tone, check.canAnnounce], ['VIOLATION', 'stop', false]);
  assert.match(check.headline, /^This discount breaks the rule: the stated prior price .+ is above the lowest price .+ of the last 30 days\.$/);
  assert.match(check.depth.seen, /^We see \d+ days? of price history for this offer \(since .+\)\.$/);
  // Скидка завтра — окно не завершено: проверка неполная, с причиной
  assert.deepEqual([check.depth.complete, check.depth.reliability], [false, 'The check is incomplete: the discount starts later, prices until then are not known yet.']);
  assert.equal(check.depth.limit, 'Prices set in the channel back office or by another tool that our reconciliation did not notice are not visible.');
  assert.equal((await call(viewer, 'POST', api(id, 'compliance', 'announce'), { ...discount, confirmed: true })).status, 403);
  assert.equal((await call(owner, 'POST', api(id, 'compliance', 'announce'), discount)).status, 400, 'not confirmed');
  const refused = await call(owner, 'POST', api(id, 'compliance', 'announce'), { ...discount, confirmed: true });
  assert.deepEqual([refused.status, (refused.body as { error: { code: string } }).error.code], [400, 'OMNIBUS_VIOLATION']);
  assert.equal((await call(owner, 'POST', api(id, 'compliance', 'check'), { ...discount, referencePriceMinor: 'x' })).status, 400);

  // На наименьшей цене окна — объявляется; проверка хранится, отчёт проверяет заново
  const fair = { ...discount, referencePriceMinor: lowest };
  const okCheck = (await call(owner, 'POST', api(id, 'compliance', 'check'), fair)).body as DiscountCheckView;
  assert.notEqual(okCheck.verdict, 'VIOLATION');
  assert.equal(okCheck.canAnnounce, true);
  const announced = await call(owner, 'POST', api(id, 'compliance', 'announce'), { ...fair, confirmed: true });
  assert.equal(announced.status, 200, JSON.stringify(announced.body));
  const report = (announced.body as DiscountAnnounceResponse).compliance;
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0]!.atAnnouncement.verdict, okCheck.verdict);
  assert.equal(report.rows[0]!.now.verdict, okCheck.verdict);
  assert.equal(report.counts.VIOLATION, 0);

  // Доказательная история: CSV с контрольной суммой; неверный период — 400
  const day = (iso: string) => iso.slice(0, 10);
  const from = day(new Date(Date.parse(live.clock.iso()) - 30 * 86_400_000).toISOString());
  const to = day(startsAt);
  /**
   * OQ-202, Р-139 (шаг 30): выгрузка — фоновое задание. Файл лежит в базе и скачивается отдельным запросом; в ответе экрана его
   * нет вовсе. Предела строк больше нет: каталог целиком выгружается тем же заданием.
   */
  const evidenceJob = (auth: Auth, body: Record<string, unknown>) => call(auth, 'POST', api(id, 'compliance', 'evidence'), body);
  const evidence = await finishJob(id, await evidenceJob(viewer, { from, to, writeScopeId: scope.writeScopeId }), 'en');
  assert.equal(evidence.status, 'SUCCEEDED', evidence.error ?? '');
  assert.ok(evidence.artifact!.rows > 0, 'the evidence has storefront days');
  const file = await call(viewer, 'GET', api(id, 'jobs', evidence.jobId, 'artifact'));
  assert.equal(file.status, 200);
  const csv = (file.file as { content: string }).content;
  assert.equal(csv.split('\n')[0], 'channel,marketplace,offer,day,time_zone,currency,price_basis,min_price,max_price,first_price,last_price,changes,source,corrected,correction_reason');
  // Ревью тавтологий (шаг 29): «сумма равна сумме того же тела» верно всегда. Значение имеет, что сумма СЧИТАЕТСЯ ПО СОДЕРЖИМОМУ:
  // другой период — другая выгрузка и другая сумма; тот же запрос — та же сумма
  assert.equal(evidence.artifact!.sha256, createHash('sha256').update(csv).digest('hex'));
  const again = await finishJob(id, await evidenceJob(owner, { from, to }), 'en');
  assert.equal(again.artifact!.sha256, evidence.artifact!.sha256, 'тот же период — та же сумма');
  // Период без истории: выгрузка другая (только заголовок) — значит сумма считается по содержимому, а не по запросу
  const empty = await finishJob(id, await evidenceJob(owner, { from: '2019-01-01', to: '2019-01-31' }), 'en');
  assert.equal(empty.artifact!.rows, 0, 'в этом периоде истории нет');
  assert.notEqual(empty.artifact!.sha256, evidence.artifact!.sha256, 'другая выгрузка — другая сумма');
  assert.equal((await evidenceJob(owner, { from: to, to: from })).status, 400);
  assert.equal((await evidenceJob(owner, { from: '2020-01-01', to: '2026-01-01' })).status, 400, `longer than ${EVIDENCE_MAX_DAYS} days`);
  // Находка 11 ревью шага 24: несуществующая дата — 400, а не ошибка базы; изменяющие маршруты — только POST
  assert.equal((await evidenceJob(owner, { from: '2026-13-01', to: '2026-13-02' })).status, 400);
  assert.equal((await evidenceJob(owner, { from: '2026-02-30', to: '2026-03-01' })).status, 400);
  assert.equal((await call(owner, 'PUT' as 'POST', api(id, 'compliance', 'announce'), { ...fair, confirmed: true })).status, 405);
  // Находка 1: объявление задним числом отклоняется
  const past = await call(owner, 'POST', api(id, 'compliance', 'announce'), { ...fair, startsAt: new Date(Date.parse(live.clock.iso()) - 5 * 86_400_000).toISOString(), confirmed: true });
  assert.deepEqual([past.status, (past.body as { error: { code: string } }).error.code], [400, 'STARTS_BEFORE_TODAY']);

  // Экран на обоих языках
  const en = await html('/src/screens/Compliance.tsx', 'ComplianceScreenView', { worldId: id, initial: report });
  for (const text of ['<h2>Omnibus</h2>', 'Announced discounts', 'What this module cannot check', 'Download CSV', 'This module does not guarantee compliance', 'How much price history we see', 'We see ']) assert.ok(en.includes(text), text);
  const de = await html('/src/screens/Compliance.tsx', 'ComplianceScreenView', { worldId: id, initial: await get<ComplianceView>(await login('OWNER', 'de'), api(id, 'compliance')) }, 'de');
  for (const text of ['<h2>Omnibus</h2>', 'Angekündigte Rabatte', 'Was dieses Modul nicht prüfen kann', 'Dieses Modul garantiert keine Rechtskonformität', 'Wir sehen ']) assert.ok(de.includes(text), text);
});

/**
 * Р-142 (шаг 31): ссылка в консоли НЕ МОЖЕТ вести на адрес API. Браузер по ссылке не шлёт заголовок `Authorization`, а токен
 * поставщика живёт только в памяти страницы [Р-78] — продавец получит 401 вместо файла. Ровно это и случилось с доказательством
 * Omnibus на шаге 30: OQ-202 объявили закрытым, а скачать было нельзя.
 *
 * Проверка структурная и потому дешёвая: она смотрит на ИСХОДНЫЙ ТЕКСТ экранов, а не на поведение одной кнопки, — и поймает
 * следующую такую ссылку до того, как её увидит продавец.
 */
test('Р-142: ни один экран консоли не ведёт ссылкой на адрес API — браузер по ссылке токен не шлёт', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../src/screens/', import.meta.url);
  const files = ['../src/App.tsx', '../src/components.tsx', ...readdirSync(dir).map((f) => `../src/screens/${f}`)];
  /**
   * Что именно запрещено: отдать браузеру адрес API так, чтобы он пошёл туда САМ, — ссылкой, ресурсом, новой вкладкой или
   * сменой адреса страницы. Во всех этих случаях заголовка `Authorization` не будет. Правило смотрит на текст экрана целиком,
   * а не построчно: атрибут JSX переносится на следующую строку так же легко, как остаётся на одной (находка 10 ревью шага 31).
   */
  const NAVIGATION = /(?:href|src|action)\s*=|window\.open\s*\(|location\s*\.\s*(?:href|assign|replace)\s*[=(]/g;
  const API_TARGET = /^[^;\n]{0,200}?(?:'\/api\/|"\/api\/|`\/api\/|worldPath\s*\()/;
  const linksToApi = (text: string) => [...text.matchAll(NAVIGATION)].some((hit) => API_TARGET.test(text.slice(hit.index + hit[0].length)));
  // У правила должны быть зубы: то, что оно ищет, оно обязано находить — иначе оно зеленеет на чём угодно [Р-94]
  for (const bad of [
    `<a href={\`${'$'}{worldPath(worldId, 'jobs', jobId)}/artifact\`} download>x</a>`,
    `window.open(worldPath(worldId, 'jobs', jobId) + '/artifact')`,
    `location.href = '/api/worlds/x/jobs';`,
    `<a\n  href={worldPath(worldId, 'jobs')}\n>x</a>`,
  ]) assert.equal(linksToApi(bad), true, `правило обязано ловить: ${bad.slice(0, 60)}`);
  for (const fine of [
    `<a href={href(world.id, 'products')}>{w.title}</a>`,
    `void downloadFile(\`${'$'}{worldPath(worldId, 'jobs', jobId)}/artifact\`, name, m.locale)`,
  ]) assert.equal(linksToApi(fine), false, `правило не должно ловить: ${fine.slice(0, 60)}`);

  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    if (linksToApi(text)) offenders.push(file.split('/').pop()!);
  }
  assert.deepEqual(offenders, [], 'ссылка на API в консоли: браузер пойдёт по ней без токена и получит 401, а не файл');
});

/**
 * Р-145 (шаг 32): выгрузка файла имеет ОДИН путь. Строки превращает в файл, режет его на части, считает контрольную сумму,
 * приводит имя к безопасному виду и кладёт в базу только исполнитель заданий (`packages/bulk-jobs/src/index.ts`).
 *
 * Правило нужно потому, что обратное уже случилось: шаг 31 починил сборку файла для доказательства Omnibus — и в том же шаге
 * новый обработчик выгрузки ленты собрал файл заново, синхронно и квадратично (находка 1 ревью шага 31). Когда два
 * обработчика решают одну задачу по-своему, второй решает её хуже. Тип это уже запрещает — хранилище выгрузки обработчику не
 * видно, — а правило ловит обход типа приведением и сборку файла где угодно ещё.
 */
test('Р-145: файл собирается ровно в одном месте — обработчик отдаёт строки, а не байты', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  /** Единственное место, которому это можно: исполнитель заданий. Всё остальное — нарушители */
  const THE_ONE_PATH = 'packages/bulk-jobs/src/index.ts';
  /**
   * Что запрещено: положить файл задания в базу, превратить строки в CSV и посчитать контрольную сумму файла. Вместе это и
   * есть «собрать выгрузку»; порознь любое из трёх означает, что рядом растёт второй путь.
   */
  // Шаг 99: книга XLSX — тоже файл; собирать её вправе только тот же единственный путь
  const BUILDS_A_FILE = /\.\s*saveBulkJobArtifact\s*\(|(?<!function\s)\bcsvOf\s*\(|(?<!function\s)\bxlsxOf\s*\(/;
  // У правила должны быть зубы [Р-94]: оно обязано находить ровно тот код, который шаг 32 из обработчиков и убрал
  for (const bad of [
    `await ctx.store.saveBulkJobArtifact(ctx.tenantId, ctx.jobId, { fileName, content: csv });`,
    `const csv = await buildCsvInChunks(rows, (chunk) => csvOf(PRICE_FEED_CSV_HEADER, chunk), progress, total);`,
    `const bytes = xlsxOf([{ name: 'Data', rows: template.rows }]);`,
  ]) assert.match(bad, BUILDS_A_FILE, `правило обязано ловить: ${bad.slice(0, 60)}`);
  /**
   * Чего правило ловить не должно: ОБЪЯВИТЬ выгрузку — не значит собрать файл. Хранилище обязано уметь класть файл, а
   * отрисовщик — существовать; запрещено ЗВАТЬ их мимо единственного пути.
   */
  for (const fine of [
    `return { ...await produce({ fileName, header: PRICE_FEED_CSV_HEADER, rows }) };`,
    `export function priceFeedRowsOf(world: StandWorld, m: Messages, query: FeedQuery): string[][] {`,
    `export function csvOf(header: readonly string[], rows: readonly (readonly string[])[]): string {`,
    `async saveBulkJobArtifact(tenantId: string, jobId: string, artifact: BulkJobArtifact): Promise<void> {`,
    `export function xlsxOf(sheets: readonly XlsxSheet[]): Buffer {`,
  ]) assert.doesNotMatch(fine, BUILDS_A_FILE, `правило не должно ловить: ${fine.slice(0, 60)}`);

  const root = new URL('../../../', import.meta.url);
  const sources: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(new URL(rel, root))) {
      if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
      const child = `${rel}${name}`;
      if (statSync(new URL(child, root)).isDirectory()) walk(`${child}/`);
      // Тесты собирают файл, чтобы проверить его содержимое, — это чтение проверяемого, а не второй путь выгрузки
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) sources.push(child);
    }
  };
  // Находка 8 ревью шага 32: правило обещало «весь код», а смотрело три каталога из шести
  for (const dir of ['packages/', 'apps/', 'services/', 'tests/', 'scripts/', 'deploy/']) walk(dir);
  assert.ok(sources.length > 100, `правило обязано смотреть на весь код, а не на пустой список: ${sources.length}`);

  const offenders = sources.filter((f) => f !== THE_ONE_PATH && BUILDS_A_FILE.test(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(offenders, [], 'второй путь сборки файла: он разойдётся с первым, и исправление одного не дойдёт до другого [Р-145]');
  // И сам единственный путь существует: правило, которому нечего охранять, зеленеет на пустом месте
  assert.match(readFileSync(new URL(THE_ONE_PATH, root), 'utf8'), BUILDS_A_FILE, 'единственный путь выгрузки на месте');
});

/**
 * Р-146 (шаг 32): правила, выросшие из находок ревью шагов 29–31. Находку закрывает не только исправление — иначе следующий
 * экран и следующий обработчик повторят её, и поймает это опять ревьюер, то есть случайно.
 */
test('Р-146: сервер консоли не превращает строку запроса в число сам (находка 14 ревью шага 29)', async () => {
  const { readFileSync } = await import('node:fs');
  /**
   * `Number('0x10')` — это 16, `Number('1e3')` — 1000, `Number(' 5 ')` — 5. Разбор числа из запроса живёт в одном месте
   * (`parseListQuery`, строгая `/^\d{1,9}$/`), а не в каждом обработчике.
   */
  const PARSES_A_NUMBER = /(?:Number|parseInt|parseFloat)\s*\(\s*(?:url\.)?searchParams/;
  for (const bad of [
    `const days = Number(url.searchParams.get('days') ?? 7);`,
    `const n = parseInt(searchParams.get('limit')!, 10);`,
  ]) assert.match(bad, PARSES_A_NUMBER, `правило обязано ловить: ${bad.slice(0, 50)}`);
  for (const fine of [
    `const days = REPORT_PERIODS_DAYS.find((d) => String(d) === raw);`,
    `const query = parseListQuery(url.searchParams);`,
  ]) assert.doesNotMatch(fine, PARSES_A_NUMBER, `правило не должно ловить: ${fine.slice(0, 50)}`);

  const server = readFileSync(new URL('../server/stand-server.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(server, PARSES_A_NUMBER, 'обработчик разбирает число из строки запроса сам: `0x10` и `1e3` пройдут');
});

/**
 * Находка 11 ревью шага 30: «прервано» решалось часами КОНСОЛИ — задание объявлялось брошенным по времени машины, которая
 * его показывает, а не по времени базы, которая держит аренду. Модели экранов вообще не должны знать, «который час».
 */
test('Р-146: модели экранов не читают часы машины (находка 11 ревью шага 30)', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const READS_THE_CLOCK = /Date\s*\.\s*now\s*\(\s*\)|new\s+Date\s*\(\s*\)/;
  for (const bad of ['const interrupted = Date.now() > leaseUntil;', 'const today = new Date();']) {
    assert.match(bad, READS_THE_CLOCK, `правило обязано ловить: ${bad}`);
  }
  for (const fine of ['const today = new Date(job.finishedAt);', 'if (job.leaseExpired) return "INTERRUPTED";']) {
    assert.doesNotMatch(fine, READS_THE_CLOCK, `правило не должно ловить: ${fine}`);
  }
  const dir = new URL('../../../packages/console-model/src/', import.meta.url);
  const offenders = readdirSync(dir).filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
    .filter((f) => READS_THE_CLOCK.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(offenders, [], 'модель экрана читает часы машины: состояние задания станет зависеть от часов браузера');
});

/**
 * Р-147 (шаг 32): итог задания не едет в СПИСКЕ заданий. У плана правки каталога в итоге лежат 10 000 правок — около
 * мегабайта; двадцать таких заданий в списке дают десятки мегабайт при пределе экрана 8 МБ, а экран истории опрашивает
 * список раз в секунду (находка 4 ревью шага 31).
 *
 * Проверяется поведением: списку дают задание с большим итогом и смотрят, что от итога в ответе не осталось ничего.
 */
test('Р-147: список заданий не несёт их итогов', async () => {
  const { bulkJobsView, bulkJobView, messagesFor } = await import('@repracer/console-model');
  const secret = 'ROWS-THAT-MUST-NOT-TRAVEL';
  const job = {
    jobId: '11111111-1111-1111-1111-111111111111', kind: 'BOUNDS_PLAN', status: 'SUCCEEDED',
    doneItems: 10_000, totalItems: 10_000, phase: 'PRODUCING', attempts: 1,
    createdAt: '2026-09-19T10:00:00.000Z', startedAt: '2026-09-19T10:00:01.000Z', finishedAt: '2026-09-19T10:00:09.000Z',
    createdByMembershipId: 'm', createdByUserId: 'u', createdWithMfa: false, leaseExpired: false, errorCode: null,
    /**
     * Канарейка лежит именно в `result.view` — в том, что экран ОДНОГО задания показывает (находка 2 ревью шага 32).
     * Положить её рядом с `view` значило бы проверять `screenResult`, который отбрасывает всё лишнее и без списка: тест
     * зеленел бы и после снятия защиты, то есть не существовал бы [Р-94].
     */
    params: {}, result: { view: { headline: 'x', edits: Array.from({ length: 10_000 }, () => secret) } },
  } as never;
  const m = messagesFor('de');
  const list = JSON.stringify(bulkJobsView([job], m, new Map()));
  assert.ok(!list.includes(secret), 'итог задания уехал в список: на каталоге это десятки мегабайт раз в секунду');
  assert.ok(list.includes('SUCCEEDED') && list.includes('10000'), `состояние и ход в списке остаются: ${list.slice(0, 160)}`);
  // И тот же итог доступен по ОДНОМУ заданию: список его не несёт, но и не прячет — он запрашивается отдельно [Р-147]
  assert.ok(JSON.stringify(bulkJobView(job, m)).includes(secret), 'экран одного задания свой итог показывает');
});

/**
 * Задача D шага 32: чужое задание отменяет тот, кто имеет право на САМУ ЭТУ ОПЕРАЦИЮ. До шага 32 право было одно на все виды
 * — «менять цены»: наблюдатель не мог отменить даже чужую выгрузку, которая ничего не меняет, а различие между «отменить
 * подтверждённый вторым фактором импорт» и «отменить чей-то отчёт» не выражалось вовсе.
 */
test('Р-143, задача D: право на отмену чужого задания — право на его вид операции', async () => {
  const { canCancelBulkJob, CANCEL_ACTION } = await import('@repracer/console-model');
  const KINDS = ['COST_IMPORT', 'BOUNDS_EDIT', 'BOUNDS_PLAN', 'STRATEGY_ASSIGN', 'STRATEGY_PREVIEW', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT', 'REPRICING_ENABLE', 'STOCK_IMPORT', 'STOCK_SYNC_ENABLE', 'IMPORT_TEMPLATE', 'IMPORT_CHECK', 'SCREEN_EXPORT', 'PRODUCT_IMPORT'] as const;
  // Вид задания без решения о праве существовать не может: перечисление полное [Р-146]
  assert.deepEqual(Object.keys(CANCEL_ACTION).sort(), [...KINDS].sort(), 'у каждого вида задания названо право на его отмену');

  // СВОЁ задание отменяет любой участник — в том числе тот, кому эта операция недоступна
  for (const kind of KINDS) assert.equal(canCancelBulkJob('INVENTORY_MANAGER', kind, true), true, `своё задание ${kind}`);

  /**
   * Чужое: меняющее цены задание участник без права на цены (менеджер остатков) не отменяет, а чужую выгрузку — отменяет. Второе и есть разница, появившаяся на
   * шаге 32: прежнее общее право «менять цены» запрещало бы и её.
   */
  assert.equal(canCancelBulkJob('INVENTORY_MANAGER', 'COST_IMPORT', false), false, 'чужой импорт себестоимости без права на цены не отменить');
  assert.equal(canCancelBulkJob('OPERATOR', 'BOUNDS_EDIT', false), false, 'чужую массовую правку границ оператору не отменить');
  assert.equal(canCancelBulkJob('INVENTORY_MANAGER', 'PRICE_EVIDENCE', false), true, 'чужая выгрузка ничего не меняет — её отменяет любой участник');
  assert.equal(canCancelBulkJob('PRICING_MANAGER', 'COST_IMPORT', false), true, 'у менеджера цен право на эту операцию есть');
  /**
   * Экран различий и предпросмотр — первая половина правки цен: применение ссылается на них и без них не проходит. Отменить
   * чужой экран различий значит сорвать чужую правку каталога, поэтому они НЕ идут по праву просмотра (находка 4 ревью
   * шага 32) — и потому список прав на отмену не совпадает со списком «ничего не меняющих» видов.
   */
  assert.equal(canCancelBulkJob('INVENTORY_MANAGER', 'BOUNDS_PLAN', false), false, 'чужой экран различий без права на цены не отменить: это начатая правка цен');
  assert.equal(canCancelBulkJob('INVENTORY_MANAGER', 'STRATEGY_PREVIEW', false), false, 'чужой предпросмотр стратегии — тоже начатая операция с ценами');
  // Шаг 34: включение движка — своё право; оператор включает, значит и чужое включение отменяет, а цены при этом не правит
  assert.equal(canCancelBulkJob('OPERATOR', 'REPRICING_ENABLE', false), true, 'оператор вправе включать — вправе и отменить чужое включение');
  assert.equal(canCancelBulkJob('INVENTORY_MANAGER', 'REPRICING_ENABLE', false), false, 'без права включения нельзя и отменять чужое включение тоже');
});

/**
 * OQ-207 (ревью шага 30, находка 12), шаг 31: ошибочно запущенная массовая операция останавливалась только ожиданием, а
 * очередь тенанта ничем не ограничивалась — один участник мог задержать всех остальных. Проверяется то, что видит продавец:
 * ждущее задание отменяется, идущее — нет, и очередь имеет названный предел.
 */
test('OQ-207: ждущее задание отменяется, идущее — нет, очередь тенанта ограничена', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const live = liveOf(id);
  const start = async () => {
    const created = await call(owner, 'POST', api(id, 'compliance', 'evidence'), { from: '2026-01-01', to: '2026-01-31' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    return (created.body as JobCreatedResponse).jobId;
  };
  const waiting = await start();
  const cancelled = await call(owner, 'POST', api(id, 'jobs', waiting, 'cancel'));
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.deepEqual([(cancelled.body as BulkJobView).status, (cancelled.body as BulkJobView).effect],
    ['CANCELLED', messagesFor('en').ui.jobs.effectNothing], 'отменённое задание ничего не изменило и об этом сказано');
  assert.equal((await call(owner, 'POST', api(id, 'jobs', waiting, 'cancel'))).status, 409, 'отменить дважды нельзя');

  // Завершённое задание не отменяется: применение целиком или никак, отменять на полпути нечего
  const done = await finishJob(id, await call(owner, 'POST', api(id, 'compliance', 'evidence'), { from: '2026-01-01', to: '2026-01-31' }));
  assert.equal(done.status, 'SUCCEEDED');
  assert.equal(done.cancellable, false, 'у завершённого задания кнопки отмены нет');
  assert.equal((await call(owner, 'POST', api(id, 'jobs', done.jobId, 'cancel'))).status, 409);

  /**
   * У КАЖДОГО участника свой предел очереди, и он меньше общего: иначе участник с правом только смотреть занимает очередь
   * тенанта выгрузками, и владелец получает отказ на импорт себестоимости (находка 14 ревью шага 31).
   */
  const queued: string[] = [];
  for (let i = 0; i < 5; i++) queued.push(await start());
  const overflow = await call(owner, 'POST', api(id, 'compliance', 'evidence'), { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(overflow.status, 409, `очередь участника ограничена: ${JSON.stringify(overflow.body)}`);
  // Другой участник в это же время ставит СВОЁ задание: очередь тенанта им не занята
  const viewer = await login('INVENTORY_MANAGER');
  assert.equal((await call(viewer, 'POST', api(id, 'compliance', 'evidence'), { from: '2026-01-01', to: '2026-01-31' })).status, 200,
    'предел одного участника не закрывает очередь остальным');
  // Место освобождается отменой — ровно то, ради чего она и нужна
  assert.equal((await call(owner, 'POST', api(id, 'jobs', queued[0]!, 'cancel'))).status, 200);
  assert.equal((await call(owner, 'POST', api(id, 'compliance', 'evidence'), { from: '2026-01-01', to: '2026-01-31' })).status, 200);
  /**
   * Чужое задание отменяет тот, у кого есть право на ЭТУ операцию (задача D шага 32). Выгрузка доказательства ничего не
   * меняет, её право — просмотр, и чужую выгрузку отменяет любой участник; на импорте себестоимости тот же зритель получил бы
   * отказ. Обе стороны перечислены в проверке «право на отмену — право на вид операции» выше по файлу.
   */
  const byViewer = await call(viewer, 'POST', api(id, 'jobs', queued[1]!, 'cancel'));
  assert.equal(byViewer.status, 200, `чужая выгрузка ничего не меняет: ${JSON.stringify(byViewer.body)}`);
  assert.equal((byViewer.body as BulkJobView).status, 'CANCELLED');
  await runPendingJobs(live);
});

/**
 * OQ-196 (шаг 33): за отказом «нужен второй фактор» стоят два разных правила, и продавцу важно, какое сработало.
 *
 * Массовая правка — «больше одного предложения одной транзакцией». Окно [Р-135] — «правок больше пяти за десять минут»,
 * и оно срабатывает на правке ОДНОГО предложения тоже. До шага 33 оба отказа приходили одним кодом, и продавец,
 * поправивший шестое предложение подряд, читал совет про операцию, которой не делал: делить ему было нечего.
 */
test('OQ-196: окно массовой правки объясняется продавцу своим текстом, а не текстом массовой правки', async () => {
  const { bulkJobView, messagesFor } = await import('@repracer/console-model');
  const failed = (errorCode: string) => bulkJobView({
    jobId: '22222222-2222-4222-8222-222222222222', kind: 'BOUNDS_EDIT', status: 'FAILED', errorCode,
    doneItems: 0, totalItems: 1, phase: 'APPLYING', attempts: 1, result: null, params: {},
    createdAt: '2026-09-20T10:00:00.000Z', startedAt: '2026-09-20T10:00:01.000Z', finishedAt: '2026-09-20T10:00:02.000Z',
    createdByMembershipId: 'm', createdByUserId: 'u', createdWithMfa: false, leaseExpired: false,
  } as never, messagesFor('en')).error;

  const window = failed('MFA_REQUIRED_WINDOW');
  const mass = failed('MFA_REQUIRED');
  assert.notEqual(window, mass, 'у окна свой текст: иначе продавцу советуют не то, что с ним случилось');
  // Текст окна называет ИМЕННО окно: сколько предложений и за какое время
  assert.match(window!, /ten minutes/, window!);
  assert.match(window!, /five offers/, window!);
  // Текст верен и для импорта себестоимости: окно считает не только границы, но и себестоимость
  assert.ok(!/bounds|Grenzen/.test(window!), `текст окна не сужает его до границ: ${window!}`);
  // И это не заглушка «неизвестный код»: такой текст назвал бы сам код
  assert.ok(!window!.includes('MFA_REQUIRED_WINDOW'), window!);
});

test('находка 17 ревью шага 44: отказ приглашения — только отказ базы; неподтверждённый адрес назван, сбой базы — не «истекло»', async () => {
  const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  const failWith = (code: string, message: string) => async () => { throw Object.assign(new Error(message), { code }); };
  const api = (accept: () => Promise<string>) => createStandApi([], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([]) }),
    acceptInvitation: accept,
  });
  const request = { method: 'POST', url: '/api/invitations/accept', body: { token: 'syn-invitation-token-0001' },
    authorization: `Bearer ${issuer.token('new-owner', { email: 'owner@example.test' })}`, cookie: 'repracer_locale=en' };
  const unverified = await api(failWith('42501', 'the provider has not verified the email of this sign-in (finding 11)'))(request);
  assert.equal(unverified.status, 409);
  assert.equal((unverified.body as { error: { code: string } }).error.code, 'INVITATION_EMAIL_UNVERIFIED');
  assert.equal((unverified.body as { error: { message: string } }).error.message, messagesFor('en').ui.app.invitation.unverified);
  const used = await api(failWith('42501', 'invitation is unknown, used or expired'))(request);
  assert.equal((used.body as { error: { code: string } }).error.code, 'INVITATION_REFUSED');
  // Сбой базы — не отказ: ответ 500 выше по стеку, а не совет попросить новое приглашение
  await assert.rejects(api(failWith('57P01', 'terminating connection due to administrator command'))(request), /terminating connection/);
  // Находка 10 ревью шага 45: поставщик не ответил на userinfo — 503 своим текстом, а не «адрес не подтверждён»
  const { UserinfoUnavailable } = await import('@repracer/identity');
  const noUserinfo = await createStandApi([], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([]),
      userinfo: async () => { throw new UserinfoUnavailable('userinfo: HTTP 503'); } }),
    acceptInvitation: async () => 'user-1',
  })({ ...request, authorization: `Bearer ${issuer.token('new-owner', { extra: { email: undefined } })}` });
  assert.equal(noUserinfo.status, 503);
  assert.equal((noUserinfo.body as { error: { message: string } }).error.message, messagesFor('en').ui.app.invitation.providerUnavailable);
  const accepted = await api(async () => 'user-1')(request);
  assert.deepEqual(accepted.body, { accepted: true, message: messagesFor('en').ui.app.invitation.accepted });
});

/** Шаг 76 (предполётный прогон демо): токен имитатора входа живёт 15 минут, если подготовка демо не задала день показа; мусор — отказ подъёма */
test('step 76: the stand token lifetime is 15 minutes by default, a show day when set, and nonsense is refused', () => {
  assert.equal(standTokenSecondsOf(undefined), 900);
  assert.equal(standTokenSecondsOf(''), 900);
  assert.equal(standTokenSecondsOf('43200'), 43_200);
  for (const bad of ['0', '59', '43201', '1.5', 'day', '-60']) assert.throws(() => standTokenSecondsOf(bad), /REPRACER_STAND_TOKEN_SECONDS must be an integer 60\.\.43200/);
});

/** Шаг 76 (ревью, находка 3): экран входа мира выбирает сервер — объявленный миром (демо в тени — тень), иначе товары */
test('step 76: a world opens on the screen it declares — shadow for a demo in shadow, products otherwise', async () => {
  const owner = await login('OWNER');
  const before = await get<WorldSummary[]>(owner, '/api/worlds');
  assert.ok(before.length > 1 && before.every((w) => w.landing === 'products'), 'without a declaration every world opens on products');
  const first = worlds[0]!;
  first.landing = 'shadow';
  try {
    const after = await get<WorldSummary[]>(owner, '/api/worlds');
    assert.deepEqual(after.filter((w) => w.landing === 'shadow').map((w) => w.id), [first.id]);
  } finally {
    delete first.landing;
  }
});

/**
 * Шаг 96 (аудит, II): «All N entries as a file» уважает выбранный период и поиск экрана — задание несёт окно и найденные предложения
 * готовыми (посчитанными в момент нажатия), и в файле ровно столько записей, сколько показывал экран. Неверный период — 400
 */
test('step 96: the feed export takes the period and the search of the screen; the feed filters by both', async () => {
  const owner = await login('OWNER');
  const id = 'kaufland/pipeline/happy-path';
  const feed = async (q: string) => (await get<PriceFeedView>(owner, `${api(id, 'feed')}?${q}`)).page.total;
  const [day, all, nothing, found, past] = [await feed('period=24h'), await feed(''), await feed('period=7d&q=zzz-no-such'), await feed('period=7d&q=4101'), await feed('from=2026-10-01&to=2026-10-02')];
  assert.ok(day >= 1 && day <= all, JSON.stringify({ day, all }));
  assert.deepEqual([nothing, past], [0, 0], 'a search with no match and a range before the first write give empty journals');
  assert.ok(found >= 1, `search «4101» finds the offer — ${found}`);
  for (const [query, expected] of [[{ period: '24h' }, day], [{ period: '7d', q: 'zzz-no-such' }, 0], [{ period: '7d', q: '4101' }, found], [{ from: '2026-10-01', to: '2026-10-02' }, 0]] as const) {
    // Шаг 104 [Р-229]: выгрузка ленты — общей кнопкой «Export» (прежняя «All N entries as a file» заменена)
    const created = await call(owner, 'POST', api(id, 'exports'), { screen: 'price-changes', format: 'csv', query });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const job = await get<{ total: number | null }>(owner, api(id, 'jobs', (created.body as { jobId: string }).jobId));
    assert.equal(job.total, expected, `export of ${JSON.stringify(query)}: ${job.total} rows, the screen showed ${expected}`);
  }
  assert.equal((await call(owner, 'POST', api(id, 'exports'), { screen: 'price-changes', format: 'csv', query: { period: '5d' } })).status, 400);
});

/**
 * Шаг 102 (D1) [Р-227] через консоль: режим распродажи не включается без подтверждения убытка, записки и второго фактора — отказывает
 * сервер своей причиной (на PostgreSQL — и база, clearance-step102.pg.test.ts); владелец включает, страница пола и Offers показывают
 * пилюлю, выключение — одним действием и без второго фактора. Экран пола отрисовывает раздел режима на четырёх языках
 */
test('step 102 (D1) [Р-227]: the console refuses clearance without the acknowledgement, a note or a second factor; turning it off is one click', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const products = await get<ProductListView>(owner, api(id, 'products'));
  const ws = products.rows[0]!.unit.writeScopeId;
  const enable = (auth: Auth, body: Record<string, unknown>) => call(auth, 'POST', api(id, 'bounds', ws, 'clearance'), body);
  const passwordOnly = { authorization: `Bearer ${issuer.token(account('OWNER').subject, { email: account('OWNER').email, amr: ['pwd'] })}`, cookie: 'repracer_locale=en' };
  const base = { floorMinor: 100, acknowledged: true, note: 'Clearing summer stock', endsAt: null };
  const refused = [await enable(owner, { ...base, acknowledged: false }), await enable(owner, { ...base, note: '   ' }), await enable(passwordOnly, base)]
    .map((r) => `${r.status} ${(r.body as { error?: { code: string } }).error?.code}`);
  assert.equal(JSON.stringify(refused), JSON.stringify(['400 ACK_REQUIRED', '400 NOTE_REQUIRED', '403 MFA_REQUIRED']));
  assert.equal((await get<BoundsView>(owner, api(id, 'bounds', ws))).clearance.pill, null, 'nothing was enabled');
  const on = await enable(owner, base);
  assert.equal(on.status, 200, JSON.stringify(on.body));
  const view = await get<BoundsView>(owner, api(id, 'bounds', ws));
  assert.equal(JSON.stringify([view.clearance.pill, view.clearance.active?.note, view.effectiveFloor.minor]), JSON.stringify(['Clearance', 'Clearing summer stock', 100]));
  assert.equal((await get<ProductListView>(owner, api(id, 'products'))).rows.find((r) => r.unit.writeScopeId === ws)?.clearance, 'Clearance');
  for (const locale of ['en', 'de', 'es', 'fr'] as const) {
    const markup = await html('/src/screens/Bounds.tsx', 'BoundsScreenView', { view: await get<BoundsView>(await login('OWNER', locale), api(id, 'bounds', ws)) }, locale);
    assert.ok(markup.includes(messagesFor(locale).ui.bounds.clearance.disable), `${locale}: the floor page offers to turn clearance off`);
  }
  const off = await call(passwordOnly, 'POST', api(id, 'bounds', ws, 'clearance', 'disable'), {});
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((await get<BoundsView>(owner, api(id, 'bounds', ws))).clearance.pill, null, 'turned off without a second factor');
  assert.equal((await call(owner, 'POST', api(id, 'bounds', ws, 'clearance', 'disable'), {})).status, 409, 'nothing to turn off');
});

/**
 * Шаг 140 (решение владельца по #27, вариант (а)) [Р-227] через консоль: без посчитанной безубыточности распродажа не включается — сервер
 * отвечает причиной и текстом «Loss cannot be calculated — add unit cost and fees first», а страница пола не предлагает включение и ведёт к
 * импорту себестоимости. Предложение стенда без себестоимости (у второго в том же мире сценарий её объявляет).
 * На PostgreSQL отказывает база (clearance-step102.pg.test.ts, «step 140»)
 */
test('step 140 [Р-227]: the console refuses clearance while break-even is not computed and links to the unit cost import', async () => {
  const owner = await login('OWNER');
  const base = { floorMinor: 100, acknowledged: true, note: 'Clearing summer stock', endsAt: null };
  {
    const id = 'kaufland/pipeline/enable-margin-without-cost';
    const ws = 'ws-price-de-4702';
    const view = await get<BoundsView>(owner, api(id, 'bounds', ws));
    assert.equal(view.clearance.breakEvenMinor, null, `${id}: break-even is not computed`);
    const r = await call(owner, 'POST', api(id, 'bounds', ws, 'clearance'), base);
    const error = (r.body as { error?: { code: string; message: string } }).error;
    assert.equal(JSON.stringify([r.status, error?.code, error?.message]), JSON.stringify([400, 'BREAK_EVEN_UNKNOWN', messagesFor('en').ui.bounds.clearance.causes.BREAK_EVEN_UNKNOWN]),
      `${id}: clearance is refused with its cause`);
    assert.equal((await get<BoundsView>(owner, api(id, 'bounds', ws))).clearance.pill, null, `${id}: nothing was enabled`);
    for (const locale of ['en', 'de', 'es', 'fr'] as const) {
      const t = messagesFor(locale).ui.bounds.clearance;
      const markup = await html('/src/screens/Bounds.tsx', 'BoundsScreenView', { view: await get<BoundsView>(await login('OWNER', locale), api(id, 'bounds', ws)) }, locale);
      assert.ok(markup.includes(t.causes.BREAK_EVEN_UNKNOWN), `${locale}: the floor page says why clearance cannot be enabled`);
      assert.ok(markup.includes(`href="#/w/${encodeURIComponent(id)}/cost-import"`) && markup.includes(t.addCosts), `${locale}: the floor page links to the unit cost import`);
    }
  }
});

/** Шаг 174: предложение без границ, себестоимости и цены — мир модели без стенда (как у теста шага 152) */
function bareWorld(): never {
  const missing = { status: 'UNRESOLVABLE', cause: 'MISSING' };
  const scope = {
    writeScopeId: 'ws', productId: 'p', channelAccountId: 'acc-1', marketplace: 'ATVPDKIKX0DER', externalUnitId: 'SKU-1', channelProductRef: 'REF-1',
    condition: 'new', gtin: null, currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', title: 'Bamboo board', sku: 'SKU-1',
    pricingMode: 'OFF', status: 'ACTIVE', currentPriceMinor: null, minMarginBp: null, cost: null, declaredCost: null,
    clearance: null, strategy: null, priceStop: null, channelHalt: null, channelDistrust: null, pricingSwitch: null,
    bounds: { currency: 'USD', basis: 'NET', min: missing, max: missing }, feeEstimates: [], fees: [],
  };
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: '2026-11-25T12:00:00.000Z', viewer: { role: 'OWNER', membershipId: 'mb' }, people: {},
    accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'] }],
    state: { scopes: [scope], writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], halts: [], stops: [], distrusts: [],
      members: [{ membershipId: 'mb', role: 'OWNER' }], offerChannelPricing: [], pricingHealth: [], listingStatus: [] },
  } as never;
}

/**
 * Шаг 174 (QA-A Testing 2.0, BUG-03, BUG-04). Тест шага 140 утверждал только то, что есть (причина и ссылка), и не утверждал, чего нет: форма
 * распродажи без безубыточности осталась целиком, с галочкой «I understand: every sale below no value loses money» — подтверждением суммы,
 * которой нет. Теперь у предложения без безубыточности в разделе распродажи — только причина и путь к себестоимости: ни поля, ни галочки,
 * ни «no value». Незаданный действующий пол — «Not set», как пустые значения везде после шага 148. Четыре языка
 */
test('step 174 (BUG-03, BUG-04): without break-even the clearance section is the cause and the link only — no checkbox, no «no value»; a missing floor is «Not set»', async () => {
  const id = 'kaufland/pipeline/enable-margin-without-cost';
  const ws = 'ws-price-de-4702';
  const clearanceOf = (markup: string) => {
    const from = markup.indexOf('class="card clearance"');
    assert.ok(from >= 0, 'the clearance section is on the floor page');
    return markup.slice(from, markup.indexOf('</section>', from));
  };
  for (const locale of ['en', 'de', 'es', 'fr'] as const) {
    const m = messagesFor(locale);
    const view = await get<BoundsView>(await login('OWNER', locale), api(id, 'bounds', ws));
    assert.equal(view.clearance.breakEvenMinor, null, `${locale}: break-even is not computed`);
    const section = clearanceOf(await html('/src/screens/Bounds.tsx', 'BoundsScreenView', { view }, locale));
    assert.ok(section.includes(m.ui.bounds.clearance.causes.BREAK_EVEN_UNKNOWN), `${locale}: the cause is there`);
    assert.deepEqual([section.includes('type="checkbox"'), section.includes('<input'), section.includes(m.ui.common.noValue)], [false, false, false],
      `${locale}: no confirmation, no field and no «${m.ui.common.noValue}» without break-even`);

    // Действующего пола нет (ни минимальной цены, ни себестоимости): «Not set», без «no value» на всей странице пола
    const empty = boundsView(bareWorld(), 'ws', m, {})!;
    assert.equal(empty.effectiveFloor.amount, m.ui.products.notSet, `${locale}: a missing effective floor is «Not set»`);
    const page = await html('/src/screens/Bounds.tsx', 'BoundsScreenView', { view: empty }, locale);
    assert.ok(!page.replace(/<[^>]+>/g, ' ').includes(m.ui.common.noValue), `${locale}: no «${m.ui.common.noValue}» on the floor page of an offer without a floor`);
  }
});

/**
 * Шаг 175.1 (снимки шага 174): причина «Loss cannot be calculated» стояла плашкой статуса — зелёным тоном успеха (`p.notice[role=status]`),
 * хотя это то, чего сделать нельзя. Теперь — заметкой внимания (`role="note"`, янтарный тон), как другие «нельзя, пока нет данных»
 */
test('step 175.1: without break-even the clearance cause is an attention note, not a green status', async () => {
  const m = messagesFor('en');
  const view = await get<BoundsView>(await login('OWNER', 'en'), api('kaufland/pipeline/enable-margin-without-cost', 'bounds', 'ws-price-de-4702'));
  const markup = await html('/src/screens/Bounds.tsx', 'BoundsScreenView', { view }, 'en');
  const cause = new RegExp(`<p class="([a-z ]+)" role="([a-z]+)">${m.ui.bounds.clearance.causes.BREAK_EVEN_UNKNOWN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(markup);
  // Шаг R7: янтарь даёт класс `warn` («нужно твоё действие» — добавить себестоимость), а не роль заметки: роль `note` есть и у справки
  assert.deepEqual([cause?.[1], cause?.[2]], ['notice warn', 'note'], `the cause is an amber note, not a status (green): ${cause?.[0] ?? 'not found'}`);
});

/**
 * Шаг 175 (QA-A Testing 2.0, этап 4): окно отказа включения говорило «Repricing not enabled» в заголовке и ещё раз в начале КАЖДОЙ причины.
 * Теперь фраза — один раз, заголовком; причины начинаются с сути («Your minimum price is not set.»). Четыре языка
 */
/**
 * Шаг 177 (#39, уточнение Р-140 2026-11-25): выбор переживает страницы и фильтры — только видимым. Сколько выбрано и сколько из этого вне
 * текущего вида, считает сервер теми же выборками, что экран Offers; «все подходящие» раскрывает сервер, снятые вручную — вычитаются;
 * «Review selection» — ровно выбранное; правка принимает выбор, а предпросмотр перечисляет ВСЕ затрагиваемые предложения страницами
 */
test('step 177 (#39, Р-140 amended): the selection survives filters — counted by the server, «all matching» expanded by it, the preview lists every offer', async () => {
  // Мир двух витрин: kaufland.de и amazon.com, по предложению на витрину
  const id = 'kaufland/pipeline/fx-usd-floor-eur-cost';
  const owner = await login('OWNER', 'en');
  type Selection = { selected: number; outsideView: number; shownSelected: string[]; review: { items: Array<{ writeScopeId: string }>; page: { total: number } } | null };
  const all = await get<BoundsIndexView>(owner, api(id, 'bounds'));
  const one = all.filters.storefronts.find((x) => x.label === 'kaufland.de')!;
  const two = all.filters.storefronts.find((x) => x.label === 'amazon.com')!;
  const inOne = await get<BoundsIndexView>(owner, `${api(id, 'bounds')}?storefront=${encodeURIComponent(one.value)}`);
  const inTwo = await get<BoundsIndexView>(owner, `${api(id, 'bounds')}?storefront=${encodeURIComponent(two.value)}`);
  assert.deepEqual([inOne.items.length, inTwo.items.length, inTwo.matched, inTwo.catalogTotal], [1, 1, 1, all.page.total], 'the filter is the storefront, and the whole catalog is named next to it');
  const x = inOne.items[0]!.writeScopeId;
  const y = inTwo.items[0]!.writeScopeId;
  assert.notEqual(x, y);
  const selection = async (body: unknown) => (await call(owner, 'POST', api(id, 'bounds', 'selection'), body)).body as Selection;
  // Отмечено на kaufland.de, смотрим amazon.com: выбор не пропал и виден числом — «1 selected · 1 outside current view»
  const moved = await selection({ selection: { ids: [x], matches: [], except: [] }, view: { storefront: two.value }, shown: [y] });
  assert.deepEqual([moved.selected, moved.outsideView, moved.shownSelected], [1, 1, []], 'a picked offer stays selected outside the current view');
  // «Все подходящие» amazon.com плюс отмеченное раньше; «Review selection» — ровно они
  const chosen = { ids: [x], matches: [{ storefront: two.value }], except: [] };
  const reviewed = await selection({ selection: chosen, view: {}, shown: [x, y], review: { offset: 0, limit: 50 } });
  assert.deepEqual([reviewed.selected, reviewed.outsideView], [2, 0], 'all matching plus the picked one; without a filter nothing is outside the view');
  assert.deepEqual(reviewed.review!.items.map((i) => i.writeScopeId).sort(), [x, y].sort(), 'Review selection shows exactly the selected offers');
  const inTwoView = await selection({ selection: chosen, view: { storefront: two.value }, shown: [y] });
  assert.deepEqual([inTwoView.outsideView, inTwoView.shownSelected], [1, [y]], 'only the offer picked on the other storefront is outside the view');
  // Снятое вручную из «всех подходящих» — не выбрано
  const unticked = await selection({ selection: { ...chosen, except: [y] }, view: { storefront: two.value }, shown: [y] });
  assert.deepEqual([unticked.selected, unticked.shownSelected], [1, []], 'an offer unticked from «all matching» is not selected');

  // Правка принимает выбор; предпросмотр — все затрагиваемые, страницами, включая предложение вне фильтра
  const plan = await finishJob(id, await call(owner, 'POST', api(id, 'bounds', 'plan'), { request: { selection: chosen, min: { kind: 'PERCENT', bp: -100 } } }), 'en');
  assert.equal(plan.status, 'SUCCEEDED', plan.error ?? '');
  assert.equal((plan.result as { view: BoundsDiffView }).view.summary.scopes, 2, 'the edit covers exactly the selection');
  const page = (offset: number) => get<{ rows: Array<{ unit: { writeScopeId: string } }>; page: { total: number; hasNext: boolean } }>(owner, `${api(id, 'bounds', 'plan', plan.jobId)}?offset=${offset}&limit=1`);
  const first = await page(0);
  assert.deepEqual([first.rows.length, first.page.total, first.page.hasNext], [1, 2, true], 'the preview pages through every offer of the edit');
  assert.deepEqual([first.rows[0]!.unit.writeScopeId, (await page(1)).rows[0]!.unit.writeScopeId].sort(), [x, y].sort(), 'every offer of the edit is listed');
  assert.equal((await call(owner, 'GET', `${api(id, 'bounds', 'plan', 'no-such-job')}?offset=0&limit=1`)).status, 404);

  // Неверный выбор — 400 словами: больше MAX_PICKED отмеченных
  const tooMany = await call(owner, 'POST', api(id, 'bounds', 'plan'), { request: { selection: { ids: Array.from({ length: 1001 }, (_, i) => `ws-${i}`), matches: [], except: [] }, min: { kind: 'PERCENT', bp: -100 } } });
  assert.deepEqual([tooMany.status, (tooMany.body as { error: { code: string } }).error.code], [400, 'BAD_SELECTION']);
});

/**
 * Шаг 178 (#39, уточнение Р-140): назначение стратегии на той же модели выбора, что правка границ. Список назначения фильтруется по всему
 * каталогу; предпросмотр принимает выбор и перечисляет ВСЕ его предложения страницами, включая выбранное вне фильтра; сохранение того же
 * выбора сверяется с этим предпросмотром
 */
test('step 178 (#39, Р-140 amended): the strategy assignment takes the selection — filtered list, a preview of every offer, the same selection saved', async () => {
  const id = 'kaufland/pipeline/fx-usd-floor-eur-cost';
  const owner = await login('OWNER', 'en');
  type Listed = StrategyListView & { filters: { storefronts: Array<{ value: string; label: string }> }; matched: number | null; catalogTotal: number };
  const all = await get<Listed>(owner, api(id, 'strategies'));
  const kfl = all.filters.storefronts.find((x) => x.label === 'kaufland.de')!;
  const amz = all.filters.storefronts.find((x) => x.label === 'amazon.com')!;
  const filtered = await get<Listed>(owner, `${api(id, 'strategies')}?storefront=${encodeURIComponent(amz.value)}`);
  assert.deepEqual([filtered.scopes.length, filtered.matched, filtered.catalogTotal], [1, 1, all.scopes.length], 'the assignment list filters the whole catalog');
  const inKfl = (await get<Listed>(owner, `${api(id, 'strategies')}?storefront=${encodeURIComponent(kfl.value)}`)).scopes[0]!.unit.writeScopeId;
  const inAmz = filtered.scopes[0]!.unit.writeScopeId;
  const selection = { ids: [inKfl], matches: [{ storefront: amz.value }], except: [] };
  const draft = { name: 'Synthetic fixed 178', params: { type: 'FIXED', priceMinor: 2050 }, deadbandMinor: 0 };
  const preview = await previewOf(owner, id, { draft, selection });
  assert.equal(preview.view.shown.of, 2, 'the preview covers the picked offer and every matching one');
  const page = (offset: number) => get<{ rows: Array<{ unit: { writeScopeId: string } }>; page: { total: number } }>(owner, `${api(id, 'strategies', 'preview', preview.jobId)}?offset=${offset}&limit=1`);
  const [p0, p1] = [await page(0), await page(1)];
  assert.deepEqual([p0.page.total, [p0.rows[0]!.unit.writeScopeId, p1.rows[0]!.unit.writeScopeId].sort()], [2, [inKfl, inAmz].sort()], 'every offer of the preview is listed page by page');
  // Сохранение того же выбора сверяется с предпросмотром: создаётся задание, а не «предпросмотр устарел»
  const saved = await call(owner, 'POST', api(id, 'strategies'), { draft, selection, strategyId: null, previewJobId: preview.jobId, previewToken: preview.view.previewToken, confirmed: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  // Другой выбор при том же предпросмотре — отказ: сохраняется только посчитанное
  const other = await call(owner, 'POST', api(id, 'strategies'), { draft, selection: { ids: [inKfl], matches: [], except: [] }, strategyId: null, previewJobId: preview.jobId, previewToken: preview.view.previewToken, confirmed: true });
  assert.deepEqual([other.status, (other.body as { error: { code: string } }).error.code], [409, 'PREVIEW_CHANGED']);
});

test('step 175: the enable refusal says «Repricing not enabled» once — in the title, not again in every reason', async () => {
  for (const locale of ['en', 'de', 'es', 'fr'] as const) {
    const m = messagesFor(locale);
    const problems = ['MIN_PRICE_MISSING', 'MAX_PRICE_MISSING', 'STRATEGY_MISSING'].map((code) => describe({ code, params: {} } as never, m));
    const prefix = m.ui.app.dialog.refusedTitle('');
    assert.ok(problems.every((r) => r.text.startsWith(prefix)), `${locale}: the reasons start with the title phrase — «${prefix}»`);
    const markup = await html('/src/screens/Products.tsx', 'EnableResultView', { unit: 'Desk lamp · amazon.com', result: { enabled: false, problems, warnings: [] },
      busy: false, error: null, onAcknowledge: () => {}, onClose: () => {} }, locale);
    const text = markup.replace(/<[^>]+>/g, ' ');
    assert.equal(text.split(prefix.trim()).length - 1, 1, `${locale}: «${prefix.trim()}» once — ${text}`);
  }
});

/**
 * Шаг 103 [Р-228]: стратегия по умолчанию для новых предложений аккаунта — маршрутом экрана Channels. Задаёт тот, кто назначает стратегии
 * (владелец, менеджер); недоступная на канале стратегия — отказ с причиной словами [Р-39]; неверный запрос — 400, чужой аккаунт — 404
 */
test('step 103 [Р-228]: the console sets the default strategy of a channel account; a channel-unavailable strategy is refused with the reason', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const w = liveOf(id);
  const accountId = w.accounts[0]!.channelAccountId;
  const owner = await login('OWNER');
  const path = api(id, 'connections', 'default-strategy');
  const strategy = (await get<StrategyListView>(owner, api(id, 'strategies'))).strategies.find((x) => x.assignable)!;
  const set = await call(owner, 'POST', path, { channelAccountId: accountId, strategyId: strategy.strategyId });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.match((set.body as { message: string }).message, /^Saved\. New offers on this channel account will get: .+\.$/);
  assert.equal((await w.store.defaultStrategies(w.tenantId)).find((d) => d.channelAccountId === accountId)?.strategyId, strategy.strategyId);
  const manager = await login('MANAGER');
  const cleared = await call(manager, 'POST', path, { channelAccountId: accountId, strategyId: null });
  assert.equal(JSON.stringify([cleared.status, (cleared.body as { message?: string }).message]),
    JSON.stringify([200, 'Saved. New offers on this channel account will get: None — assign manually.']), 'a manager clears it — «None»');
  const refused = [
    await call(owner, 'POST', path, { channelAccountId: accountId, strategyId: 7 }),
    await call(owner, 'POST', path, { channelAccountId: 'acc-unknown', strategyId: null }),
  ].map((r) => `${r.status} ${(r.body as { error?: { code: string } }).error?.code}`);
  assert.equal(JSON.stringify(refused), JSON.stringify(['400 BAD_REQUEST', '404 ACCOUNT_NOT_FOUND']));
  // Самая дешёвая по всему рынку на Amazon недоступна: канал отдаёт верхние предложения, а не весь рынок — база и модель отказывают одинаково, причина словами
  const amazonId = 'amazon/pipeline/console-channel-trust';
  const amazonOwner = await login('OWNER');
  const saved = await liveOf(amazonId).store.saveStrategy(liveOf(amazonId).tenantId, { strategyId: null, name: 'Beat the whole market', deadbandMinor: 0, assignTo: [],
    params: { type: 'BEAT_LOWEST', undercutMinor: 1, scope: 'MARKET', compareLanded: false, atBound: 'CAP' } as never },
    { membershipId: account('OWNER').membershipAlias, userId: account('OWNER').userAlias, mfa: false });
  assert.equal(saved.status, 'SAVED', JSON.stringify(saved));
  const win = await call(amazonOwner, 'POST', api(amazonId, 'connections', 'default-strategy'),
    { channelAccountId: liveOf(amazonId).accounts[0]!.channelAccountId, strategyId: (saved as { strategy: { strategyId: string } }).strategy.strategyId });
  assert.equal(win.status, 409, JSON.stringify(win.body));
  assert.match((win.body as { error: { message: string } }).error.message, /^This strategy cannot be the default on this channel: it needs .*a complete offer list/);
});


/** Шаг 104: книга XLSX — ZIP; запись по имени, разжатая */
function zipEntry(zip: Buffer, name: string): string | null {
  let at = 0;
  while (at + 30 <= zip.length && zip.readUInt32LE(at) === 0x04034b50) {
    const method = zip.readUInt16LE(at + 8);
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const extra = zip.readUInt16LE(at + 28);
    const entry = zip.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    const data = zip.subarray(at + 30 + nameLength + extra, at + 30 + nameLength + extra + size);
    if (entry === name) return (method === 8 ? inflateRawSync(data) : data).toString('utf8');
    at += 30 + nameLength + extra + size;
  }
  return null;
}

/** Шаг 104: выгрузка экрана через консоль — задание, его исполнение и файл */
async function exportFile(auth: Auth, id: string, screen: string, query: Record<string, string>, format: 'csv' | 'xlsx' = 'csv') {
  const created = await call(auth, 'POST', api(id, 'exports'), { screen, format, query });
  assert.equal(created.status, 200, `${screen}: ${JSON.stringify(created.body)}`);
  const jobId = (created.body as JobCreatedResponse).jobId;
  const job = await runJob(liveOf(id), jobId, 'en');
  assert.equal(job.status, 'SUCCEEDED', `${screen}: ${job.error ?? job.headline}`);
  const artifact = await liveOf(id).store.bulkJobArtifact(liveOf(id).tenantId, jobId);
  assert.ok(artifact, `${screen}: the file is there`);
  return artifact;
}
const csvTable = (content: string) => parseCsv(content).rows;
const column = (rows: readonly (readonly string[])[], name: string) => {
  const i = rows[0]!.indexOf(name);
  assert.ok(i >= 0, `column ${name} in ${rows[0]!.join(',')}`);
  return rows.slice(1).map((r) => r[i] ?? '');
};

/**
 * Шаг 104 [Р-229] (E1): что видишь, то и выгружаешь — файл совпадает с экраном строка в строку при тех же фильтрах и периоде, на всех
 * восьми выгрузках: обе части Price changes, обе вкладки Protections (с фильтром причины), Offers, Inventory, журнал импортов и журнал аудита.
 * Экран собирается всеми страницами по HTTP, файл — заданием; сверяются ключи строк в порядке экрана
 */
test('step 104 (E1) [Р-229]: an export is the screen row for row with the same filters and period — every screen', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const pages = async <T,>(url: (offset: number) => string, take: (body: unknown) => { items: T[]; total: number }) => {
    const out: T[] = [];
    for (let offset = 0, total = 1; offset < total; offset += 200) {
      const page = take(await get<unknown>(owner, url(offset)));
      total = page.total;
      out.push(...page.items);
    }
    return out;
  };
  // Price changes — отправленные цены и все решения, период 30 дней
  const feed = await pages<{ decisionId: string | null }>((o) => `${api(id, 'feed')}?period=30d&offset=${o}&limit=200`, (b) => ({ items: (b as PriceFeedView).items, total: (b as PriceFeedView).page.total }));
  assert.ok(feed.length > 0, 'the journal of sent prices has rows');
  assert.deepEqual(column(csvTable((await exportFile(owner, id, 'price-changes', { period: '30d' })).content), 'decision_id'), feed.map((i) => i.decisionId ?? ''), 'price changes, prices sent');
  const decisions = await pages<DecisionListItem>((o) => `${api(id, 'decisions')}?period=30d&offset=${o}&limit=200`, (b) => ({ items: (b as DecisionListView).items, total: (b as DecisionListView).page.total }));
  assert.ok(decisions.length > feed.length, 'all decisions are more than the prices sent');
  assert.deepEqual(column(csvTable((await exportFile(owner, id, 'decisions', { period: '30d' })).content), 'decision_id'), decisions.map((d) => d.decisionId), 'price changes, all decisions');
  // Offers и Inventory — весь каталог, все страницы, в порядке экрана: и на мире Amazon с несколькими предложениями — у мира Kaufland
  // предложение одно, и порядок на нём не проверить (ручная мутация «строки в другом порядке» прошла бы)
  let offers: Array<{ unit: { writeScopeId: string; externalUnitId: string } }> = [];
  for (const w of [id, 'amazon/pipeline/console-channel-trust']) {
    offers = await pages<{ unit: { writeScopeId: string; externalUnitId: string } }>((o) => `${api(w, 'products')}?offset=${o}&limit=200`, (b) => ({ items: (b as ProductListView).rows, total: (b as ProductListView).page.total }));
    assert.deepEqual(column(csvTable((await exportFile(owner, w, 'offers', {})).content), 'write_scope_id'), offers.map((r) => r.unit.writeScopeId), `${w}: offers`);
    const stock = await pages<{ productId: string }>((o) => `${api(w, 'stock')}?offset=${o}&limit=200`, (b) => ({ items: (b as StockView).rows, total: (b as StockView).page.total }));
    assert.ok(stock.length > 0, `${w}: inventory has products`);
    assert.deepEqual(column(csvTable((await exportFile(owner, w, 'inventory', {})).content), 'product_id'), stock.map((r) => r.productId), `${w}: inventory`);
  }
  assert.ok(offers.length >= 2, `the order of the rows is checked on several offers — ${offers.length}`);
  offers = await pages<{ unit: { writeScopeId: string; externalUnitId: string } }>((o) => `${api(id, 'products')}?offset=${o}&limit=200`, (b) => ({ items: (b as ProductListView).rows, total: (b as ProductListView).page.total }));
  // Журнал импортов — свой запуск примерки, журнал за 30 дней
  const sku = offers[0]?.unit.externalUnitId ?? '';
  const check = await call(owner, 'POST', api(id, 'imports', 'check'), { kind: 'COSTS', fileName: 'costs.csv', content: Buffer.from(`sku;unit cost;currency\n${sku};10,50;EUR\n`, 'utf8').toString('base64') });
  assert.equal(check.status, 200, JSON.stringify(check.body));
  await runJob(liveOf(id), (check.body as JobCreatedResponse).jobId, 'en');
  const runs = await pages<{ runId: string }>((o) => `${api(id, 'imports')}?kind=COSTS&period=30d&offset=${o}&limit=200`, (b) => ({ items: (b as { items: Array<{ runId: string }> }).items, total: (b as { page: { total: number } }).page.total }));
  assert.ok(runs.length > 0, 'the import journal has the check');
  assert.deepEqual(column(csvTable((await exportFile(owner, id, 'imports', { kind: 'COSTS', period: '30d' })).content), 'import_run_id'), runs.map((r) => r.runId), 'import history');
  // Журнал аудита — остановка и её снятие человеком; журнал за 30 дней
  assert.equal((await call(owner, 'POST', api(id, 'stop'), { target: { kind: 'TENANT' }, note: 'Step 104 export check stop', confirmed: true })).status, 200);
  const stopId = (await get<StopView>(owner, api(id, 'stop'))).stops.active[0]!.stopId;
  assert.equal((await call(owner, 'POST', api(id, 'stops', stopId, 'resume'), { note: 'Step 104 export check resumes', confirmed: true })).status, 200);
  const audit = await pages<{ action: string }>((o) => `${api(id, 'stop')}?period=30d&offset=${o}&limit=200`, (b) => ({ items: (b as StopView).audit, total: (b as StopView).auditPage!.total }));
  assert.ok(audit.length >= 2, `the audit log has the stop and its release — ${audit.length}`);
  assert.deepEqual(column(csvTable((await exportFile(owner, id, 'audit-log', { period: '30d' })).content), 'action_text'), audit.map((a) => a.action), 'audit log');
  // Шаг 191 (A4): у каждой строки файла журнала свой event_id; остановку и её снятие связывает correlation_id — идентификатор остановки
  const auditFile = csvTable((await exportFile(owner, id, 'audit-log', { period: '30d' })).content);
  const eventIds = column(auditFile, 'event_id');
  assert.equal(new Set(eventIds).size, eventIds.length, 'step 191: event ids are unique in the audit log file');
  const pairRows = column(auditFile, 'correlation_id').map((c, i) => [c, column(auditFile, 'action')[i]]).filter(([c]) => c === stopId);
  assert.deepEqual(pairRows.map(([, action]) => action).sort(), ['pricing.stop_created', 'pricing.stop_released'], 'the stop and its resume share the correlation id');
  // Protections — обе вкладки; у «Prevented by rules» — удержания пола, отказы за границей и прочие правила, с фильтром причины и без
  for (const world of ['kaufland/pipeline/above-max-price', 'kaufland/pipeline/kill-switch-tenant-stop']) {
    const rejected = await get<RejectedView>(owner, `${api(world, 'rejected')}?period=30d`);
    const report = await get<DangerousReportView>(owner, `${api(world, 'dangerous')}?period=30d`);
    const rules = rejected.items.filter((i) => i.kind !== 'STOP');
    const people = rejected.items.filter((i) => i.kind === 'STOP');
    const ids = (xs: ReadonlyArray<{ decisionId: string | null }>) => xs.map((x) => x.decisionId ?? '');
    assert.deepEqual(column(csvTable((await exportFile(owner, world, 'prevented-by-rules', { period: '30d' })).content), 'decision_id'),
      [...ids(report.floorHolds.items), ...ids(report.items), ...ids(rules)], `${world}: prevented by rules`);
    assert.deepEqual(column(csvTable((await exportFile(owner, world, 'stopped-by-people', { period: '30d' })).content), 'decision_id'), ids(people), `${world}: stopped by people`);
    const reason = rules[0]?.reason.code;
    if (reason) {
      assert.deepEqual(column(csvTable((await exportFile(owner, world, 'prevented-by-rules', { period: '30d', reason })).content), 'decision_id'),
        [...ids(report.floorHolds.items), ...ids(report.items), ...ids(rules.filter((i) => i.reason.code === reason))], `${world}: prevented by rules, filtered by ${reason}`);
    }
  }
  const above = await get<RejectedView>(owner, `${api('kaufland/pipeline/above-max-price', 'rejected')}?period=30d`);
  const stopped = await get<RejectedView>(owner, `${api('kaufland/pipeline/kill-switch-tenant-stop', 'rejected')}?period=30d`);
  assert.ok(above.items.some((i) => i.kind !== 'STOP') && stopped.items.some((i) => i.kind === 'STOP'), 'both tabs had rows to compare');
});

/**
 * Шаг 104 [Р-229] (E2): больше 50 000 строк — честный отказ «narrow the period» до создания задания, а не обрезанный файл; ровно 50 000 —
 * выгружается. Если строк стало больше за время работы — отказывает исполнитель своей причиной (TOO_MANY_ROWS)
 */
test('step 104 (E2) [Р-229]: 50 001 rows — refused with «narrow the period» before any job; 50 000 — exported; grown since — the job refuses', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const live = liveOf(id);
  const owner = await login('OWNER');
  const store = live.store as unknown as { feedPage: (...a: unknown[]) => Promise<{ total: number }>; auditPage: (...a: unknown[]) => Promise<{ items: unknown[]; total: number }> };
  const feedPage = store.feedPage.bind(store);
  let total = EXPORT_MAX_ROWS + 1;
  store.feedPage = async (...a: unknown[]) => ({ ...await feedPage(...a), total });
  try {
    const refused = await call(owner, 'POST', api(id, 'exports'), { screen: 'price-changes', format: 'csv', query: { period: '30d' } });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    const error = (refused.body as { error: { code: string; message: string } }).error;
    assert.equal(error.code, 'TOO_MANY_ROWS');
    assert.match(error.message, /50001 rows .* limit of 50000\. Narrow the period\.$/);
    total = EXPORT_MAX_ROWS;
    const allowed = await call(owner, 'POST', api(id, 'exports'), { screen: 'price-changes', format: 'csv', query: { period: '30d' } });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal((await call(owner, 'POST', api(id, 'jobs', (allowed.body as JobCreatedResponse).jobId, 'cancel'), {})).status, 200, 'the pending job is cancelled');
  } finally {
    store.feedPage = feedPage;
  }
  // Данные выросли после нажатия: задание считает строки тем же запросом и отказывает, а не обрезает файл
  const created = await call(owner, 'POST', api(id, 'exports'), { screen: 'audit-log', format: 'csv', query: { period: '30d' } });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const auditPage = store.auditPage.bind(store);
  store.auditPage = async (...a: unknown[]) => ({ ...await auditPage(...a), total: EXPORT_MAX_ROWS + 1 });
  try {
    const job = await runJob(live, (created.body as JobCreatedResponse).jobId, 'en');
    assert.equal(job.status, 'FAILED', job.headline);
    assert.match(String(job.error ?? ''), /more than 50,000 rows — narrow the period/, 'the job names the reason');
  } finally {
    store.auditPage = auditPage;
  }
});

/**
 * Шаг 104 [Р-229] (E4): заголовки колонок файла — английские при любом языке интерфейса; XLSX — с листом «About this export» (что, за
 * какой период, кто и сколько строк), имя файла — «<workspace>-<screen>-<period>», время — ISO с поясом, суммы — числом (в XLSX —
 * числовыми ячейками) и колонкой валюты
 */
test('step 104 (E4) [Р-229]: column headers are English on a Spanish and a French screen; XLSX carries «About this export»; times ISO, amounts numbers', async () => {
  const id = 'kaufland/pipeline/happy-path';
  for (const locale of ['es', 'fr'] as const) {
    const owner = await login('OWNER', locale);
    const csv = csvTable((await exportFile(owner, id, 'decisions', { period: '30d' })).content);
    assert.deepEqual(csv[0], [...EXPORT_HEADERS.decisions], `${locale}: CSV headers in English`);
    const xlsx = await exportFile(owner, id, 'decisions', { period: '30d' }, 'xlsx');
    const book = Buffer.from(xlsx.content, 'base64');
    // Шаг 200 (#06): в XLSX — читаемые английские подписи («Decision ID»), в CSV — технические, как были
    assert.deepEqual(parseXlsx(book).rows[0], EXPORT_HEADERS.decisions.map(readableHeader), `${locale}: XLSX headings readable, in English`);
    assert.match(zipEntry(book, 'xl/workbook.xml') ?? '', /<sheet name="Data"[^>]*\/><sheet name="About this export"/);
    const about = zipEntry(book, 'xl/worksheets/sheet2.xml') ?? '';
    for (const line of ['Workspace: ', 'Screen: Price changes — all decisions', 'Period: ', 'Filters: none', 'Exported by: ', `Rows: ${csv.length - 1}`, 'Column headers are always in English']) {
      assert.ok(about.includes(line), `${locale}: «About this export» says ${line}`);
    }
    assert.match(xlsx.fileName, /^TMPrice_[A-Za-z0-9-]+_AllDecisions_Last30Days_\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.xlsx$/, `${locale}: TMPrice_<workspace>_<report>_<period>.xlsx — ${xlsx.fileName}`);
    const row = csv[1]!;
    assert.match(row[0]!, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/, `${locale}: time is ISO with the zone — ${row[0]}`);
    assert.match(row[csv[0]!.indexOf('price')]!, /^-?\d+\.\d{2}$/, `${locale}: the amount is a number with a point`);
    assert.equal(row[csv[0]!.indexOf('currency')], 'EUR');
    // В XLSX колонка цены — числовые ячейки (формулы считают), а не строки
    const priceColumn = String.fromCharCode(65 + EXPORT_HEADERS.decisions.indexOf('price'));
    assert.match(zipEntry(book, 'xl/worksheets/sheet1.xml') ?? '', new RegExp(`<c r="${priceColumn}2"><v>-?\\d+\\.\\d{2}</v></c>`), `${locale}: the price cell is a number`);
  }
});

/**
 * Шаг 200 (наблюдение Мердана #06): имя файла называет отчёт, выбранный период и фильтры — «TMPrice_<пространство>_<отчёт>_<период>[_<фильтры>]»;
 * так же — шаблон импорта и отчёт об ошибках примерки. Через HTTP, как браузер: задание, исполнитель, файл
 */
test('step 200 (#06): file names — TMPrice, the workspace, the report, the period as chosen, the filters; the import template and the error report too', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER', 'en');
  const worlds = await get<WorldSummary[]>(owner, '/api/worlds');
  const ws = fileNamePart(worlds.find((w) => w.id === id)!.title);
  assert.ok(ws.length > 0, `the workspace has a name part: ${ws}`);
  const name = async (screen: string, query: Record<string, string>, format: 'csv' | 'xlsx' = 'csv') => (await exportFile(owner, id, screen, query, format)).fileName;
  const d = '\\d{4}-\\d{2}-\\d{2}';
  const cases: Array<[string, Record<string, string>, string]> = [
    ['audit-log', { period: 'today' }, `AuditLog_Today_${d}`],
    ['audit-log', { period: '24h' }, `AuditLog_Last24Hours_${d}_\\d{6}Z`],
    ['decisions', { period: '7d', outcome: 'REJECTED' }, `AllDecisions_Last7Days_${d}_to_${d}_Outcome-Rejected`],
    ['price-changes', { from: '2026-10-01', to: '2026-10-01' }, 'PriceChanges_2026-10-01'],
    ['offers', { attention: 'NO_UNIT_COST', q: 'a' }, `Offers_AsOf_${d}_\\d{6}Z_NeedsAttention-NoUnitCost_Search-a`],
  ];
  for (const [screen, query, rest] of cases) {
    const got = await name(screen, query);
    assert.match(got, new RegExp(`^TMPrice_${ws}_${rest}\\.csv$`), `${screen} ${JSON.stringify(query)}: ${got}`);
  }
  // Шаблон импорта и отчёт об ошибках примерки — тем же правилом; расширение — по содержимому
  const template = await finishJob(id, await call(owner, 'POST', api(id, 'imports', 'template'), { kind: 'COSTS', format: 'xlsx' }), 'en');
  const tpl = await liveOf(id).store.bulkJobArtifact(liveOf(id).tenantId, template.jobId);
  assert.equal(tpl?.fileName, `TMPrice_${ws}_UnitCostsTemplate.xlsx`);
  const bad = Buffer.from('sku;unit cost;currency\nNO-SUCH-SKU;7,00;EUR\n', 'utf8').toString('base64');
  const checked = await finishJob(id, await call(owner, 'POST', api(id, 'imports', 'check'), { kind: 'COSTS', fileName: 'kosten.2026.csv', content: bad }), 'en');
  const report = await liveOf(id).store.bulkJobArtifact(liveOf(id).tenantId, checked.jobId);
  assert.equal(report?.fileName, `TMPrice_${ws}_UnitCostsImportErrors_kosten-2026.csv`);
});

/**
 * Шаг 105 [Р-230]: сводка Buy Box на Offers. Колонки (держатель, цена Buy Box, разрыв со знаком, доля за 7 дней) — данные последнего
 * снимка и отрезков держателя; источник правды — страница Competition того же предложения (E1, E2). Строка колонок сверяется с ней
 * по смыслу и по тексту: держатель — тем же видом и продавцом, цена — той же суммой, что строка держателя на странице (или «цена Buy Box»
 * при неизвестном держателе), разрыв — со знаком там, где страница его называет, доля — тем же значением за те же 7 дней.
 *
 * Миры стенда бедны снимками (у Kaufland — два участника, у мира Amazon снимков нет), поэтому тесты шага берут СВОИ копии миров и подают
 * им снимки настоящим путём решения (`processSnapshot`): Kaufland — 12 предложений, Buy Box у другого продавца, наша строка ниже десятой;
 * Amazon — 12 предложений у каждой из трёх единиц, держатель не назван (A-29), исполнение AFN/MFN. Копии — чтобы побочные решения не
 * видели остальные тесты файла
 */
type BuyboxCellsT = {
  holder: { kind: string; text: string }; seller: string | null; currency: string;
  price: string | null; priceMinor: number | null; priceLanded: boolean | null;
  gap: string | null; gapMinor: number | null; share: string | null; shareBp: number | null; observedAt: string | null; title: string;
};
type OfferRowT = { unit: { writeScopeId: string; externalUnitId: string; channel: string; label: string }; buybox?: BuyboxCellsT | null };
type OffersViewT = { rows: OfferRowT[]; page: { total: number }; matched: number | null; filters: { storefronts: Array<{ value: string; label: string }> } };
const RICH = ['kaufland/pipeline/happy-path', 'amazon/pipeline/console-channel-trust'];
let rich: { worlds: LiveWorld[]; handle: ReturnType<typeof createStandApi> } | null = null;

async function richStand() {
  if (rich) return rich;
  const ws = await buildStandWorlds({ filter: (sc) => RICH.includes(sc.id) });
  const handle105 = createStandApi(ws, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(ws) }),
    simulator: { token: (a) => issuer.token(a.subject, { email: a.email, extra: { name: a.displayName } }), expiresInSeconds: 900 },
  });
  const viewer = { membershipId: 'probe', role: 'OWNER', userId: 'probe' } as never;
  let event = 0;
  for (const live of ws) {
    const scopes = (await live.view(viewer)).state.scopes;
    const account = live.accounts[0]!;
    for (const [n, sc] of scopes.entries()) {
      // Третьему предложению Amazon снимка нет: прочерки рядом со значениями — порядок «без значения — в конце» есть с чем проверить
      if (account.channel === 'AMAZON' && n === 2) continue;
      const current = sc.currentPriceMinor ?? 2000;
      const money = (amountMinor: number) => ({ amountMinor, currency: sc.currency, basis: 'GROSS' });
      const amazon = account.channel === 'AMAZON';
      // Двенадцать предложений вокруг нашей цены: одиннадцать чужих дешевле (наша строка — ниже десятой), у каждого второго — без доставки
      const others = Array.from({ length: 11 }, (_, i) => {
        const price = current - 60 + i * 5;
        const shipping = i % 2 === 0 ? 0 : null;
        return { rank: i + 1, sellerRef: `Rich Seller ${String.fromCharCode(65 + i)}`, isSelf: false, price: money(price),
          ...(shipping !== null ? { shipping: money(shipping), totalPrice: money(price + shipping) } : {}),
          ...(amazon ? { fulfillment: i % 3 === 0 ? 'AFN' : 'MFN' } : { holdsBuyBox: i === 0 }) };
      });
      const self = { rank: 12, sellerRef: 'Synthetic Seller', isSelf: true, price: money(current), shipping: money(0), totalPrice: money(current),
        ...(amazon ? { fulfillment: 'MFN' } : { holdsBuyBox: false }) };
      const leader = others[0]!;
      const snapshot = {
        marketplace: sc.marketplace, channelProductRef: sc.channelProductRef, condition: sc.condition,
        source: amazon ? 'AMAZON_ANY_OFFER_CHANGED' : 'KAUFLAND_BUY_BOX_CHANGED', sourceEventId: `rich-105-${++event}`, observedAt: live.clock.iso(),
        completeness: { kind: 'TOP_N', n: 20 },
        // Amazon называет цену Buy Box, но не держателя; у первой единицы доставка Buy Box названа, у прочих — нет
        buybox: amazon ? { price: leader.price, isSelf: null, ...(n === 0 ? { shipping: money(0) } : {}) } : { price: leader.price, isSelf: false, sellerRef: leader.sellerRef, ...(leader.shipping ? { shipping: leader.shipping } : {}) },
        offers: [...others, self],
      };
      await live.pipeline.processSnapshot(live.callContext(account.channelAccountId), snapshot as never);
    }
  }
  rich = { worlds: ws, handle: handle105 };
  return rich;
}
async function richOwner(): Promise<Auth> {
  const r = await (await richStand()).handle({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
}
async function rget<T>(auth: Auth, url: string): Promise<T> {
  const r = await rich!.handle({ method: 'GET', url, body: undefined, ...auth });
  assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body as T;
}
const richLive = (id: string) => rich!.worlds.find((w) => w.id === id)!;
async function richExport(auth: Auth, id: string, screen: string, query: Record<string, string>) {
  const created = await rich!.handle({ method: 'POST', url: api(id, 'exports'), body: { screen, format: 'csv', query }, ...auth });
  assert.equal(created.status, 200, `${screen}: ${JSON.stringify(created.body)}`);
  const jobId = (created.body as JobCreatedResponse).jobId;
  const job = await runJob(richLive(id), jobId, 'en');
  assert.equal(job.status, 'SUCCEEDED', `${screen}: ${job.error ?? job.headline}`);
  return csvTable((await richLive(id).store.bulkJobArtifact(richLive(id).tenantId, jobId))!.content);
}
async function allOffers(auth: Auth, id: string, q: string): Promise<OfferRowT[]> {
  const out: OfferRowT[] = [];
  for (let offset = 0, total = 1; offset < total; offset += 200) {
    const page = await rget<OffersViewT>(auth, `${api(id, 'products')}?offset=${offset}&limit=200${q}`);
    total = page.page.total;
    out.push(...page.rows);
  }
  return out;
}

/** E1/E2: колонки строки Offers = страница Competition того же предложения за те же 7 дней */
function assertColumnsAreTheCompetitionPage(row: OfferRowT, view: CompetitionView, where: string): void {
  const m = messagesFor('en');
  const c = m.ui.competition;
  const bb = row.buybox;
  assert.ok(bb, `${where}: the row carries the Buy Box columns when they are on`);
  const kind = view.state === 'NO_COMPETITOR_DATA' ? 'NO_DATA' : view.state === 'NO_SNAPSHOT' ? 'NO_SNAPSHOT' : view.holder!.kind;
  assert.equal(bb.holder.kind, kind, `${where}: holder kind`);
  if (kind === 'OTHER') assert.ok(bb.seller !== null && view.holder!.text === c.holderOther(bb.seller), `${where}: the seller — ${bb.seller} / ${view.holder!.text}`);
  // Цена Buy Box: при названном держателе — сумма строки держателя на странице, при неизвестном — строка «цена Buy Box»
  const holderRow = view.rows.find((r) => r.buyBox === true);
  if (kind === 'SELF' || kind === 'OTHER') {
    assert.ok(holderRow, `${where}: the page marks the holder's row`);
    assert.equal(bb.price, holderRow!.landed, `${where}: Buy Box price = the holder's row`);
    assert.equal(bb.priceLanded, holderRow!.landedKnown, `${where}: landed or price only`);
  } else if (kind === 'UNKNOWN') {
    assert.ok(bb.price !== null && view.buyBoxPrice !== null && view.buyBoxPrice.includes(bb.price), `${where}: Buy Box price — ${bb.price} / ${view.buyBoxPrice}`);
    // D: доставку Buy Box канал не назвал — цена без доставки с пометкой, а не «с доставкой» и доставкой 0
    assert.equal(view.buyBoxPrice, bb.priceLanded ? c.buyBoxPrice(bb.price) : c.buyBoxPriceNoShipping(bb.price), `${where}: shipping named or not`);
  } else {
    assert.equal(JSON.stringify([bb.price, bb.gap]), JSON.stringify([null, null]), `${where}: no snapshot or no competitor data — dashes, not zeros`);
  }
  // Разрыв со знаком — только где страница называет разрыв (держатель — другой продавец, обе цены с доставкой известны)
  if (view.gap === null) assert.equal(bb.gap, null, `${where}: no gap on the page — none in the column`);
  else {
    assert.ok(bb.gapMinor !== null, `${where}: the page names a gap — the column has it`);
    assert.equal(view.gap, bb.gapMinor! > 0 ? c.gapAbove(m.money(bb.gapMinor!, bb.currency)) : c.gapNone, `${where}: the signed gap agrees with the page`);
    assert.match(bb.gap!, bb.gapMinor! > 0 ? /^\+/ : bb.gapMinor! < 0 ? /^−/ : /^[^+−]/, `${where}: the gap carries its sign — ${bb.gap}`);
  }
  // Доля за 7 дней — то же значение, что на странице за 7 дней; где доля не считается — прочерк
  assert.equal(bb.share, view.share.available ? view.share.value : null, `${where}: share 7d`);
}

test('step 105 (E1, E2) [Р-230]: the Buy Box columns of Offers are the Competition page of the same offer — holder, price, signed gap, share 7d', async () => {
  const owner = await richOwner();
  const kinds = new Set<string>();
  let gaps = 0;
  for (const id of RICH) {
    const rows = await allOffers(owner, id, '&bb=1');
    assert.ok(rows.length > 0, `${id}: offers`);
    for (const row of rows) {
      const view = await rget<CompetitionView>(owner, `${api(id, 'competition', row.unit.writeScopeId)}?period=7d`);
      assertColumnsAreTheCompetitionPage(row, view, `${id} ${row.unit.label}`);
      kinds.add(row.buybox!.holder.kind);
      if (row.buybox!.gap !== null) gaps += 1;
    }
    // Колонки по умолчанию выключены: без bb=1 строк колонок нет и считать их незачем
    assert.ok((await allOffers(owner, id, '')).every((r) => r.buybox === undefined || r.buybox === null), `${id}: columns are off by default`);
  }
  assert.ok(kinds.has('UNKNOWN') && kinds.has('OTHER') && gaps > 0, `a named holder with a gap and an unknown holder were compared — ${[...kinds].join(', ')}, gaps ${gaps}`);
});

test('step 105 (E4) [Р-230]: «unknown» is not «another seller» — the holder filter splits the catalog without overlap; the sort keeps unknown apart', async () => {
  const owner = await richOwner();
  for (const id of RICH) {
    const all = await allOffers(owner, id, '&bb=1');
    const byFilter = new Map<string, string[]>();
    for (const holder of ['SELF', 'OTHER', 'NONE', 'UNKNOWN', 'NO_DATA']) {
      const rows = await allOffers(owner, id, `&bb=1&holder=${holder}`);
      const expected = holder === 'NO_DATA' ? ['NO_DATA', 'NO_SNAPSHOT'] : [holder];
      assert.ok(rows.every((r) => expected.includes(r.buybox!.holder.kind)), `${id} ${holder}: ${rows.map((r) => r.buybox!.holder.kind).join(',')}`);
      byFilter.set(holder, rows.map((r) => r.unit.writeScopeId));
    }
    const union = [...byFilter.values()].flat();
    assert.equal(union.length, all.length, `${id}: every offer in exactly one holder group`);
    assert.deepEqual(new Set(union), new Set(all.map((r) => r.unit.writeScopeId)), `${id}: the groups cover the catalog`);
    // Amazon называет цену Buy Box, но не держателя (A-29): его предложения — «unknown», а не «другой продавец»
    for (const r of all.filter((x) => x.unit.channel === 'AMAZON' && x.buybox!.holder.kind !== 'NO_SNAPSHOT')) {
      assert.equal(r.buybox!.holder.kind, 'UNKNOWN', `${id} ${r.unit.label}: Amazon holder`);
      assert.ok(!byFilter.get('OTHER')!.includes(r.unit.writeScopeId), `${id} ${r.unit.label}: unknown is not «another seller»`);
      assert.equal(r.buybox!.gap, null, `${id} ${r.unit.label}: no gap to an unknown holder`);
    }
  }
  const amazon = await allOffers(owner, 'amazon/pipeline/console-channel-trust', '&bb=1&holder=UNKNOWN');
  assert.equal(amazon.length, 2, 'the two Amazon offers with a snapshot have an unknown holder');
  assert.equal((await allOffers(owner, 'amazon/pipeline/console-channel-trust', '&bb=1&holder=NO_DATA')).length, 1, 'the offer without a snapshot is «no competitor data», not «unknown»');
});

test('step 105 (A) [Р-230]: Offers sorts the whole catalog by the Buy Box columns — no value last in both directions; ties keep the catalog order', async () => {
  const owner = await richOwner();
  const rank: Record<string, number> = { SELF: 0, OTHER: 1, NONE: 2, UNKNOWN: 3 };
  const keyOf = (r: OfferRowT, key: string): number | null => {
    const b = r.buybox!;
    return key === 'holder' ? rank[b.holder.kind] ?? null : key === 'price' ? b.priceMinor : key === 'gap' ? b.gapMinor : b.shareBp;
  };
  let distinct = 0;
  let mixed = 0;
  for (const id of RICH) {
    const catalog = await allOffers(owner, id, '&bb=1');
    const position = new Map(catalog.map((r, i) => [r.unit.writeScopeId, i]));
    for (const key of ['holder', 'price', 'gap', 'share']) {
      for (const dir of ['asc', 'desc']) {
        const sorted = await allOffers(owner, id, `&bb=1&sort=${key}&dir=${dir}`);
        const expected = [...catalog].sort((a, b) => {
          const [x, y] = [keyOf(a, key), keyOf(b, key)];
          if (x === null || y === null) return x === y ? position.get(a.unit.writeScopeId)! - position.get(b.unit.writeScopeId)! : x === null ? 1 : -1;
          return (dir === 'asc' ? x - y : y - x) || position.get(a.unit.writeScopeId)! - position.get(b.unit.writeScopeId)!;
        });
        assert.deepEqual(sorted.map((r) => r.unit.writeScopeId), expected.map((r) => r.unit.writeScopeId), `${id}: sort ${key} ${dir}`);
      }
    }
    if (new Set(catalog.map((r) => r.buybox!.priceMinor)).size > 1) distinct += 1;
    if (catalog.some((r) => r.buybox!.priceMinor === null) && catalog.some((r) => r.buybox!.priceMinor !== null)) mixed += 1;
  }
  assert.ok(distinct > 0, 'a world with different Buy Box prices was sorted — the order is not a tautology');
  assert.ok(mixed > 0, 'a world with prices next to dashes was sorted — «no value last» is checked');
  // Витрина и поиск: amazon.de — все три, поиск по номеру единицы — одна
  const amazonRows = await allOffers(owner, 'amazon/pipeline/console-channel-trust', '&bb=1');
  const view = await rget<OffersViewT>(owner, `${api('amazon/pipeline/console-channel-trust', 'products')}?offset=0&limit=1`);
  assert.equal(view.filters.storefronts.length, 1, JSON.stringify(view.filters.storefronts));
  assert.equal((await allOffers(owner, 'amazon/pipeline/console-channel-trust', `&storefront=${encodeURIComponent(view.filters.storefronts[0]!.value)}`)).length, 3, 'the storefront filter keeps the three offers');
  const one = await allOffers(owner, 'amazon/pipeline/console-channel-trust', `&q=${amazonRows[1]!.unit.externalUnitId}`);
  assert.deepEqual(one.map((r) => r.unit.writeScopeId), [amazonRows[1]!.unit.writeScopeId], 'search finds one offer');
  const filtered = await rget<OffersViewT>(owner, `${api('amazon/pipeline/console-channel-trust', 'products')}?offset=0&limit=50&q=${amazonRows[1]!.unit.externalUnitId}`);
  assert.equal(JSON.stringify([filtered.matched, filtered.page.total]), JSON.stringify([1, 1]), 'the page says how many offers match the filter');
});

test('step 105 (B) [Р-230]: the Offers export carries the Buy Box columns when they are on — the same values as the screen; off — the file of step 104', async () => {
  const owner = await richOwner();
  for (const id of RICH) {
    const rows = await allOffers(owner, id, '&bb=1&sort=price&dir=desc');
    const on = await richExport(owner, id, 'offers', { bb: '1', sort: 'price', dir: 'desc' });
    assert.deepEqual(column(on, 'write_scope_id'), rows.map((r) => r.unit.writeScopeId), `${id}: the screen order`);
    assert.deepEqual(column(on, 'buy_box_holder'), rows.map((r) => r.buybox!.holder.kind), `${id}: holder`);
    assert.deepEqual(column(on, 'buy_box_seller'), rows.map((r) => r.buybox!.seller ?? ''), `${id}: seller`);
    assert.deepEqual(column(on, 'buy_box_price'), rows.map((r) => r.buybox!.priceMinor === null ? '' : (r.buybox!.priceMinor / 100).toFixed(2)), `${id}: price — a number, empty where none`);
    assert.deepEqual(column(on, 'buy_box_price_landed'), rows.map((r) => r.buybox!.priceLanded === null ? '' : r.buybox!.priceLanded ? 'yes' : 'no'), `${id}: with shipping or not`);
    assert.deepEqual(column(on, 'buy_box_gap'), rows.map((r) => r.buybox!.gapMinor === null ? '' : (r.buybox!.gapMinor / 100).toFixed(2)), `${id}: signed gap`);
    assert.deepEqual(column(on, 'buy_box_share_7d'), rows.map((r) => r.buybox!.shareBp === null ? '' : (r.buybox!.shareBp / 100).toFixed(2)), `${id}: share 7d, percent`);
    const off = await richExport(owner, id, 'offers', {});
    assert.deepEqual(off[0], [...EXPORT_HEADERS.offers], `${id}: columns off — the headers of step 104`);
  }
});

/**
 * E3: выгрузка конкурентов — строка в строку снимок: по каждому показанному (отфильтрованному) предложению в порядке экрана — первые 10
 * предложений снимка по цене с доставкой и наша строка, если она ниже десятой; продавец, цена с доставкой (пусто, если доставка не
 * названа), исполнение, держит ли Buy Box (пусто, если канал не говорит), наша строка помечена. Ожидание собрано из снимка хранилища
 * своим правилом, независимо от кода выгрузки
 */
test('step 105 (E3) [Р-230]: «Export competitors» is the last snapshot row for row — top 10 by landed price and our row, for every shown offer', async () => {
  const owner = await richOwner();
  let compared = 0;
  let ownBelowTenth = 0;
  for (const id of RICH) {
    const live = richLive(id);
    const shown = await allOffers(owner, id, '&sort=price&dir=asc&bb=1');
    const expected: string[][] = [];
    for (const row of shown) {
      const got = await live.store.competitionSnapshot(live.tenantId, row.unit.writeScopeId);
      const view = await rget<CompetitionView>(owner, `${api(id, 'competition', row.unit.writeScopeId)}?period=7d`);
      if (!got || view.state !== 'OK') continue;
      const landed = (o: (typeof got.snapshot.offers)[number]) => o.totalPrice?.amountMinor ?? (o.shipping ? o.price.amountMinor + o.shipping.amountMinor : null);
      const ordered = [...got.snapshot.offers].sort((a, b) => (landed(a) ?? a.price.amountMinor) - (landed(b) ?? b.price.amountMinor) || (a.sellerRef ?? '').localeCompare(b.sellerRef ?? ''));
      const named = view.holder?.kind !== 'UNKNOWN';
      ordered.forEach((o, i) => {
        if (i >= 10 && !o.isSelf) return;
        if (i >= 10) ownBelowTenth += 1;
        const n = (v: number | null | undefined) => (v === null || v === undefined ? '' : (v / 100).toFixed(2));
        // Исполнение — словами снимка канала: исполняет канал (FBA) или продавец (FBM); канал не назвал — пусто
        const f = (o.fulfillment ?? '').toLowerCase();
        const fulfilment = ['afn', 'fulfilled_by_kaufland', 'channel'].includes(f) ? 'FBA' : ['mfn', 'fulfilled_by_merchant', 'merchant'].includes(f) ? 'FBM' : '';
        expected.push([row.unit.writeScopeId, String(i + 1), o.isSelf ? 'You' : o.sellerRef ?? '', o.isSelf ? 'yes' : 'no',
          o.holdsBuyBox === true ? 'yes' : named ? 'no' : '', n(landed(o)), n(o.price.amountMinor), n(o.shipping?.amountMinor), o.price.currency, fulfilment]);
      });
    }
    const file = await richExport(owner, id, 'offer-competitors', { sort: 'price', dir: 'asc' });
    const pick = ['write_scope_id', 'rank', 'seller', 'is_you', 'holds_buy_box', 'landed_price', 'price', 'shipping', 'currency', 'fulfilment'].map((h) => {
      const i = file[0]!.indexOf(h);
      assert.ok(i >= 0, `${id}: column ${h} in ${file[0]!.join(',')}`);
      return i;
    });
    assert.deepEqual(file.slice(1).map((r) => pick.map((i) => r[i] ?? '')), expected, `${id}: the export is the snapshots row for row`);
    compared += expected.length;
  }
  assert.ok(compared >= 30 && ownBelowTenth > 0, `rows were compared — ${compared}, our row below the tenth — ${ownBelowTenth}`);
});

/**
 * Шаг 105 [Р-230] (C): потолок 50 000 строк у обеих выгрузок Offers — и у конкурентов (первые 10 и наша строка на предложение). У Offers
 * периода нет: отказ говорит «сузьте фильтр». Число строк на PostgreSQL считает база страницей каталога; здесь страница подменена так,
 * чтобы назвать 50 001 строку, — отказ сервера до задания и отказ задания, если строк стало больше после нажатия
 */
test('step 105 (C) [Р-230]: more than 50 000 rows in either Offers export — refused with «narrow the filter», before the job and by the job', async () => {
  const owner = await richOwner();
  const id = 'amazon/pipeline/console-channel-trust';
  const live = richLive(id);
  const store = live.store as unknown as Record<string, unknown>;
  const fake = async () => ({ scopeIds: [], offset: 0, total: 3, matched: EXPORT_MAX_ROWS + 1, competitorRows: EXPORT_MAX_ROWS + 1, enabled: 0, stopped: 0, off: 0, applying: 0, pricingHealthIssues: false });
  store.consoleCatalogPage = fake;
  try {
    for (const screen of ['offers', 'offer-competitors']) {
      const refused = await rich!.handle({ method: 'POST', url: api(id, 'exports'), body: { screen, format: 'csv', query: {} }, ...owner });
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.match((refused.body as { error: { message: string } }).error.message, /50001 rows .* limit of 50000\. Narrow the filter\.$/, `${screen}: narrow the filter`);
    }
  } finally {
    delete store.consoleCatalogPage;
  }
  const created = await rich!.handle({ method: 'POST', url: api(id, 'exports'), body: { screen: 'offer-competitors', format: 'csv', query: {} }, ...owner });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  store.consoleCatalogPage = fake;
  try {
    const job = await runJob(live, (created.body as JobCreatedResponse).jobId, 'en');
    assert.equal(job.status, 'FAILED', job.headline);
    assert.match(String(job.error ?? ''), /more than 50,000 rows — narrow the filter/, 'the job names the reason');
  } finally {
    delete store.consoleCatalogPage;
  }
});

/**
 * Шаг 107 [Р-232]: имя продавца-конкурента — ссылка на его страницу на площадке, только из настоящего идентификатора канала. Своя копия
 * мира Amazon (как у шага 105 — своя копия); первой единице назначается «Match the Buy Box» тем же путём, что у продавца (предпросмотр и
 * сохранение), — решение из данных конкурентов несёт картину рынка в квитанцию. У части предложений продавец назван SellerId
 * (латинские заглавные и цифры), у части — именем с пробелами, как у симулятора; наша строка — «You». Ссылка — только у SellerId
 */
let s107: { world: LiveWorld; handle: ReturnType<typeof createStandApi>; writeScopeId: string; marketplace: string; conflictScopeId: string; insideScopeId: string } | null = null;
async function sellerStand107() {
  if (s107) return s107;
  const ws = await buildStandWorlds({ filter: (sc) => sc.id === SELLER107 });
  const handle = createStandApi(ws, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(ws) }),
    simulator: { token: (a) => issuer.token(a.subject, { email: a.email, extra: { name: a.displayName } }), expiresInSeconds: 900 },
  });
  const live = ws[0]!;
  const token = await handle({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
  const auth = { authorization: `Bearer ${(token.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
  s107 = { world: live, handle, ...(await prepareStep107(live, handle, auth)) };
  return s107;
}
async function owner107(): Promise<Auth> {
  const r = await (await sellerStand107()).handle({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { authorization: `Bearer ${(r.body as StandToken).accessToken}`, cookie: 'repracer_locale=en' };
}
const sellerPage107 = (marketplace: string, id: string) => `https://www.${marketplace === 'ATVPDKIKX0DER' ? 'amazon.com' : 'amazon.de'}/sp?seller=${id}`;
const expect107 = (marketplace: string, seller: string) => ((SELLER_ID_107 as readonly string[]).includes(seller) ? sellerPage107(marketplace, seller) : null);

test('step 107 (1, 2, C) [Р-232]: Competition and the receipt link a real Amazon seller id to its page; names and «You» stay text', async () => {
  const s = await sellerStand107();
  const auth = await owner107();
  const get107 = async <T>(url: string): Promise<T> => {
    const r = await s.handle({ method: 'GET', url, body: undefined, ...auth });
    assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body as T;
  };
  const view = await get107<CompetitionView>(`${api(s.world.id, 'competition', s.writeScopeId)}?period=7d`);
  const links = view.rows.map((r) => [r.seller, (r as { sellerUrl?: string | null }).sellerUrl ?? null]);
  assert.deepEqual(links, view.rows.map((r) => [r.seller, r.self ? null : expect107(s.marketplace, r.seller)]), 'Competition: a link exactly where the channel named a seller id');
  assert.ok(links.some(([, url]) => url !== null) && links.some(([seller, url]) => seller === 'Simulated competitor 2' && url === null), JSON.stringify(links));
  // Квитанция решения из этого снимка — те же правила
  // Решение из этого снимка — последнее решение единицы (в мире действует недоверие каналу: Gate отклоняет, квитанция всё равно есть)
  const decision = (await get107<DecisionListView>(`${api(s.world.id, 'decisions')}?period=30d`)).items.find((d) => d.unit?.writeScopeId === s.writeScopeId);
  assert.ok(decision, 'a decision from the snapshot');
  const trace = await get107<DecisionTrace>(api(s.world.id, 'decisions', decision!.decisionId));
  const rows = (trace.steps.find((x) => x.key === 'SNAPSHOT')?.competitors?.rows ?? []) as Array<{ seller: string; self: boolean; sellerUrl?: string | null }>;
  assert.ok(rows.length >= 3, `the receipt names the competitors: ${rows.length}`);
  assert.deepEqual(rows.map((r) => [r.seller, r.sellerUrl ?? null]), rows.map((r) => [r.seller, r.self ? null : expect107(s.marketplace, r.seller)]), 'the receipt: the same rule');
});

test('step 107 (3) [Р-232]: «Export competitors» has a seller URL column with only real links', async () => {
  const s = await sellerStand107();
  const auth = await owner107();
  const created = await s.handle({ method: 'POST', url: api(s.world.id, 'exports'), body: { screen: 'offer-competitors', format: 'csv', query: {} }, ...auth });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const jobId = (created.body as JobCreatedResponse).jobId;
  const job = await runJob(s.world, jobId, 'en');
  assert.equal(job.status, 'SUCCEEDED', job.error ?? job.headline);
  const table = csvTable((await s.world.store.bulkJobArtifact(s.world.tenantId, jobId))!.content);
  const sellers = column(table, 'seller');
  const urls = column(table, 'seller_url');
  assert.equal(urls.length, sellers.length, 'a seller_url cell on every row');
  const isYou = column(table, 'is_you');
  assert.deepEqual(urls, sellers.map((seller, i) => (isYou[i] === 'yes' ? '' : expect107(s.marketplace, seller) ?? '')), 'only real links, empty otherwise');
  assert.ok(urls.some((u) => u !== '') && urls.some((u) => u === ''), JSON.stringify(urls));
});

test('step 107 (C) [Р-232]: a named Buy Box holder on Offers links only by a real channel id — a Kaufland pseudonym stays text', async () => {
  const owner = await richOwner();
  const rows = await allOffers(owner, 'kaufland/pipeline/happy-path', '&bb=1');
  const others = rows.filter((r) => r.buybox?.holder.kind === 'OTHER');
  assert.ok(others.length > 0, 'a named holder');
  assert.ok(others.every((r) => ((r.buybox as { sellerUrl?: string | null }).sellerUrl ?? null) === null), 'Kaufland: no seller page');
});

test('step 107 [Р-233, Р-231]: the floor page and Offers through the console — channel bounds next to ours, the warning exactly at a conflict, «not provided» without channel data', async () => {
  const s = await sellerStand107();
  const auth = await owner107();
  const get = async <T>(url: string): Promise<T> => {
    const r = await s.handle({ method: 'GET', url, body: undefined, ...auth });
    assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body as T;
  };
  const conflict = (await get<BoundsView>(api(s.world.id, 'bounds', s.conflictScopeId))).channelBounds;
  const inside = (await get<BoundsView>(api(s.world.id, 'bounds', s.insideScopeId))).channelBounds;
  const none = (await get<BoundsView>(api(s.world.id, 'bounds', s.writeScopeId))).channelBounds;
  assert.deepEqual([conflict.state, conflict.conflicts.map((c) => c.side), inside.state, inside.conflicts.length, inside.ok !== null],
    ['VALUES', ['MIN'], 'VALUES', 0, true]);
  assert.match(conflict.conflicts[0]!.text, /^Below the channel's own minimum — the channel will deactivate this offer\. Your floor .+ is below the channel minimum .+; prices below .+ are not sent\.$/);
  // Предложение без наблюдения рамок — честно «not provided», без сумм
  assert.ok(none.state === 'NOT_PROVIDED' || none.state === 'NOT_SET', none.state);
  assert.equal(none.min, null);
  // Offers: пилюля — ровно у предложения с конфликтом; известные рамки — не «Issues from the channel» (не блок, Р-231)
  const rows = (await get<ProductListView>(`${api(s.world.id, 'products')}?offset=0&limit=50`)).rows;
  assert.deepEqual(rows.filter((r) => r.channelBounds !== null).map((r) => [r.unit.writeScopeId, r.channelBounds]), [[s.conflictScopeId, 'Below the channel minimum']]);
  assert.ok(rows.every((r) => !r.channelNotes.some((n) => n.code === 'CHANNEL_BOUNDS')), 'bounds with known values are not a channel block');
});

/**
 * Шаг 147 (#24, Р-254): квитанция «кратко → доказательства». Краткий вид — повод, предложенная цена, решение Price Gate и судьба цены
 * (те же сводки, что у станций). Отказ Gate раскрывает доказательства сам и называет станцию, которая решила; одобренное и «без
 * изменения» — свёрнуты. Миры стенда в памяти: отказ — «выше max_price», одобренное и «без изменения» — путь без происшествий
 */
const en = messagesFor('en');
test('step 147 (#24): the receipt summary — trigger, proposed, decision, sending; a Gate rejection opens the evidence at Price Gate, an approved decision keeps it folded', async () => {
  const auth = await login('OWNER');
  const station = (t: DecisionTrace, key: string) => t.steps.find((s) => s.key === key);
  const rejectedId = 'kaufland/pipeline/above-max-price';
  const rejectedItem = (await get<RejectedView>(auth, api(rejectedId, 'rejected'))).items.find((i) => i.status === 'REJECTED' && i.decisionId)!;
  assert.ok(rejectedItem, 'the stand world has a Gate rejection');
  const rejected = await get<DecisionTrace>(auth, api(rejectedId, 'decisions', rejectedItem.decisionId!));
  // Шаг R4 (трек R): блока «Show full evidence» больше нет — станции раскрываются сами; отказ раскрывает Price Gate (изменённое ожидание)
  assert.deepEqual([rejected.summary.decidedBy, station(rejected, 'GATE')!.open], ['GATE', true], 'a rejection opens the evidence at Price Gate');
  assert.equal(rejected.summary.decision, station(rejected, 'GATE')!.summary, 'the decision is what Price Gate said');
  assert.match(rejected.summary.decision, /^Rejected: /, 'the refusal reason is on view');
  assert.ok(rejected.summary.proposed && station(rejected, 'STRATEGY')!.summary.endsWith(rejected.summary.proposed), `the proposal is what the strategy said: ${rejected.summary.proposed}`);
  assert.ok(!rejected.summary.proposed!.startsWith('Proposed'), 'the row is labelled «Proposed» — the value does not repeat it');
  assert.equal(rejected.summary.sending, en.ui.trace.nothingSent, 'nothing was sent');
  // Разметка: отказ раскрывает доказательства сам, Price Gate помечена; у одобренного блок свёрнут, но станции — в разметке
  const rejectedHtml = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: rejected });
  assert.match(rejectedHtml, /<li class="step status-STOP decided" data-step="GATE"><details class="step-block" open="">/, 'the rejection opens Price Gate and marks it as the station that decided');
  assert.ok(rejectedHtml.includes(rejected.summary.decision), 'the refusal reason is in the summary card');

  const happy = 'kaufland/pipeline/happy-path';
  const decisions = (await get<DecisionListView>(auth, api(happy, 'decisions'))).items;
  const approved = await get<DecisionTrace>(auth, api(happy, 'decisions', decisions.find((d) => d.outcome === 'Approved for sending')!.decisionId));
  assert.deepEqual([approved.summary.decidedBy, station(approved, 'GATE')!.open], [null, false], 'an approved decision keeps Price Gate folded');
  const channel = station(approved, 'CHANNEL')!;
  assert.equal(approved.summary.sending, channel.status === 'SKIPPED' ? station(approved, 'WRITE')!.summary : channel.summary, 'sending is the fate of the price');
  assert.equal(approved.summary.decision, station(approved, 'GATE')!.summary);
  assert.ok(approved.summary.trigger, 'the trigger is named');
  assert.equal(approved.summary.remarks, approved.steps.filter((s) => s.status === 'WARN' || s.status === 'STOP').length, 'remarks count the stations with a warning or a stop');
  const approvedHtml = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: approved });
  assert.match(approvedHtml, /<li class="step status-OK" data-step="GATE"><details class="step-block">/, 'an approved decision keeps Price Gate folded');
  for (const step of approved.steps) assert.ok(approvedHtml.includes(step.title) && approvedHtml.includes(step.summary.replace(/&/g, '&amp;')), `the folded evidence keeps «${step.title}» in the page`);

  const kept = await get<DecisionTrace>(auth, api(happy, 'decisions', decisions.find((d) => d.outcome === 'No change')!.decisionId));
  assert.deepEqual([kept.steps.find((x) => x.key === 'GATE')?.open ?? false, kept.summary.decidedBy], [false, null], '«no change» keeps Price Gate folded');
  assert.equal(kept.summary.decision, kept.headline, '«no change» says the old headline, not «details are not kept»');
  assert.ok(kept.summary.decision.startsWith(en.ui.trace.headlineNoChange('')), kept.summary.decision);
});

/**
 * Шаг R4 (трек R, спека «R4 Why this price», эталон WhyThisPrice): станции — раскрываемыми блоками. Раскрыты снимок конкурентов, решающая
 * станция (пометка «deciding step») и отправка; остальные свёрнуты в строку со счётом проверок («12 of 12 passed»). «What decided it» —
 * одна фраза: у отказа — причина Price Gate красным, у одобренного — повод и причина стратегии зелёным, у «без изменения» — фраза итога.
 * Три оговорки о сроках хранения — одной приглушённой строкой внизу. Миры стенда в памяти — те же, что у шага 147
 */
/**
 * Трек R, R5 (найдено снимком демо): строка состояния Stop pricing называет тень и у мира, в чьём списке аккаунтов режима записи нет
 * (стенд, демо): режим берётся так же, как у Offers (шаг 148), — из хранилища. Первая редакция R5 читала только список мира, и демо в тени
 * говорило «Pricing is running» без оговорки
 */
test('step R5 (track R): the Stop pricing status line names shadow mode when the store says the account is in shadow', async () => {
  const auth = await login('OWNER');
  const id = 'kaufland/pipeline/happy-path';
  const live = liveOf(id);
  assert.ok(live.accounts.every((a) => a.writeMode === undefined), 'the stand world carries no write mode in its account list — the store is asked');
  const before = await get<StopView>(auth, api(id, 'stop'));
  assert.equal(before.headline.text, en.ui.stop.headline.running, 'the store says live — plain «running»');
  const original = live.store.channelAccounts.bind(live.store);
  (live.store as { channelAccounts: typeof original }).channelAccounts = async (t) => (await original(t)).map((a) => ({ ...a, writeMode: 'SHADOW' as const }));
  try {
    const shadow = await get<StopView>(auth, api(id, 'stop'));
    assert.equal(shadow.headline.text, en.ui.stop.headline.runningShadow, 'every account in shadow — the line says so');
  } finally {
    (live.store as { channelAccounts: typeof original }).channelAccounts = original;
  }
});

/**
 * Шаг R5.1 (трек R, разбор владельца 2026-12-18, пп. 4–5; отрисовка). Плитка тени — та же карточка, что «Price checks» Overview, тем же словом и
 * подписью; отправка, удержанная тенью, — нейтральная станция «held · shadow» с нейтральным маркером, а стрелки движения цены конкурента
 * нейтральны: красный — только остановка, блок и ошибка, зелёный — успех (спека 1.2)
 */
test('step R5.1 (track R): the shadow tile says «Price checks» as Overview; held by shadow is a neutral «held · shadow» step; competitor arrows are neutral', async () => {
  const auth = await login('OWNER');
  const id = 'kaufland/pipeline/happy-path';
  // Экран тени стенд без базы не отдаёт (теневое хранилище — PostgreSQL): вид собирает та же модель из синтетической недели
  const { shadowView, periodRange } = await import('@repracer/console-model');
  const NOW = '2026-12-18T17:00:00.000Z';
  const view = shadowView(
    { id: 'w', title: 't', description: 'd', tenantId: 't', now: NOW, accounts: [], viewer: { membershipId: 'membership-owner', role: 'OWNER' }, state: {} as never } as never,
    { summary: { since: NOW, until: NOW, decisions: 2017, changes: 501, floorHeld: 0, ceilingHeld: 0, heldWrites: 501, heldPriceWrites: 501, heldQuantityWrites: 0,
      wouldSpendBudget: 0, wouldSpendUnconfirmed: 0, floorSavings: [{ currency: 'USD', minor: 17560 }], floorSavingsHolds: 110, floorHoldOffers: 11 } as never,
      rows: [], total: 0, accounts: [], properties: [], digests: [], decisionsByHour: [] } as never,
    { offset: 0, limit: 20 } as never, en, { preset: '7d' }, periodRange({ preset: '7d' }, NOW, null, 30));
  const hero = await html('/src/screens/ShadowHero.tsx', 'ShadowHero', { view, periods: null, period: { preset: '7d' } });
  const labels = [...hero.matchAll(/<div class="stat-label">([^<]*)<\/div>/g)].map((x) => x[1]);
  assert.ok(labels.includes(en.ui.overview.kpi.checks), `the tile is «${en.ui.overview.kpi.checks}»: ${JSON.stringify(labels)}`);
  assert.ok(hero.includes(en.ui.overview.kpi.checksNote), 'with the Overview card note');

  const decisions = (await get<DecisionListView>(auth, api(id, 'decisions'))).items;
  const approved = await get<DecisionTrace>(auth, api(id, 'decisions', decisions.find((d) => d.outcome === 'Approved for sending')!.decisionId));
  const held: DecisionTrace = { ...approved, steps: approved.steps.map((x) => (x.key === 'WRITE' ? { ...x, status: 'SHADOW' as const } : x)) };
  const traceHtml = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: held });
  const write = /<li class="step status-SHADOW[^"]*" data-step="WRITE">[\s\S]*?<\/summary>/.exec(traceHtml)?.[0] ?? '';
  assert.ok(write.includes('badge tone-shadow') && write.includes(en.ui.trace.status.SHADOW), `the sending step: the shadow pill «${en.ui.trace.status.SHADOW}» — ${write.slice(0, 400)}`);
  assert.ok(!write.includes(en.ui.trace.status.WARN), 'not «with remarks»');

  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const rules = (selector: RegExp) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((r) => selector.test(r[1]!)).map((r) => r[2]!);
  const marker = rules(/\.status-SHADOW::before/);
  assert.ok(marker.length > 0 && marker.every((r) => !/--(warning|danger|success)/.test(r)), `a neutral marker for the shadow step: ${JSON.stringify(marker)}`);
  for (const move of ['move-down', 'move-up']) {
    const body = rules(new RegExp(`\\.${move}\\b`));
    assert.ok(body.length > 0 && body.every((r) => !/--(danger|success|warning)/.test(r)), `.${move}: a competitor price move is neutral — ${JSON.stringify(body)}`);
  }
});

/**
 * Шаг R5.2 (трек R, разбор владельца 2026-12-18, пп. 9 и 11; отрисовка и HTTP без базы).
 *  9. «Off» и «Turned off» — разные вещи, и экран говорит чем: Health предложения, выключенного человеком, называет кто (пилюля) и почему —
 *     записку (раскрытие); никогда не включённое — «Off» без пункта Health.
 * 11. «Not yet» чеклиста готовности — нейтральная пилюля, когда бой держит только то, что подтверждаем мы.
 */
test('step R5.2 (track R): a person turning an offer off is named in Health with the note; «Not yet» is neutral when only our side holds the switch, amber when the seller acts', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  // Стенд общий у тестов файла: включённое предложение мира могли выключить раньше — тогда включаем выключенное и выключаем с запиской
  let target = (await get<ProductListView>(owner, `${api(id, 'products')}?pricing=ON`)).rows.find((r) => r.canDisable);
  if (target === undefined) {
    const was = (await get<ProductListView>(owner, `${api(id, 'products')}?pricing=OFF`)).rows.find((r) => r.canEnable)!;
    assert.equal((await call(owner, 'POST', api(id, 'scopes', was.unit.writeScopeId, 'enable'), { acknowledgeWarnings: true })).status, 200);
    target = was;
  }
  assert.equal((await call(owner, 'POST', api(id, 'scopes', target.unit.writeScopeId, 'disable'), { note: 'Photo shoot this week' })).status, 200);
  const off = await get<ProductListView>(owner, `${api(id, 'products')}?pricing=OFF`);
  const row = off.rows.find((r) => r.unit.writeScopeId === target.unit.writeScopeId)!;
  const turned = [row.health, ...(row.health?.more ?? [])].find((x) => x?.reason === 'TURNED_OFF');
  assert.ok(turned, `the offer turned off by a person has its Health item: ${JSON.stringify(row.health)}`);
  assert.match(turned.text, /^Turned off by Owner$/, 'the pill names who turned it off');
  assert.match(turned.detail ?? '', /Note: Photo shoot this week/, 'the details say why — the note');
  const html1 = await html('/src/screens/Products.tsx', 'ProductsView', { view: off, onEnable: () => {}, onDisable: () => {}, onResume: () => {} });
  assert.ok(html1.includes('Turned off by Owner'), 'on screen, not only in a tooltip');
  // «Off» без человека (не включали никогда) — без пункта «Turned off»; пункт есть ровно у тех, кого выключил человек (статус это называет)
  for (const r of off.rows) {
    const item = [r.health, ...(r.health?.more ?? [])].some((x) => x?.reason === 'TURNED_OFF');
    assert.equal(item, (r.enabled.short ?? '').startsWith('Turned off by'), `${r.unit.label}: «Turned off» only when a person turned it off`);
  }

  const { readinessView } = await import('@repracer/console-model');
  const ours = readinessView({ worldId: 'w', now: '2026-12-18T17:00:00.000Z', liveWritesRefused: false, freshness: [], viewer: null,
    accounts: [{ channelAccountId: 'a', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], authStatus: 'ACTIVE', writeMode: 'SHADOW', otherTools: 'NONE' }],
    facts: { storefronts: [], blockingBounds: [] },
    properties: [{ channel: 'AMAZON', marketplace: 'ATVPDKIKX0DER', country: 'US', property: 'DAY_BOUNDARY', value: null, status: 'UNKNOWN', question: 'A-03', closesBy: 'SHADOW_READ', source: 'synthetic' }] } as never, en).accounts[0]!;
  const block = await html('/src/screens/Shadow.tsx', 'ReadinessBlock', { worldId: 'w', r: ours });
  const badge = /<p class="readiness-headline"><span class="badge tone-([a-z]+)/.exec(block)?.[1];
  assert.equal(badge, 'off', `«${en.ui.readiness.badge.blocks}» is neutral: only our side holds the switch`);
  const seller = await html('/src/screens/Shadow.tsx', 'ReadinessBlock', { worldId: 'w', r: { ...ours, blocks: [...ours.blocks, { code: 'NO_ACCESS', cls: 'BLOCKS', text: 'x', count: null, links: [] }] } });
  assert.equal(/<p class="readiness-headline"><span class="badge tone-([a-z]+)/.exec(seller)?.[1], 'warn', 'the seller has to act — amber «needs your action», not red');
});

test('step R4 (track R): Why this price — the deciding step, competitors and sending open, passed steps folded into «N of M passed», what decided it in one sentence, retention in one line', async () => {
  const auth = await login('OWNER');
  const station = (t: DecisionTrace, key: string) => t.steps.find((s) => s.key === key)!;
  const rejectedId = 'kaufland/pipeline/above-max-price';
  const rejectedItem = (await get<RejectedView>(auth, api(rejectedId, 'rejected'))).items.find((i) => i.status === 'REJECTED' && i.decisionId)!;
  const rejected = await get<DecisionTrace>(auth, api(rejectedId, 'decisions', rejectedItem.decisionId!));
  assert.deepEqual(rejected.steps.filter((s) => s.deciding).map((s) => s.key), ['GATE'], 'a rejection: Price Gate is the deciding step');
  assert.ok(station(rejected, 'GATE').open, 'the deciding step is open');
  assert.deepEqual([rejected.summary.decided.text, rejected.summary.decided.tone], [station(rejected, 'GATE').summary, 'stop'], 'the refusal reason decided it, in red');

  const happy = 'kaufland/pipeline/happy-path';
  const decisions = (await get<DecisionListView>(auth, api(happy, 'decisions'))).items;
  const approved = await get<DecisionTrace>(auth, api(happy, 'decisions', decisions.find((d) => d.outcome === 'Approved for sending')!.decisionId));
  assert.deepEqual(approved.steps.filter((s) => s.deciding).map((s) => s.key), ['STRATEGY'], 'an approved price: the strategy decided it');
  assert.deepEqual(approved.steps.filter((s) => s.open).map((s) => s.key), ['SNAPSHOT', 'STRATEGY', 'WRITE'], 'open: competitors, the deciding step, sending');
  const gate = station(approved, 'GATE');
  const checks = gate.items.filter((i) => i.outcome !== undefined && i.outcome !== 'INFO');
  assert.ok(checks.length > 0 && checks.every((i) => i.outcome === 'PASS'), 'the stand world passes every Gate check');
  assert.equal(gate.tally, en.ui.trace.tally(checks.length, checks.length, 0, 0), 'a passed step folds into «N of N passed»');
  assert.equal(approved.summary.decided.tone, 'ok');
  assert.ok(approved.summary.trigger === null || approved.summary.decided.text.toLowerCase().includes(approved.summary.trigger.toLowerCase()), `the trigger is part of what decided it: ${approved.summary.decided.text}`);
  // Сроки хранения — одной строкой: в станции снимка пункта про 18 месяцев нет, у таблицы — подписи, внизу — заметки «Good to know»
  assert.ok(approved.retention && /30 days/.test(approved.retention) && /18 months/.test(approved.retention), `one retention line: ${approved.retention}`);
  assert.ok(!station(approved, 'SNAPSHOT').items.some((i) => /18 months|kept until/.test(`${i.label} ${i.value ?? ''}`)), 'no retention item in the snapshot step');
  assert.ok(!approved.gaps.some((g) => g.code === 'CHANNEL_VALUES_WITHHELD'), 'the «older decisions» note is in the retention line, not in «Good to know»');
  const approvedHtml = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: approved });
  assert.match(approvedHtml, /<h2>[^<]+<\/h2>/);
  assert.ok(approvedHtml.includes(`<h2>${approved.title}</h2>`), 'the title is the product name');
  assert.ok(approvedHtml.includes(en.ui.trace.decidedTitle) && approvedHtml.includes(en.ui.trace.stepsTitle(approved.steps.length)), 'the block and the steps heading');
  for (const step of approved.steps) {
    const opened = new RegExp(`<li class="[^"]*" data-step="${step.key}"><details class="step-block" open=""`).test(approvedHtml);
    assert.equal(opened, step.open, `${step.key}: open ${step.open}`);
  }
  assert.ok(approvedHtml.includes(`<span class="deciding-tag">${en.ui.trace.decidingStep}</span>`), 'the deciding step is marked');
  assert.ok(approvedHtml.includes('<p class="retention">'), 'the retention line at the bottom');
  /**
   * R4, правило владельца 2026-12-18: ожидание сменилось из-за нового места на экране — тест проверяет новое место. Заметка «channel values
   * not kept» у решения без намерения стоит в строке сроков (модель — tests/contract/src/console.test.ts, B); здесь — что строка сроков
   * отрисована целиком и под шагами, и с этой заметкой тоже
   */
  const unescape = (x: string) => x.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const retentionOf = (h: string) => { const r = /<p class="retention">([^<]*)<\/p>/.exec(h); return r ? unescape(r[1]!) : null; };
  assert.equal(retentionOf(approvedHtml), approved.retention, 'the retention line is the trace line in full');
  const agedHtml = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: { ...approved, retention: `${approved.retention} ${en.gaps.CHANNEL_VALUES_WITHHELD.why}` } });
  assert.ok(retentionOf(agedHtml)?.includes(en.gaps.CHANNEL_VALUES_WITHHELD.why), 'a decision without its intent: «channel values not kept» in the retention line');
  assert.ok(agedHtml.indexOf('<p class="retention">') > agedHtml.lastIndexOf('</ol>'), 'the retention line is under the steps');

  const kept = await get<DecisionTrace>(auth, api(happy, 'decisions', decisions.find((d) => d.outcome === 'No change')!.decisionId));
  assert.equal(kept.summary.decided.text, kept.headline, '«no change» says the old headline');
});

/**
 * Шаг 148 (#27, UX-05; Р-254): отказ включения называет ВСЁ, чего не хватает, — себестоимость с комиссией, минимальную и максимальную цену,
 * каждое со ссылкой туда, где это задают (импорт себестоимости, правка границ с выбранным предложением). Сам отказ — прежний
 */
test('step 148 (#27, UX-05): the enable refusal lists every missing item with a link — unit cost and fees, minimum price, maximum price', async () => {
  const refusal = { enabled: false, problems: [describe({ code: 'COST_REQUIRED', params: {} }, en)], warnings: [] };
  const dialog = await html('/src/screens/Products.tsx', 'EnableResultView', {
    unit: 'Desk lamp · amazon.com', worldId: 'demo/us', result: refusal, busy: false, error: null, onAcknowledge: () => {}, onClose: () => {},
    missing: { writeScopeId: 'ws-148', items: ['UNIT_COST', 'MIN_PRICE', 'MAX_PRICE'] },
  });
  assert.ok(dialog.includes(en.ui.products.missingTitle), 'the dialog says what to add');
  const links = [...dialog.matchAll(/<li data-missing="([A-Z_]+)"><a class="row-link" href="([^"]+)">([^<]+)<\/a><\/li>/g)].map((x) => [x[1], x[2], x[3]]);
  assert.deepEqual(links, [
    // Шаг 188: себестоимость одного предложения вводится на его странице (шаг 187)
    ['UNIT_COST', '#/w/demo%2Fus/bounds/ws-148', en.ui.products.missingItems.UNIT_COST],
    ['MIN_PRICE', '#/w/demo%2Fus/costs/edit/ws-148', en.ui.products.missingItems.MIN_PRICE],
    ['MAX_PRICE', '#/w/demo%2Fus/costs/edit/ws-148', en.ui.products.missingItems.MAX_PRICE],
  ], 'every missing item links to where it is set');
  // Шаг 175: причина — без «Repricing not enabled», которое уже сказал заголовок окна; суть причины прежняя
  const prefix = en.ui.app.dialog.refusedTitle('');
  const essence = refusal.problems[0]!.text.slice(prefix.length);
  assert.ok(refusal.problems[0]!.text.startsWith(prefix) && !dialog.includes(essence.charAt(0).toUpperCase() + essence.slice(1)), 'the setup reason is not repeated above the list of what to add (step 188)');
});

/**
 * Шаг 188 (письмо Мердана 28.11, §2): отказ включения, которому не хватает только настройки, — «Setup required», а не красное «Refused»;
 * и каждое недостающее названо ОДИН раз — строкой «что добавить» со ссылкой, без той же причины строкой выше. Себестоимость одного
 * предложения вводится на его странице (шаг 187) — ссылка ведёт туда. Отказ по другой причине — прежний «Refused», его причина видна
 */
test('step 188 (Merdan 28.11, §2): a setup-only refusal says «Setup required» and names each missing item once, with its link; another reason stays «Refused»', async () => {
  for (const locale of ['en', 'de', 'es', 'fr'] as const) {
    const m = messagesFor(locale);
    const d = m.ui.app.dialog;
    const prefix = d.refusedTitle('');
    const reason = (code: string) => describe({ code, params: {} } as never, m);
    const render = (codes: string[]) => html('/src/screens/Products.tsx', 'EnableResultView', {
      unit: 'Desk lamp · amazon.com', worldId: 'demo/us', result: { enabled: false, problems: codes.map(reason), warnings: [] }, busy: false, error: null,
      onAcknowledge: () => {}, onClose: () => {}, missing: { writeScopeId: 'ws-188', items: ['UNIT_COST', 'MIN_PRICE', 'MAX_PRICE'] } }, locale);
    const badges = (markup: string) => [...markup.matchAll(/<span class="badge tone-([a-z]+)">([^<]+)<\/span>/g)].map((x) => [x[1], x[2]]);
    const essence = (code: string) => { const t = reason(code).text.slice(prefix.length); return t.charAt(0).toLocaleUpperCase() + t.slice(1); };

    const setup = await render(['COST_REQUIRED', 'MIN_PRICE_MISSING', 'MAX_PRICE_MISSING']);
    assert.deepEqual(badges(setup), [['warn', d.setupRequired]], `${locale}: «Setup required», not «Refused»`);
    for (const code of ['COST_REQUIRED', 'MIN_PRICE_MISSING', 'MAX_PRICE_MISSING']) assert.ok(!setup.includes(essence(code)), `${locale}: ${code} is said once — by the item to add`);
    assert.ok(!setup.includes(d.enableProblems), `${locale}: no «cannot be enabled» heading over an empty list`);
    const links = [...setup.matchAll(/<li data-missing="([A-Z_]+)"><a class="row-link" href="([^"]+)">/g)].map((x) => [x[1], x[2]]);
    assert.deepEqual(links, [['UNIT_COST', '#/w/demo%2Fus/bounds/ws-188'], ['MIN_PRICE', '#/w/demo%2Fus/costs/edit/ws-188'], ['MAX_PRICE', '#/w/demo%2Fus/costs/edit/ws-188']],
      `${locale}: the unit cost of one offer is typed on its page (step 187)`);

    const mixed = await render(['STRATEGY_MISSING', 'COST_REQUIRED']);
    assert.deepEqual(badges(mixed), [['stop', d.refused]], `${locale}: a reason other than setup stays «Refused»`);
    assert.ok(mixed.includes(essence('STRATEGY_MISSING')) && !mixed.includes(essence('COST_REQUIRED')), `${locale}: the other reason is named, the setup one only as an item to add`);
  }
});

/**
 * Шаг 188 (§2): строка Offers — у колонки действий есть заголовок «Actions»; «No decisions yet» — пилюлей с заглавной; вторичные ссылки
 * (границы, конкуренты, «почему не менялась») — под раскрытием «⋯», главная ссылка и кнопки — на виду; у «нет себестоимости» в Health →
 * What to do — ссылка на страницу предложения, где она вводится (шаг 187); незаданный пол — одно «Not set», причина — подсказкой
 */
test('step 188 (Merdan 28.11, §2): Offers — an «Actions» header, «No decisions yet» as a pill, secondary links under «⋯», a settings link in What to do, one «Not set»', async () => {
  const auth = await login('OWNER');
  const id = 'kaufland/pipeline/enable-margin-without-cost';
  const view = await get<ProductListView>(auth, api(id, 'products'));
  const p = en.ui.products;
  const noCost = view.rows.find((r) => r.unit.writeScopeId.endsWith('4702'))!;
  assert.equal(noCost.health?.whatToDo?.link?.writeScopeId, noCost.unit.writeScopeId, 'the What to do of a missing unit cost links to the offer page');
  const patched = { ...view, rows: view.rows.map((r) => r === noCost ? { ...r, latestDecisionId: null, floor: { amount: p.notSet, minor: null, parts: p.floorNoMin, missing: true } } : r) };
  const markup = await html('/src/screens/Products.tsx', 'ProductsView', { view: patched });
  assert.match(markup, new RegExp(`<th class="actions-head">${p.columns.actions}</th>`), 'the actions column has a header');
  assert.ok(markup.includes(`<span class="badge tone-off">${p.noDecisions}</span>`) && /^[A-Z]/.test(p.noDecisions), `«${p.noDecisions}» — a pill, capitalized`);
  const more = /<details class="row-more"><summary aria-label="([^"]+)" title="[^"]+">⋯<\/summary><div class="row-more-links">(.*?)<\/div><\/details>/.exec(markup);
  assert.ok(more && more[1] === p.moreActions, 'the secondary links are under «⋯» with a spoken label');
  assert.deepEqual([...more![2]!.matchAll(/<a class="secondary-link[^"]*" href="[^"]+">([^<]+)<\/a>/g)].map((x) => x[1]!.replace(/&#x27;/g, "'")), [en.ui.app.screens.bounds, en.ui.competition.link, en.ui.unchanged.link]);
  // Шаг 199 (#19): «что делать» — внутри «Details» строкой с подписью; ссылка — та же, сразу за ней
  assert.ok(markup.includes(`</strong> ${p.healthNoUnitCost.replace(/&/g, '&amp;')}</p><p><a class="row-link" href="#/w/${encodeURIComponent(id)}/bounds/${noCost.unit.writeScopeId}">${p.healthNoUnitCostLink}</a></p>`),
    'What to do links to the offer page where the unit cost is typed');
  assert.ok(!markup.includes(`<div class="muted small floor-parts">${p.floorNoMin}</div>`), 'an unset floor is one «Not set», its reason a tooltip');
  // Шаг R3b: подсказка — компонентом подсказки ячейки (при наведении и фокусе), а не атрибутом title
  assert.ok(markup.includes(`<span class="tip floor-parts">${p.floorNoMin}</span>`) || markup.includes(`title="${p.floorNoMin}"`), 'the reason of the unset floor is the tooltip');
});

/**
 * Шаг 188 (§3): страница пола — подзаголовок называет налог один раз (у США было «net (sales tax added at checkout) · sales tax added at
 * checkout (US)»); расчёт пола свёрнут по умолчанию и без себестоимости — её поле на виду карточкой шага 187 [Р-254]. Индекс Costs & floors —
 * незаданный пол одним «Not set»: «минимальная цена не задана» уже говорит колонка минимума рядом
 */
test('step 188 (Merdan 28.11, §3): the floor page names the tax once and keeps the calculation folded; the Costs & floors index says «Not set» once', async () => {
  const auth = await login('OWNER');
  const id = 'kaufland/pipeline/enable-margin-without-cost';
  const rows = (await get<ProductListView>(auth, api(id, 'products'))).rows;
  const ws = rows.find((r) => r.unit.writeScopeId.endsWith('4702'))!.unit.writeScopeId;
  const view = await get<BoundsView>(auth, api(id, 'bounds', ws));
  const us = { ...view, priceBasis: en.values.NET, taxRegime: en.values.SALES_TAX_EXCLUDED, currency: 'USD' };
  const page = await html('/src/screens/Bounds.tsx', 'BoundsScreenView', { view: us });
  const subtitle = /<p class="subtitle">(.*?)<\/p>/.exec(page)![1]!;
  assert.equal(subtitle.split('sales tax').length - 1, 1, `the tax is named once — ${subtitle}`);
  assert.match(page, /<details class="card more-block calc">/, 'the floor calculation is folded, even without a unit cost');
  const index = await html('/src/screens/Bounds.tsx', 'BoundsIndexView', { worldId: id, items: [{ writeScopeId: ws, label: 'Desk lamp · kaufland.de', name: 'Desk lamp', storefront: 'kaufland.de',
    color: null, swatch: null, channel: 'KAUFLAND', channelProductRef: '1', gtin: null, condition: 'new', minPrice: en.ui.products.notSet, maxPrice: en.ui.products.notSet,
    floor: { amount: en.ui.products.notSet, parts: en.ui.products.floorNoMin, missing: true }, minPriceMissing: true, maxPriceMissing: true }] });
  assert.ok(!index.includes(en.ui.products.floorNoMin), 'the index floor cell does not repeat that the minimum price is not set');
});

/**
 * Шаг 214 (D-10): шапка квитанции цены, удержанной тенью, — «$18.50 → $14.00 (−24.3%) · Not sent (shadow mode)»: экран рисует пометку модели
 * рядом с ценой, а не одну крупную сумму. Числа и пометку считает модель (`step214-honesty.test.ts`); здесь — что экран показывает обе части.
 * Удержанных тенью решений у миров стенда в памяти нет (записи боевые) — квитанция настоящего решения с полями модели удержания
 */
test('step 214 (D-10): the receipt of a price held by shadow mode shows «was → now (change) · Not sent (shadow mode)», not one big price', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const approved = (await get<DecisionListView>(owner, api(id, 'decisions'))).items.find((d) => d.outcome === 'Approved for sending')!;
  const real = await get<DecisionTrace>(owner, api(id, 'decisions', approved.decisionId));
  const held = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: { ...real, headlinePrice: '$18.50 → $14.00 (−24.3%)', headlineNote: 'Not sent (shadow mode)' } });
  assert.match(held, /<div class="verdict-price">\$18\.50 → \$14\.00 \(−24\.3%\)<span class="verdict-note"> · (<!-- -->)?Not sent \(shadow mode\)<\/span><\/div>/);
  // Контроль: без пометки — прежняя крупная цена, без «·»
  const sent = await html('/src/screens/Decisions.tsx', 'TraceView', { trace: { ...real, headlineNote: null } });
  assert.match(sent, new RegExp(`<div class="verdict-price">${real.headlinePrice!.replace(/[$.]/g, '\\$&')}</div>`));
});

/**
 * Шаг R6b (трек R, мелкое из разбора R5): у цены, удержанной тенью, статус уже назван пометкой рядом с ценой («Not sent · shadow mode») —
 * вторая пилюля «Held in shadow mode» под ней повторяла то же. Пилюля статуса — у всех остальных итогов (контроль: без пометки — она есть)
 */
test('step R6b (track R): a receipt held by shadow mode names its status once — the note beside the price, no «Held in shadow mode» pill under it', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const approved = (await get<DecisionListView>(owner, api(id, 'decisions'))).items.find((d) => d.outcome === 'Approved for sending')!;
  const real = await get<DecisionTrace>(owner, api(id, 'decisions', approved.decisionId));
  const verdict = (h: string) => { const i = h.indexOf('<section class="verdict'); return h.slice(i, h.indexOf('</section>', i)); };
  const held = verdict(await html('/src/screens/Decisions.tsx', 'TraceView', { trace: { ...real, headlinePrice: '$18.50 → $14.00 (−24.3%)', headlineNote: en.ui.trace.verdictShadow,
    status: { tone: 'shadow', label: en.ui.statuses.HELD_IN_SHADOW } } }));
  assert.ok(held.includes(en.ui.trace.verdictShadow), 'the note beside the price');
  assert.ok(!held.includes('class="badge') && !held.includes(en.ui.statuses.HELD_IN_SHADOW), `no second status pill under the price — ${held.slice(0, 600)}`);
  // Контроль: без пометки (цена ушла в магазин) — пилюля статуса на месте
  const sent = verdict(await html('/src/screens/Decisions.tsx', 'TraceView', { trace: { ...real, headlineNote: null } }));
  assert.ok(sent.includes(`class="badge tone-${real.status.tone}`) && sent.includes(real.status.label), `the status pill of a sent price — ${real.status.label}`);
});

/**
 * Шаг 214 (D-07): строка состояния «Nothing needs attention» и Overview говорят одно: «What needs action?» — «Nothing needs your action.», а
 * распродажа (намеренный убыток) — ниже, в «Worth knowing», с числом и ссылкой в выборку Offers
 */
test('step 214 (D-07): Overview — clearance is not an action: the action card says nothing needs action, clearance is under «Worth knowing»', async () => {
  const id = 'kaufland/pipeline/happy-path';
  const owner = await login('OWNER');
  const real = await get<OverviewView>(owner, api(id, 'overview'));
  const t = messagesFor('en').ui.overview;
  // Шаг R2 (трек R, изменённое ожидание): карточка — «Needs you», «Worth knowing» — тихий список под ней, пункт — текст и ссылка
  const item = { text: t.money.CLEARANCE(1), detail: null, button: t.buttons.view, tone: 'off', target: ['products', 'filter', 'money=CLEARANCE'], count: 1 };
  const view = { ...real, needs: { items: [], empty: t.needsEmpty }, worth: [item] };
  const markup = await html('/src/screens/Overview.tsx', 'OverviewView', { view }, 'en');
  const card = markup.slice(markup.indexOf('data-section="needs"'));
  assert.ok(card.indexOf(t.needsEmpty) >= 0 && card.indexOf(t.worthTitle) > card.indexOf(t.needsEmpty), 'nothing needs action, then «Worth knowing»');
  assert.match(card, /<div class="overview-worth" data-section="worth"><h4>Worth knowing<\/h4><ul class="overview-items quiet"><li class="overview-item">.*1 offer is in clearance — selling below break-even on purpose<\/span>.*<\/li><\/ul><\/div>/);
  assert.ok(card.includes('money%3DCLEARANCE') || card.includes('money=CLEARANCE'), 'the clearance line links to its Offers selection');
});

/**
 * Шаг 215 (D-09, решение владельца — вариант А): Inventory пространства без источника остатков — не таблица нулей. Экран говорит, что
 * источника нет, и в колонках On hand, Reserved, Available — «—»; выгрузка — пустые ячейки, как экран [Р-229]. Мир стенда без источника
 * находится перебором — у сценариев стенда источников нет; контроль — тот же экран с источником показывает число
 */
test('step 215 (D-09): Inventory of a workspace without a stock source shows «—» and the empty state — the screen and the export', async () => {
  const owner = await login('OWNER');
  const worlds = await get<WorldSummary[]>(owner, '/api/worlds');
  let found: { id: string; view: StockView } | null = null;
  for (const w of worlds) {
    const view = await get<StockView>(owner, api(w.id, 'stock'));
    if (view.sources.length === 0 && view.rows.length > 0) { found = { id: w.id, view }; break; }
  }
  assert.ok(found, 'a stand world without a stock source but with products');
  const { id, view } = found;
  const t = messagesFor('en');
  assert.deepEqual([...new Set(view.rows.flatMap((r) => [r.counts.onHand, r.counts.reserved, r.counts.available]))], ['—'], `${id}: no figures without a source`);
  const markup = await html('/src/screens/Stock.tsx', 'StockScreenView', { view, worldId: id, query: { offset: 0, limit: 50 }, onQuery: () => {} });
  assert.ok(markup.includes(t.ui.onboarding.empty.stock), 'the empty state says there is no stock source yet');
  const cells = [...markup.matchAll(/<td class="num[^"]*" data-label="(On hand|Reserved|Available)">([^<]*)<\/td>/g)].map((x) => x[2]);
  assert.equal(cells.length, view.rows.length * 3, `three figure cells per row: ${cells.length}`);
  assert.deepEqual([...new Set(cells)], ['—'], 'the table shows «—», not 0');
  // Контроль: тот же экран, где источник есть, — числа строк, «—» нет
  const withSource = await html('/src/screens/Stock.tsx', 'StockScreenView', { view: { ...view, noSource: false, emptyText: null,
    sources: [{ stockSourceId: 's', name: 'Warehouse', mode: 'INTERNAL_POOL', products: 1, hasKey: false, modeText: 'internal pool', productsText: '1 product' }],
    rows: view.rows.map((r) => ({ ...r, counts: { onHand: '0', reserved: '0', available: '0' } })) }, worldId: id, query: { offset: 0, limit: 50 }, onQuery: () => {} });
  assert.deepEqual([...new Set([...withSource.matchAll(/<td class="num[^"]*" data-label="(On hand|Reserved|Available)">([^<]*)<\/td>/g)].map((x) => x[2]))], ['0']);
  // Выгрузка — заданием, как у продавца: пустые ячейки вместо 0 [Р-229]
  const file = csvTable((await exportFile(owner, id, 'inventory', {})).content);
  assert.deepEqual([...new Set(['on_hand', 'reserved', 'available'].flatMap((c) => column(file, c)))], [''], `${id}: the export leaves the figures empty, as the screen`);
});

/**
 * Шаг 219 (P0 владельца, риск SR-17 закрытого реестра): большое тело — только после НАСТОЯЩЕГО входа и только на ТОЧНОМ маршруте. До
 * шага большой предел давало одно наличие заголовка `Authorization`, а маршрут сверялся подстрокой адреса: аноним с выдуманным токеном
 * держал в памяти процесса до 48 МиБ на запрос до ответа 401. Теперь вход проверяет тот же механизм, что обработчик API (токен
 * поставщика, ключ Inbound API), до чтения тела; без него — малый предел и 413. Данные синтетические.
 */
test('step 219: a large body only after a verified sign-in on an exact route — a made-up token, a made-up Inbound key or a look-alike path gets 413 before the body is read', async () => {
  const owner = await login('OWNER');
  // Идентификатор мира — в адресе так же, как его кодирует страница (`worldPath`)
  const world = encodeURIComponent(worlds[0]!.id);
  const server = createStandServer(handle);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const big = JSON.stringify({ kind: 'COST', fileName: 'big.csv', content: 'x'.repeat(200 * 1024) });
  const post = async (path: string, authorization: string) =>
    (await fetch(`${base}${path}`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: big })).status;
  try {
    assert.equal(await post(`/api/worlds/${world}/imports/check`, 'Bearer syn-made-up-219'), 413, 'a made-up token never opens the large body limit');
    assert.equal(await post('/inbound/v1/stock', `Bearer rpk_000000000000.${'0'.repeat(48)}`), 413, 'a made-up Inbound API key of the right shape — 413');
    assert.equal(await post(`/api/worlds/${world}/strategies?next=/imports/check`, owner.authorization), 413, 'a look-alike path with a real sign-in — 413');
    assert.equal(await post(`/api/worlds/${world}/imports/check/x`, owner.authorization), 413, 'only the exact route');
    assert.notEqual(await post(`/api/worlds/${world}/imports/check`, owner.authorization), 413, 'a verified owner on the exact route sends the file');
  } finally { await new Promise<void>((r) => server.close(() => r())); }
});

/**
 * Трек R, регрессия [Р-146]: пробы QA-A читают те же ответы, что экраны, но живут вне типов. Overview сменил форму ответа (R2), и проба фильтров
 * падала бы на первой выкладке после слияния. Проба идёт против стенда в памяти тем же файлом, которым её запускают на QA-A
 */
test('track R, regression: the QA-A probe of the Offers filters runs against the current answers — every numbered link of the status line, Overview and the checklist opens a selection of that number', async () => {
  const probed = [colorsWorld(worlds[0]!.clock, 'probe-colors-tenant'), worlds.find((w) => w.id === 'amazon/pipeline/console-channel-trust')!];
  const server = createStandServer(createStandApi(probed, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(probed) }),
    simulator: { token: (a) => issuer.token(a.subject, { email: a.email, extra: { name: a.displayName } }), expiresInSeconds: 900 },
  }, { defaultLocale: 'en' }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { code, out } = await new Promise<{ code: number; out: string }>((resolve) => {
      execFile(process.execPath, [fileURLToPath(new URL('../../../deploy/qa/probes/offers-filters.mjs', import.meta.url))],
        { env: { ...process.env, PROBE_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api` }, timeout: 60_000 },
        (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: stdout + stderr }));
    });
    assert.equal(code, 0, out.slice(-1500));
    assert.deepEqual(out.split('\n').filter((l) => l.startsWith('FAIL')), [], 'no failed check');
    const overview = out.split('\n').filter((l) => /^OK\s.*overview «/.test(l));
    assert.ok(overview.length >= 2, `the Overview links are followed, not skipped:\n${out.slice(0, 1500)}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
});
