import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { StopView } from '@repracer/console-model';
import { pgStandJoinAs, pgStandJoinMember, pgStandUsers, STAND_ACCOUNTS, STAND_AUDIENCE, STAND_EMAILS, STAND_ISSUER, STAND_PEOPLE } from '@repracer/contract-tests/stand';
import { createAuthenticator, staticJwks } from '@repracer/identity';
import { PgIdentityDirectory } from '@repracer/identity/pg';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import { PgChannelConnectStore } from '@repracer/pricing-store-pg';
import { createIsolatedDatabase, type IsolatedDatabase } from '../../../packages/pricing-store-pg/test/isolated-db.ts';
import { readOnlyConnections } from '../server/connect.ts';
import { startDemoWorld, type RunningDemoWorld } from '../server/demo-world.ts';
import { DEMO_SELLERS, startDemoSellers, type RunningDemoSellers } from '../server/demo-sellers.ts';
import { createStandApi, createStandServer } from '../server/stand-server.ts';

/**
 * Шаг 195 (P0 передачи QA, пп. 3, 6 и 12): прямые HTTP-запросы в обход интерфейса — на PostgreSQL, тем же HTTP-слоем, что у стенда
 * показа [Р-136, Р-142]. Требование — из письма, а не из кода: «прямой запрос к API не обходит защиту — без входа, без второго
 * фактора, без членства, с идентификатором чужого пространства, по предложению под остановкой». У каждого отказа — своя причина
 * (код ответа) и неизменная база; у каждого — положительный контроль тем же маршрутом, чтобы отказ не был тавтологией [Р-94].
 *
 * Мир: демо США (владелец стенда — владелец) и лёгкий продавец «Blue Ridge Trading» (владелец стенда — менеджер; менеджер демо в нём
 * не состоит). Данные синтетические.
 */

let db: IsolatedDatabase;
let demo: RunningDemoWorld;
let sellers: RunningDemoSellers;
let server: Server;
let origin = '';
const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });

type Auth = string | null;
const account = (role: 'OWNER' | 'MANAGER') => STAND_ACCOUNTS.find((a) => a.role === role)!;
/** Токен стенда: `otp` — второй фактор (как у входа поставщика), без него — вход одним паролем */
const token = (role: 'OWNER' | 'MANAGER', amr: string[]): string =>
  issuer.token(account(role).subject, { email: account(role).email, amr, extra: { name: account(role).displayName } });

async function call<T = unknown>(auth: Auth, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; code: string | null; body: T }> {
  const r = await fetch(`${origin}${path}`, {
    method,
    headers: { cookie: 'repracer_locale=en', ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  const parsed = (text ? JSON.parse(text) : null) as T & { error?: { code?: string } };
  return { status: r.status, code: parsed?.error?.code ?? null, body: parsed };
}
const api = (worldId: string, ...parts: string[]) => `/api/worlds/${[worldId, ...parts].map(encodeURIComponent).join('/')}`;
const outcome = (r: { status: number; code: string | null }) => `${r.status} ${r.code ?? ''}`.trim();

/** Состояние пространства, которое меняют маршруты записи: смотрит суперпользователь стенда — мимо RLS и мимо консоли */
async function stateOf(tenantId: string): Promise<Record<string, unknown>> {
  const [r] = await db.rows<Record<string, unknown>>(
    `SELECT (SELECT count(*) FROM tenant_data.price_stop WHERE tenant_id = $1)::int AS stops,
            (SELECT count(*) FROM tenant_data.price_stop WHERE tenant_id = $1 AND released_at IS NULL)::int AS active_stops,
            (SELECT count(*) FROM tenant_data.channel_write_mode_change WHERE tenant_id = $1)::int AS mode_changes,
            (SELECT string_agg(write_mode, ',' ORDER BY channel_account_id) FROM tenant_data.channel_account WHERE tenant_id = $1) AS modes,
            (SELECT count(*) FROM tenant_data.offer_pricing_switch WHERE tenant_id = $1)::int AS pricing_switches,
            (SELECT count(*) FROM tenant_data.clearance_change WHERE tenant_id = $1)::int AS clearance_changes,
            (SELECT count(*) FROM tenant_data.cost_profile WHERE tenant_id = $1)::int AS cost_versions`, [tenantId]);
  return r!;
}
/**
 * Включённое предложение канала. Шаг 196.1: прежде — «первое по идентификатору» среди всех, а идентификатор случаен; у демо США среди
 * предложений amazon.com есть невключённые (новые, правило умолчания назначает, но не включает, Р-228), и выключение отвечало 409 —
 * полный прогон шага 195.3 краснел на `fast (2/3)`. Тесту нужно включённое — оно и выбирается
 */
async function priceScopeOf(tenantId: string, channel: string): Promise<{ writeScopeId: string; channelAccountId: string; externalAccountId: string }> {
  const [r] = await db.rows<{ write_scope_id: string; channel_account_id: string; external_account_id: string }>(
    `SELECT s.write_scope_id, a.channel_account_id, a.external_account_id
       FROM tenant_data.write_scope s JOIN tenant_data.channel_account a ON a.tenant_id = s.tenant_id AND a.channel_account_id = s.channel_account_id
      WHERE s.tenant_id = $1 AND s.field = 'PRICE' AND a.channel = $2 AND s.pricing_mode = 'ENGINE' AND s.status = 'ACTIVE'
      ORDER BY s.write_scope_id LIMIT 1`, [tenantId, channel]);
  assert.ok(r, `the ${channel} account of the world has an enabled price write scope`);
  return { writeScopeId: r.write_scope_id, channelAccountId: r.channel_account_id, externalAccountId: r.external_account_id };
}

before(async () => {
  db = await createIsolatedDatabase('directapi195');
  const admin = db.pool('svc_admin', 4);
  const directory = new PgIdentityDirectory(db.pool('svc_authenticator', 2) as never);
  const memberUsers = await pgStandUsers(directory, db.pool('svc_onboarding', 1));
  const pools = (n: number) => ({
    app: db.pool('svc_app', 2 * n), admin, provisioning: db.pool('svc_provisioning', 1), dispatcher: db.pool('svc_dispatcher', n),
    scheduler: db.pool('svc_scheduler', n), exporter: db.pool('svc_exporter', 1), stock: db.pool('svc_stock', 1), bulkWorker: db.pool('svc_bulk_worker', 1),
  });
  const urls = { admin: db.url('svc_admin'), bulk_worker: db.url('svc_bulk_worker'), stock: db.url('svc_stock') };
  demo = await startDemoWorld({
    pools: pools(2), pgUrl: db.url('svc_app'), pgUrlsByRole: urls, tag: 1951, memberUsers, memberEmails: STAND_EMAILS, market: 'us', usPressDays: 0,
    joinMember: pgStandJoinMember(admin, directory), log: () => undefined,
  });
  const owner = account('OWNER');
  sellers = await startDemoSellers({
    pools: pools(1), pgUrl: db.url('svc_app'), pgUrlsByRole: urls, tag: 1952, standOwnerUserId: memberUsers[owner.membershipAlias]!, standOwnerEmail: owner.email,
    joinAs: pgStandJoinAs(admin, directory, owner.membershipAlias), pressDays: 1, locale: 'en', log: () => undefined, specs: [DEMO_SELLERS[0]!],
  });
  const handle = createStandApi([demo.world, ...sellers.worlds], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory }),
    simulator: { token: (a: (typeof STAND_ACCOUNTS)[number]) => issuer.token(a.subject, { email: a.email, amr: ['pwd', 'otp'], extra: { name: a.displayName } }), expiresInSeconds: 3600 },
  }, { connect: () => readOnlyConnections(new PgChannelConnectStore(admin)), market: 'us', people: { ...STAND_PEOPLE, ...sellers.people } });
  server = createStandServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  demo?.stop();
  sellers?.stop();
  server?.close();
  await db?.drop();
});

test('step 195 (P0, item 12): without a sign-in every write route is refused 401 and nothing changes in the database', async () => {
  const world = demo.world.id;
  const amazon = await priceScopeOf(demo.tenantId, 'AMAZON');
  const before = await stateOf(demo.tenantId);
  const routes: Array<[string, unknown]> = [
    [api(world, 'stop'), { target: { kind: 'TENANT' }, note: 'Anonymous request without a sign-in', confirmed: true }],
    [api(world, 'stops', '00000000-0000-0000-0000-000000000001', 'resume'), { note: 'Anonymous request without a sign-in', confirmed: true }],
    [api(world, 'shadow', 'mode'), { channelAccountId: amazon.channelAccountId, toMode: 'LIVE', typedConfirmation: amazon.externalAccountId }],
    [api(world, 'scopes', amazon.writeScopeId, 'disable'), {}],
    [api(world, 'scopes', amazon.writeScopeId, 'enable'), { acknowledgeWarnings: true }],
    // Шаг 196.1 (D-04): снятие блока предложения — тот же отказ без входа
    [api(world, 'scopes', amazon.writeScopeId, 'resume'), {}],
    [api(world, 'bounds', amazon.writeScopeId, 'clearance'), { floorMinor: 100, acknowledged: true, note: 'Anonymous clearance', endsAt: null }],
    [api(world, 'bounds', amazon.writeScopeId, 'cost'), { unitCost: '1.00' }],
  ];
  const anonymous = await Promise.all(routes.map(async ([path, body]) => `${path.split('/').slice(4).join('/')}: ${outcome(await call(null, 'POST', path, body))}`));
  assert.deepEqual(anonymous.filter((x) => !/: 401 UNAUTHENTICATED$/.test(x)), [], 'every write route refuses a request without a sign-in');
  assert.equal(outcome(await call(null, 'GET', api(world, 'products'))), '401 UNAUTHENTICATED', 'and reading the offers too');
  assert.deepEqual(await stateOf(demo.tenantId), before, 'nothing changed in the database');
  // Положительный контроль: тот же маршрут со входом отвечает по существу — отказ выше дала проверка входа, а не адрес
  assert.equal((await call(token('OWNER', ['pwd', 'otp']), 'GET', api(world, 'products'))).status, 200);
});

test('step 195 (P0, items 3 and 12): with a password only the owner may stop, but resumes no stop, enables no clearance and switches nothing to live', async () => {
  const world = demo.world.id;
  const password = token('OWNER', ['pwd']);
  const twoFactor = token('OWNER', ['pwd', 'otp']);
  const amazon = await priceScopeOf(demo.tenantId, 'AMAZON');
  const ebay = await priceScopeOf(demo.tenantId, 'EBAY');
  const note = 'Synthetic stop to check the direct requests';
  // Р-257: остановка — без второго фактора (безопасное направление), снятие — только с ним
  for (const target of [{ kind: 'TENANT' }, { kind: 'STOREFRONT', channelAccountId: amazon.channelAccountId, marketplace: 'ATVPDKIKX0DER' },
    { kind: 'CHANNEL_ACCOUNT', channelAccountId: ebay.channelAccountId }]) {
    const r = await call(password, 'POST', api(world, 'stop'), { target, note, confirmed: true });
    assert.equal(r.status, 200, `${target.kind}: a stop needs no second factor — ${JSON.stringify(r.body)}`);
  }
  const stops = (await call<StopView>(password, 'GET', api(world, 'stop'))).body.stops.active;
  assert.deepEqual(stops.map((s) => s.scope).sort(), ['CHANNEL_ACCOUNT', 'STOREFRONT', 'TENANT']);
  const stopped = await stateOf(demo.tenantId);
  assert.equal(stopped.active_stops, 3);

  const refused: string[] = [];
  for (const s of stops) refused.push(`resume ${s.scope}: ${outcome(await call(password, 'POST', api(world, 'stops', s.stopId, 'resume'), { note: 'Resume with a password only', confirmed: true }))}`);
  refused.push(`clearance: ${outcome(await call(password, 'POST', api(world, 'bounds', amazon.writeScopeId, 'clearance'), { floorMinor: 100, acknowledged: true, note: 'Clearance with a password only', endsAt: null }))}`);
  refused.push(`live: ${outcome(await call(password, 'POST', api(world, 'shadow', 'mode'), { channelAccountId: amazon.channelAccountId, toMode: 'LIVE', typedConfirmation: amazon.externalAccountId }))}`);
  assert.equal(refused.length, 5);
  assert.deepEqual(refused, refused.map((r) => r.replace(/: .*$/, ': 403 MFA_REQUIRED')),
    'without a second factor every resume, clearance and live switch is refused for that reason');
  assert.deepEqual(await stateOf(demo.tenantId), stopped, 'the database is unchanged: the stops are active, no clearance, the account stays in shadow');

  // Предложение под остановкой: выключение и включение автоцены и ввод себестоимости разрешены, но остановку не снимают
  assert.equal((await call(password, 'POST', api(world, 'scopes', amazon.writeScopeId, 'disable'), { note: 'Off while stopped' })).status, 200);
  assert.equal((await call(password, 'POST', api(world, 'scopes', amazon.writeScopeId, 'enable'), { acknowledgeWarnings: true })).status, 200);
  assert.equal((await stateOf(demo.tenantId)).active_stops, 3, 'switching the offer of a stopped storefront off and on releases no stop');

  // Положительный контроль: те же запросы со вторым фактором проходят проверку второго фактора
  for (const s of stops) assert.equal((await call(twoFactor, 'POST', api(world, 'stops', s.stopId, 'resume'), { note: 'Resume with the second factor', confirmed: true })).status, 200, s.scope);
  assert.equal((await stateOf(demo.tenantId)).active_stops, 0);
  const live = await call(twoFactor, 'POST', api(world, 'shadow', 'mode'), { channelAccountId: amazon.channelAccountId, toMode: 'LIVE', typedConfirmation: amazon.externalAccountId });
  assert.notEqual(live.code, 'MFA_REQUIRED', `with the second factor the live switch is decided on its merits: ${outcome(live)}`);
  if (live.status === 200) assert.equal((await call(twoFactor, 'POST', api(world, 'shadow', 'mode'), { channelAccountId: amazon.channelAccountId, toMode: 'SHADOW' })).status, 200);
});

test('step 195 (P0, items 6 and 12): another workspace is not reachable — not by its address, not by its identifiers inside your own workspace', async () => {
  const mine = demo.world.id;
  const seller = sellers.worlds[0]!;
  const theirs = await priceScopeOf(seller.tenantId, 'AMAZON');
  const outsider = token('MANAGER', ['pwd', 'otp']);
  const owner = token('OWNER', ['pwd', 'otp']);
  const note = 'Synthetic request into another workspace';

  // Положительный контроль членства: владелец стенда — менеджер «Blue Ridge Trading» — ставит там остановку и видит её
  assert.equal((await call(owner, 'POST', api(seller.id, 'stop'), { target: { kind: 'TENANT' }, note, confirmed: true })).status, 200);
  const theirStop = (await call<StopView>(owner, 'GET', api(seller.id, 'stop'))).body.stops.active[0]!;
  const before = await stateOf(seller.tenantId);
  assert.equal(before.active_stops, 1);

  // 1. Менеджер демо в «Blue Ridge Trading» не состоит: адрес чужого пространства — 404 на чтение и на каждую запись
  const byAddress = [
    ['GET products', await call(outsider, 'GET', api(seller.id, 'products'))],
    ['stop', await call(outsider, 'POST', api(seller.id, 'stop'), { target: { kind: 'TENANT' }, note, confirmed: true })],
    ['resume', await call(outsider, 'POST', api(seller.id, 'stops', theirStop.stopId, 'resume'), { note, confirmed: true })],
    ['live', await call(outsider, 'POST', api(seller.id, 'shadow', 'mode'), { channelAccountId: theirs.channelAccountId, toMode: 'LIVE', typedConfirmation: theirs.externalAccountId })],
    ['disable', await call(outsider, 'POST', api(seller.id, 'scopes', theirs.writeScopeId, 'disable'), {})],
    ['resume offer', await call(outsider, 'POST', api(seller.id, 'scopes', theirs.writeScopeId, 'resume'), {})],
    ['clearance', await call(outsider, 'POST', api(seller.id, 'bounds', theirs.writeScopeId, 'clearance'), { floorMinor: 100, acknowledged: true, note, endsAt: null })],
    ['cost', await call(outsider, 'POST', api(seller.id, 'bounds', theirs.writeScopeId, 'cost'), { unitCost: '1.00' })],
  ] as const;
  assert.deepEqual(byAddress.map(([what, r]) => `${what}: ${outcome(r)}`), byAddress.map(([what]) => `${what}: 404 WORLD_NOT_FOUND`));

  // 2. Идентификаторы чужого пространства внутри своего: владелец демо подставляет предложение, аккаунт и остановку «Blue Ridge»
  const byIdentifier = [
    ['resume their stop', await call(owner, 'POST', api(mine, 'stops', theirStop.stopId, 'resume'), { note, confirmed: true }), /^404 NOT_ACTIVE$/],
    ['stop their account', await call(owner, 'POST', api(mine, 'stop'), { target: { kind: 'CHANNEL_ACCOUNT', channelAccountId: theirs.channelAccountId }, note, confirmed: true }), /^400 BAD_TARGET$/],
    ['live for their account', await call(owner, 'POST', api(mine, 'shadow', 'mode'), { channelAccountId: theirs.channelAccountId, toMode: 'LIVE', typedConfirmation: theirs.externalAccountId }), /^403 FORBIDDEN$/],
    ['disable their offer', await call(owner, 'POST', api(mine, 'scopes', theirs.writeScopeId, 'disable'), {}), /^404 SCOPE_NOT_FOUND$/],
    ['resume their offer', await call(owner, 'POST', api(mine, 'scopes', theirs.writeScopeId, 'resume'), {}), /^404 SCOPE_NOT_FOUND$/],
    ['clearance on their offer', await call(owner, 'POST', api(mine, 'bounds', theirs.writeScopeId, 'clearance'), { floorMinor: 100, acknowledged: true, note, endsAt: null }), /^404 SCOPE_NOT_FOUND$/],
    ['cost of their offer', await call(owner, 'POST', api(mine, 'bounds', theirs.writeScopeId, 'cost'), { unitCost: '1.00' }), /^404 SCOPE_NOT_FOUND$/],
  ] as const;
  assert.deepEqual(byIdentifier.filter(([, r, expected]) => !expected.test(outcome(r))).map(([what, r]) => `${what}: ${outcome(r)}`), [],
    'an identifier of another workspace is unknown inside your own');
  assert.deepEqual(await stateOf(seller.tenantId), before, 'the other workspace is unchanged: its stop is active, its account is in shadow, its offer and costs are untouched');

  // Своя остановка снимается своим членом — путь существует, отказы выше были об адресе и о членстве
  assert.equal((await call(owner, 'POST', api(seller.id, 'stops', theirStop.stopId, 'resume'), { note: 'Resume by a member with the second factor', confirmed: true })).status, 200);
  assert.equal((await stateOf(seller.tenantId)).active_stops, 0);
});
