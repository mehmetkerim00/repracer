import { createHash } from 'node:crypto';
import { systemClock } from '@repracer/channel-port';
import { csvOf, demoFileName } from '@repracer/console-model';
import { XLSX_CONTENT_TYPE, type BulkJobKind, type BulkJobPhase, type BulkJobRow, type PricingStore } from '@repracer/pricing-pipeline';
import { xlsxOf } from './xlsx.ts';

/**
 * Р-139 (шаг 30): массовые операции продавца выполняет фоновый исполнитель. Синхронный запрос на 10 000 предложений занимал
 * 19 секунд на раннере CI и упрётся в таймаут прокси на медленной базе: продавец увидит ошибку при том, что изменения прошли.
 *
 * Что обязан обеспечить исполнитель:
 * 1. **Ход виден.** Он пишется ОТДЕЛЬНОЙ транзакцией, поэтому переживает откат самой работы и виден, пока идёт применение.
 * 2. **Целиком или никак** [Р-134]. Применение — одна транзакция хранилища; упавший процесс не оставляет половины.
 * 3. **Переживает падение.** Аренда задания истекает, задание возвращается в очередь и берётся снова — с первого шага.
 * 4. **Задание принадлежит тенанту**: исполнитель работает по одному тенанту за раз и читает только его очередь (RLS).
 */

/**
 * Р-145 (шаг 32): ФАЙЛ ОБЪЯВЛЯЕТСЯ, а не собирается. Обработчик отдаёт имя, заголовок и строки; байты из них делает
 * исполнитель — он же экранирует значения, режет файл на части, отдаёт цикл событий, считает контрольную сумму и кладёт
 * файл в базу.
 *
 * Причина в том, что было до: три обработчика собирали файл каждый по-своему, и второй сделал это хуже первого — выгрузка
 * ленты собирала его целиком и квадратично, отчёт об импорте — целиком и синхронно, а доказательство несло собственную
 * копию экранирования CSV, в которой правка находки 12 ревью шага 24 жила отдельно. Пока сборка была доступна обработчику,
 * каждый новый вид выгрузки был новым шансом повторить уже исправленную ошибку.
 */
export interface BulkJobFile {
  /** Имя файла для продавца; исполнитель приводит его к безопасному виду сам */
  fileName: string;
  header: readonly string[];
  rows: readonly (readonly string[])[];
  /** Шаг 99 [Р-224]: шаблон импорта бывает и книгой XLSX; по умолчанию — CSV */
  format?: 'csv' | 'xlsx';
  /**
   * Шаг 99: строки между заголовком и данными — пример и пояснение шаблона, у каждой «#» в первой ячейке (разбор импорта их пропускает).
   * В XLSX на листе данных остаются только те, что помечены `onDataSheet` (пример): пояснение уходит на лист справки
   */
  comments?: ReadonlyArray<{ cells: readonly string[]; onDataSheet?: boolean }>;
  /** Шаг 99: XLSX — имена листов данных и справки и строки справки */
  sheets?: { data: string; help: string; helpLines: readonly string[] };
  /** Шаг 104 [Р-229]: колонки чисел по имени заголовка — в XLSX числовые ячейки (в CSV число и так без защиты от формул) */
  numericColumns?: readonly string[];
  /**
   * Шаг 200 (#06): подписи колонок листа данных XLSX для человека («Decision ID» вместо «decision_id»); CSV и числовые колонки — по
   * техническим `header`. Только у выгрузок экранов: шаблон импорта возвращается в импорт и держит технические заголовки
   */
  displayHeader?: readonly string[];
}

/** Р-151: метка файла демо-тенанта — в имени и в каждой строке; имя по правилу бренда (шаг 200) — «TMPrice_DEMO_…», иное — приставкой */
export const DEMO_FILE_PREFIX = 'DEMO_';
export const DEMO_ROW_MARK = 'DEMO: synthetic data, not a real channel';

/** Что исполнитель сделал с объявленным файлом: числа для итога задания */
export interface BulkJobFileResult { rows: number; bytes: number; sha256: string }

/** Выдать файл. Другого способа получить файл у обработчика нет: хранилище выгрузки ему не видно [Р-145] */
export type ProduceBulkJobFile = (file: BulkJobFile) => Promise<BulkJobFileResult>;

export interface BulkJobWork {
  /** Сколько единиц предстоит обработать — чтобы ход был числом, а не «идёт» */
  total: number;
  /** Сама работа: одна транзакция хранилища. `progress` пишется отдельным соединением */
  run(progress: (done: number, phase?: BulkJobPhase) => Promise<void>, produce: ProduceBulkJobFile): Promise<Record<string, unknown>>;
}

/** Что задание умеет делать: вид → подготовка работы по параметрам, сохранённым при создании */
export type BulkJobHandlers = {
  [K in BulkJobKind]?: (job: BulkJobRow, ctx: BulkJobContext) => Promise<BulkJobWork>;
};

/**
 * Хранилище, каким его видит обработчик: без сохранения файла [Р-145]. Это не договорённость, а ТИП — обработчик, решивший
 * положить файл сам, не собирается. Правило «выгрузка идёт одним путём» проверяет то же самое по тексту, для случая, когда
 * тип обойдут приведением.
 */
export type BulkJobStore = Omit<PricingStore, 'saveBulkJobArtifact'>;

export interface BulkJobContext {
  tenantId: string;
  store: BulkJobStore;
  /** Задание называет себя базе: стражи массового изменения принимают второй фактор, предъявленный при его создании */
  jobId: string;
  /** Участник, создавший задание: его именем пишутся версии цен [Р-97] */
  membershipId: string;
  userId: string;
}

export interface BulkJobRunnerOptions {
  store: PricingStore;
  tenantId: string;
  /** Имя процесса в аренде: по нему видно, кто держит задание */
  owner: string;
  handlers: BulkJobHandlers;
  /** Аренда: истекла — задание считается брошенным и берётся другим процессом */
  leaseSeconds?: number;
  /** Как часто обновлять ход: чаще — больше запросов, реже — продавец видит замерший счётчик */
  progressEverySeconds?: number;
  now?: () => number;
  /** Аренду отобрали, пока шла работа: процесс мог записать в базу то, о чём задание не знает [находка 3 ревью шага 30] */
  onLeaseLost?(lost: { jobId: string; kind: BulkJobKind; owner: string }): void;
}

export const DEFAULT_LEASE_SECONDS = 60;
/** Сколько раз задание берётся заново, прежде чем объявляется неисполнимым (находка 8 ревью шага 30) */
export const MAX_ATTEMPTS = 5;

/**
 * Один шаг исполнителя: взять задание, выполнить, записать итог. Возвращает выполненное задание или null, если очередь пуста.
 * `LEASE_LOST` — итог не записан, потому что аренду отобрали: работа могла дойти до базы, и об этом надо сказать наружу.
 */
export async function runNextBulkJob(options: BulkJobRunnerOptions): Promise<{ job: BulkJobRow; status: 'SUCCEEDED' | 'FAILED' | 'LEASE_LOST' } | null> {
  const { store, tenantId, owner, handlers } = options;
  const leaseSeconds = options.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
  const job = await store.claimBulkJob(tenantId, owner, leaseSeconds);
  if (job === null) return null;
  /**
   * Аренда продлевается с МОМЕНТА ВЗЯТИЯ, а не с начала работы (находка 2 ревью шага 30). Подготовка — тоже работа: разбор
   * файла в 200 000 строк занимает секунды, и аренда истекала бы ещё до первой записи хода. Тогда задание брал бы второй
   * процесс, и оба применяли бы один и тот же импорт: ключа идемпотентности у него нет.
   *
   * Продление идёт ОТДЕЛЬНЫМ соединением, поэтому переживает транзакцию применения — внутри неё ход не пишется вовсе.
   */
  let leaseLost = false;
  const beat = setInterval(() => {
    void store.updateBulkJobProgress(tenantId, job.jobId, owner, { leaseSeconds })
      .then((kept) => { if (kept === false) leaseLost = true; })
      .catch(() => { /* сетевой сбой продления — не потеря аренды: следующий удар покажет правду */ });
  }, Math.max(500, Math.floor((leaseSeconds * 1000) / 3)));

  try {
    /**
     * Задание, которое роняет процесс, не берётся вечно (находка 8 ревью шага 30). Без предела оно блокировало бы ВСЕ массовые
     * операции тенанта: очередь одна и строго по времени создания. Предел назван числом попыток, а не временем: причина —
     * повторяемая, а не преходящая.
     */
    if (job.attempts > MAX_ATTEMPTS) {
      await store.finishBulkJob(tenantId, job.jobId, owner, { status: 'FAILED', errorCode: 'TOO_MANY_ATTEMPTS' });
      return { job, status: 'FAILED' };
    }
    const handler = handlers[job.kind];
    if (!handler) {
      await store.finishBulkJob(tenantId, job.jobId, owner, { status: 'FAILED', errorCode: 'UNKNOWN_JOB_KIND' });
      return { job, status: 'FAILED' };
    }
    // Автор — человек, создавший задание: процесс пишет его именем, а не объявляет автором себя [Р-97]
    const work = await handler(job, { tenantId, store, jobId: job.jobId, membershipId: job.createdByMembershipId, userId: job.createdByUserId });
    await store.updateBulkJobProgress(tenantId, job.jobId, owner, { phase: 'PREPARING', done: 0, total: work.total, leaseSeconds });
    const now = options.now ?? systemClock.nowMs;
    let lastAt = 0;
    const everyMs = (options.progressEverySeconds ?? 1) * 1000;
    const progress = async (done: number, phase?: BulkJobPhase) => {
      /**
       * Шаг 31: сообщение о ходе ОТДАЁТ ЦИКЛ СОБЫТИЙ. Сборка файла — работа процессора в одном потоке: пока она идёт, таймер
       * продления аренды сработать не может, аренда истекает, задание подбирает другой процесс — и так по кругу. Так и вышло с
       * выгрузкой доказательства: 27 МБ строки собирались дольше аренды, и задание не заканчивалось никогда.
       *
       * Поэтому обработчик, занятый счётом, обязан звать `progress`, а `progress` — отпускать поток. Запись хода при этом
       * по-прежнему не чаще, чем раз в progressEverySeconds.
       */
      await new Promise((resolve) => setImmediate(resolve));
      if (now() - lastAt < everyMs && done !== work.total) return;
      lastAt = now();
      const kept = await store.updateBulkJobProgress(tenantId, job.jobId, owner, { ...(phase ? { phase } : {}), done, total: work.total, leaseSeconds });
      if (kept === false) leaseLost = true;
    };
    /**
     * Единственный путь выгрузки [Р-145]. Здесь и только здесь строки становятся файлом: части по CSV_CHUNK_ROWS строк с
     * отдачей цикла событий между ними (иначе сборка 27 МБ занимает поток целиком и продление аренды не успевает сработать —
     * шаг 31), одно вычисление контрольной суммы, одно приведение имени файла к безопасному виду, одна запись в базу.
     */
    /**
     * Р-151: файл демо-тенанта помечен ВЕЗДЕ — в имени и в каждой строке: выгрузка с деньгами живёт дольше экрана, её
     * пересылают и переименовывают, и доказательство Omnibus от синтетического тенанта не должно сойти за настоящее (ревью
     * шага 34, находка 4). Метка ставится здесь, потому что здесь единственный путь выгрузки [Р-145]: обработчик её забыть
     * не может. Признак — из базы.
     */
    const demo = await store.tenantIsDemo(tenantId);
    const produce: ProduceBulkJobFile = async (declared) => {
      const file: BulkJobFile = demo
        ? { ...declared, fileName: demoFileName(declared.fileName), header: [...declared.header, 'demo'], rows: declared.rows.map((r) => [...r, DEMO_ROW_MARK]),
          ...(declared.displayHeader ? { displayHeader: [...declared.displayHeader, 'Demo'] } : {}) }
        : declared;
      /**
       * Шаг 99 [Р-224]: книга XLSX — тот же единственный путь: строки объявляет обработчик, байты делает исполнитель. В базе книга лежит
       * base64, а контрольная сумма — по байтам файла: её продавец сверяет со скачанным [Р-123]; база считает её так же (0193)
       */
      if (file.format === 'xlsx') {
        await progress(0, 'PRODUCING');
        const data = [file.displayHeader ?? file.header, ...(file.comments ?? []).filter((c) => c.onDataSheet).map((c) => c.cells), ...file.rows];
        const sheets = file.sheets ?? { data: 'Data', help: 'Help', helpLines: [] };
        const bytes = xlsxOf([
          { name: sheets.data, rows: data, header: true, numeric: new Set(file.header.flatMap((h, i) => (file.numericColumns?.includes(h) ? [i] : []))) },
          ...(sheets.helpLines.length > 0 ? [{ name: sheets.help, rows: sheets.helpLines.map((l) => [l]), widths: [120] }] : []),
        ]);
        await progress(work.total, 'PRODUCING');
        const digest = createHash('sha256').update(bytes).digest('hex');
        await store.saveBulkJobArtifact(tenantId, job.jobId, {
          fileName: safeFileName(file.fileName, XLSX_CONTENT_TYPE), contentType: XLSX_CONTENT_TYPE, content: bytes.toString('base64'), sha256: digest, rows: file.rows.length,
        }, owner);
        return { rows: file.rows.length, bytes: bytes.length, sha256: digest };
      }
      // Строки примера и пояснения — сразу после заголовка, как обычные строки файла
      const leading = (file.comments ?? []).map((c) => c.cells);
      const body = leading.length > 0 ? [...leading, ...file.rows] : file.rows;
      let content = '';
      if (body.length === 0) content = csvOf(file.header, body);
      for (let i = 0; i < body.length; i += CSV_CHUNK_ROWS) {
        const part = csvOf(file.header, body.slice(i, i + CSV_CHUNK_ROWS));
        content += i === 0 ? part : part.slice(part.indexOf('\n') + 1);
        await progress(Math.min(Math.round(((i + CSV_CHUNK_ROWS) / body.length) * work.total), work.total), 'PRODUCING');
      }
      const digest = sha256(content);
      await store.saveBulkJobArtifact(tenantId, job.jobId, {
        fileName: safeFileName(file.fileName, 'text/csv'), contentType: 'text/csv', content, sha256: digest, rows: file.rows.length,
      }, owner);
      return { rows: file.rows.length, bytes: Buffer.byteLength(content, 'utf8'), sha256: digest };
    };
    const result = await work.run(progress, produce);
    const finished = await store.finishBulkJob(tenantId, job.jobId, owner, { status: 'SUCCEEDED', result });
    /**
     * Итог не записался — значит аренду отобрали, пока шла работа (находка 3 ревью шага 30). Молчать нельзя: процесс СДЕЛАЛ
     * запись в базу, а задание об этом не знает и будет выполнено ещё раз. Исполнитель обязан сказать об этом наружу.
     */
    if (finished === false || leaseLost) {
      options.onLeaseLost?.({ jobId: job.jobId, kind: job.kind, owner });
      return { job, status: 'LEASE_LOST' };
    }
    return { job, status: 'SUCCEEDED' };
  } catch (error) {
    const code = errorCodeOf(error);
    const finished = await store.finishBulkJob(tenantId, job.jobId, owner, { status: 'FAILED', errorCode: code });
    if (finished === false) {
      options.onLeaseLost?.({ jobId: job.jobId, kind: job.kind, owner });
      return { job, status: 'LEASE_LOST' };
    }
    return { job, status: 'FAILED' };
  } finally {
    clearInterval(beat);
  }
}

/** Причина отказа задания: код, понятный экрану; текст ошибки в задание не попадает — в нём могут быть данные */
function errorCodeOf(error: unknown): string {
  const e = error as { code?: string; cause?: string };
  if (typeof e?.cause === 'string') return e.cause.slice(0, 60);
  if (typeof e?.code === 'string') return e.code.slice(0, 60);
  return 'JOB_FAILED';
}

/** Контрольная сумма файла задания: продавец сверяет её с файлом, который скачал [Р-123] */
export const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');

/**
 * Шаг 31: файл собирается ЧАСТЯМИ. Сборка 27 мегабайт строки одним куском занимает десятки секунд процессорного времени, и
 * всё это время задание не может продлить аренду — его подбирает другой процесс, и выгрузка не заканчивается никогда.
 */
const CSV_CHUNK_ROWS = 20_000;

/**
 * Имя файла приводится к безопасному виду ОДИН раз и здесь [Р-145].
 *
 * Расширение ставится по ВИДУ СОДЕРЖИМОГО, а не по имени, которое дал обработчик. Два раза подряд ошиблись именно здесь:
 * сначала отчёт об импорте звался `import-report_report.csv.csv` (расширение удваивалось), потом — первая редакция шага 32 —
 * отчёт по выгрузке `kosten.xlsx` стал бы `import-report_kosten.xlsx` с CSV внутри (находка 1 ревью шага 32). Имя, которое
 * дал обработчик, — это подпись для продавца; чем файл является, знает только тот, кто его собрал.
 */
const EXTENSION_OF: Readonly<Record<'text/csv' | typeof XLSX_CONTENT_TYPE, string>> = { 'text/csv': 'csv', [XLSX_CONTENT_TYPE]: 'xlsx' };
function safeFileName(raw: string, contentType: 'text/csv' | typeof XLSX_CONTENT_TYPE): string {
  const dot = raw.lastIndexOf('.');
  const name = (dot > 0 ? raw.slice(0, dot) : raw).replace(/[^\w\-]/g, '_').slice(0, 150) || 'file';
  return `${name}.${EXTENSION_OF[contentType]}`;
}
