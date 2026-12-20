// QA-A probe after a deploy (reads only): E1-r01…r10 baseline of «Demo store», D-04 and D-05 on «QA scenarios — Amazon US». Run from the server:
//   deploy/qa/compose.sh exec -T bulk-worker node --input-type=module < deploy/qa/probes/baseline.mjs
const base = process.env.PROBE_BASE ?? 'http://stand:4318/api';
const tok = await fetch(`${base}/stand-issuer/token?locale=en`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'OWNER' }) }).then((r) => r.json());
const token = tok.token ?? tok.accessToken ?? tok.access_token;
const H = { authorization: `Bearer ${token}`, cookie: 'repracer_locale=en' };
const worlds = await fetch(`${base}/worlds`, { headers: H }).then((r) => r.json());
console.log('worlds:', worlds.map((w) => `${w.id} «${w.name ?? w.title ?? ''}»`).join(' | '));

async function offers(world, params = {}) {
  const q = new URLSearchParams({ offset: '0', limit: '50', ...params });
  const r = await fetch(`${base}/worlds/${encodeURIComponent(world)}/products?${q}`, { headers: H });
  if (r.status !== 200) throw new Error(`products ${world} ${q}: ${r.status}`);
  return r.json();
}
const total = (v) => v.counts.total;

for (const w of worlds) {
  const all = await offers(w.id);
  console.log(`${w.id}: total ${all.counts.workspaceTotal ?? all.counts.total}; storefronts ${all.filters.storefronts.map((s) => s.label).join(', ')}`);
}

const us = 'demo/us';
const all = await offers(us);
const amazon = all.filters.storefronts.find((s) => /amazon\.com/.test(s.label));
const sf = amazon ? { storefront: amazon.value } : null;
const rows = [
  ['E1-r01 All storefronts', 38, total(all)],
  ['E1-r02 Repricing On', 36, total(await offers(us, { pricing: 'ON' }))],
  ['E1-r03 Repricing Off', 2, total(await offers(us, { pricing: 'OFF' }))],
  ['E1-r04 Amazon storefront', 14, sf ? total(await offers(us, sf)) : 'n/a'],
  ['E1-r05 Amazon + On', 12, sf ? total(await offers(us, { ...sf, pricing: 'ON' })) : 'n/a'],
  ['E1-r06 Amazon + Off', 2, sf ? total(await offers(us, { ...sf, pricing: 'OFF' })) : 'n/a'],
  ['E1-r07 Amazon + All issues', 2, sf ? total(await offers(us, { ...sf, attention: 'ANY' })) : 'n/a'],
  ['E1-r08 Amazon + Missing cost or fees', 2, sf ? total(await offers(us, { ...sf, attention: 'NO_UNIT_COST' })) : 'n/a'],
  ['E1-r09 All + Not buyable', 2, total(await offers(us, { attention: 'NOT_BUYABLE' }))],
  ['E1-r10 All + All issues', 4, total(await offers(us, { attention: 'ANY' }))],
];
for (const [name, want, got] of rows) console.log(`${want === got ? 'OK  ' : 'DIFF'} ${name}: expected ${want}, actual ${got}`);

const qa = worlds.find((w) => w.id === 'demo/qa-scenarios');
if (!qa) { console.log('D-04: no demo/qa-scenarios workspace'); process.exit(0); }
const AUTOMATE = 'Amazon Automate Pricing is on for this offer. TMPrice does not change its price. Turn it off in Seller Central, then click Resume.';
const ap = await offers(qa.id, { attention: 'AUTOMATED_PRICING' });
console.log(`D-04: Automate Pricing filter rows ${ap.rows.length}`);
const row = ap.rows[0];
if (row) {
  const ws = row.unit.writeScopeId;
  const decisions = await fetch(`${base}/worlds/${encodeURIComponent(qa.id)}/decisions?writeScopeId=${ws}&offset=0&limit=50`, { headers: H }).then((r) => r.json());
  const why = await fetch(`${base}/worlds/${encodeURIComponent(qa.id)}/unchanged/${ws}?period=7d`, { headers: H }).then((r) => r.json());
  const status = row.enabled.short ?? row.enabled.detail;
  const health = row.health?.detail ?? row.health?.text;
  console.log(`D-04: decisions ${decisions.page.total}; tone ${row.enabled.tone}; canResume ${row.canResume}`);
  console.log(`D-04: status text ${status === AUTOMATE ? 'OK' : 'DIFF: ' + status}`);
  console.log(`D-04: health text ${health === AUTOMATE ? 'OK' : 'DIFF: ' + health}`);
  console.log(`D-04: why text ${why.headline === AUTOMATE ? 'OK' : 'DIFF: ' + why.headline}`);
}
const qaAll = await offers(qa.id);
const stoppedRows = qaAll.rows.filter((r) => r.enabled.tone === 'stop');
console.log(`QA scenarios: total ${qaAll.counts.total}; Stopped counter ${qaAll.counts.stopped}; stopped rows ${stoppedRows.length}; Resume offered on ${qaAll.rows.filter((r) => r.canResume).length} row(s)`);
for (const a of ['AUTOMATED_PRICING', 'CHANNEL_BOUNDS', 'NOT_BUYABLE', 'TURNED_OFF', 'NO_UNIT_COST', 'ANY']) console.log(`QA scenarios attention ${a}: ${total(await offers(qa.id, { attention: a }))}`);

// Step 196.2 (D-05): two Amazon accounts on amazon.com — labels name the account; other workspaces unchanged
const qaSf = qaAll.filters.storefronts.map((s) => s.label);
console.log(`D-05: QA scenarios storefront labels ${new Set(qaSf).size} distinct of ${qaSf.length}: ${qaSf.join(' | ')}`);
const stop = await fetch(`${base}/worlds/${encodeURIComponent(qa.id)}/stop`, { headers: H }).then((r) => r.json());
const cards = stop.accounts.map((c) => c.label);
console.log(`D-05: QA scenarios Stop pricing account cards ${new Set(cards).size} distinct of ${cards.length}: ${cards.join(' | ')}; stopped card: ${stop.accounts.find((c) => c.ownStop)?.label ?? 'none'}`);
const sfCards = (stop.storefronts ?? []).map((c) => c.label);
console.log(`D-05: QA scenarios Stop pricing storefront cards: ${sfCards.join(' | ')}`);
const usStop = await fetch(`${base}/worlds/${encodeURIComponent(us)}/stop`, { headers: H }).then((r) => r.json());
console.log(`D-05 control: demo/us Stop pricing account cards: ${usStop.accounts.map((c) => c.label).join(' | ')}`);
