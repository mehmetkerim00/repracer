import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { bulkJobView } from './jobs.ts';
import { stockExportRows } from './screen-export.ts';
import { stockView, syncPreview } from './stock.ts';

/**
 * Шаг 223 (D-09, вариант Б): «нет записи» и «посчитано ноль» не путаются и у пространства С источником. Товар, о котором источник остатков
 * ничего не прислал, на Inventory — «—» и пилюля «no stock figure», в выгрузке — пустые ячейки, в превью синхронизации — «ничего не
 * отправляется», а не «0 to publish»; итог включения называет, сколько таких. Данные синтетические
 */

const en = messagesFor('en');
const NOW = '2026-12-20T12:00:00.000Z';
const world = {
  id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb' }, people: {},
  accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'] }],
  state: { scopes: [], writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], halts: [], stops: [], distrusts: [],
    members: [{ membershipId: 'mb', role: 'OWNER' }], offerChannelPricing: [], pricingHealth: [], listingStatus: [] },
} as never;
const unit = (published: number | null) => ({
  writeScopeId: `ws-${published}`, channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], syncEnabled: true, published,
  allocation: { bufferUnits: 2, maxQuantity: null, minQuantityToList: 0 }, sent: null, confirmed: null, divergence: null, sideEffects: { requiresAck: false, acknowledged: false, text: null },
});
const product = (sku: string, onHand: number | null) => ({
  productId: `p-${sku}`, sku, title: `Item ${sku}`, color: null, gtin: null, onHand, reserved: 0, available: onHand, channels: [unit(onHand === null ? null : Math.max(0, onHand - 2))],
});
const items = [product('many', 9), product('zero', 0), product('silent', null)];
const page = { items, total: items.length, summary: { products: 3, withStock: 1, synced: 3, pendingWrites: 0, diverged: 0, openReservations: 0 } };
const SOURCE = { stockSourceId: 's1', name: 'Warehouse', mode: 'INTERNAL_POOL', status: 'ACTIVE', products: 2, hasKey: false };

test('step 223: a product the source says nothing about shows «—», a counted zero shows 0 — on one page', () => {
  const v = stockView(world, page as never, { offset: 0, limit: 50 }, [SOURCE] as never, en);
  assert.deepEqual(v.rows.map((r) => [r.sku, r.counts.onHand, r.counts.reserved, r.counts.available]),
    [['many', '9', '0', '9'], ['zero', '0', '0', '0'], ['silent', '—', '—', '—']]);
  const cells = v.rows.map((r) => r.channels[0]!);
  assert.deepEqual(cells.map((c) => [c.state, c.statusText, c.toPublishText]), [
    ['idle', 'nothing sent yet', '7 to publish = 9 available − buffer 2'],
    ['idle', 'nothing sent yet', '0 to publish = 0 available − buffer 2'],
    ['unknown', 'no stock figure', null],
  ], 'the silent product is not «0 to publish»');
  assert.match(cells[2]!.detailText, /no figure from your stock source — nothing is sent/);
  assert.ok(v.legend.some((l) => l.startsWith('No stock figure — ')), 'what the state means is said once above the table');
});

test('step 223 [Р-229]: the Inventory export leaves the cells of the silent product empty and keeps the counted zero', () => {
  const rows = stockExportRows(en, items as never);
  assert.deepEqual(rows.map((r) => [r[1], r[5], r[6], r[7]]), [['many', '9', '0', '9'], ['zero', '0', '0', '0'], ['silent', '', '', '']]);
  assert.match(rows[2]![9]!, /published -, sent -, confirmed -$/);
});

test('step 223: the preview before enabling says nothing is sent for the silent product and does not count it', () => {
  const rows = items.map((r) => ({ label: r.title, available: r.available }));
  const p = syncPreview(rows, { buffer: '2', maxQuantity: '', minToList: '0' }, en)!;
  assert.deepEqual(p.lines, ['Item many: 7 to publish = 9 available − buffer 2', 'Item zero: 0 to publish = 0 available − buffer 2', 'Item silent: no figure from your stock source — nothing is sent']);
  assert.equal(p.summary, 'On this page: 2 products would publish 7 pieces. 1 product has no figure from your stock source: nothing is sent for it.');
});

test('step 223: the outcome of enabling names the offers without a figure — in every language; none — no extra sentence', () => {
  const job = (withoutFigure: number) => ({
    jobId: 'j', kind: 'STOCK_SYNC_ENABLE', status: 'SUCCEEDED', params: {}, totalItems: 3, doneItems: 3, phase: null, attempts: 1, errorCode: null, createdAt: NOW, startedAt: NOW, finishedAt: NOW,
    createdByMembershipId: 'mb', createdWithMfa: true, result: { scopes: 3, created: 3, awaitingAck: 0, writes: 2, withoutFigure }, artifactName: null, artifactBytes: null, artifactSha256: null,
  }) as never;
  assert.match(bulkJobView(job(1), en).headline, /Stock updates to send: 2\. Nothing is sent for 1 of them: your stock source has no figure for that product\.$/);
  assert.match(bulkJobView(job(0), en).headline, /Stock updates to send: 2\.$/);
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    assert.ok(bulkJobView(job(2), m).headline.endsWith(m.ui.stock.enable.doneWithoutFigure(2)), locale);
    assert.ok(m.ui.stock.enable.noSource.length > 20 && m.ui.stock.channel.states.unknown.length > 5, locale);
  }
});
