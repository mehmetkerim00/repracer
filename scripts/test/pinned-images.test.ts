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
const repoOf = (name: string) => name.replace(/^docker\.io\//, '').replace(/^library\//, '');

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
  // Положительные контроли: каждое расхождение находится
  for (const [bad, why] of [
    [{ path: 'infra/compose.yaml', text: `    image: postgres:16.10-bookworm@sha256:${a}\n` }, /postgres: /],
    [{ path: 'infra/compose.yaml', text: `    image: postgres:16.16-bookworm@sha256:${b}\n` }, /postgres: /],
    [{ path: '.github/workflows/ci.yml', text: `        image: docker.io/library/postgres:16@sha256:${a}\n` }, /postgres: /],
    [{ path: 'deploy/y/compose.yaml', text: '    image: caddy:2.11.9-alpine\n' }, /без digest/],
    [{ path: '.github/workflows/z.yml', text: "          node-version: '22.22.3'\n" }, /node-version 22\.22\.3/],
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
