import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPool, inSequence } from '../src/index.ts';
// @ts-expect-error — модуль .mjs без объявлений типов
import { busy, busyLedgerFindings, guardClientClass, repoFrames } from '../../../scripts/pg-concurrent-guard.mjs';

/**
 * Шаг 193 (п. 7): предупреждение стенда QA-A «client.query() when the client is already executing a query». Причина — `Promise.all` над
 * запросами одной транзакции в восьми местах хранилища (экраны консоли): pg 8 ставил их в свою очередь. Гонки не было, порядок держала
 * библиотека; теперь — `inSequence`. Правило — `scripts/pg-concurrent-guard.mjs` в каждом процессе прогона (test-all краснеет на месте вызова).
 * Здесь — зубы правила: условие «занято» на настоящем соединении, предзагрузка в отдельном процессе (Promise.all — запись в журнал,
 * inSequence — нет) и порядок inSequence
 */
const PG_URL = process.env.REPRACER_PG_URL;
if (!PG_URL) throw new Error('REPRACER_PG_URL is required: database tests do not skip (Р-84)');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const pool = createPool(PG_URL, { max: 1, applicationName: 'repracer-step193' });
after(async () => { await pool.end(); });

test('step 193: «busy» is the condition pg checks — true while a query of the connection runs, false once it answered', async () => {
  const client = await pool.connect();
  try {
    assert.equal(busy(client), false, 'an idle connection is not busy');
    const running = client.query('SELECT pg_sleep(0.2)');
    assert.equal(busy(client), true, 'a connection running a query is busy — if pg renamed its internals, the guard would be blind');
    await running;
    assert.equal(busy(client), false, 'after the answer the connection is idle again');
  } finally {
    client.release();
  }
});

/** Отдельный процесс с предзагрузкой правила, как его подключает test-all: `mode` — Promise.all или inSequence на одном соединении */
function childRun(mode: 'all' | 'sequence'): Array<{ site: string[]; text: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'repracer-step193-'));
  try {
    const ledger = join(dir, 'busy.jsonl');
    const script = `
      const { createPool, inSequence } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'packages/pricing-store-pg/src/index.ts')).href)});
      const pool = createPool(process.env.REPRACER_PG_URL, { max: 1, applicationName: 'repracer-step193-child' });
      const c = await pool.connect();
      if (process.env.MODE === 'all') await Promise.all([c.query('SELECT pg_sleep(0.05)'), c.query('SELECT 1 AS step193_second')]);
      else await inSequence([() => c.query('SELECT pg_sleep(0.05)'), () => c.query('SELECT 1 AS step193_second')]);
      c.release(); await pool.end();`;
    const run = spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
      cwd: ROOT, encoding: 'utf8', timeout: 60_000,
      env: { PATH: process.env.PATH, REPRACER_PG_URL: PG_URL, MODE: mode, REPRACER_PG_CONCURRENT_LEDGER: ledger,
        NODE_OPTIONS: `--import ${pathToFileURL(join(ROOT, 'scripts/pg-concurrent-guard.mjs')).href}` },
    });
    assert.equal(run.status, 0, `the child process failed: ${run.stderr}`);
    let lines: string[] = [];
    try { lines = readFileSync(ledger, 'utf8').split('\n').filter(Boolean); } catch { lines = []; }
    return lines.map((l) => JSON.parse(l));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('step 193 [Р-146]: the preload of the test run writes a query sent to a busy connection — Promise.all does, inSequence does not', () => {
  const all = childRun('all');
  assert.equal(all.length, 1, 'Promise.all over two queries of one connection: the second one went to a busy connection and the ledger has it');
  assert.equal(all[0]!.text, 'SELECT 1 AS step193_second');
  assert.deepEqual(childRun('sequence'), [], 'inSequence: every query waits for the previous answer, nothing to write');
});

test('step 193: inSequence starts a step only after the previous one answered, returns the tuple and stops at the first failure', async () => {
  const log: string[] = [];
  const step = (name: string, value: number, ms: number) => async () => { log.push(`start ${name}`); await new Promise((r) => setTimeout(r, ms)); log.push(`end ${name}`); return value; };
  const out = await inSequence([step('a', 1, 30), step('b', 2, 5), () => null]);
  assert.deepEqual(out, [1, 2, null]);
  assert.deepEqual(log, ['start a', 'end a', 'start b', 'end b']);
  let third = false;
  await assert.rejects(inSequence([async () => 1, async () => { throw new Error('second failed'); }, async () => { third = true; return 3; }]), /second failed/);
  assert.equal(third, false, 'a step after the failed one is not started');
});

test('step 193: the guard names the calling place by repository paths, one finding per place', () => {
  class FakeClient { _queryQueue: unknown[] = []; query(text: string) { return text; } }
  const hits: Array<{ site: string[]; text: string }> = [];
  const off = guardClientClass(FakeClient, (h: { site: string[]; text: string }) => hits.push(h));
  try {
    const c = new FakeClient();
    c.query('SELECT idle');
    assert.equal(hits.length, 0, 'an idle client is not reported');
    c._queryQueue.push({});
    c.query('SELECT  while\n busy');
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.text, 'SELECT while busy');
    assert.match(hits[0]!.site[0]!, /^packages\/pricing-store-pg\/test\/in-sequence-step193\.pg\.test\.ts:\d+$/, 'the place is a repository path, not a machine path');
  } finally {
    off();
  }
  assert.equal(new FakeClient().query('x'), 'x', 'the guard is removed');
  assert.deepEqual(repoFrames('Error\n    at x (/elsewhere/file.js:1:1)\n    at y (node:internal/a:2:2)'), [], 'frames outside the repository are not named');
  const dir = mkdtempSync(join(tmpdir(), 'repracer-step193-ledger-'));
  try {
    const ledger = join(dir, 'busy.jsonl');
    const hit = (site: string[]) => JSON.stringify({ site, text: 'SELECT 1', file: 'a.test.ts' });
    writeFileSync(ledger, [hit(['a.ts:1', 'b.ts:2']), hit(['a.ts:1', 'b.ts:2']), hit(['c.ts:3'])].join('\n') + '\n');
    assert.deepEqual(busyLedgerFindings(ledger).map((f: { site: string[]; count: number }) => [f.site[0], f.count]), [['a.ts:1', 2], ['c.ts:3', 1]]);
    assert.deepEqual(busyLedgerFindings(join(dir, 'absent.jsonl')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
