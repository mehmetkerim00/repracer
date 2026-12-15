import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

/**
 * Шаг 124 [Р-246…Р-248]: развёртывание пилота разбирается ДО сервера. Сервера у пилота ещё нет (покупается при запуске), поэтому проверяется то, что
 * проверяемо без него: compose пилота с примером настроек и файлами, которые делает deploy/pilot/secrets.sh, разбирается, а каждый процесс — консоль,
 * планировщик, исполнитель заданий и панель — принимает получившееся окружение своим загрузчиком конфигурации (отказ старта — здесь, а не на сервере).
 * И свойства пилота: промышленный профиль, без публичного демо, без брокера и диспетчера, база с паролями, наружу — ничего, ссылка приглашения — оператору.
 *
 * Данные синтетические. Нужен Docker CLI с compose (разбор файлов идёт без демона).
 */
const root = new URL('../../', import.meta.url).pathname;
let work = '';
let secrets = '';
type Volume = { type?: string; source?: string; target?: string; read_only?: boolean };
type Service = { environment?: Record<string, string | null>; ports?: unknown[]; image?: string; volumes?: Volume[] };
let services: Record<string, Service> = {};

before(() => {
  work = mkdtempSync(join(tmpdir(), 'repracer-pilot-deploy-'));
  secrets = join(work, 'pilot');
  writeFileSync(join(work, 'amazon-production.env'),
    'AMAZON_PRODUCTION_APP_ID=amzn1.sp.solution.syn-pilot-app\nAMAZON_PRODUCTION_LWA_CLIENT_ID=amzn1.application-oa2-client.syn-pilot\nAMAZON_PRODUCTION_LWA_CLIENT_SECRET=syn-lwa-secret\n');
  const made = spawnSync('bash', [join(root, 'deploy/pilot/secrets.sh')], {
    env: { PATH: process.env.PATH ?? '', HOME: work, REPRACER_PILOT_LOCAL_SECRETS: secrets, REPRACER_AMAZON_PRODUCTION_ENV: join(work, 'amazon-production.env') }, encoding: 'utf8' });
  assert.equal(made.status, 0, `${made.stdout}${made.stderr}`);
  writeFileSync(join(secrets, 'tunnel.env'), 'TUNNEL_TOKEN=syn-tunnel-token\n');
  // Шаг 129: адреса отметок кладёт scripts/setup-heartbeats.mjs --stand pilot — здесь синтетические
  for (const f of ['scheduler', 'console', 'operator', 'bulk', 'backup']) writeFileSync(join(secrets, `${f}_heartbeat_url`), `https://hc-ping.invalid/syn-${f}\n`);
  // Шаг 220: открытый ключ копий кладёт deploy/pilot/backup-key.sh до первой выкладки — здесь синтетический
  writeFileSync(join(secrets, 'backup_public_key.asc'), '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsyn\n-----END PGP PUBLIC KEY BLOCK-----\n');
  writeFileSync(join(work, 'build.env'), 'REPRACER_BUILD_SHA=0123456789abcdef0123456789abcdef01234567\nREPRACER_BUILD_AT=2026-11-14T12:00:00Z\n');
  const out = execFileSync('docker', ['compose', '-f', join(root, 'deploy/pilot/compose.yaml'), '--env-file', join(root, 'deploy/pilot/pilot.env.example'),
    '--env-file', join(secrets, 'amazon.env'), '--env-file', join(work, 'build.env'), '--profile', 'tools', 'config', '--format', 'json'],
  { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? work, REPRACER_SECRETS_DIR: secrets }, encoding: 'utf8' });
  services = (JSON.parse(out) as { services: Record<string, Service> }).services;
});
after(() => { if (work) rmSync(work, { recursive: true, force: true }); });

const envOf = (name: string): Record<string, string> => Object.fromEntries(Object.entries(services[name]?.environment ?? {}).map(([k, v]) => [k, String(v ?? '')]));
const read = (path: string) => readFileSync(path.replace('/run/secrets', secrets), 'utf8');

test('step 124 [Р-248], step 126: the pilot is the console, scheduler, task worker, operator panel, PostgreSQL with its daily copy, ClickHouse and the tunnel — no broker, no write dispatcher', () => {
  // Шаг 126: копия базы (backup) — всегда; вынос в R2 (backup-offsite) — под профилем r2, здесь его нет (scripts/test/pilot-backup.test.ts)
  // Шаг 129: отметки копий шлёт backup-heartbeat (в образе копии нет curl)
  assert.deepEqual(Object.keys(services).sort(), ['backup', 'backup-heartbeat', 'bulk-worker', 'clickhouse', 'cloudflared', 'console', 'operator', 'postgres', 'scheduler', 'tools']);
  // Наружу — ничего: базы без портов, процессы — только loopback (правило шага 54 смотрит и этот файл)
  assert.equal(services.postgres!.ports, undefined, 'the database publishes no port');
  assert.equal(services.clickhouse!.ports, undefined, 'ClickHouse publishes no port');
  assert.equal(envOf('postgres').POSTGRES_PASSWORD_FILE, '/run/secrets/postgres_password', 'the pilot database has passwords, not trust');
  assert.equal(envOf('postgres').POSTGRES_HOST_AUTH_METHOD, undefined);
});

test('step 124 [Р-245, Р-248]: the console is the production profile without the public demo; Amazon is wired; the operator gets the invitation link', () => {
  const console = envOf('console');
  assert.equal(console.REPRACER_PROFILE, 'production');
  assert.equal(console.REPRACER_CONSOLE_PUBLIC_DEMO, 'off');
  assert.equal(console.REPRACER_AMAZON_APP_ID, 'amzn1.sp.solution.syn-pilot-app', 'the app id comes from amazon.env of the pilot secrets');
  assert.equal(console.REPRACER_CONNECT_REDIRECT_URL, 'https://app.example.invalid/connect/callback');
  assert.equal(console.REPRACER_BUILD_SHA, '0123456789abcdef0123456789abcdef01234567');
  assert.equal(envOf('scheduler').REPRACER_CREDENTIALS_PG_URL_FILE, '/run/secrets/credentials_pg_url', 'the scheduler exchanges seller tokens with the adapters role');
  assert.equal(envOf('operator').REPRACER_INVITE_LINK_REVEAL, 'on');
  assert.equal(envOf('operator').REPRACER_PROFILE, 'production');
});

test('step 124 [Р-248]: every process of the pilot accepts its environment and the files of deploy/pilot/secrets.sh — a refusal shows here, not on the server', async () => {
  const { loadConsoleConfig } = await import('../../apps/console/server/config.ts');
  const { loadConfig } = await import('../../services/scheduler/src/config.ts');
  const { bulkWorkerFromEnv } = await import('../../apps/console/server/bulk-worker.ts');
  const { loadOperatorConfig } = await import('../../apps/operator/server/config.ts');
  const consoleConfig = loadConsoleConfig(envOf('console'), read) as unknown as { profile?: string };
  assert.ok(consoleConfig);
  const scheduler = loadConfig(envOf('scheduler'), read);
  assert.ok(scheduler.channelApps.amazon && scheduler.channelApps.keyring, 'the scheduler has the Amazon app and the token keyring');
  assert.equal(scheduler.channelApps.amazon.draft, true, 'the Draft state is named by pilot.env');
  assert.ok(bulkWorkerFromEnv(envOf('bulk-worker'), read).config);
  assert.equal(loadOperatorConfig(envOf('operator'), read).inviteLinkReveal, true);
});

test('step 129 [Р-127]: every process of the pilot marks itself in the external service — no heartbeat is off, each address is its own file', async () => {
  const { loadConsoleConfig } = await import('../../apps/console/server/config.ts');
  const { loadConfig } = await import('../../services/scheduler/src/config.ts');
  const { bulkWorkerFromEnv } = await import('../../apps/console/server/bulk-worker.ts');
  const { loadOperatorConfig } = await import('../../apps/operator/server/config.ts');
  const wanted: Array<[string, string, string]> = [
    ['scheduler', 'REPRACER_SCHEDULER_HEARTBEAT', 'scheduler_heartbeat_url'], ['console', 'REPRACER_CONSOLE_HEARTBEAT', 'console_heartbeat_url'],
    ['operator', 'REPRACER_OPERATOR_HEARTBEAT', 'operator_heartbeat_url'], ['bulk-worker', 'REPRACER_BULK_HEARTBEAT', 'bulk_heartbeat_url'],
  ];
  for (const [service, variable, file] of wanted) {
    assert.notEqual(envOf(service)[variable], 'off', `${service}: the heartbeat is not turned off in the pilot`);
    assert.equal(envOf(service)[`${variable}_URL_FILE`], `/run/secrets/${file}`, `${service}: the address is the file ${file}`);
  }
  // Загрузчики процессов принимают адреса: отметка включена, адрес — из своего файла
  assert.equal(loadConfig(envOf('scheduler'), read).heartbeatUrl, 'https://hc-ping.invalid/syn-scheduler');
  assert.equal((loadConsoleConfig(envOf('console'), read) as unknown as { heartbeatUrl: string | null }).heartbeatUrl, 'https://hc-ping.invalid/syn-console');
  assert.equal(loadOperatorConfig(envOf('operator'), read).heartbeatUrl, 'https://hc-ping.invalid/syn-operator');
  assert.equal(bulkWorkerFromEnv(envOf('bulk-worker'), read).heartbeatUrl, 'https://hc-ping.invalid/syn-bulk');
});

/**
 * Шаг 220 (P0 владельца, риск SR-16 закрытого реестра): каждый контейнер пилота монтирует только свои файлы секретов. До шага все
 * процессы, включая консоль, которая смотрит в интернет, монтировали каталог секретов целиком: взлом консоли открывал роль чтения
 * шифротекста токенов, суперпользователя копий и пароли всех ролей. Каталог целиком — только у контейнеров, которые по замыслу
 * работают суперпользователем базы и сами ставят пароли ролей (копия и откат, сборка базы). Каждый источник монтирования существует
 * среди файлов шагов подготовки (secrets.sh, адреса отметок, открытый ключ копий): пофайловое монтирование отсутствующего файла — отказ
 * подъёма.
 */
test('step 220: every pilot container mounts only its own secret files — the console has no token reader, superuser, role passwords or cloud keys', () => {
  const WHOLE_DIR_ALLOWED = new Set(['backup', 'tools']);
  const CONSOLE_FORBIDDEN = ['credentials_pg_url', 'backup_pg_url', 'postgres_password', 'pg_role_passwords', 'backup_r2_access_key_id', 'backup_r2_secret_access_key', 'aws_access_key_id', 'aws_secret_access_key', 'mail_api_key', 'channel_keyring.json'];
  const whole: string[] = [];
  const absent: string[] = [];
  for (const [name, svc] of Object.entries(services)) {
    for (const v of svc.volumes ?? []) {
      if (v.target === '/run/secrets' && !WHOLE_DIR_ALLOWED.has(name)) whole.push(name);
      if (v.target?.startsWith('/run/secrets/') && (v.source === undefined || !existsSync(v.source))) absent.push(`${name}: ${v.target}`);
      if (v.target?.startsWith('/run/secrets/')) assert.equal(v.read_only, true, `${name}: ${v.target} is read-only`);
    }
  }
  assert.deepEqual(whole, [], 'only the database-superuser containers mount the whole secrets directory');
  assert.deepEqual(absent, [], 'every mounted secret file is made by a preparation step (otherwise the container does not start)');
  const consoleFiles = (services.console?.volumes ?? []).filter((v) => v.target?.startsWith('/run/secrets/')).map((v) => v.target!.slice('/run/secrets/'.length));
  assert.ok(consoleFiles.includes('console_app_pg_url') && consoleFiles.includes('console_heartbeat_url'), `the console mounts its own files — ${consoleFiles.join(', ')}`);
  assert.deepEqual(consoleFiles.filter((f) => CONSOLE_FORBIDDEN.includes(f)), [], 'the console never mounts the token reader role, the database superuser, role passwords or cloud keys');
});

/**
 * Шаг 221 [ADR-0078] (решение владельца, P0 перед Stage 2): консоль только ШИФРУЕТ токен канала — открытым ключом; расшифровывают только
 * процессы, работающие с каналом. До шага консоль держала то же симметричное кольцо, что планировщик, и могла открыть любой сохранённый
 * токен. Проверка — на файлах настоящего deploy/pilot/secrets.sh и окружении процессов из compose пилота. Данные синтетические.
 */
test('step 221: the console cannot decrypt a stored token — it holds only the public key; the channel process opens what the console sealed', async () => {
  const { loadChannelAppsConfig } = await import('../../packages/service-runtime/src/channel-apps.ts');
  const { loadConfig } = await import('../../services/scheduler/src/config.ts');
  const { sealToken, openToken } = await import('../../packages/channel-oauth/src/vault.ts');
  const channel = loadConfig(envOf('scheduler'), read).channelApps.keyring!;
  const consoleRing = loadChannelAppsConfig(envOf('console'), read).keyring!;
  const owner = { tenantId: '00000000-0000-4000-8000-000000000221', channelAccountId: '00000000-0000-4000-8000-000000000222' };
  // «Connect»: консоль шифрует новый токен, процесс канала его открывает
  const fromConsole = sealToken(consoleRing, 'syn-refresh-token-221', owner);
  assert.equal(openToken(channel, fromConsole, owner), 'syn-refresh-token-221', 'the channel process opens a token the console sealed');
  // Сохранённый токен: консоль открыть не может — закрытого ключа у неё нет
  const stored = sealToken(channel, 'syn-refresh-token-221-stored', owner);
  assert.throws(() => openToken(consoleRing, stored, owner), /CREDENTIALS_NO_PRIVATE_KEY/, 'the console cannot decrypt a stored token');
});
