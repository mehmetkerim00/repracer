/**
 * Шаг R7 (трек R, спека «R7 Движение»): возврат из квитанции — на то же место. Уходя в квитанцию, экран запоминает, где на нём стоит строка, с
 * которой её открыли (место строки в окне, прокрутку страницы и рамки таблицы); вернувшись (ссылкой квитанции или «назад» браузера), ставит её
 * туда же и подсвечивает около секунды (`data-returned`, слой поверх строки — styles.css). Строка не движется: пока выше дозагружаются карточки,
 * сдвиг возмещается прокруткой. Человек начал листать или нажал — место больше не навязывается
 */
interface Place { hash: string; y: number; row: { href: string; nth: number; top: number; frame: number } | null }

/** Сколько ждать экран, на который вернулись, и сколько держать подсветку */
const WAIT_MS = 10_000;
const LIT_MS = 1_000;
/** Подсветка — когда страница встала: высота не меняется STILL_MS (карточки выше строки приходят своими ответами), но не дольше PATIENCE_MS */
const STILL_MS = 200;
const PATIENCE_MS = 2_000;

let place: Place | null = null;
let pressed: Element | null = null;
let cancel: (() => void) | null = null;
if (typeof document !== 'undefined') document.addEventListener('click', (e) => { pressed = e.target instanceof Element ? e.target : null; }, true);

const linksTo = (hash: string) => [...document.querySelectorAll<HTMLAnchorElement>('.world-content a[href]')].filter((a) => a.getAttribute('href') === hash);
const rowOf = (a: Element | null | undefined) => a?.closest('tr') ?? null;
const frameOf = (row: Element) => row.closest('.table-wrap');

/** Ушли в квитанцию: экран ещё на странице (React перерисует его после этого события) */
export function rememberPlace(screenHash: string, receiptHash: string): void {
  cancel?.();
  const links = linksTo(receiptHash);
  // Строка, по которой нажали; открыли иначе — первая со ссылкой на эту квитанцию
  const row = pressed?.isConnected ? rowOf(pressed) : null;
  const nth = Math.max(0, links.findIndex((a) => rowOf(a) !== null && rowOf(a) === row));
  const from = rowOf(links[nth]);
  place = { hash: screenHash, y: window.scrollY,
    row: from ? { href: receiptHash, nth, top: from.getBoundingClientRect().top, frame: frameOf(from)?.scrollTop ?? 0 } : null };
  // Квитанция открывается с начала, а не посередине — там, где была прокрутка списка
  window.scrollTo(0, 0);
}

/** Вернулись на экран, с которого ушли в квитанцию */
export function restorePlace(screenHash: string): void {
  cancel?.();
  if (!place || place.hash !== screenHash) return;
  const { y, row: saved } = place;
  place = null;
  const started = performance.now();
  let lit: HTMLElement | null = null;
  let litAt = 0;
  let foundAt = 0;
  let height = 0;
  let heightAt = 0;
  let timer = 0;
  const stop = () => {
    cancelAnimationFrame(timer);
    lit?.removeAttribute('data-returned');
    for (const type of INPUT) window.removeEventListener(type, stop, true);
    cancel = null;
  };
  const step = () => {
    const now = performance.now();
    if (lit && (now - litAt > LIT_MS || !lit.isConnected)) return stop();
    const loading = document.querySelector('.world-content .loading-block') !== null;
    const row = saved && !loading ? rowOf(linksTo(saved.href)[saved.nth]) : null;
    if (row && saved) {
      const frame = frameOf(row);
      if (foundAt === 0) { foundAt = now; if (frame) frame.scrollTop = saved.frame; }
      const shift = row.getBoundingClientRect().top - saved.top;
      if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: 'instant' });
      const tall = document.documentElement.scrollHeight;
      if (tall !== height) { height = tall; heightAt = now; }
      if (!lit && (now - heightAt >= STILL_MS || now - foundAt >= PATIENCE_MS)) { lit = row; litAt = now; row.setAttribute('data-returned', ''); }
    } else if (!loading && !saved) {
      window.scrollTo({ top: y, behavior: 'instant' });
      return stop();
    } else if (now - started > WAIT_MS) return stop();
    timer = requestAnimationFrame(step);
  };
  for (const type of INPUT) window.addEventListener(type, stop, { capture: true, passive: true });
  cancel = stop;
  timer = requestAnimationFrame(step);
}
const INPUT = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
