import type { OverviewItem, OverviewLine, OverviewPeriod, OverviewView as OverviewModel } from '@repracer/console-model';
import { useResource, worldPath } from '../api.ts';
import { href, Load, useMessages } from '../components.tsx';
import { rememberKey, useRemembered } from '../remember.ts';
import { DayChart } from './ShadowHero.tsx';
import { ScreenTitle } from '../refresh.tsx';

/**
 * Шаг 171 (#34, ярус 2; Р-254): Daily Overview — первый пункт меню; каждое число — ссылка в свою выборку с тем же числом.
 *
 * Шаг R2 (трек R, эталон Overview): под строкой состояния — заголовок с периодом Today / 24 hours / 7 days (выбор помнит вкладка) и строкой
 * «… · since your last visit: N new decisions»; четыре карточки-KPI — ссылка целиком; «Needs you» — только действия, у каждого своя кнопка;
 * «Worth knowing»; «What changed and why» — график проверок по дням, причины и строка риска. Деньги — цветом текста, не обрезаются и не
 * анимируются (правило 4 трека)
 */
function Items({ worldId, items, quiet }: { worldId: string; items: readonly OverviewItem[]; quiet?: boolean }) {
  // «Needs you» — главная кнопка у каждого пункта; «Worth knowing» — тихая ссылка (эталон)
  return (
    <ul className={`overview-items${quiet ? ' quiet' : ''}`}>
      {items.map((x) => (
        <li key={`${x.text}|${x.target.join('/')}`} className="overview-item">
          <span className={`status-dot dot-${x.tone}`} aria-hidden="true" />
          <span className="overview-item-text">
            <span className={quiet ? undefined : 'overview-item-title'}>{x.text}</span>
            {x.detail ? <span className="muted small">{x.detail}</span> : null}
          </span>
          <a className={quiet ? 'overview-item-link' : 'button-link primary'} href={href(worldId, ...x.target)}>{x.button}</a>
        </li>
      ))}
    </ul>
  );
}

function Lines({ worldId, lines }: { worldId: string; lines: readonly OverviewLine[] }) {
  return (
    <ul className="overview-lines">
      {lines.map((l) => (
        <li key={`${l.text}|${l.target.join('/')}`}>
          <span className={`status-dot dot-${l.tone}`} aria-hidden="true" />
          <a href={href(worldId, ...l.target)}>{l.text}</a>
        </li>
      ))}
    </ul>
  );
}

export function OverviewView({ view, onPeriod }: { view: OverviewModel; onPeriod?: (p: OverviewPeriod) => void }) {
  const m = useMessages();
  const t = m.ui.overview;
  return (
    <section className="overview">
      <div className="overview-head">
        <div>
          <ScreenTitle>{m.ui.app.screens.overview}</ScreenTitle>
          <p className="subtitle">{m.ui.app.subtitles.overview}</p>
          <p className="overview-window muted small">
            {view.windowText}
            {view.visit ? <> · <a href={href(view.worldId, ...view.visit.target)}>{view.visit.text}</a></> : null}
          </p>
        </div>
        <span className="segmented overview-periods" role="group" aria-label={t.periodLabel}>
          {view.periods.map((p) => (
            <button key={p.key} type="button" aria-pressed={p.selected} onClick={() => onPeriod?.(p.key)}>{p.label}</button>
          ))}
        </span>
      </div>
      <div className="overview-kpis">
        {view.kpis.map((k) => (
          <a key={k.key} className={`card stat overview-kpi tone-${k.tone}`} data-kpi={k.key} href={href(view.worldId, ...k.target)}>
            <span className="stat-label">{k.label}</span>
            <span className="stat-value">{k.value}</span>
            <span className="stat-sub">{k.note}</span>
          </a>
        ))}
      </div>
      <div className="overview-panels">
        <section className="card overview-card" data-section="needs">
          <h3>{t.needsTitle}</h3>
          {view.needs.empty ? <p className="muted empty">{view.needs.empty}</p> : <Items worldId={view.worldId} items={view.needs.items} />}
          {view.worth.length > 0 ? (
            <div className="overview-worth" data-section="worth">
              <h4>{t.worthTitle}</h4>
              <Items worldId={view.worldId} items={view.worth} quiet />
            </div>
          ) : null}
        </section>
        <section className="card overview-card" data-section="changed">
          <h3>{view.changed.title}</h3>
          <p className="muted small">{view.changed.lead}</p>
          {view.changed.chart ? <DayChart chart={view.changed.chart} /> : null}
          {view.changed.empty ? <p className="muted empty">{view.changed.empty}</p> : (
            <ul className="overview-causes">
              {view.changed.groups.map((g) => (
                <li key={g.cause} data-cause={g.cause}>
                  <a className="overview-row" href={href(view.worldId, ...g.target)}>
                    {g.tone === 'warn' ? <span className="status-dot dot-warn" aria-hidden="true" /> : null}
                    <span className="overview-row-title">{g.title}</span>
                    <span className="overview-row-count">{g.text}</span>
                    <span className="overview-row-go" aria-hidden="true">→</span>
                  </a>
                  {g.note ? <p className="overview-row-note muted small">{g.note}</p> : null}
                </li>
              ))}
            </ul>
          )}
          <div className="overview-risk" data-section="risk">
            <span className="overview-risk-title">{view.changed.risk.title}</span>
            {view.changed.risk.none ? <span className="muted">{view.changed.risk.none}</span> : <Lines worldId={view.worldId} lines={view.changed.risk.items} />}
          </div>
        </section>
      </div>
    </section>
  );
}

export function OverviewScreen({ worldId }: { worldId: string }) {
  const m = useMessages();
  const [period, setPeriod] = useRemembered<OverviewPeriod>(rememberKey(worldId, 'overview.period'), '7d');
  // Смена периода — без скелета: прежние числа стоят, пока не пришли новые (шаг 187)
  const [resource, retry] = useResource<OverviewModel>(`${worldPath(worldId, 'overview')}?period=${period}`, m.locale);
  return <Load shape="cards" resource={resource} retry={retry}>{(view) => <OverviewView view={view} onPeriod={setPeriod} />}</Load>;
}
