// Шаг 190.3: блокирующая проверка уязвимостей рабочих зависимостей (OWASP A06, шаги 52–53) с узкими исключениями.
// Исключение пропускает ровно названные предупреждения названного пакета, только по названным путям и только до срока;
// всё остальное уровня high и выше — красная сборка, как прежний `npm audit --omit=dev --audit-level=high`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAudit, pathsTo } from '../audit-runtime.mjs';
import { AUDIT_EXCEPTIONS } from '../audit-exceptions.mjs';

const adv = (id: string, severity = 'high', name = 'tar') => ({
  source: 1, name, dependency: name, title: `advisory ${id}`, url: `https://github.com/advisories/${id}`, severity, range: '<8.0.0',
});
const report = (vulnerabilities: Record<string, unknown>) => ({ auditReportVersion: 2, vulnerabilities });
const tarVuln = (...ids: string[]) => ({
  name: 'tar', severity: 'high', isDirect: false, effects: [], range: '<=8.0.1', nodes: ['node_modules/tar'], fixAvailable: true,
  via: ids.map((id) => adv(id)),
});
// Дерево `npm ls tar --omit=dev --all --json` сегодняшнего репозитория: tar — у kafka-javascript и у node-pre-gyp под ней
const kafkaTree = {
  name: 'repracer',
  dependencies: {
    '@repracer/broker': { dependencies: { '@confluentinc/kafka-javascript': { dependencies: {
      '@mapbox/node-pre-gyp': { dependencies: { tar: { version: '7.5.22' } } },
      tar: { version: '7.5.22' },
    } } } },
  },
};
const EXC = [{
  package: 'tar', until: '2026-12-31', deferred: 'x', requiredAncestor: '@confluentinc/kafka-javascript',
  allowedParents: ['@confluentinc/kafka-javascript', '@mapbox/node-pre-gyp'], advisories: ['GHSA-aaaa-aaaa-aaaa', 'GHSA-bbbb-bbbb-bbbb'],
}];
const run = (audit: unknown, opts: { tree?: unknown; today?: string; exceptions?: typeof EXC } = {}) =>
  checkAudit({ audit, trees: { tar: opts.tree ?? kafkaTree }, today: opts.today ?? '2026-12-02', exceptions: opts.exceptions ?? EXC });

test('step 190.3: named tar advisories, reachable only through kafka-javascript, before the review date — no finding', () => {
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa', 'GHSA-bbbb-bbbb-bbbb') }));
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.excepted, ['tar']);
});

test('step 190.3 (control): without the exception the same report is red, as plain npm audit was', () => {
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa') }), { exceptions: [] });
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /tar: GHSA-aaaa-aaaa-aaaa/);
});

test('step 190.3: a new advisory on the excepted package is red and named', () => {
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa', 'GHSA-cccc-cccc-cccc') }));
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /GHSA-cccc-cccc-cccc/);
  assert.doesNotMatch(r.findings[0], /GHSA-aaaa/);
});

test('step 190.3: a high advisory of another package is red', () => {
  const other = { name: 'undici', severity: 'high', via: [adv('GHSA-dddd-dddd-dddd', 'high', 'undici')], nodes: ['node_modules/undici'] };
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa'), undici: other }));
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /undici: GHSA-dddd-dddd-dddd/);
});

test('step 190.3: a critical advisory of another package is red; a moderate one is not (audit level high)', () => {
  const crit = { name: 'a', severity: 'critical', via: [adv('GHSA-eeee-eeee-eeee', 'critical', 'a')] };
  const mod = { name: 'b', severity: 'moderate', via: [adv('GHSA-ffff-ffff-ffff', 'moderate', 'b')] };
  const r = run(report({ a: crit, b: mod }));
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /a: GHSA-eeee-eeee-eeee/);
});

test('step 190.3: tar reachable through another package is red and the path is named', () => {
  const tree = { name: 'repracer', dependencies: { ...kafkaTree.dependencies, 'some-unpacker': { dependencies: { tar: { version: '7.5.22' } } } } };
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa') }), { tree });
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /some-unpacker → tar/);
});

test('step 190.3: no dependency tree for the excepted package — red (fail-closed)', () => {
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa') }), { tree: { name: 'repracer' } });
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /tar: .*нет в дереве/);
});

test('step 190.3: after the review date the exception no longer holds', () => {
  const ok = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa') }), { today: '2026-12-31' });
  assert.deepEqual(ok.findings, []);
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa') }), { today: '2027-01-01' });
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /2026-12-31/);
});

test('step 190.3: a package vulnerable only through the excepted one passes; through another vulnerable one it does not', () => {
  const pregyp = { name: '@mapbox/node-pre-gyp', severity: 'high', via: ['tar'] };
  assert.deepEqual(run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa'), '@mapbox/node-pre-gyp': pregyp })).findings, []);
  const viaOther = { name: 'c', severity: 'high', via: ['undici'] };
  const r = run(report({ tar: tarVuln('GHSA-aaaa-aaaa-aaaa'), c: viaOther }));
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /c: .*undici/);
});

test('step 190.3: an exception with nothing left to except is reported as stale', () => {
  const r = run(report({}));
  assert.deepEqual(r.findings, []);
  assert.match(r.notes.join('\n'), /tar/);
});

test('step 190.3: pathsTo walks deduped entries too', () => {
  assert.deepEqual(pathsTo(kafkaTree, 'tar').map((p: string[]) => p.join(' → ')), [
    '@repracer/broker → @confluentinc/kafka-javascript → @mapbox/node-pre-gyp → tar',
    '@repracer/broker → @confluentinc/kafka-javascript → tar',
  ]);
});

test('step 190.3: every real exception has a review date, named advisories and its row in docs/deferred.md', () => {
  const deferred = readFileSync(new URL('../../docs/deferred.md', import.meta.url), 'utf8');
  assert.ok(AUDIT_EXCEPTIONS.length > 0);
  for (const e of AUDIT_EXCEPTIONS) {
    assert.match(e.until, /^\d{4}-\d{2}-\d{2}$/, `${e.package}: срок пересмотра`);
    assert.ok(e.advisories.length > 0 && e.advisories.every((id: string) => /^GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}$/.test(id)),
      `${e.package}: предупреждения — идентификаторами GHSA`);
    assert.ok(deferred.includes(e.deferred), `${e.package}: строка «${e.deferred}» в docs/deferred.md`);
  }
});

/**
 * Шаг 211 (решение владельца 2026-12-15): исключение tar продлено до 2027-03-31 при условии, что рабочие процессы tar не загружают.
 * Условие — тестом, а не словами: (1) единственная рабочая зависимость, под которой есть tar, — клиент Kafka; его загрузка не тянет ни tar,
 * ни установщик node-pre-gyp; (2) ни один исходник репозитория tar не импортирует. Сломалось условие — красная сборка раньше срока.
 */
const TAR_IMPORT = /from\s+['"]tar['"]|require\(\s*['"]tar['"]\s*\)|import\(\s*['"]tar['"]\s*\)|import\s+['"]tar['"]/;
const SOURCE_DIRS = ['apps', 'packages', 'services', 'scripts', 'tests', 'tools', 'deploy'];
const sourceFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(m?[jt]sx?|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
};

test('step 211: the tar exception holds only while no running process loads tar — the Kafka client loads without it, no source imports it', () => {
  // Положительные контроли сканера: каждая форма импорта находится, упоминание имени пакета — нет
  for (const bad of [`import tar from 'tar';`, `import { x } from "tar"`, `const t = require('tar')`, `await import('tar')`, `import 'tar';`]) {
    assert.ok(TAR_IMPORT.test(bad), `the scanner finds «${bad}»`);
  }
  for (const fine of [`package: 'tar',`, `from 'tar-stream'`, `require('./tar')`]) assert.ok(!TAR_IMPORT.test(fine), `the scanner ignores «${fine}»`);
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const importing = SOURCE_DIRS.filter((d) => existsSync(join(root, d))).flatMap((d) => sourceFiles(join(root, d)))
    .filter((f) => f !== fileURLToPath(import.meta.url)) // контроли сканера выше — образцы, а не импорт
    .filter((f) => TAR_IMPORT.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length));
  assert.deepEqual(importing, [], 'no source of the repository imports tar');
  const require = createRequire(join(root, 'packages', 'broker', 'package.json'));
  require('@confluentinc/kafka-javascript');
  const loaded = Object.keys(require.cache).filter((p) => /[\\/]node_modules[\\/](tar|@mapbox[\\/]node-pre-gyp)[\\/]/.test(p));
  assert.deepEqual(loaded, [], 'loading the Kafka client loads neither tar nor its installer');
});
