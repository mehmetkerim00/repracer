import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { onboardingView } from './onboarding.ts';

/**
 * Шаг R7 (трек R, решение владельца 2026-12-21, п. 1): запись остатков выключена владельцем — у пилота ни у одного аккаунта нет
 * подтверждения записи количества [Р-202], и сервис меняет только цены. Тогда на Inventory не янтарная карточка «Next step: switch on
 * stock synchronization · Waiting for your decision», а нейтральная строка «Stock synchronization is off for now — we change prices
 * only.» Данные синтетические.
 */
const en = messagesFor('en');
const step = (s: string, done: boolean) => ({ step: s, doneCount: done ? 1 : 0, totalCount: 1, done, awaiting: false });
const path = (p: 'STOCK' | 'STOCK_AND_PRICING') => ({ scopeWriteScopeIds: null, path: p, startedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' }) as never;
// Источник остатков подключён и назвал числа, синхронизация не включена; путь цен пройден
const SOURCE_DONE: Array<[string, boolean]> = [['TENANT', true], ['CHANNEL', true], ['STOCK_SOURCE', true], ['STOCK_SYNC', false], ['COSTS', true], ['BOUNDS', true], ['STRATEGY', true], ['ENABLE', true]];
const view = (p: 'STOCK' | 'STOCK_AND_PRICING', pending: number, writesOn: number | undefined, m = en, steps = SOURCE_DONE) =>
  (onboardingView as (...a: unknown[]) => ReturnType<typeof onboardingView>)(
    { id: 'w', demo: false, viewer: { role: 'OWNER' } }, path(p), steps.map(([s, d]) => step(s, d)), [], m, pending, ...(writesOn === undefined ? [] : [writesOn]));
const offOf = (v: ReturnType<typeof onboardingView>) => (v.next as { stockOff?: string | null }).stockOff ?? null;

test('step R7, owner 2026-12-21: quantity writes off on every account — Inventory says so in one neutral line, not «Waiting for your decision»', () => {
  assert.equal(en.ui.onboarding.next.stockOff, 'Stock synchronization is off for now — we change prices only.', 'the owner’s words');
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const off = view('STOCK_AND_PRICING', 1, 0, m);
    assert.equal(off.next.stock, null, `${l}: no next-step card for stock — nothing waits for a decision`);
    assert.equal(offOf(off), m.ui.onboarding.next.stockOff, `${l}: the neutral line`);
    assert.ok(m.ui.onboarding.next.stockOff.length > 0, `${l}: the line is translated`);
    if (l !== 'en') assert.notEqual(m.ui.onboarding.next.stockOff, en.ui.onboarding.next.stockOff, `${l}: not the English text`);
  }
});

test('step R7, owner 2026-12-21: the card stays where it is true — writes on somewhere, the stock-only path, no source yet, writes unknown', () => {
  // Демо: запись количества amazon.com подтверждена, 12 из 38 уже синхронизируются — синхронизация не «выключена»
  const partly = view('STOCK_AND_PRICING', 2, 1);
  assert.equal(partly.next.stock?.title, en.ui.onboarding.next.todo.STOCK_SYNC);
  assert.equal(partly.next.stock?.waitsForOwner, true, 'some accounts still wait for the owner’s confirmation');
  assert.equal(offOf(partly), null);
  // Путь только остатков: продавец выбрал остатки, «we change prices only» было бы неправдой
  const stockOnly = view('STOCK', 1, 0, en, [['TENANT', true], ['CHANNEL', true], ['STOCK_SOURCE', true], ['STOCK_SYNC', false]]);
  assert.equal(stockOnly.next.stock?.waitsForOwner, true, 'the stock-only path waits for the owner, as before');
  assert.equal(offOf(stockOnly), null);
  // Источника ещё нет — шаг источника, как в R6c; строка — только о синхронизации
  const noSource = view('STOCK_AND_PRICING', 1, 0, en, SOURCE_DONE.map(([s, d]) => [s, s === 'STOCK_SOURCE' ? false : d] as [string, boolean]));
  assert.equal(noSource.next.stock?.title, en.ui.onboarding.next.todo.STOCK_SOURCE);
  assert.equal(offOf(noSource), null);
  // Число подтверждённых аккаунтов не передано — прежнее поведение
  assert.equal(view('STOCK_AND_PRICING', 1, undefined).next.stock?.waitsForOwner, true);
  assert.equal(offOf(view('STOCK_AND_PRICING', 1, undefined)), null);
});
