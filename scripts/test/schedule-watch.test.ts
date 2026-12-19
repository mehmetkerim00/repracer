import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MISSING_AFTER_HOURS, missingCommands, missingPlan, runListArgs, WATCHES } from '../schedule-watch.mjs';
import { NIGHT_LABEL } from '../night-watch.mjs';

/**
 * Шаг 222 (решение владельца 2026-12-19): пробел в контроле ночей. Сторож ночи (scripts/night-watch.mjs) работает ВНУТРИ ночного прогона:
 * если GitHub ночь не запустил, Issue не появится никогда. Теперь процессы проверяют друг друга: суточный скан безопасности (security.yml)
 * смотрит возраст последнего ночного CI на main, ночной CI — возраст последнего суточного скана; старше 30 часов — Issue. Сроки — в UTC.
 */

const root = new URL('../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');
const at = (iso: string) => Date.parse(iso);
const base = { checkUrl: 'https://github.com/example/repo/actions/runs/2', serverRepo: 'https://github.com/example/repo', owner: 'owner-example' };

test('шаг 222: суточный скан безопасности открывает Issue «Night missing», когда последний ночной CI на main старше 30 часов (UTC)', () => {
  assert.equal(MISSING_AFTER_HOURS, 30);
  const night = WATCHES.night;
  // Читаются только запуски ci.yml по расписанию на main — не push-прогоны веток и не прогоны по запросу
  assert.deepEqual(runListArgs(night).slice(0, 8), ['run', 'list', '--workflow', 'ci.yml', '--branch', 'main', '--event', 'schedule']);
  const last = { databaseId: 101, createdAt: '2026-12-19T07:51:52Z', status: 'completed', conclusion: 'success' };

  // Ровно 30 часов — ещё не пропуск; на секунду позже — пропуск
  assert.equal(missingPlan({ ...base, watch: night, last, nowMs: at('2026-12-20T13:51:52Z'), openIssues: [] }).kind, 'NONE');
  const created = missingPlan({ ...base, watch: night, last, nowMs: at('2026-12-20T13:51:53Z'), openIssues: [] });
  assert.equal(created.kind, 'CREATE');
  assert.equal(created.title, 'Night missing 2026-12-20', 'дата — по UTC');
  for (const part of ['2026-12-19 07:51 UTC', '2026-12-20 13:51 UTC', '30.0 ч', '30 ч', `${base.serverRepo}/actions/runs/101`, base.checkUrl, '@owner-example']) {
    assert.ok(created.body.includes(part), part);
  }
  const commands = missingCommands(created, night);
  assert.deepEqual(commands.map((args) => args.slice(0, 2)), [['label', 'create'], ['issue', 'create']]);
  assert.equal(commands[0]![2], 'night-missing');
  assert.ok(commands[1]!.includes('night-missing'), 'Issue помечен своей меткой');
  assert.notEqual(night.label, NIGHT_LABEL, 'не метка красной ночи: ворота слияния держит свой срок 48 ч, а не этот Issue');

  // Полночь UTC: дата Issue — сутки проверки по UTC, а не по поясу машины
  assert.equal(missingPlan({ ...base, watch: night, last, nowMs: at('2026-12-20T23:59:59Z'), openIssues: [] }).title, 'Night missing 2026-12-20');

  // Запусков по расписанию нет вовсе — тоже пропуск
  const none = missingPlan({ ...base, watch: night, last: null, nowMs: at('2026-12-20T10:00:00Z'), openIssues: [] });
  assert.equal(none.kind, 'CREATE');
  assert.ok(none.body.includes('не найдено'), none.body);
  // Время запуска не читается — не «свежий»
  assert.equal(missingPlan({ ...base, watch: night, last: { ...last, createdAt: 'not a date' }, nowMs: at('2026-12-19T08:00:00Z'), openIssues: [] }).kind, 'CREATE');

  // Повторная проверка при открытом Issue — комментарий в самый ранний, нового нет
  const open = [{ number: 31, createdAt: '2026-12-21T10:20:00Z' }, { number: 30, createdAt: '2026-12-20T10:20:00Z' }];
  const again = missingPlan({ ...base, watch: night, last, nowMs: at('2026-12-21T10:20:00Z'), openIssues: open });
  assert.deepEqual([again.kind, again.numbers], ['COMMENT', [30]]);
  assert.ok(again.body.includes('50.5 ч') && !again.body.includes('@owner-example'), again.body);
  assert.deepEqual(missingCommands(again, night), [['issue', 'comment', '30', '--body', again.body]]);

  // Ночь пришла — все открытые закрываются с комментарием; без открытых — ничего
  const fresh = { databaseId: 102, createdAt: '2026-12-21T07:51:00Z', status: 'in_progress', conclusion: null };
  const closed = missingPlan({ ...base, watch: night, last: fresh, nowMs: at('2026-12-21T10:20:00Z'), openIssues: open });
  assert.deepEqual([closed.kind, closed.numbers], ['CLOSE', [30, 31]]);
  assert.ok(closed.body.includes('2026-12-21 07:51 UTC') && closed.body.includes(`${base.serverRepo}/actions/runs/102`), closed.body);
  assert.deepEqual(missingCommands(closed, night).map((args) => args.slice(0, 3)), [['issue', 'close', '30'], ['issue', 'close', '31']]);
  assert.deepEqual(missingCommands(missingPlan({ ...base, watch: night, last: fresh, nowMs: at('2026-12-21T10:20:00Z'), openIssues: [] }), night), []);
});

test('шаг 222: ночной CI открывает Issue «Security scan missing», когда последний суточный скан безопасности старше 30 часов (UTC)', () => {
  const security = WATCHES.security;
  assert.deepEqual(runListArgs(security).slice(0, 8), ['run', 'list', '--workflow', 'security.yml', '--branch', 'main', '--event', 'schedule']);
  const last = { databaseId: 201, createdAt: '2026-12-19T10:19:32Z', status: 'completed', conclusion: 'success' };
  assert.equal(missingPlan({ ...base, watch: security, last, nowMs: at('2026-12-20T16:19:32Z'), openIssues: [] }).kind, 'NONE');
  const created = missingPlan({ ...base, watch: security, last, nowMs: at('2026-12-20T16:19:33Z'), openIssues: [] });
  assert.equal(created.kind, 'CREATE');
  assert.equal(created.title, 'Security scan missing 2026-12-20');
  assert.ok(created.body.includes('2026-12-19 10:19 UTC') && created.body.includes(`${base.serverRepo}/actions/runs/201`), created.body);
  assert.deepEqual(missingCommands(created, security)[0]!.slice(0, 3), ['label', 'create', 'security-scan-missing']);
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
