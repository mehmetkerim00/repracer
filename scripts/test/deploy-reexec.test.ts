import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

/**
 * Шаг 217.6 (решение владельца 2026-12-17): после переключения версии выкладку ведёт deploy.sh ВЫКЛАДЫВАЕМОЙ версии. 2026-12-17 на QA-A
 * прежний deploy.sh переключил рабочую копию на шаг 217.3 и прочёл новый compose.yaml по своему правилу (образ Node — строка `image:` под
 * `x-node`, а там теперь `build:`): взял образ PostgreSQL и упал на `npm ci`. Тот же класс ждёт пилот на любой смене формата между версиями.
 *
 * Проверка — настоящие deploy/qa/deploy.sh и deploy/pilot/deploy.sh во временном git-репозитории с двумя версиями. Версия B меняет
 * формат: образ Node — уже не в строке FROM Dockerfile, а в своём файле, и её deploy.sh читает его оттуда. Выкладка B скриптом версии A
 * обязана скачать образ Node версии B — так бывает, только если дальше работает скрипт B. Docker и прочие соседние скрипты — заглушки,
 * пишущие, кто их позвал и с чем. Ни Docker, ни базы, ни сети.
 */
const root = new URL('../../', import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), 'repracer-deploy-reexec-'));
after(() => rmSync(work, { recursive: true, force: true }));

const IMAGE_A = `node:22.24.0-bookworm-slim@sha256:${'a'.repeat(64)}`;
const IMAGE_B = `node:22.24.0-bookworm-slim@sha256:${'b'.repeat(64)}`;
const NODE_IMAGE_LINE = /^NODE_IMAGE="\$\(awk '\/\^FROM \/\{print \$2; exit\}' deploy\/runtime\/Dockerfile\)"$/m;
const run = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, timedOut: r.error !== undefined };
};
const git = (cwd: string, ...args: string[]) => {
  const r = run('git', ['-c', 'user.name=syn', '-c', 'user.email=syn@example.invalid', '-c', 'init.defaultBranch=main', ...args], cwd);
  assert.equal(r.code, 0, r.out);
  return r.out.trim();
};
const put = (dir: string, path: string, text: string, exec = false) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
  if (exec) chmodSync(join(dir, path), 0o755);
};
// Заглушка соседнего скрипта: строка «имя версия аргументы» в журнал; версия — файл VERSION той версии, что лежит на диске
const stub = (name: string, extra = '') => `#!/usr/bin/env bash\n${extra}echo "${name} $(cat "$(git rev-parse --show-toplevel)/VERSION") $*" >> "$DEPLOY_LOG"\n`;

/** Временный репозиторий: версия A — настоящий deploy.sh, версия B — он же, но образ Node читается из нового файла */
function twoVersions(kind: 'qa' | 'pilot'): { dir: string; a: string; b: string; log: string; bin: string } {
  const dir = join(work, kind);
  const bin = join(work, `${kind}-bin`);
  const log = join(work, `${kind}.log`);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  const script = readFileSync(join(root, `deploy/${kind}/deploy.sh`), 'utf8');
  assert.match(script, NODE_IMAGE_LINE, `deploy/${kind}/deploy.sh reads the Node image from the FROM line (the format version B changes)`);
  put(dir, `deploy/${kind}/deploy.sh`, script, true);
  put(dir, 'deploy/runtime/Dockerfile', `FROM ${IMAGE_A}\nUSER node\n`);
  put(dir, 'VERSION', 'A\n');
  put(dir, 'migrations/0001_syn.sql', 'SELECT 1;\n');
  if (kind === 'qa') {
    for (const s of ['compose.sh', 'reset.sh', 'smoke.sh']) put(dir, `deploy/qa/${s}`, stub(s), true);
  } else {
    put(dir, 'deploy/pilot/pilot.env', 'REPRACER_SECRETS_DIR=/nonexistent/secrets\nREPRACER_PILOT_DB=repracer_pilot\nREPRACER_PILOT_REGION=US\n');
    for (const s of ['backup-state.sh', 'heartbeat-state.sh', 'secrets-owner.sh', 'logs-archive.sh', 'logs-cron.sh', 'smoke.sh', 'pre-release-copy.sh']) put(dir, `deploy/pilot/${s}`, stub(s), true);
    // План миграций: у выкладки две миграции, база на 0245 — копия перед ними называет, с какой версии ушли
    put(dir, 'deploy/pilot/compose.sh', stub('compose.sh', 'case "$*" in *"migrate.sh"*"--check"*) echo "MIGRATIONS PLAN: repracer_pilot at 0245; pending 2" ;; esac\n'), true);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'A');
  const a = git(dir, 'rev-parse', 'HEAD');
  // Версия B: новый формат — образ Node в своём файле, Dockerfile получает его аргументом сборки; deploy.sh версии B читает новый файл
  put(dir, `deploy/${kind}/deploy.sh`, script.replace(NODE_IMAGE_LINE, 'NODE_IMAGE="$(cat deploy/runtime/node-image)"'), true);
  put(dir, 'deploy/runtime/node-image', `${IMAGE_B}\n`);
  put(dir, 'deploy/runtime/Dockerfile', 'ARG NODE_IMAGE\nFROM ${NODE_IMAGE}\nUSER node\n');
  put(dir, 'VERSION', 'B\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'B');
  const b = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', '--bare', dir, join(work, `${kind}-origin.git`));
  git(dir, 'remote', 'add', 'origin', join(work, `${kind}-origin.git`));
  git(dir, 'checkout', '-q', '--detach', a);
  put(bin, 'docker', '#!/usr/bin/env bash\necho "docker $*" >> "$DEPLOY_LOG"\n', true);
  writeFileSync(log, '');
  return { dir, a, b, log, bin };
}

for (const kind of ['qa', 'pilot'] as const) {
  test(`step 217.6: deploy/${kind}/deploy.sh switching to a version with a new file format hands over to that version's script — once`, () => {
    const { dir, a, b, log, bin } = twoVersions(kind);
    const env = { DEPLOY_LOG: log, PATH: `${bin}:${process.env.PATH}` };
    const r = run('bash', [`deploy/${kind}/deploy.sh`, b], dir, env);
    assert.ok(!r.timedOut, 'the script does not restart itself forever');
    assert.equal(r.code, 0, r.out);
    const calls = readFileSync(log, 'utf8');
    const nodeRuns = calls.split('\n').filter((l) => l.startsWith('docker run ') && l.includes('npm ci'));
    assert.equal(nodeRuns.length, 1, `npm ci runs once: ${calls}`);
    assert.ok(nodeRuns[0]!.includes(IMAGE_B), `version B's Node image (its new format) — the script of version B carried on: ${nodeRuns[0]}`);
    assert.equal(calls.split('\n').filter((l) => l.startsWith('smoke.sh ')).join('\n'), 'smoke.sh B ', 'one smoke, of version B');
    assert.equal(git(dir, 'rev-parse', 'HEAD'), b);
    if (kind === 'pilot') {
      // Прежняя версия и план миграций — посчитанные до переключения: копия перед миграциями и журнал выкладок называют, откуда ушли
      assert.ok(calls.includes(`pre-release-copy.sh B ${a} ${b} 0245`), `the copy before the migrations names the previous version: ${calls}`);
      assert.match(readFileSync(join(dir, 'deploy/pilot/state/releases.log'), 'utf8'), new RegExp(`^\\S+ ${a} ${b}$`, 'm'));
    }

    // Защита: перезапуск, названный не той версией, что запрошена, — отказ до сборки (переменная могла остаться в окружении)
    git(dir, 'checkout', '-q', '--detach', a);
    writeFileSync(log, '');
    const stale = run('bash', [`deploy/${kind}/deploy.sh`, b], dir, { ...env, REPRACER_DEPLOY_REEXEC: a, REPRACER_DEPLOY_BEFORE: a });
    assert.equal(stale.code, 1, stale.out);
    assert.match(stale.out, /перезапущена для/);
    assert.ok(!readFileSync(log, 'utf8').includes('docker run'), 'nothing was built');
  });
}
