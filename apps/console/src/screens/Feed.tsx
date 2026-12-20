import { useState } from 'react';
import { rememberKey, useRemembered } from '../remember.ts';
import { DECISION_CAUSES, FEED_MAX_DAYS, FEED_STATUS_GROUPS, LIST_PAGE_DEFAULT, type DecisionCause, periodPhrase, periodSearch, type DecisionListView, type FeedQuery, type FeedStatusGroup, type ListQuery, type Period, type PriceFeedView } from '@repracer/console-model';
import { useResource, worldPath } from '../api.ts';
import { DecisionsView } from './Decisions.tsx';
import { UnchangedHint } from './Unchanged.tsx';
import { Badge, commonZone, Gaps, Help, href, Load, OfferPicker, Pager, PageText, ReasonLine, UnitName, useMessages, When, WhenHead, usePageTop } from '../components.tsx';
import { Field } from '../forms.tsx';
import { PeriodPicker } from '../date-range.tsx';
import { ExportControl, exportQuery } from '../export.tsx';
import { ColHead, EmptyInFrame, MaximizedScreen, TableFrame } from '../table-frame.tsx';
import { ScreenTitle } from '../refresh.tsx';

/**
 * Шаг 95 [Р-217]: Price changes — единственный журнал цен. «Kind» выбирает, что в нём: записи в канал (как было) или все решения —
 * с записью и без (прежний список «Why this price»).
 *
 * Шаг 96: у обоих видов — период (пресет или свой диапазон дат в поясе пространства) и поиск, который фильтрует саму таблицу по мере
 * ввода (аудит Б11); у решений — ещё исход (вариант шага 95 принят). Статус — только у записей: у решения статуса записи нет, и экран
 * говорит это строкой. Ряд фильтров стоит ВНЕ перезагружаемой части: поле поиска не теряет ввод и фокус, пока таблица обновляется
 */
export type FeedKind = 'writes' | 'decisions';

function KindField({ kind, onKind }: { kind: FeedKind; onKind: (kind: FeedKind) => void }) {
  const k = useMessages().ui.feed.kind;
  return (
    <Field label={k.label}>
      <select value={kind} onChange={(e) => onKind(e.currentTarget.value as FeedKind)}>
        <option value="writes">{k.writes}</option>
        <option value="decisions">{k.decisions}</option>
      </select>
    </Field>
  );
}

/** Параметры адреса ленты — та же форма, что разбирает сервер (`parseFeedQuery`) */
export function feedPath(worldId: string, q: FeedQuery): string {
  const params = new URLSearchParams();
  if (q.writeScopeId) params.set('writeScopeId', q.writeScopeId);
  if (q.status) params.set('status', q.status);
  if (q.q) params.set('q', q.q);
  if (q.days) params.set('days', String(q.days));
  if (q.offset) params.set('offset', String(q.offset));
  if (q.limit) params.set('limit', String(q.limit));
  const query = [params.toString(), q.period ? periodSearch(q.period) : ''].filter(Boolean).join('&');
  return `${worldPath(worldId, 'feed')}${query ? `?${query}` : ''}`;
}

/** Шаг 145: группы журнала в полосе итогов — порядок прежней фразы; число группы — её фильтр */
const FEED_COUNT_ORDER = [['SHADOW_HELD', 'shadowHeld'], ['APPLIED', 'applied'], ['IN_FLIGHT', 'inFlight'], ['NOT_SENT', 'notSent'], ['SUPERSEDED', 'superseded']] as const;

/** Таблица ленты, выгрузка и страницы. Шаг 96 (Б17): строка ведёт на квитанцию решения целиком, а не только ссылкой в конце */
export function FeedScreenView({ view, onQuery, query = {}, loaded = query }: { view: PriceFeedView; onQuery?: (q: FeedQuery) => void; query?: FeedQuery;
  /** Шаг R7: с чем запрошены показанные данные — период в подписи чисел; `query` — нынешний выбор, по нему кнопки и страницы */
  loaded?: FeedQuery }) {
  const m = useMessages();
  const f = m.ui.feed;
  const c = f.columns;
  const q = view.query;
  const current: FeedQuery = { ...query, limit: q.limit };
  const pager = usePageTop(view.page.from);
  const zone = commonZone(view.items.map((i) => i.at));
  /**
   * Шаг 84: одинаковая причина у многих строк (у тени — «Not sent: this channel account is in shadow mode…») — один раз строкой при полосе
   * итогов; в строке остаётся основание решения («Buy Box»). Причина, своя у строки, остаётся в строке; полный текст — в «Decision path»
   */
  const reasonCount = new Map<string, number>();
  for (const i of view.items) if (i.reason) reasonCount.set(i.reason.text, (reasonCount.get(i.reason.text) ?? 0) + 1);
  const shared = [...reasonCount].filter(([, n]) => n > 1).map(([text]) => text);
  /**
   * Шаг R1b (трек R, спека 1.3): тень называет строка состояния — баннера «Trial week» и абзаца «Not sent: …shadow mode…» над таблицей
   * нет. Общая причина тени остаётся общей (в строке — основание решения), но своей заметкой не печатается; статус строки — пилюлей
   */
  const shadowShared = new Set(view.items.filter((i) => i.reason?.code === 'WRITE_HELD_IN_SHADOW').map((i) => i.reason!.text));
  const open = (decisionId: string | null) => { if (decisionId) window.location.hash = href(view.worldId, 'decisions', decisionId); };
  return (
    <section className="journal-table">
      {onQuery ? null : <><h2>{f.pageTitle}</h2><p className="subtitle">{m.ui.app.subtitles.feed}</p></>}
      {view.clipped ? <p className="notice">{m.ui.period.clipped(90)}</p> : null}
      {view.search && view.search.total > view.search.shown ? <p className="notice">{f.searchLimited(view.search.shown, view.search.total)}</p> : null}
      {/* Шаг 169 (#36): пустая выборка журнала — к ответу «Why didn't my price change?» выбранного предложения за тот же период */}
      {/* Шаг 196.3 (D-01): пустая выборка в развёрнутом виде — в рамке экрана, «Restore the table» на месте */}
      {view.items.length === 0 ? <EmptyInFrame screen={onQuery ? 'feed' : undefined}><p className="muted empty">{f.empty}</p>{onQuery ? <UnchangedHint worldId={view.worldId} writeScopeId={q.writeScopeId ?? undefined} period={query.period ?? { preset: '7d' }} /> : null}</EmptyInFrame> : (
        // Шаг 104 [Р-229]: выгрузка — кнопкой «Export» в ряду фильтров (прежняя «All N entries as a file» заменена)
        // Шаг 145 (аудит UX, 1.2): у чисел — период и что они считают; число группы — фильтр ровно этой группы
        // Шаг 182 (#38): шапка таблицы — на экране, таблица разворачивается
        <TableFrame screen="feed" table="feed" lead={onQuery ? <span className="feed-counts">{f.countsLead(periodPhrase(loaded.period ?? { preset: '7d' }, m))}{' '}
            {FEED_COUNT_ORDER.filter(([group, key]) => group !== 'SHADOW_HELD' || view.counts[key] > 0).map(([group, key]) => (
              <button key={group} type="button" className={`reason-filter${query.status === group ? ' on' : ''}`} aria-pressed={query.status === group}
                onClick={() => onQuery({ ...current, status: query.status === group ? undefined : group, offset: 0 })}>{f.statusGroups[group]} <span className="count">{view.counts[key]}</span></button>
            ))}</span> : <span>{f.counts(view.counts)}</span>}
          notes={shared.filter((text) => !shadowShared.has(text)).map((text) => <span key={text} className="head-note">{text}</span>)}>
          <table className="feed dense sticky-end cardify clickable-rows">
            {/* Шаг 183 (#38): ручка ширины — у подписанных колонок */}
            <thead><tr><ColHead col="when" label={c.when}><WhenHead label={c.when} zone={zone} /></ColHead><ColHead col="offer" label={c.offer} /><ColHead col="from" label={c.from} className="num" /><ColHead col="to" label={c.to} className="num" /><ColHead col="change" label={c.change} className="num" /><ColHead col="status" label={c.status} /><ColHead col="reason" label={c.reason} /><th /></tr></thead>
            <tbody>
              {view.items.map((i, n) => (
                <tr key={n} className={i.decisionId ? 'row-clickable' : undefined} onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button')) open(i.decisionId); }}>
                  <td className="nowrap" data-label={`${c.when}${zone ? ` · ${zone}` : ''}`}><When value={i.at} zone={!zone} /></td>
                  <td className="offer card-title">{i.unit ? <UnitName unit={i.unit} /> : m.ui.common.noValue}</td>
                  <td className="num cur" data-label={c.from}>{i.from ?? '–'}</td>
                  <td className="num money cur" data-label={c.to}>{i.to}</td>
                  <td className="num" data-label={c.change}>{i.change ?? '–'}</td>
                  <td className="card-status"><Badge tone={i.tone}>{i.status}</Badge>{i.confirmation ? <div className="note">{i.confirmation}</div> : null}</td>
                  {/* Шаг 79 (ревью): источник — подписью над причиной, а не своей колонкой: таблица помещается в окно */}
                  <td data-label={c.reason}>{i.reason && shared.includes(i.reason.text) ? <span className="basis">{i.source}</span>
                    : <><div className="note">{i.source}</div>{i.reason ? <ReasonLine reason={i.reason} /> : null}</>}
                    {/* Шаг 97 [D]: кто подвинул цену — коротким чипом; полная фраза — подсказкой и на квитанции */}
                    {i.trigger ? <span className="trigger-chip" title={i.trigger.full}>{i.trigger.chip}</span> : null}</td>
                  <td className="nowrap card-action">{i.decisionId ? <a className="row-link" href={href(view.worldId, 'decisions', i.decisionId)}>{m.ui.rejected.path}</a> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
      {view.page.total === 0 ? null : <div className="buttons" ref={pager.ref}>
        <PageText text={view.page.text} />
        {onQuery ? (
          <>
            <button type="button" disabled={!view.page.hasPrevious} onClick={() => { pager.ask(); onQuery({ ...current, offset: Math.max(0, q.offset - q.limit) }); }}>{f.previous}</button>
            <button type="button" disabled={!view.page.hasNext} onClick={() => { pager.ask(); onQuery({ ...current, offset: q.offset + q.limit }); }}>{f.next}</button>
          </>
        ) : null}
      </div>}
      <Gaps gaps={view.gaps} />
    </section>
  );
}

export function FeedScreen({ worldId, kind, initialStatus, initialPeriod, initialCause }: { worldId: string; kind: FeedKind; initialStatus?: FeedStatusGroup; initialPeriod?: Period; initialCause?: DecisionCause }) {
  const m = useMessages();
  const f = m.ui.feed;
  // Шаг 96: период и поиск — общие для обоих видов журнала: переключение вида их не сбрасывает. Шаг 145: клик по плитке тени задаёт оба
  // Шаг 181 (#38): период и поиск переживают навигацию; период из ссылки (плитка тени, карточка Overview) — важнее запомненного
  const [period, setPeriod] = useRemembered<Period>(rememberKey(worldId, 'feed.period'), { preset: '7d' }, initialPeriod);
  const [search, setSearch] = useRemembered<string>(rememberKey(worldId, 'feed.search'), '', initialPeriod || initialStatus || initialCause ? '' : undefined);
  const onKind = (next: FeedKind) => { window.location.hash = next === 'decisions' ? href(worldId, 'feed', 'decisions') : href(worldId, 'feed'); };
  return (
    <section>
      <ScreenTitle>{f.pageTitle}</ScreenTitle>
      <p className="subtitle">{m.ui.app.subtitles.feed}</p>
      {kind === 'decisions'
        ? <DecisionJournal worldId={worldId} onKind={onKind} period={period} onPeriod={setPeriod} search={search} onSearch={setSearch} initialCause={initialCause} />
        : <WriteJournal worldId={worldId} onKind={onKind} period={period} onPeriod={setPeriod} search={search} onSearch={setSearch} initialStatus={initialStatus} />}
    </section>
  );
}

interface JournalProps {
  worldId: string;
  onKind: (kind: FeedKind) => void;
  period: Period;
  onPeriod: (period: Period) => void;
  search: string;
  onSearch: (text: string) => void;
}

function WriteJournal({ worldId, onKind, period, onPeriod, search, onSearch, initialStatus }: JournalProps & { initialStatus?: FeedStatusGroup }) {
  const m = useMessages();
  const f = m.ui.feed;
  const [query, setQuery] = useRemembered<FeedQuery>(rememberKey(worldId, 'feed.writes'), {}, initialStatus ? { status: initialStatus } : undefined);
  const [pickerCount, setPickerCount] = useState<string | null>(null);
  const full: FeedQuery = { ...query, period, ...(search ? { q: search } : {}) };
  const [resource, retry] = useResource<PriceFeedView, FeedQuery>(feedPath(worldId, full), m.locale, { with: full });
  const change = (patch: Partial<FeedQuery>) => {
    const next: FeedQuery = { ...query, ...patch, offset: 0 };
    for (const key of Object.keys(patch) as Array<keyof FeedQuery>) if (patch[key] === undefined) delete next[key];
    setQuery(next);
  };
  return (
    <>
      {/* Шаг 196.3 (D-01): развёрнутый вид — экрана; держится, пока идёт ответ с новым периодом, поиском или фильтром */}
      <MaximizedScreen screen="feed" />
      <div className="filters toolbar field-toolbar">
        <KindField kind="writes" onKind={onKind} />
        <PeriodPicker value={period} maxDays={FEED_MAX_DAYS} onChange={(p) => { onPeriod(p); change({}); }} />
        {/* Р-136: предложение выбирается поиском; шаг 96 (Б11) — поиск по мере ввода фильтрует и саму таблицу */}
        <Field label={f.filters.offer}><OfferPicker worldId={worldId} value={query.writeScopeId ?? ''} allowEmpty emptyLabel={f.filters.all} search={search}
          onSearch={(text) => { onSearch(text); change({}); }} onChange={(writeScopeId) => change({ writeScopeId: writeScopeId || undefined })} onCounter={setPickerCount} /></Field>
        <Field label={f.filters.status}><select value={query.status ?? ''} onChange={(e) => change({ status: (e.target.value || undefined) as FeedQuery['status'] })}>
          <option value="">{f.filters.all}</option>
          {FEED_STATUS_GROUPS.map((g) => <option key={g} value={g}>{f.statusGroups[g]}</option>)}
        </select></Field>
        {pickerCount ? <span className="filters-count">{pickerCount}</span> : null}
        {/* Шаг 104 [Р-229]: что видишь — то и выгружаешь: те же период, предложение, статус и поиск */}
        <ExportControl worldId={worldId} screen="price-changes" query={exportQuery(period, { writeScopeId: query.writeScopeId, status: query.status, q: search })} />
      </div>
      <Load shape="table" resource={resource} retry={retry}>{(view, { loaded }) => <FeedScreenView view={view} onQuery={setQuery} query={full} loaded={loaded} />}</Load>
    </>
  );
}

// Шаг 171 (#34): `cause` — причина решения, группа карточки «What changed» Daily Overview
type DecisionQuery = ListQuery & { writeScopeId?: string; outcome?: 'CHANGED' | 'NO_CHANGE' | 'REJECTED'; cause?: DecisionCause };

/** Все решения журнала — страницами базы [Р-154]; строка ведёт на квитанцию решения «Why this price» */
function DecisionJournal({ worldId, onKind, period, onPeriod, search, onSearch, initialCause }: JournalProps & { initialCause?: DecisionCause }) {
  const m = useMessages();
  const f = m.ui.feed;
  const [query, setQuery] = useRemembered<DecisionQuery>(rememberKey(worldId, 'feed.decisions'), { offset: 0, limit: LIST_PAGE_DEFAULT }, initialCause ? { offset: 0, limit: LIST_PAGE_DEFAULT, cause: initialCause } : undefined);
  const [pickerCount, setPickerCount] = useState<string | null>(null);
  const params = new URLSearchParams({ offset: String(query.offset), limit: String(query.limit) });
  if (query.writeScopeId) params.set('writeScopeId', query.writeScopeId);
  if (query.outcome) params.set('outcome', query.outcome);
  if (query.cause) params.set('cause', query.cause);
  if (search) params.set('q', search);
  const [resource, retry] = useResource<DecisionListView>(`${worldPath(worldId, 'decisions')}?${params.toString()}&${periodSearch(period)}`, m.locale);
  const reset = (patch: Partial<DecisionQuery>) => setQuery({ ...query, ...patch, offset: 0 });
  return (
    <>
      {/* Шаг 196.3 (D-01): у решений — та же память вида экрана Price changes */}
      <MaximizedScreen screen="feed" />
      <div className="filters toolbar field-toolbar">
        <KindField kind="decisions" onKind={onKind} />
        <PeriodPicker value={period} onChange={(p) => { onPeriod(p); reset({}); }} />
        <Field label={f.filters.offer}><OfferPicker worldId={worldId} value={query.writeScopeId ?? ''} allowEmpty emptyLabel={f.filters.all} search={search}
          onSearch={(text) => { onSearch(text); reset({}); }}
          onChange={(writeScopeId) => setQuery({ offset: 0, limit: query.limit, ...(query.outcome ? { outcome: query.outcome } : {}), ...(writeScopeId ? { writeScopeId } : {}) })} onCounter={setPickerCount} /></Field>
        <Field label={f.outcome.label}><select value={query.outcome ?? ''} onChange={(e) => {
          const outcome = (e.target.value || undefined) as DecisionQuery['outcome'];
          setQuery({ offset: 0, limit: query.limit, ...(query.writeScopeId ? { writeScopeId: query.writeScopeId } : {}), ...(outcome ? { outcome } : {}) });
        }}>
          <option value="">{f.outcome.all}</option>
          {(['CHANGED', 'NO_CHANGE', 'REJECTED'] as const).map((o) => <option key={o} value={o}>{f.outcome[o]}</option>)}
        </select></Field>
        {/* Шаг 171 (#34): причина решения — та же группировка, что карточка «What changed» Daily Overview */}
        <Field label={f.cause.label}><select value={query.cause ?? ''} onChange={(e) => {
          const cause = (e.target.value || undefined) as DecisionCause | undefined;
          const { cause: _was, ...rest } = query;
          setQuery({ ...rest, offset: 0, ...(cause ? { cause } : {}) });
        }}>
          <option value="">{f.cause.all}</option>
          {DECISION_CAUSES.map((c) => <option key={c} value={c}>{m.ui.overview.causes[c]}</option>)}
        </select></Field>
        {pickerCount ? <span className="filters-count">{pickerCount}</span> : null}
        <ExportControl worldId={worldId} screen="decisions" query={exportQuery(period, { writeScopeId: query.writeScopeId, outcome: query.outcome, q: search })} />
      </div>
      <Help className="section-sub" text={f.kind.decisionsCaption} />
      <Load shape="table" resource={resource} retry={retry}>
        {(view) => (
          <>
            {view.clipped ? <p className="notice">{m.ui.period.clipped(30)}</p> : null}
            {view.search && view.search.total > view.search.shown ? <p className="notice">{f.searchLimited(view.search.shown, view.search.total)}</p> : null}
            <DecisionsView worldId={worldId} items={view.items} frame="feed" />
            {view.items.length === 0 ? <UnchangedHint worldId={worldId} writeScopeId={query.writeScopeId} period={period} /> : null}
            <Pager page={view.page} query={query} onQuery={(q) => setQuery({ ...query, ...q })} />
          </>
        )}
      </Load>
    </>
  );
}
