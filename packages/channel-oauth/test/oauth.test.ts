import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  amazonLwa, classifyTokenError, ebayOAuth, ephemeralKeyring, ephemeralKeyringFiles, exchangeCode, loadKeyring, newState, openToken,
  redactSecrets, refreshAccess, sealToken, stateDigest,
} from '../src/index.ts';
import { ModelOAuthProvider } from '../src/model.ts';

/**
 * Р-175…Р-177 (шаг 43): OAuth каналов на модели поставщика. Проверяется поведение: адрес согласия собран по снимку,
 * код одноразовый и живёт пять минут, отзыв продавцом становится классом REVOKED, сломанные ключи приложения — PLATFORM,
 * а шифротекст не открывается чужим аккаунтом. Данные синтетические.
 */

const REDIRECT = 'https://console.example.invalid/connect/callback';
const clock = { ms: Date.parse('2026-09-26T10:00:00Z') };
const now = () => clock.ms;

const LOGIN = 'https://console.example.invalid/connect/amazon/login';
const amazonModel = () => new ModelOAuthProvider({ channel: 'AMAZON', clientId: 'amzn1.application-oa2-client.synthetic', clientSecret: 'synthetic-secret', redirectUri: REDIRECT, loginUri: LOGIN, now });
const amazon = (draft = true) => amazonLwa({ applicationId: 'amzn1.sellerapps.app.synthetic', clientId: 'amzn1.application-oa2-client.synthetic', clientSecret: 'synthetic-secret', redirectUri: REDIRECT, draft });

/**
 * Шаг 125 (П6): поток Amazon с сайта целиком (website-authorization-workflow, шаги 4–10) — согласие, log-in URI консоли, возврат на
 * `amazon_callback_uri`, redirect URI с кодом. `state` консоль берёт из адреса согласия, как SPA из ответа «Connect»
 */
function authorize(model: ModelOAuthProvider, consentUrl: string, seller: string, provider = amazon()): URL {
  const login = new URL(model.approve(consentUrl, seller));
  const next = provider.continueFromLogin!(Object.fromEntries(login.searchParams), new URL(consentUrl).searchParams.get('state')!);
  assert.equal(next.kind, 'CONTINUE', JSON.stringify(next));
  return new URL(model.confirm(next.kind === 'CONTINUE' ? next.url : ''));
}

test('Р-175: адрес согласия Amazon — Seller Central витрины, application_id, state и version=beta для черновика', () => {
  const de = new URL(amazon(true).consentUrl({ state: 's1', marketplaces: ['A1PA6795UKMFR9'] }));
  assert.equal(de.origin, 'https://sellercentral-europe.amazon.com', 'Германия — европейский Seller Central (seller-central-urls)');
  assert.equal(de.pathname, '/apps/authorize/consent');
  assert.equal(de.searchParams.get('application_id'), 'amzn1.sellerapps.app.synthetic');
  assert.equal(de.searchParams.get('state'), 's1');
  assert.equal(de.searchParams.get('version'), 'beta', 'приложение в состоянии Draft согласуется с version=beta');
  const us = new URL(amazon(false).consentUrl({ state: 's2', marketplaces: ['ATVPDKIKX0DER'] }));
  assert.equal(us.origin, 'https://sellercentral.amazon.com');
  assert.equal(us.searchParams.get('version'), null, 'опубликованное приложение — без version=beta');
  assert.throws(() => amazon().consentUrl({ state: 's', marketplaces: ['A1PA6795UKMFR9', 'ATVPDKIKX0DER'] }), /MARKETPLACES_UNSUPPORTED/,
    'витрины двух регионов одним согласием не авторизовать');
  assert.throws(() => amazon().consentUrl({ state: 's', marketplaces: ['UNKNOWN'] }), /MARKETPLACES_UNSUPPORTED/);
});

test('Р-175: поток Amazon на модели — согласие, обмен кода, refresh; код одноразовый', async () => {
  const model = amazonModel();
  const { state } = newState();
  const back = authorize(model, amazon().consentUrl({ state, marketplaces: ['A1PA6795UKMFR9'] }), 'A3SYNTHSELLER');
  const cb = amazon().parseCallback(Object.fromEntries(back.searchParams));
  assert.equal(cb.kind, 'CODE');
  assert.ok(cb.kind === 'CODE');
  assert.equal(cb.state, state, 'state вернулся тот же — его сверит база по отпечатку');
  assert.equal(cb.sellerId, 'A3SYNTHSELLER', 'selling_partner_id приходит с кодом');
  const tokens = await exchangeCode(amazon(), cb.code, model.fetch);
  assert.ok(tokens.ok && tokens.refreshToken?.startsWith('Atzr|'), 'refresh-токен получен');
  const again = await exchangeCode(amazon(), cb.code, model.fetch);
  assert.deepEqual(again.ok ? 'ok' : [again.failure, again.code], ['REVOKED', 'invalid_grant'], 'второй обмен того же кода — отказ');
  assert.ok(tokens.ok);
  const fresh = await refreshAccess(amazon(), tokens.refreshToken!, model.fetch);
  assert.ok(fresh.ok && fresh.accessToken.startsWith('Atza|'), 'refresh даёт новый access-токен');
});

test('Р-175: код согласия живёт пять минут (website-authorization-workflow)', async () => {
  const model = amazonModel();
  const back = authorize(model, amazon().consentUrl({ state: 'late', marketplaces: ['A1PA6795UKMFR9'] }), 'A3LATE');
  clock.ms += 5 * 60_000 + 1000;
  const r = await exchangeCode(amazon(), back.searchParams.get('spapi_oauth_code')!, model.fetch);
  assert.deepEqual(r.ok ? 'ok' : r.code, 'invalid_grant', 'код старше пяти минут не меняется на токены');
});

test('Р-177: отзыв продавцом — класс REVOKED; сломанные ключи приложения — PLATFORM, а не «продавец отозвал»', async () => {
  const model = amazonModel();
  const back = authorize(model, amazon().consentUrl({ state: 'r', marketplaces: ['A1PA6795UKMFR9'] }), 'A3REVOKER');
  const tokens = await exchangeCode(amazon(), back.searchParams.get('spapi_oauth_code')!, model.fetch);
  assert.ok(tokens.ok);
  model.breakPlatformCredentials();
  const platform = await refreshAccess(amazon(), tokens.refreshToken!, model.fetch);
  assert.deepEqual(platform.ok ? 'ok' : platform.failure, 'PLATFORM', 'наши ключи сломаны — это не отзыв продавцом');
  model.breakPlatformCredentials(false);
  model.revoke('A3REVOKER');
  const revoked = await refreshAccess(amazon(), tokens.refreshToken!, model.fetch);
  assert.deepEqual(revoked.ok ? 'ok' : [revoked.failure, revoked.code], ['REVOKED', 'invalid_grant']);
  const network = await refreshAccess(amazon(), tokens.refreshToken!, async () => { throw new Error('ECONNRESET'); });
  assert.deepEqual(network.ok ? 'ok' : [network.failure, network.code], ['TRANSIENT', 'NETWORK'], 'сеть — не отзыв');
  assert.equal(classifyTokenError(400, 'something_new'), 'TRANSIENT', 'непонятный отказ — не отзыв: остановить продавцу канал из-за нашей неосведомлённости нельзя');
});

test('Р-175: поток eBay по официальному клиенту — Basic, scope, redirect_uri; готов к песочнице', async () => {
  const cfg = { environment: 'SANDBOX' as const, clientId: 'Synthetic-App-SBX', clientSecret: 'SBX-secret', redirectUri: REDIRECT, scopes: ['https://api.ebay.com/oauth/api_scope/sell.inventory'] };
  const consent = new URL(ebayOAuth(cfg).consentUrl({ state: 'e1', marketplaces: ['EBAY_DE'] }));
  assert.equal(consent.origin + consent.pathname, 'https://auth.sandbox.ebay.com/oauth2/authorize', 'песочница — auth.sandbox.ebay.com (src/constants.js)');
  assert.equal(consent.searchParams.get('response_type'), 'code');
  assert.equal(consent.searchParams.get('scope'), 'https://api.ebay.com/oauth/api_scope/sell.inventory');
  const req = ebayOAuth(cfg).tokenRequest({ kind: 'CODE', code: 'c' });
  assert.equal(req.url, 'https://api.sandbox.ebay.com/identity/v1/oauth2/token');
  assert.equal(req.headers.authorization, `Basic ${Buffer.from('Synthetic-App-SBX:SBX-secret').toString('base64')}`);
  assert.ok(!req.body.includes('SBX-secret'), 'секрет приложения eBay идёт заголовком, а не телом');
  assert.throws(() => ebayOAuth({ ...cfg, scopes: [] }), /EBAY_SCOPES_REQUIRED/, 'без scope eBay согласия не спросит (E-08)');

  const model = new ModelOAuthProvider({ channel: 'EBAY', clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: REDIRECT, now });
  const provider = ebayOAuth({ ...cfg, endpoints: { authorize: 'https://auth.sandbox.ebay.com/oauth2/authorize', token: 'model://token' } });
  const back = new URL(model.approve(provider.consentUrl({ state: 'e2', marketplaces: [] }), 'ebay-seller'));
  const cb = provider.parseCallback(Object.fromEntries(back.searchParams));
  assert.ok(cb.kind === 'CODE');
  const tokens = await exchangeCode(provider, cb.code, model.fetch);
  assert.ok(tokens.ok && tokens.refreshToken?.startsWith('v^1.1#'), 'refresh-токен eBay получен');
  model.revoke('ebay-seller');
  const revoked = await refreshAccess(provider, tokens.refreshToken!, model.fetch);
  assert.deepEqual(revoked.ok ? 'ok' : revoked.failure, 'REVOKED');
  const denied = provider.parseCallback(Object.fromEntries(new URL(model.deny(provider.consentUrl({ state: 'e3', marketplaces: [] }))).searchParams));
  assert.deepEqual(denied, { kind: 'DENIED', state: 'e3', error: 'access_denied' }, 'отказ продавца на странице согласия назван');
});

test('шаг 47, E-10, E-11: модель eBay — возврат только code+state, срок refresh-токена в ответе, продавца называет Commerce Identity по токену доступа', async () => {
  const cfg = { environment: 'SANDBOX' as const, clientId: 'Synthetic-App-SBX', clientSecret: 'SBX-secret', redirectUri: REDIRECT, scopes: ['https://api.ebay.com/oauth/api_scope/commerce.identity.readonly'] };
  const model = new ModelOAuthProvider({ channel: 'EBAY', clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: REDIRECT, now });
  const provider = ebayOAuth({ ...cfg, endpoints: { authorize: 'https://auth.model.invalid/oauth2/authorize', token: 'https://api.model.invalid/identity/v1/oauth2/token', identity: 'https://apiz.model.invalid/commerce/identity/v1/user/' } });
  const back = new URL(model.approve(provider.consentUrl({ state: 'e47-state', marketplaces: ['EBAY_DE'] }), 'syn_ebay_seller_47'));
  assert.deepEqual([...back.searchParams.keys()].sort(), ['code', 'state'], 'eBay возвращает только code и state — продавца в возврате нет (E-11)');
  const cb = provider.parseCallback(Object.fromEntries(back.searchParams));
  assert.ok(cb.kind === 'CODE' && cb.sellerId === null);
  const tokens = await exchangeCode(provider, cb.code, model.fetch);
  assert.ok(tokens.ok, JSON.stringify(tokens));
  assert.equal(tokens.refreshExpiresIn, 47_304_000, 'срок refresh-токена — полем refresh_token_expires_in (E-10, песочница)');
  assert.equal(await provider.identifySeller!(tokens.accessToken, model.fetch), 'syn_ebay_seller_47', 'Commerce Identity называет продавца по токену доступа');
  assert.equal(await provider.identifySeller!('v^1.1#i^1#syn-access-forged', model.fetch), null, 'чужой токен продавца не называет');
  assert.equal(model.stats.identities, 1);
});

test('Р-177, шаг 221 [ADR-0078]: шифротекст не открывается чужим аккаунтом, другим ключом и после подмены; открытым ключом — только зашифровать', () => {
  const keyring = ephemeralKeyring('k1');
  const owner = { tenantId: 't1', channelAccountId: 'a1' };
  const sealed = sealToken(keyring, 'Atzr|synthetic-refresh', owner);
  assert.equal(openToken(keyring, sealed, owner), 'Atzr|synthetic-refresh');
  assert.ok(!sealed.ciphertext.toString('utf8').includes('Atzr'), 'в шифротексте нет открытого текста');
  assert.equal(sealed.ciphertext.length, 384 + 'Atzr|synthetic-refresh'.length, 'шифротекст = ключ данных под RSA-3072 (384 байта) ‖ токен под AES-GCM');
  assert.throws(() => openToken(keyring, sealed, { tenantId: 't1', channelAccountId: 'a2' }), /TAMPERED_OR_WRONG_ACCOUNT/,
    'токен одного аккаунта, переложенный в строку другого, не открывается (AAD)');
  const flip = (at: number) => ({ ...sealed, ciphertext: Buffer.from(sealed.ciphertext.map((b, i) => (i === at ? b ^ 1 : b))) });
  assert.throws(() => openToken(keyring, flip(0), owner), /TAMPERED/, 'подменённый ключ данных не открывается (OAEP)');
  assert.throws(() => openToken(keyring, flip(sealed.ciphertext.length - 1), owner), /TAMPERED/, 'подменённый шифротекст не открывается (метка GCM)');
  assert.throws(() => openToken(keyring, { ...sealed, authTag: sealed.authTag.subarray(0, 8) }, owner), /TAMPERED/, 'укороченная метка не принимается');
  // Другая пара под тем же именем (изменённое ожидание шага 221: прежде — другой симметричный ключ)
  const other = loadKeyring(ephemeralKeyringFiles('k1-other').privateText.replaceAll('"k1-other"', '"k1"'));
  assert.throws(() => openToken(other, sealed, owner), /TAMPERED/, 'другой ключ с тем же именем — отказ');
  // Консоль: только открытый ключ — шифрует, открыть не может
  const consoleRing = loadKeyring(ephemeralKeyringFiles('k1').publicText);
  assert.equal(consoleRing.privateKeys.size, 0);
  const fromConsole = sealToken(consoleRing, 'Atzr|syn-from-console', owner);
  assert.equal(openToken(keyring, fromConsole, owner), 'Atzr|syn-from-console', 'процесс канала открывает то, что зашифровала консоль');
  assert.throws(() => openToken(consoleRing, sealed, owner), (e: Error) => e.message === 'CREDENTIALS_NO_PRIVATE_KEY', 'консоль сохранённый токен не открывает');
  // Ротация: новый ключ текущий, старый остаётся в кольце, пока его токены не перешифрованы
  const files = (id: string) => JSON.parse(ephemeralKeyringFiles(id).privateText).keys[id] as string;
  const rotated = loadKeyring(JSON.stringify({ current: 'k2', keys: { k1: files('k1'), k2: files('k2') } }));
  assert.equal(openToken(rotated, sealed, owner), 'Atzr|synthetic-refresh', 'после смены ключа старые токены открываются своим key_id');
  assert.equal(sealToken(rotated, 'x', owner).keyId, 'k2', 'новые шифруются текущим ключом');
  assert.throws(() => openToken(loadKeyring(JSON.stringify({ current: 'k2', keys: { k2: files('k2') } })), sealed, owner), /KEY_UNKNOWN/, 'без старого ключа его токены не открываются');
  // Форма файла: прежнее симметричное кольцо, короткий RSA и смесь закрытых с открытыми — отказ; содержимое не повторяется
  assert.throws(() => loadKeyring(`{"current":"k1","keys":{"k1":"${Buffer.alloc(32, 7).toString('base64')}"}}`), /KEY_TYPE/, 'симметричное кольцо (ADR-0040) больше не принимается');
  const { privateKey: short } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => loadKeyring(JSON.stringify({ current: 'k1', keys: { k1: short.export({ type: 'pkcs8', format: 'pem' }) } })), /KEY_TYPE/, 'RSA короче 3072 бит — отказ');
  assert.throws(() => loadKeyring(JSON.stringify({ current: 'k1', keys: { k1: files('k1'), k2: JSON.parse(ephemeralKeyringFiles('k2').publicText).keys.k2 } })), /MIXED/, 'закрытые и открытые ключи в одном кольце — отказ');
  assert.throws(() => loadKeyring('not json'), (e: Error) => e.message === 'CREDENTIALS_KEYRING_UNREADABLE', 'ошибка не повторяет содержимое файла');
});

test('Р-177: state — случайный, в базу уходит только отпечаток', () => {
  const a = newState();
  const b = newState();
  assert.notEqual(a.state, b.state);
  assert.equal(a.stateSha256.length, 32);
  assert.deepEqual(stateDigest(a.state), a.stateSha256);
});

test('Р-177: маскирование журналов знает формы токенов и параметров', () => {
  const line = 'GET /connect/callback?state=x&spapi_oauth_code=ANCODE123&selling_partner_id=A3 token Atzr|syn-IQEBLzAtAhexample and v^1.1#i^1#r#abc';
  const out = redactSecrets(line);
  assert.ok(!out.includes('ANCODE123') && !out.includes('syn-IQEBLzAtAhexample') && !out.includes('#abc'), out);
  assert.ok(out.includes('selling_partner_id=A3'), 'идентификатор продавца не секрет и остаётся');
});

test('Р-177: проверка авторизаций — отзыв, поломка приложения и чужой ключ записываются своими исходами, токен наружу не уходит', async () => {
  const model = amazonModel();
  const keyring = ephemeralKeyring('k-check');
  const issue = async (seller: string) => {
    const back = authorize(model, amazon().consentUrl({ state: seller, marketplaces: ['A1PA6795UKMFR9'] }), seller);
    const t = await exchangeCode(amazon(), back.searchParams.get('spapi_oauth_code')!, model.fetch);
    assert.ok(t.ok);
    return t.refreshToken!;
  };
  const rows = await Promise.all(['A3OK', 'A3GONE'].map(async (seller, i) => ({
    tenantId: 't1', channelAccountId: `a${i}`, channel: 'AMAZON', region: 'EU', credentialId: `c${i}`,
    sealed: sealToken(keyring, await issue(seller), { tenantId: 't1', channelAccountId: `a${i}` }),
  })));
  // Третья строка зашифрована ЧУЖИМ ключом (шаг 221: другая пара под тем же именем): это наша поломка, а не отзыв продавцом
  rows.push({ ...rows[0]!, channelAccountId: 'a2', credentialId: 'c2', sealed: sealToken(loadKeyring(ephemeralKeyringFiles('k-check-foreign').privateText.replaceAll('"k-check-foreign"', '"k-check"')), 'Atzr|syn-other', { tenantId: 't1', channelAccountId: 'a2' }) });
  model.revoke('A3GONE');
  const recorded: Array<[string, string, string | null]> = [];
  const logs: string[] = [];
  const { createAuthorizationChecker } = await import('../src/index.ts');
  const checker = createAuthorizationChecker({
    vault: { due: async () => rows, purgeSuperseded: async () => 0, recordCheck: async (_t, id, outcome, code) => { recorded.push([id, outcome, code]); return outcome; } },
    keyring, provider: () => amazon(), http: model.fetch, olderThanSeconds: 0, limit: 10, log: (e, f) => logs.push(JSON.stringify({ e, ...f })),
  });
  const out = await checker.check();
  // Отзыв записывается после прохода: сперва видно, не отказывают ли всем сразу (находка 7 ревью шага 43)
  assert.deepEqual(recorded, [['c0', 'OK', null], ['c2', 'PLATFORM', 'KEYRING'], ['c1', 'REVOKED', 'invalid_grant']]);
  assert.deepEqual([out.checked, out.ok, out.revoked, out.platform, out.keyringFailures], [3, 1, 1, 0, 1], 'чужой ключ — своя причина, не «ключи приложения»');
  const leaked = model.issuedTokens.filter((t) => logs.join('\n').includes(t) || JSON.stringify(out).includes(t));
  assert.deepEqual(leaked, [], 'токен не попадает ни в журнал, ни в итог проверки');
});

test('Р-177, находка 7 ревью шага 43: массовый invalid_grant — не отзыв продавцами, а подозрение на нашу поломку', async () => {
  const model = amazonModel();
  const keyring = ephemeralKeyring('k-mass');
  const rows: Array<{ tenantId: string; channelAccountId: string; channel: string; region: string; credentialId: string; sealed: ReturnType<typeof sealToken> }> = [];
  for (const seller of ['A3M1', 'A3M2', 'A3M3', 'A3M4']) {
    const back = authorize(model, amazon().consentUrl({ state: seller, marketplaces: ['A1PA6795UKMFR9'] }), seller);
    const t = await exchangeCode(amazon(), back.searchParams.get('spapi_oauth_code')!, model.fetch);
    assert.ok(t.ok);
    rows.push({ tenantId: 't1', channelAccountId: seller, channel: 'AMAZON', region: 'EU', credentialId: seller, sealed: sealToken(keyring, t.refreshToken!, { tenantId: 't1', channelAccountId: seller }) });
    model.revoke(seller);
  }
  const recorded: string[] = [];
  const { createAuthorizationChecker } = await import('../src/index.ts');
  const out = await createAuthorizationChecker({
    vault: { due: async () => rows, purgeSuperseded: async () => 0, recordCheck: async (_t, id, outcome, code) => { recorded.push(`${id}:${outcome}:${code}`); return outcome; } },
    keyring, provider: () => amazon(), http: model.fetch, olderThanSeconds: 0, limit: 10,
  }).check();
  assert.deepEqual([out.revoked, out.suspiciousRevocations], [0, 4], 'четыре отзыва из четырёх за проход — не отзыв');
  assert.ok(recorded.every((r) => r.endsWith(':TRANSIENT:SUSPICIOUS_MASS_INVALID_GRANT')), recorded.join(' '));
});

test('шаг 39, E-11 [песочница]: продавца eBay называет Commerce Identity API; сбой — «не знаем», а не чужой', async () => {
  const { ebayOAuth, EBAY_IDENTITY_URL } = await import('../src/providers.ts');
  const provider = ebayOAuth({ environment: 'SANDBOX', clientId: 'Syn-App-SBX', clientSecret: 'syn-secret', redirectUri: 'Syn-RuName', scopes: ['https://api.ebay.com/oauth/api_scope'] });
  const calls: string[] = [];
  const answer = (status: number, body: string) => async (url: string, init: { method: string; headers: Record<string, string> }) => {
    calls.push(`${init.method} ${url} ${init.headers.authorization}`);
    return { status, text: async () => body };
  };
  assert.equal(await provider.identifySeller!('syn-access', answer(200, '{"userId":"syn-ebay-user-1","username":"syn_seller"}')), 'syn-ebay-user-1');
  assert.deepEqual(calls, [`GET ${EBAY_IDENTITY_URL.SANDBOX} Bearer syn-access`], 'хост apiz., токен продавца');
  assert.equal(await provider.identifySeller!('syn-access', answer(404, '{"errors":[]}')), null);
  assert.equal(await provider.identifySeller!('syn-access', answer(200, 'not json')), null);
  assert.equal(await provider.identifySeller!('syn-access', answer(200, '{"username":"no-id"}')), null);
});

test('step 125 (П6): after consent Amazon sends the seller to the log-in URI with amazon_callback_uri, amazon_state, selling_partner_id and version=beta; the console continues to amazon_callback_uri with amazon_state, its state, redirect_uri and version=beta', async () => {
  const model = amazonModel();
  const { state } = newState();
  const consentUrl = amazon(true).consentUrl({ state, marketplaces: ['A1PA6795UKMFR9'] });
  // Шаг 5 потока: Amazon вызывает log-in URI — кода здесь ещё нет
  const login = new URL(model.approve(consentUrl, 'A3SYNTHLOGIN'));
  assert.equal(login.origin + login.pathname, LOGIN, 'Amazon calls the log-in URI of the app, not the redirect URI');
  assert.deepEqual([...login.searchParams.keys()].sort(), ['amazon_callback_uri', 'amazon_state', 'selling_partner_id', 'version']);
  assert.equal(login.searchParams.get('spapi_oauth_code'), null, 'no code before the app sends the seller back');
  assert.equal(login.searchParams.get('version'), 'beta', 'a Draft app — version=beta on the log-in URI');
  // Шаги 7–8: консоль проверяет запрос и отправляет продавца на amazon_callback_uri
  const next = amazon(true).continueFromLogin!(Object.fromEntries(login.searchParams), state);
  assert.ok(next.kind === 'CONTINUE', JSON.stringify(next));
  assert.equal(next.sellerId, 'A3SYNTHLOGIN', 'the log-in URI names the seller');
  const back = new URL(next.url);
  assert.equal(back.origin + back.pathname, 'https://sellercentral-europe.amazon.com/apps/authorize/confirm/amzn1.sellerapps.app.synthetic');
  assert.equal(back.searchParams.get('amazon_state'), login.searchParams.get('amazon_state'), 'amazon_state goes back as Amazon sent it');
  assert.equal(back.searchParams.get('state'), state, 'our state — the one of the consent address, its digest is in the database');
  assert.equal(back.searchParams.get('redirect_uri'), REDIRECT, 'redirect_uri named explicitly: the code exchange uses the same');
  assert.equal(back.searchParams.get('version'), 'beta');
  // Шаги 9–12: Amazon отправляет на redirect URI с кодом — и он меняется на токены
  const redirect = new URL(model.confirm(next.url));
  assert.equal(redirect.origin + redirect.pathname, REDIRECT);
  const cb = amazon().parseCallback(Object.fromEntries(redirect.searchParams));
  assert.ok(cb.kind === 'CODE' && cb.state === state && cb.sellerId === 'A3SYNTHLOGIN');
  const tokens = await exchangeCode(amazon(), cb.code, model.fetch);
  assert.ok(tokens.ok, 'the code of the log-in flow exchanges for tokens');
  // Модель строже страницы: amazon_state одноразовый
  assert.throws(() => model.confirm(next.url), /AMAZON_CONFIRM_REFUSED: AMAZON_STATE/);
  // Опубликованное приложение: version нет ни на log-in URI, ни в возврате
  const published = new URL(model.approve(amazon(false).consentUrl({ state, marketplaces: ['ATVPDKIKX0DER'] }), 'A3PUBLISHED'));
  assert.equal(published.searchParams.get('version'), null);
  const onward = amazon(false).continueFromLogin!(Object.fromEntries(published.searchParams), state);
  assert.ok(onward.kind === 'CONTINUE' && new URL(onward.url).searchParams.get('version') === null, JSON.stringify(onward));
  assert.equal(new URL(onward.url).origin, 'https://sellercentral.amazon.com');
});

test('step 125 (П6): the console continues only to the confirm address of its own app on an Amazon host — anything else is refused with a reason, not followed', () => {
  const app = 'amzn1.sellerapps.app.synthetic';
  const base = { amazon_state: 'amazon-state-125', selling_partner_id: 'A3SYNTH', version: 'beta' };
  const go = (callback: string | undefined, extra: Record<string, string> = {}, draft = true) =>
    amazon(draft).continueFromLogin!({ ...base, ...(callback === undefined ? {} : { amazon_callback_uri: callback }), ...extra }, 'our-state-0123456789abcdef');
  // Пример страницы — `https://amazon.com/apps/authorize/confirm/<application_id>`: хост amazon.com принимается так же, как Seller Central
  assert.equal(go(`https://amazon.com/apps/authorize/confirm/${app}`).kind, 'CONTINUE', 'the documented example');
  assert.equal(go(`https://sellercentral.amazon.com/apps/authorize/confirm/${app}`).kind, 'CONTINUE');
  const refused: Array<[string | undefined, string, Record<string, string>?, boolean?]> = [
    [undefined, 'NO_CALLBACK'],
    ['not a url', 'CALLBACK_NOT_AMAZON'],
    [`http://sellercentral.amazon.com/apps/authorize/confirm/${app}`, 'CALLBACK_NOT_AMAZON'],
    [`https://evil.example/apps/authorize/confirm/${app}`, 'CALLBACK_NOT_AMAZON'],
    [`https://amazon.com.evil.example/apps/authorize/confirm/${app}`, 'CALLBACK_NOT_AMAZON'],
    [`https://evilamazon.com/apps/authorize/confirm/${app}`, 'CALLBACK_NOT_AMAZON'],
    [`https://amazon.com@evil.example/apps/authorize/confirm/${app}`, 'CALLBACK_NOT_AMAZON'],
    [`https://user:pass@sellercentral.amazon.com/apps/authorize/confirm/${app}`, 'CALLBACK_NOT_AMAZON'],
    [`https://sellercentral.amazon.com:8443/apps/authorize/confirm/${app}`, 'CALLBACK_NOT_AMAZON'],
    [`https://sellercentral.amazon.com/apps/authorize/confirm/${app}#x`, 'CALLBACK_NOT_AMAZON'],
    ['https://sellercentral.amazon.com/apps/authorize/confirm/amzn1.sellerapps.app.someone-else', 'CALLBACK_OTHER_APP'],
    [`https://sellercentral.amazon.com/apps/authorize/confirm/${app}/more`, 'CALLBACK_OTHER_APP'],
    [`https://sellercentral.amazon.com/apps/authorize/consent?application_id=${app}`, 'CALLBACK_OTHER_APP'],
    [`https://sellercentral.amazon.com/apps/authorize/confirm/${app}`, 'NO_AMAZON_STATE', { amazon_state: '' }],
    [`https://sellercentral.amazon.com/apps/authorize/confirm/${app}`, 'VERSION_MISMATCH', { version: '' }],
    [`https://sellercentral.amazon.com/apps/authorize/confirm/${app}`, 'VERSION_MISMATCH', { version: 'gamma' }],
    [`https://sellercentral.amazon.com/apps/authorize/confirm/${app}`, 'VERSION_MISMATCH', {}, false],
  ];
  for (const [callback, reason, extra, draft] of refused) {
    const out = go(callback, extra, draft ?? true);
    assert.deepEqual(out.kind === 'REFUSED' ? out.reason : out.url, reason, `${callback} ${JSON.stringify(extra ?? {})} draft=${draft ?? true}`);
  }
});
