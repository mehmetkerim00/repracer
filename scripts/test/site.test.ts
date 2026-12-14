import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

/**
 * Шаг 208 (решения владельца): живой сайт tmprice.com — `apps/site/`, исходник выкладки Cloudflare Pages (шаг 207). Шаг 208 исправил
 * неправду о продукте (замены 1–12 — docs/evidence/step208-site-claims.md), перенёс шрифт на свой сайт, добавил favicon и превью ссылки
 * и — по разбору дизайн-критика — кнопку пилота, отдельную страницу Privacy, контраст подписей на тёмном и три начертания шрифта.
 * Правило держит это поведением страниц [Р-146]; у каждого правила своя порча и своя причина [Р-94].
 */

const SITE_DIR = fileURLToPath(new URL('../../apps/site/', import.meta.url));
const SITE_ORIGIN = 'https://tmprice.com/';
/** Страницы сайта и их адреса на Cloudflare Pages: `privacy.html` отдаётся по `/privacy` */
const PAGES: Record<string, string> = { '/': 'index.html', '/privacy': 'privacy.html' };

/**
 * Утверждения, которые сайт говорил неправдой (замены 1–12 шага 208), — без учёта регистра. Privacy Policy от 29.10 шаг не правил
 * (решение владельца: её правят юристы), поэтому её раздел из проверки исключён.
 */
const CORRECTED_CLAIMS: Array<[RegExp, string]> = [
  [/\bebay\b/i, '1: eBay вне MVP (Р-251)'],
  [/\bwalmart\b/i, '1: Walmart вне MVP (Р-251)'],
  [/no accidental losses/i, '2: лестница к полу держит цену ниже пола до последней ступени'],
  [/impossible to sell at a loss/i, '3: лестница к полу и распродажа'],
  [/signed confirmation|without your signature/i, '3, 5: подписи нет — подтверждение и второй фактор'],
  [/no exceptions/i, '4: ступень лестницы и распродажа — исключения'],
  [/one switch starts sending/i, '4: бой включаем вместе (страж Р-247, второй фактор)'],
  [/physically unable/i, '5: утверждение в тёмной полосе'],
  [/kept for good/i, '6: квитанция в консоли — 30 дней'],
  [/permanent/i, '7, 12: журнал остановок и ролей — 18 месяцев'],
  [/any screen/i, '8: выгрузка — шесть экранов'],
  [/feeds every channel/i, '9: остатки — только FBM на Amazon.com'],
  [/then step back up/i, '10: подъём при удержании — флагом, по умолчанию выключен'],
  [/sit side by side|conflicts between them are flagged/i, '11: значения рамок Amazon не читаются (A-30)'],
  [/stops everything/i, '12: кнопка останавливает цены, а не остатки'],
  [/request a demo/i, 'разбор критика: кнопка — «Request a pilot»'],
  [/the principle tmprice is built on/i, 'разбор критика: утверждение без подписи — не отзыв'],
];

/** Вопросы письма пилота (разбор критика, п. 1): размер магазина, число SKU, нынешний репрайсер */
const PILOT_MAIL_QUESTIONS = ['Store size', 'Number of SKUs', 'Repricer I use now'];

/**
 * Privacy Policy от 29.10 правят юристы, а не мы: раздел байт в байт тот, что в выкладке `6168c388` (шаг 207), только на своей странице
 * `/privacy`. Новая редакция — вместе с этой суммой и решением о ней.
 */
const PRIVACY_SHA256_STEP_207 = 'dbb7857ede09e4af0ba0e46576364001a13d196bf33e04fbbeb88720dc30793c';
const PRIVACY_SECTION = /<section id="privacy"[\s\S]*?<\/section>/;

/** WCAG 2.x AA для обычного текста */
const AA = 4.5;
/** Подписи на тёмной полосе — правила с этими классами в селекторе; фон — самый светлый из тёмно-зелёных (край градиента шапки) */
const DARK_SELECTOR = /\.(top|hero|nav|brand|shot-cap|quote|quote-band)\b/;
const DARK_BACKGROUNDS = ['--spruce', '--spruce-2', '--spruce-3'];

type Site = { pages: Record<string, string>; css: string; files: Set<string> };

function siteFiles(dir: string, base = ''): Set<string> {
  const out = new Set<string>();
  for (const name of readdirSync(join(dir, base))) {
    const rel = base ? `${base}/${name}` : name;
    if (statSync(join(dir, rel)).isDirectory()) for (const f of siteFiles(dir, rel)) out.add(f);
    else out.add(rel);
  }
  return out;
}

function readSite(): Site {
  const pages: Record<string, string> = {};
  for (const file of Object.values(PAGES)) pages[file] = readFileSync(join(SITE_DIR, file), 'utf8');
  return { pages, css: readFileSync(join(SITE_DIR, 'assets/site.css'), 'utf8'), files: siteFiles(SITE_DIR) };
}

/** Текст страницы без раздела Privacy Policy, без логотипа (пока строчными — решение владельца) и без тегов */
function visibleText(html: string): string {
  return html.replace(PRIVACY_SECTION, '').replace(/<(div|a) class="brand"[\s\S]*?<\/\1>/g, ' ')
    .replace(/<(style|script)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ');
}

/** Путь к файлу сайта по ссылке со страницы или из стилей; адрес страницы Pages — её файл */
function resolveLocal(ref: string, fromDir: string): string {
  const clean = ref.split(/[?#]/)[0]!;
  if (clean in PAGES) return PAGES[clean]!;
  const rel = clean.startsWith('/') ? clean.slice(1) : normalize(join(fromDir, clean)).replace(/\\/g, '/');
  return rel === '' || rel === '.' ? 'index.html' : rel;
}

function hex(value: string, vars: Record<string, string>): string | null {
  const v = value.trim().replace(/^var\((--[\w-]+)\)$/, (_, name: string) => vars[name] ?? '');
  return /^#[0-9a-f]{6}$/i.test(v) ? v : null;
}

function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function siteProblems({ pages, css, files }: Site): string[] {
  const problems: string[] = [];
  const index = pages['index.html'] ?? '';
  const privacy = pages['privacy.html'] ?? '';

  for (const [file, html] of Object.entries(pages)) {
    const text = visibleText(html);
    for (const [re, why] of CORRECTED_CLAIMS) {
      const m = text.match(re);
      if (m) problems.push(`${file}: исправленное утверждение вернулось: «${m[0]}» (${why})`);
    }
    // Разбор критика, п. 4: в тексте бренд пишется «TMPrice»; строчными — только логотип, адрес почты и домен
    for (const m of text.replace(/[\w.-]+@tmprice\.com|tmprice\.com/gi, ' ').matchAll(/\btm\s*price\b/gi)) {
      if (m[0] !== 'TMPrice') problems.push(`${file}: бренд написан «${m[0]}», а не «TMPrice»`);
    }
    // Ресурсы, которые браузер грузит сам: link href, src
    for (const m of html.matchAll(/<link\b[^>]*\bhref="([^"]+)"|\bsrc="([^"]+)"/g)) {
      const ref = (m[1] ?? m[2])!;
      if (/^(https?:)?\/\//i.test(ref)) { problems.push(`${file}: внешний ресурс: ${ref}`); continue; }
      if (!/^data:/i.test(ref) && !files.has(resolveLocal(ref, ''))) problems.push(`${file}: ссылка на файл, которого нет в apps/site: ${ref}`);
    }
    // Ссылки <a> — только mailto, якоря и свои страницы и файлы
    for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) {
      const href = m[1]!;
      if (/^(mailto:|#)/.test(href)) continue;
      if (/^(https?:)?\/\//i.test(href)) problems.push(`${file}: внешняя ссылка: ${href}`);
      else if (!files.has(resolveLocal(href, ''))) problems.push(`${file}: ссылка на файл, которого нет в apps/site: ${href}`);
    }
    // Метаданные: внешний адрес — только на сам сайт и только у og:url и og:image
    for (const m of html.matchAll(/<meta\b[^>]*\bproperty="([^"]+)"[^>]*\bcontent="([^"]+)"/g)) {
      const [, key, value] = m as unknown as [string, string, string];
      if (!/^https?:/i.test(value)) continue;
      if (!['og:url', 'og:image'].includes(key) || !value.startsWith(SITE_ORIGIN)) { problems.push(`${file}: внешний адрес в метаданных: ${key} = ${value}`); continue; }
      const local = value.slice(SITE_ORIGIN.length);
      if (local && !files.has(local)) problems.push(`${file}: превью ссылается на файл, которого нет в apps/site: ${value}`);
    }
    if (!/<link\b[^>]*rel="icon"/.test(html)) problems.push(`${file}: нет favicon`);
    // Разбор критика, п. 6: у картинок размеры; первая — fetchpriority=high, ниже первого экрана — lazy
    const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
    imgs.forEach((img, i) => {
      if (!/\bwidth="\d+"/.test(img) || !/\bheight="\d+"/.test(img)) problems.push(`${file}: у картинки нет width/height: ${img.slice(0, 80)}`);
      if (i === 0 && (!/fetchpriority="high"/.test(img) || /loading="lazy"/.test(img))) problems.push(`${file}: первая картинка без fetchpriority=high или ленивая`);
      if (i > 0 && !/loading="lazy"/.test(img)) problems.push(`${file}: картинка ниже первого экрана не ленивая: ${img.slice(0, 80)}`);
    });
  }

  for (const key of ['og:title', 'og:description', 'og:image', 'og:url']) {
    if (!new RegExp(`property="${key}"`).test(index)) problems.push(`index.html: нет метаданных превью ${key}`);
  }

  // Разбор критика, п. 2: Privacy — своей страницей /privacy, текст байт в байт; на главной — ссылка в подвале
  const section = privacy.match(PRIVACY_SECTION)?.[0] ?? '';
  if (createHash('sha256').update(section).digest('hex') !== PRIVACY_SHA256_STEP_207) problems.push('privacy.html: раздел Privacy Policy не тот, что в выкладке 6168c388');
  if (PRIVACY_SECTION.test(index)) problems.push('index.html: раздел Privacy Policy остался на главной');
  if (!/<footer>[\s\S]*<a\b[^>]*href="\/privacy"[^>]*>Privacy Policy<\/a>[\s\S]*<\/footer>/.test(index)) problems.push('index.html: в подвале нет ссылки на /privacy');
  // Старые ссылки вида tmprice.com/#privacy ведут к ссылке на страницу Privacy, а не в никуда
  if (!/\bid="privacy"[^>]*href="\/privacy"|href="\/privacy"[^>]*\bid="privacy"/.test(index)) problems.push('index.html: якорь #privacy не ведёт к ссылке на /privacy');
  // Решение владельца: /#privacy — сразу на /privacy встроенным скриптом по location.hash, без файлов; без JS остаётся ссылка в подвале
  for (const [file, html] of Object.entries(pages)) {
    if (/<script\b[^>]*\bsrc=/i.test(html)) problems.push(`${file}: скрипт файлом — разрешены только встроенные`);
  }
  const redirectsPrivacy = (hash: string) => {
    const went: string[] = [];
    const location = { hash, pathname: '/', href: `https://tmprice.com/${hash}`, replace: (u: string) => went.push(u), assign: (u: string) => went.push(u) };
    for (const m of index.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      try { runInNewContext(m[1]!, { location, window: { location } }, { timeout: 100 }); } catch { went.push('(ошибка скрипта)'); }
    }
    return went;
  };
  if (JSON.stringify(redirectsPrivacy('#privacy')) !== JSON.stringify(['/privacy'])) problems.push(`index.html: нет перехода #privacy → /privacy (скрипт сделал ${JSON.stringify(redirectsPrivacy('#privacy'))})`);
  for (const hash of ['', '#other', '#privacy-old']) {
    if (redirectsPrivacy(hash).length > 0) problems.push(`index.html: скрипт уводит со страницы при адресе «${hash || '(без якоря)'}»`);
  }

  // Разбор критика, п. 1: «Request a pilot» — письмом с темой и вопросами; рядом — адрес почты текстом
  const pilots = [...index.matchAll(/<a\b[^>]*href="(mailto:[^"]+)"[^>]*>Request a pilot<\/a>/g)].map((m) => decodeURIComponent(m[1]!.replace(/&amp;/g, '&')));
  if (pilots.length < 4) problems.push(`index.html: кнопок «Request a pilot» ${pilots.length}, нужны шапка, первый экран, после «How a pilot starts» и тёмная полоса`);
  for (const href of pilots) {
    if (!/[?&]subject=[^&]+/.test(href)) problems.push(`index.html: письмо пилота без темы: ${href.slice(0, 60)}`);
    for (const q of PILOT_MAIL_QUESTIONS) if (!href.includes(q)) problems.push(`index.html: в письме пилота нет вопроса «${q}»`);
  }
  const rows = [...index.matchAll(/<div class="[^"]*cta-row[^"]*">([\s\S]*?)<\/div>/g)].map((m) => m[1]!);
  if (rows.length < 3 || rows.some((r) => !/Request a pilot/.test(r) || !/>support@tmprice\.com</.test(r))) problems.push('index.html: у кнопки пилота не виден адрес почты текстом');

  // Стили: шрифты и картинки из CSS — свои файлы; начертаний ровно столько, сколько весов в правилах (разбор критика, п. 6)
  for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
    const ref = m[1]!;
    if (/^(https?:)?\/\//i.test(ref)) problems.push(`site.css: внешний ресурс: ${ref}`);
    else if (!/^data:/i.test(ref) && !files.has(resolveLocal(ref, 'assets'))) problems.push(`site.css: ссылка на файл, которого нет в apps/site: ${ref}`);
  }
  const faces = new Set([...css.matchAll(/@font-face\{[^}]*font-weight:(\d+)/g)].map((m) => m[1]!));
  const used = new Set([...css.replace(/@font-face\{[^}]*\}/g, '').matchAll(/font-weight:(\d+)/g)].map((m) => m[1]!));
  for (const w of used) if (!faces.has(w)) problems.push(`site.css: вес ${w} без своего начертания — браузер нарисует его искусственно`);
  for (const w of faces) if (!used.has(w)) problems.push(`site.css: начертание ${w} не используется, а грузится`);
  if (faces.size > 3) problems.push(`site.css: начертаний шрифта ${faces.size}, решение — не больше 3`);
  for (const f of files) {
    if (/\.woff2?$/.test(f) && !css.includes(f.replace(/^assets\//, ''))) problems.push(`файл шрифта ${f} лежит, но не подключён`);
    if (/\.woff2?$/.test(f) && !files.has(f.replace(/[^/]+$/, 'OFL-SchibstedGrotesk.txt'))) problems.push(`у шрифта нет лицензии рядом: ${f}`);
  }

  // Разбор критика, п. 5: текст на тёмно-зелёном — не ниже WCAG AA на самом светлом тёмном фоне
  const vars = Object.fromEntries([...css.matchAll(/(--[\w-]+):(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]));
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]!.split(',').map((x) => x.trim()).filter((x) => DARK_SELECTOR.test(x) && !/:hover|focus/.test(x));
    const color = m[2]!.match(/(?:^|;)\s*color:([^;]+)/)?.[1];
    if (selectors.length === 0 || !color) continue;
    const fg = hex(color, vars);
    if (!fg) { problems.push(`site.css: цвет текста на тёмном не разобран: ${selectors.join(', ')} → ${color}`); continue; }
    for (const bgVar of DARK_BACKGROUNDS) {
      const bg = vars[bgVar];
      if (bg && contrast(fg, bg) < AA) problems.push(`site.css: контраст ${selectors.join(', ')} ${fg} на ${bgVar} ${bg} — ${contrast(fg, bg).toFixed(2)} < ${AA}`);
    }
  }
  return problems;
}

test('шаг 208: сайт без исправленной неправды и чужих ресурсов; Privacy своей страницей; кнопка пилота; контраст AA; три начертания', () => {
  assert.ok(existsSync(join(SITE_DIR, 'index.html')) && existsSync(join(SITE_DIR, 'privacy.html')));
  assert.deepEqual(siteProblems(readSite()), []);
});

test('шаг 208: каждое правило краснеет на своей порче [Р-94]', () => {
  const site = readSite();
  const page = (file: string, from: string | RegExp, to: string): Site => {
    const html = site.pages[file]!;
    assert.ok(typeof from === 'string' ? html.includes(from) : from.test(html), `порча ${file} не нашла ${from}`);
    return { ...site, pages: { ...site.pages, [file]: html.replace(from, to) } };
  };
  const style = (from: string, to: string): Site => {
    assert.ok(site.css.includes(from), `порча site.css не нашла ${from}`);
    return { ...site, css: site.css.replace(from, to) };
  };
  const without = (name: string): Site => ({ ...site, files: new Set([...site.files].filter((f) => f !== name)) });
  const cases: Array<[string, Site, RegExp]> = [
    ['eBay снова в тексте', page('index.html', 'Amazon.com (US) only for now.', 'eBay and Walmart are in testing.'), /«eBay»/],
    ['убыток невозможен', page('index.html', 'No price cuts below break-even</h3>', 'Impossible to sell at a loss by accident</h3>'), /impossible to sell at a loss/i],
    ['хранится вечно', page('index.html', 'The full record is in the console for 30 days.', 'Kept for good.'), /kept for good/i],
    ['вечный журнал', page('index.html', 'An append-only journal</h3>', 'A permanent journal</h3>'), /permanent/i],
    ['все каналы', page('index.html', 'One shared pool sets the quantity', 'One shared pool feeds every channel and sets the quantity'), /feeds every channel/i],
    ['демо вместо пилота', page('index.html', />Request a pilot<\/a>/, '>Request a demo</a>'), /request a demo/i],
    ['подпись под утверждением', page('index.html', 'yourself.</p>', 'yourself.</p><p class="quote-by">The principle TMPrice is built on</p>'), /the principle tmprice is built on/i],
    ['бренд строчными в тексте', page('index.html', 'TMPrice prices your', 'Tmprice prices your'), /бренд написан «Tmprice»/],
    ['бренд с пробелом', page('index.html', 'TMPrice prices your', 'TM Price prices your'), /бренд написан «TM Price»/],
    ['Google Fonts', page('index.html', '<link rel="stylesheet" href="assets/site.css">', '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Schibsted+Grotesk">'), /внешний ресурс: https:\/\/fonts\.googleapis/],
    ['шрифт с чужого адреса', style('url(fonts/schibsted-grotesk-latin-400-normal.woff2)', 'url(https://fonts.gstatic.com/s/x.woff2)'), /site\.css: внешний ресурс: https:\/\/fonts\.gstatic/],
    ['нет файла шрифта', without('assets/fonts/schibsted-grotesk-latin-800-normal.woff2'), /нет в apps\/site: fonts\/schibsted-grotesk-latin-800/],
    ['вес без начертания', style('.hero h1{font-size:clamp(38px,4.8vw,58px);font-weight:800;', '.hero h1{font-size:clamp(38px,4.8vw,58px);font-weight:900;'), /вес 900 без своего начертания/],
    ['лишнее начертание', style(':root{', "@font-face{font-family:'Schibsted Grotesk';font-weight:900;src:url(fonts/schibsted-grotesk-latin-800-normal.woff2)}\n:root{"), /начертание 900 не используется/],
    ['больше трёх начертаний', style(':root{', "@font-face{font-family:'Schibsted Grotesk';font-weight:900;src:url(fonts/schibsted-grotesk-latin-800-normal.woff2)}\n:root{"), /начертаний шрифта 4/],
    ['нет картинки превью', without('assets/og-image.jpg'), /превью ссылается на файл, которого нет/],
    ['превью с чужого сайта', page('index.html', 'content="https://tmprice.com/assets/og-image.jpg"', 'content="https://cdn.example.invalid/og.jpg"'), /внешний адрес в метаданных: og:image/],
    ['нет лицензии шрифта', without('assets/fonts/OFL-SchibstedGrotesk.txt'), /у шрифта нет лицензии/],
    ['нет favicon', page('privacy.html', /<link rel="icon"[^>]*>\n<link rel="icon"[^>]*>/, ''), /privacy\.html: нет favicon/],
    ['Privacy изменена', page('privacy.html', 'Effective date: October 29, 2026.', 'Effective date: December 18, 2026.'), /раздел Privacy Policy не тот/],
    ['Privacy осталась на главной', page('index.html', '<footer>', `${site.pages['privacy.html']!.match(PRIVACY_SECTION)![0]}\n<footer>`), /остался на главной/],
    ['нет страницы Privacy', without('privacy.html'), /ссылка на файл, которого нет в apps\/site: \/privacy/],
    ['нет перехода #privacy', page('index.html', /<script>[\s\S]*?<\/script>\n/, ''), /нет перехода #privacy → \/privacy/],
    ['переход не туда', page('index.html', "location.replace('/privacy')", "location.replace('/privacy.html')"), /нет перехода #privacy → \/privacy/],
    ['переход при любом якоре', page('index.html', "if(location.hash==='#privacy')", ''), /уводит со страницы при адресе «#other»/],
    ['скрипт файлом', page('index.html', '</head>', '<script src="assets/privacy.js"></script>\n</head>'), /скрипт файлом/],
    ['подвал без Privacy', page('index.html', '<a id="privacy" href="/privacy">Privacy Policy</a>', 'Privacy Policy'), /в подвале нет ссылки на \/privacy/],
    ['письмо пилота без вопросов', page('index.html', /Repricer%20I%20use%20now/g, 'Anything%20else'), /нет вопроса «Repricer I use now»/],
    ['письмо пилота без темы', page('index.html', /\?subject=[^&]+&amp;/g, '?'), /письмо пилота без темы/],
    ['кнопка пилота без адреса рядом', page('index.html', /<span class="mail">[^<]*<a[^>]*>support@tmprice\.com<\/a><\/span>/, ''), /не виден адрес почты текстом/],
    ['кнопок пилота мало', page('index.html', /<div class="cta-row">\n    <a class="btn"[^>]*>Request a pilot<\/a>/, '<div class="cta-row">'), /кнопок «Request a pilot» 3/],
    ['серый текст на тёмном', style('--on-dark-muted:#A3B8A6;', '--on-dark-muted:#8AA18D;'), /контраст .*--spruce-3.* < 4\.5/],
    ['картинка без размеров', page('index.html', 'width="1440" height="1185" ', ''), /у картинки нет width\/height/],
    ['ниже первого экрана не ленивая', page('index.html', 'width="1440" height="1185" loading="lazy"', 'width="1440" height="1185"'), /не ленивая/],
    ['первая без fetchpriority', page('index.html', ' fetchpriority="high"', ''), /первая картинка без fetchpriority=high/],
  ];
  for (const [name, broken, reason] of cases) {
    const problems = siteProblems(broken);
    assert.ok(problems.some((p) => reason.test(p)), `${name}: ждали причину ${reason}, получили ${JSON.stringify(problems)}`);
  }
});
