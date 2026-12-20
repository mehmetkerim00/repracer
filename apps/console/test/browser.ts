import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';

/**
 * Шаг 76 (предполётный прогон демо): страница консоли исполняется НАСТОЯЩИМ браузером. Живые прогоны ходят через HTTP API и React
 * не исполняют, поэтому пустую страницу (модуль Node в коде страницы) не видел никто с шага 29. Здесь — безголовый Chrome по
 * протоколу отладки (WebSocket встроен в Node ≥ 22): открыть адрес, нажать кнопку, дождаться текста, собрать исключения страницы и
 * вызовы `console.error`. Зависимостей не добавляет [Р-33].
 */

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];

/** Путь к Chrome: `REPRACER_CHROME` или известные места. Нет — отказ, а не пропуск теста [Р-84] */
export function chromePath(): string {
  const found = [process.env.REPRACER_CHROME, ...CANDIDATES].find((p): p is string => typeof p === 'string' && p !== '' && existsSync(p));
  if (!found) throw new Error(`Chrome is needed to run the console page (set REPRACER_CHROME); looked in: ${CANDIDATES.join(', ')}`);
  return found;
}

export interface Browser {
  open(url: string): Promise<void>;
  /** Текст основной части страницы (как его видит человек) */
  text(): Promise<string>;
  waitText(needle: string | RegExp, timeoutMs?: number): Promise<void>;
  /** Нажать кнопку или ссылку с ровно таким текстом */
  click(label: string, selector?: string): Promise<void>;
  evaluate<T>(expression: string): Promise<T>;
  /**
   * Шаг 85: ширина и высота окна страницы (эмуляция устройства CDP) — телефон, планшет, ноутбук, монитор. Шаг R5.2 (третий разбор владельца
   * 2026-12-19): размеры галочки и «⋯» — по типу указателя, поэтому устройство теста — и его указатель: окно уже 1012 px — сенсорный экран
   * (телефон, планшет: `pointer: coarse`), шире — мышь (`pointer: fine`); иное — `setPointer`
   */
  setViewport(width: number, height: number): Promise<void>;
  /** Шаг R5.2: тип указателя независимо от ширины окна (`Emulation.setTouchEmulationEnabled`); null — снова по ширине окна */
  setPointer(kind: 'fine' | 'coarse' | null): Promise<void>;
  /** Шаг 93: системная тема устройства (`prefers-color-scheme`) — эмуляцией CDP; null — как у машины прогона */
  setColorScheme(scheme: 'light' | 'dark' | null): Promise<void>;
  /** Шаг R7: `prefers-reduced-motion` страницы — reduce, no-preference или как у системы (null) */
  setReducedMotion(reduce: boolean | null): Promise<void>;
  /** Шаг 100 (B): настоящее движение мыши в точку окна — состояние :hover, которого синтетическое событие страницы не даёт */
  mouseMove(x: number, y: number): Promise<void>;
  /** Шаг R3b: окно считается в фокусе (безголовый Chrome без этого не ставит `:focus` элементу, получившему `focus()`) */
  emulateFocus(enabled: boolean): Promise<void>;
  /** Шаг 183: настоящее перетаскивание левой кнопкой мыши из точки в точку окна — события указателя, а не синтетика страницы */
  mouseDrag(fromX: number, fromY: number, toX: number, toY: number): Promise<void>;
  /** Шаг 109: снимок видимой части окна в JPEG — для доказательств шага (смоук пишет их, только когда задан каталог снимков) */
  screenshot(): Promise<Buffer>;
  /**
   * Шаг R5.3: полоса прокрутки страницы не занимает места (`Emulation.setScrollbarsHidden`) — как накладная полоса телефона; окно без
   * эмуляции телефона (`mobile: false`) иначе рисует классическую полосу 15 px и на 320 px
   */
  setScrollbarsHidden(hidden: boolean): Promise<void>;
  /**
   * Шаг 213.2: цвет одного нарисованного пикселя окна [r, g, b] — то, что видит глаз, а не вычисленный стиль (линия, закрытая чужим
   * слоем, в стиле есть, на экране — нет). Снимок PNG 1×1 по протоколу; у одной точки фильтры PNG не меняют значения
   */
  pixel(x: number, y: number): Promise<[number, number, number]>;
  /** Шаг 184.1: стереть куки браузера — выбор языка (`repracer_locale`) не переходит из теста в тест */
  clearCookies(): Promise<void>;
  /** Исключения страницы и вызовы console.error с начала работы */
  errors(): string[];
  close(): Promise<void>;
}

/**
 * Шаг R5.2 (CI ab8df7a5 и f6bff24c; проба `probe/r52-pointer` на раннере, Chrome 158): устройство теста по умолчанию — компьютер с
 * мышью, независимо от машины прогона. Безголовый Chrome на Linux сообщает `pointer: none` и `hover: none` — у него нет устройства ввода;
 * `--blink-settings` с мышью держится только до первого отключения эмуляции касания, `Emulation.setEmulatedMedia` указатель не меняет.
 * Обычный Chrome под виртуальным экраном Xvfb видит мышь X-сервера: `fine` и `hover` — и после включения и отключения касания.
 * Поэтому на Linux браузер теста идёт обычным окном под `xvfb-run` (свой виртуальный экран, окна разработчика не открываются);
 * на macOS — безголовый, как прежде: там безголовый Chrome сообщает мышь сам. Нет `xvfb-run` — безголовый, и проверка указателя
 * ниже откажет с названием
 */
export function xvfbRun(): string | null {
  if (process.platform !== 'linux') return null;
  return ['/usr/bin/xvfb-run', '/bin/xvfb-run'].find((p) => existsSync(p)) ?? null;
}

export async function launchBrowser(): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'repracer-chrome-'));
  const xvfb = xvfbRun();
  // Обычное окно под Xvfb: без замедления фоновых и закрытых окон, без системного хранилища паролей (его на раннере нет)
  const windowed = ['--window-position=0,0', '--password-store=basic', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling'];
  const args = [...(xvfb ? windowed : ['--headless=new']), '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1440,900',
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    'about:blank'];
  // Своя группа процессов: на Linux помощники Chrome (zygote, crashpad) переживают сам браузер и пишут в профиль — закрытие гасит
  // группу целиком (CI шага 76: удаление профиля падало после зелёного теста, стенд оставался открытым, и задание висело до срока).
  // Под Xvfb в группе и сам виртуальный экран
  const chrome: ChildProcess = xvfb
    ? spawn(xvfb, ['-a', '-s', '-screen 0 1920x1200x24', chromePath(), ...args], { stdio: 'ignore', detached: true })
    : spawn(chromePath(), args, { stdio: 'ignore', detached: process.platform !== 'win32' });
  const killGroup = () => { try { process.kill(-chrome.pid!, 'SIGKILL'); } catch { chrome.kill('SIGKILL'); } };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // Порт отладки Chrome пишет в профиль, когда готов
  let port = 0;
  for (let i = 0; i < 300 && port === 0; i++) {
    const file = join(profile, 'DevToolsActivePort');
    if (existsSync(file)) port = Number(readFileSync(file, 'utf8').split('\n')[0]);
    if (port === 0) await sleep(100);
  }
  if (port === 0) { killGroup(); throw new Error('Chrome did not open its debugging port within 30 s'); }
  let pageUrl: string | null = null;
  for (let i = 0; i < 100 && pageUrl === null; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
      pageUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null;
    } catch { /* ещё не готов */ }
    if (pageUrl === null) await sleep(100);
  }
  if (pageUrl === null) { killGroup(); throw new Error('Chrome has no page to drive'); }
  const ws = new WebSocket(pageUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  let seq = 0;
  const pending = new Map<number, (m: { result?: Record<string, unknown> }) => void>();
  const errors: string[] = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };
    if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params!.exceptionDetails as { text: string; exception?: { description?: string } };
      errors.push(d.exception?.description ?? d.text);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params!.type === 'error') {
      errors.push((m.params!.args as { value?: unknown; description?: string }[]).map((a) => String(a.value ?? a.description)).join(' '));
    }
  });
  // Шаг 85: у команды срок — ответ, не пришедший за минуту (страница перезагрузилась посреди вычисления, браузер завис), — отказ с
  // именем команды, а не тест, висящий до срока задания CI
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<{ result?: Record<string, unknown> }>((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Chrome did not answer ${method} within 60 s`)); }, 60_000);
      pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Page.enable');
  await send('Runtime.enable');
  // Указатель устройства теста: явный (`setPointer`) или по ширине окна — уже 1012 px сенсорный экран, шире мышь
  let pointer: 'fine' | 'coarse' | null = null;
  let viewportWidth = 1440;
  let touch: boolean | null = null;
  const applyPointer = async () => {
    const want = (pointer ?? (viewportWidth < 1012 ? 'coarse' : 'fine')) === 'coarse';
    if (want === touch) return;
    await send('Emulation.setTouchEmulationEnabled', want ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    touch = want;
    // Правило (шаг R5.2, CI ab8df7a5): устройство теста — то, которое заявлено, иначе отказ здесь, а не непонятные размеры в проверках.
    // Браузер, который эмуляцию не принял, сообщает свой указатель — тест падает с его названием
    const expected = want ? 'coarse' : 'fine';
    const r = await send('Runtime.evaluate', {
      expression: "['fine', 'coarse', 'none'].find((k) => matchMedia(`(pointer: ${k})`).matches) ?? 'unknown'", returnByValue: true,
    });
    const reported = (r.result as { result?: { value?: string } } | undefined)?.result?.value;
    if (reported !== expected) {
      throw new Error(`test browser reports pointer: ${reported}, the test device needs pointer: ${expected} — the emulation did not take`);
    }
  };
  // Тест, ни разу не задавший окно, тоже идёт на заявленном устройстве — мышь при 1440; отказ — браузер закрывается, не остаётся висеть.
  // Обычное окно отдаёт часть высоты своей панели — окно страницы задаётся явно, 1440 × 900, как у безголового
  try {
    if (xvfb) await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await applyPointer();
  } catch (e) {
    try { ws.close(); } catch { /* уже закрыт */ }
    killGroup();
    throw e;
  }
  /**
   * Шаг 181 (#38): консоль помнит фильтры экранов в `sessionStorage` вкладки. Каждый тест открывает страницу заново (`open`) и начинает с
   * чистой памяти фильтров — иначе выборка, оставленная одним тестом, приходила бы в следующий. Переходы по адресу внутри теста память держат
   */
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "try { for (const k of Object.keys(sessionStorage)) if (k.startsWith('repracer.view:')) sessionStorage.removeItem(k); } catch (e) {}" });

  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const result = r.result as { result?: { value?: T }; exceptionDetails?: { text: string } } | undefined;
    if (result?.exceptionDetails) throw new Error(`evaluate: ${result.exceptionDetails.text}`);
    return result?.result?.value as T;
  };
  // Одна команда задаёт все медиа-признаки сразу: тема и движение хранятся вместе, чтобы смена одного не сбрасывала другое
  let scheme = '', motion = '';
  const media = () => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }] });
  const text = () => evaluate<string>('(document.querySelector("main") ?? document.body).innerText');
  return {
    async open(url) { await send('Page.navigate', { url }); },
    async setViewport(width, height) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      viewportWidth = width;
      await applyPointer();
    },
    async setPointer(kind) { pointer = kind; await applyPointer(); },
    async mouseMove(x, y) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); },
    async emulateFocus(enabled) { await send('Emulation.setFocusEmulationEnabled', { enabled }); },
    async mouseDrag(fromX, fromY, toX, toY) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromX, y: fromY });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromX, y: fromY, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 8; i++) {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromX + ((toX - fromX) * i) / 8, y: fromY + ((toY - fromY) * i) / 8, button: 'left', buttons: 1 });
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: toY, button: 'left', buttons: 0, clickCount: 1 });
    },
    async setColorScheme(next) { scheme = next ?? ''; await media(); },
    async setReducedMotion(reduce) { motion = reduce === null ? '' : reduce ? 'reduce' : 'no-preference'; await media(); },
    async clearCookies() { await send('Network.clearBrowserCookies'); },
    async setScrollbarsHidden(hidden) { await send('Emulation.setScrollbarsHidden', { hidden }); },
    async screenshot() {
      const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
      return Buffer.from(String((r.result as { data?: string } | undefined)?.data ?? ''), 'base64');
    },
    async pixel(x, y) {
      const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1, scale: 1 } });
      const png = Buffer.from(String((r.result as { data?: string } | undefined)?.data ?? ''), 'base64');
      const idat: Buffer[] = [];
      let channels = 0;
      for (let off = 8; off + 8 <= png.length;) {
        const len = png.readUInt32BE(off);
        const type = png.toString('ascii', off + 4, off + 8);
        const data = png.subarray(off + 8, off + 8 + len);
        if (type === 'IHDR') {
          if (data.readUInt32BE(0) !== 1 || data.readUInt32BE(4) !== 1 || data[8] !== 8) throw new Error('pixel: expected an 8-bit 1×1 PNG');
          channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
        }
        if (type === 'IDAT') idat.push(data);
        off += 12 + len;
      }
      if (!channels) throw new Error('pixel: unexpected PNG colour type');
      const raw = inflateSync(Buffer.concat(idat));
      return [raw[1]!, raw[2]!, raw[3]!];
    },
    text,
    async waitText(needle, timeoutMs = 60_000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const t = await text().catch(() => '');
        if (typeof needle === 'string' ? t.includes(needle) : needle.test(t)) return;
        await sleep(100);
      }
      throw new Error(`the page did not show «${String(needle)}»; it shows: ${(await text().catch(() => '')).slice(0, 400)}; page errors: ${errors.join(' | ')}`);
    },
    async click(label, selector = 'button, a') {
      // Шаг 84: кнопка с доступным именем (aria-label) — по нему, как её назвал бы экранный чтец: строка роли на входе называет роль и её права
      const ok = await evaluate<boolean>(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim() === ${JSON.stringify(label)} || e.getAttribute('aria-label') === ${JSON.stringify(label)});
        if (!el) return false; el.click(); return true; })()`);
      if (!ok) throw new Error(`nothing to click with the text «${label}»`);
    },
    evaluate,
    errors: () => [...errors],
    async close() {
      try { ws.close(); } catch { /* уже закрыт */ }
      const exited = new Promise((r) => (chrome.exitCode !== null || chrome.signalCode !== null ? r(null) : chrome.once('exit', r)));
      killGroup();
      await Promise.race([exited, sleep(10_000)]);
      // Временный профиль: остаток в каталоге временных файлов — не результат теста, поэтому повторы и без отказа
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* остаётся во временном каталоге */ }
    },
  };
}
