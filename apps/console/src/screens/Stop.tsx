import { useState } from 'react';
import { AUDIT_KEEP_DAYS, LIST_PAGE_DEFAULT, periodSearch, type DistrustCard, type HaltCard, type ListQuery, type Period, type StopCard, type StopPlan, type StopTarget, type StopView, type TargetCard } from '@repracer/console-model';
import { NOTE_MIN } from '../api-types.ts';
import { requestJson, useResource, worldPath } from '../api.ts';
import { Badge, CardHeader, commonZone, ErrorBox, errorText, Gaps, Help, href, Load, NoteConfirm, Pager, UnitName, useMessages, useOpenBlocks, When, WhenHead } from '../components.tsx';
import { PeriodPicker } from '../date-range.tsx';
import { ExportControl, exportQuery } from '../export.tsx';

/**
 * Экран E — три вида остановки, каждый своим разделом: остановка человеком (все цены) [Р-69], системная остановка витрины по
 * испорченным входным данным (только цены из данных конкурентов) [Р-51, Р-119] и недоверие каналу (все цены и порог цены канала,
 * снятие только человеком со вторым фактором) [Р-118]. Первое нажатие — последствия, второе — действие с заметкой. Кнопки — по роли [OQ-125].
 */

function TargetCardView({ card, onStop, onResume }: { card: TargetCard; onStop?: (target: StopTarget) => void; onResume?: (stop: StopCard) => void }) {
  const m = useMessages();
  const s = m.ui.stop;
  // Шаг 191 (E2): у остановленной цели Resume — в шапке её карточки; у цели, остановленной только более широкой остановкой, кнопки нет
  const own = card.ownStop;
  const action = own ? (own.canResume && onResume ? <button type="button" onClick={() => onResume(own)}>{s.resume}</button> : null)
    : card.canStop && onStop ? <button type="button" className="danger" onClick={() => onStop(card.target)}>{card.target.kind === 'TENANT' ? s.stopTenant : s.stopTarget}</button> : null;
  return (
    <div className={`card target-card${card.target.kind === 'TENANT' ? ' whole' : ''} ${card.coveredBy ? 'stopped' : ''}`}>
      {/* Шаг 161 (#29): шапка — область, состояние, действие; последствие — строкой под ней */}
      <CardHeader title={card.label} state={card.coveredBy ? <Badge tone="stop">{s.stopped}</Badge> : <Badge tone="ok">{s.running}</Badge>} action={action} />
      {/* Шаг 153 (#29): последствие — своё у каждой карточки (число её предложений), как ячейка таблицы, а не вспомогательная фраза */}
      <p className="small consequence card-consequence">{card.impact.text}</p>
      {own ? <p className="small">{s.stoppedAt(own.since)} · {s.by(own.by)}</p>
        : card.coveredBy ? <p className="small">{s.coveredBy(card.coveredBy.scopeLabel, card.coveredBy.since)}</p> : null}
      {card.stillStoppedBy ? <p className="small notice warn still-stopped" role="note">{card.stillStoppedBy}</p> : null}
    </div>
  );
}

/**
 * Трек R, R5: первым на экране — блок остановки всего пространства: состояние, кнопка и строка о безопасности рядом с ней, последствие.
 * Классы `target-card whole` — тот же адрес, что у прежней карточки пространства (Resume и остановка ищутся по нему)
 */
function StopFirst({ view, onStop, onResume }: { view: StopView; onStop?: (target: StopTarget) => void; onResume?: (stop: StopCard) => void }) {
  const m = useMessages();
  const s = m.ui.stop;
  const card = view.tenant;
  const own = card.ownStop;
  const action = own ? (own.canResume && onResume ? <button type="button" onClick={() => onResume(own)}>{s.resume}</button> : null)
    : card.canStop && onStop ? <button type="button" className="danger" onClick={() => onStop(card.target)}>{s.stopTenant}</button> : null;
  return (
    <section className={`card target-card whole stop-first${card.coveredBy ? ' stopped' : ''}`} aria-label={card.label}>
      {/* Шаг 157 (#28): одна строка состояния — работает (в тени — с оговоркой) или что остановлено, кем, когда и с какой запиской */}
      <p className="stop-headline"><span className={`status-dot dot-${view.headline.tone}`} aria-hidden="true" /> <strong>{view.headline.text}</strong></p>
      {/* Шаг 96 (аудит А10): что пауза безопасна — рядом с кнопкой, которую она объясняет */}
      <div className="stop-first-action">
        {action}
        <p className="pause-safe">{s.pauseSafe}</p>
      </div>
      {!view.permissions.canStop ? <p className="notice">{s.noRight}</p> : null}
      <p className="small consequence card-consequence">{card.impact.text}</p>
      {own ? <p className="small">{s.stoppedAt(own.since)} · {s.by(own.by)}</p> : null}
      {view.sameCover ? <p className="small same-cover">{view.sameCover}</p> : null}
    </section>
  );
}

function StopCardView({ stop, onResume }: { stop: StopCard; onResume?: (stop: StopCard) => void }) {
  const m = useMessages();
  const s = m.ui.stop;
  return (
    <div className={`card ${stop.released ? '' : 'stopped'}`}>
      <CardHeader title={stop.scopeLabel} state={<Badge tone={stop.released ? 'off' : 'stop'}>{stop.released ? s.stopHistory : s.stopped}</Badge>}
        action={stop.canResume && onResume ? <button type="button" onClick={() => onResume(stop)}>{s.resume}</button> : null} />
      {/* Шаг 76 (предполётный прогон демо): у снятой остановки рядом с «Resumed» стояло время НАЧАЛА остановки без подписи; шаг 161 — когда и кто одной строкой */}
      <p className="small card-consequence">{stop.released ? s.stoppedAt(stop.since) : stop.since} · {s.by(stop.by)}</p>
      <p className="small">{s.noteLabel(stop.note)}</p>
      {stop.released ? <p className="small muted">{stop.released}</p> : null}
    </div>
  );
}

function HaltCardView({ halt, onRelease }: { halt: HaltCard; onRelease?: (halt: HaltCard) => void }) {
  const m = useMessages();
  return (
    <div className={`card ${halt.released ? '' : 'stopped'}`}>
      <CardHeader title={halt.scopeLabel} state={<Badge tone={halt.released ? 'off' : 'warn'}>{halt.reason}</Badge>}
        action={halt.canRelease && onRelease ? <button type="button" onClick={() => onRelease(halt)}>{m.ui.stop.release}</button> : null} />
      <p className="small card-consequence">{halt.since} · {halt.released ?? halt.review}</p>
    </div>
  );
}

function DistrustCardView({ distrust, onRelease }: { distrust: DistrustCard; onRelease?: (distrust: DistrustCard) => void }) {
  const m = useMessages();
  return (
    <div className={`card ${distrust.released ? '' : 'stopped'}`}>
      <CardHeader title={distrust.scopeLabel} state={<Badge tone={distrust.released ? 'off' : 'stop'}>{distrust.reason}</Badge>}
        action={distrust.canRelease && onRelease ? <button type="button" onClick={() => onRelease(distrust)}>{m.ui.stop.releaseDistrust}</button> : null} />
      <p className="small card-consequence">{distrust.holds}</p>
      <p className="small">{distrust.since}</p>
      {distrust.released ? <p className="small muted">{distrust.released}</p> : null}
    </div>
  );
}

export function StopScreenView({ view, onStop, onResume, onRelease, onReleaseDistrust, audit }: {
  view: StopView;
  /** Шаг 104 [Р-229]: журнал аудита — за период и страницами, выгрузка по периоду; без них (тесты экранов) — как было */
  audit?: { worldId: string; period: Period; onPeriod: (p: Period) => void; query: ListQuery; onQuery: (q: ListQuery) => void };
  onStop?: (target: StopTarget) => void;
  onResume?: (stop: StopCard) => void;
  onRelease?: (halt: HaltCard) => void;
  onReleaseDistrust?: (distrust: DistrustCard) => void;
}) {
  const m = useMessages();
  const s = m.ui.stop;
  const k = s.kindsColumns;
  const auditZone = commonZone(view.audit.map((a) => a.at));
  const blocks = useOpenBlocks('stop');
  return (
    <section>
      <h2>{s.pageTitle}</h2>
      <p className="subtitle">{m.ui.app.subtitles.stop}</p>
      {/* Трек R, R5: первым — состояние, кнопка остановки и строка о безопасности рядом */}
      <StopFirst view={view} {...(onStop ? { onStop } : {})} {...(onResume ? { onResume } : {})} />

      <section className="stop-human">
        <h3>{s.humanTitle}</h3>
        <Help className="section-sub" text={s.humanIntro} />
        {(() => {
          const narrower = (
            <>
              <h4>{s.accountsTitle}</h4>
              {/* Шаг 176: ключ — цель остановки, а не подпись: два аккаунта Amazon одного пространства подписаны одинаково, и React терял карточку */}
              <div className="cards">{view.accounts.map((c) => <TargetCardView key={JSON.stringify(c.target)} card={c} {...(onStop ? { onStop } : {})} {...(onResume ? { onResume } : {})} />)}</div>
              <h4>{s.storefrontsTitle}</h4>
              <div className="cards">{view.storefronts.map((c) => <TargetCardView key={JSON.stringify(c.target)} card={c} {...(onStop ? { onStop } : {})} {...(onResume ? { onResume } : {})} />)}</div>
            </>
          );
          // Шаг 79: без аккаунтов канала разделы аккаунтов и витрин — одной строкой с путём, а не двумя пустыми заголовками
          if (view.accounts.length === 0) return <p className="muted empty">{s.noAccounts} <a href={href(view.worldId, 'channels', 'accounts')}>{m.ui.app.connectChannel}</a></p>;
          // Трек R, R5: то же покрытие — карточки аккаунта и витрины свёрнуты (строка «These cover the same …» — в блоке остановки); иначе — прежние разделы
          return view.sameCover ? (
            <details className="card more-block stop-narrower" open={blocks.isOpen('narrower')} onToggle={blocks.toggle('narrower')}>
              <summary>{s.narrowerTitle}</summary>
              {narrower}
            </details>
          ) : narrower;
        })()}
        {/* Шаг 79: что остановка не останавливает — карточкой-пояснением, а не списком на фоне страницы */}
        <div className="notice not-stopped"><strong>{s.notStoppedTitle}</strong><ul>{view.notStopped.map((n) => <li key={n}>{n}</li>)}</ul></div>
        <h4>{s.activeStops}</h4>
        {view.stops.active.length === 0 ? <p className="muted empty">{s.noneStops}</p>
          : <div className="cards">{view.stops.active.map((st) => <StopCardView key={st.stopId} stop={st} {...(onResume ? { onResume } : {})} />)}</div>}
        {view.stops.history.length > 0 ? (
          <>
            <h4>{s.stopHistory}</h4>
            <div className="cards">{view.stops.history.map((st) => <StopCardView key={st.stopId} stop={st} />)}</div>
          </>
        ) : null}
      </section>

      {/*
        * Шаг 157 (#28): системных остановок и недоверия нет и не было — одной строкой, пояснения по раскрытию; есть или были — прежние разделы
        */}
      {view.systemQuiet ? (
        <section className="stop-system-quiet">
          <p className="muted">{s.systemNone}</p>
          <details className="what-to-do">
            <summary>{s.systemHow}</summary>
            <h4>{s.systemTitle}</h4>
            <Help className="section-sub" text={s.systemIntro} />
            <h4>{s.distrustTitle}</h4>
            <Help className="section-sub" text={s.distrustIntro} />
          </details>
        </section>
      ) : <>
      <section className="stop-system">
        <h3>{s.systemTitle}</h3>
        <Help className="section-sub" text={s.systemIntro} />
        <h4>{s.activeHalts}</h4>
        {view.halts.active.length === 0 ? <p className="muted empty">{s.noneHalts}</p>
          : <div className="cards">{view.halts.active.map((h) => <HaltCardView key={h.haltId} halt={h} {...(onRelease ? { onRelease } : {})} />)}</div>}
        {view.halts.history.length > 0 ? (
          <>
            <h4>{s.haltHistory}</h4>
            <div className="cards">{view.halts.history.map((h) => <HaltCardView key={h.haltId} halt={h} />)}</div>
          </>
        ) : null}
      </section>
      <section className="stop-distrust">
        <h3>{s.distrustTitle}</h3>
        <Help className="section-sub" text={s.distrustIntro} />
        <h4>{s.activeDistrusts}</h4>
        {view.distrusts.active.length === 0 ? <p className="muted empty">{s.noneDistrusts}</p>
          : <div className="cards">{view.distrusts.active.map((d) => <DistrustCardView key={d.distrustId} distrust={d} {...(onReleaseDistrust ? { onRelease: onReleaseDistrust } : {})} />)}</div>}
        {view.distrusts.history.length > 0 ? (
          <>
            <h4>{s.distrustHistory}</h4>
            <div className="cards">{view.distrusts.history.map((d) => <DistrustCardView key={d.distrustId} distrust={d} />)}</div>
          </>
        ) : null}
      </section>
      </>}
      {/* Шаг 157 (#28): журнал аудита — раскрываемым разделом; период, выгрузка и страницы — прежние. Шаг 191 (B): журнал — выше справки о видах остановки */}
      <details className="card more-block stop-audit" open={blocks.isOpen('audit')} onToggle={blocks.toggle('audit')}>
        <summary>{s.auditTitle}</summary>
        {audit ? (
          <div className="toolbar field-toolbar">
            <PeriodPicker value={audit.period} maxDays={AUDIT_KEEP_DAYS} onChange={audit.onPeriod} />
            <ExportControl worldId={audit.worldId} screen="audit-log" query={exportQuery(audit.period, {})} empty={view.audit.length === 0} />
          </div>
        ) : null}
        {view.audit.length === 0 ? <p className="muted empty">{s.auditEmpty}</p> : (
          <div className="table-wrap">
            {/* Шаг 104: у журнала появился период — у таблицы шапка, и пояс стоит в ней один раз (отложенное шага 100, D) */}
            <table className="cardify">
              <thead><tr><th><WhenHead label={s.auditColumns.when} zone={auditZone} /></th><th>{s.auditColumns.action}</th><th>{s.auditColumns.who}</th>
                <th>{s.auditColumns.subject}</th><th>{s.auditColumns.note}</th></tr></thead>
              <tbody>
                {view.audit.map((a, i) => (
                  <tr key={i}>
                    <td className="nowrap" data-label={`${s.auditColumns.when}${auditZone ? ` · ${auditZone}` : ''}`}><When value={a.at} zone={!auditZone} /></td>
                    <td className="card-title">{a.action}</td>
                    <td data-label={s.auditColumns.who}>{a.actor}</td>
                    <td data-label={s.auditColumns.subject} title={a.scopeHint ?? undefined}>{a.scopeUnit ? <UnitName unit={a.scopeUnit} /> : a.scope}</td>
                    <td data-label={s.auditColumns.note}>{a.note ? s.noteLabel(a.note) : a.detail ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {audit && view.auditPage ? <Pager page={view.auditPage} query={audit.query} onQuery={audit.onQuery} /> : null}
      </details>
      {/* Шаг 157 (#28): таблица трёх видов остановки — пояснение, раскрываемой панелью; число действующих — в строке состояния */}
      <details className="card more-block stop-kinds" open={blocks.isOpen('kinds')} onToggle={blocks.toggle('kinds')}>
        <summary>{s.kindsTitle}</summary>
        <div className="table-wrap">
          <table className="cardify">
            <thead><tr><th>{k.kind}</th><th>{k.holds}</th><th>{k.setBy}</th><th>{k.release}</th><th>{k.active}</th></tr></thead>
            <tbody>
              {view.kinds.map((row) => (
                <tr key={row.kind}>
                  <td className="card-title"><strong>{row.title}</strong></td><td className="text-cell" data-label={k.holds}>{row.holds}</td><td className="text-cell" data-label={k.setBy}>{row.setBy}</td><td className="text-cell" data-label={k.release}>{row.release}</td>
                  <td className="num" data-label={k.active}>{row.active > 0 ? <Badge tone="stop">{row.active}</Badge> : row.active}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <Gaps gaps={view.gaps} />
    </section>
  );
}

type Pending =
  | { kind: 'stop'; target: StopTarget; plan: StopPlan | null }
  | { kind: 'resume'; stop: StopCard }
  | { kind: 'release'; halt: HaltCard }
  | { kind: 'distrust'; distrust: DistrustCard }
  | null;

export function StopScreen({ worldId }: { worldId: string }) {
  const m = useMessages();
  const d = m.ui.app.dialog;
  // Шаг 104 [Р-229]: журнал аудита — за период (по умолчанию 30 дней) и страницей
  const [auditPeriod, setAuditPeriod] = useState<Period>({ preset: '30d' });
  const [auditQuery, setAuditQuery] = useState<ListQuery>({ offset: 0, limit: LIST_PAGE_DEFAULT });
  const [resource, retry] = useResource<StopView>(`${worldPath(worldId, 'stop')}?${periodSearch(auditPeriod)}&offset=${auditQuery.offset}&limit=${auditQuery.limit}`, m.locale);
  const [pending, setPending] = useState<Pending>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const reset = () => { setPending(null); setNote(''); setError(null); setBusy(false); };

  // Нажатие 1: последствия считает сервер по тому же миру
  const askStop = async (target: StopTarget) => {
    reset();
    setMessage(null);
    setPending({ kind: 'stop', target, plan: null });
    try {
      const plan = await requestJson<StopPlan>(worldPath(worldId, 'stop', 'plan'), { method: 'POST', body: { target }, locale: m.locale });
      setPending({ kind: 'stop', target, plan });
    } catch (e) {
      setError(errorText(e, m));
    }
  };

  // Нажатие 2: выполнить
  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const body = { note, confirmed: true };
    try {
      const result = pending.kind === 'stop'
        ? await requestJson<{ message: string }>(worldPath(worldId, 'stop'), { method: 'POST', body: { ...body, target: pending.target }, locale: m.locale })
        : pending.kind === 'resume'
          ? await requestJson<{ message: string }>(worldPath(worldId, 'stops', pending.stop.stopId, 'resume'), { method: 'POST', body, locale: m.locale })
          : pending.kind === 'release'
            ? await requestJson<{ message: string }>(worldPath(worldId, 'halts', pending.halt.haltId, 'release'), { method: 'POST', body, locale: m.locale })
            : await requestJson<{ message: string }>(worldPath(worldId, 'distrusts', pending.distrust.distrustId, 'release'), { method: 'POST', body, locale: m.locale });
      reset();
      setMessage(result.message);
      retry();
    } catch (e) {
      setBusy(false);
      setError(errorText(e, m));
    }
  };

  const dialog = { note, noteMin: NOTE_MIN, busy, error, onNote: setNote, onConfirm: () => void confirm(), onCancel: reset };
  return (
    <>
      {message ? <p className="notice" role="status">{message}</p> : null}
      {pending?.kind === 'stop' && !pending.plan ? (
        error ? <ErrorBox message={error} onRetry={() => void askStop(pending.target)} /> : <p className="loading" role="status">{d.busy(8)}</p>
      ) : null}
      {pending?.kind === 'stop' && pending.plan ? (
        pending.plan.alreadyActive
          ? <ErrorBox message={m.ui.server.alreadyStopped} onRetry={reset} />
          : <NoteConfirm {...dialog} title={pending.plan.confirmTitle} text={pending.plan.confirmText} confirmLabel={d.confirmStop}
              list={{ title: m.ui.stop.notStoppedTitle, items: resource.state === 'ready' ? resource.data.notStopped : [] }} />
      ) : null}
      {pending?.kind === 'resume' ? <NoteConfirm {...dialog} title={d.resumeTitle(pending.stop.scopeLabel)} text={d.resumeText} confirmLabel={d.confirmResume} /> : null}
      {pending?.kind === 'release' ? <NoteConfirm {...dialog} title={d.releaseTitle(pending.halt.scopeLabel)} text={d.releaseText} confirmLabel={d.confirmRelease} /> : null}
      {pending?.kind === 'distrust' ? <NoteConfirm {...dialog} title={d.releaseDistrustTitle(pending.distrust.scopeLabel)} text={d.releaseDistrustText} confirmLabel={d.confirmReleaseDistrust} /> : null}
      <Load shape="cards" resource={resource} retry={retry}>
        {(view) => (
          <StopScreenView
            view={view}
            onStop={(t) => void askStop(t)}
            onResume={(stop) => { reset(); setMessage(null); setPending({ kind: 'resume', stop }); }}
            onRelease={(halt) => { reset(); setMessage(null); setPending({ kind: 'release', halt }); }}
            onReleaseDistrust={(distrust) => { reset(); setMessage(null); setPending({ kind: 'distrust', distrust }); }}
            audit={{ worldId, period: auditPeriod, onPeriod: (p) => { setAuditPeriod(p); setAuditQuery({ ...auditQuery, offset: 0 }); }, query: auditQuery, onQuery: setAuditQuery }}
          />
        )}
      </Load>
    </>
  );
}
