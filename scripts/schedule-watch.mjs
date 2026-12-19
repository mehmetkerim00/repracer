// Шаг 222 (решение владельца 2026-12-19): процессы по расписанию проверяют друг друга.
//
// Сторож ночи (scripts/night-watch.mjs) работает ВНУТРИ ночного прогона: если GitHub ночь не запустил, Issue не появится никогда.
// GitHub задерживает запуски по расписанию (ночь 19.12 — на 5 ч 34 мин) и под нагрузкой может их пропускать. Поэтому суточный скан
// безопасности (security.yml) смотрит возраст последнего ночного CI на main, а ночной CI — возраст последнего суточного скана: последний
// запуск по расписанию старше 30 часов (или его нет вовсе) — Issue «Night missing YYYY-MM-DD» или «Security scan missing YYYY-MM-DD»,
// повторная проверка — комментарий в открытый, свежий запуск — закрытие. Время — UTC, возраст — от создания запуска до проверки.
// Ворота слияния (scripts/merge-when-green.mjs) держат свой срок — 48 часов — и этот Issue не читают.
//
//   node scripts/schedule-watch.mjs night       — в security.yml: проверить ночной CI (ci.yml)
//   node scripts/schedule-watch.mjs security    — в ci.yml: проверить суточный скан безопасности (security.yml)
//
// GH_TOKEN — токен задания с правами actions: read и issues: write.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MISSING_AFTER_HOURS = 30;

export const WATCHES = {
  night: { workflow: 'ci.yml', label: 'night-missing', title: 'Night missing', what: 'Ночной полный прогон main (ci.yml, расписание 02:17 UTC)', checker: 'суточный скан безопасности' },
  security: { workflow: 'security.yml', label: 'security-scan-missing', title: 'Security scan missing', what: 'Суточный скан безопасности (security.yml, расписание 04:41 UTC)', checker: 'ночной CI' },
};

/** Аргументы gh: только запуски этого процесса по расписанию на main */
export function runListArgs(watch) {
  return ['run', 'list', '--workflow', watch.workflow, '--branch', 'main', '--event', 'schedule', '--limit', '5', '--json', 'databaseId,createdAt,status,conclusion'];
}

/** Часы от создания запуска до проверки; запуска нет или время не читается — бесконечность (не свежий) */
export function ageHours(createdAt, nowMs) {
  const t = Date.parse(createdAt ?? '');
  return Number.isFinite(t) && Number.isFinite(nowMs) ? (nowMs - t) / 3_600_000 : Infinity;
}

const utc = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * Что сделать с Issue пропуска. `last` — последний запуск по расписанию ({ databaseId, createdAt, … }) или null, `openIssues` — открытые
 * Issue с меткой этой проверки. Возвращает `{ kind: 'CREATE', title, body } | { kind: 'COMMENT' | 'CLOSE', numbers, body } | { kind: 'NONE' }`
 */
export function missingPlan({ watch, last, nowMs, openIssues, checkUrl, serverRepo, owner }) {
  const age = ageHours(last?.createdAt, nowMs);
  const stale = !(age <= MISSING_AFTER_HOURS);
  const open = [...openIssues].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const runUrl = last ? `${serverRepo}/actions/runs/${last.databaseId}` : null;
  const state = last === null || !Number.isFinite(age)
    ? `${watch.what}: запусков по расписанию на main не найдено (или время запуска не читается). Проверка — ${utc(nowMs)}.`
    : `${watch.what}: последний запуск по расписанию создан ${utc(Date.parse(last.createdAt))} (${runUrl}); проверка — ${utc(nowMs)}, `
      + `прошло ${age.toFixed(1)} ч при пределе ${MISSING_AFTER_HOURS} ч.`;
  if (stale && open.length === 0) {
    return {
      kind: 'CREATE',
      title: `${watch.title} ${new Date(nowMs).toISOString().slice(0, 10)}`,
      body: [
        state,
        `Проверил ${watch.checker}: ${checkUrl}`,
        '',
        'GitHub задерживает запуски по расписанию и под нагрузкой может их пропускать; в публичном репозитории расписание отключается '
          + 'после 60 дней без активности. Проверить: Actions → процесс → последние запуски по расписанию; запустить вручную — '
          + `\`gh workflow run ${watch.workflow.replace(/\.yml$/, '')} --ref main\` (запуск по запросу не закрывает этот Issue: его закрывает `
          + 'свежий запуск по расписанию).',
        'Ворота слияния держат свой срок: последняя ночь старше 48 ч — шаги не сливаются (scripts/merge-when-green.mjs).',
        '',
        `cc @${owner}`,
      ].join('\n'),
    };
  }
  if (stale) return { kind: 'COMMENT', numbers: [open[0].number], body: [`Всё ещё нет: ${state}`, `Проверил ${watch.checker}: ${checkUrl}`].join('\n') };
  if (open.length > 0) {
    return { kind: 'CLOSE', numbers: open.map((i) => i.number), body: `Запуск по расписанию есть: создан ${utc(Date.parse(last.createdAt))} (${runUrl}); проверка — ${utc(nowMs)}. Закрыто.` };
  }
  return { kind: 'NONE' };
}

/** Команды gh по плану */
export function missingCommands(plan, watch) {
  if (plan.kind === 'CREATE') {
    return [
      ['label', 'create', watch.label, '--color', 'D93F0B', '--description', `${watch.title}: запуск по расписанию старше ${MISSING_AFTER_HOURS} ч (шаг 222)`, '--force'],
      ['issue', 'create', '--title', plan.title, '--body', plan.body, '--label', watch.label],
    ];
  }
  if (plan.kind === 'COMMENT') return plan.numbers.map((n) => ['issue', 'comment', String(n), '--body', plan.body]);
  if (plan.kind === 'CLOSE') return plan.numbers.map((n) => ['issue', 'close', String(n), '--comment', plan.body]);
  return [];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const watch = WATCHES[process.argv[2]];
  if (!watch) throw new Error('usage: schedule-watch.mjs <night|security>');
  const env = process.env;
  const gh = (args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', timeout: 120_000 }));
  const runs = gh(runListArgs(watch));
  const last = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  const openIssues = gh(['issue', 'list', '--label', watch.label, '--state', 'open', '--json', 'number,createdAt', '--limit', '20']);
  const nowMs = Date.now();
  const serverRepo = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`;
  const plan = missingPlan({ watch, last, nowMs, openIssues, checkUrl: `${serverRepo}/actions/runs/${env.GITHUB_RUN_ID}`, serverRepo, owner: env.GITHUB_REPOSITORY_OWNER });
  console.log(JSON.stringify({ watch: process.argv[2], kind: plan.kind, last, ageHours: Number(ageHours(last?.createdAt, nowMs).toFixed(1)), checkedAt: new Date(nowMs).toISOString(), open: openIssues.map((i) => i.number) }));
  for (const args of missingCommands(plan, watch)) execFileSync('gh', args, { stdio: 'inherit' });
}
