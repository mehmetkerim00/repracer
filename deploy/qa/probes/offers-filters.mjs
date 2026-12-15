// QA-A probe of Offers filters (reads only), P1 rows E1.11–E1.19 of docs/qa/TRACKER.md: every numbered link (status line, Overview, readiness)
// opens a selection of the same number; filters hold their property row by row; holder filters split the catalog; combined filters are the
// intersection; search, sorting (empty values last) and pages are catalog-wide. Prints OK/FAIL lines and the failure count. Run from the server:
//   deploy/qa/compose.sh exec -T bulk-worker node --input-type=module < deploy/qa/probes/offers-filters.mjs
const base = 'http://stand:4318/api';
const tok = await fetch(`${base}/stand-issuer/token?locale=en`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'OWNER' }) }).then((r) => r.json());
const H = { authorization: `Bearer ${tok.token ?? tok.accessToken ?? tok.access_token}`, cookie: 'repracer_locale=en' };
const get = async (path) => { const r = await fetch(`${base}${path}`, { headers: H }); return { status: r.status, body: r.status === 200 ? await r.json() : await r.text() }; };
const worlds = (await get('/worlds')).body;
const page = async (w, params = {}) => {
  const q = new URLSearchParams({ offset: '0', limit: '50', ...params });
  const r = await get(`/worlds/${encodeURIComponent(w)}/products?${q}`);
  if (r.status !== 200) throw new Error(`products ${w} ${q}: ${r.status} ${String(r.body).slice(0, 200)}`);
  return r.body;
};
const total = async (w, params) => (await page(w, params)).counts.total;
const all = async (w, params = {}) => { const out = []; for (let off = 0; ; off += 50) { const p = await page(w, { ...params, offset: String(off) }); out.push(...p.rows); if (out.length >= p.counts.total || p.rows.length === 0) return { rows: out, total: p.counts.total }; } };
let fails = 0;
const check = (ok, text) => { if (!ok) fails += 1; console.log(`${ok ? 'OK  ' : 'FAIL'} ${text}`); };
const paramsOf = (target) => target[1] === 'filter' ? Object.fromEntries(new URLSearchParams(target[2])) : target[1] === 'attention' ? { attention: target[2] } : null;

for (const w of worlds) {
  const id = w.id;
  const workspaceTotal = await total(id, {});
  console.log(`\n== ${id}: ${workspaceTotal} offers`);
  // E1.11 / links: every numbered link → the selection of that number
  const links = [];
  const status = await get(`/worlds/${encodeURIComponent(id)}/status`);
  if (status.status === 200) {
    const a = status.body.attention;
    if (a) { links.push(['status-line attention', a.target, a.count]); for (const r of a.reasons ?? []) links.push([`status-line ${r.code}`, r.target, r.count]); }
  }
  const overview = await get(`/worlds/${encodeURIComponent(id)}/overview`);
  if (overview.status === 200) for (const it of [...overview.body.working, ...overview.body.risk.items, ...overview.body.action.items, ...(overview.body.action.worth ?? [])]) if (it?.target?.[0] === 'products' && typeof it.count === 'number') links.push([`overview «${it.text}»`, it.target, it.count]);
  const readiness = await get(`/worlds/${encodeURIComponent(id)}/readiness`);
  if (readiness.status === 200) for (const acc of readiness.body.accounts ?? []) for (const it of [...acc.blocks, ...acc.advice]) for (const l of it.links) if (l.target[0] === 'products') links.push([`readiness ${it.code}${l.label ? ' ' + l.label : ''}`, l.target, l.count ?? it.count]);
  for (const [name, target, count] of links) {
    const params = paramsOf(target);
    if (!params) continue;
    const got = await total(id, params);
    check(got === count, `${id} ${name}: link says ${count}, selection ${new URLSearchParams(params)} has ${got}`);
  }
  if (links.length === 0) console.log(`    (no numbered links to Offers)`);
  // E1.16: pairs — for each filter value, matching and non-matching counts
  const filters = { setup: ['NO_STRATEGY', 'NO_BOUNDS'], money: ['CLEARANCE', 'BELOW_BREAK_EVEN'], pricing: ['ON', 'OFF'], holder: ['SELF', 'OTHER', 'NONE', 'UNKNOWN', 'NO_DATA'],
    attention: ['ANY', 'NO_UNIT_COST', 'AUTOMATED_PRICING', 'CHANNEL_BOUNDS', 'NOT_BUYABLE', 'TURNED_OFF', 'BELOW_BREAK_EVEN'] };
  const counts = {};
  for (const [k, vs] of Object.entries(filters)) for (const v of vs) { counts[`${k}=${v}`] = await total(id, { [k]: v }); }
  console.log(`    filter counts: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  // E1.11 / E1.12 / E1.13 row truth: every row of a filter has the property, none of the rest has it
  const every = await all(id, { bb: '1' });
  const inFilter = async (params) => new Set((await all(id, params)).rows.map((r) => r.unit.writeScopeId));
  const truth = {
    'setup=NO_BOUNDS': (r) => r.minPriceMissing || r.maxPriceMissing,
    'money=CLEARANCE': (r) => r.clearance !== null,
  };
  for (const [key, has] of Object.entries(truth)) {
    const [k, v] = key.split('=');
    const set = await inFilter({ [k]: v });
    const wrongIn = every.rows.filter((r) => set.has(r.unit.writeScopeId) && !has(r)).length;
    const missed = every.rows.filter((r) => !set.has(r.unit.writeScopeId) && has(r)).length;
    check(wrongIn === 0 && missed === 0, `${id} ${key}: rows ${set.size}; in filter without the property ${wrongIn}; with the property outside ${missed}`);
  }
  // E1.13: holder partitions the catalog, and each row's holder kind matches its filter
  const holderSum = ['SELF', 'OTHER', 'NONE', 'UNKNOWN', 'NO_DATA'].reduce((s, v) => s + counts[`holder=${v}`], 0);
  check(holderSum === workspaceTotal, `${id} holder filters partition the catalog: ${holderSum} = ${workspaceTotal}`);
  for (const v of ['SELF', 'OTHER', 'UNKNOWN']) {
    const rows = (await all(id, { holder: v, bb: '1' })).rows;
    const bad = rows.filter((r) => r.buybox?.holder.kind !== v);
    const otherNamedNoSeller = v === 'OTHER' ? rows.filter((r) => !r.buybox?.seller).length : 0;
    check(bad.length === 0, `${id} holder=${v}: ${rows.length} rows, ${bad.length} with another holder kind${v === 'OTHER' ? `; without a seller name ${otherNamedNoSeller}` : ''}; texts ${[...new Set(rows.map((r) => r.buybox?.holder.text))].join(' / ') || '—'}`);
  }
  // E1.14: combined filter = intersection of single filters
  const sf = (await page(id)).filters.storefronts;
  for (const s of sf.slice(0, 3)) for (const [k, v] of [['pricing', 'ON'], ['attention', 'ANY'], ['pricing', 'OFF']]) {
    const a = await inFilter({ storefront: s.value }); const b = await inFilter({ [k]: v }); const both = await inFilter({ storefront: s.value, [k]: v });
    const inter = [...a].filter((x) => b.has(x));
    check(both.size === inter.length && inter.every((x) => both.has(x)), `${id} «${s.label}» × ${k}=${v}: combined ${both.size}, intersection ${inter.length}`);
  }
  // E1.17: search is catalog-wide — the last offer of the catalog is found by its SKU and by its name
  const last = every.rows[every.rows.length - 1];
  if (last) {
    for (const [what, q] of [['SKU', last.unit.externalUnitId], ['name', last.unit.name], ['channel id', last.unit.channelProductRef]]) {
      if (!q) { console.log(`    search by ${what}: the row has no ${what}`); continue; }
      const found = await inFilter({ q: String(q).slice(0, 100) });
      check(found.has(last.unit.writeScopeId), `${id} search by ${what} «${q}» finds the last offer of the catalog (rows ${found.size})`);
    }
  }
  // E1.18: sorting is catalog-wide, empty values last
  for (const key of ['price', 'gap', 'share', 'holder']) for (const dir of ['asc', 'desc']) {
    const rows = (await all(id, { sort: key, dir, bb: '1' })).rows;
    const val = (r) => key === 'price' ? r.buybox?.priceMinor : key === 'gap' ? r.buybox?.gapMinor : key === 'share' ? r.buybox?.shareBp : r.buybox?.holder.kind;
    const vals = rows.map(val);
    const firstEmpty = vals.findIndex((x) => x === null || x === undefined);
    const emptiesLast = firstEmpty === -1 || vals.slice(firstEmpty).every((x) => x === null || x === undefined);
    const nums = vals.filter((x) => typeof x === 'number');
    const ordered = nums.every((x, i) => i === 0 || (dir === 'asc' ? nums[i - 1] <= x : nums[i - 1] >= x));
    check(rows.length === workspaceTotal && emptiesLast && (key === 'holder' || ordered), `${id} sort ${key} ${dir}: rows ${rows.length}, ordered ${key === 'holder' ? 'n/a' : ordered}, empty last ${emptiesLast}`);
  }
  // E1.19: pagination
  const p1 = await page(id, { limit: '10' });
  const lastOffset = Math.max(0, Math.floor((p1.counts.total - 1) / 10) * 10);
  const pl = await page(id, { limit: '10', offset: String(lastOffset) });
  const beyond = await get(`/worlds/${encodeURIComponent(id)}/products?offset=${p1.counts.total + 50}&limit=10`);
  const ids = new Set(); for (let off = 0; off < p1.counts.total; off += 10) for (const r of (await page(id, { limit: '10', offset: String(off) })).rows) ids.add(r.unit.writeScopeId);
  check(ids.size === p1.counts.total && pl.rows.length === p1.counts.total - lastOffset,
    `${id} pagination by 10: distinct rows over pages ${ids.size} = total ${p1.counts.total}; last page ${pl.rows.length}; beyond the end → ${beyond.status} ${beyond.status === 200 ? `rows ${beyond.body.rows.length}, offset ${beyond.body.page?.offset ?? beyond.body.offset ?? '?'}` : ''}`);
}
console.log(`\nfailures: ${fails}`);
