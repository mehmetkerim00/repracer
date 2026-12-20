import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { describe, enabledCell, messagesFor, statusLineView, WALMART_UNPUBLISHED } from '@repracer/console-model';
import { buildStandWorlds, memoryStandDirectory, STAND_AUDIENCE, STAND_ISSUER, STAND_PEOPLE, STAND_USERS } from '@repracer/contract-tests/stand';
import { createAuthenticator, staticJwks } from '@repracer/identity';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import type { ShadowPage } from '@repracer/pricing-store-pg';
import { createStandApi, createStandServer, type ApiRequest, type ApiResponse, type LargeBodyCheck } from '../server/stand-server.ts';
import { launchBrowser, type Browser } from './browser.ts';
import { runNextBulkJob } from '@repracer/bulk-jobs';
import { handlersFor, runPendingJobs } from './run-jobs.ts';
import type { LiveWorld } from '@repracer/contract-tests/stand';
import { EMPTY_WORLD_ID, emptyWorld, emptyWorldConnect } from './empty-world.ts';
import { prepareStep107, SELLER107, type Step107World } from './step107-world.ts';
import { prepareStep109, SCOPE109_US, SELLER109_US } from './step109-world.ts';
import { chipProblems } from './chip-quiet.ts';
import { colorsWorld, TWO_AMAZON_NAMES } from './colors-world.ts';
import { HOLDER_FROM_PX, OFFERS_DENSITIES, type OffersDensity } from '../src/offers-layout.ts';

/**
 * Шаг 76 (предполётный прогон демо, ревью — находка 7): страница консоли исполняется настоящим браузером. Страница была ПУСТОЙ с шага 29
 * — код страницы тянул модули Node, — и ни один прогон этого не видел: все ходят через HTTP API. Правило `scripts/browser-imports.mjs`
 * ловит одну причину; этот прогон — любую: исключение при загрузке или отрисовке, ошибку экспорта, падение экрана. Стенд в памяти, Vite
 * так же, как у ведущего демо, безголовый Chrome.
 */

const root = fileURLToPath(new URL('..', import.meta.url));
const en = messagesFor('en');
const de = messagesFor('de');
const es = messagesFor('es');
const fr = messagesFor('fr');

/** Шаг 98 [Р-223]: строки словаря — значения-строки (не функции) всех уровней */
function dictionaryStrings(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === 'string') { const t = value.trim(); if (t) out.add(t); }
  else if (value && typeof value === 'object') for (const v of Object.values(value)) dictionaryStrings(v, out);
  return out;
}
/** Имена, которые не переводятся (глоссарий): бренд, каналы, Buy Box, Omnibus, Price Gate; коды — заглавными буквами и цифрами */
const KEPT_NAMES = /^(TMPrice|tmprice|Kaufland|Amazon|eBay|Otto|Walmart|Buy Box|Omnibus)$/;
/** Английские тексты словаря, которых нет в словаре языка: на его экране такой текст — непереведённая строка */
function englishOnly(target: typeof en): string[] {
  const own = dictionaryStrings(target);
  return [...dictionaryStrings(en)].filter((t) => !own.has(t) && /[A-Za-z]{2}/.test(t) && !KEPT_NAMES.test(t) && !/^[A-Z0-9_./-]+$/.test(t));
}
/**
 * Шаг 98 [Р-223]: правило «на экране испанского или французского нет английской строки словаря» — видимый текст (узлы текста целиком)
 * и подписи для диктора, подсказки и заполнители полей. Исключения — только то, что глоссарий не переводит (бренд, каналы, коды)
 */
const UNTRANSLATED = (english: readonly string[]) => `(() => {
  const english = new Set(${JSON.stringify(english)});
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = (n.textContent || '').trim();
    if (!t || !english.has(t)) continue;
    const el = n.parentElement;
    if (!el || el.closest('script, style, [hidden]') || el.getClientRects().length === 0) continue;
    out.push(t);
  }
  for (const el of document.querySelectorAll('[aria-label], [title], [placeholder]')) {
    for (const a of ['aria-label', 'title', 'placeholder']) {
      const v = (el.getAttribute(a) || '').trim();
      if (v && english.has(v)) out.push(a + ': ' + v);
    }
  }
  return [...new Set(out)];
})()`;
let stand: ReturnType<typeof createStandServer> | null = null;
let vite: ViteDevServer | null = null;
let browser: Browser | null = null;
let pageUrl = '';
/** Шаг 125 (П6): что SPA переслала серверу со своего log-in URI — смоук утверждает это, а сервер стенда уводит её обратно, как к Amazon */
const amazonLoginSeen: unknown[] = [];
let smokeWorldId = '';
/** Шаг 87: два экземпляра API на одних мирах — профиль eu (Kaufland, немецкий, Omnibus) и профиль us; сервер стенда ходит в текущий */
let euApi: ReturnType<typeof createStandApi>;
let usApi: ReturnType<typeof createStandApi>;
/** Шаг 88 [Р-213]: профиль us с флагом расширенных ролей — вход предлагает пять ролей */
let extendedApi: ReturnType<typeof createStandApi>;
// Шаг 219: обёртки тестов не несут проверку большого тела — она необязательна; без неё у сервера малый предел
let currentApi: ((req: ApiRequest) => Promise<ApiResponse>) & { largeBody?: LargeBodyCheck };
/** Шаг 100 (A): стенд, где у входящего ровно одно рабочее пространство */
let soloApi: ReturnType<typeof createStandApi>;
/** Шаг 121 (QA-A): стенд, который знает свою сборку, — подвал страницы называет её человеку */
let buildApi: ReturnType<typeof createStandApi>;
const SMOKE_BUILD = { sha: '0123abc', builtAt: '2026-11-11T10:00:00.000Z' };
/** Шаг 107 [Р-232, Р-233]: своё пространство Amazon — продавцы с SellerId в снимке и рамки цены канала у двух предложений */
let step107Api: ReturnType<typeof createStandApi>;
let step109: { writeScopeId: string };
/** Шаг 223: свой мир остатков — сначала без источника, затем с источником, который назвал число товару (шаг 160) */
let step223: { api: ReturnType<typeof createStandApi>; nameFigure: () => Promise<void> };
// Шаг 109.1: мир Amazon стенда с единицей amazon.com в долларах — профиль us
let step109UsApi: ReturnType<typeof createStandApi>;
/** Шаг 176 [Р-256]: развёртывание «клиентский интерфейс — только Amazon US» — клиентские миры (пустой и amazon.com) */
let clientApi: ReturnType<typeof createStandApi>;
let clientAmazonWorldId = '';
/** Шаг 112 [Р-238]: 16 синтетических предложений трёх площадок с цветами товаров (профиль us) */
let colorsApi: ReturnType<typeof createStandApi>;
/** Шаг R6c: свой экземпляр мира цветов — путь остатков выбирается в тесте, и это не задевает тестов мира цветов */
let inventoryApi: ReturnType<typeof createStandApi>;
/** Шаг R6f: свой стенд списка пространств — смоук-мир (только чтение) и копия «цветов» в тени (остановку витрины ставит тест) */
let workspacesApi: ReturnType<typeof createStandApi>;
let workspacesColors: LiveWorld;
/** Шаг R7: мир цветов с двумя аккаунтами Amazon и товарами в хранилище остатков; источник остатков заводит тест */
let twoAccountsApi: ReturnType<typeof createStandApi>;
let twoAccounts: LiveWorld;
/** Шаг R7: тот же мир с источником остатков, который назвал число, — обновление экранов с числами на месте */
let stockedApi: ReturnType<typeof createStandApi>;
/** Шаг R7: мир цветов теста назначения стратегии — назначение меняет мир */
let motionApi: ReturnType<typeof createStandApi>;
let motionLive: LiveWorld;
/** Шаг R7 (решение владельца 2026-12-21): мир цветов с источником, назвавшим число, и подключениями; подтверждение записи количества [Р-202] переключает тест */
let stockOff: { api: ReturnType<typeof createStandApi>; confirm: (on: boolean) => void };
/** Шаг 177 (#39): мир цветов — 16 предложений на трёх витринах США; на нём выбор переживает смену фильтра */
let colorsLive: LiveWorld;
let step109Us: { writeScopeId: string };
let step107: Step107World;
/** Шаг 99: мир смоука — по нему исполняются задания импорта (исполнителя у смоука нет, задания зовутся из теста) */
let smokeLive: LiveWorld;
/** Шаг 96: подменённый ответ отчёта о поле (страницы по 50 и схлопывание повторов); null — настоящий ответ стенда */
let syntheticDangerous: unknown = null;

/** Синтетический отчёт о поле: 24 одинаковых удержания одного предложения и 106 разных — 107 строк после схлопывания, три страницы */
function syntheticFloorReport(worldId: string) {
  const reason = { code: 'CAPPED_AT_MIN_PRICE', title: 'Target capped at your minimum price', text: 'Target capped at your minimum price.', problems: [], limit: null, withheld: [] };
  const unit = (i: number) => ({ writeScopeId: `smoke-hold-${i}`, channel: 'KAUFLAND', marketplace: 'de', externalUnitId: `u-${i}`, channelProductRef: `p-${i}`, condition: 'NEW', gtin: null, label: `Synthetic lamp ${i} · kaufland.de`, name: `Synthetic lamp ${i}`, storefront: { channel: 'KAUFLAND', letter: 'k', full: 'kaufland.de', short: null } });
  const at = (i: number) => new Date(Date.UTC(2026, 9, 15, 12) - i * 600_000).toISOString();
  const items = [
    ...Array.from({ length: 24 }, (_, i) => ({ at: at(i), unit: unit(0), kind: 'CAPPED', target: '€9.99', floor: '€14.00', below: '€4.01', reason, decisionId: null })),
    ...Array.from({ length: 106 }, (_, i) => ({ at: at(24 + i), unit: unit(i + 1), kind: 'CAPPED', target: '€9.99', floor: '€14.00', below: '€4.01', reason, decisionId: null })),
  ];
  return {
    worldId, phrase: 'in the last 7 days', from: at(130), to: at(0), clipped: false,
    headline: '107 price reductions prevented by your floor in the last 7 days', floorNote: null, floorHolds: { count: 130, offers: 107, clearanceCount: 0, withoutFloor: [], items },
    gateHeadline: 'Your bounds stopped 0 dangerous changes in the last 7 days', count: 0, prevented: [], worst: null, byUnit: [], byBound: [], items: [], truncated: false, gaps: [],
  };
}

/**
 * Шаг 96.2: вкладка «Prevented by rules» как на живом скрине демо — 12 предложений по 11 одинаковых удержаний и поправок (×11), у всех
 * «set to the floor», двойная пилюля, длинная причина и пустая колонка «Beyond bound». `dangerous` добавляет один опасный отказ Gate —
 * тогда колонка «Beyond bound» появляется
 */
function demoLikeFloorReport(worldId: string) {
  const reason = { code: 'CAPPED_AT_MIN_PRICE', title: 'Target capped at your minimum price', text: 'Target capped at your minimum price.', problems: [], limit: null, withheld: [] };
  const unit = (i: number) => ({ writeScopeId: `smoke-like-${i}`, channel: 'KAUFLAND', marketplace: 'de', externalUnitId: `l-${i}`, channelProductRef: `lp-${i}`, condition: 'NEW', gtin: null, label: `Synthetic clock ${i} · kaufland.de`, name: `Synthetic clock ${i}`, storefront: { channel: 'KAUFLAND', letter: 'k', full: 'kaufland.de', short: null } });
  const at = (i: number) => new Date(Date.UTC(2026, 9, 15, 12) - i * 300_000).toISOString();
  const items = Array.from({ length: 132 }, (_, n) => ({ at: at(n), unit: unit(n % 12), kind: 'CAPPED', target: `€${(8.99 + (n % 12) * 0.5).toFixed(2)}`, floor: `€${(14 + (n % 3)).toFixed(2)}`, below: `€${(5.01 - (n % 12) * 0.5 + (n % 3)).toFixed(2)}`, reason, decisionId: null }));
  return {
    worldId, phrase: 'in the last 7 days', from: at(132), to: at(0), clipped: false,
    headline: '132 price reductions prevented by your floor in the last 7 days', floorNote: null, floorHolds: { count: 132, offers: 12, clearanceCount: 0, withoutFloor: [], items },
    gateHeadline: 'Your bounds stopped 0 dangerous changes in the last 7 days', count: 0, prevented: [], worst: null, byUnit: [], byBound: [], items: [], truncated: false, gaps: [],
  };
}
function demoLikeRejected(worldId: string, dangerous = false) {
  const capped = { code: 'CAPPED_AT_MIN_PRICE', title: 'Target capped at your minimum price', text: 'The target from competitor prices was below your minimum price — capped at €14.00.', problems: [], limit: null, withheld: [] };
  const below = { code: 'BELOW_MIN_PRICE', title: 'Below your minimum price', text: 'The price €12.20 is below your minimum price €14.00 — the safety checks refused it.', problems: [], limit: null, withheld: [] };
  // Шаг 137 (BUG-03): отказ Gate — «Rejected», а не поправка; одно состояние у страницы теперь — две причины подтягивания к границе
  const margin = { code: 'CAPPED_AT_MARGIN_FLOOR', title: 'Target capped at the margin floor', text: 'The target from competitor prices was below your margin floor — capped at €15.00.', problems: [], limit: null, withheld: [] };
  const unit = (i: number) => ({ writeScopeId: `smoke-like-${i}`, channel: 'KAUFLAND', marketplace: 'de', externalUnitId: `l-${i}`, channelProductRef: `lp-${i}`, condition: 'NEW', gtin: null, label: `Synthetic clock ${i} · kaufland.de`, name: `Synthetic clock ${i}`, storefront: { channel: 'KAUFLAND', letter: 'k', full: 'kaufland.de', short: null } });
  const at = (i: number) => `Oct 15, ${String(12 - Math.floor(i / 12)).padStart(2, '0')}:${String(59 - (i % 12) * 4).padStart(2, '0')}`;
  const items = [
    ...Array.from({ length: 132 }, (_, n) => ({ kind: 'STRATEGY_CAP', tone: 'progress', at: at(n), unit: unit(n % 12), productRef: null, proposed: '€12.49', current: '€18.50', change: '−32.5%',
      limit: 'your minimum price €14.00', set: '€14.00', deviation: null, status: 'ADJUSTED_TO_LIMIT', dangerous: false, reason: capped, decisionId: null })),
    ...Array.from({ length: 12 }, (_, n) => ({ kind: 'STRATEGY_CAP', tone: 'progress', at: at(n), unit: unit(n), productRef: null, proposed: '€12.20', current: '€18.50', change: '−34.1%',
      limit: 'minimum-margin floor €15.00', set: '€15.00', deviation: null, status: 'ADJUSTED_TO_LIMIT', dangerous: false, reason: margin, decisionId: null })),
    ...(dangerous ? [{ kind: 'GATE', tone: 'stop', at: at(0), unit: unit(0), productRef: null, proposed: '€3.00', current: '€18.50', change: '−83.8%',
      limit: 'your minimum price €14.00', set: '€18.50', deviation: '−78.6%', status: 'REJECTED', dangerous: true, reason: below, decisionId: null }] : []),
  ];
  return {
    worldId, headline: `Your bounds adjusted 144 prices to a limit and rejected ${dangerous ? 1 : 0} proposals`,
    summary: { dangerous: dangerous ? 1 : 0, adjusted: 144, rejected: dangerous ? 1 : 0, unresolvable: 0, floorAboveCeiling: 0, limiterHolds: 0, stops: 0, inputRejects: 0, halts: 0 },
    groups: [{ code: 'CAPPED_AT_MIN_PRICE', title: 'Target capped at your minimum price', count: 132 }, { code: 'CAPPED_AT_MARGIN_FLOOR', title: 'Target capped at the margin floor', count: 12 },
      ...(dangerous ? [{ code: 'BELOW_MIN_PRICE', title: 'Below your minimum price', count: 1 }] : [])],
    items, gaps: [],
  };
}
let syntheticRejected: unknown = null;
/** Шаг 100 (E): чип движения конкурента у первой строки настоящей страницы решений — в мире смоука у предложений один снимок, сравнивать не с чем */
let decisionChip: { chip: string; full: string } | null = null;
/** Шаг 101 (C): таблица конкурентов квитанции под фильтром — у шага снимка настоящей квитанции (в мире смоука стратегий с фильтром нет) */
let receiptCompetitors: unknown = null;
/** Снимки после R1a: правка ответа квитанции — итог, удержанный тенью (в смоук-мире записи боевые) */
let receiptPatch: ((body: Record<string, unknown>) => void) | null = null;
/** Шаг 191 (E3): строка состояния с остановкой и данными разной свежести рядом — для сравнения тонов, иконок и снимков обеих тем */
let statusPatch: ((body: Record<string, unknown>) => void) | null = null;
/** Шаг 148: правка ответа Offers — строка с пустыми значениями (в смоук-мире у всех предложений есть цена и границы) */
let productsPatch: ((body: { rows: Array<Record<string, unknown>> }) => void) | null = null;
/** Шаг R1b: правка ответа журнала цен — лента недели тени (в смоук-мире записи боевые) */
let feedPatch: ((body: { items: Array<Record<string, unknown>>; counts: Record<string, number> }) => void) | null = null;
/** Шаг R1b: правка списка пространств — пространство смоука помечено демо (полоса демо на каждом экране, Р-151) */
let worldsPatch: ((body: Array<Record<string, unknown>>) => void) | null = null;
/** Шаг 196.3 (D-01): ответ Offers задерживается — видно, что держит экран, пока идёт загрузка фильтра, поиска или порядка */
let productsDelayMs = 0;
/** Шаг 152: правка ответа индекса Costs & floors — строка без границ (в смоук-мире у всех предложений границы заданы) */
let boundsPatch: ((body: { items: Array<Record<string, unknown>> }) => void) | null = null;
/** Шаг R7: превью стратегии отдаёт экрану не больше N строк (в продукте — 50) — итог и подтверждение считают все предложения */
let previewRowsCut: number | null = null;
/**
 * Шаг R7: в смоук-мире одно решение, а возврату из квитанции нужны длинные таблицы. Строки ответов размножены до `rows`, у каждой — своё решение
 * `r7-<n>`; квитанция любого из них — настоящее решение мира `decisionId`. `wide` — имя предложения, с которым таблица шире рамки
 */
let manyReceipts: { decisionId: string; rows: number; wide?: boolean } | null = null;
/** Шаг R7: задержка ответов, чей адрес подходит под выражение, — состояние «обновляется» видно на каждом прогоне */
let slow: { match: RegExp; ms: number } | null = null;
/** Шаг 168: правка ответа Inventory — строка «требует внимания» (в смоук-мире у товаров нет ни расхождения, ни порога выставления) */
let stockPatch: ((body: { rows: Array<Record<string, unknown>> }) => void) | null = null;
/** Шаг 170: правка ответа чеклиста готовности — аккаунт мира смоука становится теневым аккаунтом синтетической тени (их карточки — одно) */
let readinessPatch: ((body: { accounts: Array<Record<string, unknown>> }) => void) | null = null;
/** Трек R, шаг R5: правка ответа Stop pricing — один аккаунт и одна витрина с покрытием всего пространства (строка «These cover the same N offers») */
let stopPatch: ((body: Record<string, unknown>) => void) | null = null;

/** Шаг 139 (BUG-02): решение мира смоука у удержанных строк тени — только на время своего теста (ссылка «Why this price» из тени) */
let shadowDecisionId: string | null = null;

/** Синтетическая неделя тени для смоука адаптива: только форма экрана, ничего из базы */
function syntheticShadow() {
  const page = (now: string, sinceDays = 7): ShadowPage => {
    const until = Date.parse(now);
    const at = (msAgo: number) => new Date(until - msAgo).toISOString() as never;
    const hour = 3_600_000;
    return {
      summary: { since: at(sinceDays * 24 * hour), until: at(0), decisions: 3070, changes: 505, floorHeld: 131, ceilingHeld: 0, heldWrites: 719,
        heldPriceWrites: 515, heldQuantityWrites: 204, wouldSpendBudget: 10, wouldSpendUnconfirmed: 10, floorSavings: [{ currency: 'EUR', minor: 188826 }], floorSavingsHolds: 626, floorHoldOffers: 18 },
      rows: Array.from({ length: 12 }, (_, i) => ({ channelWriteId: `smoke-write-${i}`, writeScopeId: `smoke-scope-${i}`, channel: 'KAUFLAND', channelAccountId: 'smoke-account',
        sku: `syn-smoke-${100 + i}`, title: `Synthetic desk lamp, size ${i + 1}`, marketplace: 'de', field: i % 3 === 0 ? 'QUANTITY' : 'PRICE',
        amountMinor: i % 3 === 0 ? null : 1838 + i, currency: i % 3 === 0 ? null : 'EUR', quantity: i % 3 === 0 ? 24 : null, priceDecisionId: i % 3 === 0 ? null : shadowDecisionId,
        wouldSpendBudget: i === 0, finishedAt: at(i * hour) })),
      total: 719,
      accounts: [{ channelAccountId: 'smoke-account', channel: 'KAUFLAND', displayName: 'Kaufland', externalAccountId: 'syn-smoke-account', writeMode: 'SHADOW',
        authStatus: 'ACTIVE', changedAt: null, changedByMembershipId: null, changedFrom: null, offers: 200, engineScopes: 200 }],
      properties: [
        { channel: 'AMAZON', marketplace: 'ATVPDKIKX0DER', country: 'US', property: 'DAY_BOUNDARY', value: null, status: 'UNKNOWN', question: 'A-03', closesBy: 'SHADOW_READ', source: 'synthetic' },
        { channel: 'AMAZON', marketplace: 'ATVPDKIKX0DER', country: 'US', property: 'PRICE_TAX_BASIS', value: 'NET', status: 'CONSERVATIVE', question: 'A-02', closesBy: 'FIRST_LIVE_WRITE', source: 'synthetic' },
      ],
      digests: [{ periodStart: at(14 * 24 * hour), periodEnd: at(7 * 24 * hour), decisions: 2900, heldWrites: 700, floorSavings: [{ currency: 'EUR', minor: 150000 }],
        deliveredAt: at(7 * 24 * hour - hour), deliveryKind: 'DRY_RUN' }],
      decisionsByHour: Array.from({ length: sinceDays * 24 }, (_, i) => ({ hour: at((i + 1) * hour), decisions: 18 + (i % 7) })),
    };
  };
  return {
    shadowPage: async (_tenantId: string, now: string, query: { sinceDays?: number }) => page(now, query.sinceDays ?? 7),
    switchWriteMode: async () => ({ status: 'NOT_OWNER' as const }),
  };
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createNetServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

before(async () => {
  const issuer = createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  // Шаг 85: у мира сценария в памяти тени нет (экран отвечает 404) — смоуку адаптива нужен и экран тени, поэтому у смоук-мира — синтетическая
  // неделя тени: плитки, график по дням, сводка, аккаунт, свойства витрин, письмо и строки удержанных записей (числа выдуманы, как у демо)
  const worlds = (await buildStandWorlds({ filter: (s) => s.id === 'kaufland/pipeline/happy-path' })).map((w) => ({ ...w, shadow: syntheticShadow() }));
  /**
   * Шаг 93: у предложения смоук-мира — заметка канала «снят с публикации» (самая длинная пилюля и строка таблицы Offers), чтобы правило
   * ширины таблицы видело колонку «Channel says» (шаг 89 нашёл её переполнение проходом, а не смоуком — в мирах смоука заметок не было)
   */
  const w0 = worlds[0]!;
  smokeLive = w0;
  const scope0 = (await w0.view(STAND_USERS[0] as never) as { state: { scopes: Array<{ channelAccountId: string; marketplace: string; channelProductRef: string; condition: string }> } }).state.scopes[0]!;
  await w0.store.recordPricingHealth(w0.tenantId, scope0.channelAccountId, {
    marketplace: scope0.marketplace, channelProductRef: scope0.channelProductRef, condition: scope0.condition, issueType: WALMART_UNPUBLISHED,
    occurredAt: w0.clock.iso(), competitivePriceThreshold: { amountMinor: 1999, currency: 'EUR' }, sourceEventId: 'smoke-unpublished',
  } as never);
  // Шаг 87: рядом — пустое рабочее пространство (онбординг и подключение предлагают каналы и витрины профиля)
  const empty = emptyWorld(worlds[0]!.clock);
  // Счётчики пустого пространства говорят «есть витрина ЕС»: тогда вкладку Omnibus в профиле us прячет ИМЕННО профиль, а в eu она на месте
  const counters = empty.store.worldCounters.bind(empty.store);
  (empty.store as { worldCounters: typeof counters }).worldCounters = async (...args) => ({ ...(await counters(...args)), euStorefronts: true });
  const all = [...worlds, empty];
  const identity: Parameters<typeof createStandApi>[1] = {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(all) }),
    simulator: { token: (a) => issuer.token(a.subject, { email: a.email, extra: { name: a.displayName } }), expiresInSeconds: 900 },
  };
  /**
   * Шаг 103 [Р-228]: у смоук-мира — аккаунт Kaufland на экране Channels (как у мира тенанта): карточка аккаунта со стратегией по умолчанию
   * для новых предложений. Аккаунт — тот же, что у предложений мира, данные синтетические
   */
  const smokeAccount = w0.accounts[0]!;
  const smokeConnect: typeof emptyWorldConnect = {
    connectable: () => [],
    connections: async () => ({
      accounts: [{
        channelAccountId: smokeAccount.channelAccountId, channel: smokeAccount.channel, region: null, marketplaces: [...smokeAccount.marketplaces], externalAccountId: 'syn-smoke-account',
        authStatus: 'ACTIVE', accessBlockers: [], writeMode: 'SHADOW', connectedAt: w0.clock.iso() as never, offers: 200, unmanagedOffers: 0, shadowDecisions24h: 3070,
        credentialObtainedAt: null, credentialVerifiedAt: null, credentialCheckFailures: 0, oauth: false, discoveryCircleStartedAt: null, discoveryCircleCompletedAt: null, catalogSources: [],
        otherTools: 'NONE', otherToolsAnsweredAt: w0.clock.iso() as never, quantityWritesConfirmed: true, externalEdits24h: 0,
      }],
      pending: [],
    }),
    start: async () => ({ status: 'UNAVAILABLE' }),
    callback: async () => ({ status: 'BAD_CALLBACK' }),
    cancel: async () => false,
    // Шаг 125 (П6): «продолжить у Amazon» — адрес на той же странице: смоук видит, что браузер ушёл по ответу сервера, и не ходит в сеть
    amazonLogin: async (_tenantId, input) => { amazonLoginSeen.push(input); return { status: 'CONTINUE', continueUrl: `${pageUrl}?continued-from-amazon-login` }; },
  };
  smokeWorldId = w0.id;
  const connect = (worldId: string) => (worldId === EMPTY_WORLD_ID ? emptyWorldConnect : worldId === w0.id ? smokeConnect : null);
  // Основной стенд — профиль eu: смоук Kaufland и немецкие проходы шагов 76–86 гоняются на нём (Европа заморожена, не удалена)
  euApi = createStandApi(all, identity, { defaultLocale: 'en', market: 'eu', connect, people: STAND_PEOPLE });
  usApi = createStandApi(all, identity, { market: 'us', connect, people: STAND_PEOPLE });
  extendedApi = createStandApi(all, identity, { market: 'us', connect, extendedRoles: true, people: STAND_PEOPLE });
  soloApi = createStandApi([w0], identity, { defaultLocale: 'en', market: 'eu', connect, people: STAND_PEOPLE });
  buildApi = createStandApi([w0], identity, { defaultLocale: 'en', market: 'eu', connect, people: STAND_PEOPLE, build: SMOKE_BUILD });
  // Шаг 107: мир Amazon стенда — своим каталогом и входом, как у теста консоли; профиль eu (витрина amazon.de)
  const amazon107 = await buildStandWorlds({ filter: (sc) => sc.id === SELLER107 });
  step107Api = createStandApi(amazon107, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(amazon107) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'eu', people: STAND_PEOPLE });
  const token107 = await step107Api({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
  step107 = await prepareStep107(amazon107[0]!, step107Api, { authorization: `Bearer ${(token107.body as { accessToken: string }).accessToken}`, cookie: 'repracer_locale=en' });
  // Шаг 223: источник — тем же запросом, что у продавца; остаток одного товара — импортом в хранилище мира
  const stock223 = await buildStandWorlds({ filter: (sc) => sc.id === 'kaufland/pipeline/happy-path' });
  const api223 = createStandApi(stock223, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(stock223) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'eu', people: STAND_PEOPLE });
  let named223: Promise<void> | null = null;
  step223 = { api: api223, nameFigure: () => (named223 ??= nameFigure(api223, stock223[0]!, 59)) };
  // Шаг 109: последняя сводка конкурентов — у предложения «рамки шире наших» (его страницу Competition шаг 107 не смотрит)
  step109 = await prepareStep109(amazon107[0]!, step107.insideScopeId);
  // Шаг 109.1: профиль us — единица amazon.com в долларах; в сводке ещё предложение в евро, которое блок не печатает
  const amazonUs = await buildStandWorlds({ filter: (sc) => sc.id === SELLER109_US, amazonIds: [SELLER109_US] });
  step109UsApi = createStandApi(amazonUs, {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory(amazonUs) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'us', people: STAND_PEOPLE });
  step109Us = await prepareStep109(amazonUs[0]!, SCOPE109_US, { foreign: 'EUR' });
  clientAmazonWorldId = amazonUs[0]!.id;
  clientApi = createStandApi([amazonUs[0]!, empty], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([amazonUs[0]!, empty]) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'us', clientChannels: 'AMAZON_US', connect: (worldId) => (worldId === EMPTY_WORLD_ID ? emptyWorldConnect : null), people: STAND_PEOPLE });
  const colors = colorsWorld(w0.clock);
  colorsLive = colors;
  colorsApi = createStandApi([colors], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([colors]) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'us', people: STAND_PEOPLE });
  const inventoryWorld = colorsWorld(w0.clock);
  inventoryApi = createStandApi([inventoryWorld], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([inventoryWorld]) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'us', people: STAND_PEOPLE });
  // Шаг R6f: смоук-мир (данные конкурентов и карточка аккаунта на Channels; только чтение) и своя копия «цветов» в тени (остановку ставит тест)
  workspacesColors = colorsWorld(w0.clock, 'r6f-colors-tenant', { writeMode: 'SHADOW' });
  workspacesApi = createStandApi([w0, workspacesColors], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([w0, workspacesColors]) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'global', connect, people: STAND_PEOPLE });
  const colorsStand = (world: LiveWorld) => createStandApi([world], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([world]) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'us', people: STAND_PEOPLE });
  twoAccounts = colorsWorld(w0.clock, 'r7-colors-tenant', { secondAmazon: true });
  twoAccountsApi = colorsStand(twoAccounts);
  const stocked = colorsWorld(w0.clock, 'r7-stocked-tenant', { secondAmazon: true });
  stockedApi = colorsStand(stocked);
  await nameFigure(stockedApi, stocked, 59);
  motionLive = colorsWorld(w0.clock, 'r7-motion-tenant');
  motionApi = colorsStand(motionLive);
  const offLive = colorsWorld(w0.clock, 'r7-stock-off-tenant', { secondAmazon: true });
  let offConfirmed = false;
  const offConnect: typeof emptyWorldConnect = {
    ...smokeConnect,
    connections: async () => ({
      accounts: offLive.accounts.map((a) => ({
        channelAccountId: a.channelAccountId, channel: a.channel, region: null, marketplaces: [...a.marketplaces], externalAccountId: `syn-${a.channelAccountId}`,
        authStatus: 'ACTIVE' as const, accessBlockers: [], writeMode: 'SHADOW' as const, connectedAt: w0.clock.iso() as never, offers: 16, unmanagedOffers: 0, shadowDecisions24h: 0,
        credentialObtainedAt: null, credentialVerifiedAt: null, credentialCheckFailures: 0, oauth: false, discoveryCircleStartedAt: null, discoveryCircleCompletedAt: null, catalogSources: [],
        otherTools: 'NONE' as const, otherToolsAnsweredAt: w0.clock.iso() as never, quantityWritesConfirmed: offConfirmed, externalEdits24h: 0,
      })),
      pending: [],
    }),
  };
  const offApi = createStandApi([offLive], {
    authenticator: createAuthenticator({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer.jwks), directory: memoryStandDirectory([offLive]) }),
    simulator: identity.simulator,
  }, { defaultLocale: 'en', market: 'us', people: STAND_PEOPLE, connect: (worldId) => (worldId === offLive.id ? offConnect : null) });
  await nameFigure(offApi, offLive, 59);
  // Стенд в памяти шагов пути остатков не считает (их выводит база) — тест подставляет то, что база сказала бы здесь: источник назвал
  // число, синхронизация не включена
  const offStatus = offLive.store.onboardingStatus.bind(offLive.store);
  Object.assign(offLive.store, {
    onboardingStatus: async (tenantId: string) => [...await offStatus(tenantId),
      { step: 'STOCK_SOURCE', doneCount: 1, totalCount: 1, done: true, awaiting: false }, { step: 'STOCK_SYNC', doneCount: 0, totalCount: 16, done: false, awaiting: false }],
  });
  stockOff = { api: offApi, confirm: (on) => { offConfirmed = on; } };
  currentApi = euApi;
  // Шаг 96 (Б12): страницы и «×N» вкладки «Prevented by rules» проверяются на синтетическом отчёте о поле — в мире смоука удержаний нет
  // Шаг 219: обёртка смоука передаёт проверку большого тела текущего API — сервер смоука выбирает предел, как в продукте
  const patched = (req: ApiRequest) => (syntheticDangerous && /\/dangerous(\?|$)/.test(req.url) ? Promise.resolve({ status: 200, body: syntheticDangerous })
    : syntheticRejected && /\/rejected(\?|$)/.test(req.url) ? Promise.resolve({ status: 200, body: syntheticRejected })
    : receiptPatch && /\/decisions\/[^/?]+(\?|$)/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) receiptPatch!(r.body as never); return r; })
    : receiptCompetitors && /\/decisions\/[^/?]+(\?|$)/.test(req.url) ? currentApi(req).then((r) => {
      const body = r.body as { steps?: Array<Record<string, unknown>> };
      const step = r.status === 200 ? body.steps?.find((x) => x.key === 'SNAPSHOT') : undefined;
      if (step) step.competitors = receiptCompetitors;
      return r;
    })
    : feedPatch && /\/feed(\?|$)/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) feedPatch!(r.body as never); return r; })
    : worldsPatch && /^\/api\/worlds(\?|$)/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) worldsPatch!(r.body as never); return r; })
    : statusPatch && /\/status\?/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) statusPatch!(r.body as never); return r; })
    : (productsPatch || productsDelayMs > 0) && /\/products(\?|$)/.test(req.url) ? currentApi(req).then(async (r) => {
      if (r.status === 200) productsPatch?.(r.body as never);
      if (productsDelayMs > 0) await new Promise((x) => setTimeout(x, productsDelayMs));
      return r;
    })
    : previewRowsCut !== null && /\/jobs\/[^/?]+(\?|$)/.test(req.url) ? currentApi(req).then((r) => {
      const view = (r.body as { result?: { view?: { rows: unknown[]; shown: { rows: number } } } } | null)?.result?.view;
      if (r.status === 200 && view?.rows && view.shown) { view.rows = view.rows.slice(0, previewRowsCut!); view.shown = { ...view.shown, rows: view.rows.length }; }
      return r;
    })
    : manyReceipts && /\/decisions\/r7-\d+(\?|$)/.test(req.url) ? currentApi({ ...req, url: req.url.replace(/r7-\d+/, manyReceipts.decisionId) })
    : manyReceipts && /\/(feed|decisions|products|shadow)\?/.test(req.url) ? currentApi(req).then((r) => {
      const body = r.body as Record<string, Array<Record<string, unknown>> | undefined>;
      for (const [list, key] of [['items', 'decisionId'], ['rows', 'latestDecisionId'], ['rows', 'priceDecisionId']] as const) {
        const first = r.status === 200 ? body[list]?.find((x) => key in x) : undefined;
        if (first) body[list] = Array.from({ length: manyReceipts!.rows }, (_, n) => ({ ...first, [key]: `r7-${n}`, channelWriteId: `r7-write-${n}`,
          ...(first.unit ? { unit: { ...(first.unit as object), writeScopeId: `r7-scope-${n}`, ...(manyReceipts!.wide ? { name: 'W'.repeat(60) } : {}) } } : {}) }));
      }
      return r;
    })
    : boundsPatch && /\/bounds\?/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) boundsPatch!(r.body as never); return r; })
    : stockPatch && /\/stock\?/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) stockPatch!(r.body as never); return r; })
    : readinessPatch && /\/readiness(\?|$)/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) readinessPatch!(r.body as never); return r; })
    : stopPatch && /\/stop\?/.test(req.url) ? currentApi(req).then((r) => { if (r.status === 200) stopPatch!(r.body as never); return r; })
    : decisionChip && /\/decisions\?/.test(req.url) ? currentApi(req).then((r) => {
      const body = r.body as { items?: Array<Record<string, unknown>> };
      if (r.status === 200 && body.items?.length) body.items[0] = { ...body.items[0], trigger: decisionChip };
      return r;
    }) : currentApi(req));
  // Шаг R7: задержка ответа — поверх любой подмены; решается запросом, а не моментом ответа
  stand = createStandServer(Object.assign(async (req: ApiRequest) => {
    const wait = slow?.match.test(req.url) ? slow.ms : 0;
    const r = await patched(req);
    if (wait > 0) await new Promise((x) => setTimeout(x, wait));
    return r;
  }, { largeBody: ((r) => (currentApi.largeBody ? currentApi.largeBody(r) : Promise.resolve(false))) as LargeBodyCheck }));
  await new Promise<void>((resolve) => stand!.listen(0, '127.0.0.1', resolve));
  const standPort = (stand.address() as { port: number }).port;
  vite = await createServer({
    root, configFile: `${root}vite.config.ts`, logLevel: 'silent',
    server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false, proxy: { '/api': `http://127.0.0.1:${standPort}` } },
  });
  await vite.listen();
  pageUrl = vite.resolvedUrls!.local[0]!;
  browser = await launchBrowser();
  // Шаг R7 (утверждённая спека движения): смоук идёт с `prefers-reduced-motion: reduce` — движение проверяют свои тесты, прочие меряют готовый вид
  await browser.setReducedMotion(true);
});
// Уборка — каждый шаг отдельно: отказ одного не оставляет открытыми остальные (CI шага 76: исключение в первом шаге оставляло стенд и
// Vite слушать, процесс теста не завершался, и задание висело до своего срока); первый отказ — провал файла после всей уборки
/**
 * Шаг 184.1: каждый тест начинается без кук браузера. Выбор языка — кука на год: тест, упавший посреди цикла по языкам, оставлял её, и
 * следующие ждали английский экран входа по 60 с — одно падение снимало шард пределом раньше, чем он печатал саму ошибку
 */
beforeEach(async () => { await browser?.clearCookies(); });

after(async () => {
  const failures: unknown[] = [];
  const step = async (f: () => Promise<unknown> | undefined) => { try { await f(); } catch (e) { failures.push(e); } };
  await step(() => browser?.close());
  await step(() => vite?.close());
  await step(() => new Promise((r) => { if (!stand) return r(null); stand.closeAllConnections(); stand.close(r); }));
  if (failures.length > 0) throw failures[0];
});

/** Экран готов: «Loading…» ушло; сообщение об ошибке экрана — провал с его текстом */
/**
 * Источник остатков — маршрутом консоли от имени владельца, как форма «Add a stock source»; число первого товара экрана — импортом в хранилище
 * мира. Источник без единого числа — «no stock figure» (шаг 223), поэтому числам превью нужны оба
 */
async function nameFigure(api: ReturnType<typeof createStandApi>, live: LiveWorld, quantity: number): Promise<void> {
  const token = await api({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
  const auth = { authorization: `Bearer ${(token.body as { accessToken: string }).accessToken}`, cookie: 'repracer_locale=en' };
  const stock = `/api/worlds/${encodeURIComponent(live.id)}/stock`;
  const view = (await api({ method: 'GET', url: stock, body: undefined, ...auth })).body as { rows: Array<{ sku: string }> };
  const source = await api({ method: 'POST', url: `${stock}/sources`, body: { mode: 'INTERNAL_POOL', name: 'Synthetic warehouse' }, ...auth });
  assert.equal(source.status, 200, `a stock source — ${JSON.stringify(source.body)}`);
  const actor = { userId: STAND_USERS[0]!.membershipId, membershipId: STAND_USERS[0]!.membershipId, mfa: true };
  const named = await live.stock.importStock(live.tenantId, (source.body as { stockSourceId: string }).stockSourceId, [{ sku: view.rows[0]!.sku, quantity }], actor);
  assert.deepEqual((named as { unmatched: unknown[] }).unmatched, [], JSON.stringify(named));
}

async function settled(b: Browser, what: string): Promise<void> {
  await b.waitText(/./);
  for (let i = 0; i < 600; i++) {
    const state = await b.evaluate<{ loading: boolean; error: string | null }>(
      `({ loading: document.querySelector('.loading') !== null, error: document.querySelector('main .error')?.innerText ?? null })`);
    if (state.error !== null) assert.fail(`${what}: the screen shows an error — ${state.error}`);
    if (!state.loading) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`${what}: the screen kept loading`);
}

test('step 76: the console page runs in a real browser — sign-in, workspace list and the screens render without page errors', async () => {
  const b = browser!;
  await b.open(pageUrl);
  // Экран входа — на языке развёртывания (стенд с `defaultLocale: 'en'`), имитатор входа даёт кнопки ролей
  const owner = en.ui.app.login.asAccount(en.values.OWNER);
  // Шаг 84: роли — строками «имя роли — что может»; «Sign in as Owner» — доступное имя кнопки
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  assert.equal(await b.evaluate<string>('document.documentElement.lang'), 'en', 'the document language follows the screen');
  // Шаг 92 [Р-216], шаг 111 [Р-237]: вкладка называет продукт в прозе — «TMPrice · seller console»
  assert.equal(await b.evaluate<string>('document.title'), en.ui.app.documentTitle, 'the tab title names the product, not a Russian placeholder');
  /**
   * Шаг 92 [Р-216]: знак продукта — SVG «held trail», а не кружок с буквой «r»; имя знака — строчное (шаг 111 [Р-237]: «tmprice»). Линия — цвет контекста,
   * конечная точка — зелёный Primer своего контекста: на светлом входе — `--fgColor-success`, в тёмной шапке — зелёный тёмной темы
   */
  const mark = (where: string) => b.evaluate<{ svg: boolean; text: string; line: string; end: string } | null>(`(() => {
    const host = document.querySelector(${JSON.stringify(where)}); const svg = host?.querySelector('svg.brand-mark');
    if (!host || !svg) return null;
    return { svg: true, text: host.textContent.trim(), line: getComputedStyle(svg).color, end: getComputedStyle(svg.querySelector('.brand-mark-end')).fill };
  })()`);
  assert.deepEqual(await mark('.login-brand'), { svg: true, text: en.ui.app.brand, line: 'rgb(26, 31, 28)', end: 'rgb(21, 89, 58)' }, 'sign-in: the mark on light (step 167: Spruce text and success), the lowercase name');
  // Шаг 111 [Р-237]: витринное имя — TMPrice (домен tmprice.com), знак и шапка — строчное «tmprice», знак-гребёнка прежний
  assert.equal(en.ui.app.brand, 'tmprice');
  assert.equal(en.ui.app.title, 'tmprice · seller console');
  assert.equal(en.ui.app.documentTitle, 'TMPrice · seller console');
  assert.deepEqual(await mark('.topbar .brand'), { svg: true, text: en.ui.app.title, line: 'rgb(255, 255, 255)', end: 'rgb(108, 192, 139)' }, 'header: the mark on dark (step 167: Spruce logo accent #6cc08b)');
  assert.equal(await b.evaluate<number>(`[...document.querySelectorAll('.brand-mark')].filter((e) => e.textContent.trim() === 'r').length`), 0, 'the old «r» mark is gone');
  await b.click(owner);
  await b.waitText(en.ui.app.worlds);
  const worldLink = await b.evaluate<string>(`[...document.querySelectorAll('h3 a')].map((a) => a.getAttribute('href'))[0] ?? ''`);
  assert.match(worldLink, /^#\/w\/[^/]+\/products$/, 'a world that declares no landing opens on products');
  await b.click((await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`)));
  await settled(b, 'products');
  const world = worldLink.split('/')[2]!;
  /**
   * Шаг 79 (визуальное ревью, находка 1): у широкой таблицы последняя колонка закреплена справа, и всё, что шире окна, уходило ПОД неё —
   * статус предложения и причина в лентах не были видны. Правило [Р-146]: при окне 1440 таблица с закреплённой колонкой помещается в свою рамку
   */
  const stickyTables = () => b.evaluate<Array<{ table: number; wrap: number }>>(
    `[...document.querySelectorAll('.table-wrap')].filter((w) => w.querySelector('table.sticky-end')).map((w) => ({ table: w.querySelector('table').scrollWidth, wrap: w.clientWidth }))`);
  // Шаг 93: правило — в обеих темах (светлой и тёмной системной)
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    // Шаг 95 [Р-217]: экраны нового меню и их вкладки — журнал решений, люди и правила защиты, массовые операции
    for (const screen of ['products', 'feed', 'feed/decisions', 'strategies', 'costs', 'protections', 'protections/people', 'stop', 'inventory', 'products/bulk']) {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${screen}`)}, true)`);
      await settled(b, `${scheme} ${screen}`);
      // Шаг R3b (изменённое ожидание, решение владельца — вариант а): Offers не обязана помещаться — не поместившееся уходит под закреплённые
      // колонки (правило шага 213), деньги на виду; остальные экраны — прежнее правило
      if (screen === 'products') { assert.ok(await b.evaluate<boolean>(MONEY_IN_VIEW), `${scheme} products: price, floor and margin stay in view, left of the pinned columns`); continue; }
      for (const t of await stickyTables()) assert.ok(t.table <= t.wrap + 1, `${scheme} ${screen}: the table is ${t.table}px wide in a ${t.wrap}px frame — columns hide under the pinned action column`);
    }
  }
  await b.setColorScheme(null);
  // Положительный контроль правила: в суженной рамке та же таблица товаров обязана НЕ поместиться — иначе проверка выше ничего не мерит
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
  await settled(b, 'products (control)');
  assert.ok((await stickyTables()).length > 0, 'the products screen of the smoke world has a table with a pinned column');
  // Шаг 93: правило видит колонку «Channel says» — она есть у смоук-мира; контроль — прежняя растянутая колонка (до шага 89) краснеет
  assert.ok(await b.evaluate<boolean>(`!!document.querySelector('table.products.with-health td.health .badge')`), 'the smoke world has the Health column (step 162: the channel notes of «Channel says» live in it)');
  // Шаг 199 (#19): пояснение Health — за «Details»; контроль раскрывает его и не даёт переносить, как прежде растягивал «.cell-detail»
  await b.evaluate(`(document.querySelectorAll('table.products td.health details.health-details').forEach((d) => (d.open = true)), document.head.insertAdjacentHTML('beforeend', '<style id="wide-channel">table.products td.health .badge, table.products td.health .health-explain, table.products.with-health td.strategy { white-space: nowrap; }</style>'), true)`);
  const stretched = await stickyTables();
  assert.ok(stretched[0]!.table > stretched[0]!.wrap + 1, `control: the stretched «Channel says» column of step 89 must overflow — ${JSON.stringify(stretched)}`);
  await b.evaluate(`(document.getElementById('wide-channel').remove(), true)`);
  await b.evaluate(`(document.querySelector('.table-wrap').style.width = '480px', true)`);
  const squeezed = await stickyTables();
  assert.ok(squeezed[0]!.table > squeezed[0]!.wrap + 1, `control: a 480px frame must overflow — ${JSON.stringify(squeezed)}`);
  // Положительный контроль сборщика ошибок: исключение страницы им видно — иначе пустой список ниже ничего не значит [Р-94]
  await b.evaluate(`(setTimeout(() => { throw new Error('smoke control'); }), true)`);
  for (let i = 0; i < 50 && !b.errors().some((e) => e.includes('smoke control')); i++) await new Promise((r) => setTimeout(r, 100));
  const errors = b.errors();
  assert.ok(errors.some((e) => e.includes('smoke control')), 'the page error collector must see a thrown error');
  assert.deepEqual(errors.filter((e) => !e.includes('smoke control')), [], 'the console page threw or logged errors');
});

/**
 * Шаг 85 (адаптив): консоль пригодна от телефона 375px до широкого монитора. Правила [Р-146]: на каждой ширине — ноль ошибок страницы;
 * при 375 и 768 страница НИГДЕ не листается вбок (листается только таблица внутри своей рамки), цели касания — не ниже 44px, навигация —
 * выдвижной панелью, которую закрывают выбор пункта, крестик, клик мимо и Esc; при 1012 и шире — прежняя боковая панель без кнопки меню
 */
/** Шаг 95 [Р-217]: меню из 9 пунктов в профиле us (в eu у пространства с витриной ЕС перед «Stop pricing» — Omnibus) */
// Шаг 171 (#34, решение владельца): Overview — первым пунктом; пунктов 10, с Omnibus в ЕС — 11
const MENU_US = ['overview', 'shadow', 'feed', 'strategies', 'costs', 'protections', 'products', 'inventory', 'channels', 'stop'];
/** Шаг 95 [Р-217]: экраны меню из 9 пунктов и их вкладки; последним — Costs & floors (на нём проверяется навигация ниже) */
const SCREENS = ['overview', 'shadow', 'products', 'products/bulk', 'inventory', 'feed', 'feed/decisions', 'protections', 'protections/people', 'stop', 'channels', 'strategies', 'compliance', 'costs'];
const WIDTHS: ReadonlyArray<readonly [number, number]> = [[375, 812], [768, 1024], [1012, 800], [1440, 900]];

/** Ширина прокрутки документа против ширины окна (без полосы прокрутки) и элементы, которые торчат за окно не внутри своей рамки прокрутки */
const PAGE_FIT = `(() => {
  const root = document.documentElement, vw = root.clientWidth;
  const scroller = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
  const out = [...document.querySelectorAll('body *')].filter((el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0
    && el.getBoundingClientRect().right > vw + 0.5 && !scroller(el)).slice(0, 3).map((el) => el.tagName.toLowerCase() + '.' + String(el.className) + ' «' + (el.textContent ?? '').trim().slice(0, 30) + '»');
  return { scrollWidth: root.scrollWidth, width: vw, out };
})()`;
/** Цели касания ниже 44px: кнопки, выборы, поля, пункты меню, ссылки строк, вкладки, меню колонок */
/**
 * Шаг 93 [Р-146]: в сетке карточек (`.cards`, `.worlds`, `.stats`, `.choices`) зазор даёт gap — дети одного ряда стоят на одной линии.
 * Общее правило «блок после блока — отступ сверху» дважды сдвигало вторую и третью карточку ряда вниз (шаг 91 — «Your workspaces», шаг 93 —
 * «Stop pricing»: правило соседей сильнее сброса в сетке по специфичности). Ряд — дети, идущие слева направо
 */
const ROW_MISALIGNED = `[...document.querySelectorAll('.cards, .worlds, .stats, .choices')].filter((g) => g.checkVisibility()).flatMap((g) => {
  const kids = [...g.children].filter((k) => k.checkVisibility()).map((k) => ({ k, r: k.getBoundingClientRect() }));
  const bad = [];
  for (let i = 1; i < kids.length; i += 1) {
    const a = kids[i - 1], b = kids[i];
    if (b.r.left > a.r.left && Math.abs(b.r.top - a.r.top) > 1) bad.push(g.className + ' › ' + (b.k.querySelector('h2, h3, h4, dt')?.textContent ?? b.k.textContent).trim().slice(0, 40) + ' — ' + Math.round(b.r.top - a.r.top) + 'px');
  }
  return bad; })`;
/**
 * Шаг 94 [Р-146]: стандарт формы — геометрией, а не договорённостью. У поля стандарта подпись стоит НАД контролом, пояснение — ПОД ним;
 * у галочки контрол слева от подписи и на линии её первой строки. Отзыв владельца после шага 93: поля «летали» — подпись, поле и хвост фразы
 * одной строкой, чекбокс в углу; правило репозитория `scripts/form-fields.mjs` держит, что поле в стандарте есть, это — что оно так стоит
 */
/**
 * Шаг 97 [Р-146]: поле стандарта не выше своего содержимого. На телефоне ряд фильтров встаёт столбиком, и основа flex полей ряда (18rem,
 * у выбора — 12rem) становилась их ВЫСОТОЙ: под каждым полем журнала цен, Shadow mode и Protections — пустота 12–18rem (с шага 96, найдено
 * снимками шага 97). Правило: у поля ряда фильтров высота минус высота содержимого (подпись, контрол, пояснение) — не больше 24px (в сетке формы
 * поля законно тянутся до высоты соседа по строке — они правилом не судятся)
 */
const FIELD_SLACK = `(() => {
  const out = [];
  for (const f of document.querySelectorAll('.world-content .field-toolbar > .field')) {
    const r = f.getBoundingClientRect();
    if (r.height === 0) continue;
    const kids = [...f.children].map((c) => c.getBoundingClientRect()).filter((k) => k.height > 0);
    if (kids.length === 0) continue;
    const content = Math.max(...kids.map((k) => k.bottom)) - Math.min(...kids.map((k) => k.top));
    if (r.height - content > 24) out.push((f.querySelector('label, .field-label')?.textContent.trim() ?? '?') + ': ' + Math.round(r.height) + 'px for ' + Math.round(content) + 'px of content');
  }
  return out.slice(0, 5);
})()`;

const FORM_GEOMETRY = `(() => {
  const vis = (el) => el && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
  const bad = [];
  for (const f of document.querySelectorAll('.field')) {
    if (!vis(f)) continue;
    const label = f.querySelector(':scope > .field-label'), control = label?.nextElementSibling, caption = f.querySelector(':scope > .field-caption');
    const name = (label?.textContent ?? '?').trim().slice(0, 30);
    if (!label || !vis(control)) { bad.push('«' + name + '»: no label or control'); continue; }
    const l = label.getBoundingClientRect(), c = control.getBoundingClientRect();
    if (l.bottom > c.top + 0.5) bad.push('«' + name + '»: the label is not above its control (' + Math.round(l.bottom - c.top) + 'px)');
    if (vis(caption) && caption.getBoundingClientRect().top < c.bottom - 0.5) bad.push('«' + name + '»: the caption is not under its control');
  }
  for (const f of document.querySelectorAll('.check-field')) {
    if (!vis(f)) continue;
    const box = f.querySelector(':scope > input'), label = f.querySelector(':scope > label');
    const name = (label?.textContent ?? '?').trim().slice(0, 30);
    if (!vis(box) || !vis(label)) { bad.push('«' + name + '»: no checkbox or label'); continue; }
    const r = document.createRange(); r.selectNodeContents(label);
    const line = r.getClientRects()[0] ?? label.getBoundingClientRect(), x = box.getBoundingClientRect();
    if (x.right > line.left + 0.5) bad.push('«' + name + '»: the checkbox is not left of its label');
    const off = Math.abs((x.top + x.bottom) / 2 - (line.top + line.bottom) / 2);
    if (off > 3) bad.push('«' + name + '»: the checkbox is ' + Math.round(off) + 'px off the first line of its label');
  }
  return bad.slice(0, 5);
})()`;
// Шаг 146 (#34): ссылки строки состояния — цели касания, как пункты меню
const SMALL_TARGETS = `[...document.querySelectorAll('button, select, input:not([type=checkbox]):not([type=radio]):not([type=file]), .nav-group a, a.row-link, .tabs a, summary, .status-line a')]
  .filter((el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 43.5)
  .slice(0, 5).map((el) => el.tagName.toLowerCase() + ' «' + (el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 30) + '» ' + Math.round(el.getBoundingClientRect().height) + 'px')`;

test('step 85: the console works from a 375px phone to a wide monitor — no page errors, no sideways page scroll, 44px touch targets, a drawer for the nav', async () => {
  const b = browser!;
  const before = b.errors().length;
  const owner = en.ui.app.login.asAccount(en.values.OWNER);
  // Шаг 93: светлая тема — на всех ширинах, тёмная — на телефоне и мониторе; шаг 94 — обе темы на всех четырёх ширинах
  const RUNS: ReadonlyArray<readonly ['light' | 'dark', number, number]> = (['light', 'dark'] as const).flatMap((scheme) => WIDTHS.map(([w, h]) => [scheme, w, h] as const));
  for (const [scheme, width, height] of RUNS) {
    const narrow = width < 1012;
    await b.setColorScheme(scheme);
    await b.setViewport(width, height);
    // токен — только в памяти страницы: открыть заново — новый вход на этой ширине
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    const checkPage = async (what: string) => {
      const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
      if (width <= 768) {
        assert.ok(fit.scrollWidth <= fit.width, `${width}px, ${what}: the page scrolls sideways — ${fit.scrollWidth}px in a ${fit.width}px window; sticking out: ${fit.out.join('; ')}`);
        assert.deepEqual(fit.out, [], `${width}px, ${what}: elements stick out of the window`);
      }
      if (narrow) assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${width}px, ${what}: touch targets lower than 44px`);
      assert.deepEqual(await b.evaluate<string[]>(ROW_MISALIGNED), [], `${scheme} ${width}px, ${what}: cards of one row do not stand on one line`);
      assert.deepEqual(await b.evaluate<string[]>(FORM_GEOMETRY), [], `${scheme} ${width}px, ${what}: a form field breaks the standard`);
      assert.deepEqual(await b.evaluate<string[]>(FIELD_SLACK), [], `${scheme} ${width}px, ${what}: a field is taller than its content`);
    };
    // поля стандарта, которые правило геометрии увидело на этой ширине: без них проверка выше ничего не мерит
    let fieldsSeen = 0;
    let checksSeen = 0;
    await checkPage('sign-in');
    // Шаг 93: тема действительно та — канва страницы цветом своей темы; шаг 167 — канва эталона «Spruce Hybrid» (светлая #f6f5f1, тёмная #0c1410)
    assert.equal(await b.evaluate<string>('getComputedStyle(document.body).backgroundColor'), scheme === 'dark' ? 'rgb(12, 20, 16)' : 'rgb(246, 245, 241)', `${scheme} ${width}px: the canvas`);
    await b.click(owner);
    await b.waitText(en.ui.app.worlds);
    await checkPage('workspaces');
    if (narrow) {
      // Шаг 93: шапка телефона вне пространства — знак, язык, тема и выход; немецкие подписи длиннее («Abmelden»); шаг 94 — тема иконкой
      await chooseLanguage(b, de.ui.app.languages.de);
      await b.waitText(de.ui.app.worlds);
      await checkPage('workspaces, German');
      await chooseLanguage(b, de.ui.app.languages.en);
      await b.waitText(en.ui.app.worlds);
    }
    // Гонка теста (шаг 102): заголовок списка появляется раньше карточек — карточка ждётся, а не читается сразу
    await waitFor(b, `document.querySelector('h3 a') !== null`, 'the workspace cards render');
    const world = (await b.evaluate<string>(`document.querySelector('h3 a').getAttribute('href')`)).split('/')[2]!;
    // Шаг 97: страница Competition предложения — те же правила адаптива на каждой ширине и в обеих темах (адрес — из строки Offers)
    {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${width}px products for competition`);
      const competition = await b.evaluate<string | null>(`document.querySelector('.world-content a[href*="/competition/"]')?.getAttribute('href') ?? null`);
      assert.ok(competition, `${width}px: an offer row links its Competition page`);
      await b.evaluate(`(location.hash = ${JSON.stringify(competition)}, true)`);
      await settled(b, `${width}px competition`);
      await checkPage('competition');
    }
    for (const screen of SCREENS) {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${screen}`)}, true)`);
      await settled(b, `${width}px ${screen}`);
      await checkPage(screen);
      fieldsSeen += await b.evaluate<number>(`document.querySelectorAll('.field').length`);
      checksSeen += await b.evaluate<number>(`document.querySelectorAll('.check-field').length`);
    }
    assert.ok(fieldsSeen >= 10 && checksSeen >= 3, `${scheme} ${width}px: the screens show fields of the standard — ${fieldsSeen} fields, ${checksSeen} checkboxes`);
    if (width === 375 && scheme === 'light') {
      // Шаг 97: положительный контроль — прежняя основа flex поля в столбике (18rem) — правило «поле не выше содержимого» краснеет на журнале цен
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed`)}, true)`);
      await settled(b, `${width}px feed, field control`);
      await b.evaluate(`(() => { const st = document.createElement('style'); st.id = 'slack-control'; st.textContent = '.field-toolbar > .field { flex: 0 1 18rem !important; }'; document.head.append(st); return true; })()`);
      const slack = await b.evaluate<string[]>(FIELD_SLACK);
      await b.evaluate(`(document.getElementById('slack-control').remove(), true)`);
      assert.ok(slack.length > 0, 'control: a filter field 18rem tall in a column is caught');
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
      await settled(b, `${width}px back to costs`);
    }
    if (width === 1440 && scheme === 'light') {
      // положительный контроль: прежний отступ «карточка после карточки» внутри сетки — правило краснеет на экране остановок
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/stop`)}, true)`);
      await settled(b, `${width}px stop, control`);
      await b.evaluate(`(() => { const st = document.createElement('style'); st.id = 'row-control'; st.textContent = '.cards > .card + .card { margin-top: var(--space-3) !important; }'; document.head.append(st); return true; })()`);
      const bad = await b.evaluate<string[]>(ROW_MISALIGNED);
      await b.evaluate(`(document.getElementById('row-control').remove(), true)`);
      assert.ok(bad.length > 0, 'control: a card pushed down inside a row is caught');
      // положительный контроль стандарта формы: подпись сбоку от поля и галочка высотой поля ввода (так было до шага 94) — правило краснеет
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
      await settled(b, `${width}px stock, form control`);
      for (const css of ['.field { flex-direction: row !important; }', ".check-field > input { min-height: var(--control-h) !important; }"]) {
        await b.evaluate(`(() => { const st = document.createElement('style'); st.id = 'form-control'; st.textContent = ${JSON.stringify(css)}; document.head.append(st); return true; })()`);
        const broken = await b.evaluate<string[]>(FORM_GEOMETRY);
        await b.evaluate(`(document.getElementById('form-control').remove(), true)`);
        assert.ok(broken.length > 0, `control: «${css}» breaks the form standard and the rule sees it`);
      }
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
      await settled(b, `${width}px back to costs`);
    }
    // навигация: на узком — выдвижная панель за кнопкой меню, на широком — боковая панель на месте, кнопки меню нет
    const nav = () => b.evaluate<{ menu: boolean; sidebar: boolean; screen: string }>(
      `({ menu: !!document.querySelector('.menu-button')?.checkVisibility({ visibilityProperty: true }), sidebar: document.querySelector('.sidebar').checkVisibility({ visibilityProperty: true }), screen: location.hash.split('/')[3] ?? '' })`);
    if (!narrow) {
      assert.deepEqual(await nav(), { menu: false, sidebar: true, screen: 'costs' }, `${width}px: the side nav stays in place without a menu button`);
      continue;
    }
    assert.deepEqual(await nav(), { menu: true, sidebar: false, screen: 'costs' }, `${width}px: the nav hides behind the menu button`);
    const open = async () => { await b.click(en.ui.app.menu); assert.equal((await nav()).sidebar, true, `${width}px: the menu button opens the drawer`); };
    await open();
    // пункты меню, «← All workspaces», язык и выход видны только в открытой панели — и проверяются в ней
    assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${width}px, open drawer: touch targets lower than 44px`);
    await b.click(en.ui.app.screens.inventory, '.nav-group a');
    assert.deepEqual(await nav(), { menu: true, sidebar: false, screen: 'inventory' }, `${width}px: choosing an item navigates and closes the drawer`);
    await settled(b, `${width}px stock after the drawer`);
    await open();
    await b.click(en.ui.app.closeMenu);
    assert.equal((await nav()).sidebar, false, `${width}px: the cross closes the drawer`);
    await open();
    await b.evaluate(`(document.querySelector('.nav-backdrop').click(), true)`);
    assert.equal((await nav()).sidebar, false, `${width}px: a click beside the drawer closes it`);
    await open();
    await b.evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true)`);
    assert.equal((await nav()).sidebar, false, `${width}px: Esc closes the drawer`);
    // Положительный контроль [Р-94]: элемент шире окна правило обязано увидеть — иначе проверка выше ничего не мерит
    await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<div id="wide-control" style="width:${width + 200}px;height:1px"></div>'), true)`);
    const control = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
    assert.ok(control.scrollWidth > control.width && control.out.length > 0, `${width}px control: a too-wide element must make the page scroll sideways — ${JSON.stringify(control)}`);
    await b.evaluate(`(document.getElementById('wide-control').remove(), true)`);
  }
  await b.setColorScheme(null);
  await b.setViewport(1440, 900);
  assert.deepEqual(b.errors().slice(before), [], 'the console page threw or logged errors at some width');
});

/**
 * Шаг 86: пункт меню и заголовок его страницы — одни и те же слова (ревью 79: «Why this price» вело на «Price decisions»,
 * «Dangerous changes» — на «What your bounds prevented»). Правило [Р-146] — на каждом пункте навигации, на обоих языках
 */
/**
 * Шаг 86: содержимое не выступает за свою рамку — карточку, плитку, кнопку, пилюлю, пункт меню, панель фильтров (немецкий проход нашёл
 * таблицы в карточках тени, выступавшие за рамку на 7px; немецкие тексты длиннее английских). Листаемое внутри своей рамки — не выступ
 */
const OUT_OF_BOX = `(() => {
  const visible = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
  const scrollerBetween = (el, stop) => { for (let p = el.parentElement; p && p !== stop; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
  const out = [];
  for (const box of document.querySelectorAll('.card, .stats > *, button, .badge, .nav-group a, .toolbar, .verdict, .notice')) {
    if (!visible(box)) continue;
    const bb = box.getBoundingClientRect();
    for (const el of box.querySelectorAll('*')) {
      if (!visible(el) || scrollerBetween(el, box)) continue;
      const b = el.getBoundingClientRect();
      if (b.right > bb.right + 1.5 || b.left < bb.left - 1.5) { out.push(el.tagName.toLowerCase() + ' «' + (el.textContent ?? '').trim().slice(0, 40) + '» sticks out of ' + box.tagName.toLowerCase() + '.' + String(box.className) + ' by ' + Math.round(Math.max(b.right - bb.right, bb.left - b.left)) + 'px'); break; }
    }
  }
  // Шаг 99: таблица в рамке с прокруткой, ушедшая под её левый край (поле карточки шага 86 у таблицы в рамке), — срезана, а не листается:
  // выступ прежняя проверка не видит, он внутри листаемого
  // Шаг 182: меряется сама таблица рамки, а не первый ребёнок — у рамки бывает шапка (итоги, кнопка разворота), и правило меряло её
  for (const wrap of document.querySelectorAll('.table-wrap')) {
    const table = wrap.querySelector(':scope > table') ?? wrap.firstElementChild;
    if (!table || !visible(wrap) || wrap.scrollLeft !== 0) continue;
    const shift = wrap.getBoundingClientRect().left + wrap.clientLeft - table.getBoundingClientRect().left;
    if (shift > 0.5) out.push(table.tagName.toLowerCase() + '.' + String(table.className) + ' starts under the left edge of its frame by ' + Math.round(shift) + 'px');
  }
  return out.slice(0, 5);
})()`;


/**
 * Шаг 167 (тема «Spruce Hybrid»): подписи колонок, полей и секций меню набраны заглавными (`text-transform: uppercase`), а `innerText`
 * отдаёт текст уже преобразованным. Правила, которые судят СЛОВА страницы (словарь, глоссарий, профиль рынка, повторы), читают текст с
 * выключенным преобразованием — иначе «When» в шапке стал бы «WHEN», и правило, ищущее слово с учётом регистра, ослабло бы молча.
 * Геометрию (ширина, касание, выход за рамку) правила меряют на настоящей отрисовке
 */
function plainText(expr: string): string {
  return `(() => { const s = document.createElement('style'); s.textContent = '* { text-transform: none !important; }'; document.head.append(s);
    try { return (${expr}); } finally { s.remove(); } })()`;
}

/**
 * Шаг 100 (D, находка по скринам владельца): пояс колонки времени — один раз в шапке («When · UTC−4»), строки — коротко, без года и
 * пояса («Oct 17, 15:41»). В испанском и французском разбор месяца не срабатывал, и каждая строка несла полную дату с поясом в две
 * строки. Правило — на каждом пункте меню, на четырёх языках: в колонке, у которой пояс в шапке, нет ни года, ни «UTC»
 */
const LONG_WHEN = plainText(`(() => {
  const out = [];
  for (const table of document.querySelectorAll('.world-content table')) {
    const heads = [...table.querySelectorAll('thead th')];
    const col = heads.findIndex((th) => th.querySelector('.th-zone'));
    if (col < 0) continue;
    for (const tr of table.querySelectorAll('tbody tr')) {
      const text = (tr.children[col]?.innerText ?? '').trim();
      if (/\\b\\d{4}\\b|UTC/.test(text)) { out.push(heads[col].innerText.trim() + ': ' + text); break; }
    }
  }
  return out;
})()`);
/**
 * Шаг 96.1 [Р-146]: служебное предложение не повторяется в строках таблицы. Inventory повторял в каждой строке «to publish: N; held by shadow
 * mode: N would be sent (<время>) — nothing was sent; channel has not confirmed yet» — тот же класс, что лента чинила на шаге 84.1. Правило:
 * строка ячейки (по видимым строкам текста) с десятью и больше словами, одинаковая с точностью до чисел, стоит не больше чем в трёх строках
 * одной таблицы. Числа и время различают строки, но не делают предложение своим — поэтому они маскируются
 */
const REPEATED_IN_ROWS = plainText(`(() => {
  // Шаг 157: таблица в свёрнутой панели — по тексту разметки (innerText не отрисованного пуст)
  const txt = (e) => (e.closest('details:not([open])') ? e.textContent : e.innerText);
  const out = [];
  for (const table of document.querySelectorAll('.world-content table')) {
    const rows = [...table.querySelectorAll('tbody tr')];
    if (rows.length < 4) continue;
    const seen = new Map();
    for (const tr of rows) {
      // по ячейкам: строка таблицы в innerText склеивает ячейки табуляцией
      const lines = new Set([...tr.querySelectorAll('td')].flatMap((td) => txt(td).split('\\n')).map((l) => l.trim().replace(/\\d+([.,:]\\d+)*/g, '#'))
        .filter((l) => l.split(/\\s+/).filter((w) => /\\p{L}{2,}/u.test(w) && !w.includes('#')).length >= 10));
      for (const l of lines) seen.set(l, (seen.get(l) ?? 0) + 1);
    }
    for (const [l, n] of seen) if (n > 3) out.push('×' + n + ' «' + l.slice(0, 100) + '»');
  }
  return out.slice(0, 5);
})()`);

/**
 * Шаг 96.2 [Р-146]: колонка таблицы, у которой на странице все ячейки — одно и то же значение или прочерк, — кандидат на подпись секции
 * или на скрытие: «Held how: set to the floor» в каждой строке, «Beyond bound» из одних прочерков. Колонка без заголовка (действия,
 * выбор строки) не считается; числовая колонка (`th.num`) — только если она целиком из прочерков: одинаковые суммы — данные (у демо пол
 * $14.00 у всех предложений amazon.com), а не служебный текст. Таблица меньше трёх строк не судится
 */
const CONSTANT_COLUMNS = plainText(`(() => {
  // Шаг 157: таблица в свёрнутой панели не отрисована — её innerText пуст; правило судит и её, по тексту разметки
  const txt = (e) => (e.closest('details:not([open])') ? e.textContent : e.innerText);
  const out = [];
  for (const table of document.querySelectorAll('.world-content table')) {
    const rows = [...table.querySelectorAll('tbody tr')].filter((tr) => tr.querySelectorAll('td').length > 1);
    if (rows.length < 3) continue;
    [...table.querySelectorAll('thead th')].forEach((th, c) => {
      const head = txt(th).trim().replace(/\\s+/g, ' ');
      if (!head) return;
      const cells = rows.map((tr) => tr.children[c]);
      if (cells.some((td) => !td)) return;
      const values = cells.map((td) => txt(td).trim().replace(/\\s+/g, ' ')).filter((v) => v !== '' && !/^[–—-]$/.test(v));
      if (values.length === 0) out.push('«' + head + '»: every cell is a dash');
      else if (!th.classList.contains('num') && values.length === cells.length && new Set(values).size === 1) out.push('«' + head + '»: every cell is «' + values[0].slice(0, 50) + '»');
    });
  }
  return out;
})()`);

/**
 * Шаг 188 (письмо Мердана 28.11, §2; Р-146): заголовок числовой колонки выровнен по её числам — правый край текста подписи совпадает с
 * правым краем суммы в первых строках (до 2 px); пояснение под суммой (состав пола) и ручка ширины колонки не считаются.
 * Шаг 189 (#27, пункт 3): числовая колонка узнаётся по её ЯЧЕЙКАМ (`td.num`), а не по подписи — правило шага 188 пропускало подписи без
 * `num`, и таблица различий массовой правки (подписи слева, числа справа) не проверялась вовсе. Подпись без пометки над числами — находка,
 * даже если сейчас случайно совпала по краю; числа без пометки под числовой подписью — тоже (подпись справа, суммы слева). Число — ячейка
 * с цифрами; колонки считаются с учётом `colSpan`
 */
const NUM_ALIGN = `(() => {
  const textRight = (el) => { let r = -Infinity; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.textContent.trim() || n.parentElement.closest('.col-grip, .floor-parts, .visually-hidden, .small')) continue;
      const range = document.createRange(); range.selectNodeContents(n);
      for (const rect of range.getClientRects()) r = Math.max(r, rect.right);
    }
    return r; };
  /** ячейки ряда по номеру колонки: ячейка с colSpan > 1 колонкой не считается */
  const byColumn = (row) => { const out = new Map(); let col = 0;
    for (const cell of row?.cells ?? []) { if (cell.colSpan === 1) out.set(col, cell); col += cell.colSpan; }
    return out; };
  const out = [];
  for (const table of document.querySelectorAll('.world-content table')) {
    if (!table.checkVisibility() || getComputedStyle(table).display !== 'table') continue;
    const heads = byColumn(table.tHead?.rows[0]);
    const rows = [...table.tBodies[0]?.rows ?? []].slice(0, 3).map(byColumn);
    for (const [col, th] of heads) {
      // число — ячейка с цифрами: колонка ссылок строки («Why this price →») держит класс num ради края, но чисел в ней нет
      const cells = rows.map((r) => r.get(col)).filter((td) => td && /\\d/.test(td.textContent));
      const name = (table.className || 'table') + ' «' + (th.textContent.trim().slice(0, 30) || '(empty header)') + '»';
      if (!th.classList.contains('num')) {
        if (cells.some((td) => td.classList.contains('num'))) out.push(name + ': header over numbers is not marked as a number column');
        continue;
      }
      for (const td of cells) {
        // подпись числовая, а суммы под ней — нет: подпись справа, суммы слева (журнал решений до шага 189)
        if (!td.classList.contains('num')) { out.push(name + ': the numbers under a number header are not marked as a number column'); break; }
        const gap = Math.round(textRight(th) - textRight(td));
        if (Math.abs(gap) > 2) { out.push(name + ': header ' + gap + ' px off the numbers'); break; }
      }
    }
  }
  return out; })()`;

test('step 86, step 98 (Р-223): every menu item and the heading of its page are the same words — English, German, Spanish and French; no English dictionary string on a Spanish or French screen', async () => {
  const b = browser!;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  // Шаг 93: правило — в обеих темах
  for (const scheme of ['light', 'dark'] as const) {
  await b.setColorScheme(scheme);
  for (const m of [en, de, es, fr]) {
    if (m !== en) {
      // Имя языка в переключателе — его собственное (Deutsch, Español, Français) и одинаково во всех словарях
      await chooseLanguage(b, en.ui.app.languages[m.locale]);
      await b.waitText(m.ui.app.screens.feed);
    }
    // Шаг 98: непереведённая строка — один прогон на язык (светлая тема), на каждом экране меню
    const english = scheme === 'light' && (m === es || m === fr) ? englishOnly(m) : null;
    const untranslated: string[] = [];
    const links = await b.evaluate<Array<{ text: string; href: string }>>(
      `[...document.querySelectorAll('.nav-group a')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') }))`);
    // Шаг 95 [Р-217]: девять пунктов и Omnibus — у смоук-мира витрины ЕС
    assert.deepEqual(links.map((l) => l.href.split('/')[3]), [...MENU_US.slice(0, 9), 'compliance', 'stop'], `${m.locale}: the menu of ten items and Omnibus`);
    assert.ok(links.some((l) => l.text === m.ui.app.screens.feed), `${m.locale}: the navigation speaks the screen language`);
    const mismatches: string[] = [];
    for (const l of links) {
      await b.evaluate(`(location.hash = ${JSON.stringify(l.href)}, true)`);
      await settled(b, `${m.locale} ${l.text}`);
      const heading = await b.evaluate<string>(`(document.querySelector('.world-content h2') ?? document.querySelector('.world-content h3'))?.childNodes[0]?.textContent?.trim() ?? ''`);
      if (heading !== l.text) mismatches.push(`«${l.text}» → «${heading}»`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${m.locale} ${l.text}: content sticks out of its frame`);
      assert.deepEqual(await b.evaluate<string[]>(REPEATED_IN_ROWS), [], `${m.locale} ${l.text}: a service sentence repeats in the rows of a table`);
      assert.deepEqual(await b.evaluate<string[]>(LONG_WHEN), [], `${m.locale} ${l.text}: a row of a time column carries the year or the zone`);
      if (english) for (const t of await b.evaluate<string[]>(UNTRANSLATED(english))) untranslated.push(`${l.text}: ${t}`);
    }
    assert.deepEqual(mismatches, [], `${scheme} ${m.locale}: a menu item leads to a page with another heading`);
    if (english) {
      assert.ok(english.length > 500, `${m.locale}: the rule knows the English strings (${english.length})`);
      assert.deepEqual(untranslated, [], `${m.locale}: an English dictionary string on the screen`);
      // Положительный контроль [Р-94]: английская строка словаря, вставленная в экран этого языка, — находка правила
      await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<p id="untranslated-control">' + ${JSON.stringify(en.ui.app.screens.feed)} + '</p><button id="untranslated-aria" aria-label=' + ${JSON.stringify(JSON.stringify(en.ui.app.screens.strategies))} + '>x</button>'), true)`);
      assert.deepEqual(await b.evaluate<string[]>(UNTRANSLATED(english)), [en.ui.app.screens.feed, `aria-label: ${en.ui.app.screens.strategies}`], `${m.locale}: the control is seen`);
      await b.evaluate(`(document.getElementById('untranslated-control').remove(), document.getElementById('untranslated-aria').remove(), true)`);
    }
  }
  await chooseLanguage(b, fr.ui.app.languages.en);
  await b.waitText(en.ui.app.screens.feed);
  }
  await b.setColorScheme(null);
  // Положительный контроль шага 100 (D): строка колонки с поясом в шапке, несущая полную дату, — находка правила
  await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<table id="when-control"><thead><tr><th>Cuándo<span class="th-zone"> · UTC−4</span></th></tr></thead><tbody><tr><td>oct 17, 2026, 17:30 UTC−4</td></tr></tbody></table>'), true)`);
  assert.deepEqual(await b.evaluate<string[]>(LONG_WHEN), ['Cuándo · UTC−4: oct 17, 2026, 17:30 UTC−4']);
  await b.evaluate(`(document.getElementById('when-control').remove(), true)`);
  // Положительный контроль [Р-94]: таблица, растянутая за поля карточки, как была до шага 86, — выступ, и правило его видит
  await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<section class="card" id="out-control"><table style="margin: 0 -24px; width: calc(100% + 48px)"><tbody><tr><td>control</td></tr></tbody></table></section>'), true)`);
  assert.match((await b.evaluate<string[]>(OUT_OF_BOX)).join(' | '), /sticks out of section\.card by 7px/);
  await b.evaluate(`(document.getElementById('out-control').remove(), true)`);
  // Положительный контроль шага 99: таблица в рамке внутри карточки с полем карточки шага 86 (как журнал импортов до правки) — срезана слева
  await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<section class="card" id="frame-control"><div class="table-wrap"><table class="frame-control" style="margin: 0 -16px; width: calc(100% + 32px)"><tbody><tr><td>control</td></tr></tbody></table></div></section>'), true)`);
  assert.match((await b.evaluate<string[]>(OUT_OF_BOX)).join(' | '), /table\.frame-control starts under the left edge of its frame by 16px/);
  await b.evaluate(`(document.getElementById('frame-control').remove(), true)`);
  // Положительный контроль правила повторов: прежняя строка канала Inventory (шаг 96) в четырёх строках с разными числами и временем —
  // повтор; три таких строки — ещё нет
  const old = (n: number, at: string) => `${en.ui.stock.channel.published(n)}; ${en.ui.stock.channel.heldInShadow(n, at)}; ${en.ui.stock.channel.notConfirmed}`;
  const table = (k: number) => `<table id="repeat-control"><tbody>${Array.from({ length: k }, (_, i) => `<tr><td>Offer ${i}</td><td><div>${old(50 + i, `Oct ${10 + i}, 2026, 0${i}:31 UTC−4`)}</div></td></tr>`).join('')}</tbody></table>`;
  await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', ${JSON.stringify(table(4))}), true)`);
  assert.match((await b.evaluate<string[]>(REPEATED_IN_ROWS)).join(' | '), /^×4 «to publish: #; held by shadow mode: # would be sent/);
  await b.evaluate(`(document.getElementById('repeat-control').remove(), document.querySelector('.world-content').insertAdjacentHTML('beforeend', ${JSON.stringify(table(3))}), true)`);
  assert.deepEqual(await b.evaluate<string[]>(REPEATED_IN_ROWS), [], 'three rows are not yet a repeat');
  await b.evaluate(`(document.getElementById('repeat-control').remove(), true)`);
});

/**
 * Шаг 95 [Р-217]: меню из 9 пунктов вместо 14 — функции не исчезают, исчезают лишние двери. Прежние адреса (закладки, ссылки из писем,
 * старые вкладки) ведут на новые места, к нужному разделу, заменой адреса: «назад» не возвращает на перенаправление. Квитанция решения
 * «Why this price» и страница предложения «Bounds and price floor» остаются своими адресами, пункт меню над ними — журнал цен и Costs & floors
 */
const OLD_ROUTES: ReadonlyArray<readonly [string, string, string]> = [
  ['decisions', 'feed/decisions', 'feed'], ['rejected', 'protections/rules', 'protections'], ['dangerous', 'protections/rules', 'protections'],
  ['dangerous/30', 'protections/rules/30', 'protections'], ['bounds', 'costs', 'costs'], ['cost-import', 'costs/import', 'costs'],
  ['connections', 'channels/accounts', 'channels'], ['onboarding', 'channels', 'channels'], ['jobs', 'products/bulk', 'products'],
  // Шаг 96 (аудит В19): страница остатков — Inventory
  ['stock', 'inventory', 'inventory'],
];

test('step 95 (Р-217): nine menu items; every old address leads to its new place and section; a decision receipt and an offer page keep their addresses', async () => {
  const b = browser!;
  const before = b.errors().length;
  await b.setViewport(1440, 900);
  await b.setColorScheme(null);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const go = async (to: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${to}`)}, true)`); };
  const at = () => b.evaluate<string>(`location.hash.split('/').slice(3).join('/')`);
  const waitAt = async (want: string) => { for (let i = 0; i < 50 && (await at()) !== want; i++) await new Promise((r) => setTimeout(r, 100)); return at(); };
  const page = () => b.evaluate<{ heading: string; active: string | null }>(`({ heading: document.querySelector('.world-content h2')?.textContent.trim() ?? '',
    active: document.querySelector('.nav-group a.active')?.getAttribute('href').split('/')[3] ?? null })`);
  const headingOf: Record<string, string> = { feed: en.ui.app.screens.feed, protections: en.ui.app.screens.protections, costs: en.ui.app.screens.costs, channels: en.ui.app.screens.channels, products: en.ui.jobs.pageTitle, inventory: en.ui.app.screens.inventory };
  for (const [old, to, menu] of OLD_ROUTES) {
    await go('inventory');
    await settled(b, 'inventory');
    await go(old);
    assert.equal(await waitAt(to), to, `«${old}» leads to «${to}»`);
    await settled(b, to);
    assert.deepEqual(await page(), { heading: headingOf[menu]!, active: menu }, `«${old}»: the page and its menu item`);
    // Раздел, к которому ведёт адрес, — под шапкой окна, а не ниже первого экрана
    const section = to === 'costs/import' ? 'cost-import' : to === 'channels/accounts' ? 'channel-accounts' : null;
    if (section) {
      // короткая страница до верха не прокручивается — тогда раздел в окне, а страница прокручена до конца
      const where = () => b.evaluate<{ top: number; bottom: boolean; height: number }>(`(() => { const r = document.getElementById(${JSON.stringify(section)}).getBoundingClientRect();
        return { top: Math.round(r.top), bottom: window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1, height: window.innerHeight }; })()`);
      let w = await where();
      for (let i = 0; i < 30 && !(w.top >= 0 && (w.top < 200 || w.bottom)); i++) { await new Promise((r) => setTimeout(r, 100)); w = await where(); }
      assert.ok(w.top >= 0 && w.top < w.height - 100 && (w.top < 200 || w.bottom), `«${old}»: the section «${section}» is in the window — ${JSON.stringify(w)}`);
    }
    // «Назад» ведёт туда, откуда пришли, а не на прежний адрес (он перенаправил бы снова)
    await b.evaluate('(history.back(), true)');
    assert.equal(await waitAt('inventory'), 'inventory', `«${old}»: back returns to the page before, not to the redirect`);
  }
  // Положительный контроль: без раздела в адресе страница остаётся наверху — условие «раздел в окне» выше само собой не выполняется
  await go('costs');
  await settled(b, 'costs, top');
  const plain = await b.evaluate<{ top: number; scrollY: number }>(`({ top: Math.round(document.getElementById('cost-import').getBoundingClientRect().top), scrollY: Math.round(window.scrollY) })`);
  assert.ok(plain.scrollY === 0 && plain.top >= 200, `control: «costs» without a section stays at the top — ${JSON.stringify(plain)}`);
  // Положительный контроль: неизвестный адрес — «не найдено», а не перенаправление
  await go('nonsense');
  await settled(b, 'nonsense');
  assert.equal((await b.evaluate<string>(`document.querySelector('.world-content h2')?.textContent.trim() ?? ''`)), en.ui.app.notFoundTitle);
  // Журнал цен: вид «All decisions» — фильтр Kind; строки ведут на квитанцию «Why this price» своим адресом, пункт меню — журнал
  await go('feed');
  await settled(b, 'feed');
  await b.evaluate(`(() => { const s = [...document.querySelectorAll('.toolbar select')].find((x) => [...x.options].some((o) => o.value === 'decisions'));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'decisions'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  assert.equal(await waitAt('feed/decisions'), 'feed/decisions', 'Kind «All decisions» switches the journal');
  await settled(b, 'feed/decisions');
  const fields = await b.evaluate<string[]>(`[...document.querySelectorAll('.toolbar .field-label')].map((l) => l.textContent.trim())`);
  // Шаг 96: у решений — период и исход (вариант шага 95 принят); статус — только у записей
  // Шаг 104: последним — «Export» того, что показывает экран
  // Шаг 171 (#34): «Cause» — после исхода: группа карточки «What changed» Daily Overview
  assert.deepEqual(fields, [en.ui.feed.kind.label, en.ui.period.label, en.ui.feed.filters.offer, en.ui.feed.outcome.label, en.ui.feed.cause.label, en.ui.export.button],
    'decisions: kind, period, offer, outcome and cause — status belongs to price writes; export last');
  const receipt = await b.evaluate<string>(`document.querySelector('.world-content table a.row-link').getAttribute('href')`);
  await b.evaluate(`(location.hash = ${JSON.stringify(receipt)}, true)`);
  await settled(b, 'receipt');
  assert.match(await at(), /^decisions\/[^/]+$/, 'the receipt keeps its address');
  // Шаг R4 (трек R, эталон WhyThisPrice): заголовок квитанции — товар, «Why this price» — первым словом строки под ним (изменённое ожидание)
  const head = await b.evaluate<{ heading: string; sub: string; active: string | null }>(`({ heading: document.querySelector('.world-content h2')?.textContent.trim() ?? '', sub: document.querySelector('.world-content h2 + p.subtitle')?.textContent.trim() ?? '', active: document.querySelector('.nav-group a.active')?.getAttribute('href').split('/')[3] ?? null })`);
  assert.ok(head.heading.length > 0 && head.heading !== en.ui.trace.pageTitle && head.sub.startsWith(`${en.ui.trace.pageTitle} · `) && head.active === 'feed',
    `the receipt «Why this price» under Price changes, titled by the product — ${JSON.stringify(head)}`);
  // Страница предложения — своим адресом под Costs & floors
  await go('costs');
  await settled(b, 'costs');
  await b.evaluate(`(location.hash = document.querySelector('.world-content table a.row-link').getAttribute('href'), true)`);
  await settled(b, 'offer bounds');
  assert.match(await at(), /^bounds\/[^/]+$/);
  assert.deepEqual(await page(), { heading: en.ui.bounds.pageTitle, active: 'costs' }, 'the offer page «Bounds and price floor» under Costs & floors');
  // Protections: вкладки «Stopped by people» и «Prevented by rules»; витрина «пол удержал» — сверху вкладки правил
  await go('protections');
  await settled(b, 'protections');
  const tabs = await b.evaluate<string[]>(`[...document.querySelectorAll('.protections > nav.tabs a')].map((a) => a.textContent.trim() + (a.classList.contains('active') ? ' *' : ''))`);
  assert.deepEqual(tabs, [en.ui.protections.people, `${en.ui.protections.rules} *`]);
  assert.match(await b.evaluate<string>(`document.querySelector('.protections .summary-card .headline').textContent`), /^The floor /, 'the floor showcase opens the rules tab');
  await b.click(en.ui.protections.people, '.protections > nav.tabs a');
  assert.equal(await waitAt('protections/people'), 'protections/people');
  await settled(b, 'protections/people');
  // Offers: «Bulk operations» (шаг 96, было «Bulk edit») открывает массовые операции, пункт меню — Offers
  await go('products');
  await settled(b, 'products');
  await b.click(en.ui.products.bulkEdit, 'a.button-link');
  assert.equal(await waitAt('products/bulk'), 'products/bulk');
  await settled(b, 'bulk');
  assert.deepEqual(await page(), { heading: en.ui.jobs.pageTitle, active: 'products' });
  // Channels: шаг 96 (аудит Б15) — аккаунты первыми; путь подключения, который ещё идёт (у смоук-мира путь не выбран), — чеклистом под ними
  await go('channels');
  await settled(b, 'channels');
  assert.ok(await b.evaluate<boolean>(`(() => { const s = document.querySelector('.setup-section'), a = document.getElementById('channel-accounts');
    return !!s && !!a && s.getBoundingClientRect().top > a.getBoundingClientRect().top; })()`), 'the channel accounts come first, the unfinished setup checklist below them');
  assert.deepEqual(b.errors().slice(before), [], 'the console page threw or logged errors');
});

/**
 * Шаг 96 (аудит): иконки меню — разные (Octicons, сверку с пакетом держит design-tokens.test.ts); поиск журнала цен фильтрует саму
 * таблицу по мере ввода (Б11); вкладка «Prevented by rules» — страницы по 50 и одинаковые удержания одной строкой «×N» (Б12)
 */
test('step 96: menu icons differ; the price journal search filters the table as you type; Prevented by rules pages by 50 and collapses repeats', async () => {
  const b = browser!;
  const before = b.errors().length;
  await b.setViewport(1440, 900);
  await b.setColorScheme(null);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  // Иконки: у каждого пункта своя (первый путь иконки различает их), всего пунктов с иконкой — столько же, сколько пунктов
  const icons = await b.evaluate<string[]>(`[...document.querySelectorAll('.nav-group a')].map((a) => a.querySelector('svg.octicon path')?.getAttribute('d') ?? '')`);
  assert.ok(icons.length >= 9 && icons.every((d) => d.length > 10), `every menu item has an Octicon — ${icons.length}`);
  assert.equal(new Set(icons).size, icons.length, 'menu icons are unique');
  // Поиск фильтрует таблицу по мере ввода: несуществующее слово — пустая таблица, часть SKU — только её строки
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed`)}, true)`);
  await settled(b, 'feed');
  const rows = () => b.evaluate<string[]>(`[...document.querySelectorAll('.journal-table table.feed tbody tr')].map((r) => r.querySelector('.offer').textContent.trim())`);
  const all = await rows();
  assert.ok(all.length >= 1, `the journal of the smoke world has rows — ${all.length}`);
  const type = (text: string) => b.evaluate(`(() => { const i = document.querySelector('.filters .offer-picker input[type=search]'); i.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const waitRows = async (ok: (r: string[]) => boolean) => { let r = await rows(); for (let i = 0; i < 50 && !ok(r); i++) { await new Promise((x) => setTimeout(x, 100)); r = await rows(); } return r; };
  await type('zzz-no-such-offer');
  assert.deepEqual(await waitRows((r) => r.length === 0), [], 'a search that matches nothing empties the table');
  assert.equal(await b.evaluate<string>(`document.activeElement?.getAttribute('type') ?? ''`), 'search', 'the search field keeps the focus while the table reloads');
  const fragment = all[0]!.split(' · ')[0]!.slice(-4);
  await type(fragment);
  const found = await waitRows((r) => r.length > 0);
  assert.ok(found.length > 0 && found.every((r) => r.toLowerCase().includes(fragment.toLowerCase())), `rows of «${fragment}» — ${JSON.stringify(found)}`);
  // Строка журнала ведёт на квитанцию целиком (Б17)
  await b.evaluate(`(document.querySelector('.journal-table table.feed tbody tr.row-clickable td.offer').click(), true)`);
  for (let i = 0; i < 30 && !(await b.evaluate<string>('location.hash')).includes('/decisions/'); i++) await new Promise((x) => setTimeout(x, 100));
  assert.match(await b.evaluate<string>('location.hash'), /\/decisions\/[^/]+$/, 'a click on the row opens the decision receipt');
  // Prevented by rules: 130 удержаний → 107 строк (24 одинаковых — одной строкой «×24»), по 50 на странице
  syntheticDangerous = syntheticFloorReport(world);
  try {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/protections/rules`)}, true)`);
    await settled(b, 'protections');
    const holdRows = () => b.evaluate<number>(`document.querySelector('.protections table.sticky-end tbody')?.querySelectorAll('tr').length ?? 0`);
    for (let i = 0; i < 50 && (await holdRows()) === 0; i++) await new Promise((x) => setTimeout(x, 100));
    assert.equal(await holdRows(), 50, 'the first page shows 50 rows');
    const first = await b.evaluate<string>(`document.querySelector('.protections table.sticky-end tbody tr').innerText`);
    // шаг 96.2 (B): повтор — чипом «×N · период» (было «×24 in the last 7 days»)
    assert.match(first, /×24 · 7d/, `repeats collapse into one row — ${first}`);
    const pager = () => b.evaluate<string>(`document.querySelector('.protections .local-pager span')?.textContent ?? ''`);
    assert.equal(await pager(), en.ui.protections.pageOf(1, 50, 107));
    await b.click(en.ui.feed.next, '.protections .local-pager button');
    assert.equal(await pager(), en.ui.protections.pageOf(51, 100, 107));
    await b.click(en.ui.feed.next, '.protections .local-pager button');
    assert.equal(await holdRows(), 7, 'the last page shows the 7 rows left');
  } finally {
    syntheticDangerous = null;
  }
  assert.deepEqual(b.errors().slice(before), [], 'the console page threw or logged errors');
});

/**
 * Шаг 96.1 (решение владельца): период — один контрол диапазона. Кнопка показывает даты; календарь — два месяца рядом (на телефоне — лист во
 * весь экран и один месяц), пресеты слева, Apply / Cancel внизу; диапазон — двумя нажатиями; конец раньше начала — живая подсказка и
 * Apply недоступна; стрелки двигают фокус по дням, Esc закрывает без изменений; цвета — токены Primer в обеих темах. Подпись «Period» —
 * метка самой кнопки (стандарт Field). Разделы меню из одного пункта — без заголовка
 */
test('step 96.1: the period is one date-range control — dates on the button, two months, presets, two clicks, the end never before the start, keyboard, aria, both themes, a sheet on a phone; menu sections of one item have no title', async () => {
  const b = browser!;
  const before = b.errors().length;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  // Меню: у раздела из одного пункта заголовка нет, у остальных — есть
  const groups = await b.evaluate<Array<{ title: string | null; items: number }>>(`[...document.querySelectorAll('.nav-group')].map((g) => ({ title: g.querySelector('.group-title')?.textContent.trim() ?? null, items: g.querySelectorAll('a').length }))`);
  assert.ok(groups.every((g) => (g.items === 1) === (g.title === null)), `a title only above a section of several items — ${JSON.stringify(groups)}`);
  // Шаг 171 (#34): Overview (Daily Overview) — свой блок первым; Shadow mode и Inventory — по-прежнему блоки из одного пункта
  assert.deepEqual(groups.filter((g) => g.items === 1).length, 3, `Overview, Shadow mode and Inventory are sections of one item — ${JSON.stringify(groups)}`);
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed`)}, true)`);
  await settled(b, 'feed');
  const trigger = () => b.evaluate<{ text: string; expanded: string | null; label: string | null; focused: boolean }>(`(() => { const x = document.querySelector('.drp-trigger');
    const l = document.querySelector('label[for="' + x.id + '"]'); return { text: x.textContent.trim(), expanded: x.getAttribute('aria-expanded'), label: l?.textContent.trim() ?? null, focused: document.activeElement === x }; })()`);
  const state = () => b.evaluate<{ dialog: string | null; months: number; focused: string | null; today: string | null; hint: string; applyOff: boolean; selected: string[]; presets: string[] }>(`(() => ({
    dialog: document.querySelector('.drp-pop[role="dialog"]')?.getAttribute('aria-label') ?? null,
    months: document.querySelectorAll('.drp-month table[role="grid"]').length,
    focused: document.activeElement?.dataset?.day ?? null,
    today: document.querySelector('.drp-day[aria-current="date"]')?.dataset.day ?? null,
    hint: (document.querySelector('.drp-hint')?.firstChild?.textContent ?? '').trim(),
    applyOff: !!document.querySelector('.drp-foot button.primary')?.disabled,
    selected: [...document.querySelectorAll('.drp-month td[aria-selected="true"] button')].map((x) => x.dataset.day),
    presets: [...document.querySelectorAll('.drp-presets button')].map((x) => x.textContent.trim()),
  }))()`);
  const openIt = () => b.evaluate(`(document.querySelector('.drp-trigger').click(), true)`);
  const day = (d: string) => b.evaluate(`(document.querySelector('.drp-day[data-day="${d}"]').click(), true)`);
  const key = (k: string) => b.evaluate(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true })), true)`);
  const add = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const short = (d: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(Date.parse(`${d}T00:00:00Z`));
  const full = (d: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(Date.parse(`${d}T00:00:00Z`));
  const range = (a: string, z: string) => `${a.slice(0, 4) === z.slice(0, 4) ? short(a) : full(a)} – ${full(z)}`;
  const t = en.ui.period;
  const closed = await trigger();
  assert.equal(closed.label, t.label, 'the field label «Period» labels the button itself');
  assert.equal(closed.expanded, 'false');
  assert.match(closed.text, /^Last 7 days · [A-Z][a-z]{2} \d{1,2}(, \d{4})? – [A-Z][a-z]{2} \d{1,2}, \d{4}$/, `the button shows the dates — ${closed.text}`);
  assert.equal(await b.evaluate<number>(`document.querySelectorAll('.world-content input[type="date"]').length`), 0, 'no native date fields any more');
  await openIt();
  let s1 = await state();
  const today = s1.today!;
  assert.deepEqual([s1.dialog, s1.months, s1.focused, (await trigger()).expanded, s1.presets], [t.dialog, 2, today, 'true', [t.presetsLong.today, t.presetsLong['24h'], t.presetsLong['7d'], t.presetsLong['30d']]],
    'open: a dialog of two months, the focus on today, presets on the left');
  assert.ok(s1.selected.length >= 7 && s1.selected.includes(today), `the last 7 days are marked selected — ${s1.selected.length}`);
  // клавиатура: стрелки двигают фокус по дням и неделям
  await key('ArrowLeft');
  assert.equal((await state()).focused, add(today, -1), 'ArrowLeft — the day before');
  await key('ArrowUp');
  assert.equal((await state()).focused, add(today, -8), 'ArrowUp — a week earlier');
  // два нажатия; конец раньше начала — подсказка, Apply недоступна
  const [a, early, z] = [add(today, -3), add(today, -5), add(today, -1)];
  await day(a);
  s1 = await state();
  assert.deepEqual([s1.hint, s1.applyOff, s1.selected], [t.pickEnd(full(a)), true, [a]], 'the first click starts the range');
  await day(early);
  s1 = await state();
  assert.deepEqual([s1.hint, s1.applyOff], [t.endBeforeStart(full(a)), true], 'an end before the start is refused in words, live');
  assert.equal(await b.evaluate<string | null>(`document.querySelector('.drp-hint').getAttribute('aria-live')`), 'polite');
  await day(z);
  s1 = await state();
  assert.deepEqual([s1.hint, s1.applyOff, s1.selected], [t.chosen(range(a, z)), false, [a, add(a, 1), z]], 'the second click closes the range');
  await b.evaluate(`(document.querySelector('.drp-foot button.primary').click(), true)`);
  await settled(b, 'feed after apply');
  assert.deepEqual([(await state()).dialog, (await trigger()).text], [null, range(a, z)], 'Apply closes the calendar; the button shows the chosen dates');
  assert.ok(await b.evaluate<boolean>(`[...performance.getEntriesByType('resource')].some((e) => e.name.includes('/feed?') && e.name.includes('from=${a}') && e.name.includes('to=${z}'))`),
    'the journal is read for the chosen days');
  // Esc закрывает без изменений и возвращает фокус на кнопку; пресет — одним нажатием и Apply
  await openIt();
  await b.evaluate(`(document.querySelector('.drp-pop').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
  const afterEsc = await trigger();
  assert.deepEqual([(await state()).dialog, afterEsc.text, afterEsc.focused], [null, range(a, z), true], 'Escape closes without a change, the focus is back on the button');
  // цвета — токены Primer: начало и конец диапазона — заливка акцента своей темы
  const edge = () => b.evaluate<{ bg: string; accent: string }>(`(() => { const probe = document.createElement('span'); probe.style.background = 'var(--accent-emphasis)'; document.body.append(probe);
    const accent = getComputedStyle(probe).backgroundColor; probe.remove(); return { bg: getComputedStyle(document.querySelector('.drp-day.edge')).backgroundColor, accent }; })()`);
  await openIt();
  const light = await edge();
  assert.equal(light.bg, light.accent, 'light: the ends of the range are the accent of the light theme');
  await b.evaluate(`(document.querySelector('.drp-foot button:not(.primary)').click(), true)`);
  await b.setColorScheme('dark');
  await openIt();
  const dark = await edge();
  assert.ok(dark.bg === dark.accent && dark.bg !== light.bg, `dark: the accent of the dark theme — ${JSON.stringify({ light, dark })}`);
  await b.evaluate(`(document.querySelector('.drp-foot button:not(.primary)').click(), true)`);
  // телефон: шаг 100 (B) — нижняя панель во всю ширину (проверяет тест шага 100); здесь — один месяц и дни 44 px
  await b.setViewport(375, 812);
  await openIt();
  assert.deepEqual(await b.evaluate<number[]>(`[document.querySelectorAll('.drp-month').length, Math.round(Math.min(document.querySelector('.drp-day').getBoundingClientRect().width, document.querySelector('.drp-day').getBoundingClientRect().height))]`), [1, 44],
    'a phone gets one month and 44px days');
  await b.evaluate(`(document.querySelector('.drp-foot button:not(.primary)').click(), true)`);
  await b.setViewport(1440, 900);
  await b.setColorScheme(null);
  assert.deepEqual(b.errors().slice(before), [], 'the console page threw or logged errors');
});

/**
 * Шаг 96.2: правила таблиц — на всех экранах консоли (мир смоука, Protections — на отчёте как у демо). Срабатывания вне Protections в
 * этом шаге не правятся — они названы здесь поимённо и в docs/deferred.md (строки «96.2»); список только сокращается: новое срабатывание
 * и исчезнувшее старое — оба красные
 */
const KNOWN_TABLE_FINDINGS: Readonly<Record<string, readonly string[]>> = {
  // docs/deferred.md, «96.2»: таблица трёх видов остановки — колонка «Active» из одних нулей (в мире без остановок)
  stop: ['«Active»: every cell is «0»'],
};
const TABLE_ROUTES = ['shadow', 'feed', 'feed/decisions', 'strategies', 'costs', 'costs/import', 'protections/people', 'protections/rules', 'products', 'products/bulk',
  'inventory', 'channels', 'channels/accounts', 'compliance', 'stop'];

test('step 96.2: no service sentence repeats and no column is one value on any console screen; Prevented by rules — one state pill, one price history, short reasons with a ×N chip, stat chips, reason filters', async () => {
  const b = browser!;
  const before = b.errors().length;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  syntheticDangerous = demoLikeFloorReport(world);
  syntheticRejected = demoLikeRejected(world);
  try {
    const visit = async (route: string) => {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
      await settled(b, route);
      await new Promise((x) => setTimeout(x, 300));
    };
    // Шаг 189 (#27, пункт 3; Р-146): заголовок над числами — числовой и стоит над ними — на каждом экране обхода, без известных исключений
    const misaligned: Record<string, string[]> = {};
    const findings = async (route: string) => {
      const align = await b.evaluate<string[]>(NUM_ALIGN);
      if (align.length) misaligned[route] = align;
      return [...await b.evaluate<string[]>(REPEATED_IN_ROWS), ...await b.evaluate<string[]>(CONSTANT_COLUMNS)];
    };
    // 1) оба правила на каждом экране; квитанция решения и страница предложения — тоже
    const found: Record<string, string[]> = {};
    for (const route of TABLE_ROUTES) {
      await visit(route);
      const f = await findings(route);
      if (f.length) found[route] = f;
    }
    await visit('feed/decisions');
    const receipt = await b.evaluate<string | null>(`document.querySelector('.world-content table a.row-link')?.getAttribute('href') ?? null`);
    if (receipt) { await b.evaluate(`(location.hash = ${JSON.stringify(receipt)}, true)`); await settled(b, 'receipt'); const f = await findings('decisions/<id>'); if (f.length) found['decisions/<id>'] = f; }
    await visit('costs');
    const bounds = await b.evaluate<string | null>(`document.querySelector('.world-content table a.row-link')?.getAttribute('href') ?? null`);
    if (bounds) { await b.evaluate(`(location.hash = ${JSON.stringify(bounds)}, true)`); await settled(b, 'bounds page'); const f = await findings('bounds/<id>'); if (f.length) found['bounds/<id>'] = f; }
    // Шаг 97 [I5]: страница Competition предложения — ссылкой из строки Offers, те же правила таблиц; меню остаётся из девяти пунктов
    await visit('products');
    const competition = await b.evaluate<string | null>(`[...document.querySelectorAll('.world-content table a.secondary-link')].find((a) => a.textContent.trim() === ${JSON.stringify(en.ui.competition.link)})?.getAttribute('href') ?? null`);
    assert.ok(competition, 'every offer row links its Competition page');
    await b.evaluate(`(location.hash = ${JSON.stringify(competition)}, true)`);
    await settled(b, 'competition page');
    assert.equal(await b.evaluate<string>(`document.querySelector('.world-content h2')?.textContent.trim() ?? ''`), en.ui.competition.pageTitle);
    assert.equal(await b.evaluate<string>(`document.querySelector('.nav-group a.active')?.getAttribute('href')?.split('/')[3] ?? ''`), 'products', 'the Competition page belongs to Offers — no menu item of its own');
    { const f = await findings('competition/<id>'); if (f.length) found['competition/<id>'] = f; }
    assert.deepEqual(misaligned, {}, 'every number header on every console screen is marked as a number column and stands over its numbers');
    assert.deepEqual([found['protections/rules'] ?? [], found['protections/people'] ?? []], [[], []], `Protections: tables say each thing once — ${JSON.stringify(found)}`);
    const elsewhere = Object.fromEntries(Object.entries(found).filter(([r]) => !r.startsWith('protections')));
    assert.deepEqual(elsewhere, KNOWN_TABLE_FINDINGS, 'findings outside Protections are exactly the known list of docs/deferred.md (it only shrinks)');

    // 2) Prevented by rules — по пунктам задания; решение владельца по G2: одно значение у всей страницы — фразой подписи, а не колонкой
    await visit('protections/rules');
    const r = en.ui.rejected;
    const also = () => b.evaluate<Array<{ pills: string[]; history: string; wanted: string; set: string; reason: string | null }>>(`[...document.querySelectorAll('table.also-stopped tbody tr')].map((tr) => ({
      pills: [...tr.querySelectorAll('.badge')].map((x) => x.textContent.trim()), history: tr.querySelector('td.history')?.innerText.trim() ?? '',
      wanted: tr.querySelector('td.history s')?.textContent.trim() ?? '', set: tr.querySelector('td.history strong')?.textContent.trim() ?? '',
      reason: tr.querySelector('td.reason-cell')?.innerText.trim() ?? null }))`);
    const caption = () => b.evaluate<{ state: string | null; reason: string | null }>(`(() => { const c = document.querySelector('.also-caption'); return {
      state: c?.querySelector('.uniform-state .badge')?.textContent.trim() ?? null, reason: c?.querySelector('.uniform-reason')?.textContent.trim() ?? null }; })()`);
    const heads = () => b.evaluate<string[]>(plainText(`[...document.querySelectorAll('table.also-stopped thead th')].map((th) => th.innerText.trim().replace(/\\s+/g, ' '))`));
    let rows = await also();
    assert.equal(rows.length, 24, 'the 144 adjustments collapse into 24 rows (12 offers, two reasons)');
    // C: все строки «Adjusted to limit» — состояние одной пилюлей в подписи, колонки и пилюль в строках нет (шаг 137: словарь статусов)
    assert.deepEqual([(await caption()).state, rows.every((x) => x.pills.length === 0), (await heads()).includes(r.stateColumn)], [en.ui.statuses.ADJUSTED_TO_LIMIT, true, false],
      'C: one state for every row — a pill in the caption, not a column of identical pills');
    assert.deepEqual([rows[0]!.history, rows[0]!.wanted, rows[0]!.set], ['€18.50 → €12.49 → €14.00', '€12.49', '€14.00'], 'A: one price history, the refused target struck, the result bold');
    assert.ok((await heads()).some((h) => h.includes(r.historyLegend)), `A: the legend once in the head — ${JSON.stringify(await heads())}`);
    assert.ok(!(await heads()).includes(r.columns.deviation), 'A: no «Beyond bound» column without a dangerous case');
    // B: две причины на странице — категория и чип в строке; полного предложения в строках нет
    assert.ok(rows.every((x) => x.reason !== null && !x.reason.includes('The target from competitor prices')), 'B: the full sentence is not in the rows');
    assert.match(rows[0]!.reason!, /^Target capped at your minimum price\s*×11 · 7d$/, `B: a short category and a ×N chip — ${rows[0]!.reason}`);
    assert.equal(rows[23]!.reason, 'Target capped at the margin floor', 'B: a single occurrence has no chip');
    // E: счётчики периода — чипами, все категории видны, ненулевые — акцентом
    const chips = await b.evaluate<Array<{ text: string; on: boolean }>>(`[...document.querySelectorAll('.stat-chips .stat-chip')].map((c) => ({ text: c.innerText.replace(/\\s+/g, ' ').trim(), on: c.classList.contains('on') }))`);
    // Шаг 102: категория «пол выше потолка» (уточнение владельца: замороженный товар виден, а не прячется в «границу не вычислить»);
    // шаг 137: «corrected» разделён на «Adjusted to limit» и «Rejected» — девять категорий
    assert.equal(chips.length, 9, `E: nine categories, zeros too — ${JSON.stringify(chips)}`);
    assert.ok(chips.every((c) => /\s\d+$/.test(c.text)), `E: every category carries its number — ${JSON.stringify(chips)}`);
    assert.deepEqual(chips.filter((c) => c.on).map((c) => c.text), [`${r.stats.adjusted} 144`], 'E: only non-zero chips are accented');
    // F: группы причин — фильтры таблицы
    const filters = () => b.evaluate<Array<{ text: string; pressed: string | null }>>(`[...document.querySelectorAll('.reason-filters button.reason-filter')].map((x) => ({ text: x.innerText.replace(/\\s+/g, ' ').trim(), pressed: x.getAttribute('aria-pressed') }))`);
    const press = (i: number) => b.evaluate(`(document.querySelectorAll('.reason-filters button.reason-filter')[${i}].click(), true)`);
    assert.deepEqual((await filters()).map((f) => f.pressed), ['false', 'false']);
    await press(1);
    rows = await also();
    assert.deepEqual([rows.length, (await caption()).reason, rows.every((x) => x.reason === null)], [12, r.uniformReason('Target capped at the margin floor'), true],
      'F: a click shows only that reason — and one reason for the page goes to the caption');
    assert.deepEqual((await filters()).map((f) => f.pressed), ['false', 'true'], 'F: the active filter is visible');
    await press(1);
    assert.equal((await also()).length, 24, 'F: a second click clears the filter');
    await press(0);
    assert.equal((await also()).length, 12);
    await b.evaluate(`(document.querySelector('.reason-filters button.clear-filter').click(), true)`);
    assert.equal((await also()).length, 24, 'F: the cross clears the filter');
    // смена периода сбрасывает фильтр
    await press(0);
    await b.evaluate(`(document.querySelector('.drp-trigger').click(), true)`);
    await b.evaluate(`([...document.querySelectorAll('.drp-presets button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.ui.period.presetsLong['30d'])}).click(), true)`);
    await new Promise((x) => setTimeout(x, 150));
    await b.evaluate(`(document.querySelector('.drp-foot button.primary').click(), true)`);
    await settled(b, 'protections 30d');
    assert.match(await b.evaluate<string>(`document.querySelector('.drp-trigger').textContent`), /Last 30 days/, 'the period is now the last 30 days');
    await new Promise((x) => setTimeout(x, 300));
    assert.deepEqual([(await also()).length, (await filters()).map((f) => f.pressed)], [24, ['false', 'false']], 'a new period clears the reason filter');
    // D: удержания полом — «как удержано» и одна на всех причина — подписью секции; числа справа табличными цифрами
    const floor = await b.evaluate<{ heads: string[]; caption: string; reasonCells: number; nums: Array<{ align: string; numeric: string }> }>(`(() => { const t = document.querySelector('table.floor-holds');
      return { heads: [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim()), caption: document.querySelector('.floor-caption')?.textContent.trim() ?? '',
        reasonCells: t.querySelectorAll('td.reason-cell').length,
        nums: [...t.querySelector('tbody tr').querySelectorAll('td.num')].map((td) => ({ align: getComputedStyle(td).textAlign, numeric: getComputedStyle(td).fontVariantNumeric })) }; })()`);
    const d = en.ui.dangerous;
    assert.ok(!floor.heads.includes(d.floorColumns.kind) && !floor.heads.includes(d.floorColumns.reason) && floor.reasonCells === 0, `D: no «Held how» and no one-value «Reason» column — ${JSON.stringify(floor.heads)}`);
    // период теперь 30 дней — чип повторов говорит это же
    assert.equal(floor.caption, `${d.floorCaption.CAPPED} ${r.uniformReason('Target capped at your minimum price')} — ${r.eachRepeat('×11 · 30d')}`, 'D: how the floor held and the reason — once, as the caption of the section');
    assert.ok(floor.nums.length === 3 && floor.nums.every((n) => n.align === 'right' && n.numeric.includes('tabular-nums')), `D: amounts right-aligned in tabular figures — ${JSON.stringify(floor.nums)}`);
    // C: пилюли и чипы не переносятся ни на одной ширине (строки текста считаются по прямоугольникам текста, а не по высоте кнопки)
    const LINES = `(() => { const lines = (el) => { const r = document.createRange(); r.selectNodeContents(el); const tops = [...r.getClientRects()].filter((q) => q.width > 0).map((q) => q.top).sort((a, b) => a - b);
      return tops.filter((t, i) => i === 0 || t - tops[i - 1] > 6).length; };
      return [...document.querySelectorAll('.protections .badge, .protections .stat-chip, .protections .reason-filter, .protections .repeat-chip')].filter((x) => x.getClientRects().length > 0 && lines(x) > 1).map((x) => x.textContent.trim()); })()`;
    for (const [w, h] of [[375, 812], [768, 1024], [1012, 800], [1440, 900]] as const) {
      await b.setViewport(w, h);
      await new Promise((x) => setTimeout(x, 250));
      assert.deepEqual(await b.evaluate<string[]>(LINES), [], `${w}px: no pill or chip wraps`);
    }
    // контроль правила переноса: пилюля в узкой ячейке прежнего вида (td.pills, white-space: normal, 160px) — переносится, и правило это видит
    await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<div class="protections" id="wrap-control"><table><tbody><tr><td class="pills"><span class="badge" style="white-space: normal; max-width: 90px">Strategy capped at a bound</span></td></tr></tbody></table></div>'), true)`);
    assert.deepEqual(await b.evaluate<string[]>(LINES), ['Strategy capped at a bound'], 'control: a wrapping pill is seen');
    await b.evaluate(`(document.getElementById('wrap-control').remove(), true)`);
    await b.setViewport(1440, 900);
    // A, C: с опасным случаем в периоде — колонка «Beyond bound» и колонка состояния с одной пилюлей на строку
    syntheticRejected = demoLikeRejected(world, true);
    await visit('protections/people');
    await visit('protections/rules');
    rows = await also();
    assert.ok((await heads()).includes(r.columns.deviation), 'A: a dangerous case brings the «Beyond bound» column');
    assert.ok(rows.every((x) => x.pills.length === 1), 'C: states differ — one state pill per row');
    assert.deepEqual(rows.filter((x) => x.pills[0] === `${en.ui.statuses.REJECTED} · ${r.dangerousMark}`).length, 1, 'the dangerous row has its own red pill: Rejected · dangerous');
    assert.deepEqual(await b.evaluate<string[]>(CONSTANT_COLUMNS), [], 'with a dangerous case no column is one value');
  } finally {
    syntheticDangerous = null;
    syntheticRejected = null;
    await b.setViewport(1440, 900);
    await b.setColorScheme(null);
  }
  assert.deepEqual(b.errors().slice(before), [], 'the console page threw or logged errors');
});

/**
 * Шаг 93: тема — свойство устройства. По умолчанию — системная (`prefers-color-scheme`); ручной выбор «светлая» или «тёмная» перебивает
 * систему и переживает перезагрузку. Значения — пары Primer: канва `--bgColor-muted`, карточка `--bgColor-default`, текст
 * `--fgColor-default`. Шапка называет человека по имени от поставщика identity, адрес — подсказкой.
 * Шаг 96.1 (решение владельца): кнопка — только солнце и луна, то есть тема, которую видно сейчас; нажатие переключает светлую ↔ тёмную;
 * пока выбора нет, тема и иконка следуют системе НА ЛЕТУ; имя кнопки и подсказка называют, куда она переключит
 */
test('step 93/96.1: the theme belongs to the device — sun or moon toggles light and dark, kept over a reload; without a choice the system rules live; the header names the person', async () => {
  const b = browser!;
  await b.setViewport(1440, 900);
  await b.setColorScheme('dark');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  const colours = () => b.evaluate<{ canvas: string; card: string; text: string }>(`(() => { const card = document.querySelector('.card.login') ?? document.querySelector('.card');
    return { canvas: getComputedStyle(document.body).backgroundColor, card: getComputedStyle(card).backgroundColor, text: getComputedStyle(card).color }; })()`);
  const button = () => b.evaluate<{ choice: string; seen: string; label: string; title: string; icon: string | null; selects: number } | null>(`(() => { const x = document.querySelector('.topbar .theme-button');
    const d = x?.querySelector('svg path')?.getAttribute('d') ?? null;
    return x ? { choice: x.dataset.themeChoice, seen: x.dataset.themeSeen, label: x.getAttribute('aria-label'), title: x.getAttribute('title'), icon: d,
      selects: document.querySelectorAll('.topbar select').length } : null; })()`);
  const press = () => b.evaluate(`(document.querySelector('.topbar .theme-button').click(), true)`);
  const t = en.ui.app.theme;
  // иконка — по первому пути Octicons из icons.tsx (файл с JSX тест не импортирует — читает): солнце или луна, монитора больше нет
  const icons = readFileSync(fileURLToPath(new URL('../src/icons.tsx', import.meta.url)), 'utf8');
  const pathOf = (name: string) => new RegExp(`'${name}': \\["([^"]+)"`).exec(icons)?.[1] ?? `no ${name}`;
  assert.equal(icons.includes("'device-desktop'"), false, 'the monitor icon is gone from the theme switch');
  const ICON = { light: pathOf('sun'), dark: pathOf('moon') };
  const expectButton = async (choice: 'system' | 'light' | 'dark', seen: 'light' | 'dark') => {
    const label = seen === 'dark' ? t.toLight : t.toDark;
    const want = { choice, seen, label, title: label, icon: ICON[seen], selects: 0 };
    // смена системной темы доходит до кнопки событием matchMedia — после того, как CSS уже перекрасил страницу: ждём до 3 с
    let got = await button();
    for (let i = 0; i < 30 && JSON.stringify(got) !== JSON.stringify(want); i++) { await new Promise((r) => setTimeout(r, 100)); got = await button(); }
    assert.deepEqual(got, want, `choice «${choice}», seen «${seen}»: the button offers «${label}»`);
  };
  // Шаг 167: пары эталона «Spruce Hybrid» — канва, карточка, текст
  const DARK = { canvas: 'rgb(12, 20, 16)', card: 'rgb(19, 32, 26)', text: 'rgb(230, 237, 231)' };
  const LIGHT = { canvas: 'rgb(246, 245, 241)', card: 'rgb(255, 255, 255)', text: 'rgb(26, 31, 28)' };
  assert.deepEqual(await colours(), DARK, 'a dark system gets the dark theme pairs without a choice');
  await expectButton('system', 'dark');
  // Без выбора — система на лету: смена системной темы без перезагрузки меняет и страницу, и иконку
  await b.setColorScheme('light');
  assert.deepEqual(await colours(), LIGHT, 'without a choice the page follows a system switched to light without a reload');
  await expectButton('system', 'light');
  await b.setColorScheme('dark');
  assert.deepEqual(await colours(), DARK, 'and follows it back to dark');
  await expectButton('system', 'dark');
  await press();
  await expectButton('light', 'light');
  assert.deepEqual(await colours(), LIGHT, 'the moon switches a dark page to light — and the choice wins over a dark system');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await expectButton('light', 'light');
  assert.deepEqual(await colours(), LIGHT, 'the choice is kept on the device over a reload');
  await press();
  await expectButton('dark', 'dark');
  assert.deepEqual(await colours(), DARK, 'the sun switches back to dark: two states, no third');
  await b.setColorScheme('light');
  assert.deepEqual(await colours(), DARK, 'a manual choice ignores the system');
  await press();
  await expectButton('light', 'light');
  // уборка: выбор хранится в профиле браузера — следующие тесты начинают без выбора, с системной темой
  await b.evaluate(`(localStorage.removeItem('repracer.theme'), delete document.documentElement.dataset.theme, true)`);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await expectButton('system', 'light');
  // на узком экране кнопка темы — цель касания 44×44
  await b.setViewport(375, 812);
  assert.deepEqual(await b.evaluate<{ w: number; h: number }>(`(() => { const r = document.querySelector('.topbar .theme-button').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`),
    { w: 44, h: 44 }, '375px: the theme button is a 44px touch target');
  await b.setViewport(1440, 900);
  // Шапка: человек по имени, адрес — подсказкой
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  assert.deepEqual(await b.evaluate<{ text: string; title: string }>(`(() => { const u = document.querySelector('.topbar .user'); return { text: u.textContent.trim(), title: u.getAttribute('title') }; })()`),
    { text: 'Alex Porter', title: en.ui.app.login.signedIn('owner@stand.repracer.test') });
  // в шапке рабочего пространства кнопка темы стоит рядом с именем и выходом
  assert.ok(await b.evaluate<boolean>(`(() => { const x = document.querySelector('.topbar .theme-button'), u = document.querySelector('.topbar .user'); return !!x && !!u && x.parentElement === u.parentElement; })()`),
    'the theme button sits next to the name and Sign out');
  await b.setColorScheme(null);
});

/**
 * Шаг 87 [Р-214]: профиль рынка us — продукт выходит в США. Европейское спрятано, но не удалено: в профиле us нет переключателя языка,
 * вкладки Omnibus, канала Kaufland и витрин ЕС ни на одном экране; рабочие пространства без витрины профиля не показываются; пункт меню
 * по-прежнему равен заголовку страницы. Профиль eu на тех же мирах показывает Европу — положительный контроль правила
 */
// Шаг 96.2: и «German» / «Europe» — подпись файла остатков говорила «headers in German or English» в профиле us, а правило знало только «Deutsch»
const EUROPE = /Kaufland|kaufland\.|amazon\.de|ebay\.de|€|\bEUR\b|Deutsch|Omnibus|\bGerman\b|\bGermany\b|\bEuropean?\b/;

test('step 87: the us market profile shows no German, no Omnibus, no Kaufland and no European storefront on any screen; eu still does', async () => {
  const b = browser!;
  const owner = en.ui.app.login.asAccount(en.values.OWNER);
  const europeOnPage = async () => { const t = await b.evaluate<string>(plainText('document.body.innerText')); const found = EUROPE.exec(t); return found ? `«${found[0]}» in …${t.slice(Math.max(0, found.index - 80), found.index + 40)}…` : null; };
  currentApi = usApi;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    // Шаг 98 [Р-223]: в профиле us — английский, испанский и французский; немецкого нет (он за профилем ЕС)
    assert.deepEqual(await languagesOffered(b), ['English', 'Español', 'Français'], 'us: the language switch offers English, Spanish and French, not German');
    assert.equal(await europeOnPage(), null, 'us: sign-in');
    await b.click(owner);
    // Шаг 100 (A): у входящего в профиле us одно пространство — пустое (мир с витринами только ЕС не предлагается), и вход ведёт сразу в него
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'us: straight into the only workspace');
    await settled(b, 'us empty workspace');
    assert.equal(decodeURIComponent((await b.evaluate<string>('location.hash')).split('/')[2]!), EMPTY_WORLD_ID,
      'us: a workspace whose storefronts are all European is not offered; an empty one is');
    const links = await b.evaluate<Array<{ text: string; href: string }>>(
      `[...document.querySelectorAll('.nav-group a')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') }))`);
    assert.deepEqual(links.map((l) => l.href.split('/')[3]), MENU_US, `us: ten menu items, no Omnibus — ${links.map((l) => l.text).join(', ')}`);
    for (const l of links) {
      await b.evaluate(`(location.hash = ${JSON.stringify(l.href)}, true)`);
      await settled(b, `us ${l.text}`);
      const heading = await b.evaluate<string>(`(document.querySelector('.world-content h2') ?? document.querySelector('.world-content h3'))?.childNodes[0]?.textContent?.trim() ?? ''`);
      assert.equal(heading, l.text, `us: the menu item and the heading of its page`);
      assert.equal(await europeOnPage(), null, `us: ${l.text}`);
    }
    // Подключение предлагает витрины США — словами — и только их
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(EMPTY_WORLD_ID)}/channels`)}, true)`);
    await settled(b, 'us connections');
    const connectText = await b.evaluate<string>(plainText('document.body.innerText'));
    assert.ok(connectText.includes('amazon.com') && connectText.includes('ebay.com'), `us: amazon.com and ebay.com are offered — ${connectText.slice(0, 300)}`);
    // Шаг 89: Walmart — канал рынка США; подключить его нельзя, пока у платформы нет ключей, и экран говорит это словами
    assert.ok(/\bWalmart\b/.test(connectText) && connectText.includes(en.ui.connections.missing.WALMART_API_KEYS!), `us: Walmart is named and waits for our keys — ${connectText.slice(0, 400)}`);
  } finally {
    currentApi = euApi;
  }
  // Положительный контроль [Р-94]: на профиле eu тот же экран подключений предлагает amazon.de, и есть переключатель «Deutsch»
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(owner);
  await b.waitText(en.ui.app.worlds);
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(EMPTY_WORLD_ID)}/channels`)}, true)`);
  await settled(b, 'eu connections');
  const eu = await europeOnPage();
  assert.ok(eu !== null, `eu: the rule sees Europe — ${eu}`);
  // Шаг 100 (C): «Deutsch» — пункт меню языков, а не ссылка в шапке
  assert.ok(/amazon\.de/.test(await b.evaluate<string>(plainText('document.body.innerText'))), 'eu: the connections offer amazon.de');
  assert.ok((await languagesOffered(b)).includes('Deutsch'), 'eu: the language menu offers Deutsch');
  // шаг 96.2: в профиле eu подпись файла остатков называет немецкие заголовки — и правило это видит; в us её не было (выше)
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(EMPTY_WORLD_ID)}/inventory`)}, true)`);
  await settled(b, 'eu inventory');
  // Шаг 154: длинная подпись — первая фраза на виду, остальное по «Learn more» в разметке: подпись ищется в тексте страницы, а не в видимом
  assert.ok((await b.evaluate<string>(`document.querySelector('.world-content').textContent.replace(/\\s+/g, ' ')`)).includes(en.ui.stock.importFile.hintBilingual), 'eu: the stock file takes German or English headers');
  assert.deepEqual([EUROPE.test(en.ui.stock.importFile.hintBilingual), EUROPE.test(en.ui.stock.importFile.hint)], [true, false], 'the rule sees the German headers of the eu caption and nothing European in the us one');
  assert.ok(!/\bWalmart\b/.test(await b.evaluate<string>(plainText('document.body.innerText'))), 'eu: Walmart is a channel of the us market only');
  const euMenu = await b.evaluate<string[]>(`[...document.querySelectorAll('.nav-group a')].map((a) => a.textContent.trim())`);
  assert.ok(euMenu.includes(en.ui.app.screens.compliance), `eu: the same workspace has the Omnibus tab — ${euMenu.join(', ')}`);
});

test('step 88 (Р-213), step 98 (Р-222): sign-in offers two roles at 375 and 1440, four with the extended roles flag; the manager manages channel accounts; the audit log names roles', async () => {
  const b = browser!;
  const rows = () => b.evaluate<string[]>(`[...document.querySelectorAll('.role-row .role-name')].map((e) => e.textContent.trim())`);
  const can = () => b.evaluate<string[]>(`[...document.querySelectorAll('.role-row .role-can')].map((e) => e.textContent.trim())`);
  currentApi = usApi;
  try {
    for (const width of [375, 1440]) {
      await b.setViewport(width, 900);
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.MANAGER);
      assert.deepEqual(await rows(), ['Owner', 'Manager'], `${width}: two roles for people`);
      assert.deepEqual(await can(), [en.ui.app.login.roleCan.OWNER, en.ui.app.login.roleCan.MANAGER], `${width}: each role says what it may do`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll on sign-in`);
    }
    await b.setViewport(1440, 900);
    // Положительный контроль флага: тот же стенд с расширенными ролями — четыре строки, прежние роли за флагом живы
    currentApi = extendedApi;
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OPERATOR);
    assert.deepEqual(await rows(), ['Owner', 'Manager', 'Admin', 'Operator'], 'the extended roles flag adds admin and operator');
    currentApi = usApi;
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.MANAGER);
    await b.click(en.ui.app.login.asAccount(en.values.MANAGER));
    // Шаг 100 (A): у менеджера в профиле us одно пространство — вход ведёт сразу в него
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'the manager goes straight into the only workspace');
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(EMPTY_WORLD_ID)}/channels`)}, true)`);
    await settled(b, 'manager connections');
    const connections = await b.evaluate<string>(plainText('document.body.innerText'));
    // Шаг 98 [Р-222]: аккаунты каналов, язык и пояс — и у менеджера (ролей для людей две, права одинаковые)
    assert.ok(!connections.includes(en.ui.connections.noRight), 'the manager is not told that channel accounts are the owner’s');
    assert.ok(await b.evaluate<number>(`[...document.querySelectorAll('button')].filter((x) => /^Connect/.test(x.textContent.trim())).length`) > 0, 'the manager connects a channel');
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(EMPTY_WORLD_ID)}/stop`)}, true)`);
    await settled(b, 'manager stop');
    assert.ok((await b.evaluate<string>(plainText('document.body.innerText'))).includes(en.ui.stop.auditTitle), 'the audit log of stops and roles');
  } finally {
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
});

/**
 * Шаг 99 [Р-224, Р-225]: импорты продавца на своих страницах — меню не растёт. Шаблон скачивается, файл с ошибочной строкой проверяется
 * и НЕ применяется (кнопки «Apply» нет, причина названа), исправленный файл применяется ровно по примерке, и экран называет время. Каждый
 * экран импорта — в обеих темах, на 375 и 1440, без выступов и без прокрутки страницы вбок; на испанском и французском — без английских
 * строк словаря. Задания исполняются тем же обработчиком, что у исполнителя (`run-jobs.ts`)
 */
test('step 99 (Р-224): imports on their own pages — template, a check with an error by row and no Apply, the corrected file applied with the time; themes, phone, ES and FR', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const visit = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
    await new Promise((x) => setTimeout(x, 300));
  };
  const t = en.ui.imports;
  // Шаг 158 (#26): на Inventory импорт — раскрываемым разделом, его заголовок — строка раскрытия, а не свой h3
  const headings = () => b.evaluate<string[]>(`[...document.querySelectorAll('.import-panel')].map((p) => (p.querySelector(':scope > h3') ?? p.closest('details')?.querySelector(':scope > summary'))?.textContent.trim() ?? '')`);
  // Меню прежнее — десять пунктов (шаг 171: Overview) и Omnibus; импорты — разделами страниц
  assert.equal((await b.evaluate<number>(`document.querySelectorAll('.nav-group a').length`)), 11, 'the menu does not grow');
  await visit('costs');
  assert.deepEqual(await headings(), [t.titles.COSTS, t.titles.BOUNDS], 'Costs & floors holds the unit-cost and the bounds imports');
  await visit('strategies');
  assert.deepEqual(await headings(), [t.titles.STRATEGY]);
  await visit('inventory');
  assert.deepEqual(await headings(), [t.titles.STOCK]);

  // Шаблон: задание, затем файл забирается клиентом консоли — ошибок страницы нет
  await visit('costs');
  // Шаг 188: импорт на Costs & floors — раскрываемым разделом, свёрнутым по умолчанию; человек раскрывает его (адрес `costs/import` прежнего
  // теста раскрывает его сам, и браузер это помнит — тогда уже открыт)
  if (!(await b.evaluate<boolean>(`document.getElementById('cost-import-section').open`))) await b.click(t.titles.COSTS, 'details.import-section > summary');
  await waitFor(b, `document.getElementById('cost-import-section').open`, 'the unit-cost import is open');
  await b.click(t.templateCsv, '.import-costs button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `document.querySelector('.import-costs .job') === null`, 'the template job card leaves once the file is downloaded');

  // Файл с ошибочной строкой: строка названа номером и причиной, применить нельзя — и сказано почему
  const offer = await smokeLive.view(STAND_USERS[0] as never) as { state: { scopes: Array<{ externalUnitId: string; currency: string }> } };
  const unit = offer.state.scopes[0]!.externalUnitId;
  const upload = async (text: string, name: string) => {
    await b.evaluate(`(() => { const input = document.querySelector('.import-costs input[type=file]'); const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'text/csv' })); input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(b, `[...document.querySelectorAll('.import-costs .file-drop')].some((x) => x.textContent.includes(${JSON.stringify(name)}))`, 'the file is chosen');
    await b.click(t.check, '.import-costs button');
    await new Promise((x) => setTimeout(x, 300));
    await runPendingJobs(smokeLive);
    await waitFor(b, `document.querySelector('.import-costs .import-check') !== null`, 'the check is shown');
  };
  await upload(`sku,unit_cost,currency\n${unit},9.99,EUR\nNO-SUCH-SKU,7.00,EUR\n`, 'costs-with-error.csv');
  const check = await b.evaluate<{ chips: string[]; errors: string[][]; apply: boolean; hint: string }>(`(() => { const c = document.querySelector('.import-costs');
    return { chips: [...c.querySelectorAll('.stat-chip')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim()),
      errors: [...c.querySelectorAll('.import-errors tbody tr')].map((tr) => [...tr.children].map((td) => td.innerText.trim())),
      apply: [...c.querySelectorAll('button')].some((x) => x.textContent.trim() === ${JSON.stringify(t.apply)}),
      hint: c.querySelector('.form-hint')?.innerText.trim() ?? '' }; })()`);
  assert.deepEqual(check.chips, [`${t.stats.total} 2`, `${t.stats.changed} 1`, `${t.stats.unchanged} 0`, `${t.stats.rejected} 1`]);
  assert.deepEqual(check.errors, [['3', 'NO-SUCH-SKU', t.fields.sku, t.problems.NOT_FOUND]], 'the error names the row of the file and the reason');
  assert.equal(check.apply, false, 'a file with an error has no Apply button');
  assert.equal(check.hint, t.applyBlocked.errors(1));
  for (const width of [375, 1440]) {
    await b.setViewport(width, 900);
    await new Promise((x) => setTimeout(x, 200));
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll with a check on screen — ${
      await b.evaluate<string>(`[...document.querySelectorAll('.world-content *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 6).map((e) => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)).join(' | ')`)}`);
    assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out of its frame`);
  }
  await b.setViewport(1440, 900);
  // Шаг 189 (#27, пункт 3): примерка импорта — подписи над числами числовые и стоят над ними (ошибки по строкам и изменения)
  assert.deepEqual(await b.evaluate<string[]>(NUM_ALIGN), [], 'the import check with an error: number headers are over the numbers');

  // Исправленный файл: одна строка к изменению, «Apply» — и экран называет время
  await b.click(t.back, '.import-costs button');
  await upload(`sku,unit_cost,currency\n${unit},9.99,EUR\n`, 'costs.csv');
  assert.deepEqual(await b.evaluate<string[]>(NUM_ALIGN), [], 'the import check of changes: number headers are over the numbers');
  await b.click(t.apply, '.import-costs button');
  await new Promise((x) => setTimeout(x, 300));
  // Решение владельца: пока запись идёт одной транзакцией, экран занят видимо — спиннер, «in one go» и секунды, а не «0 of N» на пустой
  // полосе. Запись задерживается внутри транзакции, пока браузер не увидит занятость
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const gated = new Proxy(smokeLive.store, {
    get(target, prop, receiver) {
      if (prop === 'importCosts') return async (...args: unknown[]) => { await gate; return (target.importCosts as (...a: unknown[]) => unknown).apply(target, args); };
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const running = runNextBulkJob({ store: gated, tenantId: smokeLive.tenantId, owner: 'test-bulk-worker', handlers: handlersFor(smokeLive) });
  // Провал проверки не оставляет запись задержанной: иначе исполнитель держит аренду и прогон не завершается никогда
  try {
    await waitFor(b, `document.querySelector('.import-costs .job .job-busy') !== null`, 'the one-transaction apply shows a spinner with seconds');
    const busy = await b.evaluate<{ headline: string; bar: boolean; time: string }>(`(() => { const j = document.querySelector('.import-costs .job');
      return { headline: j.querySelector('.headline').innerText.trim(), bar: j.querySelector('progress') !== null, time: j.querySelector('.job-busy').innerText.trim() }; })()`);
    assert.equal(busy.headline, en.ui.jobs.applyingInOneGo(1), 'the card says the rows go in one go');
    assert.equal(busy.bar, false, 'no bar stuck at zero');
    assert.match(busy.time, /^Working for \d+ s$/);
    await waitFor(b, `document.querySelector('.import-costs .job-busy').innerText.trim() !== ${JSON.stringify(busy.time)}`, 'the seconds move while the apply runs', 5_000);
  } finally {
    release();
    await running;
  }
  await waitFor(b, `document.querySelector('.import-costs .import-applied') !== null`, 'the applied notice');
  const applied = await b.evaluate<string>(`document.querySelector('.import-costs .import-applied').innerText.trim()`);
  assert.match(applied, /^Done: 1 row applied in \d+(\.\d)? s\.$/, `the time is named: ${applied}`);
  await waitFor(b, `document.querySelectorAll('.import-costs .import-history tbody tr').length >= 3`, 'the journal lists the checks and the apply');
  const outcomes = await b.evaluate<string[]>(`[...document.querySelectorAll('.import-costs .import-history .badge')].map((x) => x.textContent.trim())`);
  assert.equal(outcomes[0], t.outcomes.APPLIED, `the newest run is the apply: ${outcomes.join(', ')}`);

  // Обе темы и телефон: страницы импортов без выступов; испанский и французский — без английских строк словаря
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    for (const width of [375, 1440]) {
      await b.setViewport(width, 900);
      for (const route of ['costs', 'strategies', 'inventory']) {
        await visit(route);
        assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} ${width} ${route}: no sideways scroll`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width} ${route}: nothing sticks out`);
      }
    }
  }
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  for (const m of [es, fr]) {
    await chooseLanguage(b, en.ui.app.languages[m.locale]);
    await b.waitText(m.ui.app.screens.feed);
    const english = englishOnly(m);
    for (const route of ['costs', 'strategies', 'inventory']) {
      await visit(route);
      assert.deepEqual(await b.evaluate<string[]>(UNTRANSLATED(english)), [], `${m.locale} ${route}: an English dictionary string on an import page`);
      // Шаг 100 (D): журнал импортов — пояс в шапке, строки коротко, и на испанском и французском
      assert.deepEqual(await b.evaluate<string[]>(LONG_WHEN), [], `${m.locale} ${route}: a row of the import history carries the year or the zone`);
    }
    await chooseLanguage(b, m.ui.app.languages.en);
    await b.waitText(en.ui.app.screens.feed);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 100 (A), step 111 [Р-237]: one workspace — straight into it after sign-in, «All workspaces» always there and opens the list with one card; two or more — the list as before', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Шаг 111 [Р-237]: ссылка «All workspaces» — всегда, своим адресом списка; корень `#/` — вход
  const listLinks = `[...document.querySelectorAll('.sidebar a')].filter((a) => a.getAttribute('href') === '#/workspaces' && a.textContent.trim() === ${JSON.stringify(en.ui.app.backToWorlds)}).length`;
  currentApi = soloApi;
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await waitFor(b, `location.hash.startsWith('#/w/')`, `${width}: straight into the only workspace`);
      await settled(b, `${width}: the only workspace`);
      assert.equal(await b.evaluate<boolean>(`document.querySelector('.worlds-page') === null`), true, `${width}: no workspace list after sign-in`);
      assert.equal(await b.evaluate<number>(listLinks), 1, `${width}: «All workspaces» is there with one workspace too`);
      // Ссылка ведёт на список — и там он показан с одной карточкой, а не возвращает внутрь
      await b.evaluate(`(document.querySelector('.sidebar a[href="#/workspaces"]').click(), true)`);
      await waitFor(b, `!!document.querySelector('.worlds-page')`, `${width}: the list behind «All workspaces»`);
      await settled(b, `${width}: the list of one`);
      assert.equal(await b.evaluate<string>('location.hash'), '#/workspaces', `${width}: the list stays on its address`);
      assert.equal(await b.evaluate<number>(`document.querySelectorAll('.worlds-page h3 a').length`), 1, `${width}: one card`);
      // «#/» вручную — снова внутрь: автозаход — только у входа
      await b.evaluate(`(location.hash = '#/', true)`);
      await waitFor(b, `location.hash.startsWith('#/w/')`, `${width}: the root leads into the only workspace`);
    }
  } finally {
    currentApi = euApi;
  }
  // Контроль: два пространства — список после входа и ссылка «All workspaces», как прежде
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  assert.equal(await b.evaluate<number>(`document.querySelectorAll('.worlds-page h3 a').length`), 2);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'a workspace of two');
  assert.equal(await b.evaluate<number>(listLinks), 1, 'with two workspaces the way back is there');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 121 (QA-A, видимая версия сборки): подвал каждой страницы — на входе и в рабочем пространстве — называет сборку, полный SHA в
 * подсказке; так человек пишет в отчёте об ошибке, на какой версии он её видел. Без сборки подвала нет; телефон не прокручивается вбок
 */
test('step 125 (П6): the log-in URI page — Amazon arrives with amazon_callback_uri, amazon_state, selling_partner_id and version; the page keeps them over sign-in, sends them with the state of «Connect» once and leaves for Amazon; without «Connect» it says so', async () => {
  const b = browser!;
  const before = b.errors().length;
  const callback = 'https://sellercentral-europe.amazon.com/apps/authorize/confirm/amzn1.sellerapps.app.smoke';
  const query = new URLSearchParams({ amazon_callback_uri: callback, amazon_state: 'smoke-amazon-state', selling_partner_id: 'A3SMOKESELLER', version: 'beta' });
  const loginUrl = `${pageUrl}connect/amazon/login?${query}`;
  const stored = `JSON.stringify(Object.keys(sessionStorage).filter((k) => k.startsWith('repracer.connect.')).sort())`;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  // «Connect Amazon» в этой вкладке: мир и state помнит вкладка — как Connections.tsx после ответа сервера
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.evaluate(`(sessionStorage.clear(), sessionStorage.setItem('repracer.connect.world', ${JSON.stringify(smokeWorldId)}),
    sessionStorage.setItem('repracer.connect.state', 'smoke-state-0123456789abcdef'), true)`);
  // Amazon ведёт браузер на log-in URI: адрес стирается сразу (параметры — в хранилище вкладки), страница — вход
  await b.open(loginUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  assert.deepEqual(await b.evaluate<string>(`location.pathname + location.search`), '/', 'the log-in address leaves the history at once');
  assert.equal(amazonLoginSeen.length, 0, 'nothing is sent before sign-in');
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await waitFor(b, `location.search === '?continued-from-amazon-login'`, 'after sign-in the page leaves for the address the server named');
  assert.deepEqual(amazonLoginSeen, [{ params: Object.fromEntries(query), state: 'smoke-state-0123456789abcdef' }],
    'the page sends what Amazon sent and the state of «Connect» — once');
  // Мир остаётся: после Amazon браузер вернётся на /connect/callback, и возврат найдёт мир по нему, как прежде
  assert.equal(await b.evaluate<string>(stored), '["repracer.connect.world"]', 'the log-in parameters and the state are not kept after use; the world is, for the callback');
  // Без «Connect» в этой вкладке продолжать нечем: страница говорит начать с Channels и серверу ничего не шлёт
  await b.open(loginUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.connections.errors.loginWithoutConnect);
  assert.equal(amazonLoginSeen.length, 1, 'no request without the state of «Connect»');
  // Контроль: обычный вход без log-in URI сюда не ведёт
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await settled(b, 'control: a plain sign-in');
  assert.equal(await b.evaluate<boolean>(plainText(`document.body.innerText.includes(${JSON.stringify(en.ui.connections.errors.loginWithoutConnect)})`)), false, 'control: no log-in message on a plain sign-in');
  assert.equal(amazonLoginSeen.length, 1);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 121: the footer names the build on sign-in and inside a workspace, the full SHA as its title; none without a build; 375 keeps the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  const stamp = `(() => { const f = document.querySelector('footer.build-stamp'); return f ? { text: f.innerText.trim(), title: f.getAttribute('title') } : null; })()`;
  currentApi = buildApi;
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      const atSignIn = await b.evaluate<{ text: string; title: string } | null>(stamp);
      assert.match(atSignIn?.text ?? '', /^Build 0123abc · /, `${width}: the sign-in page names the build: ${JSON.stringify(atSignIn)}`);
      assert.equal(atSignIn?.title, SMOKE_BUILD.sha, `${width}: the full SHA is the title`);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await waitFor(b, `location.hash.startsWith('#/w/')`, `${width}: into the workspace`);
      await settled(b, `${width}: the workspace`);
      assert.match((await b.evaluate<{ text: string } | null>(stamp))?.text ?? '', /^Build 0123abc · /, `${width}: the workspace names the build`);
      assert.equal(await b.evaluate<boolean>(`document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth`), true, `${width}: no sideways scroll`);
    }
  } finally {
    currentApi = euApi;
  }
  // Контроль: стенд без сборки подвала не показывает
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  assert.equal(await b.evaluate(stamp), null, 'control: no build — no footer');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 100 (B): the period calendar — presets as a segment row above the months, quiet weekdays, today outlined, round ends joined by an even fill, a hover preview, a quiet footer, Primer radius and shadow; a bottom sheet with one month on a phone', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed`)}, true)`);
  await settled(b, 'feed');
  const t = en.ui.period;
  const token = (name: string, prop = 'color') => `(() => { const p = document.createElement('span'); p.style.${prop} = 'var(${name})'; document.body.append(p); const v = getComputedStyle(p).${prop}; p.remove(); return v; })()`;
  const look = () => b.evaluate<Record<string, unknown>>(`(() => {
    const pop = document.querySelector('.drp-pop'); const r = (e) => e.getBoundingClientRect();
    const presets = [...document.querySelectorAll('.drp-presets button')].map(r);
    const month = r(document.querySelector('.drp-month'));
    const th = getComputedStyle(document.querySelector('.drp-month th'));
    const today = getComputedStyle(document.querySelector('.drp-day.today') ?? document.body);
    const edge = document.querySelector('.drp-day.edge') ?? document.body; const edgeStyle = getComputedStyle(edge);
    const inside = [...document.querySelectorAll('.drp-month td.in-range')];
    const gaps = inside.slice(1).map((td, k) => { const a = r(inside[k]); const z = r(td); return Math.abs(a.top - z.top) < 1 ? Math.round(z.left - a.right) : 0; });
    const foot = document.querySelector('.drp-foot'); const status = document.querySelector('.drp-status'); const actions = foot.querySelector('.form-actions');
    const limit = document.querySelector('.drp-limit');
    const cancel = [...foot.querySelectorAll('button')].find((x) => !x.classList.contains('primary'));
    const apply = foot.querySelector('button.primary');
    return {
      presetsRow: presets.every((p) => Math.abs(p.top - presets[0].top) < 1), presetsAbove: presets.every((p) => p.bottom <= month.top),
      thWeight: th.fontWeight, thColor: th.color, thSize: th.fontSize,
      todayDecoration: today.textDecorationLine, todayRing: today.boxShadow !== 'none' || today.borderStyle !== 'none' && today.borderWidth !== '0px',
      edgeRound: parseFloat(edgeStyle.borderTopLeftRadius) * 2 >= edge.getBoundingClientRect().width - 1,
      inRange: inside.length, gaps: [...new Set(gaps)], fill: inside.length ? getComputedStyle(inside[Math.floor(inside.length / 2)]).backgroundColor : null,
      statusLeft: !!status && !!actions && r(status).right <= r(actions).left, limit: limit?.textContent.trim() ?? null, limitColor: limit ? getComputedStyle(limit).color : null,
      cancelGhost: !!cancel && cancel.classList.contains('ghost') && getComputedStyle(cancel).backgroundColor === 'rgba(0, 0, 0, 0)', applyPrimary: !!apply,
      navIcons: [...document.querySelectorAll('.drp-nav button')].every((x) => x.querySelector('svg') && x.getAttribute('aria-label')),
      radius: getComputedStyle(pop).borderRadius, shadow: getComputedStyle(pop).boxShadow,
    };
  })()`);
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    await b.evaluate(`(document.querySelector('.drp-trigger').click(), true)`);
    await waitFor(b, `document.querySelector('.drp-pop') !== null`, 'the calendar opens');
    const v = await look();
    const want = {
      text2: await b.evaluate<string>(token('--text-2')), text3: await b.evaluate<string>(token('--text-3')), soft: await b.evaluate<string>(token('--accent-soft', 'backgroundColor')),
      radius: await b.evaluate<string>(token('--radius-lg', 'borderRadius')), shadow: await b.evaluate<string>(token('--shadow-lg', 'boxShadow')),
    };
    assert.deepEqual([v.presetsRow, v.presetsAbove], [true, true], `${scheme}: presets — one row of segments above the months`);
    assert.deepEqual([v.thWeight, v.thColor], ['400', want.text2], `${scheme}: weekday heads — small and muted, not bold`);
    assert.deepEqual([v.todayDecoration, v.todayRing], ['none', true], `${scheme}: today — a thin outline, not an underline`);
    assert.equal(v.edgeRound, true, `${scheme}: the ends of the range are round`);
    assert.ok((v.inRange as number) >= 5, `${scheme}: the days of the range carry the fill — ${String(v.inRange)}`);
    assert.deepEqual([v.gaps, v.fill], [[0], want.soft], `${scheme}: the fill joins the days without gaps or steps`);
    // у журнала цен окно — 90 суток (шаг 96); дни за окном — ниже, на календаре Protections
    assert.deepEqual([v.statusLeft, v.limit, v.limitColor], [true, t.limit(90), want.text2], `${scheme}: the footer — the choice on the left, the limit short and grey`);
    assert.ok(!/[()]/.test(String(v.limit)), 'the limit has no brackets');
    assert.deepEqual([v.cancelGhost, v.applyPrimary, v.navIcons], [true, true, true], `${scheme}: Cancel is a ghost, Apply the primary, the month arrows icon buttons`);
    assert.deepEqual([v.radius, v.shadow], [want.radius, want.shadow], `${scheme}: radius and shadow of the Primer scales`);
    // Превью: после первого нажатия подсветка тянется за курсором до второй даты
    const days = await b.evaluate<string[]>(`[...document.querySelectorAll('.drp-day:not(.disabled)')].map((x) => x.dataset.day)`);
    const [first, hover] = [days[days.length - 6]!, days[days.length - 2]!];
    await b.evaluate(`(document.querySelector('.drp-day[data-day="${first}"]').click(), true)`);
    // Настоящий курсор (а не событие страницы): строка под ним в состоянии :hover — её заливка не гаснет (снимок шага нашёл ровно это)
    const at = await b.evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('.drp-day[data-day="${hover}"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await b.mouseMove(at.x, at.y);
    await waitFor(b, `document.querySelectorAll('.drp-month td.in-range').length >= 3`, `${scheme}: the preview follows the pointer`);
    assert.deepEqual(await b.evaluate<string[]>(`[...document.querySelectorAll('.drp-month td.preview button')].map((x) => x.dataset.day)`).then((x) => [x[0], x[x.length - 1]]), [first, hover],
      `${scheme}: the preview runs from the first click to the pointer`);
    const unfilled = await b.evaluate<string[]>(`[...document.querySelectorAll('.drp-month td.preview:not(.range-start):not(.range-end)')].filter((td) => getComputedStyle(td).backgroundColor !== ${JSON.stringify(want.soft)}).map((td) => td.querySelector('button').dataset.day)`);
    assert.deepEqual(unfilled, [], `${scheme}: every day of the preview is filled, the row under the pointer too`);
    await b.mouseMove(0, 0);
    await b.evaluate(`(document.querySelector('.drp-foot button:not(.primary)').click(), true)`);
  }
  // Телефон: один месяц, нижняя панель во всю ширину, дни — цель касания
  await b.setColorScheme('light');
  await b.setViewport(375, 812);
  await b.evaluate(`(document.querySelector('.drp-trigger').click(), true)`);
  await waitFor(b, `document.querySelector('.drp-pop') !== null`, 'the calendar opens on a phone');
  const sheet = await b.evaluate<Record<string, number | string | null>>(`(() => { const r = document.querySelector('.drp-pop').getBoundingClientRect(); const v = document.documentElement;
    const d = document.querySelector('.drp-day').getBoundingClientRect();
    return { months: document.querySelectorAll('.drp-month').length, left: Math.round(r.left), width: Math.round(r.width) - v.clientWidth, bottom: Math.round(r.bottom) - v.clientHeight,
      top: Math.round(r.top) > 0 ? 'below the top' : 'at the top', day: Math.round(Math.min(d.width, d.height)), modal: document.querySelector('.drp-pop').getAttribute('aria-modal') }; })()`);
  assert.deepEqual(sheet, { months: 1, left: 0, width: 0, bottom: 0, top: 'below the top', day: 44, modal: 'true' }, 'a phone: one month in a full-width bottom sheet');
  assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), 'no sideways scroll');
  await b.evaluate(`(document.querySelector('.drp-foot button:not(.primary)').click(), true)`);
  await b.setViewport(1440, 900);
  // Дни за окном хранения светлее — на календаре с окном 30 суток (Protections). У журнала цен (90 суток) в стартовом виде (прошлый и
  // текущий месяц) неактивны только будущие дни, а в последний день месяца их нет: утверждение краснело ночью 2026-10-31 (скрытый вход
  // «дата»). У окна 30 суток неактивный день в стартовом виде есть при любой дате — перебор 2026–2033 той же арифметикой: 0 дат против 96
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/protections`)}, true)`);
  await settled(b, 'protections');
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    await b.evaluate(`(document.querySelector('.drp-trigger').click(), true)`);
    await waitFor(b, `document.querySelector('.drp-pop') !== null`, 'the protections calendar opens');
    const quiet = await b.evaluate<{ limit: string | null; color: string | null }>(`(() => { const d = document.querySelector('.drp-day.disabled'); const l = document.querySelector('.drp-limit');
      return { limit: l?.textContent.trim() ?? null, color: d ? getComputedStyle(d).color : null }; })()`);
    assert.deepEqual(quiet, { limit: t.limit(30), color: await b.evaluate<string>(token('--text-3')) }, `${scheme}: days beyond the kept window are lighter`);
    await b.evaluate(`(document.querySelector('.drp-foot button:not(.primary)').click(), true)`);
  }
  await b.setColorScheme(null);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 100 (C): the language is one menu — globe and «EN ▾», native names with a check at the current one, the keyboard of a menu; on sign-in, in the header and on a phone', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = usApi;
  try {
    await b.setViewport(1440, 900);
    await b.setColorScheme('light');
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    const button = () => b.evaluate<Record<string, unknown>>(`(() => { const x = document.querySelector('.topbar .lang-button'); return x ? { text: x.innerText.trim(), popup: x.getAttribute('aria-haspopup'),
      expanded: x.getAttribute('aria-expanded'), label: x.getAttribute('aria-label'), globe: !!x.querySelector('svg'), focused: document.activeElement === x,
      plain: document.querySelectorAll('.topbar .lang > button:not(.lang-button)').length } : null; })()`);
    const focused = () => b.evaluate<{ text: string; role: string | null; checked: string | null; check: boolean } | null>(`(() => { const a = document.activeElement;
      return a?.getAttribute('role') === 'menuitemradio' ? { text: a.textContent.trim(), role: a.getAttribute('role'), checked: a.getAttribute('aria-checked'), check: !!a.querySelector('svg') } : null; })()`);
    const key = (k: string) => b.evaluate(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true })), true)`);
    // Вход: одна кнопка-меню вместо трёх ссылок
    assert.deepEqual(await button(), { text: 'EN', popup: 'menu', expanded: 'false', label: `${en.ui.app.languageMenu}: English`, globe: true, focused: false, plain: 0 }, 'sign-in: a menu button «globe · EN ▾»');
    // Клавиатура: стрелка вниз открывает меню на текущем языке; стрелки по кругу; Home и End; Esc — закрыть и вернуть фокус
    await b.evaluate(`(document.querySelector('.topbar .lang-button').focus(), true)`);
    await key('ArrowDown');
    await waitFor(b, `document.activeElement?.getAttribute('role') === 'menuitemradio'`, 'ArrowDown opens the menu on the current language');
    assert.deepEqual(await focused(), { text: 'English', role: 'menuitemradio', checked: 'true', check: true }, 'the current language — checked, with a check mark');
    assert.equal((await button())!.expanded, 'true');
    assert.deepEqual(await b.evaluate<string[]>(`[...document.querySelectorAll('.topbar .lang-menu [role=menuitemradio]')].map((x) => x.getAttribute('aria-checked') + ' ' + x.textContent.trim() + ' ' + x.lang)`),
      ['true English en', 'false Español es', 'false Français fr'], 'native names, the language of each item, one checked');
    await key('ArrowDown');
    assert.equal((await focused())!.text, 'Español');
    await key('End');
    assert.equal((await focused())!.text, 'Français');
    await key('ArrowDown');
    assert.equal((await focused())!.text, 'English', 'arrows go round');
    await key('ArrowUp');
    assert.equal((await focused())!.text, 'Français');
    await key('Home');
    assert.equal((await focused())!.text, 'English');
    await key('Escape');
    assert.deepEqual([await b.evaluate<boolean>(`document.querySelector('.lang-menu') === null`), (await button())!.focused, (await button())!.expanded], [true, true, 'false'],
      'Escape closes the menu and gives the focus back to the button');
    // Нажатие мимо закрывает
    await b.evaluate(`(document.querySelector('.topbar .lang-button').click(), true)`);
    await waitFor(b, `document.querySelector('.topbar .lang-menu') !== null`, 'the menu opens on a click');
    await b.evaluate(`(document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), true)`);
    await waitFor(b, `document.querySelector('.topbar .lang-menu') === null`, 'a click elsewhere closes the menu');
    // Выбор языка — страница на нём, кнопка называет его кодом
    await chooseLanguage(b, 'Español');
    await b.waitText(es.ui.app.login.roleCan.OWNER);
    assert.deepEqual([await b.evaluate<string>('document.documentElement.lang'), (await button())!.text, (await button())!.label], ['es', 'ES', `${es.ui.app.languageMenu}: Español`]);
    await chooseLanguage(b, 'English');
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    // Телефон: та же кнопка на входе, меню целиком в экране; в пространстве — в выдвижной панели
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      await b.setViewport(375, 812);
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      assert.deepEqual([(await button())!.text, (await button())!.plain], ['EN', 0], `${scheme} 375: the menu button, not «EN · ES · FR»`);
      await b.evaluate(`(document.querySelector('.topbar .lang-button').click(), true)`);
      await waitFor(b, `document.querySelector('.topbar .lang-menu') !== null`, 'the menu opens on a phone');
      const box = await b.evaluate<{ left: number; right: number; bg: string; surface: string }>(`(() => { const r = document.querySelector('.topbar .lang-menu').getBoundingClientRect();
        const p = document.createElement('span'); p.style.background = 'var(--surface)'; document.body.append(p); const surface = getComputedStyle(p).backgroundColor; p.remove();
        return { left: Math.round(r.left), right: Math.round(window.innerWidth - r.right), bg: getComputedStyle(document.querySelector('.topbar .lang-menu')).backgroundColor, surface }; })()`);
      assert.ok(box.left >= 0 && box.right >= 0, `${scheme} 375: the menu stays on the screen — ${JSON.stringify(box)}`);
      assert.equal(box.bg, box.surface, `${scheme}: the menu is a surface of its theme`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} 375: no sideways scroll`);
      await key('Escape');
    }
    await b.setColorScheme('light');
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'into the workspace');
    await settled(b, 'workspace on a phone');
    await b.evaluate(`(document.querySelector('.menu-button').click(), true)`);
    await waitFor(b, `document.querySelector('.sidebar-extras .lang-button') !== null`, 'the drawer holds the language menu');
    await chooseLanguage(b, 'Français', '.sidebar-extras');
    await waitFor(b, `document.documentElement.lang === 'fr'`, 'the language changes from the drawer');
    await b.evaluate(`(document.querySelector('.menu-button').click(), true)`);
    // Гонка теста (шаг 102): после смены языка страница перерисовывается — панель ждётся так же, как при первом открытии
    await waitFor(b, `document.querySelector('.sidebar-extras .lang-button') !== null`, 'the drawer opens again');
    await chooseLanguage(b, 'English', '.sidebar-extras');
    await waitFor(b, `document.documentElement.lang === 'en'`, 'back to English');
  } finally {
    currentApi = euApi;
    await b.setViewport(1440, 900);
    await b.setColorScheme(null);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 100 (E): a decision caused by a competitor move names it in the Reason column — a short chip on its own line, the full phrase as its title', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  decisionChip = { chip: 'North Ridge Supply ↓ €17.57', full: en.ui.trace.competitors.trigger('North Ridge Supply', '€18.00', '€17.57') };
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed/decisions`)}, true)`);
      await settled(b, `${width}: feed, decisions`);
      const row = await b.evaluate<{ chip: string; title: string | null; cell: string | null; ownLine: boolean; others: number } | null>(`(() => {
        const chip = document.querySelector('.world-content tbody tr .trigger-chip'); if (!chip) return null;
        const reason = chip.closest('td'); const text = [...reason.childNodes].find((n) => n.nodeType === 3);
        return { chip: chip.textContent.trim(), title: chip.getAttribute('title'), cell: reason.getAttribute('data-label'),
          ownLine: chip.parentElement !== reason && chip.parentElement.tagName === 'DIV', others: document.querySelectorAll('.world-content tbody tr .trigger-chip').length - 1 }; })()`);
      assert.deepEqual(row, { chip: decisionChip.chip, title: decisionChip.full, cell: en.ui.trace.columns.reason, ownLine: true, others: 0 }, `${width}: the chip of the competitor move in the Reason column`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
    }
  } finally {
    decisionChip = null;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 101 (C): the draft offers Anchor and Compete with where they mean something; the receipt dims the excluded offers and heads the table with the filter', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const t = en.ui.strategies;
  const c = en.ui.trace.competitors;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/strategies`)}, true)`);
  await settled(b, 'strategies');
  // Поля черновика: подписи над контролами, варианты — словами; у «Match the Buy Box» ориентира нет, у фиксированной цены нет обоих
  const fields = () => b.evaluate<Array<{ label: string; options: string[]; caption: string }>>(`[...document.querySelectorAll('.draft-form .field')].map((f) => ({
    label: f.querySelector('label, .field-label')?.textContent.trim() ?? '', options: [...f.querySelectorAll('option')].map((o) => o.textContent.trim()),
    // Шаг 154: подпись целиком — со скрытой частью и без кнопки «Learn more»
    caption: (() => { const c = f.querySelector('.field-caption, .caption'); if (!c) return ''; const x = c.cloneNode(true); x.querySelectorAll('button').forEach((n) => n.remove()); return x.textContent.trim(); })() })).filter((f) => [${JSON.stringify(t.fields.anchor)}, ${JSON.stringify(t.fields.competeWith)}].includes(f.label))`);
  const chooseType = (type: string) => b.evaluate(`(() => { const sel = [...document.querySelectorAll('.draft-form select')].find((x) => [...x.options].some((o) => o.value === 'FIXED'));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(type)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const expected = {
    anchor: { label: t.fields.anchor, options: [t.anchors.BUYBOX, t.anchors.LOWEST, t.anchors.LOWER_OF_TWO], caption: t.captions.anchor },
    competeWith: { label: t.fields.competeWith, options: [t.competeWithOptions.ALL, t.competeWithOptions.CHANNEL, t.competeWithOptions.MERCHANT], caption: t.captions.competeWith },
  };
  assert.deepEqual(await fields(), [expected.competeWith], 'Match the Buy Box: only Compete with');
  // Шаг 176 [Р-256]: про Walmart подсказка говорит только пространству с аккаунтом Walmart (модель — strategies-table.test.ts); здесь его нет
  assert.ok(!/Walmart/.test(expected.competeWith.caption), `a workspace without Walmart is not told about Walmart: ${expected.competeWith.caption}`);
  assert.match(t.captions.competeWithWalmart, /Walmart does not say who fulfills an offer/, 'the honest Walmart sentence is kept for the workspaces that have Walmart');
  for (const type of ['BEAT_LOWEST', 'WIN_BUYBOX']) {
    await chooseType(type);
    await new Promise((x) => setTimeout(x, 200));
    assert.deepEqual(await fields(), [expected.anchor, expected.competeWith], `${type}: Anchor and Compete with`);
  }
  await chooseType('FIXED');
  await new Promise((x) => setTimeout(x, 200));
  assert.deepEqual(await fields(), [], 'a fixed price has neither');

  // Квитанция: исключённые строки остаются — приглушённые, с пометкой; шапка — с кем соревновались и сколько предложений рассмотрено
  receiptCompetitors = {
    trigger: null, note: c.kept, columns: { fulfilment: true, rating: false, buyBox: true, landedKnown: true, uniform: [] },
    filter: { head: c.filterHead(t.competeWithInline.CHANNEL, 1, 3), unknown: c.filterUnknown(1) },
    rows: [
      { seller: 'Prime Shelf', self: false, landed: '€18.41', fulfilment: 'Kaufland', buyBox: true, rating: null, move: null, was: null, landedKnown: true, excluded: null },
      { seller: 'Budget Bin', self: false, landed: '€16.99', fulfilment: en.ui.competition.fulfilment.merchant, buyBox: false, rating: null, move: null, was: null, landedKnown: true, excluded: c.excluded.FILTER },
      { seller: 'Quiet Lane', self: false, landed: '€17.50', fulfilment: null, buyBox: false, rating: null, move: null, was: null, landedKnown: true, excluded: c.excluded.UNKNOWN },
      { seller: c.you, self: true, landed: '€19.50', fulfilment: en.ui.competition.fulfilment.merchant, buyBox: false, rating: null, move: null, was: null, landedKnown: true, excluded: null },
    ],
  };
  try {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed/decisions`)}, true)`);
    await settled(b, 'feed, decisions');
    const receipt = await b.evaluate<string | null>(`document.querySelector('.world-content table a.row-link')?.getAttribute('href') ?? null`);
    assert.ok(receipt, 'the decision list links a receipt');
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await b.evaluate(`(location.hash = ${JSON.stringify(receipt)}, true)`);
        await settled(b, `${scheme} ${width}: receipt`);
        const seen = await b.evaluate<{ head: string; excluded: Array<[string, string]>; dim: boolean; plain: boolean } | null>(`(() => {
          const box = document.querySelector('details.competitors-at'); if (!box) return null;
          const muted = getComputedStyle(document.documentElement).getPropertyValue('--text-3').trim();
          const probe = document.createElement('span'); probe.style.color = muted; document.body.append(probe); const mutedRgb = getComputedStyle(probe).color; probe.remove();
          const rows = [...box.querySelectorAll('tbody tr')];
          const ex = rows.filter((r) => r.classList.contains('excluded-row'));
          return { head: box.querySelector('p.competitors-filter')?.textContent.trim() ?? '',
            excluded: ex.map((r) => [r.querySelector('td.seller').childNodes[0].textContent.trim(), r.querySelector('.excluded-note')?.textContent.trim() ?? '']),
            dim: ex.every((r) => getComputedStyle(r.querySelector('td.landed')).color === mutedRgb),
            plain: rows.filter((r) => !r.classList.contains('excluded-row')).every((r) => getComputedStyle(r.querySelector('td.landed')).color !== mutedRgb) }; })()`);
        assert.deepEqual(seen, { head: `${c.filterHead(t.competeWithInline.CHANNEL, 1, 3)} · ${c.filterUnknown(1)}`,
          excluded: [['Budget Bin', c.excluded.FILTER], ['Quiet Lane', c.excluded.UNKNOWN]], dim: true, plain: true }, `${scheme} ${width}: the excluded offers are dimmed and named, the head counts the snapshot`);
        assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} ${width}: no sideways scroll`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: nothing sticks out`);
      }
    }
  } finally {
    receiptCompetitors = null;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 100 (C): язык выбирается в меню — кнопка «глобус · EN ▾» в шапке (или в выдвижной панели), пункт с родным именем языка
 */
async function chooseLanguage(b: Browser, name: string, scope = '.topbar'): Promise<void> {
  await b.evaluate(`(document.querySelector(${JSON.stringify(`${scope} .lang-button`)}).click(), true)`);
  await waitFor(b, `document.querySelector(${JSON.stringify(`${scope} .lang-menu`)}) !== null`, `the language menu of ${scope} opens`);
  await b.click(name, `${scope} .lang-menu [role=menuitemradio]`);
  /**
   * Шаг 184.1: выбор языка — запрос к серверу, и его ответ перерисовывает экран. Тест, сменивший адрес раньше ответа, терял переход: Offers
   * записывал поверх свой адрес (`replaceState`, шаг 181) — шаг 107 падал в 2 прогонах из 6. Ждём, пока сервер запомнил язык (кука) и экран
   * отрисовал ответ
   */
  const locale = Object.entries(en.ui.app.languages).find(([, n]) => n === name)?.[0];
  assert.ok(locale, `a language named ${name}`);
  await waitFor(b, `document.documentElement.lang === '${locale}' && document.cookie.split('; ').includes('repracer_locale=${locale}')`, `${name} is saved`);
  await b.evaluate(`new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true))), 0))`);
  await settled(b, `the screen in ${name}`);
}

/** Языки, которые предлагает меню шапки, — их родные имена; меню закрывается Esc */
async function languagesOffered(b: Browser): Promise<string[]> {
  await b.evaluate(`(document.querySelector('.topbar .lang-button').click(), true)`);
  await waitFor(b, `document.querySelector('.topbar .lang-menu') !== null`, 'the language menu opens');
  const names = await b.evaluate<string[]>(`[...document.querySelectorAll('.topbar .lang-menu [role=menuitemradio]')].map((x) => x.textContent.trim())`);
  await b.evaluate(`(document.querySelector('.topbar .lang-menu [role=menuitemradio]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
  return names;
}

/**
 * Шаг R3a (трек R): у строки выбора Offers два вида в одной клетке слота, скрытый — `visibility: hidden`. Текст ВИДИМОГО вида: подсказка
 * «ничего не выбрано» (`OFFERS_IDLE`) или счётчик выбора; кнопка строки выбора — только видимая. Шаг R5.2 (п. 8): на телефоне при выборе видны
 * оба — строка «ничего не выбрано» на месте и панель выбора внизу окна; текст выбора — у панели
 */
const OFFERS_SELECTION_TEXT = `(() => { const shown = [...document.querySelectorAll('.offers-selection')].filter((x) => x.checkVisibility({ visibilityProperty: true }));
  const box = shown.find((x) => x.classList.contains('selection-active')) ?? shown[0];
  return box?.classList.contains('selection-idle') ? 'idle: ' + (box.querySelector('.selection-hint')?.textContent.trim() ?? '') : (box?.querySelector('.selection-count')?.textContent.trim() ?? ''); })()`;
const OFFERS_IDLE = `idle: ${en.ui.selection.hint}`;
const visibleButton = (scope: string, label: string) => `(() => { const x = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
  .find((x) => x.textContent.trim() === ${JSON.stringify(label)} && x.checkVisibility({ visibilityProperty: true })); if (!x || x.disabled) return false; x.click(); return true; })()`;

async function waitFor(b: Browser, expression: string, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await b.evaluate<boolean>(expression))) {
    if (Date.now() > deadline) assert.fail(`${what}: not reached in ${timeoutMs / 1000} s`);
    await new Promise((x) => setTimeout(x, 200));
  }
}

/**
 * Шаг 102 (C) [Р-227]: страница пола — раздел режима распродажи: поле пола в стандарте полей, убыток на штуку считается при вводе, без
 * подтверждения и записки кнопка недоступна и говорит почему; включение — пилюля «Clearance» цветом attention Primer у заголовка страницы
 * пола и у предложения в Offers, обе темы, 1440 и 375 без прокрутки вбок; выключение — одним нажатием
 */
test('step 102 (C): the floor page enables clearance with the loss per piece; the Clearance pill is attention-coloured on the floor page and Offers; one click turns it off', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const t = en.ui.bounds.clearance;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
  await settled(b, 'offers');
  const boundsHref = await b.evaluate<string>(`document.querySelector('.world-content a[href*="/bounds/"]').getAttribute('href')`);
  await b.evaluate(`(location.hash = ${JSON.stringify(boundsHref)}, true)`);
  await settled(b, 'floor page');
  await b.waitText(t.title);
  const type = (selector: string, value: string) => b.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await type('section.clearance input[inputmode="decimal"]', '1.00');
  await new Promise((x) => setTimeout(x, 200));
  const form = await b.evaluate<{ loss: string; disabled: boolean; why: string }>(`(() => { const s = document.querySelector('section.clearance');
    const outputs = [...s.querySelectorAll('output.field-value')].map((o) => o.textContent.trim());
    const button = [...s.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.enable)});
    return { loss: outputs[1] ?? '', disabled: button.disabled, why: button.title }; })()`);
  assert.match(form.loss, /^−€\d+\.\d{2}$/, `the loss per piece is computed while typing — ${form.loss}`);
  assert.deepEqual([form.disabled, form.why], [true, t.causes.ACK_REQUIRED], 'without the acknowledgement the button says why');
  await b.evaluate(`(document.querySelector('section.clearance input[type=checkbox]').click(), true)`);
  await type('section.clearance input[placeholder]', 'Clearing summer stock');
  await new Promise((x) => setTimeout(x, 200));
  /**
   * Шаг 194 (красная ночь #45, 2026-12-06): ответ на включение несёт «Clearance is on.», а страница пола перечитывается позже — с прежними данными
   * на экране (`keepPrevious`, без скелета), и `settled` её не ждёт. Ожидание текста ловило ответ, пилюля заголовка проверялась до перечитывания.
   * Перечитывание задержано — гонка ночи воспроизводится на каждом прогоне; ждём состояние раздела, которое рисует только перечитанная страница
   */
  const base102 = currentApi;
  currentApi = (req) => (req.method === 'GET' && /\/bounds\/[^/?]+(\?|$)/.test(req.url) ? new Promise((r) => setTimeout(r, 1_500)).then(() => base102(req)) : base102(req));
  try {
    await b.click(t.enable, 'section.clearance button');
    await b.waitText(t.enabled);
    await waitFor(b, `document.querySelector('section.clearance .clearance-state') !== null`, 'the re-read floor page shows clearance as on');
    assert.match(await b.evaluate<string>(`document.querySelector('section.clearance .clearance-state strong').textContent`), new RegExp(`^${t.on}: `),
      'the state line comes from the re-read page');
  } finally {
    currentApi = base102;
  }
  const pillColour = `(() => { const pill = document.querySelector('h2 .badge.tone-warn'); if (!pill) return null;
    const probe = document.createElement('span'); probe.style.color = 'var(--warning)'; document.body.append(probe); const attention = getComputedStyle(probe).color; probe.remove();
    return { text: pill.textContent.trim(), attention: getComputedStyle(pill).color === attention }; })()`;
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await settled(b, `${scheme} ${width}: floor page`);
      assert.deepEqual(await b.evaluate(pillColour), { text: en.ui.products.clearancePill, attention: true }, `${scheme} ${width}: the pill uses the attention token`);
      const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
      assert.ok(fit.scrollWidth <= fit.width, `${scheme} ${width}: the floor page does not scroll sideways — ${fit.out.join('; ')}`);
    }
  }
  await b.setColorScheme('light');
  await b.setViewport(1440, 900);
  // Offers: пилюля распродажи — шаг 162 (#27): в колонке Health, а не у названия
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
  await settled(b, 'offers with clearance');
  assert.equal(await b.evaluate<number>(`[...document.querySelectorAll('.world-content td.health .badge.tone-warn')].filter((x) => x.textContent.trim() === ${JSON.stringify(en.ui.products.clearancePill)}).length`), 1, 'the offer in clearance carries the pill on Offers');
  // Выключение — одним нажатием
  await b.evaluate(`(location.hash = ${JSON.stringify(boundsHref)}, true)`);
  await settled(b, 'floor page again');
  await b.click(t.disable, 'section.clearance button');
  await waitFor(b, `document.querySelector('h2 .badge.tone-warn') === null`, 'one click turns clearance off');
  /**
   * Уточнение владельца к шагу 102: «пол выше потолка» (безубыточность выросла выше max_price) теперь законное состояние — и видимое:
   * пометка у предложения в Offers и плашка на странице пола с тем, что сделать. Себестоимость поднимается тем же путём, что сценарии
   * стенда (`setCost` хранилища в памяти), и возвращается — следующие проверки видят мир прежним
   */
  const state = await smokeLive.view(STAND_USERS[0] as never) as { state: { scopes: Array<{ writeScopeId: string; cost: unknown; bounds: { max: { status: string; amountMinor?: number } } }> } };
  const writeScopeId = decodeURIComponent(boundsHref.split('/').pop()!);
  const scope = state.state.scopes.find((x) => x.writeScopeId === writeScopeId)!;
  const store = smokeLive.store as unknown as { setCost(id: string, cost: unknown): void };
  assert.equal(typeof store.setCost, 'function', 'the smoke world keeps its store in memory');
  assert.equal(scope.bounds.max.status, 'RESOLVED');
  const before102 = scope.cost;
  store.setCost(writeScopeId, { ...(scope.cost as object), unitCostMinor: scope.bounds.max.amountMinor! * 2 });
  try {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await settled(b, 'offers with a floor above the ceiling');
    // Шаг 162 (#27): пометка «пол выше потолка» — первой в колонке Health (важнейшая)
    // Шаг 199 (#19): главная пометка — пилюлей прямо в ячейке Health
    // Шаг R3b (вариант а): пилюля — подпись раскрытия Health
    const frozen = await b.evaluate<string[]>(`[...document.querySelectorAll('.world-content td.health > .badge.tone-stop, .world-content td.health details.health-details > summary .badge.tone-stop')].map((x) => x.textContent.trim())`);
    assert.ok(frozen.includes(en.ui.products.floorAboveCeiling), `the frozen offer is marked on Offers — ${JSON.stringify(frozen)}`);
    await b.evaluate(`(location.hash = ${JSON.stringify(boundsHref)}, true)`);
    await settled(b, 'floor page with a floor above the ceiling');
    const notice = await b.evaluate<string | null>(`document.querySelector('.notice.frozen')?.textContent.trim() ?? null`);
    assert.match(notice ?? '', /^Floor above ceiling — prices frozen\. .*Raise the maximum price or enable clearance\.$/, 'the floor page says why prices stand and what to do');
  } finally {
    store.setCost(writeScopeId, before102);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 103 [Р-228]: карточка аккаунта на Channels называет стратегию по умолчанию для новых предложений одной строкой и задаёт её — выбором
 * стандарта формы (Field), кнопка без изменения говорит почему; после сохранения строка называет стратегию и кто задал. Обе темы, 1440 и 375 —
 * без прокрутки вбок, выбор не выходит за карточку
 */
test('step 103 (D) [Р-228]: the channel account card says the default strategy for new offers in one line and sets it; both themes, 375 to 1440', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const t = en.ui.connections.defaultStrategy;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/channels`)}, true)`);
  await settled(b, 'channels');
  // Шаг 156 (#25): аккаунт с завершённой настройкой — строкой, свёрнут; продавец раскрывает его нажатием на строку
  await b.evaluate(`([...document.querySelectorAll('details.account-row:not([open]) > summary')].forEach((x) => x.click()), true)`);
  await b.waitText(t.title);
  const line = () => b.evaluate<string>(`document.querySelector('.account-default .default-line')?.textContent.trim() ?? ''`);
  assert.equal(await line(), t.line(t.none), 'no default yet — «None», the behaviour before the step');
  const choice = await b.evaluate<{ value: string; label: string; options: number; disabled: boolean; why: string }>(`(() => { const s = document.querySelector('.account-default select');
    const o = [...s.options].find((x) => x.value !== '' && !x.disabled); const button = document.querySelector('.account-default button.primary');
    return { value: o.value, label: o.textContent.trim(), options: s.options.length, disabled: button.disabled, why: button.title }; })()`);
  assert.ok(choice.options >= 2, 'None and at least one strategy to choose');
  assert.deepEqual([choice.disabled, choice.why], [true, en.ui.forms.why.chooseOther], 'nothing changed — the button says why');
  await b.evaluate(`(() => { const s = document.querySelector('.account-default select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(choice.value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.click(t.save, '.account-default button');
  await waitFor(b, `(document.querySelector('.account-default .default-line')?.textContent ?? '').startsWith(${JSON.stringify(`${t.line(choice.label)} · set by `)})`,
    'the line names the strategy and who set it');
  const fits = `(() => { const card = document.querySelector('.card.account-row').getBoundingClientRect(), s = document.querySelector('.account-default select').getBoundingClientRect();
    return s.left >= card.left - 0.5 && s.right <= card.right + 0.5; })()`;
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await settled(b, `${scheme} ${width}: channels`);
      const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
      assert.ok(fit.scrollWidth <= fit.width, `${scheme} ${width}: Channels does not scroll sideways — ${fit.out.join('; ')}`);
      assert.equal(await b.evaluate<boolean>(fits), true, `${scheme} ${width}: the select stays inside the account card`);
    }
  }
  await b.setColorScheme('light');
  await b.setViewport(1440, 900);
  // Вернуть «None»: следующие проверки видят мир прежним
  await b.evaluate(`(() => { const s = document.querySelector('.account-default select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ''); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.click(t.save, '.account-default button');
  await waitFor(b, `(document.querySelector('.account-default .default-line')?.textContent ?? '').startsWith(${JSON.stringify(`${t.line(t.none)} · set by `)})`, 'back to «None»');
  await b.evaluate(`(localStorage.removeItem('repracer.channels.open'), true)`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 104 [Р-229] (смоук): «Export» — CSV и XLSX — на каждом экране с данными, где его поставили (обе части Price changes, обе вкладки
 * Protections, Offers, Inventory, журнал импортов на Costs & floors, журнал аудита на Stop pricing): подпись поля и подпись «заголовки
 * всегда на английском» — на четырёх языках; в обеих темах при 1440 и 375 страница не уходит вбок, ряд фильтров не ломается (поле не
 * выше содержимого, подпись над контролом, касание 44 px на телефоне); нажатие CSV даёт задание и файл
 */
const EXPORT_AT: ReadonlyArray<readonly [string, string]> = [['feed', 'price-changes'], ['feed/decisions', 'decisions'], ['protections/people', 'stopped-by-people'],
  ['protections/rules', 'prevented-by-rules'], ['products', 'offers'], ['inventory', 'inventory'], ['costs', 'imports'], ['stop', 'audit-log']];
test('step 104 (D) [Р-229]: «Export» with CSV and XLSX on every screen with data — four languages, both themes, 375 keeps the filter row; a click gives the file', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const go = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
  };
  // Шаг R3a (трек R): на Offers выгрузки — одним меню «Export ▾» в ряду заголовка, без поля ряда фильтров; подпись — кнопка меню
  const control = (screen: string) => `(() => { const g = document.querySelector('[data-export="${screen}"]'); if (!g) return null; const field = g.closest('.field');
    const menu = field ? null : g.closest('details.export-menu');
    const buttons = [...g.querySelectorAll('button')];
    return { label: (field ? field.querySelector('.field-label') : menu?.querySelector(':scope > summary'))?.textContent.trim() ?? '', buttons: buttons.map((x) => x.textContent.trim()),
      disabledWhy: buttons.every((x) => x.disabled) ? buttons[0].title : buttons.some((x) => x.disabled) ? 'MIXED' : null,
      note: ((field ? field.parentElement : menu)?.querySelector('.export-note')?.textContent ?? '').trim() }; })()`;
  for (const m of [en, de, es, fr]) {
    if (m !== en) await chooseLanguage(b, en.ui.app.languages[m.locale]);
    for (const [route, screen] of EXPORT_AT) {
      await go(route);
      await waitFor(b, `document.querySelector('[data-export="${screen}"]') !== null`, `${m.locale} ${route}: the export control`);
      const found = await b.evaluate<{ label: string; buttons: string[]; disabledWhy: string | null; note: string }>(control(screen));
      // Пустой журнал выгружать нечего — кнопка отключена и говорит почему; иначе — доступна
      assert.ok(found.disabledWhy === null || found.disabledWhy === m.ui.export.empty, `${m.locale} ${route}: ${JSON.stringify(found)}`);
      assert.deepEqual([found.label, found.buttons, found.note], [m.ui.export.button, ['CSV', 'XLSX'], m.ui.export.headerNote], `${m.locale} ${route}: label, formats and the line about English headers`);
    }
    if (m !== en) await chooseLanguage(b, m.ui.app.languages.en);
  }
  // Каждый экран с выгрузкой, а не выборка: полный смоук нашёл кнопку периода журнала импортов (вложенная карточка), вылезавшую на 375 из
  // ряда фильтров на 3 px, — эту проверку держит и правило «ничто не выступает за свою рамку» [Р-146]
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      for (const route of new Set(EXPORT_AT.map(([r]) => r))) {
        await go(route);
        // Шаг 188: импорты и их журналы на Costs & floors свёрнуты — геометрию ряда фильтров журнала меряем раскрытой
        if (route === 'costs') await b.evaluate(`(document.querySelectorAll('details.import-section, details.import-history').forEach((d) => { d.open = true; }), true)`);
        const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
        assert.ok(fit.scrollWidth <= fit.width, `${scheme} ${width} ${route}: no sideways scroll — ${fit.out.join('; ')}`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width} ${route}: nothing sticks out of its frame`);
        assert.deepEqual(await b.evaluate<string[]>(FIELD_SLACK), [], `${scheme} ${width} ${route}: a field of the filter row is taller than its content`);
        assert.deepEqual(await b.evaluate<string[]>(FORM_GEOMETRY), [], `${scheme} ${width} ${route}: form geometry`);
        if (width === 375) assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${scheme} ${route}: touch targets`);
      }
    }
  }
  await b.setColorScheme('light');
  await b.setViewport(1440, 900);
  // Нажатие CSV на Price changes: задание, исполнитель, файл к скачиванию
  await go('feed');
  await b.evaluate(`(document.querySelector('[data-export="price-changes"] button').click(), true)`);
  await waitFor(b, `document.querySelector('.export-progress') !== null`, 'the export job is shown under the filter row');
  await runPendingJobs(smokeLive);
  await waitFor(b, `(document.querySelector('.export-progress')?.textContent ?? '').includes(${JSON.stringify(en.ui.jobs.download)})`, 'the file is ready to download', 30_000);
  await b.click(en.ui.jobs.download, '.export-progress button');
  await new Promise((x) => setTimeout(x, 500));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});


/**
 * Шаг 105 [Р-230]: сводка Buy Box на Offers — ряд фильтров (витрина, держатель Buy Box, поиск) и две выгрузки (Export и Export
 * competitors) в нём; колонки Buy Box — за выбором Columns, по умолчанию выключены; включённые — заголовками-кнопками сортировки по всему
 * каталогу. Четыре языка, обе темы, 1440 и 375: ряд фильтров не ломается (поле не выше содержимого, геометрия полей, ничто не выступает
 * за рамку, касание 44 px), страница не уезжает вбок
 */
test('step 105 (D) [Р-230]: Offers — filter row with two exports, Buy Box columns behind Columns and sortable, four languages, both themes, 375 keeps the row', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const go = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
  };
  await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
  await go('products');
  const fieldLabels = `[...document.querySelectorAll('form.offers-filters .field-label')].map((l) => l.textContent.trim())`;
  const exportMenu = `[...document.querySelectorAll('.offers-tools details.export-menu [data-export]')].map((x) => x.dataset.export)`;
  const headers = `[...document.querySelectorAll('table.products thead th')].map((h) => h.textContent.trim())`;
  for (const m of [en, de, es, fr]) {
    if (m !== en) await chooseLanguage(b, en.ui.app.languages[m.locale]);
    await go('products');
    const p = m.ui.products;
    // Шаг 146 (#34): поле «Needs attention» — после «Repricing»; шаг 170 (#35): «Setup» — после него; шаг 171 (#34): «Money» — после «Setup»
    // Шаг R3a (трек R, эталон Offers): Search, Storefront, Needs attention на виду, остальные — в «More filters»; обе выгрузки — одним меню
    assert.deepEqual(await b.evaluate<string[]>(fieldLabels), [p.filters.search, p.filters.storefront, p.filters.attention, p.filters.pricing, p.filters.setup, p.filters.money, p.filters.holder], `${m.locale}: the filter row`);
    assert.deepEqual(await b.evaluate<string[]>(exportMenu), ['offers', 'offer-competitors'], `${m.locale}: both exports in the «Export» menu`);
    // Колонки Buy Box выключены по умолчанию и есть в выборе Columns
    const shown = await b.evaluate<string[]>(headers);
    // Шаг 148 (#27): один сигнал конкуренции по умолчанию — держатель Buy Box; остальные колонки Buy Box и Maximum price — за «Columns».
    // Шаг R5.2 (вариант 2, решение владельца 2026-12-19; изменённое ожидание): держатель по умолчанию — от 1540 px, на 1440 — тоже за «Columns»
    assert.ok(![p.columns.bbHolder, p.columns.bbPrice, p.columns.bbGap, p.columns.bbShare, p.columns.ceiling].some((c) => shown.includes(c)), `${m.locale}: at 1440 no Buy Box column and no maximum price by default — ${shown.join(' | ')}`);
    const picker = await b.evaluate<string[]>(`[...document.querySelectorAll('details.column-picker .menu label')].map((l) => l.textContent.trim())`);
    assert.ok([p.columns.bbHolder, p.columns.bbPrice, p.columns.bbGap, p.columns.bbShare].every((c) => picker.includes(c)), `${m.locale}: the four columns in Columns — ${picker.join(' | ')}`);
    if (m !== en) await chooseLanguage(b, m.ui.app.languages.en);
  }
  // Включить четыре колонки: заголовки-кнопки, у каждого — сторона сортировки aria-sort; нажатие сортирует, второе — в обратную сторону
  await go('products');
  const p = en.ui.products;
  // Первая включённая колонка Buy Box перезапрашивает экран (колонки считаются, только когда показаны) — по одной, с ожиданием экрана
  // Шаг R5.2: на 1440 держатель по умолчанию скрыт — включаются все четыре
  for (const label of [p.columns.bbHolder, p.columns.bbPrice, p.columns.bbGap, p.columns.bbShare]) {
    await waitFor(b, `!!document.querySelector('details.column-picker')`, 'the column picker');
    await b.evaluate(`(document.querySelector('details.column-picker').open = true, true)`);
    await b.evaluate(`([...document.querySelectorAll('details.column-picker .menu label')].find((l) => l.textContent.trim() === ${JSON.stringify(label)}).click(), true)`);
    await settled(b, `column ${label}`);
  }
  await b.evaluate(`(document.querySelector('details.column-picker').open = false, true)`);
  await waitFor(b, `${headers}.includes(${JSON.stringify(p.columns.bbShare)})`, 'the Buy Box columns are shown');
  await waitFor(b, `!!document.querySelector('td.bb-holder')`, 'the Buy Box cells are there');
  // Шаг R3b: возраст снимка или почему данных нет — подсказкой ячейки (при наведении и фокусе), а не атрибутом title
  assert.ok(await b.evaluate<boolean>(`[...document.querySelectorAll('td.bb-holder')].every((td) => (td.querySelector('.tip')?.textContent.trim() ?? td.title).length > 0)`), 'every holder cell says the snapshot age or why there is no data');
  const sortState = `[...document.querySelectorAll('table.products thead th[aria-sort]')].map((h) => h.getAttribute('aria-sort'))`;
  assert.deepEqual(await b.evaluate<string[]>(sortState), ['none', 'none', 'none', 'none'], 'four sortable headers, nothing sorted yet');
  await b.evaluate(`(document.querySelectorAll('table.products thead th[aria-sort] button')[1].click(), true)`);
  await waitFor(b, `${sortState}[1] === 'ascending'`, 'price sorted ascending');
  await b.evaluate(`(document.querySelectorAll('table.products thead th[aria-sort] button')[1].click(), true)`);
  await waitFor(b, `${sortState}[1] === 'descending'`, 'price sorted descending');
  // Фильтр держателя «нет данных конкурентов» — строка «Showing N of M offers» (шаг 175; было «N of M offers match the filter»)
  await b.evaluate(`(() => { const s = [...document.querySelectorAll('form.offers-filters select')].find((x) => [...x.options].some((o) => o.value === 'NO_DATA'));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'NO_DATA'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await waitFor(b, `/^Showing \\d+ of \\d+ offers$/.test(document.querySelector('.section-sub')?.textContent ?? '')`, 'the page says how many offers it shows');
  await b.evaluate(`(() => { const s = [...document.querySelectorAll('form.offers-filters select')].find((x) => [...x.options].some((o) => o.value === 'NO_DATA'));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ''); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await settled(b, 'filter cleared');
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await go('products');
      const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
      assert.ok(fit.scrollWidth <= fit.width, `${scheme} ${width}: no sideways scroll — ${fit.out.join('; ')}`);
      assert.deepEqual(await b.evaluate<string[]>(FIELD_SLACK), [], `${scheme} ${width}: a field of the filter row is taller than its content`);
      assert.deepEqual(await b.evaluate<string[]>(FORM_GEOMETRY), [], `${scheme} ${width}: form geometry`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: nothing sticks out of its frame`);
      if (width === 375) assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${scheme}: touch targets`);
    }
  }
  await b.setColorScheme('light');
  await b.setViewport(1440, 900);
  await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 107 [Р-232, Р-233]: имя продавца с настоящим SellerId — внешняя ссылка в новой вкладке (target и rel, значок, подсказка на языке
 * экрана), имя без идентификатора — текст; страница пола — блок «Channel price bounds» с предупреждением ровно у конфликта; Offers —
 * пилюля конфликта; окно распродажи — предупреждение о Min канала ДО галочки, и галочка относится к этому тексту. Четыре языка, обе
 * темы, 375 и 1440 — ничего не выступает и страница не уезжает вбок
 */
test('step 107 [Р-232, Р-233]: seller links open the seller page in a new tab; channel bounds next to ours with the warning at a conflict; the clearance warning before the checkbox', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = step107Api;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    // Шаг 183.1: `settled` сразу после смены адреса может застать прежний экран без загрузки (хеш применяется следующей задачей) — CI шага 182
    // ввёл сумму распродажи в Offers. Экран страницы предложения ждётся своим признаком
    const go = async (route: string, ready?: string) => {
      // Шаг 184.1: адрес, переписанный экраном, с которого уходили (запоздалая перерисовка), ставится ещё раз — один раз; дважды — это уже
      // не гонка, и проверка говорит, где страница
      const target = `#/w/${world}/${route}`;
      for (let attempt = 1; ; attempt++) {
        await b.evaluate(`(location.hash = ${JSON.stringify(target)}, true)`);
        await settled(b, route);
        if (await b.evaluate<boolean>(`location.hash === ${JSON.stringify(target)}`) || attempt === 2) break;
      }
      if (ready) {
        await waitFor(b, `!!document.querySelector(${JSON.stringify(ready)})`, `${route}: ${ready}`).catch(async (error: unknown) => {
          // Не дождались — где страница на самом деле: адрес, заголовок, первые строки
          const where = await b.evaluate<string>(`JSON.stringify({ hash: location.hash, h1: document.querySelector('h1')?.textContent?.trim() ?? null,
            text: (document.querySelector('.world-content')?.innerText ?? document.body.innerText).slice(0, 300) })`).catch(() => '?');
          throw new Error(`${(error as Error).message}; the page: ${where}`);
        });
      }
    };
    // У двух страниц границ подряд общий признак — ждётся ссылка «Change this floor» именно этого предложения
    const boundsOf = (id: string) => `.page-actions a[href$="/${encodeURIComponent(id)}"]`;
    const links = `[...document.querySelectorAll('.world-content a.seller-link')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href'),
      target: a.getAttribute('target'), rel: a.getAttribute('rel'), label: a.getAttribute('aria-label'), icon: !!a.querySelector('svg') }))`;
    for (const m of [en, de, es, fr]) {
      if (m !== en) await chooseLanguage(b, en.ui.app.languages[m.locale]);
      await go(`competition/${encodeURIComponent(step107.writeScopeId)}`, '.world-content a.seller-link');
      const found = await b.evaluate<Array<{ text: string; href: string; target: string; rel: string; label: string; icon: boolean }>>(links);
      assert.deepEqual(found.map((l) => [l.text, l.href, l.target, l.rel, l.icon]).sort(), [
        ['A2SYN1070000AA', 'https://www.amazon.de/sp?seller=A2SYN1070000AA', '_blank', 'noopener noreferrer', true],
        ['A2SYN1070000AB', 'https://www.amazon.de/sp?seller=A2SYN1070000AB', '_blank', 'noopener noreferrer', true],
      ], `${m.locale}: a link exactly at a seller id`);
      assert.ok(found.every((l) => l.label === m.ui.competition.sellerPage(l.text)), `${m.locale}: the link says where it goes`);
      assert.equal(await b.evaluate<boolean>(`[...document.querySelectorAll('.world-content td')].some((td) => td.textContent.trim() === 'Simulated competitor 2' && !td.querySelector('a'))`), true,
        `${m.locale}: a name without an id stays text`);
      await go(`bounds/${encodeURIComponent(step107.conflictScopeId)}`, boundsOf(step107.conflictScopeId));
      const block = await b.evaluate<{ title: string; notices: string[] }>(`(() => { const s = document.querySelector('section.channel-bounds');
        return { title: s.querySelector('h3').textContent.trim(), notices: [...s.querySelectorAll('.notice.warn')].map((n) => n.textContent.trim()) }; })()`);
      assert.equal(block.title, m.ui.bounds.channelBounds.title, `${m.locale}: the block`);
      assert.equal(block.notices.length, 1, `${m.locale}: one warning — the floor below the channel minimum`);
      await go(`bounds/${encodeURIComponent(step107.insideScopeId)}`, boundsOf(step107.insideScopeId));
      assert.equal(await b.evaluate<number>(`document.querySelectorAll('section.channel-bounds .notice.warn').length`), 0, `${m.locale}: no warning without a conflict`);
      await go('products', 'table.products');
      // Шаг 162 (#27): пометка конфликта рамок — в колонке Health
      const pills = await b.evaluate<string[]>(`[...document.querySelectorAll('.world-content td.health .badge.tone-warn')].map((x) => x.textContent.trim())`);
      assert.deepEqual(pills.filter((x) => x === m.ui.products.belowChannelMin), [m.ui.products.belowChannelMin], `${m.locale}: the pill on Offers — ${pills.join(' | ')}`);
      if (m !== en) await chooseLanguage(b, m.ui.app.languages.en);
    }
    // Окно распродажи: пол ниже Min канала — предупреждение ДО галочки; галочка — к этому тексту; пол не ниже — предупреждения нет
    await go(`bounds/${encodeURIComponent(step107.conflictScopeId)}`, 'section.clearance input[inputmode="decimal"]');
    const type = (value: string) => b.evaluate(`(() => { const i = document.querySelector('section.clearance input[inputmode="decimal"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const order = `(() => { const w = document.querySelector('section.clearance .channel-min-warning'); const c = document.querySelector('section.clearance input[type=checkbox]');
      return { warning: w ? w.textContent.trim() : null, before: !!w && !!(w.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING),
        checkbox: [...document.querySelectorAll('section.clearance label')].find((l) => l.htmlFor === c.id)?.textContent.trim() ?? '' }; })()`;
    await type('1.00');
    await waitFor(b, `!!document.querySelector('section.clearance .channel-min-warning')`, 'the warning appears at a floor below the channel minimum');
    const shown = await b.evaluate<{ warning: string | null; before: boolean; checkbox: string }>(order);
    assert.equal(shown.before, true, 'the warning is read before the checkbox');
    assert.match(shown.warning ?? '', /^The channel's own minimum for this offer is .+\. With a clearance floor of €1\.00, prices below .+ are still sent/);
    assert.match(shown.checkbox, /and the channel deactivates this offer below /, 'the checkbox names the channel minimum');
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await settled(b, `${scheme} ${width}: floor page`);
        const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
        assert.ok(fit.scrollWidth <= fit.width, `${scheme} ${width}: the floor page does not scroll sideways — ${fit.out.join('; ')}`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: nothing sticks out of its frame`);
        // Предупреждения — тоном внимания (токен Primer attention), а не справочным синим
        assert.deepEqual(await b.evaluate<boolean[]>(`(() => { const probe = document.createElement('span'); probe.style.color = 'var(--warning)'; document.body.append(probe);
          const attention = getComputedStyle(probe).color; probe.remove();
          return [...document.querySelectorAll('.channel-bounds-conflict, .channel-min-warning')].map((n) => getComputedStyle(n).color === attention); })()`), [true, true],
          `${scheme} ${width}: both warnings use the attention token`);
      }
    }
    await b.setColorScheme('light');
    await b.setViewport(1440, 900);
    await type('99999.00');
    await waitFor(b, `document.querySelector('section.clearance .channel-min-warning') === null`, 'no warning without a conflict');
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await go(`competition/${encodeURIComponent(step107.writeScopeId)}`, '.world-content a.seller-link');
        const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
        assert.ok(fit.scrollWidth <= fit.width, `${scheme} ${width}: Competition does not scroll sideways — ${fit.out.join('; ')}`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: nothing sticks out of its frame`);
      }
    }
    await b.setColorScheme('light');
    await b.setViewport(1440, 900);
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 109 [Р-234, Р-235]: страница Competition показывает последнюю сводку конкурентов (снимок сверки Amazon) со своим моментом — группы
 * покупателей с долей просмотров («72% of views: Cedar Lane»), держателя большинства и купоны конкурентов; доля Buy Box Amazon считается
 * (а не «not counted»). Обе темы, 1440 и 375 без прокрутки вбок. Снимки — только при REPRACER_SMOKE_SHOTS (каталог).
 * Шаг 109.1 [Р-71]: блок с деньгами проверяется и снимается в ОБОИХ профилях — eu (amazon.de, евро; EN, DE, ES, FR) и us (amazon.com,
 * доллары; EN, ES, FR): в профиле us все суммы блока — «$» и ни одного «€», а предложение в евро не печатается — строка его называет
 */
test('step 109 [Р-234, Р-235], step 109.1: Competition shows the latest competitive summary in both market profiles — customer groups with view shares, the majority holder, coupons in the storefront currency only', async () => {
  const b = browser!;
  const before = b.errors().length;
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  const shot = async (name: string) => {
    if (!shots) return;
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(shots, { recursive: true });
    writeFileSync(`${shots}/${name}.jpg`, await b.screenshot());
  };
  // Снимок — с верха страницы окном в рост блока: в кадре подзаголовок с витриной и вся сводка
  const shotWhole = async (name: string, width: number) => {
    if (!shots) return;
    await b.setViewport(width, width < 768 ? 1250 : 1000);
    await b.evaluate('(window.scrollTo(0, 0), true)');
    await shot(name);
    await b.setViewport(width, 900);
  };
  const profiles = [
    { profile: 'eu', api: step107Api, world: step109, storefront: 'amazon.de', currency: 'EUR', sign: '€', other: '$', locales: [en, de, es, fr], foreign: null },
    { profile: 'us', api: step109UsApi, world: step109Us, storefront: 'amazon.com', currency: 'USD', sign: '$', other: '€', locales: [en, es, fr], foreign: 'EUR' },
  ] as const;
  try {
    for (const p of profiles) {
      currentApi = p.api;
      await b.setViewport(1440, 900);
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await waitFor(b, `location.hash.startsWith('#/w/')`, `${p.profile}: straight into the only workspace`);
      await settled(b, 'first screen');
      const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
      const go = async (route: string) => {
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
        await settled(b, route);
      };
      const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
      // Шаг 151 (#27): сводка — раскрываемой панелью, заголовок — строкой раскрытия; содержимое на странице и свёрнутым
      const read = `(() => { const s = document.querySelector('details.competition-summary'); if (!s) return null;
        const flat = (t) => t.replace(/\\s+/g, ' ').trim();
        return { title: flat(s.querySelector('summary').textContent), segments: [...s.querySelectorAll('ul.segments li')].map((li) => flat(li.textContent)),
          holder: s.querySelector('.summary-holder') ? flat(s.querySelector('.summary-holder').textContent) : null,
          coupons: [...s.querySelectorAll('ul.coupons li')].map((li) => flat(li.textContent)),
          amounts: [...s.querySelectorAll('ul.coupons .cur, ul.coupons .coupon')].map((x) => flat(x.textContent)),
          hidden: s.querySelector('.summary-hidden') ? flat(s.querySelector('.summary-hidden').textContent) : null,
          text: flat(s.textContent), subtitle: flat(document.querySelector('p.subtitle').textContent),
          share: flat(document.querySelector('section.competition-share').textContent) }; })()`;
      for (const m of p.locales) {
        if (m !== en) await chooseLanguage(b, en.ui.app.languages[m.locale]);
        await go(`competition/${encodeURIComponent(p.world.writeScopeId)}`);
        const block = await b.evaluate<{ title: string; segments: string[]; holder: string | null; coupons: string[]; amounts: string[]; hidden: string | null; text: string; subtitle: string; share: string } | null>(read);
        const at = `${p.profile} ${m.locale}`;
        assert.ok(block, `${at}: the summary block is on the page`);
        // Шаг 109.1: витрина названа на странице — доказательство с деньгами читается вместе с витриной и её валютой
        assert.ok(block.subtitle.includes(` · ${p.storefront} · `), `${at}: the page names the storefront ${p.storefront}: ${block.subtitle}`);
        const t = m.ui.competition.summary;
        const amazon = (m.values as Record<string, string>).AMAZON ?? 'Amazon';
        assert.equal(block.title, flat(t.title(amazon)), `${at}: title`);
        assert.deepEqual(block.segments, [
          flat(`${t.viewsOf(m.percentBp(7200))}${m.colon}Cedar Lane · ${t.group.NON_PRIME}`),
          flat(`${t.viewsOf(m.percentBp(1800))}${m.colon}A2SYN1090000AA · ${t.group.NON_PRIME}`),
          flat(`${t.viewsOf(m.percentBp(1000))}${m.colon}Cedar Lane · ${t.group.PRIME}`),
        ], `${at}: «72% of views: Cedar Lane» per customer group, largest first`);
        assert.equal(block.holder, flat(t.majority('Cedar Lane', m.percentBp(8200))), `${at}: the shares of one seller add up to the majority`);
        assert.deepEqual(block.coupons, [flat(`A2SYN1090000AA${m.colon}${m.money(1965, p.currency)} ${m.ui.competition.withCoupon(m.money(1879, p.currency))}`)],
          `${at}: the coupon next to the price with shipping, in the storefront currency only`);
        // Шаг 109.1 [Р-71]: каждая сумма блока — в валюте витрины, знака другой валюты в блоке нет; чужая — строкой с её кодом
        assert.ok(block.amounts.length > 0 && block.amounts.every((x) => x.includes(p.sign) && !x.includes(p.other)), `${at}: every amount is in ${p.currency}: ${block.amounts.join(' | ')}`);
        assert.ok(!block.text.includes(p.other), `${at}: no ${p.other} anywhere in the block`);
        assert.equal(block.hidden, p.foreign ? flat(t.hiddenOffers(1, p.foreign)) : null, `${at}: an offer in another currency is not printed — the line names its currency`);
        assert.ok(!block.share.includes(flat(m.ui.competition.share.unknown(amazon))), `${at}: the Amazon Buy Box share is counted, not «not counted»`);
        assert.ok(!block.share.includes(flat(m.ui.competition.share.noData)), `${at}: the majority holder of the summary is a reading with a known holder`);
        if (m !== en) await shotWhole(`after-${m.locale}-light-1440-competition-summary-${p.profile}`, 1440);
        if (m !== en) await chooseLanguage(b, m.ui.app.languages.en);
      }
      for (const scheme of ['light', 'dark'] as const) {
        await b.setColorScheme(scheme);
        for (const width of [1440, 375]) {
          await b.setViewport(width, 900);
          await go(`competition/${encodeURIComponent(p.world.writeScopeId)}`);
          const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
          assert.ok(fit.scrollWidth <= fit.width, `${p.profile} ${scheme} ${width}: Competition with the summary does not scroll sideways — ${fit.out.join('; ')}`);
          assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${p.profile} ${scheme} ${width}: nothing sticks out of its frame`);
          await shotWhole(`after-en-${scheme}-${width}-competition-summary-${p.profile}`, width);
        }
      }
      await b.setColorScheme('light');
      await b.setViewport(1440, 900);
    }
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 111 [Р-237]: витрина в таблицах — чип площадки: кружок её цвета (палитра display Primer, а не бренд) с буквой; полное имя — подсказкой
 * и доступным именем, длинного «· kaufland.de» в тексте ячейки нет; короткое имя рядом — только когда в таблице две витрины одной площадки
 */
test('step 111 [Р-237], step 112 [Р-238]: storefronts in tables are quiet platform chips — a tinted circle with the letter in the platform colour, the full name as hint and accessible name, no long name in the cell; light and dark', async () => {
  const b = browser!;
  const before = b.errors().length;
  await b.setViewport(1440, 900);
  let world = '';
  const go = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
  };
  type Chip = { channel: string; letter: string; label: string | null; title: string | null; bg: string; fg: string; short: string | null; cell: string; width: number };
  const chips = () => b.evaluate<Chip[]>(`[...document.querySelectorAll('main table tbody .unit-name')].map((u) => {
    const c = u.querySelector('.channel-chip'); const st = getComputedStyle(c);
    return { channel: c.dataset.channel, letter: getComputedStyle(c, '::before').content, label: c.getAttribute('aria-label'), title: u.querySelector('.storefront-tag').getAttribute('title'),
      bg: st.backgroundColor, fg: st.color, short: u.querySelector('.chip-short')?.textContent ?? null, cell: u.closest('td').textContent, width: Math.round(c.getBoundingClientRect().width) };
  })`);
  const LETTER: Record<string, string> = { AMAZON: '"a"', WALMART: '"w"', EBAY: '"e"', KAUFLAND: '"k"' };
  // Шаг 112 [Р-238]: тихая схема — подложка bgColor-muted и буква fgColor оттенка display Primer: orange, blue, auburn (eBay), brown (Kaufland)
  const COLOUR: Record<'light' | 'dark', Record<string, [string, string]>> = {
    light: { AMAZON: ['rgb(255, 231, 209)', 'rgb(162, 70, 16)'], WALMART: ['rgb(209, 240, 255)', 'rgb(0, 95, 204)'], EBAY: ['rgb(242, 233, 233)', 'rgb(138, 85, 81)'], KAUFLAND: ['rgb(238, 234, 226)', 'rgb(117, 95, 67)'] },
    dark: { AMAZON: ['rgb(49, 23, 8)', 'rgb(237, 131, 38)'], WALMART: ['rgb(0, 26, 71)', 'rgb(77, 160, 255)'], EBAY: ['rgb(39, 24, 23)', 'rgb(191, 149, 146)'], KAUFLAND: ['rgb(36, 28, 20)', 'rgb(182, 154, 109)'] },
  };
  const judge = (where: string, list: Chip[], theme: 'light' | 'dark') => {
    const byChannel = new Map<string, Set<string>>();
    for (const c of list) byChannel.set(c.channel, (byChannel.get(c.channel) ?? new Set()).add(c.label ?? ''));
    for (const c of list) {
      assert.equal(c.letter, LETTER[c.channel], `${where}: the letter of ${c.channel}`);
      assert.match(c.label ?? '', /^[a-z]+\.[a-z.]+$/, `${where}: the full storefront name is the accessible name`);
      assert.equal(c.title, c.label, `${where}: the full name is the hint`);
      assert.equal(c.bg, COLOUR[theme][c.channel]![0], `${where} ${theme}: ${c.channel} on the soft tint of its Primer colour`);
      assert.equal(c.fg, COLOUR[theme][c.channel]![1], `${where} ${theme}: the letter in the dark tone of the same colour, not white`);
      assert.equal(c.width, 16, `${where}: a 16 px circle`);
      assert.ok(!c.cell.includes(c.label!), `${where}: no long storefront name in the cell — «${c.cell}»`);
      if (byChannel.get(c.channel)!.size > 1) assert.equal(c.short, c.label!.slice(c.label!.indexOf('.')), `${where}: two storefronts of ${c.channel} — the short name beside the chip`);
    }
  };
  // Kaufland — мир смоука (профиль eu), Amazon — мир amazon.com шага 109.1 (профиль us, одно пространство — вход сразу в него)
  try {
    for (const [api, channel] of [[euApi, 'KAUFLAND'], [step109UsApi, 'AMAZON']] as const) {
      currentApi = api;
      await b.setColorScheme('light');
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await waitFor(b, `location.hash.startsWith('#/w/') || !!document.querySelector('.worlds-page h3 a')`, `${channel}: signed in`);
      if (!(await b.evaluate<string>('location.hash')).startsWith('#/w/')) await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
      await settled(b, `${channel}: first screen`);
      world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
      for (const theme of ['light', 'dark'] as const) {
        await b.setColorScheme(theme);
        await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
        await go('products');
        const offers = await chips();
        const rows = await b.evaluate<number>(`document.querySelectorAll('table.products tbody tr').length`);
        assert.ok(rows > 0 && offers.length === rows, `${channel} Offers: every row names its storefront by a chip — ${offers.length} of ${rows}`);
        assert.ok(offers.every((c) => c.channel === channel), `${channel} Offers: the chip of the world's platform`);
        judge(`${channel} Offers`, offers, theme);
        await go('feed/decisions');
        judge(`${channel} Price changes`, await chips(), theme);
      }
    }
  } finally {
    currentApi = euApi;
    await b.setColorScheme(null);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 112 [Р-238] в настоящем браузере (данные синтетические, мир `colors-world.ts` — 16 предложений amazon.com, ebay.com и walmart.com):
 * чип тихий по числам — тем же расчётом, что правило токенов, но на цветах, которые браузер нарисовал (подложка к фону строки ≤ 1,3, буква
 * ≥ 4,5, далеко от цвета ошибок); имя продукта и чип — через 6 px и по центру строки на всех 16 строках. Цвет товара — второй строкой:
 * кружок 10 px только у известного слова (в любом регистре и на четырёх языках) и слово приглушённо; незнакомое слово — только текстом. На
 * Offers рядом с цветом — идентификатор товара в канале его именем, голого «product» больше нет; в компактных строках — только цвет.
 * Список Costs & floors — цвет второй строкой под названием
 */
test('step 112 [Р-238]: quiet chips 6 px from the name on the middle of the line; the product color under the name — a 10 px sample only for a known word; the channel ID named by the channel', async () => {
  const b = browser!;
  const before = b.errors().length;
  await b.setViewport(1440, 900);
  const hex = (rgb: string) => `#${(rgb.match(/\d+/g) ?? []).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
  let world = '';
  const go = async (route: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`); await settled(b, route); };
  type Row = { title: string; chipLeft: number; titleRight: number; chipMid: number; titleMid: number; titleLines: number; bg: string; fg: string; surface: string;
    swatch: { kind: string; w: number; h: number } | null; variant: string | null; ref: string | null };
  const rows = (table: string) => b.evaluate<Row[]>(`[...document.querySelectorAll(${JSON.stringify(`${table} tbody tr`)})].filter((tr) => tr.querySelector('.unit-name')).map((tr) => {
    const t = tr.querySelector('.unit-title'), c = tr.querySelector('.channel-chip'), tr0 = t.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(t).lineHeight), sw = tr.querySelector('.swatch'), v = tr.querySelector('.unit-variant');
    let surface = 'rgba(0, 0, 0, 0)'; for (let e = c.parentElement; e && /rgba\\(0, 0, 0, 0\\)|transparent/.test(surface); e = e.parentElement) surface = getComputedStyle(e).backgroundColor;
    // Шаг R3b (изменённое ожидание): название, обрезанное «…», меряется по видимому краю обрезающего блока — внутренний текст длиннее
    const shown = t.closest('.clip')?.getBoundingClientRect() ?? tr0;
    return { title: t.textContent, chipLeft: cr.left, titleRight: Math.min(tr0.right, shown.right), chipMid: cr.top + cr.height / 2, titleMid: tr0.top + tr0.height / 2, titleLines: Math.round(tr0.height / lh),
      bg: getComputedStyle(c).backgroundColor, fg: getComputedStyle(c).color, surface,
      swatch: sw ? { kind: sw.dataset.swatch, w: sw.getBoundingClientRect().width, h: sw.getBoundingClientRect().height } : null,
      variant: v ? v.textContent : null, ref: tr.querySelector('.product-ref')?.textContent ?? null };
  })`);
  try {
    currentApi = colorsApi;
    await b.setColorScheme('light');
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'one workspace — straight into it');
    await settled(b, 'first screen');
    world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    for (const theme of ['light', 'dark'] as const) {
      await b.setColorScheme(theme);
      await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
      await go('products');
      const offers = await rows('table.products');
      assert.equal(offers.length, 16, `${theme}: 16 rows on Offers`);
      for (const [i, r] of offers.entries()) {
        const where = `${theme} Offers row ${i + 1} «${r.title}»`;
        assert.ok(Math.abs(r.chipLeft - r.titleRight - 6) <= 0.5, `${where}: 6 px between the name and the chip — ${(r.chipLeft - r.titleRight).toFixed(1)}`);
        assert.equal(r.titleLines, 1, `${where}: the name in one line at 1440`);
        assert.ok(Math.abs(r.chipMid - r.titleMid) <= 1, `${where}: the chip on the middle of the line — ${(r.chipMid - r.titleMid).toFixed(1)} px`);
        assert.deepEqual(chipProblems(theme, { surface: hex(r.surface), danger: theme === 'light' ? '#d1242f' : '#f85149', chips: { row: { bg: hex(r.bg), fg: hex(r.fg), sources: [] } } }), [],
          `${where}: a quiet chip as drawn`);
        assert.doesNotMatch(r.ref ?? '', /^product\b/, `${where}: no bare «product» in the second line`);
      }
      const of = (title: string, variant: string | null) => offers.find((r) => r.title === title && r.variant === variant);
      // Известное слово — кружок 10 px и слово, в любом регистре и на языке продавца; незнакомое — только слово; без цвета — строки цвета нет
      assert.deepEqual(of('Travel mug', 'green')?.swatch, { kind: 'green', w: 10, h: 10 }, `${theme}: a 10 px sample for a known word`);
      assert.deepEqual([of('Desk lamp', 'Gray')?.swatch?.kind, of('Kitchen scale', 'gris')?.swatch?.kind], ['grey', 'grey'], `${theme}: «Gray» and «gris» are grey`);
      assert.equal(of('Wall clock', 'multicolor')?.swatch, null, `${theme}: an unknown word is text only`);
      // Вторая строка Offers: цвет, затем идентификатор товара в канале именем канала; пустой идентификатор (eBay) не показывается вовсе
      assert.equal(of('Travel mug', 'green')?.ref, 'green · ASIN B0SYNCOL10', `${theme}: the color, then the ASIN`);
      assert.equal(of('Travel mug', 'grey')?.ref, 'grey', `${theme}: eBay without an ID — the color only`);
      assert.equal(of('Bike light', null)?.ref, null, `${theme}: eBay without an ID and a color — no second line`);
      assert.equal(of('Desk lamp, large', null)?.ref, 'Walmart ID 70012', `${theme}: Walmart — its ID by the channel name`);
      // Шаг 175 (QA-A Testing 2.0, этап 4): компактные строки — стандарт, и в них видны и цвет, и идентификатор в канале (прежде компактный вид
      // прятал идентификатор — варианты одного товара в выборе было не различить). Прежнее сохранённое «compact» ничего не меняет
      await b.evaluate(`(localStorage.setItem('repracer.products.view', JSON.stringify({ compact: true })), true)`);
      await go('costs');
      await go('products');
      // Шаг R3b: копия в подсказке названия — не строка таблицы
      const compact = await b.evaluate<Array<{ variant: boolean; hasIds: boolean; ids: boolean }>>(`[...document.querySelectorAll('table.products tbody tr .product-ref')].filter((p) => !p.closest('.tip')).map((p) => ({
        variant: !!p.querySelector('.unit-variant') && p.querySelector('.unit-variant').getBoundingClientRect().height > 0,
        hasIds: !!p.querySelector('.channel-ids'),
        ids: !!p.querySelector('.channel-ids') && p.querySelector('.channel-ids').getBoundingClientRect().height > 0 }))`);
      assert.ok(compact.filter((x) => x.variant).length === 10 && compact.some((x) => x.hasIds) && compact.every((x) => x.ids === x.hasIds),
        `${theme}: compact rows show the color and the channel ID — ${JSON.stringify(compact)}`);
      await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
      // Costs & floors — список границ: цвет второй строкой под названием, кружок у известного слова
      await go('costs');
      const bounds = await rows('main table');
      assert.ok(bounds.length >= 15 && bounds.some((r) => r.variant === 'green' && r.swatch?.w === 10) && bounds.some((r) => r.variant === 'multicolor' && r.swatch === null),
        `${theme} Costs & floors: the color under the name — ${JSON.stringify(bounds.slice(0, 3))}`);
      for (const r of bounds) assert.ok(Math.abs(r.chipLeft - r.titleRight - 6) <= 0.5, `${theme} Costs & floors «${r.title}»: 6 px between the name and the chip`);
    }
  } finally {
    currentApi = euApi;
    await b.setColorScheme(null);
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 139 (BUG-01, BUG-02 отчёта Мердана «QA-A Bug & Findings Report 1.0»). BUG-01: на Shadow mode свёрнутые блоки — «Good to know»,
 * письмо, «Every held change» — сворачивались при «Older →»: экран целиком уходил в скелет загрузки и собирался заново. BUG-02: ссылка
 * удержанной строки «Why this price →» вела на квитанцию, а «← Price changes» квитанции — в журнал решений, где та же ссылка называлась
 * «Why →». Теперь раскрытие — предпочтение зрителя (переживает листание и возврат), «назад» квитанции ведёт туда, откуда пришли, и
 * называет этот экран, а ссылка на квитанцию называется одинаково везде
 */
test('step 139 (BUG-01, BUG-02): Shadow mode blocks stay open over «Older» and over a visit to a receipt; the receipt leads back where you came from; «Why this price» everywhere', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const go = async (path: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${path}`)}, true)`); await settled(b, path); };
  const blocks = `[...document.querySelectorAll('details.more-block')].map((d) => ({ title: d.querySelector('summary').textContent.trim(), open: d.open }))`;
  try {
    // Журнал решений: ссылка на квитанцию — «Why this price», как у Offers и тени; колонка её не обрезает
    await go('feed/decisions');
    const link = await b.evaluate<{ text: string; href: string; clipped: boolean } | null>(`(() => { const a = document.querySelector('.world-content tbody tr a.row-link');
      return a ? { text: a.textContent.trim(), href: a.getAttribute('href'), clipped: a.scrollWidth > a.clientWidth + 1 } : null; })()`);
    assert.ok(link, 'the decision journal has a receipt link');
    assert.equal(link.text, en.ui.products.why, 'the decision journal names the receipt link «Why this price», as Offers and Shadow mode do');
    assert.equal(link.clipped, false, 'the receipt link is not clipped');
    assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], 'the decision journal: nothing sticks out');
    // На телефоне таблица — карточками: длинная подпись не выталкивает страницу
    await b.setViewport(375, 812);
    await go('feed/decisions');
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), '375: no sideways scroll on the decision journal');
    assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], '375: the decision journal — nothing sticks out');
    await b.setViewport(1440, 900);
    shadowDecisionId = decodeURIComponent(link.href.split('/').pop()!);

    // BUG-01: блоки тени открыты — «Older →» их не сворачивает
    await go('shadow');
    await b.evaluate(`([...document.querySelectorAll('details.more-block > summary')].forEach((s) => s.click()), true)`);
    const opened = await b.evaluate<Array<{ title: string; open: boolean }>>(blocks);
    assert.ok(opened.length >= 3 && opened.every((x) => x.open), `the blocks are open after a click — ${JSON.stringify(opened)}`);
    const pageText = await b.evaluate<string>(`document.querySelector('details.held-block .buttons .small').textContent.trim()`);
    // «Older →» не собирает экран заново: прокрутка у листателя остаётся (скелет загрузки укорачивал страницу и сбрасывал её)
    const scrolled = await b.evaluate<number>(`(document.querySelector('details.held-block .buttons').scrollIntoView({ block: 'center' }), window.scrollY)`);
    assert.ok(scrolled > 200, `the pager is far down the page — scrollY ${scrolled}`);
    await b.click(en.ui.feed.next, 'details.held-block button');
    for (let i = 0; i < 100 && await b.evaluate<string>(`document.querySelector('details.held-block .buttons .small')?.textContent.trim() ?? ''`) === pageText; i++) await new Promise((r) => setTimeout(r, 100));
    await settled(b, 'shadow, older');
    assert.notEqual(await b.evaluate<string>(`document.querySelector('details.held-block .buttons .small').textContent.trim()`), pageText, '«Older →» shows the next page');
    assert.deepEqual(await b.evaluate(blocks), opened, '«Older →» keeps every block open');
    assert.ok(Math.abs(await b.evaluate<number>('window.scrollY') - scrolled) <= 2, '«Older →» keeps the scroll position');

    // BUG-02: из удержанной строки — на квитанцию; «назад» называет Shadow mode и ведёт на него
    const why = await b.evaluate<string>(`document.querySelector('details.held-block tbody a.row-link').textContent.trim()`);
    assert.equal(why, en.ui.shadow.columns.why, 'the held row links to «Why this price»');
    await b.click(why, 'details.held-block tbody a.row-link');
    await settled(b, 'receipt from shadow');
    const back = await b.evaluate<{ text: string; href: string }>(`(() => { const a = document.querySelector('.trace .back a'); return { text: a.textContent.trim(), href: a.getAttribute('href') }; })()`);
    assert.deepEqual(back, { text: en.ui.trace.backTo(en.ui.app.screens.shadow), href: `#/w/${world}/shadow` }, 'the receipt leads back to Shadow mode and names it');
    await b.click(back.text, '.trace .back a');
    await settled(b, 'back to shadow');
    assert.deepEqual((await b.evaluate<Array<{ title: string; open: boolean }>>(blocks)).map((x) => x.open), opened.map(() => true), 'after the receipt the blocks are still open');
    assert.equal(await b.evaluate<string>(`document.querySelector('details.held-block tbody a.row-link').textContent.trim()`), en.ui.shadow.columns.why, 'the link keeps its words after the return');

    // Из журнала записей «назад» ведёт в журнал записей, а не в журнал решений
    await go('feed');
    const fromFeed = await b.evaluate<string | null>(`document.querySelector('.world-content tbody tr a.row-link')?.getAttribute('href') ?? null`);
    assert.ok(fromFeed, 'the price journal has a receipt link');
    await b.evaluate(`(location.hash = ${JSON.stringify(fromFeed)}, true)`);
    await settled(b, 'receipt from the price journal');
    assert.deepEqual(await b.evaluate(`(() => { const a = document.querySelector('.trace .back a'); return { text: a.textContent.trim(), href: a.getAttribute('href') }; })()`),
      { text: en.ui.trace.backTo(en.ui.app.screens.feed), href: `#/w/${world}/feed` }, 'the receipt leads back to the price journal it was opened from');
  } finally {
    shadowDecisionId = null;
    await b.evaluate(`(localStorage.removeItem('repracer.shadow.open'), true)`);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 146 (#34, ярус 1): строка состояния — первая на каждом экране пространства, на четырёх языках, в обеих темах; ссылка «требует внимания»
 * ведёт в Offers с фильтром, и Offers называет то же число («Showing N of M offers», шаг 175), ссылка причины — с её числом; остановки — на
 * Stop pricing. На 375 — части столбцом, страница не уезжает вбок, ссылки — цели касания 44 px (правило шага 85 знает `.status-line a`)
 */
const STATUS = `(() => { const n = document.querySelector('.world-content > nav.status-line:first-child');
  if (!n || n.getAttribute('aria-busy') === 'true') return null;
  return { parts: [...n.querySelectorAll('[data-part]')].map((x) => x.dataset.part), text: n.innerText.replace(/\\s+/g, ' ').trim(),
    attention: n.querySelector('a[data-part=attention]')?.getAttribute('href') ?? null, count: n.querySelector('a[data-part=attention]')?.textContent.trim() ?? null,
    // Шаг R1b (спека 1.3): причины на строке не печатаются — одна плашка, причины — подсказкой плашки и фильтром Offers
    reasons: [...new Set((n.querySelector('a[data-part=attention]')?.title ?? '').split(' · ').filter(Boolean))].map((text) => ({ href: '', text })),
    stops: n.querySelector('[data-part=stops]')?.getAttribute('href') ?? null }; })()`;
async function statusOf(b: Browser, what: string): Promise<{ parts: string[]; text: string; attention: string | null; count: string | null; reasons: Array<{ href: string; text: string }>; stops: string | null }> {
  for (let i = 0; i < 150; i++) {
    const s = await b.evaluate<Awaited<ReturnType<typeof statusOf>> | null>(STATUS);
    if (s) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  return assert.fail(`${what}: no status line at the top of the screen`);
}

test('step 146 (#34): the status line heads every workspace screen in four languages and both themes; «needs attention» opens Offers with the same number; 375 keeps the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const go = async (path: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${path}`)}, true)`); await settled(b, path); };
  try {
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const m of [en, de, es, fr]) {
        if (m !== en) { await chooseLanguage(b, en.ui.app.languages[m.locale]); await b.waitText(m.ui.app.screens.feed); }
        // Каждый пункт меню и экраны без своего пункта: квитанция и страница предложения
        const links = await b.evaluate<string[]>(`[...document.querySelectorAll('.nav-group a')].map((a) => a.getAttribute('href').split('/').slice(3).join('/'))`);
        for (const path of [...links, 'products/bulk']) {
          await go(path);
          const st = await statusOf(b, `${scheme} ${m.locale} ${path}`);
          // Шаг R1b (спека 1.3): записи аккаунтов (или режим всего пространства), остановки, плашка внимания последней
          assert.ok(['account', 'mode'].includes(st.parts[0]!) && st.parts.indexOf('stops') > 0 && st.parts.at(-1) === 'attention', `${scheme} ${m.locale} ${path}: the parts in order — ${JSON.stringify(st.parts)}`);
          assert.ok(!/undefined|NaN|\{|\}/.test(st.text), `${m.locale} ${path}: ${st.text}`);
          assert.equal(st.stops, `#/w/${world}/stop`, `${m.locale} ${path}: active stops lead to Stop pricing`);
          assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${m.locale} ${path}: the status line keeps inside its frame`);
        }
        if (m !== en) { await chooseLanguage(b, m.ui.app.languages.en); await b.waitText(en.ui.app.screens.feed); }
      }
    }
    await b.setColorScheme('light');
    // «Требует внимания» — ровно выборка Offers: тот же итог и то же число у каждой причины
    await go('shadow');
    const st = await statusOf(b, 'shadow');
    assert.ok(st.attention && st.count, `the smoke world has offers that need attention: ${st.text}`);
    const total = Number(/\d+/.exec(st.count)![0]);
    assert.ok(st.reasons.length > 0, 'the plaque names the reasons in its hint');
    for (const target of [{ href: st.attention, n: total }]) {
      await b.evaluate(`(location.hash = ${JSON.stringify(target.href)}, true)`);
      await settled(b, target.href!);
      await waitFor(b, `document.querySelector('.section-sub') !== null`, `${target.href}: Offers names the filtered count`);
      const matched = await b.evaluate<string>(`document.querySelector('.section-sub').textContent.trim()`);
      assert.equal(matched, en.ui.products.filters.matched(target.n, Number(/of (\d+)/.exec(matched)?.[1] ?? NaN)), `${target.href}: Offers shows the same number as the status line`);
      // Шаг R3a: поле — по подписи, а не по месту (Search встал первым, часть полей — в «More filters»)
      assert.notEqual(await b.evaluate<string>(`[...document.querySelectorAll('.filters .field')].find((x) => x.querySelector('.field-label')?.textContent.trim() === ${JSON.stringify(en.ui.products.filters.attention)})?.querySelector('select')?.value ?? ''`), '', `${target.href}: the «Needs attention» field shows the filter`);
    }
    // Телефон (шаг R1b, спека 1.3): строка свёрнута в одну сводку 44 px; нажатие раскрывает записи столбцом; без бокового прокрута
    await b.setViewport(375, 812);
    await go('products');
    await statusOf(b, '375 offers');
    const folded = await b.evaluate<{ summary: number; expanded: string | null; parts: boolean }>(`(() => { const s = document.querySelector('.status-line .status-summary');
      return { summary: s ? s.getBoundingClientRect().height : 0, expanded: s?.getAttribute('aria-expanded') ?? null, parts: document.querySelector('.status-line .status-parts').checkVisibility() }; })()`);
    assert.deepEqual([folded.summary >= 43.5, folded.expanded, folded.parts], [true, 'false', false], `375: the status line is one folded summary — ${JSON.stringify(folded)}`);
    await b.evaluate(`(document.querySelector('.status-line .status-summary').click(), true)`);
    await waitFor(b, `document.querySelector('.status-line .status-parts').checkVisibility()`, '375: the summary opens the parts');
    assert.equal(await b.evaluate<string | null>(`document.querySelector('.status-line .status-summary').getAttribute('aria-expanded')`), 'true', '375: the summary says it is open');
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), '375: no sideways scroll with the status line');
    assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], '375: the status line links are 44px touch targets');
    // Касание 44 px — на всём узком диапазоне правила шага 85 (ниже 1012), а не только на телефоне (CI шага 146: 768 — ссылки по 20 px)
    await b.setViewport(768, 1024);
    await go('products');
    await statusOf(b, '768 offers');
    assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], '768: the status line links are 44px touch targets');
  } finally {
    await b.setViewport(1440, 900);
    await b.setColorScheme(null);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 147 (#24, Р-254): квитанция — краткий вид (повод, предложение, решение, отправка) в карточке итога, станции свёрнуты за «Show full
 * evidence», но остаются на странице; клик раскрывает; на 375 — без бокового прокрута, заголовок блока — цель касания 44 px. Отказ раскрывает
 * станции сам — разметку держит тест консоли (в смоук-мире отказов нет)
 */
test('step 147 (#24) and R4 (track R): the receipt — a summary card, «What decided it», competitors, the deciding step and sending open, the rest folded with a tally but kept in the page; a click opens one; 375 keeps the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const t = en.ui.trace;
  try {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed/decisions`)}, true)`);
    await settled(b, 'feed, decisions');
    const receipt = await b.evaluate<string | null>(`(() => { const row = [...document.querySelectorAll('.world-content tbody tr')].find((r) => r.textContent.includes(${JSON.stringify(en.ui.statuses.APPROVED_LIVE)}));
      return row?.querySelector('a.row-link')?.getAttribute('href') ?? null; })()`);
    assert.ok(receipt, 'the decision list has an approved decision');
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        // Тот же адрес не меняет hash — сначала журнал, затем квитанция заново (раскрытие — выбор зрителя на этой квитанции)
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/feed/decisions`)}, true)`);
        await settled(b, `${scheme} ${width}: feed`);
        await b.evaluate(`(location.hash = ${JSON.stringify(receipt)}, true)`);
        await settled(b, `${scheme} ${width}: receipt`);
        // Шаг R4 (трек R, спека «R4 Why this price»): блока «Show full evidence» больше нет — станции раскрываются сами: снимок, решающая
        // станция и отправка раскрыты, остальные свёрнуты в строку со счётом проверок; над станциями — «What decided it» (изменённое ожидание)
        const seen = await b.evaluate<{ open: string[]; deciding: string[]; stations: number; titles: string[]; decided: string; gateLine: string } | null>(`(() => {
          const list = document.querySelector('.trace-card.evidence ol.steps');
          if (!list) return null;
          const steps = [...list.querySelectorAll(':scope > li.step')];
          return { open: steps.filter((li) => li.querySelector(':scope > details.step-block').open).map((li) => li.dataset.step),
            deciding: steps.filter((li) => li.querySelector('.deciding-tag')).map((li) => li.dataset.step), stations: steps.length,
            titles: steps.map((li) => li.querySelector('.step-title').textContent.trim()), decided: document.querySelector('.decided-block > h3')?.textContent.trim() ?? '',
            gateLine: steps.find((li) => li.dataset.step === 'GATE')?.querySelector('.step-line')?.textContent.trim() ?? '' }; })()`);
        assert.ok(seen, `${scheme} ${width}: the stations are in the steps card`);
        assert.equal(seen.decided, t.decidedTitle, `${scheme} ${width}: «What decided it» above the stations`);
        assert.deepEqual(seen.deciding, ['STRATEGY'], `${scheme} ${width}: the strategy decided an approved price`);
        assert.deepEqual(seen.open, ['SNAPSHOT', 'STRATEGY', 'WRITE'], `${scheme} ${width}: open — competitors, the deciding step, sending`);
        assert.match(seen.gateLine, /^\d+ of \d+ passed/, `${scheme} ${width}: a folded step says its tally`);
        assert.ok(seen.stations >= 5 && seen.titles.includes(t.titles.GATE) && seen.titles.includes(t.titles.WRITE), `${scheme} ${width}: the folded stations stay in the page — ${seen.titles.join(' | ')}`);
        assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} ${width}: no sideways scroll`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: nothing sticks out`);
        if (width === 375) assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${scheme} 375: touch targets`);
        await b.evaluate(`(document.querySelector('li.step[data-step=GATE] > details.step-block > summary').click(), true)`);
        await waitFor(b, `document.querySelector('li.step[data-step=GATE] > details.step-block').open`, `${scheme} ${width}: a click opens a folded step`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: open — nothing sticks out`);
      }
    }
  } finally {
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 148 (#27, Р-254): таблица Offers — по умолчанию держатель Buy Box виден, Maximum price — за «Columns»; пустое значение — словами и
 * обычным шрифтом (не моноширинное «no value» / «not set: not set»); на 1440 таблица в рамке, на 375 страница не уезжает вбок
 */
test('step 148 (#27): Offers — the Buy Box holder by default from 1540 px and in phone cards (R5.2), no maximum price; an empty value is words in the body font, never «no value»; 1440 fits, 375 keeps the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const p = en.ui.products;
  productsPatch = (body) => {
    const r = body.rows[0]!;
    Object.assign(r, { currentPrice: p.noPriceYet, currentPriceMissing: true, maxPrice: p.notSet, maxPriceMissing: true,
      floor: { amount: p.notSet, minor: null, parts: p.floorNoMin, missing: true } });
  };
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  try {
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    for (const width of [1440, 375, 1920]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
      await settled(b, `${width}: shadow`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${width}: offers`);
      await waitFor(b, `!!document.querySelector('table.products tbody tr')`, 'the offers table');
      const seen = await b.evaluate<{ headers: string[]; first: Array<{ text: string; mono: boolean }>; debug: string[] }>(`(() => {
        const headers = [...document.querySelectorAll('table.products thead th')].map((h) => h.textContent.trim());
        const row = document.querySelector('table.products tbody tr');
        const cells = [...row.querySelectorAll('td')].filter((td) => td.querySelector('.empty-value') || td.classList.contains('empty-value'));
        return { headers, first: cells.map((td) => ({ text: td.innerText.trim().split('\\n')[0], mono: td.classList.contains('cur') })),
          debug: [...document.querySelectorAll('table.products td')].map((td) => td.innerText).filter((t) => /no value|not set: not set/.test(t)) }; })()`);
      // Шаг R5.2 (вариант 2, решение владельца 2026-12-19; изменённое ожидание): держатель Buy Box по умолчанию — от 1540 px; уже — в «Columns»,
      // флажок снят. Maximum price — за «Columns» на любой ширине
      const holderBox = await b.evaluate<boolean | null>(`(() => { const l = [...document.querySelectorAll('details.column-picker .menu label')].find((x) => x.textContent.trim() === ${JSON.stringify(p.columns.bbHolder)});
        return l ? document.getElementById(l.htmlFor).checked : null; })()`);
      // Второй разбор владельца 2026-12-19 (п. 1, изменённое ожидание): порог — только у колонки таблицы; на телефоне (карточки) держатель — по умолчанию
      const wide = width >= 1540 || width < 768;
      assert.ok(seen.headers.includes(p.columns.bbHolder) === wide && holderBox === wide && !seen.headers.includes(p.columns.ceiling),
        `${width}: the holder ${wide ? 'by default' : 'behind Columns, unticked'}, the maximum price behind Columns — ${seen.headers.join(' | ')} (box ${holderBox})`);
      assert.deepEqual(seen.first, [{ text: p.noPriceYet, mono: false }, { text: p.notSet, mono: false }], `${width}: empty values are words in the body font`);
      assert.deepEqual(seen.debug, [], `${width}: no debug placeholder in the table`);
      if (width >= 1440) {
        // Шаг R3b (изменённое ожидание, решение владельца — вариант а): вместо «таблица помещается» — деньги на виду, остальное под закреплёнными
        assert.ok(await b.evaluate<boolean>(MONEY_IN_VIEW), `${width}: price, floor and margin stay in view, left of the pinned columns`);
      } else {
        assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), '375: no sideways scroll');
      }
    }
  } finally {
    productsPatch = null;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 149 (#27, Р-254): страница «Bounds and price floor» — сверху «At a glance» (пол, текущая цена, статус, максимум) и рамки канала двумя
 * колонками на 1440; расчёт пола свёрнут, но его составляющие — на странице; нажатие раскрывает; на 375 — одна колонка без бокового прокрута
 */
test('step 149 (#27): the floor page leads with the floor, the current price and the status; the calculation is folded but on the page; two columns at 1440, one at 375', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const t = en.ui.bounds;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
  await settled(b, 'offers');
  const page = await b.evaluate<string>(`document.querySelector('table.products tbody tr a.secondary-link').getAttribute('href')`);
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${width}: offers`);
      await b.evaluate(`(location.hash = ${JSON.stringify(page)}, true)`);
      await settled(b, `${width}: floor page`);
      await waitFor(b, `!!document.querySelector('.floor-glance')`, `${width}: the glance card`);
      const seen = await b.evaluate<{ first: string; labels: string[]; open: boolean; inPanel: string[]; sameRow: boolean }>(`(() => {
        const glance = document.querySelector('.floor-glance'); const channel = document.querySelector('.floor-top > .channel-bounds'); const calc = document.querySelector('details.calc');
        const first = [...document.querySelectorAll('.world-content section > .card, .world-content section > .floor-top, .world-content section > details')][0];
        return { first: first ? first.className : '', labels: [...glance.querySelectorAll('dt')].map((x) => x.textContent.trim()), open: calc.open,
          inPanel: [...calc.querySelectorAll('h3')].map((h) => h.textContent.trim()),
          sameRow: Math.abs(glance.getBoundingClientRect().top - channel.getBoundingClientRect().top) < 2 }; })()`);
      assert.equal(seen.first, 'floor-top', `${width}: the glance row comes first`);
      assert.deepEqual(seen.labels, [en.ui.products.columns.current, en.ui.products.columns.status, t.maxPrice], `${width}: price, status, maximum at a glance`);
      assert.equal(seen.open, false, `${width}: a normal floor keeps the calculation folded`);
      assert.ok([t.minPrice, t.minMargin, t.costAndFees, t.calculator].every((h) => seen.inPanel.includes(h)), `${width}: every floor component stays on the page — ${seen.inPanel.join(' | ')}`);
      // Геометрия ряда — в сообщении: колонки сетки, верх и отступ каждой карточки
      const geo = await b.evaluate<string>(`(() => { const top = document.querySelector('.floor-top'); return getComputedStyle(top).gridTemplateColumns + ' | ' + [...top.children].map((c) => c.className + '@' + Math.round(c.getBoundingClientRect().top) + ' mt=' + getComputedStyle(c).marginTop).join(' ; '); })()`);
      assert.equal(seen.sameRow, width === 1440, `${width}: ${width === 1440 ? 'two columns' : 'one column'} — ${geo}`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
      await b.evaluate(`(document.querySelector('details.calc > summary').click(), true)`);
      await waitFor(b, `document.querySelector('details.calc').open`, `${width}: a click opens the calculation`);
    }
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 153 (#29, Р-254): одна вспомогательная фраза не стоит на экране дважды. Фраза — предложение из шести и больше слов (числа и время
 * маскируются, как в правиле строк таблиц шага 96.1) в абзаце, пункте списка или подписи поля вне таблиц, меню и строки состояния; скрытая
 * часть вступления («Learn more») — тоже на экране. Таблицы держит своё правило шага 96.1. Не считаются: краткий вид квитанции
 * (`.receipt-summary`, шаг 147: четыре строки — сводки станций доказательств по построению, принято владельцем) и последствие карточки
 * (`.consequence`: число предложений своей карточки остановки — данные карточки, как ячейка таблицы)
 */
const REPEATED_HELP = `(() => {
  const norm = (t) => t.trim().replace(/\\s+/g, ' ').replace(/\\d+([.,:]\\d+)*/g, '#');
  const words = (t) => t.split(' ').filter((w) => /\\p{L}{2,}/u.test(w) && !w.includes('#')).length;
  const sentences = (t) => t.split(/(?<=[.!?])\\s+/).map(norm).filter((x) => words(x) >= 6);
  const els = [...document.querySelectorAll('.world-content p, .world-content li, .world-content dd')]
    .filter((e) => !e.closest('table, nav, .status-line, .receipt-summary, .consequence') && !e.classList.contains('consequence') && !e.querySelector('p, li, dd'));
  const seen = new Map();
  for (const e of els) for (const x of new Set(sentences(e.textContent))) seen.set(x, (seen.get(x) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([x, n]) => '×' + n + ' «' + x.slice(0, 110) + '»');
})()`;

/**
 * Шаг 153 (#29, UX-16): раскрытое «Learn more» добавляет, а не повторяет. У вступления (`Intro`) скрытая часть не повторяет первую фразу;
 * у плашки (`Banner`) подробности не повторяют суть — ни целиком, ни фразой из шести и больше слов. Плашки раскрываются нажатием
 */
const LEARN_MORE_REPEATS = `(async () => {
  const norm = (t) => t.trim().replace(/\\s+/g, ' ').replace(/\\d+([.,:]\\d+)*/g, '#').toLowerCase();
  const words = (t) => t.split(' ').filter((w) => /\\p{L}{2,}/u.test(w) && !w.includes('#')).length;
  const sentences = (t) => t.split(/(?<=[.!?])\\s+/).map(norm).filter((x) => words(x) >= 6);
  const out = [];
  // Шаг 154: каждая подсказка с «Learn more» (\`Help\`, у вступления — тоже), а не только вступления экранов
  for (const intro of document.querySelectorAll('.world-content p.has-more')) {
    const hidden = intro.querySelector('span');
    if (!hidden) continue;
    const first = norm(intro.firstChild ? intro.firstChild.textContent : '');
    const rest = norm(hidden.textContent);
    if (first && rest.includes(first.replace(/[.!?]$/, ''))) out.push('intro repeats «' + first.slice(0, 80) + '»');
    for (const x of sentences(hidden.textContent)) if (x === first) out.push('intro repeats «' + x.slice(0, 80) + '»');
  }
  for (const banner of document.querySelectorAll('.world-content .banner')) {
    const button = banner.querySelector(':scope > button.link');
    if (button && button.getAttribute('aria-expanded') === 'false') { button.click(); await new Promise((r) => setTimeout(r, 50)); }
    const summary = banner.querySelector('.banner-summary'); const details = banner.querySelector('.banner-details');
    if (!summary || !details) continue;
    const a = norm(summary.textContent); const b = norm(details.textContent);
    if (a && b.includes(a.replace(/[.!?]$/, ''))) out.push('banner details repeat the summary «' + a.slice(0, 80) + '»');
    const inSummary = new Set(sentences(summary.textContent));
    for (const x of sentences(details.textContent)) if (inSummary.has(x)) out.push('banner details repeat «' + x.slice(0, 80) + '»');
  }
  return [...new Set(out)];
})()`;

const HELP_ROUTES = ['shadow', 'feed', 'feed/decisions', 'strategies', 'costs', 'protections/people', 'protections/rules', 'products', 'products/bulk',
  'inventory', 'channels', 'channels/accounts', 'compliance', 'stop'];

test('step 153 (#29): no helper sentence twice on one screen; an expanded «Learn more» adds, never repeats — every console screen, with positive controls', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const visit = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
    await new Promise((x) => setTimeout(x, 300));
  };
  const found: Record<string, string[]> = {};
  const check = async (route: string) => {
    const f = [...await b.evaluate<string[]>(REPEATED_HELP), ...await b.evaluate<string[]>(LEARN_MORE_REPEATS)];
    if (f.length) found[route] = f;
  };
  for (const route of HELP_ROUTES) { await visit(route); await check(route); }
  await visit('feed/decisions');
  const receipt = await b.evaluate<string | null>(`document.querySelector('.world-content table a.row-link')?.getAttribute('href') ?? null`);
  if (receipt) { await b.evaluate(`(location.hash = ${JSON.stringify(receipt)}, true)`); await settled(b, 'receipt'); await check('decisions/<id>'); }
  await visit('costs');
  const bounds = await b.evaluate<string | null>(`document.querySelector('.world-content table a.row-link')?.getAttribute('href') ?? null`);
  if (bounds) { await b.evaluate(`(location.hash = ${JSON.stringify(bounds)}, true)`); await settled(b, 'bounds page'); await check('bounds/<id>'); }
  await visit('products');
  const competition = await b.evaluate<string | null>(`document.querySelector('.world-content a[href*="/competition/"]')?.getAttribute('href') ?? null`);
  if (competition) { await b.evaluate(`(location.hash = ${JSON.stringify(competition)}, true)`); await settled(b, 'competition'); await check('competition/<id>'); }
  assert.deepEqual(found, {}, 'every helper sentence once per screen; «Learn more» adds');

  // Положительные контроли: тот же абзац дважды и подробности плашки, повторяющие суть, — оба правила краснеют
  await visit('shadow');
  const sentence = 'Every price your strategy computes is checked against your floor first.';
  await b.evaluate(`(document.querySelector('.world-content section').insertAdjacentHTML('beforeend', '<p id="c1">' + ${JSON.stringify(sentence)} + '</p><p id="c2">' + ${JSON.stringify(sentence)} + '</p>'), true)`);
  assert.equal((await b.evaluate<string[]>(REPEATED_HELP)).length, 1, 'control: the same helper sentence twice is found');
  await b.evaluate(`(document.querySelector('.world-content section').insertAdjacentHTML('beforeend', '<div class="banner"><p class="banner-summary">' + ${JSON.stringify(sentence)} + '</p><p class="banner-details">More: ' + ${JSON.stringify(sentence)} + '</p></div>'), true)`);
  assert.ok((await b.evaluate<string[]>(LEARN_MORE_REPEATS)).length > 0, 'control: details repeating the summary are found');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 154 (#29, Р-254): вспомогательный текст — одна фраза на виду, остальное по «Learn more», то же правило, что у вступления экрана с
 * шага 78. Видимая часть подписи поля, подзаголовка раздела, примечания или подвала таблицы вне таблиц — не длиннее 160 знаков или одна
 * фраза. Видимая часть — без скрытого (`[hidden]`) и без кнопки «Learn more». Отказы, ошибки и подсказки кнопок — не подсказки: не судятся
 */
const LONG_HELP = `(() => {
  const out = [];
  for (const e of document.querySelectorAll('.world-content .field-caption:not(.form-hint), .world-content p.section-sub, .world-content p.table-foot, .world-content p.note, .world-content p.subtitle')) {
    // Раскрытое зрителем («Show less») — его выбор, правило о том, что на виду по умолчанию
    if (e.closest('table') || e.querySelector(':scope > button.link[aria-expanded="true"]')) continue;
    const c = e.cloneNode(true);
    for (const x of c.querySelectorAll('[hidden], button')) x.remove();
    const visible = c.textContent.trim().replace(/\\s+/g, ' ');
    if (visible.length > 160 && visible.split(/(?<=[.!?])\\s+(?=\\S)/).length > 1) out.push(e.className + ': «' + visible.slice(0, 90) + '»');
  }
  return out;
})()`;

/**
 * Шаг 175 (QA-A Testing 2.0, этап 4): быстрые правки UX. Offers — компактные строки без выбора плотности, идентификатор в канале виден.
 * Costs & floors — заданный минимум и действующий пол разными колонками; в списке выбора — цвет и идентификатор. Массовая правка: Preview
 * неактивна, пока не выбрано, что менять; Apply неактивна, когда правка ничего не меняет, — обе говорят почему
 */
/**
 * Шаг 176 [Р-256] (этап 3 отчёта «QA-A Testing 2.0», продолжение Р-251): клиентский тенант видит только Amazon US — ни предложений, ни
 * фильтров, ни настроек, ни предупреждений eBay, Walmart и Kaufland: ни на одном экране меню, ни в скрытом «Learn more», ни в подсказке.
 * Подключить можно только amazon.com, и прямой запрос подключения eBay сервер отклоняет. Положительный контроль [Р-94]: тот же пустой мир
 * без флага развёртывания предлагает ebay.com и называет Walmart — правило их видит
 */
/** Экран дождался данных: true — показан, false — ответил ошибкой (сценарный мир в памяти ведёт не все экраны) */
async function loadedOrError(b: Browser): Promise<boolean> {
  await b.waitText(/./);
  for (let i = 0; i < 600; i++) {
    const state = await b.evaluate<{ loading: boolean; error: boolean }>(`({ loading: document.querySelector('.loading') !== null, error: document.querySelector('main .error') !== null })`);
    if (state.error) return false;
    if (!state.loading) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail('the screen kept loading');
}

const OTHER_CHANNELS = /\beBay\b|\bebay\.|\bWalmart\b|\bwalmart\.|Kaufland|kaufland\./i;
const PAGE_WORDS = plainText(`[document.body.textContent, ...[...document.querySelectorAll('[title], [aria-label], [placeholder]')].flatMap((e) => [e.getAttribute('title'), e.getAttribute('aria-label'), e.getAttribute('placeholder')])].filter(Boolean).join(' ')`);

test('step 176 [Р-256]: a client workspace shows Amazon US only — no eBay, Walmart or Kaufland on any screen; only amazon.com can be connected', async () => {
  const b = browser!;
  const before = b.errors().length;
  const skipped: string[] = [];
  const otherOnPage = async () => { const t = await b.evaluate<string>(PAGE_WORDS); const found = OTHER_CHANNELS.exec(t); return found ? `«${found[0]}» in …${t.slice(Math.max(0, found.index - 100), found.index + 60).replace(/\s+/g, ' ')}…` : null; };
  currentApi = clientApi;
  try {
    await b.setViewport(1440, 900);
    for (const worldId of [EMPTY_WORLD_ID, clientAmazonWorldId]) {
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await b.waitText(en.ui.app.worlds);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(worldId)}/products`)}, true)`);
      await settled(b, `client ${worldId}`);
      const links = await b.evaluate<Array<{ text: string; href: string }>>(
        `[...document.querySelectorAll('.nav-group a')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') }))`);
      assert.deepEqual(links.map((l) => l.href.split('/')[3]), MENU_US, `client ${worldId}: the menu of the us profile`);
      for (const l of links) {
        await b.evaluate(`(location.hash = ${JSON.stringify(l.href)}, true)`);
        // Сценарный мир в памяти ведёт не все экраны (тени у него нет — 404): экран с ошибкой назван и пропущен, остальные судятся правилом
        if (worldId === EMPTY_WORLD_ID) await settled(b, `client ${worldId} ${l.text}`);
        else if (!(await loadedOrError(b))) { skipped.push(l.text); continue; }
        assert.equal(await otherOnPage(), null, `client ${worldId}: ${l.text}`);
      }
    }
    // Подключение: только amazon.com, словами; другого канала нет ни кнопкой, ни строкой «ждёт ключей»
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(EMPTY_WORLD_ID)}/channels`)}, true)`);
    await settled(b, 'client connections');
    const connect = await b.evaluate<string[]>(`[...document.querySelectorAll('button')].map((x) => x.textContent.trim()).filter((x) => /^Connect/.test(x))`);
    assert.ok(connect.length > 0 && connect.every((x) => /Amazon/.test(x)), `client: only Amazon can be connected — ${connect.join(' | ')}`);
    assert.ok((await b.evaluate<string>(plainText('document.body.innerText'))).includes('amazon.com'), 'client: amazon.com is offered by name');
  } finally {
    currentApi = euApi;
  }
  // Прямой запрос подключения eBay мимо экрана — отказ сервера, а не скрытая кнопка
  const token = await clientApi({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
  const auth = `Bearer ${(token.body as { accessToken: string }).accessToken}`;
  const ebay = await clientApi({ method: 'POST', url: `/api/worlds/${encodeURIComponent(EMPTY_WORLD_ID)}/connections/start?locale=en`, authorization: auth, body: { channel: 'EBAY', marketplaces: ['EBAY_US'] } });
  assert.deepEqual([ebay.status, (ebay.body as { error?: { code?: string } }).error?.code], [400, 'BAD_MARKETPLACES'], `client: connecting eBay directly is refused — ${JSON.stringify(ebay.body)}`);
  // Контроль: без флага тот же запрос проходит проверку витрин (у пустого мира подключение «недоступно» — 409, но не BAD_MARKETPLACES)
  const usToken = await usApi({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
  const usEbay = await usApi({ method: 'POST', url: `/api/worlds/${encodeURIComponent(EMPTY_WORLD_ID)}/connections/start?locale=en`,
    authorization: `Bearer ${(usToken.body as { accessToken: string }).accessToken}`, body: { channel: 'EBAY', marketplaces: ['EBAY_US'] } });
  assert.notEqual((usEbay.body as { error?: { code?: string } }).error?.code, 'BAD_MARKETPLACES', `without the flag ebay.com is a storefront of the us profile — ${JSON.stringify(usEbay.body)}`);
  // Положительный контроль: без флага развёртывания тот же пустой мир предлагает ebay.com и называет Walmart — правило это видит
  currentApi = usApi;
  try {
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'signed in');
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${encodeURIComponent(EMPTY_WORLD_ID)}/channels`)}, true)`);
    await settled(b, 'all-channels connections');
    assert.ok(await otherOnPage() !== null, 'without the flag the rule sees ebay.com and Walmart');
  } finally {
    currentApi = euApi;
  }
  assert.ok(skipped.length <= 2, `the amazon.com workspace is judged on most screens; skipped: ${skipped.join(', ')}`);
  process.stdout.write(`step 176: screens the scenario workspace does not serve — ${skipped.join(', ') || 'none'}\n`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 177 (#39, уточнение Р-140 2026-11-25): выбор переживает страницы и фильтры — только видимым. Отмеченная строка не пропадает при листании
 * и смене фильтра, счётчик «N selected · M outside current view» говорит, сколько выбранного не видно; «Select all matching» — явное действие с
 * бейджем фильтра; «Review selection» — только выбранное; предпросмотр перечисляет все затрагиваемые, включая выбранное вне фильтра
 */
test('step 177 (#39, Р-140 amended): the selection survives filter changes and is always visible — counter, badge, review, a preview of every offer', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  try {
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
  await settled(b, 'costs');
  const t = en.ui.selection;
  const counter = () => b.evaluate<string>(`document.querySelector('.selection-bar .selection-count')?.textContent.trim() ?? ''`);
  const rows = () => b.evaluate<Array<{ id: string; name: string; picked: boolean }>>(`[...document.querySelectorAll('.costs table.selectable tbody tr')].map((tr) => ({
    id: tr.querySelector('a').getAttribute('href').split('/').pop(), name: tr.querySelector('.unit-title').textContent.trim(), picked: tr.querySelector('td.pick input').checked }))`);
  const clickButton = (text: string) => b.evaluate<boolean>(`(() => { const x = [...document.querySelectorAll('.costs button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)} && !x.disabled); if (!x) return false; x.click(); return true; })()`);
  await waitFor(b, `document.querySelector('.selection-bar .selection-count')?.textContent.trim() === ${JSON.stringify(t.counter(0, 0))}`, 'nothing selected yet');
  const first = (await rows())[0]!;
  await b.evaluate(`(document.querySelectorAll('.costs table.selectable tbody tr td.pick input')[0].click(), true)`);
  await waitFor(b, `document.querySelector('.selection-bar .selection-count').textContent.trim() === ${JSON.stringify(t.counter(1, 0))}`, 'one selected, nothing outside the view');
  // Смена фильтра: другая витрина — выбранное не пропало, оно вне текущего вида, и это сказано числом
  const storefronts = await b.evaluate<Array<{ value: string; label: string }>>(`[...document.querySelector('.costs form.filters select').options].filter((o) => o.value).map((o) => ({ value: o.value, label: o.textContent.trim() }))`);
  const chooseFront = (value: string) => b.evaluate(`(() => { const sel = document.querySelector('.costs form.filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(value)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  // Витрина первой отмеченной строки — по её строке в фильтре: выбирается другая витрина
  await chooseFront(storefronts[0]!.value);
  await waitFor(b, `document.querySelectorAll('.costs table.selectable tbody tr').length > 0`, 'the first storefront');
  const firstFront = (await rows()).some((r) => r.id === first.id) ? storefronts[0]! : storefronts[1]!;
  const front = storefronts.find((x) => x.value !== firstFront.value)!;
  await chooseFront(front.value);
  await waitFor(b, `![...document.querySelectorAll('.costs table.selectable tbody tr a')].some((a) => a.getAttribute('href').endsWith(${JSON.stringify(first.id)})) && document.querySelectorAll('.costs table.selectable tbody tr').length > 0`, 'another storefront');
  await waitFor(b, `document.querySelector('.selection-bar .selection-count').textContent.trim() === ${JSON.stringify(t.counter(1, 1))}`, 'one selected, outside the current view', 10_000);
  const other = { name: front.label };
  // «Select all matching» — явное действие с бейджем фильтра словами
  const matching = (await rows()).length;
  assert.ok(await clickButton(t.selectAllMatching(matching)), `the button «${t.selectAllMatching(matching)}»`);
  await waitFor(b, `document.querySelector('.selection-bar .selection-count').textContent.trim() === ${JSON.stringify(t.counter(1 + matching, 1))}`, 'all matching selected, the first pick still outside the view', 10_000);
  const badge = await b.evaluate<string>(`document.querySelector('.selection-badges li span')?.textContent.trim() ?? ''`);
  assert.equal(badge, t.badge(`${en.ui.products.filters.storefront}${en.colon}${other.name}`), 'the badge names the filter in words');
  assert.ok((await rows()).every((r) => r.picked), 'the matching rows show as selected');
  // «Review selection» — только выбранное: подходящие и отмеченное раньше вне фильтра
  assert.ok(await clickButton(t.review));
  await waitFor(b, `[...document.querySelectorAll('.costs table.selectable tbody tr')].length === ${1 + matching}`, 'review shows the selection');
  const reviewed = await rows();
  assert.ok(reviewed.some((r) => r.id === first.id) && reviewed.every((r) => r.picked), `review: exactly the selected offers — ${reviewed.map((r) => r.name).join(', ')}`);
  assert.ok(await clickButton(t.reviewBack));
  // Предпросмотр перечисляет ВСЕ затрагиваемые — и выбранное вне фильтра
  const e = en.ui.boundsEdit;
  const field = (label: string) => `[...document.querySelectorAll('.bounds-edit .field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(label)})`;
  await b.evaluate(`(() => { const sel = ${field(e.minPrice)}.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'PERCENT'); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.evaluate(`(() => { const i = ${field(e.percentLabel)}.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '-1'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.click(e.plan, '.bounds-edit button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(colorsLive);
  await waitFor(b, `document.querySelector('.bounds-edit section.diff h4')?.textContent.trim() === ${JSON.stringify(t.planAll(1 + matching))}`, 'the preview names every offer of the edit');
  const diffNames = await b.evaluate<string[]>(`[...document.querySelectorAll('.bounds-edit section.diff tbody tr .unit-title')].map((x) => x.textContent.trim())`);
  assert.equal(diffNames.length, 1 + matching, `every affected offer is listed: ${diffNames.join(', ')}`);
  assert.ok(diffNames.includes(first.name), 'including the offer selected outside the current filter');
  await b.click(e.back, '.bounds-edit button');
  assert.ok(await clickButton(t.clear));
  await waitFor(b, `document.querySelector('.selection-bar .selection-count').textContent.trim() === ${JSON.stringify(t.counter(0, 0))}`, 'cleared');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
  } finally {
    currentApi = euApi;
  }
});

/**
 * Шаг 178 (#39, уточнение Р-140): назначение стратегии — на той же модели выбора, что правка границ: фильтры Offers, строка выбора
 * «N selected · M outside current view», выбор переживает смену фильтра, предпросмотр называет все предложения назначения
 */
test('step 178 (#39, Р-140 amended): Strategies — filters, the selection bar and a preview of every offer of the assignment', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/strategies`)}, true)`);
    await settled(b, 'strategies');
    const t = en.ui.selection;
    const count = () => b.evaluate<string>(`document.querySelector('.pick-card .selection-bar .selection-count')?.textContent.trim() ?? ''`);
    const rows = () => b.evaluate<number>(`document.querySelectorAll('.pick-card table.strategy-picks tbody tr').length`);
    await waitFor(b, `/selected/.test(document.querySelector('.pick-card .selection-bar .selection-count')?.textContent ?? '')`, 'the selection bar');
    const total = await rows();
    // Начальный выбор — назначаемые предложения первой страницы, отмеченные явно
    const picked = await b.evaluate<number>(`document.querySelectorAll('.pick-card table.strategy-picks tbody tr td.pick input:checked').length`);
    assert.ok(picked > 0 && picked <= total, `the assignable offers of the first page are ticked: ${picked} of ${total}`);
    await waitFor(b, `document.querySelector('.pick-card .selection-bar .selection-count').textContent.trim() === ${JSON.stringify(t.counter(picked, 0))}`, 'the counter says how many', 10_000);
    // Смена витрины: выбор остался, часть его — вне текущего вида
    const value = await b.evaluate<string>(`[...document.querySelector('.pick-card form.filters select').options].filter((o) => o.value)[0].value`);
    await b.evaluate(`(() => { const sel = document.querySelector('.pick-card form.filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(value)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(b, `document.querySelectorAll('.pick-card table.strategy-picks tbody tr').length < ${total}`, 'the filtered list');
    const shown = await rows();
    await waitFor(b, `(() => { const m = /^(\\d+) selected · (\\d+) outside current view$/.exec(document.querySelector('.pick-card .selection-bar .selection-count').textContent.trim()); return m !== null && Number(m[1]) === ${picked} && Number(m[2]) > 0; })()`,
      'the selection is kept and partly outside the view', 10_000);
    assert.ok(shown > 0, 'the storefront has offers');
    // Предпросмотр — все предложения выбора, страницами; у черновика — имя
    await b.evaluate(`(() => { const f = [...document.querySelectorAll('.field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(en.ui.strategies.name)});
      const i = f.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Smoke 178'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await new Promise((x) => setTimeout(x, 200));
    await b.click(en.ui.strategies.preview, '.pick-card button');
    await new Promise((x) => setTimeout(x, 300));
    await runPendingJobs(colorsLive);
    await waitFor(b, `document.querySelector('section.preview h4')?.textContent.trim() === ${JSON.stringify(t.planAll(picked))}`, 'the preview names every offer of the assignment', 20_000);
    assert.ok(/^\S/.test(await count()), 'the counter stays');
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 179 (#39): массовые операции с Offers — галочки строк, строка выбора и переход в правку границ или назначение стратегии с ЭТИМ выбором;
 * импорт цвета — свёрнутым разделом «More imports» (ссылка на него открывает раздел)
 */
test('step 179 (#39): Offers hands its selection to the bounds edit and to the strategy assignment; the color import is folded under «More imports»', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const t = en.ui.selection;
    const offers = async () => {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, 'offers');
      await waitFor(b, `document.querySelectorAll('table.products tbody tr td.pick input.row-check').length > 1`, 'row checkboxes on Offers');
    };
    await offers();
    const ids = await b.evaluate<number>(`[...document.querySelectorAll('table.products tbody tr td.pick input.row-check')].slice(0, 2).map((x) => x.click()).length`);
    await waitFor(b, `document.querySelector('.offers-selection .selection-count').textContent.trim() === ${JSON.stringify(t.counter(2, 0))}`, 'two selected on Offers', 10_000);
    assert.equal(ids, 2);
    // В правку границ — с этим выбором
    assert.ok(await b.evaluate<boolean>(`(() => { const x = [...document.querySelectorAll('.offers-selection button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.toBounds)}); if (!x || x.disabled) return false; x.click(); return true; })()`), t.toBounds);
    await waitFor(b, `location.hash.includes('/costs')`, 'Costs & floors');
    await waitFor(b, `document.querySelector('.costs .selection-bar .selection-count')?.textContent.trim() === ${JSON.stringify(t.counter(2, 0))}`, 'the bounds edit has the same selection', 10_000);
    assert.equal(await b.evaluate<number>(`document.querySelectorAll('.costs table.selectable tbody tr td.pick input:checked').length`), 2, 'the two offers are ticked');
    // В назначение стратегии — с новым выбором
    await offers();
    await b.evaluate(`([...document.querySelectorAll('table.products tbody tr td.pick input.row-check')].slice(0, 3).forEach((x) => x.click()), true)`);
    await waitFor(b, `document.querySelector('.offers-selection .selection-count').textContent.trim() === ${JSON.stringify(t.counter(3, 0))}`, 'three selected on Offers', 10_000);
    assert.ok(await b.evaluate<boolean>(`(() => { const x = [...document.querySelectorAll('.offers-selection button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.toStrategy)}); if (!x || x.disabled) return false; x.click(); return true; })()`), t.toStrategy);
    await waitFor(b, `location.hash.includes('/strategies')`, 'Strategies');
    await waitFor(b, `document.querySelector('.pick-card .selection-bar .selection-count')?.textContent.trim() === ${JSON.stringify(t.counter(3, 0))}`, 'the assignment has the same selection', 10_000);
    // Импорт цвета — свёрнут; ссылка «details» открывает раздел
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products/bulk`)}, true)`);
    await settled(b, 'bulk operations');
    assert.equal(await b.evaluate<boolean>(`document.querySelector('details.more-imports').open`), false, 'the color import is folded');
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products/bulk/details`)}, true)`);
    await settled(b, 'bulk operations, details');
    await waitFor(b, `document.querySelector('details.more-imports')?.open === true`, 'the link opens the color import');
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 180 (#38): боковина сворачивается до иконок на широком экране и разворачивается обратно; выбор помнит браузер. Подписи пунктов меню
 * остаются доступными именами ссылок; на узком экране — прежняя выдвижная панель, кнопки сворачивания нет
 */
test('step 180 (#38): the navigation folds to icons and back on a wide screen, the browser remembers it; a phone keeps the drawer', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  await b.evaluate(`(localStorage.removeItem('repracer.nav'), true)`);
  const width = () => b.evaluate<number>(`Math.round(document.querySelector('.sidebar').getBoundingClientRect().width)`);
  const wide = await width();
  const names = () => b.evaluate<string[]>(`[...document.querySelectorAll('.nav-group a')].map((a) => a.textContent.trim())`);
  const shown = await names();
  await b.click(en.ui.app.collapseNav, 'button.nav-collapse');
  await waitFor(b, `document.querySelector('.world-layout').classList.contains('nav-collapsed')`, 'the navigation is folded');
  const narrow = await width();
  assert.ok(narrow < 80 && narrow < wide, `the folded navigation is icons only: ${narrow}px (was ${wide}px)`);
  assert.deepEqual(await names(), shown, 'the menu items keep their names for screen readers');
  assert.ok(await b.evaluate<boolean>(`[...document.querySelectorAll('.nav-group a .nav-label')].every((x) => x.getBoundingClientRect().width <= 1)`), 'the labels are hidden on screen');
  assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), 'no sideways scroll');
  // Уход на список пространств и возврат: экран пространства собирается заново и берёт выбор из хранилища браузера
  const here = await b.evaluate<string>('location.hash');
  await b.evaluate(`(location.hash = '#/workspaces', true)`);
  await waitFor(b, `document.querySelector('.world-layout') === null`, 'the workspace list');
  await b.evaluate(`(location.hash = ${JSON.stringify(here)}, true)`);
  await waitFor(b, `document.querySelector('.world-layout') !== null`, 'back in the workspace');
  await settled(b, 'back in the workspace');
  assert.equal(await b.evaluate<string | null>(`localStorage.getItem('repracer.nav')`), 'collapsed', 'the choice is kept by the browser');
  assert.ok(await b.evaluate<boolean>(`document.querySelector('.world-layout').classList.contains('nav-collapsed')`), 'the browser remembers the folded navigation');
  await b.click(en.ui.app.expandNav, 'button.nav-collapse');
  await waitFor(b, `!document.querySelector('.world-layout').classList.contains('nav-collapsed')`, 'unfolded');
  assert.equal(await width(), wide, 'back to the full navigation');
  // Шаг 183 (найдено смоуком шага 183): состояние боковины стояло после раннего «пространство не найдено» — переход из пространства по
  // адресу несуществующего ронял страницу («Rendered fewer hooks than expected»), теперь — карточка «не найдено»
  await b.evaluate(`(location.hash = '#/w/no-such-workspace/products', true)`);
  await b.waitText(en.ui.app.worldNotFoundTitle);
  assert.deepEqual(b.errors().slice(before), [], 'a missing workspace opened from inside a workspace shows «not found», not a crash');
  await b.evaluate(`(location.hash = ${JSON.stringify(here)}, true)`);
  await waitFor(b, `document.querySelector('.world-layout') !== null`, 'back in the workspace after «not found»');
  // Телефон: выдвижная панель, кнопки сворачивания нет
  await b.setViewport(375, 812);
  assert.equal(await b.evaluate<string>(`getComputedStyle(document.querySelector('button.nav-collapse')).display`), 'none', 'no fold button on a phone');
  await b.setViewport(1440, 900);
  await b.evaluate(`(localStorage.removeItem('repracer.nav'), true)`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 181 (#38): фильтры переживают навигацию. Offers: выборка — в адресе (`products/filter/…`), уход на другой экран и «назад» возвращают её,
 * пункт меню Offers открывает ту же выборку (память вкладки); ссылка с явной выборкой важнее запомненной. Price changes: период — тот же
 */
test('step 181 (#38): filters survive navigation — Offers keeps its filter in the address and in the tab, Price changes keeps its search', async () => {
  const b = browser!;
  const before = b.errors().length;
  /**
   * Красная ночь 2026-11-28 (Issue #41): пока идёт ответ с фильтром, Offers показывает скелет без строк, и ожидание «строк меньше, чем
   * было» сходилось на нуле — в `filtered` попадал 0, а после возврата пунктом меню строк было N. Ответ с фильтром здесь всегда приходит
   * позже: гонка постоянна, и тест обязан ждать загруженную таблицу
   */
  currentApi = (req) => (/\/products\?/.test(req.url) && /storefront=/.test(req.url) ? new Promise((r) => setTimeout(r, 800)).then(() => colorsApi(req)) : colorsApi(req));
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (path: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${path}`)}, true)`); await settled(b, path); };
    await go('products');
    const all = await b.evaluate<number>(`document.querySelectorAll('table.products tbody tr').length`);
    const value = await b.evaluate<string>(`[...document.querySelector('form.filters select').options].filter((o) => o.value)[0].value`);
    await b.evaluate(`(() => { const sel = document.querySelector('form.filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(value)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    // строки считаются у загруженной таблицы: пока идёт ответ, на месте таблицы — скелет без строк
    await waitFor(b, `document.querySelector('.loading') === null && document.querySelectorAll('table.products tbody tr').length > 0 && document.querySelectorAll('table.products tbody tr').length < ${all}`, 'the filtered offers');
    const filtered = await b.evaluate<number>(`document.querySelectorAll('table.products tbody tr').length`);
    // Адрес несёт выборку
    // Часть адреса — параметры выборки, закодированные ещё раз как часть пути: маршрут раскодирует её, выборка — свои параметры
    await waitFor(b, `location.hash.includes('/products/filter/') && decodeURIComponent(decodeURIComponent(location.hash)).includes(${JSON.stringify(`storefront=${value}`)})`, 'the filter is in the address');
    const address = await b.evaluate<string>('location.hash');
    // Уход на другой экран и возврат пунктом меню — та же выборка (память вкладки)
    await go('costs');
    await go('products');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length === ${filtered}`, 'the menu brings the same filter back');
    assert.equal(await b.evaluate<string>(`document.querySelector('form.filters select').value`), value, 'the storefront filter is still chosen');
    // Ссылка с выборкой открывает её и в «чистой» вкладке
    await b.evaluate(`(sessionStorage.clear(), true)`);
    await go('stop');
    await b.evaluate(`(location.hash = ${JSON.stringify(address)}, true)`);
    await settled(b, 'link with a filter');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length === ${filtered}`, 'the address carries the filter');
    // Price changes: поиск журнала переживает уход и возврат (период и фильтры журналов — та же память вкладки)
    await go('feed');
    await b.evaluate(`(() => { const i = document.querySelector('.world-content input[type=search]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Wall'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await new Promise((x) => setTimeout(x, 500));
    await go('stop');
    await go('feed');
    assert.equal(await b.evaluate<string>(`document.querySelector('.world-content input[type=search]').value`), 'Wall', 'Price changes keeps its search after navigation');
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 182 (#38): шапка широкой таблицы остаётся на экране. Таблица помещается в рамку — шапка держится под верхней панелью при прокрутке
 * страницы; шире рамки — рамка не выше окна, строки листаются в ней, шапка — у её верхнего края, первая колонка закреплена. «Maximize the
 * table» отдаёт таблице ширину окна (боковина — иконками, предел ширины снят); фильтры и строка состояния остаются; выбор помнит браузер
 */
test('step 182 (#38): the header of a wide table stays on screen; «Maximize the table» gives it the window width and the browser remembers it', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Снимки до и после (Р-254) — только при REPRACER_SMOKE_SHOTS (каталог), как у шага 109
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  const shot = async (name: string) => {
    if (!shots) return;
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(shots, { recursive: true });
    writeFileSync(`${shots}/${name}.jpg`, await b.screenshot());
  };
  currentApi = colorsApi;
  try {
    await b.setViewport(1440, 500);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (path: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${path}`)}, true)`); await settled(b, path); };
    await b.evaluate(`(Object.keys(localStorage).filter((k) => k.startsWith('repracer.table-max:')).forEach((k) => localStorage.removeItem(k)), true)`);
    // (1) Таблица в своей рамке: страница прокручена ниже начала таблицы — шапка стоит под верхней панелью
    // Страница прокручивается так, чтобы шапка без закрепления ушла выше края верхней панели на `shift` (строки таблицы при этом ещё на экране):
    // закреплённая шапка стоит у края, незакреплённая — на `shift` выше. Прокрутка, которой не случилось (страница коротка), — не проверка
    // Шаг 189 (#27, пункт 17): у таблицы выбора над шапкой держится строка выбора — шапка стоит под ней, а не под верхней панелью
    const stuck = (table: string) => b.evaluate<{ th: number; bar: number; rows: number; shift: number; missed: number } | null>(`(() => {
      const t = document.querySelector(${JSON.stringify(table)}); if (!t) return null;
      const th = t.querySelector('thead th'), top = document.querySelector('.topbar').getBoundingClientRect().bottom;
      const line = t.closest('.selection-scope')?.querySelector(':scope > .selection-sticky');
      const pinned = !!line && getComputedStyle(line).position === 'sticky';
      // короткой странице (журнал из двух строк) есть куда прокрутиться: отступ под страницей таблицу не сдвигает
      document.body.style.paddingBottom = window.innerHeight + 'px';
      window.scrollTo(0, 0);
      const shift = Math.round(Math.max(20, Math.min(200, t.getBoundingClientRect().height - 2 * th.offsetHeight)));
      const want = th.getBoundingClientRect().top - top - (pinned ? line.offsetHeight : 0) + shift;
      window.scrollTo(0, want);
      const bar = pinned ? line.getBoundingClientRect().bottom : top;
      const out = { th: Math.round(th.getBoundingClientRect().top), bar: Math.round(bar), rows: t.querySelectorAll('tbody tr').length, shift, missed: Math.round(want - window.scrollY) };
      document.body.style.paddingBottom = '';
      return out;
    })()`);
    const checked: string[] = [];
    for (const [screen, table] of [['products', 'table.products'], ['costs', '.costs table'], ['feed', 'table.feed'], ['feed/decisions', '.journal-table table, section table.clickable-rows']] as const) {
      await go(screen);
      if (screen === 'products') await shot('offers-1440-top');
      const s = await stuck(table);
      if (s) await shot(`${screen.replace('/', '-')}-1440-scrolled`);
      if (!s || s.rows < 2) continue;
      assert.ok(Math.abs(s.missed) <= 1, `${screen}: the page scrolled far enough to test the header — ${JSON.stringify(s)}`);
      assert.ok(Math.abs(s.th - s.bar) <= 1, `${screen}: the table header stays under the top bar (or the pinned selection line) while the page scrolls — header at ${s.th}px, the bar above ends at ${s.bar}px`);
      checked.push(screen);
    }
    assert.ok(checked.includes('products') && checked.includes('costs'), `the rule saw Offers and Costs & floors: ${checked.join(', ')}`);
    // Price changes: у мира цветов журнал пуст — записи и решения смотрятся на смоук-мире с неделей тени
    currentApi = euApi;
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'smoke world');
    const smokeWorld = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    // Записей в канал у смоук-мира одна (он в тени), решений — неделя: шапку держит общая рамка обоих видов журнала
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${smokeWorld}/feed/decisions`)}, true)`);
    await settled(b, 'feed/decisions');
    const decisions = await stuck('.journal-table table.clickable-rows, section > .table-wrap > table.clickable-rows');
    assert.ok(decisions && decisions.rows >= 2 && Math.abs(decisions.missed) <= 1, `Price changes · All decisions: the page scrolled far enough to test the header — ${JSON.stringify(decisions)}`);
    assert.ok(Math.abs(decisions.th - decisions.bar) <= 1, `Price changes: the table header stays under the top bar while the page scrolls — header at ${decisions.th}px, top bar ends at ${decisions.bar}px`);
    assert.ok(await b.evaluate<boolean>(`!!document.querySelector('table.clickable-rows').closest('.table-wrap').querySelector('button.table-max')`), 'Price changes has «Maximize the table»');
    currentApi = colorsApi;
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'back in the colours workspace');

    // (2) Таблица шире рамки: на 1012 со всеми колонками Offers — прокрутка вбок, первая колонка закреплена, шапка на экране (R6e: листает страница)
    await b.setViewport(1012, 700);
    await go('products');
    // Шаг R5.2 (вариант 2): на 1012 держатель Buy Box по умолчанию скрыт, и первая включённая колонка Buy Box перезапрашивает экран —
    // колонки включаются по одной, с ожиданием экрана; прежний выбор колонок — вернуть после части (2)
    const viewBefore = await b.evaluate<string | null>(`localStorage.getItem('repracer.products.view')`);
    for (let i = 0; i < 20; i++) {
      await waitFor(b, `!!document.querySelector('details.column-picker') && !!document.querySelector('table.products')`, 'Offers with Columns');
      const more = await b.evaluate<boolean>(`(() => { const x = [...document.querySelectorAll('details.column-picker input[type=checkbox]')].find((x) => !x.checked); if (!x) return false; x.click(); return true; })()`);
      if (!more) break;
      await settled(b, 'one more column');
    }
    await waitFor(b, `(() => { const w = document.querySelector('table.products').closest('.table-wrap'); return w.querySelector('table').scrollWidth > w.clientWidth + 1; })()`, 'Offers wider than its frame');
    // Шаг R6e (решение владельца 2026-12-20; изменённое ожидание): рамка Offers шире таблицы-окна больше не листается сама по вертикали —
    // строки листает страница, рамка — только вбок; шапка держится под строкой выбора (было: рамка не выше окна, шапка у её края)
    await b.evaluate(`(() => { const wrap = document.querySelector('table.products').closest('.table-wrap');
      wrap.scrollIntoView({ block: 'start' }); window.scrollBy(0, 300); wrap.scrollLeft = 200; return true; })()`);
    // Шапку сдвигает обработчик прокрутки страницы — замер в следующем кадре, как его видит человек
    await new Promise((r) => setTimeout(r, 200));
    const inFrame = await b.evaluate<{ innerV: number; tableTop: number; th: number; under: number; offer: number; pick: number; pickRight: number; left: number; num: number; numRight: number }>(`(() => {
      const wrap = document.querySelector('table.products').closest('.table-wrap');
      const box = wrap.getBoundingClientRect();
      const sticky = wrap.closest('.selection-scope')?.querySelector(':scope > .selection-sticky');
      return { innerV: wrap.scrollHeight - wrap.clientHeight, tableTop: Math.round(wrap.querySelector('table.products').getBoundingClientRect().top),
        th: Math.round(wrap.querySelector('thead th').getBoundingClientRect().top),
        under: Math.round((sticky ?? document.querySelector('.topbar')).getBoundingClientRect().bottom),
        // Шаг 198 (#20): у края — колонка выбора, предложение закреплено сразу за ней
        offer: Math.round(wrap.querySelector('tbody td.offer').getBoundingClientRect().left), pick: Math.round(wrap.querySelector('tbody td.pick')?.getBoundingClientRect().left ?? NaN),
        pickRight: Math.round(wrap.querySelector('tbody td.pick')?.getBoundingClientRect().right ?? NaN), left: Math.round(box.left + wrap.clientLeft),
        // Шаг 199 (#12): «все колонки» включают и номер строки — он у края, выбор сразу за ним
        num: Math.round(wrap.querySelector('tbody td.row-number')?.getBoundingClientRect().left ?? NaN), numRight: Math.round(wrap.querySelector('tbody td.row-number')?.getBoundingClientRect().right ?? NaN) };
    })()`);
    await shot('offers-1012-all-columns-frame-scrolled');
    assert.ok(inFrame.innerV <= 1, `the frame of a table wider than it does not scroll by itself — the page scrolls the rows (R6e): ${JSON.stringify(inFrame)}`);
    assert.ok(inFrame.tableTop < inFrame.under && Math.abs(inFrame.th - inFrame.under) <= 1, `the header holds under the selection line while the page scrolls (R6e): ${JSON.stringify(inFrame)}`);
    assert.ok(Math.abs(inFrame.num - inFrame.left) <= 1 && Math.abs(inFrame.pick - inFrame.numRight) <= 1 && Math.abs(inFrame.offer - inFrame.pickRight) <= 1,
      `the row number, selection and offer columns stay pinned side by side while the frame scrolls sideways: ${JSON.stringify(inFrame)}`);
    await b.evaluate(`(${viewBefore === null ? `localStorage.removeItem('repracer.products.view')` : `localStorage.setItem('repracer.products.view', ${JSON.stringify(viewBefore)})`}, true)`);
    await go('costs');

    // (3) «Maximize the table»: ширина окна; фильтры и строка состояния — на месте; выбор помнит браузер, у другого экрана — свой вид
    await b.setViewport(1440, 900);
    await go('products');
    const layout = () => b.evaluate<{ sidebar: number; wrap: number; filters: boolean; status: boolean; pressed: string | null; fold: string }>(`(() => ({
      sidebar: Math.round(document.querySelector('.sidebar').getBoundingClientRect().width), wrap: Math.round(document.querySelector('.table-wrap').getBoundingClientRect().width),
      filters: !!document.querySelector('form.filters')?.checkVisibility(), status: !!document.querySelector('.status-line')?.checkVisibility(),
      pressed: document.querySelector('button.table-max')?.getAttribute('aria-pressed') ?? null, fold: getComputedStyle(document.querySelector('button.nav-collapse')).display }))()`);
    const normal = await layout();
    assert.equal(normal.pressed, 'false', 'Offers has the «Maximize the table» button');
    await b.click(en.ui.app.maximizeTable, 'button.table-max');
    await waitFor(b, `!!document.querySelector('.table-wrap.maximized')`, 'the table is maximized');
    const max = await layout();
    await b.evaluate('(window.scrollTo(0, 0), true)');
    await shot('offers-1440-maximized-light');
    await b.setColorScheme('dark');
    await shot('offers-1440-maximized-dark');
    await b.setColorScheme(null);
    assert.ok(max.sidebar < 80 && max.wrap > normal.wrap + 150, `the maximized table takes the window width: frame ${normal.wrap} → ${max.wrap}px, menu ${normal.sidebar} → ${max.sidebar}px`);
    assert.deepEqual([max.filters, max.status, max.pressed, max.fold], [true, true, 'true', 'none'], 'filters and the status line stay; the button says it is pressed; the menu fold button waits');
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), 'no sideways page scroll');
    assert.ok(await b.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(`button.table-max[aria-label="${en.ui.app.restoreTable}"]`)})`), 'the button now restores the table');
    assert.equal(await b.evaluate<string | null>(`localStorage.getItem('repracer.table-max:products')`), 'on', 'the browser keeps the choice');
    await go('costs');
    assert.ok((await layout()).sidebar > 150, 'another screen opens in its own layout — the full menu');
    await go('products');
    await waitFor(b, `!!document.querySelector('.table-wrap.maximized')`, 'back on Offers — maximized again');
    await b.click(en.ui.app.restoreTable, 'button.table-max');
    await waitFor(b, `!document.querySelector('.table-wrap.maximized')`, 'restored');
    assert.deepEqual([(await layout()).sidebar, (await layout()).wrap], [normal.sidebar, normal.wrap], 'restored to the normal layout');
    assert.equal(await b.evaluate<string | null>(`localStorage.getItem('repracer.table-max:products')`), null, 'the choice is cleared');
    // Телефон: кнопки нет — содержимое и так во всю ширину
    await b.setViewport(375, 812);
    await b.evaluate('(window.scrollTo(0, 0), true)');
    await shot('offers-375');
    assert.equal(await b.evaluate<string>(`getComputedStyle(document.querySelector('button.table-max')).display`), 'none', 'no maximize button on a phone');
    await b.setViewport(1440, 900);
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 183 (#38): ширина колонок меняется и запоминается. Ручка у правого края шапки колонки (от 1012 px): мышью, ← и → по 16 px,
 * End — наибольшая, двойной щелчок — по умолчанию; «Reset column widths» — все; память — браузера по таблице. Широкая таблица листается в рамке
 */
test('step 183 (#38): columns resize by mouse and keyboard, the browser remembers the widths, «Reset column widths» restores them', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Снимки до и после (Р-254) — только при REPRACER_SMOKE_SHOTS (каталог), как у шагов 109 и 182
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  const shot = async (name: string) => {
    if (!shots) return;
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(shots, { recursive: true });
    writeFileSync(`${shots}/${name}.jpg`, await b.screenshot());
  };
  currentApi = colorsApi;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (path: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${path}`)}, true)`); await settled(b, path); };
    await b.evaluate(`(Object.keys(localStorage).filter((k) => k.startsWith('repracer.table-widths:')).forEach((k) => localStorage.removeItem(k)), true)`);
    await go('products');
    await shot('offers-1440-header');
    // Ручка — у каждой колонки с подписью, с доступным именем; у колонки действий её нет (шаг 188: у неё подпись «Actions», закреплённая колонка)
    const handles = await b.evaluate<{ labelled: number; handles: string[] }>(`(() => {
      const heads = [...document.querySelectorAll('table.products thead th')];
      // Шаг 198 (#20): колонка выбора — узкая, своей ширины; её подпись только для чтения с экрана, ручки у неё нет
      // Шаг 199 (#12): номер строки «#» — тоже узкая колонка своей ширины, без ручки
      return { labelled: heads.filter((th) => th.textContent.trim() !== '' && !th.classList.contains('actions-head') && !th.classList.contains('pick') && !th.classList.contains('row-number')).length,
        handles: heads.map((th) => th.querySelector('[role=separator]')?.getAttribute('aria-label')).filter(Boolean) };
    })()`);
    assert.equal(handles.handles.length, handles.labelled, `every labelled Offers column has a resize handle: ${JSON.stringify(handles)}`);
    assert.ok(handles.handles.includes(en.ui.app.resizeColumn(en.ui.products.columns.status)), `the handle is named after its column: ${handles.handles.join(' | ')}`);
    const width = (col: string) => b.evaluate<number>(`Math.round(document.querySelector('table.products thead th[data-col=${col}]').getBoundingClientRect().width)`);
    const grip = (col: string) => b.evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('table.products thead th[data-col=${col}] [role=separator]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    const status0 = await width('status');
    // Мышью: ручка «Status» вправо на 120 px
    const g = await grip('status');
    await b.mouseDrag(g.x, g.y, g.x + 120, g.y);
    await waitFor(b, `Math.round(document.querySelector('table.products thead th[data-col=status]').getBoundingClientRect().width) >= ${status0 + 100}`, 'the Status column is wider');
    const status1 = await width('status');
    await b.mouseMove(g.x + 120, g.y);
    await shot('offers-1440-status-wider');
    assert.ok(Math.abs(status1 - (status0 + 120)) <= 4, `the column follows the mouse: ${status0} → ${status1}px for 120px`);
    const saved = await b.evaluate<Record<string, number>>(`JSON.parse(localStorage.getItem('repracer.table-widths:offers') ?? '{}')`);
    assert.ok(Math.abs((saved.status ?? 0) - status1) <= 4, `the browser keeps the width: ${JSON.stringify(saved)}`);
    assert.ok(await b.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(`button.reset-widths`)})`), '«Reset column widths» appears once a width is set');
    // Возврат на экран — та же ширина
    await go('costs');
    await go('products');
    assert.ok(Math.abs((await width('status')) - status1) <= 2, 'the width survives a return to the screen');
    // Клавиатура: ← дважды — на 32 px уже
    // Нажатия — разными задачами, как у человека: ширину следующего шага ручка меряет на отрисованной таблице
    for (let i = 0; i < 2; i++) {
      await b.evaluate(`(() => { const h = document.querySelector('table.products thead th[data-col=status] [role=separator]'); h.focus();
        h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); return true; })()`);
      await waitFor(b, `Math.abs(Math.round(document.querySelector('table.products thead th[data-col=status]').getBoundingClientRect().width) - ${status1 - 16 * (i + 1)}) <= 2`, `step ${i + 1} by keyboard`);
    }
    await waitFor(b, `Math.abs(Math.round(document.querySelector('table.products thead th[data-col=status]').getBoundingClientRect().width) - ${status1 - 32}) <= 2`, 'two steps narrower by keyboard');
    assert.equal(await b.evaluate<string | null>(`document.querySelector('table.products thead th[data-col=status] [role=separator]').getAttribute('aria-valuenow')`), String(status1 - 32), 'the handle reports its width');
    // Двойной щелчок — колонка по умолчанию
    const d = await grip('status');
    await b.evaluate(`(document.querySelector('table.products thead th[data-col=status] [role=separator]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: ${d.x}, clientY: ${d.y} })), true)`);
    await waitFor(b, `Math.abs(Math.round(document.querySelector('table.products thead th[data-col=status]').getBoundingClientRect().width) - ${status0}) <= 2`, 'double-click: the default width');
    // Широкая таблица — листается в рамке, страница вбок не уезжает
    // End — наибольшая ширина (образец «разделитель окна»): Health во всю ширину предела, таблица перерастает рамку
    await b.evaluate(`(() => { const h = document.querySelector('table.products thead th[data-col=health] [role=separator]'); h.focus();
      h.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); return true; })()`);
    await waitFor(b, `(() => { const w = document.querySelector('table.products').closest('.table-wrap'); return w.querySelector('table').scrollWidth > w.clientWidth + 1; })()`, 'Offers wider than its frame');
    assert.equal(await b.evaluate<string | null>(`document.querySelector('table.products thead th[data-col=health] [role=separator]').getAttribute('aria-valuenow')`), String(640), 'End — the widest column');
    await shot('offers-1440-health-widest');
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), 'the page does not scroll sideways — the table scrolls in its frame');
    assert.ok((await b.evaluate<Record<string, number>>(`JSON.parse(localStorage.getItem('repracer.table-widths:offers') ?? '{}')`)).health !== undefined, 'the Health width is kept');
    // «Reset column widths» — все колонки, память стёрта
    await b.click(en.ui.app.resetColumns, 'button.reset-widths');
    await waitFor(b, `localStorage.getItem('repracer.table-widths:offers') === null`, 'the widths are cleared');
    assert.ok(await b.evaluate<boolean>(`(() => { const w = document.querySelector('table.products').closest('.table-wrap'); return w.querySelector('table').scrollWidth <= w.clientWidth + 1; })()`), 'back to a table that fits its frame');
    // Costs & floors — те же ручки; Price changes — на смоук-мире (у мира цветов журнал пуст)
    await go('costs');
    assert.ok(await b.evaluate<number>(`document.querySelectorAll('.costs table thead th [role=separator]').length`) >= 4, 'Costs & floors has resize handles');
    currentApi = euApi;
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'smoke world');
    const smokeWorld = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    for (const screen of ['feed', 'feed/decisions']) {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${smokeWorld}/${screen}`)}, true)`);
      await settled(b, screen);
      assert.ok(await b.evaluate<number>(`document.querySelectorAll('.journal-table table thead th [role=separator], section > .table-wrap > table thead th [role=separator]').length`) >= 4, `${screen}: Price changes has resize handles`);
    }
    // Телефон: ручек нет
    await b.setViewport(375, 812);
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${smokeWorld}/products`)}, true)`);
    await settled(b, 'phone products');
    assert.equal(await b.evaluate<string>(`getComputedStyle(document.querySelector('table.products thead th [role=separator]')).display`), 'none', 'no resize handles on a phone');
    await b.setViewport(1440, 900);
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 175: Offers rows are compact with the channel ID shown; Costs & floors shows the effective floor and identities in the pick list; Preview and Apply are off without a change', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
  await settled(b, 'offers');
  const offers = await b.evaluate<{ compact: boolean; toggles: number; ids: number; visible: number }>(`(() => {
    const ids = [...document.querySelectorAll('table.products .product-ref .channel-ids')];
    return { compact: document.querySelector('table.products').classList.contains('compact'), toggles: document.querySelectorAll('.view-options > .check-field').length,
      ids: ids.length, visible: ids.filter((x) => getComputedStyle(x).display !== 'none').length }; })()`);
  assert.deepEqual([offers.compact, offers.toggles], [true, 0], 'compact rows are the standard — no density checkbox');
  assert.ok(offers.ids > 0 && offers.visible === offers.ids, `the channel IDs are shown in compact rows: ${JSON.stringify(offers)}`);

  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
  await settled(b, 'costs');
  const costs = await b.evaluate<{ heads: string[]; picks: number; withRef: number }>(`({ heads: [...document.querySelectorAll('.costs table thead th')].map((x) => x.textContent.trim()),
    picks: document.querySelectorAll('.costs table.selectable tbody tr').length, withRef: document.querySelectorAll('.costs table.selectable tbody tr .product-ref').length })`);
  assert.ok(costs.heads.includes(en.ui.bounds.indexColumns.min) && costs.heads.includes(en.ui.products.columns.floor), `the minimum and the effective floor apart: ${costs.heads.join(' | ')}`);
  assert.ok(costs.withRef > 0, `the pick list names offers with their color or channel ID: ${costs.withRef} of ${costs.picks}`);

  const e = en.ui.boundsEdit;
  const button = (text: string) => `[...document.querySelectorAll('.bounds-edit button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)})`;
  // Шаг 177 (#39): выбор — галочкой строки таблицы Costs & floors (прежний список выбора стал этой таблицей)
  await b.evaluate(`(document.querySelectorAll('.costs table.selectable tbody tr td.pick input')[0].click(), true)`);
  await new Promise((x) => setTimeout(x, 200));
  const keep = await b.evaluate<{ disabled: boolean; hint: string }>(`({ disabled: ${button(e.plan)}.disabled, hint: document.querySelector('.bounds-edit .form-hint')?.textContent.trim() ?? '' })`);
  assert.deepEqual(keep, { disabled: true, hint: e.problems.NOTHING_TO_CHANGE }, 'nothing chosen to change — Preview is off and says why');
  // Минимум — тот же, что у предложения: правка ничего не меняет
  const min = await b.evaluate<string>(`document.querySelectorAll('.costs table tbody tr')[0].children[2].textContent.trim()`);
  const field = (label: string) => `[...document.querySelectorAll('.bounds-edit .field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(label)})`;
  await b.evaluate(`(() => { const s = ${field(e.minPrice)}.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'SET'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.evaluate(`(() => { const i = ${field(e.amountLabel)}.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(min.replace(/[^\d.]/g, ''))}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.click(e.plan, '.bounds-edit button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `document.querySelector('.bounds-edit section.diff tbody tr') !== null`, 'the differences are shown');
  const same = await b.evaluate<{ disabled: boolean; hint: string }>(`({ disabled: ${button(e.apply)}.disabled, hint: document.querySelector('.bounds-edit .form-hint')?.textContent.trim() ?? '' })`);
  assert.deepEqual(same, { disabled: true, hint: e.nothingWouldChange }, `the same minimum ${min} — Apply is off and says why`);
  await b.click(e.back, '.bounds-edit button');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 174 (QA-A Testing 2.0, BUG-01, BUG-02, BUG-05): массовая правка границ на Costs & floors. Минимум выше максимума — один отказ словами до
 * задания (было — три плашки «unexpected error (code MIN_ABOVE_MAX)»). После «Done» таблица границ и список выбора показывают
 * новые значения сами, без перезагрузки страницы; то же — у импорта границ на том же экране. Фраза «идёт в фоне» живёт, пока идёт задание:
 * после «Done» на экране одно честное «Successfully updated N offers», а не «в фоне» рядом с «Done»
 */
test('step 174 (BUG-01, BUG-02, BUG-05): Costs & floors — min above max is one refusal in words before any job; after Done the table and the pick list show the new values by themselves; one success line, no «in the background»', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
  await settled(b, 'costs');
  const e = en.ui.boundsEdit;
  const state = await smokeLive.view(STAND_USERS[0] as never) as { state: { scopes: Array<{ writeScopeId: string; externalUnitId: string }> } };
  const target = state.state.scopes[0]!;
  // Строка таблицы границ и пункт списка выбора — одного предложения: оба — из одной страницы списка, в одном порядке
  const at = await b.evaluate<number>(`[...document.querySelectorAll('.costs table tbody tr')].findIndex((tr) => tr.querySelector('a')?.getAttribute('href')?.endsWith(${JSON.stringify(`/bounds/${target.writeScopeId}`)}))`);
  assert.ok(at >= 0, 'the offer is on the first page of the bounds table');
  const read = () => b.evaluate<{ name: string; min: string; max: string; pick: string }>(`(() => {
    const tr = document.querySelectorAll('.costs table tbody tr')[${at}];
    // Шаг 177 (#39): строка выбора — сама строка таблицы; первая колонка — галочка
    return { name: tr.querySelector('.unit-title').textContent.trim(), min: tr.children[2].textContent.trim(), max: tr.children[3].textContent.trim(),
      pick: tr.textContent.replace(/\\s+/g, ' ').trim() }; })()`);
  const was = await read();
  // Смоук-мир общий у тестов файла: границы сдвигаются на цент — соседи (шаг 163 и др.) видят почти прежние числа
  const plusCent = (text: string, otherwise: number) => { const v = Number(/(\d+\.\d{2})/.exec(text)?.[1] ?? NaN); return (Number.isFinite(v) ? v + 0.01 : otherwise).toFixed(2); };
  const amount = plusCent(was.min, 1.11);
  await b.evaluate(`(document.querySelectorAll('.costs table.selectable tbody tr td.pick input')[${at}].click(), true)`);
  const field = (label: string) => `[...document.querySelectorAll('.bounds-edit .field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(label)})`;
  await b.evaluate(`(() => { const s = ${field(e.minPrice)}.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'SET'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  const typeMin = async (value: string) => {
    await b.evaluate(`(() => { const i = ${field(e.amountLabel)}.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await new Promise((x) => setTimeout(x, 200));
  };

  // BUG-02: минимум выше максимума — отказ до задания, ОДНОЙ плашкой: предложение подписью, обе суммы, «ничего не изменено»; ни кода, ни идентификатора
  await typeMin((Number(/(\d+\.\d{2})/.exec(was.max)?.[1] ?? 25) + 50).toFixed(2));
  await b.click(e.plan, '.bounds-edit button');
  await waitFor(b, `document.querySelector('.bounds-edit .error, .costs .error') !== null`, 'the refusal is shown');
  await new Promise((x) => setTimeout(x, 300));
  const refusal = await b.evaluate<{ boxes: number; text: string; jobs: number }>(`(() => { const boxes = [...document.querySelectorAll('.costs .error')];
    return { boxes: boxes.length, text: boxes.map((x) => x.innerText).join(' | '), jobs: document.querySelectorAll('.bounds-edit section.job').length }; })()`);
  assert.equal(refusal.boxes, 1, `one refusal, not three: ${refusal.text}`);
  assert.ok(refusal.text.includes(was.name) && refusal.text.includes(was.max) && refusal.text.includes(en.ui.boundsEdit.problems.nothingChanged), `the offer, the maximum and «nothing changed»: ${refusal.text}`);
  assert.ok(!/MIN_ABOVE_MAX|code |ws-price|_price/.test(refusal.text), `no code, no internal ID: ${refusal.text}`);
  assert.equal(refusal.jobs, 0, 'no job was started for a refusal that is known before');

  await typeMin(amount);
  await b.click(e.plan, '.bounds-edit button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `document.querySelector('.bounds-edit section.diff tbody tr') !== null`, 'the differences are shown');
  const after = await b.evaluate<string>(`document.querySelector('.bounds-edit section.diff tbody tr').children[2].childNodes[0].textContent.trim()`);
  assert.ok(after.includes(amount), `the differences show the new minimum ${amount}: ${after}`);
  await b.click(e.apply, '.bounds-edit button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `[...document.querySelectorAll('.bounds-edit section.job .badge')].some((x) => x.textContent.trim() === ${JSON.stringify(en.ui.jobs.statusLabels.SUCCEEDED)})`, 'the bulk edit is done');
  // Без перезагрузки: таблица и список выбора перечитаны сами
  await waitFor(b, `document.querySelectorAll('.costs table tbody tr')[${at}].children[2].textContent.includes(${JSON.stringify(amount)})`, 'the bounds table shows the new minimum', 5_000);
  assert.ok((await read()).pick.includes(amount), `the pick list shows the new minimum: ${(await read()).pick}`);
  const text = await b.evaluate<string>(`document.querySelector('.bounds-edit').innerText`);
  assert.ok(!text.includes(en.ui.jobs.createdBounds), 'no «in the background» after Done');
  const success = en.ui.jobs.doneBounds(1, 1);
  assert.equal(text.split(success).length - 1, 1, `one success line «${success}»: ${text}`);

  // Импорт границ на том же экране: после применения таблица тоже перечитана
  const t = en.ui.imports;
  const max = plusCent(was.max, 88.88);
  const file = `sku,max_price\n${target.externalUnitId},${max}\n`;
  await b.evaluate(`(() => { const input = document.querySelector('.import-bounds input[type=file]'); const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(file)}], 'bounds-174.csv', { type: 'text/csv' })); input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await waitFor(b, `[...document.querySelectorAll('.import-bounds .file-drop')].some((x) => x.textContent.includes('bounds-174.csv'))`, 'the file is chosen');
  await b.click(t.check, '.import-bounds button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `document.querySelector('.import-bounds .import-check') !== null`, 'the check is shown');
  await b.click(t.apply, '.import-bounds button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `document.querySelectorAll('.costs table tbody tr')[${at}].children[3].textContent.includes(${JSON.stringify(max)})`, 'the bounds table shows the imported maximum', 8_000);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 172 (#34), с шага R2 — второй строкой эталона: без прежнего визита строки визита нет; через два часа часов мира — «since your last visit:
 * N new decisions», ссылкой в журнал решений от прежнего визита, и в журнале ровно N
 */
test('step 172 (#34): Overview — no visit line on the first open; two hours later «since your last visit: N new decisions» opens the journal from that visit with N', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const open = async (what: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
    await settled(b, `${what}: away`);
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/overview`)}, true)`);
    await settled(b, what);
    await waitFor(b, `document.querySelectorAll('a.overview-kpi').length === 4`, what);
    return b.evaluate<{ window: string; visit: string; href: string }>(`({ window: document.querySelector('.overview-window')?.textContent.trim() ?? '',
      visit: document.querySelector('.overview-window a')?.textContent.trim() ?? '', href: document.querySelector('.overview-window a')?.getAttribute('href') ?? '' })`);
  };
  const first = await open('first open');
  // Шаг R2 (эталон): окно — выбранный период; визит — второй частью строки, ссылкой. Смоук-мир — общий у тестов файла: прежний визит мог
  // остаться от другого теста — тогда строка визита уже есть
  assert.match(first.window, /^Last (7 days|24 hours) · from /, first.window);
  smokeLive.clock.advance(2 * 3_600_000);
  const later = await open('two hours later');
  const n = Number(/^since your last visit: (\d+) new decisions?$/.exec(later.visit)?.[1]);
  assert.ok(Number.isInteger(n), `the visit line: «${later.visit}»`);
  assert.ok(decodeURIComponent(later.href).includes('/feed/decisions/since='), `the visit line opens the journal from the visit: ${later.href}`);
  await b.evaluate(`(document.querySelector('.overview-window a').click(), true)`);
  await waitFor(b, `location.hash.includes('/feed/decisions/') && !!document.querySelector('.world-content select')`, 'the visit line opens the decision journal');
  await settled(b, 'journal since the visit');
  const pager = await b.evaluate<string>(`document.querySelector('.world-content .buttons .small')?.textContent.trim() ?? ''`);
  if (n > 0) assert.ok(pager.endsWith(` ${n}`), `the journal holds ${n} decisions: «${pager}»`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 171 (#34, ярус 2; Р-254): Daily Overview — первый пункт меню, заголовок = пункт меню; строка причины открывает журнал решений с фильтром
 * этой причины и тем же окном, и в журнале ровно столько решений, сколько в строке. Раскладка и темы — смоук шага R2
 */
test('step 171 (#34): Overview — the first menu item; a cause row opens the decision journal of that cause and period with the same number', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const first = await b.evaluate<{ text: string; href: string }>(`(() => { const a = document.querySelector('.nav-group a'); return { text: a.textContent.trim(), href: a.getAttribute('href') }; })()`);
  assert.deepEqual([first.text, first.href.split('/')[3]], [en.ui.app.screens.overview, 'overview'], 'Overview is the first menu item');
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/overview`)}, true)`);
  await settled(b, 'overview');
  await waitFor(b, `document.querySelectorAll('a.overview-kpi').length === 4`, 'four cards');
  assert.equal(await b.evaluate<string>(`document.querySelector('.world-content h2').textContent.trim()`), en.ui.app.screens.overview, 'the heading is the menu item');
  const group = await b.evaluate<{ cause: string; count: string; href: string } | null>(`(() => { const li = document.querySelector('.overview-causes li');
    return li ? { cause: li.dataset.cause, count: li.querySelector('.overview-row-count').textContent.trim(), href: li.querySelector('a').getAttribute('href') } : null; })()`);
  assert.ok(group, 'the smoke world has decisions in the period');
  const decisions = Number(/^(\d+) decisions? on /.exec(group.count)?.[1]);
  assert.ok(Number.isInteger(decisions), `the row names its decisions: «${group.count}»`);
  await b.evaluate(`(document.querySelector('.overview-causes li a').click(), true)`);
  await waitFor(b, `location.hash.includes('/feed/decisions/') && !!document.querySelector('.world-content select')`, 'the row opens the decision journal');
  await settled(b, 'journal of the cause');
  const journal = await b.evaluate<{ hash: string; cause: string; pager: string }>(`({ hash: location.hash, cause: [...document.querySelectorAll('.world-content select')].map((s) => s.value).find((v) => v === ${JSON.stringify(group.cause)}) ?? '',
    pager: document.querySelector('.world-content .buttons .small')?.textContent.trim() ?? '' })`);
  assert.equal(journal.cause, group.cause, `the journal is filtered by the cause: ${journal.hash}`);
  assert.equal(decodeURIComponent(journal.hash), decodeURIComponent(group.href), 'the same window');
  assert.ok(journal.pager.endsWith(` ${decisions}`), `the journal holds ${decisions} decisions: «${journal.pager}»`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 170 (#35, Р-254): чеклист готовности на Shadow mode — у карточки аккаунта в тени: «Stops the switch» и «Worth fixing first» раздельно,
 * пройденные — одной строкой; кнопка перевода неактивна и называет почему; пункт ведёт в выборку Offers, и Offers показывает её с тем же
 * числом. У мира смоука аккаунт боевой, а тень синтетическая: ответ чеклиста привязан к карточке тени правкой, пункт «нельзя» — синтетический;
 * число выборки — настоящее (Offers отвечает им же); равенство чисел и выборок на всех мирах держат тесты PostgreSQL и памяти
 */
test('step 170 (#35): Shadow mode — a checklist per shadow account: stops and advice apart, checked items in one line; the switch is off with its reason; an item opens its Offers selection', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const t = en.ui.readiness;
  const visit = async (hash: string, ready: string, what: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(hash)}, true)`);
    await settled(b, what);
    await waitFor(b, ready, what);
  };
  // Настоящее число выборки: предложения витрины с автоценой On — так Offers отвечает на тот же адрес
  await visit(`#/w/${world}/products`, `!!document.querySelector('table.products tbody tr')`, 'offers');
  const storefront = await b.evaluate<string>(`[...document.querySelectorAll('.filters select')][0].querySelectorAll('option')[1].value`);
  const selection = new URLSearchParams({ storefront, pricing: 'ON' }).toString();
  await visit(`#/w/${world}/products/filter/${encodeURIComponent(selection)}`, `!!document.querySelector('table.products tbody tr')`, 'the selection');
  const shown = await b.evaluate<number>(`document.querySelectorAll('table.products tbody tr').length`);
  readinessPatch = (body) => {
    const a = body.accounts[0]!;
    Object.assign(a, {
      channelAccountId: 'smoke-account', writeMode: 'SHADOW', canSwitch: false, headline: t.headline.blocks(1),
      // Шаг R5.1 (п. 2): пункт о свойстве витрины — одна фраза продавца, не ссылка (как его строит модель)
      blocks: [{ code: 'PROPERTY_UNKNOWN', cls: 'BLOCKS', count: null, text: t.items.unknownProperty.DAY_BOUNDARY('kaufland.de'), links: [] }],
      advice: [{ code: 'OFFERS_OFF', cls: 'ADVISE', count: shown, text: t.items.noStrategy(shown), links: [{ label: '', target: ['products', 'filter', selection], count: shown }] }],
    });
  };
  try {
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await visit(`#/w/${world}/shadow`, `!!document.querySelector('.account-mode .readiness')`, `${scheme} ${width}: shadow`);
        const seen = await b.evaluate<{ title: string; heads: string[]; blocks: number; advice: number; fine: string; button: { disabled: boolean; hint: string } }>(`(() => {
          const r = document.querySelector('.account-mode .readiness');
          const button = [...document.querySelectorAll('.account-mode .live-card button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.ui.shadow.liveButton)});
          return { title: r.querySelector('h3').textContent.trim(), heads: [...r.querySelectorAll('h4')].map((h) => h.textContent.trim()),
            blocks: r.querySelectorAll('.readiness-blocks li').length, advice: r.querySelectorAll('.readiness-advice li').length,
            fine: r.querySelector('.readiness-fine')?.textContent.trim() ?? '',
            button: { disabled: button?.disabled ?? false, hint: document.querySelector('.account-mode .live-card .form-hint')?.textContent.trim() ?? '' } }; })()`);
        assert.equal(seen.title, t.title, `${scheme} ${width}: the checklist heads the account`);
        assert.deepEqual(seen.heads, [t.blocksTitle, t.adviceTitle], `${scheme} ${width}: stops and advice are apart`);
        assert.deepEqual([seen.blocks, seen.advice], [1, 1], `${scheme} ${width}: ${JSON.stringify(seen)}`);
        assert.ok(seen.fine.startsWith(t.fine('').replace(/\.$/, '').trim()), `${scheme} ${width}: checked items in one line — ${seen.fine}`);
        assert.deepEqual(seen.button, { disabled: true, hint: t.switchBlocked }, `${scheme} ${width}: the switch is off and says why`);
        assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} ${width}: no sideways scroll`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: nothing sticks out`);
        if (width === 375) assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${scheme} 375: touch targets`);
      }
    }
    await b.setColorScheme('light');
    await b.setViewport(1440, 900);
    // Шаг R5.1 (разбор владельца, п. 2; новое место): пункт о свойстве витрины говорит всё сам — текстом, а не ссылкой цвета ссылки
    await visit(`#/w/${world}/shadow`, `!!document.querySelector('.account-mode .readiness')`, 'shadow again');
    const property = await b.evaluate<{ text: string; links: number }>(`(() => { const li = document.querySelector('.readiness-blocks li[data-code="PROPERTY_UNKNOWN"]');
      return { text: li.textContent.trim(), links: li.querySelectorAll('a').length }; })()`);
    assert.deepEqual(property, { text: t.items.unknownProperty.DAY_BOUNDARY('kaufland.de'), links: 0 }, 'the property item is one sentence, not a link');
    // Пункт ведёт в свою выборку: Offers с витриной и автоценой из адреса, столько же строк, сколько число пункта
    await b.evaluate(`(document.querySelector('.readiness-advice li a').click(), true)`);
    await waitFor(b, `location.hash.includes('/products/filter/') && !!document.querySelector('table.products tbody tr')`, 'the item opens Offers');
    await settled(b, 'offers selection');
    const offers = await b.evaluate<{ selects: string[]; rows: number }>(`({ selects: [...document.querySelectorAll('.filters select')].map((s) => s.value), rows: document.querySelectorAll('table.products tbody tr').length })`);
    assert.ok(offers.selects.includes(storefront) && offers.selects.includes('ON'), `the filters show the selection: ${JSON.stringify(offers.selects)}`);
    assert.equal(offers.rows, shown, 'the same number of offers as the item says');
  } finally {
    readinessPatch = null;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 169 (#36, Р-254): «Why didn't my price change?» — вход из строки Offers и со страницы предложения; ответ — строка сути, фраза с пилюлей
 * статуса и факты, доказательства (квитанция и решения периода) свёрнуты, но на странице; пустая выборка журнала цен с выбранным предложением
 * ведёт на ответ того же периода, и там без решений — честное «no decision was computed» и когда решения появляются; обе темы, 1440 и 375
 */
test('step 169 (#36): «Why didn\'t my price change?» — from the Offers row and the offer page; the answer with its pill, the evidence folded; an empty journal with an offer leads to «no decision»', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const t = en.ui.unchanged;
  const visit = async (hash: string, ready: string, what: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(hash)}, true)`);
    await settled(b, what);
    await waitFor(b, ready, what);
  };
  try {
    // Вход из строки Offers — ссылка ответа предложения рядом с «Bounds» и «Competition →»
    await visit(`#/w/${world}/products`, `!!document.querySelector('table.products tbody tr')`, 'offers');
    const fromRow = await b.evaluate<string | null>(`[...document.querySelectorAll('table.products tbody tr td.actions a')].find((a) => a.textContent.trim() === ${JSON.stringify(t.link)})?.getAttribute('href') ?? null`);
    assert.ok(fromRow && /\/unchanged\/[^/]+$/.test(fromRow), `the Offers row links to the answer — ${fromRow}`);
    const offer = fromRow.split('/').pop()!;
    // Вход со страницы предложения — карточка «At a glance»
    await visit(`#/w/${world}/bounds/${offer}`, `!!document.querySelector('.floor-glance')`, 'offer page');
    assert.equal(await b.evaluate<string | null>(`[...document.querySelectorAll('.floor-glance a')].find((a) => a.textContent.trim() === ${JSON.stringify(t.link)})?.getAttribute('href') ?? null`), fromRow, 'the offer page links to the same answer');
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await visit(`#/w/${world}/products`, `!!document.querySelector('table.products tbody tr')`, `${scheme} ${width}: offers`);
        await visit(fromRow, `!!document.querySelector('.unchanged-answer')`, `${scheme} ${width}: answer`);
        const seen = await b.evaluate<{ title: string; lead: string; pill: string; headline: string; receipt: string; blocks: Array<{ summary: string; open: boolean }>; verdict: boolean; rows: number; menu: string }>(`(() => {
          const answer = document.querySelector('.unchanged-answer');
          const blocks = [...document.querySelectorAll('section.unchanged > details.more-block')];
          return { title: document.querySelector('.world-content h2').textContent.trim(), lead: answer.querySelector('.unchanged-lead')?.textContent.trim() ?? '',
            pill: answer.querySelector('p.headline .badge')?.textContent.trim() ?? '', headline: answer.querySelector('p.headline').textContent.trim(),
            receipt: [...answer.querySelectorAll('a')].find((a) => a.textContent.trim() === ${JSON.stringify(t.openReceipt)})?.getAttribute('href') ?? '',
            blocks: blocks.map((d) => ({ summary: d.querySelector(':scope > summary').textContent.trim(), open: d.open })),
            verdict: !!blocks[0]?.querySelector('.trace .verdict'), rows: blocks[1]?.querySelectorAll('tbody tr').length ?? 0,
            menu: document.querySelector('.nav-group a[aria-current="page"]')?.textContent.trim() ?? '' }; })()`);
        assert.equal(seen.title, t.title, `${scheme} ${width}: the page title`);
        assert.ok(seen.lead.endsWith(':') && seen.pill !== '' && seen.headline.length > seen.pill.length, `${scheme} ${width}: one sentence of the point with the status pill — ${JSON.stringify(seen)}`);
        assert.match(seen.receipt, /\/decisions\/[^/]+$/, `${scheme} ${width}: the full receipt is one click away`);
        assert.deepEqual(seen.blocks.map((x) => x.open), [false, false], `${scheme} ${width}: the evidence is folded`);
        assert.ok(seen.blocks[0]!.summary === t.evidence && seen.blocks[1]!.summary.startsWith(t.history), `${scheme} ${width}: ${JSON.stringify(seen.blocks)}`);
        assert.ok(seen.verdict && seen.rows >= 1, `${scheme} ${width}: the folded receipt and decisions stay in the page`);
        assert.equal(seen.menu, en.ui.app.screens.products, `${scheme} ${width}: the answer belongs to Offers in the menu`);
        assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} ${width}: no sideways scroll`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: nothing sticks out`);
        if (width === 375) assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${scheme} 375: touch targets`);
        await b.evaluate(`(document.querySelector('section.unchanged > details.more-block > summary').click(), true)`);
        await waitFor(b, `document.querySelector('section.unchanged > details.more-block').open`, `${scheme} ${width}: a click opens the receipt`);
        assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${scheme} ${width}: open — nothing sticks out`);
      }
    }
    // Пустая выборка журнала решений (окно до хранения) с выбранным предложением — ссылка на ответ того же периода; без предложения — подсказка
    await b.setColorScheme('light');
    await b.setViewport(1440, 900);
    const past = 'from=2020-01-01&to=2020-01-02';
    await visit(`#/w/${world}/feed/decisions/${encodeURIComponent(past)}`, `!!document.querySelector('.world-content p.empty') && !!document.querySelector('.filters .offer-picker select option[value=${JSON.stringify(offer)}]')`, 'empty decisions');
    assert.equal(await b.evaluate<string>(`document.querySelector('p.unchanged-hint')?.textContent.trim() ?? ''`), t.pickOffer, 'without an offer — the hint to choose one');
    await b.evaluate(`(() => { const sel = document.querySelector('.filters .offer-picker select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(offer)}); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(b, `!!document.querySelector('p.unchanged-hint a')`, 'the hint becomes a link with the offer chosen');
    const hint = await b.evaluate<string>(`document.querySelector('p.unchanged-hint a').getAttribute('href')`);
    assert.equal(decodeURIComponent(hint), `#/w/${decodeURIComponent(world)}/unchanged/${decodeURIComponent(offer)}/${past}`, 'the same offer and the same period');
    await visit(hint, `!!document.querySelector('.unchanged-answer')`, 'answer without decisions');
    const none = await b.evaluate<{ headline: string; text: string; blocks: number; clipped: boolean; details: string | null }>(`(() => { const a = document.querySelector('.unchanged-answer');
      return { headline: a.querySelector('p.headline').textContent.trim(), text: [...a.querySelectorAll('p.muted')].map((p) => p.textContent.trim()).join(' '),
        blocks: document.querySelectorAll('section.unchanged > details.more-block').length, clipped: !!document.querySelector('.unchanged p.notice'),
        details: a.querySelector('details.none-details:not([open]) > summary')?.textContent.trim() ?? null }; })()`);
    assert.equal(none.headline.startsWith(t.none('').split(' ').slice(0, 3).join(' ')), true, `no decision — said so: ${none.headline}`);
    // Шаг R1c (спека 1.4, п. 7): что запускает проверку — по раскрытию, свёрнуто
    assert.equal(none.details, t.noneDetailsTitle, 'what starts a price check is folded under its own summary');
    assert.ok(none.text.includes(t.noneWhen) && none.blocks === 0 && none.clipped, `when decisions appear; no evidence to fold; the clipped period named — ${JSON.stringify(none)}`);
  } finally {
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 168: a row is yellow only for a real reason — on Offers exactly the rows of «Needs attention», on Inventory exactly the rows of its filter; both themes, 375', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const visit = async (route: string, ready: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
    await waitFor(b, ready, route);
  };
  const offerKey = `(tr) => tr.querySelector('a[href*="/decisions/"], a[href*="/bounds/"]')?.getAttribute('href').split('/').pop() ?? tr.querySelector('td.offer').textContent.trim()`;
  const offers = (only: 'marked' | 'all') => b.evaluate<string[]>(`[...document.querySelectorAll('table.products tbody tr${only === 'marked' ? '.attention' : ''}')].map(${offerKey}).sort()`);
  // Offers: подсвеченные строки — ровно строки фильтра «Needs attention» (причины строки состояния, правило базы = правило экрана)
  await visit('products', `!!document.querySelector('table.products tbody tr')`);
  const marked = await offers('marked');
  const all = await offers('all');
  await visit('products/attention/ANY', `!!document.querySelector('table.products tbody tr') || !!document.querySelector('.world-content p.notice, .world-content p.empty')`);
  const listed = await offers('all');
  assert.ok(marked.length > 0, `offers: the smoke world has an offer that needs attention (Walmart unpublished) — ${marked.length} of ${all.length}`);
  assert.deepEqual(marked, listed, 'offers: the yellow rows are exactly the rows of «Needs attention»');
  // Inventory: подсвеченные строки — ровно строки фильтра «Needs attention» (`stockNeedsAttention`)
  const products = (only: 'marked' | 'all') => b.evaluate<string[]>(`[...document.querySelectorAll('table.stock-table tbody tr${only === 'marked' ? '.attention' : ''}')].map((tr) => tr.querySelector('td.product').textContent.trim()).sort()`);
  await visit('inventory', `!!document.querySelector('table.stock-table tbody tr')`);
  const stockMarked = await products('marked');
  const stockAll = await products('all');
  await b.evaluate(`(() => { const c = [...document.querySelectorAll('.stock .filters .check-field')].find((x) => x.textContent.includes(${JSON.stringify(en.ui.stock.filter.attention)})); c.querySelector('input').click(); return true; })()`);
  await settled(b, 'needs attention');
  await waitFor(b, `!!document.querySelector('.stock .section-sub')`, 'the filter names its count');
  const stockListed = await products('all');
  assert.deepEqual(stockMarked, stockListed, `inventory: the yellow rows are exactly the rows of «Needs attention» — ${stockMarked.length} of ${stockAll.length}`);
  // Подсветка — фоном строки и полосой слева; строка без причины — без неё. У смоук-мира одно предложение: рядом — его копия без причин
  // внимания (ответ экрана подменён только здесь; правило причин держат тест модели и равенство базы шага 146)
  productsPatch = (body) => {
    const first = body.rows[0]!;
    body.rows.push({ ...first, attention: [], unit: { ...(first.unit as Record<string, unknown>), writeScopeId: 'smoke-168-plain' } });
  };
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await visit('products', `!!document.querySelector('table.products tbody tr.attention')`);
      // Шаг R3d (трек R, решение владельца 2026-12-18): на телефоне строка Offers — карточка, и подсветка — у карточки, как у лент шага 168:
      // подложка и полоса у строки, ячейки прозрачны (изменённое ожидание: прежде Offers на 375 был таблицей с подсветкой ячеек)
      const look = await b.evaluate<{ same: boolean; edge: boolean; plain: boolean }>(`(() => {
        const tr = document.querySelector('table.products tbody tr.attention'); const other = document.querySelector('table.products tbody tr:not(.attention)');
        const bg = (td) => getComputedStyle(td).backgroundColor;
        if (getComputedStyle(tr).display !== 'table-row') return { same: [...tr.children].every((td) => bg(td) === 'rgba(0, 0, 0, 0)'),
          edge: /inset/.test(getComputedStyle(tr).boxShadow), plain: bg(other) !== bg(tr) && !/inset/.test(getComputedStyle(other).boxShadow) };
        return { same: [...tr.children].every((td) => bg(td) === bg(tr.children[1])), edge: /inset/.test(getComputedStyle(tr.children[0]).boxShadow),
          plain: bg(other.children[1]) !== bg(tr.children[1]) }; })()`);
      assert.deepEqual(look, { same: true, edge: true, plain: true }, `${scheme} ${width}: the attention row is tinted whole with its bar, other rows are not — ${await b.evaluate<string>(`JSON.stringify([...document.querySelector('table.products tbody tr.attention').children].map((td) => td.className + ' ' + getComputedStyle(td).backgroundColor))`)}`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} ${width}: no sideways scroll`);
      // Inventory на телефоне — карточками: подложка и полоса у карточки целиком, а не у каждой ячейки. В смоук-мире у товаров причин нет — одна
      // строка помечена правкой ответа (правило причин держит тест модели), смотрится её карточка
      if (width === 375) {
        // Шаг 181 (#38): Inventory помнит фильтр вкладки — здесь нужен весь список, а не «требует внимания», включённый выше
        await b.evaluate(`(Object.keys(sessionStorage).filter((k) => k.startsWith('repracer.view:')).forEach((k) => sessionStorage.removeItem(k)), true)`);
        stockPatch = (body) => { body.rows[0]!.attention = true; };
        await visit('inventory', `!!document.querySelector('table.stock-table tbody tr')`);
        stockPatch = null;
        const card = await b.evaluate<{ marked: number; whole: boolean }>(`(() => {
          const tr = document.querySelector('table.stock-table tbody tr.attention');
          if (!tr) return { marked: 0, whole: false };
          const cs = getComputedStyle(tr);
          return { marked: 1, whole: /inset/.test(cs.boxShadow) && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && [...tr.children].every((td) => getComputedStyle(td).backgroundColor === 'rgba(0, 0, 0, 0)') }; })()`);
        assert.ok(card.whole, `${scheme} 375: an Inventory card that needs attention is tinted as a card — ${JSON.stringify(card)}`);
      }
    }
  }
  productsPatch = null;
  await b.setColorScheme('light');
  await b.setViewport(1440, 900);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 167: the Spruce Hybrid theme — fonts from the console itself, headings in Schibsted Grotesk, no monospace, a dark sidebar with its active item, uppercase section titles; both themes', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  for (const scheme of ['light', 'dark'] as const) {
    await b.setColorScheme(scheme);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    // Шаг R5.2 (вариант 2): на 1440 держатель Buy Box по умолчанию скрыт — кнопка порядка в заголовке смотрится у колонки, которую включил
    // продавец (выбор в браузерном хранилище); прежние тесты могли оставить другой выбор
    await b.evaluate(`(localStorage.setItem('repracer.products.view', JSON.stringify({ density: 'STANDARD', columns: { bbHolder: true }, chosen: ['bbHolder'] })), location.hash = ${JSON.stringify(`#/w/${world}/overview`)}, true)`);
    await settled(b, 'overview');
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await settled(b, 'offers');
    await waitFor(b, `!!document.querySelector('table.products tbody tr') && document.fonts.status === 'loaded'`, 'offers and fonts');
    const seen = await b.evaluate<Record<string, unknown>>(`(() => {
      const css = (el, p) => el ? getComputedStyle(el)[p] : null;
      const active = document.querySelector('.nav-group a.active');
      const fonts = performance.getEntriesByType('resource').filter((e) => /\\.woff2(\\?|$)/.test(e.name));
      return {
        h2: css(document.querySelector('.world-content h2'), 'fontFamily').split(',')[0].replace(/["']/g, '').trim(),
        body: css(document.body, 'fontFamily').split(',')[0].replace(/["']/g, '').trim(),
        heading: document.fonts.check('600 16px "Schibsted Grotesk"'), inter: document.fonts.check('400 16px Inter'),
        fontsOwnOrigin: fonts.length > 0 && fonts.every((e) => new URL(e.name).origin === location.origin),
        money: css(document.querySelector('td.cur'), 'fontFamily')?.split(',')[0].replace(/["']/g, '').trim() ?? 'Inter',
        mono: [...document.querySelectorAll('body *')].some((e) => /mono/i.test(getComputedStyle(e).fontFamily)),
        sidebar: css(document.querySelector('.sidebar'), 'backgroundColor'),
        activeText: css(active, 'color'), activeWeight: css(active, 'fontWeight'), activeEdge: css(active, 'boxShadow'),
        // Шаг 198 (#21, утверждено Мерданом и владельцем): подписи колонок — как написаны, 14 px (у шага 167 были заглавными 10.5px)
        th: [css(document.querySelector('table.products th.offer-head'), 'textTransform'), css(document.querySelector('table.products th.offer-head'), 'fontSize')],
        // кнопка сортировки в шапке колонки — тем же видом, что подпись (у кнопки браузер сбрасывает text-transform)
        sortHead: [...document.querySelectorAll('table.products th > .sort-head')].map((x) => css(x, 'textTransform') + ' ' + css(x, 'fontSize')).filter((v, i, a) => a.indexOf(v) === i),
        section: [css(document.querySelector('.nav-group .group-title'), 'textTransform'), css(document.querySelector('.nav-group .group-title'), 'letterSpacing')],
      };
    })()`);
    assert.deepEqual(seen, {
      h2: 'Schibsted Grotesk', body: 'Inter', heading: true, inter: true, fontsOwnOrigin: true, money: 'Inter', mono: false,
      sidebar: scheme === 'dark' ? 'rgb(10, 17, 13)' : 'rgb(15, 43, 29)',
      activeText: 'rgb(255, 255, 255)', activeWeight: '600', activeEdge: 'rgb(108, 192, 139) 3px 0px 0px 0px inset',
      th: ['none', '14px'], sortHead: ['none 14px'], section: ['uppercase', '0.84px'],
    }, `${scheme}: ${JSON.stringify(seen)}`);
    // Контроль помощника plainText: innerText заголовка раздела меню — заглавными, тот же текст через plainText — словами словаря
    // (шаг 198: подписи колонок больше не заглавные — образец заглавной отрисовки теперь заголовок раздела меню)
    const head = await b.evaluate<[string, string]>(`[document.querySelector('.nav-group .group-title').innerText.trim(), ${plainText(`document.querySelector('.nav-group .group-title').innerText.trim()`)}]`);
    assert.ok(head[0] === head[1].toUpperCase() && head[0] !== head[1], `${scheme}: rules read words, not the uppercase rendering — ${JSON.stringify(head)}`);
    for (const width of [375, 1440]) {
      await b.setViewport(width, 900);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${scheme} ${width}: no sideways scroll`);
    }
    await b.setViewport(1440, 900);
  }
  await b.setColorScheme('light');
  await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 166 (#26): «To publish» sorts only within a chosen channel — without one the option is off and the caption says to choose; within one the screen asks for that order', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const f = en.ui.stock.filter;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
  await settled(b, 'inventory');
  await waitFor(b, `!!document.querySelector('table.stock-table tbody tr')`, 'the stock table');
  const field = (label: string) => `[...document.querySelectorAll('.stock .filters .field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(label)})`;
  const sort = () => b.evaluate<{ value: string; off: boolean; caption: string }>(`(() => { const x = ${field(f.sortLabel)};
    const o = [...x.querySelectorAll('option')].find((o) => o.value === 'TO_PUBLISH');
    return { value: x.querySelector('select').value, off: !o || o.disabled, caption: x.querySelector('.field-caption')?.textContent.trim() ?? '' }; })()`);
  const select = async (label: string, value: string, what: string) => {
    await b.evaluate(`(() => { const s = ${field(label)}.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await settled(b, what);
  };
  // Без канала: вариант есть, но недоступен, и подпись зовёт выбрать канал
  assert.deepEqual(await sort(), { value: 'AVAILABLE', off: true, caption: f.sortHint.noChannel });
  // Канал выбран: вариант доступен, подпись говорит, где товары без числа, и запрос несёт порядок вместе с каналом. Сам порядок — правило
  // `compareStockRows`: равенство базы ему держит тест PostgreSQL шага 166 (в смоук-мире у канала один товар — порядка не видно)
  const channels = await b.evaluate<string[]>(`[...${field(f.channelLabel)}.querySelectorAll('option')].map((o) => o.value).filter(Boolean)`);
  assert.ok(channels.length >= 1, 'the workspace has a channel to choose');
  await select(f.channelLabel, channels[0]!, `channel ${channels[0]}`);
  assert.equal((await sort()).off, false, '«To publish» is available within a channel');
  await select(f.sortLabel, 'TO_PUBLISH', 'to publish');
  assert.deepEqual(await sort(), { value: 'TO_PUBLISH', off: false, caption: f.sortHint.withChannel });
  assert.ok(await b.evaluate<boolean>(`performance.getEntriesByType('resource').some((e) => e.name.includes('/stock?') && e.name.includes('sort=to_publish') && e.name.includes(${JSON.stringify(`channel=${channels[0]}`)}))`),
    'the screen asks the server for the order within the channel');
  // Снятый канал возвращает порядок по доступному
  await select(f.channelLabel, channels[0]!, 'one channel');
  await select(f.sortLabel, 'TO_PUBLISH', 'to publish');
  await select(f.channelLabel, '', 'all channels');
  assert.deepEqual(await sort(), { value: 'AVAILABLE', off: true, caption: f.sortHint.noChannel }, 'clearing the channel drops «To publish»');
  for (const width of [375, 1440]) {
    await b.setViewport(width, 900);
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 163 (#27): bulk edit and imports keep a summary bar of their numbers under the page header while the rows scroll; 375 keeps the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 480);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
  await settled(b, 'costs');
  // Полоса прилипла: конец раздела — у низа окна, раздел ушёл под шапку страницы, а верх полосы — у низа шапки
  const stuck = async (section: string, what: string) => {
    await b.evaluate(`(document.querySelector(${JSON.stringify(section)}).scrollIntoView({ block: 'end' }), true)`);
    await new Promise((x) => setTimeout(x, 200));
    const r = await b.evaluate<{ header: number; section: number; bar: number | null; chips: string[] }>(`(() => {
      const s = document.querySelector(${JSON.stringify(section)}); const bar = s.querySelector(':scope > .sticky-summary');
      return { header: document.querySelector('.topbar').getBoundingClientRect().bottom, section: s.getBoundingClientRect().top,
        bar: bar ? bar.getBoundingClientRect().top : null, chips: bar ? [...bar.querySelectorAll('.stat-chip')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim()) : [] }; })()`);
    assert.ok(r.bar !== null, `${what}: the summary bar is there`);
    assert.ok(r.section < r.header, `${what}: the section scrolled under the page header (${r.section} < ${r.header})`);
    assert.ok(Math.abs(r.bar! - r.header) <= 1, `${what}: the bar stays right under the page header (${r.bar} vs ${r.header})`);
    return r.chips;
  };

  // Импорт себестоимости: одна строка к изменению и 40 строк с ошибкой — полоса держит четыре числа
  const t = en.ui.imports;
  const offer = await smokeLive.view(STAND_USERS[0] as never) as { state: { scopes: Array<{ externalUnitId: string }> } };
  const unit = offer.state.scopes[0]!.externalUnitId;
  // Сумма своя (не 9.99 шага 99): смоук шага 99 идёт раньше и уже поставил ту себестоимость — строка была бы «без изменений»
  const file = ['sku,unit_cost,currency', `${unit},6.47,EUR`, ...Array.from({ length: 40 }, (_, i) => `NO-SUCH-SKU-${i},7.00,EUR`)].join('\n') + '\n';
  await b.evaluate(`(() => { const input = document.querySelector('.import-costs input[type=file]'); const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(file)}], 'costs-163.csv', { type: 'text/csv' })); input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await waitFor(b, `[...document.querySelectorAll('.import-costs .file-drop')].some((x) => x.textContent.includes('costs-163.csv'))`, 'the file is chosen');
  await b.click(t.check, '.import-costs button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `document.querySelector('.import-costs .import-check .import-errors tbody tr') !== null`, 'the check is shown');
  assert.deepEqual(await stuck('.import-costs .import-check', 'import'), [`${t.stats.total} 41`, `${t.stats.changed} 1`, `${t.stats.unchanged} 0`, `${t.stats.rejected} 40`]);
  assert.equal(await b.evaluate<number>(`document.querySelectorAll('.import-costs .import-check .stat-chip').length`), 4, 'the numbers are in the bar only, not twice');

  // Правка границ всего каталога: минимум — «set to» 1.00; полоса — предложения, меняется, без изменений, внимание, цена вне границ
  const e = en.ui.boundsEdit;
  await b.evaluate(`(document.querySelector('.bounds-edit').scrollIntoView(), true)`);
  // Шаг 177 (#39): весь каталог — явным действием строки выбора «Select all N offers» (прежняя галочка стала кнопкой с числом)
  await b.evaluate(`(() => { const x = [...document.querySelectorAll('.selection-bar button')].find((x) => /^Select (all|the)/.test(x.textContent.trim())); x.click(); return true; })()`);
  await waitFor(b, `!/^Nothing selected/.test(document.querySelector('.selection-bar .selection-count').textContent.trim())`, 'the whole catalog is selected');
  const field = (label: string) => `[...document.querySelectorAll('.bounds-edit .field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(label)})`;
  await b.evaluate(`(() => { const s = ${field(e.minPrice)}.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'SET'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.evaluate(`(() => { const i = ${field(e.amountLabel)}.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '1.00'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await new Promise((x) => setTimeout(x, 200));
  await b.click(e.plan, '.bounds-edit button');
  await new Promise((x) => setTimeout(x, 300));
  await runPendingJobs(smokeLive);
  await waitFor(b, `document.querySelector('.bounds-edit section.diff tbody tr') !== null`, 'the differences are shown');
  // Каталог смоук-мира мал — различия короче окна; окно ниже раздела, чтобы раздел ушёл под шапку
  await b.setViewport(1440, 300);
  await new Promise((x) => setTimeout(x, 200));
  const chips = await stuck('.bounds-edit section.diff', 'bounds edit');
  const n = (label: string) => Number(chips.find((c) => c.startsWith(`${label} `))?.slice(label.length + 1));
  assert.deepEqual(chips.map((c) => c.replace(/ \d+$/, '')), [e.stats.offers, e.stats.changed, e.stats.unchanged, e.stats.flagged, e.stats.pricesOutside]);
  assert.ok(n(e.stats.offers) > 0 && n(e.stats.changed) + n(e.stats.unchanged) === n(e.stats.offers), `will change and unchanged add up to the offers: ${chips.join(' | ')}`);

  for (const width of [375, 1440]) {
    await b.setViewport(width, 900);
    await new Promise((x) => setTimeout(x, 200));
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
    assert.deepEqual(await b.evaluate(OUT_OF_BOX), [], `${width}: nothing sticks out of its frame`);
    // Шаг 167: строка «требует внимания» заметна целиком — и закреплённая первая ячейка (на телефоне) того же фона, что строка, с полосой слева
    const marked = await b.evaluate<{ rows: number; same: boolean; edge: boolean }>(`(() => {
      const rows = [...document.querySelectorAll('.bounds-edit section.diff tbody tr.attention')];
      const bg = (td) => getComputedStyle(td).backgroundColor;
      return { rows: rows.length, same: rows.every((tr) => bg(tr.children[0]) === bg(tr.children[1])), edge: rows.every((tr) => /inset/.test(getComputedStyle(tr.children[0]).boxShadow)) }; })()`);
    assert.ok(marked.rows > 0 && marked.same && marked.edge, `${width}: the attention row is marked whole, the sticky first cell too — ${JSON.stringify(marked)}`);
  }
  await b.setViewport(1440, 900);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 162 (#27): Offers — Margin at the current price by default; Health shows the most important mark of a row with «+N», and the marks leave the offer cell', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const p = en.ui.products;
  productsPatch = (body) => {
    const r = body.rows[0]!;
    Object.assign(r, { frozen: p.floorAboveCeiling, clearance: p.clearancePill, health: { tone: 'stop', text: p.floorAboveCeiling, more: [{ tone: 'warn', text: p.clearancePill }] } });
  };
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  try {
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
      await settled(b, `${width}: shadow`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${width}: offers`);
      await waitFor(b, `!!document.querySelector('table.products tbody tr')`, `${width}: the offers table`);
      const seen = await b.evaluate<{ heads: string[]; margins: string[]; health: string; more: string; moreTitle: string; offerBadges: string[] }>(`(() => {
        const t = document.querySelector('table.products'); const first = t.querySelector('tbody tr');
        // Шаг 199 (#19): остальные пометки — в «Details» той же ячейки, сводка называет «+N more»
        const more = first.querySelector('td.health details.health-details');
        return { heads: [...t.querySelectorAll('thead th')].map((h) => h.textContent.trim()), margins: [...t.querySelectorAll('tbody td.margin')].map((td) => td.textContent.trim()),
          // Шаг R3b (вариант а): пилюля — подпись раскрытия, рядом «+N more»
          health: first.querySelector('td.health summary .badge')?.textContent.trim() ?? '', more: more?.querySelector('summary .health-more')?.textContent.trim() ?? '',
          moreTitle: more ? [...more.querySelectorAll('.health-item .badge')].map((x) => x.textContent.trim()).join('; ') : '',
          offerBadges: [...first.querySelectorAll('td.offer .badge')].map((x) => x.textContent.trim()) }; })()`);
      assert.ok(seen.heads.includes(p.columns.margin) && seen.heads.includes(p.columns.health), `${width}: Margin by default, Health with something to say — ${seen.heads.join(' | ')}`);
      assert.ok(seen.margins.length > 0 && seen.margins.every((x) => /%$/.test(x) || x === p.noUnitCost || x === '–'), `${width}: margins — ${seen.margins.slice(0, 5).join(' | ')}`);
      assert.deepEqual([seen.health, seen.more, seen.moreTitle], [p.floorAboveCeiling, p.healthMore(1), p.clearancePill], `${width}: the most important mark first and it opens the rest (+N more) with the same content`);
      assert.deepEqual(seen.offerBadges, [], `${width}: the marks left the offer cell`);
      if (width === 1440) assert.ok(await b.evaluate<boolean>(MONEY_IN_VIEW), '1440: price, floor and margin stay in view, left of the pinned columns');
      else assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), '375: no sideways scroll');
    }
  } finally {
    productsPatch = null;
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 161 (#29): every Stop pricing card opens with one header — title, state pill, action — and the consequence right under it', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  for (const width of [1440, 375]) {
    await b.setViewport(width, 900);
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
    await settled(b, `${width}: shadow`);
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/stop`)}, true)`);
    await settled(b, `${width}: stop`);
    await waitFor(b, `!!document.querySelector('.target-card')`, `${width}: the stop cards`);
    const cards = await b.evaluate<Array<{ first: string; title: string; pill: string; action: string; next: string; oneRow: boolean }>>(`[...document.querySelectorAll('.world-content .cards > .card')].map((c) => {
      const head = c.firstElementChild; const h3 = head.querySelector('h3'); const button = head.querySelector('.card-action button');
      return { first: head.className, title: h3 ? h3.textContent.trim() : '', pill: head.querySelector('.card-state .badge')?.textContent.trim() ?? '',
        action: button ? button.textContent.trim() : '', next: head.nextElementSibling ? head.nextElementSibling.className : '',
        oneRow: !button || Math.abs(h3.getBoundingClientRect().top - button.getBoundingClientRect().top) < 12 }; })`);
    assert.ok(cards.length >= 3, `${width}: the stop cards are there — ${cards.length}`);
    for (const c of cards) {
      assert.equal(c.first, 'card-head', `${width}: «${c.title}» opens with the header`);
      assert.ok(c.title !== '' && c.pill !== '', `${width}: «${c.title}» names its state — ${c.pill}`);
      assert.ok(c.next.includes('card-consequence'), `${width}: «${c.title}» says its consequence right under the header`);
      if (width === 1440) assert.ok(c.oneRow, `${width}: «${c.title}» — title, state and «${c.action}» in one row`);
    }
    assert.ok(cards.some((c) => c.action !== ''), `${width}: the owner sees the stop actions in the headers`);
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
    assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
  }
  await b.setViewport(1440, 900);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 223 в настоящем браузере: у пространства без источника остатков включить синхронизацию нельзя — кнопка неактивна и говорит, чего не
 * хватает, а предпросмотр не обещает ноль: канал не получит ничего. Источник назвал число одному товару — кнопка работает, число в
 * предпросмотре, товары без числа названы
 */
test('step 223: without a stock source «Enable synchronization» is off and says why, the preview sends nothing; once the source names a figure, it works', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = step223.api;
  const e = en.ui.stock.enable;
  const read = async () => {
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'the only workspace opens');
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
    await settled(b, 'inventory');
    await waitFor(b, `!!document.querySelector('.stock-sync .sync-preview')`, 'the preview');
    return b.evaluate<{ disabled: boolean; title: string; text: string; lines: string[]; summary: string; figures: string[] }>(`(() => {
      const button = [...document.querySelectorAll('.stock-sync button')].find((x) => x.textContent.trim() === ${JSON.stringify(e.submit)});
      const p = document.querySelector('.stock-sync .sync-preview');
      return { disabled: button.disabled, title: button.title, text: document.querySelector('.stock-sync').textContent,
        lines: [...p.querySelectorAll('li')].map((li) => li.textContent.trim()), summary: p.querySelector('p.muted').textContent.trim(),
        figures: [...document.querySelectorAll('table.stock-table tbody tr')].map((tr) => tr.children[1].textContent.trim()) }; })()`);
  };
  await b.setViewport(1440, 900);
  const without = await read();
  assert.deepEqual([without.disabled, without.title], [true, e.noSource], 'no source — the button is off, the reason is its hint');
  assert.ok(without.text.includes(e.noSource), 'the reason stands next to the button');
  assert.deepEqual([...new Set(without.figures)], ['—'], 'no figures without a source');
  // Шаг R7 (решение владельца): без источника вместо строк превью — одна фраза «No stock data yet»
  assert.deepEqual([without.lines, without.summary], [[], en.ui.stock.noData], 'the preview sends nothing and says there is no stock data');
  await step223.nameFigure();
  const named = await read();
  assert.equal(named.disabled, false, `a source that named a figure — the button works: ${named.title}`);
  assert.ok(!named.text.includes(e.noSource));
  assert.equal(named.figures[0], '59', `the figure of the source: ${named.figures.join(' ')}`);
  // Товар, о котором источник молчит, — «no stock figure» и в строке превью, и в итоге (D-09, вариант Б)
  const silent = named.figures.slice(0, 5).filter((f) => f === '—').length;
  assert.equal(named.lines.filter((l) => l.endsWith(en.ui.stock.channel.noFigure)).length, silent, JSON.stringify(named.lines));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 160 (#26): before enabling, Inventory previews what a channel would get with the entered buffer — the calculation of the rows; no preview for a wrong value', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Шаг 223: предпросмотр считает то, что назвал источник остатков, — мир с источником и числом 59 (у смоук-мира источника нет, шаг R7)
  currentApi = step223.api;
  await step223.nameFigure();
  const e = en.ui.stock.enable;
  const world = await enterWorkspace(b, 1440);
  await goTo(b, world, 'inventory');
  await waitFor(b, `!!document.querySelector('.stock-sync')`, 'the synchronization section');
  const buffer = `[...document.querySelectorAll('.stock-sync .field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(e.buffer)}).querySelector('input')`;
  const type = async (value: string) => {
    await b.evaluate(`(() => { const i = ${buffer}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await new Promise((x) => setTimeout(x, 200));
  };
  const preview = () => b.evaluate<{ title: string; lines: string[]; summary: string } | null>(`(() => { const p = document.querySelector('.stock-sync .sync-preview'); if (!p) return null;
    return { title: p.querySelector('.field-caption').textContent.trim(), lines: [...p.querySelectorAll('li')].map((li) => li.textContent.trim()), summary: p.querySelector('p.muted').textContent.trim() }; })()`);
  await type('0');
  const zero = await preview();
  assert.ok(zero && zero.title === e.previewTitle && zero.lines.length > 0, `the preview is there with buffer 0: ${JSON.stringify(zero)}`);
  await type('2');
  const two = await preview();
  assert.ok(zero.lines[0]!.includes('59'), `the figure of the source: ${zero.lines[0]}`);
  assert.ok(two && two.lines.some((l) => /buffer 2/.test(l)) && JSON.stringify(two) !== JSON.stringify(zero), `buffer 2 changes the preview with the row calculation: ${JSON.stringify(two)}`);
  await type('-1');
  assert.equal(await preview(), null, 'a wrong value — no preview');
  await type('0');
  for (const width of [375, 1440]) {
    await b.setViewport(width, 900);
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
  }
  currentApi = euApi;
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 159 (#26): Inventory filters by offer channel and «needs attention» and sorts by reserved — across the catalog, and «Show all» clears them', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const f = en.ui.stock.filter;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
  await settled(b, 'inventory');
  await waitFor(b, `!!document.querySelector('table.stock-table tbody tr')`, 'the stock table');
  const field = (label: string) => `[...document.querySelectorAll('.stock .filters .field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(label)})`;
  const options = await b.evaluate<string[]>(`[...${field(f.channelLabel)}.querySelectorAll('option')].map((o) => o.textContent.trim())`);
  assert.equal(options[0], f.allChannels, 'the channel filter starts with all channels');
  assert.ok(options.length >= 2, `the channels of the workspace accounts: ${options.join(' | ')}`);
  const rows = () => b.evaluate<Array<{ sku: string; reserved: number; available: number }>>(`[...document.querySelectorAll('table.stock-table tbody tr')].map((tr) => ({
    sku: tr.querySelector('td.product').textContent, reserved: Number(tr.children[2].textContent), available: Number(tr.children[3].textContent) }))`);
  const select = async (label: string, value: string, what: string) => {
    await b.evaluate(`(() => { const s = ${field(label)}.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await settled(b, what);
  };
  // Порядок по резервам — по всему каталогу запросом: строки страницы идут по убыванию резервов, при равенстве — доступного
  await select(f.sortLabel, 'RESERVED', 'sorted by reserved');
  const sorted = await rows();
  assert.ok(sorted.every((r, i) => i === 0 || sorted[i - 1]!.reserved > r.reserved || (sorted[i - 1]!.reserved === r.reserved && sorted[i - 1]!.available >= r.available)), `sorted by reserved: ${sorted.map((r) => r.reserved).join(',')}`);
  // Канал предложения: выборка названа «N of M products match»
  const channel = await b.evaluate<string>(`[...${field(f.channelLabel)}.querySelectorAll('option')][1].value`);
  await select(f.channelLabel, channel, `channel ${channel}`);
  await waitFor(b, `/products match/.test(document.querySelector('.stock .section-sub')?.textContent ?? '')`, 'the filter names its count');
  // «Требует внимания» — галочкой, с пояснением под ней
  await b.evaluate(`(() => { const c = [...document.querySelectorAll('.stock .filters .check-field')].find((x) => x.textContent.includes(${JSON.stringify(f.attention)})); c.querySelector('input').click(); return true; })()`);
  await settled(b, 'needs attention');
  assert.ok(await b.evaluate<boolean>(`document.querySelector('.stock .filters').textContent.includes(${JSON.stringify(f.attentionCaption)})`), 'the attention filter says what it means');
  assert.ok(await b.evaluate<boolean>(`[...document.querySelectorAll('.stock .filters .check-field input')].some((i) => i.checked)`), 'needs attention is on');
  // «Show all» снимает всё
  await b.evaluate(`([...document.querySelectorAll('.stock .filters button')].find((x) => x.textContent.trim() === ${JSON.stringify(f.reset)}).click(), true)`);
  await settled(b, 'reset');
  assert.deepEqual(await b.evaluate<[string, string, boolean]>(`[${field(f.channelLabel)}.querySelector('select').value, ${field(f.sortLabel)}.querySelector('select').value,
    [...document.querySelectorAll('.stock .filters .check-field input')].some((i) => i.checked)]`), ['', 'AVAILABLE', false], '«Show all» clears the channel, the order and the checkboxes');
  for (const width of [375, 1440]) {
    await b.setViewport(width, 900);
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 158 (#26): Inventory — the stock table, then divergences, then synchronization; sources, the stock file and returns fold below; empty divergences say «agree» — without a stock source, «No stock data yet»', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const t = en.ui.stock;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(localStorage.removeItem('repracer.inventory.open'), true)`);
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
      await settled(b, `${width}: shadow`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
      await settled(b, `${width}: inventory`);
      await waitFor(b, `!!document.querySelector('.stock-divergences')`, `${width}: the divergences card`);
      const seen = await b.evaluate<{ order: string[]; divergences: number; empty: string; sources: { open: boolean; has: boolean }; importOpen: boolean; importInDom: boolean; returns: { open: boolean; pending: boolean } }>(`(() => {
        const el = (q) => document.querySelector(q);
        const marks = [['table', 'table.stock-table'], ['divergences', '.stock-divergences'], ['sync', '.stock-sync'], ['sources', 'details.stock-sources'], ['import', 'details.stock-import'], ['returns', 'details.stock-returns']];
        const pos = marks.map(([n, q]) => [n, el(q)]).filter(([, e]) => e).sort((a, b) => a[1].compareDocumentPosition(b[1]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1).map(([n]) => n);
        const d = el('.stock-divergences');
        return { order: pos, divergences: d.querySelectorAll('li').length, empty: d.querySelector('.empty')?.textContent.trim() ?? '',
          sources: { open: el('details.stock-sources').open, has: document.querySelectorAll('.stock-summary ul li').length > 0 },
          importOpen: el('details.stock-import').open, importInDom: !!el('details.stock-import .import-panel input[type=file], details.stock-import .import-panel .file-drop, details.stock-import .import-panel button'),
          returns: { open: el('details.stock-returns').open, pending: (el('details.stock-returns .badge')?.textContent ?? '') !== '' && !!el('details.stock-returns .return-decision') } }; })()`);
      const expected = ['table', 'divergences', 'sync', 'sources', 'import', 'returns'].filter((x) => x !== 'table' || seen.order.includes('table'));
      assert.deepEqual(seen.order, expected, `${width}: order — ${seen.order.join(' → ')}`);
      // Шаг R7 (решение владельца 2026-12-20): сравнение — только с источником остатков; без него — «No stock data yet» (с источником проверяет и тест R7)
      if (seen.divergences === 0) assert.ok(seen.empty.startsWith(seen.sources.has ? t.divergences.agree : t.noData), `${width}: empty divergences say the figures agree, or that there is no stock data — ${seen.empty}`);
      assert.equal(seen.sources.open, !seen.sources.has, `${width}: sources open only while there is none`);
      assert.deepEqual([seen.importOpen, seen.importInDom], [false, true], `${width}: the stock file folded, its panel on the page`);
      assert.equal(seen.returns.open, seen.returns.pending, `${width}: returns open only with a decision waiting`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
    }
  } finally {
    await b.evaluate(`(localStorage.removeItem('repracer.inventory.open'), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 157 (#28): Stop pricing leads with one status line, then the stop controls; the kinds table and the audit log are folded but on the page; quiet system sections are one line', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(localStorage.removeItem('repracer.stop.open'), true)`);
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
      await settled(b, `${width}: shadow`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/stop`)}, true)`);
      await settled(b, `${width}: stop`);
      await waitFor(b, `!!document.querySelector('.stop-headline')`, `${width}: the status line`);
      const seen = await b.evaluate<{ statusFirst: boolean; safeBesideButton: boolean; headline: string; order: string[]; kindsOpen: boolean; kindsRows: number; auditOpen: boolean; quiet: boolean; systemSections: number; how: string }>(`(() => {
        const content = document.querySelector('.world-content section');
        const order = [...content.children].map((c) => c.matches('section.stop-first') ? 'first' : c.matches('section.stop-human') ? 'human' : c.matches('details.stop-kinds') ? 'kinds'
          : c.matches('details.stop-audit') ? 'audit' : c.matches('.stop-system-quiet, section.stop-system, section.stop-distrust') ? 'system' : '').filter(Boolean);
        const kinds = document.querySelector('details.stop-kinds'); const audit = document.querySelector('details.stop-audit'); const quiet = document.querySelector('.stop-system-quiet');
        const first = content.querySelector('section.stop-first'); const action = first?.querySelector('.stop-first-action');
        return { statusFirst: first?.firstElementChild === first?.querySelector('.stop-headline'),
          safeBesideButton: !!action && action.firstElementChild?.tagName === 'BUTTON' && action.querySelector(':scope > .pause-safe') !== null,
          headline: document.querySelector('.stop-headline').textContent.trim(),
          order: [...new Set(order)], kindsOpen: kinds.open, kindsRows: kinds.querySelectorAll('tbody tr').length, auditOpen: audit.open, quiet: !!quiet,
          systemSections: document.querySelectorAll('section.stop-system, section.stop-distrust').length, how: quiet ? quiet.querySelector('details').textContent : '' }; })()`);
      /**
       * Трек R, R5 (изменённое ожидание, проверяет новое место): строка состояния открывает блок остановки, блок — первый на экране, «Pause is safe» —
       * рядом с кнопкой в том же блоке (прежде — отдельная плашка, а строка состояния сразу за ней)
       */
      assert.ok(seen.statusFirst && seen.safeBesideButton && seen.headline !== '', `${width}: the status line opens the stop block, «Pause is safe» beside the button — ${JSON.stringify(seen)}`);
      // Шаг 191 (B): журнал аудита — выше справки о трёх видах остановки
      assert.deepEqual(seen.order, ['first', 'human', 'system', 'audit', 'kinds'], `${width}: the stop block, stop controls, system, the audit log, then the kinds reference`);
      assert.deepEqual([seen.kindsOpen, seen.kindsRows, seen.auditOpen], [false, 3, false], `${width}: the kinds table and the audit log folded, the table on the page`);
      assert.ok(seen.quiet ? seen.systemSections === 0 && seen.how.includes(en.ui.stop.systemTitle) && seen.how.includes(en.ui.stop.distrustTitle) : seen.systemSections === 2,
        `${width}: no system stops — one line with the explanations on demand; some — the sections`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
    }
  } finally {
    await b.evaluate(`(localStorage.removeItem('repracer.stop.open'), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 156 (#25): Channels — one row per channel account with its mode and setup state; an incomplete setup is open, a complete one folded; the choice is remembered', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const s = en.ui.connections.setup;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const go = async (route: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`); await settled(b, route); };
  await b.evaluate(`(localStorage.removeItem('repracer.channels.open'), true)`);
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await go('shadow');
      await go('channels');
      await waitFor(b, `!!document.querySelector('details.account-row')`, `${width}: account rows`);
      const rows = await b.evaluate<Array<{ open: boolean; pills: string[]; inside: boolean }>>(`[...document.querySelectorAll('details.account-row')].map((d) => ({ open: d.open,
        pills: [...d.querySelectorAll(':scope > summary .badge')].map((x) => x.textContent.trim()), inside: !!d.querySelector(':scope > article.account .account-writers') }))`);
      assert.ok(rows.length > 0, `${width}: one row per account`);
      for (const r of rows) {
        const setup = r.pills.find((p) => p === s.complete || p.startsWith(s.incomplete('').trim())) ?? '';
        assert.equal(r.pills.length, 2, `${width}: the row says the mode and the setup state — ${r.pills.join(' | ')}`);
        assert.equal(r.open, setup !== s.complete, `${width}: «${setup}» — ${setup === s.complete ? 'folded' : 'open'}`);
        assert.ok(r.inside, `${width}: the sections stay inside the row`);
      }
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
    }
    // Свёрнутое зрителем остаётся свёрнутым после ухода с экрана
    await b.setViewport(1440, 900);
    const first = await b.evaluate<boolean>(`document.querySelector('details.account-row').open`);
    await b.evaluate(`(document.querySelector('details.account-row > summary').click(), true)`);
    await waitFor(b, `document.querySelector('details.account-row').open === ${!first}`, 'a click toggles the row');
    await go('shadow');
    await go('channels');
    await waitFor(b, `!!document.querySelector('details.account-row')`, 'account rows again');
    assert.equal(await b.evaluate<boolean>(`document.querySelector('details.account-row').open`), !first, 'the viewer choice is remembered');
  } finally {
    await b.evaluate(`(localStorage.removeItem('repracer.channels.open'), true)`);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 154 (#29): a helper text shows one sentence and the rest behind «Learn more» — every console screen, with a positive control', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.setColorScheme('light');
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const visit = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
    await new Promise((x) => setTimeout(x, 300));
  };
  const found: Record<string, string[]> = {};
  for (const route of HELP_ROUTES) {
    await visit(route);
    const f = await b.evaluate<string[]>(LONG_HELP);
    if (f.length) found[route] = f;
  }
  assert.deepEqual(found, {}, 'every helper text: one sentence in view, the rest behind «Learn more»');
  // «Learn more» раскрывает остальное и не повторяет первую фразу (правило шага 153 — на всех подсказках)
  await visit('stop');
  const more = await b.evaluate<number>(`document.querySelectorAll('.world-content p.has-more').length`);
  assert.ok(more > 0, 'stop: long helper texts have «Learn more»');
  assert.deepEqual(await b.evaluate<string[]>(LEARN_MORE_REPEATS), [], 'stop: «Learn more» adds, never repeats');
  await b.evaluate(`(document.querySelector('.world-content p.has-more button.link').click(), true)`);
  await waitFor(b, `!document.querySelector('.world-content p.has-more span').hidden`, 'a click shows the rest');
  // Положительный контроль: подзаголовок раздела в три фразы и 300 знаков без «Learn more» — находка
  const long = 'This is a long helper text that explains a screen in more words than anyone reads at once. It goes on with a second sentence that adds a detail. And a third one closes it with yet another remark for good measure, so it is long.';
  await b.evaluate(`(document.querySelector('.world-content section').insertAdjacentHTML('beforeend', '<p class="section-sub">' + ${JSON.stringify(long)} + '</p>'), true)`);
  assert.equal((await b.evaluate<string[]>(LONG_HELP)).length, 1, 'control: a long multi-sentence helper text in view is found');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 152 (#27, UX-04): Costs & floors — a missing bound is «Not set» in the body font, never «not set: not set»; 1440 fits, 375 keeps the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const p = en.ui.products;
  boundsPatch = (body) => {
    const i = body.items[0];
    if (i) Object.assign(i, { minPrice: p.notSet, minPriceMissing: true, maxPrice: p.notSet, maxPriceMissing: true });
  };
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${width}: offers`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
      await settled(b, `${width}: costs & floors`);
      await waitFor(b, `!!document.querySelector('.costs table tbody tr')`, `${width}: the bounds index`);
      const seen = await b.evaluate<{ first: Array<{ text: string; mono: boolean }>; debug: string[] }>(`(() => {
        const row = document.querySelector('.costs table tbody tr');
        return { first: [...row.querySelectorAll('td.empty-value')].map((td) => ({ text: td.textContent.trim(), mono: td.classList.contains('cur') })),
          debug: [...document.querySelectorAll('.costs table td')].map((td) => td.textContent).filter((t) => /no value|not set: not set/.test(t)) }; })()`);
      assert.deepEqual(seen.first, [{ text: p.notSet, mono: false }, { text: p.notSet, mono: false }], `${width}: missing bounds are words in the body font`);
      assert.deepEqual(seen.debug, [], `${width}: no debug placeholder in the index`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
    }
  } finally {
    boundsPatch = null;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 151 (#27): Competition leads with right now and the Buy Box share side by side; the competitor table full width; the channel summary folded but on the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Мир ЕС шагов 107 и 109: у предложения шага 107 — снимок с таблицей конкурентов, у предложения шага 109 — сводка канала (группы и купоны)
  currentApi = step107Api;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    // Тот же адрес экран не перерисовывает — раскрытое на прошлой ширине осталось бы раскрытым: сначала другой экран
    const open = async (writeScopeId: string, what: string) => {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${what}: offers`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/competition/${encodeURIComponent(writeScopeId)}`)}, true)`);
      await settled(b, what);
      await waitFor(b, `!!document.querySelector('.competition-top')`, `${what}: the top row`);
    };
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await open(step107.writeScopeId, `${width}: competition with a snapshot`);
      const seen = await b.evaluate<{ top: string[]; next: string; sameRow: boolean; rows: number; tableInTop: boolean }>(`(() => {
        const top = document.querySelector('.competition-top'); const now = top.querySelector('.competition-now'); const share = top.querySelector('.competition-share');
        const next = top.nextElementSibling;
        return { top: [...top.children].map((c) => c.className), next: next ? next.className : '',
          sameRow: Math.abs(now.getBoundingClientRect().top - share.getBoundingClientRect().top) < 2,
          rows: next ? next.querySelectorAll('table tbody tr').length : 0, tableInTop: !!top.querySelector('table') }; })()`);
      assert.deepEqual(seen.top, ['card competition-now', 'card competition-share'], `${width}: right now and the Buy Box share first`);
      assert.equal(seen.tableInTop, false, `${width}: the competitor table is not squeezed into the row`);
      assert.equal(seen.next, 'card competition-offers', `${width}: the competitor table right after the row, full width`);
      assert.ok(seen.rows > 0, `${width}: the competitor table has its rows`);
      assert.equal(seen.sameRow, width === 1440, `${width}: ${width === 1440 ? 'side by side' : 'one column'}`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);

      await open(step109.writeScopeId, `${width}: competition with a channel summary`);
      const summary = await b.evaluate<{ open: boolean; segments: number; coupons: number; title: string }>(`(() => { const d = document.querySelector('details.competition-summary');
        return { open: d.open, segments: d.querySelectorAll('ul.segments li').length, coupons: d.querySelectorAll('ul.coupons li').length, title: d.querySelector('summary').textContent.trim() }; })()`);
      assert.equal(summary.title, en.ui.competition.summary.title('Amazon'), `${width}: the summary line names it`);
      assert.ok(!summary.open && summary.segments > 0 && summary.coupons > 0, `${width}: the summary is folded, its groups and coupons on the page — ${JSON.stringify(summary)}`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll with the summary`);
      await b.evaluate(`(document.querySelector('details.competition-summary > summary').click(), true)`);
      await waitFor(b, `document.querySelector('details.competition-summary').open`, `${width}: a click opens the summary`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out of the open summary`);
    }
  } finally {
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 150 (#27): strategies are a table — strategy, goal, offers, last change; parameters and versions folded under Details but on the page', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const t = en.ui.strategies;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      // Тот же адрес экран не перерисовывает — раскрытое на прошлой ширине осталось бы раскрытым: сначала другой экран
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${width}: offers`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/strategies`)}, true)`);
      await settled(b, `${width}: strategies`);
      await waitFor(b, `!!document.querySelector('table.strategies-table tbody tr')`, `${width}: the strategies table`);
      const seen = await b.evaluate<{ heads: string[]; rows: number; open: boolean[]; params: string[]; versions: number[]; goals: string[]; last: string[] }>(`(() => {
        const table = document.querySelector('table.strategies-table'); const rows = [...table.querySelectorAll('tbody tr')];
        return { heads: [...table.querySelectorAll('thead th')].map((x) => x.textContent.trim()).filter((x) => x !== ''), rows: rows.length,
          open: rows.map((r) => r.querySelector('details.strategy-details').open),
          params: rows.map((r) => r.querySelector('details.strategy-details .strategy-params').textContent.trim()),
          versions: rows.map((r) => r.querySelectorAll('details.strategy-details ul.versions li').length),
          goals: rows.map((r) => r.querySelector('td.strategy-goal').textContent.trim()),
          last: rows.map((r) => r.querySelector('td.strategy-last').textContent.trim()) }; })()`);
      assert.deepEqual(seen.heads.slice(0, 4), [t.table.strategy, t.table.goal, t.table.offers, t.table.lastChange], `${width}: the columns`);
      assert.ok(seen.rows > 0 && seen.open.every((x) => !x), `${width}: Details folded on every row`);
      assert.ok(seen.params.every((x) => x !== '') && seen.versions.every((n) => n >= 1), `${width}: parameters and versions stay on the page under Details`);
      const goals = Object.values(t.goals);
      assert.ok(seen.goals.every((g) => goals.some((x) => g.startsWith(x))), `${width}: every row says its goal — ${seen.goals.join(' | ')}`);
      assert.ok(seen.last.every((x) => /^v\d+/.test(x) && !x.includes(en.ui.common.noValue)), `${width}: every row shows its last version — ${seen.last.join(' | ')}`);
      assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${width}: no sideways scroll`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${width}: nothing sticks out`);
      await b.evaluate(`(document.querySelector('table.strategies-table details.strategy-details > summary').click(), true)`);
      await waitFor(b, `document.querySelector('table.strategies-table details.strategy-details').open`, `${width}: a click opens Details`);
    }
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 184.1: тест, упавший посреди цикла по языкам, не роняет следующие. Выбор языка — кука на год (`repracer_locale`): CI шага 184 — шаг 107
 * упал в немецком, испанском или французском, кука осталась, и каждый следующий тест 60 с ждал английский экран входа: ещё 30 тестов по 60 с, шард
 * снят пределом 40 минут раньше, чем напечатал саму ошибку. Пара тестов: первый оставляет экран входа на испанском, как упавший; второй ждёт
 * английский
 */
test('step 184.1 (a): a test leaves the login screen in Spanish, as a test that fails inside its language loop', async () => {
  const b = browser!;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await chooseLanguage(b, 'Español');
  await b.waitText(es.ui.app.login.roleCan.OWNER);
});

test('step 184.1 (b): the next test starts on the English login screen all the same', async () => {
  const b = browser!;
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER, 10_000);
  assert.equal(await b.evaluate<string>('document.documentElement.lang'), 'en', 'the page is English');
});

/**
 * Шаг 187 (письмо Мердана 28.11, §5): себестоимость и комиссии одного предложения — вводом на его странице, без таблицы. Поля стоят с нынешними
 * значениями; «Save» без изменений недоступна и говорит почему; сохранённое видно в расчёте пола той же страницы (себестоимость и комиссия)
 */
test('step 187 (Merdan 28.11, §5): one offer — unit cost and fees typed on its floor page, saved, and the floor calculation shows them', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const t = en.ui.bounds.costEntry;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
  await settled(b, 'offers');
  const page = await b.evaluate<string>(`document.querySelector('table.products tbody tr a.secondary-link').getAttribute('href')`);
  await b.evaluate(`(location.hash = ${JSON.stringify(page)}, true)`);
  await settled(b, 'floor page');
  await waitFor(b, `!!document.querySelector('section.cost-entry')`, 'the unit cost card is on the floor page');
  const form = await b.evaluate<{ title: string; labels: string[]; disabled: boolean; hint: string }>(`(() => {
    const c = document.querySelector('section.cost-entry'); const btn = [...c.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.save)});
    return { title: c.querySelector('h3').textContent.trim(), labels: [...c.querySelectorAll('label')].map((l) => l.textContent.trim()), disabled: btn ? btn.disabled : null, hint: c.textContent }; })()`);
  assert.equal(form.title, t.title);
  assert.ok([t.unitCost('EUR'), t.feePercent, t.fixedFee('EUR')].every((l) => form.labels.some((x) => x.startsWith(l))), `the three fields — ${form.labels.join(' | ')}`);
  const set = (name: string, value: string) => b.evaluate(`(() => { const i = document.querySelector('section.cost-entry input[name="${name}"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  // Ничего не введено — «Save» недоступна и говорит почему; неверное число — тоже
  for (const name of ['unitCost', 'feePercent', 'fixedFee']) await set(name, '');
  await waitFor(b, `[...document.querySelectorAll('section.cost-entry button')].some((x) => x.disabled && x.title === ${JSON.stringify(t.why.nothing)})`, 'nothing typed — the button says why');
  await set('unitCost', '7,505');
  await waitFor(b, `[...document.querySelectorAll('section.cost-entry button')].some((x) => x.disabled && x.title === ${JSON.stringify(t.why.invalid)})`, 'three decimals — the button says why');
  await set('unitCost', '7.50');
  await set('feePercent', '12.5');
  await set('fixedFee', '0.40');
  // Кнопка становится доступной после перерисовки — нажатие раньше ушло бы в недоступную кнопку
  await waitFor(b, `[...document.querySelectorAll('section.cost-entry button')].some((x) => x.textContent.trim() === ${JSON.stringify(t.save)} && !x.disabled)`, 'Save is available');
  await b.evaluate(`([...document.querySelectorAll('section.cost-entry button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.save)}).click(), true)`);
  // Ответ сохранения — строка карточки (подсказка формы тоже говорит статусом и стоит там всегда)
  await waitFor(b, `!!document.querySelector('section.cost-entry > p.notice, section.cost-entry > p.error')`, 'the save answers').catch(async (e: unknown) => {
    const card = await b.evaluate<string>(`(() => { const c = document.querySelector('section.cost-entry'); return c ? c.outerHTML.slice(0, 1500) : 'no card: ' + location.hash; })()`);
    throw new Error(`${e instanceof Error ? e.message : String(e)} — ${card}`);
  });
  assert.equal(await b.evaluate<string>(`document.querySelector('section.cost-entry > p.error')?.textContent.trim() ?? ''`), '', 'no error on save');
  assert.equal(await b.evaluate<string>(`document.querySelector('section.cost-entry > p.notice').textContent.trim()`), t.saved, 'the save says it is saved');
  // Расчёт пола той же страницы — новые себестоимость и комиссия (панель свёрнута, но содержимое на странице)
  await waitFor(b, `[...document.querySelectorAll('details.calc .cost-lines li')].map((x) => x.textContent).join(' | ').includes('€7.50')`, 'the unit cost in the calculation');
  const lines = await b.evaluate<string>(`[...document.querySelectorAll('details.calc .cost-lines li')].map((x) => x.textContent.trim()).join(' | ')`);
  assert.match(lines, /€7\.50/, `unit cost — ${lines}`);
  assert.match(lines, /12\.5/, `fee — ${lines}`);
  assert.match(lines, /€0\.40/, `fixed fee — ${lines}`);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 188 (письмо Мердана 28.11, §2–§3; Р-254): вторичные ссылки строки Offers — под раскрытием «⋯» (свёрнуто, по нажатию — три ссылки
 * на виду), у колонки действий — заголовок; Costs & floors — массовая правка границ первой и главной кнопкой, оба импорта — раскрываемыми
 * разделами, свёрнутыми по умолчанию: кнопка импорта и адрес раздела его раскрывают и приводят к нему. На 1440 и 375 страница не уезжает
 * вбок, ничто не выступает из рамки, на телефоне касание — 44 px
 */
test('step 188 (Merdan 28.11, §2–§3): «⋯» opens the secondary links of an Offers row; Costs & floors — bulk edit first, the imports folded and opened by their buttons and address', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const p = en.ui.products;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const go = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
  };
  const inWindow = (id: string) => `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight - 40; })()`;
  const fits = async (what: string, width: number) => {
    const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
    assert.ok(fit.scrollWidth <= fit.width, `${what}: no sideways scroll — ${fit.out.join('; ')}`);
    assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `${what}: nothing sticks out of its frame`);
    if (width === 375) assert.deepEqual(await b.evaluate<string[]>(SMALL_TARGETS), [], `${what}: touch targets`);
  };
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await go('products');
      await waitFor(b, `!!document.querySelector('table.products tbody tr details.row-more')`, `${width}: the «⋯» of an offer row`);
      assert.equal(await b.evaluate<string>(`[...document.querySelectorAll('table.products thead th')].at(-1).textContent.trim()`), p.columns.actions, `${width}: the actions column has a header`);
      const row = `document.querySelector('table.products tbody tr details.row-more')`;
      const shown = `[...${row}.querySelectorAll('a.secondary-link')].filter((a) => a.checkVisibility()).length`;
      assert.deepEqual(await b.evaluate<[boolean, number, string]>(`[${row}.open, ${shown}, ${row}.querySelector('summary').getAttribute('aria-label')]`), [false, 0, p.moreActions],
        `${width}: the secondary links are folded under «⋯» with a spoken name`);
      await b.evaluate(`(${row}.querySelector('summary').click(), true)`);
      await waitFor(b, `${row}.open && ${shown} === 3`, `${width}: «⋯» shows the three secondary links`);
      await fits(`${width} offers, «⋯» open`, width);
      if (width === 1440) {
        assert.deepEqual(await b.evaluate<string[]>(NUM_ALIGN), [], 'Offers: number headers are aligned with the numbers');
        // Положительный контроль [Р-94]: подпись числовой колонки слева от её чисел — находка правила
        await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<table id="align-control"><thead><tr><th class="num" style="text-align:left">Control price</th></tr></thead><tbody><tr><td class="num">$1,234.00</td></tr></tbody></table>'), true)`);
        const control = await b.evaluate<string[]>(NUM_ALIGN);
        await b.evaluate(`(document.getElementById('align-control').remove(), true)`);
        assert.ok(control.some((x) => x.includes('Control price')), `control: a header left of its numbers is a finding — ${JSON.stringify(control)}`);
      }

      await b.evaluate(`(localStorage.removeItem('repracer.costs.open'), true)`);
      await go('costs');
      await waitFor(b, `document.querySelectorAll('details.import-section').length === 2 && !!document.querySelector('.costs .page-actions button.primary')`, `${width}: the import sections and the bulk edit button`);
      const page = await b.evaluate<{ first: string; primary: boolean; open: boolean[]; titles: string[] }>(`(() => { const first = document.querySelector('.costs .page-actions button');
        const s = [...document.querySelectorAll('details.import-section')];
        return { first: first.textContent.trim(), primary: first.classList.contains('primary'), open: s.map((d) => d.open), titles: s.map((d) => d.querySelector(':scope > summary').textContent.trim()) }; })()`);
      assert.deepEqual(page, { first: en.ui.costs.bulkEditAction, primary: true, open: [false, false], titles: [en.ui.imports.titles.COSTS, en.ui.imports.titles.BOUNDS] },
        `${width}: bulk edit first and primary; both imports folded`);
      await fits(`${width} costs, folded`, width);
      if (width === 1440) assert.deepEqual(await b.evaluate<string[]>(NUM_ALIGN), [], 'Costs & floors: number headers are aligned with the numbers');
      await b.click(en.ui.costs.importAction, '.costs .page-actions button');
      await waitFor(b, `document.getElementById('cost-import-section').open && ${inWindow('cost-import')}`, `${width}: «${en.ui.costs.importAction}» opens the section and brings it into the window`);
      await fits(`${width} costs, the unit-cost import open`, width);
      await b.click(en.ui.costs.bulkEditAction, '.costs .page-actions button');
      await waitFor(b, inWindow('bounds-edit'), `${width}: «${en.ui.costs.bulkEditAction}» brings the bulk edit into the window`);
    }
    // Адрес раздела (онбординг, прежний `cost-import`) раскрывает свой раздел, даже свёрнутый памятью браузера
    await b.setViewport(1440, 900);
    await b.evaluate(`(localStorage.setItem('repracer.costs.open', JSON.stringify({ 'cost-import': false })), true)`);
    await go('products');
    await go('costs/import');
    await waitFor(b, `document.getElementById('cost-import-section')?.open === true`, 'costs/import opens the unit-cost import');
  } finally {
    await b.evaluate(`(localStorage.removeItem('repracer.costs.open'), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 189 (#27, пункты 3 и 17 ретеста Мердана 28.11; Р-146).
 * (3) Подписи числовых колонок предпросмотров массовых операций — числовые и стоят над своими числами: правка границ и назначение
 * стратегии (примерку импорта держит смоук шага 99, остальные экраны — обход шага 96.2). Положительный контроль нового правила — подпись
 * без пометки над числами, совпавшая по краю.
 * (17) Строка выбора «N selected · M outside current view» держится под верхней панелью, пока листаются строки таблицы выбора, и ничто
 * не рисуется поверх неё; шапка таблицы, которая держится на экране (шаг 182), стоит под строкой — Costs & floors, Strategies, Offers.
 * На телефоне строка — на своём месте (закреплённая заняла бы пятую часть экрана), страница не уезжает вбок
 */
test('step 189 (#27, items 3 and 17): number headers over their numbers in the bulk previews; the selection line stays under the top bar while the rows scroll', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  const t = en.ui.selection;
  try {
    await b.setViewport(1440, 900);
    await b.setColorScheme('light');
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (route: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`); await settled(b, route); };
    const setField = (scope: string, label: string, tag: 'select' | 'input', value: string) => b.evaluate(`(() => {
      const f = [...document.querySelectorAll(${JSON.stringify(`${scope} .field`)})].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(label)});
      const el = f.querySelector(${JSON.stringify(tag)});
      Object.getOwnPropertyDescriptor(${tag === 'select' ? 'HTMLSelectElement' : 'HTMLInputElement'}.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event(${JSON.stringify(tag === 'select' ? 'change' : 'input')}, { bubbles: true })); return true; })()`);

    // (3) Контроли [Р-94]: подпись без пометки над числами — находка, даже если она стоит по правому краю; числовая подпись над суммами
    // без пометки — тоже; колонка ссылок строки с классом `num`, но без цифр, — не числа
    await go('costs');
    await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<table id="align-control-189"><thead><tr><th style="text-align:right">Control amount</th><th class="num">Control total</th><th></th></tr></thead><tbody><tr><td class="num">$1,234.00</td><td>$5,678.00</td><td class="num"><a href="#">Why this price</a></td></tr></tbody></table>'), true)`);
    const control = await b.evaluate<string[]>(NUM_ALIGN);
    await b.evaluate(`(document.getElementById('align-control-189').remove(), true)`);
    assert.ok(control.some((x) => x.includes('Control amount') && x.includes('header over numbers is not marked')), `control: an unmarked header over numbers is a finding — ${JSON.stringify(control)}`);
    assert.ok(control.some((x) => x.includes('Control total') && x.includes('numbers under a number header are not marked')), `control: unmarked numbers under a number header are a finding — ${JSON.stringify(control)}`);
    assert.ok(!control.some((x) => x.includes('(empty header)')), `control: a link column is not a number column — ${JSON.stringify(control)}`);

    // (3) Предпросмотр правки границ: два предложения, минимальная цена +5 %
    await waitFor(b, `document.querySelectorAll('.costs table.selectable tbody tr td.pick input').length > 2`, 'rows to pick on Costs & floors');
    await b.evaluate(`([...document.querySelectorAll('.costs table.selectable tbody tr td.pick input')].slice(0, 2).forEach((x) => x.click()), true)`);
    await waitFor(b, `document.querySelector('.costs .selection-count')?.textContent.trim() === ${JSON.stringify(t.counter(2, 0))}`, 'two selected', 10_000);
    const e = en.ui.boundsEdit;
    await setField('.bounds-edit', e.minPrice, 'select', 'PERCENT');
    await new Promise((x) => setTimeout(x, 200));
    await setField('.bounds-edit', e.percentLabel, 'input', '5');
    await new Promise((x) => setTimeout(x, 200));
    await b.click(e.plan, '.bounds-edit button');
    await new Promise((x) => setTimeout(x, 300));
    await runPendingJobs(colorsLive);
    await waitFor(b, `document.querySelectorAll('.bounds-edit section.diff tbody tr').length === 2`, 'the bounds preview lists the two offers', 20_000);
    assert.deepEqual(await b.evaluate<string[]>(NUM_ALIGN), [], 'the bounds bulk-edit preview: every number header is marked and stands over its numbers');
    await b.click(e.back, '.bounds-edit button');

    // (3) Предпросмотр назначения стратегии
    await go('strategies');
    await waitFor(b, `/selected/.test(document.querySelector('.pick-card .selection-bar .selection-count')?.textContent ?? '')`, 'the selection bar of the assignment');
    await setField('', en.ui.strategies.name, 'input', 'Smoke 189');
    await new Promise((x) => setTimeout(x, 200));
    await b.click(en.ui.strategies.preview, '.pick-card button');
    await new Promise((x) => setTimeout(x, 300));
    await runPendingJobs(colorsLive);
    await waitFor(b, `document.querySelectorAll('section.preview tbody tr').length > 0`, 'the strategy preview', 20_000);
    assert.deepEqual(await b.evaluate<string[]>(NUM_ALIGN), [], 'the strategy preview: every number header is marked and stands over its numbers');

    // (17) Строка выбора держится под верхней панелью, пока листаются строки. Прокрутка и замер — порознь: высоту строки для шапки таблицы
    // отдаёт ResizeObserver к следующему кадру (строка на раннере CI переносится во второй ряд), замер ждёт, пока высота догонит строку
    const scrollInto = (table: string) => b.evaluate<number | null>(`(() => {
      const tb = document.querySelector(${JSON.stringify(table)}); if (!tb) return null;
      const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
      document.body.style.paddingBottom = window.innerHeight + 'px';
      window.scrollTo(0, 0);
      // начало таблицы уходит выше верхней панели на 160 px — её строки ещё на экране
      const want = tb.getBoundingClientRect().top - top + 160;
      window.scrollTo(0, want);
      // + 0: отрицательный ноль протокол отладки не передаёт значением
      return Math.round(want - window.scrollY) + 0; })()`);
    const caughtUp = (count: string) => `(() => { const line = document.querySelector(${JSON.stringify(count)})?.closest('.selection-sticky'); if (!line) return true;
      return Math.abs(parseFloat(getComputedStyle(line.parentElement).getPropertyValue('--selection-h')) - line.getBoundingClientRect().height) <= 1; })()`;
    const pinned = (table: string, count: string) => b.evaluate<{ top: number; count: number; covered: string; edge: number | null; th: number; rows: number }>(`(() => {
      const tb = document.querySelector(${JSON.stringify(table)}), c = document.querySelector(${JSON.stringify(count)});
      const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
      const r = c.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + r.height / 2);
      const line = c.closest('.selection-sticky');
      return { top: Math.round(top), count: Math.round(r.top), covered: hit && c.contains(hit) ? '' : hit ? hit.tagName + '.' + hit.className : 'nothing',
        edge: line ? Math.round(line.getBoundingClientRect().bottom) : null, th: Math.round(tb.querySelector('thead th').getBoundingClientRect().top),
        rows: tb.querySelectorAll('tbody tr').length }; })()`);
    const unscroll = () => b.evaluate(`(document.body.style.paddingBottom = '', window.scrollTo(0, 0), true)`);
    const screens = [
      { route: 'costs', pick: '.costs table.selectable tbody tr td.pick input', table: '.costs table.selectable', count: '.costs .selection-count', header: true },
      { route: 'strategies', pick: null, table: '.pick-card table.strategy-picks', count: '.pick-card .selection-count', header: false },
      { route: 'products', pick: 'table.products tbody tr td.pick input.row-check', table: 'table.products', count: '.offers-selection .selection-count', header: true },
    ] as const;
    await b.setViewport(1440, 600);
    for (const s of screens) {
      await go(s.route);
      await waitFor(b, `!!document.querySelector(${JSON.stringify(s.table)}) && /selected/.test(document.querySelector(${JSON.stringify(s.count)})?.textContent ?? '')`, `${s.route}: the selection line`);
      if (s.pick) {
        await b.evaluate(`([...document.querySelectorAll(${JSON.stringify(s.pick)})].slice(0, 3).forEach((x) => x.click()), true)`);
        await waitFor(b, `document.querySelector(${JSON.stringify(s.count)}).textContent.trim() === ${JSON.stringify(t.counter(3, 0))}`, `${s.route}: three selected`, 10_000);
      }
      const missed = await scrollInto(s.table);
      assert.ok(missed !== null && Math.abs(missed) <= 1, `${s.route}: the page scrolled into the rows — missed by ${missed}px`);
      await waitFor(b, caughtUp(s.count), `${s.route}: the measured height of the selection line catches up with the line`, 5_000);
      const p = await pinned(s.table, s.count);
      await unscroll();
      assert.ok(p.rows >= 3, `${s.route}: rows to scroll — ${JSON.stringify(p)}`);
      assert.ok(p.count >= p.top && p.count <= p.top + 40, `${s.route}: the selection line stays under the top bar while the rows scroll — the counter at ${p.count}px, the top bar ends at ${p.top}px`);
      assert.equal(p.covered, '', `${s.route}: nothing is drawn over the selection line`);
      if (s.header) assert.ok(p.edge !== null && Math.abs(p.th - p.edge) <= 1, `${s.route}: the table header stays right under the selection line — ${JSON.stringify(p)}`);
    }
    // Телефон: строка — на своём месте, страница не уезжает вбок, ничто не выступает из рамки
    await b.setViewport(375, 812);
    for (const s of screens) {
      await go(s.route);
      await waitFor(b, `/selected/.test(document.querySelector(${JSON.stringify(s.count)})?.textContent ?? '')`, `375 ${s.route}: the selection line`);
      assert.equal(await b.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(s.count)}).closest('.selection-sticky') ?? document.body).position`), 'static', `375 ${s.route}: on a phone the selection line stays in place`);
      const fit = await b.evaluate<{ scrollWidth: number; width: number; out: string[] }>(PAGE_FIT);
      assert.ok(fit.scrollWidth <= fit.width, `375 ${s.route}: no sideways scroll — ${fit.out.join('; ')}`);
      assert.deepEqual(await b.evaluate<string[]>(OUT_OF_BOX), [], `375 ${s.route}: nothing sticks out of its frame`);
    }
  } finally {
    await b.setViewport(1440, 900);
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 191 (отчёт Мердана 2 декабря, A1; 3 декабря, E2–E3): строка состояния — свой запрос; остановка и возобновление на том же экране
 * его ключ не меняли, и строка показывала прежнее до перезагрузки. Теперь — без перезагрузки в обе стороны. Resume — в карточке
 * остановленной цели; у остановок — знак «стоп», у свежести — часы, и красный тон — только у остановок
 */
test('step 191 (A1, E2, E3): the status line follows stop and resume without a reload; Resume sits on the stopped card; stale data never wears the stop colour', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const s = en.ui.stop;
  const d = en.ui.app.dialog;
  // В скобках: `??` связывает слабее `===` — без них ожидание «текст === …» было бы истиной всегда (тавтология, найдена красным прогоном)
  const stopsPart = `(document.querySelector('.status-line [data-part="stops"]')?.textContent.trim() ?? '')`;
  const note = (text: string) => b.evaluate(`(() => { const t = document.querySelector('.confirm textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  let stopped = false;
  try {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/stop`)}, true)`);
    await settled(b, 'stop');
    await waitFor(b, `!!document.querySelector('.target-card.whole') && !!document.querySelector('.status-line [data-part="stops"]')`, 'the stop screen and its status line');
    assert.equal(await b.evaluate<string>(stopsPart), en.ui.statusLine.noStops, 'nothing stopped before the check');
    await b.click(s.stopTenant, '.target-card.whole button');
    await waitFor(b, `!!document.querySelector('.confirm textarea')`, 'the stop dialog');
    await note('Smoke 191: stop without a reload');
    await waitFor(b, `[...document.querySelectorAll('.confirm button')].some((x) => x.textContent.trim() === ${JSON.stringify(d.confirmStop)} && !x.disabled)`, 'the confirm button');
    await b.click(d.confirmStop, '.confirm button');
    stopped = true;
    // A1: строка состояния — сама, без перезагрузки страницы
    await waitFor(b, `${stopsPart} === ${JSON.stringify(en.ui.statusLine.stops(1))}`, 'A1: the status line shows the stop without a reload');
    assert.ok(await b.evaluate<boolean>(`!!document.querySelector('.status-line [data-part="stops"] svg.octicon') && document.querySelector('.status-line [data-part="stops"]').dataset.tone === 'stop'`),
      'E3: an active stop wears the stop sign and the stop tone');
    // E2: Resume — в карточке остановленного пространства, не только под «Active stops»
    await waitFor(b, `[...document.querySelectorAll('.target-card.whole button')].some((x) => x.textContent.trim() === ${JSON.stringify(s.resume)})`, 'E2: Resume on the stopped card');
    await b.click(s.resume, '.target-card.whole button');
    await waitFor(b, `!!document.querySelector('.confirm textarea')`, 'the resume dialog');
    await note('Smoke 191: resume without a reload');
    await waitFor(b, `[...document.querySelectorAll('.confirm button')].some((x) => x.textContent.trim() === ${JSON.stringify(d.confirmResume)} && !x.disabled)`, 'the confirm button');
    await b.click(d.confirmResume, '.confirm button');
    await waitFor(b, `${stopsPart} === ${JSON.stringify(en.ui.statusLine.noStops)}`, 'A1: the status line shows the resume without a reload');
    stopped = false;
    // B: пустое состояние журнала — с отступом слева, как заголовок раскрытого блока (правило CSS проверяется на настоящей разметке блока)
    const pad = await b.evaluate<{ empty: number; summary: number }>(`(() => { const d = document.querySelector('details.stop-audit'); d.open = true;
      const p = document.createElement('p'); p.className = 'muted empty'; p.textContent = ${JSON.stringify(s.auditEmpty)}; d.appendChild(p);
      const box = d.getBoundingClientRect().left; const sum = d.querySelector('summary'); const inner = parseFloat(getComputedStyle(sum).paddingLeft);
      const r = { empty: p.getBoundingClientRect().left - box, summary: inner }; p.remove(); return r; })()`);
    assert.ok(pad.empty >= pad.summary - 1, `B: the empty audit log is indented like its block title — ${JSON.stringify(pad)}`);
    assert.equal(s.auditEmpty, 'No events found for the selected date range.');
    assert.equal(s.auditColumns.who, 'Initiated by');
    // E3: свежесть — часы, а не знак «стоп», и не красный тон
    const freshness = await b.evaluate<Array<{ tone: string; icon: boolean }>>(`[...document.querySelectorAll('.status-line [data-part="freshness"]')].map((x) => ({ tone: x.dataset.tone, icon: !!x.querySelector('svg.octicon') }))`);
    for (const f of freshness) assert.ok(f.icon && f.tone !== 'stop', `E3: data freshness has its clock and is never the stop colour — ${JSON.stringify(f)}`);
  } finally {
    if (stopped) await b.evaluate(`(location.reload(), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 191 (отчёт Мердана 3 декабря, E3): старые данные не выглядят остановкой — у остановки знак «стоп» и красный, у устаревших данных часы и
 * тон внимания, у стареющих — часы и нейтральный; подписи разные. Строка состояния смоук-мира свежести не знает (хранилище в памяти), поэтому
 * её части свежести и остановок подставлены видом той же модели (`statusLineView`). Снимки обеих тем — при REPRACER_SMOKE_SHOTS
 */
test('step 191 (E3): side by side, a stop, stale and ageing data differ in colour, icon and label — light and dark, 1440 and 375', async () => {
  const b = browser!;
  const before = b.errors().length;
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  const now = '2026-12-03T12:00:00.000Z';
  const ago = (s: number) => new Date(Date.parse(now) - s * 1000).toISOString();
  const synthetic = statusLineView({
    worldId: 'x', now, tenantStop: null, activeStops: 1,
    accounts: [{ channelAccountId: 'a1', channel: 'AMAZON', marketplaces: ['ATVPDKIKX0DER'], authStatus: 'ACTIVE', writeMode: 'SHADOW' },
      { channelAccountId: 'a2', channel: 'WALMART', marketplaces: ['WALMART_US'], authStatus: 'ACTIVE', writeMode: 'SHADOW' }],
    freshness: [{ channelAccountId: 'a1', counted: 12, unread: 0, oldestAt: ago(2 * 3600 + 600) }, { channelAccountId: 'a2', counted: 5, unread: 0, oldestAt: ago(26 * 60) }],
    attention: { any: 0, byReason: { NO_UNIT_COST: 0, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } },
  }, en);
  // Шаг R1b: свежесть рисуется в записи аккаунта — подставляются и записи аккаунтов той же модели
  statusPatch = (body) => { body.stops = synthetic.stops; body.freshness = synthetic.freshness; body.accounts = synthetic.accounts; };
  currentApi = euApi;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    await waitFor(b, `document.querySelectorAll('.status-line [data-part="freshness"]').length === 2`, 'the status line with two freshness parts');
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await new Promise((r) => setTimeout(r, 300));
        const seen = await b.evaluate<Array<{ part: string; level: string | null; tone: string; icon: string; color: string; label: string }>>(`[...document.querySelectorAll('.status-line [data-part="stops"], .status-line [data-part="freshness"]')].map((x) => {
          const svg = x.querySelector('svg.octicon');
          return { part: x.dataset.part, level: x.dataset.level ?? null, tone: x.dataset.tone, icon: svg ? svg.querySelector('path').getAttribute('d').slice(0, 24) : '', color: svg ? getComputedStyle(svg).color : '',
            label: x.querySelector('.badge')?.textContent.trim() ?? x.textContent.trim() }; })`);
        const stop = seen.find((x) => x.part === 'stops')!;
        const stale = seen.find((x) => x.level === 'STALE')!;
        const ageing = seen.find((x) => x.level === 'AGEING')!;
        const where = `${scheme} ${width}`;
        assert.ok(stop && stale && ageing, `${where}: a stop and both freshness levels are on the line — ${JSON.stringify(seen)}`);
        assert.notEqual(stale.icon, stop.icon, `${where}: stale data has its own icon (a clock), not the stop sign`);
        assert.notEqual(stale.color, stop.color, `${where}: stale data is not the colour of a stop — ${stale.color} vs ${stop.color}`);
        assert.notEqual(ageing.color, stop.color, `${where}: ageing data is not the colour of a stop`);
        assert.deepEqual([stale.label, ageing.label], ['Stale data', 'Ageing data'], `${where}: the labels name data`);
        assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), `${where}: no sideways scroll`);
        if (shots) {
          const { mkdirSync, writeFileSync } = await import('node:fs');
          mkdirSync(shots, { recursive: true });
          writeFileSync(`${shots}/${scheme}-${width}-status-line-stop-vs-stale.jpg`, await b.screenshot());
        }
      }
    }
  } finally {
    statusPatch = null;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 193 (п. 6, проверка QA-A владельцем 2026-12-04): строка загрузки называла остаток до ошибки — «within 5 s», затем «within 4 s», —
 * а предел запроса один, 8 с (`REQUEST_TIMEOUT_MS`): число скакало и читалось как обещание. Строка называет сам предел
 */
test('step 193 (item 6): the loading line names the real request limit (8 s), not a countdown', async () => {
  const b = browser!;
  const before = b.errors().length;
  const base = currentApi;
  currentApi = (req) => (/\/stop\?/.test(req.url) ? new Promise((r) => setTimeout(r, 5_000)).then(() => base(req)) : base(req));
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/stop`)}, true)`);
    await waitFor(b, `document.querySelector('.world-content .loading') !== null`, 'the stop screen is loading');
    await new Promise((r) => setTimeout(r, 3_000));
    const line = await b.evaluate<string>(`document.querySelector('.world-content .loading')?.textContent ?? ''`);
    assert.equal(line, en.ui.app.loading(8), 'after 3 s of waiting the line still names the 8 s limit — it is not a countdown');
    await waitFor(b, `document.querySelector('.world-content .loading') === null`, 'the stop screen loaded');
  } finally {
    currentApi = base;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 193 (п. 4, проверка QA-A владельцем 2026-12-04): выборка Offers, которой ничего не подходит, оставляла пустое место — без слов, без
 * счётчиков и без пути назад. Теперь: «No offers match these filters», счётчики статусов на месте и с «of N in the workspace», кнопка сброса.
 * Найдено рядом: признак «фильтр задан» не знал фильтров Setup и Money (шаги 170–171) — пустая выборка по ним выглядела как пустое
 * пространство («No offers yet … connect a channel») и прятала ряд фильтров
 */
test('step 193 (item 4): an empty filtered Offers view says so, keeps the counters with «of N in the workspace» and resets the filters', async () => {
  const b = browser!;
  const before = b.errors().length;
  const p = en.ui.products;
  currentApi = colorsApi;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (path: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${path}`)}, true)`); await settled(b, path); };
    const rows = () => b.evaluate<number>(`document.querySelectorAll('table.products tbody tr').length`);
    await go('products');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 0`, 'the offers');
    const all = await rows();
    const body = () => b.evaluate<string>(`document.querySelector('.world-content').textContent`);
    // Поиск, которому ничего не подходит
    await go(`products/filter/${encodeURIComponent('q=no-such-offer-193')}`);
    await waitFor(b, `document.querySelector('.world-content').textContent.includes(${JSON.stringify(p.noMatch)})`, 'the empty selection says so');
    assert.equal(await rows(), 0);
    assert.ok(await b.evaluate<boolean>(`document.querySelector('.world-content .status-counters') !== null`), 'the status counters stay on an empty selection');
    assert.match(await b.evaluate<string>(`document.querySelector('.world-content .counters-of')?.textContent ?? ''`), /^of \d+ in the workspace$/, '«of N in the workspace» is visible under the filter');
    await b.click(p.resetFilters);
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length === ${all}`, 'reset brings every offer back');
    assert.equal(await b.evaluate<string>(`document.querySelector('.world-content input[type=search]').value`), '', 'the search box is cleared too');
    // Только фильтр Money, которому ничего не подходит: это не «пустое пространство», ряд фильтров на месте
    await go(`products/filter/${encodeURIComponent('money=CLEARANCE')}`);
    await waitFor(b, `document.querySelector('.world-content').textContent.includes(${JSON.stringify(p.noMatch)})`, 'the empty money selection says so');
    assert.ok(!(await body()).includes(en.ui.onboarding.empty.products), 'an empty selection is not an empty workspace');
    assert.ok(await b.evaluate<boolean>(`document.querySelector('.world-content form.filters') !== null`), 'the filters stay to change or reset them');
  } finally {
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 193 (п. 2, проверка QA-A владельцем 2026-12-04): карточка пространства называла «Decisions 24h» число проверок с повторами [Р-241]
 * (642 = 154 строки журнала + 384 + 104 повтора), а Overview — строки журнала (154). Подпись теперь называет то, что считает число, а
 * подсказка объясняет разницу с Overview
 */
test('step 193 (item 2): the workspace card calls its 24-hour figure «price checks» and explains how it differs from Overview', async () => {
  const b = browser!;
  const before = b.errors().length;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  // Шаг R6f (трек R; изменённое ожидание): пространства — строками списка; подписи — шапка колонок, подсказка — у шапки и у числа каждой строки
  await waitFor(b, `!!document.querySelector('.worlds-page table.worlds-table')`, 'the workspace list');
  const list = await b.evaluate<{ heads: string[]; headHint: string; rows: number; cellHints: string[] }>(`(() => {
    const t = document.querySelector('.worlds-page table.worlds-table');
    const heads = [...t.querySelectorAll('thead th')];
    const checks = heads.findIndex((h) => h.textContent.trim() === ${JSON.stringify(en.ui.app.metrics.decisions)});
    return { heads: heads.slice(-2).map((h) => h.textContent.trim()), headHint: heads[checks]?.getAttribute('title') ?? '', rows: t.tBodies[0].rows.length,
      cellHints: [...t.tBodies[0].rows].map((r) => r.cells[checks]?.getAttribute('title') ?? '') };
  })()`);
  assert.ok(list.rows > 1, 'several workspaces');
  // Шаг R1c [Мердан] (спека 1.4): «Interventions 7d» убрано
  assert.deepEqual(list.heads, ['Offers', 'Price checks 24h'], JSON.stringify(list));
  assert.equal(list.headHint, en.ui.app.metrics.checksHint);
  assert.deepEqual(list.cellHints, list.cellHints.map(() => en.ui.app.metrics.checksHint), 'every row explains its 24-hour figure');
  assert.doesNotMatch(en.ui.app.metrics.checksHint, /Decisions 24h/);
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 196.3 (D-01, наблюдение Мердана #15, E1.26): «Maximize the table» — вид экрана, а не таблицы. Пока человек на Offers, Costs & floors или
 * Price changes с развёрнутой таблицей, вид держится и тогда, когда таблицы на месте нет: идёт загрузка фильтра, поиска или порядка, выборка
 * пуста, человек вернулся на экран. Кнопка «Restore the table» на пустой выборке на месте — из развёрнутого вида есть выход
 */
test('step 196.3 (D-01): a maximized table stays maximized through loading, empty results, sorting, reset and navigation', async () => {
  const b = browser!;
  const before = b.errors().length;
  const p = en.ui.products;
  currentApi = colorsApi;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (path: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${path}`)}, true)`); await settled(b, path); };
    await b.evaluate(`(Object.keys(localStorage).filter((k) => k.startsWith('repracer.table-max:')).forEach((k) => localStorage.removeItem(k)), true)`);
    // Шаг R5.2 (вариант 2): на 1440 держатель Buy Box по умолчанию скрыт — здесь продавец включил его в «Columns» (выбор помнит браузер),
    // и порядок шага (3) — по его колонке
    await b.evaluate(`(localStorage.setItem('repracer.products.view', JSON.stringify({ density: 'STANDARD', columns: { bbHolder: true }, chosen: ['bbHolder'] })), true)`);
    const sidebar = () => b.evaluate<number>(`Math.round(document.querySelector('.sidebar').getBoundingClientRect().width)`);
    const restoreButton = () => b.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(`button.table-max[aria-label="${en.ui.app.restoreTable}"]`)})`);
    // Счётчик кадров, в которых меню стояло полным (вид не развёрнут): каждый кадр, пока идёт действие
    const watch = () => b.evaluate(`(window.__maxDrops = 0, window.__maxWatch = true, (function tick() { if (!window.__maxWatch) return;
      if (document.querySelector('.sidebar').getBoundingClientRect().width > 80) window.__maxDrops += 1; requestAnimationFrame(tick); })(), true)`);
    const drops = () => b.evaluate<number>(`(window.__maxWatch = false, window.__maxDrops)`);
    const rows = () => b.evaluate<number>(`document.querySelectorAll('table.products tbody tr').length`);

    // Шаг R7: с обновлением без скелета экран читает выбор колонок один раз при входе на него — выбор записан до входа
    await go('channels');
    await go('products');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 0`, 'the offers');
    const all = await rows();
    const normal = await sidebar();
    await b.click(en.ui.app.maximizeTable, 'button.table-max');
    await waitFor(b, `!!document.querySelector('.table-wrap.maximized')`, 'the table is maximized');
    assert.ok((await sidebar()) < 80, 'maximized: the menu is icons only');
    productsDelayMs = 700;

    // (1) Поиск, которому ничего не подходит: и пока идёт ответ, и после него вид развёрнут, а кнопка возврата — на месте
    await watch();
    await b.evaluate(`(() => { const i = document.querySelector('.world-content input[type=search]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'no-such-offer-1963'); i.dispatchEvent(new Event('input', { bubbles: true })); i.form?.requestSubmit?.(); return true; })()`);
    await waitFor(b, `document.querySelector('.world-content').textContent.includes(${JSON.stringify(p.noMatch)})`, 'the empty selection says so', 15000);
    const emptyDrops = await drops();
    assert.equal(`${emptyDrops} frames; menu ${(await sidebar()) < 80 ? 'icons' : 'full'}; restore ${await restoreButton()}`, '0 frames; menu icons; restore true',
      'search with no match: the maximized view stays while loading and on the empty result, and «Restore the table» stays reachable');

    // (2) Сброс фильтров — все предложения, вид развёрнут всё время
    await watch();
    await b.click(p.resetFilters);
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length === ${all}`, 'reset brings every offer back', 15000);
    assert.equal(`${await drops()} frames`, '0 frames', 'reset: the maximized view stays while the offers load');

    // (3) Порядок по колонке Buy Box (по всему каталогу): вид развёрнут, пока идёт ответ
    await watch();
    await b.evaluate(`(document.querySelector('table.products th[data-col=bbHolder] button.sort-head').click(), true)`);
    await waitFor(b, `document.querySelector('table.products th[data-col=bbHolder]')?.getAttribute('aria-sort') === 'ascending'`, 'sorted by the Buy Box holder', 15000);
    assert.equal(`${await drops()} frames`, '0 frames', 'sorting: the maximized view stays while the sorted offers load');

    // (4) Другой экран — свой вид; назад на Offers — развёрнут сразу, ещё до ответа
    await go('channels');
    assert.ok((await sidebar()) > 150, 'another screen opens in its own layout — the full menu');
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await waitFor(b, `location.hash.endsWith('/products') || location.hash.includes('/products/')`, 'back on Offers');
    const onReturn = await sidebar();
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 0`, 'the offers again', 15000);
    assert.equal(`menu on return ${onReturn < 80 ? 'icons' : 'full'}; after load ${(await sidebar()) < 80 ? 'icons' : 'full'}`, 'menu on return icons; after load icons',
      'back on Offers the view is maximized at once, before its offers arrive');
    productsDelayMs = 0;

    // (5) Costs & floors и Price changes: пустая выборка не сворачивает развёрнутый вид, кнопка возврата — на месте. Журнал цен мира цветов пуст —
    // записи смотрятся на смоук-мире с неделей тени (как у шага 182)
    const emptyKeepsMaximized = async (screen: string, search: (text: string) => Promise<unknown>, rowsGone: string) => {
      await waitFor(b, `!!document.querySelector('button.table-max')`, `${screen}: the table with its maximize button`, 15000);
      await b.click(en.ui.app.maximizeTable, 'button.table-max');
      await waitFor(b, `!!document.querySelector('.table-wrap.maximized')`, `${screen}: maximized`);
      await search('no-such-offer-1963');
      await waitFor(b, rowsGone, `${screen}: the search leaves no rows`, 15000);
      await new Promise((x) => setTimeout(x, 300));
      assert.equal(`${screen}: menu ${(await sidebar()) < 80 ? 'icons' : 'full'}; restore ${await restoreButton()}`, `${screen}: menu icons; restore true`,
        `${screen}: an empty result keeps the maximized view and «Restore the table»`);
      await b.click(en.ui.app.restoreTable, 'button.table-max');
      await waitFor(b, `!document.querySelector('.table-wrap.maximized')`, `${screen}: restored from the empty result`);
      assert.equal(await sidebar(), normal, `${screen}: restoring from the empty result gives the normal layout back`);
    };
    const typeSearch = (selector: string) => (text: string) => b.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.form?.requestSubmit?.(); return true; })()`);
    await go('costs');
    await emptyKeepsMaximized('Costs & floors', typeSearch('.costs form.filters input[type=search], .world-content form.filters input[type=search]'), `!document.querySelector('.costs table tbody tr, .world-content .table-wrap table tbody tr')`);
    currentApi = euApi;
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'smoke world');
    const smokeWorld = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${smokeWorld}/feed`)}, true)`);
    await settled(b, 'feed');
    await emptyKeepsMaximized('Price changes', typeSearch('.filters .offer-picker input[type=search]'), `!document.querySelector('.journal-table table.feed tbody tr')`);
    // Поиск журнала помнит вкладка (шаг 181) — у решений он свой с чистого листа
    await b.evaluate(`(sessionStorage.clear(), location.hash = ${JSON.stringify(`#/w/${smokeWorld}/feed/decisions`)}, true)`);
    await settled(b, 'feed/decisions');
    await emptyKeepsMaximized('Price changes · All decisions', typeSearch('.filters .offer-picker input[type=search]'), `!document.querySelector('table.clickable-rows tbody tr')`);
    // Память вида Offers (развёрнута в частях 1–4, держатель включён) следующим тестам не нужна
    await b.evaluate(`(Object.keys(localStorage).filter((k) => k.startsWith('repracer.table-max:')).forEach((k) => localStorage.removeItem(k)), localStorage.removeItem('repracer.products.view'), true)`);
  } finally {
    productsDelayMs = 0;
    currentApi = euApi;
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 197 (наблюдение Мердана #18, P2): утверждённые названия причин «требует внимания» — одним словом у пункта фильтра Offers и у причины
 * строки состояния, куда ведёт её ссылка. «Turned off» не меняется (решение у Мердана, docs/qa/DECISIONS.md #18a). Причины строки состояния
 * смоук-мир не даёт (хранилище в памяти не знает статусов листинга) — подставлены видом той же модели (`statusLineView`). Снимки обеих тем
 * 1440 и 375 — при REPRACER_SMOKE_SHOTS, ДО утверждений: тем же тестом на прежнем словаре сняты снимки «до» (Р-254)
 */
test('step 197 (#18, #17): the status line and the Offers attention filter use the approved words, no filter value is cut off — light and dark, 1440 and 375', async () => {
  const b = browser!;
  const before = b.errors().length;
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  const byReason = { NO_UNIT_COST: 2, AUTOMATED_PRICING: 1, CHANNEL_BOUNDS: 2, NOT_BUYABLE: 1, TURNED_OFF: 1 };
  const synthetic = statusLineView({
    worldId: 'x', now: '2026-12-13T12:00:00.000Z', tenantStop: null, activeStops: 0, accounts: [], freshness: [], attention: { any: 7, byReason },
  } as never, en);
  statusPatch = (body) => { body.attention = synthetic.attention; };
  currentApi = euApi;
  // Шаг 216 (изменённое ожидание, решение владельца): шестой пункт — цена ниже безубыточности, словом фильтра Money
  const approved = ['All issues', 'Missing cost or fees', 'Amazon Automate Pricing on', 'Amazon price limits unknown', 'Unavailable for purchase', 'Turned off', 'Below break-even'];
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products/attention/NOT_BUYABLE`)}, true)`);
    await settled(b, 'Offers filtered by one attention reason');
    // Шаг R1b (спека 1.3): причины — не ссылками на строке, а подсказкой единственной плашки «N … need you →» (те же слова фильтра)
    const plaqueReasons = `(document.querySelector('.status-line a[data-part=attention]')?.title ?? '').split(' · ').filter(Boolean)`;
    await waitFor(b, `${plaqueReasons}.length === 5`, 'the status line plaque with five reasons');
    // #17 (обрезанные значения выпадающих списков): каждый пункт каждого выбора в ряду фильтров Offers помещается в поле, когда выбран.
    // Мерило — сам браузер: тот же выбор с одним пунктом и шириной по содержимому (`width: auto`) рядом с полем; шире поля — пункт обрезан
    const seen = async () => b.evaluate<{ reasons: string[]; options: string[]; selected: string; clipped: string[] }>(`(() => {
      const select = [...document.querySelectorAll('form.filters select')].find((s) => [...s.options].some((o) => o.value === 'NOT_BUYABLE'));
      const clipped = [...document.querySelectorAll('form.filters select')].flatMap((s) => [...s.options].flatMap((o) => {
        const probe = s.cloneNode(false);
        probe.style.cssText = 'width:auto;min-width:0;max-width:none;flex:none;position:absolute;visibility:hidden';
        probe.append(o.cloneNode(true));
        s.parentElement.append(probe);
        const need = probe.getBoundingClientRect().width;
        probe.remove();
        return need > s.getBoundingClientRect().width + 0.5 ? [o.textContent.trim()] : [];
      }));
      return { reasons: ${plaqueReasons},
        options: [...select.options].filter((o) => o.value).map((o) => o.textContent.trim()), selected: select.selectedOptions[0].textContent.trim(), clipped };
    })()`);
    const runs: Array<{ where: string; reasons: string[]; options: string[]; selected: string; clipped: string[]; fits: boolean }> = [];
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await new Promise((r) => setTimeout(r, 300));
        if (shots) {
          const { mkdirSync, writeFileSync } = await import('node:fs');
          mkdirSync(shots, { recursive: true });
          writeFileSync(`${shots}/${scheme}-${width}-offers-attention-terms.jpg`, await b.screenshot());
        }
        runs.push({ where: `${scheme} ${width}`, ...(await seen()), fits: await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth') });
      }
    }
    // Утверждения — после всех снимков: на прежнем словаре тест снимает все четыре «до» и только потом краснеет
    for (const now of runs) {
      assert.deepEqual(now.options, approved, `${now.where}: the attention filter of Offers`);
      assert.equal(now.selected, 'Unavailable for purchase', `${now.where}: the reason opened by the link is named as in the filter`);
      assert.deepEqual(now.reasons, ['2 missing cost or fees', '1 Amazon Automate Pricing on', '2 Amazon price limits unknown', '1 unavailable for purchase', '1 turned off'],
        `${now.where}: the status line names each reason with the words of its filter`);
      assert.ok(now.fits, `${now.where}: no sideways scroll`);
      assert.deepEqual(now.clipped, [], `${now.where}: no filter value is cut off when chosen (#17)`);
    }
  } finally {
    statusPatch = null;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 198 (наблюдения Мердана #09, #13, #14, #16, #20, #21 — P2, утверждено; передача QA 12 декабря). Утверждения — из формулировок
 * Мердана, а не из вёрстки: счётчики статусов Offers крупнее (как текст, 14 px) и цветом статуса (Total — нейтральный, On — зелёный,
 * In progress — янтарный, Stopped — красный, Off — серый); подписи полей и шапки колонок — ~14 px, полужирные, как написаны (без
 * заглавных), цветом текста; пустая выборка — нейтральной плашкой, на 8–12 px ниже счётчиков; галочка выбора — своей узкой колонкой
 * первой, на одной вертикали во всех строках, колонка предложения закреплена сразу за ней. Обе темы, 1440 и 375; снимки — при
 * REPRACER_SMOKE_SHOTS, до утверждений (снимки «до» — тем же тестом на прежней вёрстке)
 */
test('step 198 (#09, #13, #14, #16, #20, #21): counters, labels, headers, the empty result and the selection column of Offers — light and dark, 1440 and 375', async () => {
  const b = browser!;
  const before = b.errors().length;
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  // Мир цветов (шаг 112): 16 предложений одного пространства — строк хватает, чтобы сравнить галочки
  currentApi = colorsApi;
  type Seen = {
    counters: Array<{ key: string; size: number; bg: string; zero: boolean }>; tones: Record<string, string>; surface: string; muted: string; text: string; text2: string;
    labels: Array<{ size: number; weight: number; transform: string; color: string }>;
    heads: Array<{ size: number; weight: number; transform: string; color: string; position: string }>;
    pick: { first: boolean; rows: number; xs: number[]; offerLeft: number; pickRight: number; offerPinned: boolean; card: boolean };
  };
  const look = () => b.evaluate<Seen>(`(() => {
    const resolve = (prop, value) => { const d = document.createElement('div'); d.style[prop] = value; document.body.append(d); const c = getComputedStyle(d)[prop]; d.remove(); return c; };
    const font = (x) => { const s = getComputedStyle(x); return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight), transform: s.textTransform, color: s.color }; };
    const rows = [...document.querySelectorAll('table.products tbody tr')];
    const firstCell = (tr) => tr.querySelector('td');
    const pickInputs = rows.map((tr) => firstCell(tr)?.querySelector('input.row-check')).filter(Boolean);
    const offerTh = document.querySelector('table.products thead th.offer-head') ?? document.querySelector('table.products thead th');
    const pickTh = document.querySelector('table.products thead th');
    return {
      counters: [...document.querySelectorAll('.status-counters li')].map((li) => ({ key: li.dataset.count, size: parseFloat(getComputedStyle(li).fontSize), bg: getComputedStyle(li).backgroundColor, zero: li.hasAttribute('data-zero') })),
      tones: { on: resolve('backgroundColor', 'var(--accent-soft)'), applying: resolve('backgroundColor', 'var(--warning-soft)'), stopped: resolve('backgroundColor', 'var(--danger-soft)'), off: resolve('backgroundColor', 'var(--neutral-soft)') },
      surface: resolve('backgroundColor', 'var(--surface)'), muted: resolve('backgroundColor', 'var(--surface-muted)'), text: resolve('color', 'var(--text)'),
      text2: resolve('color', 'var(--text-2)'),
      labels: [...document.querySelectorAll('form.filters .field-label')].map(font),
      heads: [...document.querySelectorAll('table.products thead th')].filter((th) => th.textContent.trim()).map((th) => ({ ...font(th), position: getComputedStyle(th).position })),
      pick: { first: !!pickTh?.classList.contains('pick') && rows.every((tr) => firstCell(tr)?.classList.contains('pick')), rows: rows.length,
        xs: pickInputs.map((i) => { const r = i.getBoundingClientRect(); return Math.round(r.left + r.width / 2); }),
        // Шаг R5.3 (изменённое ожидание): в карточке телефона ячейка предложения — во всю ширину, а название — за полем галочки (отступ
        // ячейки); мерится левый край содержимого ячейки, то есть самого названия
        offerLeft: Math.round(((td) => !td ? -1 : td.getBoundingClientRect().left + (getComputedStyle(rows[0]).display !== 'table-row' ? parseFloat(getComputedStyle(td).paddingLeft) : 0))(rows[0]?.querySelector('td.offer'))), pickRight: Math.round(firstCell(rows[0])?.getBoundingClientRect().right ?? -2),
        offerPinned: !!rows[0] && getComputedStyle(rows[0].querySelector('td.offer')).position === 'sticky' && getComputedStyle(firstCell(rows[0])).position === 'sticky',
        card: !!rows[0] && getComputedStyle(rows[0]).display !== 'table-row' },
    };
  })()`);
  const empty = () => b.evaluate<{ bg: string; gap: number }>(`(() => {
    // Счётчики — блок целиком: на 375 строка «of N in the workspace» переносится под пункты
    const note = document.querySelector('.empty-selection p.notice'); const counters = document.querySelector('.empty-selection .status-counters-wrap');
    return { bg: getComputedStyle(note).backgroundColor, gap: Math.round(note.getBoundingClientRect().top - counters.getBoundingClientRect().bottom) };
  })()`);
  const runs: Array<{ where: string; seen: Seen; empty: { bg: string; gap: number } }> = [];
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const search = (text: string) => b.evaluate(`(() => { const i = document.querySelector('form.filters input[type=search]'); i.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.form?.requestSubmit?.(); return true; })()`);
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await b.evaluate(`(sessionStorage.clear(), location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
        await settled(b, 'Offers');
        await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 1`, 'Offers rows');
        await new Promise((r) => setTimeout(r, 300));
        if (shots) {
          const { mkdirSync, writeFileSync } = await import('node:fs');
          mkdirSync(shots, { recursive: true });
          writeFileSync(`${shots}/${scheme}-${width}-offers-table.jpg`, await b.screenshot());
        }
        const seen = await look();
        await search('zz-no-such-offer-198');
        await waitFor(b, `!!document.querySelector('.empty-selection p.notice')`, 'the empty result');
        await new Promise((r) => setTimeout(r, 200));
        if (shots) {
          const { writeFileSync } = await import('node:fs');
          writeFileSync(`${shots}/${scheme}-${width}-offers-empty.jpg`, await b.screenshot());
        }
        runs.push({ where: `${scheme} ${width}`, seen, empty: await empty() });
        // Сброс выборки — кнопкой пустой выборки (шаг 193): следующий круг начинается с полной таблицы
        await b.click(en.ui.products.resetFilters);
        await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 1`, 'Offers rows after the reset');
      }
    }
    // Все нарушения одним списком: красное называет каждое наблюдение, а не только первое
    const problems: string[] = [];
    const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
    for (const { where, seen, empty: e } of runs) {
      const bg = Object.fromEntries(seen.counters.map((c) => [c.key, c.bg]));
      check(seen.counters.map((c) => c.key).join() === 'total,on,applying,stopped,off', `${where}: five counters`);
      check(seen.counters.every((c) => c.size >= 14), `${where} #09: counters at least 14 px — ${seen.counters.map((c) => c.size).join(',')}`);
      // Шаг R1d (решение владельца 2026-12-15): счётчик со значением 0 приглушён — цвет статуса только при > 0
      const want = Object.fromEntries(seen.counters.map((c) => [c.key, c.key === 'total' || c.zero ? seen.surface : (seen.tones as Record<string, string>)[c.key]]));
      check(JSON.stringify(bg) === JSON.stringify(want), `${where} #09 (R1d): counters in the approved colours, zero muted — ${JSON.stringify(bg)}`);
      // Шаг R1c [Мердан] (спека 1.1): подпись поля — 13/500 приглушённая; 13 px в Primer нет, ближайшее — 14 (размер #13 сохраняется),
      // вес 500 и приглушённый цвет — вместо полужирной цветом текста (#13, шаг 198). В main — после «да» Мердана
      check(seen.labels.length >= 5 && seen.labels.every((l) => l.size === 14 && l.weight === 500 && l.transform === 'none' && l.color === seen.text2),
        `${where} #13 (R1c): filter labels 14 px, medium 500, as written, muted colour — ${JSON.stringify(seen.labels[0])}`);
      check(seen.heads.length >= 4 && seen.heads.every((h) => h.size >= 13 && h.size <= 14 && h.weight >= 600 && h.transform === 'none' && h.color === seen.text && h.position === 'sticky'),
        `${where} #21: column headers 13–14 px, semibold, as written, text colour, sticky — ${JSON.stringify(seen.heads[0])}`);
      check(e.bg === seen.muted, `${where} #14: the empty result is a neutral notice — ${e.bg}`);
      check(e.gap >= 8 && e.gap <= 12, `${where} #16: the empty result 8–12 px below the counters — ${e.gap} px`);
      check(seen.pick.first && seen.pick.xs.length === seen.pick.rows, `${where} #20: the checkbox has its own first column in every row`);
      check(seen.pick.xs.length > 1 && Math.max(...seen.pick.xs) - Math.min(...seen.pick.xs) <= 1, `${where} #20: the checkboxes on one vertical — ${[...new Set(seen.pick.xs)].join(',')}`);
      // Шаг R3d (решение владельца 2026-12-18): на телефоне строка — карточка, листать вбок нечего: название — сразу за полем галочки
      // (изменённое ожидание: прежде на 375 обе колонки закреплялись при прокрутке таблицы вбок)
      check((seen.pick.card || seen.pick.offerPinned) && Math.abs(seen.pick.offerLeft - seen.pick.pickRight) <= 1, `${where} #20: the offer ${seen.pick.card ? 'name' : 'column pinned'} right after the selection column — ${seen.pick.offerLeft} vs ${seen.pick.pickRight}`);
    }
    assert.deepEqual(problems, [], 'step 198: observations not met');
  } finally {
    currentApi = euApi;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 199 (наблюдения Мердана #19, #08 — нейтральный вид, #12, #10 и #22 — P2, утверждено; передача QA 12 декабря). Из формулировок:
 * Health — короткое главное предупреждение на виду, полное пояснение, ограничения и что делать — по раскрытию; пояснение канала —
 * нейтральным текстом, без предупреждающего цвета; критичное (пилюля статуса) — всегда на виду. Номер строки «#» — по желанию узкой
 * колонкой, по умолчанию выключен, идёт за фильтром, порядком и страницей, SKU не заменяет; закреплён вместе с выбором и предложением.
 * Плотность — Compact / Standard / Comfortable (ориентиры ~40–48, ~56–64, ~72–80 px — не жёсткие), выбор помнит браузер; в Compact
 * цена, действующий пол, статус и Health на виду. Снимки — при REPRACER_SMOKE_SHOTS, до утверждений
 */
test('step 199 (#19, #08, #12, #10, #22): Health in short with details, row numbers, table density — light and dark, 1440', async () => {
  const b = browser!;
  const before = b.errors().length;
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  const shot = async (name: string) => {
    if (!shots) return;
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(shots, { recursive: true });
    writeFileSync(`${shots}/${name}.jpg`, await b.screenshot());
  };
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  const clearView = () => b.evaluate(`(localStorage.removeItem('repracer.products.view'), sessionStorage.clear(), true)`);
  try {
    // (1) #19, #08: смоук-мир — у предложения Walmart длинное пояснение «снят с публикации»
    currentApi = euApi;
    await b.setViewport(1440, 900);
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      await b.open(pageUrl);
      // Память вида — до входа: первый экран мира продавца — Offers, он читает выбор колонок при появлении
      await clearView();
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await b.waitText(en.ui.app.worlds);
      await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
      await settled(b, 'first screen');
      await clearView();
      const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, 'Offers');
      await waitFor(b, `!!document.querySelector('table.products td.health .badge')`, 'a Health warning');
      await shot(`${scheme}-1440-health-closed`);
      const health = await b.evaluate<{ visible: string; pill: string; summary: string; shown: string; open: string; explainColor: string; text2: string; panelBg: string; warningBgs: string[] }>(`(() => {
        const resolve = (prop, value) => { const d = document.createElement('div'); d.style[prop] = value; document.body.append(d); const c = getComputedStyle(d)[prop]; d.remove(); return c; };
        const td = document.querySelector('table.products td.health');
        const copy = td.cloneNode(true);
        copy.querySelectorAll('details:not([open])').forEach((d) => [...d.childNodes].forEach((n) => { if (n.nodeName !== 'SUMMARY') n.remove(); }));
        const details = td.querySelector('details.health-details');
        // Шаг R3b (вариант а): пилюля — подпись раскрытия; текст для чтения с экрана («· Details») на виду не считается
        copy.querySelectorAll('.visually-hidden').forEach((x) => x.remove());
        const pill = td.querySelector(':scope > .badge, :scope > .cell > .badge, details.health-details > summary .badge');
        if (details) details.open = true;
        const explain = details?.querySelector('.health-explain');
        return { visible: copy.textContent.replace(/\\s+/g, ' ').trim(), pill: pill?.textContent.trim() ?? '', summary: details?.querySelector('summary')?.textContent.trim() ?? '',
          shown: (() => { const c = details?.querySelector('summary')?.cloneNode(true); c?.querySelectorAll('.visually-hidden').forEach((x) => x.remove()); return c?.textContent.replace(/\\s+/g, ' ').trim() ?? ''; })(),
          open: details?.textContent.replace(/\\s+/g, ' ').trim() ?? '', explainColor: explain ? getComputedStyle(explain).color : '', text2: resolve('color', 'var(--text-2)'),
          panelBg: details ? getComputedStyle(details).backgroundColor : '', warningBgs: [resolve('backgroundColor', 'var(--warning-soft)'), resolve('backgroundColor', 'var(--danger-soft)')] };
      })()`);
      await shot(`${scheme}-1440-health-open`);
      // Шаг R3b (вариант а): на виду — пилюля и «+N more» (подпись раскрытия); «· Details» — только для чтения с экрана
      check(health.pill !== '' && health.shown.startsWith(health.pill) && health.visible.replace(/\s/g, '') === health.shown.replace(/\s/g, ''), `${scheme} #19: only the primary warning (and «+N more») is visible — «${health.visible}»`);
      check(health.summary.startsWith(health.pill) && health.summary.includes(en.ui.products.healthDetails), `${scheme} #19: the pill itself opens the details — «${health.summary}»`);
      check(health.open.includes('Cheaper elsewhere') && health.open.includes(en.ui.products.whatToDo), `${scheme} #19: the details hold the explanation and what to do — «${health.open.slice(0, 120)}»`);
      check(health.explainColor === health.text2 && !health.warningBgs.includes(health.panelBg), `${scheme} #08: the channel's explanation is neutral text — ${health.explainColor} on ${health.panelBg}`);
    }

    // (2) #12 и #10/#22: мир цветов, 16 предложений
    currentApi = colorsApi;
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      await b.open(pageUrl);
      // Память вида — до входа: первый экран мира продавца — Offers, он читает выбор колонок при появлении
      await clearView();
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
      await settled(b, 'first screen');
      await clearView();
      const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, 'Offers');
      await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 10`, 'Offers rows');
      const numbers = () => b.evaluate<{ head: boolean; nums: string[]; skus: string[] }>(`({ head: !!document.querySelector('table.products thead th.row-number'),
        nums: [...document.querySelectorAll('table.products tbody td.row-number')].map((td) => td.textContent.trim()),
        skus: [...document.querySelectorAll('table.products tbody td.offer .unit-title')].map((x) => x.textContent.trim()) })`);
      const off = await numbers();
      check(!off.head && off.nums.length === 0, `${scheme} #12: no row numbers by default`);
      // Включается в «Columns»
      const turnedOn = await b.evaluate<boolean>(`(() => { const box = [...document.querySelectorAll('details.column-picker label')].find((l) => l.textContent.trim() === ${JSON.stringify(en.ui.products.columns.number)});
        if (!box) return false; box.click(); return true; })()`);
      check(turnedOn, `${scheme} #12: «Columns» offers the row number`);
      if (turnedOn) {
        await waitFor(b, `document.querySelectorAll('table.products tbody td.row-number').length > 10`, 'row numbers');
        const on = await numbers();
        check(on.head && on.nums.join() === on.nums.map((_, i) => String(i + 1)).join(), `${scheme} #12: rows numbered 1…N in order — ${on.nums.join(',')}`);
        check(on.skus.length === on.nums.length && on.skus.every((x) => x !== ''), `${scheme} #12: the offer name stays next to the number`);
        const pins = await b.evaluate<number[]>(`(() => { const tr = document.querySelector('table.products tbody tr');
          return ['td.row-number', 'td.pick', 'td.offer'].flatMap((s) => { const r = tr.querySelector(s).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; }); })()`);
        const sticky = await b.evaluate<string[]>(`['td.row-number', 'td.pick', 'td.offer'].map((s) => getComputedStyle(document.querySelector('table.products tbody tr ' + s)).position)`);
        check(sticky.every((p) => p === 'sticky') && Math.abs(pins[1]! - pins[2]!) <= 1 && Math.abs(pins[3]! - pins[4]!) <= 1, `${scheme} #12: number, selection and offer pinned side by side — ${pins.join(',')} ${sticky.join(',')}`);
        // Номер идёт за фильтром: поиск оставляет часть строк — номера снова с 1.
        // Шаг 200 (красный быстрый CI): у Offers нет `keepPrevious`, и пока идёт ответ с фильтром, на месте таблицы — скелет без строк;
        // ожидание «строк меньше 10» сходилось на нуле (класс шага 189.1). Ответ с фильтром задерживается всегда — гонка постоянна, а не случайна
        productsDelayMs = 800;
        await b.evaluate(`(() => { const i = document.querySelector('form.filters input[type=search]'); i.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'mug'); i.dispatchEvent(new Event('input', { bubbles: true })); i.form?.requestSubmit?.(); return true; })()`);
        // Ждём ЗАГРУЖЕННУЮ таблицу с фильтром: строки есть, их меньше прежнего, и каждая — найденное предложение со своим номером
        await waitFor(b, `(() => { const rows = [...document.querySelectorAll('table.products tbody tr')];
          return rows.length > 0 && rows.length < 10 && rows.every((tr) => tr.querySelector('td.row-number') && /mug/i.test(tr.querySelector('td.offer')?.textContent ?? '')); })()`, 'the filtered rows');
        productsDelayMs = 0;
        const filtered = await numbers();
        check(filtered.nums.length > 0 && filtered.nums.join() === filtered.nums.map((_, i) => String(i + 1)).join(), `${scheme} #12: numbers follow the filter — ${filtered.nums.join(',')}`);
        await b.click(en.ui.products.resetFilters).catch(() => undefined);
        await waitFor(b, `!!document.querySelector('form.filters input[type=search]')`, 'the filter row after the reset');
        await b.evaluate(`(() => { const i = document.querySelector('form.filters input[type=search]'); i.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); i.form?.requestSubmit?.(); return true; })()`);
        await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 10`, 'all rows again');
        await shot(`${scheme}-1440-row-numbers`);
        // Плотность меряется при колонках по умолчанию — номер строки снова выключен
        await b.evaluate(`([...document.querySelectorAll('details.column-picker label')].find((l) => l.textContent.trim() === ${JSON.stringify(en.ui.products.columns.number)}).click(), true)`);
        await waitFor(b, `!document.querySelector('table.products td.row-number')`, 'row numbers off');
      }
      // Плотность: Compact / Standard / Comfortable — кнопками в шапке таблицы; по умолчанию Standard
      const heights: Record<string, number> = {};
      const fits: Record<string, boolean> = {};
      for (const density of ['Compact', 'Standard', 'Comfortable']) {
        const pressed = await b.evaluate<boolean>(`(() => { const btn = [...document.querySelectorAll('.density button')].find((x) => x.textContent.trim() === ${JSON.stringify(density)});
          if (!btn) return false; btn.click(); return true; })()`);
        check(pressed, `${scheme} #22: the density «${density}» is offered`);
        if (!pressed) continue;
        await new Promise((r) => setTimeout(r, 300));
        heights[density] = await b.evaluate<number>(`(() => { const hs = [...document.querySelectorAll('table.products tbody tr')].map((tr) => tr.getBoundingClientRect().height).sort((a, b) => a - b); return Math.round(hs[Math.floor(hs.length / 2)]); })()`);
        fits[density] = await b.evaluate<boolean>(MONEY_IN_VIEW);
        await shot(`${scheme}-1440-density-${density.toLowerCase()}`);
        if (density === 'Compact') {
          const safety = await b.evaluate<string[]>(`(() => { const tr = document.querySelector('table.products tbody tr');
            return ['td.money', 'td.floor strong', 'td.status-cell .badge', 'td.health .badge'].filter((s) => { const x = tr.querySelector(s); return !x || x.getBoundingClientRect().height === 0; }); })()`);
          check(safety.length === 0, `${scheme} #10: in Compact the price, the floor, the status and Health stay visible — missing ${safety.join(' | ')}`);
        }
      }
      if (Object.keys(heights).length === 3) {
        check(heights.Compact! < heights.Standard! && heights.Standard! < heights.Comfortable!, `${scheme} #22: Compact < Standard < Comfortable — ${JSON.stringify(heights)}`);
        check(heights.Compact! <= 56, `${scheme} #22: Compact about 40–48 px (≤ 56) — ${heights.Compact}`);
        // Шаг R3b: строка в одну строку стала ниже — нижний край ориентира Мердана держится отдельной проверкой
        check(heights.Compact! >= 40, `${scheme} #22: Compact not below the 40 px guide — ${heights.Compact}`);
        // #10: строки по умолчанию (Standard) ниже прежних — до шага ~96 px в этом мире (снимок «до»); ориентир Мердана 56–64 px при колонках по
        // умолчанию в 1440 не совмещается с «таблица помещается» — расхождение и вариант — в пакете решений (docs/qa/DECISIONS.md, #22)
        check(heights.Standard! <= 84, `${scheme} #10: Standard rows shorter than before the step (~96 px) — ${heights.Standard}`);
        check(heights.Comfortable! >= 72, `${scheme} #22: Comfortable about 72–80 px (≥ 72) — ${heights.Comfortable}`);
        // Шаг R3b (изменённое ожидание, вариант а): не поместившееся — под закреплёнными колонками, деньги на виду в любой плотности
        check(fits.Standard === true && fits.Comfortable === true, `${scheme} #10: in Standard and Comfortable price, floor and margin stay in view at 1440 — ${JSON.stringify(fits)}`);
        // Выбор помнит браузер: уход с экрана и возврат (перезагрузка в стенде — снова вход, Р-78) — Comfortable
        const here = (await b.evaluate<string>('location.hash')).split('/')[2]!;
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${here}/channels`)}, true)`);
        await settled(b, 'channels');
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${here}/products`)}, true)`);
        await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 10`, 'Offers again');
        const kept = await b.evaluate<string>(`document.querySelector('.density button[aria-pressed=true]')?.textContent.trim() ?? ''`);
        check(kept === 'Comfortable', `${scheme} #22: the browser remembers the density — «${kept}»`);
      }
    }
    assert.deepEqual(problems, [], 'step 199: observations not met');
  } finally {
    await clearView().catch(() => undefined);
    currentApi = euApi;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 200 (наблюдение Мердана #05): «Today» и «Last 24 hours» остаются оба; под полем «Period» — точный интервал тем же окном, что
 * считает сервер: «Today» — от полуночи пространства до сейчас, «Last 24 hours» — ровно сутки назад до сейчас. Price changes и
 * Protections; обе темы, 1440 и 375 — подпись видна целиком и нейтральна (цвет пояснений поля)
 */
test('step 200 (#05): under «Period» the exact interval — Today from the workspace midnight, Last 24 hours exactly a day back — light and dark, 1440 and 375', async () => {
  const b = browser!;
  const before = b.errors().length;
  const shots = process.env.REPRACER_SMOKE_SHOTS ?? null;
  const t = en.ui.period;
  currentApi = euApi;
  const offsetOf = (label: string) => {
    const m = /^UTC(?:([+−-])(\d{1,2})(?::(\d\d))?)?$/.exec(label);
    assert.ok(m, `a zone label: ${label}`);
    return m[1] ? (m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
  };
  // Дата и минута в поясе подписи — как их пишет консоль («Dec 13, 2026», «10:42»); минута — с запасом на ход часов между запросом и проверкой
  const dayText = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(ms));
  const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  const near = (fromMs: number) => [0, 1, 2, 3].map((k) => fromMs - k * 60_000);
  const choose = async (preset: 'today' | '24h') => {
    await b.evaluate(`(document.querySelector('.drp-trigger').click(), true)`);
    await b.evaluate(`([...document.querySelectorAll('.drp-presets button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.presetsLong[preset])}).click(), true)`);
    await new Promise((x) => setTimeout(x, 150));
    await b.evaluate(`(document.querySelector('.drp-foot button.primary').click(), true)`);
    await settled(b, `period ${preset}`);
  };
  const exact = () => b.evaluate<string>(`document.querySelector('.period-exact')?.textContent.trim() ?? ''`);
  const problems: string[] = [];
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (route: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`); await settled(b, route); };
    for (const route of ['feed', 'protections']) {
      await go(route);
      await choose('today');
      const today = await exact();
      const mt = /^From (\w{3} \d{1,2}, \d{4}), 00:00 (UTC\S*) to now$/.exec(today);
      if (!mt) problems.push(`${route} Today: «${today}»`);
      else if (!near(Date.now() + offsetOf(mt[2]!) * 60_000).map(dayText).includes(mt[1]!)) problems.push(`${route} Today: not today in its zone — «${today}»`);
      await choose('24h');
      const day = await exact();
      const m24 = /^From (\w{3} \d{1,2}, \d{4}), (\d\d:\d\d) (UTC\S*) to now$/.exec(day);
      if (!m24) problems.push(`${route} Last 24 hours: «${day}»`);
      else {
        const start = near(Date.now() - 86_400_000 + offsetOf(m24[3]!) * 60_000);
        if (!start.some((ms) => dayText(ms) === m24[1] && clock(ms) === m24[2])) problems.push(`${route} Last 24 hours: not exactly a day back — «${day}»`);
      }
    }
    // Вид: обе темы, 1440 и 375 — подпись под полем видна целиком, в границах поля, цветом пояснений поля
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await go('feed');
        const look = await b.evaluate<{ text: string; inField: boolean; color: string; caption: string; wraps: boolean }>(`(() => {
          const el = document.querySelector('.period-exact'); const field = el?.closest('.field'); const r = el?.getBoundingClientRect(); const f = field?.getBoundingClientRect();
          const caption = field?.querySelector('.field-caption');
          return { text: el?.textContent.trim() ?? '', inField: !!r && !!f && r.width > 0 && r.left >= f.left - 1 && r.right <= f.right + 1,
            color: el ? getComputedStyle(el).color : '', caption: caption ? getComputedStyle(caption).color : '', wraps: document.documentElement.scrollWidth > window.innerWidth + 1 };
        })()`);
        if (!/^From .+ to now$/.test(look.text)) problems.push(`${scheme} ${width}: the exact interval is shown — «${look.text}»`);
        if (!look.inField) problems.push(`${scheme} ${width}: the exact interval stays inside its field`);
        if (look.color !== look.caption) problems.push(`${scheme} ${width}: the exact interval is a neutral field caption — ${look.color} vs ${look.caption}`);
        if (look.wraps) problems.push(`${scheme} ${width}: the page scrolls sideways`);
        if (shots) { const { mkdirSync, writeFileSync } = await import('node:fs'); mkdirSync(shots, { recursive: true }); writeFileSync(`${shots}/${scheme}-${width}-period-exact.jpg`, await b.screenshot()); }
      }
    }
  } finally {
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 201 (трекер P1, E1.20, E1.21, E1.24, E1.25): выбор на самом Offers — до сих пор его держали смоуки Costs & floors (шаг 177) и передача выбора
 * (шаг 179), а снятия галочки и «всех подходящих» через страницы на Offers не проверял никто. Страница — по 5 предложений (память страницы
 * вкладки), мир цветов — 16 предложений, то есть 4 страницы. Ожидаемое — из Р-140 (уточнение 2026-11-25): выбор переживает страницы и
 * фильтры только видимым — «N selected · M outside current view», «Select all matching» — весь каталог по фильтру, «Review selection»
 * перечисляет выбранное
 */
test('step 201 (E1.20, E1.21, E1.24, E1.25): Offers — tick, untick and the counter; «Select all» takes every page; a filter counts the selection outside it; review lists it; chosen columns are kept; a column is never narrower than its content', async () => {
  const b = browser!;
  const before = b.errors().length;
  const t = en.ui.selection;
  // Шаг 208.1: сводку выбора (галочки строк выбора «все подходящие») сервер считает своим запросом — на время перехода на страницу 2
  // ответ держится 1,5 с, и гонка «строки раньше галочек» идёт всегда, а не на медленном раннере (полный CI шага 208)
  let slowSummary = false;
  currentApi = (req) => (slowSummary && req.method === 'POST' && /\/bounds\/selection(\?|$)/.test(req.url)
    ? new Promise((r) => setTimeout(r, 1_500)).then(() => colorsApi(req)) : colorsApi(req));
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (route: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`); await settled(b, route); };
    await go('costs');
    // Ключ памяти вкладки — по идентификатору пространства, а не по его записи в адресе
    const key = (screen: string) => JSON.stringify(`repracer.view:${decodeURIComponent(world)}:${screen}`);
    await b.evaluate(`(sessionStorage.setItem(${key('offers.page')}, JSON.stringify({ offset: 0, limit: 5 })), sessionStorage.removeItem(${key('offers.filter')}), true)`);
    await go('products');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr td.pick input.row-check').length === 5`, 'five offers on the first page');
    const count = () => b.evaluate<string>(OFFERS_SELECTION_TEXT);
    const waitCount = (text: string, what: string) => waitFor(b, `${OFFERS_SELECTION_TEXT} === ${JSON.stringify(text)}`, what, 10_000);
    const ticks = () => b.evaluate<boolean[]>(`[...document.querySelectorAll('table.products tbody tr td.pick input.row-check')].map((x) => x.checked)`);
    const tick = (i: number) => b.evaluate(`(document.querySelectorAll('table.products tbody tr td.pick input.row-check')[${i}].click(), true)`);
    // Шаг R3a: кнопки переходов — у активного вида строки выбора; пока ничего не выбрано, его нет на экране
    const buttons = () => b.evaluate<boolean[]>(`[...document.querySelectorAll('.selection-active > .buttons button')].filter((x) => x.checkVisibility({ visibilityProperty: true })).map((x) => x.disabled)`);
    const press = (label: string) => b.evaluate<boolean>(visibleButton('.offers-selection', label));
    const pagerNext = () => b.evaluate<boolean>(`(() => { const x = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.ui.feed.next)}); if (!x || x.disabled) return false; x.click(); return true; })()`);

    // E1.20: галочка, снятие, счётчик; кнопки переходов — только при выбранном
    // Шаг R3a (трек R): ничего не выбрано — подсказка и «Select all N» вместо строки выбора; кнопок переходов нет
    check(await count() === OFFERS_IDLE, `nothing selected at first — the hint — «${await count()}»`);
    check((await buttons()).length === 0, 'the bounds and strategy buttons appear with a selection');
    await tick(0); await tick(1);
    await waitCount(t.counter(2, 0), 'two ticked');
    check((await ticks()).slice(0, 2).every(Boolean), 'the two rows show ticked');
    check((await buttons()).every((d) => !d), 'with a selection the bounds and strategy buttons are on');
    await tick(0);
    await waitCount(t.counter(1, 0), 'one unticked');
    check(JSON.stringify((await ticks()).slice(0, 2)) === '[false,true]', 'the unticked row shows unticked');
    await tick(1);
    await waitCount(OFFERS_IDLE, 'all unticked — the hint is back');
    check((await buttons()).length === 0, 'nothing selected — the buttons go again');

    // E1.21: «Select all matching» — весь каталог, а не страница; отмеченное видно на следующих страницах; снятие там — минус одно
    // Без фильтра кнопка называет весь каталог («Select all 16 offers»), с фильтром — подходящие («Select all N matching»)
    check(await press(t.selectAll(16)), `«${t.selectAll(16)}» on the whole catalog`);
    await waitCount(t.counter(16, 0), 'all 16 selected');
    check((await ticks()).every(Boolean), 'page 1: every row ticked');
    // Страница 2 — пять строк, которых не было на странице 1 (пять строк есть и там — «пять строк» страницу не называет)
    const labels = `[...document.querySelectorAll('table.products tbody tr td.pick input.row-check')].map((x) => x.getAttribute('aria-label'))`;
    const page1 = await b.evaluate<string[]>(labels);
    slowSummary = true;
    check(await pagerNext(), 'to page 2');
    await waitFor(b, `(() => { const x = ${labels}; return x.length === 5 && x.every((l) => !${JSON.stringify(page1)}.includes(l)); })()`, 'page 2');
    // Галочки строк выбора «все подходящие» ставит ответ сервера о выборе, он приходит после строк — ждём его, а не берём первый кадр
    await waitFor(b, `(() => { const x = [...document.querySelectorAll('table.products tbody tr td.pick input.row-check')]; return x.length === 5 && x.every((c) => c.checked); })()`,
      'page 2: every row ticked — the selection is the catalog, not the page', 10_000);
    slowSummary = false;
    await tick(0);
    await waitCount(t.counter(15, 0), 'one unticked on page 2');
    // Фильтр: поиск «Desk lamp» — три предложения; выбранное вне фильтра названо числом
    await b.evaluate(`(() => { const i = document.querySelector('form.filters input[type=search]'); i.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Desk lamp'); i.dispatchEvent(new Event('input', { bubbles: true })); i.form?.requestSubmit?.(); return true; })()`);
    await waitFor(b, `document.querySelectorAll('table.products tbody tr td.offer').length === 3`, 'three Desk lamps');
    // Сводку выбора сервер считает своим запросом: сначала — её число, потом галочки строк того же вида
    await waitFor(b, `/^15 selected · ([1-9]\\d*) outside current view$/.test(document.querySelector('.offers-selection .selection-count')?.textContent.trim() ?? '')`, 'the selection outside the filter is counted', 10_000);
    const outside = Number(/· (\d+) outside/.exec(await count())?.[1]);
    await waitFor(b, `[...document.querySelectorAll('table.products tbody tr td.pick input.row-check')].filter((x) => x.checked).length === ${15 - outside}`, 'the rows in view show the rest ticked');
    check(15 - outside >= 2 && 15 - outside <= 3, `the Desk lamps in view keep their ticks — ${await count()}`);
    // «Review selection» — ровно выбранное: 15, снятое на второй странице — нет
    check(await press(t.review), '«Review selection»');
    // Список проверки приходит своим запросом — ждём его строки, а не заголовок
    const reviewRows = `(() => { const h = [...document.querySelectorAll('h4')].find((x) => x.textContent.trim() === ${JSON.stringify(t.reviewTitle)}); return h ? h.parentElement.querySelectorAll('table tbody tr').length : -1; })()`;
    await waitFor(b, `${reviewRows} > 0`, 'the review list');
    await new Promise((r) => setTimeout(r, 300));
    const reviewed = await b.evaluate<number>(reviewRows);
    check(reviewed === 15, `the review lists every selected offer — ${reviewed}`);
    check(await press(t.reviewBack), '«Show all offers»');
    check(await press(t.clear), '«Clear selection»');
    await waitCount(OFFERS_IDLE, 'cleared');

    // E1.24: видимые колонки — выбор браузера: «Maximum price» включена, уход на другой экран и возврат — она на месте; выключена — её нет
    const col = en.ui.products.columns.ceiling;
    const toggleColumn = async () => {
      await b.evaluate(`(document.querySelector('details.column-picker').open = true, true)`);
      await b.evaluate(`([...document.querySelectorAll('details.column-picker .menu label')].find((l) => l.textContent.trim() === ${JSON.stringify(col)}).click(), true)`);
      await b.evaluate(`(document.querySelector('details.column-picker').open = false, true)`);
    };
    const shown = () => b.evaluate<boolean>(`!!document.querySelector('table.products thead th[data-col=ceiling]')`);
    check(!(await shown()), '«Maximum price» is off by default');
    await toggleColumn();
    await waitFor(b, `!!document.querySelector('table.products thead th[data-col=ceiling]')`, 'the column is on');
    await go('channels');
    await go('products');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 0`, 'Offers again');
    check(await shown(), 'the chosen column survives leaving the screen and coming back');
    check(await b.evaluate<boolean>(`JSON.parse(localStorage.getItem('repracer.products.view') ?? '{}').columns?.ceiling === true`), 'the browser keeps the choice');
    await toggleColumn();
    await waitFor(b, `!document.querySelector('table.products thead th[data-col=ceiling]')`, 'the column is off again');

    // E1.25: Home — самая узкая ширина ручки, но колонка не уже своего содержимого: пилюли статуса не обрезаны и не вылезают из ячеек
    await b.evaluate(`(() => { const h = document.querySelector('table.products thead th[data-col=status] [role=separator]'); h.focus();
      h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); return true; })()`);
    // Задана наименьшая ширина (64 px — она в памяти браузера), а ручка называет ширину, которую видно: колонка не уже содержимого
    await waitFor(b, `JSON.parse(localStorage.getItem('repracer.table-widths:offers') ?? '{}').status === 64`, 'Home — the narrowest width is set');
    await new Promise((r) => setTimeout(r, 200));
    const narrow = await b.evaluate<{ th: number; widest: number; overflow: number }>(`(() => {
      const cells = [...document.querySelectorAll('table.products tbody td.status-cell')];
      return { th: Math.round(document.querySelector('table.products thead th[data-col=status]').getBoundingClientRect().width),
        widest: Math.max(...cells.flatMap((td) => [...td.querySelectorAll('.badge')].map((x) => Math.ceil(x.getBoundingClientRect().width)))),
        overflow: cells.filter((td) => td.scrollWidth > td.clientWidth + 1).length };
    })()`);
    check(narrow.th >= narrow.widest && narrow.overflow === 0, `the narrowest Status column is still as wide as its pills — ${JSON.stringify(narrow)}`);
    const valueNow = Number(await b.evaluate<string>(`document.querySelector('table.products thead th[data-col=status] [role=separator]').getAttribute('aria-valuenow')`));
    check(Math.abs(valueNow - narrow.th) <= 1, `the handle reports the width on screen — ${valueNow} vs ${narrow.th}`);
    // Шаг R5.2 (вариант 2: отступы ячеек Standard — 8 px; изменённое ожидание): пилюля статуса и отступы — ровно 64 px, просимое и видимое
    // совпали; «ручка называет видимую ширину, а не 64» — на Health, где пилюля шире 64
    await b.evaluate(`(() => { const h = document.querySelector('table.products thead th[data-col=health] [role=separator]'); h.focus();
      h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); return true; })()`);
    await waitFor(b, `JSON.parse(localStorage.getItem('repracer.table-widths:offers') ?? '{}').health === 64`, 'Home on Health — the narrowest width is set');
    await new Promise((r) => setTimeout(r, 200));
    const healthTh = await b.evaluate<number>(`Math.round(document.querySelector('table.products thead th[data-col=health]').getBoundingClientRect().width)`);
    const healthNow = Number(await b.evaluate<string>(`document.querySelector('table.products thead th[data-col=health] [role=separator]').getAttribute('aria-valuenow')`));
    check(healthTh > 64 && Math.abs(healthNow - healthTh) <= 1, `Health: the handle reports the width on screen, not the 64 px asked — ${healthNow} vs ${healthTh}`);
    await b.click(en.ui.app.resetColumns, 'button.reset-widths');
    await waitFor(b, `localStorage.getItem('repracer.table-widths:offers') === null`, 'the widths are cleared');
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 210: while the selection answer is on its way, a row whose tick depends on it is busy and cannot be clicked — Offers across pages, Costs & floors after «Select all matching»; then the exact state', async () => {
  const b = browser!;
  const before = b.errors().length;
  const t = en.ui.selection;
  // Ответ сервера о выборе держится 1,5 с, пока флаг поднят: окно «строки уже есть, ответа ещё нет» — на каждом прогоне
  let slowSummary = false;
  currentApi = (req) => (slowSummary && req.method === 'POST' && /\/bounds\/selection(\?|$)/.test(req.url)
    ? new Promise((r) => setTimeout(r, 1_500)).then(() => colorsApi(req)) : colorsApi(req));
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  try {
    await b.setViewport(1440, 900);
    await b.setColorScheme('light');
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (route: string) => { await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`); await settled(b, route); };
    const key = (screen: string) => JSON.stringify(`repracer.view:${decodeURIComponent(world)}:${screen}`);
    await go('costs');
    await b.evaluate(`(sessionStorage.setItem(${key('offers.page')}, JSON.stringify({ offset: 0, limit: 5 })), sessionStorage.removeItem(${key('offers.filter')}), true)`);
    await go('products');
    const boxes = (scope: string) => `[...document.querySelectorAll(${JSON.stringify(`${scope} tbody tr td.pick input.row-check`)})]`;
    const state = (scope: string) => b.evaluate<Array<{ label: string; checked: boolean; busy: boolean; disabled: boolean }>>(`${boxes(scope)}.map((x) => ({
      label: x.getAttribute('aria-label'), checked: x.checked, busy: x.getAttribute('aria-busy') === 'true', disabled: x.disabled }))`);
    // Шаг R3a: у Offers — текст видимого вида строки выбора
    const countOf = (bar: string) => (bar === '.offers-selection' ? OFFERS_SELECTION_TEXT : `(document.querySelector(${JSON.stringify(`${bar} .selection-count`)})?.textContent.trim() ?? '')`);
    const count = (bar: string) => b.evaluate<string>(countOf(bar));
    const waitCount = (bar: string, text: string, what: string) => waitFor(b, `${countOf(bar)} === ${JSON.stringify(text)}`, what, 10_000);
    const press = (scope: string, label: string) => b.evaluate<boolean>(visibleButton(scope, label));
    const settledRows = (scope: string, n: number) => `(() => { const x = ${boxes(scope)}; return x.length === ${n} && x.every((c) => c.checked && c.getAttribute('aria-busy') !== 'true' && !c.disabled); })()`;
    // Правило одно: строка, чью галочку решает ответ сервера, пока ответа нет — «занята» (aria-busy) и не кликается; выбранная строка
    // никогда не показана снятой и доступной для клика
    const honest = (rows: Array<{ label: string; checked: boolean; busy: boolean; disabled: boolean }>, where: string) => {
      check(rows.length > 0, `${where}: rows on screen`);
      for (const r of rows) check(r.checked || (r.busy && r.disabled), `${where}: «${r.label}» shows unticked and clickable while it is selected — ${JSON.stringify(r)}`);
      check(rows.some((r) => r.busy), `${where}: the waiting rows say so (aria-busy) — ${JSON.stringify(rows)}`);
    };

    // Offers: «Select all 16 offers», страница 2 — её галочки решает ответ о выборе
    await waitFor(b, `${boxes('table.products')}.length === 5`, 'five offers on the first page');
    check(await press('.offers-selection', t.selectAll(16)), `«${t.selectAll(16)}»`);
    await waitCount('.offers-selection', t.counter(16, 0), 'all 16 selected');
    await waitFor(b, settledRows('table.products', 5), 'page 1 ticked');
    const page1 = (await state('table.products')).map((r) => r.label);
    slowSummary = true;
    check(await b.evaluate<boolean>(`(() => { const x = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.ui.feed.next)}); if (!x || x.disabled) return false; x.click(); return true; })()`), 'to page 2');
    await waitFor(b, `(() => { const x = ${boxes('table.products')}.map((c) => c.getAttribute('aria-label')); return x.length === 5 && x.every((l) => !${JSON.stringify(page1)}.includes(l)); })()`, 'page 2');
    honest(await state('table.products'), 'Offers, page 2 before the answer');
    assert.deepEqual(problems, [], problems.join('\n'));
    // Клик во время запроса ничего не меняет: выбор тот же, после ответа строка выбрана
    await b.evaluate(`(${boxes('table.products')}[0].click(), true)`);
    await waitFor(b, settledRows('table.products', 5), 'Offers, page 2: every row ticked after the answer', 10_000);
    check(await count('.offers-selection') === t.counter(16, 0), `a click while waiting changed nothing — «${await count('.offers-selection')}»`);
    slowSummary = false;
    // После ответа — точное состояние: снятие работает, снятая рукой строка не ждёт сервера
    await b.evaluate(`(${boxes('table.products')}[0].click(), true)`);
    await waitCount('.offers-selection', t.counter(15, 0), 'one unticked on page 2');
    await waitFor(b, `(() => { const x = ${boxes('table.products')}; return x.length === 5 && !x[0].checked && x.slice(1).every((c) => c.checked); })()`, 'the unticked row and the rest');
    slowSummary = true;
    await b.evaluate(`(${boxes('table.products')}[1].click(), true)`);
    await new Promise((r) => setTimeout(r, 200));
    const mixed = await state('table.products');
    check(!mixed[0]!.checked && !mixed[0]!.busy && !mixed[0]!.disabled, `a row unticked by hand does not wait for the server — ${JSON.stringify(mixed[0])}`);
    check(!mixed[1]!.checked && !mixed[1]!.busy, `the row just unticked by hand shows unticked at once — ${JSON.stringify(mixed[1])}`);
    await waitCount('.offers-selection', t.counter(14, 0), 'two unticked');
    slowSummary = false;
    check(await press('.offers-selection', t.clear), '«Clear selection»');
    await waitCount('.offers-selection', OFFERS_IDLE, 'cleared');

    // Costs & floors (правка границ): «Select all matching» — до ответа строки ждут, а не показаны снятыми
    await go('costs');
    await waitFor(b, `${boxes('.costs table.selectable')}.length > 0`, 'Costs & floors rows');
    const n = (await state('.costs table.selectable')).length;
    slowSummary = true;
    check(await press('.costs', t.selectAll(n)) || await press('.costs', t.selectAllMatching(n)), `«Select all» on Costs & floors (${n})`);
    await new Promise((r) => setTimeout(r, 200));
    honest(await state('.costs table.selectable'), 'Costs & floors before the answer');
    assert.deepEqual(problems, [], problems.join('\n'));
    await waitFor(b, settledRows('.costs table.selectable', n), 'Costs & floors: every row ticked after the answer', 10_000);
    slowSummary = false;
    check(await press('.costs', t.clear), '«Clear selection» on Costs & floors');
    await waitCount('.costs .selection-bar', t.counter(0, 0), 'Costs & floors cleared');
  } finally {
    slowSummary = false;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 213 (D-06, #19): Offers — the effective floor shows a short line and the full text behind its disclosure; Health is fully visible and never under the pinned Actions at 1280–1920; price and floor stay in view on open', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  // Длинное пояснение пола — как у предложения QA scenarios с себестоимостью без оценки комиссии (D-06); пилюля Health — у той же строки
  const LONG = 'Your minimum price $14.00; minimum-margin floor unavailable: the channel fee estimate is missing';
  productsPatch = (body) => {
    const r = body.rows[0]!;
    r.floor = { ...(r.floor as Record<string, unknown>), missing: false, parts: LONG, short: 'margin floor unavailable' };
    if (!r.health) r.health = { tone: 'warn', text: 'Missing cost or fees', more: [] };
  };
  const problems: string[] = [];
  try {
    await b.setColorScheme('light');
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), sessionStorage.clear(), location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await settled(b, 'products');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr td.health .badge').length > 0`, 'Health pills on Offers');
    // Пояснение пола. Шаг R3b (изменённое ожидание, спека R3 новее шага 213): на виду — только сумма; полный текст — подсказкой ячейки
    // (при наведении и фокусе), а не раскрытием; строку он по-прежнему не раздувает
    const floor = await b.evaluate<{ visible: string; folded: boolean }>(`(() => {
      const td = document.querySelector('table.products tbody tr td.floor');
      const copy = td.cloneNode(true); copy.querySelectorAll('.tip').forEach((x) => x.remove());
      const tip = td.querySelector('.tip');
      return { visible: copy.textContent, folded: !!tip && getComputedStyle(tip).opacity === '0' && tip.textContent.includes(${JSON.stringify(LONG)}) };
    })()`);
    if (floor.visible.includes('the channel fee estimate is missing')) problems.push(`the full floor text is on the row — ${JSON.stringify(floor.visible)}`);
    if (!floor.folded) problems.push(`the full floor text is not in the hidden tip of the floor cell — ${JSON.stringify(floor)}`);
    // Health: каждая пилюля целиком в видимой части рамки и левее закреплённой колонки Actions — на каждой ширине от 1280
    for (const width of [1280, 1366, 1440, 1920]) {
      await b.setViewport(width, 900);
      await new Promise((r) => setTimeout(r, 300));
      const cut = await b.evaluate<string[]>(`(() => {
        const wrap = document.querySelector('table.products').closest('.table-wrap');
        const fr = wrap.getBoundingClientRect();
        wrap.scrollLeft = 0;
        const out = [];
        for (const tr of document.querySelectorAll('table.products tbody tr')) {
          const pill = tr.querySelector('td.health .badge');
          if (!pill) continue;
          const p = pill.getBoundingClientRect(), a = tr.lastElementChild.getBoundingClientRect();
          if (p.left < fr.left - 0.5 || p.right > fr.right + 0.5 || p.right > a.left + 0.5) {
            out.push(tr.querySelector('td.offer .unit-title, td.offer strong')?.textContent.trim() + ': pill ' + Math.round(p.left) + '–' + Math.round(p.right) + ', frame ' + Math.round(fr.left) + '–' + Math.round(fr.right) + ', actions from ' + Math.round(a.left));
          }
        }
        return out;
      })()`);
      for (const c of cut) problems.push(`${width}: Health is cut or under Actions — ${c}`);
      // Решение владельца по цене закрепления (2026-12-15): место уступают Buy Box и Strategy, а не деньги — текущая цена и сумма
      // действующего пола каждой строки видны сразу при открытии экрана (рамка не прокручена), левее закреплённой Health и в рамке
      const hidden = await b.evaluate<string[]>(`(() => {
        const wrap = document.querySelector('table.products').closest('.table-wrap');
        const fr = wrap.getBoundingClientRect();
        wrap.scrollLeft = 0;
        const out = [];
        for (const tr of document.querySelectorAll('table.products tbody tr')) {
          const pin = (tr.querySelector('td.health') ?? tr.lastElementChild).getBoundingClientRect();
          for (const sel of ['td.money', 'td.floor']) {
            const td = tr.querySelector(sel);
            const amount = td?.querySelector('strong') ?? td;
            if (!amount) { out.push(sel + ' missing'); continue; }
            const r = amount.getBoundingClientRect();
            if (r.left < fr.left - 0.5 || r.right > pin.left + 0.5) {
              out.push(tr.querySelector('td.offer .unit-title, td.offer strong')?.textContent.trim() + ': ' + sel + ' ' + Math.round(r.left) + '–' + Math.round(r.right) + ', pinned from ' + Math.round(pin.left));
            }
          }
        }
        return out;
      })()`);
      if (width <= 1440) for (const h of hidden) problems.push(`${width}: a money cell is under the pinned columns on open — ${h}`);
    }
  } finally {
    productsPatch = null;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step 213.2 (D-06, Product Owner 2026-12-15): Offers — no price, floor, margin or Buy Box amount is seen partly cut in a clean readable form at 1280–1920, on open and scrolled sideways; the pinned groups have an opaque background, a visible edge and a fade', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  // Строки — в виде «QA scenarios», где D-06 найден: статус тени с подписью (широкая колонка Status), маржа в процентах, цена Buy Box и разрыв
  productsPatch = (body) => {
    for (const r of body.rows) {
      Object.assign(r, {
        enabled: { tone: 'ok', label: 'On · shadow mode', detail: 'The price is calculated automatically; nothing is sent to your store.', short: 'Calculated, not sent to your store' },
        margin: { text: '57.97%', missing: false, bp: 5797 },
        buybox: { holder: { kind: 'OTHER', text: 'Old Mill Trading' }, seller: 'Old Mill Trading', sellerUrl: null, currency: 'USD', price: '$18.75', priceMinor: 1875,
          priceLanded: true, priceNote: null, gap: '-$0.25', gapMinor: -25, share: '40%', shareBp: 4000, observedAt: null, title: 'Buy Box snapshot' },
      });
    }
    // Шаг R3b (находка снимка «после»): самая широкая строка настоящего «QA scenarios» — длинное имя с ASIN и самая длинная пилюля Health
    // («Unavailable for purchase on Amazon»); в мире смоука строки были уже, и деньги под закреплённой группой смоук не видел
    const widest = body.rows[0];
    if (widest) {
      widest.unit = { ...(widest.unit as Record<string, unknown>), name: 'Stainless steel kitchen scale with timer, small II', channelProductRef: 'B0DEMOUS05' };
      widest.health = { tone: 'stop', text: en.ui.channelNotes.notBuyable, more: [] };
    }
  };
  const problems: string[] = [];
  /** Деньги строки, видимые частично и при этом без затухания; плюс свойства закреплённой группы — фон, граница, затухание */
  const cutMoney = (at: 'start' | 'middle' | 'end') => `(() => {
    const table = document.querySelector('table.products');
    const wrap = table.closest('.table-wrap');
    const span = wrap.scrollWidth - wrap.clientWidth;
    wrap.scrollLeft = ${JSON.stringify(at)} === 'start' ? 0 : ${JSON.stringify(at)} === 'middle' ? Math.round(span / 2) : span;
    wrap.dispatchEvent(new Event('scroll'));
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const fr = wrap.getBoundingClientRect();
    const heads = [...table.tHead.rows[0].cells];
    const cols = ['current', 'floor', 'margin', 'bbPrice', 'bbGap'].map((c) => [c, heads.findIndex((h) => h.dataset.col === c)]).filter((x) => x[1] >= 0);
    const out = [];
    const shown = cols.map((x) => x[0]).join(',');
    const fadeOf = (el, which) => {
      const f = getComputedStyle(el, which);
      const on = f.content !== 'none' && f.display !== 'none' && /gradient/.test(f.backgroundImage);
      return on ? (parseFloat(f.width) || 0) : 0;
    };
    for (const tr of table.tBodies[0].rows) {
      const pin = tr.querySelector('td.health') ?? tr.querySelector('td.actions');
      const lead = tr.querySelector('td.offer');
      const name = tr.querySelector('td.offer .unit-title, td.offer strong')?.textContent.trim();
      const st = getComputedStyle(pin);
      const alpha = /rgba?\\(([^)]*)\\)/.exec(st.backgroundColor)?.[1].split(',')[3];
      if (alpha !== undefined && Number(alpha) < 1) out.push(name + ': the pinned group is see-through (' + st.backgroundColor + ')');
      if (st.boxShadow === 'none') out.push(name + ': the pinned group has no visible edge');
      const right = Math.min(pin.getBoundingClientRect().left, fr.right), left = Math.max(lead.getBoundingClientRect().right, fr.left);
      const fadeR = fadeOf(pin, '::before'), fadeL = fadeOf(lead, '::after');
      const cleanFrom = left + fadeL, cleanTo = right - fadeR;
      for (const [c, i] of cols) {
        const td = tr.cells[i];
        if (!td) continue;
        const el = td.querySelector('strong') ?? [...td.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
        if (!el) continue;
        let r;
        if (el.nodeType === 3) { const rg = document.createRange(); rg.selectNodeContents(el); r = rg.getBoundingClientRect(); } else r = el.getBoundingClientRect();
        const vl = Math.max(r.left, left), vr = Math.min(r.right, right);
        if (vr <= vl + 0.5) continue;
        if (r.left >= cleanFrom - 0.5 && r.right <= cleanTo + 0.5) continue;
        if (vl >= cleanTo - 0.5 || vr <= cleanFrom + 0.5) continue;
        out.push(name + ': ' + c + ' «' + (el.textContent ?? '').trim() + '» ' + Math.round(r.left) + '–' + Math.round(r.right) + ' seen clean in ' + Math.round(Math.max(vl, cleanFrom)) + '–' + Math.round(Math.min(vr, cleanTo)) + ' (pinned left to ' + Math.round(left) + ', fade ' + Math.round(fadeL) + '; pinned right from ' + Math.round(right) + ', fade ' + Math.round(fadeR) + ')');
      }
    }
    done({ out, shown });
    })));
  })()`;
  try {
    await b.setColorScheme('light');
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    // Два вида: колонки по умолчанию и с ценой Buy Box и разрывом (их включают через Columns)
    for (const [label, view] of [['default columns', null], ['with Buy Box price and gap', { columns: { bbPrice: true, bbGap: true } }]] as const) {
      await b.evaluate(`(${view ? `localStorage.setItem('repracer.products.view', ${JSON.stringify(JSON.stringify(view))})` : `localStorage.removeItem('repracer.products.view')`}, sessionStorage.clear(), location.hash = ${JSON.stringify(`#/w/${world}/overview`)}, true)`);
      await settled(b, 'overview');
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, 'products');
      await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 0`, `Offers rows (${label})`);
      // Четыре ширины владельца и сплошной перебор между ними: край закреплённой группы режет разные колонки на разных ширинах
      const widths = [...new Set([1280, 1366, 1440, 1920, ...Array.from({ length: 27 }, (_, k) => 1280 + 24 * k)])].sort((x, y) => x - y);
      for (const width of widths) {
        await b.setViewport(width, 900);
        await new Promise((r) => setTimeout(r, 200));
        // Шаг R3b: на открытии экрана деньги не под закреплённой группой — цена и пол на 1280–1920 (шаг 213), маржа — от 1440 (вариант (а))
        const hidden = await b.evaluate<string[]>(MONEY_HIDDEN(width >= 1440 ? ['current', 'floor', 'margin'] : ['current', 'floor']));
        if (hidden.length > 0) problems.push(`${width}, ${label}, on open: under the pinned group or outside the frame — ${hidden.join(', ')}`);
        // На открытии экрана (рамка не прокручена) и при прокрутке рамки вбок — до середины и до конца: края закреплённых групп с обеих сторон
        for (const at of ['start', 'middle', 'end'] as const) {
          const got = await b.evaluate<{ out: string[]; shown: string }>(cutMoney(at));
          if (view && !got.shown.includes('bbPrice')) problems.push(`${label}: the Buy Box price column is not shown (${got.shown})`);
          for (const o of got.out) problems.push(`${width}, ${label}, scrolled to the ${at}: ${o}`);
        }
        // Граница группы — на экране, а не только в стиле: пиксель у края (снаружи и внутри) отличается от фона группы и тогда, когда
        // слева от края лежит затухание (непрозрачный конец затухания закрывал наружную тень ячейки — граница пропадала ровно при разрезе)
        await b.evaluate(`(() => { const w = document.querySelector('table.products').closest('.table-wrap'); w.scrollLeft = 0; w.dispatchEvent(new Event('scroll')); return new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true)))); })()`);
        await b.mouseMove(1, 1);
        const edges = await b.evaluate<{ x: number; y: number; bg: string; fade: string }[]>(`[...document.querySelectorAll('table.products tbody tr')].filter((tr) => tr.getBoundingClientRect().top + 6 < innerHeight).slice(0, 3).map((tr) => {
          const pin = tr.querySelector('td.pin-start'); const r = pin.getBoundingClientRect();
          return { x: Math.round(r.left), y: Math.round(r.top) + 4, bg: getComputedStyle(pin).backgroundColor, fade: getComputedStyle(document.querySelector('table.products')).getPropertyValue('--pin-fade') };
        })`);
        for (const e of edges) {
          const bg = (/rgba?\(([^)]*)\)/.exec(e.bg)?.[1] ?? '').split(',').slice(0, 3).map(Number);
          let best = 0;
          for (const x of [e.x - 1, e.x]) {
            const px = await b.pixel(x, e.y);
            best = Math.max(best, px.reduce((sum, v, k) => sum + Math.abs(v - bg[k]!), 0));
          }
          if (best < 20) problems.push(`${width}, ${label}: the edge of the pinned group is not visible at x ${e.x}, y ${e.y} — the pixels match the group background ${e.bg} (fade ${e.fade || 'none'})`);
        }
      }
      await b.setViewport(1440, 900);
    }
  } finally {
    productsPatch = null;
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(problems, [], problems.join('\n'));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг 214 (D-11): денежный KPI — цветом основного текста, а не зелёным «успехом»: зелёная сумма («Without the floor … $175.60») читалась как
 * прибыль. Экран тени, обе темы; правило — из трека R (R1a, спека 1.2), перенесено в main отдельно. Денежная цифра должна встретиться
 */
test('step 214 (D-11): a money KPI on Shadow mode is the text colour, not the green of success — light and dark', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const found: Record<string, unknown> = {};
  try {
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
      await settled(b, `${scheme}: shadow`);
      await waitFor(b, `!!document.querySelector('.stat .stat-value')`, `${scheme}: the KPI tiles`);
      const seen = await b.evaluate<{ money: number; wrong: string[] }>(`(() => {
        const p = document.createElement('span'); p.style.color = 'var(--text)'; document.body.append(p); const text = getComputedStyle(p).color; p.remove();
        const money = [...document.querySelectorAll('.stat .stat-value, .stat .stat-value *')].filter((v) => /[$€£]/.test(v.textContent) && [...v.childNodes].some((n) => n.nodeType === 3 && /[$€£\\d]/.test(n.textContent)));
        return { money: money.length, wrong: money.filter((v) => getComputedStyle(v).color !== text).map((v) => v.textContent.trim() + ' ' + getComputedStyle(v).color) }; })()`);
      if (seen.money === 0) found[`${scheme}: a money KPI on Shadow mode`] = 'none seen';
      if (seen.wrong.length) found[`${scheme}: a money KPI not in the text colour`] = seen.wrong;
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    await b.setColorScheme(null);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R1a (трек R, спека 1.1–1.2, утверждено владельцем 15.12.2026). Шкала шрифта: заголовок страницы 24/600, разделы 16/600, не больше
 * трёх весов (400/500/600), деньги — табличными цифрами. Смысл цветов: тень — нейтральная пилюля с глазом, не янтарная (янтарный — только
 * «нужно ваше действие»); строка с меткой внимания не зелёная (в тёмной теме ссылки строк Overview с янтарной точкой были зелёными);
 * денежный KPI — цветом основного текста (зелёные суммы тени читались как прибыль). Каждый экран меню, обе темы, 1440. Режим аккаунта и
 * статус строк Offers — видом той же модели для аккаунта в тени (`statusLineView`, `enabledCell`): смоук-мир — бой, тон решает модель.
 * Тёмная подложка карточек и выбранный сегмент — поведения не меняют, доказательство — снимки до и после (исключение названо в отчёте)
 */
const R1A_CHECK = `(() => {
  const out = [];
  const probe = (v) => { const p = document.createElement('span'); p.style.color = 'var(' + v + ')'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
  const green = [probe('--accent'), probe('--success')], amber = probe('--warning');
  const label = (el) => (el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : '') + ' «' + el.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40) + '»');
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  const title = document.querySelector('.world-content h2');
  if (title) { const s = getComputedStyle(title); if (s.fontSize !== '24px' || s.fontWeight !== '600') out.push('page title ' + s.fontSize + '/' + s.fontWeight + ' (24px/600)'); }
  for (const h of document.querySelectorAll('.world-content section > h3, .world-content .card > h3')) {
    if (!shown(h)) continue;
    const s = getComputedStyle(h);
    if (s.fontWeight !== '600' || !['16px', '14px'].includes(s.fontSize)) out.push('heading ' + label(h) + ' ' + s.fontSize + '/' + s.fontWeight);
  }
  const weights = new Map();
  const money = /^[−-]?[$€£]\\s?\\d[\\d,.]*$|^[−-]?\\d[\\d.,]*\\s?€$/;
  for (const el of document.querySelectorAll('.topbar *, .sidebar *, .status-line *, .world-content *')) {
    const text = ownText(el);
    if (!text || !shown(el)) continue;
    const s = getComputedStyle(el);
    if (!['400', '500', '600'].includes(s.fontWeight)) { const k = 'weight ' + s.fontWeight + ': ' + el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : ''); weights.set(k, (weights.get(k) ?? 0) + 1); }
    if (money.test(text) && !s.fontVariantNumeric.includes('tabular-nums')) out.push('money without tabular digits: ' + label(el));
  }
  for (const [k, n] of weights) out.push(k + ' ×' + n);
  // Метка внимания (янтарная точка или иконка) — строка не зелёная
  for (const mark of document.querySelectorAll('.dot-warn, .tone-text-warn')) {
    const line = mark.parentElement;
    if (!line || !shown(line)) continue;
    for (const el of [line, ...line.querySelectorAll('*')]) {
      if (!ownText(el) || !shown(el)) continue;
      const c = getComputedStyle(el).color;
      if (green.includes(c)) { out.push('a warning line in green: ' + label(line) + ' ' + c); break; }
    }
  }
  // Тень: пилюля строки состояния и статусы — не янтарные, с глазом
  const eye = 'M15.5 12a3.5';
  const shadowWords = ${JSON.stringify([en.ui.statusLine.mode.shadow, en.ui.statusLine.accountShadow, 'On · shadow mode', 'Held in shadow mode'])};
  const shadowMarks = [...document.querySelectorAll('.status-line [data-part="mode"], .badge')].filter((el) => shown(el) && shadowWords.some((w) => el.textContent.trim().startsWith(w)));
  for (const el of shadowMarks) {
    const icon = el.querySelector('svg.octicon path')?.getAttribute('d') ?? '';
    const amberish = getComputedStyle(el).color === amber || [...el.querySelectorAll('*')].some((x) => getComputedStyle(x).color === amber || getComputedStyle(x).backgroundColor === amber);
    if (amberish) out.push('shadow in amber: ' + label(el));
    if (!icon.startsWith(eye)) out.push('shadow without the eye: ' + label(el));
  }
  // Снимки после R1a: строка Overview без метки внимания — ссылка и выглядит ссылкой (зелёный — цвет ссылок, спека 1.2)
  const link = probe('--accent');
  for (const a of document.querySelectorAll('.overview-lines li:not(:has(.dot-warn, .tone-text-warn)) a')) {
    if (shown(a) && getComputedStyle(a).color !== link) out.push('a link line not in the link colour: ' + label(a) + ' ' + getComputedStyle(a).color);
  }
  // Спека 1.5: выбранный вариант переключателя виден — рамка к дорожке не слабее 3:1 (WCAG 1.4.11)
  const rgb = (c) => (c.match(/[\\d.]+/g) ?? []).slice(0, 3).map(Number);
  const lum = (c) => { const [r, g, b] = rgb(c).map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  let switches = 0;
  for (const btn of document.querySelectorAll(".segmented button[aria-pressed='true'], .segmented button:disabled, .periods button:disabled")) {
    if (!shown(btn)) continue;
    switches += 1;
    const r = ratio(getComputedStyle(btn).borderTopColor, getComputedStyle(btn.parentElement).backgroundColor);
    if (r < 3) out.push('a selected switch is faint: ' + label(btn) + ' ' + r.toFixed(2) + ':1');
  }
  // Денежный KPI — цветом основного текста
  const text = getComputedStyle(document.body).color;
  for (const v of document.querySelectorAll('.stat .stat-value, .stat .stat-value *')) {
    if (!shown(v) || !/\\d/.test(ownText(v))) continue;
    if (/[$€£]/.test(v.textContent) && getComputedStyle(v).color !== text) out.push('a money figure not in the text colour: ' + label(v) + ' ' + getComputedStyle(v).color);
  }
  return { out, shadowMarks: shadowMarks.length, switches };
})()`;

test('step R1a (track R, spec 1.1–1.2): one type scale and one meaning per colour — page title 24/600, three weights, tabular money; shadow is neutral with an eye, a warning line is never green, a money figure is the text colour — every menu screen, light and dark', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const shadowLine = statusLineView({
    worldId: 'x', now: '2026-12-15T12:00:00.000Z', tenantStop: null, activeStops: 0, freshness: [],
    accounts: [{ channelAccountId: 'a1', channel: 'KAUFLAND', marketplaces: ['de'], authStatus: 'ACTIVE', writeMode: 'SHADOW' }],
    attention: { any: 2, byReason: { NO_UNIT_COST: 2, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } },
  }, en);
  statusPatch = (body) => { body.mode = shadowLine.mode; body.attention = shadowLine.attention; body.accounts = shadowLine.accounts; body.summary = shadowLine.summary; };
  const engineScope = { status: 'ACTIVE', pricingMode: 'ENGINE', priceStop: null, channelDistrust: null, channelHalt: null, strategy: null } as unknown as Parameters<typeof enabledCell>[0];
  productsPatch = (body) => { for (const r of body.rows.slice(0, 3)) r.enabled = enabledCell(engineScope, en, undefined, true); };
  const found: Record<string, string[]> = {};
  let shadowSeen = 0;
  let switchesSeen = 0;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      const visit = async (route: string) => {
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
        await settled(b, route);
        await waitFor(b, `document.querySelector('.status-line [data-part="mode"]') !== null`, `${route}: the status line`);
        await new Promise((x) => setTimeout(x, 300));
        const r = await b.evaluate<{ out: string[]; shadowMarks: number; switches: number }>(R1A_CHECK);
        shadowSeen += r.shadowMarks;
        switchesSeen += r.switches;
        if (r.out.length) found[`${scheme} ${route}`] = r.out;
      };
      for (const route of ['overview', ...HELP_ROUTES]) await visit(route);
      // Контроли на Overview: строка разметкой экрана (точка внимания и ссылка) — не зелёная; та же строка, нарочно зелёная, — найдена правилом
      await visit('overview');
      const line = (id: string, style: string) => `<ul class="overview-lines" id="${id}"><li><span class="status-dot dot-warn" aria-hidden="true"></span><a href="#" ${style}>1 offer is in clearance</a></li></ul>`;
      await b.evaluate(`(document.querySelector('.overview-card').insertAdjacentHTML('beforeend', ${JSON.stringify(line('r1a-real', '') + line('r1a-green', 'style="color: var(--accent)"'))}), true)`);
      const lines = (await b.evaluate<{ out: string[] }>(R1A_CHECK)).out.filter((x) => x.startsWith('a warning line in green'));
      await b.evaluate(`(document.getElementById('r1a-real').remove(), document.getElementById('r1a-green').remove(), true)`);
      assert.equal(lines.length >= 1, true, `${scheme}: control — a warning line painted green is found`);
      if (lines.length !== 1) found[`${scheme} overview: a warning line of the screen's markup`] = lines;
      await visit('feed/decisions');
      const receipt = await b.evaluate<string | null>(`document.querySelector('.world-content table a.row-link')?.getAttribute('href') ?? null`);
      if (receipt) {
        // Снимки после R1a: у цены, удержанной тенью, знак итога квитанции — глаз, а не «?» (тон `shadow` выпадал из таблицы знаков).
        // Квитанция открывается уже с итогом тени: перезагрузка страницы — новый вход (Р-78)
        receiptPatch = (body) => { body.tone = 'shadow'; };
        await visit(receipt.split('/').slice(3).join('/'));
        await waitFor(b, `!!document.querySelector('.verdict-icon svg')`, 'the verdict icon of the receipt');
        const verdict = await b.evaluate<string>(`[...document.querySelectorAll('.verdict-icon svg path')].map((p) => p.getAttribute('d')).join(' | ')`);
        receiptPatch = null;
        if (!verdict.startsWith('M15.5 12a3.5')) found[`${scheme} receipt held in shadow mode: the verdict icon`] = [verdict.slice(0, 32)];
      }
    }
    assert.ok(shadowSeen > 0, 'the shadow pill of the status line and the shadow rows of Offers were seen and judged');
    assert.ok(switchesSeen > 0, 'a selected switch (the row density of Offers) was seen and judged');
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    statusPatch = null;
    productsPatch = null;
    receiptPatch = null;
    await b.setColorScheme(null);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R1b (трек R, спека 1.3 и 1.6): строка состояния — единственный статус страницы. По одной записи на подключённый аккаунт канала
 * (подпись с именем при двух аккаунтах одного канала — правило D-05, режим и возраст данных в той же записи), одна плашка «N … need you →»
 * в выборку Offers; дублей нет — карточки «Is everything working?» на Overview, баннера «Trial week» и абзаца «Not sent: …shadow mode…»
 * над журналом цен. Телефон: шапка называет пространство и экран, полоса демо — одной строкой, строка состояния свёрнута в сводку.
 * Строку, ленту тени и признак демо смоук-мир не даёт (хранилище в памяти, записи боевые) — подставлены видами той же модели
 */
test('step R1b (track R, spec 1.3, 1.6): one status line — an entry per channel account, one plaque, no duplicates on Overview and Price changes; on the phone the header names the workspace and the page, the demo strip is one line', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const now = '2026-12-15T12:00:00.000Z';
  const line = statusLineView({
    worldId: 'x', now, tenantStop: null, activeStops: 0,
    accounts: [
      { channelAccountId: 'a1', channel: 'KAUFLAND', marketplaces: ['de'], authStatus: 'ACTIVE', writeMode: 'SHADOW', displayName: 'Main store' },
      { channelAccountId: 'a2', channel: 'KAUFLAND', marketplaces: ['at'], authStatus: 'ACTIVE', writeMode: 'LIVE', displayName: 'Second store' },
    ],
    freshness: [{ channelAccountId: 'a1', counted: 12, unread: 0, oldestAt: new Date(Date.parse(now) - 5 * 60_000).toISOString() },
      { channelAccountId: 'a2', counted: 8, unread: 0, oldestAt: new Date(Date.parse(now) - 7 * 60_000).toISOString() }],
    attention: { any: 3, byReason: { NO_UNIT_COST: 2, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 1, BELOW_BREAK_EVEN: 0 } },
  }, en);
  statusPatch = (body) => { Object.assign(body, line); };
  const shadowReason = describe({ code: 'WRITE_HELD_IN_SHADOW', params: {} }, en);
  feedPatch = (body) => {
    // Общая причина печаталась заметкой над таблицей только у двух и больше строк — у ленты недели тени их всегда больше одной
    while (body.items.length > 0 && body.items.length < 3) body.items.push({ ...body.items[0]! });
    for (const i of body.items) Object.assign(i, { status: en.ui.feed.statuses.SHADOW_HELD, tone: 'shadow', reason: shadowReason });
    body.counts = { applied: 0, inFlight: 0, notSent: 0, superseded: 0, shadowHeld: body.items.length };
  };
  let worldTitle = '';
  worldsPatch = (body) => { body[0]!.demo = true; worldTitle = String(body[0]!.title); };
  const found: Record<string, unknown> = {};
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (route: string) => {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
      await settled(b, route);
      await waitFor(b, `!!document.querySelector('.status-line button, .status-line a')`, `${route}: the status line`);
      await new Promise((x) => setTimeout(x, 300));
    };
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      await b.setViewport(1440, 900);
      await go('overview');
      const s = await b.evaluate<{ accounts: Array<{ label: string; mode: string; data: string }>; plaques: Array<{ text: string; href: string; warn: boolean }>; reasons: number; working: boolean }>(`(() => {
        const n = document.querySelector('.status-line');
        return {
          accounts: [...n.querySelectorAll('[data-part=account]')].map((a) => ({ label: a.querySelector('.status-account-label')?.textContent.trim() ?? a.textContent.trim(),
            mode: a.querySelector('[data-part=mode]')?.textContent.trim() ?? '', data: a.querySelector('[data-part=freshness]')?.textContent.trim() ?? '' })),
          plaques: [...n.querySelectorAll('a[data-part=attention]')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href'), warn: a.classList.contains('tone-warn') })),
          reasons: n.querySelectorAll('[data-reason]').length,
          working: !!document.querySelector('[data-question=working]') || [...document.querySelectorAll('.world-content h3')].some((h) => h.textContent.trim() === 'Is everything working?'),
        }; })()`);
      // Ожидание — из спеки (подписи D-05, «Shadow mode · nothing is sent», возраст данных в записи), а не из модели: на коде R1a тест краснеет утверждением
      const want = [{ label: 'kaufland.de · Main store', mode: 'Shadow mode · nothing is sent', data: 'data · 5 min old' },
        { label: 'kaufland.at · Second store', mode: 'Sending prices', data: 'data · 7 min old' }];
      if (JSON.stringify(s.accounts) !== JSON.stringify(want)) found[`${scheme}: an entry per channel account`] = s.accounts;
      if (s.plaques.length !== 1 || s.plaques[0]!.text !== '3 offers need you →' || !s.plaques[0]!.href.endsWith('/products/attention/ANY') || !s.plaques[0]!.warn) found[`${scheme}: one plaque`] = s.plaques;
      if (s.reasons !== 0) found[`${scheme}: reason links on the line`] = s.reasons;
      if (s.working) found[`${scheme}: Overview still asks «Is everything working?»`] = true;
      await go('feed');
      const f = await b.evaluate<{ rows: number; held: number; banner: boolean; note: boolean }>(`(() => ({
        rows: document.querySelectorAll('table.feed tbody tr').length,
        held: [...document.querySelectorAll('table.feed tbody tr')].filter((r) => r.textContent.includes(${JSON.stringify(en.ui.feed.statuses.SHADOW_HELD)})).length,
        banner: !!document.querySelector('.trial-week') || document.querySelector('.world-content').innerText.includes('Trial week'),
        note: [...document.querySelectorAll('.head-note, .world-content p')].some((x) => x.textContent.includes(${JSON.stringify(shadowReason.text.slice(0, 40))})),
      }))()`);
      if (f.rows === 0 || f.held !== f.rows) found[`${scheme}: Price changes keeps the status in the rows`] = f;
      if (f.banner) found[`${scheme}: Price changes still has the Trial week banner`] = true;
      if (f.note) found[`${scheme}: Price changes still has the «Not sent: …shadow mode…» paragraph`] = true;
    }
    await b.setColorScheme('light');
    await b.setViewport(375, 900);
    await go('overview');
    const phone = await b.evaluate<{ header: string; strip: { height: number; fits: boolean } | null; folded: boolean }>(`(() => {
      const strip = document.querySelector('.demo-strip');
      return {
        header: document.querySelector('.topbar').innerText.replace(/\\s+/g, ' ').trim(),
        strip: strip ? { height: strip.getBoundingClientRect().height, fits: strip.scrollWidth <= strip.clientWidth } : null,
        folded: !!document.querySelector('.status-line .status-summary')?.checkVisibility() && !document.querySelector('.status-line .status-parts').checkVisibility(),
      }; })()`);
    if (!phone.header.includes(worldTitle) || !phone.header.includes(en.ui.app.screens.overview)) found['375: the header names the workspace and the page'] = phone.header;
    // Одна строка: поля полосы и пилюля «Demo» — не выше 44 px (на коде R1a текст полосы шёл тремя строками)
    if (!phone.strip || phone.strip.height > 44 || !phone.strip.fits) found['375: the demo strip is one line'] = phone.strip;
    if (!phone.folded) found['375: the status line is folded into its summary'] = true;
    assert.ok(worldTitle.length > 0, 'the workspace list was read');
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
    assert.ok(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'), '375: no sideways scroll');
  } finally {
    statusPatch = null;
    feedPatch = null;
    worldsPatch = null;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R1c (трек R, спека 1.4): язык продавца. «Column headers in the file are always in English» — один раз, в меню «Export»: на странице
 * строки нет, пока меню закрыто; в открытом меню она есть. Подзаголовок страницы — одна строка (на 1440) или ничего: длинное — за «Learn more»
 */
test('step R1c (track R, spec 1.4): the English-headers line lives in the Export menu, not on the page; a page subtitle is one line at 1440', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  const found: Record<string, unknown> = {};
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
    await settled(b, 'first screen');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const go = async (route: string) => {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
      await settled(b, route);
      await new Promise((x) => setTimeout(x, 200));
    };
    const note = JSON.stringify(en.ui.export.headerNote);
    for (const [route, screen] of EXPORT_AT) {
      await go(route);
      await waitFor(b, `document.querySelector('[data-export="${screen}"]') !== null`, `${route}: the export control`);
      // Меню может лежать в свёрнутом разделе (журналы импортов на Costs & floors, журнал аудита на Stop pricing) — раздел раскрывается
      await b.evaluate(`(() => { let d = document.querySelector('[data-export="${screen}"]').closest('details.export-menu')?.parentElement?.closest('details') ?? null;
        while (d) { d.open = true; d = d.parentElement?.closest('details') ?? null; } return true; })()`);
      const closed = await b.evaluate<boolean>(`document.querySelector('.world-content').innerText.includes(${note})`);
      if (closed) found[`${route}: the English-headers line is on the page`] = true;
      const menu = `document.querySelector('[data-export="${screen}"]').closest('details.export-menu')`;
      if (!(await b.evaluate<boolean>(`!!${menu}`))) { found[`${route}: no Export menu`] = true; continue; }
      await b.evaluate(`(${menu}.open = true, true)`);
      const open = await b.evaluate<{ shown: boolean; count: number }>(`({ shown: ${menu}.innerText.includes(${note}),
        count: [...document.querySelectorAll('.export-note')].filter((p) => p.textContent.trim() === ${note}).length })`);
      if (!open.shown || open.count !== 1) found[`${route}: the English-headers line once, in the open Export menu`] = open;
      await b.evaluate(`(${menu}.open = false, true)`);
    }
    for (const route of ['overview', ...HELP_ROUTES]) {
      await go(route);
      const sub = await b.evaluate<{ text: string; lines: number } | null>(`(() => { const p = document.querySelector('.world-content p.subtitle'); if (!p || !p.checkVisibility()) return null;
        // Строки — по прямоугольникам текста (кнопка «Learn more» выше строки текста: по высоте абзаца одна строка считалась двумя)
        const lh = parseFloat(getComputedStyle(p).lineHeight); const r = document.createRange(); r.selectNodeContents(p);
        const tops = [...r.getClientRects()].filter((x) => x.width > 0 && x.height > 0).map((x) => x.top + x.height / 2).sort((a, c) => a - c);
        const lines = tops.reduce((n, t, i) => (i === 0 || t - tops[i - 1] > lh * 0.6 ? n + 1 : n), 0);
        return { text: p.textContent.trim().slice(0, 60), lines }; })()`);
      if (sub && sub.lines > 1) found[`${route}: the subtitle takes ${sub.lines} lines`] = sub.text;
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R2 (трек R, эталон Overview): заголовок с периодом Today / 24 hours / 7 days (по умолчанию 7 days, выбор помнит вкладка), строка окна;
 * четыре KPI-карточки — ссылки, и вторая карточка открывает журнал цен с той же группой и тем же числом; «Needs you» — у каждого пункта одна
 * кнопка; «What changed and why» — график по дням только у 7 days, строки причин — ссылки; на 1440 KPI одним рядом и две панели, на 375 —
 * одна колонка; деньги и числа не обрезаны; обе темы. Ожидание — из эталона, а не из модели: на коде R1c тест красный
 */
test('step R2 (track R, Overview reference): period switch, four KPI cards that link to the same number, «Needs you» with a button per item, «What changed and why» with the 7-day chart', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  // Подписи — из эталона (спека R2), а не из словаря: на коде R1c словаря R2 нет, и тест краснеет утверждением
  const t = { needsTitle: 'Needs you', needsEmpty: 'Nothing needs you right now.', riskTitle: 'Risky proposals or stale data' };
  const go = async (route: string) => {
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
    await settled(b, route);
  };
  const read = () => b.evaluate<{ periods: Array<{ text: string; pressed: boolean }>; window: string; kpis: Array<{ key: string; label: string; value: string; href: string; cut: boolean }>;
    needs: { title: string; items: Array<{ text: string; buttons: number }>; empty: string }; chart: boolean; causes: Array<{ href: string; count: string }>; risk: string }>(`(() => {
    const cut = (el) => !!el && (el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === 'ellipsis');
    const needs = document.querySelector('[data-section=needs]');
    return {
      periods: [...document.querySelectorAll('.overview-periods button')].map((x) => ({ text: x.textContent.trim(), pressed: x.getAttribute('aria-pressed') === 'true' })),
      window: document.querySelector('.overview-window')?.textContent.trim() ?? '',
      kpis: [...document.querySelectorAll('a.overview-kpi')].map((a) => ({ key: a.dataset.kpi, label: a.querySelector('.stat-label')?.textContent.trim() ?? '',
        value: a.querySelector('.stat-value')?.textContent.trim() ?? '', href: a.getAttribute('href') ?? '', cut: cut(a.querySelector('.stat-value')) || cut(a.querySelector('.stat-sub')) })),
      needs: { title: needs?.querySelector('h3')?.textContent.trim() ?? '', empty: needs?.querySelector(':scope > p.empty')?.textContent.trim() ?? '',
        items: [...(needs?.querySelectorAll(':scope > .overview-items > li') ?? [])].map((li) => ({ text: li.querySelector('.overview-item-text')?.textContent.trim() ?? '', buttons: li.querySelectorAll('a').length })) },
      chart: !!document.querySelector('[data-section=changed] .day-chart'),
      causes: [...document.querySelectorAll('[data-section=changed] a.overview-row')].map((a) => ({ href: a.getAttribute('href') ?? '', count: a.querySelector('.overview-row-count')?.textContent.trim() ?? '' })),
      risk: document.querySelector('[data-section=risk]')?.textContent.trim() ?? '',
    }; })()`);
  const found: Record<string, unknown> = {};
  try {
    await b.evaluate(`(sessionStorage.clear(), true)`);
    await go('overview');
    await waitFor(b, `document.querySelectorAll('a.overview-kpi').length > 0 || document.querySelectorAll('.overview-card').length > 0`, 'overview');
    const first = await read();
    // Период — три варианта эталона, по умолчанию 7 days; строка окна называет его
    if (JSON.stringify(first.periods) !== JSON.stringify([{ text: 'Today', pressed: false }, { text: '24 hours', pressed: false }, { text: '7 days', pressed: true }])) found['the period switch: Today · 24 hours · 7 days, 7 days chosen'] = first.periods;
    if (!first.window.startsWith('Last 7 days · from ')) found['the window line names the period'] = first.window;
    // Четыре KPI по порядку эталона; вторая — «Would have changed» в тени, «Prices sent» при отправке; каждая — ссылка
    const keys = first.kpis.map((k) => k.key);
    if (keys.length !== 4 || keys[0] !== 'CHECKS' || !['HELD', 'SENT'].includes(keys[1] ?? '') || keys[2] !== 'FLOOR' || keys[3] !== 'STOPS') found['four KPI cards in the reference order'] = keys;
    const labels: Record<string, string> = { CHECKS: 'Price checks', HELD: 'Would have changed', SENT: 'Prices sent', FLOOR: 'Your floor blocked', STOPS: 'Active stops' };
    for (const k of first.kpis) {
      if (k.label !== labels[k.key]) found[`${k.key}: label`] = k.label;
      if (!k.href.startsWith(`#/w/${world}/`)) found[`${k.key}: the card is a link`] = k.href;
      if (k.cut) found[`${k.key}: a number is cut`] = k.value;
    }
    if (first.kpis[0] && !decodeURIComponent(first.kpis[0].href).includes('/feed/decisions/period=7d')) found['CHECKS opens the decision journal of the period'] = first.kpis[0].href;
    // «Needs you» — заголовок эталона; у каждого пункта ровно одна кнопка; пусто — словами
    if (first.needs.title !== t.needsTitle) found['Needs you: title'] = first.needs.title;
    for (const i of first.needs.items) if (i.buttons !== 1) found[`Needs you: «${i.text}» has ${i.buttons} buttons`] = i.buttons;
    if (first.needs.items.length === 0 && first.needs.empty !== t.needsEmpty) found['Needs you: empty in words'] = first.needs.empty;
    // «What changed and why» — у 7 days график по дням; причины — ссылки в журнал решений той же недели; строка риска
    if (!first.chart) found['7 days: the chart of checks per day'] = false;
    if (first.causes.length === 0) found['the smoke world has decisions this week'] = first.causes;
    for (const c of first.causes) if (!/\/feed\/decisions\/period=7d\/[A-Z_]+$/.test(decodeURIComponent(c.href))) found[`a cause row opens the journal of the week: ${c.href}`] = c.count;
    if (!first.risk.startsWith(t.riskTitle)) found['the risk line'] = first.risk;
    // Раскладка: 1440 — KPI одним рядом, две панели рядом; 375 — одна колонка; обе темы — без бокового прокрута и выступов
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const width of [1440, 375]) {
        await b.setViewport(width, 900);
        await go('overview');
        await waitFor(b, `!!document.querySelector('a.overview-kpi, .overview-card')`, `${scheme} ${width}: overview`);
        const lay = await b.evaluate<{ kpiRows: number; tops: string[]; panelColumns: number; scroll: boolean }>(`(() => ({
          kpiRows: new Set([...document.querySelectorAll('a.overview-kpi')].map((a) => Math.round(a.getBoundingClientRect().top))).size,
          tops: [...document.querySelectorAll('a.overview-kpi')].map((a) => Math.round(a.getBoundingClientRect().top) + '/' + Math.round(a.getBoundingClientRect().left) + '/' + getComputedStyle(a).marginTop),
          panelColumns: new Set([...document.querySelectorAll('.overview-panels > .card')].map((c) => Math.round(c.getBoundingClientRect().left))).size,
          scroll: document.documentElement.scrollWidth > window.innerWidth }))()`);
        if (width === 1440 && (lay.kpiRows !== 1 || lay.panelColumns !== 2)) found[`${scheme} 1440: KPI in one row, two panels`] = lay;
        if (width === 375 && (lay.kpiRows !== 4 || lay.panelColumns !== 1)) found[`${scheme} 375: one column`] = lay;
        if (lay.scroll) found[`${scheme} ${width}: sideways scroll`] = true;
        const out = await b.evaluate<string[]>(OUT_OF_BOX);
        if (out.length) found[`${scheme} ${width}: sticks out`] = out;
        if ((await read()).kpis.some((k) => k.cut)) found[`${scheme} ${width}: a KPI number is cut`] = true;
      }
    }
    await b.setColorScheme('light');
    await b.setViewport(1440, 900);
    // Выбор «24 hours»: окно и ссылки — 24 часа, графика нет; выбор помнит вкладка
    await go('overview');
    await waitFor(b, `!!document.querySelector('a.overview-kpi, .overview-card')`, 'overview');
    if (first.periods.length !== 3) { assert.deepEqual(found, {}, JSON.stringify(found, null, 1)); return; }
    await b.evaluate(`([...document.querySelectorAll('.overview-periods button')].find((x) => x.textContent.trim() === '24 hours').click(), true)`);
    await waitFor(b, `document.querySelector('.overview-window')?.textContent.trim().startsWith('Last 24 hours')`, '24 hours chosen');
    const day = await read();
    if (day.chart) found['24 hours: no chart'] = true;
    if (!day.periods.find((p) => p.text === '24 hours')?.pressed) found['24 hours: pressed'] = day.periods;
    if (day.kpis[0] && !decodeURIComponent(day.kpis[0].href).includes('/feed/decisions/period=24h')) found['24 hours: CHECKS opens the 24-hour journal'] = day.kpis[0].href;
    await go('inventory');
    await go('overview');
    await waitFor(b, `document.querySelector('.overview-window')?.textContent.trim().startsWith('Last 24 hours')`, 'the tab remembers 24 hours');
    // Вторая карточка — журнал цен с той же группой: число выбранной группы в журнале = число карточки
    const second = (await read()).kpis[1];
    if (second) {
      await b.evaluate(`(document.querySelectorAll('a.overview-kpi')[1].click(), true)`);
      await waitFor(b, `location.hash.includes('/feed/') && !!document.querySelector('.feed-counts button.reason-filter.on .count')`, 'the second card opens the price journal with its group');
      const chosen = await b.evaluate<string>(`document.querySelector('.feed-counts button.reason-filter.on .count').textContent.trim()`);
      if (chosen !== second.value) found['the second card = the chosen group of the journal'] = { card: second.value, journal: chosen };
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
    await b.evaluate(`(sessionStorage.clear(), true)`);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R1d (трек R; решения владельца по цветам 2026-12-15): Demo — нейтральная пилюля (не янтарь «нужно действие»: в полосе демо, на карточке
 * пространства); счётчик Offers с нулём — приглушённый, цвет статуса (янтарный «In progress» — решение Мердана #09) — только при значении больше
 * нуля. Распродажа остаётся янтарной — исключение с причиной (шаг 102), его смоук не судит. Обе темы
 */
test('step R1d (track R, colours): Demo is a neutral pill; a status counter at zero is muted — amber «In progress» only above zero', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  worldsPatch = (body) => { body[0]!.demo = true; };
  const found: Record<string, unknown> = {};
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    const probe = `(v) => { const p = document.createElement('span'); p.style.color = 'var(' + v + ')'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; }`;
    const amberOf = `(() => { const probe = ${probe}; return [probe('--warning'), probe('--demo-fg'), probe('--demo-pill-border'), probe('--warning-border'), probe('--warning-soft'), probe('--demo-bg')]; })()`;
    const demoPills = async (where: string) => {
      const r = await b.evaluate<{ pills: number; amber: string[] }>(`(() => { const amber = ${amberOf};
        const pills = [...document.querySelectorAll('.badge')].filter((x) => x.textContent.trim() === ${JSON.stringify(en.ui.app.demoBadge)} && x.getBoundingClientRect().width > 0);
        return { pills: pills.length, amber: pills.filter((x) => { const s = getComputedStyle(x); return [s.color, s.borderTopColor, s.backgroundColor].some((c) => amber.includes(c)); }).map((x) => getComputedStyle(x).color + ' / ' + getComputedStyle(x).borderTopColor) }; })()`);
      if (r.pills === 0) found[`${where}: the Demo pill`] = 'not seen';
      if (r.amber.length) found[`${where}: the Demo pill is amber`] = r.amber;
    };
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      await b.evaluate(`(location.hash = '#/workspaces', true)`);
      await settled(b, `${scheme}: workspaces`);
      await demoPills(`${scheme} All workspaces`);
      const world = await b.evaluate<string>(`document.querySelector('h3 a').getAttribute('href').split('/')[2]`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${scheme}: offers`);
      await waitFor(b, `document.querySelectorAll('.status-counters li').length === 5`, `${scheme}: the counters`);
      await demoPills(`${scheme} demo strip`);
      const counters = await b.evaluate<Array<{ key: string; n: number; bg: string; border: string; dot: string | null }>>(`[...document.querySelectorAll('.status-counters li')].map((li) => ({
        key: li.dataset.count, n: Number(li.querySelector('.counter-value').textContent), bg: getComputedStyle(li).backgroundColor, border: getComputedStyle(li).borderTopColor,
        dot: li.querySelector('.status-dot') && li.querySelector('.status-dot').getBoundingClientRect().width > 0 ? getComputedStyle(li.querySelector('.status-dot')).backgroundColor : null }))`);
      const [surface, border] = await b.evaluate<string[]>(`(() => { const p = document.createElement('span'); document.body.append(p); p.style.color = 'var(--surface)'; const a = getComputedStyle(p).color; p.style.color = 'var(--border)'; const c = getComputedStyle(p).color; p.remove(); return [a, c]; })()`);
      const zeros = counters.filter((c) => c.n === 0);
      if (zeros.length === 0) found[`${scheme}: a counter at zero to judge`] = counters.map((c) => `${c.key} ${c.n}`);
      for (const c of zeros) if (c.bg !== surface || c.border !== border || c.dot !== null) found[`${scheme}: «${c.key}» at 0 is not muted`] = c;
      const coloured = counters.filter((c) => c.n > 0 && c.key !== 'total');
      for (const c of coloured) if (c.bg === surface) found[`${scheme}: «${c.key}» above zero lost its colour`] = c;
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    worldsPatch = null;
    await b.setColorScheme(null);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/*
 * Шаг R3a (трек R, спека «R3 Offers», эталон Offers): над таблицей — заголовок и справа плотность, «Columns ▾», одно меню «Export ▾»;
 * один ряд фильтров — Search, Storefront, Needs attention, «More filters» (остальные поля там, их число — в подписи); строка выбора — только
 * когда что-то выбрано, до того — подсказка и «Select all N» [Р-140], место строки одной высоты — таблица не сдвигается
 */
test('step R3a (track R, Offers header): title row with density, Columns and one Export menu; Search · Storefront · Needs attention · More filters; the selection line only after a tick, the table does not move', async () => {
  const b = browser!;
  const before = b.errors().length;
  const p = en.ui.products;
  const f = p.filters;
  const t = en.ui.selection;
  currentApi = colorsApi;
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(sessionStorage.clear(), localStorage.removeItem('repracer.products.view'), location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await settled(b, 'Offers');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr td.pick input.row-check').length > 1`, 'Offers rows with ticks');
    const head = await b.evaluate<{ title: string; same: boolean; density: boolean; columns: string; exportMenus: number; exports: string[]; exportFields: number }>(`(() => {
      const h2 = document.querySelector('.world-content h2'); const tools = document.querySelector('.offers-tools');
      const a = h2?.getBoundingClientRect(); const c = tools?.getBoundingClientRect();
      return { title: h2?.textContent.trim() ?? '', same: !!a && !!c && Math.abs((a.top + a.bottom) / 2 - (c.top + c.bottom) / 2) < a.height,
        density: !!tools?.querySelector('.density'), columns: tools?.querySelector('details.column-picker:not(.export-menu) > summary')?.textContent.trim() ?? '',
        exportMenus: document.querySelectorAll('.world-content details.export-menu').length,
        exports: [...(tools?.querySelectorAll('details.export-menu [data-export]') ?? [])].map((x) => x.dataset.export),
        exportFields: [...document.querySelectorAll('.world-content .field-label')].filter((l) => l.textContent.trim() === ${JSON.stringify(en.ui.export.competitors)}).length };
    })()`);
    check(head.title === p.title && head.same, `the title and the tools on one row — ${JSON.stringify(head)}`);
    check(head.density && head.columns === p.viewOptions.columns, `density and «Columns» in the title row — ${JSON.stringify(head)}`);
    check(head.exportMenus === 1 && JSON.stringify(head.exports) === JSON.stringify(['offers', 'offer-competitors']) && head.exportFields === 0, `one «Export» menu with both exports — ${JSON.stringify(head)}`);
    const row = await b.evaluate<{ shown: string[]; more: string; inside: string[] }>(`(() => {
      const form = document.querySelector('.world-content form.filters'); const more = form?.querySelector('details.more-filters');
      return { shown: [...(form?.querySelectorAll('.field-label') ?? [])].filter((l) => !more?.contains(l)).map((l) => l.textContent.trim()),
        more: more?.querySelector(':scope > summary')?.textContent.trim() ?? '',
        inside: [...(more?.querySelectorAll('.field-label') ?? [])].map((l) => l.textContent.trim()) };
    })()`);
    check(JSON.stringify(row.shown) === JSON.stringify([f.search, f.storefront, f.attention]), `the filter row: Search, Storefront, Needs attention — ${row.shown.join(' | ')}`);
    check(row.more === p.moreFilters(0) && JSON.stringify(row.inside) === JSON.stringify([f.pricing, f.setup, f.money, f.holder]), `«More filters» holds the rest — ${row.more}: ${row.inside.join(' | ')}`);
    // Заданный в «More filters» фильтр не прячется: подпись называет их число
    if (row.more) {
      await b.evaluate(`(() => { const d = document.querySelector('details.more-filters'); d.open = true; const sel = [...d.querySelectorAll('select')][1];
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, [...sel.options].filter((o) => o.value)[0].value); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await waitFor(b, `document.querySelector('details.more-filters > summary')?.textContent.trim() === ${JSON.stringify(p.moreFilters(1))}`, '«More filters · 1»');
      await b.evaluate(`(() => { const sel = [...document.querySelectorAll('details.more-filters select')][1];
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ''); sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await waitFor(b, `document.querySelector('details.more-filters > summary')?.textContent.trim() === ${JSON.stringify(p.moreFilters(0))}`, 'the filter cleared');
      await waitFor(b, `document.querySelectorAll('table.products tbody tr td.pick input.row-check').length > 1`, 'Offers rows again');
    }
    // Строка выбора — только после галочки; до того — подсказка и «Select all N»; верх таблицы на месте
    const sel = () => b.evaluate<{ count: string | null; hint: string; selectAll: boolean; top: number }>(`(() => {
      // Видимый вид строки выбора (у слота R3a два вида в одной клетке, скрытый — visibility: hidden)
      const box = [...document.querySelectorAll('.offers-selection')].find((x) => x.checkVisibility({ visibilityProperty: true })); const count = box?.querySelector('.selection-count');
      return { count: count ? count.textContent.trim() : null, hint: box?.querySelector('.selection-hint')?.textContent.trim() ?? '',
        selectAll: [...(box?.querySelectorAll('button') ?? [])].some((x) => x.textContent.trim() === ${JSON.stringify(t.selectAll(16))} && !x.disabled),
        top: Math.round(document.querySelector('table.products').getBoundingClientRect().top + scrollY) };
    })()`);
    const idle = await sel();
    check(idle.count === null && idle.hint === t.hint && idle.selectAll, `nothing selected: the hint and «${t.selectAll(16)}», no counter — ${JSON.stringify(idle)}`);
    await b.evaluate(`(document.querySelectorAll('table.products tbody tr td.pick input.row-check')[0].click(), true)`);
    await waitFor(b, `(document.querySelector('.offers-selection .selection-count')?.textContent.trim() ?? '') === ${JSON.stringify(t.counter(1, 0))}`, 'one ticked', 10_000);
    const picked = await sel();
    check(Math.abs(picked.top - idle.top) <= 1, `the table does not move when the selection line appears — ${idle.top} → ${picked.top}`);
    await b.evaluate(`(document.querySelectorAll('table.products tbody tr td.pick input.row-check')[0].click(), true)`);
    await waitFor(b, `!document.querySelectorAll('table.products tbody tr td.pick input.row-check')[0].checked`, 'unticked', 10_000);
    await new Promise((r) => setTimeout(r, 500));
    const back = await sel();
    check(back.count === null && back.hint === t.hint, `untick: the hint is back — ${JSON.stringify(back)}`);
    check(Math.abs(back.top - idle.top) <= 1, `the table does not move when the selection line goes — ${idle.top} → ${back.top}`);
    assert.deepEqual(problems, [], problems.join('\n'));
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/*
 * Шаг R3c (трек R, спека «R3 Offers»): в колонке действий — одно главное действие и «···». Главное — первое подходящее: Resume (блок
 * Automate Pricing), Add cost (нет себестоимости или комиссии), Enable, Why this price; иначе — пилюля «No decisions yet». Вторичные
 * ссылки — в «···». «Turn off» — [Мердан]: в R3c-1 на виду, в «···» — отдельным шагом
 */
test('step R3c (track R, Offers actions): one main action per row besides «Turn off», the rest under «···»; a row with «Missing cost or fees» gets «Add cost» to its floor page', async () => {
  const b = browser!;
  const before = b.errors().length;
  const p = en.ui.products;
  currentApi = colorsApi;
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(sessionStorage.clear(), localStorage.removeItem('repracer.products.view'), location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await settled(b, 'Offers');
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 1`, 'Offers rows');
    const rows = await b.evaluate<Array<{ name: string; health: string; outside: string[]; primary: string | null; primaryHref: string | null; bounds: string | null; more: string[] }>>(`[...document.querySelectorAll('table.products tbody tr')].map((tr) => {
      const act = tr.querySelector('td.actions'); const more = act.querySelector('details.row-more');
      const outside = [...act.querySelectorAll('a, button, .badge')].filter((x) => !more?.contains(x) && !x.classList.contains('turn-off'));
      const primary = act.querySelector('.row-primary');
      return { name: tr.querySelector('td.offer .unit-title')?.textContent.trim() ?? '', health: tr.querySelector('td.health')?.innerText ?? '',
        outside: outside.map((x) => x.textContent.trim()), primary: primary ? primary.textContent.trim() : null, primaryHref: primary?.getAttribute('href') ?? null,
        bounds: more?.querySelector('a[href*="/bounds/"]')?.getAttribute('href') ?? null, more: [...(more?.querySelectorAll('a') ?? [])].map((a) => a.textContent.trim()) };
    })`);
    for (const r of rows) {
      check(r.outside.length === 1 && r.primary !== null && r.outside[0] === r.primary, `${r.name}: one main action besides «Turn off» — ${JSON.stringify(r.outside)}`);
      check([en.ui.app.screens.bounds, en.ui.competition.link, en.ui.unchanged.link].every((x) => r.more.includes(x)), `${r.name}: «···» holds the secondary links — ${JSON.stringify(r.more)}`);
    }
    const noCost = rows.filter((r) => r.health.includes(en.ui.products.filters.attentionValues.NO_UNIT_COST));
    check(noCost.length > 0, 'the world has an offer without a unit cost');
    for (const r of noCost) check(r.primary === p.addCost && !!r.primaryHref && r.primaryHref === r.bounds, `${r.name}: «${p.addCost}» opens its floor page — ${JSON.stringify(r)}`);
    assert.deepEqual(problems, [], problems.join('\n'));
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/*
 * Шаг R3c-2 (трек R, [Мердан]): «Turn off» — первым пунктом «···» (спека R3 меняет DECISIONS #22 — в main только после «да» Мердана);
 * колонка действий — одной линией: главное действие и «···»
 */
test('step R3c-2 (track R, [Merdan]): «Turn off» is the first item under «···»; the actions are one line — the main action and «···»', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Мир смоука первого пространства: предложения с включённой автоценой (в мире цветов включать нечего)
  currentApi = soloApi;
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(sessionStorage.clear(), localStorage.removeItem('repracer.products.view'), location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await settled(b, 'Offers');
    // В мире смоука одно предложение — с включённой автоценой
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 0`, 'Offers rows');
    const rows = await b.evaluate<Array<{ name: string; turnOff: { inMore: boolean; first: boolean } | null; tops: number }>>(`[...document.querySelectorAll('table.products tbody tr')].map((tr) => {
      const act = tr.querySelector('td.actions'); const more = act.querySelector('details.row-more');
      const off = [...act.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.ui.enabled.disable.button)});
      const items = more ? [...more.querySelectorAll('.row-more-links > *')] : [];
      const tops = new Set([...act.children].filter((x) => x.getBoundingClientRect().height > 0).map((x) => Math.round(x.getBoundingClientRect().top / 8))).size;
      return { name: tr.querySelector('td.offer .unit-title')?.textContent.trim() ?? '', turnOff: off ? { inMore: !!more?.contains(off), first: items[0] === off } : null, tops };
    })`);
    const withOff = rows.filter((r) => r.turnOff);
    check(withOff.length > 0, 'the world has offers that can be turned off');
    for (const r of withOff) check(!!r.turnOff && r.turnOff.inMore && r.turnOff.first, `${r.name}: «Turn off» is the first item under «···» — ${JSON.stringify(r.turnOff)}`);
    for (const r of rows) check(r.tops === 1, `${r.name}: the actions are one line — ${r.tops} lines`);
    assert.deepEqual(problems, [], problems.join('\n'));
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R3b (трек R, решение владельца — вариант а): таблица Offers не обязана помещаться в рамку — не поместившееся уходит под закреплённые
 * Health и действия (правило шага 213); деньги — на виду: заголовки цены, пола и маржи целиком в рамке и левее закреплённой группы
 */
/** Шаг R3b: какие из денежных колонок на открытии экрана (рамка не прокручена) лежат не целиком между левым краем рамки и закреплённой группой */
const MONEY_HIDDEN = (cols: readonly string[]) => `(() => { const t = document.querySelector('table.products'); const w = t.closest('.table-wrap') ?? t.parentElement;
  w.scrollLeft = 0; w.dispatchEvent(new Event('scroll')); const f = w.getBoundingClientRect();
  const pin = t.querySelector('thead th.pin-start'); const edge = pin ? Math.min(pin.getBoundingClientRect().left, f.right) : f.right;
  return ${JSON.stringify(cols)}.filter((c) => { const h = t.querySelector('thead th[data-col="' + c + '"]'); if (!h) return true; const r = h.getBoundingClientRect();
    return !(r.left >= f.left - 0.5 && r.right <= edge + 0.5); }); })()`;
const MONEY_IN_VIEW = `(() => { const t = document.querySelector('table.products'); const f = (t.closest('.table-wrap') ?? t.parentElement).getBoundingClientRect();
  const pin = t.querySelector('thead th.pin-start'); const edge = pin ? Math.min(pin.getBoundingClientRect().left, f.right) : f.right;
  const money = [...t.querySelectorAll('thead th')].filter((h) => ['current', 'floor', 'margin'].includes(h.dataset.col));
  return money.length >= 2 && money.every((h) => { const r = h.getBoundingClientRect(); return r.left >= f.left - 0.5 && r.right <= edge + 0.5; }); })()`;

/*
 * Шаг R3b (трек R, спека «R3 Offers»): каждая строка Offers — одна линия; длинное название и держатель Buy Box — «…» и полный текст
 * подсказкой при наведении и фокусе; статус — пилюлей, пояснение — подсказкой; пол — суммой, источник — подсказкой; заголовки — одной
 * строкой; деньги не обрезаются никогда. Колонку действий делает R3c — её здесь не меряем
 */
test('step R3b (track R, Offers rows): every cell one line, headers one line, money never cut; long names end with … and show in full on focus; status and floor explain themselves on focus', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  // Число линий текста в элементе: различные верхние края прямоугольников текста (подсказки и закрытые «Details» не в счёт)
  const LINES = `((el) => { const tops = []; const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) { if (!n.textContent.trim() || n.parentElement.closest('.tip, .visually-hidden, details:not([open]) > :not(summary)')) continue;
      const r = document.createRange(); r.selectNodeContents(n); for (const x of r.getClientRects()) { if (x.width > 0 && !tops.some((t) => Math.abs(t - x.top) < 6)) tops.push(x.top); } }
    return tops.length; })`;
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const density of ['COMPACT', 'STANDARD', 'COMFORTABLE'] as const) {
        await b.evaluate(`(sessionStorage.clear(), localStorage.setItem('repracer.products.view', JSON.stringify({ density: ${JSON.stringify(density)} })), location.hash = '#/workspaces', true)`);
        await settled(b, 'workspaces');
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
        await settled(b, 'Offers');
        await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 1`, 'Offers rows');
        const seen = await b.evaluate<{ cells: string[]; heads: string[]; money: string[] }>(`(() => {
          const lines = ${LINES};
          const heads = [...document.querySelectorAll('table.products thead th')].map((th) => ({ t: th.textContent.trim(), n: lines(th) })).filter((h) => h.t && h.n > 1).map((h) => h.t + ': ' + h.n);
          const cols = [...document.querySelectorAll('table.products thead th')].map((th) => th.textContent.trim());
          const cells = [];
          for (const tr of document.querySelectorAll('table.products tbody tr')) {
            [...tr.cells].forEach((td, i) => { if (td.classList.contains('pick') || td.classList.contains('actions')) return; const n = lines(td); if (n > 1) cells.push((cols[i] || '#' + i) + ' «' + td.innerText.replace(/\\s+/g, ' ').trim().slice(0, 40) + '»: ' + n + ' lines'); });
          }
          const money = [...document.querySelectorAll('table.products tbody td.num')].filter((td) => td.scrollWidth > td.clientWidth + 1 || /…/.test(td.innerText) || getComputedStyle(td).textOverflow === 'ellipsis').map((td) => td.innerText.trim());
          return { cells: [...new Set(cells)].slice(0, 8), heads, money };
        })()`);
        check(seen.cells.length === 0, `${scheme} ${density}: every cell one line — ${seen.cells.join(' | ')}`);
        check(seen.heads.length === 0, `${scheme} ${density}: headers one line — ${seen.heads.join(' | ')}`);
        check(seen.money.length === 0, `${scheme} ${density}: money is never cut — ${seen.money.join(' | ')}`);
      }
    }
    await b.setColorScheme('light');
    await b.emulateFocus(true);
    // Название: «…» стилем, полный текст — подсказкой по фокусу; статус и пол — пояснение подсказкой по фокусу
    const tips = await b.evaluate<{ name: { ellipsis: boolean; tip: string; full: string; shown: boolean } | null; status: { tip: string; shown: boolean } | null; floor: { tip: string; shown: boolean } | null }>(`(() => {
      const row = document.querySelector('table.products tbody tr');
      const shownOf = (host) => { host.focus(); const tip = host.querySelector(':scope > .tip'); const s = tip && getComputedStyle(tip); const ok = !!s && s.opacity === '1' && s.clipPath === 'none'; host.blur(); return ok; };
      const nameHost = row.querySelector('td.offer .tip-host'); const clip = nameHost?.querySelector('.clip');
      const statusHost = row.querySelector('td.status-cell .tip-host'); const floorHost = row.querySelector('td.floor .tip-host');
      return {
        name: nameHost ? { ellipsis: !!clip && getComputedStyle(clip).textOverflow === 'ellipsis' && getComputedStyle(clip).whiteSpace === 'nowrap', tip: nameHost.querySelector('.tip')?.textContent.trim() ?? '', full: row.querySelector('td.offer .unit-title')?.textContent.trim() ?? '', shown: shownOf(nameHost) } : null,
        status: statusHost ? { tip: statusHost.querySelector('.tip')?.textContent.trim() ?? '', shown: shownOf(statusHost) } : null,
        floor: floorHost ? { tip: floorHost.querySelector('.tip')?.textContent.trim() ?? '', shown: shownOf(floorHost) } : null,
      };
    })()`);
    check(!!tips.name && tips.name.ellipsis && tips.name.full.length > 0 && tips.name.tip.includes(tips.name.full) && tips.name.shown, `the offer name ends with … and shows in full on focus — ${JSON.stringify(tips.name)}`);
    check(!!tips.status && tips.status.tip.length > 0 && tips.status.shown, `the status pill explains itself on focus — ${JSON.stringify(tips.status)}`);
    check(!!tips.floor && tips.floor.tip.length > 0 && tips.floor.shown, `the floor amount explains its source on focus — ${JSON.stringify(tips.floor)}`);
    // Наведение — настоящим курсором: подсказка названия видна, пока курсор над ячейкой
    const at = await b.evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('table.products tbody tr td.offer .tip-host').getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; })()`);
    await b.mouseMove(at.x, at.y);
    check(await b.evaluate<boolean>(`getComputedStyle(document.querySelector('table.products tbody tr td.offer .tip-host > .tip')).opacity === '1'`), 'the offer name shows in full on hover');
    await b.mouseMove(1, 1);
    assert.deepEqual(problems, [], problems.join('\n'));
  } finally {
    await b.emulateFocus(false);
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/*
 * Шаг R3d (трек R, хвост R1–R3, решение владельца 2026-12-18): Offers на телефоне. Строка — карточка: галочка и название своей строкой
 * над цифрами (название целиком, без «…»), цена, пол, маржа и статус — целиком и в пределах экрана, без прокрутки вбок; первая галочка
 * таблицу не сдвигает — место под строку выбора зарезервировано заранее (плавное появление — R7). Шаг R5.2 (п. 8): резерва больше нет —
 * панель выбора внизу окна, строка «ничего не выбрано» остаётся на месте; эта проверка — та же, новое место панели держит тест R5.2
 */
test('step R3d (track R, Offers on a phone): each row is a card — the name on its own line above the figures, money and status never cut and on screen; the first tick does not move the table', async () => {
  const b = browser!;
  const before = b.errors().length;
  const t = en.ui.selection;
  currentApi = colorsApi;
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.setViewport(375, 812);
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      for (const density of ['COMPACT', 'STANDARD', 'COMFORTABLE'] as const) {
        await b.evaluate(`(sessionStorage.clear(), localStorage.setItem('repracer.products.view', JSON.stringify({ density: ${JSON.stringify(density)} })), location.hash = '#/workspaces', true)`);
        await settled(b, 'workspaces');
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
        await settled(b, 'Offers');
        await waitFor(b, `document.querySelectorAll('table.products tbody tr td.pick input.row-check').length > 1`, 'Offers rows with ticks');
        const seen = await b.evaluate<{ rows: number; name: string[]; above: string[]; cut: string[]; off: string[] }>(`(() => {
          const vw = document.documentElement.clientWidth; const name = []; const above = []; const cut = []; const off = [];
          const rows = [...document.querySelectorAll('table.products tbody tr')];
          for (const tr of rows) {
            const title = tr.querySelector('td.offer .unit-title'); const label = title?.textContent.trim() ?? '?';
            const host = title?.closest('.clip') ?? title;
            const n = host?.getBoundingClientRect();
            if (!title || !n || host.scrollWidth > host.clientWidth + 1 || getComputedStyle(host).textOverflow === 'ellipsis' && getComputedStyle(host).whiteSpace === 'nowrap' || n.left < -1 || n.right > vw + 1) name.push(label);
            const figures = [...tr.querySelectorAll('td.status-cell, td.num')].filter((td) => td.getClientRects().length > 0);
            for (const td of figures) {
              // Видимое: без свёрнутых подсказок (.tip — 1 px до наведения) и текста только для чтения с экрана
              const copy = td.cloneNode(true); copy.querySelectorAll('.tip, .visually-hidden').forEach((x) => x.remove());
              const text = copy.textContent.replace(/\\s+/g, ' ').trim();
              const r = td.getBoundingClientRect(); const what = label + ' · ' + text.slice(0, 30);
              if (n && r.top < n.bottom - 1) above.push(what);
              if (td.scrollWidth > td.clientWidth + 1 || /…/.test(text) || [...td.querySelectorAll('*')].filter((x) => !x.closest('.tip, .visually-hidden')).some((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflow !== 'visible')) cut.push(what);
              if (r.left < -1 || r.right > vw + 1) off.push(what + ' [' + Math.round(r.left) + '–' + Math.round(r.right) + ']');
            }
          }
          return { rows: rows.length, name: name.slice(0, 6), above: above.slice(0, 6), cut: cut.slice(0, 6), off: off.slice(0, 6) };
        })()`);
        check(seen.rows > 1, `${scheme} ${density}: Offers rows — ${seen.rows}`);
        check(seen.name.length === 0, `${scheme} ${density}: the offer name in full and on screen — cut: ${seen.name.join(' | ')}`);
        check(seen.above.length === 0, `${scheme} ${density}: the name on its own line above the figures — ${seen.above.join(' | ')}`);
        check(seen.cut.length === 0, `${scheme} ${density}: money and status never cut — ${seen.cut.join(' | ')}`);
        check(seen.off.length === 0, `${scheme} ${density}: money and status on screen without sideways scrolling — ${seen.off.join(' | ')}`);
      }
    }
    await b.setColorScheme('light');
    // Первая галочка: верх таблицы на месте, как при 1440 (шаг R3a)
    const top = () => b.evaluate<number>(`Math.round(document.querySelector('table.products').getBoundingClientRect().top + scrollY)`);
    const idle = await top();
    await b.evaluate(`(document.querySelectorAll('table.products tbody tr td.pick input.row-check')[0].click(), true)`);
    await waitFor(b, `(document.querySelector('.offers-selection .selection-count')?.textContent.trim() ?? '') === ${JSON.stringify(t.counter(1, 0))}`, 'one ticked', 10_000);
    const picked = await top();
    check(Math.abs(picked - idle) <= 1, `375: the table does not move when the selection line appears — ${idle} → ${picked}`);
    await b.evaluate(`(document.querySelectorAll('table.products tbody tr td.pick input.row-check')[0].click(), true)`);
    await waitFor(b, `!document.querySelectorAll('table.products tbody tr td.pick input.row-check')[0].checked`, 'unticked', 10_000);
    await new Promise((r) => setTimeout(r, 500));
    const back = await top();
    check(Math.abs(back - idle) <= 1, `375: the table does not move when the selection line goes — ${idle} → ${back}`);
    assert.deepEqual(problems, [], problems.join('\n'));
  } finally {
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Трек R, шаг R5 (спецификация, «R5 Shadow mode и Stop pricing»; хвост R1–R3 — плитки на разной высоте). Shadow mode: сначала карточка
 * аккаунта — чеклист и форма начала отправки, затем числа; «Would change» и «Held back» — одна плитка; период — в шапке чисел, своей
 * карточки нет; число каждой плитки на одной высоте. Stop pricing: сначала блок остановки — состояние, кнопка и строка о безопасности
 * рядом; один аккаунт и одна витрина с тем же покрытием — одна строка «These cover the same N offers», их карточки — свёрнуты
 */
test('step R5 (track R, Shadow mode and Stop pricing): what to do first, then the figures; one held tile; the period in the figures header; figures level; the stop button first with the safety line; one «same cover» line', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const st = en.ui.shadow.stats;
  const found: Record<string, unknown> = {};
  // Аккаунт синтетической тени смоук-мира — теневой с одним пунктом «Stops the switch» (как шаг 170): у карточки есть и чеклист, и форма
  readinessPatch = (body) => {
    Object.assign(body.accounts[0]!, { channelAccountId: 'smoke-account', writeMode: 'SHADOW', canSwitch: false, headline: en.ui.readiness.headline.blocks(1), advice: [],
      blocks: [{ code: 'PROPERTY_UNKNOWN', cls: 'BLOCKS', count: null, text: en.ui.readiness.items.unknownProperty.DAY_BOUNDARY('kaufland.de'), links: [] }] });
  };
  try {
    for (const width of [1440, 1012, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
      await settled(b, `${width}: shadow`);
      await waitFor(b, `!!document.querySelector('.stat .stat-value') && !!document.querySelector('section.account-modes .readiness')`, `${width}: tiles and the checklist`);
      const shadow = await b.evaluate<{ accountFirst: boolean; checklistBeforeForm: boolean | null; labels: string[]; periodInHead: boolean; periodCard: boolean; tops: number[]; rows: number }>(`(() => {
        const acc = document.querySelector('section.account-modes'); const sum = document.querySelector('.shadow-summary');
        const art = acc.querySelector('.account-mode'); const r = art.querySelector('.readiness'); const form = art.querySelector('.live-card');
        const labels = [...document.querySelectorAll('.stats .stat-label')].map((x) => x.textContent.trim());
        const field = document.querySelector('.shadow-summary .date-range-trigger, .shadow-summary .field');
        const head = document.querySelector('.shadow-summary .stats-head');
        const values = [...document.querySelectorAll('.stats .stat-value')];
        const byRow = new Map(); for (const v of values) { const card = v.closest('.stat'); const key = Math.round(card.getBoundingClientRect().top); byRow.set(key, [...(byRow.get(key) ?? []), Math.round(v.getBoundingClientRect().top)]); }
        const spread = [...byRow.values()].map((ts) => Math.max(...ts) - Math.min(...ts));
        return { accountFirst: !!(acc.compareDocumentPosition(sum) & Node.DOCUMENT_POSITION_FOLLOWING),
          checklistBeforeForm: form ? !!(r.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
          labels, periodInHead: !!head && !!field && head.contains(field), periodCard: !!document.querySelector('.shadow-summary .toolbar, .shadow-summary .period-bar'),
          tops: spread, rows: byRow.size }; })()`);
      if (!shadow.accountFirst) found[`${width}: the account card (checklist, start sending) above the figures`] = 'below';
      if (shadow.checklistBeforeForm === false) found[`${width}: «Ready to send prices?» above the start-sending form`] = 'below';
      if (shadow.labels.includes(st.changes) || shadow.labels.filter((x) => x === st.heldOne).length !== 1) found[`${width}: one held tile, no separate «${st.changes}»`] = shadow.labels;
      if (!shadow.periodInHead || shadow.periodCard) found[`${width}: the period in the figures header, not a card of its own`] = { inHead: shadow.periodInHead, card: shadow.periodCard };
      if (shadow.tops.some((d) => d > 1)) found[`${width}: tile figures of a row at one height`] = shadow.tops;
      if (!(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))) found[`${width}: shadow — sideways scroll`] = true;
      const out = await b.evaluate<string[]>(OUT_OF_BOX);
      if (out.length) found[`${width}: shadow — sticks out`] = out;

      // Stop pricing дважды: как есть (у мира смоука витрины покрывают разное — прежние разделы) и с одним аккаунтом и одной витриной того же покрытия
      for (const same of [false, true]) {
        stopPatch = same ? (body) => {
          const v = body as { tenant: { label: string; impact: unknown }; accounts: Array<{ label: string; impact: unknown }>; storefronts: Array<{ label: string; impact: unknown }>; sameCover: string | null };
          v.storefronts = v.storefronts.slice(0, 1);
          for (const c of [...v.accounts, ...v.storefronts]) c.impact = v.tenant.impact;
          // На коде до R5 словаря строки нет — ответ остаётся рабочим, а красным его делают проверки экрана ниже
          const text = (en.ui.stop as { sameCover?: (n: number, labels: string[]) => string }).sameCover;
          v.sameCover = text ? text(12, [v.tenant.label, v.accounts[0]!.label, v.storefronts[0]!.label]) : 'These cover the same 12 offers';
        } : null;
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
        await settled(b, `${width}: back to shadow`);
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/stop`)}, true)`);
        await settled(b, `${width}: stop`);
        await waitFor(b, `!!document.querySelector('.stop-headline')`, `${width}: the stop status line`);
        const stop = await b.evaluate<{ firstButton: string; safeNextToButton: boolean; headlineInBlock: boolean; headline: string; sameCover: string; visibleCards: number; folded: boolean | null }>(`(() => {
          const content = document.querySelector('.world-content section');
          const first = [...content.querySelectorAll('button')].find((x) => x.offsetParent !== null);
          const block = first?.closest('.stop-first');
          // Содержимое закрытого <details> в Chrome держит offsetParent (::details-content): видимость — ещё и «не внутри закрытого раскрытия»
          const visible = [...content.querySelectorAll('.target-card:not(.stop-first)')].filter((c) => c.offsetParent !== null && !c.closest('details:not([open])')).length;
          const narrower = content.querySelector('details.stop-narrower');
          return { firstButton: first?.textContent.trim() ?? '', safeNextToButton: !!block && !!block.querySelector('.pause-safe'), headlineInBlock: !!block && !!block.querySelector('.stop-headline'),
            headline: document.querySelector('.stop-headline').textContent.trim(), sameCover: content.querySelector('.same-cover')?.textContent.trim() ?? '',
            visibleCards: visible, folded: narrower ? !narrower.open : null }; })()`);
        const tag = `${width}${same ? ' (same cover)' : ''}`;
        if (stop.firstButton !== en.ui.stop.stopTenant || !stop.safeNextToButton || !stop.headlineInBlock) found[`${tag}: the first button is «${en.ui.stop.stopTenant}», the status line and «Pause is safe» in its block`] = stop;
        if (same && (stop.sameCover === '' || stop.visibleCards !== 0 || stop.folded !== true)) found[`${tag}: one «same cover» line, the account and storefront cards folded`] = stop;
        if (!same && (stop.sameCover !== '' || stop.folded !== null || stop.visibleCards < 2)) found[`${tag}: different cover — the account and storefront cards on the page`] = stop;
        if (!(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))) found[`${tag}: stop — sideways scroll`] = true;
        const outStop = await b.evaluate<string[]>(OUT_OF_BOX);
        if (outStop.length) found[`${tag}: stop — sticks out`] = outStop;
      }
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    readinessPatch = null;
    stopPatch = null;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R5.1 (трек R, разбор владельца 2026-12-18, пп. 3 и 6). Форма начала отправки на Shadow mode: поле имени аккаунта пустое и без образца
 * (имя набирает человек — подтверждение Р-170), кнопки «Copy» нет — вставка скопированного обходила бы подтверждение; блок «Stops the switch»
 * стоит выше формы, и подсказка под кнопкой отсылает наверх — английскими кавычками “ ”. Аккаунт смоук-мира — теневой с одним пунктом
 * «Stops the switch» (как шаги 170 и R5); на прежнем коде красный: в поле образец имени, кнопка «Copy», подсказка ««Stops the switch» below»
 */
test('step R5.1 (track R, Shadow mode): the account name field is empty, no «Copy» button; «Stops the switch» is above the form and the hint says above', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = euApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await b.waitText(en.ui.app.worlds);
  await b.click(await b.evaluate<string>(`document.querySelector('h3 a').textContent.trim()`));
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const items = en.ui.readiness.items as Record<string, unknown> & { unknownProperty?: { DAY_BOUNDARY: (s: string) => string } };
  readinessPatch = (body) => {
    Object.assign(body.accounts[0]!, { channelAccountId: 'smoke-account', writeMode: 'SHADOW', canSwitch: false, headline: en.ui.readiness.headline.blocks(1), advice: [],
      blocks: [{ code: 'PROPERTY_UNKNOWN', cls: 'BLOCKS', count: null, text: items.unknownProperty?.DAY_BOUNDARY('kaufland.de') ?? 'kaufland.de day boundary', links: [] }] });
  };
  const found: Record<string, unknown> = {};
  try {
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/shadow`)}, true)`);
      await settled(b, `${width}: shadow`);
      await waitFor(b, `!!document.querySelector('.account-mode .live-card input') && !!document.querySelector('.account-mode .readiness')`, `${width}: the form and the checklist`);
      const form = await b.evaluate<{ value: string; placeholder: string; buttons: string[]; hint: string; blocksTop: number; formTop: number; blocksHead: string }>(`(() => {
        const card = document.querySelector('.account-mode .live-card'); const input = card.querySelector('input');
        const head = [...document.querySelectorAll('.account-mode .readiness h4')][0];
        return { value: input.value, placeholder: input.getAttribute('placeholder') ?? '', buttons: [...card.querySelectorAll('button')].map((x) => x.textContent.trim()),
          hint: card.querySelector('.form-hint')?.textContent.trim() ?? '', blocksTop: head ? head.getBoundingClientRect().top + window.scrollY : -1,
          formTop: card.getBoundingClientRect().top + window.scrollY, blocksHead: head?.textContent.trim() ?? '' }; })()`);
      if (form.value !== '' || form.placeholder !== '') found[`${width}: the account name field is empty, no sample name`] = { value: form.value, placeholder: form.placeholder };
      if (form.buttons.some((x) => /^(Copy|Copied)$/.test(x))) found[`${width}: no «Copy» button — pasting a copied name skips the confirmation`] = form.buttons;
      if (form.blocksHead !== en.ui.readiness.blocksTitle || !(form.blocksTop < form.formTop)) found[`${width}: «${en.ui.readiness.blocksTitle}» above the form`] = form;
      if (!/“Stops the switch” above/.test(form.hint) || /[«»]/.test(form.hint)) found[`${width}: the hint points up, in English quotes`] = form.hint;
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    readinessPatch = null;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R5.2 (трек R, разбор владельца 2026-12-18, пп. 7 и 8; решения владельца 2026-12-19, пп. 2 и 3). Offers: пилюли Health не обрезаются
 * ни при 1400, ни при 1440, ни при 1920 (колонка Health — под самую длинную пилюлю, место берётся у предложения); идентификатор в канале
 * от 1400 px — целиком, уже 1400 px в Standard не показывается (он в подсказке строки), в Comfortable — целиком; название — «…» с полным
 * текстом подсказкой. Телефон (375): строка массовых действий — панелью
 * внизу поверх списка (липкой к низу окна), без зарезервированного места и пустых полос: первая галочка таблицу не сдвигает, слот выбора не
 * выше своей строки «Select all»; поля карточки — постоянной сеткой: ряд 1 — Status | Price | Floor, ряд 2 — Margin | Buy Box holder.
 * На прежнем коде красный: идентификатор обрезан «…» (R3b), пилюля Health — «…» (первая редакция R5.2); слот выбора выше строки «Select all» (резерв под панель),
 * панель — в потоке над таблицей; поля карточки — потоком, ряды у карточек разные
 */
test('step R5.2 (track R, Offers): Health pills never cut; Standard (variant 2) — every column from 1366 px, Margin never under the fade, 20 characters of the name, the Buy Box holder by default from 1540 px, the channel id in full or hidden; 1366 with a classic 17 px scrollbar — the table fits; the checkbox and «⋯» by pointer type (touch 44 px, mouse 32 and 24 px); the sort header on the baseline; 375 — the holder in every card, the bulk panel at the bottom with no reserved space, card fields in a fixed grid', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Мир «цвета» — 16 предложений одного пространства (вход — сразу в него): у теста вида Offers — несколько строк
  currentApi = colorsApi;
  await b.setViewport(1440, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
  await settled(b, 'first screen');
  const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
  const found: Record<string, unknown> = {};
  const open = async (width: number) => {
    await b.setViewport(width, 900);
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
    await settled(b, `${width}: offers`);
    await waitFor(b, `document.querySelectorAll('table.products tbody tr').length > 0`, `${width}: offers rows`);
  };
  try {
    // Решения владельца 2026-12-19: пилюли Health не обрезаются никогда; вариант 2 — Standard: отступы ячеек 8 px, название до 10.5rem
    // (не меньше 20 знаков), держатель Buy Box ниже 1540 px по умолчанию скрыт (включается в «Columns», выбор помнится), ASIN — только
    // когда таблица с ним помещается в рамку целиком. От 1366 px — все колонки без прокрутки, маржа не под затуханием; на 1280 — прокрутка
    // допустима, Health и деньги не обрезаны. Строки — худшие из настоящего «QA scenarios»: длинное название с ASIN, «On, but blocked»,
    // «No price yet», «No unit cost», «Below the channel minimum» +1 и «Unavailable for purchase on Amazon», длинный держатель
    productsPatch = (body) => {
      body.rows.forEach((r, i) => {
        r.unit = { ...(r.unit as Record<string, unknown>), channel: 'AMAZON', channelProductRef: `B0DEMOUS${String(i).padStart(2, '0')}`, color: null, condition: null, gtin: null };
        r.margin = { text: '−98.79%', missing: false, bp: -9879 };
        r.buybox = { holder: { kind: 'OTHER', text: 'North Ridge Supply' }, seller: 'North Ridge Supply', sellerUrl: null, currency: 'USD', price: '$18.75', priceMinor: 1875,
          priceLanded: true, priceNote: null, gap: '-$0.25', gapMinor: -25, share: '40%', shareBp: 4000, observedAt: null, title: 'Buy Box snapshot' };
      });
      const [first, second, third] = body.rows;
      if (first) {
        first.unit = { ...(first.unit as Record<string, unknown>), name: 'Stainless steel kitchen scale with timer, small II' };
        Object.assign(first, { currentPrice: en.ui.products.noPriceYet, currentPriceMissing: true, margin: { text: en.ui.products.noUnitCost, missing: true, bp: null },
          health: { tone: 'stop', text: en.ui.channelNotes.notBuyable, more: [] } });
        (first.buybox as Record<string, unknown>).holder = { kind: 'OTHER', text: 'Northern Ridge Supply Company GmbH' };
      }
      if (second) {
        second.enabled = { tone: 'warn', label: en.ui.enabled.inactive('blocked'), detail: en.ui.enabled.inactiveDetail };
        second.health = { tone: 'warn', text: en.ui.products.belowChannelMin, more: [{ tone: 'warn', text: en.ui.products.filters.attentionValues.NO_UNIT_COST }] };
      }
      // Самая широкая ячейка действий настоящего «QA scenarios» — пилюля «No decisions yet» рядом с «⋯» (решений ещё нет, главного действия нет)
      if (third) Object.assign(third, { latestDecisionId: null, canEnable: false, canResume: false, attention: [] });
    };
    /** Всё, что требует вариант 2, одним замером: колонки, маржа, Health, название, ASIN (и что скрытый ASIN правда не поместился бы), деньги */
    const WIDE = `(async () => {
      const t = document.querySelector('table.products'); const wrap = t.closest('.table-wrap'); wrap.scrollLeft = 0; wrap.dispatchEvent(new Event('scroll'));
      await new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)));
      const fr = wrap.getBoundingClientRect(); const rows = [...t.tBodies[0].rows]; const heads = [...t.tHead.rows[0].cells];
      const fade = parseFloat(getComputedStyle(t).getPropertyValue('--pin-fade')) || 0;
      const fits = () => t.getBoundingClientRect().width <= wrap.clientWidth + 0.5;
      const textRect = (td) => { const el = td.querySelector('strong') ?? [...td.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()) ?? td.querySelector('.cell, span');
        if (!el) return null; if (el.nodeType === 3) { const rg = document.createRange(); rg.selectNodeContents(el); return rg.getBoundingClientRect(); } return el.getBoundingClientRect(); };
      const name = (tr) => tr.querySelector('td.offer .unit-name .clip')?.textContent.trim();
      const marginAt = heads.findIndex((h) => h.dataset.col === 'margin');
      const marginHidden = [], moneyCut = [];
      for (const tr of rows) {
        const pin = Math.min((tr.querySelector('td.health') ?? tr.lastElementChild).getBoundingClientRect().left, fr.right); const clean = pin - fade;
        const m = marginAt >= 0 ? textRect(tr.cells[marginAt]) : null;
        if (!m || m.left < fr.left - 0.5 || m.right > clean + 0.5) marginHidden.push(name(tr) + ': ' + (m ? Math.round(m.left) + '–' + Math.round(m.right) : 'none') + ', clean to ' + Math.round(clean));
        for (const c of ['current', 'floor', 'margin', 'bbPrice', 'bbGap']) {
          const i = heads.findIndex((h) => h.dataset.col === c); if (i < 0) continue;
          const r = textRect(tr.cells[i]); if (!r || r.width === 0) continue;
          if (r.left < clean - 0.5 && r.right > clean + 0.5) moneyCut.push(name(tr) + ': ' + c + ' ' + Math.round(r.left) + '–' + Math.round(r.right) + ', clean to ' + Math.round(clean));
        }
      }
      const pills = rows.flatMap((r) => [...r.querySelectorAll('td.health details.health-details > summary .badge')]).filter((x) => { const p = x.getBoundingClientRect(); const c = x.closest('td').getBoundingClientRect();
        return x.scrollWidth > x.clientWidth + 1 || p.right > c.right + 1 || p.left < c.left - 1 || p.right > fr.right + 1 || p.left < fr.left - 1; }).map((x) => x.textContent.trim());
      const ell = (() => { const clip = t.querySelector('td.offer .unit-name .clip'); const cs = getComputedStyle(clip); const s = document.createElement('span'); s.textContent = '…';
        s.style.cssText = 'position:absolute;white-space:pre;font-family:' + cs.fontFamily + ';font-size:' + cs.fontSize + ';font-weight:' + cs.fontWeight; document.body.append(s); const w = s.getBoundingClientRect().width; s.remove(); return w; })();
      const names = [...t.querySelectorAll('tbody td.offer .unit-name .clip')].map((clip) => {
        const box = clip.getBoundingClientRect(); const edge = box.right + 0.5 - (clip.scrollWidth > clip.clientWidth + 0.5 ? ell : 0);
        let seen = 0, len = 0; const rg = document.createRange(); const w = document.createTreeWalker(clip, NodeFilter.SHOW_TEXT); let n;
        while ((n = w.nextNode())) for (let i = 0; i < n.length; i++) { rg.setStart(n, i); rg.setEnd(n, i + 1); len++; if (rg.getBoundingClientRect().right <= edge) seen++; }
        return { text: clip.textContent, len, seen }; });
      const refs = rows.map((r) => r.querySelector('td.offer .offer-line > .product-ref')).filter(Boolean);
      const shown = refs.filter((x) => getComputedStyle(x).display !== 'none');
      const cutRefs = shown.filter((x) => { const p = x.getBoundingClientRect(); return x.scrollWidth > x.clientWidth + 1 || p.right > x.closest('td').getBoundingClientRect().right + 1; }).map((x) => x.textContent.trim());
      const fitsNow = fits();
      // Скрытый ASIN — потому что не поместился бы: показываем на миг (до кадра), замеряем и возвращаем
      let wouldFit = null;
      if (refs.length > 0 && shown.length === 0) { t.classList.remove('ref-hidden'); wouldFit = fits(); t.classList.add('ref-hidden'); }
      const tips = rows.filter((r) => { const tip = r.querySelector('td.offer .tip'); const ref = r.querySelector('td.offer .offer-line > .product-ref');
        return tip && tip.textContent.includes(r.querySelector('td.offer .unit-title').textContent.trim()) && (!ref || tip.textContent.includes(ref.textContent.trim())); }).length;
      const noDecisions = rows.filter((r) => r.querySelector('td.actions .row-primary .badge')).length;
      return { rows: rows.length, noDecisions, fade, frame: Math.round(wrap.clientWidth), table: Math.round(t.getBoundingClientRect().width), fits: fitsNow, holder: heads.some((h) => h.dataset.col === 'bbHolder'),
        marginHidden, moneyCut, pills, shortNames: names.filter((x) => x.seen < Math.min(x.len, 20)).map((x) => x.text + ': ' + x.seen + ' of ' + x.len),
        clippedNames: names.filter((x) => x.seen < x.len).length, refs: refs.length, refsShown: shown.length, cutRefs, wouldFit, tips };
    })()`;
    type Wide = { rows: number; noDecisions: number; fade: number; frame: number; table: number; fits: boolean; holder: boolean; marginHidden: string[]; moneyCut: string[]; pills: string[]; shortNames: string[];
      clippedNames: number; refs: number; refsShown: number; cutRefs: string[]; wouldFit: boolean | null; tips: number };
    // Меню раскрыто, таблица не развёрнута, ширины колонок — по умолчанию: пороги посчитаны для этого вида (прежние тесты могли оставить иное)
    const view = async (width: number, stored: Record<string, unknown> | null) => {
      await b.evaluate(`(Object.keys(localStorage).filter((k) => k === 'repracer.nav' || k.startsWith('repracer.table-max:') || k.startsWith('repracer.table-widths:')).forEach((k) => localStorage.removeItem(k)),
        ${stored ? `localStorage.setItem('repracer.products.view', ${JSON.stringify(JSON.stringify(stored))})` : `localStorage.removeItem('repracer.products.view')`}, location.hash = '#/workspaces', true)`);
      await settled(b, 'workspaces');
      await open(width);
      await new Promise((r) => setTimeout(r, 300));
      return b.evaluate<Wide>(WIDE);
    };
    const holderBox = () => `[...document.querySelectorAll('details.column-picker .menu label')].find((l) => l.textContent.trim() === ${JSON.stringify(en.ui.products.columns.bbHolder)})`;
    // Клик по флажку перерисовывает экран сразу (колонки Buy Box — новый запрос): меню закрывается, только если оно ещё на месте
    const toggleHolder = async () => {
      await waitFor(b, `!!document.querySelector('details.column-picker')`, 'Columns on Offers');
      await b.evaluate(`(document.querySelector('details.column-picker').open = true, ${holderBox()}.click(), document.querySelector('details.column-picker')?.removeAttribute('open'), true)`);
    };
    try {
      for (const width of [1366, 1400, 1440, 1500, 1540, 1920]) {
        const w = await view(width, null);
        if (w.rows < 3 || w.noDecisions === 0 || w.clippedNames === 0 || w.refs === 0) found[`${width}: the patched worst rows are there (a long name, channel ids)`] = w;
        if (!w.fits) found[`${width} Standard: every column in view without sideways scroll`] = { frame: w.frame, table: w.table };
        if (w.marginHidden.length > 0) found[`${width} Standard: Margin is never under the fade or the pinned group`] = w.marginHidden;
        if (w.pills.length > 0) found[`${width}: no Health pill is cut`] = w.pills;
        if (w.shortNames.length > 0) found[`${width} Standard: at least 20 characters of the name in view`] = w.shortNames;
        if (w.cutRefs.length > 0) found[`${width} Standard: the channel id in full or hidden, never cut`] = w.cutRefs;
        if (w.refsShown === 0 && w.wouldFit !== false) found[`${width} Standard: the channel id is hidden only when it would not fit`] = w;
        if (w.tips !== w.rows) found[`${width}: the full name and id in a tooltip on every row`] = w;
        // Держатель Buy Box по умолчанию — только от 1540 px; ASIN без держателя — от ~1460–1480 px (порог обычной строки Amazon, спецификация R5.2)
        if (w.holder !== (width >= 1540)) found[`${width}: the Buy Box holder by default only from 1540 px`] = w.holder;
        if ((w.refsShown > 0) !== (width === 1500)) found[`${width}: the ASIN shown when it fits — at 1500 without the holder, not with it`] = { shown: w.refsShown, of: w.refs };
      }
      // Решение владельца 2026-12-19 (второй разбор, п. 2): классическая полоса прокрутки 17 px (Windows по умолчанию) — при 1366 таблица
      // в рамке целиком, без затухания на краю. Полосу задаёт стиль страницы (у Chrome смоука своя — 15 px), страница прокручивается всегда
      await b.evaluate(`(() => { const s = document.createElement('style'); s.id = 'smoke-classic-scrollbar';
        s.textContent = '::-webkit-scrollbar { width: 17px; height: 17px; } html { overflow-y: scroll; }'; document.head.append(s); return true; })()`);
      try {
        const classic = await view(1366, null);
        const bar = await b.evaluate<number>('window.innerWidth - document.documentElement.clientWidth');
        if (bar !== 17) found['1366, classic scrollbar: the page scrollbar is 17 px (the emulation works)'] = bar;
        if (classic.rows < 3 || classic.noDecisions === 0) found['1366, classic scrollbar: the patched worst rows are there'] = classic;
        if (!classic.fits || classic.fade > 0) found['1366 with a classic 17 px scrollbar: the table fits its frame, no fade at the edge'] = { frame: classic.frame, table: classic.table, fade: classic.fade };
        if (classic.marginHidden.length > 0 || classic.pills.length > 0 || classic.moneyCut.length > 0) found['1366, classic scrollbar: Margin in view, Health and money not cut'] = classic;
        if (classic.shortNames.length > 0 || classic.cutRefs.length > 0) found['1366, classic scrollbar: 20 characters of the name, the channel id in full or hidden'] = classic;
      } finally {
        await b.evaluate(`(document.getElementById('smoke-classic-scrollbar')?.remove(), true)`);
      }
      // Третий разбор владельца 2026-12-19 (п. 2): галочка и «⋯» — по типу указателя, а не по ширине окна. Сенсорный экран при 1366 —
      // касание 44 px (прокрутка вбок допустима, Health и деньги не обрезаны); мышь — 32 и 24 px и на 1366, и на 375 (карточка: галочка —
      // на линии первой строки названия); телефон теста — сенсорный, 44 px
      const SIZES = `(() => { const tr = document.querySelector('table.products tbody tr'); const pick = tr.querySelector('td.pick'); const more = tr.querySelector('td.actions details.row-more > summary');
        const box = pick.getBoundingClientRect(); const cb = pick.querySelector('input').getBoundingClientRect(); const m = more.getBoundingClientRect();
        const clip = tr.querySelector('td.offer .unit-name .clip'); const w = document.createTreeWalker(clip, NodeFilter.SHOW_TEXT); const n = w.nextNode();
        const rg = document.createRange(); rg.setStart(n, 0); rg.setEnd(n, 1); const ch = rg.getBoundingClientRect();
        return { coarse: matchMedia('(pointer: coarse)').matches, pick: Math.round(box.width * 10) / 10, more: [Math.round(m.width * 10) / 10, Math.round(m.height * 10) / 10],
          checkboxOffLine: Math.round(Math.abs((cb.top + cb.bottom) / 2 - (ch.top + ch.bottom) / 2) * 10) / 10 }; })()`;
      type Sizes = { coarse: boolean; pick: number; more: [number, number]; checkboxOffLine: number };
      try {
        await b.setPointer('coarse');
        const touch = await view(1366, null);
        const ts = await b.evaluate<Sizes>(SIZES);
        if (!ts.coarse || ts.pick < 43.5 || ts.more[0] < 43.5 || ts.more[1] < 43.5) found['1366 on a touch screen: the checkbox and «⋯» are 44 px touch targets'] = ts;
        if (touch.pills.length > 0 || touch.moneyCut.length > 0) found['1366 on a touch screen: Health and money not cut (sideways scroll allowed)'] = { pills: touch.pills, money: touch.moneyCut };
        await b.setPointer('fine');
        await view(1366, null);
        const ms = await b.evaluate<Sizes>(SIZES);
        if (ms.coarse || Math.abs(ms.pick - 32) > 0.5 || Math.abs(ms.more[0] - 24) > 0.5 || Math.abs(ms.more[1] - 24) > 0.5) found['1366 with a mouse: the checkbox column 32 px, «⋯» 24 px'] = ms;
        await view(375, null);
        const mp = await b.evaluate<Sizes>(SIZES);
        if (mp.coarse || Math.abs(mp.pick - 32) > 0.5 || Math.abs(mp.more[0] - 24) > 0.5 || mp.checkboxOffLine > 3) found['375 with a mouse: 32 px checkbox and 24 px «⋯» in the card, the checkbox on the first line of the name'] = mp;
        await b.setPointer(null);
        await view(375, null);
        const tp = await b.evaluate<Sizes>(SIZES);
        if (!tp.coarse || tp.pick < 43.5 || tp.more[0] < 43.5 || tp.checkboxOffLine > 3) found['375 (a phone, touch): 44 px checkbox and «⋯», the checkbox on the first line of the name'] = tp;
        // Карточки — только уже 768 px: окно 375 → 768 на открытом экране — таблица, держатель по умолчанию снова скрыт
        await b.setViewport(768, 900);
        const at768 = await waitFor(b, `!!document.querySelector('table.products thead th') && getComputedStyle(document.querySelector('table.products thead')).display !== 'none'
          && !document.querySelector('table.products thead th[data-col=bbHolder]')`, '375 → 768: a table, the holder hidden by default').then(() => true, () => false);
        if (!at768) found['375 → 768 on an open screen: a table again, the Buy Box holder hidden by default'] = await b.evaluate<string[]>(`[...document.querySelectorAll('table.products thead th')].map((h) => h.dataset.col ?? h.className)`);
      } finally {
        await b.setPointer(null);
      }
      // Заголовок колонки Buy Box (кнопка сортировки) — на одной линии с соседними: низ текста на той же высоте от верха ячейки
      const heads = await view(1920, null);
      if (!heads.holder) found['1920: the holder column is there for the header check'] = heads;
      const tops = await b.evaluate<Array<[string, number, number]>>(`[...document.querySelectorAll('table.products thead th')].map((h) => {
        const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.textContent.trim());
        const r = document.createRange(); if (n) r.selectNodeContents(n); const hb = h.getBoundingClientRect();
        return [h.dataset.col ?? h.className, n ? Math.round((r.getBoundingClientRect().bottom - hb.top) * 10) / 10 : -1, Math.round(hb.height)]; })`);
      const plain = tops.find(([c]) => c === 'margin');
      const sorted = tops.find(([c]) => c === 'bbHolder');
      if (!plain || !sorted || Math.abs(plain[1] - sorted[1]) > 0.5) found['1920: «Buy Box holder» on the baseline of the other headers'] = tops;
      // Окно сужается ниже порога на открытом экране: держатель скрывается без перечитывания экрана (данные Buy Box уже есть)
      await view(1920, null);
      const asked = `performance.getEntriesByType('resource').filter((e) => /\\/products\\?/.test(e.name)).length`;
      const before = await b.evaluate<number>(asked);
      await b.setViewport(1366, 900);
      await waitFor(b, `!document.querySelector('table.products thead th[data-col=bbHolder]')`, '1920 → 1366: the holder hides');
      await new Promise((r) => setTimeout(r, 800));
      const after = await b.evaluate<number>(asked);
      if (after !== before || !(await b.evaluate<boolean>(`!!document.querySelector('table.products tbody tr') && !document.querySelector('.skeleton')`))) found['1920 → 1366: the holder hides without reloading the offers'] = { before, after };
      // И обратно: окно шире порога — держатель появляется со своими данными, экран не перечитывается (данные Buy Box запрашиваются по выбору
      // зрителя, а не по ширине окна — иначе экран уходил в загрузку на каждом пересечении порога; найдено CI на шаге 213.2)
      await view(1366, null);
      const before2 = await b.evaluate<number>(asked);
      await b.setViewport(1920, 900);
      await waitFor(b, `!!document.querySelector('table.products thead th[data-col=bbHolder]')`, '1366 → 1920: the holder shows');
      await new Promise((r) => setTimeout(r, 800));
      const after2 = await b.evaluate<number>(asked);
      const holderText = await b.evaluate<string>(`document.querySelector('table.products tbody td.bb-holder')?.textContent.trim() ?? ''`);
      if (after2 !== before2 || holderText === '' || holderText === '–') found['1366 → 1920: the holder shows with its data, without reloading the offers'] = { before: before2, after: after2, holderText };
      // Держатель Buy Box на 1366 — в «Columns» снят; продавец его включает — колонка появляется, выбор помнит браузер; места нет —
      // прокрутка вбок допустима, но Health и деньги не обрезаны
      await view(1366, null);
      if (await b.evaluate<boolean>(`document.getElementById(${holderBox()}.htmlFor).checked`)) found['1366: the Buy Box holder is unticked in Columns'] = true;
      await toggleHolder();
      await waitFor(b, `!!document.querySelector('table.products thead th[data-col=bbHolder]')`, '1366: the holder turned on');
      if (!(await b.evaluate<boolean>(`(JSON.parse(localStorage.getItem('repracer.products.view') ?? '{}').chosen ?? []).includes('bbHolder')`))) found['1366: the browser keeps the holder choice'] = true;
      const again = await view(1366, JSON.parse(await b.evaluate<string>(`localStorage.getItem('repracer.products.view')`)) as Record<string, unknown>);
      if (!again.holder) found['1366: the chosen holder survives leaving the screen and coming back'] = again;
      if (again.pills.length > 0 || again.moneyCut.length > 0) found['1366 with the holder: Health and money not cut'] = { pills: again.pills, money: again.moneyCut };
      if (again.cutRefs.length > 0) found['1366 with the holder: the channel id in full or hidden'] = again.cutRefs;
      // И обратно: снятый на 1920 держатель не возвращается сам
      await open(1920);
      await toggleHolder();
      await waitFor(b, `!document.querySelector('table.products thead th[data-col=bbHolder]')`, '1920: the holder turned off');
      const off = await view(1920, JSON.parse(await b.evaluate<string>(`localStorage.getItem('repracer.products.view')`)) as Record<string, unknown>);
      if (off.holder) found['1920: the holder turned off by the seller stays off'] = true;
      // 1280: прокрутка вбок допустима; Health и деньги не обрезаны — ни частично видимой суммы без затухания
      const narrow = await view(1280, null);
      if (narrow.pills.length > 0 || narrow.moneyCut.length > 0) found['1280: Health and money not cut'] = { pills: narrow.pills, money: narrow.moneyCut };
      if (narrow.cutRefs.length > 0) found['1280: the channel id in full or hidden'] = narrow.cutRefs;
      // Comfortable ниже 1400 — ASIN целиком второй строкой, как было
      for (const width of [1280, 1366]) {
        const comfy = await view(width, { density: 'COMFORTABLE' });
        if (comfy.refsShown !== comfy.refs || comfy.cutRefs.length > 0) found[`${width} Comfortable: the channel id in full`] = comfy;
      }
    } finally {
      productsPatch = null;
      await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    }

    await open(375);
    const idle = await b.evaluate<{ slot: number; idleView: number; gap: number; frameTop: number }>(`(() => {
      const slot = document.querySelector('.selection-slot'); const idle = slot.querySelector('.selection-idle'); const frame = document.querySelector('table.products').closest('.table-frame, .table-wrap');
      return { slot: Math.round(slot.getBoundingClientRect().height), idleView: Math.round(idle.getBoundingClientRect().height),
        gap: Math.round(frame.getBoundingClientRect().top - idle.getBoundingClientRect().bottom), frameTop: Math.round(frame.getBoundingClientRect().top + window.scrollY) }; })()`);
    if (idle.slot > idle.idleView + 1) found['375: no space reserved under «Select all» for the bulk panel'] = idle;
    await b.evaluate(`(document.querySelector('table.products tbody tr td.pick input').click(), true)`);
    await waitFor(b, `!document.querySelector('.selection-slot').classList.contains('is-idle')`, '375: one offer ticked');
    const active = await b.evaluate<{ frameTop: number; position: string; bottom: number; inner: number; visible: boolean }>(`(() => {
      const panel = document.querySelector('.selection-slot .selection-active'); const frame = document.querySelector('table.products').closest('.table-frame, .table-wrap');
      const sticky = panel.closest('.selection-sticky') ?? panel; const r = panel.getBoundingClientRect();
      return { frameTop: Math.round(frame.getBoundingClientRect().top + window.scrollY), position: getComputedStyle(panel).position, bottom: Math.round(r.bottom),
        inner: window.innerHeight, visible: r.height > 0 && getComputedStyle(panel).visibility !== 'hidden' }; })()`);
    if (Math.abs(active.frameTop - idle.frameTop) > 1) found['375: the first tick does not move the list'] = { before: idle.frameTop, after: active.frameTop };
    if (active.position !== 'fixed' || Math.abs(active.bottom - active.inner) > 1 || !active.visible) found['375: the bulk panel sits at the bottom of the window over the list'] = active;
    // Панель не прячет конец списка: под последней карточкой — запас её высоты; сама панель — не выше четверти окна
    const bottom = await b.evaluate<{ panelTop: number; panelH: number; inner: number; lastBottom: number }>(`(async () => {
      window.scrollTo(0, document.documentElement.scrollHeight); await new Promise((r) => setTimeout(r, 300));
      const rows = [...document.querySelectorAll('table.products tbody tr')]; const p = document.querySelector('.selection-slot .selection-active').getBoundingClientRect();
      const out = { panelTop: Math.round(p.top), panelH: Math.round(p.height), inner: window.innerHeight, lastBottom: Math.round(rows[rows.length - 1].getBoundingClientRect().bottom) };
      window.scrollTo(0, 0); return out; })()`);
    if (bottom.lastBottom > bottom.panelTop + 1) found['375: the last card scrolls above the bulk panel'] = bottom;
    if (bottom.panelH > bottom.inner / 4) found['375: the bulk panel is no taller than a quarter of the window'] = bottom;
    await b.evaluate(`(document.querySelector('table.products tbody tr td.pick input').click(), true)`);
    await waitFor(b, `document.querySelector('.selection-slot').classList.contains('is-idle')`, '375: nothing ticked again');
    type At = [number, number];
    const grid = await b.evaluate<Array<{ row: string; status: At; price: At; floor: At; margin: At | null; holder: At | null }>>(`(() => {
      const at = (td) => { if (!td) return null; const r = td.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left)]; };
      return [...document.querySelectorAll('table.products tbody tr')].map((tr) => ({ row: tr.querySelector('td.offer .unit-title')?.textContent.trim() ?? '',
        status: at(tr.querySelector('td.status-cell')), price: at(tr.querySelector('td.money')), floor: at(tr.querySelector('td.floor')),
        margin: at(tr.querySelector('td.margin')), holder: at(tr.querySelector('td.bb-holder')) })); })()`);
    const lefts = new Set<string>();
    for (const g of grid) {
      // Шаг R5.3 (разбор владельца 2026-12-19; изменённое ожидание): Status — своим рядом (пилюля в одну строку), под ним Price | Floor |
      // Margin, ниже — держатель Buy Box; все ряды — от одного левого края
      const row1 = g.status[0] < g.price[0] && Math.abs(g.status[1] - g.price[1]) <= 1;
      const row2 = g.price[0] === g.floor[0] && g.price[1] < g.floor[1] && (!g.margin || (g.margin[0] === g.price[0] && g.margin[1] > g.floor[1]));
      const row3 = !g.holder || (g.holder[0] > g.price[0] && Math.abs(g.holder[1] - g.price[1]) <= 1);
      if (!row1 || !row2 || !row3) found[`375: ${g.row} — Status, then Price | Floor | Margin, then the Buy Box holder`] = g;
      lefts.add([g.status[1], g.price[1], g.floor[1], g.margin?.[1] ?? '', g.holder?.[1] ?? ''].join(','));
    }
    if (lefts.size > 1) found['375: the same grid on every card'] = [...lefts];
    // Решение владельца 2026-12-19 (второй разбор, п. 1): порог 1540 px — только у колонки таблицы; в карточке телефона держатель по умолчанию
    if (grid.some((g) => !g.holder)) found['375: the Buy Box holder in every card by default (1540 px is only for the table column)'] = grid.filter((g) => !g.holder).map((g) => g.row);
    if (!(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))) found['375: sideways scroll'] = true;
    const out = await b.evaluate<string[]>(OUT_OF_BOX);
    if (out.length) found['375: sticks out'] = out;
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Трек R, шаг R5.3 (разбор владельца 2026-12-19 после снимков R1–R5): на телефоне пилюля статуса — всегда одна строка. В сетке карточки
 * R5.2 (три колонки по трети) «On · shadow» и «On, but blocked» ломались внутри пилюли. Status — своим рядом карточки (во всю ширину),
 * цифры — рядом ниже. Пилюли Status и Health — одна строка, не обрезаны, внутри карточки — при 375 и 320, на каждом языке профиля us (EN,
 * ES, FR), в каждой плотности. Самые длинные пилюли подложены словами языка экрана — и тест сверяет, что проверил именно их
 */
test('step R5.3 (track R, Offers on a phone): a status or Health pill is always one line — 375 and 320, English, Spanish and French, every density; Status has its own row of the card', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  let msgs = en;
  productsPatch = (body) => {
    const e = msgs.ui.enabled;
    const [first, second, third] = body.rows;
    // Самые длинные пилюли настоящего «QA scenarios» (у испанского они длиннее всех): тень, «On, but blocked», недоверие каналу
    if (first) Object.assign(first, { enabled: { tone: 'shadow', label: e.onShadow, detail: e.onShadowDetail, short: e.onShadowShort },
      health: { tone: 'stop', text: msgs.ui.channelNotes.notBuyable, more: [] } });
    if (second) Object.assign(second, { enabled: { tone: 'stop', label: e.inactive(msgs.values.BLOCKED), detail: e.inactiveDetail },
      health: { tone: 'warn', text: msgs.ui.products.belowChannelMin, more: [{ tone: 'warn', text: msgs.ui.products.filters.attentionValues.NO_UNIT_COST }] } });
    if (third) Object.assign(third, { enabled: { tone: 'stop', label: e.distrusted, detail: e.distrusted } });
  };
  const PILLS = `(() => {
    const vw = document.documentElement.clientWidth; const bad = []; const seen = [];
    for (const tr of document.querySelectorAll('table.products tbody tr')) {
      const card = tr.getBoundingClientRect();
      for (const x of tr.querySelectorAll('td.status-cell .badge, td.health .badge')) {
        if (!x.getClientRects().length || x.closest('.tip, .visually-hidden')) continue;
        const copy = x.cloneNode(true); copy.querySelectorAll('.tip, .visually-hidden').forEach((y) => y.remove());
        const text = copy.textContent.replace(/\\s+/g, ' ').trim(); seen.push(text);
        const tops = []; const w = document.createTreeWalker(x, NodeFilter.SHOW_TEXT); let n;
        while ((n = w.nextNode())) {
          if (!n.textContent.trim() || n.parentElement.closest('.tip, .visually-hidden')) continue;
          const rg = document.createRange(); rg.selectNodeContents(n); for (const r of rg.getClientRects()) if (r.width > 0) tops.push(r.top);
        }
        const lines = tops.sort((p, q) => p - q).filter((t, i, all) => i === 0 || t - all[i - 1] > 3).length;
        const p = x.getBoundingClientRect(); const cut = x.scrollWidth > x.clientWidth + 1;
        const outside = p.left < card.left - 1 || p.right > card.right + 1 || p.right > vw + 1;
        if (lines !== 1 || cut || outside) bad.push(text + ': ' + [lines !== 1 ? lines + ' lines' : '', cut ? 'cut' : '', outside ? 'outside ' + Math.round(p.left) + '–' + Math.round(p.right) + ' of the card ' + Math.round(card.left) + '–' + Math.round(card.right) : ''].filter(Boolean).join(', '));
      }
    }
    return { bad: [...new Set(bad)], seen: [...new Set(seen)] };
  })()`;
  const found: Record<string, unknown> = {};
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    for (const [lang, m] of [['en', en], ['es', es], ['fr', fr]] as const) {
      msgs = m;
      await b.setViewport(1440, 900);
      if (lang !== 'en') await chooseLanguage(b, en.ui.app.languages[lang]);
      for (const width of [375, 320]) {
        await b.setViewport(width, 812);
        // Телефон: полоса прокрутки накладная — места не занимает
        await b.setScrollbarsHidden(true);
        for (const density of ['COMPACT', 'STANDARD', 'COMFORTABLE'] as const) {
          await b.evaluate(`(sessionStorage.clear(), localStorage.setItem('repracer.products.view', JSON.stringify({ density: ${JSON.stringify(density)} })), location.hash = '#/workspaces', true)`);
          await settled(b, 'workspaces');
          await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
          await settled(b, 'Offers');
          await waitFor(b, `document.querySelectorAll('table.products tbody tr td.status-cell .badge').length > 2`, `${lang} ${width}: Offers cards`);
          const at = `${lang} ${width} ${density}`;
          const r = await b.evaluate<{ bad: string[]; seen: string[] }>(PILLS);
          if (r.bad.length) found[`${at}: a pill wraps, is cut or sticks out`] = r.bad;
          const widest = [m.ui.enabled.onShadow, m.ui.enabled.inactive(m.values.BLOCKED), m.ui.enabled.distrusted, m.ui.channelNotes.notBuyable, m.ui.products.belowChannelMin];
          const missed = widest.map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => !r.seen.includes(x));
          if (missed.length) found[`${at}: the widest pills were checked`] = missed;
          // Status — своим рядом: выше цены, цена, пол и маржа — одним рядом под ним
          const rows = await b.evaluate<string[]>(`[...document.querySelectorAll('table.products tbody tr')].filter((tr) => {
            const top = (s) => tr.querySelector(s)?.getBoundingClientRect().top; const st = top('td.status-cell'), pr = top('td.money'), fl = top('td.floor'), mg = top('td.margin');
            return !(st < pr - 1 && Math.abs(pr - fl) <= 1 && (mg === undefined || Math.abs(pr - mg) <= 1)); }).map((tr) => tr.querySelector('td.offer .unit-title')?.textContent.trim() ?? '?').slice(0, 4)`);
          if (rows.length) found[`${at}: Status on its own row, Price | Floor | Margin below it`] = rows;
          if (!(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))) found[`${at}: sideways scroll`] = true;
        }
      }
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    productsPatch = null;
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    await b.setScrollbarsHidden(false);
    await b.setViewport(1440, 900);
    if (msgs !== en) await chooseLanguage(b, en.ui.app.languages.en).catch(() => undefined);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Трек R, шаг R6g (решение владельца 2026-12-19, список R6): галочки выбора Costs & floors и Strategies → Assign — то же правило, что Offers
 * (R5.2): ширина колонки — по типу указателя, а не по ширине окна. Мышь (`pointer: fine`) — 32 px, касание и неизвестный указатель — 44 px
 */
test('step R6g (track R, Costs & floors and Strategies → Assign): the checkbox column by pointer type — 32 px with a mouse, 44 px by touch; the box centred', async () => {
  const b = browser!;
  const before = b.errors().length;
  currentApi = colorsApi;
  const found: Record<string, unknown> = {};
  try {
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const tables = [{ route: 'costs', table: '.costs table.selectable' }, { route: 'strategies', table: '.pick-card table.strategy-picks' }];
    for (const [pointer, want] of [['fine', 32], ['coarse', 44]] as const) {
      await b.setPointer(pointer);
      for (const { route, table } of tables) {
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
        await settled(b, route);
        await waitFor(b, `document.querySelectorAll(${JSON.stringify(`${table} tbody tr td.pick input`)}).length > 1`, `${route}: rows with ticks`);
        const m = await b.evaluate<{ th: number; tds: number[]; offCentre: number }>(`(() => {
          const t = document.querySelector(${JSON.stringify(table)}); const th = t.querySelector('thead th.pick'); const tds = [...t.querySelectorAll('tbody td.pick')];
          const off = tds.map((td) => { const c = td.getBoundingClientRect(); const i = td.querySelector('input').getBoundingClientRect(); return Math.abs((c.left + c.right) / 2 - (i.left + i.right) / 2); });
          return { th: Math.round(th.getBoundingClientRect().width), tds: [...new Set(tds.map((td) => Math.round(td.getBoundingClientRect().width)))], offCentre: Math.max(...off) };
        })()`);
        if (Math.abs(m.th - want) > 0.5 || m.tds.some((w) => Math.abs(w - want) > 0.5)) found[`${route} with a ${pointer === 'fine' ? 'mouse' : 'touch'} pointer: the checkbox column ${want} px`] = m;
        if (m.offCentre > 1) found[`${route} with a ${pointer === 'fine' ? 'mouse' : 'touch'} pointer: the box centred in its column`] = m;
      }
    }
    assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  } finally {
    await b.setPointer(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R6c (track R, Inventory): no stock source — one plaque, the next-step card, and its action opens the sources section on this page; without a chosen path — the old notice alone', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  const PLAQUES = `(() => {
    const cards = [...document.querySelectorAll('.stock .next-step')];
    const notices = [...document.querySelectorAll('.stock > p.notice')].filter((p) => p.textContent.includes(${JSON.stringify(en.ui.onboarding.empty.stock)}));
    const action = cards[0]?.querySelector('a, button');
    return { cards: cards.length, notices: notices.length, title: cards[0]?.querySelector('.next-step-head')?.textContent.trim() ?? '',
      action: action ? { tag: action.tagName.toLowerCase(), text: action.textContent.trim(), href: action.getAttribute('href') } : null };
  })()`;
  try {
    // Мир с выбранным путём остатков и без источника — как «QA scenarios» на QA-A: шаг пути остатков — «connect a stock source»
    currentApi = inventoryApi;
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const token = await inventoryApi({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
    const chosen = await inventoryApi({ method: 'POST', url: `/api/worlds/${world}/onboarding/path?locale=en`,
      authorization: `Bearer ${(token.body as { accessToken: string }).accessToken}`, body: { path: 'STOCK' } });
    assert.equal(chosen.status, 200, `the stock path is chosen — ${JSON.stringify(chosen.body)}`);
    for (const [width, sourcesClosed] of [[1440, false], [375, true]] as const) {
      await b.setViewport(width, 900);
      // На 375 раздел источников свёрнут рукой раньше — действие карточки обязано его раскрыть
      await b.evaluate(`(localStorage.setItem('repracer.inventory.open', ${JSON.stringify(JSON.stringify(sourcesClosed ? { sources: false } : {}))}), true)`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${width}: offers`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
      await settled(b, `${width}: inventory`);
      await waitFor(b, `!!document.querySelector('.stock .next-step')`, `${width}: the next-step card`);
      const seen = await b.evaluate<{ cards: number; notices: number; title: string; action: { tag: string; text: string; href: string | null } | null }>(PLAQUES);
      const want = { cards: 1, notices: 0, title: `${en.ui.onboarding.next.title}: ${en.ui.onboarding.next.todo.STOCK_SOURCE}`, action: { tag: 'button', text: en.ui.stock.sources.jump, href: null } };
      if (JSON.stringify(seen) !== JSON.stringify(want)) found[`${width}: one plaque — the next-step card with a button to the sources section`] = seen;
      if (seen.action?.tag === 'button') {
        // Окно ниже раздела источников — кнопке есть куда вести; иначе проверка «не под липкой шапкой» пуста
        await b.setViewport(width, 360);
        await b.evaluate('(window.scrollTo(0, 0), true)');
        const below = await b.evaluate<number>(`Math.round(document.querySelector('details.stock-sources').getBoundingClientRect().top - window.innerHeight)`);
        if (below <= 0) found[`${width}: the sources section starts below a 360 px window`] = below;
        await b.evaluate(`(document.querySelector('.stock .next-step button').click(), true)`);
        await waitFor(b, `(() => { const d = document.querySelector('details.stock-sources'); const r = d?.getBoundingClientRect(); return !!d && d.open && r.top >= 0 && r.top + 8 < window.innerHeight && d.contains(document.elementFromPoint(r.left + 8, r.top + 8)); })()`, `${width}: the sources section open and on screen, its top not under the sticky bar`)
          .catch((e: unknown) => { found[`${width}: the button opens and shows the sources section`] = String(e); });
        const hash = await b.evaluate<string>('location.hash');
        if (!hash.endsWith('/inventory')) found[`${width}: the button stays on Inventory`] = hash;        await b.setViewport(width, 900);
      }
      if (!(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))) found[`${width}: sideways scroll`] = true;
    }
    // Контроль: путь не выбран — следующего шага остатков нет, прежняя строка «No stock yet…» со ссылкой на начало пути — одна
    currentApi = colorsApi;
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'colors: straight into the only workspace');
    const colors = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${colors}/inventory`)}, true)`);
    await settled(b, 'colors: inventory');
    await waitFor(b, `!!document.querySelector('.stock > p.notice')`, 'colors: the notice');
    const control = await b.evaluate<{ cards: number; notices: number }>(PLAQUES);
    if (control.cards !== 0 || control.notices !== 1) found['no path chosen: the notice alone'] = control;
  } finally {
    await b.evaluate(`(localStorage.removeItem('repracer.inventory.open'), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, 'Inventory without a stock source shows one plaque');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R6e (track R, Offers — Standard, Compact, Comfortable at 1366, 1440, 1920): the frame never cuts rows and never scrolls by itself; wider than the frame — sideways only; all in view from 1366 (Standard) and 1440 (Compact, Comfortable); the holder by its density threshold; the channel id only when it fits', async () => {
  const b = browser!;
  const before = b.errors().length;
  // Мир «цвета» — 16 предложений: таблица выше окна 900 px, страница листается. Строки — худшие из настоящего «QA scenarios», те же, что у
  // смоука R5.2 (длинное название с ASIN, «On, but blocked», длинный держатель Buy Box): на коротких строках таблица помещалась и до R5.2.
  // Ожидания — из решения владельца 2026-12-20: «всё видно, Margin не под затуханием» — Standard от 1366, Compact и Comfortable от 1440;
  // в любой плотности и ширине рамка не обрезает строки снизу и не листается сама по вертикали, шире рамки — только прокрутка вбок;
  // держатель скрыт ниже порога своей плотности; ASIN — только если помещается, в Comfortable — второй строкой
  const ALL_IN_VIEW_FROM: Record<OffersDensity, number> = { STANDARD: 1366, COMPACT: 1440, COMFORTABLE: 1440 };
  const ALL_COLUMNS = ['number', 'margin', 'ceiling', 'strategy', 'health', 'lastChange', 'nextCheck', 'bbHolder', 'bbPrice', 'bbGap', 'bbShare'];
  currentApi = colorsApi;
  const found: Record<string, unknown> = {};
  const seen: Record<string, unknown> = {};
  try {
    productsPatch = (body) => {
      body.rows.forEach((r, i) => {
        r.unit = { ...(r.unit as Record<string, unknown>), channel: 'AMAZON', channelProductRef: `B0DEMOUS${String(i).padStart(2, '0')}`, color: null, condition: null, gtin: null };
        r.margin = { text: '−98.79%', missing: false, bp: -9879 };
        r.buybox = { holder: { kind: 'OTHER', text: 'North Ridge Supply' }, seller: 'North Ridge Supply', sellerUrl: null, currency: 'USD', price: '$18.75', priceMinor: 1875,
          priceLanded: true, priceNote: null, gap: '-$0.25', gapMinor: -25, share: '40%', shareBp: 4000, observedAt: null, title: 'Buy Box snapshot' };
      });
      const [first, second, third] = body.rows;
      if (first) {
        first.unit = { ...(first.unit as Record<string, unknown>), name: 'Stainless steel kitchen scale with timer, small II' };
        Object.assign(first, { currentPrice: en.ui.products.noPriceYet, currentPriceMissing: true, margin: { text: en.ui.products.noUnitCost, missing: true, bp: null },
          health: { tone: 'stop', text: en.ui.channelNotes.notBuyable, more: [] } });
        (first.buybox as Record<string, unknown>).holder = { kind: 'OTHER', text: 'Northern Ridge Supply Company GmbH' };
      }
      if (second) {
        second.enabled = { tone: 'warn', label: en.ui.enabled.inactive('blocked'), detail: en.ui.enabled.inactiveDetail };
        second.health = { tone: 'warn', text: en.ui.products.belowChannelMin, more: [{ tone: 'warn', text: en.ui.products.filters.attentionValues.NO_UNIT_COST }] };
      }
      // Самая широкая ячейка действий настоящего «QA scenarios» — пилюля «No decisions yet» рядом с «⋯» (решений ещё нет, главного действия нет)
      if (third) Object.assign(third, { latestDecisionId: null, canEnable: false, canResume: false, attention: [] });
    };
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    // Одна ширина и плотность: замер рамки и общие правила; `defaults` — вид по умолчанию (держатель, «всё видно», ASIN), иначе — шире рамки
    const check = async (width: number, density: OffersDensity, view: Record<string, unknown>, tag: string, defaults: boolean) => {
      await b.setViewport(width, 900);
      await b.evaluate(`(localStorage.setItem('repracer.products.view', ${JSON.stringify(JSON.stringify(view))}), true)`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
      await settled(b, `${tag}: costs`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, window.scrollTo(0, 0), true)`);
      await settled(b, `${tag}: offers`);
      await waitFor(b, `document.querySelectorAll('table.products tbody tr').length >= 16 && !!document.querySelector('table.products.density-${density.toLowerCase()}')`, `${tag}: 16 rows`);
      // Замер рамки — после того, как ResizeObserver рамки отработал
      await new Promise((r) => setTimeout(r, 300));
      // Страница — к низу; шапку таблицы шире рамки сдвигает обработчик прокрутки страницы (R6e) — замер в следующем кадре, как его видит человек
      await b.evaluate(`(window.scrollTo(0, document.documentElement.scrollHeight), true)`);
      await new Promise((r) => setTimeout(r, 200));
      const m = await b.evaluate<{ fits: boolean; innerV: number; sideways: boolean; pageTaller: boolean; lastTop: number; lastBottom: number; frameBottom: number; vh: number; under: number;
        tableTop: number; headTop: number; tableW: number; frameW: number; holder: boolean; refs: number; refsShown: number; cutRefs: number; refsBelowName: number; marginRight: number; pinLeft: number }>(`(() => {
        const wrap = document.querySelector('table.products').closest('.table-wrap');
        const table = wrap.querySelector('table.products');
        const innerV = wrap.scrollHeight - wrap.clientHeight;
        const sideways = wrap.scrollWidth > wrap.clientWidth + 1;
        const pageTaller = document.documentElement.scrollHeight > window.innerHeight + 1;
        const refEls = [...table.querySelectorAll('tbody td.offer .offer-line > .product-ref')];
        const shown = refEls.filter((r) => getComputedStyle(r).display !== 'none' && r.getBoundingClientRect().width > 0);
        const cutRefs = shown.filter((r) => r.scrollWidth > r.clientWidth + 1).length;
        const refsBelowName = shown.filter((r) => { const n = r.parentElement.querySelector('.unit-name'); return n && r.getBoundingClientRect().top >= n.getBoundingClientRect().bottom - 1; }).length;
        const mh = table.querySelector('thead th[data-col="margin"]');
        const pin = [...table.querySelectorAll('thead th')].find((h) => { const st = getComputedStyle(h); return st.position === 'sticky' && st.right !== 'auto'; });
        const marginRight = mh ? Math.round(mh.getBoundingClientRect().right) : -1;
        const pinLeft = pin ? Math.round(pin.getBoundingClientRect().left) : 99999;
        const rows = [...table.querySelectorAll('tbody tr')];
        const last = rows[rows.length - 1].getBoundingClientRect();
        const bar = document.querySelector('.topbar').getBoundingClientRect().bottom;
        // Шаг 189: на Offers шапка таблицы держится под липкой строкой выбора, а та — под верхней панелью
        const sticky = wrap.closest('.selection-scope')?.querySelector(':scope > .selection-sticky');
        const under = sticky ? sticky.getBoundingClientRect().bottom : bar;
        return { fits: wrap.classList.contains('fits'), innerV, sideways, pageTaller, lastTop: Math.round(last.top), lastBottom: Math.round(last.bottom),
          frameBottom: Math.round(wrap.getBoundingClientRect().bottom), vh: window.innerHeight,
          tableW: Math.round(table.getBoundingClientRect().width), frameW: wrap.clientWidth, holder: !!table.querySelector('thead th[data-col="bbHolder"]'),
          refs: refEls.length, refsShown: shown.length, cutRefs, refsBelowName, marginRight, pinLeft,
          under: Math.round(under), tableTop: Math.round(table.getBoundingClientRect().top), headTop: Math.round(table.querySelector('thead th').getBoundingClientRect().top) };
      })()`);
      seen[tag] = { fits: m.fits, tableW: m.tableW, frameW: m.frameW, holder: m.holder, refsShown: m.refsShown, innerV: m.innerV };
      if (!m.pageTaller) found[`${tag}: the page is taller than the window (else the check is empty)`] = m;
      // В любой плотности и ширине: рамка не листается сама по вертикали и не обрезает строки снизу
      if (m.innerV > 1) found[`${tag}: no vertical scroll inside the frame`] = m;
      if (m.lastBottom > m.vh || m.lastTop < m.under || m.lastBottom > m.frameBottom) found[`${tag}: the last row whole on screen at the bottom of the page, inside the frame`] = m;
      // Шире рамки — только вбок; уже — вбок нечего
      if (m.fits === m.sideways) found[`${tag}: wider than the frame — sideways scroll, else none`] = m;
      if (m.tableTop < m.under && Math.abs(m.headTop - m.under) > 1) found[`${tag}: the header holds under the top bar and the selection line`] = m;
      if (!defaults && m.fits) found[`${tag}: every column on — the table is wider than the frame (else the check is empty)`] = m;
      if (defaults) {
        // Держатель Buy Box по умолчанию — от порога своей плотности
        if (m.holder !== (width >= HOLDER_FROM_PX[density])) found[`${tag}: the Buy Box holder by default only from ${HOLDER_FROM_PX[density]} px`] = m.holder;
        // Всё видно, Margin не под затуханием закреплённой группы
        if (width >= ALL_IN_VIEW_FROM[density] && (!m.fits || m.tableW > m.frameW + 1 || m.marginRight > m.pinLeft + 1)) found[`${tag}: every column in view, Margin not under the pinned group`] = m;
        // ASIN не обрезается никогда; в Comfortable — всегда, второй строкой, когда в строку не помещается; в Standard и Compact — только когда таблица с ним в рамке
        if (m.cutRefs > 0) found[`${tag}: the channel id is never cut`] = m;
        if (density === 'COMFORTABLE' && m.refsShown !== m.refs) found[`${tag}: Comfortable shows the channel id`] = m;
        if (density === 'COMFORTABLE' && !m.fits && m.refsBelowName !== m.refsShown) found[`${tag}: Comfortable puts the channel id on a second line when the row is too wide`] = m;
        if (density !== 'COMFORTABLE' && m.refsShown > 0 && !m.fits) found[`${tag}: the channel id only when the table fits with it`] = m;
      }
    };
    for (const density of OFFERS_DENSITIES) {
      // Порог держателя своей плотности — тоже ширина проверки: с него держатель на экране, и таблица с ним в рамке целиком
      for (const width of [1366, 1440, 1920, HOLDER_FROM_PX[density]]) await check(width, density, { density }, `${width} ${density.toLowerCase()}`, true);
      // Шире рамки: все колонки включены — в любой плотности строки листает страница, рамка — только вбок, шапка держится
      await check(1280, density, { density, columns: Object.fromEntries(ALL_COLUMNS.map((c) => [c, true])), chosen: ALL_COLUMNS }, `1280 ${density.toLowerCase()} all columns`, false);
    }
  } finally {
    productsPatch = null;
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), window.scrollTo(0, 0), true)`);
    await b.setViewport(1440, 900);
  }
  console.log(`R6e widths: ${JSON.stringify(seen)}`);
  assert.deepEqual(found, {}, 'Offers in every density: no inner vertical scroll, sideways only when wider; all in view from the owner\'s widths');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R6h (трек R, решение владельца 2026-12-20): в одной плотности все строки Offers одной высоты — с кнопкой (Enable, Resume) и со
 * ссылкой, с ASIN и без него, с ценой и без; высота — в ориентире Мердана (DECISIONS #22). Ожидания — из решения владельца и DECISIONS,
 * не из кода. Раскрытые подробности Health — не строка по умолчанию, их здесь нет
 */
test('step R6h (track R, Offers rows): in one density every row has one height — with a button or a link, with or without a channel id or a price; Compact 40–48, Standard 56–64, Comfortable 72–80 px; the row button is Primer small', async () => {
  const b = browser!;
  const before = b.errors().length;
  const GUIDE: Record<OffersDensity, readonly [number, number]> = { COMPACT: [40, 48], STANDARD: [56, 64], COMFORTABLE: [72, 80] };
  const e = en.ui.products;
  currentApi = colorsApi;
  const found: Record<string, unknown> = {};
  const seen: Record<string, unknown> = {};
  try {
    productsPatch = (body) => {
      body.rows.forEach((r, i) => {
        r.unit = { ...(r.unit as Record<string, unknown>), channel: 'AMAZON', channelProductRef: `B0DEMOUS${String(i).padStart(2, '0')}`, color: i % 4 === 1 ? 'green' : null, condition: null, gtin: null };
        r.buybox = { holder: { kind: 'OTHER', text: 'North Ridge Supply' }, seller: 'North Ridge Supply', sellerUrl: null, currency: 'USD', price: '$18.75', priceMinor: 1875,
          priceLanded: true, priceNote: null, gap: '-$0.25', gapMinor: -25, share: '40%', shareBp: 4000, observedAt: null, title: 'Buy Box snapshot' };
        Object.assign(r, { latestDecisionId: r.latestDecisionId ?? '00000000-0000-4000-8000-000000000001', canEnable: false, canResume: false, attention: [] });
      });
      // Каждый вид строки: Resume, Enable, Add cost, «No decisions yet», без идентификатора канала, без цены, с пилюлей состояния товара и цветом;
      // остальные — «Why this price»
      const [resume, enable, cost, none, noRef, noPrice, used] = body.rows;
      if (resume) Object.assign(resume, { canResume: true, enabled: { tone: 'warn', label: en.ui.enabled.inactive('blocked'), detail: en.ui.enabled.inactiveDetail },
        health: { tone: 'warn', text: e.belowChannelMin, more: [{ tone: 'warn', text: e.filters.attentionValues.NO_UNIT_COST }] } });
      if (enable) Object.assign(enable, { canEnable: true, enabled: { tone: 'off', label: en.ui.enabled.off, detail: null } });
      // Длинное слово продавца о цвете: ни второй строки у идентификатора, ни таблицы шире рамки от 1440
      if (cost) Object.assign(cost, { attention: ['NO_UNIT_COST'], margin: { text: e.noUnitCost, missing: true, bp: null },
        unit: { ...(cost.unit as Record<string, unknown>), color: 'midnight blue melange with silver trim' } });
      if (none) Object.assign(none, { latestDecisionId: null });
      if (noRef) noRef.unit = { ...(noRef.unit as Record<string, unknown>), channelProductRef: null, color: null };
      if (used) used.unit = { ...(used.unit as Record<string, unknown>), color: 'green', condition: 'used' };
      if (noPrice) Object.assign(noPrice, { currentPrice: e.noPriceYet, currentPriceMissing: true, margin: { text: '–', missing: true, bp: null } });
    };
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    // Вид по умолчанию на трёх ширинах и 1920 без держателя Buy Box — там ASIN помещается в одну строку с названием и в Comfortable
    const noHolder = { columns: { bbHolder: false }, chosen: ['bbHolder'] };
    for (const density of OFFERS_DENSITIES) {
      for (const [width, extra] of [[1366, {}], [1440, {}], [1920, {}], [1920, noHolder]] as const) {
        const tag = `${width} ${density.toLowerCase()}${extra === noHolder ? ' without the holder' : ''}`;
        await b.setViewport(width, 900);
        await b.evaluate(`(localStorage.setItem('repracer.products.view', ${JSON.stringify(JSON.stringify({ density, ...extra }))}), true)`);
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/costs`)}, true)`);
        await settled(b, `${tag}: costs`);
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, window.scrollTo(0, 0), true)`);
        await settled(b, `${tag}: offers`);
        await waitFor(b, `document.querySelectorAll('table.products tbody tr').length >= 16 && !!document.querySelector('table.products.density-${density.toLowerCase()}')`, `${tag}: 16 rows`);
        await new Promise((r) => setTimeout(r, 300));
        const m = await b.evaluate<{ heights: number[]; actions: Record<string, number>; buttons: number[]; noRef: number; pointer: boolean; refBelow: boolean; fits: boolean }>(`(() => {
          const rows = [...document.querySelectorAll('table.products tbody tr')];
          const actions = {}; const buttons = [];
          for (const r of rows) {
            const a = r.querySelector('td.actions > .row-primary');
            const label = a.textContent.trim(); actions[label] = (actions[label] ?? 0) + 1;
            if (a.tagName === 'BUTTON') buttons.push(Math.round(a.getBoundingClientRect().height * 10) / 10);
          }
          return { heights: rows.map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10), actions, buttons, noRef: rows.filter((r) => !r.querySelector('td.offer .product-ref')).length,
            pointer: matchMedia('(pointer: fine)').matches, fits: document.querySelector('table.products').closest('.table-wrap').classList.contains('fits'),
            refBelow: [...document.querySelectorAll('td.offer .offer-line > .product-ref')].some((r) => r.getClientRects().length > 0 && r.getBoundingClientRect().top >= r.parentElement.querySelector('.unit-name').getBoundingClientRect().bottom - 1) };
        })()`);
        seen[tag] = { heights: [...new Set(m.heights)], fits: m.fits, refBelow: m.refBelow };
        if (density === 'COMFORTABLE' && m.refBelow !== (extra !== noHolder)) found[`${tag}: the channel id on a second line by default, beside the name without the holder (else one of the two views is not checked)`] = m.refBelow;
        // Иначе проверка пуста: каждый вид строки — на экране, указатель — мышь
        if (!m.pointer || m.noRef < 1 || [en.ui.enabled.resume.button, e.enable, e.addCost, e.noDecisions, e.why].some((l) => !m.actions[l])) found[`${tag}: every kind of row is on screen`] = m;
        if (new Set(m.heights).size !== 1) found[`${tag}: every row has one height`] = { heights: m.heights, actions: m.actions };
        if (width >= 1440 && !m.fits) found[`${tag}: from 1440 px every column in view`] = m;
        const [min, max] = GUIDE[density];
        if (m.heights.some((h) => h < min || h > max)) found[`${tag}: the height is in the ${min}–${max} px guide`] = [...new Set(m.heights)];
        // Малый размер кнопки Primer — 28 px (--control-small-size)
        if (m.buttons.some((h) => h !== 28)) found[`${tag}: the row button is Primer small, 28 px`] = m.buttons;
      }
    }
  } finally {
    productsPatch = null;
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), window.scrollTo(0, 0), true)`);
    await b.setViewport(1440, 900);
  }
  console.log(`R6h heights: ${JSON.stringify(seen)}`);
  assert.deepEqual(found, {}, 'Offers: one height for every row of a density, in the guide');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R6f (трек R, спецификация R6): All workspaces — список, строка на пространство: имя, режим цен, остановки, «ждут вас», свежесть
 * данных, роль. Части строки — строка состояния ЭТОГО пространства: тот же текст и та же ссылка, что над его экранами (режим — первым в её
 * сводке, остановки и «ждут вас» — их части), свежесть — та же строка, что карточка аккаунта на Channels, куда ведёт ссылка. Ожидания — из
 * спецификации и строки состояния, не из кода списка
 */
test('step R6f (track R, All workspaces): a row per workspace — prices, stops, offers that need you, competitor data, role — the same words and links as its own status line; cards on a phone', async () => {
  const b = browser!;
  const before = b.errors().length;
  const c = en.ui.app.worldColumns;
  // Свой стенд: смоук-мир (свежие данные конкурентов, «ждут вас»; только чтение) и копия «цветов» в тени с остановкой витрины человеком —
  // остановки, тень, «ждут вас» и данные конкурентов встречаются в списке (иначе проверка частей пуста)
  const found: Record<string, unknown> = {};
  const seen = { stops: 0, attention: 0, data: 0, shadow: 0 };
  currentApi = workspacesApi;
  try {
    const token = await workspacesApi({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } });
    const account = workspacesColors.accounts[0]!;
    const stopped = await workspacesApi({ method: 'POST', url: `/api/worlds/${encodeURIComponent(workspacesColors.id)}/stop?locale=en`,
      authorization: `Bearer ${(token.body as { accessToken: string }).accessToken}`,
      body: { target: { kind: 'STOREFRONT', channelAccountId: account.channelAccountId, marketplace: account.marketplaces[0] }, note: 'Synthetic storefront stop for the list', confirmed: true } });
    assert.equal(stopped.status, 200, `a storefront stop on the copy: ${JSON.stringify(stopped.body)}`);
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await b.waitText(en.ui.app.worlds);
    await waitFor(b, `!!document.querySelector('.worlds-page table.worlds-table') && !document.querySelector('.worlds-page table.worlds-table [aria-busy="true"]')`, 'every workspace row has its status', 30_000);
    const heads = await b.evaluate<string[]>(`[...document.querySelectorAll('.worlds-page table.worlds-table thead th')].map((t) => t.textContent.trim())`);
    // При 1440 список — в рамке целиком: ни одна колонка не уходит под прокрутку вбок
    const fit = await b.evaluate<{ table: number; frame: number }>(`(() => { const w = document.querySelector('.worlds-page table.worlds-table').closest('.table-wrap');
      return { table: Math.round(w.scrollWidth), frame: w.clientWidth }; })()`);
    if (fit.table > fit.frame + 1) found['1440: the list fits its frame — no column under a sideways scroll'] = fit;
    assert.deepEqual(heads, [c.workspace, c.prices, c.stops, c.attention, c.data, c.role, en.ui.app.metrics.offers, en.ui.app.metrics.decisions], 'the columns of the list');
    type Row = { name: string; link: string; mode: string; modeHref: string; stops: string; stopsHref: string; attention: string; attentionHref: string;
      level: string | null; data: string | null; dataHref: string | null; role: string; missing: boolean };
    const rows = await b.evaluate<Row[]>(`[...document.querySelectorAll('.worlds-page table.worlds-table tbody tr')].map((tr) => {
      const a = (cls) => tr.querySelector('td.' + cls + ' a.world-part');
      return { name: tr.querySelector('h3 a').textContent.trim(), link: tr.querySelector('h3 a').getAttribute('href'),
        mode: a('world-mode')?.textContent.trim() ?? '', modeHref: a('world-mode')?.getAttribute('href') ?? '',
        stops: a('world-stops')?.textContent.trim() ?? '', stopsHref: a('world-stops')?.getAttribute('href') ?? '',
        attention: a('world-attention')?.textContent.trim() ?? '', attentionHref: a('world-attention')?.getAttribute('href') ?? '',
        level: a('world-data')?.querySelector('.badge')?.textContent.trim() ?? null, data: a('world-data')?.querySelector('.world-data-text')?.textContent.trim() ?? null,
        dataHref: a('world-data')?.getAttribute('href') ?? null, role: tr.querySelector('td.world-role').textContent.trim(), missing: !!tr.querySelector('.world-status-missing') };
    })`);
    assert.ok(rows.length >= 2, `several workspaces in the list — ${rows.length}`);
    for (const r of rows) {
      if (r.missing) { found[`${r.name}: the status is there`] = r; continue; }
      const world = r.link.split('/')[2]!;
      if (r.stops !== en.ui.statusLine.noStops) seen.stops += 1;
      if (r.attention !== en.ui.statusLine.nothing) seen.attention += 1;
      if (r.data !== null) seen.data += 1;
      if (r.mode === en.ui.statusLine.accountShadow) seen.shadow += 1;
      // Своя строка состояния — на экране пространства
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/stop`)}, true)`);
      await settled(b, `${r.name}: stop pricing`);
      await waitFor(b, `!!document.querySelector('nav.status-line .status-summary-text')`, `${r.name}: its status line`);
      const own = await b.evaluate<{ summary: string; stops: string; stopsHref: string; attention: string; attentionHref: string | null }>(`(() => {
        const nav = document.querySelector('nav.status-line');
        const st = nav.querySelector('[data-part=stops]'); const at = nav.querySelector('[data-part=attention]');
        return { summary: nav.querySelector('.status-summary-text').textContent.trim(), stops: st.textContent.trim(), stopsHref: st.getAttribute('href'),
          attention: at.textContent.replace(/→\\s*$/, '').trim(), attentionHref: at.getAttribute('href') };
      })()`);
      // Режим — первым в сводке строки состояния (тень — словами записи аккаунта, как у сводки)
      if (!own.summary.startsWith(r.mode)) found[`${r.name}: prices read as its status line`] = { row: r.mode, own: own.summary };
      if (r.stops !== own.stops || r.stopsHref !== own.stopsHref) found[`${r.name}: stops — the same words and link`] = { row: [r.stops, r.stopsHref], own: [own.stops, own.stopsHref] };
      if (r.attention !== own.attention || (own.attentionHref !== null && r.attentionHref !== own.attentionHref)) found[`${r.name}: offers that need you — the same words and link`] = { row: [r.attention, r.attentionHref], own: [own.attention, own.attentionHref] };
      if (!r.modeHref.startsWith(`#/w/${world}/`)) found[`${r.name}: prices link into the workspace`] = r.modeHref;
      // Свежесть — та же строка, что карточка аккаунта на Channels (туда ведёт ссылка)
      if (r.data !== null) {
        if (r.dataHref !== `#/w/${world}/channels`) found[`${r.name}: competitor data links to Channels`] = r.dataHref;
        await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/channels`)}, true)`);
        await settled(b, `${r.name}: channels`);
        const line = en.ui.statusLine.channelsLine(r.data, r.level ?? '');
        // Строка свежести карточки аккаунта — и в свёрнутой строке аккаунта (шаг 156): текст элемента, а не видимый текст страницы
        await waitFor(b, `document.querySelectorAll('.account-freshness').length > 0`, `${r.name}: the account freshness on Channels`);
        const lines = await b.evaluate<string[]>(`[...document.querySelectorAll('.account-freshness')].map((x) => x.textContent.trim())`);
        if (!lines.includes(line)) found[`${r.name}: Channels says the same — «${line}»`] = lines;
      }
    }
    // Части встретили данные — иначе проверка пуста
    if (seen.stops === 0 || seen.attention === 0 || seen.data === 0 || seen.shadow === 0) found['every part met data (stops, offers that need you, competitor data, shadow)'] = seen;
    // Телефон: строки — карточками, подписи колонок — у значений, страница вбок не листается
    await b.setViewport(375, 800);
    await b.evaluate(`(location.hash = '#/workspaces', true)`);
    await waitFor(b, `!!document.querySelector('.worlds-page table.worlds-table') && !document.querySelector('.worlds-page table.worlds-table [aria-busy="true"]')`, '375: the list', 30_000);
    const phone = await b.evaluate<{ head: boolean; wide: boolean; labels: number; cells: number }>(`(() => {
      const t = document.querySelector('.worlds-page table.worlds-table');
      const cells = [...t.querySelectorAll('tbody td:not(.world-name-cell)')];
      return { head: getComputedStyle(t.querySelector('thead')).display !== 'none', wide: document.documentElement.scrollWidth > window.innerWidth,
        labels: cells.filter((x) => (x.getAttribute('data-label') ?? '') !== '' || x.colSpan > 1).length, cells: cells.length };
    })()`);
    if (phone.head || phone.wide || phone.labels !== phone.cells) found['375: rows as cards, every value with its column name, no sideways page'] = phone;
    console.log(`R6f rows: ${rows.length}, met: ${JSON.stringify(seen)}, modes: ${JSON.stringify(rows.map((r) => r.mode))}`);
  } finally {
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, 'All workspaces: each row is its own status line');
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/** Шаг R7: вход в мир текущего стенда на ширине окна; у стенда одно пространство — сразу в него, иначе — первое из списка */
async function enterWorkspace(b: Browser, width: number): Promise<string> {
  await b.setViewport(width, 900);
  await b.open(pageUrl);
  await b.waitText(en.ui.app.login.roleCan.OWNER);
  await b.click(en.ui.app.login.asAccount(en.values.OWNER));
  await waitFor(b, `location.hash.startsWith('#/w/') || document.querySelector('h3 a') !== null`, 'the workspace or the list of workspaces');
  const hash = await b.evaluate<string>(`location.hash.startsWith('#/w/') ? location.hash : document.querySelector('h3 a').getAttribute('href')`);
  return hash.split('/')[2]!;
}
async function goTo(b: Browser, world: string, route: string, what = route): Promise<void> {
  await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/${route}`)}, true)`);
  await settled(b, what);
}

test('step R7 (track R, Inventory): every account has its own card — a different title and its own confirmation; without a stock source — «No stock data yet», no «0 available» and no «agree»; with a source — the figures and the comparison', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = twoAccountsApi;
  type Seen = { cards: Array<{ title: string; checked: boolean | null; enabled: boolean }>; preview: string; divergences: string; rows: number };
  const SEE = `(() => ({
    cards: [...document.querySelectorAll('.stock-sync .banner')].map((c) => ({ title: c.querySelector('.banner-title').textContent.trim(),
      checked: c.querySelector('input[type=checkbox]')?.checked ?? null, enabled: !c.querySelector('.form-actions button').disabled })),
    preview: document.querySelector('.sync-preview')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
    divergences: document.querySelector('.stock-divergences')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
    rows: document.querySelectorAll('table.stock-table tbody tr').length }))()`;
  try {
    const world = await enterWorkspace(b, 1440);
    await goTo(b, world, 'inventory');
    await waitFor(b, `document.querySelectorAll('.stock-sync .banner').length >= 4 && !!document.querySelector('.stock-divergences')`, 'the account cards and the divergences card');
    const without = await b.evaluate<Seen>(SEE);
    assert.ok(without.rows >= 16, `the table has products — ${without.rows}`);
    const amazon = without.cards.filter((c) => c.title.startsWith(en.values.AMAZON));
    if (amazon.length !== 2 || amazon[0]!.title === amazon[1]!.title) found['two Amazon accounts — two different titles'] = without.cards.map((c) => c.title);
    for (const name of Object.values(TWO_AMAZON_NAMES)) if (!amazon.some((c) => c.title.includes(name))) found[`a card names ${name}`] = without.cards.map((c) => c.title);
    if (new Set(without.cards.map((c) => c.title)).size !== without.cards.length) found['every card has its own title'] = without.cards.map((c) => c.title);
    // Без источника: ни чисел, ни сравнения — одна честная строка в обоих местах
    const t = en.ui.stock;
    for (const [where, text] of [['the preview', without.preview], ['the divergences card', without.divergences]] as const) {
      if (!text.includes('No stock data yet')) found[`no source: ${where} says «No stock data yet»`] = text;
      if (/\d/.test(text.replace('Divergences: ours vs channel', ''))) found[`no source: ${where} shows no figures`] = text;
      if (text.includes(t.divergences.agree) || /available/.test(text)) found[`no source: ${where} compares nothing`] = text;
    }
    // Шаг 223: без источника отправлять нечего — кнопки включения неактивны у всех карточек
    if (without.cards.some((c) => c.enabled)) found['no source: nothing can be switched on'] = without.cards;
    // Контроль: источник есть — превью с числами и сравнение с каналом на месте
    await nameFigure(twoAccountsApi, twoAccounts, 59);
    await goTo(b, world, 'products');
    await goTo(b, world, 'inventory', 'inventory with a source');
    await waitFor(b, `!!document.querySelector('.stock-divergences')`, 'the divergences card with a source');
    const withSource = await b.evaluate<Seen>(SEE);
    if (!/59 available/.test(withSource.preview) || withSource.preview.includes('No stock data yet')) found['with a source: the preview counts'] = withSource.preview;
    // Решение владельца 2026-12-20: у источника видно, когда он назвал число в последний раз
    const sources = await b.evaluate<string[]>(`[...document.querySelectorAll('.stock-summary ul li')].map((li) => li.textContent.trim())`);
    if (sources.length !== 1 || !/Last stock figure: (just now|\d+ (min|h|days) ago)/.test(sources[0]!)) found['with a source: when it last named a figure'] = sources;
    if (!withSource.divergences.includes(t.divergences.agree) || withSource.divergences.includes('No stock data yet')) found['with a source: the comparison is back'] = withSource.divergences;
    // Подтверждение — у каждого аккаунта своё: галочка первой карточки не подтверждает вторую
    await b.evaluate(`([...document.querySelectorAll('.stock-sync .banner input[type=checkbox]')][0].click(), true)`);
    await waitFor(b, `[...document.querySelectorAll('.stock-sync .banner input[type=checkbox]')][0].checked`, 'the first account is confirmed');
    const ticked = (await b.evaluate<Seen>(SEE)).cards.filter((c) => c.checked !== null);
    if (JSON.stringify(ticked.map((c) => [c.checked, c.enabled])) !== JSON.stringify([[true, true], [false, false]])) found['confirming one account confirms only it'] = ticked;
  } finally {
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R7 (спека 1.2: янтарный — «нужно твоё действие») [Р-146]: янтарная подложка БЛОКА (не пилюли) — только там, где в блоке есть действие: галочка,
 * кнопка или ссылка («Learn more» действием не считается). Справочный блок — нейтральный. Блоки с действием словами — поимённо
 */
const AMBER_WITHOUT_ACTION = `(() => {
  const probe = document.createElement('div'); probe.style.background = 'var(--warning-soft)'; document.body.append(probe);
  const amber = getComputedStyle(probe).backgroundColor; probe.remove();
  return [...document.querySelectorAll('.world-content *')].filter((el) => el.checkVisibility() && getComputedStyle(el).backgroundColor === amber
    && !getComputedStyle(el).display.startsWith('inline') && !el.closest('.badge, .status-counters')
    && !el.querySelector('input, select, a[href], button:not([aria-expanded])'))
    .map((el) => el.tagName.toLowerCase() + '.' + String(el.className).replace(/ /g, '.') + ' «' + el.textContent.trim().slice(0, 60) + '»');
})()`;

test('step R7 (track R): reference blocks are neutral on every screen — «Good to know about this screen», channel notes that ask for nothing; amber only where the block asks you to act', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  const good: string[] = [];
  try {
    // У мира двух аккаунтов нет синтетической тени — его Shadow mode в памяти не отвечает; остальные экраны — все
    for (const [name, api, screens] of [['eu', () => euApi, SCREENS], ['two accounts', () => twoAccountsApi, SCREENS.filter((x) => x !== 'shadow')]] as const) {
      currentApi = api();
      const world = await enterWorkspace(b, 1440);
      for (const scheme of ['light', 'dark'] as const) {
        await b.setColorScheme(scheme);
        for (const screen of screens) {
          await goTo(b, world, screen, `${name} ${scheme} ${screen}`);
          const amber = await b.evaluate<string[]>(AMBER_WITHOUT_ACTION);
          if (amber.length) found[`${name} ${scheme} ${screen}: an amber block asks for nothing`] = amber;
          const gaps = await b.evaluate<string[]>(`(() => { const probe = document.createElement('div'); probe.style.cssText = 'background: var(--surface-muted); border: 1px solid var(--border)'; document.body.append(probe);
            const want = getComputedStyle(probe); const bg = want.backgroundColor, line = want.borderTopColor;
            const out = [...document.querySelectorAll('.gaps')].map((g) => { const s = getComputedStyle(g); return s.backgroundColor === bg && s.borderTopColor === line ? 'neutral' : s.backgroundColor + ' / ' + s.borderTopColor; });
            probe.remove(); return out; })()`);
          good.push(...gaps);
          if (gaps.some((g) => g !== 'neutral')) found[`${name} ${scheme} ${screen}: «${en.ui.app.gapsTitle}» is neutral`] = gaps;
          // Плашка канала на Inventory: янтарная — ровно та, что ждёт подтверждения (галочка), иначе это справка
          if (name === 'two accounts' && screen === 'inventory') {
            const cards = await b.evaluate<Array<{ title: string; asks: boolean; amber: boolean }>>(`(() => { const probe = document.createElement('div'); probe.style.background = 'var(--warning-soft)'; document.body.append(probe);
              const amber = getComputedStyle(probe).backgroundColor; probe.remove();
              return [...document.querySelectorAll('.stock-sync .banner')].map((c) => ({ title: c.querySelector('.banner-title').textContent.trim(), asks: !!c.querySelector('input[type=checkbox]'), amber: getComputedStyle(c).backgroundColor === amber })); })()`);
            if (cards.filter((c) => c.asks).length !== 2 || cards.filter((c) => !c.asks).length !== 2) found[`${scheme}: cards that ask for a confirmation and cards that do not`] = cards;
            if (cards.some((c) => c.asks !== c.amber)) found[`${scheme} inventory: an account card is amber only when it waits for a confirmation`] = cards.filter((c) => c.asks !== c.amber);
          }
        }
      }
    }
    if (good.length < 8) found['«Good to know…» met on several screens (else the check is empty)'] = good.length;
    // Контроль: правило видит справочный янтарный блок
    await b.evaluate(`(document.querySelector('.world-content').insertAdjacentHTML('beforeend', '<div id="amber-control" style="background: var(--warning-soft)">Only a note</div>'), true)`);
    const control = await b.evaluate<string[]>(AMBER_WITHOUT_ACTION);
    assert.ok(control.some((x) => x.includes('Only a note')), `control: an amber note without an action is caught — ${JSON.stringify(control)}`);
  } finally {
    await b.setColorScheme(null);
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, Protections): category counters are neutral — a number above zero in the text colour, a zero dimmed, never green; the row says what happened to the price and links the unit cost', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = euApi;
  const LATE = 'Older competitor data skipped';
  const UNCHECKED = 'Competitor data could not be checked';
  const rejected = (world: string, uniform: boolean) => {
    const base = demoLikeRejected(world);
    const input = (i: number, code: string, title: string, effect: { text: string; action: 'COST' | null }) => ({ ...base.items[i]!, kind: 'INPUT', tone: 'stop', status: 'BLOCKED', proposed: null, current: null, change: null, limit: null, set: null,
      reason: { code, title, text: title, problems: [], limit: null, withheld: [] }, effect });
    const cost = { text: 'Price unchanged — add the unit cost', action: 'COST' as const };
    const items = uniform ? [0, 1, 2].map((i) => input(i, 'NO_PLAUSIBILITY_ANCHOR', UNCHECKED, cost))
      : [input(0, 'NO_PLAUSIBILITY_ANCHOR', UNCHECKED, cost), input(1, 'OUT_OF_ORDER', LATE, { text: 'Price not affected — nothing to do', action: null }), ...base.items.slice(2, 20)];
    return { ...base, items, summary: { ...base.summary, inputRejects: 253 }, groups: [{ code: 'NO_PLAUSIBILITY_ANCHOR', title: UNCHECKED, count: 168 }, { code: 'OUT_OF_ORDER', title: LATE, count: 85 }] };
  };
  try {
    const world = await enterWorkspace(b, 1440);
    // Мир в ответе — как отдаёт сервер, а в адресе страницы он закодирован
    const worldId = decodeURIComponent(world);
    syntheticRejected = rejected(worldId, false);
    for (const scheme of ['light', 'dark'] as const) {
      await b.setColorScheme(scheme);
      await goTo(b, world, 'shadow', `${scheme} shadow`);
      await goTo(b, world, 'protections', `${scheme} protections`);
      await waitFor(b, `document.querySelectorAll('.protections .stat-chip').length >= 9`, `${scheme}: the counters`);
      const chips = await b.evaluate<Array<{ text: string; value: number; color: string; bg: string }>>(`[...document.querySelectorAll('.protections .stat-chip')].map((c) => ({ text: c.innerText.replace(/\\s+/g, ' ').trim(),
        value: Number(c.querySelector('strong').textContent), color: getComputedStyle(c).color, bg: getComputedStyle(c).backgroundColor }))`);
      const token = (name: string, prop: string) => b.evaluate<string>(`(() => { const p = document.createElement('div'); p.style.cssText = ${JSON.stringify(`${prop}: var(${name})`)}; document.body.append(p);
        const v = getComputedStyle(p)[${JSON.stringify(prop === 'background' ? 'backgroundColor' : 'color')}]; p.remove(); return v; })()`);
      const [text, weak, neutral] = [await token('--text', 'color'), await token('--text-3', 'color'), await token('--neutral-soft', 'background')];
      const above = chips.filter((c) => c.value > 0);
      const zero = chips.filter((c) => c.value === 0);
      assert.ok(above.length >= 2 && zero.length >= 5, `counters above zero and zeros — ${JSON.stringify(chips.map((c) => c.text))}`);
      if (above.some((c) => c.color !== text || c.bg !== neutral)) found[`${scheme}: above zero — the text colour on neutral`] = { want: [text, neutral], got: above };
      if (zero.some((c) => c.color !== weak)) found[`${scheme}: zeros dimmed`] = { want: weak, got: zero };
    }
    await b.setColorScheme(null);
    // Строка: причина, под ней — что с ценой; «добавьте себестоимость» — ссылка на страницу предложения
    const rows = await b.evaluate<Array<{ reason: string; effect: string; href: string | null; below: boolean }>>(`[...document.querySelectorAll('table.also-stopped tbody tr')].map((tr) => {
      const cell = tr.querySelector('td.reason-cell'); const cat = cell?.querySelector('.reason-category'); const eff = cell?.querySelector('.reason-effect');
      return { reason: cat?.textContent.trim() ?? '', effect: eff?.textContent.trim() ?? '', href: eff?.querySelector('a')?.getAttribute('href') ?? eff?.getAttribute('href') ?? null,
        below: !!eff && !!cat && eff.getBoundingClientRect().top >= cat.getBoundingClientRect().bottom - 1 }; })`);
    const row = (reason: string) => rows.find((r) => r.reason === reason);
    if (JSON.stringify(row(UNCHECKED)) !== JSON.stringify({ reason: UNCHECKED, effect: 'Price unchanged — add the unit cost', href: `#/w/${world}/bounds/smoke-like-0`, below: true })) found['not checked: the price and the link to add the cost'] = row(UNCHECKED) ?? rows.slice(0, 3);
    if (JSON.stringify(row(LATE)) !== JSON.stringify({ reason: LATE, effect: 'Price not affected — nothing to do', href: null, below: true })) found['late data: the price is not affected, nothing to do'] = row(LATE) ?? rows.slice(0, 3);
    if (rows.some((r) => r.reason.startsWith('Target capped') && r.effect !== '')) found['a reason without an effect has no line'] = rows.filter((r) => r.effect !== '');
    // Одна причина у всей страницы — она в подписи таблицы, и что с ценой — там же, один раз
    syntheticRejected = rejected(worldId, true);
    await goTo(b, world, 'shadow', 'shadow again');
    await goTo(b, world, 'protections', 'protections, one reason');
    await waitFor(b, `document.querySelectorAll('table.also-stopped tbody tr').length === 3`, 'three rows of one reason');
    const caption = await b.evaluate<string>(`document.querySelector('.also-caption')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
    if (!caption.includes(UNCHECKED) || !caption.includes('Price unchanged — add the unit cost')) found['one reason for the page: the caption says the price and the action'] = caption;
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      if (!(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))) found[`${width}: sideways scroll`] = true;
    }
  } finally {
    syntheticRejected = null;
    await b.setColorScheme(null);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, All workspaces): a description takes two lines at most, ends with «…» and is whole in the tooltip; the list uses the width of the workspace screens; on a phone the text is whole', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = workspacesApi;
  const LONG = 'Synthetic American seller on the channel simulator: offers on amazon.com, ebay.com and walmart.com, a warehouse in Newark, Delaware, one week of shadow mode and a second account that a person stopped by hand.';
  const SHORT = 'Synthetic seller';
  worldsPatch = (list) => { list.forEach((w, i) => { w.description = i === 0 ? LONG : SHORT; }); };
  try {
    for (const width of [1440, 1920, 375]) {
      await b.setViewport(width, 900);
      await b.open(pageUrl);
      await b.waitText(en.ui.app.login.roleCan.OWNER);
      await b.click(en.ui.app.login.asAccount(en.values.OWNER));
      await waitFor(b, `!!document.querySelector('.worlds-page table.worlds-table') && !document.querySelector('.worlds-page table.worlds-table [aria-busy="true"]')`, `${width}: the list`, 30_000);
      const m = await b.evaluate<{ rows: Array<{ lines: number; cut: boolean; title: string | null; text: string; ellipsis: string }>; frame: number; table: number; wide: boolean }>(`(() => {
        const w = document.querySelector('.worlds-page table.worlds-table').closest('.table-wrap');
        const rows = [...document.querySelectorAll('.worlds-table .world-name-cell p')].map((p) => { const s = getComputedStyle(p);
          return { lines: Math.round(p.getBoundingClientRect().height / parseFloat(s.lineHeight)), cut: p.scrollHeight > p.clientHeight + 1, title: p.getAttribute('title'), text: p.textContent, ellipsis: s.webkitLineClamp }; });
        return { rows, frame: Math.round(w.getBoundingClientRect().width), table: w.scrollWidth, wide: document.documentElement.scrollWidth > window.innerWidth }; })()`);
      const long = m.rows.find((r) => r.text === LONG);
      const short = m.rows.find((r) => r.text === SHORT);
      if (!long || !short) { found[`${width}: the descriptions`] = m.rows; continue; }
      if (width === 375) {
        if (long.cut) found['375: the whole text — there are no tooltips by touch'] = long;
      } else {
        if (long.lines > 2 || !long.cut || long.ellipsis !== '2') found[`${width}: two lines at most, «…» at the end`] = long;
        if (long.title !== LONG) found[`${width}: the whole text in the tooltip`] = long.title;
        if (short.cut || short.lines !== 1) found[`${width}: a short description is not cut`] = short;
        if (m.frame < 1280) found[`${width}: the list is as wide as the workspace screens (1344 px less the page margins)`] = m.frame;
      }
      if (m.table > m.frame + 1 && width !== 375) found[`${width}: the list fits its frame`] = m;
      if (m.wide) found[`${width}: sideways scroll`] = true;
    }
  } finally {
    worldsPatch = null;
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, Costs & floors): no «Bounds» heading that repeats the page subtitle; the explanation of the floor is one line while the table has room', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = colorsApi;
  // Пояснения настоящего «QA scenarios»; самое длинное («себестоимость есть, оценки комиссии нет») — не больше двух строк
  const PARTS = ['from your minimum price', 'from the clearance floor — below break-even on purpose', 'from minimum margin 12% (your minimum price $14.00)'];
  const LONGEST = 'Your minimum price $14.00; minimum-margin floor unavailable: the channel fee estimate is missing';
  // Найдено снимком: вся свободная ширина ушла полу, и короткое имя переносилось при пустоте посреди строки
  const NAME = 'Laptop sleeve, small II';
  boundsPatch = (body) => { body.items.forEach((r, i) => { r.floor = { amount: '$14.00', parts: i === 0 ? LONGEST : PARTS[i % PARTS.length], missing: false }; Object.assign(r, { name: i === 1 ? NAME : 'Desk lamp, small II', color: null, swatch: null, channelProductRef: 'B0DEMOUS08', channel: 'AMAZON' }); }); };
  try {
    const world = await enterWorkspace(b, 1440);
    for (const width of [1440, 1920, 1280, 375]) {
      await b.setViewport(width, 900);
      await goTo(b, world, 'products', `${width} offers`);
      await goTo(b, world, 'costs', `${width} costs`);
      await waitFor(b, `document.querySelectorAll('table.bounds-index tbody tr').length >= 16`, `${width}: the rows`);
      const m = await b.evaluate<{ heads: string[]; repeats: string[]; names: Array<{ text: string; lines: number }>; parts: Array<{ text: string; lines: number }>; fits: boolean; wide: boolean }>(`(() => {
        const sub = document.querySelector('.costs > p.subtitle').textContent.trim();
        const tail = sub.split(';').at(-1).trim();
        const parts = [...document.querySelectorAll('table.bounds-index .floor-parts')].map((p) => ({ text: p.textContent.trim(), lines: Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)) }));
        const wrap = document.querySelector('table.bounds-index').closest('.table-wrap');
        return { heads: [...document.querySelectorAll('.costs h3')].map((h) => h.textContent.trim()), repeats: [...document.querySelectorAll('.costs p')].filter((p) => p.checkVisibility() && !p.classList.contains('subtitle') && p.textContent.includes(tail)).map((p) => p.textContent.trim()),
          names: [...document.querySelectorAll('table.bounds-index .unit-title')].filter((t) => t.textContent.trim() === ${JSON.stringify(NAME)}).map((t) => ({ text: t.textContent.trim(), lines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)) })),
          parts, fits: wrap.scrollWidth <= wrap.clientWidth + 1, wide: document.documentElement.scrollWidth > window.innerWidth }; })()`);
      if (m.heads.includes('Bounds')) found[`${width}: no «Bounds» heading under the page title`] = m.heads;
      if (m.repeats.length) found[`${width}: the page subtitle is said once`] = m.repeats;
      if (width >= 1440) {
        const wrapped = m.parts.filter((p) => p.lines > (p.text === LONGEST ? 2 : 1));
        if (wrapped.length) found[`${width}: the explanation of the floor on one line (the longest — two)`] = wrapped.slice(0, 4);
      }
      if (width >= 1280 && (m.names.length !== 1 || m.names[0]!.lines !== 1)) found[`${width}: a short offer name stays on one line`] = m.names;
      if (width >= 1280 && !m.fits) found[`${width}: the table fits its frame`] = m.fits;
      if (m.wide) found[`${width}: sideways scroll`] = true;
    }
  } finally {
    boundsPatch = null;
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/**
 * Шаг R7 [Р-146]: в одном ряду панели фильтров подписи полей — на одной линии, контролы и кнопки — тоже; пояснение под одним полем не поднимает
 * его подпись над соседними. Ряд — поля, перекрывающиеся по вертикали больше чем на 8 px
 */
const FILTER_ROWS = `(() => {
  const vis = (el) => el && el.checkVisibility() && el.getBoundingClientRect().width > 0;
  const bad = [];
  for (const bar of document.querySelectorAll('.field-toolbar')) {
    if (!vis(bar)) continue;
    const fields = [...bar.querySelectorAll('.field')].filter((f) => vis(f) && f.parentElement.closest('.field') === null).map((f) => { const label = f.querySelector(':scope > .field-label'); return { name: label?.textContent.trim() ?? '?', box: f.getBoundingClientRect(),
      label: label?.getBoundingClientRect(), control: label?.nextElementSibling?.getBoundingClientRect() }; }).filter((f) => f.label && f.control);
    const sameRow = (a, c) => Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 8 && (a.right <= c.left + 1 || c.right <= a.left + 1);
    for (let i = 0; i < fields.length; i += 1) for (let k = i + 1; k < fields.length; k += 1) {
      const a = fields[i], c = fields[k];
      if (sameRow(a.box, c.box) && Math.abs(a.label.top - c.label.top) > 1) bad.push('«' + a.name + '» / «' + c.name + '»: labels ' + Math.round(c.label.top - a.label.top) + 'px apart');
    }
    for (const button of bar.querySelectorAll(':scope button')) {
      if (!vis(button) || button.closest('.field, .export-progress, .check-field, .field-caption, .menu') || button.matches('.link')) continue;
      const r = button.getBoundingClientRect();
      for (const f of fields) if (sameRow(f.box, r) && Math.abs((f.control.top + Math.min(f.control.bottom, f.control.top + 32)) / 2 - (r.top + r.bottom) / 2) > 2) { bad.push('button «' + button.textContent.trim() + '» is off the line of «' + f.name + '» by ' + Math.round((r.top + r.bottom) / 2 - f.control.top - 16) + 'px'); break; }
    }
  }
  return bad;
})()`;

/**
 * Шаг R7 (найдено снимком): текст кнопки периода — одной строкой при любых датах (проверка ставит самый широкий диапазон: «Dec 13 – Dec 20» не
 * помещалось, «Dec 12 – Dec 19» помещалось — скрытый вход «дата»); между панелью и тем, что под ней, — зазор
 */
const PANEL_FIT = `(() => {
  const vis = (el) => el && el.checkVisibility() && el.getBoundingClientRect().width > 0;
  const bad = [];
  for (const bar of document.querySelectorAll('.field-toolbar')) {
    if (!vis(bar)) continue;
    const trigger = bar.querySelector('.drp-trigger');
    if (trigger) {
      const dates = trigger.lastElementChild, was = dates.textContent; dates.textContent = 'Nov 28 – Dec 28, 2026';
      const h = trigger.getBoundingClientRect().height; dates.textContent = was;
      if (h > 40) bad.push('the period button takes ' + Math.round(h) + 'px');
    }
    const r = bar.getBoundingClientRect();
    const below = [...document.querySelectorAll('.world-content :is(.table-wrap, .card, .notice, .empty)')].filter((x) => vis(x) && !bar.contains(x) && !x.contains(bar) && x.getBoundingClientRect().top >= r.bottom - 2).map((x) => x.getBoundingClientRect().top - r.bottom);
    if (below.length && Math.min(...below) < 8) bad.push('the next block is ' + Math.round(Math.min(...below)) + 'px under the filters');
  }
  return bad;
})()`;

test('step R7 (track R): filter panels — labels of one row on one line on every screen, buttons on the line of the fields; Inventory — search, channel, order and Export in one row, the checkboxes below', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  let panels = 0;
  try {
    for (const [name, api, screens] of [['eu', () => euApi, [...SCREENS, 'competition']], ['two accounts', () => twoAccountsApi, ['inventory']]] as const) {
      currentApi = api();
      const world = await enterWorkspace(b, 1440);
      for (const width of [1440, 1920, 1280]) {
        await b.setViewport(width, 900);
        for (const screen of screens) {
          if (screen === 'competition') {
            await goTo(b, world, 'products', `${name} ${width} products`);
            const href = await b.evaluate<string>(`document.querySelector('.world-content a[href*="/competition/"]').getAttribute('href')`);
            await b.evaluate(`(location.hash = ${JSON.stringify(href)}, true)`);
            await settled(b, `${name} ${width} competition`);
          } else await goTo(b, world, screen, `${name} ${width} ${screen}`);
          panels += await b.evaluate<number>(`document.querySelectorAll('.field-toolbar').length`);
          const bad = [...await b.evaluate<string[]>(FILTER_ROWS), ...await b.evaluate<string[]>(PANEL_FIT)];
          if (bad.length) found[`${name} ${width} ${screen}`] = bad.slice(0, 4);
        }
        if (name === 'two accounts') {
          const t = en.ui.stock.filter;
          const row = await b.evaluate<Record<string, { top: number; left: number } | null>>(`(() => {
            const bar = document.querySelector('.stock .field-toolbar'); const at = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round((r.top + r.bottom) / 2), left: Math.round(r.left) }; };
            const field = (label) => [...bar.querySelectorAll('.field')].find((f) => f.querySelector('.field-label').textContent.trim() === label)?.querySelector('.field-label').nextElementSibling;
            return { find: at(field(${JSON.stringify(t.searchLabel)})), search: at([...bar.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(t.apply)})),
              channel: at(field(${JSON.stringify(t.channelLabel)})), sort: at(field(${JSON.stringify(t.sortLabel)})), exporting: at(field(${JSON.stringify(en.ui.export.button)})), check: at(bar.querySelector('.check-field')) }; })()`);
          const tops = [row.find, row.search, row.channel, row.sort, row.exporting].map((x) => x?.top ?? null);
          if (tops.some((x) => x === null || Math.abs(x - tops[0]!) > 2)) found[`two accounts ${width}: search, its button, channel, order and Export in one row`] = row;
          if (!row.check || row.check.top <= tops[0]! + 16) found[`two accounts ${width}: the checkboxes on their own row below`] = row;
        }
      }
    }
    if (panels < 12) found['filter panels met on several screens (else the check is empty)'] = panels;
    // Контроль: прежнее выравнивание ряда по низу — правило краснеет на Inventory (подпись под «Sort by» поднимала его)
    await b.evaluate(`(document.head.insertAdjacentHTML('beforeend', '<style id="row-control">.toolbar.field-toolbar, .toolbar.field-toolbar .filter-fields { align-items: flex-end !important; }</style>'), true)`);
    const control = await b.evaluate<string[]>(FILTER_ROWS);
    await b.evaluate(`(document.getElementById('row-control').remove(), true)`);
    assert.ok(control.length > 0, 'control: a row aligned by the bottom is caught');
  } finally {
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/* ---------- Шаг R7 (трек R): движение ---------- */

/** Элементы (и их слои), у которых есть переход или анимация; `only` — селектор проверяемых */
const MOVING = (only = '*') => `(() => {
  const out = new Set();
  for (const el of document.querySelectorAll(${JSON.stringify(only)})) for (const layer of [null, '::before', '::after', '::details-content']) {
    const c = getComputedStyle(el, layer);
    if ((layer === '::before' || layer === '::after') && (c.content === 'none' || c.content === 'normal')) continue;
    if (layer === '::details-content' && el.tagName !== 'DETAILS') continue;
    if (c.animationName !== 'none' || c.transitionDuration.split(',').some((d) => parseFloat(d) > 0)) out.add(el.tagName.toLowerCase() + '.' + String(el.getAttribute('class') ?? '').split(' ').join('.') + (layer ?? ''));
  }
  return [...out].slice(0, 8);
})()`;
/** Деньги, статусы, счётчики и строки — стоят при любом предпочтении (утверждённая спека) */
const STILL = '.money, .cur, .badge, .stat-chip, .count, .status-line *, .status-counters *, tr, td, th, .headline, .decided-block, .overview-kpis *';

test('step R7 (track R, motion): under reduced motion nothing moves on any screen — not even the skeleton and the spinner; with motion allowed money, statuses and rows still stand', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = euApi;
  try {
    const world = await enterWorkspace(b, 1440);
    for (const screen of SCREENS) {
      await b.setReducedMotion(true);
      await goTo(b, world, screen, `reduce ${screen}`);
      const moving = await b.evaluate<string[]>(MOVING());
      if (moving.length) found[`reduce ${screen}`] = moving;
      await b.setReducedMotion(false);
      const still = await b.evaluate<string[]>(MOVING(STILL));
      if (still.length) found[`motion ${screen}: money, statuses and rows stand still`] = still;
    }
    // Скелет и спиннер: ответ задержан — при reduce стоят, с движением — пульс и оборот (контроль: проверка видит движение)
    slow = { match: /\/rejected\?/, ms: 1_200 };
    for (const reduce of [true, false]) {
      await b.setReducedMotion(reduce);
      await goTo(b, world, 'products', 'leave');
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/protections/people`)}, true)`);
      await waitFor(b, `!!document.querySelector('.skeleton') && !!document.querySelector('.loading')`, 'the skeleton of the first load');
      const loading = await b.evaluate<{ bar: string; spinner: string }>(`({ bar: getComputedStyle(document.querySelector('.skeleton')).animationName, spinner: getComputedStyle(document.querySelector('.loading'), '::before').animationName })`);
      const want = reduce ? loading.bar === 'none' && loading.spinner === 'none' : loading.bar !== 'none' && loading.spinner !== 'none';
      if (!want) found[`${reduce ? 'reduce' : 'motion'}: the skeleton and the spinner`] = loading;
      await settled(b, 'protections');
    }
    // Наведение и фокус — 100 мс у кнопки, ссылки меню и поля
    await goTo(b, world, 'products', 'products');
    const hover = await b.evaluate<Record<string, string>>(`Object.fromEntries([['button', '.world-content button:not(:disabled, .status-line *, .status-counters *)'], ['menu link', '.nav-group a'], ['field', '.world-content select']].map(([k, q]) => [k, getComputedStyle(document.querySelector(q)).transitionDuration.split(',')[0].trim()]))`);
    for (const [k, v] of Object.entries(hover)) if (v !== '0.1s') found[`motion: ${k} answers hover in 100 ms`] = v;
  } finally {
    slow = null;
    await b.setReducedMotion(true);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, motion): a section opens by its height in 200 ms while its title stays in place; under reduced motion it is open at once', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = euApi;
  // Высоты раздела и место его заголовка по кадрам, пока он раскрывается
  const OPEN = (q: string) => `(async () => {
    const d = document.querySelector(${JSON.stringify(q)}); if (d.open) { d.open = false; await new Promise((r) => setTimeout(r, 400)); }
    d.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 100));
    const sum = d.querySelector(':scope > summary'); const from = d.getBoundingClientRect().height; const top = sum.getBoundingClientRect().top; const frames = [], tops = [];
    sum.click(); const t0 = performance.now();
    while (performance.now() - t0 < 600) { await new Promise((r) => requestAnimationFrame(r)); frames.push(d.getBoundingClientRect().height); tops.push(sum.getBoundingClientRect().top); }
    const to = frames.at(-1); return { from: Math.round(from), to: Math.round(to), between: frames.filter((h) => h > from + 2 && h < to - 2).length, shift: Math.round(Math.max(...tops.map((x) => Math.abs(x - top)))) }; })()`;
  // Станции смоук-мира с содержимым раскрыты сразу — квитанция отдаётся свёрнутой, раскрывает их человек
  receiptPatch = (body) => { for (const step of (body as unknown as { steps: Array<{ open: boolean }> }).steps) step.open = false; };
  try {
    const world = await enterWorkspace(b, 1440);
    for (const [screen, q] of [['stop', 'details.stop-kinds'], ['receipt', 'details.step-block:not([open]):has(> summary + *)']] as const) {
      for (const reduce of [false, true]) {
        await b.setReducedMotion(reduce);
        if (screen === 'receipt') {
          await goTo(b, world, 'feed/decisions', 'decisions');
          const link = await b.evaluate<string>(`document.querySelector('.world-content a[href*="/decisions/"]').getAttribute('href')`);
          await b.evaluate(`(location.hash = ${JSON.stringify(link)}, true)`);
          await settled(b, 'receipt');
          await waitFor(b, `!!document.querySelector(${JSON.stringify(q)})`, 'a folded station');
        } else await goTo(b, world, screen, screen);
        const seen = await b.evaluate<{ from: number; to: number; between: number; shift: number }>(OPEN(q));
        const at = `${reduce ? 'reduce' : 'motion'} ${screen}`;
        if (seen.to <= seen.from + 10) found[`${at}: the section opened`] = seen;
        if (reduce ? seen.between > 0 : seen.between < 3) found[`${at}: ${reduce ? 'open at once' : 'opens through heights in between'}`] = seen;
        if (seen.shift > 1) found[`${at}: the title stays in place`] = seen;
      }
    }
  } finally {
    receiptPatch = null;
    await b.setReducedMotion(true);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, motion): back from a receipt — the same place of the page and of the table frame, the row it was opened from lights up for about a second and does not move', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = euApi;
  const LINKS = `[...document.querySelectorAll('.world-content tbody a[href*="/decisions/"]')].filter((a) => a.checkVisibility())`;
  const place = () => b.evaluate<{ y: number; frame: number }>(`({ y: Math.round(scrollY), frame: Math.round(window.__r7row?.closest('.table-wrap')?.scrollTop ?? 0) })`);
  try {
    const world = await enterWorkspace(b, 1440);
    await goTo(b, world, 'feed/decisions', 'decisions');
    const real = await b.evaluate<string>(`decodeURIComponent(document.querySelector('.world-content a[href*="/decisions/"]').getAttribute('href').split('/').at(-1))`);
    for (const [screen, width, height] of [['feed', 1440, 420], ['feed/decisions', 1440, 420], ['products', 1440, 420], ['products', 1280, 420], ['shadow', 1440, 500], ['feed', 800, 600], ['feed', 375, 700]] as const) {
      manyReceipts = { decisionId: real, rows: 24, wide: width === 800 };
      for (const way of ['link', 'browser'] as const) {
        for (const reduce of [false, true]) {
          const at = `${screen} ${width} by ${way === 'link' ? 'the back link' : 'the browser Back'}${reduce ? ', reduce' : ''}`;
          await b.setReducedMotion(reduce);
          await b.setViewport(width, height);
          await goTo(b, world, screen === 'shadow' ? 'overview' : 'shadow', 'leave');
          await goTo(b, world, screen, at);
          // Тень: удержанное — свёрнутым разделом, человек его раскрыл
          if (screen === 'shadow') await b.evaluate(`(() => { const d = document.querySelector('details.held-block'); if (!d.open) d.querySelector('summary').click(); return true; })()`).then(() => new Promise((x) => setTimeout(x, 400)));
          if (!await b.evaluate<boolean>(`${LINKS}.length > 14`)) { found[`${at}: the world has receipts to open`] = false; continue; }
          // Последняя строка со ссылкой — посередине окна; ряд запоминается по ссылке и номеру среди одинаковых
          const opened = await b.evaluate<{ href: string; nth: number; top: number }>(`(() => { const a = ${LINKS}[14]; a.closest('tr').scrollIntoView({ block: 'center' }); window.__r7row = a.closest('tr');
            const same = [...document.querySelectorAll('a[href="' + a.getAttribute('href') + '"]')]; return { href: a.getAttribute('href'), nth: same.indexOf(a), top: 0 }; })()`);
          await new Promise((x) => setTimeout(x, 150));
          const was = { ...await place(), top: await b.evaluate<number>(`Math.round(window.__r7row.getBoundingClientRect().top)`) };
          await b.evaluate(`(document.querySelectorAll('a[href="${opened.href}"]')[${opened.nth}].click(), true)`);
          await waitFor(b, `location.hash === ${JSON.stringify(opened.href)} && !!document.querySelector('.verdict, .trace-card')`, `${at}: the receipt`);
          if (await b.evaluate<number>('Math.round(scrollY)') > 1) found[`${at}: the receipt opens at its top`] = await b.evaluate<number>('Math.round(scrollY)');
          await b.evaluate(way === 'link' ? `(document.querySelector('.world-content p.back a, .world-content .back a').click(), true)` : `(history.back(), true)`);
          await waitFor(b, `location.hash !== ${JSON.stringify(opened.href)}`, `${at}: back`);
          await settled(b, at);
          const lit = await waitFor(b, `!!document.querySelector('[data-returned]')`, `${at}: the row lights up`, 3_000).then(() => true, () => false);
          if (!lit) { found[`${at}: the row it was opened from lights up`] = false; }
          const now = await b.evaluate<{ y: number; frame: number; top: number; same: boolean; layer: number }>(`(() => { const a = document.querySelectorAll('a[href="${opened.href}"]')[${opened.nth}]; const tr = a?.closest('tr'); window.__r7row = tr;
            return { y: Math.round(scrollY), frame: Math.round(tr?.closest('.table-wrap')?.scrollTop ?? 0), top: Math.round(tr?.getBoundingClientRect().top ?? -1), same: !!tr?.hasAttribute('data-returned') && document.querySelectorAll('[data-returned]').length === 1,
              layer: tr ? parseFloat(getComputedStyle(tr, '::after').opacity) : 0 }; })()`);
          // 800 px: таблица шире рамки и листается в ней — место рамки возвращается тоже (иначе проверка рамки пуста)
          if (screen === 'feed' && width === 800 && was.frame < 100) found[`${at}: the table scrolls inside its frame`] = was;
          if (Math.abs(now.frame - was.frame) > 2) found[`${at}: the frame is where it was`] = { was, now };
          if (Math.abs(now.top - was.top) > 2) found[`${at}: the row is where it was`] = { was, now };
          if (lit && !now.same) found[`${at}: exactly that row is lit`] = now;
          await new Promise((x) => setTimeout(x, 1_400));
          const after = await b.evaluate<{ lit: number; top: number }>(`({ lit: document.querySelectorAll('[data-returned]').length, top: Math.round(window.__r7row?.getBoundingClientRect().top ?? -1) })`);
          if (after.lit > 0) found[`${at}: the light is gone after about a second`] = after;
          if (Math.abs(after.top - now.top) > 1) found[`${at}: the row did not move`] = { now, after };
        }
      }
    }
  } finally {
    manyReceipts = null;
    await b.setReducedMotion(true);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, motion): the table header casts a thin shadow only while rows are under it — in a page table, in a wide Offers table and in a frame that scrolls by itself', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = colorsApi;
  const SEE = `(() => { const t = document.querySelector('.world-content .table-wrap.framed > table'); const wrap = t.closest('.table-wrap'); const th = t.querySelector('thead th'); const s = getComputedStyle(th, '::after');
    const bar = document.querySelector('.topbar').getBoundingClientRect().bottom;
    return { kind: wrap.classList.contains('fits') ? 'page' : wrap.classList.contains('page-scroll') ? 'wide' : 'frame', shadow: s.content !== 'none' && s.content !== 'normal' && parseFloat(s.opacity) > 0 && parseFloat(s.height) > 0 && parseFloat(s.height) <= 8,
      under: Math.round(th.getBoundingClientRect().top - t.getBoundingClientRect().top), visible: th.getBoundingClientRect().bottom > bar }; })()`;
  const kinds = new Set<string>();
  try {
    const world = await enterWorkspace(b, 1440);
    for (const [screen, width] of [['products', 1440], ['products', 1280], ['costs', 1440], ['costs', 800], ['products', 1920]] as const) {
      await b.setViewport(width, 460);
      await goTo(b, world, 'overview', 'leave');
      await goTo(b, world, screen, `${screen} ${width}`);
      await b.evaluate('(scrollTo(0, 0), true)');
      await new Promise((x) => setTimeout(x, 200));
      const top = await b.evaluate<{ kind: string; shadow: boolean; under: number }>(SEE);
      kinds.add(top.kind);
      if (top.shadow) found[`${screen} ${width} (${top.kind}): no shadow before scrolling`] = top;
      await b.evaluate(`(() => { const t = document.querySelector('.world-content .table-wrap.framed > table'); const wrap = t.closest('.table-wrap'); const row = t.querySelectorAll('tbody tr')[8];
        if (wrap.scrollHeight > wrap.clientHeight + 4 && getComputedStyle(wrap).overflowY !== 'visible' && !wrap.classList.contains('fits') && !wrap.classList.contains('page-scroll')) { wrap.scrollIntoView({ block: 'start' }); wrap.scrollTop = 160; } else row.scrollIntoView({ block: 'center' }); return true; })()`);
      await new Promise((x) => setTimeout(x, 300));
      const mid = await b.evaluate<{ kind: string; shadow: boolean; under: number; visible: boolean }>(SEE);
      if (mid.under < 2 || !mid.visible) found[`${screen} ${width} (${mid.kind}): the header stays over the rows (else the check is empty)`] = mid;
      if (!mid.shadow) found[`${screen} ${width} (${mid.kind}): the shadow over the rows`] = mid;
      await b.evaluate(`(() => { document.querySelector('.world-content .table-wrap.framed').scrollTop = 0; scrollTo(0, 0); return true; })()`);
      await new Promise((x) => setTimeout(x, 300));
      const back = await b.evaluate<{ shadow: boolean }>(SEE);
      if (back.shadow) found[`${screen} ${width}: the shadow is gone at the top`] = back;
    }
    if (kinds.size < 2) found['both a page table and a wide one were met'] = [...kinds];
  } finally {
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/** Шаг R7: всплывающие подтверждения на экране и их область объявления */
const TOAST = `(() => { const region = document.querySelector('.toasts'); const t = region?.querySelector('.toast'); const r = t?.getBoundingClientRect();
  return { live: region?.getAttribute('aria-live') ?? null, text: t?.querySelector('.toast-text')?.textContent.trim() ?? null, inside: r ? r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth : null,
    onTop: r ? t.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) : null }; })()`;

test('step R7 (track R, motion): after Stop and Resume a message names the exact scope, is announced, waits while pointed at and goes by itself; the cross closes it', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = euApi;
  const s = en.ui.stop, d = en.ui.app.dialog;
  const act = async (button: string, confirm: string) => {
    await b.click(button, '.target-card.whole button');
    await waitFor(b, `!!document.querySelector('.confirm textarea')`, 'the dialog');
    await b.evaluate(`(() => { const t = document.querySelector('.confirm textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'Smoke R7: the exact scope'); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await waitFor(b, `[...document.querySelectorAll('.confirm button')].some((x) => x.textContent.trim() === ${JSON.stringify(confirm)} && !x.disabled)`, 'the confirm button');
    await b.click(confirm, '.confirm button');
  };
  type Toast = { live: string | null; text: string | null; inside: boolean | null; onTop: boolean | null };
  let stopped = false;
  try {
    const world = await enterWorkspace(b, 1440);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 800);
      await goTo(b, world, 'stop', 'stop');
      await waitFor(b, `!!document.querySelector('.target-card.whole button')`, 'the stop button');
      if ((await b.evaluate<Toast>(TOAST)).live !== 'polite') found[`${width}: the announcement region is there before the message`] = await b.evaluate<Toast>(TOAST);
      await act(s.stopTenant, d.confirmStop);
      stopped = true;
      const came = await waitFor(b, `!!document.querySelector('.toasts .toast')`, 'the message', 5_000).then(() => true, () => false);
      const first = await b.evaluate<Toast>(TOAST);
      if (!came || !/^Stopped \d+ offers? in the whole workspace\. Prices stay\./.test(first.text ?? '')) found[`${width}: the message names the exact scope`] = first;
      if (came && (!first.inside || !first.onTop)) found[`${width}: the whole message is on screen and on top`] = first;
      await waitFor(b, `[...document.querySelectorAll('.target-card.whole button')].some((x) => x.textContent.trim() === ${JSON.stringify(s.resume)})`, 'Resume on the card');
      if (width === 1440 && came) {
        // Наведение держит сообщение дольше его срока; ушли — гаснет само
        const at = await b.evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector('.toasts .toast').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
        await b.mouseMove(at.x, at.y);
        await new Promise((x) => setTimeout(x, 9_000));
        if (!(await b.evaluate<Toast>(TOAST)).text) found['the message waits while pointed at'] = false;
        await b.mouseMove(5, 400);
        const gone = await waitFor(b, `!document.querySelector('.toasts .toast')`, 'the message is gone', 10_000).then(() => true, () => false);
        if (!gone) found['the message goes by itself'] = await b.evaluate<Toast>(TOAST);
      }
      await act(s.resume, d.confirmResume);
      stopped = false;
      const back = await waitFor(b, `/^Repricing is on again for \\d+ offers? in the whole workspace\\.$/.test(document.querySelector('.toasts .toast .toast-text')?.textContent.trim() ?? '')`, 'the resume message', 5_000).then(() => true, () => false);
      if (!back) found[`${width}: the resume message names the exact scope`] = await b.evaluate<Toast>(TOAST);
      else {
        await b.evaluate(`(document.querySelector('.toasts .toast button').click(), true)`);
        await new Promise((x) => setTimeout(x, 100));
        if ((await b.evaluate<Toast>(TOAST)).text) found[`${width}: the cross closes the message`] = true;
      }
    }
  } finally {
    if (stopped) await b.evaluate(`(location.reload(), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, motion): assigning a strategy — the dialog counts every selected offer, not the shown preview rows; the message names the strategy, the offers and the storefronts', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  currentApi = motionApi;
  previewRowsCut = 2;
  const t = en.ui.strategies;
  try {
    const world = await enterWorkspace(b, 1440);
    await goTo(b, world, 'strategies');
    await waitFor(b, `/selected/.test(document.querySelector('.pick-card .selection-bar .selection-count')?.textContent ?? '')`, 'the selection bar');
    const picked = await b.evaluate<number>(`document.querySelectorAll('.pick-card table.strategy-picks tbody tr td.pick input:checked').length`);
    assert.ok(picked > 2, `more offers than the cut preview shows — ${picked}`);
    await b.evaluate(`(() => { const f = [...document.querySelectorAll('.field')].find((x) => x.querySelector('.field-label, label')?.textContent.trim() === ${JSON.stringify(t.name)});
      const i = f.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Smoke R7'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await new Promise((x) => setTimeout(x, 200));
    await b.click(t.preview, '.pick-card button');
    await new Promise((x) => setTimeout(x, 300));
    await runPendingJobs(motionLive);
    await waitFor(b, `!!document.querySelector('section.preview')`, 'the preview', 20_000);
    await b.click(t.save, '.pick-card button');
    await waitFor(b, `!!document.querySelector('#strategy-confirm-title')`, 'the confirmation');
    const title = await b.evaluate<string>(`document.querySelector('#strategy-confirm-title').textContent.trim()`);
    if (title !== t.confirmTitle(picked)) found['the dialog counts every selected offer'] = { title, picked };
    await b.click(t.confirmSave, '.confirm button');
    await new Promise((x) => setTimeout(x, 300));
    await runPendingJobs(motionLive);
    const came = await waitFor(b, `!!document.querySelector('.toasts .toast')`, 'the message', 10_000).then(() => true, () => false);
    const text = (await b.evaluate<{ text: string | null }>(TOAST)).text ?? '';
    const want = new RegExp(`^Assigned “Smoke R7” to ${picked} offers on (?=.*amazon\\.com)(?=.*ebay\\.com)(?=.*walmart\\.com)[a-z., ]+\\.$`);
    if (!came || !want.test(text)) found['the message names the strategy, the offers and the storefronts'] = { text, picked };
  } finally {
    previewRowsCut = null;
    currentApi = euApi;
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

/* ---------- Шаг R7 (трек R): обновление без скелета ---------- */

/** Выбрать пресет периода на экране — без ожидания ответа: проверяется то, что видно, пока он идёт */
async function pickPeriod(b: Browser, preset: keyof typeof en.ui.period.presetsLong): Promise<void> {
  await b.evaluate(`(document.querySelector('.world-content .drp-trigger').click(), true)`);
  await waitFor(b, `!!document.querySelector('.drp-presets button')`, 'the period calendar');
  await b.evaluate(`([...document.querySelectorAll('.drp-presets button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.ui.period.presetsLong[preset])}).click(), true)`);
  await waitFor(b, `!document.querySelector('.drp-foot button.primary').disabled`, 'the preset');
  await b.evaluate(`(document.querySelector('.drp-foot button.primary').click(), true)`);
}
/** Другое значение у выпадающего списка с подписью `label`: последнее, которое не выбрано */
const changeSelect = (b: Browser, label: string) => b.evaluate<string>(`(() => {
  const f = [...document.querySelectorAll('.world-content .field')].find((x) => x.querySelector('select') && x.querySelector('label')?.textContent.trim().startsWith(${JSON.stringify(label)}));
  const s = f.querySelector('select'); const next = [...s.options].filter((o) => !o.disabled && o.value !== s.value).at(-1).value;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, next); s.dispatchEvent(new Event('change', { bubbles: true })); return next; })()`);

interface RefreshSeen { skeletons: number; stamp: string; title: number | null; y: number; near: boolean; rows: number; places: string; chosen: string[] }
const REFRESH_SEEN = `(() => { const c = document.querySelector('.world-content'); const h = c.querySelector('h2');
  return { skeletons: c.querySelectorAll('.skeleton').length, stamp: c.querySelector('.refresh-stamp')?.textContent.trim() ?? '—', title: h ? Math.round((h.getBoundingClientRect().top + scrollY) * 10) / 10 : null, y: Math.round(scrollY),
    near: [...c.querySelectorAll('.refresh-stamp .loading, .updating-note')].some((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.top >= document.querySelector('.topbar').getBoundingClientRect().bottom && r.bottom <= innerHeight; }),
    rows: c.querySelectorAll('table tbody tr').length, places: (window.__refreshed ?? []).map((p) => (p.isConnected ? Math.round((p.getBoundingClientRect().top + scrollY) * 10) / 10 : 'rebuilt')).join(),
    chosen: [...c.querySelectorAll('.filters select, form select')].map((s) => s.value) }; })()`;

test('step R7 (track R, owner 2026-12-21): quantity writes off on every account — Inventory says «off for now — we change prices only» in a neutral line, not the amber «Waiting for your decision» card; the card stays on the stock-only path and once writes are confirmed', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  type Seen = { cards: Array<{ text: string; waits: boolean }>; line: { text: string; amber: boolean } | null; waiting: boolean };
  const SEEN = `(() => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--warning-soft)';
    document.body.append(probe);
    const amber = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const line = document.querySelector('.stock .stock-off');
    return {
      cards: [...document.querySelectorAll('.stock .next-step')].map((c) => ({ text: c.querySelector('.next-step-head')?.textContent.trim() ?? '', waits: c.classList.contains('waits') })),
      line: line ? { text: line.textContent.trim(), amber: getComputedStyle(line).backgroundColor === amber } : null,
      waiting: (document.querySelector('.stock')?.innerText ?? '').includes(${JSON.stringify(en.ui.onboarding.next.yourDecision)}),
    };
  })()`;
  const syncCard = `${en.ui.onboarding.next.title}: ${en.ui.onboarding.next.todo.STOCK_SYNC}`;
  try {
    currentApi = stockOff.api;
    stockOff.confirm(false);
    await b.setViewport(1440, 900);
    await b.open(pageUrl);
    await b.waitText(en.ui.app.login.roleCan.OWNER);
    await b.click(en.ui.app.login.asAccount(en.values.OWNER));
    await waitFor(b, `location.hash.startsWith('#/w/')`, 'straight into the only workspace');
    const world = (await b.evaluate<string>('location.hash')).split('/')[2]!;
    const token = ((await stockOff.api({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } })).body as { accessToken: string }).accessToken;
    const choose = async (path: string) => {
      const x = await stockOff.api({ method: 'POST', url: `/api/worlds/${world}/onboarding/path?locale=en`, authorization: `Bearer ${token}`, body: { path } });
      assert.equal(x.status, 200, `${path}: ${JSON.stringify(x.body)}`);
    };
    const look = async (what: string): Promise<Seen> => {
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/products`)}, true)`);
      await settled(b, `${what}: offers`);
      await b.evaluate(`(location.hash = ${JSON.stringify(`#/w/${world}/inventory`)}, true)`);
      await settled(b, `${what}: inventory`);
      await waitFor(b, `!!document.querySelector('.stock .next-step, .stock .stock-off')`, `${what}: the stock step or the line`);
      return b.evaluate<Seen>(SEEN);
    };
    const expect = (what: string, seen: Seen, want: Seen) => { if (JSON.stringify(seen) !== JSON.stringify(want)) found[what] = seen; };
    // Контроль: путь только остатков — продавец выбрал остатки, и подтверждение записи ждёт его решения, как прежде
    await choose('STOCK');
    expect('the stock-only path: the card waits for the owner', await look('stock-only'), { cards: [{ text: syncCard, waits: true }], line: null, waiting: true });
    // Путь цен, запись количества не подтверждена ни у одного аккаунта — сервис меняет только цены
    await choose('STOCK_AND_PRICING');
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      expect(`${width}: writes off — one neutral line instead of the card`, await look(`writes off at ${width}`),
        { cards: [], line: { text: en.ui.onboarding.next.stockOff, amber: false }, waiting: false });
      if (!(await b.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))) found[`${width}: sideways scroll`] = true;
    }
    // Контроль: запись подтверждена — синхронизацию можно включить, карточка снова говорит об этом
    await b.setViewport(1440, 900);
    stockOff.confirm(true);
    expect('writes confirmed: the card is back', await look('writes confirmed'), { cards: [{ text: syncCard, waits: false }], line: null, waiting: false });
  } finally {
    stockOff.confirm(false);
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, refresh): a new filter, period or page keeps the shown values — «Updating…» at the title, then «Updated 16:42»; the skeleton is for the first load and for another subject; nothing under the title shifts', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  const run = async (api: typeof currentApi, cases: ReadonlyArray<[screen: string, request: RegExp, change: (width: number) => Promise<unknown>, prepare?: () => Promise<unknown>]>) => {
    currentApi = api;
    const world = await enterWorkspace(b, 1440);
    for (const width of [1440, 375]) {
      await b.setViewport(width, 900);
      for (const [screen, request, change, prepare] of cases) {
        const at = `${screen} ${width}`;
        slow = null;
        await goTo(b, world, screen === 'overview' ? 'stop' : 'overview', 'leave');
        await goTo(b, world, screen, at);
        await prepare?.();
        // Журналы импортов внизу Costs & floors приходят своими запросами, без «Loading…»: исходная картина — когда высота страницы стоит 400 мс
        let height = -1;
        for (let still = 0, n = 0; still < 4 && n < 80; n += 1) { const h = await b.evaluate<number>('document.documentElement.scrollHeight'); still = h === height ? still + 1 : 0; height = h; await new Promise((x) => setTimeout(x, 100)); }
        // Те же элементы до обновления и во время него: стоят на месте и не собраны заново
        await b.evaluate(`(window.__refreshed = [...document.querySelectorAll('.world-content :is(p.subtitle, .field, .table-wrap, .stats)')], true)`);
        const first = await b.evaluate<RefreshSeen>(REFRESH_SEEN);
        if (first.stamp !== '') found[`${at}: no stamp before the first refresh`] = first;
        slow = { match: request, ms: 1_200 };
        await change(width);
        await waitFor(b, `document.querySelector('.world-content .refresh-stamp')?.textContent.trim() === ${JSON.stringify(en.ui.app.updating)}`, `${at}: «Updating…»`, 3_000).catch(() => undefined);
        const during = await b.evaluate<RefreshSeen>(REFRESH_SEEN);
        if (during.stamp !== en.ui.app.updating || during.skeletons > 0) found[`${at}: the values stay and the title says «Updating…»`] = during;
        if (during.rows !== first.rows) found[`${at}: the same rows while updating`] = { first: first.rows, during: during.rows };
        if (during.title !== first.title || during.places !== first.places) found[`${at}: nothing shifts when the update starts`] = { first, during };
        if (!during.near) found[`${at}: «Updating…» is on screen where the choice was made`] = during;
        slow = null;
        await settled(b, at);
        const t0 = Date.now();
        const after = await b.evaluate<RefreshSeen>(REFRESH_SEEN);
        const times = [t0, t0 - 60_000].map((ms) => en.ui.app.updated(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms)));
        if (!times.includes(after.stamp)) found[`${at}: then «Updated» with the time`] = { after, times };
        if (after.title !== first.title || after.y !== during.y) found[`${at}: nothing shifts or scrolls when the update ends`] = { during, after };
        if (JSON.stringify(after.chosen) !== JSON.stringify(during.chosen)) found[`${at}: the choice on screen is the new one from the start`] = { during: during.chosen, after: after.chosen };
      }
    }
  };
  try {
    // Журнал Stop pricing — со строками, а значит и с переключателем страниц под ними
    currentApi = euApi;
    const stopWorld = await enterWorkspace(b, 1440);
    const token = ((await euApi({ method: 'POST', url: '/api/stand-issuer/token?locale=en', body: { role: 'OWNER' } })).body as { accessToken: string }).accessToken;
    const call = async (path: string, body: unknown) => { const x = await euApi({ method: 'POST', url: `/api/worlds/${stopWorld}/${path}?locale=en`, authorization: `Bearer ${token}`, body });
      assert.equal(x.status, 200, `${path}: ${JSON.stringify(x.body).slice(0, 200)}`); return x.body as { stop: { stops: { active: Array<{ stopId: string }> } } }; };
    const on = await call('stop', { target: { kind: 'TENANT' }, note: 'Smoke R7: rows of the audit log', confirmed: true });
    await call(`stops/${on.stop.stops.active[0]!.stopId}/resume`, { note: 'Smoke R7: rows of the audit log', confirmed: true });
    await run(euApi, [
      ['overview', /\/overview\?/, () => b.evaluate(`([...document.querySelectorAll('.overview-periods button')].find((x) => x.getAttribute('aria-pressed') !== 'true').click(), true)`)],
      ['feed', /\/feed\?/, () => changeSelect(b, en.ui.feed.filters.status)],
      ['feed/decisions', /\/decisions\?/, () => changeSelect(b, en.ui.feed.outcome.label)],
      ['protections', /\/(dangerous|rejected)\?/, (width) => pickPeriod(b, width === 375 ? '24h' : '30d')],
      ['shadow', /\/shadow\?/, (width) => pickPeriod(b, width === 375 ? '24h' : '30d')],
      ['stop', /\/stop\?/, (width) => pickPeriod(b, width === 375 ? '24h' : '7d'), () => b.evaluate(`(document.querySelector('details.stop-audit').open = true)`)],
    ]);
    await run(stockedApi, [
      ['products', /\/products\?/, () => changeSelect(b, en.ui.products.filters.storefront)],
      ['inventory', /\/stock\?/, () => changeSelect(b, en.ui.stock.filter.channelLabel)],
      ['costs', /\/bounds\?/, () => changeSelect(b, en.ui.products.filters.storefront)],
    ]);
    // Другой предмет — со скелетом: чужие числа под новым адресом не показываются
    const world = await enterWorkspace(b, 1440);
    await goTo(b, world, 'products', 'products');
    const ids = await b.evaluate<string[]>(`[...document.querySelectorAll('table.products a[href*="/bounds/"]')].map((a) => a.getAttribute('href')).filter((x, i, all) => all.indexOf(x) === i).slice(0, 2)`);
    await b.evaluate(`(location.hash = ${JSON.stringify(ids[0])}, true)`);
    await settled(b, 'the first offer');
    slow = { match: /\/bounds\/[^?]+/, ms: 800 };
    await b.evaluate(`(location.hash = ${JSON.stringify(ids[1])}, true)`);
    await waitFor(b, `!!document.querySelector('.world-content .loading-block')`, 'the skeleton of another offer', 3_000).catch(() => { found['another offer starts with a skeleton'] = false; });
    slow = null;
    await settled(b, 'the second offer');
  } finally {
    slow = null;
    currentApi = euApi;
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});

test('step R7 (track R, refresh): labels belong to the shown data — the old numbers are never named with the new period, «Select all matching» waits for its number, a new page is read from its top', async () => {
  const b = browser!;
  const before = b.errors().length;
  const found: Record<string, unknown> = {};
  try {
    currentApi = euApi;
    const world = await enterWorkspace(b, 1440);
    // Price changes и Protections: подпись чисел — период показанных данных, пока новые в пути
    for (const [screen, request, label] of [['feed', /\/feed\?/, '.feed-counts'], ['protections', /\/(dangerous|rejected)\?/, '.repeat-chip']] as const) {
      slow = null;
      if (screen === 'protections') syntheticRejected = demoLikeRejected(world);
      await goTo(b, world, 'overview', 'leave');
      await goTo(b, world, screen, screen);
      const text = () => b.evaluate<string>(`[...document.querySelectorAll(${JSON.stringify(label)})].map((x) => x.textContent.trim()).join(' | ')`);
      const was = await text();
      slow = { match: request, ms: 1_200 };
      await pickPeriod(b, '24h');
      await waitFor(b, `!!document.querySelector('.refresh-stamp .loading')`, `${screen}: updating`);
      const during = await text();
      slow = null;
      await settled(b, screen);
      const now = await text();
      if (was === '' || now === was) found[`${screen}: the label names the period (else the check is empty)`] = { was, now };
      if (during !== was) found[`${screen}: the old numbers keep their own period`] = { was, during, now };
    }
    // Offers: число у «Select all» — прежнего фильтра, а выбрала бы кнопка новый: пока обновляется, ждёт
    currentApi = colorsApi;
    const colors = await enterWorkspace(b, 1440);
    await goTo(b, colors, 'products', 'products');
    const all = `[...document.querySelectorAll('.offers-selection.selection-idle button')].find((x) => /^Select all/.test(x.textContent.trim()))`;
    slow = { match: /\/products\?/, ms: 1_200 };
    await changeSelect(b, en.ui.products.filters.storefront);
    await waitFor(b, `!!document.querySelector('.refresh-stamp .loading')`, 'offers: updating');
    const waits = await b.evaluate<{ text: string; disabled: boolean }>(`(() => { const x = ${all}; return { text: x.textContent.trim(), disabled: x.disabled }; })()`);
    if (!waits.disabled) found['«Select all matching» waits for its number'] = waits;
    slow = null;
    await settled(b, 'offers');
    const ready = await b.evaluate<{ text: string; disabled: boolean; rows: number }>(`(() => { const x = ${all}; return { text: x.textContent.trim(), disabled: x.disabled, rows: document.querySelectorAll('table.products tbody tr').length }; })()`);
    if (ready.disabled || !ready.text.includes(String(ready.rows))) found['then it names the new number'] = ready;
    // Health показывается по данным страницы: на первой выборке замечаний нет, на следующей — есть. Переключили другую колонку — то же
    let quiet = true;
    productsPatch = (body) => { if (quiet) for (const r of (body as unknown as { rows: Array<{ health: unknown }> }).rows) r.health = null; };
    const health = () => b.evaluate<boolean>(`!!document.querySelector('table.products.with-health')`);
    for (const touched of [false, true]) {
      quiet = true;
      await goTo(b, colors, 'costs', 'leave');
      await b.evaluate(`(localStorage.removeItem('repracer.products.view'), sessionStorage.clear(), true)`);
      await goTo(b, colors, 'products', 'products');
      if (touched) await b.evaluate(`([...document.querySelectorAll('.products .check-field, .world-content .check-field')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(en.ui.products.columns.lastChange)})).querySelector('input').click(), true)`);
      const none = await health();
      quiet = false;
      await changeSelect(b, en.ui.products.filters.storefront);
      await settled(b, 'offers with remarks');
      if (none || !(await health())) found[`Health comes with the page that has remarks${touched ? ', after another column was switched' : ''}`] = { none, now: await health() };
    }
    productsPatch = null;
    // Новая страница — с начала списка: переключатель внизу, окно низкое
    await goTo(b, colors, 'costs', 'leave');
    await b.evaluate(`(sessionStorage.removeItem('repracer.view:' + ${JSON.stringify(decodeURIComponent(colors))} + ':offers.filter'), sessionStorage.setItem('repracer.view:' + ${JSON.stringify(decodeURIComponent(colors))} + ':offers.page', JSON.stringify({ offset: 0, limit: 8 })), true)`);
    await b.setViewport(1440, 420);
    await goTo(b, colors, 'products', 'products');
    const page = () => b.evaluate<{ first: string; y: number; top: number; bar: number }>(`(() => { const r = document.querySelector('table.products tbody tr td.offer'); return { first: r.textContent.trim(), y: Math.round(scrollY),
      top: Math.round(document.querySelector('.selection-scope').getBoundingClientRect().top), bar: Math.round(document.querySelector('.topbar').getBoundingClientRect().bottom) }; })()`);
    const one = await page();
    await b.evaluate(`(() => { const x = [...document.querySelectorAll('.world-content .buttons button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.ui.feed.next)}); x.scrollIntoView({ block: 'end' }); x.click(); return true; })()`);
    await waitFor(b, `document.querySelector('table.products tbody tr td.offer')?.textContent.trim() !== ${JSON.stringify(one.first)}`, 'the second page');
    await settled(b, 'the second page');
    await new Promise((x) => setTimeout(x, 200));
    const two = await page();
    if (two.y < 50) found['the pager was below the fold (else the check is empty)'] = two;
    if (Math.abs(two.top - two.bar) > 2) found['the second page starts at the top of the list'] = two;
  } finally {
    slow = null;
    productsPatch = null;
    syntheticRejected = null;
    currentApi = euApi;
    await b.evaluate(`(localStorage.removeItem('repracer.products.view'), true)`);
    await b.setViewport(1440, 900);
  }
  assert.deepEqual(found, {}, JSON.stringify(found, null, 1));
  assert.deepEqual(b.errors().slice(before), [], 'no page errors');
});
