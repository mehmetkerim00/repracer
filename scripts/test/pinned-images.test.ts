// Шаг 217.2 (решение владельца 2026-12-16): образы обновляются по находкам Trivy и закрепляются по digest. Один и тот же образ
// закреплён в нескольких местах — развёртывания, локальная инфраструктура, CI, скрипты; обновить одно место и забыть другое значит
// проверять в CI не то, что выкладывается. Правило [Р-146]: у образа во всём репозитории одна версия и один digest, ссылка без digest —
// находка, а версия Node в CI — та же, что у образа Node развёртываний.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Source = { path: string; text: string };
const PINNED = /(?<![\w./:-])((?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*):([A-Za-z0-9][A-Za-z0-9._-]*)@sha256:([0-9a-f]{64})/g;
// Ссылка на образ в compose или в `container:` без digest (переменные и подстановки — не ссылки)
const UNPINNED = /^\s*(?:-\s*)?(?:image|container):\s*["']?([a-z0-9][\w./-]*:[\w.-]+)["']?\s*$/gm;
// Шаг 217.5: зеркало Google (mirror.gcr.io) — тот же образ Docker Hub; при сравнении версий и digest зеркало не различается
const repoOf = (name: string) => name.replace(/^mirror\.gcr\.io\//, '').replace(/^docker\.io\//, '').replace(/^library\//, '');

export function pinnedImageProblems(sources: readonly Source[]): string[] {
  const seen = new Map<string, Map<string, string[]>>();
  const out: string[] = [];
  for (const { path, text } of sources) {
    for (const m of text.matchAll(PINNED)) {
      const repo = repoOf(m[1]!);
      const ref = `${m[2]}@sha256:${m[3]}`;
      const refs = seen.get(repo) ?? new Map<string, string[]>();
      refs.set(ref, [...(refs.get(ref) ?? []), path]);
      seen.set(repo, refs);
    }
    for (const m of text.matchAll(UNPINNED)) out.push(`${path}: ${m[1]} — без digest`);
  }
  for (const [repo, refs] of seen) {
    if (refs.size > 1) out.push(`${repo}: ${[...refs].map(([ref, at]) => `${ref.slice(0, ref.indexOf('@') + 19)}… (${[...new Set(at)].join(', ')})`).join(' ≠ ')}`);
  }
  // Node в CI (`node-version`) — та же версия, что у образа Node развёртываний
  const nodeImage = [...(seen.get('node')?.keys() ?? [])].map((ref) => /^(\d+\.\d+\.\d+)/.exec(ref)?.[1]);
  for (const { path, text } of sources) {
    for (const m of text.matchAll(/node-version:\s*["']?([\d.]+)["']?/g)) {
      if (nodeImage.length !== 1 || m[1] !== nodeImage[0]) out.push(`${path}: node-version ${m[1]} ≠ образ Node ${nodeImage.join(', ') || 'не найден'}`);
    }
  }
  return out;
}

const DIRS = ['deploy', 'infra', '.github', 'scripts'];
const walk = (root: string, dir: string): Source[] => {
  const out: Source[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = join(dir, e.name);
    if (e.name === 'node_modules' || rel === join('scripts', 'test')) continue; // контроли правила — образцы, а не закрепления
    if (e.isDirectory()) out.push(...walk(root, rel));
    else if (/\.(ya?ml|sh|m?[jt]s)$|^Dockerfile/.test(e.name)) out.push({ path: rel, text: readFileSync(join(root, rel), 'utf8') });
  }
  return out;
};

test('step 217.2: one image — one version and one digest across the repository, no image without a digest, CI Node = the Node image', () => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const ok: Source[] = [
    { path: 'deploy/x/compose.yaml', text: `    image: postgres:16.16-bookworm@sha256:${a}\n    image: node:22.24.0-bookworm-slim@sha256:${b}\n` },
    { path: '.github/workflows/ci.yml', text: `        image: postgres:16.16-bookworm@sha256:${a}\n          node-version: '22.24.0'\n` },
  ];
  assert.deepEqual(pinnedImageProblems(ok), []);
  // Шаг 217.5: ссылка через зеркало с тем же tag@digest — то же самое
  assert.deepEqual(pinnedImageProblems([...ok, { path: '.github/workflows/ci.yml', text: `        image: mirror.gcr.io/library/postgres:16.16-bookworm@sha256:${a}\n` }]), []);
  // Положительные контроли: каждое расхождение находится
  for (const [bad, why] of [
    [{ path: 'infra/compose.yaml', text: `    image: postgres:16.10-bookworm@sha256:${a}\n` }, /postgres: /],
    [{ path: 'infra/compose.yaml', text: `    image: postgres:16.16-bookworm@sha256:${b}\n` }, /postgres: /],
    [{ path: '.github/workflows/ci.yml', text: `        image: docker.io/library/postgres:16@sha256:${a}\n` }, /postgres: /],
    [{ path: 'deploy/y/compose.yaml', text: '    image: caddy:2.11.9-alpine\n' }, /без digest/],
    [{ path: '.github/workflows/z.yml', text: "          node-version: '22.22.3'\n" }, /node-version 22\.22\.3/],
    [{ path: '.github/workflows/ci.yml', text: `        image: mirror.gcr.io/library/postgres:16.16-bookworm@sha256:${b}\n` }, /postgres: /],
  ] as const) assert.match(pinnedImageProblems([...ok, bad]).join('\n'), why, `the rule finds ${bad.text.trim()}`);

  const root = fileURLToPath(new URL('../../', import.meta.url));
  const sources = DIRS.filter((d) => existsSync(join(root, d))).flatMap((d) => walk(root, d));
  assert.ok(sources.some((s) => (s.text.match(PINNED) ?? []).length > 0), 'the rule reads the real files');
  assert.deepEqual(pinnedImageProblems(sources), []);
});

/**
 * Шаг 217.2 (решение владельца 2026-12-16): что осталось в образах без исправления у поставщика (исправлено выше по течению, а
 * пересобранного образа нет), — исключение Trivy со сроком, `.trivyignore-images.yaml`, и строка в реестре рисков. Правило [Р-146]:
 * - находка — CVE или GHSA; пакет назван с версией (purl): пересобранный образ с исправленным пакетом исключением не покрыт;
 * - причина «<образ:тег> <риск SR-n> <дата обнаружения> <HIGH|CRITICAL>: …», и этот образ:тег закреплён в репозитории сейчас —
 *   обновили образ, и его исключения пересматриваются, а не живут дальше;
 * - срок — после даты обнаружения и не позже 30 суток от неё у HIGH, 7 суток у CRITICAL (Amazon DPP 2.7.3);
 * - задание образов в security.yml читает именно этот файл.
 */
type ImageIgnore = { id: string; purls: string[]; expiredAt: string; statement: string };
export function imageIgnores(yaml: string): ImageIgnore[] {
  const section = /^vulnerabilities:\n([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(yaml)?.[1] ?? '';
  return section.split(/^  - /m).slice(1).map((block) => ({
    id: /^id: (\S+)$/m.exec(block)?.[1] ?? '',
    purls: JSON.parse(/^\s*purls: (\[.*\])$/m.exec(block)?.[1] ?? '[]') as string[],
    expiredAt: /^\s*expired_at: (\S+)$/m.exec(block)?.[1] ?? '',
    statement: /^\s*statement: "(.*)"$/m.exec(block)?.[1] ?? '',
  }));
}
const DAYS = { HIGH: 30, CRITICAL: 7 } as const;
export function imageExceptionProblems(yaml: string, pinned: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const e of imageIgnores(yaml)) {
    if (!/^(CVE-\d{4}-\d+|GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4})$/.test(e.id)) out.push(`${e.id}: идентификатор — CVE или GHSA`);
    if (e.purls.length === 0) out.push(`${e.id}: пакет с версией не назван (purls)`);
    for (const p of e.purls) if (!/^pkg:[a-z]+\/[^@?\s]+@[^?\s]+$/.test(p)) out.push(`${e.id}: ${p} — не пакет с версией`);
    const why = /^(\S+:\S+) (SR-\d+) (\d{4}-\d{2}-\d{2}) (HIGH|CRITICAL): \S/.exec(e.statement);
    if (!why) {
      out.push(`${e.id}: причина — «<образ:тег> SR-n <дата обнаружения> HIGH|CRITICAL: …»`);
      continue;
    }
    if (!pinned.has(repoOf(why[1]!))) out.push(`${e.id}: образ ${why[1]} в репозитории не закреплён — исключение пересматривается`);
    const found = Date.parse(`${why[3]}T00:00:00Z`);
    const until = /^\d{4}-\d{2}-\d{2}$/.test(e.expiredAt) ? Date.parse(`${e.expiredAt}T00:00:00Z`) : NaN;
    const days = (until - found) / 86_400_000;
    const limit = DAYS[why[4] as keyof typeof DAYS];
    if (!(days > 0 && days <= limit)) out.push(`${e.id}: срок ${e.expiredAt || 'не задан'} — не позже ${limit} суток от ${why[3]} (${why[4]})`);
  }
  return out;
}

test('step 217.2: an image exception names the package version, a pinned image, the risk and a deadline of 30 days (HIGH) or 7 (CRITICAL)', () => {
  const pinned = new Set(['caddy:2.11.9-alpine', 'postgres:16.16-bookworm']);
  const entry = (statement: string, expired = '2027-01-15', purls = '["pkg:apk/alpine/busybox@1.37.0-r31"]', id = 'CVE-2026-1') =>
    `vulnerabilities:\n  - id: ${id}\n    purls: ${purls}\n    expired_at: ${expired}\n    statement: "${statement}"\n`;
  const ok = 'caddy:2.11.9-alpine SR-24 2026-12-16 HIGH: исправлено выше по течению, образа нет';
  assert.deepEqual(imageExceptionProblems(entry(ok), pinned), []);
  assert.deepEqual(imageExceptionProblems(entry('postgres:16.16-bookworm SR-24 2026-12-16 CRITICAL: причина', '2026-12-23'), pinned), []);
  // Положительные контроли: каждое нарушение находится своим сообщением
  for (const [yaml, why] of [
    [entry(ok, '2027-01-16'), /не позже 30 суток/],
    [entry(ok, '2026-12-16'), /не позже 30 суток/],
    [entry(ok, ''), /не позже 30 суток/],
    [entry('postgres:16.16-bookworm SR-24 2026-12-16 CRITICAL: причина', '2026-12-24'), /не позже 7 суток/],
    [entry('caddy:2.10.2-alpine SR-24 2026-12-16 HIGH: причина'), /не закреплён/],
    [entry('caddy:2.11.9-alpine 2026-12-16 HIGH: причина без риска'), /причина —/],
    [entry('caddy:2.11.9-alpine SR-24 2026-12-16 MEDIUM: причина'), /причина —/],
    [entry(ok, '2027-01-15', '[]'), /purls/],
    [entry(ok, '2027-01-15', '["pkg:apk/alpine/busybox"]'), /не пакет с версией/],
    [entry(ok, '2027-01-15', '["pkg:apk/alpine/busybox@1.37.0-r31?arch=x86_64"]'), /не пакет с версией/],
    [entry(ok, '2027-01-15', '["pkg:apk/alpine/busybox@1.37.0-r31"]', 'ALPINE-1'), /CVE или GHSA/],
  ] as const) assert.match(imageExceptionProblems(yaml, pinned).join('\n'), why);

  const root = fileURLToPath(new URL('../../', import.meta.url));
  const sources = DIRS.filter((d) => existsSync(join(root, d))).flatMap((d) => walk(root, d));
  const now = new Set(sources.flatMap((s) => [...s.text.matchAll(PINNED)].map((m) => `${repoOf(m[1]!)}:${m[2]}`)));
  const yaml = readFileSync(join(root, '.trivyignore-images.yaml'), 'utf8');
  assert.equal(imageIgnores(yaml).length, (yaml.match(/^  - id: /gm) ?? []).length, 'the parser reads every entry of the real file');
  assert.deepEqual(imageExceptionProblems(yaml, now), []);
  const security = readFileSync(join(root, '.github/workflows/security.yml'), 'utf8');
  assert.match(security, /trivy image [^\n]*--ignorefile \.trivyignore-images\.yaml/, 'the image job reads the image exceptions');
});

/**
 * Шаг 217.3 (решение владельца 2026-12-17): в рабочих образах нет npm. Процессы работают в образе из deploy/runtime/Dockerfile —
 * официальный Node без npm, npx, corepack и yarn; npm нужен только разовому контейнеру сборки (`npm ci`), и тот берёт официальный образ из
 * строки FROM. Правило [Р-146]:
 * - Dockerfile рабочего образа удаляет каждый менеджер пакетов и каталог глобальных модулей;
 * - ни один compose в deploy/ и infra/ не запускает официальный образ Node напрямую, а `build:` ведёт только в deploy/runtime;
 * - выкладка, которая ставит зависимости, берёт образ сборки из строки FROM рабочего образа, а не из compose;
 * - исключений Trivy на пакеты npm нет — в рабочих образах npm нет, и такое исключение прятало бы находку другого образа;
 * - задание образов собирает рабочий образ, проверяет его с положительным контролем на официальном и сканирует.
 */
const MANAGERS = ['/usr/local/bin/npm', '/usr/local/bin/npx', '/usr/local/bin/corepack', '/usr/local/bin/yarn', '/usr/local/bin/yarnpkg', '/usr/local/lib/node_modules'];
const FROM_LINE = `awk '/^FROM /{print $2; exit}' deploy/runtime/Dockerfile`;
export function runtimeImageProblems(f: { dockerfile: string; composes: readonly Source[]; deployScripts: readonly Source[]; ignores: string; security: string; smoke: string }): string[] {
  const out: string[] = [];
  if (!/^FROM node:\S+@sha256:[0-9a-f]{64}$/m.test(f.dockerfile)) out.push('deploy/runtime/Dockerfile: FROM — образ Node с digest');
  const removed = new Set((/^RUN rm -rf ([\s\S]*?)(?:&&|(?![\s\S]))/m.exec(f.dockerfile)?.[1] ?? '').split(/[\s\\]+/).filter(Boolean));
  for (const path of MANAGERS) if (!removed.has(path)) out.push(`deploy/runtime/Dockerfile: ${path} не удаляется`);
  if (!/^USER (?!root\b|0\b)\S+\s*$/m.test(f.dockerfile)) out.push('deploy/runtime/Dockerfile: USER — не root');
  for (const { path, text } of f.composes) {
    if (/^\s*(?:-\s*)?image:\s*["']?(?:docker\.io\/)?(?:library\/)?node:/m.test(text)) out.push(`${path}: официальный образ Node напрямую — рабочий образ строится из deploy/runtime`);
    for (const m of text.matchAll(/^\s*build:\s*(\S*)/gm)) if (m[1] !== '../runtime') out.push(`${path}: build ${m[1] || '(длинная форма)'} — только ../runtime`);
  }
  for (const { path, text } of f.deployScripts) {
    if (/\bnpm ci\b/.test(text) && !text.includes(FROM_LINE)) out.push(`${path}: образ сборки (npm ci) — не из строки FROM рабочего образа`);
  }
  if (/pkg:npm\//.test(f.ignores)) out.push('.trivyignore-images.yaml: исключение на пакет npm — в рабочих образах npm нет');
  if (!/docker build [^\n]*-t repracer-node-runtime:ci deploy\/runtime/.test(f.security)) out.push('security.yml: рабочий образ не собирается');
  if (!f.security.includes(`base=$(${FROM_LINE})`) || !/docker run --rm --entrypoint sh "\$base" -c "\$check"/.test(f.security)) {
    out.push('security.yml: нет положительного контроля проверки на официальном образе');
  }
  if (!/images="\$images repracer-node-runtime:ci"/.test(f.security)) out.push('security.yml: рабочий образ не сканируется');
  // Смоук развёртываний: секреты как на сервере (владелец 1000, 600), не открыты всем; образ — uid 1000 читает, другой uid — нет (контроль)
  if (/chmod -R a\+r/.test(f.smoke) || !/sudo chown -R 1000:1000 "\$SECRETS"/.test(f.smoke) || !/-type f -exec chmod 600/.test(f.smoke)) out.push('deploy-smoke.sh: секреты не как на сервере (владелец 1000, файлы 600)');
  if (!/runtime_uid" = 1000/.test(f.smoke) || !/--user 1001:1001 -v "\$SECRETS\/[^"]+:\/run\/secrets\/probe:ro"/.test(f.smoke)) out.push('deploy-smoke.sh: нет проверки чтения секрета под uid 1000 с контролем другого uid');
  return out;
}

test('step 217.3: no npm in working images — runtime Dockerfile strips package managers, no service runs the official Node image, CI checks and scans it', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  const all = DIRS.filter((d) => existsSync(join(root, d))).flatMap((d) => walk(root, d));
  const real = {
    dockerfile: read('deploy/runtime/Dockerfile'),
    composes: all.filter((s) => /(^|\/)compose\.ya?ml$/.test(s.path) && /^(deploy|infra)\//.test(s.path)),
    deployScripts: all.filter((s) => s.path.startsWith('deploy/') && s.path.endsWith('.sh')),
    ignores: read('.trivyignore-images.yaml'),
    security: read('.github/workflows/security.yml'),
    smoke: read('scripts/deploy-smoke.sh'),
  };
  assert.ok(real.composes.length >= 9 && real.deployScripts.some((s) => /\bnpm ci\b/.test(s.text)), 'the rule reads the real compose files and deploy scripts');
  assert.deepEqual(runtimeImageProblems(real), []);
  // Положительные контроли: каждое нарушение находится своим сообщением
  const node = 'node:22.24.0-bookworm-slim@sha256:' + 'a'.repeat(64);
  for (const [bad, why] of [
    [{ ...real, dockerfile: real.dockerfile.replace(' /usr/local/bin/npx', '') }, /npx не удаляется/],
    [{ ...real, dockerfile: real.dockerfile.replace('/usr/local/lib/node_modules', '/usr/local/lib/node_modules/npm') }, /node_modules не удаляется/],
    [{ ...real, dockerfile: real.dockerfile.replace(/^FROM .*$/m, 'FROM node:22.24.0-bookworm-slim') }, /FROM — образ Node с digest/],
    [{ ...real, dockerfile: real.dockerfile.replace(/^USER .*$/m, 'USER root') }, /USER — не root/],
    [{ ...real, dockerfile: real.dockerfile.replace(/^USER .*$/m, '') }, /USER — не root/],
    [{ ...real, composes: [...real.composes, { path: 'deploy/x/compose.yaml', text: `  svc:\n    image: ${node}\n` }] }, /официальный образ Node напрямую/],
    [{ ...real, composes: [...real.composes, { path: 'deploy/x/compose.yaml', text: '  svc:\n    build: ../other\n' }] }, /build \.\.\/other/],
    [{ ...real, deployScripts: [...real.deployScripts, { path: 'deploy/x/deploy.sh', text: 'NODE_IMAGE=node\ndocker run "$NODE_IMAGE" sh -c "npm ci"\n' }] }, /не из строки FROM/],
    [{ ...real, ignores: `${real.ignores}  - id: CVE-2026-1\n    purls: ["pkg:npm/cross-spawn@7.0.6"]\n` }, /пакет npm/],
    [{ ...real, security: real.security.replace(/docker build [^\n]*\n/, '\n') }, /не собирается/],
    [{ ...real, security: real.security.replace(/^.*"\$base" -c "\$check".*$/m, '') }, /положительного контроля/],
    [{ ...real, security: real.security.replace('images="$images repracer-node-runtime:ci"', '') }, /не сканируется/],
    [{ ...real, smoke: real.smoke.replace('sudo chown -R 1000:1000 "$SECRETS"', 'chmod -R a+rX "$SECRETS"') }, /секреты не как на сервере/],
    [{ ...real, smoke: real.smoke.replace(/--user 1001:1001 /, '') }, /контролем другого uid/],
  ] as const) assert.match(runtimeImageProblems(bad).join('\n'), why);
});

/**
 * Шаг 217.5 (решение владельца 2026-12-17): CI стоял — на раннере Docker залогинен в Docker Hub учётной записью GitHub (не нашей), и Docker
 * Hub отвечал на неё «too many failed login attempts for username or IP address». Проба на раннере: с этим логином — отказ, после
 * `docker logout` — анонимно скачивается, `mirror.gcr.io` по digest — скачивается. Правило [Р-146]:
 * - каждая ссылка на образ по digest в .github/workflows — `mirror.gcr.io/…` (сервисы и контейнеры заданий скачивает раннер до первого
 *   шага, с его логином) или аргумент `scripts/ci/pull-by-digest.sh` (шаги: зеркало с повторами — у него минутная квота, — затем Docker Hub
 *   анонимно);
 * - у каждого задания, шаги которого обращаются к Docker Hub (`docker run|build|compose|pull|buildx imagetools`, смоук развёртываний,
 *   `trivy image`), шаг без сохранённого логина раннера стоит раньше первого такого шага — дальше скачивание анонимное;
 * - тот же tag@digest, что в развёртываниях, — правило «step 217.2» выше (зеркало при сравнении не различается).
 */
const LOGOUT_STEP = "Docker Hub without the runner's stored login (anonymous pulls)";
export function ciMirrorProblems(workflows: readonly Source[]): string[] {
  const out: string[] = [];
  for (const { path, text } of workflows) {
    for (const m of text.matchAll(PINNED)) {
      // Шаг CI скачивает образ скриптом: сначала зеркало с повторами, затем Docker Hub анонимно (у зеркала минутная квота)
      const viaHelper = /scripts\/ci\/pull-by-digest\.sh\s+$/.test(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index));
      if (!m[0].startsWith('mirror.gcr.io/') && !viaHelper) out.push(`${path}: образ ${m[0].slice(0, m[0].indexOf('@'))} — не через mirror.gcr.io и не скриптом pull-by-digest.sh`);
    }
    const jobs = /^jobs:\n([\s\S]*)$/m.exec(text)?.[1] ?? '';
    for (const job of jobs.split(/^(?=  [a-z][\w-]*:\s*$)/m).filter((j) => /^  [a-z]/.test(j))) {
      const name = /^  ([\w-]+):/.exec(job)![1]!;
      const steps = job.split(/^(?=      - )/m).slice(1);
      const hub = steps.findIndex((st) => !st.includes(LOGOUT_STEP) && /\bdocker (run|build|compose|pull|buildx imagetools)\b|deploy-smoke\.sh|trivy image\b/.test(st));
      if (hub < 0) continue;
      const logout = steps.findIndex((st) => st.includes(LOGOUT_STEP) && st.includes('docker logout') && st.includes('index.docker.io'));
      if (logout < 0 || logout > hub) out.push(`${path}: задание ${name} обращается к Docker Hub с логином раннера (шага без логина нет раньше)`);
    }
  }
  return out;
}

test('step 217.5: CI images by digest come through mirror.gcr.io, and every job reaching Docker Hub in its steps first drops the runner\'s stored login', () => {
  const d = 'd'.repeat(64);
  const logoutStep = `      - name: ${LOGOUT_STEP}\n        run: |\n          docker logout || true\n          jq -e '(.auths // {}) | has("https://index.docker.io/v1/")' x\n`;
  const job = (steps: string) => `jobs:\n  build:\n    runs-on: ubuntu-24.04\n    services:\n      pg:\n        image: mirror.gcr.io/library/postgres:16.16@sha256:${d}\n    steps:\n      - uses: actions/checkout@x\n${steps}`;
  const ok = job(`${logoutStep}      - run: docker run --rm mirror.gcr.io/redpandadata/redpanda:v1@sha256:${d}\n      - run: img="$(scripts/ci/pull-by-digest.sh clickhouse/clickhouse-server:26@sha256:${d})" && docker run "$img"\n      - run: PG_HOST=h scripts/deploy-smoke.sh\n`);
  assert.deepEqual(ciMirrorProblems([{ path: '.github/workflows/a.yml', text: ok }]), []);
  // Положительные контроли
  for (const [text, why] of [
    [ok.replace('mirror.gcr.io/library/postgres', 'postgres'), /образ postgres:16\.16 — не через mirror/],
    [ok.replace('mirror.gcr.io/redpandadata/redpanda', 'redpandadata/redpanda'), /образ redpandadata\/redpanda:v1 — не через mirror/],
    [ok.replace('scripts/ci/pull-by-digest.sh clickhouse', 'echo clickhouse'), /образ clickhouse\/clickhouse-server:26 — не через mirror/],
    [job(`      - run: docker run --rm x\n${logoutStep}`), /с логином раннера/],
    [job('      - run: PG_HOST=h scripts/deploy-smoke.sh\n'), /с логином раннера/],
    [job('      - run: /tmp/trivy image --exit-code 1 x\n'), /с логином раннера/],
    [job('      - run: docker buildx imagetools inspect caddy:2\n'), /с логином раннера/],
  ] as const) assert.match(ciMirrorProblems([{ path: '.github/workflows/a.yml', text }]).join('\n'), why);

  const root = fileURLToPath(new URL('../../', import.meta.url));
  const workflows = readdirSync(join(root, '.github/workflows')).filter((n) => /\.ya?ml$/.test(n))
    .map((n) => ({ path: `.github/workflows/${n}`, text: readFileSync(join(root, '.github/workflows', n), 'utf8') }));
  assert.ok(workflows.length >= 2 && workflows.every((w) => /^jobs:$/m.test(w.text)) && workflows.some((w) => /^\s+image:/m.test(w.text)), 'the rule reads the real workflows');
  assert.deepEqual(ciMirrorProblems(workflows), []);
});
