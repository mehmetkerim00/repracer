// Шаг 222 (решения владельца 2026-12-19): процессы по расписанию проверяют друг друга по ПРЕДЫДУЩИМ суткам UTC.
//
// Сторож ночи (scripts/night-watch.mjs) работает ВНУТРИ ночного прогона: если GitHub ночь не запустил, Issue не появится никогда.
// GitHub задерживает запуски по расписанию (ночь 19.12 — на 5 ч 34 мин, бывает до ~19 ч) и под нагрузкой может их пропускать. Поэтому
// суточный скан безопасности (security.yml) проверяет, был ли за вчерашние сутки UTC [00:00, 24:00) запуск ночного CI по расписанию на
// main, а ночной CI — был ли вчерашний суточный скан. Нет — Issue «Night missing: YYYY-MM-DD» или «Security scan missing: YYYY-MM-DD»
// (дата — пропущенные сутки); повторная проверка тех же суток — ничего; вчерашний запуск есть — открытые Issue закрываются.
// Сегодняшние сутки не проверяются: задержка GitHub дала бы ложную тревогу днём. Возраста последнего запуска проверка не смотрит:
// одиночный пропуск он не ловил (на следующий день уже есть новый запуск). Ворота слияния (scripts/merge-when-green.mjs) держат свой
// срок — 48 часов — и этот Issue не читают.
//
//   node scripts/schedule-watch.mjs night       — в security.yml: проверить ночной CI (ci.yml)
//   node scripts/schedule-watch.mjs security    — в ci.yml: проверить суточный скан безопасности (security.yml)
//
// GH_TOKEN — токен задания с правами actions: read и issues: write.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const WATCHES = {
  night: { workflow: 'ci.yml', label: 'night-missing', title: 'Night missing', what: 'Ночной полный прогон main (ci.yml, расписание 02:17 UTC)', checker: 'суточный скан безопасности' },
  security: { workflow: 'security.yml', label: 'security-scan-missing', title: 'Security scan missing', what: 'Суточный скан безопасности (security.yml, расписание 04:41 UTC)', checker: 'ночной CI' },
};

const DAY_MS = 86_400_000;

/** Аргументы gh: только запуски этого процесса по расписанию на main; 20 запусков — с запасом на двое суток при любых задержках */
export function runListArgs(watch) {
  return ['run', 'list', '--workflow', watch.workflow, '--branch', 'main', '--event', 'schedule', '--limit', '20', '--json', 'databaseId,createdAt,status,conclusion'];
}

/** Вчерашние сутки UTC от момента проверки: `{ date, startMs, endMs }`, начало включительно, конец — нет */
export function previousUtcDay(nowMs) {
  if (!Number.isFinite(nowMs)) throw new Error('schedule-watch: время проверки не задано');
  const endMs = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const startMs = endMs - DAY_MS;
  return { date: new Date(startMs).toISOString().slice(0, 10), startMs, endMs };
}

const utc = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const createdMs = (r) => Date.parse(r?.createdAt ?? '');

/**
 * Что сделать с Issue пропуска. `runs` — запуски процесса по расписанию на main ({ databaseId, createdAt, … }), `openIssues` — открытые
 * Issue с меткой этой проверки ({ number, title, createdAt }). Возвращает
 * `{ kind: 'CREATE', title, body } | { kind: 'CLOSE', numbers, body } | { kind: 'NONE' }`
 */
export function missingPlan({ watch, runs, nowMs, openIssues, checkUrl, serverRepo, owner }) {
  const day = previousUtcDay(nowMs);
  const dated = runs.filter((r) => Number.isFinite(createdMs(r))).sort((a, b) => createdMs(a) - createdMs(b));
  const onDay = dated.filter((r) => createdMs(r) >= day.startMs && createdMs(r) < day.endMs);
  const runUrl = (r) => `${serverRepo}/actions/runs/${r.databaseId}`;
  const title = `${watch.title}: ${day.date}`;
  const open = [...openIssues].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  if (onDay.length > 0) {
    if (open.length === 0) return { kind: 'NONE' };
    const first = onDay[0];
    return {
      kind: 'CLOSE',
      numbers: open.map((i) => i.number),
      body: `За сутки UTC ${day.date} запуск по расписанию есть: создан ${utc(createdMs(first))} (${runUrl(first)}); проверка — ${utc(nowMs)}. Закрыто.`,
    };
  }
  if (open.some((i) => i.title === title)) return { kind: 'NONE' };
  const last = dated.at(-1);
  const lastLine = last
    ? `Последний запуск по расписанию на main — создан ${utc(createdMs(last))} (${runUrl(last)}).`
    : 'Запусков по расписанию на main не найдено (или время запуска не читается).';
  return {
    kind: 'CREATE',
    title,
    body: [
      `${watch.what}: за сутки UTC ${day.date} 00:00–24:00 UTC запуска по расписанию на main нет. ${lastLine} Проверка — ${utc(nowMs)}.`,
      `Проверил ${watch.checker}: ${checkUrl}`,
      '',
      'GitHub задерживает запуски по расписанию и под нагрузкой может их пропускать; в публичном репозитории расписание отключается '
        + 'после 60 дней без активности. Проверить: Actions → процесс → запуски по расписанию; запустить вручную — '
        + `\`gh workflow run ${watch.workflow.replace(/\.yml$/, '')} --ref main\` (запуск по запросу этот Issue не закрывает: его закрывает `
        + 'запуск по расписанию в следующие сутки UTC).',
      'Ворота слияния держат свой срок: последняя ночь старше 48 ч — шаги не сливаются (scripts/merge-when-green.mjs).',
      '',
      `cc @${owner}`,
    ].join('\n'),
  };
}

/** Команды gh по плану */
export function missingCommands(plan, watch) {
  if (plan.kind === 'CREATE') {
    return [
      ['label', 'create', watch.label, '--color', 'D93F0B', '--description', `${watch.title}: за сутки UTC нет запуска по расписанию (шаг 222)`, '--force'],
      ['issue', 'create', '--title', plan.title, '--body', plan.body, '--label', watch.label],
    ];
  }
  if (plan.kind === 'CLOSE') return plan.numbers.map((n) => ['issue', 'close', String(n), '--comment', plan.body]);
  return [];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const watch = WATCHES[process.argv[2]];
  if (!watch) throw new Error('usage: schedule-watch.mjs <night|security>');
  const env = process.env;
  const gh = (args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', timeout: 120_000 }));
  const runs = gh(runListArgs(watch));
  const openIssues = gh(['issue', 'list', '--label', watch.label, '--state', 'open', '--json', 'number,title,createdAt', '--limit', '50']);
  const nowMs = Date.now();
  const serverRepo = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`;
  const plan = missingPlan({ watch, runs, nowMs, openIssues, checkUrl: `${serverRepo}/actions/runs/${env.GITHUB_RUN_ID}`, serverRepo, owner: env.GITHUB_REPOSITORY_OWNER });
  const day = previousUtcDay(nowMs);
  console.log(JSON.stringify({ watch: process.argv[2], kind: plan.kind, day: day.date, runsOnDay: runs.filter((r) => createdMs(r) >= day.startMs && createdMs(r) < day.endMs).map((r) => r.databaseId), checkedAt: new Date(nowMs).toISOString(), open: openIssues.map((i) => i.number) }));
  for (const args of missingCommands(plan, watch)) execFileSync('gh', args, { stdio: 'inherit' });
}
