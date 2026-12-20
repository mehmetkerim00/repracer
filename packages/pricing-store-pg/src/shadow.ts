import type { Instant } from '@repracer/channel-port';
import { inSequence, inTenant, type PgPool } from './db.ts';

/**
 * Предел окна отчёта тени. Квартал — потому что решение «включать ли бой» принимается по неделям, а не по годам, и
 * запрос за год прочитал бы историю решений целиком [Р-154].
 */
export const SHADOW_WINDOW_MAX_DAYS = 92;

/**
 * Р-169…Р-171 (шаг 41): чтение теневого режима для консоли и для недельного дайджеста.
 *
 * Экран показывает то, чего продавец не видел бы иначе: что движок СДЕЛАЛ БЫ, будь канал боевым. Числа считает база
 * агрегатом [Р-154] — экран не тянет все решения тенанта ради шести счётчиков, а список удержанных записей приходит
 * страницей. Суммы остаются суммами с валютой [Р-71]; чисел «сколько бы заработали» здесь нет: это было бы гадание.
 */

export interface ShadowSummary {
  since: Instant;
  until: Instant;
  /** Решений всего в тени за период */
  decisions: number;
  /** Из них таких, где цена изменилась бы */
  changes: number;
  /** Пол удержал цену N раз (Р-117): решение было прижато к полу */
  floorHeld: number;
  /** Потолок удержал цену N раз */
  ceilingHeld: number;
  /** Записей удержано тенью — всего и по видам */
  heldWrites: number;
  heldPriceWrites: number;
  /** «Остаток разошёлся бы M раз»: удержанные записи количества */
  heldQuantityWrites: number;
  /** Из удержанных записей — столько израсходовали бы внешний бюджет правок [Р-171] */
  wouldSpendBudget: number;
  /**
   * Р-188: из них — на витринах, чья граница суток НЕ подтверждена. Больше нуля — число «потратило бы» приблизительное:
   * бюджет правок считается по суткам витрины, а без границы точного деления по дням нет. Считает база
   * (`platform.shadow_would_spend_unconfirmed`) — та же функция, что у дайджеста [Р-171].
   */
  wouldSpendUnconfirmed: number;
  /**
   * Р-173: «без пола вы продали бы на X дешевле» — по каждой валюте отдельно [Р-71]. Это РАЗНИЦА ЦЕН, посчитанная по
   * уже хранимым столбцам решения, а не прогноз выручки: купил бы покупатель дешевле — мы не знаем (OQ-230).
   */
  floorSavings: Array<{ currency: string; minor: number }>;
  /**
   * Шаг 144 (аудит UX, 1.2–1.3): удержаний пола в сумме — СОБЫТИЙ: эпизодов (`platform.floor_hold_episodes`), а не записанных
   * намерений; одно удержание с повторами — одно событие. Тот же счёт у Protections и письма
   */
  floorSavingsHolds: number;
  /** Шаг 144, R6a: предложений среди этих событий (не товаров: товар на двух витринах — два предложения) */
  floorHoldOffers: number;
}

/** Р-172: свойство витрины, его значение, статус и чем закрывается */
export interface MarketplaceProperty {
  channel: string;
  marketplace: string;
  country: string;
  property: 'DAY_BOUNDARY' | 'PRICE_TAX_BASIS' | 'QUANTITY_SCOPE' | string;
  value: string | null;
  status: 'CONFIRMED' | 'CONSERVATIVE' | 'UNKNOWN' | string;
  question: string | null;
  closesBy: 'SHADOW_READ' | 'FIRST_LIVE_WRITE' | 'CHANNEL_SUPPORT' | string;
  source: string;
}

export interface ShadowAccountRow {
  channelAccountId: string;
  channel: string;
  displayName: string | null;
  externalAccountId: string;
  writeMode: 'SHADOW' | 'LIVE';
  /** Состояние доступов [Р-150]: канал, который ждёт ключей, тенью не считается — писать он не может и так */
  authStatus: string;
  /** Последнее переключение режима: когда и кем [Р-170] */
  changedAt: Instant | null;
  changedByMembershipId: string | null;
  changedFrom: 'SHADOW' | 'LIVE' | null;
  /** Объём: предложения аккаунта и включённые единицы записи цены */
  offers: number;
  engineScopes: number;
}

export interface ShadowWriteRow {
  channelWriteId: string;
  writeScopeId: string;
  channel: string;
  channelAccountId: string;
  sku: string | null;
  /** Ревью шага 68, находка 3: название товара и витрина единицы цены — подпись строки словами, как у остальных экранов */
  title: string | null;
  marketplace: string | null;
  field: string;
  amountMinor: number | null;
  currency: string | null;
  quantity: number | null;
  priceDecisionId: string | null;
  wouldSpendBudget: boolean;
  finishedAt: Instant;
}

export interface ShadowPage {
  summary: ShadowSummary;
  rows: ShadowWriteRow[];
  total: number;
  accounts: ShadowAccountRow[];
  /** Р-172: свойства витрин аккаунтов — что известно, что взято консервативно и что держит бой */
  properties: MarketplaceProperty[];
  /** Р-174: последние дайджесты с отметкой доставки — «отчёт, который никто не получил, не отчёт» */
  digests: Array<{ periodStart: Instant; periodEnd: Instant; decisions: number; heldWrites: number;
    floorSavings: Array<{ currency: string; minor: number }>; deliveredAt: Instant | null; deliveryKind: string | null }>;
  /**
   * Шаг 82: решения тени окна отчёта по часам UTC — для графика «решения по дням». Сутки складывает модель экрана в поясе продавца
   * (тот же пояс, что у всех времён экрана, K4); часы, а не сутки, — чтобы граница суток не зависела от пояса сеанса базы
   */
  decisionsByHour: Array<{ hour: Instant; decisions: number }>;
  /**
   * Шаг 120 (отложенное шага 119, P0-09): база закрыта для боевых записей (QA), а тенант не демо — бой не включится ни у одного аккаунта.
   * Экран говорит это до попытки. Знает только база: у миров без неё поля нет — значит, не закрыто
   */
  liveWritesRefused?: boolean;
}

export interface ShadowModeChange {
  channelAccountId: string;
  toMode: 'SHADOW' | 'LIVE';
  /** Набранный продавцом внешний идентификатор аккаунта — только при включении боя [Р-170] */
  typedConfirmation?: string;
  note?: string;
  membershipId: string;
  userId: string;
  mfa: boolean;
}

export type ShadowModeResult =
  | { status: 'SWITCHED'; mode: 'SHADOW' | 'LIVE' }
  | { status: 'MFA_REQUIRED' }
  | { status: 'NOT_OWNER' }
  | { status: 'CONFIRMATION_MISMATCH' }
  | { status: 'MODE_MISMATCH'; mode: 'SHADOW' | 'LIVE' }
  /** Р-172: у витрины аккаунта есть свойство, которого мы не знаем — бой закрыт, тень работает */
  | { status: 'PROPERTY_UNKNOWN'; detail: string }
  /**
   * Р-172: витрин аккаунта не видно вовсе — он не называет ни одной витрины из справочника. Отдельный исход, а не текст
   * того же: подставлять «свойство» в отказ, где свойства нет, значит показать продавцу «мы не знаем <список витрин>»
   * (находка 10 ревью шага 42).
   */
  | { status: 'PROPERTY_INVISIBLE'; detail: string }
  /** Шаг 119 (P0-09): база закрыта для боевых записей (QA), тенант не демо — в бой не переводится ни один его аккаунт */
  | { status: 'LIVE_WRITES_FORBIDDEN' }
  /**
   * Шаг 136 (отложенное «128»): у аккаунта включены предложения с рамками Amazon Min/Max без прочитанных значений — бой закрыт, пока они
   * включены. Список — первые 20 из функции базы `tenant_data.live_switch_blocking_offers`, той же, что у стража; `total` — все
   */
  | { status: 'CHANNEL_BOUNDS_UNREAD'; total: number; offers: Array<{ externalSku: string; marketplace: string }> }
  | { status: 'FORBIDDEN' };

const num = (v: unknown): number => Number(v ?? 0);

/** Свойство витрины из `platform.marketplace_readiness()` — у страницы тени и у входов чеклиста готовности (шаг 173) */
function propertyRow(r: Record<string, unknown>): MarketplaceProperty {
  return {
    channel: r.channel as string, marketplace: r.marketplace as string, country: r.country as string,
    property: r.property as string, value: (r.value as string | null) ?? null, status: r.status as string,
    question: (r.question as string | null) ?? null, closesBy: r.closes_by as string, source: r.source as string,
  };
}

/** Список сумм из базы: массив пар «валюта, сумма» [Р-71]; всё, что не пара, отбрасывается — цифра без валюты не деньги */
const moneyList = (v: unknown): Array<{ currency: string; minor: number }> =>
  (Array.isArray(v) ? v : []).flatMap((e) => {
    const row = e as { currency?: unknown; minor?: unknown };
    return typeof row.currency === 'string' && row.minor !== undefined
      ? [{ currency: row.currency, minor: Number(row.minor) }] : [];
  });

export class PgShadowStore {
  private readonly pools: { adminPool: PgPool };

  constructor(pools: { adminPool: PgPool }) {
    this.pools = pools;
  }

  /**
   * Сводка и страница удержанных записей. `sinceDays` — окно отчёта; по умолчанию неделя, как у дайджеста [Р-171].
   */
  /**
   * Шаг 173 (#35): то, что чеклисту готовности нужно от тени, — свойства витрин аккаунтов тенанта и закрытая для боевых записей база; те же два
   * запроса, что у страницы тени, без сводки недели, графика и дайджестов
   */
  async readinessInputs(tenantId: string): Promise<Pick<ShadowPage, 'properties' | 'liveWritesRefused'>> {
    return inTenant(this.pools.adminPool, tenantId, async (tx) => {
      const [properties, guard] = await inSequence([
        () => tx.query(
          `SELECT r.* FROM platform.marketplace_readiness() r
            WHERE EXISTS (SELECT 1 FROM tenant_data.channel_account ca
                           WHERE ca.tenant_id = $1 AND ca.disconnected_at IS NULL
                             AND ca.channel = r.channel AND r.marketplace = ANY (ca.marketplaces))
            ORDER BY r.channel, r.marketplace, r.property`, [tenantId]),
        () => tx.query(`SELECT security.live_writes_refused($1) AS refused`, [tenantId]),
      ]);
      return { properties: properties.rows.map(propertyRow), liveWritesRefused: guard.rows[0]?.refused === true };
    });
  }

  async shadowPage(tenantId: string, now: Instant, query: { offset: number; limit: number; sinceDays?: number; since?: Instant; until?: Instant }): Promise<ShadowPage> {
    const sinceDays = query.sinceDays ?? 7;
    // Окно отчёта ограничено и здесь, а не только маршрутом: хранилище зовут и прогоны, и исполнитель дайджеста
    if (!Number.isInteger(sinceDays) || sinceDays < 1 || sinceDays > SHADOW_WINDOW_MAX_DAYS) {
      throw new Error(`shadow window must be 1..${SHADOW_WINDOW_MAX_DAYS} days, got ${sinceDays}`);
    }
    /**
     * Шаг 96: период экрана — окно «с — по» (свой диапазон дат продавца); без него — прежнее «от `sinceDays` назад до сейчас».
     * Окно не глубже предела и не позже «сейчас» — правило то же, что у `sinceDays`
     */
    const since = query.since ?? new Date(Date.parse(now) - sinceDays * 86_400_000).toISOString();
    const until = query.until ?? now;
    if (Number.isNaN(Date.parse(since)) || Number.isNaN(Date.parse(until)) || Date.parse(since) > Date.parse(until) || Date.parse(until) > Date.parse(now)
      || Date.parse(since) < Date.parse(now) - SHADOW_WINDOW_MAX_DAYS * 86_400_000) {
      throw new Error(`shadow window must lie within the last ${SHADOW_WINDOW_MAX_DAYS} days, got ${since} .. ${until}`);
    }
    /**
     * Верхняя граница запросов — только у своего диапазона дат. У пресета окно открыто сверху, как до шага 96: в живых прогонах
     * часы консоли виртуальные [Р-128], а момент завершения удержанной записи ставят часы базы — граница «сейчас консоли»
     * отрезала их все (kill-test: 0 удержанных из 683)
     */
    const upper = query.until ?? 'infinity';
    return inTenant(this.pools.adminPool, tenantId, async (tx) => {
      const [decisions, held, list, accounts, savings, properties, digests, unconfirmed, byHour, guard] = await inSequence([
        // Решения тени: считает база, и только по окну отчёта [Р-154]
        () => tx.query(
          /**
           * Находка 3 ревью шага 41: исходов `CLAMPED_FLOOR`/`CLAMPED_CEILING` не производит НИ ОДНА строка кода — Р-44
           * говорит «выход за границу — отказ, не округление», — и два числа сводки были структурными нулями. Считается
           * то, что видно столбцами: цена пришла РОВНО на пол (или на потолок), то есть границу определила его.
           */
          // Шаг 116 [Р-241]: плитка считает оценки — записанные строки, повторы, которые они несут, и повторы ещё открытых строк. Число на экране не падает от схлопывания
          `SELECT (count(*) + coalesce(sum(d.repeats_before), 0))::int
                    + (SELECT coalesce(sum(st.repeats), 0)::int FROM tenant_data.price_no_change_state st
                        WHERE st.tenant_id = $1 AND st.shadow AND st.last_evaluated_at >= $2 AND st.last_evaluated_at < $3) AS decisions,
                  count(*) FILTER (WHERE d.outcome = 'APPROVED')::int AS changes,
                  count(*) FILTER (WHERE d.final_amount_minor IS NOT NULL AND d.final_amount_minor = d.effective_floor_minor)::int AS floor_held,
                  count(*) FILTER (WHERE d.final_amount_minor IS NOT NULL AND d.final_amount_minor = d.effective_ceiling_minor)::int AS ceiling_held
             FROM channel_data.price_decision d
            WHERE d.tenant_id = $1 AND d.shadow AND d.decided_at >= $2 AND d.decided_at < $3`, [tenantId, since, upper]),
        () => tx.query(
          /**
           * Шаг 96.1: удержанная запись относится к моменту своего повода (`trigger_received_at` — часы приложения), а без повода — к
           * моменту записи. В работе это одно и то же: повод, решение и удержанная запись — одна транзакция [Р-54]. На виртуальных часах
           * (прожатая неделя демо, живые прогоны) время записи ставит база — «сейчас», и за 24 часа «Held back» показывал всю неделю
           * (1 447 при 312 решениях). Нижняя граница по времени записи верна всегда (запись не раньше повода) и держит индекс
           * `channel_write_history_shadow_idx`
           */
          `SELECT count(*)::int AS held,
                  -- Шаг 145: цены — поле PRICE, как группа «Held by shadow mode» журнала цен (клик по плитке открывает её)
                  count(*) FILTER (WHERE h.field = 'PRICE')::int AS held_price,
                  count(*) FILTER (WHERE h.field = 'QUANTITY')::int AS held_quantity,
                  count(*) FILTER (WHERE h.would_spend_budget)::int AS would_spend
             FROM tenant_data.channel_write_history h
            WHERE h.tenant_id = $1 AND h.final_status = 'SHADOW_HELD' AND h.finished_at >= $2
              AND coalesce(h.trigger_received_at, h.finished_at) >= $2 AND coalesce(h.trigger_received_at, h.finished_at) < $3`, [tenantId, since, upper]),
        () => tx.query(
          /**
           * Шаг 68: сперва страница удержанных записей, затем подписи (товар, витрина) только её строк — подзапрос витрины не
           * исполняется на каждой удержанной записи окна, каким бы ни вышел план
           */
          `WITH page AS (SELECT h.channel_write_id, h.write_scope_id, h.field, h.amount_minor, h.currency, h.quantity, h.price_decision_id,
                                h.would_spend_budget, h.finished_at
                           FROM tenant_data.channel_write_history h
                          -- окно — как у счётчиков выше (по моменту повода); порядок и «Held at» — момент записи, как до шага 96.1:
                          -- по поводу строки остатка (повода нет) на виртуальных часах вставали выше всех цен
                          WHERE h.tenant_id = $1 AND h.final_status = 'SHADOW_HELD' AND h.finished_at >= $2
                            AND coalesce(h.trigger_received_at, h.finished_at) >= $2 AND coalesce(h.trigger_received_at, h.finished_at) < $5
                          ORDER BY h.finished_at DESC, h.channel_write_id
                          LIMIT $3 OFFSET $4)
           SELECT page.channel_write_id, page.write_scope_id, ws.channel, ws.channel_account_id, p.sku, p.title, page.field,
                  (SELECT om.marketplace FROM tenant_data.offer_mapping om
                    WHERE om.tenant_id = ws.tenant_id AND om.price_write_scope_id = ws.write_scope_id LIMIT 1) AS marketplace,
                  page.amount_minor, page.currency, page.quantity, page.price_decision_id, page.would_spend_budget, page.finished_at
             FROM page
             JOIN tenant_data.write_scope ws ON ws.tenant_id = $1 AND ws.write_scope_id = page.write_scope_id
             LEFT JOIN tenant_data.product p ON p.tenant_id = ws.tenant_id AND p.product_id = ws.product_id
            ORDER BY page.finished_at DESC, page.channel_write_id`, [tenantId, since, query.limit, query.offset, upper]),
        // Режим каждого аккаунта и последнее переключение [Р-170]
        () => tx.query(
          `SELECT ca.channel_account_id, ca.channel, ca.display_name, ca.external_account_id, ca.write_mode, ca.auth_status,
                  c.changed_at, c.changed_by_membership_id, c.from_mode,
                  (SELECT count(*)::int FROM tenant_data.offer_mapping om
                    WHERE om.tenant_id = ca.tenant_id AND om.channel_account_id = ca.channel_account_id) AS offers,
                  (SELECT count(*)::int FROM tenant_data.write_scope ws
                    WHERE ws.tenant_id = ca.tenant_id AND ws.channel_account_id = ca.channel_account_id
                      AND ws.field = 'PRICE' AND ws.pricing_mode = 'ENGINE') AS engine_scopes
             FROM tenant_data.channel_account ca
             LEFT JOIN LATERAL (
               SELECT mc.changed_at, mc.changed_by_membership_id, mc.from_mode
                 FROM tenant_data.channel_write_mode_change mc
                WHERE mc.tenant_id = ca.tenant_id AND mc.channel_account_id = ca.channel_account_id
                ORDER BY mc.changed_at DESC LIMIT 1) c ON true
            WHERE ca.tenant_id = $1 AND ca.disconnected_at IS NULL
            ORDER BY ca.connected_at`, [tenantId]),
        /**
         * Р-173: «без пола вы продали бы на X дешевле» — считает БАЗА тем же выражением, что дайджест [Р-171: экран и
         * письмо показывают одни и те же числа], и по каждой валюте отдельно [Р-71].
         */
        // Окно — ТО ЖЕ, что у остальных счётчиков экрана, и от часов консоли: у живых прогонов они виртуальные [Р-128]
        // Шаг 96: свой диапазон — та же сумма с верхней границей (функция окна дайджеста, 0132); у пресета — прежняя, до часов базы
        // Шаг 144: события пола — эпизоды одной функцией базы с Protections и письмом (сумма письма — `shadow_floor_savings_between` по ним же)
        () => tx.query(`SELECT savings, events, skus FROM platform.floor_hold_totals($1, $2::timestamptz, coalesce($3::timestamptz, now()), true)`,
          [tenantId, since, query.until ?? null]),
        /**
         * Р-172: свойства витрин аккаунтов тенанта — значение, статус и чем закрывается. Экран показывает их рядом с
         * кнопкой «включить бой», потому что именно они её и держат.
         */
        () => tx.query(
          `SELECT r.* FROM platform.marketplace_readiness() r
            WHERE EXISTS (SELECT 1 FROM tenant_data.channel_account ca
                           WHERE ca.tenant_id = $1 AND ca.disconnected_at IS NULL
                             AND ca.channel = r.channel AND r.marketplace = ANY (ca.marketplaces))
            ORDER BY r.channel, r.marketplace, r.property`, [tenantId]),
        // Р-174: доставлен ли отчёт — свойство строки периода, а не надежда процесса
        () => tx.query(
          `SELECT period_start, period_end, decisions, held_writes, floor_savings, delivered_at, delivery_kind
             FROM tenant_data.shadow_digest WHERE tenant_id = $1 ORDER BY period_start DESC LIMIT 8`, [tenantId]),
        // Р-188: «потратило бы» при неподтверждённой границе суток — приблизительно; окно — то же, что у счётчиков экрана
        () => tx.query(`SELECT platform.shadow_would_spend_unconfirmed($1, $2::timestamptz, $3::timestamptz) AS n`, [tenantId, since, until]),
        // Шаг 82: те же решения, что у счётчика выше (то же условие и окно), — по часам UTC для графика экрана
        () => tx.query(
          `SELECT to_char(date_trunc('hour', d.decided_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:00:00"Z"') AS hour, (count(*) + coalesce(sum(d.repeats_before), 0))::int AS decisions
             FROM channel_data.price_decision d
            WHERE d.tenant_id = $1 AND d.shadow AND d.decided_at >= $2 AND d.decided_at < $3
            GROUP BY 1 ORDER BY 1`, [tenantId, since, upper]),
        // Шаг 120 (P0-09): то же правило, что у стражей перевода в бой и отправки (0224), — одной функцией базы
        () => tx.query(`SELECT security.live_writes_refused($1) AS refused`, [tenantId]),
      ]);
      const d = decisions.rows[0] ?? {};
      const h = held.rows[0] ?? {};
      return {
        summary: {
          since: since as Instant, until: until as Instant,
          decisions: num(d.decisions), changes: num(d.changes), floorHeld: num(d.floor_held), ceilingHeld: num(d.ceiling_held),
          heldWrites: num(h.held), heldPriceWrites: num(h.held_price), heldQuantityWrites: num(h.held_quantity),
          wouldSpendBudget: num(h.would_spend), wouldSpendUnconfirmed: num(unconfirmed.rows[0]?.n),
          floorSavings: moneyList(savings.rows[0]?.savings), floorSavingsHolds: num(savings.rows[0]?.events), floorHoldOffers: num(savings.rows[0]?.skus),
        },
        total: num(h.held),
        rows: list.rows.map((r) => ({
          channelWriteId: r.channel_write_id as string, writeScopeId: r.write_scope_id as string, channel: r.channel as string,
          channelAccountId: r.channel_account_id as string, sku: (r.sku as string | null) ?? null, title: (r.title as string | null) ?? null,
          marketplace: (r.marketplace as string | null) ?? null, field: r.field as string,
          amountMinor: r.amount_minor === null ? null : Number(r.amount_minor), currency: (r.currency as string | null) ?? null,
          quantity: r.quantity === null ? null : Number(r.quantity), priceDecisionId: (r.price_decision_id as string | null) ?? null,
          wouldSpendBudget: Boolean(r.would_spend_budget), finishedAt: r.finished_at as Instant,
        })),
        accounts: accounts.rows.map((r) => ({
          channelAccountId: r.channel_account_id as string, channel: r.channel as string,
          displayName: (r.display_name as string | null) ?? null, externalAccountId: r.external_account_id as string,
          writeMode: r.write_mode as 'SHADOW' | 'LIVE', authStatus: r.auth_status as string, changedAt: (r.changed_at as Instant | null) ?? null,
          changedByMembershipId: (r.changed_by_membership_id as string | null) ?? null,
          changedFrom: (r.from_mode as 'SHADOW' | 'LIVE' | null) ?? null,
          offers: num(r.offers), engineScopes: num(r.engine_scopes),
        })),
        properties: properties.rows.map(propertyRow),
        digests: digests.rows.map((r) => ({
          periodStart: r.period_start as Instant, periodEnd: r.period_end as Instant,
          decisions: num(r.decisions), heldWrites: num(r.held_writes), floorSavings: moneyList(r.floor_savings),
          deliveredAt: (r.delivered_at as Instant | null) ?? null, deliveryKind: (r.delivery_kind as string | null) ?? null,
        })),
        decisionsByHour: byHour.rows.map((r) => ({ hour: r.hour as Instant, decisions: num(r.decisions) })),
        liveWritesRefused: guard.rows[0]?.refused === true,
      };
    });
  }

  /**
   * Переключение режима [Р-170]. Ни одной проверки прав здесь нет намеренно [Р-104]: роль, второй фактор, текущий режим и
   * набранное подтверждение проверяет БАЗА, а её отказы разбираются по причинам — консоль показывает именно их.
   */
  async switchWriteMode(tenantId: string, change: ShadowModeChange): Promise<ShadowModeResult> {
    try {
      return await inTenant(this.pools.adminPool, tenantId, async (tx) => {
        const { rows: [account] } = await tx.query(
          `SELECT write_mode FROM tenant_data.channel_account WHERE tenant_id = $1 AND channel_account_id = $2`,
          [tenantId, change.channelAccountId]);
        const current = (account?.write_mode as 'SHADOW' | 'LIVE' | undefined) ?? null;
        if (current === null) return { status: 'FORBIDDEN' } as ShadowModeResult;
        if (current === change.toMode) return { status: 'MODE_MISMATCH', mode: current } as ShadowModeResult;
        await tx.query(
          `INSERT INTO tenant_data.channel_write_mode_change
             (tenant_id, channel_account_id, from_mode, to_mode, changed_by_membership_id, typed_confirmation, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [tenantId, change.channelAccountId, current, change.toMode, change.membershipId,
            change.toMode === 'LIVE' ? (change.typedConfirmation ?? '') : null, change.note ?? null]);
        return { status: 'SWITCHED', mode: change.toMode } as ShadowModeResult;
      }, change.userId, { mfa: change.mfa });
    } catch (error) {
      const message = (error as { message?: string }).message ?? '';
      // Шаг 119 (P0-09): закрытая база отказывает раньше роли и второго фактора — и распознаётся раньше общего «нет прав»
      if (/live writes are forbidden on this database/.test(message)) return { status: 'LIVE_WRITES_FORBIDDEN' };
      if (/requires a second factor/.test(message)) return { status: 'MFA_REQUIRED' };
      /**
       * Находка 5 ревью шага 41: у отказа «в тень переводит владелец ИЛИ администратор» текст другой, и он не
       * распознавался — наблюдатель получал 500 вместо 403. Оба отказа о роли ловятся одним выражением.
       */
      // Шаг 89: «обратно в тень» отказывает по праву матрицы — «only the owner or a manager switches … back to SHADOW»
      if (/only the owner (switches|or an admin switches|or a manager switches)/.test(message)) return { status: 'NOT_OWNER' };
      if (/typed confirmation does not name/.test(message)) return { status: 'CONFIRMATION_MISMATCH' };
      /**
       * Р-172: отказ называет витрину, свойство и вопрос — эта строка доходит до продавца целиком, потому что «бой
       * нельзя» без «почему нельзя» превращается в «сломано».
       */
      const invisible = /marketplace property is unknown: свойства витрин не видны: ([^—]*)—/.exec(message);
      if (invisible) return { status: 'PROPERTY_INVISIBLE', detail: invisible[1]!.trim() };
      const property = /marketplace property is unknown: ([^—]+)—/.exec(message);
      if (property) return { status: 'PROPERTY_UNKNOWN', detail: property[1]!.trim() };
      /**
       * Шаг 136: предложения не разбираются из текста отказа (SKU продавца может содержать что угодно) — их читает та же функция базы, что
       * спросил страж. Между отказом и чтением продавец мог выключить предложение: список тогда короче, но отказ остаётся отказом
       */
      if (/enabled offers have Amazon Min\/Max bounds without read values/.test(message)) {
        const rows = await inTenant(this.pools.adminPool, tenantId, async (tx) => (await tx.query(
          'SELECT external_sku, marketplace, total FROM tenant_data.live_switch_blocking_offers($1, $2)', [tenantId, change.channelAccountId])).rows,
          change.userId, { mfa: change.mfa });
        return { status: 'CHANNEL_BOUNDS_UNREAD', total: Number(rows[0]?.total ?? 0),
          offers: rows.map((r) => ({ externalSku: r.external_sku as string, marketplace: r.marketplace as string })) };
      }
      // Находка 6: режим брался из воздуха — теперь из самого отказа базы, иначе продавец читает «уже в бою» о теневом аккаунте
      const mismatch = /is in (SHADOW|LIVE) mode, not in/.exec(message);
      if (mismatch) return { status: 'MODE_MISMATCH', mode: mismatch[1] as 'SHADOW' | 'LIVE' };
      if (/permission denied|insufficient/i.test(message)) return { status: 'FORBIDDEN' };
      throw error;
    }
  }
}

/**
 * Цели недельного дайджеста тени [Р-171]. Роль — доставка писем (`repracer_alert_delivery`): она видит имя тенанта, его
 * язык, адрес владельца и ЧИСЛА, и ничего больше. Границу держит функция базы `platform.shadow_digest_targets`.
 */
export interface ShadowDigestTarget {
  tenantId: string;
  tenantName: string;
  locale: string;
  ownerEmail: string | null;
  shadowAccounts: number;
  decisions: number;
  changes: number;
  floorHeld: number;
  ceilingHeld: number;
  heldWrites: number;
  heldPriceWrites: number;
  heldQuantityWrites: number;
  wouldSpendBudget: number;
  /** Р-188: из них — на витринах с неподтверждённой границей суток; больше нуля — «приблизительно» (та же функция, что у экрана) */
  wouldSpendUnconfirmed: number;
  /** Р-173: «без пола продали бы на X дешевле» — по каждой валюте отдельно [Р-71] */
  floorSavings: Array<{ currency: string; minor: number }>;
  /** Сколько удержаний попало в сумму: у остальных цель стратегии уже удалена по сроку [Р-85, Р-28] */
  floorSavingsHolds: number;
  /** Окно письма — его же период в отметке доставки [Р-174] */
  periodStart: Instant;
  periodEnd: Instant;
  /** Шаг 69 (K4): пояс продавца — неделя письма считается в нём, и письмо называет его */
  timeZone: string;
}

/** Р-174: строка периода с отметкой доставки — «дайджест, живущий только в письме, недоказан» */
export interface ShadowDigestRecord {
  digestId: string;
  /** Уже есть строка за этот период */
  alreadyRecorded: boolean;
  /**
   * Уже ДОСТАВЛЕНО. Отличать это от «строка есть» обязательно (находка 3 ревью шага 42): строка пишется ДО отправки, и
   * если провайдер отказал или процесс упал между записью и отправкой, письмо не ушло — повторный прогон обязан
   * отправить его, а не отчитаться «уже отправлено». Недельный отчёт иначе терялся бы навсегда.
   */
  delivered: boolean;
}

export class PgShadowDigestStore {
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async targets(sinceDays: number): Promise<ShadowDigestTarget[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM platform.shadow_digest_targets(make_interval(days => $1))`, [sinceDays]);
    return rows.map((r) => ({
      tenantId: r.tenant_id as string, tenantName: r.tenant_name as string, locale: r.locale as string,
      ownerEmail: (r.owner_email as string | null) ?? null, shadowAccounts: num(r.shadow_accounts),
      decisions: num(r.decisions), changes: num(r.changes), floorHeld: num(r.floor_held), ceilingHeld: num(r.ceiling_held),
      heldWrites: num(r.held_writes), heldPriceWrites: num(r.held_price_writes),
      heldQuantityWrites: num(r.held_quantity_writes), wouldSpendBudget: num(r.would_spend_budget),
      wouldSpendUnconfirmed: num(r.would_spend_unconfirmed),
      floorSavings: moneyList(r.floor_savings), floorSavingsHolds: num(r.floor_savings_holds),
      periodStart: r.period_start as Instant, periodEnd: r.period_end as Instant, timeZone: String(r.time_zone ?? 'UTC'),
    }));
  }

  /**
   * Р-174: строка периода ДО отправки. Второй дайджест за тот же период отклоняет база (`shadow_digest_one_per_period`),
   * и это не ошибка процесса, а его защита: после простоя планировщика повторный прогон не пишет продавцу дважды.
   */
  async record(target: ShadowDigestTarget): Promise<ShadowDigestRecord> {
    const { rows } = await this.pool.query(
      `INSERT INTO tenant_data.shadow_digest
         (tenant_id, period_start, period_end, decisions, changes, held_writes, floor_held, floor_savings, floor_savings_holds)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       ON CONFLICT (tenant_id, period_start) DO NOTHING
       RETURNING digest_id`,
      [target.tenantId, target.periodStart, target.periodEnd, target.decisions, target.changes,
        target.heldWrites, target.floorHeld, JSON.stringify(target.floorSavings), target.floorSavingsHolds]);
    if (rows.length > 0) return { digestId: rows[0]!.digest_id as string, alreadyRecorded: false, delivered: false };
    const { rows: [existing] } = await this.pool.query(
      `SELECT digest_id, delivered_at FROM tenant_data.shadow_digest WHERE tenant_id = $1 AND period_start = $2`,
      [target.tenantId, target.periodStart]);
    return { digestId: existing!.digest_id as string, alreadyRecorded: true, delivered: existing!.delivered_at !== null };
  }

  /** Отметка доставки: время ставит база, вид — `EMAIL_DIGEST` или `DRY_RUN` (шаг 37), ошибка — своей строкой */
  async markDelivered(tenantId: string, digestId: string, delivery: { kind: 'EMAIL_DIGEST' | 'DRY_RUN'; ref: string | null }): Promise<void> {
    await this.pool.query(
      `UPDATE tenant_data.shadow_digest
          SET delivered_at = now(), delivery_kind = $3, delivery_ref = $4, delivery_attempts = delivery_attempts + 1
        WHERE tenant_id = $1 AND digest_id = $2`,
      [tenantId, digestId, delivery.kind, delivery.ref]);
  }

  async markFailed(tenantId: string, digestId: string, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE tenant_data.shadow_digest
          SET delivery_attempts = delivery_attempts + 1, last_delivery_error = left($3, 500)
        WHERE tenant_id = $1 AND digest_id = $2`,
      [tenantId, digestId, error]);
  }
}
