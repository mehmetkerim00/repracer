import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { HOLDER_FROM_PX, OFFERS_DENSITIES, type OffersDensity } from '../offers-layout.ts';
import { canPickMore, NO_SELECTION, selectAllMatching, toggleOffer, type OfferSelection, ATTENTION_FILTERS, LIST_PAGE_DEFAULT, OFFER_HOLDER_FILTERS, OFFER_MONEY_FILTERS, OFFER_PRICING_FILTERS, OFFER_SETUP_FILTERS, type AttentionFilter, type BuyboxCells, type MissingSetup, type ListQuery, type OfferSort, type OfferSortKeyValue, type ProductListView, type ProductRow } from '@repracer/console-model';
import { PRICING_SWITCH_NOTE_MAX, type DisableRequest, type DisableResult, type EnableResult, type ResumeResult } from '../api-types.ts';
import { requestJson, useResource, worldPath } from '../api.ts';
import { Badge, Cell, ColorVariant, ErrorBox, errorText, Gaps, Help, href, Load, Pager, ProductRef, ReasonLine, SellerName, StatusPill, StorefrontTag, Tip, UnitName, useMessages } from '../components.tsx';
import { CheckField, Field, FormActions, RowCheck } from '../forms.tsx';
import { ExportMenu, exportQuery } from '../export.tsx';
import { Octicon } from '../icons.tsx';
import { handOver } from '../handover.ts';
import { rememberKey, useRemembered } from '../remember.ts';
import { ColHead, EmptyInFrame, MaximizedScreen, TableFrame } from '../table-frame.tsx';
import { BoundsIndexView } from './Bounds.tsx';
import { filterOfUi, isPicked, rowWaits, SelectionBar, SelectionScope, useSelectionSummary } from './Selection.tsx';
import { RefreshStamp } from '../refresh.tsx';

/**
 * Шаг 79: колонки, которые продавец может скрыть; предложение, цена, пол, статус и действия — всегда. Шаг 105 [Р-230]: колонки Buy Box —
 * держатель, цена, разрыв, доля за 7 дней — по умолчанию выключены; включённые — сортируют весь каталог и попадают в выгрузку
 */
// Шаг 199 (#12): номер строки «#» — по желанию, первым в списке колонок
const OPTIONAL_COLUMNS = ['number', 'margin', 'ceiling', 'strategy', 'health', 'lastChange', 'nextCheck', 'bbHolder', 'bbPrice', 'bbGap', 'bbShare'] as const;
/** Шаг 199 (#10, #22): плотность строк Offers — выбор зрителя в браузере; по умолчанию Standard */
const DENSITIES = OFFERS_DENSITIES;
type Density = OffersDensity;
type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];
const BUYBOX_COLUMNS = ['bbHolder', 'bbPrice', 'bbGap', 'bbShare'] as const;
const SORT_OF: Record<(typeof BUYBOX_COLUMNS)[number], OfferSortKeyValue> = { bbHolder: 'holder', bbPrice: 'price', bbGap: 'gap', bbShare: 'share' };
const VIEW_KEY = 'repracer.products.view';
/*
 * Шаг R5.2 (вариант 2) и R6e (решение владельца 2026-12-20): ниже порога своей плотности (`HOLDER_FROM_PX`, CSS-пиксели окна, меню раскрыто)
 * держатель Buy Box по умолчанию скрыт — включается в «Columns», выбор помнит браузер. Порог — ширина окна, с которой таблица вместе с
 * держателем на худших строках помещается в рамку целиком (замер — смоук «step R6e»)
 */
/**
 * Шаг R5.2 (решение владельца 2026-12-19, п. 1): порог держателя — только у колонки таблицы. Уже этой ширины Offers — карточки (R3d, тот же
 * 48rem, что в styles.css), и в карточке держатель по умолчанию показан
 */
const CARDS_BELOW = '48rem';
/** Ширина окна не меньше `length` (длина CSS); без окна — отрисовка на сервере и тесты экранов — «да», как до шага */
function widthAtLeast(length: string): boolean { return globalThis.matchMedia?.(`(min-width: ${length})`).matches ?? true; }
/** То же — с подпиской на смену ширины окна */
function useWidthAtLeast(length: string): boolean {
  const [on, setOn] = useState(() => widthAtLeast(length));
  useEffect(() => {
    const mq = globalThis.matchMedia?.(`(min-width: ${length})`);
    if (!mq) return;
    const sync = () => setOn(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [length]);
  return on;
}
/** Держатель Buy Box по умолчанию: в карточках телефона и в таблице от порога своей плотности (шаг R6e: и в Compact, и в Comfortable) */
function holderByDefault(wide: boolean, cards: boolean): boolean { return BUYBOX_DEFAULTS.bbHolder && (wide || cards); }
interface StoredView { columns: Partial<Record<OptionalColumn, boolean>>; density: Density | undefined; chosen: OptionalColumn[] }
/** Выбор зрителя из браузера. `chosen` — колонки, которые зритель переключал сам; прежний явный «выключить держателя» — тоже выбор */
function storedView(): StoredView | null {
  try {
    const raw = globalThis.localStorage?.getItem(VIEW_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { columns?: Partial<Record<OptionalColumn, boolean>>; density?: string; chosen?: unknown };
    const columns = parsed.columns ?? {};
    const chosen = Array.isArray(parsed.chosen) ? OPTIONAL_COLUMNS.filter((k) => (parsed.chosen as unknown[]).includes(k)) : [];
    if (columns.bbHolder === false && !chosen.includes('bbHolder')) chosen.push('bbHolder');
    return { columns, density: DENSITIES.find((d) => d === parsed.density), chosen };
  } catch { return null; }
}

/** Шаг 105: фильтр строки и сортировка экрана Offers — то, что уходит в адрес экрана и в обе выгрузки */
// Шаг 170 (#35): `setup` — чего не хватает для включения (стратегии или границ)
// Шаг 171 (#34): `money` — финансовые исключения (распродажа, цена ниже безубыточности)
export interface OfferUiQuery { storefront: string; pricing: string; attention: string; setup: string; money: string; holder: string; q: string; sort: OfferSort | null }
export const NO_OFFER_QUERY: OfferUiQuery = { storefront: '', pricing: '', attention: '', setup: '', money: '', holder: '', q: '', sort: null };
/**
 * Шаг 170 (#35): выборка Offers из адреса — `products/filter/<параметры>` (пункт чеклиста готовности ведёт в свою выборку): витрина, автоцена,
 * причина внимания и setup; незнакомые значения отбрасывает сервер (400), здесь — только поля экрана
 */
export function offerQueryOfPath(part: string | null | undefined): OfferUiQuery | undefined {
  if (!part || !part.includes('=')) return undefined;
  const p = new URLSearchParams(part);
  // Шаг 181 (#38): адрес несёт всю выборку экрана — и держателя Buy Box, и поиск
  return { ...NO_OFFER_QUERY, storefront: p.get('storefront') ?? '', pricing: p.get('pricing') ?? '', attention: p.get('attention') ?? '', setup: p.get('setup') ?? '', money: p.get('money') ?? '',
    holder: p.get('holder') ?? '', q: p.get('q') ?? '' };
}
/** Шаг 148 (#27): один сигнал конкуренции по умолчанию — держатель Buy Box; остальные колонки Buy Box — за «Columns» */
const BUYBOX_DEFAULTS: Readonly<Record<(typeof BUYBOX_COLUMNS)[number], boolean>> = { bbHolder: true, bbPrice: false, bbGap: false, bbShare: false };
/**
 * Нужны ли данные Buy Box — по выбору зрителя, а без выбора — по умолчанию (до первого ответа экрана). Шаг R5.2: держатель без выбора зрителя
 * запрашивается всегда, как до шага, — ширина окна решает только, показан ли он; смена ширины экран не перечитывает
 */
function buyboxDataWanted(v: Pick<StoredView, 'columns' | 'chosen'> | null): boolean {
  return BUYBOX_COLUMNS.some((k) => (k === 'bbHolder' && !v?.chosen.includes('bbHolder') ? BUYBOX_DEFAULTS.bbHolder : v?.columns[k] ?? BUYBOX_DEFAULTS[k]));
}
export function storedBuyboxColumns(): boolean { return buyboxDataWanted(storedView()); }
/** Адрес экрана и запрос выгрузки: пустые поля не передаются */
export function offerParams(q: OfferUiQuery, bb: boolean): Record<string, string> {
  return exportQuery(null, { storefront: q.storefront, pricing: q.pricing, attention: q.attention, setup: q.setup, money: q.money, holder: q.holder, q: q.q, sort: q.sort?.key, dir: q.sort?.dir, bb: bb ? '1' : undefined });
}
/**
 * Шаг 177 (#39): поля фильтра Offers — витрина, автоцена, «требует внимания», Setup, Money, держатель Buy Box и поиск. Одни у экрана Offers
 * и у таблицы выбора Costs & floors: фильтр — один, и выборку по нему делает сервер одним правилом
 */
export function OfferFilterFields({ storefronts, query, onQuery, search, onSearch, holder = true, layout = 'row' }: { storefronts: ReadonlyArray<{ value: string; label: string }>;
  query: OfferUiQuery; onQuery: (q: OfferUiQuery) => void; search: string; onSearch: (q: string) => void; holder?: boolean;
  /** Шаг R3a (трек R, эталон Offers): `offers` — Search, Storefront, Needs attention и «More filters» с остальными полями; `row` — прежний
   * ряд (Costs & floors, Strategies → Assign) */
  layout?: 'row' | 'offers' }) {
  const m = useMessages();
  const f = m.ui.products.filters;
  const storefront = (
            <Field label={f.storefront}>
              <select value={query.storefront} onChange={(e) => onQuery({ ...query, storefront: e.currentTarget.value })}>
                <option value="">{f.allStorefronts}</option>
                {storefronts.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
              </select>
            </Field>
  );
  /* Шаг 118: автоцена включена или выключена — по всему каталогу, как остальные фильтры */
  const pricing = (
            <Field label={f.pricing}>
              <select value={query.pricing} onChange={(e) => onQuery({ ...query, pricing: e.currentTarget.value })}>
                <option value="">{f.anyPricing}</option>
                {OFFER_PRICING_FILTERS.map((v) => <option key={v} value={v}>{f.pricingValues[v]}</option>)}
              </select>
            </Field>
  );
  /* Шаг 146 (#34): «требует внимания» — та же выборка, что число строки состояния; любая причина или одна */
  const attention = (
            <Field label={f.attention}>
              <select value={query.attention} onChange={(e) => onQuery({ ...query, attention: e.currentTarget.value })}>
                <option value="">{f.anyAttention}</option>
                {ATTENTION_FILTERS.map((v) => <option key={v} value={v}>{f.attentionValues[v]}</option>)}
              </select>
            </Field>
  );
  /* Шаг 170 (#35): чего не хватает для включения — выборка пунктов «без стратегии» и «без границ» чеклиста готовности */
  const setup = (
            <Field label={f.setup}>
              <select value={query.setup} onChange={(e) => onQuery({ ...query, setup: e.currentTarget.value })}>
                <option value="">{f.anySetup}</option>
                {OFFER_SETUP_FILTERS.map((v) => <option key={v} value={v}>{f.setupValues[v]}</option>)}
              </select>
            </Field>
  );
  /* Шаг 171 (#34): финансовые исключения — выборка очереди «What needs action» Daily Overview */
  const money = (
            <Field label={f.money}>
              <select value={query.money} onChange={(e) => onQuery({ ...query, money: e.currentTarget.value })}>
                <option value="">{f.anyMoney}</option>
                {OFFER_MONEY_FILTERS.map((v) => <option key={v} value={v}>{f.moneyValues[v]}</option>)}
              </select>
            </Field>
  );
  const holderField = holder ? (
            <Field label={f.holder}>
              <select value={query.holder} onChange={(e) => onQuery({ ...query, holder: e.currentTarget.value })}>
                <option value="">{f.anyHolder}</option>
                {OFFER_HOLDER_FILTERS.map((h) => <option key={h} value={h}>{f.holders[h]}</option>)}
              </select>
            </Field>
  ) : null;
  const searchField = <Field label={f.search}><input type="search" value={search} placeholder={f.searchPlaceholder} onChange={(e) => onSearch(e.currentTarget.value)} /></Field>;
  if (layout === 'offers') {
    // Заданное в «More filters» не прячется: подпись называет число заданных там полей
    const set = [query.pricing, query.setup, query.money, holder ? query.holder : ''].filter((v) => v !== '').length;
    return (
      <>
        {searchField}{storefront}{attention}
        <details className="column-picker more-filters">
          <summary>{m.ui.products.moreFilters(set)}</summary>
          <div className="menu">{pricing}{setup}{money}{holderField}</div>
        </details>
      </>
    );
  }
  return (
    <>
      {storefront}{pricing}{attention}{setup}{money}{holderField}{searchField}
    </>
  );
}

/**
 * «Следующая проверка» у всех предложений сейчас одна и та же («нет данных») — по умолчанию скрыта; «Канал сообщает» — когда есть что
 * сообщить. «Последнее изменение» по умолчанию скрыто: оно есть на «Why this price» и в ленте цен, а таблица должна помещаться в окно 1440
 * без прокрутки под закреплённую колонку действий (визуальное ревью шага 79); включается в «Columns»
 */
function defaultColumns(view: ProductListView): Record<OptionalColumn, boolean> {
  // Шаг 148 (#27): по умолчанию — предложение, статус, цена, держатель Buy Box, пол, стратегия; максимальная цена — за «Columns» (её
  // называют окно включения, страница пола и выгрузка)
  // Шаг 162 (#27): маржа при текущей цене — по умолчанию; Health (с заметками канала — прежней колонкой «Issues from the channel») — когда на
  // странице есть что сказать: колонка из прочерков — находка шага 96.2
  // Шаг R3b (трек R, решение владельца — вариант а): Strategy — за «Columns», по умолчанию скрыта: строка Offers — одна линия
  return { number: false, margin: true, ceiling: false, strategy: false, health: view.rows.some((r) => r.health !== null), lastChange: false, nextCheck: false, ...BUYBOX_DEFAULTS };
}
/** Выбор колонок и плотность — удобство одного зрителя: браузерное хранилище, без него — умолчания (шаг 79) */
/** Шаг 175 (QA-A Testing 2.0, этап 4): компактные строки — постоянный стандарт; выбора плотности больше нет.
 *  Шаг 199 (#10, #22, утверждено): выбор плотности вернулся — Compact / Standard / Comfortable, по умолчанию Standard */
/**
 * Шаг R7: умолчания — по ПОКАЗАННОЙ странице, при каждой отрисовке: при обновлении экран больше не собирается заново, и колонка Health,
 * скрытая на странице без замечаний, осталась бы скрытой на странице, где они есть. Health убирает только сам зритель: прежде с выбором любой
 * колонки браузер запоминал все, и Health без замечаний — тоже
 */
function viewOf(v: StoredView | null, view: ProductListView): { columns: Record<OptionalColumn, boolean>; density: Density; chosen: OptionalColumn[] } {
  const defaults = defaultColumns(view);
  const columns = { ...defaults, ...(v?.columns ?? {}) };
  if (!v?.chosen.includes('health')) columns.health = defaults.health;
  return { columns, density: v?.density ?? 'STANDARD', chosen: v?.chosen ?? [] };
}
/** Шаг R5.2: колонки на экране — выбор зрителя, а держатель Buy Box без его выбора — по умолчанию для плотности и ширины окна */
function shownColumns(v: ReturnType<typeof viewOf>, wideBb: boolean, cards: boolean): Record<OptionalColumn, boolean> {
  return v.chosen.includes('bbHolder') ? v.columns : { ...v.columns, bbHolder: holderByDefault(wideBb, cards) };
}

/** Экран A: действующий пол — главная цифра, min_price — его составляющая (шаг 12, F) */
/**
 * Шаг 191 (отчёт Мердана 3 декабря, E1): счётчики статусов — отдельными пунктами (подпись и число; цвет — точкой тона, не единственный
 * носитель смысла), по текущему фильтру; при фильтре рядом — итог всего пространства
 */
function StatusCounters({ counts }: { counts: ProductListView['counts'] }) {
  const c = useMessages().ui.products.counters;
  const items: Array<[string, string, number, string | null]> = [
    ['total', c.total, counts.total, null], ['on', c.on, counts.enabled, 'ok'], ['applying', c.applying, counts.applying, 'warn'],
    ['stopped', c.stopped, counts.stopped, 'stop'], ['off', c.off, counts.off, 'off'],
  ];
  return (
    <span className="status-counters-wrap">
      <ul className="status-counters" aria-label={c.label}>
        {items.map(([key, label, n, tone]) => (
          // Шаг R1d (решение владельца): ноль — приглушённый чип без точки; цвет статуса (янтарный «In progress» — #09) — только у числа больше нуля
          <li key={key} data-count={key} data-zero={n === 0 ? '' : undefined}>{tone && n > 0 ? <span className={`status-dot dot-${tone}`} aria-hidden="true" /> : null}<span className="counter-label">{label}</span> <strong className="counter-value">{n}</strong></li>
        ))}
      </ul>
      {counts.filtered && counts.workspaceTotal !== null ? <span className="counters-of muted small">{c.ofWorkspace(counts.workspaceTotal)}</span> : null}
    </span>
  );
}

/** Шаг 199 (#19, #08): пояснение пункта Health по раскрытию — нейтральным текстом, затем что делать и ссылка */
function HealthExplain({ item, worldId }: { item: NonNullable<ProductRow['health']> | NonNullable<ProductRow['health']>['more'][number]; worldId: string }) {
  const text = item.short ?? item.detail;
  return (
    <>
      {text ? <p className="health-explain">{text}</p> : null}
      {item.whatToDo ? <p className="health-todo"><strong>{item.whatToDo.label}:</strong> {item.whatToDo.text}</p> : null}
      {item.whatToDo ? <WhatToDoLink worldId={worldId} link={item.whatToDo.link} /> : null}
    </>
  );
}

export function ProductsView({ view, onEnable, onDisable, onResume, query, onQuery, offerQuery = NO_OFFER_QUERY, loadedQuery = offerQuery, onOfferQuery, onBuyboxColumns, pick, selectionUi, reviewList }: {
  view: ProductListView; onEnable?: (row: ProductRow) => void; onDisable?: (row: ProductRow) => void; onResume?: (row: ProductRow) => void; query?: ListQuery; onQuery?: (q: ListQuery) => void;
  /** Шаг 105: фильтр и сортировка — у экрана; без обработчика (тесты экранов) — без ряда фильтров */
  offerQuery?: OfferUiQuery; onOfferQuery?: (q: OfferUiQuery) => void;
  /** Шаг R7: фильтр показанных строк; пока идут строки нового фильтра, пустота объясняется им, а не новым выбором */
  loadedQuery?: OfferUiQuery;
  onBuyboxColumns?: (on: boolean) => void;
  /** Шаг 179 (#39): выбор для массовых операций — галочка в ячейке предложения, строка выбора и «Review selection» вместо таблицы */
  pick?: { picked: (id: string) => boolean; onToggle: (id: string, on: boolean) => void; canPick: boolean; waits?: (id: string) => boolean }; selectionUi?: ReactNode; reviewList?: ReactNode;
}) {
  const m = useMessages();
  // Шаг 213 (D-06, #19): Health закреплена справа рядом с колонкой действий — отступ закрепления равен ширине колонки действий.
  // Шаг 213.2 (решение владельца: обрезанное число не принимаем): колонку, которую край закреплённой группы режет, накрывает затухание
  // целиком — от её края (или края рамки) до группы: справа — `--pin-fade` у Health/Actions, слева — `--pin-fade-left` у колонки предложения;
  // пересчёт при прокрутке рамки и смене размеров
  const tableRef = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const table = tableRef.current;
    const last = table?.querySelector<HTMLElement>('thead th:last-child');
    if (!table || !last) return;
    const wrap = table.closest<HTMLElement>('.table-wrap');
    let raf = 0;
    const update = () => {
      raf = 0;
      // Шаг R5.2 (вариант 2): идентификатор в канале в Standard — только когда таблица вместе с ним помещается в рамку целиком (ни прокрутки
      // вбок, ни денег под закреплённой группой); иначе скрыт. Решает замер, а не порог: длина зависит от цвета, состояния и канала (ASIN,
      // Walmart ID). Класс ставится до отрисовки кадра — мигания нет; порог для обычной строки Amazon — в спецификации R5.2
      // Шаг R6e (решение владельца 2026-12-20): то же правило — во всех плотностях; в Comfortable ASIN не скрывается, а уходит второй строкой
      if (wrap) {
        table.classList.remove('ref-hidden', 'ref-wrap');
        if (table.getBoundingClientRect().width > wrap.clientWidth + 0.5) table.classList.add(table.classList.contains('density-comfortable') ? 'ref-wrap' : 'ref-hidden');
      }
      table.style.setProperty('--pin-actions', `${last.getBoundingClientRect().width}px`);
      const heads = [...(table.tHead?.rows[0]?.cells ?? [])];
      // Закреплена вбок — ячейка с заданным left или right (сверху закреплена вся шапка, шаг 182)
      const sideways = (h: HTMLElement) => { const st = getComputedStyle(h); return st.position === 'sticky' && (st.left !== 'auto' || st.right !== 'auto'); };
      const pin = heads.find((h) => h.classList.contains('pin-start'));
      const lead = heads.find((h) => h.classList.contains('offer-head'));
      const frame = wrap?.getBoundingClientRect();
      // Колонка, которую режет край: начинается до края и кончается после него
      const cutAt = (edge: number) => heads.find((h) => {
        if (h === pin || h === lead || sideways(h)) return false;
        const r = h.getBoundingClientRect();
        return r.left < edge - 0.5 && r.right > edge + 0.5;
      });
      let right = 0, left = 0;
      if (frame && pin && sideways(pin)) {
        const edge = pin.getBoundingClientRect().left;
        const cut = cutAt(edge);
        if (cut) right = Math.ceil(edge - Math.max(cut.getBoundingClientRect().left, frame.left));
      }
      // Слева тем же правилом — у закреплённой колонки предложения, когда рамка прокручена вбок
      if (frame && lead && sideways(lead)) {
        const edge = lead.getBoundingClientRect().right;
        const cut = cutAt(edge);
        if (cut) left = Math.ceil(Math.min(cut.getBoundingClientRect().right, frame.right) - edge);
      }
      table.style.setProperty('--pin-fade', `${Math.max(0, right)}px`);
      table.style.setProperty('--pin-fade-left', `${Math.max(0, left)}px`);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    const ro = new ResizeObserver(schedule);
    ro.observe(last);
    ro.observe(table);
    if (wrap) { ro.observe(wrap); wrap.addEventListener('scroll', schedule, { passive: true }); }
    return () => { ro.disconnect(); wrap?.removeEventListener('scroll', schedule); if (raf) cancelAnimationFrame(raf); };
  });
  const p = m.ui.products;
  const c = p.columns;
  const f = p.filters;
  const [stored, setStored] = useState(storedView);
  const shown = viewOf(stored, view);
  const [search, setSearch] = useState(offerQuery.q);
  // Шаг R5.2 (вариант 2): держатель Buy Box в Standard без выбора зрителя — по ширине окна
  const wideBb = useWidthAtLeast(`${HOLDER_FROM_PX[shown.density]}px`);
  const cards = !useWidthAtLeast(CARDS_BELOW);
  const col = shownColumns(shown, wideBb, cards);
  const bbOn = BUYBOX_COLUMNS.some((k) => col[k]);
  const update = (next: typeof shown) => {
    setStored(next);
    try { globalThis.localStorage?.setItem(VIEW_KEY, JSON.stringify(next)); } catch { /* без хранилища — до перезагрузки страницы */ }
    // Данные Buy Box меняет только выбор зрителя (включил или выключил колонки Buy Box), а не ширина окна и не плотность
    const wanted = buyboxDataWanted(next);
    if (wanted !== buyboxDataWanted(shown)) onBuyboxColumns?.(wanted);
  };
  // Сортировка по скрытой колонке не остаётся: продавец не видит, по чему упорядочено
  const sortedHidden = offerQuery.sort ? BUYBOX_COLUMNS.some((k) => SORT_OF[k] === offerQuery.sort!.key && !col[k]) : false;
  useEffect(() => { if (sortedHidden) onOfferQuery?.({ ...offerQuery, sort: null }); }, [sortedHidden]);
  // Шаг 193 (п. 4): «фильтр задан» — любое поле выборки, и Setup и Money (шаги 170–171): пустая выборка по ним — не пустое пространство
  const filtered = (['storefront', 'pricing', 'attention', 'setup', 'money', 'holder', 'q'] as const).some((k) => loadedQuery[k] !== '');
  /** Заголовок колонки Buy Box — кнопка сортировки по всему каталогу: первое нажатие — по возрастанию, второе — по убыванию */
  const sortHead = (k: (typeof BUYBOX_COLUMNS)[number], numeric: boolean) => {
    const key = SORT_OF[k];
    const dir = offerQuery.sort?.key === key ? offerQuery.sort.dir : null;
    return (
      <ColHead key={k} col={k} label={c[k]} {...(numeric ? { className: 'num' } : {})} sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}>
        {onOfferQuery ? (
          <button type="button" className="sort-head" title={p.buybox.sortBy(c[k])} onClick={() => onOfferQuery({ ...offerQuery, sort: { key, dir: dir === 'asc' ? 'desc' : 'asc' } })}>
            {c[k]}{dir ? <Octicon name={dir === 'asc' ? 'triangle-up' : 'triangle-down'} size={16} /> : null}
          </button>
        ) : c[k]}
      </ColHead>
    );
  };
  const dash = <span className="muted">–</span>;
  const bbCells = (b: BuyboxCells | null | undefined) => (
    <>
      {/* Шаг R3b (трек R): длинное имя держателя — «…», полное имя и возраст снимка — подсказкой при наведении и фокусе */}
      {col.bbHolder ? <td className="bb-holder" data-label={c.bbHolder}>{b && b.holder.kind !== 'NO_DATA' && b.holder.kind !== 'NO_SNAPSHOT'
        ? <Tip tip={<>{b.holder.text}{b.title ? <><br />{b.title}</> : null}</>}><span className="clip">{b.holder.kind === 'OTHER' ? <SellerName name={b.holder.text} url={b.sellerUrl} /> : b.holder.text}</span></Tip>
        : b?.title ? <Tip tip={b.title}>{dash}</Tip> : dash}</td> : null}
      {col.bbPrice ? <td className="num cur" data-label={c.bbPrice} title={b?.title}>{b?.price ? <>{b.price}{b.priceNote ? <div className="muted small">{b.priceNote}</div> : null}</> : dash}</td> : null}
      {col.bbGap ? <td className="num cur" data-label={c.bbGap} title={b?.title}>{b?.gap ?? dash}</td> : null}
      {col.bbShare ? <td className="num" data-label={c.bbShare} title={b?.title}>{b?.share ?? dash}</td> : null}
    </>
  );
  return (
    <section>
      {/* Шаг R3a (трек R, эталон Offers): ряд заголовка — «Offers» слева, справа плотность, «Columns ▾», одно меню «Export ▾» и массовые
          операции [Р-217]; плотность и колонки переехали сюда из шапки рамки таблицы */}
      <div className="offers-head">
        <h2>{p.title}</h2>
        <RefreshStamp />
        {view.rows.length > 0 || filtered ? <div className="offers-tools">
          {/* Шаг 199 (#10, #22): плотность строк — три кнопки, нажатая отмечена; выбор помнит браузер */}
          <span className="density segmented" role="group" aria-label={p.density.label}>
            {DENSITIES.map((d) => <button key={d} type="button" aria-pressed={shown.density === d} onClick={() => update({ ...shown, density: d })}>{p.density[d]}</button>)}
          </span>
          <details className="column-picker">
            <summary>{p.viewOptions.columns}</summary>
            <div className="menu">
              {OPTIONAL_COLUMNS.map((k) => (
                <CheckField key={k} label={c[k]} checked={col[k]} onChange={(on) => update({ ...shown, columns: { ...col, [k]: on }, chosen: shown.chosen.includes(k) ? shown.chosen : [...shown.chosen, k] })} />
              ))}
            </div>
          </details>
          {/* Шаг 105 [Р-230]: обе выгрузки — по фильтру и порядку экрана (шаг 104), у Offers — с колонками Buy Box, если они включены */}
          <ExportMenu worldId={view.worldId} empty={view.rows.length === 0} items={[
            { screen: 'offers', label: m.ui.app.screens.products, query: offerParams(offerQuery, bbOn) },
            { screen: 'offer-competitors', label: m.ui.competition.offersTitle, query: offerParams(offerQuery, false) },
          ]} />
          {/* Шаг 95 [Р-217]: массовые операции — кнопкой с Offers; своего пункта меню у них нет */}
          <a className="button-link" href={href(view.worldId, 'products', 'bulk')}>{p.bulkEdit}</a>
        </div> : null}
      </div>
      <p className="subtitle">{m.ui.app.subtitles.products}</p>
      {/* Задача D шага 34: новый тенант без данных видит, ПОЧЕМУ пусто и куда идти, а не пустую таблицу */}
      {view.rows.length === 0 && !filtered ? <p className="notice">{m.ui.onboarding.empty.products} <a href={href(view.worldId, 'channels')}>{m.ui.onboarding.empty.startHere}</a></p> : null}
      {/*
        Шаг 105 [Р-230]: ряд фильтров — витрина, держатель Buy Box, поиск; выбор применяется сразу, поиск — по Enter или кнопке. Обе выгрузки —
        по фильтру и порядку экрана (шаг 104: «что видишь, то и выгружаешь»), у выгрузки Offers — с колонками Buy Box, если они включены
      */}
      {view.rows.length > 0 || filtered ? (
        onOfferQuery ? <form className="filters toolbar field-toolbar offers-filters" onSubmit={(e) => { e.preventDefault(); onOfferQuery({ ...offerQuery, q: search.trim() }); }}>
          {/* Шаг R3a: Search, Storefront, Needs attention и «More filters» с остальными полями */}
          <OfferFilterFields storefronts={view.filters.storefronts} query={offerQuery} onQuery={onOfferQuery} search={search} onSearch={setSearch} layout="offers" />
        </form> : null
      ) : null}
      {view.matched !== null ? <Help className="section-sub" text={f.matched(view.matched, view.totals.total)} /> : null}
      {/* Шаг 189 (#27, пункт 17): строка выбора держится над таблицей, пока листаются её строки */}
      {withSelection(selectionUi, <>
      {/* Шаг 79: итоги и вид таблицы — в её шапке; колонки выбираются, строки бывают компактными. Шаг 182 (#38): шапка таблицы — на экране, таблица разворачивается */}
      {reviewList ? reviewList : view.rows.length > 0 ? <TableFrame screen="products" table="offers" pageScroll lead={<StatusCounters counts={view.counts} />}>
        <table ref={tableRef} className={`products sticky-end compact density-${shown.density.toLowerCase()}${col.health ? ' with-health' : ''}${pick ? ' with-pick' : ''}${col.number ? ' with-number' : ''}`}>
          <thead>
            <tr>
              {/* Шаг 79 (ревью): статус — сразу после предложения: широкая таблица листается под закреплённой колонкой действий, и статус не прячется */}
              {/* Шаг 183 (#38): у каждой подписанной колонки — ручка ширины; память ширин — браузера */}
              {/* Шаг 198 (#20): галочка выбора — своей узкой колонкой первой; подпись — для чтения с экрана */}
              {/* Шаг 199 (#12): номер строки — по порядку показанной страницы; SKU и имя предложения не заменяет */}
              {col.number ? <th className="row-number num" aria-label={c.number} title={c.number}>{p.rowNumberHead}</th> : null}
              {pick ? <th className="pick"><span className="visually-hidden">{m.ui.selection.column}</span></th> : null}
              <ColHead col="unit" label={c.unit} className="offer-head" /><ColHead col="status" label={c.status} /><ColHead col="current" label={c.current} className="num" />
              {/* Шаг 213 (D-06, решение владельца): деньги — сразу за текущей ценой: цена → пол → маржа; Buy Box и Strategy — перед Health,
                  закреплённой рядом с действиями: когда таблица шире рамки (1280–1440), под закреплённые колонки уходят они, а не деньги */}
              <ColHead col="floor" label={c.floor} hint={p.floorHint} className="num" />{col.margin ? <ColHead col="margin" label={c.margin} className="num" /> : null}
              {col.ceiling ? <ColHead col="ceiling" label={c.ceiling} className="num" /> : null}
              {col.bbHolder ? sortHead('bbHolder', false) : null}{col.bbPrice ? sortHead('bbPrice', true) : null}{col.bbGap ? sortHead('bbGap', true) : null}{col.bbShare ? sortHead('bbShare', true) : null}
              {col.strategy ? <ColHead col="strategy" label={c.strategy} /> : null}{col.lastChange ? <ColHead col="lastChange" label={c.lastChange} /> : null}
              {col.nextCheck ? <ColHead col="nextCheck" label={c.nextCheck} /> : null}{col.health ? <ColHead col="health" label={c.health} className="pin-start" /> : null}
              {/* Шаг 188 (§2): у колонки действий — заголовок, как у остальных; ручки ширины у неё нет */}
              <th className={col.health ? 'actions-head' : 'actions-head pin-start'}>{c.actions}</th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r, i) => (
              // Шаг 168: строка с причиной «требует внимания» (та же, что считает строка состояния) — подсвечена
              <tr key={r.unit.writeScopeId} className={r.attention.length > 0 ? 'attention' : undefined}>
                {col.number ? <td className="row-number num" data-label={c.number}>{view.page.from + i}</td> : null}
                {/* Шаг 179 (#39): галочка выбора; шаг 198 (#20) — своей колонкой, а не в ячейке предложения */}
                {pick ? <td className="pick"><RowCheck label={m.ui.selection.pick(r.unit.label)} checked={pick.picked(r.unit.writeScopeId)} busy={pick.waits?.(r.unit.writeScopeId) ?? false}
                  disabled={!pick.picked(r.unit.writeScopeId) && !pick.canPick} onChange={(on) => pick.onToggle(r.unit.writeScopeId, on)}
                  {...(pick.waits?.(r.unit.writeScopeId) ? { title: m.ui.selection.waiting } : {})} /></td> : null}
                <td className="offer">
                  {/* Шаг R3b (трек R): одна линия — название («…» у длинного), чип витрины, цвет и идентификатор; полный текст — подсказкой при
                      наведении и фокусе (в ней то же, что на экране, — для чтения с экрана не повторяется) */}
                  <Tip className="offer-line" repeat tip={<><strong>{r.unit.name}</strong> <ProductRef unit={r.unit} /></>}>
                  <strong className="unit-name"><span className="clip"><span className="unit-title">{r.unit.name}</span></span> <StorefrontTag chip={r.unit.storefront} /></strong>
                  {/*
                    * Шаг 162 (#27): пометки строки (распродажа — шаг 102, истёкшая комиссия — шаг 142, пол выше потолка — шаг 102, рамки канала —
                    * шаг 107) переехали в колонку Health: важнейшая первой, остальные — «+N». Колонка скрыта — пометки остаются у названия
                    */}
                  {!col.health ? [r.frozen, r.channelBounds, r.feeExpired, r.clearance].map((x, i) => (x ? <span key={i}> <Badge tone={i === 0 ? 'stop' : 'warn'}>{x}</Badge></span> : null)) : null}
                  {/* Шаг 78: номер товара канала — приглушённо, состояние — отдельной пилюлей */}
                  {/* Шаг 79: «новый» — обычное состояние, пилюлю не показываем; иное — словами на языке экрана, а не кодом канала */}
                  {/* Шаг 112 [Р-238]: вторая строка — цвет товара (кружок и слово), затем идентификатор товара в канале его именем (ASIN,
                      Item ID); пустой идентификатор не показывается — прежде у eBay висело голое «product». В компактных строках — только цвет */}
                  <ProductRef unit={r.unit} />
                  </Tip>
                </td>
                {/* Шаг 79: «On» и «In progress» — одна колонка: включённость всегда, ход — только когда что-то идёт.
                    Шаг R3b: пилюли одной линией, пояснение — подсказкой */}
                <td className="status-cell" data-label={c.status}><StatusPill cell={r.enabled} />{r.applying.tone !== 'ok' ? <StatusPill cell={r.applying} /> : null}</td>
                {/* Шаг 148 (#27, UX-04): пустое — словами и обычным шрифтом; моноширинный — только у сумм */}
                <td className={`num money${r.currentPriceMissing ? ' muted empty-value' : ' cur'}`} data-label={c.current}>{r.currentPrice}</td>
                {/* Шаг 188 (§2): незаданный пол — одно «Not set», причина — подсказкой (вторая строка повторяла «not set») */}
                {/* Шаг 213 (D-06, #19): на виду — сумма и короткая строка источника; длинное пояснение — в раскрытии ячейки (как Details у Health),
                    оно не раздувает строку и не выталкивает Health под закреплённую колонку действий; в компактных строках — подсказкой */}
                {/* Шаг R3b (трек R, спека R3 новее шага 213): на виду — только сумма; источник и разбивка — подсказкой при наведении и фокусе */}
                <td className={`num floor${r.floor.missing ? '' : ' cur'}`} data-label={c.floor}>
                  <Tip tipClassName="floor-parts" tip={r.floor.parts}>{r.floor.missing ? <span className="muted empty-value">{r.floor.amount}</span> : <strong>{r.floor.amount}</strong>}</Tip>
                </td>
                {/* Шаг 162 (#27): маржа при текущей цене — функцией Gate; пусто — словами и обычным шрифтом */}
                {col.margin ? <td className={`num margin${r.margin.missing ? ' muted empty-value' : r.margin.bp !== null && r.margin.bp < 0 ? ' negative' : ''}`} data-label={c.margin}>{r.margin.text}</td> : null}
                {col.ceiling ? <td className={`num${r.maxPriceMissing ? ' muted empty-value' : ' cur'}`} data-label={c.ceiling}>{r.maxPrice}</td> : null}
                {bbOn ? bbCells(r.buybox) : null}
                {/* Шаг 78: источник пилюлей и короткое имя; подробности стратегии — подсказкой и на «Why this price» */}
                {col.strategy ? <td className="strategy" data-label={c.strategy} title={r.strategy.detail}>
                  {r.strategy.competitorDerived ? <Badge tone="progress">{p.competitorBadge}</Badge> : null} <span className="strategy-name">{r.strategy.label}</span>
                  {/* Шаг 103 [Р-228]: правило умолчания аккаунта не назначило стратегию — причина словами под именем */}
                  {r.notAssigned ? <div className="muted small">{r.notAssigned}</div> : null}
                </td> : null}
                {col.lastChange ? <td data-label={c.lastChange}><Cell cell={r.lastChange} /></td> : null}
                {col.nextCheck ? <td data-label={c.nextCheck}><Cell cell={r.nextCheck} /></td> : null}
                {/*
                  * Шаг 162 (#27): Health — важнейшее первым, с пояснением и «что делать» (шаг 96); остальное — «+N» с тем же содержимым. Колонка
                  * «Issues from the channel» влилась сюда: заметки канала — ошибки и блокировки предложения
                  */}
                {/* Шаг 198/199 (#19, #08, утверждено): на виду — только главное предупреждение пилюлей (критичное видно сразу); пояснение,
                    ограничения и что делать — по раскрытию «Details»; остальные пункты — там же, сводка называет «+N more». Пояснение канала —
                    нейтральным текстом */}
                {/* Шаг R3b (трек R, решение владельца — вариант а): пилюля сама раскрывает подробности — отдельной ссылки «Details» нет;
                    сколько ещё пунктов — «+N» рядом с пилюлей, одной линией; имена пунктов (#18) — прежние */}
                {col.health ? <td className="health pin-start" data-label={c.health}>{r.health ? (
                  <details className="health-details">
                    <summary title={r.health.detail ?? undefined}><Badge tone={r.health.tone}>{r.health.text}</Badge>
                      {r.health.more.length > 0 ? <span className="health-more"> {p.healthMore(r.health.more.length)}</span> : null}
                      <span className="visually-hidden"> · {p.healthDetails}</span></summary>
                    <HealthExplain item={r.health} worldId={view.worldId} />
                    {r.health.more.map((x) => (
                      <div key={x.text} className="health-item"><Badge tone={x.tone}>{x.text}</Badge><HealthExplain item={x} worldId={view.worldId} /></div>
                    ))}
                  </details>
                ) : <span className="muted">–</span>}</td> : null}
                {/*
                  * Шаг R3c (трек R, спека «R3 Offers»): одно главное действие и «···». Главное — первое подходящее: Resume (блок Automate
                  * Pricing снимает человек, шаг 196.1), Add cost (без себестоимости движок не стартует [Р-131] — ввод на странице пола, шаг 187),
                  * Enable, Why this price; иначе — пилюля «No decisions yet». Остальное — в «···»; права и сами действия прежние.
                  * Шаг R3c-2 [Мердан]: «Turn off» (шаг 118) — первым пунктом «···», рядом с «Why this price» его не нажать по ошибке; спека R3
                  * меняет DECISIONS #22 — в main только после «да» Мердана. Глобальный Stop pricing — по-прежнему в один клик
                  */}
                <td className={col.health ? 'actions' : 'actions pin-start'}>
                  {(() => {
                    const noCost = r.attention.includes('NO_UNIT_COST');
                    const resume = r.canResume && onResume;
                    const enable = !noCost && r.canEnable && onEnable;
                    const primary = resume
                      ? <button type="button" className="row-primary" onClick={() => onResume(r)}>{m.ui.enabled.resume.button}</button>
                      : noCost ? <a className="row-link row-primary" href={href(view.worldId, 'bounds', r.unit.writeScopeId)}>{p.addCost}</a>
                        : enable ? <button type="button" className="row-primary" onClick={() => onEnable(r)}>{p.enable}</button>
                          : r.latestDecisionId ? <a className="row-link row-primary" href={href(view.worldId, 'decisions', r.latestDecisionId)}>{p.why}</a>
                            : <span className="row-primary"><Badge tone="off">{p.noDecisions}</Badge></span>;
                    const whyInMore = r.latestDecisionId !== null && (resume || noCost || enable);
                    return <>
                      {primary}
                      <details className="row-more"><summary aria-label={p.moreActions} title={p.moreActions}>⋯</summary><div className="row-more-links">
                        {/* Шаг 118: «этот SKU не трогай» — выключение автоцены одного предложения, обратно — «Enable» */}
                        {r.canDisable && onDisable ? <button type="button" className="secondary-link turn-off" onClick={() => onDisable(r)}>{m.ui.enabled.disable.button}</button> : null}
                        {whyInMore ? <a className="secondary-link" href={href(view.worldId, 'decisions', r.latestDecisionId!)}>{p.why}</a> : null}
                        <a className="secondary-link" href={href(view.worldId, 'bounds', r.unit.writeScopeId)}>{m.ui.app.screens.bounds}</a>
                        {/* Шаг 97 [E]: страница конкурентов предложения — ссылкой из строки, не пунктом меню */}
                        <a className="secondary-link" href={href(view.worldId, 'competition', r.unit.writeScopeId)}>{m.ui.competition.link}</a>
                        {/* Шаг 169 (#36): ответ из сохранённых решений предложения — почему цена не менялась */}
                        <a className="secondary-link wrap-link" href={href(view.worldId, 'unchanged', r.unit.writeScopeId)}>{m.ui.unchanged.link}</a>
                      </div></details>
                    </>;
                  })()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame> : filtered ? (
        /* Шаг 193 (п. 4): выборке ничего не подходит — сказано словами, счётчики статусов (с «of N in the workspace») на месте, путь назад — сброс.
           Шаг 196.3 (D-01): в развёрнутом виде — в рамке экрана, «Restore the table» на месте */
        <EmptyInFrame screen="products">
          <div className="empty-selection">
            <StatusCounters counts={view.counts} />
            <p className="notice" role="status">{p.noMatch}</p>
            {onOfferQuery ? <button type="button" onClick={() => { setSearch(''); onOfferQuery({ ...NO_OFFER_QUERY, sort: offerQuery.sort }); }}>{p.resetFilters}</button> : null}
          </div>
        </EmptyInFrame>
      ) : null}
      {query && onQuery && view.rows.length > 0 ? <Pager page={view.page} query={query} onQuery={onQuery} /> : null}
      </>)}
      <Gaps gaps={view.gaps} />
    </section>
  );
}

/** Шаг 189: строка выбора и таблица — блоком `SelectionScope`; функция, а не компонент в отрисовке — таблица не монтируется заново */
function withSelection(line: ReactNode | undefined, rows: ReactNode): ReactNode {
  return line ? <SelectionScope line={line}>{rows}</SelectionScope> : rows;
}

/** Шаг 188 (§2): ссылка «что делать» туда, где это задают, — у «нет себестоимости» страница предложения с полем ввода (шаг 187) */
function WhatToDoLink({ worldId, link }: { worldId: string; link: { label: string; writeScopeId: string } | undefined }) {
  return link ? <p><a className="row-link" href={href(worldId, 'bounds', link.writeScopeId)}>{link.label}</a></p> : null;
}

/** Шаг 188 (§2): причина отказа, которую окно называет пунктом «что добавить» со ссылкой, второй раз строкой не повторяется */
const SETUP_OF: Readonly<Record<string, MissingSetup>> = { COST_REQUIRED: 'UNIT_COST', MIN_PRICE_MISSING: 'MIN_PRICE', MAX_PRICE_MISSING: 'MAX_PRICE' };

/** Итог попытки включения: отказы, предупреждения и явное «всё равно включить» (шаг 12, G) */
/** Шаг 175: у причины отказа снимается приставка, которую уже сказал заголовок окна; первая буква остатка — заглавная */
function withoutPrefix<T extends { text: string }>(reason: T, prefix: string): T {
  if (prefix === '' || !reason.text.startsWith(prefix)) return reason;
  const rest = reason.text.slice(prefix.length);
  return { ...reason, text: rest.charAt(0).toLocaleUpperCase() + rest.slice(1) };
}

export function EnableResultView(props: { unit: string; worldId?: string; result: EnableResult | null; busy: boolean; error: string | null; onAcknowledge: () => void; onClose: () => void;
  /** Шаг 148 (#27, UX-05): что добавить для включения — каждое со ссылкой туда, где это задают */
  missing?: { writeScopeId: string; items: readonly MissingSetup[] } }) {
  const m = useMessages();
  const d = m.ui.app.dialog;
  const { result } = props;
  // Шаг 79 (ревью): заголовок говорит исход, а не повторяет вопрос после отказа; отказ — красной пилюлей
  const refused = result !== null && !result.enabled && result.problems.length > 0;
  const title = result?.enabled ? d.enabledTitle(props.unit) : refused ? d.refusedTitle(props.unit) : d.enableTitle(props.unit);
  /**
   * Шаг 188 (письмо Мердана 28.11, §2): причина, которую называет пункт «что добавить», строкой выше не повторяется (было трижды: заголовок,
   * причина, пункт); отказ, которому не хватает только настройки, — «Setup required» янтарной пилюлей, иной — прежний красный «Refused»
   */
  const listed = new Set(props.worldId && props.missing ? props.missing.items : []);
  const covered = (code: string) => SETUP_OF[code] !== undefined && listed.has(SETUP_OF[code]!);
  const problems = result ? result.problems.filter((r) => !covered(r.code)) : [];
  const setupOnly = refused && problems.length === 0;
  return (
    <div className="confirm" role="dialog" aria-modal="false" aria-labelledby="enable-title">
      <h3 id="enable-title">{title}{setupOnly ? <> <Badge tone="warn">{d.setupRequired}</Badge></> : refused ? <> <Badge tone="stop">{d.refused}</Badge></> : result?.enabled ? <> <Badge tone="ok">{d.enabledBadge}</Badge></> : null}</h3>
      {props.error ? <ErrorBox message={props.error} /> : null}
      {!result ? <p className="loading" role="status">{d.busy(8)}</p> : null}
      {result?.enabled ? <p className="notice" role="status">{d.enabled}</p> : null}
      {result && result.problems.length > 0 ? (
        <>
          {/* Шаг 175 (QA-A Testing 2.0, этап 4): заголовок уже сказал «Repricing not enabled» — причины его не повторяют */}
          {problems.length > 0 ? <>
            <p><strong>{d.enableProblems}</strong></p>
            <ul className="problems">{problems.map((r) => <li key={r.code}><ReasonLine reason={withoutPrefix(r, d.refusedTitle(''))} /></li>)}</ul>
          </> : null}
          {props.worldId && props.missing && props.missing.items.length > 0 ? (
            <>
              <p><strong>{m.ui.products.missingTitle}</strong></p>
              <ul className="missing-setup">
                {props.missing.items.map((item) => (
                  <li key={item} data-missing={item}>
                    {/* Шаг 188: себестоимость одного предложения вводится на его странице (шаг 187); границы — правкой с ним выбранным */}
                    <a className="row-link" href={item === 'UNIT_COST' ? href(props.worldId!, 'bounds', props.missing!.writeScopeId) : href(props.worldId!, 'costs', 'edit', props.missing!.writeScopeId)}>{m.ui.products.missingItems[item]}</a>
                  </li>
                ))}
              </ul>
            </>
          ) : props.worldId && result.problems.some((r) => r.code === 'COST_REQUIRED')
            ? <p><a className="row-link" href={href(props.worldId, 'costs', 'import')}>{d.addCost}</a></p> : null}
        </>
      ) : null}
      {result && !result.enabled && result.problems.length === 0 && result.warnings.length > 0 ? (
        <>
          <p><strong>{d.enableWarnings}</strong></p>
          <ul>{result.warnings.map((r) => <li key={r.code}><ReasonLine reason={r} /></li>)}</ul>
        </>
      ) : null}
      {/* Шаг 94: ряд кнопок окна — справа, «Отмена»/«Закрыть» перед главным действием (Primer Dialog) */}
      <FormActions dialog>
        <button type="button" onClick={props.onClose} disabled={props.busy}>{result ? d.close : d.cancel}</button>
        {result && !result.enabled && result.problems.length === 0 && result.warnings.length > 0
          ? <button type="button" className="danger" disabled={props.busy} onClick={props.onAcknowledge}>{d.enableAnyway}</button>
          : null}
      </FormActions>
    </div>
  );
}

/**
 * Шаг 118: выключение автоцены одного предложения — без второго фактора (забор не двигается, Р-225), записка по желанию. Окно говорит, что будет
 * с ценой и с записями в очереди, и закрывается итогом; ошибка — словами сервера
 */
export function DisableView(props: { unit: string; done: boolean; busy: boolean; error: string | null; onConfirm: (note: string) => void; onClose: () => void }) {
  const m = useMessages();
  const d = m.ui.enabled.disable;
  const [note, setNote] = useState('');
  return (
    <div className="confirm" role="dialog" aria-modal="false" aria-labelledby="disable-title">
      <h3 id="disable-title">{props.done ? d.done(props.unit) : d.title(props.unit)}{props.done ? <> <Badge tone="off">{d.doneBadge}</Badge></> : null}</h3>
      {props.error ? <ErrorBox message={props.error} /> : null}
      {props.done ? null : <>
        <p>{d.body}</p>
        <Field label={d.note} caption={d.noteHint}>
          <textarea value={note} maxLength={PRICING_SWITCH_NOTE_MAX} rows={2} onChange={(e) => setNote(e.currentTarget.value)} />
        </Field>
      </>}
      <FormActions dialog>
        <button type="button" onClick={props.onClose} disabled={props.busy}>{props.done ? d.close : d.cancel}</button>
        {props.done ? null : <button type="button" className="primary" disabled={props.busy} onClick={() => props.onConfirm(note)}>{d.confirm}</button>}
      </FormActions>
    </div>
  );
}

/** Шаг 112 [Р-238]: вторая строка предложения на Offers — цвет товара, идентификатор товара в канале и состояние, если оно не «новое» */

/**
 * Шаг 179 (#39): массовые операции с Offers — галочки строк, строка выбора («N selected · M outside current view», «Select all matching»,
 * «Review selection») и переход в правку границ или назначение стратегии с этим выбором (передача — `handover.ts`)
 */
function OffersWithSelection(props: Parameters<typeof ProductsView>[0] & { worldId: string; selection: OfferSelection; onSelection: (s: OfferSelection) => void;
  review: ListQuery | null; onReview: (q: ListQuery | null) => void; updating?: boolean }) {
  const { view, worldId, selection, onSelection, review, onReview, offerQuery = NO_OFFER_QUERY, updating = false } = props;
  const m = useMessages();
  const filter = filterOfUi(offerQuery);
  const summary = useSelectionSummary(worldId, selection, filter, view.rows.map((r) => r.unit.writeScopeId), review, 0);
  const t = m.ui.selection;
  const go = (screen: 'costs' | 'strategies') => {
    handOver(worldId, selection);
    location.hash = screen === 'costs' ? href(worldId, 'costs', 'edit') : href(worldId, 'strategies');
  };
  // Шаг R3a (трек R, эталон Offers): строка выбора — только когда что-то выбрано; до того на её месте подсказка и «Select all N» [Р-140].
  // Оба вида — в одной клетке сетки слота: высота слота — большего из них, и таблица не сдвигается ни при первой галочке, ни при снятии
  // последней. Скрытый вид — `inert` и вне дерева доступности
  const idle = selection.ids.length === 0 && selection.matches.length === 0 && review === null;
  const matching = view.matched ?? view.totals.total;
  const selectionUi = (
    <div className={`selection-slot${idle ? ' is-idle' : ''}`}>
      {/* Шаг R5.2 (п. 8): скрытый вид — `visibility: hidden` (вне дерева доступности и фокуса); на телефоне строка «ничего не выбрано» видна
          и при выборе — панель выбора там внизу окна, а не на её месте */}
      <div className="offers-selection selection-idle">
        <p className="selection-hint">{t.hint}</p>
        <div className="buttons">
          {/* Шаг R7: число под кнопкой — прежнего фильтра, а выбрала бы она новый: пока идёт обновление, кнопка ждёт */}
          <button type="button" disabled={matching === 0 || updating} onClick={() => onSelection(selectAllMatching(selection, filter))}>
            {Object.keys(filter).length > 0 ? t.selectAllMatching(matching) : t.selectAll(matching)}
          </button>
        </div>
      </div>
      <div className="offers-selection selection-active" aria-hidden={idle ? true : undefined} inert={idle}>
        <SelectionBar summary={summary} selection={selection} onSelection={onSelection} filter={filter} matching={matching} updating={updating} storefronts={view.filters.storefronts}
          review={review !== null} onReview={(on) => onReview(on ? { offset: 0, limit: LIST_PAGE_DEFAULT } : null)} />
        <div className="buttons">
          <button type="button" disabled={(summary?.selected ?? 0) === 0} onClick={() => go('costs')}>{t.toBounds}</button>
          <button type="button" disabled={(summary?.selected ?? 0) === 0} onClick={() => go('strategies')}>{t.toStrategy}</button>
        </div>
      </div>
    </div>
  );
  const reviewList = review ? (
    <>
      <h4>{t.reviewTitle}</h4>
      <BoundsIndexView worldId={worldId} items={summary?.review?.items ?? []} filtered frame="products"
        pick={{ picked: (id) => !selection.except.includes(id), onToggle: (id, on) => onSelection(toggleOffer(selection, id, on, true)), canPick: canPickMore(selection) }} />
      {summary?.review ? <Pager page={summary.review.page} query={review} onQuery={onReview} /> : null}
    </>
  ) : null;
  return <ProductsView {...props} pick={{ picked: (id) => isPicked(selection, summary, id), onToggle: (id, on) => onSelection(toggleOffer(selection, id, on, isPicked(selection, summary, id))), canPick: canPickMore(selection),
    waits: (id) => rowWaits(selection, summary, id) }}
    selectionUi={selectionUi} reviewList={reviewList} />;
}

export function ProductsScreen({ worldId, initialAttention, initialQuery }: { worldId: string; initialAttention?: AttentionFilter; initialQuery?: OfferUiQuery }) {
  const m = useMessages();
  // Р-136: экран просит страницу; переключение страницы — новый запрос, как у ленты цен
  // Шаг 181 (#38): фильтр и страница переживают навигацию (память вкладки); выборка из ссылки — важнее запомненной
  const explicit = initialQuery ?? (initialAttention ? { ...NO_OFFER_QUERY, attention: initialAttention } : undefined);
  const [query, setQuery] = useRemembered<ListQuery>(rememberKey(worldId, 'offers.page'), { offset: 0, limit: LIST_PAGE_DEFAULT }, explicit ? { offset: 0, limit: LIST_PAGE_DEFAULT } : undefined);
  // Шаг 105: фильтр, порядок и включённые колонки Buy Box — в адресе экрана; новый фильтр или порядок — с первой страницы.
  // Шаг 146 (#34): `products/attention/<причина>` — клик по строке состояния открывает Offers с этой выборкой
  // Шаг 170 (#35): `products/filter/<параметры>` — пункт чеклиста готовности открывает Offers со своей выборкой
  const [offerQuery, setOfferQuery] = useRemembered<OfferUiQuery>(rememberKey(worldId, 'offers.filter'), NO_OFFER_QUERY, explicit);
  // Шаг 181 (#38): выборка — и в адресе (`products/filter/<параметры>`): ссылка несёт её, «назад» с квитанции возвращает её
  useEffect(() => {
    const f = { ...filterOfUi(offerQuery) } as Record<string, string>;
    const path = Object.keys(f).length === 0 ? href(worldId, 'products') : href(worldId, 'products', 'filter', new URLSearchParams(f).toString());
    try { if (location.hash !== path) history.replaceState(history.state, '', path); } catch { /* адрес — удобство */ }
  }, [worldId, offerQuery]);
  // Шаг 179 (#39, уточнение Р-140): выбор для массовых операций — переживает страницы и фильтры, виден строкой выбора
  const [selection, setSelection] = useState<OfferSelection>(NO_SELECTION);
  const [review, setReview] = useState<ListQuery | null>(null);
  const [bb, setBb] = useState(storedBuyboxColumns);
  const params = new URLSearchParams({ offset: String(query.offset), limit: String(query.limit), ...offerParams(offerQuery, bb) });
  const [resource, retry] = useResource<ProductListView, OfferUiQuery>(`${worldPath(worldId, 'products')}?${params}`, m.locale, { with: offerQuery });
  const [row, setRow] = useState<ProductRow | null>(null);
  const [result, setResult] = useState<EnableResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enable = async (target: ProductRow, acknowledgeWarnings: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await requestJson<EnableResult>(worldPath(worldId, 'scopes', target.unit.writeScopeId, 'enable'), { method: 'POST', body: { acknowledgeWarnings }, locale: m.locale });
      setResult(r);
      if (r.enabled) retry();
    } catch (e) {
      setError(errorText(e, m));
    } finally {
      setBusy(false);
    }
  };
  const close = () => { setRow(null); setResult(null); setError(null); };
  // Шаг 118: выключение автоцены — своё окно; после итога экран перечитывается
  const [off, setOff] = useState<{ row: ProductRow; done: boolean } | null>(null);
  const disable = async (target: ProductRow, note: string) => {
    setBusy(true);
    setError(null);
    try {
      await requestJson<DisableResult>(worldPath(worldId, 'scopes', target.unit.writeScopeId, 'disable'),
        { method: 'POST', body: { note: note.trim() === '' ? null : note.trim() } satisfies DisableRequest, locale: m.locale });
      setOff({ row: target, done: true });
      retry();
    } catch (e) {
      setError(errorText(e, m));
    } finally {
      setBusy(false);
    }
  };
  const closeOff = () => { setOff(null); setError(null); };
  // Шаг 196.1 (D-04): снять блок предложения — одним нажатием, без окна; отказ — сообщением над таблицей
  const [resumeError, setResumeError] = useState<string | null>(null);
  const resume = async (target: ProductRow) => {
    setResumeError(null);
    try {
      await requestJson<ResumeResult>(worldPath(worldId, 'scopes', target.unit.writeScopeId, 'resume'), { method: 'POST', body: {}, locale: m.locale });
      retry();
    } catch (e) {
      setResumeError(errorText(e, m));
    }
  };

  return (
    <>
      {/* Шаг 196.3 (D-01): развёрнутый вид — экрана; держится, пока идёт ответ с новым фильтром, поиском или порядком */}
      <MaximizedScreen screen="products" />
      {row ? <EnableResultView unit={row.unit.label} worldId={worldId} result={result} busy={busy} error={error} onAcknowledge={() => void enable(row, true)} onClose={close}
        missing={{ writeScopeId: row.unit.writeScopeId, items: row.missing }} /> : null}
      {resumeError ? <ErrorBox message={resumeError} /> : null}
      {off ? <DisableView unit={off.row.unit.label} done={off.done} busy={busy} error={error} onConfirm={(note) => void disable(off.row, note)} onClose={closeOff} /> : null}
      <Load shape="table" resource={resource} retry={retry}>
        {(view, { loaded, updating }) => <OffersWithSelection view={view} loadedQuery={loaded} updating={updating} worldId={worldId} query={query} onQuery={setQuery} onEnable={(r) => { setRow(r); setResult(null); void enable(r, false); }}
          onDisable={(r) => { setRow(null); setError(null); setOff({ row: r, done: false }); }} onResume={(r) => void resume(r)} selection={selection} onSelection={setSelection} review={review} onReview={setReview}
          offerQuery={offerQuery} onOfferQuery={(q) => { setOfferQuery(q); setQuery({ ...query, offset: 0 }); }} onBuyboxColumns={setBb} />}
      </Load>
    </>
  );
}
