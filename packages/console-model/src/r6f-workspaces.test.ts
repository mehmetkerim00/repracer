import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { statusLineView, type AttentionCounts, type StatusLineInput } from './status-line.ts';
import { workspaceStatusRow } from './workspaces.ts';

/**
 * Шаг R6f (трек R, спецификация R6): All workspaces — список, строка на пространство: имя, Shadow/Live, остановки, внимание, свежесть
 * данных, роль. Части строки — те же числа и слова, что строка состояния этого пространства (`statusLineView`): список не считает
 * их по-своему. Ожидания — из спецификации и строки состояния, данные синтетические
 */
const en = messagesFor('en');
const NOW = '2026-12-20T12:00:00.000Z';
const NONE: AttentionCounts = { any: 0, byReason: { NO_UNIT_COST: 0, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } };
const acc = (id: string, writeMode: 'SHADOW' | 'LIVE', marketplaces = ['ATVPDKIKX0DER'], channel = 'AMAZON') => ({ channelAccountId: id, channel, marketplaces, authStatus: 'ACTIVE', writeMode });
const input = (over: Partial<StatusLineInput> = {}): StatusLineInput => ({
  worldId: 'w', now: NOW, accounts: [acc('a1', 'SHADOW')], tenantStop: null, activeStops: 0, freshness: [], attention: NONE, ...over,
});
const ago = (seconds: number) => new Date(Date.parse(NOW) - seconds * 1000).toISOString();

test('step R6f (track R): a workspace row is its status line — mode, stops, offers that need you and the oldest competitor data, with the same links', () => {
  const i = input({
    accounts: [acc('a1', 'SHADOW'), acc('a2', 'SHADOW', ['WALMART_US'], 'WALMART')],
    activeStops: 2,
    attention: { any: 3, byReason: { ...NONE.byReason, NO_UNIT_COST: 2, TURNED_OFF: 1 } },
    freshness: [{ channelAccountId: 'a1', counted: 4, unread: 0, oldestAt: ago(5 * 60) }, { channelAccountId: 'a2', counted: 2, unread: 0, oldestAt: ago(2 * 3600) }],
  });
  const view = statusLineView(i, en);
  const row = workspaceStatusRow(view, en);
  // Тень — словами записи аккаунта строки состояния (как сводка телефона), остальное — как строка состояния
  assert.deepEqual([row.mode.text, row.mode.tone, row.mode.target.join('/')], ['Shadow mode · nothing is sent', 'shadow', 'shadow']);
  assert.deepEqual([row.stops.count, row.stops.text, row.stops.tone, row.stops.target.join('/')], [2, '2 active stops', 'stop', 'stop']);
  assert.deepEqual([row.attention.count, row.attention.text, row.attention.tone, row.attention.target.join('/')], [3, '3 offers need you', 'warn', 'products/attention/ANY']);
  // Свежесть — самые старые данные среди аккаунтов (у walmart.com — 2 ч), с названием аккаунта и ссылкой на Channels
  assert.deepEqual([row.data?.levelText, row.data?.text, row.data?.tone, row.data?.target.join('/')],
    ['Stale data', 'walmart.com · oldest reading 2 h', 'warn', 'channels']);
});

test('step R6f (track R): sending, stopped and nothing connected read as the status line; no competitor data — no data part', () => {
  const sending = workspaceStatusRow(statusLineView(input({ accounts: [acc('a1', 'LIVE')] }), en), en);
  assert.deepEqual([sending.mode.text, sending.mode.tone, sending.data], ['Sending prices', 'ok', null]);
  assert.deepEqual([sending.stops.text, sending.stops.tone, sending.attention.text, sending.attention.tone], ['No active stops', 'off', 'No offers need you', 'off']);
  const stopped = workspaceStatusRow(statusLineView(input({ accounts: [acc('a1', 'LIVE')], tenantStop: { by: 'Jamie Lee', stoppedAt: '2026-12-20T09:00:00.000Z' }, activeStops: 1 }), en), en);
  assert.match(stopped.mode.text, /^Repricing stopped by Jamie Lee since /);
  assert.equal(stopped.mode.tone, 'stop');
  const none = workspaceStatusRow(statusLineView(input({ accounts: [] }), en), en);
  assert.deepEqual([none.mode.text, none.mode.target.join('/')], ['No channel account connected', 'channels']);
  // Предложение без единого чтения — устаревшие данные, как у строки состояния
  const unread = workspaceStatusRow(statusLineView(input({ freshness: [{ channelAccountId: 'a1', counted: 3, unread: 3, oldestAt: null }] }), en), en);
  assert.deepEqual([unread.data?.levelText, unread.data?.text], ['Stale data', 'amazon.com · 3 offers not read yet']);
});

test('step R6f (track R): the list header names the six parts of the spec in every language', () => {
  for (const l of LOCALES) {
    const c = messagesFor(l).ui.app.worldColumns;
    const words = [c.workspace, c.prices, c.stops, c.attention, c.data, c.role];
    assert.equal(new Set(words).size, 6, `${l}: six distinct column names — ${words.join(' | ')}`);
    assert.ok(words.every((w) => typeof w === 'string' && w.trim().length > 0), `${l}: no empty column name`);
  }
  const c = en.ui.app.worldColumns;
  assert.deepEqual([c.workspace, c.prices, c.stops, c.attention, c.data, c.role], ['Workspace', 'Prices', 'Stops', 'Needs you', 'Competitor data', 'Your role']);
});
