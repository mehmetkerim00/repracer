import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InMemoryStockStore } from '@repracer/stock-sync';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { stockView } from './stock.ts';

/**
 * Шаг R7 (решение владельца 2026-12-20, рядом с B.18 трекера): у каждого источника остатков на Inventory видно, когда он назвал число в
 * последний раз, — «Last stock figure: 5 min ago», а у молчащего — «No figures yet». Данные синтетические
 */

const NOW = '2026-12-20T12:00:00.000Z';
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
const world = {
  id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb' }, people: {}, accounts: [],
  state: { scopes: [], writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], halts: [], stops: [], distrusts: [],
    members: [{ membershipId: 'mb', role: 'OWNER' }], offerChannelPricing: [], pricingHealth: [], listingStatus: [] },
} as never;
const page = { items: [], total: 0, summary: { products: 0, withStock: 0, synced: 0, pendingWrites: 0, diverged: 0, openReservations: 0 } } as never;
const source = (name: string, lastFigureAt: string | null, products: number) =>
  ({ stockSourceId: name, name, mode: 'INTERNAL_POOL', status: 'ACTIVE', createdAt: ago(10_000), products, lastFigureAt, hasKey: false });
const texts = (locale: (typeof LOCALES)[number], sources: ReadonlyArray<ReturnType<typeof source>>) =>
  stockView(world, page, { offset: 0, limit: 50 }, sources as never, messagesFor(locale)).sources.map((s) => s.figureText);

test('step R7 (Inventory): every stock source says how long ago it named a figure; a source that named none — «No figures yet»', () => {
  assert.deepEqual(texts('en', [source('file', ago(5), 2), source('system', ago(190), 1), source('old', ago(5 * 1440), 3), source('now', ago(0), 1), source('silent', null, 0)]),
    ['Last stock figure: 5 min ago', 'Last stock figure: 3 h ago', 'Last stock figure: 5 days ago', 'Last stock figure: just now', 'No figures yet']);
  // Часы системы продавца спешат: число «из будущего» — «just now», а не отрицательное время
  assert.deepEqual(texts('en', [source('ahead', ago(-30), 1)]), ['Last stock figure: just now']);
  // На каждом языке — свои слова, и время, и «нет чисел» различимы
  const seen = LOCALES.map((l) => texts(l, [source('file', ago(5), 2), source('silent', null, 0)]));
  for (const [at, none] of seen) { assert.match(at!, /\b5\b/); assert.ok(none!.length > 5 && none !== at); }
  assert.equal(new Set(seen.map((x) => x.join('|'))).size, LOCALES.length, JSON.stringify(seen));
});

test('step R7 (Inventory): in memory, as in the database — a file names a figure when it is applied, a counted zero included; a system — by the «as of» of its figure', async () => {
  let clock = ago(600);
  const store = new InMemoryStockStore([{ productId: 'p-1', channelAccountId: 'a', sku: 'S-1' }, { productId: 'p-2', channelAccountId: 'a', sku: 'S-2' }] as never, { now: () => clock });
  const actor = { membershipId: 'm', userId: 'u', mfa: true };
  const create = async (mode: 'INTERNAL_POOL' | 'INBOUND_API') => (await store.createStockSource('t', { mode, name: mode }, actor) as { stockSourceId: string }).stockSourceId;
  const [file, system] = [await create('INTERNAL_POOL'), await create('INBOUND_API')];
  const last = async () => (await store.stockSources()).map((s) => [s.products, s.lastFigureAt]);
  assert.deepEqual(await last(), [[0, null], [0, null]], 'no figures yet');
  clock = ago(120);
  await store.importStock('t', file, [{ sku: 'S-1', quantity: 0 }], actor);
  await store.inboundStock('t', system, [{ sku: 'S-2', quantity: 4, asOf: ago(45) }] as never);
  assert.deepEqual(await last(), [[1, ago(120)], [1, ago(45)]]);
  clock = ago(10);
  await store.applyStockImport('t', file, { rows: [{ productId: 'p-2', quantity: 7, expectedOnHand: null }] } as never, actor);
  assert.deepEqual(await last(), [[2, ago(10)], [1, ago(45)]]);
});
