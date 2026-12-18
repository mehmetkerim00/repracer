import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { onboardingView } from './onboarding.ts';
import * as readiness from './readiness.ts';

/**
 * Шаг R5.2 (трек R, разбор владельца 2026-12-18: пункт 11 «до демо» и пункты 7–10). Ожидания — из разбора; данные синтетические.
 *  10. «Next step» на Shadow mode — только шаг пути цен; источник остатков для пилота не нужен — его шаг ведёт Inventory.
 *  11. «Not yet» чеклиста — нейтральная пилюля, когда бой держит только то, что закрываем мы (продавцу делать нечего); янтарная — когда
 *      держит то, что требует продавца (доступ, рамки Amazon, роль, второй фактор): янтарный — «нужно ваше действие», красный — только
 *      стоп или блок по ошибке или риску (спека 1.2, решение владельца 2026-12-19).
 */
const en = messagesFor('en');
const step = (s: string, done: boolean) => ({ step: s, doneCount: done ? 1 : 0, totalCount: 1, done, awaiting: false });
const path = (p: 'STOCK' | 'STOCK_AND_PRICING') => ({ scopeWriteScopeIds: null, path: p, startedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' }) as never;
const view = (p: 'STOCK' | 'STOCK_AND_PRICING', steps: Array<[string, boolean]>, m = en) =>
  onboardingView({ id: 'w', demo: false, viewer: { role: 'OWNER' } } as never, path(p), steps.map(([s, d]) => step(s, d)) as never, [], m);

test('step R5.2, item 10: the stock source is not «Next step» on Shadow mode — the pricing path gives it, Inventory takes the stock step', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    // Демо: цены включены, источника остатков нет — на Shadow mode следующего шага нет, на Inventory — подключить источник
    const demo = view('STOCK_AND_PRICING', [['TENANT', true], ['CHANNEL', true], ['STOCK_SOURCE', false], ['STOCK_SYNC', false], ['COSTS', true], ['BOUNDS', true], ['STRATEGY', true], ['ENABLE', true]], m);
    assert.equal(demo.next.pricing, null, `${l}: nothing left on the pricing path — no «Next step» on Shadow mode`);
    assert.equal(demo.next.stock?.title, m.ui.onboarding.next.todo.STOCK_SOURCE, `${l}: Inventory says to connect a stock source`);
    assert.deepEqual(demo.next.stock?.goTo?.screen, 'inventory');
    // Цены ещё не настроены — Shadow mode ведёт к себестоимости, а не к остаткам, которые идут в пути раньше
    const early = view('STOCK_AND_PRICING', [['TENANT', true], ['CHANNEL', true], ['STOCK_SOURCE', false], ['STOCK_SYNC', false], ['COSTS', false], ['BOUNDS', false], ['STRATEGY', false], ['ENABLE', false]], m);
    assert.equal(early.next.pricing?.title, m.ui.onboarding.next.todo.COSTS, `${l}: the first open pricing step`);
    assert.equal(early.next.stock?.title, m.ui.onboarding.next.todo.STOCK_SOURCE);
    // Путь только остатков — Shadow mode его шагов не показывает; канал не подключён — общий первый шаг обоим
    assert.equal(view('STOCK', [['TENANT', true], ['CHANNEL', true], ['STOCK_SOURCE', false], ['STOCK_SYNC', false]], m).next.pricing, null, `${l}: the stock-only path`);
    const noChannel = view('STOCK_AND_PRICING', [['TENANT', true], ['CHANNEL', false], ['STOCK_SOURCE', false], ['STOCK_SYNC', false], ['COSTS', false], ['BOUNDS', false], ['STRATEGY', false], ['ENABLE', false]], m);
    assert.equal(noChannel.next.pricing?.title, m.ui.onboarding.next.todo.CHANNEL ?? m.ui.onboarding.steps.CHANNEL, `${l}: connect the channel first`);
  }
});

test('step R5.2, item 11: «Not yet» is neutral when only our side holds the switch; amber when the seller has to act — never red', () => {
  const tone = (readiness as unknown as { readinessTone?: (r: { blocks: Array<{ code: string }>; advice: unknown[] }) => string }).readinessTone;
  assert.equal(typeof tone, 'function', 'the checklist tone is the model’s rule, one place for the screen');
  const of = (codes: string[], advice = 0) => tone!({ blocks: codes.map((code) => ({ code })), advice: Array.from({ length: advice }) });
  assert.equal(of(['PROPERTY_UNKNOWN']), 'off', 'the storefront property — we confirm it, nothing is needed from the seller');
  assert.equal(of(['LIVE_WRITES_FORBIDDEN']), 'off', 'an environment that never sends prices — not the seller’s doing');
  assert.equal(of(['PROPERTY_UNKNOWN', 'LIVE_WRITES_FORBIDDEN']), 'off');
  for (const code of ['NO_ACCESS', 'BOUNDS_UNREAD', 'ROLE', 'SECOND_FACTOR']) {
    assert.equal(of(['PROPERTY_UNKNOWN', code]), 'warn', `${code}: the seller has to act — amber, «needs your action»`);
    assert.equal(of([code]), 'warn', `${code} alone`);
  }
  assert.deepEqual([of([], 2), of([])], ['warn', 'ok'], 'advice and ready — as before');
});
