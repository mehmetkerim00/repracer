import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import type { Locale } from './i18n/types.ts';

/**
 * Шаг R6a (трек R, решение владельца 2026-12-20, вариант А): удержания пола считаются по предложениям — и тексты говорят «offers», а не
 * «SKUs» (Protections, Overview, Shadow mode); слово — по глоссарию консоли: offer / Angebot / oferta / offre. На Protections показатели
 * под заголовком не повторяют его числа: заголовок уже называет удержания, предложения и сумму («not profit»), сноска говорит только то,
 * чего в нём нет. Ожидания — из решения владельца и глоссария, а не из кода
 */
const OFFER: Record<Locale, RegExp> = { en: /\boffers?\b/, de: /\bAngebot(e|en)?\b/, es: /\bofertas?\b/, fr: /\boffres?\b/ };

test('step R6a (track R): the floor texts count offers — no «SKU» on Protections, Overview and Shadow mode, in every language', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const texts = {
      'shadow list': m.ui.shadow.list.savingsHolds(3, 2),
      'shadow tile': m.ui.shadow.stats.savingsSub(3, 2),
      'overview tile': m.ui.overview.kpi.floorNote(2, '$1.00'),
      'protections headline': m.ui.dangerous.floorHeadline(3, m.ui.period.phrase['7d'], ['$1.00'], 2),
    };
    for (const [where, text] of Object.entries(texts)) {
      assert.ok(!/SKU/.test(text) && OFFER[l]!.test(text), `${l} ${where}: «${text}» names offers`);
      assert.ok(/\b2\b/.test(text), `${l} ${where}: the number of offers is in the text — «${text}»`);
    }
    assert.ok(!/SKU/.test(m.ui.dangerous.floorNote), `${l} protections note: ${m.ui.dangerous.floorNote}`);
  }
  assert.equal(messagesFor('en').ui.dangerous.floorHeadline(110, messagesFor('en').ui.period.phrase['7d'], ['$175.60'], 11),
    'Your floor blocked 110 price cuts on 11 offers: $175.60 total gap, not profit');
});

test('step R6a (track R): the Protections note under the headline does not repeat it — only that one blocked cut is counted once', () => {
  const en = messagesFor('en');
  // Заголовок говорит «not profit» — сноска этого не повторяет
  assert.ok(!/profit/i.test(en.ui.dangerous.floorNote), en.ui.dangerous.floorNote);
  assert.equal(en.ui.dangerous.floorNote, 'One blocked cut is counted once, however many times the price was re-checked while it lasted.');
  for (const l of LOCALES) assert.ok(messagesFor(l).ui.dangerous.floorNote.length > 0, `${l}: the note`);
});
