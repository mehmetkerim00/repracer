import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHIP_PLATFORMS, chipProblems, type ChipTheme } from './chip-quiet.ts';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { CONTRAST_ADJUSTED, CONTRAST_PAIRS, DARK_SUBSTITUTES, SPRUCE_DARK, SPRUCE_LIGHT, contrast, hue, over, parseColor } from './spruce-theme.ts';

/**
 * Шаг 83: правило «ничего не изобретать» [Р-146]. Облик консоли берёт каждое значение из названного источника: у значения в tokens.css —
 * пометка, и значение обязано совпадать с источником; непомеченное — только составное из других токенов или названное исключение. В
 * styles.css цвета, размеры шрифта, радиусы и шрифтовые стеки — только токенами: свой цвет или размер в стилях — красная сборка.
 *
 * Шаг 167 (решение владельца): источник цвета, шрифта и размеров рамы — эталон темы «Spruce Hybrid» (`spruce: ключ`, `spruce-dark: ключ`,
 * палитра — spruce-theme.ts); чего эталон не называет, — GitHub Primer (@primer/primitives, MIT; `primer: --имя`, `primer-dark: --имя`).
 */

const here = dirname(fileURLToPath(import.meta.url));
const consoleDir = join(here, '..');
const primerDir = join(consoleDir, '..', '..', 'node_modules', '@primer', 'primitives', 'dist', 'css');

/** Непомеченные значения tokens.css, которые не из Primer, — с причиной */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  '--topbar-h': 'высота шапки — размер раскладки консоли, не значение дизайн-системы',
  '--sidebar-w': 'ширина боковой панели — размер раскладки консоли, не значение дизайн-системы',
};

/**
 * Шаг 92 [Р-216]: тема пакета, с которой сверяется значение. Консоль — светлая тема Primer с тёмной шапкой; знак в шапке берёт зелёный,
 * которого в светлой теме нет, — такое значение помечается `primer-dark: --имя` и сверяется с тёмной темой
 */
function primerTokens(theme: 'light' | 'dark' = 'light'): Map<string, string> {
  const files = [
    join(primerDir, 'functional', 'themes', `${theme}.css`),
    ...['functional/size', 'functional/typography', 'base/size', 'base/typography', 'base/motion'].flatMap((d) =>
      readdirSync(join(primerDir, d)).filter((f) => f.endsWith('.css')).map((f) => join(primerDir, d, f))),
  ];
  const raw = new Map<string, string>();
  for (const file of files) {
    for (const m of readFileSync(file, 'utf8').matchAll(/(--[A-Za-z0-9-]+)\s*:\s*([^;]+);/g)) if (!raw.has(m[1]!)) raw.set(m[1]!, m[2]!.trim());
  }
  const resolve = (value: string, depth = 0): string => {
    if (depth > 20) throw new Error(`primer token cycle at ${value}`);
    return value.replace(/var\((--[A-Za-z0-9-]+)\)/g, (_, name: string) => {
      const v = raw.get(name);
      if (v === undefined) throw new Error(`primer token ${name} is not in the package`);
      return resolve(v, depth + 1);
    });
  };
  return new Map([...raw].map(([k, v]) => [k, resolve(v)]));
}

const norm = (v: string) => v.replace(/\s+/g, ' ').trim().toLowerCase();

/** Шаг 167: значение эталона под ключом — с поправкой контраста, если она названа (CONTRAST_ADJUSTED) */
export function spruceValue(key: string, dark: boolean): string | undefined {
  return dark ? SPRUCE_DARK[key] : CONTRAST_ADJUSTED[key]?.value ?? SPRUCE_LIGHT[key];
}

/** Проблемы tokens.css: значение не равно токену Primer или значению эталона, непомеченное значение, ссылка на токен или ключ, которого нет */
export function tokenProblems(tokensCss: string, primer: ReadonlyMap<string, string>, primerDark: ReadonlyMap<string, string> = primerTokens('dark')): string[] {
  const problems: string[] = [];
  const body = tokensCss.replace(/\/\*(?!\s*(?:primer|spruce)(?:-dark)?:)[\s\S]*?\*\//g, '');
  for (const line of body.split('\n')) {
    const m = /^\s*(--[A-Za-z0-9-]+)\s*:\s*(.+?);\s*(?:\/\*\s*(primer|spruce)(-dark)?:\s*(--[A-Za-z0-9-]+|[A-Za-z][A-Za-z0-9-]*)\s*\*\/)?\s*$/.exec(line);
    if (!m) {
      // Шаг 167: объявление токена, которое правило не может прочитать (пометка неверной формы), — находка, а не тихий пропуск
      if (/^\s*--[A-Za-z0-9-]+\s*:/.test(line)) problems.push(`${line.trim()}: an unreadable token line`);
      continue;
    }
    const [, name, value, kind, dark, source] = m as unknown as [string, string, string, string | undefined, string | undefined, string | undefined];
    if (kind === 'spruce' && source !== undefined) {
      const expected = spruceValue(source, dark !== undefined);
      if (expected === undefined) problems.push(`${name}: spruce${dark ?? ''} key ${source} is not in the approved theme`);
      else if (norm(value) !== norm(expected)) problems.push(`${name}: ${value} is not spruce${dark ?? ''} ${source} (${expected})`);
    } else if (source !== undefined) {
      const expected = (dark ? primerDark : primer).get(source);
      if (expected === undefined) problems.push(`${name}: primer token ${source} is not in the package`);
      else if (norm(value) !== norm(expected)) problems.push(`${name}: ${value} is not primer ${source} (${expected})`);
    } else if (!(name in EXCEPTIONS) && !/^(?:\s|,|\b0\b|var\(--[A-Za-z0-9-]+\))+$/.test(value)) {
      problems.push(`${name}: ${value} has no primer source and is not composed of tokens`);
    }
  }
  return problems;
}

const NAMED_COLORS = ['white', 'black', 'red', 'green', 'blue', 'gray', 'grey', 'orange', 'yellow', 'purple', 'pink', 'silver', 'navy', 'teal', 'maroon', 'olive', 'lime', 'aqua', 'fuchsia'];

/** Проблемы styles.css: цвет, размер шрифта, радиус или шрифтовой стек значением, а не токеном */
export function styleProblems(stylesCss: string): string[] {
  const problems: string[] = [];
  const css = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const block of css.matchAll(/\{([^{}]*)\}/g)) {
    for (const decl of block[1]!.split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const prop = decl.slice(0, i).trim().toLowerCase();
      const value = decl.slice(i + 1).trim();
      const v = value.toLowerCase();
      if (/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(/.test(v) || NAMED_COLORS.some((c) => new RegExp(`(^|[\\s,(])${c}($|[\\s,)])`).test(v))) {
        problems.push(`${prop}: ${value} — colour as a literal`);
      }
      if (prop === 'font-size' && !/^var\(--[a-z0-9-]+\)$/.test(v) && v !== 'inherit') problems.push(`font-size: ${value} — size as a literal`);
      if (prop === 'font-family' && !/^var\(--[a-z0-9-]+\)$/.test(v) && v !== 'inherit') problems.push(`font-family: ${value} — font stack as a literal`);
      if (prop === 'border-radius' && !/^(?:var\(--[a-z0-9-]+\)|0|50%|inherit)$/.test(v)) problems.push(`border-radius: ${value} — radius as a literal`);
    }
  }
  return problems;
}

/** Имена токенов САМОЙ темы Primer (functional/themes) — значения, зависящие от темы; размеры и шрифты к ним не относятся */
function themeTokenNames(): Set<string> {
  return new Set([...readFileSync(join(primerDir, 'functional', 'themes', 'light.css'), 'utf8').matchAll(/(--[A-Za-z0-9-]+)\s*:/g)].map((m) => m[1]!));
}

/** Строки «токен → (значение, источник)» блока tokens.css по селектору */
function tokenLines(block: string): Map<string, { value: string; source: string; dark: boolean; spruce: boolean }> {
  const out = new Map<string, { value: string; source: string; dark: boolean; spruce: boolean }>();
  for (const m of block.matchAll(/^\s*(--[A-Za-z0-9-]+)\s*:\s*(.+?);\s*\/\*\s*(primer|spruce)(-dark)?:\s*(--[A-Za-z0-9-]+|[A-Za-z][A-Za-z0-9-]*)\s*\*\//gm)) {
    out.set(m[1]!, { value: m[2]!, source: m[5]!, dark: m[4] !== undefined, spruce: m[3] === 'spruce' });
  }
  return out;
}

/** Блок tokens.css по открывающей строке: светлый `:root`, системная тёмная тема, ручная тёмная */
function blockOf(tokensCss: string, open: RegExp): string | null {
  const m = open.exec(tokensCss);
  if (!m) return null;
  let depth = 0;
  for (let i = m.index + m[0].length - 1; i < tokensCss.length; i++) {
    if (tokensCss[i] === '{') depth++;
    if (tokensCss[i] === '}' && --depth === 0) return tokensCss.slice(m.index, i + 1);
  }
  return null;
}
const THEME_BLOCKS = { light: /^:root \{/m, 'system dark': /@media \(prefers-color-scheme: dark\) \{/, 'manual dark': /^:root\[data-theme="dark"\] \{/m } as const;

const isColour = (value: string) => { try { parseColor(value); return true; } catch { return false; } };

/**
 * Шаг 167: тёмная тема эталона — целиком. Каждый цвет светлой темы с пометкой `spruce` имеет в ОБОИХ тёмных блоках пару: `spruce-dark` того
 * же ключа, а иная пара (другой ключ тёмного эталона или значение светлой темы) — только названная в DARK_SUBSTITUTES с причиной;
 * названная, но неиспользуемая замена — тоже находка
 */
export function spruceThemeProblems(tokensCss: string, substitutes: typeof DARK_SUBSTITUTES = DARK_SUBSTITUTES): string[] {
  const problems: string[] = [];
  const light = blockOf(tokensCss, THEME_BLOCKS.light);
  if (!light) return ['tokens.css: the light block is missing'];
  const lightSpruce = [...tokenLines(light)].filter(([, t]) => t.spruce && !t.dark && isColour(t.value));
  const used = new Set<string>();
  for (const where of ['system dark', 'manual dark'] as const) {
    const block = blockOf(tokensCss, THEME_BLOCKS[where]);
    if (!block) { problems.push(`tokens.css: the ${where} block is missing`); continue; }
    const dark = tokenLines(block);
    for (const [name, t] of lightSpruce) {
      const d = dark.get(name);
      if (!d || !d.spruce) { problems.push(`${where}: ${name} has no spruce dark value`); continue; }
      const sub = substitutes[name];
      // пара своего ключа — без замены; названная «замена», равная ей, — не использована
      if (d.dark && d.source === t.source) continue;
      if (sub && d.source === sub.key && d.dark === !sub.light) { used.add(name); continue; }
      problems.push(`${where}: ${name} takes ${d.dark ? 'spruce-dark' : 'spruce'} ${d.source} — not the dark ${t.source} and not a named substitute`);
    }
  }
  for (const name of Object.keys(substitutes)) if (!used.has(name)) problems.push(`${name}: a named dark substitute that tokens.css does not use`);
  return problems;
}

/** Значения темы: тёмные блоки наследуют светлые, как каскад страницы */
function themeValues(tokensCss: string, which: keyof typeof THEME_BLOCKS): Map<string, string> {
  const valuesOf = (block: string | null) => new Map([...(block ?? '').matchAll(/^\s*(--[A-Za-z0-9-]+)\s*:\s*(.+?);/gm)].map((m) => [m[1]!, m[2]!.trim()]));
  const light = valuesOf(blockOf(tokensCss, THEME_BLOCKS.light));
  return which === 'light' ? light : new Map([...light, ...valuesOf(blockOf(tokensCss, THEME_BLOCKS[which]))]);
}

/**
 * Шаг 167 (правило владельца): контраст каждой пары «текст — фон» не меньше 4,5:1 — расчётом WCAG 2, а не на глаз, в каждой теме
 * (светлая, системная тёмная, ручная тёмная), на худшем фоне пары. `A@B` — полупрозрачный фон A поверх B
 */
export function contrastProblems(tokensCss: string, pairs: typeof CONTRAST_PAIRS = CONTRAST_PAIRS, min = 4.5): string[] {
  const problems: string[] = [];
  for (const theme of Object.keys(THEME_BLOCKS) as Array<keyof typeof THEME_BLOCKS>) {
    const v = themeValues(tokensCss, theme);
    const colour = (name: string): [number, number, number, number] => {
      const raw = v.get(name);
      if (raw === undefined) throw new Error(`${theme}: ${name} is not defined`);
      return parseColor(raw);
    };
    const background = (spec: string) => {
      const [top, under] = spec.split('@');
      const c = colour(top!);
      return c[3] < 1 ? over(c, under ? colour(under) : colour('--surface')) : c;
    };
    for (const [text, backgrounds] of pairs) {
      for (const bg of backgrounds) {
        const ratio = contrast(colour(text), background(bg));
        if (ratio < min) problems.push(`${theme}: ${text} on ${bg} — ${ratio.toFixed(2)}:1`);
      }
    }
  }
  return problems;
}

/**
 * Шаг 93: тёмная тема — целиком. Каждое значение светлого `:root`, взятое из темы Primer, имеет в ОБОИХ тёмных блоках (системная тема и
 * ручной выбор) пару с тем же токеном и пометкой `primer-dark`; блоки одинаковы. Значения пар сверяет `tokenProblems` с тёмной темой пакета
 */
/**
 * Шаг 93: исключения правила пар — токен, у которого тёмная тема берёт ДРУГОЕ имя Primer, названное здесь с причиной. Значение по-прежнему
 * сверяется с пакетом (tokenProblems); правило проверяет, что тёмная пара — ровно названная
 */
// Шаг 167: край шапки — значение эталона «Spruce Hybrid» (у темы Primer исключений больше нет); пары эталона — DARK_SUBSTITUTES
export const THEME_EXCEPTIONS: Readonly<Record<string, { dark: string; why: string }>> = {};

export function themeProblems(tokensCss: string, themed: ReadonlySet<string>, exceptions: Readonly<Record<string, { dark: string }>> = THEME_EXCEPTIONS): string[] {
  const problems: string[] = [];
  const blockOf = (open: RegExp): string | null => {
    const m = open.exec(tokensCss);
    if (!m) return null;
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < tokensCss.length; i++) {
      if (tokensCss[i] === '{') depth++;
      if (tokensCss[i] === '}' && --depth === 0) return tokensCss.slice(m.index, i + 1);
    }
    return null;
  };
  const light = blockOf(/^:root \{/m);
  const media = blockOf(/@media \(prefers-color-scheme: dark\) \{/);
  const manual = blockOf(/^:root\[data-theme="dark"\] \{/m);
  if (!light || !media || !manual) return [`tokens.css: a theme block is missing (light ${!!light}, system dark ${!!media}, manual dark ${!!manual})`];
  const lightTokens = [...tokenLines(light)].filter(([, t]) => !t.dark && themed.has(t.source));
  for (const [where, block] of [['system dark', media], ['manual dark', manual]] as const) {
    const darkTokens = tokenLines(block);
    for (const [name, t] of lightTokens) {
      const d = darkTokens.get(name);
      if (!d) problems.push(`${where}: ${name} has no dark value`);
      else if (!d.dark || d.source !== (exceptions[name]?.dark ?? t.source)) problems.push(`${where}: ${name} takes ${d.source} instead of the dark ${exceptions[name]?.dark ?? t.source}`);
    }
  }
  const norm2 = (b: string) => [...tokenLines(b)].map(([k, v]) => `${k}=${v.value}`).sort().join('\n');
  if (norm2(media) !== norm2(manual)) problems.push('the system dark block and the manual dark block differ');
  return problems;
}

/**
 * Шаг 93: отступы — только шкала Primer. `padding`, `margin`, `gap` (и их стороны) в styles.css — токены (`var(--…)`, а токены сверены с
 * пакетом выше), `0`, `auto` и выражения из токенов; число с единицей — красная сборка. Исключения — списком с причиной
 */
export const SPACING_EXCEPTIONS: Readonly<Record<string, string>> = {};

export function spacingProblems(stylesCss: string): string[] {
  const problems: string[] = [];
  const css = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const block of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selector = block[1]!.trim();
    for (const decl of block[2]!.split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const prop = decl.slice(0, i).trim().toLowerCase();
      if (!/^(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z-]+)?$/.test(prop)) continue;
      const value = decl.slice(i + 1).trim();
      const literal = value.replace(/var\(--[A-Za-z0-9-]+\)/g, '').match(/\d*\.?\d+(?:px|rem|em|%|vh|vw|ch)\b/);
      if (literal && !(`${selector} ${prop}` in SPACING_EXCEPTIONS)) problems.push(`${selector} { ${prop}: ${value} } — ${literal[0]} is not on the Primer spacing scale`);
    }
  }
  return problems;
}

/**
 * Шаг 85: брейкпоинты адаптива — только со шкалы Primer (`--breakpoint-*`: 544 / 768 / 1012 / 1280 и края шкалы). В условии `@media`
 * каждая длина — значение токена пакета в rem, а не своё число: «960px» или «1100px» — красная сборка
 */
export function mediaProblems(stylesCss: string, primer: ReadonlyMap<string, string>): string[] {
  const allowed = new Set([...primer].filter(([k]) => k.startsWith('--breakpoint-')).map(([, v]) => norm(v)));
  if (allowed.size === 0) throw new Error('primer breakpoints are not in the package');
  const problems: string[] = [];
  const css = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const media of css.matchAll(/@media([^{]*)\{/g)) {
    for (const length of media[1]!.matchAll(/(\d+(?:\.\d+)?)(px|rem|em)\b/g)) {
      if (!allowed.has(norm(length[0]))) problems.push(`@media${media[1]!.trimEnd()}: ${length[0]} is not a primer breakpoint`);
    }
  }
  return problems;
}

test('step 83, step 167: every value in tokens.css is the Spruce Hybrid value or the GitHub Primer token it names — nothing invented', () => {
  const primer = primerTokens();
  const tokensCss = readFileSync(join(consoleDir, 'src', 'tokens.css'), 'utf8');
  assert.deepEqual(tokenProblems(tokensCss, primer), []);
  // Положительные контроли: чужое значение под пометкой, непомеченное значение и выдуманный токен краснеют [Р-94]
  assert.match(tokenProblems('  --text: #123456; /* primer: --fgColor-default */', primer).join(), /is not primer --fgColor-default/);
  assert.match(tokenProblems('  --brand: #0B7A62;', primer).join(), /has no primer source/);
  assert.match(tokenProblems('  --x: #ffffff; /* primer: --fgColor-madeUp */', primer).join(), /is not in the package/);
  assert.deepEqual(tokenProblems('  --ring: 0 0 0 var(--focus-width) var(--focus-color);', primer), [], 'a value composed of tokens needs no source');
  // Шаг 92: пометка тёмной темы сверяется с тёмной темой — и только с ней
  assert.deepEqual(tokenProblems('  --x: #2ea043; /* primer-dark: --contribution-default-bgColor-3 */', primer), []);
  assert.match(tokenProblems('  --x: #2ea043; /* primer: --contribution-default-bgColor-3 */', primer).join(), /is not primer --contribution-default-bgColor-3/, 'the light theme has another value');
  assert.match(tokenProblems('  --x: #123456; /* primer-dark: --contribution-default-bgColor-3 */', primer).join(), /is not primer --contribution-default-bgColor-3/);
  // Пометок не меньше, чем значений Primer в файле: правило не зеленеет на пустом файле
  assert.ok((tokensCss.match(/primer: --/g) ?? []).length >= 60, 'tokens.css names its primer sources');
  // Шаг 167: значения эталона сверяются с эталоном — чужое значение, выдуманный ключ и значение светлой темы под тёмной пометкой краснеют
  assert.ok((tokensCss.match(/spruce: [a-z]/g) ?? []).length >= 60, 'tokens.css names its spruce sources');
  assert.deepEqual(tokenProblems('  --bg: #f6f5f1; /* spruce: canvas */', primer), []);
  assert.match(tokenProblems('  --bg: #f6f8fa; /* spruce: canvas */', primer).join(), /is not spruce canvas \(#f6f5f1\)/);
  assert.match(tokenProblems('  --bg: #f6f5f1; /* spruce: madeUp */', primer).join(), /key madeUp is not in the approved theme/);
  assert.match(tokenProblems('  --bg: #f6f5f1; /* spruce: canvas, card */', primer).join(), /an unreadable token line/, 'a mark of a wrong form is a finding, not a skip');
  assert.match(tokenProblems('  --bg: #f6f5f1; /* spruce-dark: canvas */', primer).join(), /is not spruce-dark canvas \(#0c1410\)/);
  // поправка контраста — единственное отличие от эталона, и только названная
  assert.deepEqual(tokenProblems('  --text-3: #687169; /* spruce: text-weak */', primer), []);
  assert.match(tokenProblems('  --text-3: #8b948c; /* spruce: text-weak */', primer).join(), /is not spruce text-weak \(#687169\)/);
});

test('step 83: styles.css takes colours, font sizes, radii and font stacks only from tokens', () => {
  const stylesCss = readFileSync(join(consoleDir, 'src', 'styles.css'), 'utf8');
  assert.deepEqual(styleProblems(stylesCss), []);
  assert.match(styleProblems('.a { color: #0b7a62; }').join(), /colour as a literal/);
  assert.match(styleProblems('.a { box-shadow: 0 1px 2px rgba(16, 24, 40, 0.05); }').join(), /colour as a literal/);
  assert.match(styleProblems('.a { background: white; }').join(), /colour as a literal/);
  assert.match(styleProblems('.a { font-size: 13px; }').join(), /size as a literal/);
  assert.match(styleProblems('.a { font-family: Inter, sans-serif; }').join(), /font stack as a literal/);
  assert.match(styleProblems('.a { border-radius: 10px; }').join(), /radius as a literal/);
  assert.deepEqual(styleProblems('.a { color: var(--text); border-radius: 50%; font-size: var(--font-size); background: transparent; }'), []);
});

test('step 93: the dark theme is complete — every themed light value has its GitHub Primer dark pair, in both dark blocks', () => {
  const tokensCss = readFileSync(join(consoleDir, 'src', 'tokens.css'), 'utf8');
  const themed = themeTokenNames();
  assert.deepEqual(themeProblems(tokensCss, themed), []);
  assert.ok((tokensCss.match(/primer-dark: --/g) ?? []).length >= 90, 'both dark blocks carry their pairs');
  // Положительные контроли [Р-94]: выкинутая пара, пара не того токена и разошедшиеся блоки краснеют
  const dropped = tokensCss.replace(/\n\s*--danger: #f85149; \/\* primer-dark: --fgColor-danger \*\//, '');
  assert.match(themeProblems(dropped, themed).join(), /--danger has no dark value/);
  const swapped = tokensCss.replace('--danger: #f85149; /* primer-dark: --fgColor-danger */', '--danger: #9198a1; /* primer-dark: --fgColor-muted */');
  assert.match(themeProblems(swapped, themed).join(), /--danger takes --fgColor-muted instead of the dark --fgColor-danger/);
});

test('step 93: padding, margin and gap in styles.css are on the GitHub Primer spacing scale', () => {
  const stylesCss = readFileSync(join(consoleDir, 'src', 'styles.css'), 'utf8');
  assert.deepEqual(spacingProblems(stylesCss), []);
  // Положительные контроли [Р-94]: подсунутый «13px» роняет сборку, токены, ноль, auto и выражения из токенов — нет
  assert.match(spacingProblems('.a { padding: 13px var(--space-2); }').join(), /13px is not on the Primer spacing scale/);
  assert.match(spacingProblems('.a { margin-top: 0.8rem; }').join(), /0\.8rem/);
  assert.match(spacingProblems('.a { gap: 10px; }').join(), /10px/);
  assert.deepEqual(spacingProblems('.a { padding: 0 var(--space-3); margin: 0 auto; gap: var(--base-size-2); margin-left: calc(-1 * var(--space-4)); }'), []);
  // правило не зеленеет на пустом файле: отступов в стилях сотни
  assert.ok((stylesCss.match(/padding|margin|gap/g) ?? []).length > 200);
});

test('step 85: media queries break only at GitHub Primer breakpoints', () => {
  const primer = primerTokens();
  const stylesCss = readFileSync(join(consoleDir, 'src', 'styles.css'), 'utf8');
  assert.deepEqual(mediaProblems(stylesCss, primer), []);
  // правило не зеленеет на файле без адаптива: узкие экраны в стилях есть
  assert.ok((stylesCss.match(/@media/g) ?? []).length >= 3, 'styles.css has responsive rules');
  // Положительные контроли [Р-94]: свои числа краснеют, брейкпоинты Primer — нет
  assert.match(mediaProblems('@media (max-width: 960px) { .a { display: none; } }', primer).join(), /960px is not a primer breakpoint/);
  assert.match(mediaProblems('@media (width < 1100px) { .a { display: none; } }', primer).join(), /1100px is not a primer breakpoint/);
  assert.match(mediaProblems('@media (width >= 50rem) { .a { display: none; } }', primer).join(), /50rem is not a primer breakpoint/);
  assert.deepEqual(mediaProblems('@media (width < 63.25rem) { .a { display: none; } } @media (34rem <= width < 48rem) { .b { color: var(--text); } }', primer), []);
});

/**
 * Шаг 96 (аудит, I) [Р-146]: иконки меню — Octicons, родной набор Primer (@primer/octicons, MIT). Путь каждой иконки в icons.tsx —
 * дословно путь размера 24 из пакета (ничего не нарисовано руками); у каждого пункта меню — своя иконка, и она есть в наборе.
 * Контроли: подменённый путь и повтор иконки — ловятся
 */
const octiconsData = join(consoleDir, '..', '..', 'node_modules', '@primer', 'octicons', 'build', 'data.json');

/** Пути Octicons из icons.tsx и иконки пунктов меню из App.tsx — текстом исходников */
function consoleIcons(icons = readFileSync(join(consoleDir, 'src', 'icons.tsx'), 'utf8'), app = readFileSync(join(consoleDir, 'src', 'App.tsx'), 'utf8')) {
  const block = /export const OCTICONS[^=]*= \{\n([\s\S]*?)\n\};/.exec(icons)?.[1] ?? '';
  const octicons = new Map([...block.matchAll(/^ {2}'([a-z-]+)': (\[.*\]),$/gm)].map((x) => [x[1]!, JSON.parse(x[2]!) as string[]]));
  const nav = /export const NAV_ICONS[^=]*= \{([\s\S]*?)\};/.exec(app)?.[1] ?? '';
  const menu = new Map([...nav.matchAll(/(['\w-]+):\s*'([a-z-]+)'/g)].map((x) => [x[1]!.replace(/'/g, ''), x[2]!]));
  return { octicons, menu };
}

function iconProblems(found: ReturnType<typeof consoleIcons>, data: Record<string, { heights: Record<string, { path: string }> }>): string[] {
  const problems: string[] = [];
  for (const [name, paths] of found.octicons) {
    const source = data[name]?.heights['24']?.path;
    if (!source) { problems.push(`${name}: no such Octicon (24)`); continue; }
    const expected = [...source.matchAll(/ d="([^"]+)"/g)].map((x) => x[1]);
    if (JSON.stringify(expected) !== JSON.stringify(paths)) problems.push(`${name}: the path differs from @primer/octicons`);
  }
  const seen = new Map<string, string>();
  for (const [item, icon] of found.menu) {
    if (!found.octicons.has(icon)) problems.push(`${item}: ${icon} is not an Octicon of icons.tsx`);
    if (seen.has(icon)) problems.push(`${item} and ${seen.get(icon)} share the icon ${icon}`);
    seen.set(icon, item);
  }
  return problems;
}

test('step 96: menu icons are Octicons, verbatim from @primer/octicons, and every menu item has its own', () => {
  const data = JSON.parse(readFileSync(octiconsData, 'utf8')) as Record<string, { heights: Record<string, { path: string }> }>;
  const found = consoleIcons();
  assert.ok(found.octicons.size >= 10 && found.menu.size >= 9, `icons ${found.octicons.size}, menu items ${found.menu.size}`);
  assert.deepEqual(iconProblems(found, data), []);
  // Положительные контроли [Р-94]: путь, нарисованный руками, и повтор иконки у двух пунктов — краснеют
  const forged = new Map(found.octicons);
  forged.set('eye', ['M0 0h24v24H0z']);
  assert.match(iconProblems({ ...found, octicons: forged }, data).join(' | '), /eye: the path differs/);
  const twice = new Map(found.menu);
  twice.set('stop', 'eye');
  assert.match(iconProblems({ ...found, menu: twice }, data).join(' | '), /share the icon eye/);
});

/**
 * Шаг 112 [Р-238]: чипы площадок — тихие. Критерий владельца «на 15 строках таблица не мигает цветом, чип читается вторым взглядом» —
 * числами в каждой теме (светлая, системная тёмная, ручная тёмная): подложка чипа почти не отличается от фона строки (контраст с
 * `--surface` не больше 1,3), буква на подложке читается (контраст не меньше 4,5 — WCAG AA мелкого текста); цвет чипа далёк от цвета
 * ошибок (ΔE76 с `--danger` не меньше 25) и чипы различимы между собой (попарно ΔE76 не меньше 15). eBay — не из красных оттенков
 * Primer: red совпадает с цветом ошибок, а coral в тёмной теме — тот же red
 */
function chipThemes(tokensCss: string): Record<string, ChipTheme> {
  const blockOf = (open: RegExp): string => {
    const m = open.exec(tokensCss);
    if (!m) return '';
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < tokensCss.length; i++) {
      if (tokensCss[i] === '{') depth++;
      if (tokensCss[i] === '}' && --depth === 0) return tokensCss.slice(m.index, i + 1);
    }
    return '';
  };
  const themeOf = (block: string): ChipTheme => {
    const value = new Map([...block.matchAll(/(--[A-Za-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;(?:\s*\/\*\s*primer(?:-dark)?:\s*(--[A-Za-z0-9-]+))?/g)].map((m) => [m[1]!, { hex: m[2]!.toLowerCase(), source: m[3] ?? '' }]));
    const hex = (name: string) => value.get(name)?.hex ?? '#000000';
    return {
      surface: hex('--surface'), danger: hex('--danger'),
      chips: Object.fromEntries(CHIP_PLATFORMS.map((p) => [p, { bg: hex(`--chip-${p}-bg`), fg: hex(`--chip-${p}-fg`), sources: [value.get(`--chip-${p}-bg`)?.source ?? '', value.get(`--chip-${p}-fg`)?.source ?? ''] }])),
    };
  };
  return { light: themeOf(blockOf(/^:root \{/m)), 'system dark': themeOf(blockOf(/@media \(prefers-color-scheme: dark\) \{/)), 'manual dark': themeOf(blockOf(/^:root\[data-theme="dark"\] \{/m)) };
}

test('step 112 [Р-238]: platform chips are quiet in every theme — a soft tint, a readable letter, far from the error color, distinct from each other', () => {
  const themes = chipThemes(readFileSync(join(consoleDir, 'src', 'tokens.css'), 'utf8'));
  for (const [name, t] of Object.entries(themes)) {
    assert.equal(Object.values(t.chips).filter((c) => c.bg !== '#000000' && c.fg !== '#000000').length, 5, `${name}: every platform has a tint and a letter`);
    assert.deepEqual(chipProblems(name, t), []);
  }
  // Красное сначала [Р-94]: чипы шага 111 — сплошной круг emphasis с белой буквой — громкие, а красный eBay читается как ошибка
  const step111: ChipTheme = { surface: '#ffffff', danger: '#d1242f', chips: {
    amazon: { bg: '#b8500f', fg: '#ffffff', sources: ['--display-orange-bgColor-emphasis'] }, walmart: { bg: '#006edb', fg: '#ffffff', sources: ['--display-blue-bgColor-emphasis'] },
    ebay: { bg: '#df0c24', fg: '#ffffff', sources: ['--display-red-bgColor-emphasis'] }, kaufland: { bg: '#9d615c', fg: '#ffffff', sources: ['--display-auburn-bgColor-emphasis'] },
  } };
  const old = chipProblems('step 111', step111);
  for (const p of ['amazon', 'walmart', 'ebay', 'kaufland']) assert.ok(old.some((x) => x.startsWith(`step 111 ${p}: loud`)), `${p}: ${old.join(' | ')}`);
  assert.ok(old.some((x) => /step 111 ebay: reads as an error/.test(x)) && old.some((x) => /ebay: a red family/.test(x)), old.join(' | '));
  // Тихий coral у eBay в тёмной теме — тот же red: правило видит его по источнику, даже когда ΔE ещё проходит
  const coral = { ...themes['manual dark']!, chips: { ...themes['manual dark']!.chips, ebay: { bg: '#3c0614', fg: '#f27d83', sources: ['--display-coral-bgColor-muted', '--display-coral-fgColor'] } } };
  assert.deepEqual(chipProblems('dark', coral), ['dark ebay: a red family of Primer — the color of errors (coral is red in the dark theme)']);
  // Белая буква на тихой подложке не читается; одинаковые чипы двух площадок не различить
  assert.match(chipProblems('x', { ...themes.light!, chips: { amazon: { bg: '#ffe7d1', fg: '#ffffff', sources: [] } } }).join(), /amazon: the letter is hard to read/);
  assert.match(chipProblems('x', { ...themes.light!, chips: { a: themes.light!.chips.ebay!, b: themes.light!.chips.ebay! } }).join(), /a and b: hard to tell apart/);
});

/**
 * Шаг 167 (решение владельца — тема «Spruce Hybrid»): тёмная тема эталона целиком — каждый цвет светлой темы эталона имеет пару в обоих тёмных
 * блоках, замены названы с причиной
 */
test('step 167: the dark theme is complete — every Spruce colour has its dark pair in both dark blocks, substitutes named', () => {
  const tokensCss = readFileSync(join(consoleDir, 'src', 'tokens.css'), 'utf8');
  assert.deepEqual(spruceThemeProblems(tokensCss), []);
  // Положительные контроли [Р-94]: выкинутая пара, пара без названной замены и неиспользуемая замена краснеют
  const dropped = tokensCss.replace(/\n\s*--accent: #8fd3a8; \/\* spruce-dark: accent \*\//, '');
  assert.match(spruceThemeProblems(dropped).join(), /--accent has no spruce dark value/);
  const { ['--control-border']: _drop, ...without } = DARK_SUBSTITUTES;
  assert.match(spruceThemeProblems(tokensCss, without).join(), /--control-border takes spruce-dark card-border — not the dark control-border and not a named substitute/);
  assert.match(spruceThemeProblems(tokensCss, { ...DARK_SUBSTITUTES, '--text': { key: 'text', why: 'x' } }).join(), /--text: a named dark substitute that tokens\.css does not use/);
});

/** Шаг 167 (правило владельца): контраст каждой пары «текст — фон» не меньше 4,5:1 в каждой теме — расчётом, подписи 10.5px включительно */
test('step 167: every text and background pair reads at 4.5:1 or more in the light, system dark and manual dark theme', () => {
  const tokensCss = readFileSync(join(consoleDir, 'src', 'tokens.css'), 'utf8');
  assert.deepEqual(contrastProblems(tokensCss), []);
  // Красное сначала [Р-94]: эталон без поправок — слабый текст и подписи светлой темы ниже 4,5:1 на канве
  const unadjusted = tokensCss.replace('--text-3: #687169;', '--text-3: #8b948c;').replace('--label: #6a7168;', '--label: #6b7369;');
  const found = contrastProblems(unadjusted);
  assert.ok(found.some((x) => /^light: --text-3 on --bg — 2\.87:1$/.test(x)) && found.some((x) => /^light: --label on --bg — 4\.50:1$/.test(x)), found.join(' | '));
});

/** Шаг 167: поправка контраста — в пределах оттенка (тон не дальше 2°), нужна (эталон не проходит) и достаточна (поправка проходит) */
/**
 * Шаг R7: `--*-strong` — заливки, их контраст проверен только как фон под `--on-emphasis`. Текстом или значком такой цвет в тёмной теме не читается:
 * галочка подтверждения темнела на тёмной карточке (найдено снимком) — цвет текста и значка берётся из проверенных пар
 */
export function fillAsTextProblems(css: string): string[] {
  return [...css.matchAll(/(?<![-\w])color:\s*var\((--[\w-]+-strong)\)/g)].map((x) => x[1]!);
}
test('step R7 (track R): a fill colour is never the colour of a text or an icon', () => {
  assert.deepEqual(fillAsTextProblems(readFileSync(join(consoleDir, 'src', 'styles.css'), 'utf8')), []);
  assert.deepEqual(fillAsTextProblems('.a { color: var(--success-strong); } .b { background: var(--success-strong); color: var(--success); border-color: var(--danger-strong); }'), ['--success-strong'], 'control');
});

test('step 167: a value darkened for contrast keeps its hue, and only values that failed are adjusted', () => {
  const canvas = parseColor(SPRUCE_LIGHT.canvas!);
  for (const [key, a] of Object.entries(CONTRAST_ADJUSTED)) {
    assert.equal(SPRUCE_LIGHT[key], a.spec, `${key}: the adjustment starts from the approved value`);
    const spec = parseColor(a.spec);
    const value = parseColor(a.value);
    assert.ok(Math.abs(hue(spec) - hue(value)) <= 2, `${key}: hue ${hue(spec).toFixed(1)}° → ${hue(value).toFixed(1)}°`);
    assert.ok(contrast(spec, canvas) < 4.5 && contrast(value, canvas) >= 4.5, `${key}: ${contrast(spec, canvas).toFixed(3)} → ${contrast(value, canvas).toFixed(3)}`);
  }
});

/**
 * Шаг 167 (решение владельца): шрифты — файлами woff2 в репозитории под OFL с текстами лицензий, никакой загрузки из сети; моноширинного
 * шрифта в интерфейсе не остаётся
 */
test('step 167: fonts are woff2 files in the repository under the OFL with their licenses — nothing from the network, no monospace font', () => {
  const fontsDir = join(consoleDir, 'src', 'fonts');
  const fontsCss = readFileSync(join(fontsDir, 'fonts.css'), 'utf8');
  const source = readFileSync(join(fontsDir, 'SOURCE.md'), 'utf8');
  const urls = [...fontsCss.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]!.replace(/['"]/g, ''));
  assert.deepEqual(new Set(urls), new Set(['./inter-latin-400-normal.woff2', './inter-latin-500-normal.woff2', './inter-latin-600-normal.woff2', './schibsted-grotesk-latin-600-normal.woff2']));
  for (const url of urls) {
    const file = join(fontsDir, url.slice(2));
    const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.ok(source.includes(`\`${url.slice(2)}\``) && source.includes(sha), `${url}: named in SOURCE.md with its SHA-256 ${sha}`);
  }
  for (const license of ['OFL-Inter.txt', 'OFL-SchibstedGrotesk.txt']) {
    assert.ok(existsSync(join(fontsDir, license)) && /SIL Open Font License, Version 1\.1/.test(readFileSync(join(fontsDir, license), 'utf8')), `${license} is the OFL 1.1`);
  }
  const main = readFileSync(join(consoleDir, 'src', 'main.tsx'), 'utf8');
  assert.match(main, /import '\.\/fonts\/fonts\.css';/);
  assert.doesNotMatch(main, /@fontsource/, 'no font package in the page');
  const css = [fontsCss, readFileSync(join(consoleDir, 'src', 'tokens.css'), 'utf8'), readFileSync(join(consoleDir, 'src', 'styles.css'), 'utf8')].join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /url\(\s*['"]?(?:https?:)?\/\//, 'no font or image from the network');
  assert.doesNotMatch(css, /monospace|\bmono\b(?!\s*\{)|Plex Mono|SFMono|Menlo|Consolas/i, 'no monospace font stack');
});

/**
 * Шаг R7 (трек R) [Р-146]: движение — по утверждённой спеке (Primer 100/200/300 мс, easeOut). Правила: (1) длительность и кривая — только
 * токенами движения; (2) каждое движение — внутри `@media (prefers-reduced-motion: no-preference)`: при reduce не движется ничего;
 * (3) деньги, статусы, счётчики и строки таблиц переходов и анимаций не имеют — исключения поимённо
 */
const STILL = /(?:^|[\s>+~(,])(?:tr|td|th|tbody)\b|\.(?:money|cur|badge|stat-chip|count|status-line|status-pill|big|price|receipt-price|headline|world-part|uniform-state)\b/;
/** Подсветка строки, с которой ушли в квитанцию: гаснет слой поверх строки, сама строка и её ячейки не меняются (решение владельца) */
const MOVES_ON_ROWS = new Set(['[data-returned]::after']);

export function motionProblems(css: string): string[] {
  const problems: string[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const stack: string[] = [];
  let buffer = '';
  const check = (selector: string, body: string) => {
    for (const decl of body.split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const prop = decl.slice(0, i).trim().toLowerCase();
      const value = decl.slice(i + 1).trim();
      if (!/^(?:transition|animation|scroll-behavior)(?:-|$)/.test(prop) || /^(?:none|auto)$/.test(value)) continue;
      const name = `${selector.replace(/\s+/g, ' ')} { ${prop} }`;
      if (stack.some((x) => x.startsWith('@keyframes'))) continue;
      if (!stack.some((x) => /prefers-reduced-motion:\s*no-preference/.test(x))) problems.push(`${name}: moves under reduced motion`);
      if (/(?:^|[\s,])\.?\d*\.?\d+m?s\b/.test(value)) problems.push(`${name}: ${value} — a duration as a literal`);
      if (/cubic-bezier|steps\(|(?<![-\w])ease(?:-in|-out|-in-out)?\b/.test(value)) problems.push(`${name}: ${value} — an easing as a literal`);
      for (const one of selector.split(/,(?![^(]*\))/).map((x) => x.trim())) if (STILL.test(one) && !MOVES_ON_ROWS.has(one)) problems.push(`${one} { ${prop} }: money, status and rows stand still`);
    }
  };
  for (const ch of text) {
    if (ch === '{') { stack.push(buffer.trim()); buffer = ''; }
    else if (ch === '}') { const selector = stack.pop() ?? ''; if (!selector.startsWith('@')) check(selector, buffer); buffer = ''; }
    else buffer += ch;
  }
  return problems;
}

test('step R7 (track R): motion — only Primer durations and one easing, nothing moves under reduced motion, money, status and rows stand still', () => {
  const stylesCss = readFileSync(join(consoleDir, 'src', 'styles.css'), 'utf8');
  assert.deepEqual(motionProblems(stylesCss), []);
  assert.ok(/transition:/.test(stylesCss), 'styles.css has motion (else the rule checks nothing)');
  const tokensCss = readFileSync(join(consoleDir, 'src', 'tokens.css'), 'utf8');
  for (const [name, value] of [['--motion-fast', '100ms'], ['--motion-base', '200ms'], ['--motion-slow', '300ms'], ['--motion-ease', 'cubic-bezier(0.3, 0.8, 0.6, 1)']] as const) {
    assert.ok(tokensCss.includes(`${name}: ${value}; /* primer: --base-`), `${name} is the approved Primer value`);
  }
  // Положительные контроли: каждое правило краснеет на своём нарушении
  const ok = '@media (prefers-reduced-motion: no-preference) { button { transition: color var(--motion-fast) var(--motion-ease); } }';
  assert.deepEqual(motionProblems(ok), []);
  assert.match(motionProblems('button { transition: color var(--motion-fast) var(--motion-ease); }').join(), /moves under reduced motion/);
  assert.match(motionProblems(ok.replace('var(--motion-fast)', '0.15s')).join(), /a duration as a literal/);
  assert.match(motionProblems(ok.replace('var(--motion-ease)', 'ease-in-out')).join(), /an easing as a literal/);
  assert.match(motionProblems(ok.replace('button', 'td.money')).join(), /stand still/);
  assert.match(motionProblems(ok.replace('button', '.card .badge, a')).join(), /stand still/);
  assert.match(motionProblems(ok.replace('button', 'table tbody tr')).join(), /stand still/);
  assert.match(motionProblems('html { scroll-behavior: smooth; }').join(), /moves under reduced motion/);
});
