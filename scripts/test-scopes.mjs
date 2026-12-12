// Р-137 (шаг 29): CI делится на быстрый и полный прогон.
//
// Быстрый — на каждый коммит: типы, юнит-тесты и всё, чему хватает PostgreSQL. Полный — ночью по расписанию и по запросу (Р-236): сверх быстрого ещё
// мутационная проверка схемы, брокер, ClickHouse и запуск развёртываний. Причина разделения: на шаге 28 прогон отменился по
// лимиту в 40 минут, и разбор простой опечатки стоил трёх четвертей часа.
//
// Здесь — ИМЕНА файлов, которым нужна инфраструктура сверх PostgreSQL. Список явный, а не догадка по имени файла: тест,
// случайно попавший сюда, перестанет идти в быстром прогоне, поэтому каждая строка названа с причиной. Тест не «пропускается»
// [Р-84] — он идёт в полном прогоне, и быстрый печатает, что именно отложено.

/** @type {{ file: string; needs: 'CLICKHOUSE' | 'BROKER' | 'TIME'; why: string }[]} */
export const INFRASTRUCTURE_TESTS = [
  {
    // Шаг 35 [Р-154]: критерий закрытия OQ-214 — стенд живёт виртуальные СУТКИ, и все экраны отвечают в пределе. Сутки на 200
    // предложениях — около получаса настоящего времени: в быстрый прогон не помещается, в полном идёт своим заданием
    file: 'apps/console/test/demo-day-live.pg.test.ts', needs: 'TIME',
    why: 'демо-стенд живёт виртуальные сутки (~30 мин работы планировщика), затем все экраны обходятся как браузер',
  },
  {
    // Шаг 41 [Р-169…Р-171]: сутки демо В ТЕНИ — движок работает целиком, к каналу не уходит ни одного изменяющего запроса.
    // Сутки на 200 предложениях — около получаса настоящего времени, как и боевые сутки шага 35
    file: 'apps/console/test/shadow-live.pg.test.ts', needs: 'TIME',
    why: 'сутки демо в теневом режиме, затем включение боя через консоль и возврат в тень',
  },
  {
    // Шаг 36 [Р-155]: замер пакетной записи на каталоге целевого клиента — 10 000 предложений отправляются дважды,
    // по одной и пакетами. Посев каталога и 10 000 одиночных отправок — десятки минут: в быстрый прогон не помещается
    file: 'tests/contract/src/bulk-dispatch.pg.test.ts', needs: 'TIME',
    why: 'запись 10 000 предложений в канал дважды: по одной (столько же запросов) и пакетами (до 150 единиц в запросе)',
  },
  {
    // Находка 17 ревью шага 42: два виртуальных часа витрины США со своей базой шли в БЫСТРОЙ области на каждый коммит
    file: 'apps/console/test/us-shadow-live.pg.test.ts', needs: 'TIME',
    why: 'витрина США в тени два виртуальных часа через консоль: решения в долларах, бой закрыт неизвестной границей суток, дайджест',
  },
  {
    // Шаг 65, часть 1: хаос — настоящие процессы убиваются посреди работы, канал портит ответы; раунд — минута работы и до шести минут
    // затишья (запись, оставленная убитым диспетчером в полёте, сверяется после срока в 120 с). Своё задание CI
    file: 'tests/contract/src/chaos.pg.test.ts', needs: 'TIME',
    why: 'раунды хаоса: SIGKILL планировщика, диспетчера, консоли и исполнителя заданий, порча канала, инварианты после каждого раунда',
  },
  {
    // Шаг 65, часть 3: масштаб — каталог в 50 000 предложений: посев, пересчёт, кандидаты, экраны, круги и суточные работы. Своё задание CI
    file: 'tests/contract/src/scale.pg.test.ts', needs: 'TIME',
    why: 'каталог 50 000 предложений: пересчёт остатков, выборка кандидатов, экраны консоли, круги обнаружения и сверки, суточные работы',
  },
  {
    file: 'packages/pricing-store-pg/test/clickhouse-export.pg.test.ts', needs: 'CLICKHOUSE',
    why: 'выгрузка суток в аналитический слой и сверка разбора: пишет и читает настоящий ClickHouse',
  },
  {
    // Шаг 195.3: сброс QA-B чистит аналитическую базу сам — на настоящем ClickHouse, в своей базе (общую базу соседних тестов не трогает)
    file: 'packages/pricing-store-pg/test/clickhouse-reset-qa-b.pg.test.ts', needs: 'CLICKHOUSE',
    why: 'сброс QA-B удаляет аналитическую базу и ставит DDL заново: «следов нет» проверяется на настоящем ClickHouse',
  },
  {
    file: 'services/scheduler/test/history-survives-stop.pg.test.ts', needs: 'CLICKHOUSE',
    why: 'история снимков переживает остановку планировщика — проверяется по данным в ClickHouse',
  },
  {
    file: 'services/pricing-worker/test/order-behind-broker.test.ts', needs: 'BROKER',
    why: 'порядок записей за брокером: нужен настоящий Kafka-совместимый брокер (Redpanda)',
  },
];

export const INFRASTRUCTURE_FILES = new Set(INFRASTRUCTURE_TESTS.map((t) => t.file));

/** Долгие прогоны идут СВОИМ заданием CI (ci.yml: demo-day), а не внутри полного — иначе полный вышел бы за предел */
export const LONG_FILES = new Set(INFRASTRUCTURE_TESTS.filter((t) => t.needs === 'TIME').map((t) => t.file));

/**
 * Шаг 41 [Р-169]: сутки в ТЕНИ — своё задание CI (`shadow-day`), а не внутри `demo-day`. Причина арифметическая: в
 * задании суток уже живут боевые сутки демо и замер пакетной записи, вместе это 91 минута при пределе 110 — третьи сутки
 * в том же задании его гарантированно перерастили бы.
 */
export const SHADOW_FILES = new Set(['apps/console/test/shadow-live.pg.test.ts']);

/** Шаг 65: хаос и масштаб — каждый своим заданием CI: в задании long (сутки демо и замеры) они не помещаются в предел */
export const CHAOS_FILES = new Set(['tests/contract/src/chaos.pg.test.ts']);
export const SCALE_FILES = new Set(['tests/contract/src/scale.pg.test.ts']);

/**
 * Шаг 36: прогоны, которые УТВЕРЖДАЮТ время. Node запускает файлы одного рабочего пространства параллельно, и такой прогон
 * делит процессор и PostgreSQL с соседями — тогда он измеряет не продукт, а загрузку машины. На шаге 36 это увидели прямо:
 * предпросмотр стратегии на 10 000 предложений шёл 58 секунд в одиночку и не уложился в предел 120 секунд, пока рядом шли
 * остальные живые прогоны консоли. Поэтому такие файлы идут ПО ОДНОМУ, без соседей в том же рабочем пространстве.
 *
 * Список явный: файл, утверждающий секунды и не названный здесь, снова начнёт мерить чужую нагрузку.
 */
export const MEASURED_FILES = new Set([
  'apps/console/test/console-live.pg.test.ts',
  'apps/console/test/onboarding-live.pg.test.ts',
  'apps/console/test/stock-only-live.pg.test.ts',
  'apps/console/test/demo-day-live.pg.test.ts',
  'apps/console/test/guest-demo-live.pg.test.ts',
  'tests/contract/src/cost-import-live.pg.test.ts',
  // Шаг 40 [Р-165]: прогон панели оператора утверждает секунды экранов и держит под собой живой демо-мир
  'apps/operator/test/operator-live.pg.test.ts',
  // Шаг 41: прогон тени утверждает секунды экрана и держит под собой суточный демо-мир
  'apps/console/test/shadow-live.pg.test.ts',
  // Шаг 42: прогон витрины США утверждает секунды экранов и держит под собой мир amazon.com
  'apps/console/test/us-shadow-live.pg.test.ts',
  // Шаг 56: замер запроса остатков на 10 000 единиц утверждает секунды — идёт в одиночку (задание long CI)
  'tests/contract/src/bulk-dispatch.pg.test.ts',
  // Шаг 43: прогон подключения канала утверждает секунды экранов и держит под собой планировщик и мир Kaufland
  'apps/console/test/connect-live.pg.test.ts',
  // Шаг 44 [Р-179]: полный путь пилота утверждает секунды экранов и держит под собой панель, поставщика входа и исполнителя заданий
  'apps/console/test/pilot-live.pg.test.ts',
  // Шаг 47, D: путь пилота с каналом eBay утверждает секунды экранов и держит под собой панель, модели поставщиков и исполнителя
  'apps/console/test/pilot-ebay-live.pg.test.ts',
  // Шаг 64: путь продавца из США (EBAY_US, USD, английский) до записи цены в бою стенда
  'apps/console/test/pilot-us-live.pg.test.ts',
  // Шаг 65: хаос держит четыре настоящих процесса и ждёт затишья по секундам; масштаб утверждает секунды на 50 000 предложений
  'tests/contract/src/chaos.pg.test.ts',
  'tests/contract/src/scale.pg.test.ts',
  // Шаг 65: учение восстановления утверждает время «от файлов копии до ответа консоли» и держит под собой процесс консоли
  'packages/pricing-store-pg/test/disaster-recovery.pg.test.ts',
  // Шаг 67 (ревью, находка 1): чтения каталога без статистики — пределы в секундах и контроль, упирающийся в предел времени
  'packages/pricing-store-pg/test/console-fresh-stats.pg.test.ts',
]);

/**
 * Области прогона — ОДНИМ списком, и он же проверяет аргумент `--scope=` в `test-all.mjs`. До шага 42 список жил в двух
 * местах: здесь (какие файлы брать) и там (какое значение считать известным). Новая область `shadow` была добавлена только
 * здесь, и задание CI `shadow-day` падало строкой «неизвестная область прогона» — ни одного теста не запустив.
 */
export const SCOPES = ['fast', 'full', 'long', 'shadow', 'chaos', 'scale'];

/** Файлы области: быстрый прогон — всё, кроме инфраструктурных и долгих; полный — всё, кроме долгих; `long` — только долгие */
export function filesForScope(included, scope) {
  if (scope === 'fast') return included.filter((f) => !INFRASTRUCTURE_FILES.has(f));
  if (scope === 'shadow') return included.filter((f) => SHADOW_FILES.has(f));
  if (scope === 'chaos') return included.filter((f) => CHAOS_FILES.has(f));
  if (scope === 'scale') return included.filter((f) => SCALE_FILES.has(f));
  if (scope === 'long') return included.filter((f) => LONG_FILES.has(f) && !SHADOW_FILES.has(f) && !CHAOS_FILES.has(f) && !SCALE_FILES.has(f));
  return included.filter((f) => !LONG_FILES.has(f));
}

/**
 * Шаг 106 (решение владельца после шага 105): быстрая область идёт ДВУМЯ параллельными заданиями CI, у каждого предел 40 минут. Предел
 * не поднят — быстрый прогон растёт с каждым шагом, и подъём только отсрочил бы снятие: push-прогон шага 105 снят на 40-й минуте, тот же
 * код в соседнем прогоне прошёл за 36 (раннер был на четверть медленнее по всему прогону, зависших тестов не было).
 *
 * Единица деления — общий прогон рабочего пространства или файл-замер (они идут по одному, MEASURED_FILES). Вес — минуты из журнала
 * зелёного быстрого прогона шага 105 по запросу (39600159918); шаг 124 — по журналу push-прогона main 43531834468: шард 1 шёл 38,5 мин при
 * пределе 40, шард 2 — 19; `tests/contract` вырос с 9,3 до 29,5 мин, и первый же шаг с минутой тестов снимался пределом. Шаг 124.1 (красная ночь
 * 2026-11-14): веса одного прогона одного раннера — push-прогона 43544865808. Веса шага 124 смешали медленный раннер (29,5) с быстрым, деление
 * вышло 20,7 / 28 мин на быстром и шард 2 снят на медленном ночном (единицы ×1,5). Важны ДОЛИ, а не минуты: раннеры отличаются в полтора раза.
 * Единице без веса — FAST_UNIT_DEFAULT_MINUTES. Деление жадное: тяжёлые
 * единицы первыми в более лёгкий шард, при равенстве — в меньший номер; каждый файл — ровно в одном шарде (правило репозитория).
 * Веса — не предел и не обещание: при сильном перекосе шардов в CI таблицу обновляют по свежему журналу.
 *
 * Шаг 194.2 (красная ночь 2026-12-06, Issue #46; решение владельца — три шарда): `fast (2/2)` снят пределом 40 минут без упавших тестов —
 * шарды выросли до 38 минут на медленном раннере. Шардов три, и `tests/contract` больше не одна единица (FAST_SPLIT_WORKSPACES): одна она
 * шла 17–31 минуту, из них 15–27 — один файл `scheduler-live.pg.test.ts`; с единицей рабочего пространства третий шард ничего бы не дал.
 * Файлы такого пространства, попавшие в один шард, по-прежнему идут ОДНИМ прогоном node (test-all группирует по рабочему пространству).
 * Веса — журнал быстрого прогона по запросу 47671012430 (оба шарда на раннерах одной скорости: 23,0 и 23,7 мин тестов); у рабочего
 * пространства — длительность его прогона, у файла `tests/contract` — сумма его тестов верхнего уровня (последовательно, с запасом).
 * Предел держит правило репозитория: самый тяжёлый шард × FAST_SLOW_RUNNER_FACTOR + FAST_SETUP_MINUTES ≤ FAST_JOB_LIMIT_MINUTES.
 */
export const FAST_SHARDS = 3;
/** Шаг 194.2: предел задания fast в ci.yml (`timeout-minutes`, правило сверяет), подготовка задания до тестов (установка, база, сборка
 * интерфейса, у одного шарда — проверка типов: 2–3,3 мин в журналах 6 декабря) и во сколько медленный раннер медленнее того, по которому
 * взяты веса (те же единицы 6 декабря: ×1,3–1,9, шард целиком ×1,5) */
export const FAST_JOB_LIMIT_MINUTES = 40;
export const FAST_SETUP_MINUTES = 4;
export const FAST_SLOW_RUNNER_FACTOR = 1.6;
/** Шаг 194.2: рабочие пространства, которые делятся на шарды по файлам, а не целиком */
const FAST_SPLIT_WORKSPACES = new Set(['tests/contract']);
/** Единица без веса: в журнале 47671012430 мелкие рабочие пространства и остальные файлы `tests/contract` — 0,00–0,02 мин */
const FAST_UNIT_DEFAULT_MINUTES = 0.05;
const FAST_UNIT_MINUTES = {
  'tests/contract/src/scheduler-live.pg.test.ts': 17.3,
  'apps/console': 9.1,
  '.': 4.8,
  'apps/console/test/console-live.pg.test.ts': 3.4,
  'apps/console/test/onboarding-live.pg.test.ts': 3.1,
  'tests/contract/src/amazon-summary-priority-live.pg.test.ts': 2.8,
  'tests/contract/src/killtest.pg.test.ts': 1.7,
  'apps/operator': 1.7,
  'tests/contract/src/amazon-report-discovery.pg.test.ts': 1.6,
  'tests/contract/src/amazon-summary-poll-live.pg.test.ts': 1.2,
  'tests/contract/src/background-live.pg.test.ts': 1.1,
  'apps/console/test/pilot-live.pg.test.ts': 0.9,
  'tests/contract/src/cost-import-live.pg.test.ts': 0.8,
  'packages/pricing-store-pg': 0.7,
  'apps/console/test/connect-live.pg.test.ts': 0.6,
  'apps/console/test/pilot-us-live.pg.test.ts': 0.3,
  'apps/console/test/pilot-ebay-live.pg.test.ts': 0.3,
  'apps/console/test/stock-only-live.pg.test.ts': 0.2,
  'apps/operator/test/operator-live.pg.test.ts': 0.2,
  'apps/console/test/guest-demo-live.pg.test.ts': 0.1,
  'packages/pricing-store-pg/test/console-fresh-stats.pg.test.ts': 0.1,
  'services/scheduler': 0.1,
  'tests/contract/src/console.pg.test.ts': 0.1,
};

/**
 * План шардов быстрой области: по шарду — вес в минутах и файлы. `workspaceOf(file)` — рабочее пространство файла относительно корня
 * ('.' — корень), как его считает test-all. `shards` — только для правила репозитория (сравнение с другим числом шардов)
 */
export function fastShardPlan(files, workspaceOf, shards = FAST_SHARDS) {
  const units = new Map();
  for (const f of files) {
    const workspace = workspaceOf(f);
    const key = MEASURED_FILES.has(f) || FAST_SPLIT_WORKSPACES.has(workspace) ? f : workspace;
    units.set(key, [...(units.get(key) ?? []), f]);
  }
  const weight = (key) => FAST_UNIT_MINUTES[key] ?? FAST_UNIT_DEFAULT_MINUTES;
  const order = [...units.keys()].sort((a, b) => (weight(b) - weight(a)) || a.localeCompare(b));
  const plan = Array.from({ length: shards }, () => ({ minutes: 0, files: [] }));
  for (const key of order) {
    const lightest = plan.reduce((best, s, i) => (s.minutes < plan[best].minutes ? i : best), 0);
    plan[lightest].minutes += weight(key);
    plan[lightest].files.push(...units.get(key));
  }
  return plan;
}

/** Шарды быстрой области: массив из FAST_SHARDS списков файлов */
export function fastShards(files, workspaceOf) {
  return fastShardPlan(files, workspaceOf).map((s) => s.files);
}

/**
 * Шаг 124.1 (красная ночь 2026-11-14, Issue #23): отдельный прогон тестов репозитория (`test:repo`) — только без шарда. Его файлы — те же, что единица `.`
 * быстрой области, а она — ровно в одном шарде; с шардом `test:repo` повторял их в КАЖДОМ шарде (и дважды в шарде с единицей `.`)
 */
export function runsRepositoryScripts({ sharded }) {
  return !sharded;
}
