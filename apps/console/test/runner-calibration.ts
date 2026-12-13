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
const ROUND_TRIPS = 250;

/** Фиксированная работа JavaScript на обращение: объекты, словарь, JSON — то, из чего состоит оценка одного предложения */
function scriptWork(seed: number): number {
  const map = new Map<string, { i: number; v: number; tag: string }>();
  for (let i = 0; i < 1500; i++) map.set(`k${(i * 7919 + seed) % 1500}`, { i, v: (i * 31 + seed) % 97, tag: `t${i % 13}` });
  let acc = 0;
  for (const [key, value] of map) acc += value.v + key.length;
  const text = JSON.stringify([...map.values()].slice(0, 300));
  return acc + (JSON.parse(text) as unknown[]).length;
}

/** Один проход эталонной нагрузки — настенные секунды */
async function referenceRun(pool: PgPool): Promise<number> {
  const started = process.hrtime.bigint();
  let acc = 0;
  for (let i = 0; i < ROUND_TRIPS; i++) {
    const r = await pool.query<{ n: number }>(REFERENCE_SQL);
    acc += r.rows[0]!.n + scriptWork(i);
  }
  // Результат нужен, иначе работу можно было бы выбросить; проверка — что эталон исполнился целиком
  if (acc <= 0) throw new Error('эталонная нагрузка не исполнилась');
  return Number(process.hrtime.bigint() - started) / 1e9;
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
