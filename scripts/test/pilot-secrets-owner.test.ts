import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

/**
 * Шаг 217.3 (решение владельца 2026-12-17): процессы пилота работают от uid 1000 — образ deploy/runtime (USER node) и `user: "1000:1000"`
 * в compose, — а файлы секретов на сервере — 600 (deploy/pilot/push-secrets.sh). Файл другого владельца процесс не прочтёт и упадёт при
 * старте, причём уже после того, как выкладка сменила версию. Поэтому `deploy/pilot/secrets-owner.sh` спрашивается ДО сборки и подъёма:
 * чужой владелец — отказ с именем файла. Сам подъём под uid 1000 с файлами 600 этого владельца проверяет смоук развёртываний в полном CI.
 * Ожидаемый uid — `REPRACER_PROCESS_UID` (по умолчанию 1000): здесь он — uid того, кто запускает тест, иначе файлы не создать.
 */
const root = new URL('../../', import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), 'repracer-secrets-owner-'));
after(() => rmSync(work, { recursive: true, force: true }));
const sh = (dir: string, env: Record<string, string>) => {
  const r = spawnSync('bash', [join(root, 'deploy/pilot/secrets-owner.sh'), dir], { env: { ...process.env, ...env }, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

test('step 217.3: the pilot deploy refuses secrets not owned by the uid the processes run as — before anything is built', () => {
  const secrets = join(work, 'secrets');
  mkdirSync(join(secrets, 'channels'), { recursive: true });
  writeFileSync(join(secrets, 'console_app_pg_url'), 'postgres://syn@db/x\n', { mode: 0o600 });
  writeFileSync(join(secrets, 'channels', 'secret-ref_amazon-application'), '{"syn":true}\n', { mode: 0o600 });
  const mine = String(statSync(secrets).uid);
  const other = String(Number(mine) + 1);

  const green = sh(secrets, { REPRACER_PROCESS_UID: mine });
  assert.equal(green.code, 0, green.out);
  assert.match(green.out, new RegExp(`SECRETS OK: .*uid ${mine}`));
  // Положительный контроль: те же файлы при другом uid процессов — отказ с именем файла и обоими uid
  const red = sh(secrets, { REPRACER_PROCESS_UID: other });
  assert.equal(red.code, 1, red.out);
  assert.match(red.out, new RegExp(`SECRETS RED: ${secrets.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\S* принадлежит uid ${mine}, а процессы работают от uid ${other}`));
  // Каталога нет — тоже отказ, а не «все файлы в порядке»
  const missing = sh(join(work, 'missing'), { REPRACER_PROCESS_UID: mine });
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.out, /SECRETS RED: каталог секретов .* не читается/);
  // По умолчанию — uid 1000, тот же, что у образа и compose
  const script = readFileSync(join(root, 'deploy/pilot/secrets-owner.sh'), 'utf8');
  assert.match(script, /uid="\$\{REPRACER_PROCESS_UID:-1000\}"/);
  assert.match(readFileSync(join(root, 'deploy/runtime/Dockerfile'), 'utf8'), /^USER node$/m, 'the runtime image runs as node (uid 1000 in the official image)');
  // Выкладка спрашивает это до сборки, как копии и внешний контроль
  const deploy = readFileSync(join(root, 'deploy/pilot/deploy.sh'), 'utf8');
  assert.ok(deploy.indexOf('secrets-owner.sh') > 0 && deploy.indexOf('secrets-owner.sh') < deploy.indexOf('npm ci'), 'deploy.sh asks before it builds anything');
});
