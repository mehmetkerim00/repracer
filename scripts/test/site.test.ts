import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Шаг 208 (решение владельца): живой сайт tmprice.com — `apps/site/`, копия выкладки Cloudflare Pages (шаг 207). Шаг 208
 * исправил неправду о продукте (замены 1–12 — docs/evidence/step208-site-claims.md), перенёс шрифт на свой сайт и добавил
 * favicon и превью ссылки. Правило держит три вещи [Р-146]:
 *   1. исправленные утверждения не возвращаются (редизайн впереди — правило ловит, если старый текст вернётся);
 *   2. страница не грузит ничего чужого: ни Google Fonts (адрес посетителя уходил Google), ни иного внешнего ресурса;
 *      внешние адреса — только ссылки mailto и метаданные превью, указывающие на сам сайт;
 *   3. каждая ссылка на свой файл ведёт на файл в `apps/site/` (выкладка — эта папка целиком), у шрифтов рядом — OFL.
 */

const SITE_DIR = fileURLToPath(new URL('../../apps/site/', import.meta.url));
const SITE_ORIGIN = 'https://tmprice.com/';

/**
 * Утверждения, которые сайт говорил неправдой (замены 1–12 шага 208), — без учёта регистра. Privacy Policy от 29.10 шаг
 * не трогал (решение владельца: её правят юристы), поэтому её раздел из проверки исключён.
 */
const CORRECTED_CLAIMS: Array<[RegExp, string]> = [
  [/\bebay\b/i, '1: eBay вне MVP (Р-251)'],
  [/\bwalmart\b/i, '1: Walmart вне MVP (Р-251)'],
  [/no accidental losses/i, '2: лестница к полу держит цену ниже пола до последней ступени'],
  [/impossible to sell at a loss/i, '3: лестница к полу и распродажа'],
  [/signed confirmation|without your signature/i, '3, 5: подписи нет — подтверждение и второй фактор'],
  [/no exceptions/i, '4: ступень лестницы и распродажа — исключения'],
  [/one switch starts sending/i, '4: бой включаем вместе (страж Р-247, второй фактор)'],
  [/physically unable/i, '5: цитата'],
  [/kept for good/i, '6: квитанция в консоли — 30 дней'],
  [/permanent/i, '7, 12: журнал остановок и ролей — 18 месяцев'],
  [/any screen/i, '8: выгрузка — шесть экранов'],
  [/feeds every channel/i, '9: остатки — только FBM на Amazon.com'],
  [/then step back up/i, '10: подъём при удержании — флагом, по умолчанию выключен'],
  [/sit side by side|conflicts between them are flagged/i, '11: значения рамок Amazon не читаются (A-30)'],
  [/stops everything/i, '12: кнопка останавливает цены, а не остатки'],
];

const ALLOWED_OG_KEYS = new Set(['og:url', 'og:image']);

function siteFiles(dir: string, base = ''): Set<string> {
  const out = new Set<string>();
  for (const name of readdirSync(join(dir, base))) {
    const rel = base ? `${base}/${name}` : name;
    if (statSync(join(dir, rel)).isDirectory()) for (const f of siteFiles(dir, rel)) out.add(f);
    else out.add(rel);
  }
  return out;
}

/** Текст страницы без раздела Privacy Policy (его шаг не правил) и без тегов */
function claimsText(html: string): string {
  return html.replace(/<section id="privacy"[\s\S]*?<\/section>/, '').replace(/<[^>]+>/g, ' ');
}

export function siteProblems(html: string, files: Set<string>): string[] {
  const problems: string[] = [];
  for (const [re, why] of CORRECTED_CLAIMS) {
    const m = claimsText(html).match(re);
    if (m) problems.push(`исправленное утверждение вернулось: «${m[0]}» (${why})`);
  }
  // Ресурсы, которые браузер грузит сам: link href, src, url() в стилях
  const loads: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*\bhref="([^"]+)"/g)) loads.push(m[1]);
  for (const m of html.matchAll(/\bsrc="([^"]+)"/g)) loads.push(m[1]);
  for (const m of html.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) loads.push(m[1]);
  for (const ref of loads) {
    if (/^(https?:)?\/\//i.test(ref)) { problems.push(`внешний ресурс: ${ref}`); continue; }
    if (/^data:/i.test(ref)) continue;
    const local = ref.replace(/^\.?\//, '').split(/[?#]/)[0];
    if (!files.has(local)) problems.push(`ссылка на файл, которого нет в apps/site: ${ref}`);
  }
  // Внешние адреса вне ресурсов: ссылки <a> — только mailto и якоря; метаданные — только на сам сайт
  for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) {
    const href = m[1];
    if (/^(mailto:|#)/.test(href)) continue;
    if (/^(https?:)?\/\//i.test(href)) problems.push(`внешняя ссылка: ${href}`);
    else if (!files.has(href.replace(/^\.?\//, '').split(/[?#]/)[0])) problems.push(`ссылка на файл, которого нет в apps/site: ${href}`);
  }
  for (const m of html.matchAll(/<meta\b[^>]*\bproperty="([^"]+)"[^>]*\bcontent="([^"]+)"/g)) {
    const [, key, value] = m;
    if (!/^https?:/i.test(value)) continue;
    if (!ALLOWED_OG_KEYS.has(key) || !value.startsWith(SITE_ORIGIN)) { problems.push(`внешний адрес в метаданных: ${key} = ${value}`); continue; }
    const local = value.slice(SITE_ORIGIN.length);
    if (local && !files.has(local)) problems.push(`превью ссылается на файл, которого нет в apps/site: ${value}`);
  }
  for (const key of ['og:title', 'og:description', 'og:image', 'og:url']) {
    if (!new RegExp(`property="${key}"`).test(html)) problems.push(`нет метаданных превью ${key}`);
  }
  if (!/<link\b[^>]*rel="icon"/.test(html)) problems.push('нет favicon');
  // Шрифт под OFL распространяется только вместе с текстом лицензии
  for (const f of files) {
    if (!/\.woff2?$/.test(f)) continue;
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '';
    if (![...files].some((g) => g.startsWith(dir) && /OFL[^/]*\.txt$/.test(g.slice(dir.length)))) problems.push(`у шрифта нет лицензии рядом: ${f}`);
  }
  return problems;
}

function readSite() {
  return { html: readFileSync(join(SITE_DIR, 'index.html'), 'utf8'), files: siteFiles(SITE_DIR) };
}

test('шаг 208: сайт без исправленной неправды, без чужих ресурсов, ссылки и превью целые', () => {
  const { html, files } = readSite();
  assert.ok(existsSync(join(SITE_DIR, 'index.html')));
  assert.deepEqual(siteProblems(html, files), []);
});

test('шаг 208: каждое правило краснеет на своей порче [Р-94]', () => {
  const { html, files } = readSite();
  const spoil = (from: string, to: string) => {
    assert.ok(html.includes(from), `порча не нашла «${from}»`);
    return html.replace(from, to);
  };
  const without = (name: string) => new Set([...files].filter((f) => f !== name));
  const cases: Array<[string, string, Set<string>, RegExp]> = [
    ['eBay снова в тексте', spoil('Amazon.com (US) only for now.', 'eBay and Walmart are in testing.'), files, /«eBay»/],
    ['убыток невозможен', spoil('No price cuts below break-even</h3>', 'Impossible to sell at a loss by accident</h3>'), files, /impossible to sell at a loss/i],
    ['хранится вечно', spoil('The full record is in the console for 30 days.', 'Kept for good.'), files, /kept for good/i],
    ['вечный журнал', spoil('An append-only journal</h3>', 'A permanent journal</h3>'), files, /permanent/i],
    ['все каналы', spoil('One shared pool sets the quantity', 'One shared pool feeds every channel and sets the quantity'), files, /feeds every channel/i],
    ['Google Fonts', spoil('<style>', '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Schibsted+Grotesk"><style>'), files, /внешний ресурс: https:\/\/fonts\.googleapis/],
    ['шрифт с чужого адреса', spoil('url(assets/fonts/schibsted-grotesk-latin-400-normal.woff2)', 'url(https://fonts.gstatic.com/s/x.woff2)'), files, /внешний ресурс: https:\/\/fonts\.gstatic/],
    ['нет файла шрифта', html, without('assets/fonts/schibsted-grotesk-latin-900-normal.woff2'), /нет в apps\/site: assets\/fonts\/schibsted-grotesk-latin-900/],
    ['нет картинки превью', html, without('assets/og-image.jpg'), /превью ссылается на файл, которого нет/],
    ['превью с чужого сайта', spoil('content="https://tmprice.com/assets/og-image.jpg"', 'content="https://cdn.example.invalid/og.jpg"'), files, /внешний адрес в метаданных: og:image/],
    ['нет лицензии шрифта', html, without('assets/fonts/OFL-SchibstedGrotesk.txt'), /у шрифта нет лицензии/],
    ['нет favicon', spoil('<link rel="icon" href="favicon.svg"', '<link rel="alternate" href="favicon.svg"').replace('<link rel="icon" href="favicon-32.png"', '<link rel="alternate" href="favicon-32.png"'), files, /нет favicon/],
  ];
  for (const [name, page, set, reason] of cases) {
    const problems = siteProblems(page, set);
    assert.ok(problems.some((p) => reason.test(p)), `${name}: ждали причину ${reason}, получили ${JSON.stringify(problems)}`);
  }
});

/**
 * Privacy Policy от 29.10 правят юристы, а не мы (решение владельца, шаг 208): раздел байт в байт тот, что в выкладке
 * `6168c388` (шаг 207). Новая редакция — вместе с этой суммой и решением о ней.
 */
const PRIVACY_SHA256_STEP_207 = 'dbb7857ede09e4af0ba0e46576364001a13d196bf33e04fbbeb88720dc30793c';

test('шаг 208: раздел Privacy Policy от 29.10 не тронут (решение владельца — его правят юристы)', () => {
  const { html } = readSite();
  const privacy = html.match(/<section id="privacy"[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.equal(createHash('sha256').update(privacy).digest('hex'), PRIVACY_SHA256_STEP_207);
});
