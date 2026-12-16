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
