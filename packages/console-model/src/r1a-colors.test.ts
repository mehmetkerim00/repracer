import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messagesFor } from './i18n/index.ts';
import { enabledCell } from './products.ts';
import { PRICE_STATUS_TONE } from './statuses.ts';
import { statusLineView, type StatusLineInput } from './status-line.ts';
import type { ConsoleScope } from './world.ts';

/**
 * Шаг R1a (трек R, спека 1.2, утверждено владельцем 15.12.2026): у каждого цвета одно значение. Тень — нейтральная пилюля с глазом
 * («ничего не отправляется» — не повод действовать), янтарный — только «нужно ваше действие», красный — только остановка, блок, ошибка.
 * До шага тень была янтарной в трёх местах модели: строка состояния, статус Offers и статус цены «Held in shadow mode» (Protections,
 * журнал решений, квитанция). Тон тени — свой (`shadow`), отличный и от внимания, и от «выключено»
 */

const en = messagesFor('en');
const NOW = '2026-12-15T12:00:00.000Z';
const acc = (id: string, writeMode: 'SHADOW' | 'LIVE') => ({ channelAccountId: id, channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], authStatus: 'ACTIVE', writeMode });
const input = (accounts: StatusLineInput['accounts']): StatusLineInput => ({
  worldId: 'w', now: NOW, accounts, tenantStop: null, activeStops: 0, freshness: [],
  attention: { any: 0, byReason: { NO_UNIT_COST: 0, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } },
});

test('step R1a: shadow mode on the status line is the shadow tone, never the attention (amber) tone', () => {
  const all = statusLineView(input([acc('a1', 'SHADOW'), acc('a2', 'SHADOW')]), en).mode;
  assert.deepEqual([all.kind, all.tone], ['SHADOW', 'shadow']);
  // Часть аккаунтов в тени: действия от продавца не требуется — тоже не янтарный
  const mixed = statusLineView(input([acc('a1', 'LIVE'), acc('a2', 'SHADOW')]), en).mode;
  assert.deepEqual([mixed.kind, mixed.tone], ['MIXED', 'shadow']);
});

test('step R1a: an Offers row in shadow mode is «On · shadow» (R3b) in the shadow tone; a live row stays «On» in the ok tone', () => {
  const scope = { status: 'ACTIVE', pricingMode: 'ENGINE', priceStop: null, channelDistrust: null, channelHalt: null, strategy: null } as unknown as ConsoleScope;
  const shadow = enabledCell(scope, en, undefined, true);
  // Шаг R3b (решение владельца — вариант а): короткая пилюля «On · shadow»; пояснение — подсказкой
  assert.deepEqual([shadow.label, shadow.tone], ['On · shadow', 'shadow']);
  const live = enabledCell(scope, en, undefined, false);
  assert.deepEqual([live.label, live.tone], ['On', 'ok']);
});

test('step R1a: «Held in shadow mode» (Protections, the decision journal, the receipt) is the shadow tone; amber stays for nothing here', () => {
  assert.equal(PRICE_STATUS_TONE.HELD_IN_SHADOW, 'shadow');
  // Остальные статусы — прежние: красный — отказ, нейтральный — без изменения и блок, зелёный — одобрено к отправке
  assert.deepEqual({ ...PRICE_STATUS_TONE, HELD_IN_SHADOW: null },
    { APPROVED_LIVE: 'ok', HELD_IN_SHADOW: null, NO_CHANGE: 'off', ADJUSTED_TO_LIMIT: 'progress', REJECTED: 'stop', BLOCKED: 'off' });
  assert.ok(!Object.values(PRICE_STATUS_TONE).includes('warn'), 'no price status is amber: none of them asks the seller to act');
});

test('step R1a: a write held by shadow mode — in Price changes, on the Inventory channel row and as the receipt tone — is the shadow tone, not amber', async () => {
  const feed = await import('./price-feed.ts') as unknown as { FEED_STATUS_TONE?: Readonly<Record<string, string>> };
  assert.equal(feed.FEED_STATUS_TONE?.SHADOW_HELD, 'shadow', 'Price changes: «Held by shadow mode»');
  const { channelCell } = await import('./stock.ts');
  const row = {
    writeScopeId: 'ws-1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], syncEnabled: true, published: 7, allocation: null,
    sideEffects: { requiresAck: false, acknowledged: true }, sent: { status: 'SHADOW_HELD', quantity: 7, at: NOW }, confirmed: null, divergence: null,
  } as unknown as Parameters<typeof channelCell>[0];
  const cell = channelCell(row, en);
  assert.deepEqual([cell.state, cell.tone], ['shadow', 'shadow'], 'Inventory: the channel row held by shadow mode');
  const trace = await import('./trace.ts') as unknown as { traceTone?: (lastWriteStatus: string | null, outcome: string) => string };
  assert.equal(trace.traceTone?.('SHADOW_HELD', 'APPROVED'), 'shadow', 'the receipt: a price held by shadow mode');
  assert.equal(trace.traceTone?.('APPLIED', 'APPROVED'), 'ok');
  assert.equal(trace.traceTone?.(null, 'REJECTED'), 'stop');
});
