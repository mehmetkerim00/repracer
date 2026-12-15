import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { LOCALES, messagesFor } from './i18n/index.ts';

/**
 * Шаг R1c [Мердан] (трек R, спека 1.4, таблица переименований): Input check → Data checks, Plausibility anchors → Sanity checks,
 * Price Gate → Safety checks, «Effective floor» в шапке колонки → Floor с подсказкой, Decision path → Why this price, «Interventions 7d»
 * — не на карточках пространств. Ожидания — дословно из спеки (утверждена владельцем 15.12.2026); DE, ES, FR — своими словами
 * каждого языка. В main — только после «да» Мердана
 */
const NEW_NAMES = {
  en: { data: 'Data checks', sanity: 'Sanity checks', safety: 'Safety checks', floor: 'Floor', floorHint: 'the highest of your minimum price, margin floor and break-even' },
  de: { data: 'Datenprüfung', sanity: 'Plausibilitätsprüfung', safety: 'Sicherheitsprüfung', floor: 'Untergrenze', floorHint: 'der höchste Wert aus Mindestpreis, Mindestmargen-Untergrenze und Gewinnschwelle' },
  es: { data: 'Revisión de datos', sanity: 'Comprobaciones de coherencia', safety: 'Controles de seguridad', floor: 'Piso', floorHint: 'el mayor entre su precio mínimo, su piso de margen y su punto de equilibrio' },
  fr: { data: 'Contrôle des données', sanity: 'Contrôles de cohérence', safety: 'Contrôles de sécurité', floor: 'Plancher', floorHint: 'le plus élevé entre votre prix minimum, votre plancher de marge et votre seuil de rentabilité' },
} as const;

/** Старые имена — ни в одном тексте словаря. «Effective floor» на странице пола остаётся (спека: только шапка колонки) */
const OLD_NAMES: Readonly<Record<keyof typeof NEW_NAMES, RegExp>> = {
  en: /Price Gate|\binput check|Plausibility anchors|Decision path|Interventions 7d/i,
  de: /Price Gate|Eingangsprüfung|Eingabeprüfung|Plausibilitätsanker|Entscheidungsweg|Eingriffe 7 Tage/i,
  es: /Price Gate|revisión de datos de entrada|Referencias de comprobación|Recorrido de la decisión|Intervenciones 7 días/i,
  fr: /Price Gate|contrôle des entrées|Repères de plausibilité|Parcours de la décision|Interventions 7 j/i,
};

/** Тексты словаря в кавычках, без комментариев: имена ключей — не слова продавца */
function quotedTexts(locale: string): string[] {
  const source = readFileSync(new URL(`./i18n/${locale}.ts`, import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');
  return [...source.matchAll(/'((?:[^'\\\n]|\\.)*)'|`([^`\n]*)`/g)].map((x) => x[1] ?? x[2] ?? '');
}

test('step R1c [Merdan] (1.4): the receipt stations and Protections kinds are Data checks, Sanity checks, Safety checks — in every language', () => {
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const n = NEW_NAMES[locale as keyof typeof NEW_NAMES];
    assert.deepEqual([m.ui.trace.titles.SANITY, m.ui.trace.titles.ANCHORS, m.ui.trace.titles.GATE], [n.data, n.sanity, n.safety], `${locale}: receipt stations`);
    assert.equal(m.ui.trace.sanityTitle('r74.1'), n.data, `${locale}: the input station title`);
    assert.deepEqual([m.ui.rejected.kinds.INPUT, m.ui.rejected.kinds.GATE], [n.data, n.safety], `${locale}: Protections kinds`);
  }
});

test('step R1c [Merdan] (1.4): the Offers column is «Floor» with the tooltip «the highest of your minimum price, margin floor and break-even»', () => {
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    const n = NEW_NAMES[locale as keyof typeof NEW_NAMES];
    assert.equal(m.ui.products.columns.floor, n.floor, `${locale}: column header`);
    assert.equal(m.ui.products.floorHint, n.floorHint, `${locale}: column tooltip`);
  }
});

test('step R1c [Merdan] (1.4): the link to the receipt is «Why this price» — the name of the receipt screen, not «Decision path»', () => {
  for (const locale of LOCALES) {
    const m = messagesFor(locale);
    assert.equal(m.ui.rejected.path, m.ui.trace.why, `${locale}: «${m.ui.rejected.path}»`);
  }
});

test('step R1c [Merdan] (1.4): no dictionary text uses an old name — Price Gate, input check, plausibility anchors, decision path, interventions 7d', () => {
  for (const locale of LOCALES) {
    const old = OLD_NAMES[locale as keyof typeof OLD_NAMES];
    assert.deepEqual(quotedTexts(locale).filter((t) => old.test(t)).map((t) => t.slice(0, 120)), [], `${locale}: old names left`);
  }
});
