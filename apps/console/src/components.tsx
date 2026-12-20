import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react';
import { LOCALES, messagesFor, offerChoiceText, PERIOD_PRESETS, tableWhenParts, type Gap, type HumanReason, type ListQuery, type Locale, type Messages, type PageInfo, type Period, type StatusCell, type StorefrontChip, type Swatch, type UnitRef } from '@repracer/console-model';
import { ApiError, refreshStore, REQUEST_TIMEOUT_MS, requestJson, worldPath, type Resource } from './api.ts';
import { Field, FormActions } from './forms.tsx';
import { Octicon } from './icons.tsx';
import { rememberPlace, restorePlace } from './return-place.ts';

/** Словарь интерфейса текущего языка [Р-72]: все подписи экранов — отсюда */
export const MessagesContext = createContext<Messages>(messagesFor('de'));
/**
 * Шаг 87 [Р-214]: профиль рынка развёртывания на странице — языки интерфейса (один язык — переключателя нет) и правило Omnibus. Без
 * поставщика (отрисовка экрана в тестах) — всё предложение, как у профиля global
 */
export const MarketContext = createContext<{ locales: readonly Locale[]; omnibus: boolean }>({ locales: LOCALES, omnibus: true });
export const useMessages = (): Messages => useContext(MessagesContext);

export const href = (worldId: string, ...parts: string[]) => `#/w/${[worldId, ...parts].map(encodeURIComponent).join('/')}`;

/**
 * Шаг 139 (BUG-02): откуда открыли квитанцию решения. «← Price changes» квитанции вёл всегда в журнал решений — открытая из тени
 * квитанция возвращала на другой экран, где та же ссылка называлась иначе. Теперь «назад» ведёт на экран того же пространства, с
 * которого квитанцию открыли, и называет его; без такого экрана (ссылка извне, перезагрузка) — в журнал решений, как прежде
 */
type HashRoute = { worldId: string | null; screen: string; param: string | null };
let receiptOrigin: { worldId: string; screen: string; hash: string } | null = null;
const isReceipt = (r: HashRoute) => r.screen === 'decisions' && r.param !== null;
export function noteNavigation(from: HashRoute, fromHash: string, to: HashRoute, toHash: string): void {
  if (isReceipt(to) && !isReceipt(from) && from.worldId !== null && from.worldId === to.worldId) {
    receiptOrigin = { worldId: from.worldId, screen: from.screen, hash: fromHash };
    rememberPlace(fromHash, toHash);
  } else if (isReceipt(from) && !isReceipt(to)) restorePlace(toHash);
}
export function receiptBack(worldId: string): { screen: string; hash: string } | null {
  return receiptOrigin !== null && receiptOrigin.worldId === worldId ? receiptOrigin : null;
}
/** Шаг 111 [Р-237]: адрес списка рабочих пространств — показывается всегда, в отличие от корня `#/` (вход с одним пространством — сразу в него) */
export const WORKSPACES_HREF = '#/workspaces';

/**
 * Шаг 111 [Р-237]: витрина в таблице и списке — чип площадки: кружок её цвета (палитра Primer) с буквой; короткое имя витрины рядом —
 * только когда без него неоднозначно. Полное имя — подсказкой и доступным именем; буква — из стиля, в тексте ячейки её нет
 */
export function StorefrontTag({ chip }: { chip: StorefrontChip }) {
  return (
    <span className="storefront-tag" title={chip.full}>
      <span className="channel-chip" data-channel={chip.channel} data-letter={chip.letter} role="img" aria-label={chip.full} />
      {chip.short ? <span className="chip-short" aria-hidden="true">{chip.short}</span> : null}
    </span>
  );
}

/**
 * Шаг 112 [Р-238]: цвет товара — кружок-образец (только у известного слова: интерфейс цвет не домысливает) и слово. Кружок — рядом со
 * словом, а не вместо него; у незнакомого слова («multicolor») — только текст
 */
export function ColorVariant({ color, swatch }: { color: string; swatch: Swatch | null }) {
  return <span className="unit-variant">{swatch ? <span className="swatch" data-swatch={swatch} aria-hidden="true" /> : null}<span className="color-word" title={color}>{color}</span></span>;
}

/**
 * Шаг 111 [Р-237]: предложение в таблице и списке — имя продукта и чип витрины вместо «… · amazon.com». Шаг 112 [Р-238]: цвет товара —
 * второй строкой под названием (`variant={false}` — строку собирает сам экран, как Offers с идентификатором товара в канале)
 */
export function UnitName({ unit, variant = true }: { unit: Pick<UnitRef, 'name' | 'storefront'> & Partial<Pick<UnitRef, 'color' | 'swatch'>>; variant?: boolean }) {
  return (
    <>
      {/* Пробел между названием и чипом — для текста (копирование, чтение экрана); во flex-контейнере он не рисуется, зазор — 6 px стиля */}
      <span className="unit-name"><span className="unit-title">{unit.name}</span> <StorefrontTag chip={unit.storefront} /></span>
      {variant && unit.color ? <span className="unit-variant-line"><ColorVariant color={unit.color} swatch={unit.swatch ?? null} /></span> : null}
    </>
  );
}

/**
 * Шаг 112 [Р-238]: вторая строка предложения — цвет товара (кружок и слово), идентификатор в канале его именем (ASIN, Walmart ID) и состояние,
 * если не «new». Шаг 175 (QA-A Testing 2.0, этап 4): одна и та же строка в таблицах и в списках выбора — варианты одного товара (green / red)
 * различимы везде, где предложение выбирают
 */
export function ProductRef({ unit }: { unit: Pick<UnitRef, 'channel' | 'channelProductRef' | 'gtin' | 'condition' | 'color' | 'swatch'> }) {
  const p = useMessages().ui.products;
  const ids = p.productId(unit.channel, unit.channelProductRef, unit.gtin);
  const condition = unit.condition && unit.condition.toLowerCase() !== 'new'
    ? (p.conditions as Record<string, string | undefined>)[unit.condition.toLowerCase()] ?? unit.condition : null;
  if (!unit.color && !ids && !condition) return null;
  return (
    <div className="product-ref">
      {unit.color ? <ColorVariant color={unit.color} swatch={unit.swatch} /> : null}
      {ids ? <span className="channel-ids">{unit.color ? ' · ' : ''}{ids}</span> : null}
      {condition ? <Badge tone="off">{condition}</Badge> : null}
    </div>
  );
}

export function errorText(error: unknown, m: Messages): string {
  if (!(error instanceof ApiError)) return m.ui.app.unavailable(error instanceof Error ? error.message : String(error));
  const f = error.failure;
  switch (f.kind) {
    case 'TIMEOUT': return m.ui.app.timeout(f.seconds);
    case 'UNAVAILABLE': return m.ui.app.unavailable(f.detail);
    case 'BAD_RESPONSE': return m.ui.app.badResponse(f.status);
    case 'SERVER': return f.message;
  }
}

/**
 * Шаг 77: время в таблицах — по-человечески, «Oct 11, 03:57 · UTC−7» вторичным цветом; полное значение (с годом, как его отдаёт сервер,
 * шаг 78) — во всплывающей подсказке. Строка не того вида показывается как есть
 */
export function humanWhen(value: string, _locale: string): string {
  // Шаг 100 (D): один разбор для всех языков — испанский и французский месяц тоже («oct 17, 15:41 · UTC−4»)
  const parts = tableWhenParts(value);
  return parts ? `${parts.short} · ${parts.zone}` : value;
}

/**
 * Шаг 78 (п. 13): вступление экрана — подзаголовком в одно предложение, остальное — по «Learn more». Тексты прежние и целиком в
 * разметке (скрытая часть — атрибутом hidden): вступление, важное юридически (Omnibus), не сокращается — сворачивается
 */
export function Intro({ text }: { text: string }) {
  const split = /^(.+?[.!?])\s+(\S[\s\S]*)$/.exec(text);
  if (!split || text.length <= HELP_FULL_LENGTH) return <p className="subtitle">{text}</p>;
  return <div className="intro"><Help text={text} className="subtitle" /></div>;
}

/**
 * Шаг 161 (#29, Р-254): общая шапка карточки — заголовок, пилюля состояния и действие справа одной строкой (при нехватке места — перенос).
 * Последствие — строкой сразу под шапкой у вызывающего (`p.card-consequence`), пояснение — ниже
 */
export function CardHeader({ title, state, action = null }: { title: ReactNode; state: ReactNode; action?: ReactNode }) {
  return (
    <div className="card-head">
      <h3>{title}</h3>
      <span className="card-state">{state}</span>
      {action ? <span className="card-action">{action}</span> : null}
    </div>
  );
}

/**
 * Шаг 163 (#27, Р-254): полоса сводки — числа экрана различий или примерки чипами. Стоит первым ребёнком своего раздела и липнет под
 * шапкой страницы, пока раздел на экране: строки листаются под ней. Чип с числом, требующим взгляда, — акцентом
 */
export function StickySummary({ label, chips }: { label: string; chips: ReadonlyArray<{ key: string; label: string; value: number; on: boolean }> }) {
  return (
    <div className="sticky-summary">
      <ul className="stat-chips" aria-label={label}>
        {chips.map((c) => <li key={c.key} className={`stat-chip${c.on && c.value > 0 ? ' on' : ''}`}><span>{c.label}</span> <strong>{c.value}</strong></li>)}
      </ul>
    </div>
  );
}

/** Шаг 78, шаг 154: до этой длины вспомогательный текст показывается целиком */
export const HELP_FULL_LENGTH = 160;

/**
 * Шаг 154 (#29, Р-254): вспомогательный текст — подпись поля, подзаголовок раздела, подвал таблицы — тем же правилом, что вступление
 * экрана: до 160 знаков целиком, длиннее и из нескольких фраз — первая фраза на виду, остальное по «Learn more». Скрытое остаётся в
 * разметке (атрибут hidden): ничего не удаляется. Не строка (разметка) — как есть
 */
export function Help({ text, className, id }: { text: ReactNode; className: string; id?: string }) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const split = typeof text === 'string' ? /^(.+?[.!?])\s+(\S[\s\S]*)$/.exec(text) : null;
  if (typeof text !== 'string' || !split || text.length <= HELP_FULL_LENGTH) return <p className={className} id={id}>{text}</p>;
  return (
    <p className={`${className} has-more`} id={id}>{split[1]}{' '}
      <span hidden={!open}>{split[2]} </span>
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? m.ui.common.showLess : m.ui.common.learnMore}</button>
    </p>
  );
}

/**
 * Шаг 78 (п. 17): дата и время — на языке экрана, а не браузера. Родное поле `datetime-local` берёт формат и подсказку у браузера
 * («дд.мм.гггг» у русского Chrome на английском экране); здесь текстовое поле с форматом языка: EN «mm/dd/yyyy hh:mm», DE
 * «TT.MM.JJJJ hh:mm». Значение наружу — тот же вид, что у родного поля («2026-10-11T14:30», дата — «2026-10-11»), логика формы прежняя
 */
export function DateTimeField({ value, onChange, withTime = true, id, 'aria-describedby': describedBy }: {
  value: string; onChange: (value: string) => void; withTime?: boolean;
  /** Шаг 94: подпись поля стандарта ведёт на поле ввода */
  id?: string; 'aria-describedby'?: string;
}) {
  const m = useMessages();
  const de = m.locale === 'de';
  const p2 = (n: number | string) => String(n).padStart(2, '0');
  const shown = (v: string): string => {
    const r = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(v);
    if (!r) return '';
    const day = de ? `${r[3]}.${r[2]}.${r[1]}` : `${r[2]}/${r[3]}/${r[1]}`;
    return withTime && r[4] ? `${day} ${r[4]}:${r[5]}` : day;
  };
  const [text, setText] = useState(shown(value));
  const [bad, setBad] = useState(false);
  const parse = (t: string): string | null => {
    const r = (de ? /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?$/ : /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?$/).exec(t.trim());
    if (!r) return null;
    const [day, month] = de ? [Number(r[1]), Number(r[2])] : [Number(r[2]), Number(r[1])];
    const y = Number(r[3]);
    const probe = new Date(Date.UTC(y, month - 1, day));
    if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
    if (!withTime) return `${y}-${p2(month)}-${p2(day)}`;
    const h = Number(r[4] ?? 0); const mi = Number(r[5] ?? 0);
    if (h > 23 || mi > 59) return null;
    return `${y}-${p2(month)}-${p2(day)}T${p2(h)}:${p2(mi)}`;
  };
  const pattern = withTime ? m.ui.common.dateTimePattern : m.ui.common.datePattern;
  return (
    <span className="date-field">
      <input type="text" inputMode="numeric" value={text} placeholder={pattern} aria-invalid={bad} {...(id ? { id } : {})} {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        onChange={(e) => { const t = e.currentTarget.value; setText(t); const v = t.trim() === '' ? '' : parse(t); setBad(v === null); onChange(v ?? ''); }} />
      {bad ? <span className="small gap-note">{m.ui.common.formatHint(pattern)}</span> : null}
    </span>
  );
}

/** Шаг 78: момент во вторичной строке — без года и пояса («Oct 11, 04:45»; версия стратегии, не таблица) */
export function shortWhen(value: string): string {
  return tableWhenParts(value)?.short ?? value;
}

/** Шаг 84: пояс времени строки («UTC−7») — для шапки колонки */
export function zoneOf(value: string | null | undefined): string | null {
  const z = value ? /(UTC\S*)$/.exec(value) : null;
  return z ? z[1]! : null;
}

/** Шаг 84: пояс один на всю таблицу — тогда он в шапке колонки, а строки без него; разные пояса (переход часов в окне) — у каждой строки */
export function commonZone(values: ReadonlyArray<string | null | undefined>): string | null {
  const zones = new Set(values.filter((v): v is string => Boolean(v)).map((v) => zoneOf(v)));
  return zones.size === 1 ? [...zones][0] ?? null : null;
}

/** Подпись колонки времени с поясом, если он у таблицы один */
export function WhenHead({ label, zone }: { label: string; zone: string | null }) {
  return <>{label}{zone ? <span className="th-zone"> · {zone}</span> : null}</>;
}

export function When({ value, zone = true }: { value: string | null | undefined; zone?: boolean }) {
  const m = useMessages();
  if (!value) return null;
  const text = humanWhen(value, m.locale);
  return <span className="when" title={value}>{zone ? text : text.replace(/ · UTC\S*$/, '')}</span>;
}

/** `symbol` — пилюля из одного знака (✓, !, ✕): без точки тона перед ним */
/** Шаг R1a (трек R, спека 1.2): пилюля тени — нейтральная, с глазом: «считаем, но не отправляем» узнаётся по иконке, а не по цвету внимания */
export function Badge({ tone, children, symbol, title }: { tone: string; children: ReactNode; symbol?: boolean; title?: string | undefined }) {
  return <span className={`badge tone-${tone}${symbol ? ' symbol' : ''}`} title={title}>{tone === 'shadow' ? <Octicon name="eye" size={14} className="badge-icon" /> : null}{children}</span>;
}

export function Cell({ cell }: { cell: StatusCell }) {
  return (
    <div className={`cell cell-${cell.tone}`} title={cell.detail}>
      <Badge tone={cell.tone}>{cell.label}</Badge>
      <div className="muted small cell-detail">{cell.short ?? cell.detail}</div>
    </div>
  );
}

/**
 * Шаг R3b (трек R, спека «R3 Offers»): подсказка ячейки — полный текст при наведении и при фокусе с клавиатуры (хост получает фокус).
 * Текст подсказки — в разметке: на экране он скрыт до наведения, но читается с экрана. Если подсказка повторяет текст, который уже
 * есть в ячейке (обрезанное «…» название), — `repeat`: для чтения с экрана она не дублируется
 */
export function Tip({ tip, children, className, tipClassName, repeat = false }: { tip: ReactNode; children: ReactNode; className?: string; tipClassName?: string; repeat?: boolean }) {
  return (
    <span className={`tip-host${className ? ` ${className}` : ''}`} tabIndex={0}>
      {children}
      <span className={`tip${tipClassName ? ` ${tipClassName}` : ''}`} aria-hidden={repeat ? true : undefined}>{tip}</span>
    </span>
  );
}

/** Шаг R3b: пилюля статуса — одной строкой; пояснение (кто выключил, «не отправлено», почему заблокировано) — подсказкой */
export function StatusPill({ cell }: { cell: StatusCell }) {
  return (
    <Tip className={`cell cell-${cell.tone}`} tipClassName="cell-detail" tip={cell.short ?? cell.detail}>
      <Badge tone={cell.tone}>{cell.label}</Badge>
    </Tip>
  );
}

export function ReasonLine({ reason }: { reason: HumanReason }) {
  const m = useMessages();
  return (
    <div className="reason">
      <span title={reason.text}>{reason.text}</span>
      {reason.limit ? <div className="gap-note small">{m.ui.trace.limitNote(reason.limit)}</div> : null}
      {reason.problems.length > 0 ? <div className="gap-note small">{reason.problems.join('; ')}</div> : null}
    </div>
  );
}

export function Gaps({ gaps }: { gaps: readonly Gap[] }) {
  const m = useMessages();
  if (gaps.length === 0) return null;
  return (
    <section className="gaps">
      <h3>{m.ui.app.gapsTitle}</h3>
      <ul>
        {gaps.map((g) => (
          <li key={g.code}><strong>{g.what}.</strong> {g.why}</li>
        ))}
      </ul>
    </section>
  );
}

/** Ожидание с обратным отсчётом до тайм-аута: после него — ошибка, не вечный спиннер */
/** Шаг 79: форма скелета загрузки — как у экрана, который придёт: таблица, карточки, таймлайн шагов, статистика тени */
export type SkeletonShape = 'table' | 'cards' | 'trace' | 'stats';

function Skeleton({ shape }: { shape: SkeletonShape }) {
  const bar = (w: string, key?: number) => <span key={key} className="sk-bar" style={{ width: w }} />;
  if (shape === 'table') {
    return (
      <div className="skeleton sk-table" aria-hidden="true">
        <div className="sk-row sk-head">{bar('18%')}{bar('12%')}{bar('12%')}{bar('16%')}{bar('10%')}</div>
        {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="sk-row">{bar('22%')}{bar('9%')}{bar('9%')}{bar('18%')}{bar('12%')}</div>)}
      </div>
    );
  }
  if (shape === 'stats') {
    return (
      <div className="skeleton" aria-hidden="true">
        <div className="sk-stats">{[0, 1, 2, 3].map((i) => <div key={i} className="sk-card">{bar('50%')}{bar('35%')}</div>)}</div>
        <div className="sk-card sk-wide">{bar('70%')}{bar('55%')}{bar('62%')}</div>
      </div>
    );
  }
  if (shape === 'trace') {
    return (
      <div className="skeleton sk-trace" aria-hidden="true">
        <div className="sk-card sk-wide">{bar('60%')}</div>
        {[0, 1, 2, 3].map((i) => <div key={i} className="sk-step"><span className="sk-dot" /><div className="sk-card">{bar('30%')}{bar('75%')}{bar('55%')}</div></div>)}
      </div>
    );
  }
  return <div className="skeleton sk-cards" aria-hidden="true">{[0, 1, 2].map((i) => <div key={i} className="sk-card">{bar('40%')}{bar('80%')}{bar('65%')}</div>)}</div>;
}

/**
 * Шаг 193 (п. 6, проверка QA-A владельцем): строка называет предел запроса (`REQUEST_TIMEOUT_MS`), а не остаток до него — обратный отсчёт
 * («within 5 s», затем «within 4 s») читался как обещание, которого предел в 8 с не давал
 */
export function Loading({ shape = 'cards' }: { shape?: SkeletonShape }) {
  const m = useMessages();
  return (
    <div className="loading-block">
      <p className="loading" role="status">{m.ui.app.loading(REQUEST_TIMEOUT_MS / 1000)}</p>
      <Skeleton shape={shape} />
    </div>
  );
}

export function ErrorBox({ message, onRetry, title }: { message: string; onRetry?: () => void; title?: string }) {
  const m = useMessages();
  return (
    <div className={`error${title ? ' load-error' : ''}`} role="alert">
      {title ? <h3>{title}</h3> : null}
      <p>{message}</p>
      {onRetry ? <button type="button" onClick={onRetry}>{m.ui.app.retry}</button> : null}
    </div>
  );
}

export function Load<T, P = undefined>({ resource, retry, children, shape, notFound }: {
  /** Шаг R7: вторым — с чем данные запрошены, когда пришли и идёт ли обновление: подписи данных — по ним, а не по новому выбору */
  resource: Resource<T, P>; retry: () => void; children: (data: T, shown: { loaded: P; at: number; updating: boolean }) => ReactNode; shape?: SkeletonShape;
  /** Что показать, если сервер ответил 404: «не найдено» с путём назад, а не «не загрузилось» с бесполезным повтором */
  notFound?: ReactNode;
}) {
  const m = useMessages();
  if (resource.state === 'loading') return <Loading {...(shape ? { shape } : {})} />;
  if (resource.state === 'error') {
    const failure = resource.error instanceof ApiError ? resource.error.failure : null;
    const status = failure && 'status' in failure ? failure.status : null;
    if (status === 404 && notFound) return <>{notFound}</>;
    // Шаг 79: экран, который не загрузился, — карточкой с заголовком и причиной; повтор — только там, где он может помочь (сеть, 5xx)
    const retryable = status === null || status >= 500;
    return <ErrorBox title={m.ui.app.loadFailedTitle} message={errorText(resource.error, m)} {...(retryable ? { onRetry: retry } : {})} />;
  }
  return <>{children(resource.data, resource)}</>;
}

/**
 * Шаг 77, 79: своё поле выбора файла — кнопка браузера говорит на языке БРАУЗЕРА («Выберите файл»), а не консоли. Одна площадка у
 * импорта себестоимости и у файла остатков
 */
export function FileDrop({ label, fileName, disabled = false, onChoose, id, 'aria-describedby': describedBy }: {
  label: string; fileName: string | null; disabled?: boolean; onChoose: (input: HTMLInputElement) => void; id?: string; 'aria-describedby'?: string;
}) {
  return (
    <label className={`file-drop${disabled ? ' disabled' : ''}`}>
      <input type="file" className="visually-hidden" accept=".csv,.xlsx,text/csv" onChange={(e) => onChoose(e.currentTarget)} disabled={disabled}
        {...(id ? { id } : {})} {...(describedBy ? { 'aria-describedby': describedBy } : {})} />
      <svg className="file-drop-icon" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M12 17v-6" /><path d="m9.5 13.5 2.5-2.5 2.5 2.5" />
      </svg>
      <span className="file-drop-label">{label}</span>
      {fileName ? <span className="file-drop-name">{fileName}</span> : null}
    </label>
  );
}

/** Шаг 79: «не найдено» — карточкой с заголовком, пояснением и путём назад (мир, экран, решение) */
export function NotFound({ title, text, back, href: to = WORKSPACES_HREF }: { title: string; text: string; back: string; href?: string }) {
  return (
    <section className="card not-found">
      <h2>{title}</h2>
      <p className="subtitle">{text}</p>
      <p className="back"><a href={to}>{back}</a></p>
    </section>
  );
}

/** Подтверждение действия с заметкой: без заметки второе нажатие недоступно */
export function NoteConfirm(props: {
  title: string;
  text: string;
  list?: { title: string; items: readonly string[] };
  confirmLabel: string;
  note: string;
  noteMin: number;
  busy: boolean;
  error: string | null;
  onNote: (note: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const m = useMessages();
  const ready = props.note.trim().length >= props.noteMin && !props.busy;
  return (
    <div className="confirm" role="dialog" aria-modal="false" aria-labelledby="confirm-title">
      <h3 id="confirm-title">{props.title}</h3>
      <p>{props.text}</p>
      {props.list && props.list.items.length > 0 ? (
        <>
          <p><strong>{props.list.title}</strong></p>
          <ul>{props.list.items.map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      ) : null}
      {/* Шаг 94: заметка — поле стандарта; кнопки окна — по Primer Dialog: справа, «Отмена» перед главным действием */}
      <Field label={m.ui.app.dialog.noteLabel} caption={m.ui.app.dialog.noteCaption(props.noteMin)}>
        <textarea value={props.note} onChange={(e) => props.onNote(e.target.value)} rows={3} maxLength={2000} />
      </Field>
      {props.error ? <ErrorBox message={props.error} /> : null}
      <FormActions dialog hint={!ready && !props.busy ? m.ui.forms.why.note(props.noteMin) : null}>
        <button type="button" onClick={props.onCancel} disabled={props.busy}>{m.ui.app.dialog.cancel}</button>
        <button type="button" className="danger" disabled={!ready} title={!ready && !props.busy ? m.ui.forms.why.note(props.noteMin) : undefined}
          onClick={props.onConfirm}>{props.busy ? m.ui.app.dialog.busy(REQUEST_TIMEOUT_MS / 1000) : props.confirmLabel}</button>
      </FormActions>
    </div>
  );
}

/**
 * Р-136 (шаг 29): переключатель страниц списка. Экраны продавца отдают страницу, а не каталог: на 10 000 предложений список
 * товаров весил 10,2 МБ в одном ответе, а экран комплаенса считался 24,8 секунды.
 */
/**
 * Шаг 139 (BUG-01): раскрытые и свёрнутые блоки экрана — предпочтение зрителя, а не состояние разметки. Живёт выше загрузки экрана
 * (листание и смена периода его не сбрасывают) и в браузере (возврат с квитанции — тоже). Хранилище может быть недоступно (приватное
 * окно) — тогда предпочтение живёт до ухода с экрана, экран работает
 */
/** Шаг 156: `fallback` — раскрытие по умолчанию, пока зритель сам не раскрывал и не сворачивал блок (у Channels — незавершённая настройка) */
export function useOpenBlocks(screen: string): { isOpen: (block: string, fallback?: boolean) => boolean; toggle: (block: string) => (e: SyntheticEvent<HTMLDetailsElement>) => void } {
  const key = `repracer.${screen}.open`;
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    try {
      const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(key) ?? '{}');
      return parsed !== null && typeof parsed === 'object' ? Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean> : {};
    } catch { return {}; }
  });
  const toggle = (block: string) => (e: SyntheticEvent<HTMLDetailsElement>) => {
    const now = e.currentTarget.open;
    setOpen((prev) => {
      if (prev[block] === now) return prev;
      const next = { ...prev, [block]: now };
      try { globalThis.localStorage?.setItem(key, JSON.stringify(next)); } catch { /* живёт до ухода с экрана */ }
      return next;
    });
  };
  return { isOpen: (block, fallback = false) => open[block] ?? fallback, toggle };
}

/**
 * Шаг R7: страница списка сменилась без скелета — экран остался внизу, у переключателя; новая страница читается с начала: список поднимается к
 * верхней панели, когда пришёл (`from` — номер первой строки). Выше верхней панели список не виден — иначе прокрутка не трогается
 */
export function usePageTop(from: number): { ref: { current: HTMLDivElement | null }; ask: () => void } {
  const ref = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) return;
    asked.current = false;
    let list = ref.current?.previousElementSibling ?? null;
    while (list && !list.matches('.table-wrap, table, :has(table)')) list = list.previousElementSibling;
    if (!list) return;
    const frame = list.matches('.table-wrap') ? list : list.querySelector('.table-wrap');
    if (frame) frame.scrollTop = 0;
    // Со строкой выбора — к ней: она стоит над списком
    const top = (list.closest('.selection-scope') ?? list).getBoundingClientRect().top - (document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0);
    if (top < 0) window.scrollBy({ top, behavior: 'instant' });
  }, [from]);
  return { ref, ask: () => { asked.current = true; } };
}

/**
 * Шаг R7: обновление видно и у самого переключателя — страницы внизу списка, период в глубине экрана: заголовок со строкой «Updating…» там уже
 * за краем, и нажатие выглядело бы пустым. Стоит в уже занятой строке и соседей не двигает; вслух обновление называет строка у заголовка
 */
export function UpdatingNote() {
  const m = useMessages();
  const { updating } = useSyncExternalStore(refreshStore.subscribe, refreshStore.read, refreshStore.read);
  return updating ? <span className="loading updating-note" aria-hidden="true">{m.ui.app.updating}</span> : null;
}

/**
 * Какая страница показана; пока едет новая — на том же месте «Updating…». Место шириной с более длинную из двух надписей занято всегда:
 * отдельная надпись в конце ряда на телефоне переносилась и сдвигала всё ниже списка
 */
export function PageText({ text }: { text: string }) {
  const m = useMessages();
  return <span className="page-text small muted" data-updating={m.ui.app.updating}><span>{text}</span><UpdatingNote /></span>;
}

export function Pager({ page, query, onQuery }: { page: PageInfo; query: ListQuery; onQuery: (q: ListQuery) => void }) {
  const m = useMessages();
  const f = m.ui.feed;
  const { ref, ask } = usePageTop(page.from);
  const go = (offset: number) => { ask(); onQuery({ ...query, offset }); };
  // Шаг 79: под пустым списком листать нечего — переключатель страниц не показывается
  if (page.total === 0) return null;
  return (
    <div className="buttons" ref={ref}>
      <PageText text={page.text} />
      <button type="button" disabled={!page.hasPrevious} onClick={() => go(Math.max(0, query.offset - query.limit))}>{f.previous}</button>
      <button type="button" disabled={!page.hasNext} onClick={() => go(query.offset + query.limit)}>{f.next}</button>
    </div>
  );
}

/**
 * Р-136 (ревью шага 29, находка 4): выбор предложения с поиском. Выпадающий список показывает первые несколько сотен, и без
 * поиска предложения за их пределами были недостижимы — а доказательство Omnibus [Р-123] и объявление скидки нужны по
 * КОНКРЕТНОМУ предложению.
 */
export function OfferPicker({ worldId, value, onChange, allowEmpty = false, emptyLabel = '', onCounter, id, 'aria-describedby': describedBy, search = '', onSearch }: {
  worldId: string; value: string; onChange: (writeScopeId: string) => void; allowEmpty?: boolean; emptyLabel?: string;
  /** Шаг 96 (Б11): текст поиска с экрана и обратный вызов — экран фильтрует свою таблицу по мере ввода (после той же паузы, что у списка) */
  search?: string; onSearch?: (text: string) => void;
  /** Шаг 94: подпись поля стандарта ведёт на поле поиска; список — его продолжение */
  id?: string; 'aria-describedby'?: string;
  /** Шаг 84: счётчик найденного — экрану, который ставит его в конец ряда фильтров; без него счётчик — под полем, как прежде */
  onCounter?: (text: string | null) => void;
}) {
  const m = useMessages();
  const [query, setQuery] = useState(search);
  const [found, setFound] = useState<{ items: UnitRef[]; total: number; shown: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const cancel = new AbortController();
    const id = setTimeout(() => {
      requestJson<{ items: UnitRef[]; total: number; shown: number }>(`${worldPath(worldId, 'offers')}?q=${encodeURIComponent(query)}`,
        { signal: cancel.signal, locale: m.locale })
        .then((r) => { setFound(r); setError(null); }, (e: unknown) => { if (!cancel.signal.aborted) setError(errorText(e, m)); });
      if (query.trim() !== search) onSearch?.(query.trim());
    }, 200);
    return () => { clearTimeout(id); cancel.abort(); };
  }, [worldId, query, m.locale]);
  const o = m.ui.offerPicker;
  const counter = error ? null : found && found.total > found.shown ? o.narrow(found.shown, found.total) : found ? o.found(found.total) : null;
  useEffect(() => { onCounter?.(counter); }, [counter, onCounter]);
  return (
    <span className={`offer-picker${onCounter ? ' inline' : ''}`}>
      <input type="search" value={query} placeholder={o.search} onChange={(e) => setQuery(e.target.value)} {...(id ? { id } : {})} {...(describedBy ? { 'aria-describedby': describedBy } : {})} />
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={o.choose}>
        {allowEmpty ? <option value="">{emptyLabel}</option> : null}
        {/* Шаг 175: в выборе — цвет и идентификатор в канале: у вариантов одного товара одинаковые названия */}
        {(found?.items ?? []).map((u) => <option key={u.writeScopeId} value={u.writeScopeId}>{offerChoiceText(u, m)}</option>)}
      </select>
      {error ? <span className="small warn">{error}</span> : onCounter || counter === null ? null : <span className="small muted">{counter}</span>}
    </span>
  );
}

/** Шаг R7: переход к разделу по кнопке — плавной прокруткой; человек просит меньше движения — сразу */
export function jumpTo(el: Element | null | undefined): void {
  el?.scrollIntoView({ block: 'start', behavior: globalThis.matchMedia?.('(prefers-reduced-motion: no-preference)').matches ? 'smooth' : 'instant' });
}

/**
 * Шаг 95 [Р-217]: раздел слитого экрана, на который ведёт прежний адрес или ссылка («импорт себестоимости» на Costs & floors,
 * «аккаунты» на Channels). Разделы выше грузятся своими запросами и сдвигают страницу — прокрутка повторяется, пока они приходят
 */
export function SectionAnchor({ id, focus }: { id: string; focus: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!focus) return undefined;
    const go = () => ref.current?.scrollIntoView({ block: 'start' });
    go();
    const timers = [300, 900, 1800].map((ms) => setTimeout(go, ms));
    return () => { for (const t of timers) clearTimeout(t); };
  }, [focus]);
  return <span id={id} ref={ref} className="section-anchor" aria-hidden="true" />;
}

/** Сегодняшняя дата и дата `back` дней назад по часам браузера — начальные значения своего диапазона (сервер считает их в поясе пространства) */
/**
 * Шаг 96 (аудит Б12): одинаковые строки отчёта (то же предложение, тот же вид и та же причина) — одной строкой «×N»; строки идут
 * новыми сверху, поэтому в группе остаётся самая свежая
 */
export function collapseRepeats<T>(items: readonly T[], keyOf: (item: T) => string): Array<{ item: T; count: number }> {
  const groups = new Map<string, { item: T; count: number }>();
  for (const item of items) {
    const key = keyOf(item);
    const g = groups.get(key);
    if (g) g.count += 1;
    else groups.set(key, { item, count: 1 });
  }
  return [...groups.values()];
}

/** Шаг 96 (Б12): страница длинного отчёта на экране — по 50 строк, переключатель «новее / старее» под таблицей */
export const REPORT_PAGE_SIZE = 50;
export function LocalPager({ total, offset, onOffset }: { total: number; offset: number; onOffset: (offset: number) => void }) {
  const m = useMessages();
  if (total <= REPORT_PAGE_SIZE) return null;
  const to = Math.min(total, offset + REPORT_PAGE_SIZE);
  return (
    <div className="buttons local-pager">
      <span className="small muted">{m.ui.protections.pageOf(offset + 1, to, total)}</span>
      <button type="button" disabled={offset === 0} onClick={() => onOffset(Math.max(0, offset - REPORT_PAGE_SIZE))}>{m.ui.feed.previous}</button>
      <button type="button" disabled={to >= total} onClick={() => onOffset(offset + REPORT_PAGE_SIZE)}>{m.ui.feed.next}</button>
    </div>
  );
}

/**
 * Шаг 107 [Р-232]: имя продавца-конкурента — внешняя ссылка на его страницу на площадке, если модель её дала (только из идентификатора
 * канала); иначе — текст. Новая вкладка, без доступа страницы к нашему окну (`noopener`) и без адреса консоли в Referer (`noreferrer`)
 */
export function SellerName({ name, url }: { name: string; url: string | null | undefined }) {
  const m = useMessages();
  if (!url) return <>{name}</>;
  const label = m.ui.competition.sellerPage(name);
  return (
    <a className="seller-link" href={url} target="_blank" rel="noopener noreferrer" title={label} aria-label={label}>
      {name}<Octicon name="link-external" size={12} />
    </a>
  );
}
