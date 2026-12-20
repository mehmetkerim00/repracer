import { useContext, useSyncExternalStore, type ReactNode } from 'react';
import { refreshStore } from './api.ts';
import { useMessages } from './components.tsx';
import { ZoneContext } from './date-range.tsx';

/** «16:42» в поясе пространства; неизвестный пояс — пояс браузера */
function clock(ms: number, timeZone: string | null): string {
  const make = (tz: string | undefined) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  try { return make(timeZone ?? undefined); } catch { return make(undefined); }
}

/**
 * Шаг R7 (спека «R7 Движение»): обновление без скелета называет себя у заголовка экрана — «Updating…», затем «Updated 16:42». До первого
 * обновления пусто; место — в строке заголовка, поэтому ничего под ним не сдвигается
 */
export function RefreshStamp() {
  const m = useMessages();
  const zone = useContext(ZoneContext);
  const { updating, at } = useSyncExternalStore(refreshStore.subscribe, refreshStore.read, refreshStore.read);
  return (
    <span className="refresh-stamp" role="status">
      {updating ? <span className="loading">{m.ui.app.updating}</span> : at !== null ? m.ui.app.updated(clock(at, zone)) : null}
    </span>
  );
}

/** Заголовок экрана и строка обновления рядом с ним */
export function ScreenTitle({ children }: { children: ReactNode }) {
  return <div className="screen-title"><h2>{children}</h2><RefreshStamp /></div>;
}
