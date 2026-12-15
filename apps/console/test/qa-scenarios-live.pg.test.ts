import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProductListView, StopView } from '@repracer/console-model';
import { pgStandJoinAs, pgStandUsers, STAND_ACCOUNTS, STAND_AUDIENCE, STAND_ISSUER, STAND_PEOPLE } from '@repracer/contract-tests/stand';
import { createAuthenticator, staticJwks } from '@repracer/identity';
import { PgIdentityDirectory } from '@repracer/identity/pg';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import { PgChannelConnectStore } from '@repracer/pricing-store-pg';
import type { StandToken, WorldSummary } from '../src/api-types.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from '../../../packages/pricing-store-pg/test/isolated-db.ts';
import { readOnlyConnections } from '../server/connect.ts';
import { QA_MAIN_ACCOUNT_OFFERS, QA_SCENARIO_PRODUCTS, QA_STOPPED_ACCOUNT_OFFERS } from '../server/demo-qa-scenarios.ts';
import { DEMO_QA_SCENARIOS_SELLER, startDemoSellers, type RunningDemoSellers } from '../server/demo-sellers.ts';
import { createStandApi, createStandServer } from '../server/stand-server.ts';

/**
 * Шаг 196 (P1 передачи QA Мердана, E1.30): пространство «QA scenarios — Amazon US» на PostgreSQL — тем же посевом, что на QA-A, и экран Offers
 * через HTTP, как браузер. Каждый фильтр находит ровно предложения своего состояния, и у каждого фильтра есть и подходящие, и неподходящие
 * предложения (E1.16): без этого положительный случай фильтра на QA-A проверить нечем — у прежних демо-пространств их нет (E1-r11…r14).
 * Ожидаемое — из требований: причины «требует внимания» строки состояния (шаг 146, Р-255), выключение человеком (Р-242), остановка
 * человеком — все цены (Р-69), рамки канала (Р-233, Р-250). Данные синтетические.
 */
let db: IsolatedDatabase;
let sellers: RunningDemoSellers;
let server: Server;
let origin = '';
let token = '';
/** Шаг 196.1: тот же владелец, вход одним паролем — Resume без второго фактора [Р-257] */
let passwordToken = '';
let worldId = '';

const asin = (k: number) => `B0DEMOUS${String(k + 1).padStart(2, '0')}`;
const STOPPED = Array.from({ length: QA_STOPPED_ACCOUNT_OFFERS }, (_, i) => `B0QASTOP${String(i + 1).padStart(2, '0')}`);

async function offers(params: Record<string, string> = {}): Promise<ProductListView> {
  const q = new URLSearchParams({ offset: '0', limit: '50', ...params });
  const r = await fetch(`${origin}/api/worlds/${encodeURIComponent(worldId)}/products?${q}`, { headers: { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' } });
  assert.equal(r.status, 200, `products ${q}: ${r.status}`);
  return (await r.json()) as ProductListView;
}
/** ASIN строк ответа, по порядку — факт строкой: проверка мутаций читает фактическое значение */
const refs = (v: ProductListView) => v.rows.map((r) => r.unit.channelProductRef).sort().join(' ');

before(async () => {
  db = await createIsolatedDatabase('qa196');
  const admin = db.pool('svc_admin', 4);
  const directory = new PgIdentityDirectory(db.pool('svc_authenticator', 2) as never);
  const memberUsers = await pgStandUsers(directory, db.pool('svc_onboarding', 1));
  const owner = STAND_ACCOUNTS.find((a) => a.role === 'OWNER')!;
  sellers = await startDemoSellers({
    pools: {
      app: db.pool('svc_app', 4), admin, provisioning: db.pool('svc_provisioning', 1), dispatcher: db.pool('svc_dispatcher', 1),
      scheduler: db.pool('svc_scheduler', 2), exporter: db.pool('svc_exporter', 1), stock: db.pool('svc_stock', 1), bulkWorker: db.pool('svc_bulk_worker', 1),
    },
    pgUrl: db.url('svc_app'), pgUrlsByRole: { admin: db.url('svc_admin'), bulk_worker: db.url('svc_bulk_worker'), stock: db.url('svc_stock') },
    tag: 3960, standOwnerUserId: memberUsers[owner.membershipAlias]!, standOwnerEmail: owner.email,
    // Сутки тени: решения у предложений есть, а прогон короче недели QA-A
    joinAs: pgStandJoinAs(admin, directory, owner.membershipAlias), pressDays: 1, locale: 'en', log: () => undefined,
    specs: [DEMO_QA_SCENARIOS_SELLER],
  });
  const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  const handle = createStandApi(sellers.worlds, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory }),
    simulator: { token: (a: (typeof STAND_ACCOUNTS)[number]) => issuer.token(a.subject, { email: a.email, amr: ['pwd', 'otp'], extra: { name: a.displayName } }), expiresInSeconds: 3600 },
  }, { connect: () => readOnlyConnections(new PgChannelConnectStore(admin)), market: 'us', people: { ...STAND_PEOPLE, ...sellers.people } });
  server = createStandServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const t = await fetch(`${origin}/api/stand-issuer/token?locale=en`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'OWNER' }) });
  token = ((await t.json()) as StandToken).accessToken;
  passwordToken = await issuer.token(owner.subject, { email: owner.email, amr: ['pwd'], extra: { name: owner.displayName } });
  const worlds = await fetch(`${origin}/api/worlds`, { headers: { authorization: `Bearer ${token}` } });
  const summary = ((await worlds.json()) as WorldSummary[]).find((w) => w.title === 'QA scenarios — Amazon US');
  assert.ok(summary, 'the QA scenarios workspace is listed');
  worldId = summary.id;
});

after(async () => {
  sellers?.stop();
  server?.close();
  await db?.drop();
});

test('step 196 (E1.30): the QA scenarios workspace — a demo workspace, Amazon US only, offers on two seller accounts', async () => {
  const worlds = (await (await fetch(`${origin}/api/worlds`, { headers: { authorization: `Bearer ${token}` } })).json()) as WorldSummary[];
  const w = worlds.find((x) => x.id === worldId)!;
  assert.deepEqual([w.id, w.demo], ['demo/qa-scenarios', true]);
  const all = await offers();
  assert.equal(all.counts.total, QA_MAIN_ACCOUNT_OFFERS + QA_STOPPED_ACCOUNT_OFFERS, 'fourteen offers on the main account (step 196.4) and two on the stopped account');
  assert.deepEqual([...new Set(all.rows.map((r) => r.unit.marketplace))], ['ATVPDKIKX0DER'], 'only amazon.com');
});

test('step 196 (E1.30, E1-r11…r14): every «needs attention» filter finds exactly the offers of its state', async () => {
  const k = QA_SCENARIO_PRODUCTS;
  const fact = {
    AUTOMATED_PRICING: refs(await offers({ attention: 'AUTOMATED_PRICING' })),
    CHANNEL_BOUNDS: refs(await offers({ attention: 'CHANNEL_BOUNDS' })),
    NOT_BUYABLE: refs(await offers({ attention: 'NOT_BUYABLE' })),
    TURNED_OFF: refs(await offers({ attention: 'TURNED_OFF' })),
    NO_UNIT_COST: refs(await offers({ attention: 'NO_UNIT_COST' })),
  };
  assert.deepEqual(fact, {
    AUTOMATED_PRICING: asin(k.automatePricing), CHANNEL_BOUNDS: asin(k.limitsUnknown), NOT_BUYABLE: asin(k.notBuyable),
    TURNED_OFF: asin(k.turnedOff), NO_UNIT_COST: asin(k.missingCost),
  }, 'step 196 (E1.30): each attention filter finds exactly its scenario offer');
  // «All issues» — объединение причин. Шаг 216 (изменённое ожидание, решение владельца): цена ниже безубыточности — шестая причина
  assert.equal(refs(await offers({ attention: 'ANY' })),
    [k.automatePricing, k.limitsUnknown, k.notBuyable, k.turnedOff, k.missingCost, k.belowBreakEven].map(asin).sort().join(' '), 'All issues is the union of the six reasons');
});

test('step 196 (E1.29, E1.16): repricing On / Off and the Stopped counter — both sides of each filter are present', async () => {
  const k = QA_SCENARIO_PRODUCTS;
  // Off: выключил человек и не включены — без себестоимости [Р-131], без стратегии [Р-77] и без границ [Р-43] (шаг 196.4); On — все остальные,
  // в том числе остановленные
  assert.equal(refs(await offers({ pricing: 'OFF' })), [k.turnedOff, k.missingCost, k.noStrategy, k.noBounds].map(asin).sort().join(' '),
    'Off = turned off + never enabled: without a unit cost, without a strategy, without bounds');
  const on = await offers({ pricing: 'ON' });
  assert.equal(on.counts.total, QA_MAIN_ACCOUNT_OFFERS + QA_STOPPED_ACCOUNT_OFFERS - 4);
  /**
   * Stopped: счётчик — строки со статусом остановки [шаг 191, E1]; среди них оба предложения аккаунта, остановленного человеком [Р-69],
   * и (шаг 196.1, D-04) предложение, заблокированное Amazon Automate Pricing, — ровно эти три
   */
  const all = await offers();
  const stopped = all.rows.filter((r) => r.enabled.tone === 'stop').map((r) => r.unit.channelProductRef);
  assert.deepEqual({ counter: all.counts.stopped, rows: [...stopped].sort().join(' ') },
    { counter: stopped.length, rows: [...STOPPED, asin(k.automatePricing)].sort().join(' ') },
    'step 196 (E1.29): the Stopped counter equals the stopped rows — both offers stopped by a person and the offer blocked by Automate Pricing');
  const byPerson = all.rows.filter((r) => STOPPED.includes(r.unit.channelProductRef));
  assert.ok(byPerson.every((r) => /^by /.test(r.enabled.short ?? '')), `the stop names who and when: ${byPerson.map((r) => r.enabled.short).join(' | ')}`);
});

test('step 196 (E1.30): below the channel minimum and price limits unknown are two different states', async () => {
  const k = QA_SCENARIO_PRODUCTS;
  const all = await offers();
  const row = (i: number) => all.rows.find((r) => r.unit.channelProductRef === asin(i))!;
  // Рамки со значениями, Min выше нашего пола — пометка строки; рамки без значений — причина «требует внимания», без пометки суммой
  assert.deepEqual({ below: row(k.belowChannelMinimum).channelBounds !== null, unknown: row(k.limitsUnknown).channelBounds },
    { below: true, unknown: null }, 'the below-minimum offer carries the bounds mark; the unknown-limits offer has no amounts to compare');
  assert.equal(refs(await offers({ attention: 'CHANNEL_BOUNDS' })).includes(asin(k.belowChannelMinimum)), false, 'known channel bounds are not «price limits unknown»');
});

/**
 * Шаг 196.1 (D-04, решение владельца 2026-12-13, вариант «б») [Р-115]: Amazon сообщил, что у предложения включён Automate Pricing, — наш
 * движок для него не работает и в тени: решений нет, предложение остановлено, продавцу — одна простая фраза на строке, в Health и в «Why
 * didn't my price change?». Снимает блок только человек — Resume (владелец или менеджер) со вторым фактором [Р-257] и только у блока, причину
 * которого продавец устраняет сам в канале (список — в базе, 0245); тень = бой
 */
/** Resume через HTTP, как браузер: код и текст отказа — строкой */
async function resumeOf(ws: string, bearer: string): Promise<{ status: number; code: string; message: string }> {
  const r = await fetch(`${origin}/api/worlds/${encodeURIComponent(worldId)}/scopes/${ws}/resume`,
    { method: 'POST', headers: { authorization: `Bearer ${bearer}`, cookie: 'repracer_locale=en', 'content-type': 'application/json' }, body: '{}' });
  const body = (await r.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  return { status: r.status, code: body.error?.code ?? '', message: body.error?.message ?? '' };
}

// Шаг R1c (спека 1.4, п. 4): слова переписаны по разбору дизайн-критика
const AUTOMATE_TEXT = 'Amazon Automate Pricing is on, so we don’t change this price. Turn it off in Seller Central, then Resume.';

test('step 196.1 (D-04) [Р-115]: an offer with Amazon Automate Pricing gets no price decisions in shadow mode; it is stopped and says why in one plain sentence; a person resumes it', async () => {
  const k = QA_SCENARIO_PRODUCTS;
  const row = (await offers()).rows.find((r) => r.unit.channelProductRef === asin(k.automatePricing))!;
  const ws = row.unit.writeScopeId;
  const decisions = await fetch(`${origin}/api/worlds/${encodeURIComponent(worldId)}/decisions?writeScopeId=${ws}&offset=0&limit=50`,
    { headers: { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' } }).then((r) => r.json()) as { page: { total: number } };
  const why = await fetch(`${origin}/api/worlds/${encodeURIComponent(worldId)}/unchanged/${ws}?period=7d`,
    { headers: { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' } }).then((r) => r.json()) as { headline: string };
  // Факт — строкой: проверка мутаций читает фактическое значение утверждения
  const fact = `decisions ${decisions.page.total}; ${row.enabled.tone}; ${row.enabled.short ?? row.enabled.detail}; health ${row.health?.detail ?? row.health?.text}; why ${why.headline}`;
  assert.equal(fact, `decisions 0; stop; ${AUTOMATE_TEXT}; health ${AUTOMATE_TEXT}; why ${AUTOMATE_TEXT}`,
    'step 196.1 (D-04): shadow mode makes no decision for an offer with Amazon Automate Pricing and says so in plain words');
  assert.equal(row.canResume, true, 'the Resume button is offered for an Automate Pricing block');
  // Одним паролем — отказ [Р-257]: предложение остаётся остановленным; со вторым фактором — снимается; второй раз — нечего снимать
  const password = await resumeOf(ws, passwordToken);
  assert.equal(`${password.status} ${password.code}`, '403 MFA_REQUIRED', 'step 196.1 (2FA): Resume without a second factor is refused');
  assert.equal((await offers()).rows.find((r) => r.unit.channelProductRef === asin(k.automatePricing))!.enabled.tone, 'stop', 'and the offer stays stopped');
  assert.deepEqual([(await resumeOf(ws, token)).status, (await resumeOf(ws, token)).status], [200, 409], 'Resume with a second factor unblocks once; a second Resume has nothing to unblock');
  const after = (await offers()).rows.find((r) => r.unit.channelProductRef === asin(k.automatePricing))!;
  assert.notEqual(after.enabled.tone, 'stop', 'after Resume the offer is no longer stopped');
});

/**
 * Шаг 196.1 (поправка владельца): Resume снимает только блок, причину которого продавец устраняет сам в канале. Блок по другой причине —
 * как путь записи в бою: последняя запись цены завершена ответом канала о чужом предложении (Р-205). Кнопки нет, запрос со вторым фактором —
 * отказ с названной причиной, предложение остаётся заблокированным. Блок ставит суперпользователь стенда, в обход стражей, — только в
 * изолированной базе теста
 */
test('step 196.1 (cause): a block for a cause the seller cannot resolve in Amazon is not lifted by Resume — no button, a refusal that names the cause', async () => {
  const k = QA_SCENARIO_PRODUCTS;
  const row = (await offers()).rows.find((r) => r.unit.channelProductRef === asin(k.belowChannelMinimum))!;
  const ws = row.unit.writeScopeId;
  await db.superuser(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO tenant_data.channel_write (tenant_id, write_scope_id, field, amount_minor, currency, price_basis, version, idempotency_key, origin, status,
                                           last_error_code, price_decision_id, dispatched_at)
    SELECT s.tenant_id, s.write_scope_id, 'PRICE', 1800, s.currency, s.price_basis,
           coalesce((SELECT max(w.version) FROM tenant_data.channel_write w WHERE w.tenant_id = s.tenant_id AND w.write_scope_id = s.write_scope_id AND w.field = 'PRICE'), 0) + 1,
           'syn-196-1-mismatch', 'PRICE_DECISION', 'FAILED', 'RESPONSE_MISMATCH', gen_random_uuid(), now()
      FROM tenant_data.write_scope s WHERE s.write_scope_id = '${ws}';
    UPDATE tenant_data.write_scope SET status = 'BLOCKED' WHERE write_scope_id = '${ws}';
    COMMIT;`);
  const blocked = (await offers()).rows.find((r) => r.unit.writeScopeId === ws)!;
  assert.equal(blocked.canResume, false, 'no Resume button for a block the seller cannot resolve in Amazon');
  const r = await resumeOf(ws, token);
  // Факт — строкой: код отказа и названная словами причина
  assert.equal(`${r.status} ${r.code} ${/stopped because the channel answered about a different offer/.test(r.message)}`, '409 BLOCK_NOT_SELF_RESOLVABLE true',
    `step 196.1 (cause): Resume refuses a block the seller cannot resolve and names the cause — ${r.message}`);
  const [after] = await db.rows<{ status: string }>(`SELECT status FROM tenant_data.write_scope WHERE write_scope_id = $1`, [ws]);
  assert.equal(after!.status, 'BLOCKED', 'the offer stays blocked');
});

/**
 * Шаг 196.2 (D-05): у пространства два аккаунта Amazon на amazon.com (второй остановлен человеком). Фильтр витрин Offers показывал
 * «amazon.com · Amazon» дважды, карточки Stop pricing — «Amazon account» дважды. Каждая подпись называет аккаунт так же, как Channels, —
 * его идентификатором в канале (имени у синтетических аккаунтов нет)
 */
test('step 196.2 (D-05): two Amazon accounts on amazon.com — the storefront filter and Stop pricing name which account', async () => {
  const sf = (await offers()).filters.storefronts.map((s) => s.label);
  const ids = (await db.rows<{ external_account_id: string }>(`SELECT external_account_id FROM tenant_data.channel_account ORDER BY external_account_id`)).map((r) => r.external_account_id);
  // Факт — строкой: число разных подписей и названы ли в них оба аккаунта
  assert.equal(`${new Set(sf).size} of ${sf.length}; ${ids.every((id) => sf.some((l) => l.includes(id)))}`, '2 of 2; true',
    `step 196.2 (D-05): the storefront filter names each account — ${sf.join(' | ')}`);
  const stop = await fetch(`${origin}/api/worlds/${encodeURIComponent(worldId)}/stop`, { headers: { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' } })
    .then((r) => r.json()) as StopView;
  const cards = stop.accounts.map((c) => c.label);
  assert.equal(`${new Set(cards).size} of ${cards.length}; ${ids.every((id) => cards.some((l) => l.includes(id)))}`, '2 of 2; true',
    `step 196.2 (D-05): Stop pricing names each account — ${cards.join(' | ')}`);
  const stopped = stop.accounts.find((c) => c.ownStop)!;
  assert.ok(stopped.label.includes(ids.find((id) => id.includes('QASTOP'))!), `the stopped card is the second account — ${stopped.label}`);
});

/**
 * Шаг 214 (D-08): у того же пространства строка состояния говорила «amazon.com — Stale data» и «amazon.com — Fresh data» одновременно: свежесть
 * двух аккаунтов под одной подписью. Каждая запись свежести называет свой аккаунт так же, как Channels (правило D-05) — через HTTP, как браузер
 */
test('step 214 (D-08): two Amazon accounts on amazon.com — every freshness entry of the status line names its account', async () => {
  const ids = (await db.rows<{ channel_account_id: string; external_account_id: string }>(`SELECT channel_account_id, external_account_id FROM tenant_data.channel_account`));
  const line = await fetch(`${origin}/api/worlds/${encodeURIComponent(worldId)}/status?locale=en`, { headers: { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' } })
    .then((r) => r.json()) as { freshness: Array<{ channelAccountId: string; account: string; text: string }> };
  assert.ok(line.freshness.length > 0, 'the workspace has freshness entries');
  const named = line.freshness.map((f) => `${f.account}: ${f.text.includes(ids.find((x) => x.channel_account_id === f.channelAccountId)!.external_account_id)}`);
  assert.ok(named.every((x) => x.endsWith(': true')), `step 214 (D-08): each entry names its account — ${line.freshness.map((f) => f.text).join(' | ')}`);
});

/**
 * Шаг 216 (решение владельца 2026-12-16, класс D-07): у «QA scenarios» Overview говорил «1 offer is priced below break-even» под «What needs
 * action?», а строка состояния — «Nothing needs attention» по этой причине (она её не считала). Карточка 1 — строка 1: через HTTP, как браузер,
 * строка состояния называет цену ниже безубыточности, её ссылка — ровно выборка фильтра Money, и карточка «What needs action?» — те же строки
 */
test('step 216: QA scenarios — the status line counts the offer below break-even; card 1 of Overview is line 1', async () => {
  const get = async <T,>(path: string) => fetch(`${origin}/api/worlds/${encodeURIComponent(worldId)}/${path}`, { headers: { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' } })
    .then((r) => r.json()) as Promise<T>;
  const line = await get<{ attention: { count: number; reasons: Array<{ code: string; count: number; text: string; target: string[] }> } }>('status?locale=en');
  const reason = line.attention.reasons.find((r) => r.code === 'BELOW_BREAK_EVEN');
  assert.deepEqual(reason && [reason.count, reason.target], [1, ['products', 'attention', 'BELOW_BREAK_EVEN']],
    `step 216: the status line names the offer below break-even — ${line.attention.reasons.map((r) => r.text).join(' | ')}`);
  // Одно правило с фильтром Money: ссылка строки — те же предложения, что «Money: Below break-even»
  assert.equal(refs(await offers({ attention: 'BELOW_BREAK_EVEN' })), refs(await offers({ money: 'BELOW_BREAK_EVEN' })), 'the same offers as the Money filter');
  // Шаг R2 (трек R): карточка 1 — «Needs you»; шаги чеклиста тени (без числа) — не причины строки, сверяются пункты с числом
  const overview = await get<{ needs: { items: Array<{ text: string; count: number | null }> } }>('overview?period=24h&locale=en');
  assert.deepEqual(overview.needs.items.filter((x) => x.count !== null).map((x) => [x.text, x.count]), line.attention.reasons.map((r) => [r.text, r.count]), 'card 1 of Overview is line 1');
});

/**
 * Шаг 196.4 (E1.11, E1.12, E1.13, E1.16): на QA-A не было ни одного предложения без стратегии, ниже безубыточности и без Buy Box — положительный
 * случай этих фильтров проверить было нечем. Ожидаемое — из требований: чеклист готовности и фильтр Setup (шаг 170: стратегии нет; минимума
 * или максимума нет [Р-43]), финансовые исключения (шаг 171: распродажа [Р-227]; цена ниже безубыточности — не в распродаже), держатель
 * Buy Box (Р-230: «No Buy Box» — канал назвал, что Buy Box нет ни у кого; «You» — Buy Box у нас)
 */
test('step 196.4 (E1.11, E1.12, E1.13): Setup, Money and Buy Box holder filters each find exactly the offers of their state', async () => {
  const k = QA_SCENARIO_PRODUCTS;
  const fact = {
    NO_STRATEGY: refs(await offers({ setup: 'NO_STRATEGY' })),
    NO_BOUNDS: refs(await offers({ setup: 'NO_BOUNDS' })),
    CLEARANCE: refs(await offers({ money: 'CLEARANCE' })),
    BELOW_BREAK_EVEN: refs(await offers({ money: 'BELOW_BREAK_EVEN' })),
    NONE: refs(await offers({ holder: 'NONE', bb: '1' })),
    SELF: refs(await offers({ holder: 'SELF', bb: '1' })),
  };
  assert.deepEqual(fact, {
    NO_STRATEGY: asin(k.noStrategy), NO_BOUNDS: asin(k.noBounds), CLEARANCE: asin(1), BELOW_BREAK_EVEN: asin(k.belowBreakEven),
    NONE: asin(k.noBuyBox), SELF: asin(k.soleSeller),
  }, 'step 196.4: each Setup, Money and holder filter finds exactly its scenario offer');
});

test('step 196.4 (E1.16): every Offers filter value has at least one matching and one non-matching offer', async () => {
  const total = (await offers()).counts.total;
  assert.equal(total, QA_MAIN_ACCOUNT_OFFERS + QA_STOPPED_ACCOUNT_OFFERS, 'the catalog of the QA scenarios workspace');
  const values: Array<[string, string]> = [
    ...['ON', 'OFF'].map((v) => ['pricing', v] as [string, string]),
    ...['ANY', 'NO_UNIT_COST', 'AUTOMATED_PRICING', 'CHANNEL_BOUNDS', 'NOT_BUYABLE', 'TURNED_OFF', 'BELOW_BREAK_EVEN'].map((v) => ['attention', v] as [string, string]),
    ...['NO_STRATEGY', 'NO_BOUNDS'].map((v) => ['setup', v] as [string, string]),
    ...['CLEARANCE', 'BELOW_BREAK_EVEN'].map((v) => ['money', v] as [string, string]),
    ...['SELF', 'OTHER', 'NONE', 'UNKNOWN', 'NO_DATA'].map((v) => ['holder', v] as [string, string]),
  ];
  const oneSided: string[] = [];
  for (const [key, value] of values) {
    const n = (await offers({ [key]: value, bb: '1' })).counts.total;
    if (n === 0 || n === total) oneSided.push(`${key}=${value}: ${n} of ${total}`);
  }
  // Факт строкой: список фильтров, у которых нет подходящего или нет неподходящего предложения
  assert.equal(oneSided.join('; '), '', 'step 196.4 (E1.16): every filter value has a matching and a non-matching offer');
});
