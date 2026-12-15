import type { StatusLineView } from '@repracer/console-model';
import { useOnChange, useResource, worldPath } from './api.ts';
import { Badge, href, useMessages } from './components.tsx';
import { Octicon } from './icons.tsx';

/**
 * Шаг 146 (#34, ярус 1): строка состояния продавца — первая на каждом экране рабочего пространства. Своим запросом, параллельно экрану:
 * экран её не ждёт. При переходе между экранами запрос повторяется (часть адреса `screen`), прежние числа видны до нового ответа.
 * Каждое число — ссылка ровно на ту выборку, из которой посчитано; ошибка — одной строкой, экран работает.
 * Шаг 191 (A1): после любого успешного изменения (остановка, возобновление, правка) строка перечитывает себя сама — без перезагрузки.
 * Шаг 191 (E3): остановки — знак «стоп» и красный тон, свежесть данных — часы и свой тон: старые данные не выглядят остановкой
 */
export function StatusLine({ worldId, screen }: { worldId: string; screen: string }) {
  const m = useMessages();
  const t = m.ui.statusLine;
  const [res, retry] = useResource<StatusLineView>(`${worldPath(worldId, 'status')}?screen=${encodeURIComponent(screen)}`, m.locale, { keepPrevious: true });
  useOnChange(retry);
  if (res.state === 'loading') return <nav className="status-line loading-line" aria-label={t.label} aria-busy="true" />;
  if (res.state === 'error') return <nav className="status-line" aria-label={t.label}><span className="muted">{t.unavailable}</span></nav>;
  const v = res.data;
  const dot = (tone: string) => <span className={`status-dot dot-${tone}`} aria-hidden="true" />;
  return (
    <nav className="status-line" aria-label={t.label}>
      {/* Шаг R1a: тень — нейтральная пилюля с глазом, не янтарная точка */}
      <a className={`status-item${v.mode.tone === 'shadow' ? ' badge tone-shadow' : ''}`} data-part="mode" data-tone={v.mode.tone} href={href(worldId, ...v.mode.target)}>
        {v.mode.tone === 'shadow' ? <Octicon name="eye" size={14} className="badge-icon" /> : dot(v.mode.tone)}{v.mode.text}
      </a>
      <a className="status-item" data-part="stops" data-tone={v.stops.tone} href={href(worldId, ...v.stops.target)}>
        {v.stops.count > 0 ? <Octicon name="stop" size={16} className={`status-icon tone-text-${v.stops.tone}`} /> : dot(v.stops.tone)}{v.stops.text}
      </a>
      {v.freshness.map((f) => (
        <a key={f.channelAccountId} className="status-item" data-part="freshness" data-level={f.level} data-tone={f.tone} href={href(worldId, ...f.target)} title={f.detail ?? undefined}>
          <Octicon name="history" size={16} className={`status-icon tone-text-${f.tone}`} />{f.text} <Badge tone={f.tone}>{f.levelText}</Badge>
          {f.effect ? <span className="status-effect">{f.effect}</span> : null}
        </a>
      ))}
      <span className="status-item status-attention" data-part="attention">
        {/* «Ничего не требует внимания» — не ссылка: пустой список вести некуда */}
        {v.attention.count > 0 ? <a href={href(worldId, ...v.attention.target)}>{dot(v.attention.tone)}{v.attention.text}</a> : <span className="status-quiet">{dot(v.attention.tone)}{v.attention.text}</span>}
        {v.attention.reasons.length > 0 ? (
          <span className="status-reasons">
            {v.attention.reasons.map((r) => <a key={r.code} data-reason={r.code} href={href(worldId, ...r.target)}>{r.text}</a>)}
          </span>
        ) : null}
      </span>
    </nav>
  );
}
