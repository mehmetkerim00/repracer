import type { PgPool } from '@repracer/pricing-store-pg';

/**
 * Шаг 205: калибровка раннера для пределов РАБОТЫ фоновых заданий в живом прогоне консоли на 10 000 предложений.
 *
 * Зачем. Предпросмотр стратегии по каталогу на одном и том же коде шёл в CI от 60 до 107 секунд при пределе 120: раннеры GitHub
 * разные (две группы по процессору — шаг 113) и шумные. Предел в настенных секундах мерил раннер, а не наш код: на медленном
 * раннере он краснел бы без дефекта, на быстром пропускал бы замедление вдвое (60 → 120 с — ровно на пределе).
 *
 * Что сделано. В том же задании, на той же машине, на той же базе мерится ЭТАЛОННАЯ нагрузка — фиксированная, не зависящая от
 * нашего кода: последовательные обращения к PostgreSQL с тяжёлым планированием и исполнением (как чтение контекста предложения)
 * и фиксированная работа JavaScript (как движок). Отношение «эталон на этом раннере ÷ эталон на опорном раннере» — коэффициент
 * раннера; работа задания делится на него и сравнивается с прежним пределом в секундах ОПОРНОГО раннера. Предел не поднят.
 *
 * Почему не другое. Процессорное время процесса не годится: работа идёт в трёх процессах (исполнитель заданий, обслуживающие
 * процессы PostgreSQL, тест), и на медленном процессоре растёт процессорное время ровно так же, как настенное. Отдельный шард
 * без соседей уже есть: файлы-замеры идут в одиночку (шаг 36), а разброс остался — он между раннерами, а не между соседями.
 *
 * Чего калибровка НЕ прячет: замедление нашего кода. Эталон нашего кода не исполняет, поэтому код вдвое медленнее — работа вдвое
 * дольше при том же эталоне (мутация — в доказательстве шага 205).
 */

/**
 * Секунды эталонной нагрузки (медиана трёх) на опорном раннере CI. Опорный раннер — медиана прогонов шага 205 (доказательство:
 * docs/evidence/step205-runner-calibration.md). Число меняется только вместе с эталонной нагрузкой и новым замером в CI.
 */
export const REFERENCE_RUNNER_SECONDS = 2.0;

/**
 * Эталонный запрос: девять соединений рядов — планировщик перебирает порядок соединений (миллисекунды планирования, как у
 * чтения контекста предложения, шаг 97.1), исполнитель сводит 400 строк. Таблиц нет: от схемы и данных прогона он не зависит
 */
const REFERENCE_SQL = `SELECT count(*)::int AS n, sum(a.x + j.x)::bigint AS s FROM generate_series(1, 400) AS a(x)
  JOIN generate_series(1, 400) AS b(x) ON b.x = a.x JOIN generate_series(1, 400) AS c(x) ON c.x = b.x
  JOIN generate_series(1, 400) AS d(x) ON d.x = c.x JOIN generate_series(1, 400) AS e(x) ON e.x = d.x
  JOIN generate_series(1, 400) AS f(x) ON f.x = e.x JOIN generate_series(1, 400) AS g(x) ON g.x = f.x
  JOIN generate_series(1, 400) AS i(x) ON i.x = g.x JOIN generate_series(1, 400) AS j(x) ON j.x = i.x`;

/** Фиксированная работа JavaScript на обращение: объекты, словарь, JSON — то, из чего состоит оценка одного предложения */
function scriptWork(seed: number): number {
  const map = new Map<string, { i: number; v: number; tag: string }>();
  for (let i = 0; i < 1500; i++) map.set(`k${(i * 7919 + seed) % 1500}`, { i, v: (i * 31 + seed) % 97, tag: `t${i % 13}` });
  let acc = 0;
  for (const [key, value] of map) acc += value.v + key.length;
  const text = JSON.stringify([...map.values()].slice(0, 300));
  return acc + (JSON.parse(text) as unknown[]).length;
}

/** Вид эталона: PLAN — планирование тяжёлого запроса; TABLE — индексные чтения своих временных таблиц; TRIP — пустые обращения */
export type ReferenceKind = 'PLAN' | 'TABLE' | 'TRIP' | 'BIG';

/** Временные таблицы эталона TABLE: 20 000 и 60 000 строк, индексы — как у таблиц каталога; данные детерминированы */
const TABLE_SETUP = [
  'CREATE TEMP TABLE IF NOT EXISTS ref_cal_a (id int PRIMARY KEY, k int NOT NULL, v text NOT NULL)',
  'CREATE TEMP TABLE IF NOT EXISTS ref_cal_b (id int PRIMARY KEY, a_id int NOT NULL, w int NOT NULL)',
  'TRUNCATE ref_cal_a, ref_cal_b',
  "INSERT INTO ref_cal_a SELECT g, g % 2000, md5(g::text) FROM generate_series(1, 20000) g",
  'INSERT INTO ref_cal_b SELECT g, (g % 20000) + 1, (g * 37) % 100 FROM generate_series(1, 60000) g',
  'CREATE INDEX IF NOT EXISTS ref_cal_a_k ON ref_cal_a (k)',
  'CREATE INDEX IF NOT EXISTS ref_cal_b_a ON ref_cal_b (a_id, w)',
  'ANALYZE ref_cal_a, ref_cal_b',
];
const tableSql = (k: number) => `SELECT count(*)::int AS n, sum(coalesce(b.cnt, 0) + coalesce(c.s, 0))::bigint AS s FROM ref_cal_a a
  LEFT JOIN LATERAL (SELECT count(*) AS cnt, max(w) AS mx FROM ref_cal_b b WHERE b.a_id = a.id) b ON true
  LEFT JOIN LATERAL (SELECT sum(w) AS s FROM ref_cal_b b2 WHERE b2.a_id = a.id AND b2.w > ${k % 50}) c ON true
  LEFT JOIN LATERAL (SELECT max(a2.id) AS m FROM ref_cal_a a2 WHERE a2.k = (a.k + 1) % 2000) d ON true
  WHERE a.k = ${k % 2000}`;
/** Эталон BIG: миллион строк — рабочий набор больше кэша процессора; случайные чтения по первичному ключу пачками по 20 */
const BIG_SETUP = [
  'CREATE TEMP TABLE IF NOT EXISTS ref_cal_big (id int PRIMARY KEY, v int NOT NULL, pad text NOT NULL)',
  "INSERT INTO ref_cal_big SELECT g, (g * 7) % 1000, repeat('x', 40) FROM generate_series(1, 1000000) g ON CONFLICT DO NOTHING",
  'ANALYZE ref_cal_big',
];
const bigSql = (i: number) => `SELECT count(*)::int AS n, sum(v)::bigint AS s FROM ref_cal_big WHERE id = ANY('{${
  Array.from({ length: 20 }, (_, j) => ((i * 7919 + j * 104729) % 1000000) + 1).join(',')}}'::int[])`;
const ROUND_TRIPS: Record<ReferenceKind, number> = { PLAN: 250, TABLE: 5000, TRIP: 6000, BIG: 6000 };

/** Один проход эталонной нагрузки — настенные секунды. Обращения — по одному соединению, как у исполнителя заданий */
async function referenceRun(pool: PgPool, kind: ReferenceKind): Promise<number> {
  const client = await pool.connect();
  try {
    if (kind === 'TABLE') for (const sql of TABLE_SETUP) await client.query(sql);
    if (kind === 'BIG') for (const sql of BIG_SETUP) await client.query(sql);
    const started = process.hrtime.bigint();
    let acc = 0;
    for (let i = 0; i < ROUND_TRIPS[kind]; i++) {
      if (kind === 'PLAN') acc += (await client.query<{ n: number }>(REFERENCE_SQL)).rows[0]!.n + scriptWork(i);
      else if (kind === 'TABLE') acc += (await client.query<{ n: number }>(tableSql(i * 7))).rows[0]!.n + (i % 10 === 0 ? scriptWork(i) : 1);
      else if (kind === 'BIG') acc += (await client.query<{ n: number }>(bigSql(i))).rows[0]!.n;
      else acc += (await client.query<{ n: number }>('SELECT $1::int AS n', [i + 1])).rows[0]!.n;
    }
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
export async function calibrate(pool: PgPool, kind: ReferenceKind = 'PLAN'): Promise<Calibration> {
  const samples: number[] = [];
  for (let k = 0; k < 3; k++) samples.push(Math.round((await referenceRun(pool, kind)) * 1000) / 1000);
  const seconds = [...samples].sort((a, b) => a - b)[1]!;
  return { seconds, samples };
}

/**
 * Коэффициент раннера: во сколько раз этот раннер медленнее опорного. Калибровок две — до заданий и после них; берётся бóльшая:
 * раннер, замедлившийся к концу прогона, не делает честную работу красной. Замедление кода коэффициент не трогает — эталон не наш
 */
export function runnerFactor(calibrations: readonly Calibration[]): number {
  return Math.max(...calibrations.map((c) => c.seconds)) / REFERENCE_RUNNER_SECONDS;
}

/** Секунды работы, пересчитанные на опорный раннер: их и сравнивают с пределом работы задания */
export function onReferenceRunner(seconds: number, factor: number): number {
  return Math.round((seconds / factor) * 1000) / 1000;
}
