// Проба шага R5.2 (не сливается): какой указатель сообщает Chrome на раннере CI при разных способах запуска
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromePath } from '../apps/console/test/browser.ts';

const MOUSE = '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const Q = "JSON.stringify(['fine','coarse','none'].filter((k) => matchMedia(`(pointer: ${k})`).matches).concat(['hover','none'].filter((k) => matchMedia(`(hover: ${k})`).matches).map((k) => 'hover:' + k)))";

async function variant(label: string, extra: string[], headless: boolean) {
  const profile = mkdtempSync(join(tmpdir(), 'probe-chrome-'));
  const args = [...(headless ? ['--headless=new'] : []), '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', ...extra, 'about:blank'];
  const chrome = spawn(chromePath(), args, { stdio: 'ignore', detached: true });
  const out: string[] = [];
  try {
    let port = 0;
    for (let i = 0; i < 300 && port === 0; i++) { const f = join(profile, 'DevToolsActivePort'); if (existsSync(f)) port = Number(readFileSync(f, 'utf8').split('\n')[0]); else await sleep(100); }
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let id = 0; const pending = new Map<number, (m: any) => void>();
    ws.addEventListener('message', (e) => { const m = JSON.parse(String(e.data)); pending.get(m.id)?.(m); pending.delete(m.id); });
    const send = (method: string, params = {}) => new Promise<any>((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    const q = async (step: string) => { const r = await send('Runtime.evaluate', { expression: Q, returnByValue: true }); out.push(`${step}=${r.result?.result?.value}`); };
    await send('Runtime.enable');
    await q('start'); await sleep(1500); await q('after1.5s');
    await send('Emulation.setTouchEmulationEnabled', { enabled: false }); await q('touchOff');
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await q('touchOn');
    await send('Emulation.setTouchEmulationEnabled', { enabled: false }); await q('touchOff2');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'fine' }, { name: 'hover', value: 'hover' }] }); await q('emulatedMediaFine');
    await send('Page.navigate', { url: 'data:text/html,<p>x</p>' }); await sleep(800); await q('afterNavigate');
    ws.close();
  } catch (e) { out.push(`ERROR ${String(e)}`); }
  try { process.kill(-chrome.pid!, 'SIGKILL'); } catch { chrome.kill('SIGKILL'); }
  await sleep(300); rmSync(profile, { recursive: true, force: true });
  console.log(`::notice title=${label}::${out.join(' | ')}`);
  console.log(`${label}: ${out.join(' | ')}`);
}

const mode = process.argv[2];
if (mode === 'headless') {
  await variant('A headless blink-mouse', [MOUSE], true);
  await variant('B headless plain', [], true);
  await variant('C headless blink-mouse touch-events', [MOUSE, '--touch-events=disabled'], true);
} else {
  await variant('D xvfb headed blink-mouse', [MOUSE], false);
  await variant('E xvfb headed plain', [], false);
  await variant('F xvfb headless blink-mouse', [MOUSE], true);
}
