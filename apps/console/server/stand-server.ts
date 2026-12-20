import { createHash } from 'node:crypto';
import { DEFAULT_SCHEDULED_RECOMPUTE_SECONDS, systemClock } from '@repracer/channel-port';
import type { TenantWorldIndex } from './tenant-worlds.ts';
import { slowRequestMsOf, type ClientAddressSource } from './config.ts';
import { createServer, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { buildInfoFromEnv, ConfigError, createHeartbeat, secretFromEnv, type BuildInfo } from '@repracer/service-runtime';
import { fileURLToPath } from 'node:url';
import {
  boundsDiffView, boundsProblemsText, boundsView, bulkJobsView, bulkJobView, can, holdsOwnerActions, canCancelBulkJob, catalogPageOf, catalogTotal, CHANNEL_PRICING_SHOWN, channelNotes, noteBlocksPricing, STRATEGY_SCOPE_EXAMPLES, onboardingView, complianceView, fingerprint, currentStrategies, IMPORT_KIND_LIST, importHistoryView, listQuery, LIST_PAGE_DEFAULT, MAX_SCOPES, OFFER_CHOICES, pageOf, parseListQuery, type ListQuery, discountCheckView, dangerousReport, decisionListView, decisionTrace, describe, expandBoundsEdit, LOCALES, messagesFor, parseBoundsEditRequest, parseFeedQuery, scopeById, unitOf,
  parseStrategyDraft, planStop, priceFeed, productList, rejectedView, resumeDoneText, stopDoneText, stopView, strategiesView, storefrontName,
  type Locale, type Messages, type StandWorld, type StopTarget, type Viewer,
  productPage, clampOffset, feedPageQuery, stockView, stockDivergencesView, stockReturnsView, shadowView, liveRefusalText,
  FEED_MAX_DAYS, HOT_DECISIONS_DAYS, parsePeriod, periodPhrase, periodRange, SEARCH_FILTER_LIMIT, type Period,
  BUYBOX_SHARE_KEEP_DAYS, channelOf, competitionView, unchangedView, readinessFactsOf, readinessView, moneyCounts, overviewView, OVERVIEW_PERIODS, type OverviewPeriod, DECISION_CAUSES, OFFER_MONEY_FILTERS, type DecisionCause, type OfferMoneyFilter, effectiveFloor, shareNamedBy, filterActive, OFFER_HOLDER_FILTERS, OFFER_PRICING_FILTERS, OFFER_SETUP_FILTERS, OFFER_SHARE_PERIOD, OFFER_SORT_KEYS, type OfferPricingFilterValue, type OfferSetupFilter,
  AUDIT_KEEP_DAYS, IMPORTS_KEEP_DAYS, EXPORT_FORMATS, EXPORT_MAX_ROWS, EXPORT_SCREENS, exportPeriodName, pageInfo, type ExportFormat, type ExportScreen,
  ATTENTION_FILTERS, attentionCounts, freshnessItems, statusLineView, statusStops, type AttentionFilter,
} from '@repracer/console-model';
import { DECISION_OUTCOME_GROUPS, ladderSteps, XLSX_CONTENT_TYPE, type DecisionOutcomeGroup } from '@repracer/pricing-pipeline';
import { TABLE_ENCODINGS } from '@repracer/cost-import';
import { APPLY_JOB_OF, buyboxCellsOf, screenExportCount, selectOffers, type AccountCompetitorInfo, type OfferQuery, type ScreenExportParams } from '@repracer/bulk-jobs/handlers';
import type { BoundsEditInput, BoundsEditRow, BulkJobInput, ConsoleCatalogFacts, ConsoleCatalogFactsQuery, ConsoleCatalogPage, DiscountAnnouncementInput, DiscountAnnouncementRow, InterventionSlice } from '@repracer/pricing-pipeline';
import {
  buildStandWorlds, memoryStandDirectory, pgStandJoinAs, pgStandJoinMember, pgStandUsers, STAND_ACCOUNTS, STAND_PEOPLE, STAND_AUDIENCE, STAND_EMAILS, STAND_ISSUER, type LiveWorld,
} from '@repracer/contract-tests/stand';
import { createAuthenticator, hasSecondFactor, remoteJwks, staticJwks, type Authenticator, type Principal } from '@repracer/identity';
import { createTestIssuer } from '@repracer/identity/test-issuer';
import { parseAmountInput, parsePercentInput, storefrontChoices, type ClientChannels, type MarketScope, tenantMarketScope, filterParamsOf, MAX_PICKED, parseOfferSelection, type OfferFilterParams, type OfferSelection, type ProductListView, activeStrategyChoices, connectableInMarket, connectionsView, type DefaultStrategyInput, extendedRolesOf, offeredRoles, localeInMarket, marketProfileOf, marketScope, OTHER_TOOLS_ANSWERS, storefrontInMarket, worldInMarket, type MarketProfile } from '@repracer/console-model';
import type { ChannelConnectService } from './connect.ts';
import { descriptorOf, strategyAvailableOn } from './channel-descriptors.ts';
import {
  NOTE_MAX, NOTE_MIN, PRICING_SWITCH_NOTE_MAX, type BoundsIndexItem, type BoundsIndexView, type DisableResult, type EnableResult, type ResumeResult, type NoteRequest, type SessionView, type StopRequest, type StrategySaveResponse, type WorldSummary,
} from '../src/api-types.ts';

/**
 * Сервер стенда для интерфейса [Р-67]. Только 127.0.0.1, данные синтетические.
 * Вход [Р-78]: паролей и сессий у нас нет — запрос несёт токен поставщика identity (`Authorization: Bearer`), сервер проверяет
 * подпись, издателя, получателя и сроки, находит пользователя по (издатель, subject) и читает членства и роли при каждом запросе.
 * На стенде поставщика заменяет локальный имитатор (как имитаторы каналов); в работе — поставщик из ADR-0013.
 * Права действий проверяет хранилище пути решения (на PostgreSQL — БД), сервер дублирует проверку, чтобы ответить 403 до вызова.
 * Автор действия — пользователь токена: его членство сверяет хранилище (находка 4). Тексты — на языке запроса [Р-72].
 */

/** Шаг 169 (#36): сколько решений предложения показывает ответ «Why didn't my price change?» — свежие первыми */
const UNCHANGED_HISTORY = 50;

/**
 * Шаг 96: период экрана из адреса — `period=24h|7d|30d` или `from`/`to` (даты в поясе пространства). Прежний `days` понимается
 * только названными значениями маршрута и сверяется как строка (находка 14 ревью шага 29); ничего не указано — неделя
 */
function periodOf(params: URLSearchParams, legacyDays: Readonly<Record<string, '24h' | '7d' | '30d'>>): Period | null {
  const parsed = parsePeriod(params);
  const days = params.get('days');
  if (parsed === null || (parsed !== undefined && days !== null)) return null;
  if (parsed !== undefined) return parsed;
  if (days === null) return { preset: '7d' };
  const preset = legacyDays[days];
  return preset ? { preset } : null;
}

/**
 * Шаг 96: верхняя граница окна — только у своего диапазона дат. У пресета окно открыто сверху, как до шага: в живых прогонах часы
 * консоли виртуальные, а момент завершения записи (журнал цен, удержанное тенью) ставят часы базы — граница «сейчас консоли»
 * отрезала их (kill-test: 0 удержанных из 683). Одно правило у тени, решений, журнала и выгрузки
 */
function upperOf(period: Period, range: { until: string }): { until?: never } {
  return 'from' in period ? { until: range.until as never } : {};
}

export interface ApiRequest {
  method: string;
  url: string;
  body: unknown;
  authorization?: string | undefined;
  /** Шаг 45 [OQ-238]: ID-токен поставщика — методы входа (второй фактор) */
  idToken?: string | undefined;
  cookie?: string | undefined;
}

export interface ApiResponse {
  status: number;
  body: unknown;
  setCookies?: string[];
  /** Шаг 59: ответ «повторите через N секунд» (503 очереди пересчётов остатков) */
  retryAfterSeconds?: number;
  /** Файл задания [OQ-202]: он не JSON — выгрузка в 28 МБ внутри JSON была бы тем же синхронным ответом, только длиннее */
  /** Шаг 99: CSV — текст; XLSX — байты книги (в базе она лежит base64) */
  file?: { contentType: string; content: string | Uint8Array; fileName: string };
}

export interface StandIdentity {
  authenticator: Authenticator;
  /** Имитатор поставщика — только стенд: выдаёт токен синтетического пользователя по роли */
  /**
   * Имитатор поставщика — только стенд: выдаёт токен синтетического пользователя по роли. Второй фактор — ПАРАМЕТР [OQ-209]:
   * пока имитатор выдавал всем `amr: ['pwd','otp']`, ни один живой прогон не отличал операцию, требующую второго фактора, от
   * не требующей, и регрессия «перестало просить» была невидима.
   */
  simulator?: { token(account: (typeof STAND_ACCOUNTS)[number], options?: { secondFactor?: boolean }): string; expiresInSeconds: number };
  /**
   * Р-160 (шаг 37): публичное демо. Гость приходит без регистрации и получает НАБЛЮДАТЕЛЯ в демо-тенанте: членство
   * заводит база (`security.create_demo_guest`), а токен подписываем мы — поставщик про гостя не знает и знать не
   * должен. Чего гость не может, держит база, а не этот маршрут: роль не повышается, заданий он не создаёт.
   */
  guest?: { issue(): Promise<{ accessToken: string; expiresIn: number }> };
  /** Шаг 44 [Р-178]: настоящий вход у поставщика — страница уходит к нему сама (код с PKCE) */
  oidc?: { issuer: string; clientId: string; scope: string };
  /**
   * Шаг 44 [Р-179]: приём приглашения из письма. Новый владелец входит у поставщика впервые — пользователя у нас ещё нет,
   * поэтому токен проверяется без сопоставления, а связь (издатель, subject) ↔ пользователь создаёт база по приглашению.
   */
  acceptInvitation?(invitationToken: string, verified: { issuer: string; subject: string; email: string | null; emailVerified: boolean }): Promise<string>;
}

export const LOCALE_COOKIE = 'repracer_locale';

const isLocale = (v: unknown): v is Locale => typeof v === 'string' && (LOCALES as readonly string[]).includes(v);

/** Шаг 68 (K7): суток прожатой тени США — целое 0…7; другое значение — отказ подъёма, а не тихий ноль */
function pressDaysOf(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 7) throw new Error(`REPRACER_DEMO_PRESS_DAYS must be an integer 0..7, got ${raw}`);
  return n;
}

/**
 * Шаг 76 (предполётный прогон демо): срок токена имитатора входа стенда, секунды. По умолчанию 15 минут, как прежде; живой показ дольше
 * — вход за десять минут до начала истекал посреди показа, и каждый экран отвечал «Sign in first.» при «Signed in» в шапке.
 * Подготовка демо (`scripts/demo-prepare.sh`) ставит рабочий день. Имитатор входа есть только у стенда, у продавца вход — поставщик
 * identity со своим сроком [Р-78, Р-180]
 */
export function standTokenSecondsOf(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 900;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 60 || n > 43_200) throw new Error(`REPRACER_STAND_TOKEN_SECONDS must be an integer 60..43200, got ${raw}`);
  return n;
}

function cookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function note(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text.length >= NOTE_MIN && text.length <= NOTE_MAX ? text : null;
}

function parseTarget(live: LiveWorld, raw: unknown): StopTarget | null {
  const t = raw as Partial<{ kind: string; channelAccountId: string; marketplace: string }> | null;
  if (t?.kind === 'TENANT') return { kind: 'TENANT' };
  const account = live.accounts.find((a) => a.channelAccountId === t?.channelAccountId);
  if (!account) return null;
  if (t?.kind === 'CHANNEL_ACCOUNT') return { kind: 'CHANNEL_ACCOUNT', channelAccountId: account.channelAccountId };
  if (t?.kind === 'STOREFRONT' && typeof t.marketplace === 'string' && account.marketplaces.includes(t.marketplace)) {
    return { kind: 'STOREFRONT', channelAccountId: account.channelAccountId, marketplace: t.marketplace };
  }
  return null;
}

/** Шаг 177 (#39): строка списка границ — одна у списка Costs & floors, у «Review selection» и у таблицы выбора */
function boundsItemsOf(list: ProductListView): BoundsIndexItem[] {
  return list.rows.map((r): BoundsIndexItem => ({ writeScopeId: r.unit.writeScopeId, label: r.unit.label, name: r.unit.name, storefront: r.unit.storefront, color: r.unit.color, swatch: r.unit.swatch,
    channel: r.unit.channel, channelProductRef: r.unit.channelProductRef, gtin: r.unit.gtin, condition: r.unit.condition,
    minPrice: r.minPrice, maxPrice: r.maxPrice, floor: { amount: r.floor.amount, parts: r.floor.parts, missing: r.floor.missing }, minPriceMissing: r.minPriceMissing, maxPriceMissing: r.maxPriceMissing }));
}

/**
 * Предложения запроса: список идентификаторов ИЛИ «все» [Р-136]. Список каталога — 381 КБ, он не проходит предел тела запроса
 * (413, ревью шага 29, находка 1), а экран со страницами может перечислить только страницу. «Все» раскрывает сервер.
 */
function scopeIds(raw: unknown, world: StandWorld, all: unknown): string[] | null {
  if (all === true) return world.state.scopes.map((s) => s.writeScopeId);
  return Array.isArray(raw) && raw.length > 0 && raw.length <= MAX_SCOPES && raw.every((x) => typeof x === 'string') ? [...new Set(raw as string[])] : null;
}

function draftProblemsText(problems: ReadonlyArray<{ field: string; code: string }>, m: Messages): string {
  const t = m.ui.strategies;
  return problems.map((p) => `${(t.fields as Record<string, string>)[p.field] ?? (p.field === 'name' ? t.name : p.field === 'type' ? t.type : p.field)}: ${t.problems[p.code as keyof typeof t.problems]}`).join('; ');
}

/** Настоящая календарная дата YYYY-MM-DD: 2026-13-01 и 2026-02-30 — нет (находка 11 ревью шага 24) */
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
/** Р-123: выгрузка доказательной истории — не больше 18 месяцев за запрос */
export const EVIDENCE_MAX_DAYS = 550;
/**
 * Inbound API: строк в одном вызове — не больше; склад шлёт партиями.
 *
 * Предел ИЗМЕРЕН (находка 10 ревью шага 36), а не объявлен: 5000 заказов в одном `POST /inbound/v1/orders` — 218 896
 * байт тела и 1,6–2,7 секунды (два прогона) при сроке ответа экрана в 10 секунд (`apps/console/test/stock-only-live.pg.test.ts`, живой
 * прогон через HTTP). Разбор идёт по одному номеру заказа, и до замера предел был недостижим: тело в 218 КБ отвергалось
 * с 413, потому что этот маршрут не был назван партией продавца в `bodyLimitFor`.
 */
const INBOUND_ROWS_MAX = 5000;
/** Шаг 59 (ревью шага 58, находка 3): сколько склад ждёт очередь пересчётов остатков тенанта, прежде чем получить 503 */
const INBOUND_RECALC_WAIT_MS = 5_000;
/** Шаг 59 [Р-199]: сколько строк возврата показывает экран остатков — ждущие решения идут первыми */
const RETURNS_LIST_LIMIT = 200;
/** Шаг 59 [Р-199]: идентификатор строки возврата — UUID; иное не доходит до базы (там 22P02 стал бы 500) */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INBOUND_RECALC_RETRY_SECONDS = 10;
/**
 * Шаг 30 [OQ-202]: предела строк у выгрузки больше НЕТ. Шаг 29 ввёл его (100 000), потому что 300 000 строк — это 28 МБ в одном
 * ответе экрана и десять секунд ожидания. Задание готовит файл в базе, и предел исчез вместе со своей причиной: ждать нечего,
 * продавец скачивает готовое. Предел ПЕРИОДА остался — он не про объём ответа, а про смысл доказательства (≤ 18 месяцев).
 */

/** Р-123: объявление скидки из тела запроса; неверное — null (ответ 400) */
function parseDiscount(world: StandWorld, raw: unknown): DiscountAnnouncementInput | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const scope = typeof r.writeScopeId === 'string' ? scopeById(world, r.writeScopeId) : undefined;
  const amount = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null);
  const instant = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  const reference = amount(r.referencePriceMinor);
  const sale = amount(r.salePriceMinor);
  const startsAt = instant(r.startsAt);
  const endsAt = r.endsAt === null || r.endsAt === undefined || r.endsAt === '' ? null : instant(r.endsAt);
  if (!scope || reference === null || sale === null || startsAt === null || (r.endsAt && endsAt === null)) return null;
  return { writeScopeId: scope.writeScopeId, referencePriceMinor: reference, salePriceMinor: sale, currency: scope.currency, startsAt, endsAt };
}

/**
 * Р-123, Р-124: экран комплаенса — объявленные скидки с повторной проверкой по текущей истории и глубина видимой истории каждого оффера
 * на сейчас
 */
async function compliance(live: LiveWorld, world: StandWorld, m: Messages, query?: ListQuery, prefetched?: readonly DiscountAnnouncementRow[]) {
  const announcements = prefetched ? [...prefetched] : await live.store.discountAnnouncements(world.tenantId);
  const rechecks = new Map(await Promise.all(announcements.map(async (a) => [a.announcementId, await live.store.omnibusCheck(world.tenantId, a.writeScopeId, a.startsAt)] as const)));
  const now = live.clock.iso();
  /**
   * Р-136: глубина истории считается только у ПОКАЗАННЫХ предложений. На каталоге целевого клиента этот экран спрашивал базу
   * десять тысяч раз подряд: 24,8 секунды и 8,7 МБ ответа (живой прогон через консоль, шаг 29).
   */
  // Шаг 67 (OQ-248): страница — та, что выбрала база, у мира выбранных единиц
  const { items: shown } = catalogPageOf(world, listQuery(query), m);
  const depth = new Map(await Promise.all(shown.map(async (sc) => [sc.writeScopeId, await live.store.omnibusCheck(world.tenantId, sc.writeScopeId, now)] as const)));
  return complianceView(world, announcements, rechecks, m, depth, listQuery(query));
}

/** Шаг 23: устаревший экран различий — какой оффер и какие границы у него сейчас */
function conflictText(world: StandWorld, conflict: { writeScopeId: string; actual: { minMinor: number | null; maxMinor: number | null } }, m: Messages): string {
  const scope = scopeById(world, conflict.writeScopeId);
  if (!scope) return m.ui.server.boundsConflict;
  return m.ui.server.boundsConflictAt(unitOf(world, scope, m).label, m.money(conflict.actual.minMinor, scope.currency), m.money(conflict.actual.maxMinor, scope.currency));
}

/**
 * Шаг 43 [Р-175]: службы консоли, которых нет у мира стенда. Подключение канала — у мира, чей тенант подключает каналы
 * настоящим OAuth: процесс с кольцом ключей и приложениями каналов. Мира без службы экран честно показывает недоступным.
 */
export interface StandServices {
  connect?(worldId: string): ChannelConnectService | null;
  /**
   * Шаг 44 [Р-178]: миры тенантов пользователя — по его членствам, из базы (`security.console_tenant_worlds`). Демо сюда не
   * попадает никогда: гостевой путь — свои миры в списке `worlds`, и смешать их нечем.
   */
  tenantWorlds?(principal: Principal): Promise<TenantWorldIndex>;
  /** Шаг 44 (находка 4 ревью): ключ Inbound API → тенант → его мир, вне списка миров стенда */
  inbound?(prefix: string, sha256Hex: string): Promise<{ tenantId: string; stockSourceId: string; world: LiveWorld } | null>;
  /**
   * Шаг 64 (ревью, находка 1): язык по умолчанию — развёртывания (`REPRACER_CONSOLE_LOCALE`), а не жёсткое `de`. Без него продавец из США
   * в новом браузере (без куки) видел немецкий первый экран, а прогоны этого не видели: они шлют куку языка в каждом запросе
   */
  defaultLocale?: Locale;
  /**
   * Шаг 67 (OQ-248): ТОЛЬКО тест равенства — каждый экран строится из каталога целиком, без страниц и фактов базы. Ответы обоих путей
   * обязаны совпадать (`console-screens-targeted.pg.test.ts`)
   */
  fullCatalogScreens?: boolean;
  /**
   * Шаг 87 [Р-214]: профиль рынка развёртывания — что консоль предлагает и называет: каналы и витрины подключения, языки, вкладку
   * Omnibus. Процессы (стенд и консоль) читают `REPRACER_MARKET_PROFILE`, по умолчанию `us`; без значения здесь — `global`, всё
   * предложение сразу: так библиотеку зовут тесты, которым профиль не важен
   */
  market?: MarketProfile;
  /**
   * Шаг 176 [Р-256]: каталог каналов клиентского тенанта — `AMAZON_US`: клиентские и пилотные тенанты видят и подключают только
   * amazon.com (демо — все витрины профиля всегда); не задан — `ALL`, как до шага: так библиотеку зовут стенд разработки и тесты, которым
   * нужны сценарии eBay и Kaufland. Развёрнутая консоль задаёт его из `REPRACER_CLIENT_CHANNELS` (по умолчанию `amazon_us`)
   */
  clientChannels?: ClientChannels;
  /**
   * Шаг 88 [Р-213]: флаг «расширенные роли» — вход стенда предлагает две роли для людей (владелец и менеджер, шаг 98) или четыре
   * (ещё администратор и оператор). Вход по роли, которой нет в списке, имитатор принимает: назначения прежних ролей работают
   */
  extendedRoles?: boolean;
  /**
   * Шаг 93: справочник показа «адрес → имя» для людей, которых знает процесс (стенд: участники посева и владельцы лёгких продавцов).
   * Без него люди называются именем из базы или адресом. Развёрнутая консоль его не передаёт: синтетики в работе нет
   */
  people?: Readonly<Record<string, string>>;
  /**
   * Шаг 121 (QA-A, видимая версия сборки): какой код работает. Сессия отдаёт её странице, подвал показывает человеку — в отчёте об
   * ошибке видно, на какой версии она. Тот же SHA называет `/healthz` процесса. Не задана — сборка неизвестна (запуск разработчика)
   */
  build?: BuildInfo | null;
}

/** Шаг 87 [Р-214]: подключение — только каналы и витрины профиля; витрину вне профиля не начать и прямым запросом */
function connectInMarket(connect: ChannelConnectService, scope: ReturnType<typeof marketScope>): ChannelConnectService {
  return {
    ...connect,
    connectable: () => connectableInMarket(scope, connect.connectable()),
    start: async (tenantId, input, actor) => (input.marketplaces.length > 0 && input.marketplaces.every((mp) => storefrontInMarket(scope, input.channel, mp))
      ? connect.start(tenantId, input, actor) : { status: 'BAD_MARKETPLACES' as const }),
  };
}

/**
 * Шаг 98 [Р-222]: подпись роли в списке рабочих пространств. Ролей для людей две; техническая роль гостя публичного демо — не роль
 * продукта и не показывается (у гостя подписи роли нет вовсе)
 */
function roleShown(role: Viewer['role'], m: Messages): string | null {
  return role === 'GUEST' ? null : m.values[role];
}

/**
 * Шаг 159 (#26): фильтр экрана остатков сверх поиска — канал предложения (только каналы аккаунтов мира), «требует внимания» (`attention=1`),
 * порядок (`sort=reserved`). Один разбор у экрана и у выгрузки [Р-229]; неверный параметр — null, и маршрут отвечает 400
 */
function stockFilterOf(params: URLSearchParams, channels: readonly string[]): { channel?: string; attention?: boolean; sort?: 'AVAILABLE' | 'RESERVED' | 'TO_PUBLISH' } | null {
  const channel = params.get('channel');
  const attention = params.get('attention');
  const sort = params.get('sort');
  if ((channel !== null && !channels.includes(channel)) || (attention !== null && attention !== '1') || (sort !== null && sort !== 'reserved' && sort !== 'available' && sort !== 'to_publish')) return null;
  // Шаг 166 (решение владельца по #26): «по публикуемому» — только с каналом: число принадлежит каналу, без него порядок был бы выдуманным
  if (sort === 'to_publish' && channel === null) return null;
  return { ...(channel !== null ? { channel } : {}), ...(attention === '1' ? { attention: true } : {}),
    ...(sort === 'reserved' ? { sort: 'RESERVED' as const } : sort === 'to_publish' ? { sort: 'TO_PUBLISH' as const } : {}) };
}

export function createStandApi(worlds: readonly LiveWorld[], identity: StandIdentity, services: StandServices = {}) {
  const localeCookie = (l: Locale) => `${LOCALE_COOKIE}=${l}; SameSite=Strict; Path=/; Max-Age=31536000`;
  const market = marketScope(services.market ?? 'global');
  // Шаг 87: миры стенда (сценарии, демо) — только те, у которых есть витрина профиля; миры тенантов продавцов не фильтруются
  const marketWorlds = worlds.filter((w) => worldInMarket(market, w.accounts));
  // Шаг 176 [Р-256]: признак демо задан при создании тенанта и не меняется — читается из базы один раз на мир
  const demoOf = new Map<string, Promise<boolean>>();
  const tenantScopeOf = async (live: LiveWorld): Promise<MarketScope> => {
    // Шаг 186: демо-мир в виде клиента — каталог клиента «только Amazon US» тем же правилом, что у клиентского тенанта
    if (live.clientView) return tenantMarketScope(market, { demo: false }, 'AMAZON_US');
    const clientChannels = services.clientChannels ?? 'ALL';
    if (clientChannels === 'ALL') return market;
    if (!demoOf.has(live.tenantId)) demoOf.set(live.tenantId, live.store.tenantIsDemo(live.tenantId));
    return tenantMarketScope(market, { demo: await demoOf.get(live.tenantId)! }, clientChannels);
  };

  /**
   * Ключ Inbound API находится по префиксу и отпечатку ДО контекста тенанта, а мир выбирается по ТЕНАНТУ ключа [Р-31]: миры одной
   * базы находят ключи друг друга, и первый в списке забирал бы чужой (находка 5 ревью шага 35). Шаг 219: одна функция у обработчика
   * и у проверки большого тела.
   */
  const resolveInboundKey = async (authorization: string | undefined) => {
    const raw = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!/^rpk_[0-9a-f]{12}\.[0-9a-f]{48}$/.test(raw)) return null;
    const prefix = raw.split('.')[0] ?? '';
    for (const w of worlds) {
      const r = await w.stock.resolveInboundKey(prefix, createHash('sha256').update(raw).digest('hex'));
      if (!r) continue;
      const own = worlds.find((x) => x.tenantId === r.tenantId);
      return own ? { ...r, world: own } : null;
    }
    return services.inbound ? services.inbound(prefix, createHash('sha256').update(raw).digest('hex')) : null;
  };

  /**
   * Шаг 219 (P0 владельца): может ли запрос нести большое тело. Только POST точного маршрута — импорт файла и Inbound API — и только
   * при НАСТОЯЩЕМ входе, проверенном тем же механизмом, что у обработчика: токен поставщика или ключ Inbound API. Зовётся HTTP-слоем
   * ДО чтения тела; ответ «нет» — малый предел и 413, а не 48 МиБ в памяти до ответа 401.
   */
  const largeBody: LargeBodyCheck = async (req) => {
    if (req.method !== 'POST') return false;
    const pathname = new URL(req.url, 'http://stand').pathname;
    if (INBOUND_LARGE_ROUTE.test(pathname)) return (await resolveInboundKey(req.authorization)) !== null;
    if (IMPORT_CHECK_ROUTE.test(pathname)) return (await identity.authenticator.authenticate(req.authorization, req.idToken)) !== null;
    return false;
  };

  return Object.assign(async function handle(req: ApiRequest): Promise<ApiResponse> {
    const url = new URL(req.url, 'http://stand');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const jar = cookies(req.cookie);
    const requested = url.searchParams.get('locale');
    // Шаг 87: язык — только язык профиля; немецкий в профиле us — английский, а не немецкий экран без переключателя назад
    const locale: Locale = localeInMarket(market,
      isLocale(requested) ? requested : isLocale(jar[LOCALE_COOKIE]) ? jar[LOCALE_COOKIE] : services.defaultLocale ?? market.locales[0]!);
    // Шаг 69 (K1, K4): в мире тенанта сообщения пересобираются на его языке и в его поясе (ниже, когда мир найден)
    let m = messagesFor(locale);
    let s = m.ui.server;
    const ok = (body: unknown, setCookies?: string[]): ApiResponse => ({ status: 200, body, ...(setCookies ? { setCookies } : {}) });
    const fail = (status: number, code: string, message: string): ApiResponse => ({ status, body: { error: { code, message } } });
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Токен поставщика проверяется при каждом запросе; недействительный токен — как его отсутствие
    const principal: Principal | null = await identity.authenticator.authenticate(req.authorization, req.idToken);
    const sessionView = (l: Locale): SessionView => ({
      user: principal ? { subject: principal.subject, email: principal.email, name: principal.name ?? null } : null, locale: l,
      simulator: identity.simulator
        ? offeredRoles(services.extendedRoles === true).flatMap((role) => STAND_ACCOUNTS.filter((a) => a.role === role)).map((a) => ({ role: a.role, label: m.values[a.role] }))
        : null,
      demoGuest: Boolean(identity.guest),
      oidc: identity.oidc ?? null,
      market: { profile: market.profile, locales: [...market.locales], omnibus: market.omnibus },
      build: services.build ?? null,
    });

    /**
     * Шаг 35 [Р-152]: Inbound API остатков — путь для склада продавца, а не для браузера. Свой ключ, не токен поставщика:
     * `Authorization: Bearer <ключ>`; ключ находится по префиксу и отпечатку ДО контекста тенанта. Неверный ключ — 401 без
     * подробностей. Устаревшее значение (asOf не новее известного) не применяется и называется в ответе.
     */
    /**
     * Ключ Inbound API находится по префиксу и отпечатку ДО контекста тенанта, а мир выбирается по ТЕНАНТУ ключа [Р-31]:
     * миры одной базы находят ключи друг друга, и первый в списке забирал бы чужой (находка 5 ревью шага 35).
     */
    const inboundKeyHolder = () => resolveInboundKey(req.authorization);

    /**
     * Р-157 (шаг 36, OQ-217): источник сообщает «заказ учтён» — резервации этого заказа закрываются сразу. Освобождение
     * по сроку [Р-25] остаётся страховкой: до шага 36 подтверждать резервацию Inbound API было НЕКОМУ, и единственным
     * путём был TTL — товар уже отгружен, а доступный остаток занижен сутки.
     */
    if (parts[0] === 'inbound' && parts[1] === 'v1' && parts[2] === 'orders') {
      if (req.method !== 'POST') return fail(405, 'METHOD', s.method);
      const resolved = await inboundKeyHolder();
      if (!resolved) return fail(401, 'UNAUTHORIZED', s.unauthenticated);
      const refs = Array.isArray(body.orders) ? (body.orders as unknown[]) : null;
      if (!refs || refs.length === 0 || refs.length > INBOUND_ROWS_MAX) return fail(400, 'BAD_ROWS', s.badRequest);
      const parsedRefs: string[] = [];
      for (const r of refs) {
        const x = r as Record<string, unknown>;
        const ref = typeof x.externalOrderRef === 'string' ? x.externalOrderRef.trim() : '';
        if (ref === '') return fail(400, 'BAD_ROWS', s.badRequest);
        parsedRefs.push(ref);
      }
      const outcome = await resolved.world.stock.confirmInboundOrders(resolved.tenantId, resolved.stockSourceId, parsedRefs);
      return ok(outcome);
    }

    if (parts[0] === 'inbound' && parts[1] === 'v1' && parts[2] === 'stock') {
      if (req.method !== 'POST') return fail(405, 'METHOD', s.method);
      const resolved = await inboundKeyHolder();
      if (!resolved) return fail(401, 'UNAUTHORIZED', s.unauthenticated);
      const rows = Array.isArray(body.rows) ? (body.rows as unknown[]) : null;
      if (!rows || rows.length === 0 || rows.length > INBOUND_ROWS_MAX) return fail(400, 'BAD_ROWS', s.badRequest);
      const parsed: Array<{ sku: string; quantity: number; asOf: string }> = [];
      for (const r of rows) {
        const x = r as Record<string, unknown>;
        if (typeof x.sku !== 'string' || x.sku.trim() === '' || !Number.isSafeInteger(x.quantity) || (x.quantity as number) < 0
          || typeof x.asOf !== 'string' || Number.isNaN(Date.parse(x.asOf))) return fail(400, 'BAD_ROWS', s.badRequest);
        parsed.push({ sku: x.sku.trim(), quantity: x.quantity as number, asOf: new Date(x.asOf).toISOString() });
      }
      /**
       * Р-31: тенант приходит с ключом и СВЕРЯЕТСЯ с миром, которому ключ принадлежит. Первая редакция писала в тенанта
       * мира, а найденный тенант не использовала: пока мир на базе один, это совпадало, а на двух первый же мир списка
       * поймал бы чужой ключ (ревью шага 35, находка 5).
       */
      if (resolved.tenantId !== resolved.world.tenantId) return fail(401, 'UNAUTHORIZED', s.unauthenticated);
      const outcome = await resolved.world.stock.inboundStock(resolved.tenantId, resolved.stockSourceId, parsed);
      /**
       * Шаг 59 (ревью шага 58, находка 3): пересчёты тенанта идут по очереди; склад не ждёт очередь дольше INBOUND_RECALC_WAIT_MS — пул
       * остатков консоли общий для всех тенантов. Отказ — 503 с Retry-After; повтор той же присылки придёт устаревшим, поэтому пересчитываются
       * товары ВСЕХ узнанных строк, а не только применённых
       */
      const products = [...new Set(outcome.recognizedProductIds)];
      let propagated = { writes: 0, unchanged: 0 };
      if (products.length > 0 && resolved.world.stockPipeline) {
        try {
          propagated = await resolved.world.stockPipeline.propagate(resolved.tenantId, products, { lockTimeoutMs: INBOUND_RECALC_WAIT_MS });
        } catch (error) {
          if ((error as { code?: string }).code !== '55P03') throw error;
          return { ...fail(503, 'STOCK_RECALCULATION_BUSY', s.busy), retryAfterSeconds: INBOUND_RECALC_RETRY_SECONDS };
        }
      }
      return ok({ applied: outcome.applied, stale: outcome.stale, unknownSkus: outcome.unknownSkus, writes: propagated.writes });
    }

    if (parts[0] !== 'api') return fail(404, 'NOT_FOUND', s.notFound);

    if (parts[1] === 'session') {
      if (req.method === 'GET' && parts.length === 2) return ok(sessionView(locale));
      if (req.method === 'POST' && parts[2] === 'locale') {
        if (!isLocale(body.locale) || !market.locales.includes(body.locale)) return fail(400, 'BAD_LOCALE', s.notFound);
        return ok(sessionView(body.locale), [localeCookie(body.locale)]);
      }
      return fail(404, 'NOT_FOUND', s.notFound);
    }

    /**
     * Р-160: «посмотреть демо». Гостя заводит база и возвращает техническую роль «только чтение» демо-тенанта (GUEST, шаг 98); ответ — такой же токен, как у
     * продавца, потому что дальше гость ходит ТЕМ ЖЕ путём: те же экраны, те же проверки прав, та же роль из членства.
     */
    if (parts[1] === 'demo' && parts[2] === 'guest') {
      if (!identity.guest) return fail(404, 'NOT_FOUND', s.notFound);
      if (req.method !== 'POST') return fail(405, 'METHOD', s.method);
      /**
       * Находка 5 ревью шага 37: маршрут ПУБЛИЧНЫЙ, и каждый вызов — три строки в платформенных таблицах. Без предела
       * это способ писать в базу без учётной записи. Предел — свойство демо, и он назван продавцу словами, а не молча
       * отдаёт 500.
       */
      const issued = await identity.guest.issue().catch((error: unknown) => {
        if ((error as Error).message === 'GUEST_RATE_LIMIT') return null;
        throw error;
      });
      if (!issued) return fail(429, 'DEMO_BUSY', s.demoBusy);
      return ok({ accessToken: issued.accessToken, tokenType: 'Bearer', expiresIn: issued.expiresIn });
    }

    // Имитатор поставщика стенда: токен синтетического пользователя; в работе этого адреса нет
    if (parts[1] === 'stand-issuer' && parts[2] === 'token') {
      if (!identity.simulator) return fail(404, 'NOT_FOUND', s.notFound);
      if (req.method !== 'POST') return fail(405, 'METHOD', s.method);
      const account = STAND_ACCOUNTS.find((a) => a.role === body.role);
      if (!account) return fail(400, 'UNKNOWN_ACCOUNT', s.unknownAccount);
      // Вход без второго фактора — как у продавца, вошедшего одним паролем: так проверяется, что его действительно просят
      const secondFactor = body.secondFactor !== false;
      return ok({ accessToken: identity.simulator.token(account, { secondFactor }), tokenType: 'Bearer', expiresIn: identity.simulator.expiresInSeconds });
    }

    /**
     * Шаг 44 [Р-179]: приём приглашения. Токен проверен поставщиком (подпись, издатель, аудитория, сроки), адрес подтверждён
     * им же и совпадает с адресом приглашения — это сверяет база. Повторный приём и чужое приглашение — отказ базы.
     */
    if (parts[1] === 'invitations' && parts[2] === 'accept') {
      if (req.method !== 'POST') return fail(405, 'METHOD', s.method);
      if (!identity.acceptInvitation) return fail(404, 'NOT_FOUND', s.notFound);
      let verified;
      try {
        verified = await identity.authenticator.identify(req.authorization);
      } catch (error) {
        // Находка 10 ревью шага 45: поставщик не ответил — это не «адрес не подтверждён» и не сбой консоли
        if ((error as { code?: string }).code === 'USERINFO_UNAVAILABLE') return fail(503, 'IDENTITY_PROVIDER_UNAVAILABLE', m.ui.app.invitation.providerUnavailable);
        throw error;
      }
      if (!verified) return fail(401, 'UNAUTHENTICATED', s.unauthenticated);
      const invitation = typeof body.token === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(body.token) ? body.token : null;
      if (!invitation) return fail(400, 'BAD_INVITATION', m.ui.app.invitation.bad);
      try {
        await identity.acceptInvitation(invitation, { issuer: verified.issuer, subject: verified.subject, email: verified.email, emailVerified: verified.emailVerified });
      } catch (error) {
        /**
         * Находка 17 ревью шага 44: отказ — это отказ БАЗЫ (`insufficient_privilege`), а не любая ошибка: сбой базы раньше
         * тоже отвечал «истекло или использовано», и продавец просил новое приглашение, которое не помогло бы. Истёкшее,
         * чужое и уже принятое приглашение по-прежнему выглядят одинаково — кроме неподтверждённого адреса: его продавец
         * исправляет сам, у поставщика, и это надо сказать.
         */
        if ((error as { code?: string }).code !== '42501') throw error;
        const unverified = /has not verified the email/.test((error as Error).message);
        return fail(409, unverified ? 'INVITATION_EMAIL_UNVERIFIED' : 'INVITATION_REFUSED', unverified ? m.ui.app.invitation.unverified : m.ui.app.invitation.refused);
      }
      return ok({ accepted: true, message: m.ui.app.invitation.accepted });
    }

    if (!principal) return fail(401, 'UNAUTHENTICATED', s.unauthenticated);
    if (parts[1] !== 'worlds') return fail(404, 'NOT_FOUND', s.notFound);
    // Р-178: миры запроса — миры стенда и демо плюс миры тенантов пользователя из базы; Р-182: указатель, а не собранные миры
    const tenantIndex = services.tenantWorlds ? await services.tenantWorlds(principal) : null;

    // Роль — из членства при каждом запросе; мира без членства для пользователя нет
    const viewerIn = (live: LiveWorld): Viewer | null => {
      const membership = principal.memberships.find((x) => x.tenantId === live.identityTenantId);
      return membership ? { membershipId: live.membershipAlias(membership.membershipId), role: membership.role } : null;
    };

    if (parts.length === 2) {
      if (req.method !== 'GET') return fail(405, 'METHOD', s.method);
      const visible = marketWorlds.flatMap((live) => {
        const viewer = viewerIn(live);
        return viewer ? [{ live, viewer }] : [];
      });
      /**
       * Р-182: миры тенантов — счётчики всех одним обращением к базе. Роль — из свежих членств, как у миров стенда:
       * запись указателя без членства в списке не появится.
       */
      const tenantSummaries = tenantIndex && tenantIndex.entries.length > 0 ? await tenantIndex.summaries() : new Map();
      const tenantRows = (tenantIndex?.entries ?? []).flatMap((e): WorldSummary[] => {
        const membership = principal.memberships.find((x) => x.tenantId === e.tenantId);
        const c = tenantSummaries.get(e.tenantId);
        if (!membership || !c) return [];
        return [{
          id: e.id, title: e.title, description: '', failures: [], scopes: c.scopes, decisionsLastDay: c.decisionsLastDay,
          interventionsLastWeek: c.interventionsLastWeek, activeStops: c.activeStops, activeHalts: c.activeHalts, role: roleShown(membership.role, m),
          demo: c.demo, awaitingAccess: c.awaitingAccess, euStorefronts: c.euStorefronts, locale: c.locale ? localeInMarket(market, c.locale) : c.locale, timeZone: c.timeZone, landing: 'products',
          canExport: membership.role !== 'GUEST',
        }];
      });
      // Р-154: список миров — счётчики агрегатом, без чтения состояния ни одного мира
      return ok([...await Promise.all(visible.map(async ({ live, viewer }): Promise<WorldSummary> => {
        const [c, accounts, display] = await Promise.all([live.store.worldCounters(live.tenantId, live.clock.iso() as never), live.store.channelAccounts(live.tenantId),
          live.display ? live.display() : Promise.resolve(null)]);
        return {
          // Шаг 64: демо-мир назван на языке интерфейса — клиент из США видел описание посева по-немецки
          // Шаг 91: лёгкий продавец вида преп-центра — демо со своим именем; пометка демо остаётся (Р-151)
          id: live.id, title: c.demo && !live.ownName ? m.ui.app.demoWorldTitle : live.title,
          // Шаг 87: демо профиля us — американский продавец, а не магазин на симуляторе Kaufland с тремя конкурентами
          description: c.demo ? (live.ownName ? (live.clientView ? m.ui.app.demoClientViewDescription : m.ui.app.demoSellerDescription) : market.profile === 'us' ? m.ui.app.demoWorldDescriptionUs : m.ui.app.demoWorldDescription) : live.description,
          failures: live.failures, scopes: c.scopes, decisionsLastDay: c.decisionsLastDay,
          interventionsLastWeek: c.interventionsLastWeek, activeStops: c.activeStops, activeHalts: c.activeHalts, role: roleShown(viewer.role, m),
          // Р-151: демо помечается уже в списке миров; Р-150: сколько каналов ждёт доступа — видно до входа в мир
          demo: c.demo,
          awaitingAccess: accounts.filter((a) => a.authStatus === 'AWAITING_ACCESS').length,
          euStorefronts: c.euStorefronts,
          // Ревью шага 69, находка 5: язык демо — язык гостя, поэтому список его не называет; пояс — называет
          locale: display && !display.followsRequestLocale ? localeInMarket(market, display.locale) : null, timeZone: display?.timeZone ?? null,
          landing: live.landing ?? 'products',
          // Шаг 104 [Р-229]: гость публичного демо не выгружает — заданий у него нет вовсе (страж 0124, Р-160)
          canExport: viewer.role !== 'GUEST',
        };
      })), ...tenantRows]);
    }

    const live = marketWorlds.find((w) => w.id === parts[2]) ?? (await tenantIndex?.open(parts[2]!)) ?? undefined;
    const viewer = live ? viewerIn(live) : null;
    if (!live || !viewer) return fail(404, 'WORLD_NOT_FOUND', s.notFound);
    /**
     * Шаг 69 (K1, K4): мир тенанта говорит на языке ТЕНАНТА, а время показывает в его поясе — агентство с тенантами DE и US видит
     * каждый на его языке. Язык запроса (кука, развёртывание) остаётся у экранов вне мира и у миров сценариев стенда
     */
    const display = live.display ? await live.display() : null;
    if (display) {
      // Ревью шага 69, находка 5: у публичного демо язык — гостя (запроса), пояс — демо
      m = messagesFor(display.followsRequestLocale ? m.locale : localeInMarket(market, display.locale), { timeZone: display.timeZone });
      s = m.ui.server;
    }
    /**
     * Р-149: экран пути читает ТОЛЬКО то, что показывает, — счётчики шагов, аккаунты, сужение и признак демо, — и не ждёт
     * состояния консоли целиком (`live.view` читает все решения тенанта, OQ-214). На раннере CI первый запрос экрана пути
     * демо-тенанта занял 10,98 с при пределе 10: остальные восемь — 0,04–0,09 с. Экран, у которого шесть чисел, не должен
     * зависеть от размера ленты решений.
     */
    /**
     * Шаг 69 (K1, K4): язык и пояс показа тенанта. Читает любой участник, меняет администратор тенанта (MANAGE_TENANT) —
     * административной записью с автором и аудитом. У мира сценария стенда настроек нет — 404
     */
    if (parts[3] === 'settings' && parts[4] === undefined) {
      const store = live.store as unknown as { setTenantDisplay?: (t: string, c: { locale?: Locale; timeZone?: string | null }, a: { userId: string; mfa: boolean }) => Promise<{ status: string }> };
      if (!display || !store.setTenantDisplay) return fail(404, 'NOT_FOUND', s.notFound);
      // Ревью шага 69, находка 13: экран различает «пояс задан» и «пояс по умолчанию» — иначе правка языка делала умолчание явным
      const view = (d: { locale: Locale; timeZone: string; timeZoneSet?: boolean }) =>
        ({ locale: d.locale, timeZone: d.timeZone, timeZoneSet: d.timeZoneSet ?? true, canChange: can(viewer.role, 'MANAGE_TENANT') });
      if (req.method === 'GET') return ok(view(display));
      if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', s.notFound);
      if (!can(viewer.role, 'MANAGE_TENANT')) return fail(403, 'FORBIDDEN', s.forbidden);
      // Шаг 87: язык рабочего пространства — только язык профиля (в us — один английский)
      const nextLocale = body.locale === undefined ? undefined : isLocale(body.locale) && market.locales.includes(body.locale) ? body.locale : null;
      const nextZone = body.timeZone === undefined ? undefined : body.timeZone === null || body.timeZone === '' ? null
        : typeof body.timeZone === 'string' && body.timeZone.length <= 64 ? body.timeZone.trim() : false;
      if (nextLocale === null || nextZone === false) return fail(400, 'BAD_SETTINGS', m.ui.settings.invalid);
      const saved = await store.setTenantDisplay(live.tenantId, { ...(nextLocale ? { locale: nextLocale } : {}), ...(nextZone !== undefined ? { timeZone: nextZone } : {}) },
        { userId: principal!.userId, mfa: hasSecondFactor(principal!.amr) });
      if (saved.status === 'TIME_ZONE_UNKNOWN') return fail(400, 'TIME_ZONE_UNKNOWN', m.ui.settings.timeZoneUnknown);
      if (saved.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
      if (saved.status !== 'SAVED') return fail(400, 'BAD_SETTINGS', m.ui.settings.invalid);
      return ok(view(await live.display!()));
    }
    if (req.method === 'GET' && parts[3] === 'onboarding' && parts[4] === undefined) {
      const offered = services.connect?.(live.id) ?? null;
      const [progress, status, accounts, demo, connections] = await Promise.all([
        live.store.onboardingProgress(live.tenantId), live.store.onboardingStatus(live.tenantId), live.store.channelAccounts(live.tenantId),
        live.store.tenantIsDemo(live.tenantId), offered ? offered.connections(live.tenantId) : Promise.resolve({ accounts: [] as Array<{ authStatus: string; quantityWritesConfirmed: boolean }> }),
      ]);
      // Шаг 96: сколько аккаунтов ждут подтверждения записи количества владельцем [Р-202] — путь тогда ждёт только его решения
      const ownerPending = connections.accounts.filter((a) => a.authStatus === 'ACTIVE' && !a.quantityWritesConfirmed).length;
      // Шаг R7 (решение владельца 2026-12-21): ни одного подтверждения — запись остатков выключена; без подключений число неизвестно
      const writesOn = offered ? connections.accounts.filter((a) => a.authStatus === 'ACTIVE' && a.quantityWritesConfirmed).length : null;
      return ok(onboardingView({ id: live.id, demo, viewer }, progress, status, accounts, m, ownerPending, writesOn));
    }
    /**
     * Шаг 43 [Р-175…Р-177]: подключение каналов. Экран читает только аккаунты и запросы согласия — состояние консоли
     * целиком ему не нужно [Р-154]. Начинает и завершает подключение тот, кто управляет тенантом; гость демо [Р-160] и
     * роли без права управлять пространством получают 403 здесь, а запись без права всё равно отклонит база (страж административной записи).
     */
    if (parts[3] === 'connections') {
      const offered = services.connect?.(live.id) ?? null;
      // Шаг 176 [Р-256]: подключение — витрины каталога каналов тенанта (клиент при «только Amazon US» — amazon.com; демо — профиль целиком)
      const connect = offered ? connectInMarket(offered, await tenantScopeOf(live)) : null;
      const param4 = parts[4] ?? null;
      const t = m.ui.connections;
      if (req.method === 'GET' && param4 === null) {
        /**
         * Шаг 103 [Р-228]: у карточки аккаунта — стратегия по умолчанию для новых предложений: строки умолчаний, активные стратегии (мир без
         * единиц — только справочник стратегий) и доступность на канале тем же правилом, что у превью и импорта стратегий [Р-39]
         */
        const [rows, defaultRows, strategyWorld, sources] = await Promise.all([
          connect ? connect.connections(live.tenantId) : Promise.resolve({ accounts: [], pending: [] }),
          live.store.defaultStrategies(live.tenantId), live.view(viewer, { scopeIds: [] }),
          // Шаг 114: уведомления, дошедшие за сутки, — экран говорит, откуда данные аккаунта Amazon (уведомления или только опрос)
          live.store.notificationSources ? live.store.notificationSources(live.tenantId, live.clock.iso() as never) : Promise.resolve(null),
        ]);
        const defaults: DefaultStrategyInput = {
          rows: defaultRows, strategies: activeStrategyChoices(strategyWorld, m), availability: strategyAvailableOn, canEdit: can(viewer.role, 'MANAGE_PRICING'),
          ...(services.people ? { people: services.people } : {}),
        };
        // Шаг 146 (#34): свежесть данных конкурентов — та же строка, что в строке состояния, тем же моментом
        const fresh = live.store.competitorFreshness ? await live.store.competitorFreshness(live.tenantId) : null;
        const freshness = fresh ? freshnessItems({ now: live.clock.iso(), accounts: await live.store.channelAccounts(live.tenantId), freshness: fresh }, m) : null;
        return ok(connectionsView({ worldId: live.id, role: viewer.role, now: systemClock.now() }, rows, connect ? connect.connectable() : [], m, defaults, sources, freshness));
      }
      /**
       * Шаг 103 [Р-228]: стратегия по умолчанию для новых предложений аккаунта — правом назначать стратегии (владелец и менеджер), без
       * второго фактора: назначение — действие внутри забора (Р-225). Кто задаёт, активна ли версия и даёт ли канал данные — проверяет база;
       * консоль переводит её исход в код HTTP, не переписывая причину [Р-94]
       */
      if (req.method === 'POST' && param4 === 'default-strategy') {
        const d = t.defaultStrategy;
        if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', d.errors.noRight);
        const accountId = typeof body.channelAccountId === 'string' ? body.channelAccountId : null;
        if (!accountId || !live.accounts.some((a) => a.channelAccountId === accountId)) return fail(404, 'ACCOUNT_NOT_FOUND', d.errors.notFound);
        const strategyId = body.strategyId === null ? null : typeof body.strategyId === 'string' && body.strategyId.length > 0 && body.strategyId.length <= 100 ? body.strategyId : undefined;
        if (strategyId === undefined) return fail(400, 'BAD_REQUEST', s.badRequest);
        const result = await live.store.setDefaultStrategy(live.tenantId, accountId, strategyId,
          { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) });
        switch (result.status) {
          case 'SET': {
            const row = (await live.store.defaultStrategies(live.tenantId)).find((x) => x.channelAccountId === accountId);
            return ok({ changeId: result.changeId, message: d.saved(strategyId === null ? d.none : row?.strategyName ?? d.unnamed) });
          }
          case 'FORBIDDEN': return fail(403, 'FORBIDDEN', d.errors.noRight);
          case 'INVALID':
            switch (result.cause) {
              case 'STRATEGY_UNAVAILABLE': {
                const channel = live.accounts.find((a) => a.channelAccountId === accountId)?.channel ?? '';
                const unmet = result.unmet ?? {};
                const words = [...new Set(Object.values(unmet).flat().filter((c) => c !== 'RECONCILIATION_ONLY' && !c.startsWith('AVAILABILITY_')))]
                  .map((c) => (m.values as Record<string, string | undefined>)[c] ?? c).join(', ');
                return fail(409, 'STRATEGY_UNAVAILABLE', d.errors.unavailable(words || ((m.values as Record<string, string | undefined>)[channel] ?? channel)));
              }
              case 'VERSION_NOT_ACTIVE': return fail(409, 'VERSION_NOT_ACTIVE', d.errors.versionNotActive);
              case 'ACCOUNT_DISCONNECTED': return fail(409, 'ACCOUNT_DISCONNECTED', d.errors.disconnected);
              default: return fail(404, result.cause, d.errors.notFound);
            }
        }
      }
      if (req.method !== 'POST' || (param4 !== 'start' && param4 !== 'callback' && param4 !== 'cancel' && param4 !== 'amazon-login' && param4 !== 'other-tools' && param4 !== 'quantity-writes' && param4 !== 'quantity-writes-revoke')) return fail(404, 'NOT_FOUND', s.notFound);
      if (!can(viewer.role, 'MANAGE_TENANT')) return fail(403, 'FORBIDDEN', t.noRight);
      const actor = { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) };
      /**
       * Шаг 60 [Р-202]: внешние писатели канала. Ответ «обновляет ли другой инструмент остатки или цены» и подтверждение записи
       * количества — через хранилище остатков, а не через службу подключения: у мира без OAuth (стенд, файл развёртывания)
       * вопрос тот же. Кто подтверждает (только владелец), что набрано и не противоречит ли ответу — проверяет база; консоль
       * лишь переводит её исход в код HTTP, не переписывая причину [Р-94]. Второй фактор не нужен [Р-202]
       */
      if (param4 === 'other-tools' || param4 === 'quantity-writes' || param4 === 'quantity-writes-revoke') {
        const e = t.errors;
        const accountId = typeof body.channelAccountId === 'string' ? body.channelAccountId : null;
        if (!accountId || !live.accounts.some((a) => a.channelAccountId === accountId)) return fail(404, 'ACCOUNT_NOT_FOUND', e.accountNotFound);
        if (param4 === 'other-tools') {
          if (!live.stock.answerOtherTools) return fail(404, 'NOT_FOUND', s.notFound);
          const answer = OTHER_TOOLS_ANSWERS.find((x) => x === body.answer) ?? null;
          if (!answer) return fail(400, 'BAD_ANSWER', e.badAnswer);
          const answered = await live.stock.answerOtherTools(live.tenantId, accountId, answer, actor);
          if (answered.status === 'ANSWERED') return ok({ answer, message: t.otherTools.answered, warning: answer === 'PRICES' || answer === 'STOCK_AND_PRICES' ? t.otherTools.twoRepricers : null });
          if (answered.status === 'NOT_FOUND') return fail(404, 'ACCOUNT_NOT_FOUND', e.accountNotFound);
          if (answered.status === 'CONFLICT') return fail(409, 'QUANTITY_WRITES_CONFIRMED', e.answerConflictConfirmed);
          return fail(403, 'FORBIDDEN', t.noRight);
        }
        /**
         * Шаг 61 [Р-202]: отзыв — тем же порядком, что выдача: владелец, набранный идентификатор аккаунта, журнал, аудит. Запись количества
         * выключается сразу, неотправленные версии снимаются; ответ называет, сколько выключено и снято
         */
        if (param4 === 'quantity-writes-revoke') {
          if (!live.stock.revokeQuantityWrites) return fail(404, 'NOT_FOUND', s.notFound);
          if (typeof body.typedConfirmation !== 'string' || body.typedConfirmation.length > 256) return fail(400, 'CONFIRMATION_MISMATCH', e.confirmationMismatch);
          const revoked = await live.stock.revokeQuantityWrites(live.tenantId, accountId, body.typedConfirmation, actor);
          switch (revoked.status) {
            case 'REVOKED': return ok({ revoked: true, disabledScopes: revoked.disabledScopes, discardedWrites: revoked.discardedWrites, inFlightWrites: revoked.inFlightWrites,
              message: t.quantityWrites.revoked(revoked.disabledScopes, revoked.discardedWrites, revoked.inFlightWrites) });
            case 'NOT_OWNER': return fail(403, 'NOT_OWNER', e.notOwner);
            case 'FORBIDDEN': return fail(403, 'FORBIDDEN', t.noRight);
            case 'NOT_FOUND': return fail(404, 'ACCOUNT_NOT_FOUND', e.accountNotFound);
            case 'NOT_CONFIRMED': return fail(409, 'NOT_CONFIRMED', e.notConfirmedToRevoke);
            case 'CONFIRMATION_MISMATCH': return fail(400, 'CONFIRMATION_MISMATCH', e.confirmationMismatch);
          }
        }
        if (!live.stock.confirmQuantityWrites) return fail(404, 'NOT_FOUND', s.notFound);
        if (typeof body.typedConfirmation !== 'string' || body.typedConfirmation.length > 256) return fail(400, 'CONFIRMATION_MISMATCH', e.confirmationMismatch);
        const confirmed = await live.stock.confirmQuantityWrites(live.tenantId, accountId, body.typedConfirmation, actor);
        switch (confirmed.status) {
          case 'CONFIRMED': return ok({ confirmed: true, message: t.quantityWrites.confirmed });
          case 'NOT_OWNER': return fail(403, 'NOT_OWNER', e.notOwner);
          case 'FORBIDDEN': return fail(403, 'FORBIDDEN', t.noRight);
          case 'NOT_FOUND': return fail(404, 'ACCOUNT_NOT_FOUND', e.accountNotFound);
          case 'ALREADY_CONFIRMED': return fail(409, 'ALREADY_CONFIRMED', e.alreadyConfirmed);
          case 'CONFIRMATION_MISMATCH': return fail(400, 'CONFIRMATION_MISMATCH', e.confirmationMismatch);
          case 'ANSWER_FIRST': return fail(409, 'ANSWER_FIRST', e.answerFirst);
          case 'OTHER_TOOL_MANAGES_STOCK': return fail(409, 'OTHER_TOOL_MANAGES_STOCK', e.otherToolManagesStock);
        }
      }
      if (!connect) return fail(409, 'CHANNEL_UNAVAILABLE', t.errors.unavailable);
      if (param4 === 'cancel') {
        const id = typeof body.authorizationRequestId === 'string' && /^[0-9a-f-]{36}$/.test(body.authorizationRequestId) ? body.authorizationRequestId : null;
        if (!id) return fail(400, 'BAD_REQUEST', s.badRequest);
        return (await connect.cancel(live.tenantId, id, actor)) ? ok({ cancelled: true }) : fail(409, 'ALREADY_DONE', t.errors.alreadyDone);
      }
      /**
       * Шаг 125 (П6): log-in URI Amazon (website-authorization-workflow, шаги 5–8). SPA пересылает то, что Amazon прислал на
       * `/connect/amazon/login`, и `state` из адреса согласия; ответ — адрес, на который SPA уводит браузер обратно к Amazon
       */
      if (param4 === 'amazon-login') {
        const raw = (body.params ?? {}) as Record<string, unknown>;
        const params: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw).slice(0, 10)) if (typeof v === 'string' && v.length <= 2048) params[k] = v;
        const e = t.errors;
        if (typeof body.state !== 'string' || body.state.length === 0) return fail(409, 'UNKNOWN_STATE', e.loginWithoutConnect);
        const next = await connect.amazonLogin(live.tenantId, { params, state: body.state }, actor);
        switch (next.status) {
          case 'CONTINUE': return ok({ continueUrl: next.continueUrl });
          case 'UNAVAILABLE': return fail(409, 'CHANNEL_UNAVAILABLE', e.unavailable);
          case 'UNKNOWN_STATE': return fail(409, 'UNKNOWN_STATE', e.loginWithoutConnect);
          case 'EXPIRED': return fail(409, 'EXPIRED', e.expired);
          case 'ALREADY_DONE': return fail(409, 'ALREADY_DONE', e.alreadyDone);
          case 'BAD_LOGIN': return fail(400, `LOGIN_${next.reason}`, e.loginRefused);
        }
      }
      if (param4 === 'start') {
        const marketplaces = Array.isArray(body.marketplaces) && body.marketplaces.every((x) => typeof x === 'string') ? body.marketplaces as string[] : null;
        if (typeof body.channel !== 'string' || !marketplaces) return fail(400, 'BAD_REQUEST', s.badRequest);
        const started = await connect.start(live.tenantId, { channel: body.channel, marketplaces }, actor);
        if (started.status === 'UNAVAILABLE') return fail(409, 'CHANNEL_UNAVAILABLE', t.errors.unavailable);
        if (started.status === 'BAD_MARKETPLACES') return fail(400, 'BAD_MARKETPLACES', t.errors.badMarketplaces);
        if (started.status === 'IDENTITY_UNKNOWN') return fail(409, 'IDENTITY_UNKNOWN', t.errors.identityUnknown);
        return ok({ consentUrl: started.consentUrl, expiresAt: started.expiresAt });
      }
      // Параметры возврата — строками и не больше десятка: SPA пересылает их из адреса, по которому канал вернул браузер
      const raw = (body.params ?? {}) as Record<string, unknown>;
      const params: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw).slice(0, 10)) if (typeof v === 'string' && v.length <= 2048) params[k] = v;
      const outcome = await connect.callback(live.tenantId, params, actor);
      const e = t.errors;
      if (outcome.status === 'CONNECTED') return ok({ channelAccountId: outcome.channelAccountId, reconnected: outcome.reconnected, message: e.connected(outcome.reconnected) });
      if (outcome.status === 'DENIED') return fail(409, 'DENIED', e.denied);
      if (outcome.status === 'EXPIRED') return fail(409, 'EXPIRED', e.expired);
      if (outcome.status === 'ALREADY_DONE') return fail(409, 'ALREADY_DONE', e.alreadyDone);
      if (outcome.status === 'EXCHANGE_FAILED') return fail(502, `EXCHANGE_${outcome.failure}`, e.exchange);
      if (outcome.status === 'SELLER_TAKEN') return fail(409, 'SELLER_TAKEN', e.sellerTaken);
      if (outcome.status === 'IDENTITY_UNKNOWN') return fail(409, 'IDENTITY_UNKNOWN', t.errors.identityUnknown);
      if (outcome.status === 'MFA_REQUIRED') return fail(403, 'MFA_REQUIRED', e.mfa);
      return fail(400, outcome.status, e.unknownState);
    }

    /**
     * Шаги 66–67 (OQ-248): экран не грузит каталог целиком. На 50 000 предложений состояние каталога — 41,5 МБ памяти сервера и 4,4–6,4 с
     * на КАЖДЫЙ запрос экрана, хотя экран показывает 50 строк. Каждый экран называет единицы, которые покажет (страницу, найденные,
     * примеры, единицы отчёта), и спрашивает базу о каталоге целиком только то, что ему нужно (`consoleCatalogFacts`): число и первые
     * предложения, поиск, использование стратегий, влияние остановки, ценообразование канала. Хранилищу в памяти (миры сценариев) это не
     * нужно — его каталог мал. Тест равенства (`fullCatalogScreens`) строит те же экраны из каталога целиком и сравнивает ответы
     */
    const targeted = !services.fullCatalogScreens && live.store.consoleCatalogFacts && live.store.consoleCatalogPage ? live.store : null;
    /**
     * Мир из названных единиц. Номер из запроса может быть любой строкой: единицу неверной формы хранилище не находит (а не роняет
     * приведением типа), и экран отвечает тем же «не найдено», что и с каталогом целиком
     */
    const load = async (scopeIds: ReadonlyArray<unknown> | null, extra: { catalogPage?: ConsoleCatalogPage | null; facts?: ConsoleCatalogFacts | null } = {}): Promise<StandWorld> => {
      const ids = targeted && scopeIds ? [...new Set(scopeIds.filter((x): x is string => typeof x === 'string' && x !== ''))] : null;
      const w = await live.view(viewer, ids ? { scopeIds: ids } : undefined);
      /**
       * Р-151: признак демо — из БАЗЫ (`tenant.demo` в состоянии консоли), а не из настройки стенда. Первая редакция брала его
       * из поля, выставленного руками, и столбец базы не читал никто: забытая настройка сняла бы метку молча (ревью шага 34,
       * находка 4).
       */
      w.demo = w.state.demo;
      /**
       * Шаг 196.2 (D-05): у пространства два аккаунта одного канала — экраны называют, какой из них, как Channels (имя аккаунта или его
       * идентификатор в канале). Имена — из базы и только в этом случае: у остальных пространств ни одного лишнего запроса
       */
      if (w.accounts.some((a, i) => w.accounts.findIndex((b) => b.channel === a.channel) !== i)) {
        const names = new Map((await live.store.channelAccounts(live.tenantId)).map((a) => [a.channelAccountId, a.displayName ?? a.externalAccountId ?? null] as const));
        w.accounts = w.accounts.map((a) => ({ ...a, name: names.get(a.channelAccountId) ?? null }));
      }
      if (services.people) w.people = services.people;
      if (targeted && extra.catalogPage) w.catalogPage = extra.catalogPage;
      if (targeted && extra.facts) w.catalogFacts = extra.facts;
      return w;
    };
    const facts = (query: ConsoleCatalogFactsQuery): Promise<ConsoleCatalogFacts | null> => targeted ? targeted.consoleCatalogFacts!(live.tenantId, query) : Promise.resolve(null);
    /** Шаг 146 (#34): строка состояния — одна функция у её маршрута и у Daily Overview (шаг 171): те же числа тем же расчётом */
    const statusLine = async () => {
      const now = live.clock.iso();
      const [world, accounts, freshness, f] = await Promise.all([
        load([]), live.store.channelAccounts(live.tenantId),
        live.store.competitorFreshness ? live.store.competitorFreshness(live.tenantId) : Promise.resolve(null),
        facts({ attention: { now: now as never } }),
      ]);
      const stops = statusStops(world, m);
      return statusLineView({
        worldId: live.id, now, accounts, tenantStop: stops.tenant, activeStops: stops.active, freshness,
        // Без базы мир — каталог целиком (`load` без списка единиц)
        attention: f?.attention ?? attentionCounts(targeted ? await load(null) : world, m),
      }, m);
    };
    /** Шаг 170 (#35): чеклист готовности к бою — одна функция у его маршрута и у Overview (шаг R2): те же пункты тем же расчётом */
    const readinessNow = async () => {
      const now = live.clock.iso();
      const offered = services.connect?.(live.id) ?? null;
      const [accounts, freshness, f, shadowPage, connections] = await Promise.all([
        live.store.channelAccounts(live.tenantId),
        live.store.competitorFreshness ? live.store.competitorFreshness(live.tenantId) : Promise.resolve(null),
        facts({ readiness: { now: now as never } }),
        // Шаг 173: только свойства витрин и закрытая база — без сводки недели; у тени без лёгкого чтения — страница тени, как прежде
        live.shadow ? (live.shadow.readinessInputs ? live.shadow.readinessInputs(live.tenantId) : live.shadow.shadowPage(live.tenantId, now, { offset: 0, limit: 1 })) : Promise.resolve(null),
        offered ? offered.connections(live.tenantId) : Promise.resolve(null),
      ]);
      const answers = connections ? new Map(connections.accounts.map((c) => [c.channelAccountId, c.otherTools] as const)) : null;
      return readinessView({
        worldId: live.id, now,
        accounts: accounts.map((a) => ({ channelAccountId: a.channelAccountId, channel: a.channel, marketplaces: a.marketplaces, authStatus: a.authStatus, writeMode: a.writeMode,
          ...(answers ? { otherTools: answers.get(a.channelAccountId) ?? null } : {}) })),
        facts: f?.readiness ?? readinessFactsOf(await load(null), m),
        properties: shadowPage?.properties ?? [], liveWritesRefused: shadowPage?.liveWritesRefused === true, freshness,
        viewer: { canSwitch: holdsOwnerActions(viewer.role), secondFactor: hasSecondFactor(principal.amr) },
      }, m);
    };
    const catalogPageFor = (query: ListQuery): Promise<ConsoleCatalogPage | null> =>
      targeted ? targeted.consoleCatalogPage!(live.tenantId, live.clock.iso() as never, query) : Promise.resolve(null);
    /**
     * Шаг 105 [Р-230]: что канал каждого аккаунта говорит о конкурентах — из описания канала, тем же правилом, что страница Competition:
     * основной источник есть (иначе — «нет данных», eBay) и называет ли он держателя Buy Box (Amazon — нет, A-29)
     */
    /**
     * Шаг 148 (#27): режимы записи аккаунтов мира [Р-169] — у мира тенанта из строк аккаунтов, прочитанных при открытии (ноль
     * обращений; клик агентства держит их число, Р-182), у мира стенда без режима в аккаунтах — запросом хранилища
     */
    const writeModesOf = async (): Promise<Map<string, 'SHADOW' | 'LIVE'>> => {
      const known = live.accounts.every((a) => a.writeMode !== undefined);
      const rows = known ? live.accounts.map((a) => ({ channelAccountId: a.channelAccountId, writeMode: a.writeMode! })) : await live.store.channelAccounts(live.tenantId);
      return new Map(rows.map((a) => [a.channelAccountId, a.writeMode] as const));
    };
    const accountCompetitors = (): Record<string, AccountCompetitorInfo> => Object.fromEntries(live.accounts.map((a) => {
      const primary = (descriptorOf(a.channel).competitorSources ?? []).filter((x) => x.availability !== 'UNAVAILABLE' && x.role === 'PRIMARY');
      const all = (descriptorOf(a.channel).competitorSources ?? []).filter((x) => x.availability !== 'UNAVAILABLE');
      // Шаг 109 [Р-235]: доля Buy Box считается и там, где держателя называет сверка долями просмотров (Amazon)
      return [a.channelAccountId, { channel: a.channel, data: primary.length > 0, named: primary.some((x) => x.hasBuyboxWinner), shares: shareNamedBy(all) }];
    }));
    /** Окно доли Buy Box в колонке — те же 7 дней, что у страницы Competition по умолчанию */
    const shareRange = () => periodRange(OFFER_SHARE_PERIOD, live.clock.iso(), display?.timeZone ?? null, BUYBOX_SHARE_KEEP_DAYS);
    /** Фильтр и порядок Offers из адреса: витрина «аккаунт|витрина», держатель, поиск, колонка и сторона; неизвестное — null (400) */
    const parseOfferQuery = (params: URLSearchParams): (OfferQuery & { storefrontValue: string | null; bb: boolean }) | null => {
      const storefront = params.get('storefront') ?? '';
      const holder = params.get('holder');
      // Шаг 118: автоцена включена или выключена
      const pricing = params.get('pricing');
      // Шаг 146 (#34): «требует внимания» — любая причина или одна
      const attention = params.get('attention');
      // Шаг 170 (#35): чего не хватает для включения — стратегии или границ
      const setup = params.get('setup');
      // Шаг 171 (#34): финансовые исключения
      const money = params.get('money');
      const q = (params.get('q') ?? '').trim();
      const sort = params.get('sort');
      const dir = params.get('dir');
      const bb = params.get('bb');
      if (q.length > 100 || (holder !== null && !(OFFER_HOLDER_FILTERS as readonly string[]).includes(holder)) || (pricing !== null && !(OFFER_PRICING_FILTERS as readonly string[]).includes(pricing)) || (sort !== null && !(OFFER_SORT_KEYS as readonly string[]).includes(sort))
        || (attention !== null && !(ATTENTION_FILTERS as readonly string[]).includes(attention))
        || (setup !== null && !(OFFER_SETUP_FILTERS as readonly string[]).includes(setup))
        || (money !== null && !(OFFER_MONEY_FILTERS as readonly string[]).includes(money))
        || (dir !== null && dir !== 'asc' && dir !== 'desc') || (bb !== null && bb !== '1')) return null;
      const [acc, mk] = storefront.split('|');
      const sf = storefront === '' ? null : acc && mk && live.accounts.some((a) => a.channelAccountId === acc && a.marketplaces.includes(mk)) ? { channelAccountId: acc, marketplace: mk } : undefined;
      if (sf === undefined) return null;
      return { storefront: sf, storefrontValue: sf ? storefront : null, pricing: pricing as OfferPricingFilterValue | null, attention: attention as AttentionFilter | null, setup: setup as OfferSetupFilter | null, money: money as OfferMoneyFilter | null, holder: holder as OfferQuery['holder'], q: q.toLowerCase(),
        sort: sort ? { key: sort as NonNullable<OfferQuery['sort']>['key'], dir: (dir ?? 'asc') as 'asc' | 'desc' } : null, bb: bb === '1' };
    };
    const offerDeps = () => ({ store: live.store, tenantId: live.tenantId, now: live.clock.iso(), useDatabase: targeted !== null, world: () => load(null), m,
      accounts: accountCompetitors(), shareRange: shareRange() });
    /** Шаг 177 (#39): фильтр экрана Offers — один у списка товаров, списка границ и «все подходящие» выбора */
    const offerFilterOf = (oq: NonNullable<ReturnType<typeof parseOfferQuery>>) => ({ storefront: oq.storefrontValue, pricing: oq.pricing ?? null, attention: oq.attention ?? null,
      setup: oq.setup ?? null, money: oq.money ?? null, holder: oq.holder, q: oq.q });
    /** Все предложения под фильтром — той же выборкой, что экран Offers (база = правило экрана); неверный фильтр — null */
    const matchingIds = async (params: OfferFilterParams): Promise<string[] | null> => {
      const oq = parseOfferQuery(new URLSearchParams(params));
      if (!oq) return null;
      return (await selectOffers(offerDeps(), oq, { offset: 0, limit: MAX_SCOPES })).scopeIds;
    };
    /**
     * Шаг 177 (уточнение Р-140): выбор целиком — подходящие под фильтры-бейджи, затем отмеченные вручную, без снятых. Отмеченные — только
     * существующие предложения каталога: число выбранного не врёт из-за устаревшей отметки
     */
    const expandSelection = async (sel: OfferSelection): Promise<string[] | null> => {
      const out = new Set<string>();
      for (const f of sel.matches) {
        const ids = await matchingIds(f);
        if (!ids) return null;
        for (const id of ids) out.add(id);
      }
      if (sel.ids.length > 0) for (const sc of (await load(sel.ids)).state.scopes) if (sel.ids.includes(sc.writeScopeId)) out.add(sc.writeScopeId);
      for (const id of sel.except) out.delete(id);
      return [...out];
    };
    /**
     * Поиск предложения по подписи экрана, SKU, ключу канала и EAN. Шаг 67 (OQ-248): в базе — по тем же полям и той же подписи
     * (`unitLabel` шаблоном, имя канала аккаунта), первые `limit` в порядке каталога; мир в памяти — тем же правилом по каталогу.
     * Шаг 96 (Б11): им же журнал цен фильтрует таблицу по мере ввода
     */
    const searchOffers = async (q: string, limit: number): Promise<{ ids: string[]; total: number }> => {
      if (targeted) {
        const channelNames = Object.fromEntries(live.accounts.map((a) => [a.channel, m.values[a.channel as keyof typeof m.values] ?? a.channel]));
        const unknownChannel = m.values['UNKNOWN_CHANNEL' as keyof typeof m.values] ?? 'UNKNOWN_CHANNEL';
        // Шаг 68 (K10): витрина словами — правило подписи экрана (`storefrontName`) повторяет база, словарь витрин — целиком (ревью, находка 6)
        const found = (await facts({ search: { q, limit, labelTemplate: m.ui.common.unitLabel('{p}', '{s}'), marketplaceWords: m.ui.connections.marketplaces, channelNames, unknownChannel } }))!.search!;
        return { ids: [...found.ids], total: found.total };
      }
      const world = await load(null);
      const matches = world.state.scopes.filter((sc) => {
        if (q === '') return true;
        const unit = unitOf(world, sc, m);
        return [unit.label, sc.externalUnitId, sc.channelProductRef, sc.gtin ?? ''].some((v) => String(v).toLowerCase().includes(q));
      });
      return { ids: matches.slice(0, limit).map((sc) => sc.writeScopeId), total: matches.length };
    };
    /**
     * Шаг 102 [Р-227]: страница пола одного предложения — с режимом распродажи: журнал режима с именами, остаток товара для «общего
     * убытка» и «вернётся к полу примерно за N шагов (~X минут)» — арифметикой лестницы движка и периодом планового пересчёта канала
     */
    const boundsPage = async (writeScopeId: string) => {
      const w = await load([writeScopeId]);
      const scope = scopeById(w, writeScopeId);
      if (!scope) return null;
      const stockPieces = async (): Promise<number | null> => {
        if (!scope.sku) return null;
        try {
          const page = await live.stock.stockPage(w.tenantId, { offset: 0, limit: 20, search: scope.sku });
          const row = page.items.find((i) => i.productId === scope.productId);
          // Шаг 223: источник о товаре молчит и канал остатком не управляет — сколько штук, неизвестно
          if (!row || (row.available === null && (row.channelManaged ?? []).length === 0)) return null;
          return (row.available ?? 0) + (row.channelManaged ?? []).reduce((sum, c) => sum + c.quantity, 0);
        } catch {
          return null;
        }
      };
      const [state, pieces, writeModes] = await Promise.all([live.store.clearanceOf(w.tenantId, writeScopeId), stockPieces(), writeModesOf()]);
      const computed = effectiveFloor({ ...scope, clearance: null }, w).minor;
      const paceMinutes = Math.round((descriptorOf(channelOf(w, scope.channelAccountId)).scheduledRecomputeSeconds ?? DEFAULT_SCHEDULED_RECOMPUTE_SECONDS) / 60);
      const steps = computed !== null && scope.currentPriceMinor !== null ? ladderSteps(scope.currentPriceMinor, computed, scope.maxStepChangeBp ?? null) : 0;
      return boundsView(w, writeScopeId, m, {
        clearance: state, stockPieces: pieces, returnSteps: { steps, minutes: steps * paceMinutes }, canManage: can(viewer.role, 'MANAGE_PRICING'), people: w.people,
        // Шаг 149 (#27): статус наверху страницы — тот же, что на Offers, с тенью
        writeMode: writeModes.get(scope.channelAccountId) ?? null,
      });
    };
    /** Единицы среза вмешательств: решения, намерения, снятые записи — отчёты отклонённых и опасных изменений */
    const sliceScopeIds = (slice: InterventionSlice) => [...slice.decisions, ...slice.intents, ...slice.endedWrites].map((x) => x.writeScopeId);
    const screen = parts[3];
    const param = parts[4] ?? null;
    /** Экраны, которые отдают и маршруты записи (ответ после действия) — одним построителем */
    const strategiesScreen = async (canEdit: boolean, query?: ListQuery, oq?: NonNullable<ReturnType<typeof parseOfferQuery>>) => {
      // Шаг 178 (#39): фильтры и поиск Offers у списка назначения — по всему каталогу той же выборкой сервера
      const filtered = oq ? filterActive(offerFilterOf(oq)) : false;
      const [page, f, defaults] = await Promise.all([
        filtered ? selectOffers(offerDeps(), oq!, listQuery(query)) : catalogPageFor(listQuery(query)),
        facts({ first: 1, strategyUsage: { examples: STRATEGY_SCOPE_EXAMPLES }, channelPricing: { limit: CHANNEL_PRICING_SHOWN } }),
        // Шаг 103 [Р-228]: карточка стратегии называет аккаунты, для которых она — умолчание новых предложений
        live.store.defaultStrategies(live.tenantId),
      ]);
      const world = await load(page && f ? [...page.scopeIds, ...f.firstIds, ...(f.strategyUsage ?? []).flatMap((u) => u.exampleIds)] : null, { catalogPage: page, facts: f });
      world.defaultStrategies = defaults;
      if (filtered && page) world.catalogPage = page;
      return { ...strategiesView(world, m, canEdit, query), filters: { storefronts: storefrontChoices(world, m) }, matched: filtered && page ? page.matched : null,
        catalogTotal: page ? page.total : world.state.scopes.length };
    };
    /**
     * Шаг 104 [Р-229]: журнал аудита — за период и страницей (по умолчанию — 30 дней, первая страница); прежде — последние 200 без листания.
     * Ответы действий (остановка, снятия) показывают первую страницу периода по умолчанию
     */
    const stopScreen = async (audit: { period: Period; query: ListQuery } = { period: { preset: '30d' }, query: { offset: 0, limit: LIST_PAGE_DEFAULT } }) => {
      const world = await load([], { facts: await facts({ stopImpact: true }) });
      const range = periodRange(audit.period, live.clock.iso(), display?.timeZone ?? null, AUDIT_KEEP_DAYS);
      const window = { since: range.since as never, ...upperOf(audit.period, range) };
      const probe = await live.store.auditPage(world.tenantId, { ...window, offset: 0, limit: 1 });
      const clamped = { ...audit.query, offset: clampOffset(audit.query, probe.total) };
      const page = await live.store.auditPage(world.tenantId, { ...window, ...clamped });
      // Трек R, R5: строка состояния называет тень — режимы аккаунтов тем же путём, что у Offers (шаг 148)
      return { ...stopView(world, page.items, m, await writeModesOf()), auditPage: pageInfo(clamped, page.total, m) };
    };
    const complianceScreen = async (query?: ListQuery) => {
      const [announcements, page, f] = await Promise.all([live.store.discountAnnouncements(live.tenantId), catalogPageFor(listQuery(query)), facts({ first: OFFER_CHOICES })]);
      const world = await load(page && f ? [...announcements.map((x) => x.writeScopeId), ...page.scopeIds, ...f.firstIds] : null, { catalogPage: page, facts: f });
      return compliance(live, world, m, query, announcements);
    };
    if (req.method === 'GET') {
      switch (screen) {
        /**
         * Шаг 41 [Р-169…Р-171]: теневой режим. Сводку считает база агрегатом [Р-154], список удержанных записей идёт
         * страницей. У мира сценария в памяти режима нет — честный 404 вместо выдуманных чисел.
         */
        case 'shadow': {
          if (param !== null) return fail(404, 'NOT_FOUND', s.notFound);
          if (!live.shadow) return fail(404, 'NOT_FOUND', s.notFound);
          const world = await load([]);
          const query = parseListQuery(url.searchParams);
          if (!query) return fail(400, 'BAD_PAGE', s.badRequest);
          /**
           * Находка 3 ревью шага 41: окно отчёта выбирается из НАЗВАННЫХ вариантов, а не приходит свободным числом —
           * иначе «дней = 100000» прошло бы до запроса и прочитало всю историю тенанта [Р-154].
           */
          // Шаг 96: период — пресет или свой диапазон дат в поясе пространства; прежнее `days=7|30` по-прежнему понимается
          const period = periodOf(url.searchParams, { '7': '7d', '30': '30d' });
          if (period === null) return fail(400, 'BAD_PAGE', s.badRequest);
          const now = live.clock.iso();
          const range = periodRange(period, now, display?.timeZone ?? null, HOT_DECISIONS_DAYS);
          const window = { since: range.since as never, ...upperOf(period, range) };
          const probe = await live.shadow.shadowPage(world.tenantId, now, { offset: 0, limit: 1, ...window });
          const clamped = { ...query, offset: clampOffset(query, probe.total) };
          const page = await live.shadow.shadowPage(world.tenantId, now, { ...clamped, ...window });
          return ok(shadowView(world, page, clamped, m, period, range, display?.timeZone ?? null));
        }
        /**
         * Шаг 99 [Р-224, D]: история импортов одного вида — журнал базы, новые первыми; видна на странице импорта. Читать её может любой
         * участник: она называет файлы и числа, а не значения
         */
        case 'imports': {
          if (param !== null) return fail(404, 'NOT_FOUND', s.notFound);
          const kind = IMPORT_KIND_LIST.find((k) => k === url.searchParams.get('kind'));
          if (!kind) return fail(400, 'BAD_REQUEST', s.badRequest);
          // Шаг 104 [Р-229]: за период и страницей (по умолчанию — 30 дней); прежде — последние 20 без листания (отложенное шага 99 закрыто)
          const period = parsePeriod(url.searchParams);
          const query = parseListQuery(url.searchParams);
          if (period === null || !query) return fail(400, 'BAD_PERIOD', s.badRequest);
          const chosen = period ?? { preset: '30d' as const };
          const range = periodRange(chosen, live.clock.iso(), display?.timeZone ?? null, IMPORTS_KEEP_DAYS);
          const window = { kind, since: range.since as never, ...upperOf(chosen, range) };
          const world = await load([]);
          const probe = await live.store.importRunsPage(world.tenantId, { ...window, offset: 0, limit: 1 });
          const clamped = { ...query, offset: clampOffset(query, probe.total) };
          const page = await live.store.importRunsPage(world.tenantId, { ...window, ...clamped });
          return ok({ ...importHistoryView(kind, page.items, world, m), page: pageInfo(clamped, page.total, m) });
        }
        // Шаг 35 [Р-153]: остатки — страницей по товарам, сводка агрегатом, расхождения — отдельным списком
        case 'stock': {
          const world = await load([]);
          if (param === 'divergences') return ok(stockDivergencesView(world, await live.stock.stockDivergences(world.tenantId, 200), m));
          // Шаг 59 [Р-199]: возвраты — ждущие решения человека первыми; у хранилища без возвратов маршрута нет
          if (param === 'returns') {
            if (!live.stock.listReturns) return fail(404, 'NOT_FOUND', s.notFound);
            return ok(stockReturnsView(world, await live.stock.listReturns(world.tenantId, RETURNS_LIST_LIMIT), m));
          }
          if (param !== null) return fail(404, 'NOT_FOUND', s.notFound);
          const query = parseListQuery(url.searchParams);
          if (!query) return fail(400, 'BAD_PAGE', s.badRequest);
          // Шаг 69 (K8): поиск по названию или SKU и фильтр «с резервациями»; неверный параметр — отказ, а не молчаливое «всё»
          const search = (url.searchParams.get('q') ?? '').trim();
          const reservedParam = url.searchParams.get('reserved');
          if (search.length > 100 || (reservedParam !== null && reservedParam !== '1')) return fail(400, 'BAD_PAGE', s.badRequest);
          // Шаг 159 (#26): канал предложения (из каналов аккаунтов мира), «требует внимания», порядок; неверное — отказ, а не «всё»
          const stockExtra = stockFilterOf(url.searchParams, world.accounts.map((a) => a.channel));
          if (!stockExtra) return fail(400, 'BAD_PAGE', s.badRequest);
          const filter = { search: search === '' ? null : search, withReservations: reservedParam === '1', ...stockExtra };
          // Смещение за концом подтягивается ДО выборки — иначе подпись «151–200 из 200» стоит над пустой таблицей
          const probe = await live.stock.stockPage(world.tenantId, { offset: 0, limit: 1, ...filter });
          const clamped = { ...query, offset: clampOffset(query, probe.total) };
          const [page, sources] = await Promise.all([live.stock.stockPage(world.tenantId, { ...clamped, ...filter }), live.stock.stockSources(world.tenantId)]);
          return ok(stockView(world, page, clamped, sources, m, filter));
        }
        /**
         * Шаг 146 (#34, ярус 1): строка состояния — режим цен, действующие остановки (ровно те, что Stop pricing показывает действующими),
         * свежесть данных конкурентов по аккаунту и «требует внимания». Итоги причин на PostgreSQL считает база теми же фрагментами, что
         * фильтр Offers; без базы — правило экрана по каталогу целиком
         */
        case 'status': {
          if (param !== null) return fail(404, 'NOT_FOUND', s.notFound);
          return ok(await statusLine());
        }
        /**
         * Шаг 171 (#34, ярус 2): Daily Overview — строка состояния, решения окна по причине (тем же правилом, что фильтр причины журнала),
         * опасные предложения отчёта Protections того же периода и финансовые исключения (на PostgreSQL — фактами базы, без неё — правилом
         * экрана). Окно — последние 24 часа (отметка визита — шаг 172)
         */
        case 'overview': {
          if (param !== null) return fail(404, 'NOT_FOUND', s.notFound);
          /**
           * Шаг R2 (трек R): окно — выбранный период Today / 24 hours / 7 days (по умолчанию неделя, как в эталоне); иное — 400. Визит (0237) —
           * вторая строка: строки журнала решений от прошлого визита (не глубже хранения решений); прошлого визита нет или визит не записался
           * (роль без права видеть цены) — второй строки нет. Каждое число — тем же источником, что выборка его ссылки
           */
          const preset = url.searchParams.get('period') ?? '7d';
          if (!(OVERVIEW_PERIODS as readonly string[]).includes(preset)) return fail(400, 'BAD_PERIOD', s.badRequest);
          const period = { preset: preset as OverviewPeriod };
          const now = live.clock.iso();
          const range = periodRange(period, now, display?.timeZone ?? null, HOT_DECISIONS_DAYS);
          const visit = live.store.overviewVisit
            ? await live.store.overviewVisit(live.tenantId, { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) }, now as never)
              .catch(() => ({ previous: null }))
            : { previous: null };
          const earliest = new Date(Date.parse(now) - HOT_DECISIONS_DAYS * 86_400_000).toISOString();
          const visitSince = visit.previous ? (visit.previous < earliest ? earliest : visit.previous) : null;
          const [status, causes, slice, f, checks, feed, readiness, sinceVisit] = await Promise.all([
            // Журналы по ссылкам — окно пресета открыто сверху (`upperOf`, шаг 96); Protections — закрыто «сейчас», как у её маршрута
            statusLine(), live.store.decisionCauses(live.tenantId, range.since as never),
            live.store.interventions(live.tenantId, range.since as never, range.until as never), facts({ money: { now: live.clock.iso() as never } }),
            live.store.priceChecks(live.tenantId, range.since as never),
            live.store.feedPage(live.tenantId, now as never, { since: range.since as never, offset: 0, limit: 0 }),
            readinessNow(),
            visitSince ? live.store.decisionCauses(live.tenantId, visitSince as never) : Promise.resolve(null),
          ]);
          // Удержания пола и опасные предложения — отчёт Protections того же периода (ссылка карточки ведёт туда же)
          const report = dangerousReport(await load(sliceScopeIds(slice)), slice, range, periodPhrase(period, m), m);
          return ok(overviewView({
            worldId: live.id, period, now, timeZone: display?.timeZone ?? null, range: { since: range.since, until: range.until },
            visit: visitSince && sinceVisit ? { since: visitSince, decisions: sinceVisit.reduce((n, c) => n + c.decisions, 0) } : null,
            status, checks, feed: feed.counts, floor: report.floorHolds, causes, dangerous: report.count, readiness,
            money: f?.money ?? moneyCounts(await load(null)),
          }, m));
        }
        /**
         * Шаг 170 (#35): чеклист готовности к бою — один ответ у блока Shadow mode и у формы перевода. «Нельзя» — правила стража журнала режимов
         * (закрытая база и свойства витрин — из страницы тени, рамки Amazon — функция стража), доступ, роль и второй фактор зрителя; «не стоит» —
         * числа выборок Offers: на PostgreSQL — фактами базы теми же фрагментами, без неё — правилом экрана по каталогу
         */
        case 'readiness': {
          if (param !== null) return fail(404, 'NOT_FOUND', s.notFound);
          return ok(await readinessNow());
        }
        case 'products': {
          const query = parseListQuery(url.searchParams);
          const oq = parseOfferQuery(url.searchParams);
          if (!query || !oq) return fail(400, 'BAD_PAGE', s.badRequest);
          // Шаг 105 [Р-230]: фильтр строки и сортировка по колонке Buy Box — выборкой по всему каталогу (база или правило экрана)
          const filter = { storefront: oq.storefrontValue, pricing: oq.pricing ?? null, attention: oq.attention ?? null, setup: oq.setup ?? null, money: oq.money ?? null, holder: oq.holder, q: oq.q };
          const deps = offerDeps();
          const catalog = filterActive(filter) || oq.sort ? await selectOffers(deps, oq, query) : await catalogPageFor(query);
          const world = await load(catalog ? catalog.scopeIds : null, { catalogPage: catalog });
          // Р-154: статистика решений — только для показанных строк, по индексу единицы
          const shown = catalog ? catalog.scopeIds : productPage(world, m, query).shown.map((x) => x.writeScopeId);
          // Колонки Buy Box — только включённые: снимок и отрезки показанных строк одним обращением, правило страницы Competition
          const buybox = oq.bb ? buyboxCellsOf(world, await live.store.competitionData(world.tenantId, shown, deps.shareRange.since as never, deps.shareRange.until as never), deps, shown) : null;
          // Шаг 148 (#27, UX-03): режим аккаунта — «On» только в бою, в тени — «On · shadow mode»
          const writeModes = await writeModesOf();
          return ok(productList(world, m, query, await live.store.scopeDecisionStats(world.tenantId, shown), catalog ?? undefined, { filter, sort: oq.sort, buybox, writeModes }));
        }
        case 'decisions': {
          if (param === null) {
            // Р-154: страницу и итог отдаёт база; смещение за концом подтягивается к последней странице теми же правилами
            const query = parseListQuery(url.searchParams);
            if (!query) return fail(400, 'BAD_PAGE', s.badRequest);
            const scopeFilter = url.searchParams.get('writeScopeId');
            // Предложение фильтра есть в каталоге — до запроса страницы, как и раньше; шаг 67: по миру одной его единицы
            if (scopeFilter && !scopeById(await load([scopeFilter]), scopeFilter)) return fail(400, 'BAD_PAGE', s.badRequest);
            /**
             * Шаг 96 (вариант шага 95 принят): у решений — период и группа исхода. Без периода в адресе — все решения буфера, как
             * раньше (прогоны и прежние вызовы); экран период шлёт всегда
             */
            const period = parsePeriod(url.searchParams);
            const outcomeParam = url.searchParams.get('outcome');
            // Шаг 171 (#34): причина решения — группа карточки «What changed» Daily Overview
            const causeParam = url.searchParams.get('cause');
            const searchText = (url.searchParams.get('q') ?? '').trim().toLowerCase();
            if (period === null || searchText.length > 100 || (outcomeParam !== null && !(outcomeParam in DECISION_OUTCOME_GROUPS))
              || (causeParam !== null && !(DECISION_CAUSES as readonly string[]).includes(causeParam))) return fail(400, 'BAD_PAGE', s.badRequest);
            // Шаг 96 (Б11): поиск по мере ввода фильтрует список — найденными предложениями, как у журнала записей
            const decisionSearch = searchText === '' ? null : await searchOffers(searchText, SEARCH_FILTER_LIMIT);
            const range = period ? periodRange(period, live.clock.iso(), display?.timeZone ?? null, HOT_DECISIONS_DAYS) : null;
            // верхняя граница — только у своего диапазона дат (одно правило с тенью и журналом — `upperOf`)
            const filter = { ...(scopeFilter ? { writeScopeId: scopeFilter } : {}), ...(decisionSearch ? { writeScopeIds: decisionSearch.ids } : {}),
              ...(period && range ? { since: range.since as never, ...upperOf(period, range) } : {}),
              ...(outcomeParam ? { outcome: outcomeParam as DecisionOutcomeGroup } : {}), ...(causeParam ? { cause: causeParam as DecisionCause } : {}) };
            const probe = await live.store.decisionPage(live.tenantId, { offset: 0, limit: 1, ...filter });
            const clamped = { ...query, offset: clampOffset(query, probe.total) };
            const page = await live.store.decisionPage(live.tenantId, { ...clamped, ...filter });
            return ok(decisionListView(await load([scopeFilter, ...page.items.map((d) => d.writeScopeId)]), page, clamped, m, range?.clipped ?? false,
              decisionSearch ? { total: decisionSearch.total, shown: decisionSearch.ids.length } : null));
          }
          const detail = await live.store.decisionDetail(live.tenantId, param);
          return detail ? ok(decisionTrace(await load([detail.decision.writeScopeId]), detail, m)) : fail(404, 'DECISION_NOT_FOUND', s.notFound);
        }
        case 'rejected': {
          // Р-154: отчёт — по вмешательствам окна, «без изменения» до экрана не доходят. Шаг 96: окно — период экрана, по умолчанию неделя
          const period = periodOf(url.searchParams, {});
          if (period === null) return fail(400, 'BAD_PERIOD', s.badRequest);
          const range = periodRange(period, live.clock.iso(), display?.timeZone ?? null, HOT_DECISIONS_DAYS);
          const slice = await live.store.interventions(live.tenantId, range.since as never, range.until as never);
          // Отклонённый снимок называет предложение ключом канала: первую единицу каталога с этим ключом называет база
          const f = await facts({ keys: slice.rejectedSnapshots.map((x) => ({ marketplace: x.key.marketplace, channelProductRef: x.key.channelProductRef, condition: x.key.condition })) });
          return ok(rejectedView(await load([...sliceScopeIds(slice), ...(f?.keyed ?? []).map((k) => k.writeScopeId)], { facts: f }), slice, m));
        }
        case 'bounds': {
          if (param === null) {
            // Р-136: страница, а не весь каталог; список границ — тот же порядок, что у списка товаров
            const query = parseListQuery(url.searchParams);
            // Шаг 177 (#39): фильтры и поиск — те же, что у Offers, по всему каталогу
            const oq = parseOfferQuery(url.searchParams);
            if (!query || !oq) return fail(400, 'BAD_PAGE', s.badRequest);
            const filter = offerFilterOf(oq);
            const catalog = filterActive(filter) ? await selectOffers(offerDeps(), oq, query) : await catalogPageFor(query);
            const list = productList(await load(catalog ? catalog.scopeIds : null, { catalogPage: catalog }), m, query, undefined, catalog ?? undefined, { filter });
            return ok({
              filters: list.filters, matched: list.matched, catalogTotal: list.totals.total,
              items: boundsItemsOf(list),
              page: list.page,
              canEdit: can(viewer.role, 'MANAGE_PRICING'),
            } satisfies BoundsIndexView);
          }
          /**
           * Шаг 177 (уточнение Р-140, (г)): предпросмотр перечисляет ВСЕ затрагиваемые предложения — страницами из итога задания плана, в
           * порядке экрана (с пометками первыми), включая выбранные вне текущего фильтра
           */
          if (param === 'plan') {
            const query = parseListQuery(url.searchParams);
            const job = parts[5] && parts.length === 6 ? await live.store.bulkJob(live.tenantId, parts[5]) : null;
            if (!query) return fail(400, 'BAD_PAGE', s.badRequest);
            if (!job || job.kind !== 'BOUNDS_PLAN' || job.status !== 'SUCCEEDED') return fail(404, 'JOB_NOT_FOUND', m.ui.jobs.notFound);
            const stored = (job.result ?? {}) as { rows?: BoundsEditRow[]; edits?: BoundsEditInput[] };
            const all = stored.rows ?? [];
            const { items: rows, page } = pageOf(all, query, m);
            const ids = new Set(rows.map((r) => r.writeScopeId));
            const view = boundsDiffView(await load([...ids]), (stored.edits ?? []).filter((e) => ids.has(e.writeScopeId)), rows, m, { keepOrder: true });
            return ok({ rows: view.rows, page });
          }
          const b = await boundsPage(param);
          return b ? ok(b) : fail(404, 'SCOPE_NOT_FOUND', s.notFound);
        }
        case 'stop': {
          const period = parsePeriod(url.searchParams);
          const query = parseListQuery(url.searchParams);
          if (period === null || !query) return fail(400, 'BAD_PERIOD', s.badRequest);
          return ok(await stopScreen({ period: period ?? { preset: '30d' }, query }));
        }
        /**
         * Шаг 97 [Р-219…Р-221]: страница Competition одного предложения — последний принятый снимок, отрезки держателя Buy Box за период
         * (не глубже 45 суток — столько живут отрезки, 0188) и пол продавца для диагностики. Консоль в ClickHouse не ходит [Р-22]
         */
        case 'competition': {
          if (param === null) return fail(404, 'NOT_FOUND', s.notFound);
          const period = periodOf(url.searchParams, {});
          if (period === null) return fail(400, 'BAD_PERIOD', s.badRequest);
          const world = await load([param]);
          const scope = scopeById(world, param);
          if (!scope) return fail(404, 'SCOPE_NOT_FOUND', s.notFound);
          const range = periodRange(period, live.clock.iso(), display?.timeZone ?? null, BUYBOX_SHARE_KEEP_DAYS);
          const [snapshot, spans, summary] = await Promise.all([
            live.store.competitionSnapshot(world.tenantId, param),
            live.store.buyboxSpans(world.tenantId, param, range.since as never, range.until as never),
            // Шаг 109 [Р-234, Р-235]: последняя сводка конкурентов (снимок сверки) — группы покупателей и купоны со своим моментом
            live.store.competitionSummary(world.tenantId, param),
          ]);
          const sources = (descriptorOf(channelOf(world, scope.channelAccountId)).competitorSources ?? []).filter((x) => x.availability !== 'UNAVAILABLE');
          const view = competitionView(world, param, {
            snapshot, spans, range, sources, floorMinor: effectiveFloor(scope, world).minor, period, summary,
          }, m);
          return view ? ok(view) : fail(404, 'SCOPE_NOT_FOUND', s.notFound);
        }
        /**
         * Шаг 169 (#36): «Why didn't my price change?» одного предложения — решения предложения за период (не глубже 30 суток — столько
         * живут решения [Р-28]) и квитанция последнего из них. Только сохранённое: решений нет — ответ это и говорит
         */
        case 'unchanged': {
          if (param === null) return fail(404, 'NOT_FOUND', s.notFound);
          const period = periodOf(url.searchParams, {});
          if (period === null) return fail(400, 'BAD_PERIOD', s.badRequest);
          const world = await load([param]);
          const scope = scopeById(world, param);
          if (!scope) return fail(404, 'SCOPE_NOT_FOUND', s.notFound);
          const range = periodRange(period, live.clock.iso(), display?.timeZone ?? null, HOT_DECISIONS_DAYS);
          const page = await live.store.decisionPage(live.tenantId, { offset: 0, limit: UNCHANGED_HISTORY, writeScopeId: param, since: range.since as never, ...upperOf(period, range) });
          const first = page.items[0];
          const detail = first ? await live.store.decisionDetail(live.tenantId, first.decisionId) : null;
          return ok(unchangedView(world, scope, page, detail ? decisionTrace(world, detail, m) : null, m, period, range.clipped));
        }
        /**
         * Р-136 (ревью шага 29, находка 4): поиск предложения. Выпадающий список показывает первые OFFER_CHOICES, и без поиска
         * предложения 201…10 000 были недостижимы: по ним нельзя было ни объявить скидку, ни выгрузить доказательство [Р-123].
         */
        case 'offers': {
          const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
          if (q.length > 100) return fail(400, 'BAD_QUERY', s.badRequest);
          const found = await searchOffers(q, OFFER_CHOICES);
          const world = await load(found.ids);
          const items = found.ids.flatMap((id) => { const sc = scopeById(world, id); return sc ? [unitOf(world, sc, m)] : []; });
          return ok({ items, total: found.total, shown: Math.min(found.total, OFFER_CHOICES) });
        }
        // Шаг 21: стратегии, лента цен, отчёт об опасных изменениях [Р-73]
        case 'strategies': {
          const query = parseListQuery(url.searchParams);
          // Шаг 178 (#39, уточнение Р-140, (г)): предпросмотр перечисляет ВСЕ предложения назначения — страницами из итога задания
          if (param === 'preview') {
            const job = parts[5] && parts.length === 6 ? await live.store.bulkJob(live.tenantId, parts[5]) : null;
            if (!query) return fail(400, 'BAD_PAGE', s.badRequest);
            if (!job || job.kind !== 'STRATEGY_PREVIEW' || job.status !== 'SUCCEEDED') return fail(404, 'JOB_NOT_FOUND', m.ui.jobs.notFound);
            const { items: rows, page } = pageOf(((job.result ?? {}) as { rows?: unknown[] }).rows ?? [], query, m);
            return ok({ rows, page });
          }
          const oq = parseOfferQuery(url.searchParams);
          return query && oq ? ok(await strategiesScreen(can(viewer.role, 'MANAGE_PRICING'), query, oq)) : fail(400, 'BAD_PAGE', s.badRequest);
        }
        case 'feed': {
          // Шаг 23: фильтры и страница — на сервере по всему окну ленты; неверный параметр — 400, а не молчаливое «все»
          const query = parseFeedQuery(url.searchParams);
          if (!query || (query.writeScopeId && !scopeById(await load([query.writeScopeId]), query.writeScopeId))) return fail(400, 'BAD_FEED_QUERY', s.badRequest);
          const now = live.clock.iso();
          // Шаг 96: период экрана — окно в поясе пространства; глубже 90 дней сырья цен не уходит [Р-21]
          const feedRange = query.period ? periodRange(query.period, now, display?.timeZone ?? null, FEED_MAX_DAYS) : null;
          if (feedRange && query.period) { query.since = feedRange.since; Object.assign(query, upperOf(query.period, feedRange)); }
          // Шаг 96 (Б11): поиск по мере ввода фильтрует саму таблицу — по первым найденным предложениям тем же поиском, что у выбора
          const feedSearch = query.q ? await searchOffers(query.q.toLowerCase(), SEARCH_FILTER_LIMIT) : null;
          if (feedSearch) query.scopes = feedSearch.ids;
          /**
           * Р-154: страницу, итог и счётчики групп отдаёт база. Итог берётся из ПЕРВОГО запроса, и по нему подтягивается
           * смещение за концом: второй запрос идёт без подсчёта (`counts: false`) — иначе полный агрегат считался бы дважды
           * на каждый показ экрана (ревью шага 35, находка 8).
           */
          const first = await live.store.feedPage(live.tenantId, now as never, feedPageQuery(query));
          const pageQuery = feedPageQuery(query, first.total);
          const page = pageQuery.offset === feedPageQuery(query).offset
            ? first
            : { ...await live.store.feedPage(live.tenantId, now as never, { ...pageQuery, counts: false }), counts: first.counts, total: first.total };
          const f = await facts({ first: OFFER_CHOICES });
          return ok(priceFeed(await load([query.writeScopeId, ...page.items.map((i) => i.write.writeScopeId), ...(f?.firstIds ?? [])], { facts: f }), m, query, page, pageQuery, feedRange?.clipped ?? false,
            feedSearch ? { total: feedSearch.total, shown: feedSearch.ids.length } : null));
        }
        case 'dangerous': {
          /**
           * Находка 14 ревью шага 29: строка запроса не превращается в число вручную — `Number` принимает `0x10`, `1e3` и
           * пробелы по краям. Период сверяется со списком допустимых КАК СТРОКА, и разбора числа здесь нет вовсе.
           */
          // Шаг 96: период — пресет или свой диапазон; прежнее `days=1|7|30` по-прежнему понимается (сверяется как строка, без разбора числа)
          const period = periodOf(url.searchParams, { '1': '24h', '7': '7d', '30': '30d' });
          if (period === null) return fail(400, 'BAD_PERIOD', s.badRequest);
          // Шаг 145 (аудит UX, 1.2): `mode=shadow` — удержания пола только аккаунтов в тени: ровно выборка денежной плитки экрана тени
          const mode = url.searchParams.get('mode');
          if (mode !== null && mode !== 'shadow') return fail(400, 'BAD_MODE', s.badRequest);
          const range = periodRange(period, live.clock.iso(), display?.timeZone ?? null, HOT_DECISIONS_DAYS);
          const slice = await live.store.interventions(live.tenantId, range.since as never, range.until as never, { floorShadowOnly: mode === 'shadow' });
          return ok(dangerousReport(await load(sliceScopeIds(slice)), slice, range, periodPhrase(period, m), m, { floorShadowOnly: mode === 'shadow' }));
        }
        // Р-123: отчёт по объявленным скидкам — каждая проверяется заново по текущей истории цен (исправления свёртки, поздние цены)
        case 'compliance': {
          if (param === null) {
            const query = parseListQuery(url.searchParams);
            return query ? ok(await complianceScreen(query)) : fail(400, 'BAD_PAGE', s.badRequest);
          }
          return fail(404, 'NOT_FOUND', s.notFound);
        }
        /**
         * Р-139: ход и история массовых операций. Состояние задания в базе, поэтому перезагрузка страницы ничего не теряет:
         * экран собирается тем же запросом и через секунду, и через час. Задания — только своего тенанта [Р-16]: список
         * приходит из хранилища под его `tenant_id`, чужой идентификатор не находится.
         */
        case 'jobs': {
          if (param === null) {
            // Список заданий называет готовые файлы: по ним продавец возвращается к заданию, с экрана которого ушёл
            const jobs = await live.store.listBulkJobs(live.tenantId);
            return ok(bulkJobsView(jobs, m, await live.store.bulkJobArtifactSummaries(live.tenantId, jobs.map((j) => j.jobId))));
          }
          const job = await live.store.bulkJob(live.tenantId, param);
          if (!job) return fail(404, 'JOB_NOT_FOUND', m.ui.jobs.notFound);
          if (parts[5] === 'artifact') {
            const file = await live.store.bulkJobArtifact(live.tenantId, param);
            if (!file) return fail(404, 'NO_FILE', m.ui.jobs.noFile);
            const content = file.contentType === XLSX_CONTENT_TYPE ? Buffer.from(file.content, 'base64') : file.content;
            return { status: 200, body: null, file: { contentType: file.contentType, content, fileName: file.fileName } };
          }
          if (parts.length > 5) return fail(404, 'NOT_FOUND', s.notFound);
          const file = job.status === 'SUCCEEDED' ? await live.store.bulkJobArtifact(live.tenantId, param) : null;
          return ok(bulkJobView(job, m, file ? { fileName: file.fileName, rows: file.rows, sha256: file.sha256 } : null));
        }
        default: return fail(404, 'NOT_FOUND', s.notFound);
      }
    }

    // Находка 11 ревью шага 24: маршруты ниже — только POST
    if (req.method !== 'POST') return fail(405, 'METHOD', s.method);
    /**
     * Шаг 67 (OQ-248): мир маршрутов записи — то, что маршрут на деле читает. Остановка и снятия (план, остановка, возобновление, снятие
     * системной остановки и недоверия) — остановки тенанта и влияние по аккаунту и витрине. Маршруты, которым нужен только тенант
     * (режим записи, остатки, путь и сужение онбординга, отмена задания, применение плана границ и импорта), — без каталога (ревью шага 67,
     * находка 4: решение по возврату или включение одного предложения на 50 000 начинались с 5–8 с сборки каталога). Одно предложение —
     * его единица: включение, проверка и объявление скидки, выгрузки (и число предложений каталога фактом). Каталог целиком строят только
     * массовые операции, которым он нужен по смыслу («весь каталог», стратегии, план границ, план импорта, включение набора) — остаток OQ-248
     */
    const stopRoute = (screen === 'stop' && (param === 'plan' || param === null))
      || ((screen === 'stops' && parts[5] === 'resume') || ((screen === 'halts' || screen === 'distrusts') && parts[5] === 'release')) && param !== null;
    const tenantOnlyRoute = (screen === 'shadow' && param === 'mode') || (screen === 'stock' && param !== null)
      || (screen === 'onboarding' && (param === 'path' || param === 'narrow')) || (screen === 'jobs' && param !== null && parts[5] === 'cancel')
      || (screen === 'bounds' && (param === 'apply' || param === 'selection')) || screen === 'imports' || screen === 'exports';
    const oneUnit = (screen === 'scopes' && param !== null && (parts[5] === 'enable' || parts[5] === 'disable' || parts[5] === 'resume')) || (screen === 'bounds' && param !== null && (parts[5] === 'clearance' || parts[5] === 'cost')) ? [param]
      : screen === 'compliance' && (param === 'check' || param === 'announce' || param === 'evidence') ? [body.writeScopeId] : null;
    const world = stopRoute ? await load([], { facts: await facts({ stopImpact: true }) })
      : tenantOnlyRoute ? await load([])
        : oneUnit ? await load(oneUnit, { facts: screen === 'compliance' && param === 'evidence' ? await facts({}) : null })
          : await load(null);
    /**
     * Задача D шага 34: у тенанта без единого канала первого аккаунта нет. Раньше здесь стояло `live.accounts[0]!` — на пустом
     * тенанте это 500 вместо честного ответа «канал не подключён».
     */
    const noChannel = (): never => { throw Object.assign(new Error('no channel account'), { cause: 'NO_CHANNEL' }); };
    /**
     * Шаг 200 (#06): пространство в имени файла — у каждого вида файла одно: «TMPrice_<пространство>_…»; у главного демо — пусто, его
     * называет метка DEMO исполнителя (как в примерах Мердана «TMprice_DEMO_AuditLog_Today_2026-12-08.csv»)
     */
    const fileWorkspace = world.demo && !live.ownName ? '' : live.title;
    const ctx = (channelAccountId?: string | null) => live.callContext(channelAccountId ?? live.accounts[0]?.channelAccountId ?? noChannel());

    /**
     * Р-120: предложение, которое канал оценивает сам, стратегию не получает. Проверка осталась в запросе, а не ушла в задание:
     * продавцу это надо сказать сразу, а не через отказ задания. Последнее слово всё равно за базой (0082).
     */
    const channelPriced = (ids: readonly string[]) => {
      for (const id of ids) {
        const scope = scopeById(world, id);
        if (scope && channelNotes(world, scope, m).some(noteBlocksPricing)) return unitOf(world, scope, m).label;
      }
      return null;
    };
    /**
     * Шаг 104 [Р-229]: параметры экрана → запрос к хранилищу, тем же разбором, что GET экрана (период в поясе пространства, верхняя граница —
     * только у своего диапазона дат, поиск — найденными предложениями). Фильтры и период — ещё и словами файла и события аудита
     */
    const resolveExport = async (exportScreen: ExportScreen, params: URLSearchParams, now: string, tz: string | null):
      Promise<Pick<ScreenExportParams, 'query' | 'filters' | 'period' | 'periodPart'> | null> => {
      // Часть имени файла: даты окна в поясе пространства; окно без начала (вся лента) — «AllKept»
      // Шаг 191 (A5): конец окна исключительный — последний выбранный день, а не дата полуночи после него; один день — одна дата
      // Шаг 200 (#06): и сам выбор — «Today», «Last24Hours», «Last7Days», свой диапазон
      const windowed = (since: string | null, until: string | null, chosen: Period | null | undefined) =>
        ({ period: { since, until }, periodPart: exportPeriodName({ period: chosen ?? null, since, until }, now, tz) });
      const offerLabel = async (ws: string) => { const w = await load([ws]); const sc = scopeById(w, ws); return sc ? unitOf(w, sc, m).label : null; };
      const searchText = (params.get('q') ?? '').trim();
      if (searchText.length > 100) return null;
      switch (exportScreen) {
        case 'price-changes': {
          const query = parseFeedQuery(params);
          if (!query) return null;
          const offer = query.writeScopeId ? await offerLabel(query.writeScopeId) : '';
          if (offer === null) return null;
          let until: string | null = null;
          if (query.period) {
            const range = periodRange(query.period, now, tz, FEED_MAX_DAYS);
            query.since = range.since;
            Object.assign(query, upperOf(query.period, range));
            until = 'from' in query.period ? range.until : null;
          }
          if (query.q) query.scopes = (await searchOffers(query.q.toLowerCase(), SEARCH_FILTER_LIMIT)).ids;
          const { offset: _offset, limit: _limit, ...feed } = feedPageQuery(query);
          const since = query.since ?? (query.days ? new Date(Date.parse(now) - query.days * 86_400_000).toISOString() : null);
          return { query: { feed }, filters: { status: query.status ?? '', offer: offer ?? '', search: query.q ?? '' }, ...windowed(since, until, query.period) };
        }
        case 'decisions': {
          const period = parsePeriod(params);
          const outcome = params.get('outcome');
          const ws = params.get('writeScopeId');
          if (period === null || (outcome !== null && !(outcome in DECISION_OUTCOME_GROUPS))) return null;
          const offer = ws ? await offerLabel(ws) : '';
          if (offer === null) return null;
          const found = searchText === '' ? null : await searchOffers(searchText.toLowerCase(), SEARCH_FILTER_LIMIT);
          const range = period ? periodRange(period, now, tz, HOT_DECISIONS_DAYS) : null;
          const decisions = { ...(ws ? { writeScopeId: ws } : {}), ...(found ? { writeScopeIds: found.ids } : {}),
            ...(period && range ? { since: range.since as never, ...upperOf(period, range) } : {}), ...(outcome ? { outcome: outcome as DecisionOutcomeGroup } : {}) };
          return { query: { decisions }, filters: { outcome: outcome ?? '', offer: offer ?? '', search: searchText },
            ...windowed(range?.since ?? null, period && range && 'from' in period ? range.until : null, period) };
        }
        case 'stopped-by-people':
        case 'prevented-by-rules': {
          const period = periodOf(params, {});
          const reason = params.get('reason');
          if (period === null || (reason !== null && !/^[A-Z][A-Z0-9_]{0,63}$/.test(reason))) return null;
          const range = periodRange(period, now, tz, HOT_DECISIONS_DAYS);
          return { query: { protections: { since: range.since, until: range.until, clipped: range.clipped, phrase: periodPhrase(period, m), reason } },
            filters: { reason: reason ?? '' }, ...windowed(range.since, range.until, period) };
        }
        // Шаг 105 [Р-230]: Offers и конкуренты — фильтр и порядок экрана, колонки Buy Box — когда включены (у конкурентов колонок нет)
        case 'offers':
        case 'offer-competitors': {
          const oq = parseOfferQuery(params);
          if (!oq) return null;
          const range = shareRange();
          const sf = oq.storefrontValue ? productList(await load([]), m, { offset: 0, limit: 1 }).filters.storefronts.find((x) => x.value === oq.storefrontValue)?.label ?? oq.storefrontValue : '';
          const { storefrontValue: _sv, bb, ...query } = oq;
          return {
            query: { offers: { query, accounts: accountCompetitors(), shareRange: { since: range.since, until: range.until }, buybox: exportScreen === 'offers' && bb } },
            filters: { storefront: sf, repricing: oq.pricing ?? '', needs_attention: oq.attention ?? '', setup: oq.setup ?? '', money: oq.money ?? '', buy_box_holder: oq.holder ?? '', search: oq.q, sort: oq.sort ? `${oq.sort.key} ${oq.sort.dir}` : '',
              ...(exportScreen === 'offers' ? { buy_box_columns: bb ? 'on' : '' } : {}) },
            period: null, periodPart: exportPeriodName(null, now, tz),
          };
        }
        case 'inventory': {
          const reserved = params.get('reserved');
          if (reserved !== null && reserved !== '1') return null;
          // Шаг 159 (#26): что видишь — то и выгружаешь [Р-229]: канал, «требует внимания» и порядок — тем же разбором, что у экрана
          const extra = stockFilterOf(params, world.accounts.map((a) => a.channel));
          if (!extra) return null;
          return { query: { stock: { ...(searchText ? { search: searchText } : {}), ...(reserved === '1' ? { withReservations: true } : {}), ...extra } },
            filters: { search: searchText, with_reservations: reserved === '1' ? 'yes' : '', channel: extra.channel ?? '', needs_attention: extra.attention ? 'yes' : '', sort: (extra.sort ?? 'AVAILABLE').toLowerCase() },
            period: null, periodPart: exportPeriodName(null, now, tz) };
        }
        case 'imports':
        case 'audit-log': {
          const period = parsePeriod(params);
          if (period === null) return null;
          const chosen = period ?? { preset: '30d' as const };
          const range = periodRange(chosen, now, tz, exportScreen === 'imports' ? IMPORTS_KEEP_DAYS : AUDIT_KEEP_DAYS);
          const until = 'from' in chosen ? range.until : null;
          const window = { since: range.since, ...(until ? { until } : {}) };
          if (exportScreen === 'audit-log') return { query: { audit: window }, filters: {}, ...windowed(range.since, until, chosen) };
          const kind = IMPORT_KIND_LIST.find((k) => k === params.get('kind'));
          if (!kind) return null;
          return { query: { imports: { kind, ...window } }, filters: { import: kind }, ...windowed(range.since, until, chosen) };
        }
      }
    };

    /**
     * Р-139: массовая операция — создание ЗАДАНИЯ. Запрос обязан быть дешёвым: всё, что растёт с размером каталога, делает
     * задание. Второй фактор предъявляется здесь, человеком; фоновый процесс предъявит базе само задание.
     */
    const createJob = async (kind: BulkJobInput['kind'], params: Record<string, unknown>, totalItems: number | null, message: string, mfaText?: string): Promise<ApiResponse> => {
      /**
       * Язык — тот, на котором говорит мир задания [Р-72]: тексты его итога пишет процесс, у которого запроса уже нет. Ревью шага 69,
       * находка 8: у мира тенанта это язык тенанта (K1), и пояс тоже его (K4) — итог задания и файлы не должны говорить языком куки и UTC
       */
      const created = await live.store.createBulkJob(world.tenantId, {
        kind, params: { ...params, locale: m.locale, ...(display ? { timeZone: display.timeZone } : {}) }, ...(totalItems === null ? {} : { totalItems }),
      },
        { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) });
      if (created.status === 'MFA_REQUIRED') return fail(403, 'MFA_REQUIRED', mfaText ?? s.mfaRequiredBounds);
      if (created.status === 'QUEUE_FULL') return fail(409, 'QUEUE_FULL', m.ui.jobs.queueFull);
      if (created.status !== 'CREATED') return fail(403, 'FORBIDDEN', s.forbidden);
      const job = await live.store.bulkJob(world.tenantId, created.jobId);
      return ok({ jobId: created.jobId, message, ...(job ? { job: bulkJobView(job, m) } : {}) });
    };


    /**
     * Р-123, Р-139, OQ-202: выгрузка доказательной истории — фоновое задание. Предел в 100 000 строк, введённый шагом 29, снят
     * вместе с причиной: ответ экрана в 28 МБ был отказом, а файл, подготовленный заданием, продавец просто скачивает. Второго
     * фактора выгрузка не требует — она ничего не меняет.
     */
    if (screen === 'compliance' && param === 'evidence') {
      const from = typeof body.from === 'string' ? body.from : '';
      const to = typeof body.to === 'string' ? body.to : '';
      const ws = typeof body.writeScopeId === 'string' && body.writeScopeId !== '' ? body.writeScopeId : null;
      if (!isDay(from) || !isDay(to) || from > to || (ws && !scopeById(world, ws))) return fail(400, 'BAD_EVIDENCE_QUERY', s.badRequest);
      if ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > EVIDENCE_MAX_DAYS) return fail(400, 'EVIDENCE_TOO_LONG', s.evidenceTooLong(EVIDENCE_MAX_DAYS));
      return createJob('PRICE_EVIDENCE', { from, to, ...(ws ? { writeScopeId: ws } : {}), fileWorkspace },
        ws ? 1 : catalogTotal(world), m.ui.jobs.createdEvidence);
    }

    /**
     * Шаг 104 [Р-229]: выгрузка экрана в файл (CSV / XLSX). Фильтры и период — те же параметры, что у GET экрана, тем же разбором: что
     * видишь, то и выгружаешь. Сервер переводит их в запрос к хранилищу, считает строки тем же путём, что исполнитель, и до создания
     * задания честно отказывает больше 50 000 строк («narrow the period»). Заменяет «All N entries as a file» шага 31 (решение владельца).
     * Гость демо не выгружает: заданий у него нет вовсе (страж 0124, Р-160) — кнопка у него отключена с той же причиной
     */
    if (screen === 'exports' && param === null) {
      const x = m.ui.export;
      if (viewer.role === 'GUEST') return fail(403, 'EXPORT_NOT_IN_DEMO', x.guest);
      const exportScreen = (EXPORT_SCREENS as readonly string[]).includes(String(body.screen)) ? body.screen as ExportScreen : null;
      const format = (EXPORT_FORMATS as readonly string[]).includes(String(body.format)) ? body.format as ExportFormat : null;
      const raw = (body.query ?? {}) as Record<string, unknown>;
      if (!exportScreen || !format || typeof raw !== 'object' || raw === null) return fail(400, 'BAD_EXPORT', s.badRequest);
      const params = new URLSearchParams(Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string' || typeof v === 'number').map(([k, v]) => [k, String(v)])));
      const now = live.clock.iso();
      const tz = display?.timeZone ?? null;
      const resolved = await resolveExport(exportScreen, params, now, tz);
      if (!resolved) return fail(400, 'BAD_EXPORT', s.badRequest);
      const exportParams: ScreenExportParams = {
        screen: exportScreen, format, workspace: world.demo && !live.ownName ? m.ui.app.demoWorldTitle : live.title, fileWorkspace,
        exportedBy: principal.name ?? principal.email ?? (m.values as Record<string, string | undefined>)[viewer.role] ?? viewer.role, exportedAt: now, ...resolved,
      };
      const deps = { store: live.store, ...(live.stock ? { stock: live.stock } : {}), tenantId: live.tenantId, now, world: () => load(null), m, timeZone: tz };
      // Protections — срез вмешательств ограничен (5 000) и потолка не достигает; Offers и конкуренты — той же выборкой, что экран (шаг 105)
      const total = exportScreen === 'stopped-by-people' || exportScreen === 'prevented-by-rules' ? null : await screenExportCount(exportParams, deps);
      // Шаг 105: у Offers и конкурентов периода нет — отказ говорит «сузьте фильтр»
      if (total !== null && total > EXPORT_MAX_ROWS) return fail(409, 'TOO_MANY_ROWS', (exportScreen === 'offers' || exportScreen === 'offer-competitors' ? x.tooManyFilter : x.tooMany)(total, EXPORT_MAX_ROWS));
      return createJob('SCREEN_EXPORT', exportParams as unknown as Record<string, unknown>, total, x.created);
    }

    /**
     * OQ-207: отмена ожидающего задания. Идущее применение не отменяется — оно целиком или никак [Р-134]; на экране кнопка
     * есть ровно у того задания, которое ещё ждёт своей очереди.
     */
    /**
     * Р-149: единственное, что путь ХРАНИТ, — сужение набора [Р-131]; место остановки выводится из данных. Права у двух
     * действий разные [Р-143] (ревью шага 34, находка 2): сужает тот, кто правит цены, а включает тот, кто вправе включать
     * движок, — оператор включает, хотя цен не правит. Первая редакция закрывала оба одним правом, и «своё право
     * включения» было недостижимо через консоль.
     */
    /**
     * Шаг 35 [Р-152, Р-153]: остатки. Источник, файл, включение — тот, кто ведёт каталог (MANAGE_CATALOG); выбор пути —
     * тот, кто ведёт каталог или цены. Файл остатков — задание [Р-139]; включение — один запрос: единицы и записи
     * создаются множественными операторами, а отправляет их диспетчер [Р-64].
     */
    /**
     * Шаг 41 [Р-170]: переключение режима записи. Консоль НЕ решает, кому это можно: она передаёт базе членство,
     * пользователя сессии, второй фактор и набранное подтверждение, а отказ показывает тот, что пришёл от базы [Р-94].
     */
    if (screen === 'shadow' && param === 'mode') {
      if (!live.shadow) return fail(404, 'NOT_FOUND', s.notFound);
      /**
       * Находка 5 ревью шага 41: маршрут был открыт любому, кто вошёл, — включая ПУБЛИЧНОГО гостя демо [Р-160], и отказ
       * базы приходил 500-м. Право на управление тенантом проверяется здесь, а роль владельца для перехода в бой —
       * по-прежнему в базе: консоль не решает, кому это можно, но и не пускает заведомо чужих.
       */
      const toMode = body.toMode === 'LIVE' ? 'LIVE' : body.toMode === 'SHADOW' ? 'SHADOW' : null;
      // Шаг 89 (ADR-0054): обратно в тень — безопасная сторона, право матрицы RETURN_TO_SHADOW (и у менеджера); в бой — управление
      // аккаунтом канала (владелец), и база сверх того требует роль владельца и второй фактор [Р-170]
      if (!can(viewer.role, toMode === 'SHADOW' ? 'RETURN_TO_SHADOW' : 'MANAGE_TENANT')) {
        return fail(403, 'FORBIDDEN', toMode === 'SHADOW' ? m.ui.shadow.errors.noShadowRight : m.ui.shadow.errors.notOwner);
      }
      if (typeof body.channelAccountId !== 'string' || toMode === null) return fail(400, 'BAD_REQUEST', s.badRequest);
      const outcome = await live.shadow.switchWriteMode(world.tenantId, {
        channelAccountId: body.channelAccountId, toMode,
        ...(typeof body.typedConfirmation === 'string' ? { typedConfirmation: body.typedConfirmation } : {}),
        ...(typeof body.note === 'string' ? { note: body.note } : {}),
        membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr),
      });
      const e = m.ui.shadow.errors;
      if (outcome.status === 'SWITCHED') return ok({ mode: outcome.mode, message: outcome.mode === 'LIVE' ? e.live : e.shadow });
      if (outcome.status === 'MFA_REQUIRED') return fail(403, 'MFA_REQUIRED', e.mfa);
      if (outcome.status === 'NOT_OWNER') return fail(403, 'FORBIDDEN', toMode === 'SHADOW' ? e.noShadowRight : e.notOwner);
      if (outcome.status === 'CONFIRMATION_MISMATCH') return fail(400, 'CONFIRMATION_MISMATCH', e.confirmation);
      if (outcome.status === 'MODE_MISMATCH') return fail(409, 'MODE_MISMATCH', e.modeMismatch);
      // Шаг 119 (P0-09): эта среда не пишет в каналы ничего (база закрыта для боевых записей); тень работает
      if (outcome.status === 'LIVE_WRITES_FORBIDDEN') return fail(409, 'LIVE_WRITES_FORBIDDEN', e.liveWritesForbidden);
      /**
       * Р-172: бой закрыт неизвестным свойством витрины — отказ называет витрину и свойство ЧЕЛОВЕЧЕСКИМ языком [Р-72].
       * База отдаёт код свойства (`DAY_BOUNDARY`), и переводит его словарь: продавцу нужна «граница суток», а не имя столбца.
       */
      if (outcome.status === 'PROPERTY_UNKNOWN') {
        /**
         * Шаг 68 (K2): база называет «витрина / СВОЙСТВО (вопрос)»; продавцу — витрина словами, что не подтверждено и кто подтверждает
         * (способ закрытия из ревизии витрин тенанта), без идентификатора витрины и кода нашего вопроса
         */
        const properties = (await live.shadow!.shadowPage(live.tenantId, live.clock.iso(), { offset: 0, limit: 1 })).properties;
        const channel = live.accounts.find((a) => a.channelAccountId === body.channelAccountId)?.channel ?? '';
        return fail(409, 'PROPERTY_UNKNOWN', liveRefusalText(channel, outcome.detail, properties, m));
      }
      // Р-172: витрины аккаунта не видны вовсе — это другой отказ, и подставлять в него имя свойства нечего
      if (outcome.status === 'PROPERTY_INVISIBLE') return fail(409, 'PROPERTY_UNKNOWN', e.marketplacesInvisible(outcome.detail));
      /**
       * Шаг 136 (отложенное «128»): бой закрыт, пока включены предложения с рамками Amazon без прочитанных значений. Отказ называет их —
       * «SKU · витрина» словами (K10), первые 20 и сколько ещё — и что сделать продавцу; автоцену консоль сама не выключает
       */
      if (outcome.status === 'CHANNEL_BOUNDS_UNREAD') {
        const channel = live.accounts.find((a) => a.channelAccountId === body.channelAccountId)?.channel ?? 'AMAZON';
        const named = outcome.offers.map((o) => `${o.externalSku} · ${storefrontName(channel, o.marketplace, m)}`).join(', ');
        return fail(409, 'CHANNEL_BOUNDS_UNREAD', e.boundsUnread(outcome.total, named, Math.max(0, outcome.total - outcome.offers.length)));
      }
      return fail(403, 'FORBIDDEN', s.forbidden);
    }

    if (screen === 'stock' && param !== null) {
      if (!can(viewer.role, 'MANAGE_CATALOG')) return fail(403, 'FORBIDDEN', m.ui.stock.noRight);
      const actor = { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) };
      if (param === 'sources') {
        const mode = body.mode === 'INBOUND_API' ? 'INBOUND_API' : body.mode === 'INTERNAL_POOL' ? 'INTERNAL_POOL' : null;
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : '';
        if (!mode || name === '') return fail(400, 'BAD_SOURCE', s.badRequest);
        const created = await live.stock.createStockSource(world.tenantId, { mode, name }, actor);
        if (created.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
        // Ключ уходит в ответ ОДИН раз и нигде не пишется — ни в журнал, ни в базу (там отпечаток)
        return ok({ stockSourceId: created.stockSourceId, apiKey: created.apiKey });
      }
      /**
       * Шаг 59 [Р-199]: решение человека о возврате внутреннего пула. Автоматического возврата в пул нет: «принять на склад» —
       * движение RETURN с автором (права, человека и аудит проверяет база), «не принимать» — только решение. После принятия
       * товар пересчитывается и уходит в каналы тем же конвейером, что после Inbound API
       */
      if (param === 'returns') {
        if (!live.stock.decideReturn) return fail(404, 'NOT_FOUND', s.notFound);
        if (typeof body.orderReturnId !== 'string' || !UUID_RE.test(body.orderReturnId) || typeof body.accept !== 'boolean'
          || (body.note !== undefined && body.note !== null && typeof body.note !== 'string')) return fail(400, 'BAD_RETURN', s.badRequest);
        const note = typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim().slice(0, 500) : null;
        const decided = await live.stock.decideReturn(world.tenantId, body.orderReturnId, { accept: body.accept, note }, actor);
        if (decided.status === 'NOT_FOUND') return fail(404, 'RETURN_NOT_FOUND', m.ui.stock.returns.notFound);
        if (decided.status === 'NOT_PENDING') return fail(409, 'RETURN_NOT_PENDING', m.ui.stock.returns.notPending);
        if (decided.status !== 'DECIDED') return fail(403, 'FORBIDDEN', m.ui.stock.noRight);
        let writes = 0;
        let recalculationPending = false;
        if (decided.accepted && live.stockPipeline) {
          try {
            writes = (await live.stockPipeline.propagate(world.tenantId, [decided.productId], { lockTimeoutMs: INBOUND_RECALC_WAIT_MS })).writes;
          } catch (error) {
            // Решение уже записано; пересчёт занят очередью тенанта — количество уйдёт со следующим пересчётом, а не отказом человеку
            if ((error as { code?: string }).code !== '55P03') throw error;
            recalculationPending = true;
          }
        }
        return ok({ status: 'DECIDED', accepted: decided.accepted, productId: decided.productId, writes, recalculationPending, message: m.ui.stock.returns.decided(decided.accepted) });
      }
      if (param === 'enable') {
        const account = live.accounts.find((a) => a.channelAccountId === body.channelAccountId);
        if (!account) return fail(400, 'BAD_ACCOUNT', s.badRequest);
        const int = (v: unknown, fallback: number) => (v === undefined || v === null || v === '' ? fallback : Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
        const bufferUnits = int(body.bufferUnits, 0); const minQuantityToList = int(body.minQuantityToList, 0);
        const maxQuantity = body.maxQuantity === undefined || body.maxQuantity === null || body.maxQuantity === '' ? null : int(body.maxQuantity, 0);
        if (bufferUnits === null || minQuantityToList === null || maxQuantity === null && body.maxQuantity !== undefined && body.maxQuantity !== null && body.maxQuantity !== '') return fail(400, 'BAD_ALLOCATION', s.badRequest);
        if (maxQuantity !== null && maxQuantity < 1) return fail(400, 'BAD_ALLOCATION', s.badRequest);
        // Р-139: включение — задание; сколько предложений оно затронет, известно заранее — это размер шага пути
        const status = (await live.store.onboardingStatus(world.tenantId)).find((x) => x.step === 'STOCK_SYNC');
        if (!status || status.totalCount === 0) return fail(409, 'NO_OFFERS', m.ui.stock.enable.noOffers);
        /**
         * Шаг 60 [Р-202]: запись количества выключена, пока владелец не подтвердил на экране подключений, что количество в
         * этом канале не ведут другие инструменты. Проверяется ДО создания задания — иначе продавец увидел бы провал задания
         * вместо объяснения; само задание и база откажут так же (NOT_CONFIRMED, страж write_scope)
         */
        const writes = live.stock.quantityWritesState ? await live.stock.quantityWritesState(world.tenantId, account.channelAccountId) : null;
        if (writes && !writes.confirmed) {
          return fail(409, 'QUANTITY_WRITES_NOT_CONFIRMED', m.ui.stock.enable.notConfirmed(writes.otherTools === 'STOCK' || writes.otherTools === 'STOCK_AND_PRICES'));
        }
        // Шаг 223: без действующего источника остатков отправлять нечего — отказ до задания; база откажет так же (0246)
        if (!(await live.stock.stockSources(world.tenantId)).some((x) => x.status === 'ACTIVE')) return fail(409, 'STOCK_SOURCE_REQUIRED', m.ui.stock.enable.noSource);
        return createJob('STOCK_SYNC_ENABLE', { channelAccountId: account.channelAccountId, bufferUnits, maxQuantity, minQuantityToList, acknowledgeSideEffects: body.acknowledgeSideEffects === true },
          status.totalCount, m.ui.stock.importFile.enableCreated);
      }
      return fail(404, 'NOT_FOUND', s.notFound);
    }

    if (screen === 'onboarding' && param !== null) {
      const actor = { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) };
      // Р-152: выбор пути — намерение продавца; его выбирает тот, кто ведёт остатки или цены
      if (param === 'path') {
        if (!can(viewer.role, 'MANAGE_CATALOG') && !can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
        const path = body.path === 'STOCK' ? 'STOCK' : body.path === 'STOCK_AND_PRICING' ? 'STOCK_AND_PRICING' : null;
        if (!path) return fail(400, 'BAD_PATH', s.badRequest);
        const saved = await live.store.saveOnboardingProgress(world.tenantId, { path }, actor);
        if (saved === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
        return ok({ path });
      }
      if (param === 'narrow') {
        if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', m.ui.onboarding.noRight);
        // Сузить можно только до предложений с готовой себестоимостью — иного смысла у сужения нет [Р-131]; снять — тоже здесь.
        // Правда одна — база: тот же признак, по которому считается шаг, а не поле экрана
        const ids = body.widen === true ? null : await live.store.scopesWithCost(world.tenantId);
        if (ids !== null && ids.length === 0) return fail(400, 'NOTHING_TO_NARROW_TO', m.ui.onboarding.stepHints.COSTS);
        const saved = await live.store.saveOnboardingProgress(world.tenantId, { scopeWriteScopeIds: ids }, actor);
        if (saved === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
        return ok({ narrowedTo: ids === null ? null : ids.length });
      }
      if (param === 'enable') {
        // Последний шаг — включение движка у набора: массовая операция, значит задание [Р-139]; право у вида своё [Р-143]
        if (!can(viewer.role, 'ENABLE_REPRICING')) return fail(403, 'FORBIDDEN', m.ui.onboarding.noRightEnable);
        const progress = await live.store.onboardingProgress(world.tenantId);
        const chosen = progress?.scopeWriteScopeIds ?? null;
        const targets = world.state.scopes.filter((x) => x.pricingMode !== 'ENGINE' && (chosen === null || chosen.includes(x.writeScopeId)));
        if (targets.length === 0) return fail(409, 'NOTHING_TO_ENABLE', m.ui.onboarding.completed);
        return createJob('REPRICING_ENABLE', chosen === null ? { all: true } : { writeScopeIds: targets.map((x) => x.writeScopeId) }, targets.length,
          m.ui.onboarding.enable(targets.length));
      }
      return fail(404, 'NOT_FOUND', s.notFound);
    }

    if (screen === 'jobs' && param !== null && parts[5] === 'cancel') {
      /**
       * Отменяет СВОЁ задание любой участник, ЧУЖОЕ — тот, кто имеет право на САМУ ЭТУ ОПЕРАЦИЮ (находка 3 ревью шага 31,
       * задача D шага 32). Иначе оператор отменял бы подтверждённый вторым фактором импорт владельца, и тот видел бы
       * «отменено, в базе ничего не изменено», не понимая, кто это сделал. Какое право у какого вида — `CANCEL_ACTION`.
       */
      const target = await live.store.bulkJob(world.tenantId, param);
      if (!target) return fail(404, 'JOB_NOT_FOUND', m.ui.jobs.notFound);
      const ownJob = target.createdByMembershipId === viewer.membershipId;
      if (!canCancelBulkJob(viewer.role, target.kind, ownJob)) return fail(403, 'FORBIDDEN', s.forbidden);
      const outcome = await live.store.cancelBulkJob(world.tenantId, param, { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) });
      if (outcome === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
      if (outcome === 'NOT_WAITING') return fail(409, 'NOT_WAITING', m.ui.jobs.notWaiting);
      const job = await live.store.bulkJob(world.tenantId, param);
      return job ? ok(bulkJobView(job, m)) : fail(404, 'JOB_NOT_FOUND', m.ui.jobs.notFound);
    }

    // Р-123: предупреждение «эта скидка нарушит правило» до записи — только чтение, права на просмотр достаточно
    if (screen === 'compliance' && param === 'check') {
      const input = parseDiscount(world, body);
      if (!input) return fail(400, 'BAD_DISCOUNT', s.badDiscount);
      const check = await live.store.omnibusCheck(world.tenantId, input.writeScopeId, input.startsAt);
      return ok(discountCheckView(world, input.writeScopeId, input.referencePriceMinor, check, m));
    }

    // Р-123: объявление скидки — база проверяет правило сама и хранит проверку; нарушение — отказ, не предупреждение
    if (screen === 'compliance' && param === 'announce') {
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      if (body.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const input = parseDiscount(world, body);
      if (!input) return fail(400, 'BAD_DISCOUNT', s.badDiscount);
      const result = await live.store.announceDiscount(world.tenantId, input, { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) });
      if (result.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
      if (result.status === 'VIOLATION') return fail(400, 'OMNIBUS_VIOLATION', discountCheckView(world, input.writeScopeId, input.referencePriceMinor, result.check, m)!.headline);
      if (result.status === 'INVALID') return fail(400, result.cause, s.badDiscount);
      return ok({ message: m.ui.compliance.announced, compliance: await complianceScreen() });
    }
    if (screen === 'stop' && param === 'plan') {
      const target = parseTarget(live, body.target);
      return target ? ok(planStop(world, target, m)) : fail(400, 'BAD_TARGET', s.badTarget);
    }

    // Kill switch человеком [Р-69, Р-70]; журнал аудита пишет хранилище [Р-76]
    if (screen === 'stop' && param === null) {
      const r = body as Partial<StopRequest>;
      const target = parseTarget(live, r.target);
      if (!target) return fail(400, 'BAD_TARGET', s.badTarget);
      if (!can(viewer.role, 'STOP_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      if (r.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const text = note(r.note);
      if (!text) return fail(400, 'NOTE_REQUIRED', s.noteRequired(NOTE_MIN, NOTE_MAX));
      const result = await live.pipeline.stopPricing(ctx(target.kind === 'TENANT' ? null : target.channelAccountId), {
        scope: target.kind, channelAccountId: target.kind === 'TENANT' ? null : target.channelAccountId,
        marketplace: target.kind === 'STOREFRONT' ? target.marketplace : null, stoppedAt: live.clock.iso(), stoppedByMembershipId: viewer.membershipId,
        stoppedByUserId: principal.userId, note: text,
      });
      if (result.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
      if (result.status === 'ALREADY_ACTIVE') return fail(409, 'ALREADY_STOPPED', s.alreadyStopped);
      return ok({ message: stopDoneText(world, target, m), stop: await stopScreen() });
    }

    if (screen === 'stops' && param !== null && parts[5] === 'resume') {
      const stop = world.state.stops.find((x) => x.stopId === param && x.releasedAt === null);
      if (!stop) return fail(404, 'NOT_ACTIVE', s.notActive);
      if (!can(viewer.role, stop.scope === 'TENANT' ? 'RESUME_TENANT_STOP' : 'RESUME_CHANNEL_STOP')) return fail(403, 'FORBIDDEN', s.forbidden);
      const r = body as Partial<NoteRequest>;
      if (r.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const text = note(r.note);
      if (!text) return fail(400, 'NOTE_REQUIRED', s.noteRequired(NOTE_MIN, NOTE_MAX));
      // Р-88, Р-257 (шаг 191): снятие ЛЮБОЙ остановки человеком — только со вторым фактором; хранилище и БД (0240) проверяют то же
      const mfa = hasSecondFactor(principal.amr);
      if (!mfa) return fail(403, 'MFA_REQUIRED', s.mfaRequired);
      const result = await live.pipeline.resumePricing(ctx(stop.channelAccountId), stop.stopId, { membershipId: viewer.membershipId, userId: principal.userId, mfa, note: text, at: live.clock.iso() });
      if (result.status === 'MFA_REQUIRED') return fail(403, 'MFA_REQUIRED', s.mfaRequired);
      if (result.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
      if (result.status !== 'RELEASED') return fail(404, 'NOT_ACTIVE', s.notActive);
      return ok({ message: resumeDoneText(world, stop, m), stop: await stopScreen() });
    }

    // Системная остановка витрины [Р-51, Р-52]: ручное снятие — с заметкой
    if (screen === 'halts' && param !== null && parts[5] === 'release') {
      const halt = world.state.halts.find((h) => h.haltId === param && h.releasedAt === null);
      if (!halt) return fail(404, 'NOT_ACTIVE', s.notActive);
      if (!can(viewer.role, 'RELEASE_CHANNEL_HALT')) return fail(403, 'FORBIDDEN', s.forbidden);
      const r = body as Partial<NoteRequest>;
      if (r.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const text = note(r.note);
      if (!text) return fail(400, 'NOTE_REQUIRED', s.noteRequired(NOTE_MIN, NOTE_MAX));
      // Находка 12 ревью шага 15 [Р-88]: ручное снятие системной остановки — со вторым фактором; хранилище и БД проверяют то же
      const mfa = hasSecondFactor(principal.amr);
      if (!mfa) return fail(403, 'MFA_REQUIRED', s.mfaRequired);
      const result = await live.pipeline.releaseHaltManually(ctx(halt.channelAccountId), halt.haltId, { membershipId: viewer.membershipId, userId: principal.userId, mfa }, text);
      return result.released ? ok({ message: s.released, stop: await stopScreen() }) : fail(404, 'NOT_ACTIVE', s.notActive);
    }

    // Р-118: снятие недоверия каналу — только человек с правом, от своего имени, со вторым фактором и заметкой; хранилище и БД проверяют то же
    if (screen === 'distrusts' && param !== null && parts[5] === 'release') {
      const distrust = world.state.distrusts.find((d) => d.distrustId === param && d.releasedAt === null);
      if (!distrust) return fail(404, 'NOT_ACTIVE', s.notActive);
      if (!can(viewer.role, 'RELEASE_CHANNEL_DISTRUST')) return fail(403, 'FORBIDDEN', s.forbidden);
      const r = body as Partial<NoteRequest>;
      if (r.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const text = note(r.note);
      if (!text) return fail(400, 'NOTE_REQUIRED', s.noteRequired(NOTE_MIN, NOTE_MAX));
      const mfa = hasSecondFactor(principal.amr);
      if (!mfa) return fail(403, 'MFA_REQUIRED', s.mfaRequiredDistrust);
      try {
        const result = await live.pipeline.releaseDistrust(ctx(distrust.channelAccountId), distrust.distrustId, { membershipId: viewer.membershipId, userId: principal.userId, mfa }, text);
        return result.released ? ok({ message: s.distrustReleased, stop: await stopScreen() }) : fail(404, 'NOT_ACTIVE', s.notActive);
      } catch (error) {
        // Отказ хранилища или БД (роль, пользователь сессии, второй фактор): текст отказа наружу не отдаётся
        const code = (error as { code?: string }).code;
        if (code === '42501' || /may not|not the membership|permission/i.test(String((error as Error).message))) return fail(403, 'FORBIDDEN', s.forbidden);
        throw error;
      }
    }

    /**
     * Шаг 21, OQ-201: превью стратегии на реальных единицах записи — без фиксации; права на просмотр достаточно. Шаг 30 сделал
     * его ЗАДАНИЕМ: решение считается по каждому предложению каталога, а не по выборке 500 из 10 000. Выборка была ценой
     * синхронного ответа, а не свойством продукта, — и вместе с ответом она исчезла.
     */
    /**
     * Шаг 178 (#39, уточнение Р-140): предпросмотр, сохранение и назначение стратегии принимают выбор — отмеченные, «все подходящие» и снятые;
     * раскрывает его сервер в перечень до прежних проверок: сверка с предпросмотром сравнивает раскрытые перечни (каталог изменился — отказ)
     */
    if (screen === 'strategies' && (param === 'preview' || param === null || param === 'assign') && body.selection !== undefined) {
      const sel = parseOfferSelection(body.selection);
      const ids = sel ? await expandSelection(sel) : null;
      if (!ids) return fail(400, 'BAD_SELECTION', m.ui.selection.bad(MAX_PICKED));
      if (ids.length > MAX_SCOPES) return fail(400, 'TOO_MANY_SCOPES', s.tooManyScopes(ids.length, MAX_SCOPES));
      body.writeScopeIds = ids;
      delete body.all;
      delete body.selection;
    }

    if (screen === 'strategies' && param === 'preview') {
      const parsed = parseStrategyDraft(body.draft);
      if (!parsed.ok) return fail(400, 'BAD_DRAFT', draftProblemsText(parsed.problems, m));
      const ids = scopeIds(body.writeScopeIds, world, body.all);
      if (!ids) return fail(400, 'BAD_SCOPES', s.tooManyScopes(Array.isArray(body.writeScopeIds) ? body.writeScopeIds.length : 0, MAX_SCOPES));
      return createJob('STRATEGY_PREVIEW', { draft: body.draft, ...(body.all === true ? { all: true } : { writeScopeIds: ids }) },
        ids.length, m.ui.jobs.createdPreview);
    }

    /**
     * Предпросмотр, который видел человек, — это ЗАДАНИЕ этого тенанта, лежащее в базе. Сохранение сверяется с ним, а не с
     * заново посчитанным превью: пересчёт по каталогу стоил бы столько же, сколько сам предпросмотр, и мог бы разойтись с
     * показанным по причинам, к человеку отношения не имеющим.
     */
    const confirmedPreview = async (draft: unknown): Promise<{ ok: true; offers: number } | { ok: false; response: ApiResponse }> => {
      const jobId = typeof body.previewJobId === 'string' ? body.previewJobId : null;
      if (!jobId || typeof body.previewToken !== 'string') return { ok: false, response: fail(409, 'PREVIEW_CHANGED', s.previewChanged) };
      const job = jobId ? await live.store.bulkJob(world.tenantId, jobId) : null;
      if (!job || job.kind !== 'STRATEGY_PREVIEW' || job.status !== 'SUCCEEDED') return { ok: false, response: fail(409, 'PREVIEW_CHANGED', s.previewChanged) };
      const result = (job.result ?? {}) as { previewToken?: string; offers?: number; view?: { saveBlocked: string | null }; expected?: unknown };
      if (result.previewToken !== body.previewToken) return { ok: false, response: fail(409, 'PREVIEW_CHANGED', s.previewChanged) };
      /**
       * Черновик и выбор предложений — те же: иначе сохранялось бы не то, что было посчитано. Сравниваются РАЗОБРАННЫЕ
       * черновики, а не тела запросов: параметры задания лежат в jsonb, а он переставляет ключи объекта — отпечаток
       * пришедшего и вернувшегося не совпал бы никогда, и сохранить не удалось бы вовсе.
       */
      const params = job.params as { draft?: unknown; writeScopeIds?: string[]; all?: boolean };
      const asked = parseStrategyDraft(draft);
      const computed = parseStrategyDraft(params.draft);
      // Выбор сравнивается НЕРАСКРЫТЫМ: «весь каталог» — это флаг, и раскрытый список сравнивался бы с пустым (живой прогон)
      const chosen = body.all === true ? [] : (Array.isArray(body.writeScopeIds) ? [...new Set(body.writeScopeIds as string[])] : []);
      if (!asked.ok || !computed.ok
        || fingerprint([computed.draft, params.all === true, params.writeScopeIds ?? []])
           !== fingerprint([asked.draft, body.all === true, chosen])) {
        return { ok: false, response: fail(409, 'PREVIEW_CHANGED', s.previewChanged) };
      }
      // Р-120: чужое ценообразование канала названо своей причиной, а не общим «сохранить нельзя»
      const priced = channelPriced(scopeIds(body.writeScopeIds, world, body.all) ?? []);
      if (priced) return { ok: false, response: fail(400, 'CHANNEL_PRICING_ACTIVE', s.channelPricingActive(priced)) };
      // Находка 3 ревью шага 21 [Р-39]: стратегия, для которой канал не даёт нужных данных конкурентов, не назначается
      if (result.view?.saveBlocked) return { ok: false, response: fail(400, 'STRATEGY_UNAVAILABLE', result.view.saveBlocked) };
      /**
       * Находка 4 ревью шага 21: предпросмотр старше стратегии предложения не сохраняется. Сравниваются стратегии на момент
       * предпросмотра и сейчас — в памяти, по уже прочитанному миру: заново считать предпросмотр по каталогу ради этого
       * незачем. Последнее слово всё равно за хранилищем: тот же набор уходит в задание как `expected` (CONFLICT).
       */
      const ids = scopeIds(body.writeScopeIds, world, body.all) ?? [];
      if (fingerprint(result.expected ?? null) !== fingerprint(currentStrategies(world, ids))) {
        return { ok: false, response: fail(409, 'PREVIEW_CHANGED', s.previewChanged) };
      }
      return { ok: true, offers: result.offers ?? 0 };
    };

    // Сохранение — только того превью, что видел человек: сервер пересчитывает превью и сравнивает токен
    if (screen === 'strategies' && param === null) {
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      if (body.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const parsed = parseStrategyDraft(body.draft);
      if (!parsed.ok) return fail(400, 'BAD_DRAFT', draftProblemsText(parsed.problems, m));
      const ids = scopeIds(body.writeScopeIds, world, body.all);
      if (!ids) return fail(400, 'BAD_SCOPES', s.badRequest);
      const confirmed = await confirmedPreview(body.draft);
      if (!confirmed.ok) return confirmed.response;
      /**
       * Р-139: назначение — фоновое задание. Предпросмотр и его токен остаются здесь: это то, что видел человек, и проверять
       * его надо до создания задания. Растёт с каталогом только запись — она и ушла в задание.
       */
      const strategyId = typeof body.strategyId === 'string' ? body.strategyId : null;
      return createJob('STRATEGY_ASSIGN', { draft: body.draft, ...(body.all === true ? { all: true } : { writeScopeIds: ids }), strategyId, previewJobId: body.previewJobId },
        ids.length, m.ui.jobs.createdStrategy);
    }

    // OQ-169 (шаг 24): существующая версия — выбранным офферам без новой версии; то же превью и тот же токен, что при сохранении
    if (screen === 'strategies' && param === 'assign') {
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      if (body.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const item = strategiesView(world, m, true).strategies.find((x) => x.strategyId === body.strategyId && x.version === body.version);
      if (!item) return fail(404, 'STRATEGY_NOT_FOUND', s.notFound);
      if (!item.assignable) return fail(400, 'VERSION_NOT_ACTIVE', s.versionNotActive);
      const ids = scopeIds(body.writeScopeIds, world, body.all);
      if (!ids) return fail(400, 'BAD_SCOPES', s.badRequest);
      const confirmed = await confirmedPreview(body.draft ?? item.draft);
      if (!confirmed.ok) return confirmed.response;
      // Р-139: назначение существующей версии — то же фоновое задание: для продавца это одна операция над каталогом
      return createJob('STRATEGY_ASSIGN', { strategyId: item.strategyId, version: item.version, ...(body.all === true ? { all: true } : { writeScopeIds: ids }), previewJobId: body.previewJobId },
        ids.length, m.ui.jobs.createdStrategy);
    }

    // OQ-169: снять стратегию с офферов — только при выключенном репрайсинге
    if (screen === 'strategies' && param === 'unassign') {
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      if (body.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      const ids = scopeIds(body.writeScopeIds, world, body.all);
      if (!ids) return fail(400, 'BAD_SCOPES', s.badRequest);
      const result = await live.store.unassignStrategy(world.tenantId, { writeScopeIds: ids, expected: currentStrategies(world, ids) },
        { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) });
      if (result.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
      if (result.status === 'CONFLICT') return fail(409, 'PREVIEW_CHANGED', s.previewChanged);
      if (result.status === 'INVALID' && result.cause === 'REPRICING_ENABLED') {
        const scope = result.writeScopeId ? scopeById(world, result.writeScopeId) : undefined;
        return fail(400, 'REPRICING_ENABLED', s.repricingEnabledUnassign(scope ? unitOf(world, scope, m).label : m.ui.common.noValue));
      }
      if (result.status !== 'UNASSIGNED') return fail(400, result.cause, s.badRequest);
      return ok({ message: m.ui.strategies.unassigned, strategies: await strategiesScreen(true) } satisfies StrategySaveResponse);
    }

    /**
     * Шаг 102 [Р-227]: режим распродажи одного предложения. Включение — владелец или менеджер, со вторым фактором, подтверждением убытка
     * и запиской («движение забора», исключение из Р-144); выключение — одним действием. Последнее слово — за базой (0197): её отказ
     * хранилище переводит в причину, и экран называет её словами
     */
    if (screen === 'bounds' && param !== null && parts[5] === 'clearance') {
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      const scope = scopeById(world, param);
      if (!scope) return fail(404, 'SCOPE_NOT_FOUND', s.notFound);
      const actor = { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) };
      const texts = m.ui.bounds.clearance;
      if (parts[6] === 'disable') {
        const off = await live.store.disableClearance(world.tenantId, { writeScopeId: param, note: typeof body.note === 'string' ? body.note : null }, actor);
        if (off.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
        if (off.status === 'NOT_ACTIVE') return fail(409, 'CLEARANCE_NOT_ACTIVE', texts.causes.NOT_ACTIVE);
        const view = await boundsPage(param);
        return ok({ message: texts.disabled, bounds: view });
      }
      if (parts[6] !== undefined) return fail(404, 'NOT_FOUND', s.notFound);
      const floorMinor = typeof body.floorMinor === 'number' ? body.floorMinor : NaN;
      const endsAt = typeof body.endsAt === 'string' && body.endsAt !== '' && Number.isFinite(Date.parse(body.endsAt)) ? new Date(body.endsAt).toISOString() : null;
      const on = await live.store.enableClearance(world.tenantId, {
        writeScopeId: param, floorMinor, currency: scope.currency, endsAt, note: typeof body.note === 'string' ? body.note : '', acknowledged: body.acknowledged === true,
      }, actor);
      if (on.status === 'FORBIDDEN') return fail(403, 'FORBIDDEN', s.forbidden);
      if (on.status === 'MFA_REQUIRED') return fail(403, 'MFA_REQUIRED', texts.causes.MFA_REQUIRED);
      if (on.status === 'INVALID') return fail(400, on.cause, texts.causes[on.cause]);
      return ok({ message: texts.enabled, bounds: await boundsPage(param) });
    }

    /**
     * Шаг 187 (письмо Мердана 28.11, §5): себестоимость и комиссии одного предложения — вводом на его странице, без таблицы. Правом цен (владелец
     * и менеджер), без второго фактора [Р-144]; пустое поле не меняет значения; валюта — предложения. Окно массовой правки держит база
     */
    if (screen === 'bounds' && param !== null && parts[5] === 'cost') {
      if (req.method !== 'POST' || parts[6] !== undefined) return fail(404, 'NOT_FOUND', s.notFound);
      const t = m.ui.bounds.costEntry;
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', t.causes.FORBIDDEN);
      const scope = scopeById(world, param);
      if (!scope) return fail(404, 'SCOPE_NOT_FOUND', t.causes.SCOPE_NOT_FOUND);
      const text = (key: string) => (typeof body[key] === 'string' ? (body[key] as string).trim() : '');
      const unitCost = text('unitCost') === '' ? undefined : parseAmountInput(text('unitCost'));
      const feeRate = text('feePercent') === '' ? undefined : parsePercentInput(text('feePercent'));
      const fixedFee = text('fixedFee') === '' ? undefined : parseAmountInput(text('fixedFee'));
      if (unitCost === null || fixedFee === null || feeRate === null || (feeRate !== undefined && feeRate < 0)) return fail(400, 'AMOUNT_INVALID', t.causes.AMOUNT_INVALID);
      const saved = await live.store.setOfferCost(world.tenantId, {
        writeScopeId: param, currency: scope.currency,
        ...(unitCost !== undefined ? { unitCostMinor: unitCost } : {}), ...(feeRate !== undefined ? { feeRateBp: feeRate } : {}), ...(fixedFee !== undefined ? { fixedFeeMinor: fixedFee } : {}),
      }, { membershipId: viewer.membershipId, userId: principal.userId, mfa: hasSecondFactor(principal.amr) });
      switch (saved.status) {
        case 'SAVED': return ok({ message: t.saved, bounds: await boundsPage(param) });
        case 'FORBIDDEN': return fail(403, 'FORBIDDEN', t.causes.FORBIDDEN);
        case 'MFA_REQUIRED': return fail(403, 'MFA_REQUIRED_WINDOW', t.causes.MFA_REQUIRED_WINDOW);
        case 'INVALID': return fail(saved.cause === 'SCOPE_NOT_FOUND' ? 404 : 400, saved.cause, t.causes[saved.cause]);
      }
    }

    /**
     * Р-139 (шаг 30): применение правки границ — фоновое задание. Запрос только создаёт его: и пересчёт различий, и сама
     * запись растут с размером каталога, поэтому оба остались внутри задания, а не в ожидании ответа.
     */
    if (screen === 'bounds' && param === 'apply') {
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      if (body.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
      /**
       * Задача D шага 31: применение ссылается на ЗАДАНИЕ экрана различий, а не пересылает запрос заново. Набор правок уже
       * посчитан — применять его второй раз посчитанным значило бы делать работу по каталогу дважды (44 секунды вместо
       * двадцати), и при этом применять НЕ ТО, что показано, а пересчитанное.
       */
      const planJobId = typeof body.planJobId === 'string' ? body.planJobId : null;
      if (!planJobId || typeof body.planToken !== 'string') return fail(409, 'PLAN_CHANGED', s.planChanged);
      const plan = await live.store.bulkJob(world.tenantId, planJobId);
      const planResult = (plan?.result ?? {}) as { planToken?: string; offers?: number };
      if (!plan || plan.kind !== 'BOUNDS_PLAN' || plan.status !== 'SUCCEEDED' || planResult.planToken !== body.planToken) {
        return fail(409, 'PLAN_CHANGED', s.planChanged);
      }
      /**
       * Применяет тот, кто СМОТРЕЛ (находка 5 ревью шага 31). Обещание «применяется ровно то, что видел человек» держится
       * токеном экрана; но токен лежит в задании того же тенанта, и без этой проверки другой участник применил бы правку
       * каталога, ни разу не открыв экран различий.
       */
      if (plan.createdByMembershipId !== viewer.membershipId) return fail(409, 'PLAN_CHANGED', s.planChanged);
      const asked = planResult.offers ?? 0;
      /**
       * Р-88, Р-135, Р-144: правка границ БОЛЬШЕ ЧЕМ ОДНОГО предложения — со вторым фактором, правка одного — без него.
       * Объём виден здесь, из посчитанного экрана различий, поэтому здесь и проверяется: сказать об этом до создания задания
       * честнее, чем отказом задания через минуту. Последнее слово всё равно за базой — `bounds_mass_edit_requires_mfa`.
       */
      if (asked > 1 && !hasSecondFactor(principal.amr)) return fail(403, 'MFA_REQUIRED', s.mfaRequiredBounds);
      return createJob('BOUNDS_EDIT', { planJobId, planToken: body.planToken }, asked, m.ui.jobs.createdBounds);
    }

    /**
     * Шаг 21, задача D шага 31: экран различий массовой правки — тоже ЗАДАНИЕ. База вычисляет итог в откатываемой транзакции
     * по всему каталогу; держать это в запросе значило бы ждать ответа секунды, а потом повторять ту же работу при применении.
     */
    /**
     * Шаг 177 (#39, уточнение Р-140): выбор виден всегда — сколько выбрано, сколько из этого вне текущего вида, какие показанные строки выбраны
     * и, по «Review selection», страница только выбранного. Ничего не меняет: отвечает каждому, кто видит экран
     */
    if (screen === 'bounds' && param === 'selection') {
      const sel = parseOfferSelection(body.selection);
      const view = filterParamsOf(body.view ?? {});
      const shown = Array.isArray(body.shown) && body.shown.length <= 200 && body.shown.every((x) => typeof x === 'string') ? body.shown as string[] : null;
      const review = body.review === undefined || body.review === null ? null : parseListQuery(new URLSearchParams(Object.entries(body.review as Record<string, unknown>).map(([k, v]) => [k, String(v)])));
      if (!sel || !view || !shown || (body.review !== undefined && body.review !== null && !review)) return fail(400, 'BAD_SELECTION', m.ui.selection.bad(MAX_PICKED));
      const selected = await expandSelection(sel);
      const inView = await matchingIds(view);
      if (!selected || !inView) return fail(400, 'BAD_SELECTION', m.ui.selection.bad(MAX_PICKED));
      const chosen = new Set(selected);
      const viewSet = new Set(inView);
      const reviewPage = review ? pageOf(selected, review, m) : null;
      const reviewWorld = reviewPage ? await load(reviewPage.items) : null;
      return ok({
        selected: selected.length, outsideView: selected.filter((id) => !viewSet.has(id)).length,
        shownSelected: shown.filter((id) => chosen.has(id)),
        review: reviewPage && reviewWorld ? {
          items: boundsItemsOf(productList(reviewWorld, m, review!, undefined, { scopeIds: reviewPage.items, offset: clampOffset(review!, selected.length), total: selected.length,
            matched: selected.length, enabled: 0, stopped: 0, off: 0, applying: 0, pricingHealthIssues: false })),
          page: reviewPage.page,
        } : null,
      });
    }

    if (screen === 'bounds' && param === 'plan') {
      if (!can(viewer.role, 'MANAGE_PRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      /**
       * Шаг 177 (#39, уточнение Р-140): правка принимает выбор — отмеченные, «все подходящие» и снятые; раскрывает его сервер (тело запроса
       * не выдержало бы перечня каталога, шаг 29). Задание получает уже раскрытый перечень — считается ровно то, что выбрано сейчас
       */
      if (body.request && typeof body.request === 'object' && 'selection' in (body.request as Record<string, unknown>)) {
        const raw = body.request as Record<string, unknown>;
        const sel = parseOfferSelection(raw.selection);
        const ids = sel ? await expandSelection(sel) : null;
        if (!ids) return fail(400, 'BAD_SELECTION', m.ui.selection.bad(MAX_PICKED));
        if (ids.length > MAX_SCOPES) return fail(400, 'TOO_MANY_SCOPES', s.tooManyScopes(ids.length, MAX_SCOPES));
        body.request = { writeScopeIds: ids, ...(raw.min ? { min: raw.min } : {}), ...(raw.max ? { max: raw.max } : {}) };
      }
      const request = parseBoundsEditRequest(body.request);
      if (!request) {
        const asked = Array.isArray((body.request as { writeScopeIds?: unknown[] })?.writeScopeIds) ? ((body.request as { writeScopeIds: unknown[] }).writeScopeIds).length : 0;
        return asked > MAX_SCOPES ? fail(400, 'TOO_MANY_SCOPES', s.tooManyScopes(asked, MAX_SCOPES)) : fail(400, 'BAD_REQUEST', s.badRequest);
      }
      // Разбор запроса дёшев и остаётся в запросе: продавец узнаёт о неверной правке сразу, а не отказом задания
      const { problems } = expandBoundsEdit(world, request);
      /**
       * Шаг 174 (BUG-02): отказ — ОДИН текст словами: предложения — подписью, суммы — с валютой, первые десять по имени и число остальных
       * (на каталоге склейка всех проблем давала мегабайтный ответ — находка 12); минимум выше максимума виден здесь, до задания
       */
      if (problems.length > 0) return fail(400, 'BAD_EDIT', boundsProblemsText(world, problems, m));
      const asked = request.all === true ? world.state.scopes.length : request.writeScopeIds.length;
      return createJob('BOUNDS_PLAN', { request: body.request }, asked, m.ui.jobs.createdPlan);
    }

    /**
     * Шаг 99 [Р-224, Р-225]: импорты продавца — шаблон, примерка, применение ровно примерки. Все три — задания [Р-139]: запрос только
     * проверяет право и создаёт задание, файл разбирает и сравнивает с данными фоновый исполнитель. Право — на вид импорта: себестоимость,
     * границы и стратегии ведёт тот, кто правит цены; остатки — тот, кто ведёт каталог [Р-152]
     */
    if (screen === 'imports') {
      const kind = IMPORT_KIND_LIST.find((k) => k === body.kind);
      if (!kind) return fail(400, 'BAD_REQUEST', s.badRequest);
      // Шаг 112 [Р-238]: описание товара (цвет) ведёт тот, кто ведёт каталог, — как остатки
      const right = kind === 'STOCK' || kind === 'PRODUCTS' ? 'MANAGE_CATALOG' : 'MANAGE_PRICING';
      const stockSourceId = typeof body.stockSourceId === 'string' ? body.stockSourceId : null;
      const ownSource = async () => {
        if (kind !== 'STOCK') return true;
        const source = stockSourceId ? (await live.stock.stockSources(world.tenantId)).find((x) => x.stockSourceId === stockSourceId) : undefined;
        return source?.mode === 'INTERNAL_POOL';
      };
      // Шаблон ничего не меняет: его скачивает любой участник, как выгрузку [Р-143]
      if (param === 'template') {
        if (!(await ownSource())) return fail(400, 'BAD_SOURCE', m.ui.imports.noStockSource);
        return createJob('IMPORT_TEMPLATE', { importKind: kind, format: body.format === 'xlsx' ? 'xlsx' : 'csv', ...(stockSourceId ? { stockSourceId } : {}), fileWorkspace },
          null, m.ui.jobs.createdTemplate);
      }
      if (!can(viewer.role, right)) return fail(403, 'FORBIDDEN', m.ui.imports.noRight);
      if (param === 'check') {
        if (typeof body.content !== 'string' || body.content === '') return fail(400, 'BAD_FILE', s.badRequest);
        if (!(await ownSource())) return fail(400, 'BAD_SOURCE', m.ui.imports.noStockSource);
        const name = typeof body.fileName === 'string' && body.fileName.trim() !== '' ? body.fileName.trim().slice(0, 200) : 'import';
        return createJob('IMPORT_CHECK', {
          importKind: kind, fileName: name, content: body.content, ...(stockSourceId ? { stockSourceId } : {}), fileWorkspace,
          ...(TABLE_ENCODINGS.includes(body.encoding as never) ? { encoding: body.encoding } : {}),
          ...(body.mapping && typeof body.mapping === 'object' ? { mapping: body.mapping } : {}),
        }, null, m.ui.jobs.createdCheck);
      }
      if (param === 'apply') {
        if (body.confirmed !== true) return fail(400, 'NOT_CONFIRMED', s.notConfirmed);
        /**
         * Применяется ровно ТА примерка, что видел человек: своя (того же участника), того же вида импорта, завершённая и с тем же
         * отпечатком. Файл с ошибками и примерка без изменений отказывают здесь, до задания, — продавец узнаёт это сразу. Пересчёт
         * примерки по текущим данным делает задание: изменилось — отказ с причиной и строкой журнала
         */
        const checkJobId = typeof body.checkJobId === 'string' ? body.checkJobId : null;
        const checked = checkJobId ? await live.store.bulkJob(world.tenantId, checkJobId) : null;
        const result = (checked?.result ?? {}) as { token?: string; changed?: number; rejected?: number };
        if (!checked || checked.kind !== 'IMPORT_CHECK' || checked.status !== 'SUCCEEDED' || (checked.params as { importKind?: unknown }).importKind !== kind
          || checked.createdByMembershipId !== viewer.membershipId || typeof body.checkToken !== 'string' || result.token !== body.checkToken) {
          return fail(409, 'CHECK_CHANGED', m.ui.jobs.errors.CHECK_MISSING);
        }
        if ((result.rejected ?? 0) > 0) return fail(409, 'HAS_ERRORS', m.ui.imports.applyBlocked.errors(result.rejected ?? 0));
        if ((result.changed ?? 0) === 0) return fail(409, 'NOTHING_TO_APPLY', m.ui.imports.applyBlocked.nothing);
        // Р-135: массовый импорт себестоимости и границ — только со вторым фактором; база требует его и сама
        if ((kind === 'COSTS' || kind === 'BOUNDS') && !hasSecondFactor(principal.amr)) return fail(403, 'MFA_REQUIRED', m.ui.imports.mfa);
        return createJob(APPLY_JOB_OF[kind], { checkJobId, checkToken: body.checkToken }, result.changed ?? null, m.ui.jobs.createdImport, m.ui.imports.mfa);
      }
      return fail(404, 'NOT_FOUND', s.notFound);
    }

    // Шаг 12, G и Р-77: включение с предупреждениями по типу стратегии
    if (screen === 'scopes' && param !== null && parts[5] === 'enable') {
      const scope = world.state.scopes.find((x) => x.writeScopeId === param);
      if (!scope) return fail(404, 'SCOPE_NOT_FOUND', s.notFound);
      if (!can(viewer.role, 'ENABLE_REPRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      const result = await live.pipeline.enableRepricing(ctx(scope.channelAccountId), scope.writeScopeId, { acknowledgeWarnings: body.acknowledgeWarnings === true, userId: principal.userId });
      return ok({
        enabled: result.enabled, problems: result.problems.map((p) => describe(p, m)), warnings: result.warnings.map((w) => describe(w, m)),
      } satisfies EnableResult);
    }
    /**
     * Шаг 118: выключение автоцены одного предложения — тем же правом, что включение (владелец и менеджер), без второго фактора (Р-225); записка — по
     * желанию. Выключить можно только включённое: иначе 409 с тем, в каком режиме предложение
     */
    if (screen === 'scopes' && param !== null && parts[5] === 'disable') {
      const scope = world.state.scopes.find((x) => x.writeScopeId === param);
      if (!scope) return fail(404, 'SCOPE_NOT_FOUND', s.notFound);
      if (!can(viewer.role, 'ENABLE_REPRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      const note = typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : null;
      if (note !== null && note.length > PRICING_SWITCH_NOTE_MAX) return fail(400, 'NOTE_TOO_LONG', m.ui.enabled.disable.noteTooLong(PRICING_SWITCH_NOTE_MAX));
      const result = await live.pipeline.disableRepricing(ctx(scope.channelAccountId), scope.writeScopeId, { userId: principal.userId, note });
      if (!result.disabled) return fail(409, 'NOT_ENABLED', m.ui.enabled.disable.notOn);
      return ok({ disabled: true } satisfies DisableResult);
    }
    /**
     * Шаг 196.1 (D-04, решение владельца 2026-12-13) [Р-115]: снять блок предложения (Amazon Automate Pricing выключен в Seller Central) —
     * тем же правом, что включение и выключение (владелец и менеджер). Поправки владельца до слияния: со вторым фактором, как любое
     * возобновление цен [Р-88, Р-257], и только блок, причину которого продавец устраняет сам в канале (список — в базе, 0245); иначе — отказ с
     * названной причиной. Хранилище и база проверяют то же. Снова заблокировать может следующее наблюдение канала. Не заблокировано — 409
     */
    if (screen === 'scopes' && param !== null && parts[5] === 'resume') {
      const scope = world.state.scopes.find((x) => x.writeScopeId === param);
      if (!scope) return fail(404, 'SCOPE_NOT_FOUND', s.notFound);
      if (!can(viewer.role, 'ENABLE_REPRICING')) return fail(403, 'FORBIDDEN', s.forbidden);
      const mfa = hasSecondFactor(principal.amr);
      if (!mfa) return fail(403, 'MFA_REQUIRED', m.ui.enabled.resume.mfa);
      const result = await live.pipeline.resumeRepricing(ctx(scope.channelAccountId), scope.writeScopeId, { userId: principal.userId, mfa });
      switch (result.status) {
        case 'RESUMED': return ok({ resumed: true } satisfies ResumeResult);
        case 'MFA_REQUIRED': return fail(403, 'MFA_REQUIRED', m.ui.enabled.resume.mfa);
        case 'NOT_BLOCKED': return fail(409, 'NOT_BLOCKED', m.ui.enabled.resume.notBlocked);
        case 'NOT_SELF_RESOLVABLE': {
          const cause = result.reason === null ? null : (m.values as Record<string, string | undefined>)[result.reason] ?? null;
          return fail(409, 'BLOCK_NOT_SELF_RESOLVABLE', m.ui.enabled.resume.notSelfResolvable(cause));
        }
      }
    }
    return fail(404, 'NOT_FOUND', s.notFound);
  }, { largeBody });
}

export type StandIdentityMode = { kind: 'simulator' } | { kind: 'oidc'; issuer: string; audience: string; jwksUrl: string };

const OIDC_VARS = ['OIDC_ISSUER', 'OIDC_AUDIENCE', 'OIDC_JWKS_URL'] as const;

/**
 * Режим входа стенда — только явно: STAND_IDENTITY=simulator (имитатор поставщика, синтетические пользователи) или
 * STAND_IDENTITY=oidc (настоящий поставщик, нужны все три OIDC_*). Опечатка или неполная конфигурация — отказ запуска,
 * а не молчаливый имитатор с открытой выдачей токенов; имитатор при заданных OIDC_* тоже не запускается.
 */
export function resolveStandIdentityMode(env: Readonly<Record<string, string | undefined>>): StandIdentityMode {
  const present = OIDC_VARS.filter((v) => env[v]);
  if (env.STAND_IDENTITY === 'oidc') {
    const missing = OIDC_VARS.filter((v) => !env[v]);
    if (missing.length > 0) throw new Error(`STAND_IDENTITY=oidc requires ${OIDC_VARS.join(', ')}; missing: ${missing.join(', ')}`);
    if (!/^https:\/\//.test(env.OIDC_ISSUER!) || !/^https:\/\//.test(env.OIDC_JWKS_URL!)) throw new Error('OIDC_ISSUER and OIDC_JWKS_URL must be https URLs');
    return { kind: 'oidc', issuer: env.OIDC_ISSUER!, audience: env.OIDC_AUDIENCE!, jwksUrl: env.OIDC_JWKS_URL! };
  }
  if (env.STAND_IDENTITY === 'simulator') {
    if (present.length > 0) throw new Error(`STAND_IDENTITY=simulator refuses ${present.join(', ')}: the simulator issues tokens for any stand role`);
    return { kind: 'simulator' };
  }
  throw new Error('STAND_IDENTITY must be "simulator" or "oidc": the stand does not choose the sign-in mode on its own');
}

const MAX_BODY_BYTES = 64 * 1024;
/**
 * Ревью шага 28, находка 6: массовый импорт — это файл продавца, и 64 КиБ хватало примерно на 2 180 строк при объявленном пределе
 * базы в 200 000 (`row_count <= 200000`). Выгрузка живого прогона (10 000 строк) — 229 КБ, в base64 — 305 КБ. Предел пути импорта
 * взят от предела базы: 200 000 строк типичной выгрузки — это ~24 МБ, в base64 — ~32 МБ.
 */
const MAX_IMPORT_BODY_BYTES = 48 * 1024 * 1024;
/**
 * Файлы продавца (себестоимость, остатки) и ЛЮБАЯ партия Inbound API: их предел выше, чем у обычного запроса экрана.
 *
 * Находка 10 ревью шага 36: `/inbound/v1/orders` в этот список не входил, и объявленный предел в 5000 заказов был
 * недостижим — 5000 номеров заказов весят ~200 КБ, то есть склад получал 413 вместо ответа. Нашлось замером: предел,
 * который никто не проверял по времени, не проверяли и по размеру.
 */
/**
 * Находка 6 ревью шага 37: предел выбирается ДО чтения тела — иначе тело пришлось бы читать, чтобы узнать, кто его шлёт.
 * Шаг 219 (P0 владельца): «предъявил заголовок» ничего не доказывает — большой предел даётся только после ПРОВЕРКИ входа тем же
 * механизмом, что у обработчика (`largeBody` из `createStandApi`), и только на точном маршруте; без проверки — малый предел.
 */
/** Шаг 219: точные маршруты большого тела — импорт файла и Inbound API; подстрока адреса больше не подходит */
const IMPORT_CHECK_ROUTE = /^\/api\/worlds\/[^/]+\/imports\/check$/;
const INBOUND_LARGE_ROUTE = /^\/inbound\/v1\/(?:stock|orders)$/;
/** Шаг 219: проверка большого тела — точный маршрут и настоящий вход; без неё — малый предел */
export type LargeBodyCheck = (req: { method: string; url: string; authorization?: string; idToken?: string }) => Promise<boolean>;

/**
 * Шаг 52 (OWASP A05, самопроверка — docs/evidence/step52-owasp.md): заголовки безопасности каждого ответа консоли, страницы и API.
 * Консоль не встраивается в чужие страницы (frame-ancestors, X-Frame-Options), тип содержимого не угадывается, адрес страницы не уходит
 * третьим сторонам в Referer (ссылка приглашения несёт токен во фрагменте — фрагмент браузер и так не шлёт). Полная политика
 * источников скриптов и соединений — отдельной строкой плана: ей нужен адрес поставщика identity из конфигурации
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/**
 * Шаг 53 (OWASP A05): полная политика содержимого консоли. Страница — только свои скрипты, стили и картинки, без встроенного кода;
 * соединения — свой адрес и поставщик входа (страница читает его настройки и меняет код на токен, PKCE). Конечная точка токена должна
 * жить на адресе поставщика — у ZITADEL так и есть; иначе её адрес добавляется сюда
 */
export function consoleContentSecurityPolicy(identityOrigins: readonly string[]): string {
  const origins = [...new Set(identityOrigins.flatMap((u) => { try { return [new URL(u).origin]; } catch { return []; } }))];
  return [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
    `connect-src ${["'self'", ...origins].join(' ')}`,
    "frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'", "form-action 'self'",
  ].join('; ');
}

/**
 * Шаг 66 (OQ-248): предел ответа экрана. Экран отдаёт страницу, а не каталог: самый большой ответ экрана на 10 000 предложений —
 * 98 КБ (шаг 57), на 50 000 — страница товаров 50 КБ. Ответ больше предела — признак экрана, забывшего страницу: он не уходит
 * вовсе (500 со своим кодом), а журнал называет маршрут и размер. Файлы выгрузок идут своим путём [Р-145] и под предел не попадают
 */
export const SCREEN_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

/** Тело JSON-ответа экрана с пределом: больше предела — 500 RESPONSE_TOO_LARGE и строка журнала с маршрутом и размером, без содержимого */
export function screenBody(r: Pick<ApiResponse, 'status' | 'body'>, route = ''): { status: number; body: string } {
  const body = JSON.stringify(r.body);
  const bytes = Buffer.byteLength(body);
  if (bytes <= SCREEN_RESPONSE_MAX_BYTES) return { status: r.status, body };
  console.log(JSON.stringify({ level: 'ERROR', code: 'SCREEN_RESPONSE_TOO_LARGE', route, bytes, limit: SCREEN_RESPONSE_MAX_BYTES }));
  return { status: 500, body: JSON.stringify({ error: { code: 'RESPONSE_TOO_LARGE', message: 'response exceeds the screen limit' } }) };
}

function send(res: ServerResponse, r: ApiResponse, route = '', method = 'GET'): void {
  if (r.file) {
    res.writeHead(r.status, {
      // У двоичного файла кодировки текста нет — она бывает только у CSV
      'content-type': typeof r.file.content === 'string' ? `${r.file.contentType}; charset=utf-8` : r.file.contentType, 'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${r.file.fileName.replace(/[^\w.\-]/g, '_')}"`,
    });
    res.end(r.file.content);
    return;
  }
  /**
   * Предел — у ЭКРАНОВ (чтение мира). Ответ записи или Inbound API приходит после фиксации: подменить его отказом значило бы сказать
   * «не применено» о применённом (ревью шага 66, находка 7)
   */
  const screen = method === 'GET' && route.startsWith('/api/worlds/') ? screenBody(r, route) : { status: r.status, body: JSON.stringify(r.body) };
  if (screen.status !== r.status) {
    res.writeHead(screen.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(screen.body);
    return;
  }
  const body = screen.body;
  res.writeHead(r.status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(r.setCookies ? { 'set-cookie': r.setCookies } : {}),
    ...(r.retryAfterSeconds !== undefined ? { 'retry-after': String(r.retryAfterSeconds) } : {}),
  });
  res.end(body);
}

/**
 * HTTP-слой стенда: предел тела запроса, разбор JSON и перехват ошибок. Р-136 (шаг 29, ревью, находка 1): он вынесен из точки
 * входа именно затем, чтобы живой прогон шёл ЧЕРЕЗ НЕГО. Прогон, зовущий `createStandApi` напрямую, не видит ни предела тела, ни
 * битого JSON — а это ровно тот класс дефекта, ради которого принято Р-136 (на шаге 28 импорт не проходил из-за предела в 64 КиБ).
 */
/**
 * Шаг 53 (OWASP A04, самопроверка шага 52): ограничение частоты запросов консоли — страница, API и Inbound API идут через этот слой.
 * Скользящее окно в минуту на АДРЕС клиента. Шаг 218 (P0 владельца): источник адреса назван явно (`clientAddress`). `socket` — адрес
 * сокета (стенд, локальный запуск). `cloudflare` — только `CF-Connecting-IP`, его ставит край Cloudflare, а консоль за туннелем видит
 * один сокет cloudflared; `X-Forwarded-For` клиент присылает сам, и прежний ключ по его ПЕРВОМУ адресу давал клиенту выбирать себе
 * счётчик. `proxy` — ПОСЛЕДНИЙ адрес цепочки `X-Forwarded-For`, его дописал наш Caddy (промышленный профиль). Нет заголовка или он не
 * адрес — сокет.
 *
 * Шаг 54 (ревью шага 53, находки 1–2): ключ — только адрес, а не отпечаток заголовка Authorization. Заголовок до проверки входа
 * ничего не доказывает: выдуманный токен на каждый запрос давал новый счётчик, и предел не действовал вовсе. Запрос с заголовком
 * получает БОЛЬШИЙ предел того же счётчика адреса — выдуманные токены одного адреса делят один бюджет. Ключей не больше `maxClients`
 * (вытесняется давно молчавший), просроченные убирает таймер, а не запрос — у атакующего нет способа сделать запрос дорогим.
 * Процессный счётчик: у нескольких реплик свой у каждой — поэтому реплика одна, и это держит страж конфигурации (шаг 54, п. 3)
 */
/** Шаг 218: адрес клиента из доверенного источника; заголовок, присланный клиентом, нового клиента не создаёт */
export function clientAddressOf(source: ClientAddressSource, headers: Record<string, string | string[] | undefined>, remoteAddress: string | undefined): string {
  const socket = remoteAddress ?? 'unknown';
  if (source === 'cloudflare') {
    const cf = typeof headers['cf-connecting-ip'] === 'string' ? headers['cf-connecting-ip'].trim() : '';
    return isIP(cf) ? cf : socket;
  }
  if (source === 'proxy') {
    const chain = typeof headers['x-forwarded-for'] === 'string' ? headers['x-forwarded-for'].split(',').map((x) => x.trim()).filter(Boolean) : [];
    const last = chain[chain.length - 1] ?? '';
    return isIP(last) ? last : socket;
  }
  return socket;
}

export interface RateLimitConfig {
  /** Запросов в минуту на адрес, если запрос предъявляет вход (токен или ключ Inbound API) */
  authorizedPerMinute: number;
  /** Запросов в минуту на адрес без входа (страница, гость демо до входа) */
  anonymousPerMinute: number;
  /** Шаг 218: откуда адрес клиента — сокет, край Cloudflare или наш прокси */
  clientAddress: ClientAddressSource;
  now?: () => number;
  /** Предел числа адресов в памяти; по умолчанию 20 000 */
  maxClients?: number;
}

/**
 * Шаг 55 (ревью шага 54, находка 5): ключ адреса. IPv6 — префикс /64: у любого VPS их тысячи, и адрес на запрос обходил бы предел и
 * вытеснял счётчики законных клиентов; IPv4 и IPv4 в IPv6 (::ffff:a.b.c.d) — адрес целиком
 */
export function clientKeyOf(address: string): string {
  const a = address.replace(/^\[|\]$/g, '').toLowerCase();
  if (!a.includes(':') || /^::ffff:\d+\.\d+\.\d+\.\d+$/.test(a)) return a.replace(/^::ffff:/, '');
  const [head, tail = ''] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export function createRateLimiter(config: RateLimitConfig) {
  const now = config.now ?? systemClock.nowMs;
  const maxClients = config.maxClients ?? 20_000;
  // Порядок вставки Map — порядок последнего обращения: адрес переставляется в конец при каждом запросе
  const hits = new Map<string, number[]>();
  const sweep = () => { const edge = now() - 60_000; for (const [k, v] of hits) if (v[v.length - 1]! <= edge) hits.delete(k); };
  const timer = setInterval(sweep, 30_000);
  timer.unref();
  const check = (headers: Record<string, string | string[] | undefined>, remoteAddress: string | undefined): { ok: true } | { ok: false; retryAfterSeconds: number } => {
    const auth = typeof headers.authorization === 'string' && headers.authorization.length > 0;
    const address = clientKeyOf(clientAddressOf(config.clientAddress, headers, remoteAddress));
    /**
     * Шаг 55 (ревью шага 54, находка 4): у адреса ДВА счётчика — без входа и с заголовком входа. Общий счётчик ломал офис за одним NAT:
     * вкладка экрана заданий выбирала анонимный предел адреса, и перезагрузка страницы любым сотрудником получала 429. Выдуманные токены
     * одного адреса по-прежнему делят один бюджет «с заголовком» (находка 1 ревью шага 53)
     */
    const key = `${auth ? 'auth' : 'anon'}|${address}`;
    const limit = auth ? config.authorizedPerMinute : config.anonymousPerMinute;
    const t = now();
    const list = (hits.get(key) ?? []).filter((x) => x > t - 60_000);
    hits.delete(key);
    if (list.length >= limit) {
      hits.set(key, list);
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((list[list.length - limit]! + 60_000 - t) / 1000)) };
    }
    list.push(t);
    hits.set(key, list);
    // Жёсткий потолок памяти: вытесняется адрес, молчавший дольше всех (первый в порядке обращения)
    while (hits.size > maxClients) hits.delete(hits.keys().next().value!);
    return { ok: true };
  };
  return Object.assign(check, { size: () => hits.size, close: () => clearInterval(timer) });
}

/**
 * Шаг 164: параметры запроса в строке медленного запроса. Значения — только у параметров выборки без текста продавца (период, вид, исход,
 * страница, порядок, фильтры-перечисления); у остальных (поиск, записка, идентификаторы) — только имя: строка журнала не несёт ни текста
 * поиска, ни данных продавца
 */
const SLOW_QUERY_VALUES = new Set(['period', 'kind', 'outcome', 'limit', 'offset', 'sort', 'dir', 'group', 'status', 'channel', 'attention', 'setup', 'tab', 'format', 'since', 'until']);
export function slowQuery(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of params) out[key] = SLOW_QUERY_VALUES.has(key) ? value.slice(0, 40) : '…';
  return out;
}

export function createStandServer(
  handle: ((req: ApiRequest) => Promise<ApiResponse>) & { largeBody?: LargeBodyCheck }, locale: Locale = 'de',
  /**
   * Р-159 (шаг 37): тот же HTTP-слой отдаёт и СОБРАННЫЙ интерфейс — разворачиваемая консоль не поднимает второго сервера
   * рядом. Адреса API и файлы страницы не пересекаются: всё, что начинается с `/api/` и `/inbound/`, идёт обработчику,
   * остальное — файлам сборки. Стенд разработчика запускается без этого параметра: интерфейс ему даёт vite.
   */
  serveStatic?: (pathname: string) => { status: number; contentType: string; body: Buffer; cacheControl: string } | null,
  /**
   * Шаг 121 (QA-A): `build` — какой код работает; `/healthz` называет её раньше раздачи файлов страницы (иначе он отдавал бы страницу с
   * кодом 200) и без предела частоты: проверку здоровья зовут развёртывание и туннель, а не человек
   */
  options: {
    rateLimit?: RateLimitConfig; contentSecurityPolicy?: string; build?: BuildInfo | null;
    /** Шаг 164: запрос API дольше этого числа миллисекунд оставляет строку журнала `SLOW_REQUEST`; без него — строк нет */
    slowRequestMs?: number | null;
    log?: (line: Record<string, unknown>) => void;
  } = {},
) {
  const fallback = messagesFor(locale).ui.server;
  const limited = options.rateLimit ? createRateLimiter(options.rateLimit) : null;
  const slowMs = options.slowRequestMs ?? null;
  const log = options.log ?? ((line: Record<string, unknown>) => console.log(JSON.stringify(line)));
  const server = createServer(async (req, res) => {
    const startedAt = performance.now(); // real-clock: длительность запроса для журнала медленных запросов (шаг 164)
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    if (options.contentSecurityPolicy) res.setHeader('content-security-policy', options.contentSecurityPolicy);
    // Шаг 55 (ревью шага 54, находка 4): предел — у API и Inbound API; страница и файлы сборки дешёвы (из памяти) и грузятся без входа
    // пачкой — считать их значило бы отдавать бюджет адреса перезагрузкам страницы
    // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- привязанный литеральный префикс из двух вариантов — линейно
    const limitedPath = /^\/(api|inbound)\//.test(new URL(req.url ?? '/', 'http://console').pathname);
    if (limited && limitedPath) {
      const verdict = limited(req.headers, req.socket.remoteAddress);
      if (!verdict.ok) {
        res.setHeader('retry-after', String(verdict.retryAfterSeconds));
        req.resume();
        return send(res, { status: 429, body: { error: { code: 'RATE_LIMITED', message: fallback.rateLimited } } });
      }
    }
    const pathname = new URL(req.url ?? '/', 'http://console').pathname;
    if (pathname === '/healthz') {
      req.resume();
      return send(res, { status: 200, body: { status: 'ok', build: options.build ?? null } });
    }
    if (serveStatic && !pathname.startsWith('/api/') && !pathname.startsWith('/inbound/')) {
      const file = serveStatic(pathname);
      if (!file) return send(res, { status: 404, body: { error: { code: 'NOT_FOUND', message: fallback.notFound } } });
      res.writeHead(file.status, { 'content-type': file.contentType, 'cache-control': file.cacheControl });
      res.end(file.body);
      return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    // Шаг 219: большой предел — только после проверки входа тем же механизмом, что у обработчика, и только на точном маршруте
    const large = handle.largeBody ? await handle.largeBody({ method: req.method ?? 'GET', url: req.url ?? '/', authorization: req.headers.authorization,
      idToken: typeof req.headers['x-repracer-id-token'] === 'string' ? req.headers['x-repracer-id-token'] : undefined }).catch(() => false) : false;
    const limit = large ? MAX_IMPORT_BODY_BYTES : MAX_BODY_BYTES;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) {
        /**
         * Отказ до конца загрузки. Соединение закрывается ПОСЛЕ того, как ответ ушёл: если оборвать сокет сразу, клиент видит
         * «сеть отвалилась» вместо понятного 413 — и продавец не узнает, что именно не так (ревью шага 29, находка 1).
         */
        res.setHeader('connection', 'close');
        send(res, { status: 413, body: { error: { code: 'TOO_LARGE', message: fallback.tooLarge } } });
        // Остаток тела дочитывается и выбрасывается, иначе клиент видит обрыв вместо ответа; поток без конца — обрываем
        let drained = 0;
        req.on('data', (chunk: Buffer) => { drained += chunk.length; if (drained > limit) req.destroy(); });
        req.resume();
        return;
      }
      chunks.push(chunk as Buffer);
    }
    let body: unknown;
    try {
      body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    } catch {
      return send(res, { status: 400, body: { error: { code: 'BAD_JSON', message: fallback.badJson } } });
    }
    // Шаг 164: клиент ушёл раньше ответа (туннель по своему сроку, закрытая вкладка) — соединение закрылось до конца ответа
    let clientLeft = false;
    res.on('close', () => { if (!res.writableEnded) clientLeft = true; });
    try {
      send(res, await handle({ method: req.method ?? 'GET', url: req.url ?? '/', body, authorization: req.headers.authorization,
        idToken: typeof req.headers['x-repracer-id-token'] === 'string' ? req.headers['x-repracer-id-token'] : undefined, cookie: req.headers.cookie }),
        (req.url ?? '/').split('?')[0], req.method ?? 'GET');
    } catch (error) {
      // Задача D шага 34: тенант без единого канала — не поломка стенда, а честное состояние [Р-150]
      if ((error as { cause?: unknown }).cause === 'NO_CHANNEL') return send(res, { status: 409, body: { error: { code: 'NO_CHANNEL', message: fallback.noChannel } } });
      // Ни тело запроса, ни токен в журнал не пишутся — только метод, путь и сообщение ошибки
      console.error('stand request failed', req.method, new URL(req.url ?? '/', 'http://stand').pathname, error instanceof Error ? error.message : error);
      send(res, { status: 500, body: { error: { code: 'STAND_ERROR', message: fallback.standError } } });
    } finally {
      const ms = Math.round(performance.now() - startedAt); // real-clock: длительность запроса для журнала медленных запросов (шаг 164)
      if (slowMs !== null && ms >= slowMs) {
        const url = new URL(req.url ?? '/', 'http://console');
        log({ level: 'WARN', code: 'SLOW_REQUEST', details: { method: req.method ?? 'GET', path: url.pathname, query: slowQuery(url.searchParams), status: res.statusCode, ms, clientLeft } });
      }
    }
  });
  if (limited) server.on('close', () => limited.close());
  return server;
}

async function main(): Promise<void> {
  const port = Number(process.env.STAND_PORT ?? 4318);
  /**
   * Шаг 121 (QA-A): стенд на сервере QA — в контейнере за Cloudflare Tunnel. Слушать не только loopback (`STAND_HOST`) — туннель живёт
   * в соседнем контейнере; наружу порт не публикуется никогда (deploy/qa). Собранный интерфейс отдаёт сам стенд (`STAND_STATIC_DIR`) —
   * тот же HTTP-слой, что у развёрнутой консоли: один адрес на страницу и API, без `vite preview` и его отказа чужому заголовку Host
   */
  const host = process.env.STAND_HOST ?? '127.0.0.1';
  const loopback = host === '127.0.0.1' || host === '::1' || host === 'localhost';
  const staticDir = process.env.STAND_STATIC_DIR;
  const build = buildInfoFromEnv(process.env);
  /**
   * Р-127: стенд, до которого достают не только с этой машины, отмечается во внешнем сервисе или выключает отметку ЯВНО — его остановку
   * иначе заметит только тестировщик. Стенд разработчика на loopback отметки не требует
   */
  const heartbeatOff = process.env.REPRACER_STAND_HEARTBEAT === 'off';
  const heartbeatUrl = heartbeatOff ? null : secretFromEnv(process.env, 'REPRACER_STAND_HEARTBEAT_URL');
  if (!loopback && !heartbeatOff && !heartbeatUrl) {
    throw new ConfigError(`CONFIG_MISSING: a stand listening on ${host} beats to an external check (REPRACER_STAND_HEARTBEAT_URL) or says REPRACER_STAND_HEARTBEAT=off`);
  }
  if (heartbeatUrl && !heartbeatUrl.startsWith('https://')) throw new ConfigError('CONFIG_INVALID: REPRACER_STAND_HEARTBEAT_URL must be https');
  let handle: ReturnType<typeof createStandApi>;
  // Режим входа выбирает тот, кто запускает, явно (находка 6): стенд не включает имитатор молча при неполной конфигурации
  const mode = resolveStandIdentityMode(process.env);
  const external = mode.kind === 'oidc' ? { issuer: mode.issuer, audience: mode.audience, jwks: remoteJwks(mode.jwksUrl) } : null;
  const issuer = external ? null : createTestIssuer({ issuer: STAND_ISSUER, audience: STAND_AUDIENCE });
  const tokenSeconds = standTokenSecondsOf(process.env.REPRACER_STAND_TOKEN_SECONDS);
  // Шаг 76 (предполётный прогон демо): язык первого экрана стенда — как у развёрнутой консоли (`REPRACER_CONSOLE_LOCALE`); без него
  // зритель из США видел немецкий экран входа до нажатия «English»
  // Как у развёрнутой консоли (config.ts): не задано — язык по умолчанию, задано — только de или en (ревью шага 76, находка 13)
  const consoleLocale = process.env.REPRACER_CONSOLE_LOCALE;
  if (consoleLocale !== undefined && !isLocale(consoleLocale)) throw new Error(`REPRACER_CONSOLE_LOCALE must be de, en, es or fr, got ${consoleLocale}`);
  /**
   * Шаг 87 [Р-214]: профиль рынка стенда — тот же `REPRACER_MARKET_PROFILE`, что у развёрнутой консоли, по умолчанию us: Kaufland,
   * витрины ЕС, немецкий и Omnibus спрятаны, демо — американский продавец. `eu` и `global` открывают Европу одним значением
   */
  const market = marketProfileOf(process.env.REPRACER_MARKET_PROFILE);
  if (isLocale(consoleLocale) && !marketScope(market).locales.includes(consoleLocale)) {
    throw new Error(`REPRACER_CONSOLE_LOCALE=${consoleLocale} is not a language of the market profile ${market}`);
  }
  // Шаг 88 [Р-213]: тот же флаг «расширенные роли», что у развёрнутой консоли; по умолчанию вход предлагает три роли
  const defaultLocale = { market, extendedRoles: extendedRolesOf(process.env.REPRACER_EXTENDED_ROLES), ...(isLocale(consoleLocale) ? { defaultLocale: consoleLocale } : {}) };
  const simulator = issuer
    ? {
      token: (a: (typeof STAND_ACCOUNTS)[number], options?: { secondFactor?: boolean }) =>
        // Шаг 93: имя человека стенда — утверждением OIDC `name`, как у настоящего поставщика
        issuer.token(a.subject, { email: a.email, amr: options?.secondFactor === false ? ['pwd'] : ['pwd', 'otp'], expiresInSeconds: tokenSeconds, extra: { name: a.displayName } }),
      expiresInSeconds: tokenSeconds,
    }
    : undefined;
  const verify = external ?? { issuer: STAND_ISSUER, audience: STAND_AUDIENCE, jwks: staticJwks(issuer!.jwks) };
  if (process.env.REPRACER_PG_URL) {
    const { createPool } = await import('@repracer/pricing-store-pg');
    const { PgIdentityDirectory } = await import('@repracer/identity/pg');
    const { pgStoreFactory } = await import('@repracer/contract-tests/pg-store');
    const url = process.env.REPRACER_PG_URL;
    // Р-90: у каждой роли подключения — свой пул. Путь решения — svc_app; остановки и снятия консоли — svc_admin; тенанты стенда —
    // svc_provisioning; вход — svc_authenticator
    const role = (login: string, max: number) => createPool(url.replace('svc_app@', `${login}@`), { max, applicationName: `repracer-stand-${login}` });
    const pool = createPool(url, { max: 8, applicationName: 'repracer-stand' });
    const adminPool = role('svc_admin', 4);
    const directory = new PgIdentityDirectory(role('svc_authenticator', 2) as never);
    const memberUsers = await pgStandUsers(directory, role('svc_onboarding', 1));
    /**
     * Шаг 76 (предполётный прогон демо): `REPRACER_DEMO_ONLY=on` — на стенде показа только демо-магазин. Без него после входа зритель
     * видел три десятка миров сценариев стенда с описаниями для разработчиков (по-русски, с кодами) и демо последним в списке
     */
    const demoOnly = process.env.REPRACER_DEMO_ONLY === 'on';
    if (demoOnly && process.env.REPRACER_DEMO !== 'on') throw new Error('REPRACER_DEMO_ONLY=on needs REPRACER_DEMO=on: a stand without worlds shows nothing');
    const worlds = await buildStandWorlds({
      filter: (sc) => !demoOnly && !sc.tags.includes('memory-only'),
      storeFactory: pgStoreFactory(pool, role('svc_dispatcher', 2), role('svc_fx_loader', 1), {
        memberUsers, memberEmails: STAND_EMAILS, adminPool, provisioningPool: role('svc_provisioning', 1),
        joinMember: pgStandJoinMember(adminPool, directory),
      }),
    });
    /**
     * Р-151 (шаг 34): демо-тенант для показа продавцу — `REPRACER_DEMO=on`: уже настроенный мир (себестоимость, границы,
     * стратегия, движок включён), время в нём НАСТОЯЩЕЕ, секунда в секунду. Ускорять его нельзя (ревью шага 34, находка 9).
     *
     * Шаг 37 [Р-159]: тот же мир поднимает разворачиваемая консоль, поэтому он живёт одним модулем, а не двумя копиями.
     */
    let demoWorldId: string | null = null;
    const demoSellerIds: string[] = [];
    // Шаг 93: люди стенда по адресу — участники посева и владельцы лёгких продавцов; экран называет их по имени
    const people: Record<string, string> = { ...STAND_PEOPLE };
    if (process.env.REPRACER_DEMO === 'on') {
      const { startDemoWorld } = await import('./demo-world.ts');
      const started = await startDemoWorld({
        pools: {
          app: pool, admin: adminPool, provisioning: role('svc_provisioning', 1), dispatcher: role('svc_dispatcher', 2),
          scheduler: role('svc_scheduler', 3), exporter: role('svc_exporter', 2), stock: role('svc_stock', 2), bulkWorker: role('svc_bulk_worker', 2),
        },
        pgUrl: url, tag: 3400, memberUsers, memberEmails: STAND_EMAILS, market,
        joinMember: pgStandJoinMember(adminPool, directory),
        // Шаг 64: `REPRACER_DEMO_US=on` — профиль США в демо: аккаунты eBay US и Amazon US в тени (docs/demo-script.md)
        usAccounts: process.env.REPRACER_DEMO_US === 'on',
        // Шаг 68 (K7): `REPRACER_DEMO_PRESS_DAYS=7` — неделя тени США прожата при подъёме: недельный отчёт показуем сразу (0…7)
        usPressDays: market === 'us' || process.env.REPRACER_DEMO_US === 'on' ? pressDaysOf(process.env.REPRACER_DEMO_PRESS_DAYS) : 0,
        // Шаг 69 (K1, K4): язык и пояс демо-тенанта (команда подготовки демо для клиента из США ставит en и его пояс)
        ...(LOCALES.includes(process.env.REPRACER_DEMO_LOCALE as Locale) ? { locale: process.env.REPRACER_DEMO_LOCALE as Locale } : {}),
        ...(process.env.REPRACER_DEMO_TIME_ZONE ? { timeZone: process.env.REPRACER_DEMO_TIME_ZONE } : {}),
        // Шаг 64: `REPRACER_DEMO_SHADOW=on` — демо в тени [Р-169]: сценарий показа «система физически не может трогать цены»
        ...(process.env.REPRACER_DEMO_SHADOW === 'on' ? { writeMode: 'SHADOW' as const } : {}),
      });
      worlds.push(started.world);
      demoWorldId = started.world.id;
      /**
       * Шаг 91 (вид преп-центра): `REPRACER_DEMO_SELLERS=on` — рядом с главным демо два лёгких продавца с американскими именами; владелец
       * стенда — менеджер у обоих (шаг 98 [Р-222]: ролей для людей две). Только демо профиля us: продавцы — американские
       */
      /**
       * Шаг 186: `REPRACER_DEMO_CLIENT_VIEW=on` — ещё мир «Demo store — Amazon US» в виде клиента (только amazon.com, каталог клиента
       * шага 176), рядом с трёхканальным демо; тем же посевом, что лёгкие продавцы
       */
      const clientViewOn = process.env.REPRACER_DEMO_CLIENT_VIEW === 'on';
      // Шаг 196 (P1 передачи QA, E1.30): `REPRACER_DEMO_QA_SCENARIOS=on` — пятое пространство «QA scenarios — Amazon US», последним в посеве
      const qaScenariosOn = process.env.REPRACER_DEMO_QA_SCENARIOS === 'on';
      if (process.env.REPRACER_DEMO_SELLERS === 'on' || clientViewOn || qaScenariosOn) {
        if (market !== 'us') throw new Error('REPRACER_DEMO_SELLERS, REPRACER_DEMO_CLIENT_VIEW and REPRACER_DEMO_QA_SCENARIOS need the us market profile: the sellers are American');
        const { startDemoSellers, DEMO_SELLERS, DEMO_CLIENT_VIEW_SELLER, DEMO_QA_SCENARIOS_SELLER } = await import('./demo-sellers.ts');
        const owner = STAND_ACCOUNTS.find((a) => a.role === 'OWNER')!;
        const sellers = await startDemoSellers({
          pools: {
            app: pool, admin: adminPool, provisioning: role('svc_provisioning', 1), dispatcher: role('svc_dispatcher', 1),
            scheduler: role('svc_scheduler', 2), exporter: role('svc_exporter', 1), stock: role('svc_stock', 1), bulkWorker: role('svc_bulk_worker', 1),
          },
          pgUrl: url, tag: 3410, standOwnerUserId: memberUsers[owner.membershipAlias]!, standOwnerEmail: owner.email,
          joinAs: pgStandJoinAs(adminPool, directory, owner.membershipAlias),
          pressDays: pressDaysOf(process.env.REPRACER_DEMO_PRESS_DAYS),
          specs: [...(process.env.REPRACER_DEMO_SELLERS === 'on' ? DEMO_SELLERS : []), ...(clientViewOn ? [DEMO_CLIENT_VIEW_SELLER] : []),
            ...(qaScenariosOn ? [DEMO_QA_SCENARIOS_SELLER] : [])],
          ...(LOCALES.includes(process.env.REPRACER_DEMO_LOCALE as Locale) ? { locale: process.env.REPRACER_DEMO_LOCALE as Locale } : {}),
          ...(process.env.REPRACER_DEMO_TIME_ZONE ? { timeZone: process.env.REPRACER_DEMO_TIME_ZONE } : {}),
        });
        worlds.push(...sellers.worlds);
        demoSellerIds.push(...sellers.worlds.map((w) => w.id));
        Object.assign(people, sellers.people);
      }
    }
    // Шаг 64: у демо — подключения только для чтения (аккаунты и вопрос о других инструментах [Р-202]), подключать нечем
    const { readOnlyConnections } = await import('./connect.ts');
    const { PgChannelConnectStore } = await import('@repracer/pricing-store-pg');
    const demoConnect = readOnlyConnections(new PgChannelConnectStore(adminPool));
    handle = createStandApi(worlds, { authenticator: createAuthenticator({ ...verify, directory }), ...(simulator ? { simulator } : {}) },
      { connect: (worldId) => (worldId === demoWorldId || demoSellerIds.includes(worldId) ? demoConnect : null), people, build, ...defaultLocale });
  } else {
    // Стенд не включает ничего молча и ничего молча не пропускает: демо живёт только на PostgreSQL (ревью шага 34, находка 9)
    if (process.env.REPRACER_DEMO === 'on') throw new Error('REPRACER_DEMO=on needs PostgreSQL: set REPRACER_PG_URL (the demo tenant runs the real decision path)');
    if (process.env.REPRACER_DEMO_ONLY === 'on') throw new Error('REPRACER_DEMO_ONLY=on needs the demo on PostgreSQL: set REPRACER_DEMO=on and REPRACER_PG_URL');
    const worlds = await buildStandWorlds();
    handle = createStandApi(worlds, { authenticator: createAuthenticator({ ...verify, directory: memoryStandDirectory(worlds) }), ...(simulator ? { simulator } : {}) }, { people: STAND_PEOPLE, build, ...defaultLocale });
  }
  const { createStaticHandler } = await import('./static.ts');
  // Шаг 164: журнал медленных запросов — тем же порогом, что у развёрнутой консоли
  const server = createStandServer(handle, undefined, staticDir ? createStaticHandler(staticDir) : undefined, { build, slowRequestMs: slowRequestMsOf(process.env.REPRACER_SLOW_REQUEST_MS) });
  server.listen(port, host, () => console.log(`stand on http://${host}:${port}/api/session (${process.env.REPRACER_PG_URL ? 'PostgreSQL' : 'memory'}${staticDir ? ', page from the build' : ''}${build ? `, build ${build.sha}` : ''})`));
  const heartbeat = heartbeatUrl ? createHeartbeat({ url: heartbeatUrl }) : null;
  if (heartbeat) {
    // Отметка — раз в минуту, пока процесс отвечает; сбой внешнего сервиса работу стенда не останавливает
    const beat = () => heartbeat.beat(true).catch(() => undefined);
    await beat();
    setInterval(() => { void beat(); }, 60_000).unref();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
