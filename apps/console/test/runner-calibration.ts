import type { PgPool } from '@repracer/pricing-store-pg';

/**
 * Шаг 205: калибровка раннера для пределов РАБОТЫ фоновых заданий в живом прогоне консоли на 10 000 предложений.
 *
 * Зачем. Предпросмотр стратегии по каталогу на одном коде шёл в CI от 51 до 107 секунд при пределе 120: раннеры GitHub разные
 * (от AMD EPYC 9V45 до AMD EPYC 7763 и Intel Xeon 8370C — процессор раннера объясняет почти весь разброс) и шумные. Предел в
 * настенных секундах мерил раннер, а не наш код: на медленном раннере он краснел бы без дефекта (запас 12 %), на быстром
 * пропускал замедление работы вдвое (98 с при пределе 120 — проба шага 205).
 *
 * Что сделано. В том же задании, на той же базе мерится ЭТАЛОННАЯ нагрузка — фиксированная, не исполняющая нашего кода:
 * последовательные обращения к PostgreSQL с индексными чтениями своих временных таблиц (как чтение контекста предложения, на
 * которое у предпросмотра уходит почти всё время: ~75 % — процессор PostgreSQL, ~9 % — Node, движок — меньше 1 %). Отношение
 * «эталон этого раннера ÷ эталон опорного» — коэффициент раннера; работа задания делится на него и сравнивается с прежним
 * пределом в секундах ОПОРНОГО раннера. Предел 120 не поднят.
 *
 * Почему этот эталон и не другое (проба шага 205 — docs/evidence/step205-runner-calibration.md):
 * - процессорное время процесса не годится: работа идёт в трёх процессах (исполнитель заданий, процессы PostgreSQL, тест), а на
 *   медленном процессоре процессорное время растёт так же, как настенное;
 * - отдельный шард без соседей уже есть: файлы-замеры идут в одиночку (шаг 36), разброс — между раннерами;
 * - из четырёх эталонов (планирование тяжёлого запроса, индексные чтения, пустые обращения, случайные чтения по миллиону строк)
 *   индексные чтения повторяют предпросмотр лучше всех: разброс честных прогонов 1,44× вместо 2,08× в настенных секундах.
 *
 * Чего калибровка НЕ прячет: замедление нашего кода. Эталон нашего кода не исполняет: работа вдвое медленнее — вдвое больше и
 * в опорных секундах (проба: 14 из 14 прогонов с мутацией «задание вдвое» — выше предела, 18 из 18 честных — ниже).
 */

/**
 * Секунды эталона (медиана трёх проходов) на ОПОРНОМ раннере. Опорный — раннер с эталоном 1,875 с, по классу это AMD EPYC 9V74
 * (на нём проба мерила 1,88–2,04 с): на нём предел работы — те же 120 с, что до шага. Число выбрано по пробе между честными
 * прогонами (наибольший — 105 опорных секунд, запас 14 %) и мутацией «задание вдвое» (наименьшая — 133). Меняется только вместе
 * с эталонной нагрузкой и новой пробой в CI.
 */
export const REFERENCE_RUNNER_SECONDS = 1.875;

/** Временные таблицы эталона: 20 000 и 60 000 строк с индексами, как у таблиц каталога; данные детерминированы, от схемы не зависят */
const SETUP = [
  'CREATE TEMP TABLE IF NOT EXISTS ref_cal_a (id int PRIMARY KEY, k int NOT NULL, v text NOT NULL)',
  'CREATE TEMP TABLE IF NOT EXISTS ref_cal_b (id int PRIMARY KEY, a_id int NOT NULL, w int NOT NULL)',
  'TRUNCATE ref_cal_a, ref_cal_b',
  'INSERT INTO ref_cal_a SELECT g, g % 2000, md5(g::text) FROM generate_series(1, 20000) g',
  'INSERT INTO ref_cal_b SELECT g, (g % 20000) + 1, (g * 37) % 100 FROM generate_series(1, 60000) g',
  'CREATE INDEX IF NOT EXISTS ref_cal_a_k ON ref_cal_a (k)',
  'CREATE INDEX IF NOT EXISTS ref_cal_b_a ON ref_cal_b (a_id, w)',
  'ANALYZE ref_cal_a, ref_cal_b',
];
/** Одно обращение: выборка по индексу и три зависимых подзапроса — текстом, чтобы каждое обращение планировалось заново, как у пути */
const referenceSql = (k: number) => `SELECT count(*)::int AS n, sum(coalesce(b.cnt, 0) + coalesce(c.s, 0))::bigint AS s FROM ref_cal_a a
  LEFT JOIN LATERAL (SELECT count(*) AS cnt, max(w) AS mx FROM ref_cal_b b WHERE b.a_id = a.id) b ON true
  LEFT JOIN LATERAL (SELECT sum(w) AS s FROM ref_cal_b b2 WHERE b2.a_id = a.id AND b2.w > ${k % 50}) c ON true
  LEFT JOIN LATERAL (SELECT max(a2.id) AS m FROM ref_cal_a a2 WHERE a2.k = (a.k + 1) % 2000) d ON true
  WHERE a.k = ${k % 2000}`;
const ROUND_TRIPS = 5000;

/** Фиксированная работа JavaScript — раз в десять обращений: объекты, словарь, JSON, как разбор ответа у исполнителя заданий */
function scriptWork(seed: number): number {
  const map = new Map<string, { i: number; v: number; tag: string }>();
  for (let i = 0; i < 1500; i++) map.set(`k${(i * 7919 + seed) % 1500}`, { i, v: (i * 31 + seed) % 97, tag: `t${i % 13}` });
  let acc = 0;
  for (const [key, value] of map) acc += value.v + key.length;
  const text = JSON.stringify([...map.values()].slice(0, 300));
  return acc + (JSON.parse(text) as unknown[]).length;
}

/** Один проход эталона — настенные секунды. Обращения — по одному соединению, по одному за раз, как у исполнителя заданий */
async function referenceRun(pool: PgPool): Promise<number> {
  const client = await pool.connect();
  try {
    for (const sql of SETUP) await client.query(sql);
    const started = process.hrtime.bigint();
    let acc = 0;
    for (let i = 0; i < ROUND_TRIPS; i++) acc += (await client.query<{ n: number }>(referenceSql(i * 7))).rows[0]!.n + (i % 10 === 0 ? scriptWork(i) : 1);
    // Результат нужен, иначе работу можно было бы выбросить; проверка — что эталон исполнился целиком
    if (acc <= 0) throw new Error('эталонная нагрузка не исполнилась');
    return Number(process.hrtime.bigint() - started) / 1e9;
  } finally {
    client.release();
  }
}

export interface Calibration {
  /** Медиана трёх проходов, секунды этого раннера */
  readonly seconds: number;
  readonly samples: readonly number[];
}

/** Калибровка: три прохода эталона, медиана — один выброс (сборка мусора, соседний процесс) её не сдвигает */
export async function calibrate(pool: PgPool): Promise<Calibration> {
  const samples: number[] = [];
  for (let k = 0; k < 3; k++) samples.push(Math.round((await referenceRun(pool)) * 1000) / 1000);
  const seconds = [...samples].sort((a, b) => a - b)[1]!;
  return { seconds, samples };
}

/**
 * Где калибровка действует: опорный раннер подобран по раннерам CI — Linux x86-64 (AMD EPYC, Intel Xeon). На другой платформе
 * отношение «работа ÷ эталон» другое: на машине разработчика (Apple M1, macOS, своп) эталон втрое быстрее, чем на раннере CI, а
 * предпросмотр медленнее — пересчёт дал бы 147 опорных секунд при 84 настоящих. Там предел остаётся в настенных секундах, как до
 * шага; прогон печатает, какое правило применено
 */
export const CALIBRATED_HERE = process.platform === 'linux' && process.arch === 'x64';

/**
 * Коэффициент раннера: во сколько раз он медленнее опорного. Калибровок две — до заданий и после них (на одном раннере они
 * расходились до 10 %); берётся бóльшая: раннер, замедлившийся к концу прогона, не делает честную работу красной. Замедление
 * кода коэффициент не трогает — эталон не наш
 */
export function runnerFactor(calibrations: readonly Calibration[], calibratedHere = CALIBRATED_HERE): number {
  if (calibrations.length === 0) throw new Error('калибровки раннера нет — предел работы не к чему отнести');
  if (!calibratedHere) return 1;
  return Math.max(...calibrations.map((c) => c.seconds)) / REFERENCE_RUNNER_SECONDS;
}

/** Секунды работы, пересчитанные на опорный раннер: их и сравнивают с пределом работы задания */
export function onReferenceRunner(seconds: number, factor: number): number {
  return Math.round((seconds / factor) * 1000) / 1000;
}
