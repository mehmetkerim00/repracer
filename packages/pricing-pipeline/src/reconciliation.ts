import type { CompetitorQuery, CompetitorSnapshot, CompetitorSourceDescriptor, Instant } from '@repracer/channel-port';
import type { ReconciliationCompared } from './store.ts';

/**
 * Р-121 (шаг 24): ярусный опрос — обязательный дублирующий контур уведомлений. Пропуск уведомления канал не выдаёт (номеров
 * последовательности нет, риск 21), поэтому опрос сравнивается с последним принятым состоянием товара: расхождение — проверка потери
 * со сроком, вердикт ставит база (0088).
 *
 * Сверяется то, о чём канал обязан уведомить, и только если это есть в обоих источниках: Buy Box — когда его дают и уведомление, и опрос
 * (Kaufland buy_box_changed и GET /buybox), иначе наименьшая цена конкурента (Amazon: ANY_OFFER_CHANGED — изменения топ-20 предложений,
 * getCompetitiveSummary — наименьшие предложения, а цена Buy Box — по большинству просмотров: другое число, чем Summary.BuyBoxPrices, AMZ_C11).
 */

/**
 * Срок уведомления после опроса по умолчанию — ДОПУЩЕНИЕ (OQ-175): задержка buy_box_changed (K-10) и ANY_OFFER_CHANGED (A-08) не
 * документирована и не замерена. Debounce канала дольше срока даёт ложные подозрения (симулятор шага 24). Допущение называет алерт
 */
export const DEFAULT_LOSS_GRACE_SECONDS = 900;
export const LOSS_GRACE_BASIS = 'ASSUMPTION (OQ-175): notification delay of the channel is not documented or measured';

export interface HeldState { observedAt: Instant; buyboxMinor: number | null; lowestMinor: number | null }

/**
 * Шаг 97: сверяется цена Buy Box — достаточно, что оба источника её отдают; держатель (`hasBuyboxWinner`) сверке не нужен. Шаг 115 [Р-240]: цена Buy Box
 * источника по долям просмотров — цена большинства или самой большой группы, а не единая цена канала: сравнение с уведомлением давало бы ложные потери
 */
export function comparedValue(push: CompetitorSourceDescriptor | undefined, poll: CompetitorSourceDescriptor | undefined): ReconciliationCompared {
  return push?.hasBuyboxPrice && poll?.hasBuyboxPrice && poll.holderByViewShare !== true ? 'BUYBOX' : 'LOWEST_COMPETITOR';
}

/** Те же значения, что у последнего принятого состояния (competitor_state): Buy Box — со своим, наименьшая — без своих предложений */
export function snapshotDigest(snapshot: CompetitorSnapshot): { buyboxMinor: number | null; lowestMinor: number | null } {
  const competitors = snapshot.offers.filter((o) => !o.isSelf).map((o) => o.price.amountMinor);
  return { buyboxMinor: snapshot.buybox?.price.amountMinor ?? null, lowestMinor: competitors.length ? Math.min(...competitors) : null };
}

export type ReconciliationOutcome =
  | { kind: 'MATCH' }
  /** Прежнего состояния нет: сравнивать не с чем */
  | { kind: 'NO_BASELINE' }
  /** Опрос не новее прежнего состояния: уведомление пришло во время опроса */
  | { kind: 'NOT_NEWER' }
  | { kind: 'DIVERGED'; heldMinor: number | null; pollMinor: number | null };

export function reconcile(held: HeldState | null, snapshot: CompetitorSnapshot, compared: ReconciliationCompared): ReconciliationOutcome {
  if (!held) return { kind: 'NO_BASELINE' };
  if (Date.parse(snapshot.observedAt) <= Date.parse(held.observedAt)) return { kind: 'NOT_NEWER' };
  const poll = snapshotDigest(snapshot);
  const heldMinor = compared === 'BUYBOX' ? held.buyboxMinor : held.lowestMinor;
  const pollMinor = compared === 'BUYBOX' ? poll.buyboxMinor : poll.lowestMinor;
  return heldMinor === pollMinor ? { kind: 'MATCH' } : { kind: 'DIVERGED', heldMinor, pollMinor };
}

/**
 * Сверка по кругу: товары в постоянном порядке, окно из size со сдвигом на номер вызова, который ведёт вызывающий (по часам окно
 * зависело от частоты вызова и пропускало товары — ревью шага 24, находка 9). Все товары проходят за ceil(n / size) вызовов подряд;
 * одинаково в памяти и на PostgreSQL
 */
export function rotation(items: readonly CompetitorQuery[], size: number, cycle: number): CompetitorQuery[] {
  const sorted = [...items].sort((a, b) => cmp(a.marketplace, b.marketplace) || cmp(a.channelProductRef, b.channelProductRef) || cmp(a.condition, b.condition));
  const n = sorted.length;
  if (n === 0 || size <= 0) return [];
  const start = ((Math.floor(cycle) % n) * Math.min(size, n)) % n;
  return Array.from({ length: Math.min(size, n) }, (_, i) => sorted[(start + i) % n]!);
}

/**
 * Шаг 55 (OQ-241): сверка по кругу — СТРАХОВКА уведомлений, и её лимит на приложение мал (Amazon `getCompetitiveSummary`, A-15). Первыми
 * идут товары с самой давней последней сверкой (`lastSeenMs`, null — не сверялись никогда): новые не ждут конца круга; попытка отмечается
 * и при отказе канала — постоянно отказывающий товар не занимает каждое окно (ревью шага 55, находка 2). Давность уведомлений здесь намеренно не учитывается: товар с частыми уведомлениями иначе не сверялся бы часами, а круг
 * страхует именно от их потери. При равной давности (в том числе у мира, где не сверялось ничего) — прежний порядок круга по номеру
 * вызова: окна те же, что у `rotation`. Одинаково в памяти и на PostgreSQL
 */
export function stalestFirst(items: ReadonlyArray<{ query: CompetitorQuery; lastSeenMs: number | null }>, size: number, cycle: number): CompetitorQuery[] {
  const n = items.length;
  if (n === 0 || size <= 0) return [];
  const sorted = [...items].sort((a, b) => cmp(a.query.marketplace, b.query.marketplace) || cmp(a.query.channelProductRef, b.query.channelProductRef) || cmp(a.query.condition, b.query.condition));
  const start = ((Math.floor(cycle) % n) * Math.min(size, n)) % n;
  const position = new Map(sorted.map((it, i) => [it, (i - start + n) % n]));
  return [...sorted]
    .sort((a, b) => (a.lastSeenMs === b.lastSeenMs ? 0 : a.lastSeenMs === null ? -1 : b.lastSeenMs === null ? 1 : a.lastSeenMs - b.lastSeenMs)
      || position.get(a)! - position.get(b)!)
    .slice(0, Math.min(size, n))
    .map((it) => it.query);
}

/**
 * Шаг 117 (P0-16, решение владельца 2026-11-07): в круге опроса сводки первыми читаются предложения, чью цену решает конкурент (движок включён, стратегия из
 * данных конкурентов); выключенные и с фиксированной ценой — по остатку. В каждом окне из `size` мест остальным отведено `restSlots` — их доля с весом
 * 1/`SUMMARY_POLL_OTHER_WEIGHT`, но не меньше одного места (иначе они не читались бы вовсе, и обещание «часы» было бы неправдой); остальные места —
 * конкурентным; свободные места одной группы отдаются другой. Внутри группы — самые давние первыми (`stalestFirst`). Доля, а не давность с весом: живой
 * прогон шага показал, что давность с весом после старта собирает остальные в одну волну, и в первом цикле они ждут дольше полного круга
 */
export const SUMMARY_POLL_OTHER_WEIGHT = 24;

export function restSlots(competitive: number, other: number, size: number): number {
  if (competitive === 0) return size;
  if (other === 0) return 0;
  return Math.min(size - 1, Math.max(1, Math.round((size * other) / (SUMMARY_POLL_OTHER_WEIGHT * competitive + other))));
}

export function prioritizedWindow(items: ReadonlyArray<{ query: CompetitorQuery; lastSeenMs: number | null; competitive: boolean }>, size: number, cycle: number): CompetitorQuery[] {
  if (items.length === 0 || size <= 0) return [];
  const competitive = items.filter((it) => it.competitive);
  const other = items.filter((it) => !it.competitive);
  const slots = restSlots(competitive.length, other.length, size);
  const rest = stalestFirst(other, slots, cycle);
  const first = stalestFirst(competitive, size - rest.length, cycle);
  const spare = size - rest.length - first.length;
  const more = spare > 0 ? stalestFirst(other, rest.length + spare, cycle).slice(rest.length) : [];
  return [...first, ...rest, ...more];
}

/**
 * Шаг 195.3 (P0-15) [Р-259]: товары, о которых пришло уведомление без подписи (сигнал «перечитай»), — в начало окна, самые давние запросы первыми, но
 * не больше половины окна (`signalSlots`): поток поддельных уведомлений не останавливает круг, а только замедляет его не больше чем вдвое; запросов
 * сверх доли — следующим окном. Запрос у товара, попавшего в окно и не первыми местами, тоже исполнен этим чтением (`requested` — все такие товары окна):
 * чтение по запросу — PUSH_FETCH, с прежним состоянием не сверяется (уведомление ведь пришло). Остальные места — прежний порядок (`prioritizedWindow`)
 */
export function signalSlots(size: number): number {
  return size >= 2 ? Math.floor(size / 2) : 0;
}

export function requestedFirstWindow(items: ReadonlyArray<{ query: CompetitorQuery; lastSeenMs: number | null; competitive: boolean; requestedMs?: number | null }>, size: number, cycle: number):
  { queries: CompetitorQuery[]; requested: CompetitorQuery[] } {
  const keyOf = (q: CompetitorQuery) => `${q.marketplace}|${q.channelProductRef}|${q.condition}`;
  const asked = items.filter((it) => it.requestedMs !== null && it.requestedMs !== undefined)
    .sort((a, b) => a.requestedMs! - b.requestedMs! || cmp(keyOf(a.query), keyOf(b.query)))
    .slice(0, signalSlots(size));
  const first = new Set(asked.map((it) => keyOf(it.query)));
  const queries = [...asked.map((it) => it.query), ...prioritizedWindow(items.filter((it) => !first.has(keyOf(it.query))), size - asked.length, cycle)];
  const pending = new Set(items.filter((it) => it.requestedMs !== null && it.requestedMs !== undefined).map((it) => keyOf(it.query)));
  return { queries, requested: queries.filter((q) => pending.has(keyOf(q))) };
}

/**
 * Шаг 117: две цифры круга [Р-8, Р-240] — верхние границы при ровном темпе без отказов. Конкурентный круг — сколько ждёт движения рынка предложение, чью цену
 * решает конкурент: ⌈C / (окно − r)⌉ окон; полный — за сколько прочитано всё: ⌈R / r⌉ окон (r — `restSlots`). Окно — `batch` предложений раз в `intervalSeconds`
 */
export function summaryRounds(input: { competitive: number; other: number; batch: number; intervalSeconds: number }): { competitiveSeconds: number; fullSeconds: number } {
  const { competitive: c, other: o, batch, intervalSeconds } = input;
  const r = restSlots(c, o, batch);
  const competitiveSeconds = c > 0 ? Math.ceil(c / (batch - r)) * intervalSeconds : 0;
  return {
    competitiveSeconds,
    fullSeconds: c > 0 && o > 0 ? Math.max(competitiveSeconds, Math.ceil(o / r) * intervalSeconds) : Math.ceil((c + o) / batch) * intervalSeconds,
  };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
