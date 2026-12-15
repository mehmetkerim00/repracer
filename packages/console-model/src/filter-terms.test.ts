import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ATTENTION_FILTERS } from '@repracer/pricing-pipeline/store';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { statusLineView } from './status-line.ts';

const en = messagesFor('en');

/**
 * Шаг 197 (наблюдение Мердана #18, P2): утверждённые названия фильтров «требует внимания» — таблица #18 передачи QA от 12 декабря.
 * «Turned off» не меняется, пока нет решения (объяснение — docs/qa/DECISIONS.md, #18a). Одно понятие — одно слово: строка состояния и Overview
 * называют причину теми же словами, что пункт фильтра Offers, куда ведёт их ссылка
 */
const APPROVED = {
  ANY: 'All issues',
  NO_UNIT_COST: 'Missing cost or fees',
  AUTOMATED_PRICING: 'Amazon Automate Pricing on',
  CHANNEL_BOUNDS: 'Amazon price limits unknown',
  NOT_BUYABLE: 'Unavailable for purchase',
  TURNED_OFF: 'Turned off',
  // Шаг 216 (решение владельца 2026-12-16): цена ниже безубыточности — причина строки состояния; слово — то же, что у фильтра Money
  BELOW_BREAK_EVEN: 'Below break-even',
} as const;

test('step 197 (#18): the attention filter of Offers uses the approved terms', () => {
  assert.deepEqual({ ...en.ui.products.filters.attentionValues }, APPROVED);
});

test('step 197 (#18): the status line names each reason with the same words as the filter its link opens', () => {
  const byReason = { NO_UNIT_COST: 2, AUTOMATED_PRICING: 1, CHANNEL_BOUNDS: 2, NOT_BUYABLE: 1, TURNED_OFF: 1, BELOW_BREAK_EVEN: 1 };
  const reasons = statusLineView({
    worldId: 'w', now: '2026-12-13T12:00:00Z', accounts: [], freshness: [], activeStops: 0, tenantStop: null, attention: { any: 7, byReason },
  } as never, en).attention.reasons;
  // Строка состояния — строчными после числа, слово «Amazon» — с прописной; одно понятие — одно слово с фильтром
  const same = reasons.filter((r) => r.text.toLowerCase() === `${r.count} ${APPROVED[r.code]}`.toLowerCase()).map((r) => r.code);
  assert.deepEqual(same, reasons.map((r) => r.code), `status line reasons: ${reasons.map((r) => r.text).join(' | ')}`);
});

test('step 197 (#18): every language has its own words for every attention filter and reason', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    for (const f of ATTENTION_FILTERS) assert.ok((m.ui.products.filters.attentionValues[f] ?? '').length > 0, `${l}: filter ${f}`);
    if (l === 'en') continue;
    const sameAsEn = ATTENTION_FILTERS.filter((f) => m.ui.products.filters.attentionValues[f] === en.ui.products.filters.attentionValues[f]);
    assert.deepEqual(sameAsEn, [], `${l}: attention filters left in English`);
  }
});
