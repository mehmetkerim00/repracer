// Шаг 217.1 (решение владельца 2026-12-16): ложные находки Semgrep размечаются в коде, но только строкой над находкой, которая
// называет ПОЛНЫЙ идентификатор правила и причину: `// nosemgrep: <правило> -- <причина>`. Голая разметка (`// nosemgrep`) глушит все
// правила на строке, короткое имя правила ничего не говорит читателю, разметка в конце строки кода прячется от ревью. Правило [Р-146]
// держит это для всего кода, который сканирует Semgrep (security.yml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MENTION = /nosem(?:grep)?\b/i;
// Строка целиком: отступ, маркер комментария, полный идентификатор (не меньше трёх частей через точку), через запятую — ещё такие же,
// « -- » и причина не короче 15 знаков
const RULE_ID = '[a-z0-9_-]+(?:\\.[a-z0-9_-]+){2,}';
const WELL_FORMED = new RegExp(`^\\s*(?://|#) nosemgrep: ${RULE_ID}(?:, ${RULE_ID})* -- \\S.{14,}$`, 'i');

export function suppressionProblems(file: string, text: string): string[] {
  return text.split('\n').flatMap((line, i) =>
    MENTION.test(line) && !WELL_FORMED.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []);
}

const DIRS = ['apps', 'packages', 'services', 'tests', 'deploy', '.github'];
const files = (dir: string): string[] => {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (/\.(m?[jt]sx?|cjs|ya?ml)$/.test(e.name)) out.push(p);
  }
  return out;
};

test('step 217.1: a Semgrep suppression names the full rule and a reason, on its own line above the finding', () => {
  const ok = '    // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- привязанный шаблон без вложенных повторов';
  assert.deepEqual(suppressionProblems('x.ts', ok), []);
  // Положительные контроли: каждая неверная форма находится
  for (const bad of [
    '// nosemgrep',
    '// NOSEM',
    '// nosemgrep: regex_dos -- короткое имя правила ничего не называет',
    '// nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos',
    '// nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- коротко',
    'return /^a/.test(v); // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- разметка в конце строки кода',
  ]) assert.equal(suppressionProblems('x.ts', bad).length, 1, `the rule finds «${bad}»`);

  const root = fileURLToPath(new URL('../../', import.meta.url));
  const found = DIRS.filter((d) => existsSync(join(root, d))).flatMap((d) => files(join(root, d)))
    .flatMap((f) => suppressionProblems(f.slice(root.length), readFileSync(f, 'utf8')));
  assert.deepEqual(found, [], 'every nosemgrep in the scanned code names its rule and a reason');
});
