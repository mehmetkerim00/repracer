/**
 * Настоящий процесс приёмника уведомлений (`services/notification-receiver`) против живой очереди на время, на ВРЕМЕННОЙ локальной базе;
 * затем его `/healthz`, метрики, коды журнала и строки алертов этой базы, и остановка (шаг 192.3 — в репозитории).
 *
 *   node --experimental-strip-types scripts/ops/queue-live-test/run-receiver.mts <секунды> [--dry]
 *
 * Значения из файла секретов уходят процессу приёмника только временными файлами (права 600, удаляются при выходе), как секреты
 * развёртывания; печатаются только счётчики. Временная база `repracer_receiver_check` создаётся из `repracer_template` и удаляется в конце;
 * адрес PostgreSQL — `PGHOST`/`PGPORT`/`PGUSER` (по умолчанию локальный, суперпользователь `postgres`).
 *
 * `--dry` — сухой прогон: приёмнику дан заведомо неверный ключ (только во временном файле, файл секретов не меняется), AWS отказывает
 * каждому вызову на подписи, и ни одно сообщение не может быть получено или удалено. Проверяются конфигурация, база, `/healthz`,
 * метрики и цикл опроса.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envValues, required } from './aws.mts';

const seconds = Number(process.argv[2] ?? 90);
const dry = process.argv.includes('--dry');
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const env = envValues();
const PG = { ...process.env, PGHOST: process.env.PGHOST ?? '127.0.0.1', PGPORT: process.env.PGPORT ?? '5432', PGUSER: process.env.PGUSER ?? 'postgres' };
const pg = (cmd: string, args: string[]) => {
  const r = spawnSync(cmd, args, { env: PG, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim().slice(0, 200) };
};
const port = 9477;
const fileDir = mkdtempSync(join(tmpdir(), 'receiver-secrets-'));
const secretsDir = mkdtempSync(join(tmpdir(), 'receiver-channel-secrets-'));
const asFile = (name: string, value: string) => { const f = join(fileDir, name.toLowerCase()); writeFileSync(f, value, { mode: 0o600 }); return f; };
process.on('exit', () => { rmSync(fileDir, { recursive: true, force: true }); rmSync(secretsDir, { recursive: true, force: true }); });

const db = 'repracer_receiver_check';
const created = pg('createdb', ['-T', 'repracer_template', db]);
if (!created.ok) { console.log(`throwaway database ${db} not created (${created.err}); nothing started`); process.exit(2); }
console.log(`throwaway database ${db} created from repracer_template${dry ? '; DRY run: wrong AWS key on purpose, no message can be received' : ''}`);
const keyId = dry ? 'DRY-RUN-NOT-AN-AWS-KEY' : required(env, 'REPRACER_AWS_ACCESS_KEY_ID');
const secretKey = dry ? 'dry-run-not-a-secret-value-0000000000000' : required(env, 'REPRACER_AWS_SECRET_ACCESS_KEY');
const pgUrl = (role: string) => `postgres://${role}@${PG.PGHOST}:${PG.PGPORT}/${db}`;

const child: ChildProcess = spawn('node', ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', join(repo, 'services/notification-receiver/src/main.ts')], {
  cwd: repo,
  env: {
    PATH: process.env.PATH, HOME: process.env.HOME,
    REPRACER_AMAZON_REGION: required(env, 'REPRACER_AMAZON_REGION'),
    REPRACER_SQS_QUEUE_URL_FILE: asFile('REPRACER_SQS_QUEUE_URL', required(env, 'REPRACER_SQS_QUEUE_URL')),
    REPRACER_AMAZON_APPLICATION_ID: required(env, 'REPRACER_AMAZON_APPLICATION_ID'),
    REPRACER_AWS_ACCESS_KEY_ID_FILE: asFile('REPRACER_AWS_ACCESS_KEY_ID', keyId),
    REPRACER_AWS_SECRET_ACCESS_KEY_FILE: asFile('REPRACER_AWS_SECRET_ACCESS_KEY', secretKey),
    REPRACER_APP_PG_URL_FILE: asFile('REPRACER_APP_PG_URL', pgUrl('svc_app')),
    REPRACER_INBOUND_PG_URL_FILE: asFile('REPRACER_INBOUND_PG_URL', pgUrl('svc_inbound')),
    REPRACER_RECEIVER_HEARTBEAT: 'off',
    REPRACER_RECEIVER_METRICS_PORT: String(port),
    REPRACER_CHANNEL_SECRETS_DIR: secretsDir,
    REPRACER_AMAZON_APPLICATION_CREDENTIALS_REF: 'secret-ref:amazon-application',
    REPRACER_RECEIVER_ID: 'local-check',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const codes = new Map<string, number>();
const raw: string[] = [];
let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
child.once('exit', (code, signal) => { exited = { code, signal }; });
const mask = (line: string) => line.replace(/\b\d{12}\b/g, '<account>').replace(/AKIA[A-Z0-9]{16}/g, '<key>').replace(/https:\/\/sqs\.[^\s"']+/g, '<queue url>').slice(0, 220);
const note = (chunk: Buffer) => {
  for (const line of String(chunk).split('\n').filter(Boolean)) {
    let code = 'non-JSON line';
    try { const j = JSON.parse(line) as { level?: string; code?: string; message?: string }; code = `${j.level ?? '?'} ${j.code ?? j.message ?? '?'}`; } catch { if (raw.length < 8) raw.push(mask(line)); }
    codes.set(code, (codes.get(code) ?? 0) + 1);
  }
};
child.stdout?.on('data', note);
child.stderr?.on('data', note);
const started = Date.now();
await new Promise((r) => setTimeout(r, seconds * 1000));
const get = async (path: string) => { try { const r = await fetch(`http://127.0.0.1:${port}${path}`); return { status: r.status, text: await r.text() }; } catch (e) { return { status: 0, text: String((e as Error).message) }; } };
const health = await get('/healthz');
const metrics = await get('/metrics');
const metric = (name: string) => (new RegExp(`^repracer_receiver_events_total\\{kind="${name}"\\} (\\d+)`, 'm').exec(metrics.text) ?? [])[1] ?? '0';
const healthy = (/^repracer_receiver_healthy (\d)/m.exec(metrics.text) ?? [])[1] ?? '?';
console.log(`receiver ran ${Math.round((Date.now() - started) / 1000)} s against the live queue${dry ? ' URL with a wrong key (dry run)' : ''}`);
console.log(`/healthz: HTTP ${health.status}`);
console.log(`healthy ${healthy}, polls ${metric('polls')}, received ${metric('received')}, queue errors ${metric('queue_errors')}`);
if (!exited) {
  child.kill('SIGTERM');
  await new Promise<void>((r) => { const t = setInterval(() => { if (exited) { clearInterval(t); r(); } }, 100); });
}
console.log('process exit:', JSON.stringify(exited));
if (raw.length) console.log(`non-JSON output (masked):\n${raw.join('\n')}`);
console.log('log lines by level and code:', JSON.stringify(Object.fromEntries(codes)));
// Лист теста, раздел 3: строка алерта временной базы — код, важность, проблема; тела сообщения нет (приёмник его не хранит)
const alerts = pg('psql', ['-d', db, '-Atc', "SELECT code || ' ' || severity || ' ' || coalesce(details->>'problem', '-') || ' x' || count(*) FROM tenant_data.alert GROUP BY code, severity, details->>'problem' ORDER BY 1"]);
console.log('alert rows (code severity problem xN):', alerts.ok ? (alerts.out === '' ? 'none' : alerts.out.split('\n').join('; ')) : `not read (${alerts.err})`);
const dropped = pg('dropdb', [db]);
console.log(dropped.ok ? `throwaway database ${db} dropped` : `throwaway database ${db} NOT dropped (${dropped.err})`);
