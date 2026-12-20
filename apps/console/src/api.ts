import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale } from '@repracer/console-model';
import type { ApiErrorBody } from './api-types.ts';

/**
 * Запросы к стенду. Любое ожидание ограничено REQUEST_TIMEOUT_MS: по истечении — ошибка с кнопкой повтора, бесконечного спиннера нет.
 * Ошибки — коды; текст на языке интерфейса строит errorText [Р-72].
 */

export const REQUEST_TIMEOUT_MS = 8_000;

export type ApiFailure =
  | { kind: 'TIMEOUT'; seconds: number }
  | { kind: 'UNAVAILABLE'; detail: string }
  | { kind: 'BAD_RESPONSE'; status: number }
  | { kind: 'SERVER'; status: number; code: string; message: string };

export class ApiError extends Error {
  readonly failure: ApiFailure;
  constructor(failure: ApiFailure) {
    super(failure.kind);
    this.failure = failure;
  }
}

/**
 * Токен поставщика identity [Р-78] — только в памяти страницы: не в localStorage и не в cookie; перезагрузка страницы — новый вход.
 */
let accessToken: string | null = null;
/** Шаг 45 [OQ-238]: ID-токен поставщика — там, и только там, методы входа (второй фактор) у ZITADEL */
let idToken: string | null = null;
export function setAccessToken(token: string | null, id: string | null = null): void {
  accessToken = token;
  idToken = token ? id : null;
}
/** Имя заголовка ID-токена: одно на страницу, сервер и прогоны */
export const ID_TOKEN_HEADER = 'x-repracer-id-token';
const authHeaders = (): Record<string, string> => ({
  ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
  ...(idToken ? { [ID_TOKEN_HEADER]: idToken } : {}),
});

/**
 * База адресов API. В браузере она пустая: страница ходит к своему же источнику. Задаёт её только стенд, когда консольный
 * КЛИЕНТ работает вне браузера — в живом прогоне [Р-142]: прогон обязан ходить тем же кодом, которым ходит страница, иначе он
 * выдаёт себе заголовки, которых браузер не шлёт.
 */
let apiOrigin = '';
export function setApiOrigin(origin: string): void {
  apiOrigin = origin;
}

/**
 * `loaded` — с чем данные запрошены (`with`: период, фильтр), `at` — когда пришли, `updating` — на экране прежние данные, новые в пути (шаг R7):
 * подписи данных («за последние 24 часа») берут `loaded`, а не выбор на экране, который уже новый
 */
export type Resource<T, P = undefined> =
  | { state: 'loading'; startedAt: number }
  | { state: 'ready'; data: T; loaded: P; at: number; updating: boolean }
  | { state: 'error'; error: unknown };

/** Готовые данные, пришедшие не через `useResource` (сессия) */
export const readyResource = <T,>(data: T): Resource<T> => ({ state: 'ready', data, loaded: undefined, at: Date.now(), updating: false });

const withLocale = (path: string, locale?: Locale) => (locale ? `${path}${path.includes('?') ? '&' : '?'}locale=${locale}` : path);

/**
 * Шаг 191 (отчёт Мердана 2 декабря, A1): строка состояния — свой запрос, ключ — пространство и экран. Остановка и возобновление на том же
 * экране ключ не меняют, и строка показывала прежнее до перезагрузки. Успешный запрос не-GET объявляет изменение; подписчики перечитывают
 */
export const CHANGED_EVENT = 'repracer:changed';
export function announceChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED_EVENT));
}
export function useOnChange(handler: () => void): void {
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    window.addEventListener(CHANGED_EVENT, handler);
    return () => window.removeEventListener(CHANGED_EVENT, handler);
  }, [handler]);
}

export async function requestJson<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal; timeoutMs?: number; locale?: Locale } = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = init.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const outer = init.signal;
  const forward = () => controller.abort();
  outer?.addEventListener('abort', forward, { once: true });
  try {
    const response = await fetch(`${apiOrigin}${withLocale(path, init.locale)}`, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...authHeaders(),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: controller.signal,
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError({ kind: 'BAD_RESPONSE', status: response.status });
    }
    if (!response.ok) {
      const error = (json as ApiErrorBody | null)?.error;
      throw error ? new ApiError({ kind: 'SERVER', status: response.status, code: error.code, message: error.message }) : new ApiError({ kind: 'BAD_RESPONSE', status: response.status });
    }
    // Шаг 191 (A1): изменение прошло — части страницы, живущие своим запросом (строка состояния), перечитывают себя без перезагрузки
    if ((init.method ?? 'GET') !== 'GET') announceChange();
    return json as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (timedOut) throw new ApiError({ kind: 'TIMEOUT', seconds: timeoutMs / 1000 });
    throw new ApiError({ kind: 'UNAVAILABLE', detail: error instanceof Error ? error.message : String(error) });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', forward);
  }
}

/**
 * Шаг R7 (спека «R7 Движение»): обновления экрана, идущие без скелета, и время последнего ответа — для строки у заголовка (`RefreshStamp`).
 * Запись — на каждый запрос экрана; уходит вместе с ним. Первая загрузка сюда не попадает: у неё скелет
 */
const refreshes = new Map<object, { updating: boolean; at: number | null }>();
const refreshListeners = new Set<() => void>();
let refreshed: { updating: boolean; at: number | null } = { updating: false, at: null };
function noteRefresh(key: object, entry: { updating: boolean; at: number | null } | null): void {
  if (entry) refreshes.set(key, entry); else if (!refreshes.delete(key)) return;
  const all = [...refreshes.values()];
  const at = all.reduce<number | null>((max, x) => (x.at !== null && (max === null || x.at > max) ? x.at : max), null);
  refreshed = { updating: all.some((x) => x.updating), at };
  for (const l of refreshListeners) l();
}
export const refreshStore = {
  subscribe: (l: () => void) => { refreshListeners.add(l); return () => { refreshListeners.delete(l); }; },
  read: () => refreshed,
};

/**
 * Скелет — только при первой загрузке (шаг R7; для части экранов — с шага 139, BUG-01): новый фильтр, период, страница и перечитывание после
 * действия оставляют на экране прежние данные, пока не придут новые, — экран не собирается заново, свёрнутые блоки, прокрутка и фокус на месте.
 * Другой предмет (адрес до «?» другой — другое предложение, другая квитанция) и другой язык — всегда со скелетом: чужие числа под новым
 * адресом не показываются. Ошибка — как прежде: вместо данных, с повтором.
 *
 * `with` — выбор, с которым ушёл запрос: возвращается вместе с данными (`loaded`). `quiet` — не считать обновлением экрана (строка состояния)
 */
export function useResource<T, P = undefined>(path: string, locale: Locale, options: { with?: P; quiet?: boolean } = {}): [Resource<T, P>, () => void] {
  const [attempt, setAttempt] = useState(0);
  const [resource, setResource] = useState<Resource<T, P>>(() => ({ state: 'loading', startedAt: Date.now() }));
  // Чьи данные на экране: предмет и язык; null — данных нет (загрузка, ошибка)
  const shown = useRef<string | null>(null);
  const key = useRef<object>({}).current;
  const asked = options.with as P;
  const quiet = options.quiet === true;
  useEffect(() => {
    const cancel = new AbortController();
    const subject = `${path.split('?')[0]}|${locale}`;
    const keep = shown.current === subject;
    if (!keep) shown.current = null;
    setResource((prev) => (keep && prev.state === 'ready' ? { ...prev, updating: true } : { state: 'loading', startedAt: Date.now() }));
    if (!quiet) noteRefresh(key, keep ? { updating: true, at: refreshes.get(key)?.at ?? null } : null);
    requestJson<T>(path, { signal: cancel.signal, locale }).then(
      (data) => {
        if (cancel.signal.aborted) return;
        const at = Date.now();
        shown.current = subject;
        setResource({ state: 'ready', data, loaded: asked, at, updating: false });
        if (keep && !quiet) noteRefresh(key, { updating: false, at });
      },
      (error: unknown) => {
        if (cancel.signal.aborted) return;
        shown.current = null;
        setResource({ state: 'error', error });
        noteRefresh(key, null);
      },
    );
    return () => cancel.abort();
    // `asked` меняется вместе с адресом: запрос уходит с тем выбором, с которым адрес собран
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, locale, attempt, quiet]);
  useEffect(() => () => noteRefresh(key, null), [key]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return [resource, retry];
}


export interface FetchedFile {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
}

/**
 * Р-142, OQ-202 (находка 1 ревью шага 30): файл, подготовленный заданием, забирается ЗАПРОСОМ С ТОКЕНОМ, а не ссылкой. Через
 * `<a href download>` это не работает: токен поставщика живёт только в памяти страницы и уходит ЗАГОЛОВКОМ, а браузер по
 * ссылке его не шлёт — продавец получал бы 401 вместо CSV.
 *
 * Сам перенос байтов вынесен из работы с окном: живой прогон зовёт ИМЕННО ЭТУ функцию, поэтому не может послать заголовок,
 * которого не послала бы страница.
 */
export async function fetchFile(path: string, locale?: Locale): Promise<FetchedFile> {
  const response = await fetch(`${apiOrigin}${withLocale(path, locale)}`, {
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  if (!response.ok) throw new ApiError({ kind: 'BAD_RESPONSE', status: response.status });
  const disposition = response.headers.get('content-disposition') ?? '';
  const named = /filename="([^"]+)"/.exec(disposition);
  return {
    fileName: named?.[1] ?? 'download',
    contentType: (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim(),
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

/** Отдать скачанный файл окну браузера. Переноса байтов здесь нет — он в fetchFile, и проверяется отдельно */
export async function downloadFile(path: string, fileName: string, locale?: Locale): Promise<void> {
  const file = await fetchFile(path, locale);
  const url = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.contentType }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // Объект держит файл целиком в памяти вкладки: выгрузка каталога — 27 МБ, и отпустить его надо сразу
    URL.revokeObjectURL(url);
  }
}

export const worldPath = (worldId: string, ...parts: string[]) => `/api/worlds/${[worldId, ...parts].map(encodeURIComponent).join('/')}`;
