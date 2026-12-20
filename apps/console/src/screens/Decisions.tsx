import { useState } from 'react';
import type { DecisionListItem, DecisionTrace, StepStatus, Tone } from '@repracer/console-model';
import { useResource, worldPath } from '../api.ts';
import { Badge, commonZone, Gaps, href, Load, NotFound, ReasonLine, receiptBack, useMessages, When, WhenHead, UnitName } from '../components.tsx';
import { Icon, Octicon } from '../icons.tsx';
import { CompetitorTable } from './Competition.tsx';
import { ColHead, EmptyInFrame, TableFrame, type TableScreen } from '../table-frame.tsx';

// Шаг R5.1 (спека 1.2): удержанное тенью — нейтральная пилюля тени с глазом, как «Shadow mode · nothing is sent»
const STATUS_TONE: Readonly<Record<StepStatus, string>> = { OK: 'ok', STOP: 'stop', WARN: 'warn', SKIPPED: 'off', UNKNOWN: 'unknown', SHADOW: 'shadow' };
/** Шаг 81: знак исхода в карточке итога — по тону решения */
// Снимки после R1a: знак — у каждого тона (`Record<Tone, …>` — новый тон без знака не соберётся); тень — глаз Octicons, как пилюля тени
const VERDICT_ICON: Readonly<Record<Tone, string>> = { ok: 'check', warn: 'shieldCheck', stop: 'x', off: 'equal', unknown: 'help', progress: 'activity', shadow: 'eye' };

export function DecisionsView({ worldId, items, frame }: { worldId: string; items: readonly DecisionListItem[]; frame?: TableScreen }) {
  const m = useMessages();
  const t = m.ui.trace;
  const zone = commonZone(items.map((d) => d.decidedAt));
  return (
    <section>
      {/* Шаг 95 [Р-217]: список решений — вид журнала Price changes (Kind: All decisions); заголовок страницы — у журнала */}
      {/* Шаг 196.3 (D-01): пустая выборка в развёрнутом виде — в рамке экрана, «Restore the table» на месте */}
      {items.length === 0 ? <EmptyInFrame screen={frame}><p className="muted empty">{t.noDecisions}</p></EmptyInFrame> : (
        // Шаг 182 (#38): на Price changes таблица решений разворачивается так же, как записи (одна память экрана)
        <TableFrame table="decisions" {...(frame ? { screen: frame } : {})}>
          <table className="cardify clickable-rows">
            {/* Шаг 183 (#38): ручка ширины — у подписанных колонок */}
            <thead><tr><ColHead col="when" label={t.columns.when}><WhenHead label={t.columns.when} zone={zone} /></ColHead><ColHead col="unit" label={t.columns.unit} /><ColHead col="outcome" label={t.columns.outcome} /><ColHead col="price" label={t.columns.price} className="num" /><ColHead col="reason" label={t.columns.reason} /><th /></tr></thead>
            <tbody>
              {items.map((d) => (
                // Шаг 96 (Б17): строка журнала ведёт на квитанцию решения целиком
                <tr key={d.decisionId} className="row-clickable" onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button')) window.location.hash = href(worldId, 'decisions', d.decisionId); }}>
                  <td data-label={`${t.columns.when}${zone ? ` · ${zone}` : ''}`}><When value={d.decidedAt} zone={!zone} /></td>
                  <td className="card-title">{d.unit ? <UnitName unit={d.unit} /> : m.ui.common.noValue}</td>
                  <td className="card-status"><Badge tone={d.tone}>{d.outcome}</Badge>{d.dangerous ? <> <Badge tone="stop">{t.dangerousBadge}</Badge></> : null}</td>
                  {/* Шаг 189 (#27, пункт 3): цена — числом под числовой подписью (подпись стояла справа, суммы — слева) */}
                  <td className="num money cur" data-label={t.columns.price}>{d.price}</td>
                  {/* Шаг 100 (E): решение, вызванное движением конкурента, называет его тем же чипом, что строка записи; полная фраза — подсказкой */}
                  <td data-label={t.columns.reason}>{d.reason}{d.checks ? <div className="muted small">{d.checks}</div> : null}{d.trigger ? <div><span className="trigger-chip" title={d.trigger.full}>{d.trigger.chip}</span></div> : null}</td>
                  <td className="num card-action"><a className="row-link" href={href(worldId, 'decisions', d.decisionId)}>{t.why}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
    </section>
  );
}

/**
 * Шаг 169 (#36): `embedded` — квитанция внутри ответа «Why didn't my price change?»: без «назад», заголовка страницы и строки предложения
 * (их показывает ответ); итог и станции — те же
 */
export function TraceView({ trace, embedded = false }: { trace: DecisionTrace; embedded?: boolean }) {
  const m = useMessages();
  const t = m.ui.trace;
  const s = trace.summary;
  // Шаг R4 (трек R): раскрытие станции — по модели (снимок, решающая станция, отправка); дальше — выбор зрителя на этой квитанции
  const [open, setOpen] = useState<Readonly<Record<string, boolean>>>(() => Object.fromEntries(trace.steps.map((x) => [x.key, x.open])));
  // Шаг 139 (BUG-02): «назад» — на экран, с которого квитанцию открыли, и его именем; без него — в журнал решений
  const origin = receiptBack(trace.worldId);
  const originName = origin ? (m.ui.app.screens as Readonly<Record<string, string | undefined>>)[origin.screen] : undefined;
  const write = trace.steps.find((x) => x.key === 'WRITE');
  return (
    <article className="trace">
      {embedded ? null : <>
      <p className="back">{origin && originName ? <a href={origin.hash}>{t.backTo(originName)}</a> : <a href={href(trace.worldId, 'feed', 'decisions')}>{t.back}</a>}</p>
      {/* Шаг R4 (трек R, эталон WhyThisPrice): заголовок — товар; «Why this price · витрина · время» и ссылка на страницу пола — строкой под ним */}
      <h2>{trace.title}</h2>
      <p className="subtitle">{trace.subline}
        {/* Шаг 76 (предполётный прогон демо): от решения — к границам и разбивке пола этого же предложения */}
        {trace.unit ? <> · <a href={href(trace.worldId, 'bounds', trace.unit.writeScopeId)}>{m.ui.products.bounds}</a></> : null}</p>
      </>}
      {/*
        Шаг 147 (#24) и R4: итог — краткий вид. Карточка своего тона: знак исхода, цена «было → стало» крупно с пометкой (у удержанной тенью —
        «Not sent · shadow mode»), пилюля статуса словарём Р-252 и судьба цены одной строкой («Your store price stays $18.50.»). Распродажа
        (шаг 102) — своей строкой. Класс `receipt-summary` — краткий вид квитанции: его фразы — сводки станций по построению (правило шага 153)
      */}
      <section className={`verdict verdict-${trace.tone}`}>
        <span className="verdict-icon">{trace.tone === 'shadow' ? <Octicon name="eye" size={22} /> : <Icon name={VERDICT_ICON[trace.tone] ?? 'help'} size={22} />}</span>
        <div className="verdict-body receipt-summary">
          {trace.headlinePrice ? <div className="verdict-price">{trace.headlinePrice}{trace.headlineNote ? <span className="verdict-note"> · {trace.headlineNote}</span> : null}</div> : null}
          {/* Шаг R6b (разбор R5): пометка рядом с ценой («Not sent · shadow mode») уже называет статус — вторая пилюля под ней не рисуется */}
          {!trace.headlineNote || trace.dangerous || trace.clearance ? (
            <p className="headline">{trace.headlineNote ? null : <Badge tone={trace.status.tone}>{trace.status.label}</Badge>}{trace.dangerous ? <> <Badge tone="stop">{t.dangerousBadge}</Badge></> : null}{trace.clearance ? <> <Badge tone="warn">{trace.clearance.pill}</Badge></> : null}</p>
          ) : null}
          {write ? <p className="verdict-fate">{s.sending}</p> : null}
          {trace.clearance ? <p className="clearance-line">{trace.clearance.line}</p> : null}
        </div>
      </section>
      {/* Шаг R4: «What decided it» — одна фраза; зелёная у решённой цены, красная у отказа и блока (спека 1.2: красный — только блок) */}
      <section className={`decided-block decided-${s.decided.tone} receipt-summary`}>
        <h3>{t.decidedTitle}</h3>
        <p>{s.decided.text}</p>
      </section>
      {/*
        Шаг R4: станции — раскрываемыми блоками. Раскрыты снимок конкурентов, решающая станция (пометка «deciding step») и отправка; остальные
        свёрнуты в строку — счёт проверок («12 of 12 passed») или сводка станции. Содержимое свёрнутых — в разметке (ничего не удаляется)
      */}
      <section className="card trace-card evidence">
        <h3 className="evidence-title">{t.stepsTitle(trace.steps.length)}</h3>
        <ol className="steps">
          {trace.steps.map((step) => (
            <li key={step.key} className={`step status-${step.status}${step.deciding ? ' decided' : ''}`} data-step={step.key}>
              <details className="step-block" open={open[step.key] ?? false} onToggle={(e) => { const now = e.currentTarget.open; setOpen((o) => (o[step.key] === now ? o : { ...o, [step.key]: now })); }}>
                <summary className="step-head">
                  <span className="step-title">{step.title}</span>
                  {step.deciding ? <span className="deciding-tag">{t.decidingStep}</span> : null}
                  <span className="step-line">{step.tally ?? step.summary}</span>
                  <Badge tone={STATUS_TONE[step.status]}>{t.status[step.status]}</Badge>
                  <span className="step-chevron" aria-hidden="true"><Octicon name="chevron-right" size={16} /></span>
                </summary>
                {step.tally ? <p>{step.summary}</p> : null}
                {step.items.length > 0 ? (
                  <ul className="items">
                    {step.items.map((item, i) => (
                      <li key={i}>
                        <span className={`mark outcome-${item.outcome ?? 'INFO'}`}>{t.marks[item.outcome ?? 'INFO']}</span>{' '}
                        <span className="label">{item.label}</span>
                        {item.value ? <span>{m.colon}{item.value}</span> : null}
                        {item.detail ? <span className="muted small item-detail"> · {item.detail}</span> : null}
                        {item.reason ? <ReasonLine reason={item.reason} /> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {/* Шаг 97 [C]: шаг снимка раскрывается таблицей конкурентов того момента; сроки хранения — строкой внизу квитанции (R4) */}
                {step.competitors && step.competitors.rows.length > 0 ? (
                  <details className="competitors-at" open>
                    <summary>{t.competitors.title} ({step.competitors.rows.length})</summary>
                    {/* Шаг 101 [Р-226]: с кем стратегия соревновалась — по всему снимку; исключённые строки остаются в таблице приглушёнными */}
                    {step.competitors.filter ? (
                      <p className="competitors-filter">{step.competitors.filter.head}{step.competitors.filter.unknown ? <span className="muted"> · {step.competitors.filter.unknown}</span> : null}</p>
                    ) : null}
                    <CompetitorTable rows={step.competitors.rows} columns={step.competitors.columns} foot={step.competitors.note ? [step.competitors.note] : []} />
                  </details>
                ) : null}
              </details>
            </li>
          ))}
        </ol>
      </section>
      <Gaps gaps={trace.gaps} />
      {/* Шаг R4: три оговорки о сроках хранения — одной приглушённой строкой */}
      {trace.retention ? <p className="retention">{trace.retention}</p> : null}
    </article>
  );
}

export function TraceScreen({ worldId, decisionId }: { worldId: string; decisionId: string }) {
  const m = useMessages();
  const [resource, retry] = useResource<DecisionTrace>(worldPath(worldId, 'decisions', decisionId), m.locale);
  const d = m.ui.trace;
  const missing = <NotFound title={d.missingTitle} text={d.missingText} back={d.back} href={href(worldId, 'feed', 'decisions')} />;
  return <Load shape="trace" resource={resource} retry={retry} notFound={missing}>{(trace) => <TraceView key={trace.decisionId} trace={trace} />}</Load>;
}
