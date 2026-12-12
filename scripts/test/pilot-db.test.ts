import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { loadKeyring } from '@repracer/channel-oauth';

/**
 * Шаг 124 [Р-247, Р-248]: секреты и база пилота. Секреты собирает deploy/pilot/secrets.sh на машине владельца — ни одно значение не печатается, файлы 600,
 * повторный запуск ничего не меняет. База пилота живая: первая сборка — миграции через журнал, роли входа, пароли ролей и СТРАЖ боевых записей; выкладка
 * применяет только новые миграции и стража не трогает: снятый по процедуре (`allowed`) остаётся снятым, а снятый без значения — отказ выкладки.
 *
 * Данные синтетические: файл ключей Amazon — выдуманный, база — временная. Нужен PostgreSQL [Р-84].
 */
const root = new URL('../../', import.meta.url).pathname;
const admin = process.env.REPRACER_PG_ADMIN_URL;
const DB = `repracer_pilot_${process.pid}`;
let work = '';
let secrets = '';

const psql = (sql: string, database = 'postgres') => {
  const url = new URL(admin!); url.pathname = `/${database}`;
  return execFileSync('psql', [url.toString(), '-v', 'ON_ERROR_STOP=1', '-Atc', sql], { encoding: 'utf8' }).trim();
};
const pgEnv = () => {
  const url = new URL(admin!);
  return { PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username) };
};
const sh = (script: string, args: string[], env: Record<string, string>) => {
  const r = spawnSync('bash', [join(root, script), ...args], { env: { PATH: process.env.PATH ?? '', HOME: work, ...env }, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const generate = () => sh('deploy/pilot/secrets.sh', [], { REPRACER_PILOT_LOCAL_SECRETS: secrets, REPRACER_AMAZON_PRODUCTION_ENV: join(work, 'amazon-production.env'), REPRACER_PILOT_DB: DB });
const db = (...args: string[]) => sh('deploy/pilot/db.sh', args, { ...pgEnv(), REPRACER_PILOT_DB: DB, REPRACER_PILOT_REGION: 'US', REPRACER_PILOT_SECRETS: secrets });
const roles = () => readFileSync(join(secrets, 'pg_role_passwords'), 'utf8').trim().split('\n').map((l) => l.split(' ')[0]!);

before(() => {
  if (!admin) throw new Error('REPRACER_PG_ADMIN_URL is required: the test does not skip (Р-84)');
  work = mkdtempSync(join(tmpdir(), 'repracer-pilot-'));
  secrets = join(work, 'pilot');
  writeFileSync(join(work, 'amazon-production.env'),
    'AMAZON_PRODUCTION_APP_ID=amzn1.sp.solution.syn-pilot-app\nAMAZON_PRODUCTION_LWA_CLIENT_ID=amzn1.application-oa2-client.syn-pilot\nAMAZON_PRODUCTION_LWA_CLIENT_SECRET=syn-lwa-secret-never-printed\n');
  psql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
});
after(() => {
  if (admin) {
    psql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    // Шаг 131: учение, упавшее посреди отката, оставило бы отложенные базы `<база>_rb_<время>`
    // Шаг 132: и недостроенная сборка сброса QA-B `<база>_next`
    for (const aside of psql(`SELECT datname FROM pg_database WHERE datname LIKE '${DB}\\_rb\\_%' OR datname = '${DB}_next'`).split('\n').filter(Boolean)) psql(`DROP DATABASE IF EXISTS ${aside} WITH (FORCE)`);
    // Пароли ролей кластера — обратно пустые: в тестовом кластере вход идёт без пароля, и чужим прогонам пароль ни к чему
    if (secrets) for (const role of roles()) psql(`ALTER ROLE ${role} PASSWORD NULL`);
  }
  if (work) rmSync(work, { recursive: true, force: true });
});

test('step 124 [Р-248]: the pilot secrets are made on the owner machine — nothing printed, files 600, a second run changes nothing', () => {
  const first = generate();
  assert.equal(first.code, 0, first.out);
  const files = readdirSync(secrets).filter((f) => statSync(join(secrets, f)).isFile());
  assert.ok(statSync(join(secrets, 'channels')).isDirectory(), 'the channel secrets directory the scheduler reads exists');
  for (const f of ['postgres_password', 'pg_role_passwords', 'console_app_pg_url', 'console_bulk_worker_pg_url', 'scheduler_pg_url', 'credentials_pg_url',
    'alert_delivery_pg_url', 'operator_pg_url', 'clickhouse.env', 'ch_ingest_password', 'ch_verifier_password', 'channel_keyring.json', 'amazon_lwa_client_secret', 'amazon.env']) {
    assert.ok(files.includes(f), `${f} is made`);
    assert.equal(statSync(join(secrets, f)).mode & 0o777, 0o600, `${f} is readable by its owner only`);
  }
  assert.equal(statSync(secrets).mode & 0o777, 0o700);
  // Ни одно значение не печатается: ни пароль роли, ни секрет LWA, ни ключ токенов
  const values = [readFileSync(join(secrets, 'postgres_password'), 'utf8'), ...readFileSync(join(secrets, 'pg_role_passwords'), 'utf8').trim().split('\n').map((l) => l.split(' ')[1]!),
    'syn-lwa-secret-never-printed', JSON.parse(readFileSync(join(secrets, 'channel_keyring.json'), 'utf8')).keys.k1 as string];
  for (const v of values) assert.ok(!first.out.includes(v), 'a secret value reached the output');
  assert.equal(readFileSync(join(secrets, 'amazon_lwa_client_secret'), 'utf8'), 'syn-lwa-secret-never-printed');
  assert.match(readFileSync(join(secrets, 'amazon.env'), 'utf8'), /^REPRACER_AMAZON_APP_ID=amzn1\.sp\.solution\.syn-pilot-app\nREPRACER_AMAZON_LWA_CLIENT_ID=amzn1\.application-oa2-client\.syn-pilot\n$/);
  assert.equal(loadKeyring(readFileSync(join(secrets, 'channel_keyring.json'), 'utf8')).current, 'k1', 'the keyring is what the processes load');
  assert.match(readFileSync(join(secrets, 'console_app_pg_url'), 'utf8'), new RegExp(`^postgres://svc_app:[0-9a-f]{48}@postgres:5432/${DB}$`));
  const before = Object.fromEntries(files.map((f) => [f, readFileSync(join(secrets, f), 'utf8')]));
  const second = generate();
  assert.equal(second.code, 0, second.out);
  for (const f of files) assert.equal(readFileSync(join(secrets, f), 'utf8'), before[f], `${f} is kept as it was`);
});

test('step 124 [Р-247, Р-248]: the first build makes the database with every migration, role passwords and the live-writes guard', () => {
  const first = db('--first-time');
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /PILOT DB GREEN/);
  for (const v of readFileSync(join(secrets, 'pg_role_passwords'), 'utf8').trim().split('\n').map((l) => l.split(' ')[1]!)) assert.ok(!first.out.includes(v), 'a password reached the output');
  assert.equal(psql('SELECT security.live_writes_forbidden()', DB), 't', 'live writes are forbidden on the pilot database from day one (Р-247)');
  // Шаг 176 [Р-256]: рамка MVP — с первого дня: клиентский тенант пилота — только amazon.com
  assert.equal(psql('SELECT security.client_channels_restricted()', DB), 't', 'client channels are Amazon US only on the pilot database from day one (Р-256)');
  assert.equal(psql(`SELECT count(*) FROM pg_authid WHERE rolname = ANY ('{${roles().join(',')}}') AND rolpassword IS NOT NULL`), String(roles().length), 'every role of the pilot has a password');
  const last = readdirSync(join(root, 'migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort().at(-1)!.slice(0, 4);
  assert.match(psql(`SELECT setconfig::text FROM pg_db_role_setting WHERE setrole = 0 AND setdatabase = (SELECT oid FROM pg_database WHERE datname = '${DB}')`),
    new RegExp(`repracer\\.migrations=${last}:`), 'the journal names the last migration of the repository');
  assert.ok(Number(psql("SELECT count(*) FROM platform.channel_capability WHERE channel = 'AMAZON' AND region = 'NA'", DB)) >= 2, 'the Amazon capability rows are there');
  assert.match(db('--first-time').out, /already exists/, 'a first build over a living database refuses');
});

test('step 124 [Р-247, Р-248]: a deploy applies nothing new and keeps the guard; lifted by the procedure it stays lifted; lifted without a value it refuses', () => {
  const again = db();
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /applied 0/);
  assert.equal(psql('SELECT security.live_writes_forbidden()', DB), 't', 'a deploy does not lift the guard');
  psql(`ALTER DATABASE ${DB} SET repracer.live_writes = 'allowed'`);
  const lifted = db();
  assert.equal(lifted.code, 0, lifted.out);
  assert.match(lifted.out, /РАЗРЕШЕНЫ/, 'the deploy says so loudly');
  assert.equal(psql('SELECT security.live_writes_forbidden()', DB), 'f', 'a deploy does not put back a guard the owners lifted');
  psql(`ALTER DATABASE ${DB} RESET repracer.live_writes`);
  const reset = db();
  assert.notEqual(reset.code, 0);
  assert.match(reset.out, /нет настройки repracer\.live_writes/, reset.out);
});

/**
 * Шаг 176 [Р-256]: база пилота, собранная до шага, получает рамку MVP первой же выкладкой; явное all — решение владельца открыть клиентам другие
 * каналы — выкладка не трогает и называет громко
 */
test('step 176 [Р-256]: a deploy puts the client channels frame on a database built before it; an explicit all stays open and is said loudly', () => {
  psql(`ALTER DATABASE ${DB} SET repracer.live_writes = 'forbidden'`);
  psql(`ALTER DATABASE ${DB} RESET repracer.client_channels`);
  assert.equal(psql('SELECT security.client_channels_restricted()', DB), 'f', 'precondition: a database built before step 176 has no frame');
  const framed = db();
  assert.equal(framed.code, 0, framed.out);
  assert.match(framed.out, /клиентам на базе \S+ — только amazon\.com/);
  assert.equal(psql('SELECT security.client_channels_restricted()', DB), 't', 'the deploy put the frame on');
  psql(`ALTER DATABASE ${DB} SET repracer.client_channels = 'all'`);
  const open = db();
  assert.equal(open.code, 0, open.out);
  assert.match(open.out, /открыты ВСЕ каналы/, 'the deploy says so loudly');
  assert.equal(psql('SELECT security.client_channels_restricted()', DB), 'f', 'a deploy does not put back a frame the owner lifted');
  psql(`ALTER DATABASE ${DB} SET repracer.client_channels = 'amazon_us'`);
});

/**
 * Шаг 126 [Р-249] («копия без проверенного восстановления копией не считается»): проверка восстановления копии пилота — тем, что владелец запускает на
 * сервере (deploy/pilot/restore-check-inner.sh внутри deploy/pilot/restore-check.sh), на базе пилота этого файла: суточная копия тем же скриптом, что в
 * работе (deploy/production/backup-loop.sh, одна итерация, gpg открытым ключом), база исчезает (проверка идёт на пустом месте, как во временном кластере
 * контейнера), копия восстанавливается закрытым ключом со стандартного ввода. У восстановленной базы — регион, СТРАЖ (копия, потерявшая его, подняла бы
 * пилот с разрешёнными боевыми записями), журнал миграций, числа. Контроли: чужой закрытый ключ — отказ; копия базы со снятым без значения стражем —
 * отказ своей причиной. Тест — в этом файле, на его базе: вторая сборка базы пилота параллельным файлом исчерпывала таблицу блокировок кластера
 * («out of shared memory»). Нужен gpg — как учению восстановления шага 65.
 */
const gpgIn = (home: string, args: string[]) => execFileSync('gpg', ['--homedir', home, '--batch', '--no-tty', '--pinentry-mode', 'loopback', '--passphrase', '', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
function keyPair(name: string): { publicKey: string; privateKey: string } {
  const home = join(work, `gnupg-${name}`);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  gpgIn(home, ['--quick-gen-key', `pilot backup ${name} <${name}@example.invalid>`, 'default', 'default', 'never']);
  const publicKey = join(work, `${name}-public.asc`);
  writeFileSync(publicKey, gpgIn(home, ['--armor', '--export', `${name}@example.invalid`]));
  return { publicKey, privateKey: gpgIn(home, ['--armor', '--export-secret-keys', `${name}@example.invalid`]).toString() };
}
const superUrl = (database: string) => { const u = new URL(admin!); u.pathname = `/${database}`; return u.toString(); };
function backupOnce(dir: string, publicKey: string): string {
  const url = join(work, 'backup_pg_url');
  writeFileSync(url, superUrl(DB));
  execFileSync('bash', [join(root, 'deploy/production/backup-loop.sh')],
    { env: { ...process.env, ...pgEnv(), PGURL_FILE: url, REPRACER_BACKUP_OUT: dir, REPRACER_BACKUP_PUBLIC_KEY_FILE: publicKey, REPRACER_BACKUP_ONCE: '1' }, stdio: 'pipe' });
  return readdirSync(dir).filter((f) => f.endsWith('.sha256')).sort().at(-1)!.replace('.sha256', '');
}
function restoreCheck(dir: string, name: string, privateKey: string) {
  const r = spawnSync('bash', [join(root, 'deploy/pilot/restore-check-inner.sh'), dir, name],
    { env: { PATH: process.env.PATH ?? '', HOME: work, ...pgEnv(), REPRACER_RESTORE_CHECK_ADMIN_URL: superUrl('postgres'), REPRACER_PILOT_REGION: 'US' }, encoding: 'utf8', input: privateKey });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('step 126 [Р-249]: a copy of the pilot restores with the owner key from stdin — region, the live-writes guard, the migration journal and the numbers come back', { timeout: 10 * 60_000 }, () => {
  // База этого файла после прошлого теста — со снятым без значения стражем: вернуть его, как вернул бы владелец
  psql(`ALTER DATABASE ${DB} SET repracer.live_writes = 'forbidden'`);
  const owner = keyPair('owner');
  const dir = join(work, 'backups');
  mkdirSync(dir, { recursive: true });
  const journalBefore = psql(`SELECT current_setting('repracer.migrations', true)`, DB);
  const tenantsBefore = psql('SELECT count(*) FROM tenant_data.tenant', DB);
  const name = backupOnce(dir, owner.publicKey);
  psql(`DROP DATABASE ${DB} WITH (FORCE)`);
  const r = restoreCheck(dir, name, owner.privateKey);
  assert.equal(r.code, 0, r.err);
  const done = JSON.parse(r.out.trim().split('\n').at(-1)!) as { event: string; copy: string; database: string; region: string; liveWrites: string; migrationsThrough: string; facts: Record<string, number> };
  assert.deepEqual([done.event, done.copy, done.database, done.region], ['RESTORE_CHECK_DONE', name, DB, 'US']);
  assert.equal(done.liveWrites, 'forbidden', 'the live-writes guard of the pilot came back with the copy [Р-247]');
  assert.equal(psql('SELECT security.live_writes_forbidden()', DB), 't', 'the restored database refuses live writes');
  assert.equal(done.migrationsThrough, journalBefore.split(':')[0], 'the migration journal came back: the next deployment knows what is applied');
  assert.equal(psql(`SELECT current_setting('repracer.migrations', true)`, DB), journalBefore);
  assert.equal(String(done.facts.tenants), tenantsBefore, 'the numbers of the restored database are reported');
  assert.ok(!r.out.includes(owner.privateKey.slice(40, 120)) && !r.err.includes(owner.privateKey.slice(40, 120)), 'the private key is not printed');

  // Контроль: чужой закрытый ключ копию не открывает — отказ, а не «проверено»
  const stranger = keyPair('stranger');
  psql(`DROP DATABASE ${DB} WITH (FORCE)`);
  const wrong = restoreCheck(dir, name, stranger.privateKey);
  assert.equal(wrong.code, 1, wrong.out);
  assert.match(wrong.err, /RESTORE_FAILED.*decrypt|RESTORE_CHECK_FAILED/);

  // Контроль: страж снят без значения — копия такой базы проверку не проходит своей причиной
  const again = restoreCheck(dir, name, owner.privateKey);
  assert.equal(again.code, 0, again.err);
  psql(`ALTER DATABASE ${DB} RESET repracer.live_writes`);
  const unguarded = backupOnce(dir, owner.publicKey);
  psql(`DROP DATABASE ${DB} WITH (FORCE)`);
  const lost = restoreCheck(dir, unguarded, owner.privateKey);
  assert.equal(lost.code, 1, lost.out);
  assert.match(lost.err, /копия потеряла страж боевых записей \(Р-247\)/);
});

/**
 * Шаг 131 (решение владельца 2026-11-15, п. 3.3): учение отката «N → N+1 с миграцией → откат» на базе пилота этого файла, теми же скриптами, что на сервере.
 * Версия N — миграции репозитория, N+1 — они же и ещё одна. Выкладка N+1: план (scripts/db/migrate.sh --check) называет миграцию, копия снимается до неё
 * тем же backup-loop с отметкой `.pre-release`, миграция применяется журналом (deploy/pilot/db.sh), после выкладки пишутся данные. Откат: код N к базе после
 * миграции — отказ «база новее кода» (код 3), а не «миграцию правили»; копия восстанавливается на место живой базы (deploy/pilot/rollback-inner.sh): база снова
 * на миграции N, страж и регион на месте, записанное до выкладки — на месте, после — только в отложенной прежней базе; выкладка N поверх — без миграций.
 * Контроли: чужой ключ и копия не той версии — отказ, живая база не тронута. Нужен gpg, как проверке восстановления выше.
 */
test('step 131: the rollback drill — N → N+1 with a migration → back to N from the copy taken before the migration', { timeout: 10 * 60_000 }, () => {
  // База этого файла после прошлого теста — восстановлена из копии со снятым без значения стражем: вернуть его, как вернул бы владелец
  psql(`ALTER DATABASE ${DB} SET repracer.live_writes = 'forbidden'`);
  const owner = keyPair('drill');
  const dir = join(work, 'drill-backups');
  mkdirSync(dir, { recursive: true });
  const next = join(work, 'migrations-next');
  mkdirSync(next, { recursive: true });
  for (const f of readdirSync(join(root, 'migrations')).filter((x) => /^\d{4}_.*\.sql$/.test(x))) copyFileSync(join(root, 'migrations', f), join(next, f));
  writeFileSync(join(next, '0900_drill_release.sql'), 'BEGIN;\nCREATE TABLE public.drill_release (id int);\nCOMMIT;\n');
  const plan = (migrations: string) => sh('scripts/db/migrate.sh', [DB, '--check'], { ...pgEnv(), REPRACER_MIGRATIONS_DIR: migrations });
  const rollback = (what: string, key: string) => {
    const r = spawnSync('bash', [join(root, 'deploy/pilot/rollback-inner.sh'), dir, what], {
      env: { PATH: process.env.PATH ?? '', HOME: work, ...pgEnv(), REPRACER_PILOT_DB: DB, REPRACER_PILOT_REGION: 'US', REPRACER_ROLLBACK_ADMIN_URL: superUrl('postgres'),
        REPRACER_RESTORE_SECRETS_DIR: secrets }, encoding: 'utf8', input: key });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const journal = () => psql(`SELECT current_setting('repracer.migrations', true)`, DB);
  const journalN = journal();
  const tenantsN = psql('SELECT count(*) FROM tenant_data.tenant', DB);
  const N = 'a'.repeat(40);

  // Выкладка N+1: план, копия до миграции с отметкой, миграция, данные после выкладки
  const p = plan(next);
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /pending 1: 0900/);
  const copy = backupOnce(dir, owner.publicKey);
  writeFileSync(join(dir, `${copy}.pre-release`), `${JSON.stringify({ before: N, release: 'b'.repeat(40), migrationsBefore: journalN.slice(0, 4), at: '2026-11-15T10:00:00Z' })}\n`);
  const up = sh('deploy/pilot/db.sh', [], { ...pgEnv(), REPRACER_PILOT_DB: DB, REPRACER_PILOT_REGION: 'US', REPRACER_PILOT_SECRETS: secrets, REPRACER_MIGRATIONS_DIR: next });
  assert.equal(up.code, 0, up.out);
  assert.match(journal(), /^0900:/);
  psql('INSERT INTO public.drill_release VALUES (1)', DB);

  // Код N к базе N+1 — «база новее кода», код 3: выкладка остановилась бы ДО переключения рабочей копии
  const ahead = plan(join(root, 'migrations'));
  assert.equal(ahead.code, 3, ahead.out);
  assert.match(ahead.out, /is at migration 0900, this code knows migrations only through/);

  // Контроли: чужой ключ, копия не той версии — отказ до того, как тронуть живую базу
  const wrong = rollback(N, keyPair('drill-stranger').privateKey);
  assert.equal(wrong.code, 1, wrong.out);
  assert.match(wrong.err, /не открывается этим ключом — живая база не тронута/);
  const none = rollback('c'.repeat(40), owner.privateKey);
  assert.equal(none.code, 1, none.out);
  assert.match(none.err, /нет копии перед выкладкой, снятой при уходе с версии cccccccccccc/);
  assert.match(journal(), /^0900:/, 'the live database is untouched after both refusals');
  assert.equal(psql('SELECT count(*) FROM public.drill_release', DB), '1');
  // Контроль: провал ПОСЛЕ того, как живая база отложена (копия другого региона) — живая база возвращается на своё имя, «как было»
  psql(`ALTER DATABASE ${DB} SET repracer.region = 'EU'`);
  const foreign = backupOnce(dir, owner.publicKey);
  psql(`ALTER DATABASE ${DB} SET repracer.region = 'US'`);
  const undone = rollback(foreign, owner.privateKey);
  assert.equal(undone.code, 1, undone.out);
  assert.match(undone.err, /регион восстановленной базы EU, а у пилота US/);
  assert.match(undone.err, /"event":"ROLLBACK_UNDONE"/);
  assert.match(journal(), /^0900:/, 'the live database is back under its name after a failed restore');
  assert.equal(psql('SELECT count(*) FROM public.drill_release', DB), '1', 'with what was written after the release');
  assert.equal(psql(`SELECT count(*) FROM pg_database WHERE datname LIKE '${DB}_rb_%'`), '0', 'nothing is left aside');

  // Откат: копия перед выкладкой — на место живой базы
  const back = rollback(N, owner.privateKey);
  assert.equal(back.code, 0, back.err);
  const done = JSON.parse(back.out.trim().split('\n').at(-1)!) as { event: string; copy: string; aside: string; liveWrites: string; migrationsThrough: string };
  assert.deepEqual([done.event, done.copy, done.liveWrites, done.migrationsThrough], ['ROLLBACK_RESTORED', copy, 'forbidden', journalN.slice(0, 4)]);
  assert.equal(journal(), journalN, 'the database is back on the migration journal of N');
  assert.equal(psql("SELECT to_regclass('public.drill_release') IS NULL", DB), 't', 'the schema of N+1 is gone');
  assert.equal(psql('SELECT count(*) FROM tenant_data.tenant', DB), tenantsN, 'what was written before the release is there');
  assert.equal(psql('SELECT security.live_writes_forbidden()', DB), 't', 'the live-writes guard came back with the copy [Р-247]');
  const n = plan(join(root, 'migrations'));
  assert.equal(n.code, 0, n.out);
  assert.match(n.out, /pending 0$/m, 'the code of N fits the database again');
  // Записанное после выкладки — не потеряно молча: оно в отложенной прежней базе
  assert.match(done.aside, new RegExp(`^${DB}_rb_\\d{8}t\\d{6}z$`));
  assert.equal(psql('SELECT count(*) FROM public.drill_release', done.aside), '1', 'what was written after the copy lives on in the database set aside');
  // Выкладка N поверх — ничего не применяет, страж прежний
  const deployN = db();
  assert.equal(deployN.code, 0, deployN.out);
  assert.match(deployN.out, /applied 0/);
  assert.ok(!`${back.out}${back.err}`.includes(owner.privateKey.slice(40, 120)), 'the private key is not printed');
  psql(`DROP DATABASE ${done.aside} WITH (FORCE)`);
});

/**
 * Шаг 132 (решение владельца 2026-11-15, п. 3.4): сброс базы QA-B. QA-B — тот же deploy/pilot на временной машине, и его база устроена как база пилота
 * (страж боевых записей стоит на обеих), поэтому стражем их не отличить. Первая сборка ставит настройку базы `repracer.stand` (pilot | qa-b), и сброс
 * (deploy/pilot/db.sh --reset-qa-b) работает, только если и настройки стенда, и сама база говорят qa-b: базу пилота не пересоздаёт ничто.
 * Как у сброса QA-A (шаг 121.3): новая база собирается под именем `<база>_next` со стражем, прежняя целая до замены; убитый между удалением и
 * переименованием сброс повтор доводит, а не отказывает.
 */
test('step 132: the QA-B reset — only a qa-b database under qa-b settings; a fresh database with the guard; a reset killed before the rename is finished by the next run', { timeout: 15 * 60_000 }, () => {
  const reset = (stand: string) => sh('deploy/pilot/db.sh', ['--reset-qa-b'], { ...pgEnv(), REPRACER_PILOT_DB: DB, REPRACER_PILOT_REGION: 'US', REPRACER_PILOT_SECRETS: secrets, REPRACER_PILOT_STAND: stand });
  const standOf = (database: string) => psql(`SELECT coalesce((SELECT substr(c, length('repracer.stand=') + 1) FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) c
    WHERE s.setrole = 0 AND s.setdatabase = (SELECT oid FROM pg_database WHERE datname = '${database}') AND starts_with(c, 'repracer.stand=')), '')`);
  // База этого файла собрана первой сборкой пилота: отметка стенда — pilot
  assert.equal(standOf(DB), 'pilot', 'the first build marks the database with its stand');
  // Настройки пилота — отказ: базу пилота сброс не трогает ни при каких данных
  const onPilot = reset('pilot');
  assert.equal(onPilot.code, 1, onPilot.out);
  assert.match(onPilot.out, /сброс — только QA-B/);
  // Настройки говорят qa-b, а база — pilot: отказ (не та машина или не тот pilot.env)
  const mismatch = reset('qa-b');
  assert.equal(mismatch.code, 1, mismatch.out);
  assert.match(mismatch.out, /база .* отмечена стендом «pilot»/);
  assert.notEqual(psql(`SELECT count(*) FROM pg_database WHERE datname = '${DB}'`), '0', 'nothing was dropped');
  // База QA-B: сброс — новая база со стражем, прежние данные ушли
  psql(`ALTER DATABASE ${DB} SET repracer.stand = 'qa-b'`);
  psql('CREATE TABLE public.qa_b_marker (id int)', DB);
  const fresh = reset('qa-b');
  assert.equal(fresh.code, 0, fresh.out);
  assert.match(fresh.out, /QA-B RESET GREEN/);
  assert.equal(psql("SELECT to_regclass('public.qa_b_marker') IS NULL", DB), 't', 'the old data is gone');
  assert.equal(psql('SELECT security.live_writes_forbidden()', DB), 't', 'the new database is closed for live writes from the first moment (Р-247)');
  assert.equal(standOf(DB), 'qa-b');
  const last = readdirSync(join(root, 'migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort().at(-1)!.slice(0, 4);
  assert.match(psql(`SELECT current_setting('repracer.migrations', true)`, DB), new RegExp(`^${last}:`), 'every migration, through the journal');
  assert.equal(psql(`SELECT count(*) FROM pg_database WHERE datname = '${DB}_next'`), '0', 'no build left behind');
  // Шаг 195.3: «следов нет» после сброса — ни строки данных продавцов и людей; строка, оставленная репетицией, — отказ с именем таблицы
  const traces = () => sh('deploy/pilot/db.sh', ['--check-no-traces'], { ...pgEnv(), REPRACER_PILOT_DB: DB, REPRACER_PILOT_SECRETS: secrets, REPRACER_PILOT_STAND: 'qa-b' });
  const clean = traces();
  assert.equal(clean.code, 0, clean.out);
  assert.match(clean.out, /следов нет: база/);
  psql("SET session_replication_role = replica; INSERT INTO platform.app_user (user_id, email) VALUES (gen_random_uuid(), 'rehearsal@example.invalid')", DB);
  const left = traces();
  assert.equal(left.code, 1, left.out);
  assert.match(left.out, /следы в базе .*: platform\.app_user 1/, 'step 195.3: a person left by the rehearsal is a trace');
  // Сброс убит между удалением прежней базы и переименованием готовой: повтор доводит замену, не собирая заново
  psql(`ALTER DATABASE ${DB} RENAME TO ${DB}_next`);
  const finish = reset('qa-b');
  assert.equal(finish.code, 0, finish.out);
  assert.match(finish.out, /доводит замену/);
  assert.equal(psql('SELECT security.live_writes_forbidden()', DB), 't');
  assert.equal(psql(`SELECT count(*) FROM pg_database WHERE datname = '${DB}_next'`), '0');
});
