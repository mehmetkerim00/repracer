import { createContext, useContext, useRef, useState } from 'react';
import { EXPORT_FORMATS, periodSearch, type ExportFormat, type ExportScreen, type Period } from '@repracer/console-model';
import { requestJson, worldPath } from './api.ts';
import type { JobCreatedResponse } from './api-types.ts';
import { ErrorBox, errorText, useMessages } from './components.tsx';
import { Field } from './forms.tsx';
import { JobProgress } from './screens/Jobs.tsx';

/** Шаг 104 [Р-229]: может ли зритель выгружать; гость публичного демо — нет: заданий у него нет вовсе (страж 0124, Р-160) */
export const ExportContext = createContext<boolean>(true);

/** Параметры экрана для выгрузки — те же, что адрес GET экрана: период, фильтры, поиск; пустые не передаются */
export function exportQuery(period: Period | null, rest: Readonly<Record<string, string | undefined | null | false>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rest)) if (typeof v === 'string' && v !== '') out[k] = v;
  if (period) for (const [k, v] of new URLSearchParams(periodSearch(period))) out[k] = v;
  return out;
}

/**
 * Шаг 104 [Р-229]: «Export» — CSV или XLSX того, что показывает экран: те же фильтры и период. Поле ряда фильтров; подпись «заголовки
 * всегда на английском» и ход задания — своими строками во всю ширину панели, чтобы ряд фильтров оставался одним рядом (правила шага
 * 96.2). Файл готовит фоновое задание единственным путём выгрузки [Р-145]; скачивание — запросом с токеном [Р-142]. У гостя демо кнопка
 * видна, но отключена — с причиной
 */
/**
 * Шаг R1c (спека 1.4): форматы и строка «заголовки — по-английски» — в меню «Export» (образец «Columns» на Offers): строка про заголовки
 * одна — в меню, а не отдельной строкой на каждом экране. Выбор формата закрывает меню
 */
export function ExportControl({ worldId, screen, query, empty = false, label, note = true }: {
  worldId: string; screen: ExportScreen; query: Readonly<Record<string, string>>;
  /** Экран не показывает ни одной строки — выгружать нечего */
  empty?: boolean;
  /** Шаг 105: подпись поля, когда выгрузок на экране две («Export competitors» рядом с «Export») */
  label?: string;
  /** Строка «заголовки — по-английски» — одна на экран: у второй выгрузки экрана (Offers) её в меню нет */
  note?: boolean;
}) {
  const m = useMessages();
  const x = m.ui.export;
  const allowed = useContext(ExportContext);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const start = async (format: ExportFormat) => {
    if (menu.current) menu.current.open = false;
    setError(null);
    setJobId(null);
    setBusy(true);
    try {
      const created = await requestJson<JobCreatedResponse>(worldPath(worldId, 'exports'), { method: 'POST', body: { screen, format, query }, locale: m.locale });
      setJobId(created.jobId);
    } catch (e) {
      setError(errorText(e, m));
    } finally {
      setBusy(false);
    }
  };
  const why = !allowed ? x.guest : empty ? x.empty : undefined;
  return (
    <>
      <Field group label={label ?? x.button}>
        <details className="column-picker export-menu" ref={menu}>
          <summary>{x.choose}</summary>
          <div className="menu">
            <div className="buttons export-formats" data-export={screen}>
              {EXPORT_FORMATS.map((f) => (
                <button key={f} type="button" disabled={why !== undefined || busy} title={why} aria-label={`${label ?? x.button} ${x[f]}`} onClick={() => void start(f)}>{x[f]}</button>
              ))}
            </div>
            {note ? <p className={`export-note${allowed ? '' : ' export-blocked'}`}>{allowed ? x.headerNote : x.guest}</p> : null}
          </div>
        </details>
      </Field>
      {error ? <div className="export-progress"><ErrorBox message={error} /></div> : null}
      {jobId ? <div className="export-progress"><JobProgress worldId={worldId} jobId={jobId} /></div> : null}
    </>
  );
}

/**
 * Шаг R3a (трек R, эталон Offers): одно меню «Export ▾» в ряду заголовка экрана, когда выгрузок у экрана несколько (Offers: предложения и
 * конкуренты). Каждая — строкой меню со своими форматами (`data-export` — экран выгрузки), строка «заголовки — по-английски» — одна. Задание,
 * параметры и права — те же, что у поля `ExportControl` (шаг 104): меняется только место
 */
export function ExportMenu({ worldId, items, empty = false }: {
  worldId: string; items: ReadonlyArray<{ screen: ExportScreen; label: string; query: Readonly<Record<string, string>> }>; empty?: boolean;
}) {
  const m = useMessages();
  const x = m.ui.export;
  const allowed = useContext(ExportContext);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const start = async (screen: ExportScreen, format: ExportFormat, query: Readonly<Record<string, string>>) => {
    if (menu.current) menu.current.open = false;
    setError(null);
    setJobId(null);
    setBusy(true);
    try {
      const created = await requestJson<JobCreatedResponse>(worldPath(worldId, 'exports'), { method: 'POST', body: { screen, format, query }, locale: m.locale });
      setJobId(created.jobId);
    } catch (e) {
      setError(errorText(e, m));
    } finally {
      setBusy(false);
    }
  };
  const why = !allowed ? x.guest : empty ? x.empty : undefined;
  return (
    <span className="export-menu-wrap">
      <details className="column-picker export-menu" ref={menu}>
        <summary>{x.button}</summary>
        <div className="menu">
          {items.map((item) => (
            <div key={item.screen} className="export-row">
              <span className="export-row-label">{item.label}</span>
              <div className="buttons export-formats" data-export={item.screen}>
                {EXPORT_FORMATS.map((f) => (
                  <button key={f} type="button" disabled={why !== undefined || busy} title={why} aria-label={`${x.button} ${item.label} ${x[f]}`}
                    onClick={() => void start(item.screen, f, item.query)}>{x[f]}</button>
                ))}
              </div>
            </div>
          ))}
          <p className={`export-note${allowed ? '' : ' export-blocked'}`}>{allowed ? x.headerNote : x.guest}</p>
        </div>
      </details>
      {error ? <div className="export-progress"><ErrorBox message={error} /></div> : null}
      {jobId ? <div className="export-progress"><JobProgress worldId={worldId} jobId={jobId} /></div> : null}
    </span>
  );
}
