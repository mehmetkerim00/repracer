import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ACTIONS_APP_ID, changesOutsideChecks, checksPatchBody, protectionBody, protectionFindings, REQUIRED_CHECKS, settingsOutsideChecks } from '../branch-protection.mjs';
import { catalogTestRefs, laneOf, LIGHT_PLACES } from '../ci-lane.mjs';
import { gate, isFastForward, mergeDecision } from '../merge-when-green.mjs';
import { failedJobs, NIGHT_LABEL, nightIssueCommands, nightIssuePlan } from '../night-watch.mjs';
import { FAST_SHARDS } from '../test-scopes.mjs';

/**
 * Р-236 (шаг 110): две полосы CI. Полосу шага решает скрипт по списку путей диффа, а не суждение: лёгкая — только явный список мест
 * (консоль, модели экранов и словари, тесты консоли быстрой области, документы), всё остальное — тяжёлая («спорное = тяжёлая»). Слияние —
 * по полосе и по последней ночи: красная ночь останавливает слияние любого шага. Полный прогон main — ночью по расписанию.
 */

const root = new URL('../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');
const lane = (paths: string[]) => laneOf(paths).lane;

test('Р-236: лёгкая полоса — только консоль, модели экранов и словари, тесты консоли быстрой области и документы', () => {
  assert.equal(lane(['apps/console/src/screens/Competition.tsx', 'packages/console-model/src/i18n/fr.ts', 'apps/console/test/browser-smoke.test.ts']), 'LIGHT');
  assert.equal(lane(['docs/evidence/step110-ci-lanes.md', 'docs/evidence/step109-ux/after-en-light-1440-competition-summary-us.jpg', 'CLAUDE.md', 'README.md']), 'LIGHT');
  assert.deepEqual(LIGHT_PLACES.map((p) => p.prefix ?? p.exact),
    ['apps/console/src/', 'packages/console-model/src/', 'apps/console/test/', 'docs/', 'CLAUDE.md', 'README.md'], 'список лёгких мест расширяется только решением');
});

test('Р-236: тяжёлая полоса — миграции, движок, хранилище, Gate, симулятор, ClickHouse и всё вне списка; спорное — тяжёлое', () => {
  const heavyOf = (path: string) => laneOf([path]).heavy.map((h) => h.why);
  for (const path of [
    'migrations/0209_example.sql', 'packages/strategy-engine/src/engine.ts', 'packages/stock-sync/src/pipeline.ts', 'packages/pricing-store-pg/src/store.ts',
    'packages/price-gate/src/gate.ts', 'tests/contract/src/simulator/amazon-port.ts', 'packages/analytics-export/src/competitor-history.ts', 'schemas/clickhouse/099_verify.sql',
    // Спорное — тяжёлое: сервер консоли пишет в базу, конфигурация сборки консоли, зависимости, процесс CI, сами правила, снимки каналов, лендинг
    'apps/console/server/stand-server.ts', 'apps/console/vite.config.ts', 'package-lock.json', '.github/workflows/ci.yml', 'scripts/ci-lane.mjs',
    'vendor/amazon/sp-api-models/2026-10-29/SOURCE.md', 'apps/landing/index.html', 'packages/console-model/package.json', 'docsx/readme.md',
  ]) assert.deepEqual(heavyOf(path), ['вне списка лёгких мест'], path);
  // Одного тяжёлого файла хватает, чтобы весь шаг шёл тяжёлой полосой
  assert.equal(lane(['apps/console/src/screens/Offers.tsx', 'migrations/0209_example.sql']), 'HEAVY');
  assert.equal(lane([]), 'HEAVY', 'пустой дифф — спрашивают не о том');
});

test('Р-236: тест в лёгком месте — тяжёлый, если быстрый прогон его не гоняет или на него ссылается каталог мутаций', () => {
  // Зубы [Р-94]: настоящий тест полного прогона из scripts/test-scopes.mjs
  assert.deepEqual(laneOf(['apps/console/test/demo-day-live.pg.test.ts']).heavy.map((h) => h.why), ['тест полного прогона (scripts/test-scopes.mjs)']);
  assert.deepEqual(laneOf(['apps/console/test/shadow-live.pg.test.ts']).heavy.map((h) => h.why), ['тест полного прогона (scripts/test-scopes.mjs)']);
  // Каталог называет тесты и полным путём, и именем файла — оба вида ловятся
  const catalog = catalogTestRefs(`node('summary-step109.pg.test.ts', 'x'); node('apps/console/test/named.pg.test.ts', 'y');`);
  assert.deepEqual([...catalog].sort(), ['apps/console/test/named.pg.test.ts', 'summary-step109.pg.test.ts']);
  assert.equal(laneOf(['apps/console/test/named.pg.test.ts'], { catalog }).lane, 'HEAVY');
  assert.equal(laneOf(['apps/console/test/summary-step109.pg.test.ts'], { catalog }).lane, 'HEAVY');
  assert.equal(laneOf(['apps/console/test/console.test.ts'], { catalog }).lane, 'LIGHT');
  // Настоящий каталог читается: на него ссылаются тесты хранилища
  assert.ok(catalogTestRefs().has('summary-step109.pg.test.ts'), 'каталог мутаций прочитан');
});

// Шаг 222: ворота знают возраст ночи — у прогонов время создания, у решения — «сейчас» (UTC): ночь 07:51, решение в 14:00 того же дня
const NOW = Date.parse('2026-12-19T14:00:00Z');
const green = { status: 'completed', conclusion: 'success', createdAt: '2026-12-19T07:51:52Z' };
const red = { status: 'completed', conclusion: 'failure', createdAt: '2026-12-19T07:51:52Z' };
const running = { status: 'in_progress', conclusion: null };

test('Р-236: слияние — лёгкая по зелёному быстрому, тяжёлая по обоим; красная ночь останавливает любой шаг', () => {
  const decide = (lane: 'LIGHT' | 'HEAVY', push: object | null, dispatch: object | null, night: object | null, fastForward = true, nightIssue: object | null = null) =>
    mergeDecision({ lane, push, dispatch, night, fastForward, nightIssue, now: NOW });
  assert.deepEqual(decide('LIGHT', green, null, green), { action: 'MERGE', why: 'LIGHT_FAST_GREEN' });
  // Шаг 222: до шага «ночей ещё не было» пропускало слияние; неизвестная ночь — старше любого срока
  assert.deepEqual(decide('LIGHT', green, null, null), { action: 'STOP', why: 'NIGHT_STALE' }, 'неизвестная ночь — не свежая');
  assert.deepEqual(decide('HEAVY', green, null, green), { action: 'WAIT', why: 'FULL_NOT_STARTED' }, 'тяжёлая без полного прогона не сливается');
  assert.deepEqual(decide('HEAVY', green, running, green), { action: 'WAIT', why: 'FULL_RUNNING' });
  assert.deepEqual(decide('HEAVY', green, green, green), { action: 'MERGE', why: 'HEAVY_BOTH_GREEN' });
  assert.deepEqual(decide('HEAVY', green, red, green), { action: 'STOP', why: 'FULL_RED' });
  assert.deepEqual(decide('LIGHT', running, null, green), { action: 'WAIT', why: 'FAST_RUNNING' });
  assert.deepEqual(decide('LIGHT', red, null, green), { action: 'STOP', why: 'FAST_RED' });
  assert.deepEqual(decide('LIGHT', green, null, red), { action: 'STOP', why: 'NIGHT_RED' }, 'красная ночь — шаги не сливаются до зелёной');
  assert.deepEqual(decide('HEAVY', green, green, { status: 'completed', conclusion: 'cancelled' }), { action: 'STOP', why: 'NIGHT_RED' }, 'снятая ночь — не зелёная');
  // Уточнение владельца к Р-236: сливается только fast-forward ПРОВЕРЕННОГО SHA. Main ушёл вперёд — слияние стало бы merge-коммитом или
  // rebase, то есть новым коммитом без прогонов: стоп, шаг перебазируют и прогоняют заново по своей полосе
  assert.deepEqual(decide('HEAVY', green, green, green, false), { action: 'STOP', why: 'NOT_FAST_FORWARD' });
  assert.deepEqual(decide('LIGHT', green, null, green, false), { action: 'STOP', why: 'NOT_FAST_FORWARD' });
  assert.deepEqual(decide('LIGHT', green, null, red, false), { action: 'STOP', why: 'NIGHT_RED' }, 'красная ночь называется первой');
  // Довесок к Р-236: открытый Issue красной ночи (его ведёт сторож ночи) держит слияния вместе с проверкой прогона — и тогда, когда
  // последний прогон main зелёный, но Issue не закрыт (закрывает его только зелёная ночь или человек)
  assert.deepEqual(decide('LIGHT', green, null, green, true, { number: 7 }), { action: 'STOP', why: 'NIGHT_ISSUE_OPEN' });
  assert.deepEqual(decide('HEAVY', green, green, null, true, { number: 7 }), { action: 'STOP', why: 'NIGHT_ISSUE_OPEN' });
  // Шаг 110.1: защита main на стороне GitHub считает ПОСЛЕДНЮЮ проверку с тем же именем на SHA (проба: зелёные проверки c949c3a
  // перекрыл снятый позже прогон — «4 of 4 required status checks are cancelled»). Полный прогон, запущенный на лёгкой ветке, несёт те
  // же fast и guards — ворота его не игнорируют: красный — стоп, идущий — ожидание
  assert.deepEqual(decide('LIGHT', green, red, green), { action: 'STOP', why: 'FULL_RED' });
  assert.deepEqual(decide('LIGHT', green, running, green), { action: 'WAIT', why: 'FULL_RUNNING' });
  assert.deepEqual(decide('LIGHT', green, green, green), { action: 'MERGE', why: 'LIGHT_FAST_GREEN' });
});

test('Р-236, шаг 110.1: защита main — обязательные проверки ровно задания каждого push; владелец не обходит; force-push и удаление запрещены', () => {
  const ci = read('.github/workflows/ci.yml');
  // Задания каждого push — без условия на уровне задания; у матрицы — имена «имя (значение/N)», как их показывает GitHub
  const pushChecks = (text: string) => [...text.slice(text.indexOf('\njobs:\n')).matchAll(/^ {2}([a-z-]+):\n((?: {4}.*\n|\n)*)/gm)]
    .filter((m) => !/^ {4}if:/m.test(m[2]!))
    .flatMap((m) => {
      const name = /^ {4}name: (.+)$/m.exec(m[2]!)?.[1];
      const values = /^ {8}shard: \[([^\]]+)\]/m.exec(m[2]!)?.[1]?.split(',').map((s) => s.trim());
      return name && values ? values.map((v) => name.replace('${{ matrix.shard }}', v)) : [m[1]!];
    })
    .sort();
  assert.deepEqual([...REQUIRED_CHECKS].sort(), pushChecks(ci), 'обязательные проверки защиты = задания каждого push в ci.yml');
  // Зубы [Р-94]: третий шард или новое задание каждого push без строки в защите — расхождение (push в main ждал бы проверку, которой
  // нет, или новое задание не держало бы main)
  // Шаг 194.2: зубы — от числа шардов, а не от двух (с тремя шардами прежняя замена «[1, 2] → [1, 2, 3]» ничего не меняла бы)
  const shardsIn = (n: number) => Array.from({ length: n }, (_, i) => i + 1).join(', ');
  const oneMore = ci.replace(`shard: [${shardsIn(FAST_SHARDS)}]`, `shard: [${shardsIn(FAST_SHARDS + 1)}]`).replace(`/${FAST_SHARDS})`, `/${FAST_SHARDS + 1})`);
  assert.notEqual(oneMore, ci, 'зубы меняют ci.yml');
  assert.notDeepEqual([...REQUIRED_CHECKS].sort(), pushChecks(oneMore));
  assert.notDeepEqual([...REQUIRED_CHECKS].sort(), pushChecks(ci.replace(/^ {2}full:\n((?: {4}.*\n|\n)*)/m, (job) => job.replace(/^ {4}if:.*\n/m, ''))));

  // Живая защита в форме ответа GET …/protection
  const body = protectionBody();
  const live = {
    required_status_checks: { strict: false, checks: body.required_status_checks.checks },
    enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false },
  };
  assert.deepEqual(protectionFindings(live), []);
  assert.deepEqual(protectionFindings(null), ['ветка не защищена']);
  const without = (patch: object) => protectionFindings({ ...live, ...patch });
  assert.deepEqual(without({ required_status_checks: { checks: body.required_status_checks.checks.slice(1) } }), ['нет обязательных проверок: guards']);
  assert.deepEqual(without({ required_status_checks: { checks: [...body.required_status_checks.checks, { context: 'full', app_id: ACTIONS_APP_ID }] } }),
    ['лишние обязательные проверки: full'], 'ночное задание на push пропущено и засчитано успехом — требовать его бессмысленно');
  assert.deepEqual(without({ required_status_checks: { checks: body.required_status_checks.checks.map((c) => ({ ...c, app_id: null })) } }),
    [`проверку засчитает не только GitHub Actions: ${REQUIRED_CHECKS.join(', ')}`]);
  assert.deepEqual(without({ enforce_admins: { enabled: false } }), ['владелец обходит защиту (enforce_admins выключен)'],
    'по умолчанию защита не действует на админов, а в main пушит владелец');
  assert.deepEqual(without({ allow_force_pushes: { enabled: true } }), ['force-push разрешён']);
  assert.deepEqual(without({ allow_deletions: { enabled: true } }), ['удаление ветки разрешено']);
  assert.deepEqual(without({ required_pull_request_reviews: { required_approving_review_count: 0 } }), ['требуется pull request — ворота пушат напрямую и упрутся в защиту']);
});

/**
 * Шаг 194.2 (решение владельца по #46): смена числа шардов меняет у защиты main ТОЛЬКО имена обязательных проверок. `set-checks` шлёт
 * PATCH одного раздела (а не PUT всей защиты, который сбросил бы настройки, которых нет в protectionBody) и после сверяет снимки
 */
test('шаг 194.2: set-checks меняет только список обязательных проверок; всё остальное в защите сверяется до и после', () => {
  const live = {
    url: 'https://api.github.test/protection',
    required_status_checks: { url: 'https://api.github.test/rsc', strict: false, contexts: ['guards', 'fast (1/2)'],
      checks: [{ context: 'guards', app_id: ACTIONS_APP_ID }, { context: 'fast (1/2)', app_id: ACTIONS_APP_ID }] },
    enforce_admins: { url: 'https://api.github.test/ea', enabled: true },
    allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false }, required_linear_history: { enabled: false },
  };
  // Тело PATCH: новые проверки, strict — как у живой защиты (у main — false; true сделал бы push зависимым от «ветка обновлена»)
  assert.deepEqual(checksPatchBody(live), { strict: false, checks: REQUIRED_CHECKS.map((context) => ({ context, app_id: ACTIONS_APP_ID })) });
  assert.equal(checksPatchBody({ ...live, required_status_checks: { ...live.required_status_checks, strict: true } }).strict, true);
  assert.ok(REQUIRED_CHECKS.includes(`fast (${FAST_SHARDS}/${FAST_SHARDS})`) && REQUIRED_CHECKS.filter((c) => c.startsWith('fast (')).length === FAST_SHARDS);
  // Смена только проверок (и их зеркала contexts, и служебных ссылок) — не изменение вне списка
  const swapped = { ...live, url: 'https://api.github.test/other', required_status_checks: { ...live.required_status_checks, contexts: ['x'], checks: [{ context: 'x', app_id: ACTIONS_APP_ID }] } };
  assert.deepEqual(changesOutsideChecks(live, swapped), []);
  // Зубы [Р-94]: любое другое изменение названо путём и значениями
  assert.deepEqual(changesOutsideChecks(live, { ...swapped, enforce_admins: { enabled: false } }), ['enforce_admins.enabled: true → false']);
  assert.deepEqual(changesOutsideChecks(live, { ...swapped, required_status_checks: { ...swapped.required_status_checks, strict: true } }),
    ['required_status_checks.strict: false → true']);
  assert.deepEqual(changesOutsideChecks(live, { ...swapped, required_pull_request_reviews: { required_approving_review_count: 1 } }),
    ['required_pull_request_reviews.required_approving_review_count: — → 1']);
  assert.deepEqual(changesOutsideChecks(live, { ...swapped, required_linear_history: undefined }), ['required_linear_history.enabled: false → —']);
  // Dry-run показывает остающиеся настройки без списка проверок и без ссылок
  assert.deepEqual(settingsOutsideChecks(live), ['allow_deletions.enabled: false', 'allow_force_pushes.enabled: false', 'enforce_admins.enabled: true',
    'required_linear_history.enabled: false', 'required_status_checks.strict: false']);
});

test('Р-236, шаг 110.3: режим исправления — при красной ночи сливается только исправление открытого Issue и только по обоим зелёным прогонам', () => {
  const decide = (lane: 'LIGHT' | 'HEAVY', push: object | null, dispatch: object | null, night: object | null, nightIssue: object | null, repair: number | null) =>
    mergeDecision({ lane, push, dispatch, night, fastForward: true, nightIssue, repair, now: NOW });
  const issue = { number: 19 };
  // Красная ночь 2026-10-31: исправление открытого Issue сливается по обоим зелёным прогонам своего SHA — и у лёгкой полосы
  assert.deepEqual(decide('HEAVY', green, green, red, issue, 19), { action: 'MERGE', why: 'REPAIR_BOTH_GREEN' });
  assert.deepEqual(decide('LIGHT', green, green, red, issue, 19), { action: 'MERGE', why: 'REPAIR_BOTH_GREEN' });
  assert.deepEqual(decide('LIGHT', green, null, red, issue, 19), { action: 'WAIT', why: 'FULL_NOT_STARTED' }, 'полный прогон обязателен и лёгкой полосе');
  assert.deepEqual(decide('LIGHT', green, red, red, issue, 19), { action: 'STOP', why: 'FULL_RED' });
  assert.deepEqual(decide('HEAVY', green, running, red, issue, 19), { action: 'WAIT', why: 'FULL_RUNNING' });
  // Ночь уже не красная, но Issue ещё открыт (его закрывает зелёный прогон main) — тоже исправление
  assert.deepEqual(decide('LIGHT', green, green, green, issue, 19), { action: 'MERGE', why: 'REPAIR_BOTH_GREEN' });
  // Исправление не того Issue или без открытого Issue — стоп: Issue — ручка исправления
  assert.deepEqual(decide('HEAVY', green, green, red, { number: 20 }, 19), { action: 'STOP', why: 'REPAIR_ISSUE_NOT_OPEN' });
  assert.deepEqual(decide('HEAVY', green, green, red, null, 19), { action: 'STOP', why: 'REPAIR_ISSUE_NOT_OPEN' });
  // Без режима исправления — как прежде
  assert.deepEqual(decide('HEAVY', green, green, red, issue, null), { action: 'STOP', why: 'NIGHT_RED' });
  assert.deepEqual(decide('HEAVY', green, green, green, issue, null), { action: 'STOP', why: 'NIGHT_ISSUE_OPEN' });
  // Чинить нечего (ночь зелёная, Issue закрыт) — обычные правила полосы
  assert.deepEqual(decide('LIGHT', green, null, green, null, 19), { action: 'MERGE', why: 'LIGHT_FAST_GREEN' });
});

/**
 * Шаг 222 (решение владельца 2026-12-19): ворота не сливают, если последняя ночь (полный прогон main по расписанию или по запросу на main)
 * старше 48 часов или красная. Возраст — от создания прогона до «сейчас», оба в UTC. GitHub задерживает запуски по расписанию на 5–22 ч
 * и иногда их пропускает; без срока ворота сливали бы по ночи любой давности. Режим исправления — как прежде (шаг 110.3)
 */
test('шаг 222: ворота — последняя ночь старше 48 часов не пускает слияние; режим исправления — как прежде', async () => {
  const night = (createdAt: string, conclusion = 'success') => ({ status: 'completed', conclusion, createdAt });
  const now = Date.parse('2026-12-21T08:00:00Z');
  const decide = (n: object | null, nightIssue: object | null = null, repair: number | null = null) =>
    mergeDecision({ lane: 'HEAVY', push: green, dispatch: green, night: n, fastForward: true, nightIssue, repair, now });
  // Ровно 48 часов — ещё свежая; на секунду старше — стоп
  assert.deepEqual(decide(night('2026-12-19T08:00:00Z')), { action: 'MERGE', why: 'HEAVY_BOTH_GREEN' });
  assert.deepEqual(decide(night('2026-12-19T07:59:59Z')), { action: 'STOP', why: 'NIGHT_STALE' });
  // Ночи нет или время не читается — не свежая
  assert.deepEqual(decide(null), { action: 'STOP', why: 'NIGHT_STALE' });
  assert.deepEqual(decide({ status: 'completed', conclusion: 'success' }), { action: 'STOP', why: 'NIGHT_STALE' });
  assert.deepEqual(decide(night('not a date')), { action: 'STOP', why: 'NIGHT_STALE' });
  // Красная называется первой — и свежая, и старая
  assert.deepEqual(decide(night('2026-12-20T08:00:00Z', 'failure')), { action: 'STOP', why: 'NIGHT_RED' });
  assert.deepEqual(decide(night('2026-12-17T08:00:00Z', 'failure')), { action: 'STOP', why: 'NIGHT_RED' });
  // Режим исправления — как прежде: исправление открытого Issue сливается и при старой ночи; чинить нечего — обычные правила со сроком
  assert.deepEqual(decide(night('2026-12-17T08:00:00Z', 'failure'), { number: 19 }, 19), { action: 'MERGE', why: 'REPAIR_BOTH_GREEN' });
  assert.deepEqual(decide(night('2026-12-17T08:00:00Z'), null, 19), { action: 'STOP', why: 'NIGHT_STALE' });
  // «Сейчас» обязательно: без него срок не проверить, а молча пропустить проверку нельзя
  assert.throws(() => mergeDecision({ lane: 'HEAVY', push: green, dispatch: green, night: green, fastForward: true, nightIssue: null }), /now/);

  // Цикл ворот: часы — свои, по умолчанию настоящие; старая ночь — стоп без пуша, в журнале — время ночи (UTC) и возраст
  const log: Record<string, unknown>[] = [];
  let pushes = 0;
  const result = await gate({
    sha: 'd'.repeat(40), lane: 'HEAVY', now: () => now, sleep: async () => {}, log: (entry: Record<string, unknown>) => log.push(entry),
    read: { run: () => green, night: () => ({ ...night('2026-12-19T07:00:00Z'), databaseId: 5 }), nightIssue: () => null, fastForward: () => true },
    push: async () => { pushes++; return true; },
  });
  assert.deepEqual([result, pushes], ['NOT_MERGED NIGHT_STALE', 0]);
  assert.deepEqual(log[0]!.night, { id: 5, conclusion: 'success', createdAt: '2026-12-19T07:00:00Z', ageHours: 49 });
});

test('Р-236, шаг 110.3: после слияния исправления — полный прогон main (зелёный закроет Issue сторожем); у обычного слияния — нет', async () => {
  const sha = 'e'.repeat(40);
  const repairs: unknown[][] = [];
  const read = (night: object, nightIssue: object | null) => ({ run: () => green, night: () => night, nightIssue: () => nightIssue, fastForward: () => true });
  const common = { sha, push: async () => true, sleep: async () => {}, log: () => {}, now: () => NOW, afterRepair: async (...args: unknown[]) => { repairs.push(args); } };
  assert.equal(await gate({ ...common, lane: 'LIGHT', repair: 19, read: read(red, { number: 19 }) }), `MERGED REPAIR LIGHT ${sha}`);
  assert.deepEqual(repairs, [[19, sha]]);
  assert.equal(await gate({ ...common, lane: 'HEAVY', repair: null, read: read(green, null) }), `MERGED HEAVY ${sha}`);
  assert.equal(repairs.length, 1, 'обычное слияние полный прогон main не запускает');
});

test('Р-236: ворота сливают только fast-forward — проверка на настоящих репозиториях git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-lanes-ff-'));
  try {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=ci-lanes', '-c', 'user.email=ci-lanes@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();
    const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), file); git(cwd, 'add', file); git(cwd, 'commit', '-q', '-m', file); return git(cwd, 'rev-parse', 'HEAD'); };
    git(dir, 'init', '-q', '--bare', 'remote.git');
    git(dir, 'clone', '-q', join(dir, 'remote.git'), 'work');
    const work = join(dir, 'work');
    commit(work, 'a');
    git(work, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    git(work, 'checkout', '-q', '-b', 'step');
    const step = commit(work, 'b');
    assert.equal(isFastForward(step, { cwd: work }), true, 'ветка шага поверх main — перематывается');
    // main ушёл вперёд (другой шаг слит): тот же проверенный SHA больше не перематывается
    git(work, 'checkout', '-q', '-b', 'other', 'origin/main');
    commit(work, 'c');
    git(work, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    assert.equal(isFastForward(step, { cwd: work }), false, 'main ушёл вперёд — не fast-forward');
    // Перебазированный шаг — новый SHA: перематывается, но его прогонов ещё нет (ворота ищут прогоны по точному SHA)
    git(work, 'checkout', '-q', 'step');
    git(work, 'rebase', '-q', 'origin/main');
    const rebased = git(work, 'rev-parse', 'HEAD');
    assert.notEqual(rebased, step);
    assert.equal(isFastForward(rebased, { cwd: work }), true);
    assert.deepEqual(mergeDecision({ lane: 'HEAVY', push: null, dispatch: null, night: green, fastForward: true, nightIssue: null, now: NOW }), { action: 'WAIT', why: 'FAST_NOT_STARTED' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Р-236: сбой чтения GitHub — ожидание, а не конец ворот; слияние — только после прочитанных зелёных прогонов', async () => {
  const sha = 'f'.repeat(40);
  const run = async (partial: { run: (event: string) => unknown; night: () => unknown; fastForward: () => unknown; nightIssue?: () => unknown }, pushes: boolean[] = [true], maxPolls = 10) => {
    const read = { nightIssue: () => null, ...partial };
    const log: Record<string, unknown>[] = [];
    let pushed = 0;
    const result = await gate({ sha, lane: 'HEAVY', read, push: async () => pushes[pushed++] ?? true, sleep: async () => {}, log: (entry: Record<string, unknown>) => log.push(entry), maxPolls, now: () => NOW });
    return { result, whys: log.map((l) => l.why), pushed };
  };
  // Шаг 110, первый настоящий запуск ворот: `gh run list` — «TLS handshake timeout», ворота упали, прогоны шли дальше без слияния
  let calls = 0;
  const flaky = await run({ run: () => { if (++calls <= 2) throw new Error('net/http: TLS handshake timeout'); return green; }, night: () => green, fastForward: () => true });
  assert.equal(flaky.result, `MERGED HEAVY ${sha}`);
  assert.deepEqual(flaky.whys, ['READ_FAILED', 'HEAVY_BOTH_GREEN']);
  assert.equal(flaky.pushed, 1);
  // Сеть так и не вернулась — ни одного пуша, честный конец по сроку
  const down = await run({ run: () => green, night: () => { throw new Error('TLS handshake timeout'); }, fastForward: () => true });
  assert.deepEqual([down.result, down.pushed], ['NOT_MERGED TIMEOUT', 0]);
  // git fetch для проверки fast-forward не прошёл — тоже ожидание, не слияние
  const noFetch = await run({ run: () => green, night: () => green, fastForward: () => { throw new Error('fetch failed'); } });
  assert.deepEqual([noFetch.result, noFetch.pushed], ['NOT_MERGED TIMEOUT', 0]);
  // Пуш не прошёл — следующий опрос пробует снова
  const retried = await run({ run: () => green, night: () => green, fastForward: () => true }, [false, true]);
  assert.deepEqual([retried.result, retried.pushed], [`MERGED HEAVY ${sha}`, 2]);
  // Main ушёл вперёд во время ожидания — стоп, а не пуш
  const moved = await run({ run: () => green, night: () => green, fastForward: () => false });
  assert.deepEqual([moved.result, moved.pushed], ['NOT_MERGED NOT_FAST_FORWARD', 0]);
  // Открытый Issue красной ночи — стоп; не прочитался — ожидание, а не «Issue нет»
  const issue = await run({ run: () => green, night: () => green, fastForward: () => true, nightIssue: () => ({ number: 7 }) });
  assert.deepEqual([issue.result, issue.pushed], ['NOT_MERGED NIGHT_ISSUE_OPEN', 0]);
  const issueUnread = await run({ run: () => green, night: () => green, fastForward: () => true, nightIssue: () => { throw new Error('HTTP 502'); } });
  assert.deepEqual([issueUnread.result, issueUnread.pushed], ['NOT_MERGED TIMEOUT', 0]);
});

test('Р-236: сторож ночи — красная ночь открывает Issue, повторная дописывает комментарий, зелёная закрывает', () => {
  const needs = {
    fast: { result: 'success' }, guards: { result: 'success' }, 'clickhouse-compression': { result: 'success' },
    full: { result: 'failure' }, 'demo-day': { result: 'success' }, 'shadow-day': { result: 'success' }, chaos: { result: 'cancelled' }, scale: { result: 'success' },
  };
  const failed = failedJobs(needs);
  assert.deepEqual(failed, [{ job: 'chaos', result: 'cancelled' }, { job: 'full', result: 'failure' }], 'снятое задание — тоже не зелёная ночь');
  assert.deepEqual(failedJobs({ ...needs, full: { result: 'success' }, chaos: { result: 'skipped' } }), [{ job: 'chaos', result: 'skipped' }], 'пропущенное задание — ночь неполная');
  const base = { date: '2026-10-30', runUrl: 'https://github.com/example/repo/actions/runs/1', sha: 'a'.repeat(40), event: 'schedule', owner: 'owner-example' };

  const created = nightIssuePlan({ ...base, failed, openIssues: [] });
  assert.equal(created.kind, 'CREATE');
  assert.equal(created.title, 'Красная ночь 2026-10-30');
  for (const part of [base.runUrl, '`full` — failure', '`chaos` — cancelled', 'aaaaaaaaaaaa', '@owner-example']) assert.ok(created.body.includes(part), part);
  assert.deepEqual(nightIssueCommands(created).map((args) => args.slice(0, 2)), [['label', 'create'], ['issue', 'create']]);
  assert.ok(nightIssueCommands(created)[1]!.includes(NIGHT_LABEL), 'Issue помечен меткой, по которой его находят ворота и сторож');

  // Повторная красная ночь — комментарий в открытый (самый ранний), нового Issue нет
  const open = [{ number: 12, createdAt: '2026-10-31T03:50:00Z' }, { number: 9, createdAt: '2026-10-30T03:50:00Z' }];
  const again = nightIssuePlan({ ...base, date: '2026-10-31', failed, openIssues: open });
  assert.deepEqual([again.kind, again.numbers], ['COMMENT', [9]]);
  assert.ok(again.body.includes('2026-10-31') && again.body.includes('`full` — failure') && !again.body.includes('@owner-example'));
  assert.deepEqual(nightIssueCommands(again), [['issue', 'comment', '9', '--body', again.body]]);

  // Зелёная ночь — комментарий и закрытие всех открытых; без открытых — ничего не пишет
  const closed = nightIssuePlan({ ...base, date: '2026-11-01', failed: [], openIssues: open });
  assert.deepEqual([closed.kind, closed.numbers], ['CLOSE', [9, 12]]);
  assert.deepEqual(nightIssueCommands(closed).map((args) => args.slice(0, 3)), [['issue', 'close', '9'], ['issue', 'close', '12']]);
  assert.ok(closed.body.includes('2026-11-01') && closed.body.includes(base.runUrl));
  assert.deepEqual(nightIssueCommands(nightIssuePlan({ ...base, failed: [], openIssues: [] })), []);
});

/**
 * Р-236, п. 3: полный прогон main — ночью по расписанию; задания полного прогона (полный, сутки демо и тени, хаос, масштаб) идут по
 * расписанию и по запросу, а не на каждый push — тяжёлая полоса запускает их на ветке до слияния, лёгкая их до ночи не ждёт.
 * Быстрые задания (fast, guards, замер сжатия) — на каждый push
 */
const FULL_JOBS = ['full', 'mutations', 'demo-day', 'shadow-day', 'chaos', 'scale'];
const FAST_JOBS = ['fast', 'guards', 'clickhouse-compression'];
const NIGHT_CONDITION = "if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'";

function workflowFindings(ci: string): string[] {
  const findings: string[] = [];
  const on = /^on:\n((?: {2}.*\n|\n)*)/m.exec(ci)?.[1] ?? '';
  const cron = /^ {2}schedule:\n {4}- cron: '([^']+)'/m.exec(on)?.[1];
  if (!cron) findings.push('нет ночного расписания on.schedule');
  else if (!/^\d{1,2} \d{1,2} \* \* \*$/.test(cron) || cron.startsWith('0 ')) findings.push(`расписание не раз в сутки или в начале часа: ${cron}`);
  if (!/^ {2}push:/m.test(on) || !/^ {2}workflow_dispatch:/m.test(on)) findings.push('push и workflow_dispatch должны остаться');
  const jobs = new Map([...ci.slice(ci.indexOf('\njobs:\n')).matchAll(/^ {2}([a-z-]+):\n((?: {4}.*\n|\n)*)/gm)].map((m) => [m[1]!, m[2]!]));
  for (const job of FULL_JOBS) {
    const body = jobs.get(job);
    if (!body) findings.push(`нет задания ${job}`);
    else if (!body.split('\n').some((line) => line.trim() === NIGHT_CONDITION)) findings.push(`${job}: не только ночью и по запросу`);
  }
  // Шаг 111.1 (красная ночь 2026-11-03): каталог мутаций целиком и все тесты одним заданием шли 86–117 минут при пределе 110 — на
  // медленном раннере задание снималось по пределу. Каталог целиком — своим заданием mutations, задание full его не гоняет
  if (!/run: node scripts\/db\/mutation-check\.mjs --jobs \d+$/m.test(jobs.get('mutations') ?? '')) findings.push('mutations: не проверяет каталог мутаций целиком');
  if (/mutation-check\.mjs/.test(jobs.get('full') ?? '')) findings.push('full: каталог мутаций и все тесты — одним заданием');
  for (const job of FAST_JOBS) {
    const body = jobs.get(job);
    if (!body) findings.push(`нет задания ${job}`);
    else if (/^ {4}if:/m.test(body)) findings.push(`${job}: быстрое задание должно идти на каждый push`);
  }
  // Довесок к Р-236: сторож ночи — после ВСЕХ заданий, при любом их исходе, только на main ночью или по запросу, с правом на Issues
  const watch = jobs.get('night-watch');
  if (!watch) findings.push('нет задания night-watch');
  else {
    const needs = /^ {4}needs: \[([^\]]*)\]/m.exec(watch)?.[1]?.split(',').map((s) => s.trim()) ?? [];
    const missing = [...jobs.keys()].filter((j) => j !== 'night-watch' && !needs.includes(j));
    if (missing.length > 0) findings.push(`night-watch: не ждёт ${missing.join(', ')}`);
    if (watch.split('\n').find((line) => /^ {4}if:/.test(line))?.trim() !== WATCH_CONDITION) findings.push('night-watch: не при любом исходе ночи на main');
    if (!/^ {6}issues: write$/m.test(watch)) findings.push('night-watch: нет права issues: write');
    if (!/run: node scripts\/night-watch\.mjs$/m.test(watch)) findings.push('night-watch: не запускает scripts/night-watch.mjs');
  }
  // Шаг 222: ночь проверяет суточный скан безопасности — на main по расписанию и по запросу (иначе сторож ночи считал бы его пропущенным)
  const security = jobs.get('security-watch');
  if (!security) findings.push('нет задания security-watch');
  else {
    if (security.split('\n').find((line) => /^ {4}if:/.test(line))?.trim() !== SECURITY_WATCH_CONDITION) findings.push('security-watch: не ночью на main');
    if (!/^ {6}actions: read$/m.test(security)) findings.push('security-watch: нет права actions: read');
    if (!/^ {6}issues: write$/m.test(security)) findings.push('security-watch: нет права issues: write');
    if (!/run: node scripts\/schedule-watch\.mjs security$/m.test(security)) findings.push('security-watch: не запускает scripts/schedule-watch.mjs security');
  }
  return findings;
}
const SECURITY_WATCH_CONDITION = "if: github.ref == 'refs/heads/main' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')";
const WATCH_CONDITION = "if: always() && github.ref == 'refs/heads/main' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')";

test('Р-236: ночной полный прогон main по расписанию; полные задания — ночью и по запросу, быстрые — на каждый push', () => {
  const ci = read('.github/workflows/ci.yml');
  assert.deepEqual(workflowFindings(ci), []);
  // Зубы [Р-94]: прежнее условие «на push в main» и пропавшее расписание правило видит
  const old = ci.replaceAll(NIGHT_CONDITION, "if: github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'").replace(/^ {2}schedule:\n {4}- cron: '[^']+'.*\n/m, '');
  assert.deepEqual(workflowFindings(old), ['нет ночного расписания on.schedule', ...FULL_JOBS.map((j) => `${j}: не только ночью и по запросу`)]);
  assert.deepEqual(workflowFindings(ci.replace(/- cron: '[^']+'/, "- cron: '0 2 * * *'")), ["расписание не раз в сутки или в начале часа: 0 2 * * *"],
    'начало часа — время наибольшей нагрузки GitHub Actions: запуск сдвигают или снимают');
  // Зубы сторожа: забытое задание в needs, if: failure() (зелёная ночь не закрыла бы Issue), без права на Issues
  assert.deepEqual(workflowFindings(ci.replace(/^( {4}needs: \[[^\]]*), scale\]/m, '$1]')), ['night-watch: не ждёт scale']);
  assert.deepEqual(workflowFindings(ci.replace('if: always() &&', 'if: failure() &&')), ['night-watch: не при любом исходе ночи на main']);
  // Зубы шага 111.1: каталог мутаций вернулся в full — находка; задание mutations гоняет только критичные строки — находка
  const back = ci.replace("        run: node scripts/test-all.mjs --scope=full --ci", "        run: node scripts/db/mutation-check.mjs --jobs 3 && node scripts/test-all.mjs --scope=full --ci");
  assert.deepEqual(workflowFindings(back), ['full: каталог мутаций и все тесты — одним заданием']);
  const critical = ci.replace(/^( {2}mutations:\n(?: {4}.*\n|\n)*?.*mutation-check\.mjs) --jobs 3$/m, '$1 --critical --jobs 3');
  assert.notEqual(critical, ci);
  assert.deepEqual(workflowFindings(critical), ['mutations: не проверяет каталог мутаций целиком']);
  assert.deepEqual(workflowFindings(ci.replace(/^ {6}issues: write\n/m, '')), ['night-watch: нет права issues: write']);
  // Зубы шага 222: ночь не проверяет скан безопасности, проверяет на каждом push или не ту сторону
  const security = /^ {2}security-watch:\n(?: {4}.*\n|\n)*/m.exec(ci)?.[0] ?? '';
  assert.ok(security.length > 0, 'задание security-watch в ci.yml');
  assert.deepEqual(workflowFindings(ci.replace(security, '').replace(', security-watch', '')), ['нет задания security-watch']);
  assert.deepEqual(workflowFindings(ci.replace(security, security.replace(/^ {4}if: .*\n/m, ''))), ['security-watch: не ночью на main']);
  assert.deepEqual(workflowFindings(ci.replace('schedule-watch.mjs security', 'schedule-watch.mjs night')), ['security-watch: не запускает scripts/schedule-watch.mjs security']);
});

/**
 * Шаг 217 (находка подготовки сканеров безопасности): ворота и сторож читают прогоны ТОЛЬКО процесса `ci`. До шага `gh run list`
 * звался без `--workflow`: второй процесс с запуском по push или по расписанию (сканеры `security.yml`) подменил бы ворота — прогон
 * сканеров ветки читался бы как быстрый прогон CI, а его ночной запуск — как ночь main. Правило: каждый вызов `run list` в скриптах
 * называет процесс. Положительный контроль — прежняя строка ворот.
 */
test('шаг 217: каждый вызов gh run list в скриптах называет процесс (--workflow)', () => {
  /** Вызовы `['run', 'list', …]` строки, где нет `--workflow` */
  const unnamed = (text: string): string[] => [...text.matchAll(/\[\s*'run'\s*,\s*'list'[^\]]*\]/g)].map((m) => m[0]).filter((call) => !/'--workflow'/.test(call));
  assert.equal(unnamed("gh(['run', 'list', '--branch', branch, '--event', event, '--limit', '30', '--json', FIELDS])").length, 1, 'детектор ловит прежний вызов ворот');
  assert.equal(unnamed("gh(['run', 'list', '--workflow', 'ci.yml', '--branch', branch, '--event', event])").length, 0, 'вызов с --workflow нарушением не считается');
  const dir = new URL('scripts/', root);
  const found: string[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) {
    for (const call of unnamed(read(`scripts/${name}`))) found.push(`scripts/${name}: ${call}`);
  }
  assert.deepEqual(found, [], 'прогоны читаются только у процесса ci — иначе сканеры подменят ворота и ночь');
});
