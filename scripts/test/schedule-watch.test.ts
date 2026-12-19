import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { missingCommands, missingPlan, previousUtcDay, runListArgs, WATCHES } from '../schedule-watch.mjs';
import { NIGHT_LABEL } from '../night-watch.mjs';

/**
 * Шаг 222 (решения владельца 2026-12-19): пробел в контроле ночей. Сторож ночи (scripts/night-watch.mjs) работает ВНУТРИ ночного прогона:
 * если GitHub ночь не запустил, Issue не появится никогда. Процессы проверяют друг друга по ПРЕДЫДУЩИМ суткам UTC: суточный скан
 * безопасности (security.yml) — был ли за вчерашние сутки UTC ночной CI на main, ночной CI — был ли вчерашний суточный скан; нет — Issue
 * «Night missing: <дата>» / «Security scan missing: <дата>». Проверка возраста (30 ч) убрана: одиночный пропуск она не ловила.
 */

const root = new URL('../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');
const at = (iso: string) => Date.parse(iso);
const base = { checkUrl: 'https://github.com/example/repo/actions/runs/2', serverRepo: 'https://github.com/example/repo', owner: 'owner-example' };
const run = (databaseId: number, createdAt: string) => ({ databaseId, createdAt, status: 'completed', conclusion: 'success' });

test('шаг 222: «вчера» — предыдущие сутки UTC от момента проверки', () => {
  assert.deepEqual(previousUtcDay(at('2026-12-20T00:00:00Z')), { date: '2026-12-19', startMs: at('2026-12-19T00:00:00Z'), endMs: at('2026-12-20T00:00:00Z') });
  assert.equal(previousUtcDay(at('2026-12-20T23:59:59.999Z')).date, '2026-12-19');
  assert.equal(previousUtcDay(at('2027-01-01T03:00:00Z')).date, '2026-12-31');
  assert.equal(previousUtcDay(at('2028-03-01T10:00:00Z')).date, '2028-02-29');
  assert.throws(() => previousUtcDay(Number.NaN), /время проверки/);
});

test('шаг 222: суточный скан безопасности — за вчерашние сутки UTC ночного CI на main не было → Issue «Night missing: <дата>»', () => {
  const night = WATCHES.night;
  // Читаются только запуски ci.yml по расписанию на main — не push-прогоны веток и не прогоны по запросу
  assert.deepEqual(runListArgs(night).slice(0, 8), ['run', 'list', '--workflow', 'ci.yml', '--branch', 'main', '--event', 'schedule']);
  const check = at('2026-12-20T10:19:32Z');

  // Одиночный пропуск: ночь 18.12 была, 19.12 — нет, 20.12 уже пришла до проверки. Проверка по возрасту видела ночь 2,5 ч и молчала
  const runs = [run(118, '2026-12-18T08:12:25Z'), run(120, '2026-12-20T07:51:52Z')];
  const created = missingPlan({ ...base, watch: night, runs, nowMs: check, openIssues: [] });
  assert.equal(created.kind, 'CREATE');
  assert.equal(created.title, 'Night missing: 2026-12-19', 'дата — пропущенные сутки по UTC');
  for (const part of ['2026-12-19 00:00–24:00 UTC', '2026-12-20 07:51 UTC', `${base.serverRepo}/actions/runs/120`, '2026-12-20 10:19 UTC', base.checkUrl, '@owner-example']) {
    assert.ok(created.body.includes(part), part);
  }
  const commands = missingCommands(created, night);
  assert.deepEqual(commands.map((args) => args.slice(0, 2)), [['label', 'create'], ['issue', 'create']]);
  assert.equal(commands[0]![2], 'night-missing');
  assert.ok(commands[1]!.includes('night-missing') && commands[1]!.includes('Night missing: 2026-12-19'), 'Issue помечен своей меткой');
  assert.notEqual(night.label, NIGHT_LABEL, 'не метка красной ночи: ворота слияния держат свой срок 48 ч, а не этот Issue');

  // Ночь пришла с опозданием в те же сутки (задержка GitHub до 19 ч) — Issue нет; граница суток — включительно в начале, исключая конец
  for (const late of ['2026-12-19T21:16:00Z', '2026-12-19T23:59:59Z', '2026-12-19T00:00:00Z']) {
    assert.equal(missingPlan({ ...base, watch: night, runs: [run(119, late)], nowMs: check, openIssues: [] }).kind, 'NONE', late);
  }
  // Ночь 19.12, перешедшая за полночь UTC, — уже ночь 20.12: за 19.12 запуска нет
  assert.equal(missingPlan({ ...base, watch: night, runs: [run(119, '2026-12-20T00:00:00Z')], nowMs: check, openIssues: [] }).kind, 'CREATE');

  // Запусков по расписанию нет вовсе; время запуска не читается — не засчитывается
  const none = missingPlan({ ...base, watch: night, runs: [], nowMs: check, openIssues: [] });
  assert.equal(none.kind, 'CREATE');
  assert.ok(none.body.includes('не найдено'), none.body);
  assert.equal(missingPlan({ ...base, watch: night, runs: [run(119, 'not a date')], nowMs: check, openIssues: [] }).kind, 'CREATE');

  // Повторная проверка тех же суток (запуск по запросу) — ни второго Issue, ни комментария; пропуск новых суток — новый Issue
  const open19 = [{ number: 30, title: 'Night missing: 2026-12-19', createdAt: '2026-12-20T10:20:00Z' }];
  assert.equal(missingPlan({ ...base, watch: night, runs, nowMs: at('2026-12-20T18:00:00Z'), openIssues: open19 }).kind, 'NONE');
  const next = missingPlan({ ...base, watch: night, runs: [run(118, '2026-12-18T08:12:25Z')], nowMs: at('2026-12-21T10:19:00Z'), openIssues: open19 });
  assert.deepEqual([next.kind, next.title], ['CREATE', 'Night missing: 2026-12-20']);

  // Вчерашняя ночь есть — открытые Issue закрываются с комментарием; без открытых — ничего
  const open = [{ number: 31, title: 'Night missing: 2026-12-20', createdAt: '2026-12-21T10:20:00Z' }, ...open19];
  const back = [run(121, '2026-12-21T07:51:00Z')];
  const closed = missingPlan({ ...base, watch: night, runs: back, nowMs: at('2026-12-22T10:20:00Z'), openIssues: open });
  assert.deepEqual([closed.kind, closed.numbers], ['CLOSE', [30, 31]]);
  assert.ok(closed.body.includes('2026-12-21') && closed.body.includes(`${base.serverRepo}/actions/runs/121`), closed.body);
  assert.deepEqual(missingCommands(closed, night).map((args) => args.slice(0, 3)), [['issue', 'close', '30'], ['issue', 'close', '31']]);
  assert.deepEqual(missingCommands(missingPlan({ ...base, watch: night, runs: back, nowMs: at('2026-12-22T10:20:00Z'), openIssues: [] }), night), []);
});

test('шаг 222: ночной CI — за вчерашние сутки UTC суточного скана безопасности не было → Issue «Security scan missing: <дата>»', () => {
  const security = WATCHES.security;
  assert.deepEqual(runListArgs(security).slice(0, 8), ['run', 'list', '--workflow', 'security.yml', '--branch', 'main', '--event', 'schedule']);
  const check = at('2026-12-20T07:51:52Z');
  const created = missingPlan({ ...base, watch: security, runs: [run(218, '2026-12-18T10:48:00Z')], nowMs: check, openIssues: [] });
  assert.equal(created.kind, 'CREATE');
  assert.equal(created.title, 'Security scan missing: 2026-12-19');
  assert.ok(created.body.includes('2026-12-18 10:48 UTC') && created.body.includes(`${base.serverRepo}/actions/runs/218`), created.body);
  assert.deepEqual(missingCommands(created, security)[0]!.slice(0, 3), ['label', 'create', 'security-scan-missing']);
  // Скан пришёл с опозданием в те же сутки — Issue нет
  assert.equal(missingPlan({ ...base, watch: security, runs: [run(219, '2026-12-19T23:00:00Z')], nowMs: check, openIssues: [] }).kind, 'NONE');
  assert.equal(new Set([security.label, WATCHES.night.label, NIGHT_LABEL]).size, 3, 'у каждого Issue своя метка');
});

/** Форма security.yml: задание проверки ночи — только по расписанию, с правом читать прогоны и вести Issues */
function securityWorkflowFindings(yml: string): string[] {
  const findings: string[] = [];
  const jobs = new Map([...yml.slice(yml.indexOf('\njobs:\n')).matchAll(/^ {2}([a-z-]+):\n((?: {4}.*\n|\n)*)/gm)].map((m) => [m[1]!, m[2]!]));
  const job = jobs.get('night-missing');
  if (!job) return ['нет задания night-missing'];
  if (job.split('\n').find((line) => /^ {4}if:/.test(line))?.trim() !== "if: github.event_name == 'schedule'") findings.push('night-missing: не только по расписанию');
  if (!/^ {6}actions: read$/m.test(job)) findings.push('night-missing: нет права actions: read');
  if (!/^ {6}issues: write$/m.test(job)) findings.push('night-missing: нет права issues: write');
  if (!/run: node scripts\/schedule-watch\.mjs night$/m.test(job)) findings.push('night-missing: не запускает scripts/schedule-watch.mjs night');
  return findings;
}

test('шаг 222: суточный скан безопасности (security.yml) по расписанию проверяет ночной CI', () => {
  const yml = read('.github/workflows/security.yml');
  assert.deepEqual(securityWorkflowFindings(yml), []);
  // Зубы [Р-94]: задание на каждом push, без права на Issues, проверяет не ту сторону
  assert.deepEqual(securityWorkflowFindings(yml.replace("    if: github.event_name == 'schedule'\n", '')), ['night-missing: не только по расписанию']);
  assert.deepEqual(securityWorkflowFindings(yml.replace(/^( {2}night-missing:\n(?: {4}.*\n|\n)*?) {6}issues: write\n/m, '$1')), ['night-missing: нет права issues: write']);
  assert.deepEqual(securityWorkflowFindings(yml.replace('schedule-watch.mjs night', 'schedule-watch.mjs security')), ['night-missing: не запускает scripts/schedule-watch.mjs night']);
});
