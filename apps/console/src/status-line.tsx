import type { StatusLineView } from '@repracer/console-model';
import { useEffect, useId, useState } from 'react';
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
/**
 * Шаг R1b (трек R, спека 1.3): одна строка — запись на аккаунт канала (подпись, режим, возраст данных), остановки и одна плашка
 * «N … need you →». Причины внимания — фильтром Offers, куда ведёт плашка. На телефоне строка свёрнута в одну сводку и раскрывается
 * кнопкой (`aria-expanded`)
 */
export function StatusLine({ worldId, screen }: { worldId: string; screen: string }) {
  const m = useMessages();
  const t = m.ui.statusLine;
  const [res, retry] = useResource<StatusLineView>(`${worldPath(worldId, 'status')}?screen=${encodeURIComponent(screen)}`, m.locale, { keepPrevious: true });
  const [open, setOpen] = useState(false);
  const partsId = useId();
  useOnChange(retry);
  // Переход на другой экран сворачивает сводку телефона снова
  useEffect(() => { setOpen(false); }, [screen]);
  if (res.state === 'loading') return <nav className="status-line loading-line" aria-label={t.label} aria-busy="true" />;
  if (res.state === 'error') return <nav className="status-line" aria-label={t.label}><span className="muted">{t.unavailable}</span></nav>;
  const v = res.data;
  const dot = (tone: string) => <span className={`status-dot dot-${tone}`} aria-hidden="true" />;
  const mark = (tone: string) => (tone === 'shadow' ? <Octicon name="eye" size={14} className="badge-icon" /> : dot(tone));
  return (
    <nav className="status-line" aria-label={t.label}>
      <button type="button" className="status-summary ghost" data-tone={v.summary.tone} aria-expanded={open} aria-controls={partsId}
        aria-label={`${v.summary.text}. ${open ? t.hideAll : t.showAll}`} onClick={() => setOpen(!open)}>
        {v.summary.tone === 'stop' ? <Octicon name="stop" size={16} className="status-icon tone-text-stop" /> : mark(v.summary.tone)}
        <span className="status-summary-text">{v.summary.text}</span>
        <Octicon name={open ? 'triangle-up' : 'triangle-down'} size={16} />
      </button>
      <div className="status-parts" id={partsId} data-open={open}>
        {/* Остановка всего пространства или ни одного подключённого аккаунта — одной записью впереди */}
        {v.mode.kind === 'STOPPED' || v.mode.kind === 'NONE' || v.accounts.length === 0 ? (
          <a className="status-item" data-part="mode" data-tone={v.mode.tone} href={href(worldId, ...v.mode.target)}>
            {v.mode.kind === 'STOPPED' ? <Octicon name="stop" size={16} className="status-icon tone-text-stop" /> : dot(v.mode.tone)}{v.mode.text}
          </a>
        ) : null}
        {v.accounts.map((a) => (
          <span key={a.channelAccountId} className="status-item status-account" data-part="account">
            <span className="status-account-label">{a.label}</span>
            {a.modeText ? (
              <a className={`badge tone-${a.tone}`} data-part="mode" data-tone={a.tone} href={href(worldId, ...a.target)}>{mark(a.tone)}{a.modeText}</a>
            ) : null}
            {a.data ? (
              <a className="status-data" data-part="freshness" data-level={a.data.level} data-tone={a.data.tone} href={href(worldId, 'channels')} title={a.data.detail ?? undefined}>
                <Octicon name="history" size={16} className={`status-icon tone-text-${a.data.tone}`} />{a.data.text}
                {a.data.level === 'FRESH' ? null : <> <Badge tone={a.data.tone}>{a.data.levelText}</Badge></>}
                {a.data.effect ? <span className="status-effect">{a.data.effect}</span> : null}
              </a>
            ) : null}
          </span>
        ))}
        <a className="status-item" data-part="stops" data-tone={v.stops.tone} href={href(worldId, ...v.stops.target)}>
          {v.stops.count > 0 ? <Octicon name="stop" size={16} className={`status-icon tone-text-${v.stops.tone}`} /> : dot(v.stops.tone)}{v.stops.text}
        </a>
        {/* «Nothing needs you» — не ссылка: пустой список вести некуда */}
        {v.attention.count > 0
          ? <a className="status-item status-attention badge tone-warn" data-part="attention" href={href(worldId, ...v.attention.target)} title={v.attention.reasons.map((r) => r.text).join(' · ')}>{v.attention.text} →</a>
          : <span className="status-item status-quiet" data-part="attention">{dot(v.attention.tone)}{v.attention.text}</span>}
      </div>
    </nav>
  );
}
