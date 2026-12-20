import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useMessages } from './components.tsx';
import { Icon, Octicon } from './icons.tsx';

/**
 * Шаг R7 (трек R, спека движения): подтверждение действия — всплывающей строкой с точной областью («Stopped 12 offers on amazon.com. Prices
 * stay.»). Одно за раз: новое сменяет прежнее. Исчезает само через TOAST_MS; под указателем и с фокусом ждёт, после ухода — ещё
 * TOAST_AFTER_MS. Ошибки сюда не идут: они остаются на экране, пока человек их не закроет
 */
export const TOAST_MS = 8_000;
const TOAST_AFTER_MS = 4_000;

let current: { id: number; text: string } | null = null;
const listeners = new Set<() => void>();
const set = (next: typeof current) => { current = next; for (const l of listeners) l(); };
export function showToast(text: string): void { set({ id: (current?.id ?? 0) + 1, text }); }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const read = () => current;

/** Область объявления — на странице всегда: сообщение, появившееся вместе с областью, чтение с экрана не произносит */
export function Toasts() {
  const m = useMessages();
  const toast = useSyncExternalStore(subscribe, read, () => null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  const wait = useCallback((ms: number) => { stop(); timer.current = setTimeout(() => set(null), ms); }, [stop]);
  const id = toast?.id;
  useEffect(() => {
    if (id === undefined) return undefined;
    wait(TOAST_MS);
    return stop;
  }, [id, wait, stop]);
  // Уход из пространства забирает подтверждение с собой: чужое действие на экране другого пространства не показывается
  useEffect(() => () => set(null), []);
  const release = () => wait(TOAST_AFTER_MS);
  return (
    <div className="toasts" aria-live="polite" aria-atomic="true">
      {toast ? (
        <div key={toast.id} className="toast" onPointerEnter={stop} onPointerLeave={release} onFocus={stop}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) release(); }}>
          <Octicon name="check" size={20} className="toast-icon" />
          <p className="toast-text">{toast.text}</p>
          <button type="button" className="ghost" aria-label={m.ui.app.closeMessage} title={m.ui.app.closeMessage} onClick={() => { stop(); set(null); }}><Icon name="x" size={16} /></button>
        </div>
      ) : null}
    </div>
  );
}
