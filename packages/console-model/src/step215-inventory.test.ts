import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { stockExportRows } from './screen-export.ts';
import { stockView } from './stock.ts';

/**
 * Шаг 215 (D-09, решение владельца — вариант А): у пространства без источника остатков Inventory не показывает таблицу нулей. Источника нет —
 * чисел нет: физический остаток, резервации и доступное — «—», а не 0, и экран говорит, что источника нет. «Нет записи» и «посчитано ноль»
 * не путаются. API не меняется (страница остатков по-прежнему отдаёт 0 у товара без записи) — правило стоит в модели экрана и в выгрузке:
 * что видишь, то и выгружаешь [Р-229]. Вариант Б (различать товар без записи при источнике) — в отложенном. Данные синтетические
 */

const en = messagesFor('en');
const NOW = '2026-12-16T12:00:00.000Z';

function world() {
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb' }, people: {},
    accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'] }],
    state: { scopes: [], writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], halts: [], stops: [], distrusts: [],
      members: [{ membershipId: 'mb', role: 'OWNER' }], offerChannelPricing: [], pricingHealth: [], listingStatus: [] },
  } as never;
}
const product = (sku: string, onHand: number, reserved: number) => ({
  productId: `p-${sku}`, sku, title: `Item ${sku}`, color: null, gtin: null, onHand, reserved, available: onHand - reserved, channels: [],
});
const items = [product('a', 0, 0), product('b', 0, 0)];
const page = { items, total: items.length, summary: { products: items.length, withStock: 0, synced: 0, pendingWrites: 0, diverged: 0, openReservations: 0 } };
const SOURCE = { stockSourceId: 's1', name: 'Warehouse', mode: 'INTERNAL_POOL', products: 2, hasKey: false };
const counts = (v: ReturnType<typeof stockView>) => v.rows.map((r) => [r.sku, r.counts.onHand, r.counts.reserved, r.counts.available]);

test('step 215 (D-09): a workspace without a stock source shows «—» for on hand, reserved and available — not a table of zeros', () => {
  const v = stockView(world(), page as never, { offset: 0, limit: 50 }, [], en);
  assert.equal(v.noSource, true, 'the view knows the workspace has no stock source');
  assert.deepEqual(counts(v), [['a', '—', '—', '—'], ['b', '—', '—', '—']], 'no source — no figures, not 0');
  // Контроль: с источником ноль — настоящий ноль, он виден числом
  const withSource = stockView(world(), page as never, { offset: 0, limit: 50 }, [SOURCE] as never, en);
  assert.equal(withSource.noSource, false);
  assert.deepEqual(counts(withSource), [['a', '0', '0', '0'], ['b', '0', '0', '0']], 'with a source, a counted zero is shown as 0');
});

test('step 215 (D-09): the empty state names the missing source on every language', () => {
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const v = stockView(world(), page as never, { offset: 0, limit: 50 }, [], m);
    // Пустое состояние — прежний текст экрана «нет остатков, подключите источник — числа появятся здесь»: теперь он правда, чисел в таблице нет
    assert.equal(v.emptyText, m.ui.onboarding.empty.stock, `${locale}: the empty state says there is no stock source yet`);
  }
  assert.equal(stockView(world(), page as never, { offset: 0, limit: 50 }, [SOURCE] as never, en).emptyText, null, 'with a source — no empty state');
});

test('step 215 (D-09) [Р-229]: the Inventory export of a workspace without a source leaves on hand, reserved and available empty — as the screen', () => {
  const header = ['product_id', 'sku', 'product', 'color', 'gtin', 'on_hand', 'reserved', 'available'];
  const cells = (rows: string[][]) => rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
  assert.deepEqual(cells(stockExportRows(en, items as never, { noSource: true })).map((r) => [r.sku, r.on_hand, r.reserved, r.available]),
    [['a', '', '', ''], ['b', '', '', '']], 'no source — empty cells, not 0');
  assert.deepEqual(cells(stockExportRows(en, items as never)).map((r) => [r.sku, r.on_hand, r.reserved, r.available]),
    [['a', '0', '0', '0'], ['b', '0', '0', '0']], 'with a source — the counted zero');
});
