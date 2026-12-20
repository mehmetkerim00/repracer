import type {
  BOUND_CAUSES, BOUND_CHECKS, BOUND_NAMES, BUDGET_SOURCES, CHANNELS, CHECK_SOURCES, COMPLETENESS_KINDS, CONTEXT_CHANGES, COST_INPUTS, CURRENCY_SOURCES,
  ERROR_CLASSES, FX_CAUSES, HALT_REASONS, HALT_STAGES, INTENT_PROBLEMS, MARGIN_COST_CAUSES, MEMBER_ROLES, PARAM_CONSTRAINTS, PRICE_BASES, PRICING_MODES,
  PROBE_FIELDS, RECHECK_VIOLATIONS, RECONCILE_RESULTS, RULE_CODES, SCALE_ANCHORS, SCOPE_STATUSES, SELLER_ACTIONS, SHIFT_DIRECTIONS, SNAPSHOT_FIELDS,
  SNAPSHOT_INCONSISTENCIES, STOP_SCOPES, STOP_STAGES, STRATEGY_PARAM_NAMES, STRATEGY_TYPES, UNMET_REQUIREMENTS, WRITE_ERROR_CODES, LOWEST_SCOPES, MARGIN_REQUIREMENTS, BASIS_MISMATCH_DIRECTIONS, DISTRUST_REASONS,
  FULFILMENT_KINDS, UNRESOLVABLE_BOUNDS,
} from '@repracer/pricing-model';
import type { Locale } from './types.ts';

/** Все значения кодов, которым словарь обязан дать подпись: пропуск не компилируется */
export type ValueKey =
  | (typeof BOUND_CAUSES)[number] | (typeof BOUND_CHECKS)[number] | (typeof BOUND_NAMES)[number] | (typeof BUDGET_SOURCES)[number]
  | (typeof CHANNELS)[number] | (typeof CHECK_SOURCES)[number] | (typeof COMPLETENESS_KINDS)[number] | (typeof CONTEXT_CHANGES)[number]
  | (typeof COST_INPUTS)[number] | (typeof CURRENCY_SOURCES)[number] | (typeof ERROR_CLASSES)[number] | (typeof FX_CAUSES)[number]
  | (typeof HALT_REASONS)[number] | (typeof HALT_STAGES)[number] | (typeof INTENT_PROBLEMS)[number] | (typeof MARGIN_COST_CAUSES)[number]
  | (typeof MEMBER_ROLES)[number] | (typeof PARAM_CONSTRAINTS)[number] | (typeof PRICE_BASES)[number] | (typeof PRICING_MODES)[number]
  | (typeof PROBE_FIELDS)[number] | (typeof RECHECK_VIOLATIONS)[number] | (typeof RECONCILE_RESULTS)[number] | (typeof RULE_CODES)[number]
  | (typeof SCALE_ANCHORS)[number] | (typeof SCOPE_STATUSES)[number] | (typeof SELLER_ACTIONS)[number] | (typeof SHIFT_DIRECTIONS)[number]
  | (typeof SNAPSHOT_FIELDS)[number] | (typeof SNAPSHOT_INCONSISTENCIES)[number] | (typeof STOP_SCOPES)[number] | (typeof STOP_STAGES)[number]
  | (typeof STRATEGY_PARAM_NAMES)[number] | (typeof STRATEGY_TYPES)[number] | (typeof UNMET_REQUIREMENTS)[number] | (typeof WRITE_ERROR_CODES)[number]
  | (typeof LOWEST_SCOPES)[number] | (typeof MARGIN_REQUIREMENTS)[number] | (typeof BASIS_MISMATCH_DIRECTIONS)[number] | (typeof DISTRUST_REASONS)[number]
  | (typeof FULFILMENT_KINDS)[number] | (typeof UNRESOLVABLE_BOUNDS)[number]
  | 'INTERNAL' | 'VAT_INCLUDED' | 'SALES_TAX_EXCLUDED' | 'VAT_RATE_MISSING' | 'UNKNOWN_CHANNEL' | 'OTTO' | 'WALMART'
  // Р-138 (шаг 29): источники оценки комиссии — продавец видит, чьё это число
  | 'SELLER_DECLARED' | 'FEE_SCHEDULE' | 'CHANNEL_API' | 'CALIBRATED';

/** Шаг 74: числа, которыми текст алерта подставляет суммы события (уведомление о старте лестницы к полу) */
export type AlertNumbers = Pick<NumberFormat, 'money' | 'percentBp'>;

export interface NumberFormat {
  money(minor: number | null | undefined, currency: string | null | undefined): string;
  percentBp(bp: number | null | undefined): string;
  ratio(v: number): string;
  decimal(v: number, maxFraction: number): string;
  number(v: number): string;
  duration(seconds: number): string;
  when(iso: string | null | undefined): string;
  date(value: string | null | undefined): string;
  change(from: number | null | undefined, to: number | null | undefined): string | null;
  rate(micros: number): string;
}

const SYMBOLS: Readonly<Record<string, string>> = { EUR: '€', USD: '$' };

/** Числа без Intl: одинаково в Node и браузере; суммы — из целых минимальных единиц без округления */
export function numberFormat(locale: Locale, noValue: string): NumberFormat {
  const decimalSep = locale === 'de' ? ',' : '.';
  const groupSep = locale === 'de' ? '.' : ',';
  const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, groupSep);
  const decimal = (v: number, maxFraction: number): string => {
    const sign = v < 0 ? '−' : '';
    const fixed = Math.abs(v).toFixed(maxFraction).replace(/\.?0+$/, '');
    const [int, frac] = fixed.split('.');
    return `${sign}${group(Number(int))}${frac ? decimalSep + frac : ''}`;
  };
  const p2 = (n: number) => String(n).padStart(2, '0');
  const iso = (value: string) => {
    const ms = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
    return Number.isNaN(ms) ? null : new Date(ms);
  };
  return {
    money(minor, currency) {
      if (minor === null || minor === undefined || !Number.isSafeInteger(minor) || !currency) return noValue;
      const sign = minor < 0 ? '−' : '';
      const abs = Math.abs(minor);
      const amount = `${group(Math.floor(abs / 100))}${decimalSep}${p2(abs % 100)}`;
      const symbol = SYMBOLS[currency];
      if (!symbol) return `${sign}${amount} ${currency}`;
      return locale === 'de' ? `${sign}${amount} ${symbol}` : `${sign}${symbol}${amount}`;
    },
    percentBp(bp) {
      if (bp === null || bp === undefined || !Number.isFinite(bp)) return noValue;
      return `${decimal(bp / 100, 2)}${locale === 'de' ? ' %' : '%'}`;
    },
    ratio: (v) => `${decimal(v, 4)}×`,
    decimal,
    number: (v) => decimal(v, 2),
    duration(seconds) {
      const s = Math.round(seconds);
      if (Math.abs(s) < 120) return `${s} s`;
      if (Math.abs(s) < 7200) return `${decimal(s / 60, 1)} min`;
      return `${decimal(s / 3600, 1)} h`;
    },
    when(value) {
      if (!value) return noValue;
      const d = iso(value);
      if (!d) return value;
      return humanWhen(locale, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), 'UTC');
    },
    date(value) {
      if (!value) return noValue;
      const d = iso(value);
      if (!d) return value;
      return humanDate(locale, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    },
    change(from, to) {
      if (from === null || from === undefined || to === null || to === undefined || from <= 0) return null;
      const pct = ((to - from) * 100) / from;
      const sign = pct > 0 ? '+' : pct < 0 ? '−' : '±';
      // Шаг 79 (ревью): всегда один знак после запятой — «−19.0%» рядом с «−24.3%», столбец читается ровно
      return `${sign}${Math.abs(pct).toFixed(1).replace('.', decimalSep)}${locale === 'de' ? ' %' : '%'}`;
    },
    rate: (micros) => decimal(micros / 1_000_000, 6),
  };
}

/**
 * Шаг 78 (п. 15): время и дата во фразах — человечно: «Oct 11, 2026, 04:45 UTC−7», «11. Okt. 2026, 04:45 UTC−7»; без секунд, с годом
 * (строка разбирается без часов системы — год не выводится из «сейчас»), смещение — как прежде. Таблицы показывают её без года
 * (компонент `When` консоли), полная — подсказкой.
 */
const MONTHS: Record<Locale, readonly string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  de: ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'],
  // Шаг 98 [Р-223]: месяцы — на языке экрана, порядок даты и числа — американские, как в профиле us (решение владельца: форматы не трогать)
  es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'],
  fr: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'],
};
/**
 * Шаг 98 [Р-223]: язык НАЗВАНИЙ (месяцы, дни недели, пояса) — язык экрана; числа, деньги и порядок даты остаются американскими у всех
 * языков, кроме немецкого (решение владельца: форматы не трогать)
 */
export function nameTag(locale: Locale): string {
  return ZONE_NAME_TAG[locale];
}
/** «Oct 17» / «17. Okt.» / «oct 17» / «oct. 17» — месяц и день без года, теми же месяцами, что даты во фразах */
export function monthDay(locale: Locale, mo: number, da: number): string {
  const month = MONTHS[locale][mo - 1]!;
  return locale === 'de' ? `${da}. ${month}` : `${month} ${da}`;
}
export function humanDate(locale: Locale, y: number, mo: number, da: number): string {
  const month = MONTHS[locale][mo - 1]!;
  return locale === 'de' ? `${da}. ${month} ${y}` : `${month} ${da}, ${y}`;
}
export function humanWhen(locale: Locale, y: number, mo: number, da: number, h: number, mi: number, zone: string): string {
  return `${humanDate(locale, y, mo, da)}, ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')} ${zone}`;
}

/**
 * Шаг 100 (D): момент в строке таблицы — без года, пояс отдельно, чтобы встать один раз в шапку колонки («When · UTC−4»): из строки
 * `m.when` любого языка. Прежний разбор (шаг 77) знал только английский месяц с заглавной и немецкий вид, и у испанского и французского
 * («oct 17, 2026, 17:30 UTC−4», «oct. 17, …») строка шла целиком — с годом и поясом, в две строки. Строка не того вида — null
 */
export function tableWhenParts(value: string): { short: string; zone: string } | null {
  // Американский порядок у английского, испанского и французского: месяц — слово языка экрана («Oct», «oct», «févr.», «août»)
  const us = /^(\S+) (\d{1,2}), \d{4}, (\d{2}:\d{2}) (UTC\S*)$/.exec(value);
  if (us) return { short: `${us[1]} ${us[2]}, ${us[3]}`, zone: us[4]! };
  const de = /^(\d{1,2})\. (\S+) \d{4}, (\d{2}:\d{2}) (UTC\S*)$/.exec(value);
  if (de) return { short: `${de[1]}. ${de[2]}, ${de[3]}`, zone: de[4]! };
  return null;
}

/**
 * Шаг 69 (K4): время в поясе продавца — только ПОКАЗ, внутри системы всё в UTC. Пояс IANA (`Europe/Berlin`, `America/Los_Angeles`);
 * у метки — смещение от UTC в момент времени («UTC+2», «UTC−7»), а не сокращение: сокращения Intl зависят от языка и данных ICU
 * («MESZ», «GMT+2», «PDT»), смещение одинаково в Node и браузере. Календарная дата без времени (день бюджета, «2026-10-02») не
 * сдвигается: это уже день, а не момент.
 */
/** Смещение пояса от UTC в момент `d` — «UTC+2», «UTC−7», «UTC»; пояс, которого Intl не знает, — null */
function utcOffsetLabel(timeZone: string, d: Date): string | null {
  let v: Record<string, string>;
  try {
    v = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(d).map((x) => [x.type, x.value])) as Record<string, string>;
  } catch { return null; }
  const offsetMin = Math.round((Date.UTC(Number(v.year), Number(v.month) - 1, Number(v.day), Number(v.hour) % 24, Number(v.minute), Number(v.second))
    - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
  if (offsetMin === 0) return 'UTC';
  const a = Math.abs(offsetMin);
  return `UTC${offsetMin > 0 ? '+' : '−'}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, '0')}` : ''}`;
}

/**
 * Шаг 79 (визуальное ревью): пояс — словами для продавца, «Central European Time (UTC+2)» / «Mitteleuropäische Zeit (UTC+2)»,
 * а не код IANA (`Europe/Berlin`). Название — родовое имя пояса на языке экрана; где его нет, — город из кода. Смещение — в момент
 * `at` (летнее и зимнее время различаются). Неизвестный пояс показывается как есть — подменять нечем.
 */
/** Шаг 98 [Р-223]: язык имени пояса — язык экрана (испанский — как у продавцов США); числа и даты остаются американскими */
const ZONE_NAME_TAG: Readonly<Record<Locale, string>> = { de: 'de-DE', en: 'en-US', es: 'es-US', fr: 'fr-FR' };

export function zoneName(locale: Locale, timeZone: string, at: string): string {
  const d = new Date(Date.parse(at));
  if (Number.isNaN(d.getTime())) return timeZone;
  const offset = utcOffsetLabel(timeZone, d);
  if (offset === null) return timeZone;
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC';
  let generic: string | null = null;
  try {
    generic = new Intl.DateTimeFormat(ZONE_NAME_TAG[locale], { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? null;
  } catch { generic = null; }
  const city = timeZone.split('/').pop()!.replace(/_/g, ' ');
  const raw = generic && !/^(GMT|UTC)/.test(generic) ? generic : city;
  // Испанское и французское имя пояса Intl даёт со строчной («hora oriental») — в списке и подписи оно начинает строку
  const name = raw.charAt(0).toLocaleUpperCase(ZONE_NAME_TAG[locale]) + raw.slice(1);
  return `${name} (${offset})`;
}

export function zonedTimeFormat(locale: Locale, noValue: string, timeZone: string): Pick<NumberFormat, 'when' | 'date'> {
  const p2 = (n: number) => String(n).padStart(2, '0');
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const wall = (d: Date) => {
    const v = Object.fromEntries(parts.formatToParts(d).map((x) => [x.type, x.value])) as Record<string, string>;
    const y = Number(v.year); const mo = Number(v.month); const da = Number(v.day); const h = Number(v.hour) % 24; const mi = Number(v.minute); const s = Number(v.second);
    const offsetMin = Math.round((Date.UTC(y, mo - 1, da, h, mi, s) - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
    return { y, mo, da, h, mi, s, offsetMin };
  };
  const label = (offsetMin: number) => {
    if (offsetMin === 0) return 'UTC';
    const sign = offsetMin > 0 ? '+' : '−';
    const a = Math.abs(offsetMin);
    return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${p2(a % 60)}` : ''}`;
  };
  const parse = (value: string) => {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms);
  };
  return {
    when(value) {
      if (!value) return noValue;
      const d = parse(value.length === 10 ? `${value}T00:00:00Z` : value);
      if (!d) return value;
      const w = wall(d);
      return humanWhen(locale, w.y, w.mo, w.da, w.h, w.mi, label(w.offsetMin));
    },
    date(value) {
      if (!value) return noValue;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const [y, mo, da] = value.split('-');
        return humanDate(locale, Number(y), Number(mo), Number(da));
      }
      const d = parse(value);
      if (!d) return value;
      const w = wall(d);
      return humanDate(locale, w.y, w.mo, w.da);
    },
  };
}

/** Шаг R7: причины, у которых под категорией на Protections — что случилось с ценой и нужно ли действие */
export type ReasonEffectCode = 'OUT_OF_ORDER' | 'NO_PLAUSIBILITY_ANCHOR';
