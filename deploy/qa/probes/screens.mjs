// QA-A probe after a deploy (reads only): every screen of the menu answers in every workspace — regression R.01–R.12 of the tracker.
// For each workspace: the status line, Overview, Shadow mode with its checklist, Price changes (sent and all decisions), Strategies,
// Costs & floors, Protections (both tabs), Offers, Inventory, Channels, Stop pricing, the import history and the jobs; then, for one
// offer with a decision: the receipt, the floor page, Competition and «Why didn't my price change?». Nothing is created or changed.
// Run from the server:
//   deploy/qa/compose.sh exec -T bulk-worker node --input-type=module < deploy/qa/probes/screens.mjs
const base = process.env.PROBE_BASE ?? 'http://stand:4318/api';
const tok = await fetch(`${base}/stand-issuer/token?locale=en`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'OWNER' }) }).then((r) => r.json());
const token = tok.token ?? tok.accessToken ?? tok.access_token;
const H = { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' };
const worlds = await fetch(`${base}/worlds`, { headers: H }).then((r) => r.json());

let failures = 0;
async function get(world, path) {
  const started = Date.now();
  const r = await fetch(`${base}/worlds/${encodeURIComponent(world)}/${path}`, { headers: H });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON — reported below */ }
  return { status: r.status, body, ms: Date.now() - started, bytes: text.length };
}
function line(ok, name, detail) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const SCREENS = [
  ['status line', 'status'],
  ['Overview', 'overview'],
  ['Shadow mode', 'shadow'],
  ['Shadow readiness', 'readiness'],
  ['Price changes (sent)', 'feed?offset=0&limit=50'],
  ['Price changes (all decisions)', 'decisions?offset=0&limit=50'],
  ['Strategies', 'strategies'],
  ['Costs & floors', 'bounds?offset=0&limit=50'],
  ['Protections: floor holds and dangerous changes', 'dangerous'],
  ['Protections: rejected changes', 'rejected'],
  ['Offers', 'products?offset=0&limit=50'],
  ['Inventory', 'stock?offset=0&limit=50'],
  ['Channels', 'connections'],
  ['Channels: workspace settings', 'settings'],
  ['Stop pricing', 'stop'],
  ['Import history (unit costs)', 'imports?kind=COSTS&period=30d&offset=0&limit=20'],
  ['Import history (stock)', 'imports?kind=STOCK&period=30d&offset=0&limit=20'],
  ['Jobs', 'jobs'],
];

for (const w of worlds) {
  console.log(`== ${w.id}`);
  for (const [name, path] of SCREENS) {
    const r = await get(w.id, path);
    line(r.status === 200 && r.body !== null, `${w.id} ${name}`, `${r.status}, ${r.ms} ms, ${r.bytes} bytes`);
  }
  const decisions = await get(w.id, 'decisions?offset=0&limit=50');
  const rows = decisions.body?.items ?? [];
  const first = rows[0];
  if (!first) { console.log(`     ${w.id}: no decision yet — receipt, floor page, Competition and «Why didn't my price change?» not probed`); continue; }
  const id = first.decisionId;
  const ws = first.unit?.writeScopeId;
  const receipt = await get(w.id, `decisions/${id}`);
  line(receipt.status === 200 && receipt.body !== null, `${w.id} receipt «Why this price»`, `${receipt.status}, ${receipt.ms} ms`);
  if (ws) {
    for (const [name, path] of [['floor page', `bounds/${ws}`], ['Competition', `competition/${ws}`], ['«Why didn\'t my price change?»', `unchanged/${ws}?period=7d`]]) {
      const r = await get(w.id, path);
      line(r.status === 200 && r.body !== null, `${w.id} ${name}`, `${r.status}, ${r.ms} ms`);
    }
  } else console.log(`     ${w.id}: the decision row names no offer — offer pages not probed`);
}
console.log(failures === 0 ? 'SCREENS GREEN' : `SCREENS RED: ${failures} failure(s)`);
