import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * Р-146 (шаг 32): находка, пойманная ревьюером или мутацией, закрывается ПРАВИЛОМ там, где это возможно. Ревьюер и мутация
 * ловят случайно — правило ловит всегда.
 *
 * Здесь — правила уровня репозитория, выросшие из конкретных находок шагов 29–31. У каждого назван свой случай: правило,
 * которое не может назвать, что именно оно поймало, обычно не ловит ничего.
 */

const root = new URL('../../', import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), 'utf8');

/**
 * Находка 15 ревью шага 31: заголовок миграции `0110` называл себя `0111`. Мелочь — пока по заголовкам не начнут искать
 * миграцию, объясняющую поведение базы; тогда это стоит получаса.
 */
test('Р-146: миграция называет в заголовке свой собственный номер (находка 15 ревью шага 31)', () => {
  const numberOf = (text: string) => /^--\s*(\d{4})_/.exec(text.split('\n')[0] ?? '')?.[1] ?? null;
  // Зубы [Р-94]: правило обязано отличать верный заголовок от неверного и от его отсутствия
  assert.equal(numberOf('-- 0110_mass_change_guards.sql: стражи'), '0110');
  assert.equal(numberOf('-- Шаг 32: у файла задания появляются стражи'), null);

  /**
   * Отсутствие номера — тоже нарушение (находка 6 ревью шага 32): первая редакция правила такие файлы ПРОПУСКАЛА, и его
   * собственная новая миграция номера не называла. Старые миграции без номера перечислены поимённо — список закрытый, и
   * новая миграция в него попасть не может.
   */
  const WITHOUT_NUMBER_BEFORE_STEP_32 = new Set(readdirSync(new URL('migrations/', root))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && Number(f.slice(0, 4)) < 113 && numberOf(read(`migrations/${f}`)) === null));
  assert.ok(WITHOUT_NUMBER_BEFORE_STEP_32.size > 0 && WITHOUT_NUMBER_BEFORE_STEP_32.size < 30,
    `старых миграций без номера в заголовке: ${WITHOUT_NUMBER_BEFORE_STEP_32.size}`);

  const wrong: string[] = [];
  for (const file of readdirSync(new URL('migrations/', root)).filter((f) => /^\d{4}_.*\.sql$/.test(f))) {
    const declared = numberOf(read(`migrations/${file}`));
    if (declared === null) {
      if (!WITHOUT_NUMBER_BEFORE_STEP_32.has(file)) wrong.push(`${file} не называет своего номера`);
    } else if (declared !== file.slice(0, 4)) wrong.push(`${file} называет себя ${declared}`);
  }
  assert.deepEqual(wrong, [], 'миграция называет чужой номер или не называет своего: по заголовку её потом не найти');
});

/**
 * Находка 23 ревью шага 29: номера открытых вопросов дублировались (OQ-197 и OQ-200 описаны дважды), а ссылки на них
 * расходились. Номер — это адрес решения; два решения по одному адресу означают, что ссылка ведёт не туда.
 */
test('Р-146: номера решений и открытых вопросов не повторяются, ссылки разрешаются (находка 23 ревью шага 29)', () => {
  /** Номер объявлен там, где строка таблицы ИМ НАЧИНАЕТСЯ: `| Р-145 | …`. Упоминание в тексте объявлением не считается */
  const declared = (text: string, prefix: string) => {
    const seen = new Set<string>();
    const twice: string[] = [];
    for (const line of text.split('\n')) {
      const hit = new RegExp(`^\\|\\s*(?:~~)?${prefix}-(\\d+)`).exec(line);
      if (!hit) continue;
      const id = `${prefix}-${hit[1]}`;
      // Зачёркнутая строка — прежняя формулировка того же номера, а не второе решение
      if (line.includes('~~') && line.slice(0, line.indexOf('|', 2)).includes('~~')) continue;
      if (seen.has(id)) twice.push(id); else seen.add(id);
    }
    return { seen, twice };
  };
  // Зубы: правило обязано увидеть повтор и не считать повтором зачёркнутую прежнюю формулировку
  assert.deepEqual(declared('| Р-1 | a |\n| Р-1 | b |', 'Р').twice, ['Р-1']);
  assert.deepEqual(declared('| OQ-9 | B | новое |\n| ~~OQ-9~~ | — | прежняя формулировка |', 'OQ').twice, []);

  const decisions = declared(read('docs/decisions.md'), 'Р');
  const questions = declared(read('docs/open-questions.md'), 'OQ');
  /** Та же таблица в постоянном контексте проекта: её читают чаще, чем сам реестр решений */
  const contextTable = declared(read('CLAUDE.md'), 'Р');
  assert.deepEqual([...decisions.twice, ...questions.twice, ...contextTable.twice], [],
    'один номер у двух строк: ссылка на него ведёт в обе сразу');
  assert.ok(decisions.seen.size > 140 && questions.seen.size > 180, `правилу есть что проверять: ${decisions.seen.size}/${questions.seen.size}`);

  /** Ссылка из постоянного контекста проекта обязана разрешаться: CLAUDE.md читают как оглавление */
  const context = read('CLAUDE.md');
  const dangling = [...new Set([...context.matchAll(/\bOQ-(\d+)\b/g)].map((h) => `OQ-${h[1]}`))]
    .filter((id) => !questions.seen.has(id));
  assert.deepEqual(dangling, [], 'CLAUDE.md ссылается на открытый вопрос, которого нет в docs/open-questions.md');
});

/**
 * Находка 18 ревью шага 29 (осталась в OQ-204): сборка перестала выполнять `test`-скрипты пакетов — файлы запускает раннер
 * своими флагами. Значит флаг, нужный пакету и добавленный в его скрипт, в сборке НЕ применится: пакет у себя зелёный, CI
 * гоняет не то же самое.
 */
test('Р-146: флаг, нужный пакету для тестов, есть и у раннера сборки (находка 18 ревью шага 29)', () => {
  const runner = read('scripts/test-all.mjs');
  const runnerArgs = /const args = \[([^\]]*)\]/.exec(runner)?.[1] ?? '';
  const runnerFlags = new Set([...runnerArgs.matchAll(/'(--[^']+)'/g)].map((h) => h[1]!));
  assert.ok(runnerFlags.has('--experimental-strip-types') && runnerFlags.has('--test'), `флаги раннера прочитаны: ${[...runnerFlags]}`);
  /** Вид отчёта на то, ЧТО выполняется, не влияет — он про то, как печатать */
  const COSMETIC = /^--test-reporter/;

  const missing: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(new URL(rel, root))) {
      if (name === 'node_modules') continue;
      if (name === 'package.json') {
        const script = (JSON.parse(read(`${rel}package.json`)) as { scripts?: Record<string, string> }).scripts?.test;
        for (const flag of (script ?? '').split(/\s+/).filter((a) => a.startsWith('--'))) {
          if (!COSMETIC.test(flag) && !runnerFlags.has(flag)) missing.push(`${rel}: ${flag}`);
        }
      } else if (!name.includes('.')) walk(`${rel}${name}/`);
    }
  };
  for (const dir of ['packages/', 'apps/', 'services/', 'tests/']) walk(dir);
  assert.deepEqual(missing, [], 'пакет просит флаг, которого раннер сборки не передаёт: у себя пакет зелёный, в CI — другое');
});

/**
 * Р-145 (шаг 32), находка 9 ревью шага 32: список видов, отдающих файл, живёт в ДВУХ местах — в базе (0113) и в коде
 * (`FILE_PRODUCING_JOB_KINDS`). Разойтись они могут молча: вид, забытый в базе, упадёт в проде отказом `insufficient_privilege`
 * уже после того, как задание отработало, и продавец увидит непонятный код.
 */
test('Р-145: список видов, отдающих файл, одинаков в базе и в коде (находка 9 ревью шага 32)', async () => {
  const kindsIn = (text: string, marker: RegExp) => {
    const body = marker.exec(text)?.[1] ?? '';
    return [...body.matchAll(/'([A-Z_]+)'/g)].map((h) => h[1]!).sort();
  };
  // Шаг 104: список в базе дополняется строками `UNION ALL SELECT unnest(ARRAY[...])` (прежний текст цитирует каталог мутаций) — читаются все
  const dbKinds = (text: string) => {
    const body = /FUNCTION security\.file_producing_job_kinds\(\)[\s\S]*?\$fn\$([\s\S]*?)\$fn\$/.exec(text)?.[1] ?? '';
    return [...body.matchAll(/unnest\(ARRAY\[([^\]]*)\]/g)].flatMap((x) => [...x[1]!.matchAll(/'([A-Z_]+)'/g)].map((h) => h[1]!)).sort();
  };
  /**
   * Шаг 99: список переопределяется миграциями (0113, 0193) — действует ПОСЛЕДНЯЯ, что его определяет. Правило берёт её, а не первую:
   * иначе оно сверяло бы код с отменённым списком
   */
  const { readdirSync } = await import('node:fs');
  const defining = readdirSync(new URL('migrations/', root)).filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => /FUNCTION security\.file_producing_job_kinds\(\)/.test(read(`migrations/${f}`)));
  const inDb = dbKinds(read(`migrations/${defining.at(-1)}`));
  const inCode = kindsIn(read('packages/pricing-pipeline/src/store.ts'),
    /FILE_PRODUCING_JOB_KINDS[^=]*=\s*\[([^\]]*)\]/);
  // Зубы: правило обязано что-то прочитать, а не сравнить два пустых списка
  assert.ok(defining.length >= 3 && inDb.length === 5 && inCode.length === 5, `списки прочитаны (${defining.at(-1)}): база ${inDb}, код ${inCode}`);
  assert.deepEqual(inCode, inDb, 'список видов с файлом разошёлся между базой и кодом: база откажет уже после работы задания');
});

/**
 * Р-148 (шаг 33): репозиторий ПУБЛИЧНЫЙ, и логи доказательств в нём не несут путей файловой системы машины разработчика,
 * имён пользователей и внутренних адресов.
 *
 * Логи доказательств попадают в репозиторий как есть — их для того и хранят, чтобы отчёт можно было проверить. Но вывод
 * тестов полон стек-трейсов, а стек-трейс несёт абсолютный путь: до шага 33 в шести логах был виден домашний каталог
 * разработчика и рабочий каталог сессии. Само по себе это не секрет, но это шум, который никому не нужен, и он копится:
 * следующий лог принесёт его снова.
 */
test('Р-148: доказательства не несут путей машины разработчика и внутренних адресов', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  /**
   * Что запрещено: домашний каталог человека, рабочий каталог сессии и адрес из частной сети. Путь раннера сборки
   * (`/home/runner/...`) разрешён намеренно: он одинаков у всех, ничего не раскрывает и приходит из публичных логов CI.
   */
  const LEAKS_A_PATH = /\/Users\/[^\s'")\]]+|\/home\/(?!runner\b)[a-z][^\s'")\]]*|[A-Za-z]:\\+[Uu]sers\\+|(?:\/private)?\/tmp\/claude-|\/var\/folders\/[\w+/-]{6,}|(?<![\w/])~\/[\w.-]+\/|\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/;
  // Зубы [Р-94]: правило обязано ловить ровно то, что шаг 33 из логов и вычистил
  for (const bad of [
    'at /Users/kerim/Desktop/repracer/node_modules/pg/lib/client.js:694:17',
    "location: '/private/tmp/claude-501/-Users-kerim-Desktop-repracer/f1e3c879/scratchpad/snap18e/packages'",
    'at /home/kerim/projects/repracer/index.ts:1:1',
    'connecting to 10.0.3.17:5432',
    'C:\\Users\\kerim\\repracer',
    'cwd: /var/folders/x1/9sd8f7s3/T/repracer-run',
    'смотри ~/repracer/docs/evidence',
  ]) assert.match(bad, LEAKS_A_PATH, `правило обязано ловить: ${bad.slice(0, 60)}`);
  /** Чего ловить не должно: путь внутри репозитория, путь раннера сборки и локальная петля */
  for (const fine of [
    'at <repo>/packages/pricing-store-pg/src/db.ts:80:16',
    'at file:///home/runner/work/repracer/repracer/services/pricing-worker/test/order.test.ts:240:10',
    'REPRACER_PG_URL: postgres://svc_app@127.0.0.1:5432/repracer_eu',
    'подключение к localhost:4318',
  ]) assert.doesNotMatch(fine, LEAKS_A_PATH, `правило не должно ловить: ${fine.slice(0, 60)}`);

  const root = new URL('../../', import.meta.url);
  const offenders: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(new URL(rel, root))) {
      const child = `${rel}${name}`;
      if (statSync(new URL(child, root)).isDirectory()) { walk(`${child}/`); continue; }
      if (!/\.(md|log|txt|json|jsonl|ya?ml|sh|mjs|sql)$/.test(name)) continue;
      // Сам разбор истории называет найденные пути как находку — иначе о них нельзя написать
      if (child === 'docs/evidence/step33-history-audit.md') continue;
      for (const line of readFileSync(new URL(child, root), 'utf8').split('\n')) {
        if (LEAKS_A_PATH.test(line)) { offenders.push(`${child}: ${line.trim().slice(0, 70)}`); break; }
      }
    }
  };
  /**
   * Смотрится ВЕСЬ репозиторий, а не только `docs/` (находка 8 ревью шага 33): первая редакция обещала «доказательства», а
   * путь машины так же легко попадает в README, в пример конфигурации или в скрипт.
   */
  for (const dir of ['docs/', 'deploy/', 'scripts/', 'tests/', 'infra/']) walk(dir);
  for (const file of ['README.md', 'CLAUDE.md', 'NOTICE.md']) {
    for (const line of readFileSync(new URL(file, root), 'utf8').split('\n')) {
      if (LEAKS_A_PATH.test(line)) { offenders.push(`${file}: ${line.trim().slice(0, 70)}`); break; }
    }
  }
  assert.deepEqual(offenders, [], 'доказательство несёт путь машины разработчика: репозиторий публичный [Р-148]');
});

/**
 * Р-177 (шаг 43): токен канала — секрет, и в репозитории его не бывает НИГДЕ: ни в доказательствах, ни в логах, ни в
 * фикстурах, ни в коде. Синтетические токены тестов с шага 33 несут приставку `syn-` — по ней правило отличает синтетику
 * от настоящего токена, попавшего в файл (например, с выводом прогона на настоящем аккаунте).
 *
 * Формы — те же, что маскирует журнал процессов (`packages/channel-oauth/src/redact.ts`): новая форма добавляется в оба места.
 */
test('Р-177: в репозитории нет токенов каналов — только синтетика с приставкой syn-', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const TOKEN = /Atz[ar]\|(?!syn)[A-Za-z0-9_\-+/=.]{12,}|v\^1\.\d+#i\^1#(?!syn)[^\s"'`$]{12,}/;
  // Зубы [Р-94]: правило обязано ловить токены формы из документации Amazon и формы eBay. Контроли склеены из частей —
  // иначе правило нашло бы их в этом файле
  const glue = (...parts: string[]) => parts.join('');
  for (const bad of [
    glue('refresh_token: Atz', 'r|IwEBIJ5xQh3dexampleexampleexample'),
    glue('"access_token":"Atz', 'a|IQEBLjAsAhRmHjNgHpi0U-Dme37rR6CuUpSR"'),
    glue('token v^1.1#', 'i^1#r^1#p^3#f^0#I^3#t^Ul4xMF8yOkE2RTc5'),
  ]) assert.match(bad, TOKEN, `правило обязано ловить: ${bad.slice(0, 30)}`);
  // Синтетика тестов и упоминание формы в тексте — не токен
  for (const fine of ['Atzr|syn-refresh-token-0001', 'Atzr|synthetic-refresh', 'формы `Atzr|…`, `Atza|…`', 'startsWith(\'Atzr|\')', 'v^1.1#i^1#r#abc']) {
    assert.doesNotMatch(fine, TOKEN, `правило не должно ловить: ${fine}`);
  }
  const root = new URL('../../', import.meta.url);
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString('utf8').split('\n').filter(Boolean);
  assert.ok(files.length > 500, `список файлов репозитория подозрительно мал: ${files.length}`);
  const offenders: string[] = [];
  for (const file of files) {
    if (!/\.(ts|tsx|mjs|js|json|jsonl|md|log|txt|ya?ml|sh|sql|env|example|html)$/.test(file) || !existsSync(new URL(file, root))) continue;
    const text = readFileSync(new URL(file, root), 'utf8');
    const hit = TOKEN.exec(text);
    if (hit) offenders.push(`${file}: ${hit[0].slice(0, 8)}…`);
  }
  assert.deepEqual(offenders, [], 'в репозитории строка формы токена канала без приставки syn- [Р-177]');
});

/**
 * Шаг 44 (находка 1 ревью): обязательная переменная профиля production (`${VAR:?…}`) должна быть в окружении, которым
 * CI поднимает профиль (`scripts/deploy-smoke.sh`). Проверка конфигурации подставляет значения сама и зеленеет, а подъём
 * падает до первого контейнера — класс критичной находки шага 40.
 */
test('шаг 44: каждая обязательная переменная профиля production задана подъёмом профиля в CI', async () => {
  const { readFileSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);
  const required = (text: string) => [...text.matchAll(/\$\{([A-Z0-9_]+):\?/g)].map((m) => m[1]!);
  // Зубы [Р-94]: разбор находит обязательную переменную
  assert.deepEqual(required('X: ${REPRACER_A:?set it} Y: ${REPRACER_B:-}'), ['REPRACER_A']);
  const compose = readFileSync(new URL('deploy/production/compose.yaml', root), 'utf8');
  const smoke = readFileSync(new URL('scripts/deploy-smoke.sh', root), 'utf8');
  const vars = required(compose);
  assert.ok(vars.length >= 4, `обязательных переменных профиля: ${vars.length}`);
  const missing = vars.filter((v) => !smoke.includes(`${v}=`));
  assert.deepEqual(missing, [], 'профиль production требует переменную, которой подъём в CI не задаёт');
});

/**
 * Шаг 44 (находка 10 ревью): ссылка приглашения из письма ведёт на маршрут страницы консоли `/invite`. Пример,
 * указывающий другой путь, отдаёт владельцу обычную страницу входа, и пилот не заводится.
 */
test('шаг 44: адрес приглашения в примерах развёртываний — маршрут страницы консоли /invite', async () => {
  const { readFileSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);
  const login = readFileSync(new URL('apps/console/src/login.ts', root), 'utf8');
  assert.match(login, /pathname === '\/invite'/, 'страница ловит ссылку приглашения на /invite');
  for (const file of ['deploy/operator/operator.env.example', 'scripts/deploy-smoke.sh', 'scripts/deploy-config-check.mjs']) {
    const urls = [...readFileSync(new URL(file, root), 'utf8').matchAll(/REPRACER_OPERATOR_INVITATION_URL[=:]\s*'?([^\s'"]+)/g)].map((m) => m[1]!);
    assert.ok(urls.length > 0, `${file}: адрес приглашения задан`);
    for (const u of urls) assert.match(u, /\/invite$/, `${file}: ${u}`);
  }
});

/**
 * OQ-183, OQ-194, задача E шага 33: внешний контроль покрывает ВСЕ разворачиваемые процессы, а не только планировщик.
 *
 * Р-127 говорит: работоспособность процесса контролируется извне, потому что изнутри остановленный процесс о себе не
 * сообщает. Но само по себе это свойство держалось перечислением: три процесса по очереди научили отмечаться, и ничто не
 * мешало четвёртому появиться молчащим. Правило проверяет то, что должно быть верно и для процесса, которого ещё нет.
 */
test('Р-127: каждый разворачиваемый процесс отмечается во внешнем сервисе (OQ-183)', async () => {
  const { readdirSync, readFileSync, existsSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);

  /**
   * «Разворачиваемый» определяется РАЗВЁРТЫВАНИЕМ, а не каталогом `services/` (находка 7 ревью шага 33): первая редакция
   * правила обещала «каждый процесс», а смотрела на `services/*`, и процесс, разворачиваемый иначе, мимо неё прошёл бы.
   * Точку входа называет сам compose развёртывания — оттуда она и берётся.
   */
  const entryPoints: Array<{ deployment: string; main: string }> = [];
  for (const name of readdirSync(new URL('deploy/', root))) {
    // `deploy/ci` — надстройки, которыми сборка поднимает остальные развёртывания, а не процесс
    if (name === 'ci' || !existsSync(new URL(`deploy/${name}/compose.yaml`, root))) continue;
    /**
     * Шаг 37 (находка 10 ревью): профиль берёт сервис ЧУЖОГО развёртывания через `extends`, и его `command:` виден
     * только там. Без раскрытия `extends` правило считало бы, что в профиле процессов продукта нет, — то есть второй
     * процесс, добавленный так же, прошёл бы мимо требования отмечаться. Это находка 7 ревью шага 33 в новой форме.
     */
    const readCompose = (file: string): string => {
      const text = readFileSync(new URL(file, root), 'utf8');
      const included = [...text.matchAll(/extends:\s*\n\s*file:\s*([^\s#]+)/g)].map((x) => x[1]!);
      return [text, ...included.map((rel) => readCompose(`deploy/${name}/${rel}`.replace(/[^/]+\/\.\.\//g, '')))].join('\n');
    };
    const compose = readCompose(`deploy/${name}/compose.yaml`);
    /**
     * Наш процесс в развёртывании узнаётся по тому, что оно запускает ФАЙЛ РЕПОЗИТОРИЯ. Шаг 36: профиль production
     * состоит из чужих образов (обратный прокси, копия базы) — отмечаться там нечему, и требовать отметку не от кого.
     * Правило от этого не слабеет: как только профиль запустит наш файл, отметка станет обязательной — и путь к файлу
     * проверяется целиком, а не только `services/*`.
     */
    /**
     * Наш код узнаётся по ЛЮБОМУ пути репозитория, а не только по `.ts` (находка 16 ревью шага 36): профиль production
     * запускает `backup-loop.sh` — первая редакция правила его не видела. Исключение для профиля из чужих образов —
     * ИМЕНОВАННОЕ, с причиной, а не «в compose есть слово image», которое истинно всегда.
     */
    const ours = [...compose.matchAll(/(?:^|[\s"'[])((?:services|apps|packages|scripts|tests)\/[\w./-]+\.(?:ts|mjs|js|sh))/gm)].map((x) => x[1]!);
    /**
     * Точка входа — то, что развёртывание ЗАПУСКАЕТ (`command:` или `entrypoint:`), а не файл с подходящим именем
     * (шаг 37): консоль запускается файлом `apps/console/server/console-service.ts`, и правило по имени его не видело
     * бы — то есть новый разворачиваемый процесс прошёл бы мимо требования отмечаться.
     */
    const launched = new Set([...compose.matchAll(/^\s*(?:command|entrypoint):.*$/gm)]
      .flatMap((line) => [...line[0].matchAll(/((?:services|apps|packages|scripts|tests)\/[\w./-]+\.(?:ts|mjs|js|sh))/g)].map((x) => x[1]!)));
    const entryLike = ours.filter((f) => launched.has(f) && !/\.sh$/.test(f));
    if (entryLike.length === 0) {
      /**
       * Шаг 37: именованных исключений больше НЕТ. Профиль production раньше состоял из чужих образов, а теперь берёт
       * консоль через `extends` — и её точка входа видна правилу (находка 10 ревью шага 37). Развёртывание без нашего
       * процесса вовсе — случай, которого сегодня не существует, и притворяться, что он предусмотрен, незачем.
       */
      assert.fail(`развёртывание ${name} не запускает ни одного нашего процесса: ${ours.join(', ') || 'нашего кода в нём нет'}`);
    }
    for (const main of entryLike) {
      // Процессы бэкенда живут в `services/<имя>/src/main.ts`, консоль — в своём приложении: оба варианта названы явно
      assert.match(main, /^(?:services\/[\w-]+\/src\/main\.ts|apps\/[\w-]+\/server\/[\w-]+\.ts)$/,
        `развёртывание ${name} запускает наш код точкой входа процесса: ${main}`);
      entryPoints.push({ deployment: name, main });
    }
  }
  assert.ok(entryPoints.length >= 3, `развёртывания найдены: ${entryPoints.map((e) => e.deployment).join(', ')}`);

  const silent: string[] = [];
  for (const { deployment, main } of entryPoints) {
    // Настройки процесса лежат рядом с его точкой входа: `services/<имя>/src/config.ts` или `apps/<имя>/server/config.ts`
    const dir = main.slice(0, main.lastIndexOf('/'));
    const source = readFileSync(new URL(main, root), 'utf8');
    const configPath = `${dir}/config.ts`;
    const config = existsSync(new URL(configPath, root)) ? readFileSync(new URL(configPath, root), 'utf8') : '';
    // Процесс обязан СТАВИТЬ отметку и обязан уметь объяснить её отсутствие: выключение — только явное
    const beats = /createHeartbeat\s*\(/.test(source) && /heartbeat\.beat\s*\(/.test(source);
    const optOutIsExplicit = /HEARTBEAT\s*===\s*'off'/.test(config);
    if (!beats || !optOutIsExplicit) {
      silent.push(`${deployment} (${main}): отметка ${beats ? 'есть' : 'НЕ СТАВИТСЯ'}, явное выключение ${optOutIsExplicit ? 'есть' : 'ОТСУТСТВУЕТ'}`);
    }
    // Отметка у всех одна и та же: вторая реализация разойдётся с общей [Р-145]
    assert.ok(!existsSync(new URL(`${dir}/heartbeat.ts`, root)), `${deployment}: своя реализация отметки`);
  }
  assert.deepEqual(silent, [], 'разворачиваемый процесс без внешней отметки: его остановку никто не заметит [Р-127]');
});

/**
 * Р-146, находка 10 ревью шага 33: правило «ссылки разрешаются» проверяло только номера открытых вопросов, а файловые
 * ссылки — нет. На том же шаге удалили файл, и три документа стали вести в никуда: реализацию отметки искали бы по
 * ссылке, которой больше нет. Документация, ведущая в 404, хуже её отсутствия — она отнимает время молча.
 */
test('Р-146: ссылка из документации ведёт на существующий файл (находка 10 ревью шага 33)', async () => {
  const { readdirSync, readFileSync, existsSync, statSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);
  const LINK = /\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g;

  const files: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(new URL(rel, root))) {
      const child = `${rel}${name}`;
      if (statSync(new URL(child, root)).isDirectory()) walk(`${child}/`);
      else if (name.endsWith('.md')) files.push(child);
    }
  };
  walk('docs/');
  for (const name of ['README.md', 'CLAUDE.md', 'NOTICE.md']) files.push(name);
  assert.ok(files.length > 50, `документов найдено: ${files.length}`);

  const broken: string[] = [];
  for (const file of files) {
    const dir = file.slice(0, file.lastIndexOf('/') + 1);
    for (const [, target] of readFileSync(new URL(file, root), 'utf8').matchAll(LINK)) {
      // Внешние адреса и якоря внутри страницы — не наше дело: проверяются ссылки на файлы репозитория
      if (/^(https?:|mailto:)/.test(target!) || target!.startsWith('<')) continue;
      const resolved = new URL(target!, new URL(dir, root));
      if (!existsSync(resolved)) broken.push(`${file} → ${target}`);
    }
  }
  assert.deepEqual(broken, [], 'ссылка из документации ведёт на несуществующий файл');
});

/**
 * Находка 1 ревью шага 36: то же правило смотрело ТОЛЬКО `.md`, и профиль production в двух местах отсылал к
 * `scripts/backup-restore-check.mjs`, которого нет. Файлы развёртывания и скрипты оболочки читают в тот же момент, что и
 * документацию, — когда что-то не поднялось, — и ссылка в никуда там стоит ровно столько же времени.
 *
 * Ссылка здесь — не markdown, а путь репозитория внутри комментария или команды: `scripts/…`, `deploy/…`, `packages/…`.
 * Файл окружения (`*.env`) в репозитории отсутствует намеренно (`.gitignore`: секреты не коммитятся) — его образец
 * `*.env.example` и есть то, что должно существовать.
 */
test('Р-146: путь репозитория в развёртывании и скрипте ведёт на существующее место (находка 1 ревью шага 36)', async () => {
  const { readdirSync, readFileSync, existsSync, statSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);
  const TOP = 'scripts|deploy|packages|apps|services|migrations|docs|tests|infra|schemas';
  const REF = new RegExp(`(?:^|[\\s"'\`(<\\[=,])((?:${TOP})/[A-Za-z0-9._/-]+)`, 'g');

  /**
   * СОБИРАЕМЫЕ пути: их в репозитории нет и быть не должно (`.gitignore`), они появляются сборкой. Список именованный и
   * с причиной — иначе правило либо краснеет на чистом клоне (так и случилось в CI шага 37: `apps/console/dist`
   * существовал только у того, кто собирал интерфейс), либо молча разрешает любой несуществующий путь.
   */
  // Шаг 121: версия сборки сервера QA — её пишет deploy/qa/deploy.sh при выкладке (.gitignore)
  const BUILT = ['apps/console/dist', 'deploy/qa/build.env', 'deploy/qa/state', 'deploy/pilot/build.env', 'deploy/pilot/state', 'deploy/pilot/pilot.env'];
  /** Путь, названный текстом, обязан существовать — сам, как образец для оператора или как результат сборки */
  const resolves = (target: string) => existsSync(new URL(target, root)) || existsSync(new URL(`${target}.example`, root))
    || BUILT.some((b) => target === b || target.startsWith(`${b}/`));
  const refsOf = (text: string) => [...text.matchAll(REF)].map(([, p]) => p!.replace(/[.,:;)\]]+$/, ''));

  /**
   * Положительный контроль [Р-94]: детектор обязан отличать живой путь от мёртвого и не считать ссылкой то, что ею не
   * является. Без него пустой список нарушителей не значит ничего — ровно так правило и пропустило находку 1.
   */
  const sample = 'запускается scripts/test-all.mjs, проверка — scripts/backup-restore-check.mjs (см. deploy/production/Caddyfile)';
  assert.deepEqual(refsOf(sample), ['scripts/test-all.mjs', 'scripts/backup-restore-check.mjs', 'deploy/production/Caddyfile']);
  assert.deepEqual(refsOf(sample).filter((p) => !resolves(p)), ['scripts/backup-restore-check.mjs'], 'детектор находит мёртвый путь');
  assert.deepEqual(refsOf('образ postgres/17 и путь /var/lib/postgresql/data ссылками не считаются'), []);
  // Собираемый путь разрешён, но только он сам: опечатка в нём — по-прежнему мёртвая ссылка
  assert.deepEqual(refsOf('интерфейс лежит в apps/console/dist/index.html, а не в apps/console/build/index.html').filter((x) => !resolves(x)),
    ['apps/console/build/index.html'], 'собираемый путь разрешён, опечатка в нём — нет');

  const files: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(new URL(rel, root))) {
      if (name === 'node_modules' || name === '.git') continue;
      const child = `${rel}${name}`;
      if (statSync(new URL(child, root)).isDirectory()) walk(`${child}/`);
      else if (rel.startsWith('deploy/') || name.endsWith('.sh')) files.push(child);
    }
  };
  walk('');
  assert.ok(files.length > 10, `файлов развёртывания и скриптов найдено: ${files.length}`);

  const found: string[] = [];
  const broken: string[] = [];
  for (const file of files) {
    for (const target of refsOf(readFileSync(new URL(file, root), 'utf8'))) {
      found.push(target);
      if (!resolves(target)) broken.push(`${file} → ${target}`);
    }
  }
  // Второй положительный контроль: на настоящем дереве правило что-то ВИДИТ, а не молчит из-за неверного обхода
  assert.ok(found.length > 20, `путей репозитория в развёртываниях и скриптах найдено: ${found.length}`);
  assert.deepEqual(broken, [], 'развёртывание или скрипт ссылается на несуществующее место репозитория');
});

/**
 * Шаг 36: прогон, утверждающий СЕКУНДЫ, шёл в одном процессе node с соседями по рабочему пространству и мерил их нагрузку —
 * предпросмотр стратегии на 10 000 предложений уложился в 58 секунд в одиночку и не уложился в предел 120, пока рядом шли
 * остальные живые прогоны консоли. Такие файлы названы в `MEASURED_FILES` и идут по одному. Правило держит список полным:
 * новый прогон с утверждением о секундах, не названный там, снова начнёт мерить чужую нагрузку — молча и мимо.
 */
test('Р-146: каждый прогон, утверждающий секунды, назван прогоном-замером (шаг 36)', async () => {
  const { MEASURED_FILES } = await import('../test-scopes.mjs');
  const { existsSync, readdirSync, readFileSync, statSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);

  for (const file of MEASURED_FILES) assert.ok(existsSync(new URL(file, root)), `названный замером файл существует: ${file}`);

  const tests: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(new URL(rel, root))) {
      if (name === 'node_modules' || name === '.git') continue;
      const child = `${rel}${name}`;
      if (statSync(new URL(child, root)).isDirectory()) walk(`${child}/`);
      else if (name.endsWith('.test.ts')) tests.push(child);
    }
  };
  for (const dir of ['apps/', 'packages/', 'services/', 'tests/', 'scripts/']) walk(dir);
  assert.ok(tests.length > 50, `тестов найдено: ${tests.length}`);

  /**
   * Прогон решает по времени двумя способами, и оба ищутся: утверждением о секундах и ПРЕДЕЛОМ ОЖИДАНИЯ, после которого
   * прогон падает сам (`*_LIMIT_SECONDS` у опроса задания). Второй способ нашёлся сразу: `stock-only-live` секунд не
   * утверждает, но отказывает по пределу ожидания — одного детектора здесь мало.
   */
  // Шаг 65 (ревью, находка 4): и в составе имени — `totalSeconds`: граница слова перед «Seconds» внутри camelCase не стоит. Только «Seconds»:
  // `atMs`, `longestGapMs` — время МОДЕЛИ на виртуальных часах, а не машины, и в замеры не записываются
  const ASSERTS_TIME = /assert\.ok\([^;]*(?:\b(?:seconds|Seconds|ms|Ms|elapsed|duration)\b|[a-z]Seconds\b)[^;]*[<>]=?[^;]*\)/;
  const WAITS_BY_LIMIT = /\b[A-Z_]*LIMIT_(?:SECONDS|MS)\b/;
  const decidesByTime = (text: string) => ASSERTS_TIME.test(text) || WAITS_BY_LIMIT.test(text);
  // Положительный контроль: детектор действительно срабатывает — иначе пустой список «нарушителей» не значит ничего [Р-94]
  const listed = [...MEASURED_FILES].filter((f) => decidesByTime(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(listed.sort(), [...MEASURED_FILES].sort(), 'каждый названный замером прогон действительно решает по времени');
  // Само правило называет искомые образцы текстом — иначе оно нашло бы себя
  const SELF = 'scripts/test/repo-rules.test.ts';
  const missing = tests.filter((f) => f !== SELF && !MEASURED_FILES.has(f) && decidesByTime(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(missing, [], 'прогон утверждает время, но делит машину с соседями — назовите его в MEASURED_FILES');
});

/**
 * Р-146 (шаг 41, находка отправки ветки): файл процесса CI РАЗБИРАЕТСЯ. Прогон шага 41 покраснел раньше первого теста —
 * «This run likely failed because of a workflow file issue»: имя шага несло двоеточие с пробелом («Сутки демо в ТЕНИ: …»),
 * и YAML стал неразбираемым. Цена ошибки — не только красный прогон: GitHub перестаёт видеть у неразобранного файла
 * триггеры, и `workflow_dispatch` отвечает 422, то есть полный прогон запустить НЕЧЕМ.
 *
 * Готового разбора YAML в проекте нет и зависимость ради правила не вводится [Р-33], поэтому правило проверяет ровно тот
 * класс, который ломает разбор: значение скалярного ключа, начинающееся без кавычек и несущее «: ». Положительный
 * контроль — та самая строка шага 41 до исправления.
 */
test('Р-146: файл процесса CI разбирается — значение ключа не несёт неэкранированного двоеточия (шаг 41)', () => {
  const dir = '.github/workflows/';
  const files = readdirSync(new URL(dir, root)).filter((n) => n.endsWith('.yml') || n.endsWith('.yaml'));
  assert.ok(files.length > 0, `файлы процессов найдены: ${files.join(', ')}`);

  /** Строка вида `ключ: значение`, где значение начинается не с кавычки, не с `|`/`>` и несёт ещё одно «: » */
  const breaksYaml = (line: string): boolean => {
    const m = /^(\s*(?:- )?)([A-Za-z0-9_.-]+):\s+(.*)$/.exec(line);
    if (m === null) return false;
    const value = m[3];
    if (value === '' || value.startsWith('#')) return false;
    if (/^['"[{|>&*]/.test(value)) return false;
    return value.includes(': ');
  };

  // Положительный контроль [Р-94]: без него пустой список нарушителей не значит ничего
  assert.ok(breaksYaml('      - name: Сутки демо в ТЕНИ: ни одного изменяющего запроса к каналу'), 'детектор ловит имя шага с двоеточием');
  assert.ok(!breaksYaml("      - name: 'Сутки демо в ТЕНИ: ни одного изменяющего запроса к каналу'"), 'закавыченное значение нарушением не считается');
  assert.ok(!breaksYaml('      - run: node scripts/test-all.mjs --scope=shadow'), 'обычная команда нарушением не считается');

  const broken: string[] = [];
  for (const name of files) {
    const text = read(`${dir}${name}`);
    text.split('\n').forEach((line, i) => {
      if (breaksYaml(line)) broken.push(`${dir}${name}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(broken, [], 'значение с «: » закавычивается — иначе GitHub не разбирает файл и не видит его триггеров');
});

/**
 * Р-146 (шаг 42, находка полного прогона шага 41): область прогона, названная в CI, СУЩЕСТВУЕТ и что-то выбирает.
 * Задание `shadow-day` шага 41 упало строкой «неизвестная область прогона «shadow»», не запустив ни одного теста: список
 * областей жил в двух местах — `test-scopes.mjs` знал, какие файлы брать, `test-all.mjs` — какое значение считать
 * известным, и новая область попала только в первый. Список сведён в один (`SCOPES`), а это правило держит вторую
 * половину: область из CI известна списку И выбирает хотя бы один файл. Пустая область была бы хуже неизвестной —
 * задание зеленело бы, ничего не проверив.
 */
test('Р-146: каждая область прогона из CI существует и выбирает файлы (шаг 42)', async () => {
  const { SCOPES, filesForScope } = await import('../test-scopes.mjs');
  const { includedTestFiles } = await import('../check-test-inclusion.mjs');
  const { fileURLToPath } = await import('node:url');
  const included: string[] = [...includedTestFiles(fileURLToPath(root)).included];
  assert.ok(included.length > 50, `файлов сборки найдено: ${included.length}`);

  const dir = '.github/workflows/';
  const used = new Set<string>();
  for (const name of readdirSync(new URL(dir, root))) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
    for (const m of read(`${dir}${name}`).matchAll(/--scope=([A-Za-z0-9_-]+)/g)) used.add(m[1]);
  }
  assert.ok(used.size >= 3, `областей в CI найдено: ${[...used].join(', ')}`);

  const unknown = [...used].filter((s) => !SCOPES.includes(s));
  assert.deepEqual(unknown, [], 'область прогона из CI названа в SCOPES');

  const empty = SCOPES.filter((s: string) => filesForScope(included, s).length === 0);
  assert.deepEqual(empty, [], 'каждая область выбирает хотя бы один файл — пустая область зеленела бы, ничего не проверив');

  /**
   * Положительный контроль [Р-94]: выдуманное имя области НЕ отбраковывается выборкой файлов — последняя ветка
   * `filesForScope` молча отдаёт ему набор полного прогона. Значит, неизвестное имя ловит только проверка аргумента в
   * `test-all.mjs`, и правило выше (имя из CI названо в SCOPES) — не тавтология.
   */
  assert.ok(!SCOPES.includes('shadow-day'), 'имя ЗАДАНИЯ CI не является областью прогона — именно на этом упал шаг 41');
  assert.deepEqual(filesForScope(included, 'shadow-day'), filesForScope(included, 'full'),
    'неизвестное имя области выборка файлов не отвергает — его отвергает только проверка аргумента');
});

/**
 * Р-146 (находка 11 ревью шага 41): миграция, УЖЕ ПОПАВШАЯ В main, не правится на месте. До шага 42 правкой на месте
 * пользовались свободно, и это работало ровно потому, что развёрнутой базы нет ни одной: `scripts/db/prepare.sh` каждый
 * раз строит схему с нуля. С первой развёрнутой базой правка задним числом станет ложью — файл и база разойдутся молча,
 * и обнаружится это на живом клиенте. Поэтому исправление выходит НОВОЙ миграцией (`CREATE OR REPLACE`, `ALTER`), а это
 * правило держит границу: пока файл не в main, он черновик шага; попал в main — только новый номер.
 *
 * Правило намеренно смотрит на main, а не на историю ветки: внутри шага миграция переписывается сколько нужно.
 */
test('Р-146: миграция из main не меняется задним числом (находка 11 ревью шага 41)', async () => {
  const { execFileSync } = await import('node:child_process');
  const cwd = fileURLToPath(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

  // Ветка может не знать main (свежий клон в CI забирает одну ветку) — тогда правило молчит, и говорит об этом вслух
  let mainTree: string[];
  try {
    mainTree = git('ls-tree', '--name-only', 'main', 'migrations/').trim().split('\n').filter((l) => l.endsWith('.sql'));
  } catch {
    console.log('Р-146: ветки main здесь нет — правило «миграция из main не меняется» пропущено осознанно');
    return;
  }
  assert.ok(mainTree.length > 50, `миграций в main: ${mainTree.length}`);

  /**
   * Проверка схемы (`*_verify_schema_invariants_*`) — исключение, и оно не дыра: она НЕ МЕНЯЕТ схему (единственный её
   * DDL — временная таблица пробы), выполняется целиком на каждой сборке и по соглашению переносится под новый номер,
   * чтобы идти последней. Исключение проверяется поведением: файл, называющий себя проверкой, но несущий DDL по
   * постоянным объектам, из исключения выпадает.
   */
  const isVerify = (file: string): boolean => {
    if (!/verify_schema_invariants/.test(file)) return false;
    const text = existsSync(new URL(file, root)) ? readFileSync(new URL(file, root), 'utf8') : git('show', `main:${file}`);
    const ddl = text.split('\n').filter((l) => /^\s*(CREATE|ALTER|DROP)\s+(TABLE|FUNCTION|INDEX|VIEW|SCHEMA|TYPE|POLICY)/i.test(l));
    return ddl.length === 0;
  };
  assert.ok(mainTree.some(isVerify), 'проверка схемы среди миграций main найдена — иначе исключение ничего не значит');

  const changed = mainTree.filter((file) => {
    if (isVerify(file)) return false;
    if (!existsSync(new URL(file, root))) return true;
    const inMain = git('show', `main:${file}`);
    const now = readFileSync(new URL(file, root), 'utf8');
    return inMain !== now;
  });

  /**
   * Исключение ровно одно и оно названо: миграции шага 41 (0128 и перенесённая проверка схемы 0129) в main НЕ попали —
   * полный прогон шага был красным, — и шаг 42 правит их как черновик своей ветки. Как только они окажутся в main,
   * список станет пустым, и следующая правка потребует новой миграции.
   */
  // Шаг 43: миграции шагов 41–42 слиты в main — черновиков нет
  const DRAFT: string[] = [];
  const inMainDrafts = DRAFT.filter((f) => mainTree.includes(f));
  assert.deepEqual(inMainDrafts, [], `миграция объявлена черновиком, но уже лежит в main: ${inMainDrafts.join(', ')} — уберите её из списка DRAFT`);
  assert.deepEqual(changed.filter((f) => !DRAFT.includes(f)), [],
    'миграция из main изменена на месте: исправление выходит новой миграцией (CREATE OR REPLACE / ALTER)');
});

/**
 * Р-146 (шаг 42, задача D): у второго региона тот же compose, значит и тот же НАБОР значений. Файл региона США — это
 * конфигурация, а не копия кода, и единственный способ, которым он может сгнить, — разойтись с основным по переменным:
 * новая переменная появляется в production.env.example, регион США о ней не знает, и развёртывание падает
 * интерполяцией в тот день, когда US-сервер наконец появится. Правило держит оба файла одинаковыми по ключам.
 */
test('Р-146: профиль второго региона объявляет те же значения, что основной (шаг 42, D)', () => {
  const keys = (file: string): string[] => read(file).split('\n')
    .map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('#'))
    .map((l) => l.split('=')[0]!.trim()).sort();
  const eu = keys('deploy/production/production.env.example');
  const us = keys('deploy/production/region-us.env.example');
  assert.ok(eu.length >= 5, `переменных в основном профиле: ${eu.length}`);
  assert.deepEqual(us, eu, 'набор значений второго региона совпадает с основным: расходятся ЗНАЧЕНИЯ, а не ключи');
  // Значения обязаны различаться там, где различие и есть смысл региона [Р-60]: база, домен, каталоги
  const value = (file: string, key: string): string => (read(file).match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1] ?? '').trim();
  for (const key of ['REPRACER_DOMAIN', 'REPRACER_SECRETS_DIR', 'REPRACER_BACKUP_DIR']) {
    assert.notEqual(value('deploy/production/region-us.env.example', key), value('deploy/production/production.env.example', key),
      `${key} второго региона отличается: иначе два региона писали бы в одну базу и один каталог`);
  }
});

/**
 * Находка 1 ревью шага 49 [Р-146]: новый пакет рабочего пространства без записи в `package-lock.json` — `npm ci` каждого
 * задания CI отказывает ещё до первого теста («Missing: … from lock file»), а локально всё зелено (node_modules уже есть).
 * Правило: у каждого каталога рабочего пространства с package.json есть запись `packages["<путь>"]` в lock-файле.
 */
test('Р-146, шаг 49: каждое рабочее пространство записано в package-lock.json — иначе npm ci в CI отказывает', async () => {
  const { readFileSync, readdirSync, existsSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { workspaces: string[] };
  const lock = JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8')) as { packages: Record<string, unknown> };
  const dirs: string[] = [];
  for (const pattern of pkg.workspaces) {
    if (pattern.endsWith('/*')) {
      const base = pattern.slice(0, -2);
      for (const name of readdirSync(new URL(`${base}/`, root))) if (existsSync(new URL(`${base}/${name}/package.json`, root))) dirs.push(`${base}/${name}`);
    } else if (existsSync(new URL(`${pattern}/package.json`, root))) dirs.push(pattern);
  }
  const missing = (d: string[], l: Record<string, unknown>) => d.filter((x) => !(x in l));
  // Зубы [Р-94]: рабочее пространство без записи правило обязано назвать
  assert.deepEqual(missing([...dirs, 'services/syn-not-in-lock'], lock.packages), ['services/syn-not-in-lock']);
  assert.ok(dirs.length > 20, `рабочих пространств подозрительно мало: ${dirs.length}`);
  assert.deepEqual(missing(dirs, lock.packages), [], 'рабочее пространство без записи в package-lock.json: npm install --package-lock-only');
});

/**
 * Шаг 54 (OQ-227, OWASP A01/A05): панель оператора и все порты процессов и метрик публикуются ТОЛЬКО на loopback — наружу смотрят
 * лишь 80 и 443 прокси профиля production. До шага 54 это держалось ручной проверкой `ss -ltnp` на сервере: развёртывание,
 * пробросившее 4327 наружу, выглядело правильным. Теперь такая строка краснит сборку; положительный контроль — на синтетике
 */
test('шаг 54: порты развёртываний публикуются только на 127.0.0.1, наружу — только 80 и 443 прокси (OQ-227)', async () => {
  const { readdirSync, readFileSync, existsSync } = await import('node:fs');
  const OUTWARD = new Set(['deploy/production/compose.yaml proxy 80:80', 'deploy/production/compose.yaml proxy 443:443']);
  const published = (file: string, text: string): string[] => {
    const out: string[] = [];
    let service = '';
    let inPorts = -1;
    for (const line of text.split('\n')) {
      const svc = /^  ([a-z0-9-]+):\s*$/.exec(line);
      if (svc) { service = svc[1]!; inPorts = -1; continue; }
      // Шаг 56 (ревью шага 54, находка 16): `network_mode: host` публикует ВСЕ порты процесса мимо `ports`; встроенная форма `ports: [...]`
      if (/^\s+network_mode:\s*["']?host["']?\s*(#.*)?$/.test(line)) { out.push(`${file} ${service} network_mode:host`); continue; }
      const inline = /^\s+ports:\s*\[(.*)\]\s*(#.*)?$/.exec(line);
      if (inline) {
        for (const item of inline[1]!.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)) out.push(`${file} ${service} ${item}`);
        continue;
      }
      // Шаг 197.1: `ports: !override` — тот же список (надстройка заменяет базовый)
      const ports = /^(\s+)ports:\s*(?:!override|!reset)?\s*$/.exec(line);
      if (ports) { inPorts = ports[1]!.length; continue; }
      if (inPorts >= 0) {
        const item = /^(\s+)-\s*["']?([^"'\s#]+)["']?/.exec(line);
        if (item && item[1]!.length >= inPorts) { out.push(`${file} ${service} ${item[2]!}`); continue; }
        if (line.trim() !== '' && !line.trim().startsWith('#')) inPorts = -1;
      }
    }
    return out;
  };
  const offending = (entries: string[]) => entries.filter((e) => !OUTWARD.has(e) && !/ 127\.0\.0\.1:\d+:\d+$/.test(e));
  // Положительный контроль: проброшенный наружу порт панели правило обязано увидеть — в любой записи
  const bad = 'services:\n  operator:\n    ports:\n      - "4327:4327"\n      - 0.0.0.0:9471:9471\n      - "127.0.0.1:1:1"\n  console:\n    ports: ["4319:4319", "127.0.0.1:2:2"]\n  worker:\n    network_mode: host\n';
  assert.deepEqual(offending(published('synthetic.yaml', bad)), ['synthetic.yaml operator 4327:4327', 'synthetic.yaml operator 0.0.0.0:9471:9471',
    'synthetic.yaml console 4319:4319', 'synthetic.yaml worker network_mode:host']);
  const files = readdirSync(new URL('deploy/', root)).flatMap((d) => ['compose.yaml', 'production.override.yaml', 'console.override.yaml']
    .map((f) => `deploy/${d}/${f}`)).filter((f) => existsSync(new URL(f, root)));
  const ci = readdirSync(new URL('deploy/ci/', root)).filter((f) => f.endsWith('.yaml')).map((f) => `deploy/ci/${f}`);
  const all = [...new Set([...files, ...ci])].flatMap((f) => published(f, readFileSync(new URL(f, root), 'utf8')));
  assert.ok(all.some((e) => e.includes('operator 127.0.0.1:4327:4327')), 'правило видит порт панели — иначе оно ничего не проверяет');
  assert.deepEqual(offending(all), [], 'порт, опубликованный не на loopback');
});

/**
 * Шаг 197.1 (красный полный прогон шага 197): надстройка CI профиля production хотела «наружу — только локальный порт раннера»
 * (`127.0.0.1:8080:80`), но Compose при слиянии файлов СКЛЕИВАЕТ списки `ports`, а не заменяет — в CI прокси публиковал ещё и
 * 0.0.0.0:80 и 0.0.0.0:443, и раннер с занятым 443 ронял подъём профиля («address already in use»). Скрытый вход «порт 443 раннера
 * свободен». Правило считает ИТОГОВЫЕ порты каждой надстройки CI так, как их сложит Compose (`!override` — замена), и требует в CI
 * только loopback
 */
test('шаг 197.1: в CI каждое развёртывание публикует порты только на 127.0.0.1 — списки ports надстройки складываются с базой, если не !override', async () => {
  // Порты сервисов, объявленные в файле: сервис → { список, заменяет ли он базовый (`ports: !override`) }
  const portsOf = (text: string): Map<string, { ports: string[]; override: boolean }> => {
    const out = new Map<string, { ports: string[]; override: boolean }>();
    let service = '';
    let indent = -1;
    for (const line of text.split('\n')) {
      const svc = /^  ([a-z0-9-]+):\s*$/.exec(line);
      if (svc) { service = svc[1]!; indent = -1; continue; }
      const head = /^(\s+)ports:\s*(!override|!reset)?\s*(#.*)?$/.exec(line);
      if (head) { indent = head[1]!.length; out.set(service, { ports: [], override: head[2] !== undefined }); continue; }
      if (indent >= 0) {
        const item = /^(\s+)-\s*["']?([^"'\s#]+)["']?/.exec(line);
        if (item && item[1]!.length >= indent) { out.get(service)!.ports.push(item[2]!); continue; }
        if (line.trim() !== '' && !line.trim().startsWith('#')) indent = -1;
      }
    }
    return out;
  };
  const merged = (base: string, overlay: string): string[] => {
    const b = portsOf(base);
    const o = portsOf(overlay);
    return [...new Set([...b.keys(), ...o.keys()])].flatMap((svc) => {
      const over = o.get(svc);
      const ports = over?.override ? over.ports : [...(b.get(svc)?.ports ?? []), ...(over?.ports ?? [])];
      return [...new Set(ports)].map((p) => `${svc} ${p}`);
    });
  };
  const outward = (entries: string[]) => entries.filter((e) => !/ 127\.0\.0\.1:\d+:\d+$/.test(e));
  // Положительный контроль: надстройка без !override не убирает базовый порт наружу; с !override — убирает
  const base = 'services:\n  proxy:\n    ports:\n      - "80:80"\n      - "443:443"\n';
  assert.deepEqual(outward(merged(base, 'services:\n  proxy:\n    ports:\n      - "127.0.0.1:8080:80"\n')), ['proxy 80:80', 'proxy 443:443']);
  assert.deepEqual(outward(merged(base, 'services:\n  proxy:\n    ports: !override\n      - "127.0.0.1:8080:80"\n')), []);
  // Пары «база → надстройка CI» — те же, что поднимает CI (scripts/deploy-smoke.sh) и сверяет scripts/deploy-config-check.mjs
  const PAIRS: Array<[string, string]> = [
    ['deploy/production/compose.yaml', 'deploy/ci/production.override.yaml'],
    ['deploy/scheduler/compose.yaml', 'deploy/ci/scheduler.override.yaml'],
    ['deploy/worker/compose.yaml', 'deploy/ci/worker.override.yaml'],
    ['deploy/notification-receiver/compose.yaml', 'deploy/ci/receiver.override.yaml'],
  ];
  const all = PAIRS.flatMap(([b, o]) => merged(read(b), read(o)).map((e) => `${o} ${e}`));
  assert.ok(all.some((e) => / proxy 127\.0\.0\.1:8080:80$/.test(e)), 'правило видит порт прокси в CI — иначе оно ничего не проверяет');
  assert.deepEqual(outward(all.map((e) => e.replace(/^\S+ /, ''))), [], 'в CI порт опубликован не на loopback — надстройке нужен `ports: !override`');
});

/**
 * Шаг 55 (п. 3): зависимость от НАСТОЯЩИХ часов — третий раз класс ошибки (шаги 29, 51, календарь шаблона шага 54). В коде продукта время
 * берётся зависимостью (`now` у пути решения, работ планировщика, заданий, транспортов) — тогда стенд и живые прогоны задают свои часы.
 * Прямые обращения к часам (`Date.now`, `new Date()`, `performance.now()`) вне тестов и интерфейса браузера — по списку
 * scripts/real-clock-baseline.json: новое обращение краснит сборку, список только сокращается. Обращение, которому часы нужны по делу
 * (точка сборки процесса, замер длительности), помечается на своей строке `// real-clock: <причина>`
 */
test('шаг 55: новое обращение к настоящим часам в коде продукта — только с пометкой; список прежних только сокращается', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const PATTERN = /\bDate\.now\b|new Date\(\s*\)|performance\.now\(/g;
  // Шаг 56 (ревью шага 55, находка 13): пометка — только с причиной; `bench/` — замеры длительности, вне кода продукта
  const count = (text: string) => text.split('\n').filter((l) => !/real-clock:\s*\S/.test(l)).reduce((n, l) => n + (l.match(PATTERN)?.length ?? 0), 0);
  // Положительный контроль: правило видит все три формы и уважает пометку
  assert.equal(count('const a = Date.now();\nconst b = new Date();\nconst c = performance.now();\nconst d = new Date(x);\nconst e = Date.now(); // real-clock: startup\nconst f = Date.now(); // real-clock:'), 4);
  const productFile = (p: string) => /\.(ts|tsx|mjs)$/.test(p) && !p.includes('.test.') && !p.includes('/test/') && !p.includes('/node_modules/')
    && !p.includes('/dist/') && !p.includes('/generated/') && !/^apps\/(console|operator)\/src\//.test(p);
  const walk = (dir: string): string[] => readdirSync(new URL(dir, root)).flatMap((name) => {
    const rel = `${dir}${name}`;
    if (name === 'node_modules' || name === 'dist' || name === 'test' || name === 'generated' || name === 'bench') return [];
    return statSync(new URL(rel, root)).isDirectory() ? walk(`${rel}/`) : [rel];
  });
  const actual = new Map<string, number>();
  for (const f of ['packages/', 'services/', 'apps/'].flatMap(walk).filter(productFile)) {
    const n = count(readFileSync(new URL(f, root), 'utf8'));
    if (n > 0) actual.set(f, n);
  }
  const baseline = JSON.parse(read('scripts/real-clock-baseline.json')) as Record<string, number>;
  const grown = [...actual].filter(([f, n]) => n > (baseline[f] ?? 0)).map(([f, n]) => `${f}: ${n} > ${baseline[f] ?? 0}`);
  assert.deepEqual(grown, [], 'new real-clock access in product code: take `now` as a dependency or mark the line `// real-clock: <reason>`');
  const shrunk = Object.entries(baseline).filter(([f, n]) => (actual.get(f) ?? 0) < n).map(([f, n]) => `${f}: ${actual.get(f) ?? 0} < ${n}`);
  assert.deepEqual(shrunk, [], 'fewer real-clock calls than the baseline says — lower the number in scripts/real-clock-baseline.json');
});

/**
 * Шаг 56: необязательная возможность работ планировщика (`JobDeps`: `stock`, `alertDelivery`, …) передаётся в точке входа процесса —
 * иначе работа в процессе не заводится вовсе. Так было с `stock`: работа order-lines существовала только в живых прогонах, которые
 * собирают зависимости сами, а в работе заказы канала не становились резервациями. Сознательно отсутствующее — поимённо с причиной
 */
test('шаг 56: каждая необязательная возможность работ планировщика передана в точке входа процесса', async () => {
  const members = (jobs: string) => [...(/export interface JobDeps \{([\s\S]*?)\n\}/.exec(jobs)?.[1] ?? '').matchAll(/^ {2}([a-zA-Z]+)\?[:(]/gm)].map((m) => m[1]!);
  const ABSENT_ON_PURPOSE: Record<string, string> = {
    // Умолчание — «включено, если источник уведомлений канала доступен» (jobs.ts); точка входа его не переопределяет
    reconcileEnabled: 'default rule in jobs.ts',
    // Конфигурация работ — умолчания DEFAULT_JOB_CONFIG, переопределяется частично (discoveryAppQuotas передаётся pg-deps)
    config: 'passed through pg-deps when configured',
  };
  const missing = (jobs: string, wiring: string) => members(jobs).filter((m) => !(m in ABSENT_ON_PURPOSE) && !new RegExp(`\\b${m}\\b\\s*[:,}]`).test(wiring));
  // Положительный контроль: возможность, которую точка входа не передаёт, правило видит
  assert.deepEqual(missing('export interface JobDeps {\n  accounts(): x;\n  stock?: { a(): b };\n  alertDelivery?: x;\n}', 'const deps = { alertDelivery, };'), ['stock']);
  const wiring = read('services/scheduler/src/main.ts') + read('services/scheduler/src/pg-deps.ts');
  assert.ok(members(read('services/scheduler/src/jobs.ts')).includes('stock'), 'the rule sees the optional members of JobDeps');
  assert.deepEqual(missing(read('services/scheduler/src/jobs.ts'), wiring), [], 'an optional capability of the scheduler jobs is not passed by the process entry point');
  // Шаг 57: карта «возможность → работа» полна — тест точки входа проверяет заведение ровно этих работ
  const jobs = read('services/scheduler/src/jobs.ts');
  const mapped = [...(/export const CAPABILITY_JOBS = \{([\s\S]*?)\} as const/.exec(jobs)?.[1] ?? '').matchAll(/^\s+([a-zA-Z]+):/gm)].map((m) => m[1]!).sort();
  assert.deepEqual(mapped, members(jobs).filter((m) => !(m in ABSENT_ON_PURPOSE)).sort(), 'CAPABILITY_JOBS names every optional capability of JobDeps');
});

/**
 * Шаг 67 (п. 4, ADR-0048): ANALYZE большой транзакции держит блокировку анализа очереди до фиксации, а вторая большая транзакция ждёт её
 * до 2 с. Цикл «держит анализ и ждёт чужую строку ↔ держит строку и ждёт анализ» уронил бы одну из них `40P01`. Сейчас он недостижим:
 * в очередь вставляют ровно два места — путь решения (одна запись на транзакцию, до порога анализа не доходит) и пересчёт остатков,
 * который берёт блокировку пересчётов тенанта ДО вставки (шаг 57), а после неё ждёт только маленькие транзакции (диспетчер, отзыв),
 * которые анализа не ждут никогда. Третий массовый писатель очереди — повод заново разобрать цикл, и правило делает его видимым
 */
test('шаг 67: в очередь записей вставляют ровно два места кода, и вставка пересчёта остатков — под блокировкой пересчётов тенанта', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  // Ревью шага 67, находка 3: имя таблицы — со схемой и без, в кавычках и без; история и журналы очереди — другие таблицы
  const INSERT = /INSERT\s+INTO\s+(?:"?tenant_data"?\s*\.\s*)?"?channel_write"?(?=[\s(])/gi;
  const inserts = (text: string) => [...text.matchAll(INSERT)].map((x) => x.index!);
  const LOCK = "pg_advisory_xact_lock(hashtextextended('repracer.stock_recalculate:'";
  /** Вставки без блокировки пересчётов тенанта в своей функции: блокировка — между началом функции (`async`) и вставкой */
  const unlocked = (text: string) => inserts(text).filter((at) => {
    const fn = text.lastIndexOf('async ', at);
    const lock = text.lastIndexOf(LOCK, at);
    return lock < 0 || lock < fn;
  }).length;
  // Положительные контроли: все формы имени видны, история и журналы — нет; вставка вне блокировки и в другой функции — видна
  assert.equal(inserts('INSERT INTO tenant_data.channel_write (a) INSERT INTO channel_write (b) insert into "tenant_data"."channel_write" (c) INSERT INTO tenant_data.channel_write_history (d) INSERT INTO tenant_data.channel_write_mode_change (e)').length, 3);
  assert.equal(unlocked(`async a() { ${LOCK}$1); INSERT INTO tenant_data.channel_write (x) } async b() { INSERT INTO channel_write (y) }`), 1);
  assert.equal(unlocked(`async a() { ${LOCK}$1); INSERT INTO tenant_data.channel_write (x) }`), 0);
  const walk = (dir: string): string[] => readdirSync(new URL(dir, root)).flatMap((name) => {
    const rel = `${dir}${name}`;
    if (name === 'node_modules' || name === 'dist' || name === 'test' || name === 'generated') return [];
    return statSync(new URL(rel, root)).isDirectory() ? walk(`${rel}/`) : [rel];
  });
  const sites = Object.fromEntries(['packages/', 'services/', 'apps/'].flatMap(walk)
    .filter((f) => /\.(ts|tsx|mjs)$/.test(f) && !f.includes('.test.'))
    .map((f) => [f, inserts(readFileSync(new URL(f, root), 'utf8')).length] as const).filter(([, n]) => n > 0));
  // Функции базы в очередь не вставляют: вставка в миграциях — только в проверках схемы (их транзакции откатываются)
  for (const f of readdirSync(new URL('migrations/', root)).filter((x) => x.endsWith('.sql') && !x.includes('verify_schema'))) {
    const n = inserts(read(`migrations/${f}`)).length;
    if (n > 0) sites[`migrations/${f}`] = n;
  }
  assert.deepEqual(sites, { 'packages/pricing-store-pg/src/stock.ts': 1, 'packages/pricing-store-pg/src/store.ts': 1 },
    'новый писатель очереди записей: разберите цикл анализа очереди (ADR-0048, 40P01) и допишите его сюда');
  assert.equal(unlocked(read('packages/pricing-store-pg/src/stock.ts')), 0, 'каждая вставка пересчёта остатков — после блокировки пересчётов тенанта в той же функции');
});

/**
 * Шаг 76 (предполётный прогон демо): код, который исполняет браузер, не импортирует встроенных модулей Node. Страница консоли была
 * ПУСТОЙ с шага 29: модели экранов импортировали значения из пакетов сервера (`@repracer/cost-import` → `node:zlib`,
 * `@repracer/pricing-pipeline` → `node:crypto`), а Vite подменяет встроенный модуль Node заглушкой, которая падает при загрузке.
 * Живые прогоны ходят через HTTP API и React не исполняют — пустую страницу увидел только проход показа браузером.
 */
test('шаг 76: страница консоли не тянет встроенных модулей Node — интерфейс исполняется в браузере', async () => {
  type Problem = { kind: string; spec: string; chain: string[] };
  const { browserImportProblems, valueImports } = await import(new URL('scripts/browser-imports.mjs', root).href) as {
    browserImportProblems(entries?: string[]): { problems: Problem[]; reached: string[] };
    valueImports(source: string, fileName?: string): string[];
  };
  // Зубы [Р-94]: импорт значения виден; `import type`, `export type` и тип `typeof import(…)` — нет; импорт, где все имена — типы,
  // остаётся (verbatimModuleSyntax пишет `import {} from 'x'`, модуль загружается — ревью шага 76, находка 6)
  assert.deepEqual(valueImports(`import { inflateRawSync } from 'node:zlib';\nimport x from "node:crypto";\nexport { a } from './a.ts';\nexport * from './b.ts';`),
    ['node:zlib', 'node:crypto', './a.ts', './b.ts']);
  assert.deepEqual(valueImports(`import type { Pool } from 'pg';\nexport type { C } from './c.ts';\nconst z = 1 as unknown as typeof import('node:zlib');`), []);
  assert.deepEqual(valueImports(`import { type A, type B } from 'node:fs';\nimport x, { type Y } from './y.ts';\nimport 'node:os';\nconst m = await import('node:path');`),
    ['node:fs', './y.ts', 'node:os', 'node:path']);
  // Строки и комментарии — не импорты (регулярное выражение первой редакции ловило «: { k: » в строке объяснения)
  assert.deepEqual(valueImports(`const s = "import x from 'node:fs'"; /* import y from 'node:os' */ export type X = 1;\nexport { y } from './y.ts';`), ['./y.ts']);
  // Обход пересекает границы пакетов: от страницы консоли — через @repracer/console-model в cost-import и подпуть pricing-pipeline
  const { problems, reached } = browserImportProblems();
  for (const f of ['packages/console-model/src/index.ts', 'packages/cost-import/src/table.ts', 'packages/pricing-pipeline/src/store.ts']) {
    assert.ok(reached.includes(f), `the walk from the console page must reach ${f} — otherwise it does not follow workspace packages`);
  }
  // Положительный контроль через пакет: вход ДРУГОГО пакета (хранилище на PostgreSQL), импортирующего путь решения целиком, доходит до node:crypto
  const viaPackage = browserImportProblems(['packages/pricing-store-pg/src/index.ts']).problems;
  assert.ok(viaPackage.some((p) => p.kind === 'NODE_BUILTIN' && p.chain.some((c) => c.startsWith('packages/pricing-pipeline/src/'))),
    'a node built-in reached through @repracer/pricing-pipeline from another package must be found');
  assert.ok(viaPackage.some((p) => p.kind === 'NOT_A_BROWSER_PACKAGE' && p.spec === 'pg'), 'a Node-only external package (pg) must be found');
  assert.deepEqual(problems.map((p) => `${p.kind} ${p.spec}: ${p.chain.join(' → ')}`), [],
    'код страницы консоли импортирует модуль Node или серверный пакет — в браузере страница будет пустой; возьмите значение из модуля без него (подпуть пакета)');
});

/** Шаг 76 (ревью предполётного прогона, находка 2): страница консоли до первого кадра React — без кириллицы и русского языка документа */
test('шаг 94: поле ввода консоли живёт только внутри поля стандарта — подпись над контролом, пояснение под ним', async () => {
  type Problem = { file: string; line: number; control: string; component: string | null };
  const { formFieldProblems, fieldProblemsIn } = await import(new URL('scripts/form-fields.mjs', root).href) as {
    formFieldProblems(dir?: string): { problems: Problem[]; controls: number };
    fieldProblemsIn(source: string, fileName?: string): Problem[];
  };
  // Зубы [Р-94]: голый контрол, контрол в родном label, компонент-контрол вне поля и контрол в помощнике, которого зовут внутри поля, —
  // нарушения; контрол в поле (в том числе сквозь .map и условие) и тело компонента-контрола в файле стандарта — нет
  const controls = (src: string, file = 'apps/console/src/screens/X.tsx') => fieldProblemsIn(src, file).map((p) => p.control);
  assert.deepEqual(controls('export function A() { return <div><input value="" /></div>; }'), ['input'], 'голый input роняет правило');
  assert.deepEqual(controls('export function A() { return <label>Name <select><option /></select> tail</label>; }'), ['select'], 'родной label — не поле стандарта');
  assert.deepEqual(controls('export function A() { return <OfferPicker worldId="w" value="" onChange={() => {}} />; }'), ['OfferPicker']);
  // Шаг 96.1: контрол диапазона дат вне поля — нарушение, внутри поля — нет
  assert.deepEqual(controls('export function A() { return <div><DateRangePicker value={p} onChange={f} /></div>; }'), ['DateRangePicker']);
  assert.deepEqual(controls('export function A() { return <Field label="Period"><DateRangePicker value={p} onChange={f} /></Field>; }'), []);
  assert.deepEqual(controls('export function A() { const f = () => <textarea />; return <Field label="x">{f()}</Field>; }'), ['textarea'], 'поле в вызывающем коде не прячет помощник');
  assert.deepEqual(controls('export function A() { return <Field label="x"><input value="" /></Field>; }'), []);
  assert.deepEqual(controls('export function A({ xs }) { return <FieldGrid>{xs.map((x) => (x ? <Field key={x} label={x}><select /></Field> : null))}</FieldGrid>; }'), []);
  assert.deepEqual(controls('export function OfferPicker() { return <span><input type="search" /><select /></span>; }', 'apps/console/src/components.tsx'), [], 'тело компонента-контрола в файле стандарта');
  assert.deepEqual(controls('export function OfferPicker() { return <span><input type="search" /></span>; }'), ['input'], 'одноимённый компонент вне файлов стандарта — не исключение');
  const { problems, controls: total } = formFieldProblems();
  assert.ok(total >= 40, `правило видит контролы консоли: ${total}`);
  assert.deepEqual(problems.map((p) => `${p.file}:${p.line} <${p.control}>`), [], 'каждый контрол консоли — в поле стандарта');
});

test('шаг 76: index.html консоли не говорит по-русски — заголовок вкладки и язык документа видит клиент', () => {
  const page = read('apps/console/index.html');
  assert.equal(/[А-Яа-яЁё]/.test(page), false, 'кириллица в index.html консоли: её видит клиент на вкладке браузера');
  assert.match(page, /<html lang="(en|de)">/);
  // Зубы [Р-94]: правило видит русский заголовок прежней редакции
  assert.equal(/[А-Яа-яЁё]/.test('<title>repracer — консоль продавца (стенд)</title>'), true);
});

/**
 * Шаг 80: подготовка демо держит машину бодрствующей с начала и до своего выхода (`caffeinate -w $$`), то есть и весь показ. Сон macOS
 * остановил подготовку шага 79 на 34 минуты вместо полутора: миграции и прожатая неделя США мерились настенными часами вместе со сном
 * (журнал питания), а журнал PostgreSQL в это время был пуст. Посреди показа сон остановил бы и часы демо-мира. Правило [Р-146]:
 * `caffeinate … -w $$` стоит в скрипте ДО фазы базы — иначе первые минуты подготовки снова может съесть сон.
 */
test('шаг 80: подготовка демо держит машину бодрствующей с первой фазы и до Ctrl+C (caffeinate -w $$)', () => {
  const awakeBeforeDatabase = (text: string) => {
    const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    const awake = code.search(/caffeinate\s+-[a-z]*i[a-z]*\s+-w\s+\$\$/);
    const database = code.indexOf('scripts/db/prepare.sh');
    return awake >= 0 && database >= 0 && awake < database;
  };
  // Зубы [Р-94]: без caffeinate, с caffeinate после фазы базы и только в комментарии правило краснеет
  assert.equal(awakeBeforeDatabase('scripts/db/prepare.sh demo'), false);
  assert.equal(awakeBeforeDatabase('scripts/db/prepare.sh demo\ncaffeinate -dims -w $$ &'), false);
  assert.equal(awakeBeforeDatabase('# caffeinate -dims -w $$ &\nscripts/db/prepare.sh demo'), false);
  assert.equal(awakeBeforeDatabase('caffeinate -dims -w $$ &\nscripts/db/prepare.sh demo'), true);
  assert.ok(awakeBeforeDatabase(read('scripts/demo-prepare.sh')), 'scripts/demo-prepare.sh: caffeinate -w $$ before the database phase');
});

/**
 * Шаг 106 (решение владельца после шага 105): быстрая область — двумя параллельными заданиями CI, у каждого предел 40 минут. Предел не
 * поднят: быстрый прогон растёт с каждым шагом, и подъём только отсрочил бы снятие (push-прогон шага 105 снят на 40-й минуте при 36 у
 * соседнего прогона того же кода). Правило [Р-146]: шарды делят быструю область без потерь и повторов — каждый файл ровно в одном
 * шарде, ни один шард не пуст, — а CI запускает ровно `FAST_SHARDS` заданий, каждое со своим номером.
 */
test('шаг 106: быстрая область делится на шарды без потерь и повторов, и CI гоняет каждый шард', async () => {
  const { FAST_SHARDS, fastShards, filesForScope } = await import('../test-scopes.mjs');
  const { includedTestFiles } = await import('../check-test-inclusion.mjs');
  const { fileURLToPath } = await import('node:url');
  const { existsSync } = await import('node:fs');
  const { dirname, join, relative } = await import('node:path');
  const rootPath = fileURLToPath(root);
  const workspaceOf = (file: string) => {
    let dir = dirname(join(rootPath, file));
    while (dir !== rootPath.replace(/\/$/, '') && !existsSync(join(dir, 'package.json'))) dir = dirname(dir);
    return relative(rootPath, dir) || '.';
  };
  const fast: string[] = filesForScope([...includedTestFiles(rootPath).included], 'fast');
  const partition = (shards: string[][]) => {
    const all = shards.flat();
    return { lost: fast.filter((f) => !all.includes(f)), twice: all.filter((f, i) => all.indexOf(f) !== i), empty: shards.filter((s) => s.length === 0).length };
  };
  const shards: string[][] = fastShards(fast, workspaceOf);
  assert.equal(shards.length, FAST_SHARDS);
  assert.deepEqual(partition(shards), { lost: [], twice: [], empty: 0 }, 'каждый файл быстрой области — ровно в одном шарде');
  // Зубы [Р-94]: потерянный и повторённый файл правило видит
  // Шаг 194.2: зубы — при любом числе шардов (прежние брали только шарды 1 и 2, и с третьим «теряли» весь третий)
  assert.deepEqual(partition([shards[0]!.slice(1), ...shards.slice(1)]).lost, [shards[0]![0]]);
  assert.deepEqual(partition([...shards.slice(0, -1), [...shards.at(-1)!, shards[0]![0]!]]).twice, [shards[0]![0]]);

  const ci = read('.github/workflows/ci.yml');
  const matrix = /shard:\s*\[([0-9,\s]+)\]/.exec(ci)?.[1]?.split(',').map((s) => Number(s.trim()));
  assert.deepEqual(matrix, Array.from({ length: FAST_SHARDS }, (_, i) => i + 1), 'матрица задания fast — шарды 1…FAST_SHARDS');
  assert.ok(ci.includes(`--scope=fast --ci --shard=\${{ matrix.shard }}/${FAST_SHARDS}`), 'задание fast передаёт свой шард test-all');
});

/**
 * Шаг 194.2 (красная ночь 2026-12-06, Issue #46; решение владельца — три шарда): `fast (2/2)` снят пределом задания 40 минут без упавших
 * тестов — шарды выросли до 38 минут на медленном раннере, и снятие решала одна медленная машина. Правило [Р-146]: самый тяжёлый шард по
 * весам, растянутый медленным раннером, вместе с подготовкой задания укладывается в предел задания fast из ci.yml. Красное на двух шардах
 * с весами шага; зубы — те же файлы и веса двумя шардами.
 */
test('шаг 194.2: самый тяжёлый быстрый шард на медленном раннере укладывается в предел задания', async () => {
  const { FAST_JOB_LIMIT_MINUTES, FAST_SETUP_MINUTES, FAST_SLOW_RUNNER_FACTOR, fastShardPlan, filesForScope } = await import('../test-scopes.mjs');
  const { includedTestFiles } = await import('../check-test-inclusion.mjs');
  const { fileURLToPath } = await import('node:url');
  const { existsSync } = await import('node:fs');
  const { dirname, join, relative } = await import('node:path');
  const rootPath = fileURLToPath(root);
  const workspaceOf = (file: string) => {
    let dir = dirname(join(rootPath, file));
    while (dir !== rootPath.replace(/\/$/, '') && !existsSync(join(dir, 'package.json'))) dir = dirname(dir);
    return relative(rootPath, dir) || '.';
  };
  const fast: string[] = filesForScope([...includedTestFiles(rootPath).included], 'fast');
  const fastJob = /^ {2}fast:\n((?: {4}.*\n|\n)*)/m.exec(read('.github/workflows/ci.yml'))?.[1] ?? '';
  assert.equal(Number(/^ {4}timeout-minutes: (\d+)$/m.exec(fastJob)?.[1]), FAST_JOB_LIMIT_MINUTES, 'предел задания fast в ci.yml — FAST_JOB_LIMIT_MINUTES');
  const slowMinutes = (plan: Array<{ minutes: number }>) => plan.map((s) => Math.round((s.minutes * FAST_SLOW_RUNNER_FACTOR + FAST_SETUP_MINUTES) * 10) / 10);
  const now = slowMinutes(fastShardPlan(fast, workspaceOf));
  assert.ok(Math.max(...now) <= FAST_JOB_LIMIT_MINUTES, `шарды на медленном раннере: ${now.join(' / ')} мин при пределе ${FAST_JOB_LIMIT_MINUTES}`);
  // Зубы [Р-94]: те же файлы и веса двумя шардами предел не держат — так было в ночь 2026-12-06
  assert.ok(Math.max(...slowMinutes(fastShardPlan(fast, workspaceOf, 2))) > FAST_JOB_LIMIT_MINUTES, 'двумя шардами — сверх предела');
});

/**
 * Шаг 124.1 (красная ночь 2026-11-14, Issue #23): тесты репозитория (`scripts/test/*.test.ts`) — те же файлы, что единица `.` быстрой области. В шардированном
 * прогоне они шли ТРИЖДЫ: единицей `.` в своём шарде и отдельным `test:repo` в каждом шарде — минуты в обоих шардах, и медленный раннер снял шард 2 пределом
 * 40 минут. С шардом отдельный прогон тестов репозитория не нужен: единица `.` — ровно в одном шарде (правило выше). Без шарда — как прежде
 */
test('step 124.1: with shards the repository tests run once — as the root unit of one shard, not again by test:repo in every shard', async () => {
  const { runsRepositoryScripts } = await import('../test-scopes.mjs');
  assert.equal(runsRepositoryScripts({ sharded: true }), false, 'a shard does not run test:repo again');
  assert.equal(runsRepositoryScripts({ sharded: false }), true, 'an unsharded run keeps test:repo as before');
  // Ничего не теряется: файлы test:repo — ровно файлы единицы `.`
  const { readdirSync } = await import('node:fs');
  const { includedTestFiles } = await import('../check-test-inclusion.mjs');
  const { fileURLToPath } = await import('node:url');
  const rootPath = fileURLToPath(new URL('../../', import.meta.url));
  const repo = readdirSync(new URL('./', import.meta.url)).filter((f) => f.endsWith('.test.ts')).map((f) => `scripts/test/${f}`).sort();
  const rootUnit = [...includedTestFiles(rootPath).included].filter((f) => f.startsWith('scripts/test/')).sort();
  assert.deepEqual(rootUnit, repo, 'every repository test is a file of the build, so the root unit runs it');
});

/**
 * Шаг 116: тест шага 114 жил в литерале 2026-11-05 и писал в суточные секции. Секции шаблона идут от вчерашнего дня до +3 суток от дня подготовки базы, поэтому в день
 * написания всё зелёное, а с третьего дня красная сборка на любой ветке и ночью на main. Литерал внутри этого окна держится на дне прогона, и видно это только здесь:
 * старый литерал без своих секций краснеет сразу и сам. Такой файл называет `ensure_partitions`, либо берёт дату вне окна.
 */
test('шаг 116: дата внутри окна секций шаблона в тесте на PostgreSQL — только со своими секциями', async () => {
  const { execFileSync } = await import('node:child_process');
  const DAY_MS = 86_400_000;
  const inWindow = (text: string, nowMs: number) => {
    if (text.includes('ensure_partitions')) return [];
    const today = Math.floor(nowMs / DAY_MS);
    return [...text.matchAll(/'(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}/g)].map((m) => m[1]!)
      .filter((date) => { const day = Date.parse(`${date}T00:00:00Z`) / DAY_MS - today; return day >= -1 && day <= 3; });
  };
  // Зубы [Р-94]: граница окна с обеих сторон и файл со своими секциями
  const at = Date.parse('2026-11-07T00:20:00Z');
  assert.deepEqual(inWindow("let nowMs = Date.parse('2026-11-06T10:00:00.000Z');", at), ['2026-11-06']);
  assert.deepEqual(inWindow("clock: '2026-11-10T10:00:00.000Z'", at), ['2026-11-10']);
  assert.deepEqual(inWindow("let nowMs = Date.parse('2026-11-05T10:00:00.000Z');", at), []);
  assert.deepEqual(inWindow("clock: '2026-11-11T10:00:00.000Z'", at), []);
  assert.deepEqual(inWindow("let nowMs = Date.parse('2026-11-07T10:00:00.000Z'); query('SELECT maintenance.ensure_partitions($1)')", at), []);

  const rootPath = fileURLToPath(root);
  // Шаг 117: и ещё не закоммиченные — правило ловит дату в день написания, а новый тест до коммита в индексе git не значится (первый прогон CI шага 117)
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.pg.test.ts'], { cwd: rootPath, encoding: 'utf8' }).split('\n').filter(Boolean);
  const findings = files.flatMap((file) => inWindow(read(file), Date.now()).map((date) => `${file}: ${date}`));
  assert.deepEqual(findings, [], 'дата теста живёт в окне секций шаблона: через два дня тест покраснеет');
});


/**
 * Шаг 163.1 (красный `clickhouse-compression` полного прогона шага 160): смоук базы ставил запросу срок «через 300 мс» и следующей командой
 * ждал, что захват уложится в срок. На медленном раннере между двумя командами прошло 350 мс — захват «в срок» отказал. Скрытый вход
 * «скорость раннера»: срок меньше секунды годится только тому, что ДОЛЖНО истечь, — следующая команда после него — `pg_sleep`, а не
 * ожидание успеха
 */
test('step 163.1: a sub-second deadline in a database smoke is only for what must expire — the next statement sleeps', () => {
  const findings = (text: string) => [...text.matchAll(/interval '(\d+) milliseconds'|interval '0\.\d+ seconds?'/g)].flatMap((m) => {
    if (m[1] && Number(m[1]) >= 1000) return [];
    const rest = text.slice(m.index! + m[0].length);
    const next = rest.slice(rest.search(/;\s*\n/) + 1).split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('--')) ?? '';
    return next.startsWith('SELECT pg_sleep(') ? [] : [`${m[0]} → ${next.slice(0, 60)}`];
  });
  // Зубы [Р-94]: прежняя форма шага 43 — находка; срок, за которым ждут истечения, и срок в секунды — нет
  assert.equal(findings("VALUES (1, now() + interval '300 milliseconds') $q$));\nSELECT pg_temp.ok('claims in time', 'UPDATE …');\nSELECT pg_sleep(0.5);").length, 1);
  assert.deepEqual(findings("VALUES (1, now() + interval '20 milliseconds') $q$));\n\nSELECT pg_sleep(0.1);\nSELECT pg_temp.expect_fail('late', 'UPDATE …');"), []);
  assert.deepEqual(findings("VALUES (1, now() + interval '3 seconds') $q$));\nSELECT pg_temp.ok('claims in time', 'UPDATE …');"), []);
  assert.equal(findings("VALUES (1, now() + interval '0.3 seconds') $q$));\nSELECT pg_temp.ok('claims in time', 'UPDATE …');").length, 1);

  const dir = new URL('tests/db/', root);
  const all = readdirSync(dir).filter((f) => f.endsWith('.sql')).flatMap((f) => findings(readFileSync(new URL(f, dir), 'utf8')).map((x) => `tests/db/${f}: ${x}`));
  assert.deepEqual(all, [], 'a sub-second deadline followed by an expected success — red on a slow runner');
});

/**
 * Шаг 192.3: скрипты живого теста очереди уведомлений Amazon живут в репозитории (публичном), а их прежняя копия вне git пропала с
 * машины. В них нет ни одного идентификатора AWS — ключа, ARN, номера аккаунта, адреса очереди: всё читается из файла секретов
 * построчно, как текст, и файл не исполняется (`source`). И проверку типов CI они проходят: корневой `typecheck` называет их tsconfig.
 */
test('шаг 192.3: скрипты теста очереди — без идентификаторов AWS, секреты только строками файла, типы проверяет CI', () => {
  const IDENTIFIERS: Array<[string, RegExp]> = [
    ['ключ AWS', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
    ['ARN с аккаунтом', /arn:aws:[a-z0-9-]+:[a-z0-9-]*:\d{12}:/],
    ['номер аккаунта', /(?<![\d{])\d{12}(?![\d}])/],
    ['адрес очереди SQS', /https:\/\/sqs\.[a-z0-9-]+\.amazonaws\.com\/\d/],
    ['исполнение файла секретов', /\bsource\s+\S*secrets|\.\s+\S*amazon-notifications\.env|execSync\([^)]*\.env/],
  ];
  const findings = (name: string, text: string) => IDENTIFIERS.filter(([, re]) => re.test(text)).map(([what]) => `${name}: ${what}`);
  // Зубы [Р-94]: каждое правило ловит свой синтетический образец и не ловит шаблон регулярного выражения в коде
  // Образец ключа собирается из частей: литерала, похожего на ключ AWS, в публичном репозитории нет
  assert.deepEqual(findings('x', `id ${'AKIA'}${'0'.repeat(7)}SYNTHETIC here`), ['x: ключ AWS']);
  assert.deepEqual(findings('x', 'arn:aws:sqs:us-east-1:000000000000:q'), ['x: ARN с аккаунтом', 'x: номер аккаунта']);
  assert.deepEqual(findings('x', 'url https://sqs.us-east-1.amazonaws.com/000000000000/q'), ['x: номер аккаунта', 'x: адрес очереди SQS']);
  assert.deepEqual(findings('x', 'source $HOME/.config/repracer/secrets/amazon-notifications.env'), ['x: исполнение файла секретов']);
  assert.deepEqual(findings('x', String.raw`/^arn:aws:sqs:([a-z0-9-]+):(\d{12}):(\w+)$/ and \b\d{12}\b`), []);

  const dir = 'scripts/ops/queue-live-test/';
  const files = readdirSync(new URL(dir, root)).filter((f) => !f.startsWith('.'));
  assert.ok(['README.md', 'aws.mts', 'live-test.mts', 'run-receiver.mts', 'tsconfig.json'].every((f) => files.includes(f)), `files of ${dir}: ${files.join(', ')}`);
  assert.deepEqual(files.flatMap((f) => findings(f, read(dir + f))), [], `${dir} holds no AWS identifier and never executes the secrets file`);
  // Секреты — только строками KEY=value: чтение файла одной функцией, без child_process над файлом секретов
  assert.match(read(`${dir}aws.mts`), /readFileSync\(path, 'utf8'\)\.split\('\\n'\)/, 'the secrets file is read as text, line by line');
  // Типы: корневой typecheck (его зовёт CI) проверяет tsconfig этой папки, и tsconfig берёт все её скрипты
  assert.match(JSON.parse(read('package.json')).scripts.typecheck as string, /tsc -p scripts\/ops\/queue-live-test\/tsconfig\.json/, 'the root typecheck covers the queue test scripts');
  assert.deepEqual(JSON.parse(read(`${dir}tsconfig.json`)).include, ['*.mts'], 'the tsconfig of the queue test scripts takes every script of the folder');
});

/**
 * Шаг 220 (P0 владельца, риск SR-16 закрытого реестра): каталог секретов целиком монтируют только контейнеры, которые по замыслу
 * работают суперпользователем базы и ставят пароли ролей (копия и откат, сборка базы); остальные — свои файлы по одному. Правило
 * смотрит все compose развёртываний; итоговую конфигурацию пилота проверяет scripts/test/pilot-deploy.test.ts «step 220».
 */
test('step 220: no deployment mounts the whole secrets directory except the database-superuser containers', () => {
  const ALLOWED = new Set(['deploy/pilot/compose.yaml backup', 'deploy/pilot/compose.yaml tools', 'deploy/production/compose.yaml backup']);
  /** Сервисы файла, монтирующие каталог секретов целиком (короткая запись «…:/run/secrets:ro» или длинная с target: /run/secrets) */
  const wholeMounts = (text: string): string[] => {
    const out: string[] = [];
    let svc = '';
    for (const line of text.split('\n')) {
      const m = /^  ([a-z][a-z0-9-]*):\s*$/.exec(line);
      if (m) svc = m[1]!;
      if (/:\/run\/secrets(:ro)?\s*$/.test(line) || /^\s+target:\s*\/run\/secrets\s*$/.test(line)) out.push(svc);
    }
    return out;
  };
  assert.deepEqual(wholeMounts('services:\n  console:\n    volumes:\n      - ${DIR}:/run/secrets:ro\n'), ['console'], 'the detector finds the short form');
  assert.deepEqual(wholeMounts('services:\n  console:\n    volumes:\n      - type: bind\n        target: /run/secrets\n'), ['console'], 'the detector finds the long form');
  assert.deepEqual(wholeMounts('services:\n  console:\n    volumes:\n      - type: bind\n        target: /run/secrets/console_app_pg_url\n'), [], 'one file is not the whole directory');
  const found: string[] = [];
  for (const dir of readdirSync(new URL('deploy/', root))) {
    const file = `deploy/${dir}/compose.yaml`;
    if (!existsSync(new URL(file, root))) continue;
    for (const svc of wholeMounts(read(file))) if (!ALLOWED.has(`${file} ${svc}`)) found.push(`${file} ${svc}`);
  }
  assert.deepEqual(found, [], 'only the database-superuser containers mount the whole secrets directory');
});
