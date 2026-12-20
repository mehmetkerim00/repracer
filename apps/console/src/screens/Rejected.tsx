import { useState } from 'react';
import { periodPhrase, periodSearch, PRICE_STATUS_TONE, type Messages, type Period, type RejectedItem, type RejectedView } from '@repracer/console-model';
import { useResource, worldPath } from '../api.ts';
import { Badge, collapseRepeats, commonZone, Gaps, href, Load, LocalPager, REPORT_PAGE_SIZE, useMessages, When, WhenHead, UnitName } from '../components.tsx';
import { rangeText } from '../date-range.tsx';

/** Шаг 96.2: короткая подпись периода — в чипе повторов «×11 · 7d» */
export function periodShort(period: Period, m: Messages): string {
  return 'preset' in period ? m.ui.period.short[period.preset] : 'since' in period ? m.ui.period.since(m.when(period.since)) : rangeText(period.from, period.to, m.locale);
}

/**
 * Шаг 96.2 (решение владельца по G2): колонка, у которой на странице одно значение у трёх и больше строк, — не колонка, а фраза подписи
 * таблицы (как «Held how» в пункте D); у двух строк и меньше колонка остаётся
 */
export function uniformOf<T>(rows: readonly T[], key: (row: T) => string): string | null {
  if (rows.length < 3) return null;
  const first = key(rows[0]!);
  return rows.every((r) => key(r) === first) ? first : null;
}

/**
 * Шаг 96.2 (B): причина в строке — короткая категория (заголовок причины) и чип «×N · период»; полное предложение — только на
 * квитанции решения (Decision path) и подсказкой ячейки. Прежде каждая строка повторяла длинное предложение почти без изменений.
 * Одна категория у всей страницы — в подписи (`ReasonPlan.caption`), в строке остаётся чип; один и тот же чип — тоже в подписи, и
 * колонки нет
 */
export interface ReasonPlan { column: boolean; category: boolean; caption: string | null }
export function reasonPlan(rows: ReadonlyArray<{ title: string; count: number; effect?: string | null }>, period: Period, m: Messages): ReasonPlan {
  const chip = (n: number) => (n > 1 ? m.ui.rejected.repeat(n, periodShort(period, m)) : '');
  const category = uniformOf(rows, (r) => r.title);
  const chips = uniformOf(rows, (r) => chip(r.count));
  if (category === null) return { column: true, category: true, caption: null };
  const each = chips !== null && chips !== '' ? ` — ${m.ui.rejected.eachRepeat(chips)}` : '';
  // Шаг R7: одна причина у страницы — и что с ценой говорит подпись, один раз
  const effect = rows[0]?.effect ? `. ${rows[0].effect}` : '';
  return { column: chips === null, category: false, caption: `${m.ui.rejected.uniformReason(category)}${chips !== null ? each : ''}${effect}` };
}
/** Шаг R7 (решение владельца): под категорией — что случилось с ценой и нужно ли действие; действие — ссылкой (`href`) */
export function ShortReason({ title, count, period, category = true, effect = null, actionHref = null }: { title: string; count: number; period: Period; category?: boolean; effect?: string | null; actionHref?: string | null }) {
  const m = useMessages();
  return (
    <>
      {category ? <span className="reason-category">{title}</span> : null}{count > 1 ? <span className="repeat-chip">{m.ui.rejected.repeat(count, periodShort(period, m))}</span> : null}
      {category && effect ? <span className="reason-effect">{actionHref ? <a href={actionHref}>{effect}</a> : effect}</span> : null}
    </>
  );
}

/**
 * Шаг 96.2 (A): одна история цены строки — «было → хотела стратегия → стало»: отвергнутая цель зачёркнута и приглушена, итог — полужирный.
 * Подпись «was → wanted → set» — один раз в шапке колонки
 */
function PriceHistory({ item }: { item: RejectedItem }) {
  const parts = [
    item.current ? <span key="was">{item.current}</span> : null,
    item.proposed ? <s key="wanted" title={item.change ?? undefined}>{item.proposed}</s> : null,
    item.set ? <strong key="set">{item.set}</strong> : null,
  ].filter((x) => x !== null);
  if (parts.length === 0) return <>–</>;
  return <>{parts.flatMap((x, i) => (i === 0 ? [x] : [' → ', x]))}</>;
}

/** Шаг 96.2 (E): счётчики периода — по чипу на категорию, нулевые видны приглушённо. Шаг R7 (решение владельца): ненулевые — нейтральные, а не зелёные: «Rejected snapshots 253» — не успех */
const STAT_KEYS = ['adjusted', 'rejected', 'dangerous', 'unresolvable', 'floorAboveCeiling', 'limiterHolds', 'stops', 'inputRejects', 'halts'] as const;

/**
 * Экран C: опасные изменения (отклонение от границы больше 10 %) отдельно от скорректированных [Р-73].
 * Шаг 95 [Р-217]: страницы «Stopped changes» нет — список делится вкладками Protections: `only="STOP"` — то, что остановил человек,
 * `only="RULES"` — всё остальное (границы, проверка входов, перепроверка при отправке, остановка витрины). Окно — та же неделя целиком
 * (список не постраничный), поэтому деление на экране ничего не теряет.
 * Шаг 96.2: одна пилюля состояния на строку, история цены одной колонкой, «Beyond bound» — только если в
 * периоде есть опасный случай, причина — категорией и чипом «×N»; группы причин — фильтры таблицы (новый период сбрасывает фильтр:
 * компонент пересоздаётся по ключу периода).
 * Шаг 137 (BUG-03): пилюля — словарём статусов цены (Adjusted to limit / Rejected / Blocked), тем же, что журнал решений и квитанция;
 * отказ Gate больше 10 % за границей — «Rejected · dangerous» [Р-73]
 */
export function RejectedScreenView({ view, only = null, period = { preset: '7d' }, reason, onReason }: {
  view: RejectedView; only?: 'STOP' | 'RULES' | null; period?: Period;
  /** Шаг 104 [Р-229]: фильтр причины — у страницы Protections, чтобы выгрузка видела тот же фильтр, что таблица */
  reason?: string | null; onReason?: (code: string | null) => void;
}) {
  const m = useMessages();
  const r = m.ui.rejected;
  const p = m.ui.protections;
  const c = r.columns;
  const phrase = periodPhrase(period, m);
  const items = only === 'STOP' ? view.items.filter((i) => i.kind === 'STOP') : only === 'RULES' ? view.items.filter((i) => i.kind !== 'STOP') : view.items;
  const [own, setOwn] = useState<string | null>(null);
  const filter = reason !== undefined ? reason : own;
  const [offset, setOffset] = useState(0);
  const choose = (code: string | null) => { (onReason ?? setOwn)(code); setOffset(0); };
  const filtered = filter ? items.filter((i) => i.reason.code === filter) : items;
  // Шаг 96 (Б12): повторы — строкой «×N» (то же предложение, тот же вид, та же причина), страницы по 50
  const groups = collapseRepeats(filtered, (i) => `${i.unit?.writeScopeId ?? i.productRef ?? ''}|${i.kind}|${i.reason.code}|${i.status}|${i.dangerous ? 'd' : ''}`);
  const shown = groups.slice(offset, offset + REPORT_PAGE_SIZE);
  const zone = commonZone(shown.map((g) => g.item.at));
  // A: колонка «Beyond bound» — только когда в периоде есть хотя бы один опасный случай
  const beyond = items.some((i) => i.dangerous);
  const state = (i: RejectedItem): [string, string] => i.dangerous ? ['stop', `${m.ui.statuses.REJECTED} · ${r.dangerousMark}`]
    : [PRICE_STATUS_TONE[i.status], m.ui.statuses[i.status]];
  // решение по G2: одно состояние у всей страницы — пилюлей в подписи; одна причина — фразой в подписи
  const oneState = uniformOf(shown, (g) => state(g.item)[1]);
  const stateOf = oneState === null ? null : state(shown[0]!.item);
  const reasons = reasonPlan(shown.map((g) => ({ title: g.item.reason.title, count: g.count, effect: g.item.effect?.text ?? null })), period, m);
  return (
    <section>
      {only === null ? <><h2>{r.pageTitle}</h2><p className="subtitle">{m.ui.app.subtitles.rejected}</p></> : only === 'RULES' ? <h3>{p.otherTitle(phrase)}</h3> : null}
      {/* Шаг 79: итог, сводка и группы — карточкой-сводкой, а не текстом на фоне страницы */}
      {only === 'STOP' ? (
        <section className="card summary-card">
          <p className="headline">{p.peopleHeadline(items.length, phrase)}</p>
          <p className="small"><a href={href(view.worldId, 'stop')}>{p.whoStopped}</a></p>
        </section>
      ) : (
        <section className="card summary-card">
          <p className="headline">{view.headline}</p>
          {/* Шаг 145 (аудит UX, 1.2): эти числа — решения, подписью у чисел (у удержаний пола выше — события) */}
          <p className="muted small stats-label">{r.statsLabel}</p>
          <ul className="stat-chips" aria-label={r.statsLabel}>
            {STAT_KEYS.map((k) => (
              <li key={k} className={`stat-chip${view.summary[k] > 0 ? ' on' : ''}`}><span>{r.stats[k]}</span> <strong>{view.summary[k]}</strong></li>
            ))}
          </ul>
          {view.groups.length > 0 ? (
            <div className="reason-filters" role="group" aria-label={r.filters.label}>
              {view.groups.map((g) => (
                <button key={g.code} type="button" className={`reason-filter${filter === g.code ? ' on' : ''}`} aria-pressed={filter === g.code}
                  onClick={() => choose(filter === g.code ? null : g.code)}><span className="count">{g.count}</span> {g.title}</button>
              ))}
              {filter ? <button type="button" className="clear-filter" aria-label={r.filters.clear} title={r.filters.clear} onClick={() => choose(null)}>×</button> : null}
            </div>
          ) : null}
        </section>
      )}
      {items.length === 0 ? <p className="muted empty">{only === 'STOP' ? p.peopleNone : only === 'RULES' ? p.rulesNone(phrase) : r.none}</p> : (
        <>
        {stateOf || reasons.caption ? (
          <p className="section-sub uniform-caption also-caption">
            {stateOf ? <span className="uniform-state">{r.uniformState} <Badge tone={stateOf[0]}>{stateOf[1]}</Badge></span> : null}
            {reasons.caption ? <span className="uniform-reason">{reasons.caption}</span> : null}
          </p>
        ) : null}
        <div className="table-wrap">
          <table className="dense sticky-end cardify also-stopped">
            <thead>
              <tr>
                <th><WhenHead label={c.when} zone={zone} /></th><th>{c.where}</th>{stateOf ? null : <th>{r.stateColumn}</th>}
                <th className="num">{r.historyColumn}<span className="legend">{r.historyLegend}</span></th>
                {beyond ? <th className="num">{c.deviation}</th> : null}
                {reasons.column ? <th>{c.reason}</th> : null}<th />
              </tr>
            </thead>
            <tbody>
              {shown.map(({ item, count }, i) => {
                const [tone, text] = state(item);
                return (
                  <tr key={i} className={item.dangerous ? 'dangerous' : ''}>
                    <td className="nowrap" data-label={`${c.when}${zone ? ` · ${zone}` : ''}`}><When value={item.at} zone={!zone} /></td>
                    <td className="offer card-title">{item.unit ? <UnitName unit={item.unit} /> : item.productRef ?? m.ui.common.noValue}</td>
                    {stateOf ? null : <td className="state card-status"><Badge tone={tone}>{text}</Badge></td>}
                    <td className="num money cur history" data-label={`${r.historyColumn} · ${r.historyLegend}`}><PriceHistory item={item} /></td>
                    {beyond ? <td className="num" data-label={c.deviation}>{item.deviation ?? '–'}</td> : null}
                    {reasons.column ? <td className="reason-cell" data-label={c.reason} title={item.reason.text}><ShortReason title={item.reason.title} count={count} period={period} category={reasons.category} effect={item.effect?.text ?? null}
                      actionHref={item.effect?.action === 'COST' && item.unit ? href(view.worldId, 'bounds', item.unit.writeScopeId) : null} /></td> : null}
                    <td className="nowrap card-action">{item.decisionId ? <a className="row-link" href={href(view.worldId, 'decisions', item.decisionId)}>{r.path}</a> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
      <LocalPager total={groups.length} offset={offset} onOffset={setOffset} />
      <Gaps gaps={view.gaps} />
    </section>
  );
}

export function RejectedScreen({ worldId, only, period, reason, onReason }: { worldId: string; only: 'STOP' | 'RULES'; period: Period; reason?: string | null; onReason?: (code: string | null) => void }) {
  const m = useMessages();
  const [resource, retry] = useResource<RejectedView, Period>(`${worldPath(worldId, 'rejected')}?${periodSearch(period)}`, m.locale, { with: period });
  // Шаг R7: подписи и страницы списка — по периоду показанных данных; новый период начинает список с первой страницы, когда данные пришли
  return <Load shape="table" resource={resource} retry={retry}>{(view, { loaded }) => <RejectedScreenView key={periodSearch(loaded)} view={view} only={only} period={loaded} {...(onReason ? { reason: reason ?? null, onReason } : {})} />}</Load>;
}
