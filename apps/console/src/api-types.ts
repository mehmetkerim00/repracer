import type { BoundsDiffView, BoundsEditRequest, HumanReason, Locale, MemberRole, PageInfo, ProductListView, StopTarget, StorefrontChip, StrategyListView, Swatch } from '@repracer/console-model';

/** Контракт сервера стенда и интерфейса: экраны получают готовые модели @repracer/console-model на языке сессии [Р-72] */

export interface WorldSummary {
  id: string;
  title: string;
  description: string;
  /** Расхождения прогона сценария с его ожиданиями */
  failures: string[];
  scopes: number;
  /** Р-154: счётчики считает база агрегатом за ОКНО, а не по всем решениям тенанта — окно названо в имени поля */
  decisionsLastDay: number;
  /** Решения, где движок вмешался: цена изменена или изменение остановлено Gate (всё, кроме NO_CHANGE) */
  interventionsLastWeek: number;
  activeStops: number;
  activeHalts: number;
  /** Роль пользователя в этом мире; у гостя публичного демо — null: его техническая роль не роль продукта и не показывается (шаг 98, Р-222) */
  role: string | null;
  /** Р-151: данные синтетические, путь настоящий */
  demo: boolean;
  /** Р-150: сколько каналов ждёт доступа */
  awaitingAccess: number;
  /** Шаг 68 (K3): есть витрина в стране ЕС — вкладка Omnibus только тогда [Р-123] */
  euStorefronts: boolean;
  /**
   * Шаг 69 (K1, K4): язык и пояс показа ТЕНАНТА — у миров тенантов и демо. Внутри такого мира консоль говорит на его языке и
   * показывает время в его поясе; null — мир сценария стенда, язык — язык запроса
   */
  locale: 'de' | 'en' | 'es' | 'fr' | null;
  timeZone: string | null;
  /** Шаг 76: экран, которым мир открывается из списка: демо в тени — тень, остальные — товары */
  landing: 'shadow' | 'products';
  /** Шаг 104 [Р-229]: может ли зритель выгружать экраны в файл; гость публичного демо — нет (заданий у него нет вовсе) */
  canExport: boolean;
}

/** Вход [Р-78]: пользователь токена поставщика и язык; роль — своя в каждом мире, из членства; simulator — только стенд */
export interface SessionView {
  /** Шаг 93: имя — от поставщика identity, если он его выдал; шапка показывает имя, адрес — подсказкой */
  user: { subject: string; email: string | null; name?: string | null } | null;
  locale: Locale;
  simulator: Array<{ role: MemberRole; label: string }> | null;
  /** Р-160: публичное демо включено — на странице входа есть кнопка «посмотреть демо», вход без регистрации */
  demoGuest: boolean;
  /** Шаг 44 [Р-178]: вход продавца у поставщика identity (код с PKCE); null — настоящего входа нет, только стенд или гость */
  oidc: { issuer: string; clientId: string; scope: string } | null;
  /** Шаг 87 [Р-214]: профиль рынка развёртывания — языки интерфейса (один язык — без переключателя) и вкладка Omnibus */
  market: { profile: 'us' | 'eu' | 'global'; locales: Locale[]; omnibus: boolean };
  /** Шаг 121 (QA-A): какой код работает — подвал страницы; тот же SHA называет /healthz. null — развёртывание сборку не назвало */
  build: { sha: string; builtAt: string | null } | null;
}

/** Токен имитатора поставщика стенда */
export interface StandToken {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export interface BoundsIndexItem {
  writeScopeId: string;
  label: string;
  /** Шаг 111 [Р-237]: имя продукта и чип витрины — для таблицы */
  name: string;
  storefront: StorefrontChip;
  /** Шаг 112 [Р-238]: цвет товара — второй строкой под названием */
  color: string | null;
  swatch: Swatch | null;
  /** Шаг 175 (QA-A Testing 2.0, этап 4): вторая строка — цвет, идентификатор в канале, состояние: варианты одного товара различимы */
  channel: string;
  channelProductRef: string;
  gtin: string | null;
  condition: string;
  minPrice: string;
  maxPrice: string;
  /** Шаг 175: действующий пол рядом с заданным минимумом — с источником («from your minimum price», «from your margin floor») */
  floor: { amount: string; parts: string; missing: boolean };
  /** Шаг 152 (#27, UX-04): границы нет — «Not set» обычным шрифтом, без моноширинного */
  minPriceMissing: boolean;
  maxPriceMissing: boolean;
}

/** Шаг 23: список границ и право правки по роли зрителя (MANAGE_PRICING) — кнопок без права экран не показывает */
export interface BoundsIndexView {
  items: BoundsIndexItem[];
  /** Р-136: страница списка — каталог целевого клиента в один ответ не помещается */
  page: PageInfo;
  canEdit: boolean;
  /** Шаг 177 (#39): фильтры Offers — витрины пространства и выбранное; число прошедших фильтр (без фильтра — null) */
  filters: ProductListView['filters'];
  matched: number | null;
  /** Предложений в каталоге всего — строка «Showing N of M offers» при фильтре */
  catalogTotal: number;
}

/** Шаг 177 (#39, уточнение Р-140): выбор виден всегда — числа считает сервер теми же выборками, что экран */
export interface SelectionView {
  selected: number;
  outsideView: number;
  /** Показанные строки, которые сейчас выбраны */
  shownSelected: string[];
  /** «Review selection» — страница только выбранного */
  review: { items: BoundsIndexItem[]; page: PageInfo } | null;
}

/** Шаг 177 (уточнение Р-140, (г)): страница всех затрагиваемых предложений предпросмотра правки границ */
export interface BoundsPlanRowsView {
  rows: BoundsDiffView['rows'];
  page: PageInfo;
}

export interface StopRequest {
  target: StopTarget;
  note: string;
  confirmed: boolean;
}

/** Возобновление остановки человеком и снятие системной остановки — с заметкой */
export interface NoteRequest {
  note: string;
  confirmed: boolean;
}

export interface EnableRequest {
  acknowledgeWarnings: boolean;
}

/** Шаг 12, G: предупреждения — до включения, а не отказы Gate потом */
export interface EnableResult {
  enabled: boolean;
  problems: HumanReason[];
  warnings: HumanReason[];
}

/** Шаг 118: выключение автоцены одного предложения — записка по желанию, не длиннее, чем принимает база (0222) */
export const PRICING_SWITCH_NOTE_MAX = 500;
export interface DisableRequest {
  note?: string | null;
}
export interface DisableResult {
  disabled: true;
}

/** Шаг 196.1 (D-04): блок предложения снят человеком */
export interface ResumeResult {
  resumed: true;
}

/** Шаг 21: сохранение стратегии — только с токеном показанного превью */
export interface StrategySaveRequest {
  draft: unknown;
  writeScopeIds: string[];
  strategyId: string | null;
  previewToken: string;
  confirmed: boolean;
}

export interface StrategySaveResponse {
  message: string;
  strategies: StrategyListView;
}

/** Шаг 21: применение правки границ — с токеном экрана различий */
export interface BoundsApplyRequest {
  request: BoundsEditRequest;
  planToken: string;
  confirmed: boolean;
}

/**
 * Р-139 (шаг 30): ответ на массовую операцию — созданное ЗАДАНИЕ, а не итог работы. Итог продавец видит на экране хода: он
 * переживает перезагрузку страницы и падение процесса, чего ответ синхронного запроса не переживал.
 */
export interface JobCreatedResponse {
  jobId: string;
  message: string;
  job?: import('@repracer/console-model').BulkJobView;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export const NOTE_MIN = 10;
export const NOTE_MAX = 2000;

/** Р-123 (шаг 24): ответ объявления скидки и выгрузка доказательной истории цен */
export interface DiscountAnnounceResponse {
  message: string;
  compliance: import('@repracer/console-model').ComplianceView;
}


