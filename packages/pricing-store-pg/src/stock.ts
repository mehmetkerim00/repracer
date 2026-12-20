import { createHash, randomBytes } from 'node:crypto';
import { systemClock } from '@repracer/channel-port';
import type { Instant, OrderLine } from '@repracer/channel-port';
import {
  type AnswerOtherToolsResult, type ConfirmOrdersOutcome, type ConfirmQuantityWritesResult, type RevokeQuantityWritesResult, type DecideReturnOutcome, type QuantityWritesState, type OrderReturnRow, type OtherTools,
  availableOf, publishedQuantity, TO_PUBLISH_NEEDS_CHANNEL, type CreateStockSourceResult, type EnableStockSyncInput, type EnableStockSyncResult, type InboundStockOutcome, type InboundStockRow,
  type OrderLinesOutcome, type RecalculationOutcome, type StockActor, type StockChannelRow, type StockDivergenceRow, type StockImportOutcome, type StockImportRow,
  type StockPage, type StockPageQuery, type StockRow, type StockSourceMode, type StockSourceRow, type StockStore,
  type StockApplyOutcome, type StockApplyRow, type StockImportTarget,
} from '@repracer/stock-sync';
import { inTenant, RollbackWith, type PgPool, type Tx } from './db.ts';
import { insertImportRun } from './import-runs.ts';
import type { ImportRunInput } from '@repracer/pricing-pipeline';

type Row = Record<string, any>;
const iso = (v: unknown): Instant => new Date(v as string).toISOString() as Instant;

export interface PgStockStoreOptions {
  /** Административная роль: источники, ключи, буферы, единицы записи, импорт — от имени человека [Р-97] */
  adminPool: PgPool;
  /** Роль остатков `svc_stock` [Р-102, Р-105]: пулы Inbound API, резервации, записи количества */
  stockPool: PgPool;
  /** Ключ Inbound API → тенант до установки контекста тенанта: функция резолвера (0013), исполнять её вправе роль приложения */
  resolverPool?: PgPool;
}

/**
 * Хранилище остатков на PostgreSQL. Всё, что может выразить база, выражает база: доступный остаток — пулы минус
 * открытые резервации; публикуемое количество — одно правило (`publishedQuantity`); записи количества — через
 * `channel_write` с водяными знаками версий (`write_scope_sync_state`); отгрузка — CONSUMED, и движение ORDER_SHIPPED
 * вставляет триггер базы, а не код.
 */
export class PgStockStore implements StockStore {
  private readonly options: PgStockStoreOptions;
  constructor(options: PgStockStoreOptions) { this.options = options; }

  /**
   * Шаг R7: когда источник в последний раз назвал число. Система продавца — временем `asOf` своего числа. Файл — движением инвентаризации
   * (заказ и возврат меняют пул, но числом источника не считаются); посчитанный ноль движения не оставляет — его время есть у самой
   * строки пула, пока других движений по ней не было
   */
  async stockSources(tenantId: string): Promise<StockSourceRow[]> {
    return inTenant(this.options.adminPool, tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT s.stock_source_id, s.mode, s.name, s.status, s.created_at,
                f.products, f.last_figure_at,
                EXISTS (SELECT 1 FROM tenant_data.inbound_api_key k WHERE k.tenant_id = s.tenant_id AND k.stock_source_id = s.stock_source_id AND k.revoked_at IS NULL) AS has_key
           FROM tenant_data.stock_source s
           LEFT JOIN LATERAL (
             SELECT count(*)::int AS products,
                    max(CASE WHEN p.source_mode = 'INBOUND_API' THEN p.source_as_of ELSE coalesce(
                      (SELECT m.recorded_at FROM tenant_data.stock_movement m
                        WHERE m.tenant_id = p.tenant_id AND m.stock_pool_id = p.stock_pool_id AND m.reason = 'STOCKTAKE' ORDER BY m.recorded_at DESC LIMIT 1),
                      CASE WHEN NOT EXISTS (SELECT 1 FROM tenant_data.stock_movement m WHERE m.tenant_id = p.tenant_id AND m.stock_pool_id = p.stock_pool_id) THEN p.updated_at END) END) AS last_figure_at
               FROM tenant_data.stock_pool p WHERE p.tenant_id = s.tenant_id AND p.stock_source_id = s.stock_source_id) f ON true
          WHERE s.tenant_id = $1 ORDER BY s.created_at`, [tenantId]);
      return rows.map((r) => ({ stockSourceId: r.stock_source_id, mode: r.mode, name: r.name, status: r.status, createdAt: iso(r.created_at), products: Number(r.products), lastFigureAt: r.last_figure_at === null ? null : iso(r.last_figure_at), hasKey: r.has_key === true }));
    });
  }

  async createStockSource(tenantId: string, input: { mode: StockSourceMode; name: string }, actor: StockActor): Promise<CreateStockSourceResult> {
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rows: [s] } = await tx.query(`INSERT INTO tenant_data.stock_source (tenant_id, mode, name) VALUES ($1, $2, $3) RETURNING stock_source_id`, [tenantId, input.mode, input.name]);
        if (input.mode !== 'INBOUND_API') return { status: 'CREATED', stockSourceId: s!.stock_source_id, apiKey: null };
        /**
         * Ключ показывается один раз: в базе — префикс (уникален на платформе, по нему ключ находится до контекста тенанта)
         * и SHA-256 всего ключа. Утечка базы ключей не даёт.
         */
        const prefix = `rpk_${randomBytes(6).toString('hex')}`;
        const apiKey = `${prefix}.${randomBytes(24).toString('hex')}`;
        await tx.query(`INSERT INTO tenant_data.inbound_api_key (tenant_id, stock_source_id, key_prefix, key_sha256, created_by_membership_id) VALUES ($1, $2, $3, decode($4, 'hex'), $5)`,
          [tenantId, s!.stock_source_id, prefix, createHash('sha256').update(apiKey).digest('hex'), actor.membershipId]);
        return { status: 'CREATED', stockSourceId: s!.stock_source_id, apiKey };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  async importStock(tenantId: string, stockSourceId: string, rows: readonly StockImportRow[], actor: StockActor): Promise<StockImportOutcome | { status: 'FORBIDDEN' | 'NOT_INTERNAL_POOL' }> {
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rows: [source] } = await tx.query(`SELECT mode FROM tenant_data.stock_source WHERE tenant_id = $1 AND stock_source_id = $2 AND status = 'ACTIVE'`, [tenantId, stockSourceId]);
        if (!source || source.mode !== 'INTERNAL_POOL') return { status: 'NOT_INTERNAL_POOL' as const };
        const out: StockImportOutcome = { status: 'APPLIED', matched: 0, changed: 0, unmatched: [], productIds: [], matchedProductIds: [] };
        const seen = new Set<string>();
        /**
         * Чем продавец называет товар: артикул у канала, ссылка на товар канала, EAN, наш SKU — как у импорта себестоимости.
         * Шаг 66 (замер масштаба): каталог читается целиком, и верный план — хеш-соединение при любой статистике. Сразу после загрузки
         * каталога статистики нет, планировщик соединял товары и предложения вложенным циклом: на 50 000 — 246 с одного запроса, на
         * 10 000 — почти весь импорт (тот же случай, что у каталога консоли, шаг 35). Настройка возвращается сразу после запроса
         */
        await tx.query('SET LOCAL enable_nestloop = off');
        const { rows: targets } = await tx.query(
          `SELECT p.product_id, unnest(array_remove(ARRAY[p.sku, p.gtin, om.external_unit_id, om.external_sku, om.channel_product_ref], NULL)) AS key
             FROM tenant_data.product p LEFT JOIN tenant_data.offer_mapping om ON om.tenant_id = p.tenant_id AND om.product_id = p.product_id AND om.status = 'ACTIVE'
            WHERE p.tenant_id = $1`, [tenantId]);
        await tx.query('SET LOCAL enable_nestloop = on');
        /**
         * Один ключ — один товар. Артикул, подошедший ДВУМ товарам (чужой EAN в графе артикула, два активных предложения),
         * не применяется вовсе: количество, ушедшее не тому товару, дороже пропущенной строки [Р-138].
         */
        const byKey = new Map<string, string | null>();
        for (const t of targets) {
          const key = String(t.key);
          const known = byKey.get(key);
          byKey.set(key, known === undefined || known === t.product_id ? t.product_id : null);
        }
        /**
         * Товар — один раз, значение — ПОСЛЕДНЕЙ строки о нём (как прежде, когда строки применялись по одной). Разные ключи одного
         * товара — артикул, EAN, ссылка канала — в одном файле не складываются: дельта считалась бы дважды от одного остатка, и пул
         * получил бы сумму (ревью шага 66, находка 3)
         */
        const latest = new Map<string, number>();
        for (const r of rows) {
          if (seen.has(r.sku)) { out.unmatched.push({ sku: r.sku, reason: 'DUPLICATE_SKU' }); continue; }
          seen.add(r.sku);
          if (!Number.isSafeInteger(r.quantity) || r.quantity < 0) { out.unmatched.push({ sku: r.sku, reason: 'BAD_QUANTITY' }); continue; }
          const productId = byKey.get(r.sku);
          if (productId === undefined) { out.unmatched.push({ sku: r.sku, reason: 'UNKNOWN_SKU' }); continue; }
          if (productId === null) { out.unmatched.push({ sku: r.sku, reason: 'AMBIGUOUS_SKU' }); continue; }
          out.matched += 1;
          latest.delete(productId);
          latest.set(productId, r.quantity);
        }
        const matched = [...latest].map(([productId, quantity]) => ({ productId, quantity }));
        // Пересчёт идёт по всем сопоставленным товарам, а не только по изменившимся (повтор задания после падения — хаос 2054262221)
        out.matchedProductIds.push(...matched.map((x) => x.productId));
        /**
         * Шаг 66 (CI шага 65: импорт 50 000 строк — 79,7 с на раннере): пулы и движения — множеством, пачками, а не два запроса на строку.
         * Товар в пачке один раз (выше), поэтому остаток пула читается до его движения, как прежде
         */
        for (let at = 0; at < matched.length; at += 5000) {
          const chunk = matched.slice(at, at + 5000);
          /**
           * Пул заводится только тем товарам, у которых его нет; существующие читаются. Прежнее «ON CONFLICT DO UPDATE SET location_ref =
           * location_ref» ради RETURNING делало пустое обновление КАЖДОГО существующего пула — со стражами и строкой аудита «ничего не
           * изменилось» на строку файла
           */
          const products = chunk.map((c) => c.productId);
          await tx.query(
            `INSERT INTO tenant_data.stock_pool (tenant_id, stock_source_id, source_mode, product_id)
             SELECT $1, $2, 'INTERNAL_POOL', p FROM unnest($3::uuid[]) AS p
             ON CONFLICT (tenant_id, stock_source_id, product_id, location_ref) DO NOTHING`, [tenantId, stockSourceId, products]);
          const { rows: pools } = await tx.query(
            `SELECT stock_pool_id, product_id, on_hand FROM tenant_data.stock_pool
              WHERE tenant_id = $1 AND stock_source_id = $2 AND location_ref = 'default' AND product_id = ANY ($3::uuid[])`, [tenantId, stockSourceId, products]);
          const poolOf = new Map(pools.map((p) => [String(p.product_id), p]));
          const moves = chunk.flatMap((c) => {
            const pool = poolOf.get(c.productId)!;
            const delta = c.quantity - Number(pool.on_hand);
            return delta === 0 ? [] : [{ poolId: String(pool.stock_pool_id), delta, productId: c.productId }];
          });
          if (moves.length === 0) continue;
          // Инвентаризация: внутренний пул меняется только движением [0007]; равный остаток движения не создаёт
          await tx.query(
            `INSERT INTO tenant_data.stock_movement (tenant_id, stock_pool_id, delta, reason, created_by_membership_id, occurred_at)
             SELECT $1, m.pool, m.delta, 'STOCKTAKE', $4, now() FROM unnest($2::uuid[], $3::int[]) AS m(pool, delta)`,
            [tenantId, moves.map((m) => m.poolId), moves.map((m) => m.delta), actor.membershipId]);
          out.changed += moves.length;
          out.productIds.push(...moves.map((m) => m.productId));
        }
        return out;
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Шаг 99 [Р-224]: товары тенанта глазами импорта остатков — ключи, которыми продавец их называет (как у `importStock`), и остаток в
   * пуле источника. Каталог читается целиком хеш-соединением, как у импорта (шаг 66: без статистики вложенный цикл — минуты на 50 000)
   */
  async stockImportTargets(tenantId: string, stockSourceId: string): Promise<StockImportTarget[] | { status: 'NOT_INTERNAL_POOL' }> {
    return inTenant(this.options.adminPool, tenantId, async (tx) => {
      const { rows: [source] } = await tx.query(`SELECT mode FROM tenant_data.stock_source WHERE tenant_id = $1 AND stock_source_id = $2 AND status = 'ACTIVE'`, [tenantId, stockSourceId]);
      if (!source || source.mode !== 'INTERNAL_POOL') return { status: 'NOT_INTERNAL_POOL' as const };
      await tx.query('SET LOCAL enable_nestloop = off');
      /**
       * Шаг 184: ключи раскрываются в подзапросе (`unnest` в списке выборки), а не LATERAL-соединением. У LATERAL по функции вложенный
       * цикл неизбежен, и при отключённых вложенных циклах PostgreSQL прибавлял к оценке штраф 10^10: оценка проходила пороги JIT, и на
       * PostgreSQL с LLVM оператор компилировался — секунды к шаблону, примерке и применению импорта остатков (класс шага 173.1)
       */
      const { rows } = await tx.query(
        `SELECT x.product_id, x.sku, x.title,
                array_remove(array_agg(DISTINCT x.key), NULL) AS keys,
                (SELECT sp.on_hand FROM tenant_data.stock_pool sp
                  WHERE sp.tenant_id = x.tenant_id AND sp.stock_source_id = $2 AND sp.product_id = x.product_id AND sp.location_ref = 'default') AS on_hand
           FROM (SELECT p.tenant_id, p.product_id, p.sku, p.title,
                        unnest(ARRAY[p.sku, p.gtin, om.external_unit_id, om.external_sku, om.channel_product_ref]) AS key
                   FROM tenant_data.product p
                   LEFT JOIN tenant_data.offer_mapping om ON om.tenant_id = p.tenant_id AND om.product_id = p.product_id AND om.status = 'ACTIVE'
                  WHERE p.tenant_id = $1) x
          GROUP BY x.tenant_id, x.product_id, x.sku, x.title
          ORDER BY x.sku NULLS LAST, x.product_id`, [tenantId, stockSourceId]);
      await tx.query('SET LOCAL enable_nestloop = on');
      return rows.map((r): StockImportTarget => ({
        productId: String(r.product_id), sku: r.sku ?? null, title: r.title ?? null,
        keys: ((r.keys ?? []) as string[]).filter((k) => typeof k === 'string' && k.trim() !== ''),
        onHand: r.on_hand === null || r.on_hand === undefined ? null : Number(r.on_hand),
      }));
    });
  }

  /**
   * Шаг 99 [Р-224]: импорт остатков применяется ровно по примерке — одной транзакцией вместе со строкой журнала. Пулы товаров
   * блокируются и сверяются с остатком примерки; изменился хоть один — не применяется ничего (CONFLICT). Инвентаризация — движением
   * STOCKTAKE до целевого значения, как у `importStock`; равный остаток движения не создаёт
   */
  async applyStockImport(tenantId: string, stockSourceId: string, input: { rows: readonly StockApplyRow[]; run?: ImportRunInput },
    actor: StockActor & { bulkJobId?: string }): Promise<StockApplyOutcome> {
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rows: [source] } = await tx.query(`SELECT mode FROM tenant_data.stock_source WHERE tenant_id = $1 AND stock_source_id = $2 AND status = 'ACTIVE'`, [tenantId, stockSourceId]);
        if (!source || source.mode !== 'INTERNAL_POOL') return { status: 'NOT_INTERNAL_POOL' as const };
        const products = input.rows.map((r) => r.productId);
        const { rows: existing } = await tx.query(
          `SELECT product_id, on_hand FROM tenant_data.stock_pool
            WHERE tenant_id = $1 AND stock_source_id = $2 AND location_ref = 'default' AND product_id = ANY ($3::uuid[])
            ORDER BY product_id FOR UPDATE`, [tenantId, stockSourceId, products]);
        const onHand = new Map(existing.map((x) => [String(x.product_id), Number(x.on_hand)]));
        for (const r of input.rows) {
          if ((onHand.get(r.productId) ?? null) !== r.expectedOnHand) throw new RollbackWith<StockApplyOutcome>({ status: 'CONFLICT', productId: r.productId });
        }
        await tx.query(
          `INSERT INTO tenant_data.stock_pool (tenant_id, stock_source_id, source_mode, product_id)
           SELECT $1, $2, 'INTERNAL_POOL', p FROM unnest($3::uuid[]) AS p
           ON CONFLICT (tenant_id, stock_source_id, product_id, location_ref) DO NOTHING`, [tenantId, stockSourceId, products.filter((id) => !onHand.has(id))]);
        const { rows: pools } = await tx.query(
          `SELECT stock_pool_id, product_id, on_hand FROM tenant_data.stock_pool
            WHERE tenant_id = $1 AND stock_source_id = $2 AND location_ref = 'default' AND product_id = ANY ($3::uuid[])`, [tenantId, stockSourceId, products]);
        const poolOf = new Map(pools.map((x) => [String(x.product_id), x]));
        const moves = input.rows.flatMap((r) => {
          const pool = poolOf.get(r.productId)!;
          const delta = r.quantity - Number(pool.on_hand);
          return delta === 0 ? [] : [{ poolId: String(pool.stock_pool_id), delta, productId: r.productId }];
        });
        if (moves.length > 0) {
          await tx.query(
            `INSERT INTO tenant_data.stock_movement (tenant_id, stock_pool_id, delta, reason, created_by_membership_id, occurred_at)
             SELECT $1, m.pool, m.delta, 'STOCKTAKE', $4, now() FROM unnest($2::uuid[], $3::int[]) AS m(pool, delta)`,
            [tenantId, moves.map((m) => m.poolId), moves.map((m) => m.delta), actor.membershipId]);
        }
        const run = input.run && actor.bulkJobId ? await insertImportRun(tx, tenantId, input.run, actor.bulkJobId, actor) : undefined;
        // Шаг 223: первый ноль товара — тоже изменение: строка пула появилась, хотя движения нет
        const changed = input.rows.filter((r) => !onHand.has(r.productId) || onHand.get(r.productId) !== r.quantity).map((r) => r.productId);
        return { status: 'APPLIED' as const, changed: changed.length, productIds: changed, ...(run ? { run } : {}) };
      }, actor.userId, { mfa: actor.mfa, ...(actor.bulkJobId ? { bulkJobId: actor.bulkJobId } : {}) });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  async inboundStock(tenantId: string, stockSourceId: string, rows: readonly InboundStockRow[]): Promise<InboundStockOutcome> {
    return inTenant(this.options.stockPool, tenantId, async (tx) => {
      const out: InboundStockOutcome = { applied: 0, stale: 0, unknownSkus: [], productIds: [], recognizedProductIds: [] };
      for (const r of rows) {
        const { rows: [p] } = await tx.query(
          `SELECT p.product_id FROM tenant_data.product p
            WHERE p.tenant_id = $1 AND (p.sku = $2 OR p.gtin = $2 OR EXISTS (SELECT 1 FROM tenant_data.offer_mapping om WHERE om.tenant_id = p.tenant_id AND om.product_id = p.product_id
                                                                         AND om.status = 'ACTIVE' AND $2 IN (om.external_unit_id, om.external_sku, om.channel_product_ref)))
            LIMIT 1`, [tenantId, r.sku]);
        if (!p) { out.unknownSkus.push(r.sku); continue; }
        out.recognizedProductIds.push(p.product_id);
        /**
         * INV-10: значение не новее известного не применяется — страж базы `stock_pool_guard` отказывает, здесь отказ
         * превращается в «устарело» без прерывания остальных строк (точка сохранения).
         */
        await tx.query('SAVEPOINT inbound_row');
        try {
          await tx.query(
            `INSERT INTO tenant_data.stock_pool (tenant_id, stock_source_id, source_mode, product_id, on_hand, source_as_of)
             VALUES ($1, $2, 'INBOUND_API', $3, $4, $5)
             ON CONFLICT (tenant_id, stock_source_id, product_id, location_ref) DO UPDATE SET on_hand = EXCLUDED.on_hand, source_as_of = EXCLUDED.source_as_of`,
            [tenantId, stockSourceId, p.product_id, r.quantity, r.asOf]);
          await tx.query('RELEASE SAVEPOINT inbound_row');
          out.applied += 1;
          out.productIds.push(p.product_id);
        } catch (error) {
          await tx.query('ROLLBACK TO SAVEPOINT inbound_row');
          if (!/stale stock update/.test(String((error as Error).message))) throw error;
          out.stale += 1;
        }
      }
      return out;
    });
  }

  async resolveInboundKey(keyPrefix: string, keySha256Hex: string): Promise<{ tenantId: string; stockSourceId: string } | null> {
    // Функция резолвера (0013) исполняется административной ролью: ключ ищется ДО контекста тенанта
    const { rows: [r] } = await (this.options.resolverPool ?? this.options.adminPool).query(`SELECT tenant_id, stock_source_id FROM security.resolve_inbound_api_key($1, decode($2, 'hex'))`, [keyPrefix, keySha256Hex]);
    return r ? { tenantId: r.tenant_id, stockSourceId: r.stock_source_id } : null;
  }

  async enableStockSync(tenantId: string, channelAccountId: string, input: EnableStockSyncInput, actor: StockActor): Promise<EnableStockSyncResult> {
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rows: [acc] } = await tx.query(`SELECT channel, quantity_writes_confirmed, other_tools FROM tenant_data.channel_account WHERE tenant_id = $1 AND channel_account_id = $2`, [tenantId, channelAccountId]);
        if (!acc) return { status: 'NO_OFFERS' as const };
        // Шаг 60 [Р-202]: запись количества выключена, пока владелец не подтвердил, что другие инструменты количество здесь не ведут (страж — база)
        if (!acc.quantity_writes_confirmed) return { status: 'NOT_CONFIRMED' as const, otherTools: (acc.other_tools as OtherTools | null) ?? null };
        // Шаг 223: без действующего источника остатков отправлять нечего (страж — база, 0246)
        const { rows: [source] } = await tx.query(`SELECT 1 FROM tenant_data.stock_source WHERE tenant_id = $1 AND status = 'ACTIVE' LIMIT 1`, [tenantId]);
        if (!source) return { status: 'NO_SOURCE' as const };
        const { rows: [cap] } = await tx.query(
          `SELECT capability_id, version, write_scope_kind, write_scope_key_template, budget_scope_attribute, requires_side_effects_ack
             FROM platform.channel_capability WHERE channel = $1 AND field = 'QUANTITY' AND status = 'ACTIVE' ORDER BY valid_from DESC LIMIT 1`, [acc.channel]);
        if (!cap) throw new Error(`no ACTIVE ${acc.channel} QUANTITY capability`);
        const template = cap.write_scope_key_template as string[];
        const { rows: [n] } = await tx.query(
          `SELECT count(*)::int AS offers FROM tenant_data.offer_mapping om WHERE om.tenant_id = $1 AND om.channel_account_id = $2 AND om.status = 'ACTIVE' AND om.fulfillment = 'MERCHANT'`,
          [tenantId, channelAccountId]);
        if (Number(n!.offers) === 0) return { status: 'NO_OFFERS' as const };
        // Буфер аккаунта [Р-6] — новая версия; страж базы требует его у каждой включённой единицы
        await tx.query(
          `INSERT INTO tenant_data.stock_allocation (tenant_id, scope_type, channel_account_id, buffer_units, max_quantity, min_quantity_to_list, is_active, version, created_by_membership_id)
           VALUES ($1, 'CHANNEL_ACCOUNT', $2, $3, $4, $5, true,
                   (SELECT coalesce(max(version), 0) + 1 FROM tenant_data.stock_allocation WHERE tenant_id = $1 AND scope_type = 'CHANNEL_ACCOUNT' AND channel_account_id = $2), $6)`,
          [tenantId, channelAccountId, input.bufferUnits, input.maxQuantity, input.minQuantityToList, actor.membershipId]);
        /**
         * Единицы записи QUANTITY — одним оператором на все предложения: у Kaufland витрины одного id_offer делят ОДНУ
         * единицу [Р-35], поэтому ключ единицы считается по шаблону возможности канала и берётся по одному на ключ. Предложение
         * без атрибута ключа (Kaufland без id_offer, 0027) единицы не получает — и остаток у него не синхронизируется.
         */
        const identitySql = `jsonb_build_object('region', om.region, 'marketplace', om.marketplace, 'external_offer_id', om.external_offer_id, 'external_sku', om.external_sku,
                                                'external_unit_id', om.external_unit_id, 'external_listing_id', om.external_listing_id)`;
        const keyAttrs = template.filter((k) => k !== 'channel_account');
        const keyPresent = keyAttrs.map((k) => `om.${k} IS NOT NULL`).join(' AND ') || 'true';
        const { rows: [ins] } = await tx.query(
          // Шаг 217.2 (CVE-2026-116327 в PostgreSQL 16.16): ключ — до подзапроса, своим CTE; подзапрос сравнивает готовую строку
          // (см. LINK_QUANTITY_SCOPES_SQL) — иначе функция над колонками внешней строки под RLS не идёт в индекс
          `WITH offer_keys AS MATERIALIZED (
             SELECT om.product_id, om.created_at, ${identitySql} AS identity, tenant_data.derive_scope_key(${identitySql}, $6::text[]) AS scope_key
               FROM tenant_data.offer_mapping om
              WHERE om.tenant_id = $1 AND om.channel_account_id = $2 AND om.status = 'ACTIVE' AND om.fulfillment = 'MERCHANT'
                AND om.quantity_write_scope_id IS NULL AND ${keyPresent}),
           candidates AS (
             SELECT DISTINCT ON (k.scope_key) k.product_id, k.identity, k.scope_key
               FROM offer_keys k
              WHERE NOT EXISTS (SELECT 1 FROM tenant_data.write_scope s WHERE s.tenant_id = $1 AND s.channel_account_id = $2 AND s.field = 'QUANTITY'
                                  AND s.scope_key = k.scope_key)
              ORDER BY k.scope_key, k.created_at),
           created AS (
             INSERT INTO tenant_data.write_scope
               (tenant_id, channel_account_id, channel, field, product_id, capability_id, capability_version, scope_kind, scope_key, status, quantity_sync_enabled, budget_scope_key)
             SELECT $1, $2, $3, 'QUANTITY', c.product_id, $4, $5, $7, c.scope_key, 'ACTIVE', false,
                    CASE WHEN $8::text IS NULL THEN NULL ELSE c.identity ->> $8 END
               FROM candidates c
             RETURNING write_scope_id)
           SELECT count(*)::int AS n FROM created`,
          [tenantId, channelAccountId, acc.channel, cap.capability_id, cap.version, template, cap.write_scope_kind, cap.budget_scope_attribute ?? null]);
        /**
         * Предложения ссылаются на свою единицу — и новые, и те, чья единица уже была (повторное включение).
         *
         * Шаг 65 (замер масштаба): единица ищется ПОДЗАПРОСОМ на каждое предложение — по уникальному индексу (тенант, аккаунт, поле, ключ),
         * а не соединением по выражению. Единицы QUANTITY вставлены этой же транзакцией, статистики у них нет, и планировщик, считая их
         * одной строкой, выбирал вложенный цикл с вычислением ключа на каждую ПАРУ «предложение × единица»: на 10 000 предложений включение
         * синхронизации шло больше двух минут, на 50 000 — шло бы часы. Подзапрос — одна выборка по индексу на предложение при любой оценке
         * (`PgStockStore.LINK_QUANTITY_SCOPES_SQL`).
         */
        await tx.query(PgStockStore.LINK_QUANTITY_SCOPES_SQL, [tenantId, channelAccountId, template]);
        const { rows: [scopes] } = await tx.query(
          `SELECT count(*)::int AS n FROM tenant_data.write_scope s WHERE s.tenant_id = $1 AND s.channel_account_id = $2 AND s.field = 'QUANTITY' AND s.status <> 'RETIRED'`, [tenantId, channelAccountId]);
        // INV-11: побочный эффект (Amazon EU — весь регион) подтверждает человек; без подтверждения единицы есть, синхронизации нет
        if (cap.requires_side_effects_ack === true && !input.acknowledgeSideEffects) return { status: 'ENABLED' as const, scopes: Number(scopes!.n), created: Number(ins!.n), awaitingAck: Number(scopes!.n) };
        await tx.query(
          `UPDATE tenant_data.write_scope SET quantity_sync_enabled = true,
                  side_effects_ack_membership_id = CASE WHEN requires_side_effects_ack THEN $3 ELSE side_effects_ack_membership_id END,
                  side_effects_ack_at = CASE WHEN requires_side_effects_ack THEN now() ELSE side_effects_ack_at END
            WHERE tenant_id = $1 AND channel_account_id = $2 AND field = 'QUANTITY' AND status <> 'RETIRED' AND NOT quantity_sync_enabled`, [tenantId, channelAccountId, actor.membershipId]);
        return { status: 'ENABLED' as const, scopes: Number(scopes!.n), created: Number(ins!.n), awaitingAck: 0 };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Предложения → их единицы записи QUANTITY (включение синхронизации остатка). Шаг 217.2: PostgreSQL 16.16 закрыл CVE-2026-116327 —
   * нелекпруфная функция над параметром внешнего запроса считается утечкой (contain_leaked_vars). Прежняя форма вычисляла ключ ВНУТРИ
   * подзапроса — `s.scope_key = tenant_data.derive_scope_key(<колонки om>, …)`: под RLS такое условие больше не шло в индекс, и подзапрос
   * проходил все единицы аккаунта на каждое предложение, вызывая функцию PL/pgSQL на каждой (10 000 × 20 000 вызовов — включение
   * синхронизации на 10 000 предложений не кончалось за 4 минуты вместо 14 с). Теперь ключ вычисляется ДО подзапроса, в своём CTE, а
   * подзапрос сравнивает готовую строку (равенство текста — leakproof): одна выборка по уникальному индексу write_scope_key_uq на
   * предложение. План держит тест «step 217.2» (stock-link-plan.pg.test.ts).
   */
  static readonly LINK_QUANTITY_SCOPES_SQL = `
    WITH keys AS MATERIALIZED (
      SELECT om.offer_mapping_id,
             tenant_data.derive_scope_key(jsonb_build_object('region', om.region, 'marketplace', om.marketplace, 'external_offer_id', om.external_offer_id,
               'external_sku', om.external_sku, 'external_unit_id', om.external_unit_id, 'external_listing_id', om.external_listing_id), $3::text[]) AS scope_key
        FROM tenant_data.offer_mapping om
       WHERE om.tenant_id = $1 AND om.channel_account_id = $2 AND om.status = 'ACTIVE' AND om.fulfillment = 'MERCHANT' AND om.quantity_write_scope_id IS NULL),
    keyed AS MATERIALIZED (
      SELECT k.offer_mapping_id,
             (SELECT s.write_scope_id FROM tenant_data.write_scope s
               WHERE s.tenant_id = $1 AND s.channel_account_id = $2 AND s.field = 'QUANTITY' AND s.status <> 'RETIRED' AND s.scope_key = k.scope_key) AS write_scope_id
        FROM keys k)
    UPDATE tenant_data.offer_mapping om SET quantity_write_scope_id = k.write_scope_id
      FROM keyed k
     WHERE om.tenant_id = $1 AND om.offer_mapping_id = k.offer_mapping_id AND k.write_scope_id IS NOT NULL
       -- Перепроверка у самой строки (ревью шага 65): предложение, завершённое параллельно, единицы количества не получает
       AND om.status = 'ACTIVE' AND om.quantity_write_scope_id IS NULL`;

  /**
   * Шаг 52 (п. 8): день бюджета записи `h` уже прошёл по поясу её витрины — бюджет правок обновился [Р-19, Р-65]. У боевой записи день есть
   * всегда (Р-188: без подтверждённой границы суток записи с бюджетом не создаются), у теневой его нет — и она никогда не BUDGET_EXHAUSTED
   */
  private static readonly BUDGET_DAY_PASSED_SQL = `(
      -- Ревью шага 52, находка 2: канал (второй слой eBay — скользящие 24 часа) назвал, когда бюджет обновится, — это время прошло.
      -- Шаг 55 (ревью шага 53, находка 6): ИЛИ-ИЛИ по источнику отказа — названное каналом время решает само; смена суток витрины не
      -- обновляет окно канала, которое ещё не прошло (иначе в полночь — лишний цикл отказа)
      (h.end_params ->> 'resetsAt') IS NOT NULL AND (h.end_params ->> 'resetsAt')::timestamptz <= now()
      OR (h.end_params ->> 'resetsAt') IS NULL AND h.budget_day IS NOT NULL AND h.budget_day < (
      SELECT (now() AT TIME ZONE m.time_zone)::date FROM tenant_data.offer_mapping om
        JOIN platform.marketplace m ON m.channel = s.channel AND m.marketplace = om.marketplace
       WHERE om.tenant_id = s.tenant_id AND om.quantity_write_scope_id = s.write_scope_id AND m.time_zone IS NOT NULL
       ORDER BY om.created_at LIMIT 1))`;

  /** Доступный остаток и буфер каждой включённой единицы QUANTITY (SQL один на все вызовы) */
  /**
   * Шаг 59 [Р-200]: что вычитается из пула как зарезервированное — открытые резервации И отгруженные по источнику Inbound API, пока источник
   * не прислал остаток с `asOf` позже подтверждения заказа. Остаток источника не наш [Р-6]: при отгрузке мы его не уменьшаем, но и не даём
   * доступному вырасти на уехавший товар до его присылки. Одно условие — во всех местах, где считается «зарезервировано»
   */
  static readonly RESERVED_SQL = `(r.status IN ('CREATED', 'CONFIRMED_BY_SOURCE')
    OR r.status = 'CONSUMED' AND r.source_mode = 'INBOUND_API'
       AND NOT EXISTS (SELECT 1 FROM tenant_data.stock_pool sp WHERE sp.tenant_id = r.tenant_id AND sp.stock_pool_id = r.stock_pool_id
                         AND sp.source_as_of > r.confirmed_at))`;

  /**
   * Шаг 223: число остатка — только у пула ДЕЙСТВУЮЩЕГО источника; так же спрашивает база перед каждой отправкой (0246). Одно условие — во
   * всех местах, где складывается физический остаток: иначе пересчёт ставил бы записи, которые база не пропустит
   */
  private static activeSource(pool: string): string {
    return `JOIN tenant_data.stock_source src ON src.tenant_id = ${pool}.tenant_id AND src.stock_source_id = ${pool}.stock_source_id AND src.status = 'ACTIVE'`;
  }

  private static readonly TARGETS_SQL = `
    WITH stock AS (
      SELECT p.product_id, sum(p.on_hand)::int AS on_hand FROM tenant_data.stock_pool p ${PgStockStore.activeSource('p')} WHERE p.tenant_id = $1 GROUP BY p.product_id
    ), reserved AS (
      SELECT r.product_id, coalesce(sum(r.quantity), 0)::int AS reserved FROM channel_data.reservation r
       WHERE r.tenant_id = $1 AND ${PgStockStore.RESERVED_SQL} GROUP BY r.product_id
    ), allocation AS (
      SELECT DISTINCT ON (a.channel_account_id) a.channel_account_id, a.buffer_units, a.max_quantity, a.min_quantity_to_list, a.is_active
        FROM tenant_data.stock_allocation a WHERE a.tenant_id = $1 AND a.scope_type = 'CHANNEL_ACCOUNT' ORDER BY a.channel_account_id, a.version DESC
    )
    SELECT s.write_scope_id, s.product_id, s.channel_account_id, s.quantity_sync_enabled,
           -- Шаг 223: NULL — источник не прислал о товаре ни одного числа; это не ноль, и записи по такому товару нет
           st.on_hand, coalesce(rv.reserved, 0) AS reserved,
           a.buffer_units, a.max_quantity, a.min_quantity_to_list, a.is_active AS allocation_active,
           ss.last_sent_quantity, ss.latest_version_created, ss.in_flight_write_id,
           -- Последнее СОЗДАННОЕ значение (ждущее или ушедшее): повторный пересчёт без изменений не плодит версий.
           -- Ревью шага 51, находки 2–3: версия, которую канал отверг или не применил (DISCARDED_STALE, NOT_APPLIED), значением канала не стала —
           -- она не считается «уже созданной», и пересчёт создаёт новую версию того же количества. Иначе после отказа (у eBay — любой 4xx на
           -- значение, шаг 51) количество в канале застревало до следующего изменения остатка
           coalesce((SELECT w.quantity FROM tenant_data.channel_write w WHERE w.tenant_id = s.tenant_id AND w.write_scope_id = s.write_scope_id AND w.version = ss.latest_version_created),
                    /**
                     * Последняя версия в истории считается значением канала, если она ДОШЛА до канала (APPLIED), упёрлась в бюджет, который ещё
                     * не обновился (новая запись ушла бы в тот же исчерпанный бюджет), или удержана тенью, ПОКА аккаунт в тени. Шаг 54 (ревью
                     * шага 53, находка 5): после перевода в бой удержанная тенью версия значением канала не является — канал её не видел.
                     */
                    (SELECT h.quantity FROM tenant_data.channel_write_history h WHERE h.tenant_id = s.tenant_id AND h.write_scope_id = s.write_scope_id
                        AND h.field = 'QUANTITY' AND h.version = ss.latest_version_created
                        AND (h.final_status = 'APPLIED'
                             OR h.final_status = 'SHADOW_HELD' AND EXISTS (SELECT 1 FROM tenant_data.channel_account ca
                                  WHERE ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id AND ca.write_mode = 'SHADOW')
                             OR h.final_status = 'BUDGET_EXHAUSTED' AND NOT ${PgStockStore.BUDGET_DAY_PASSED_SQL})),
                    /**
                     * Шаг 53 (ревью шага 52, находка 11): иначе — последняя ПРИМЕНЁННАЯ версия, то есть то, что канал держит. Шаг 54 (ревью шага 53,
                     * находка 4): только если КАЖДАЯ версия после неё до канала точно не дошла. Шаг 55 (ревью шага 54, находка 1): «точно не дошла» —
                     * не отправлялась вовсе ИЛИ была ровно ОДНА попытка и канал ответил на неё отказом 4xx, не приняв: после 5xx или таймаута запрос
                     * мог примениться, и следующий 4xx этого не отменяет. Иначе значение канала неизвестно (NULL), и запись создаётся — уменьшение
                     * остатка не блокируется никогда [инвариант 5]. Ревью шага 54, находка 3: сравнивается только ПОСЛЕДНЯЯ применённая версия
                     * (одна строка по индексу 0148), а не перебор всех применённых
                     */
                    (SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM tenant_data.channel_write_history x
                                   WHERE x.tenant_id = s.tenant_id AND x.write_scope_id = s.write_scope_id AND x.field = 'QUANTITY' AND x.version > a.version
                                     AND NOT (x.dispatched_at IS NULL
                                              OR x.final_status = 'DISCARDED_STALE' AND x.accepted_at IS NULL AND x.attempt_count = 1
                                                 AND x.end_reason = 'WRITE_NOT_ACCEPTED_BY_CHANNEL'
                                                 AND (x.end_params ->> 'httpStatus')::int BETWEEN 400 AND 499))
                                 THEN a.quantity END
                       FROM (SELECT h.quantity, h.version FROM tenant_data.channel_write_history h
                              WHERE h.tenant_id = s.tenant_id AND h.write_scope_id = s.write_scope_id AND h.field = 'QUANTITY' AND h.final_status = 'APPLIED'
                              ORDER BY h.version DESC LIMIT 1) a)) AS last_quantity
      FROM tenant_data.write_scope s
      LEFT JOIN stock st ON st.product_id = s.product_id
      LEFT JOIN reserved rv ON rv.product_id = s.product_id
      LEFT JOIN allocation a ON a.channel_account_id = s.channel_account_id
      LEFT JOIN tenant_data.write_scope_sync_state ss ON ss.tenant_id = s.tenant_id AND ss.write_scope_id = s.write_scope_id
     WHERE s.tenant_id = $1 AND s.field = 'QUANTITY' AND s.status <> 'RETIRED'`;

  /**
   * Публикуемое количество в SQL — то же правило, что `publishedQuantity` (§3.27); равенство двух записей правила
   * утверждает тест хранилища: у каждой единицы страницы `published` (код) равен количеству созданной записи (SQL).
   * Шаг 223: считается только при известном остатке (`on_hand IS NOT NULL`) — GREATEST базы NULL пропускает и дал бы ноль.
   */
  private static readonly PUBLISHED_SQL = `
    CASE WHEN least(greatest(0, greatest(0, on_hand - reserved) - buffer_units), coalesce(max_quantity, 2147483647)) < min_quantity_to_list THEN 0
         ELSE least(greatest(0, greatest(0, on_hand - reserved) - buffer_units), coalesce(max_quantity, 2147483647)) END`;

  /**
   * `now` базе не нужен: время строки записи ставит триггер `channel_write_before_insert` часами базы, и переданное
   * значение он перезаписал бы (находка 21 ревью шага 35 — параметр уходил в столбец и ни на что не влиял). Параметр
   * остаётся в порте для хранилища в памяти, у которого своих часов нет.
   */
  async recalculate(tenantId: string, productIds: readonly string[] | null, _now: Instant, options: { lockTimeoutMs?: number } = {}): Promise<RecalculationOutcome> {
    return inTenant(this.options.stockPool, tenantId, async (tx) => {
      /**
       * Шаг 59 (ревью шага 58, находка 3): ожидающий пересчёт держит соединение пула; у Inbound API (синхронный запрос склада, пул консоли
       * на два соединения) ожидание ограничено — отказ `55P03` становится 503 с Retry-After, а не очередью, занявшей пул всех тенантов
       */
      if (options.lockTimeoutMs !== undefined) await tx.query(`SET LOCAL lock_timeout = '${Math.max(1, Math.trunc(options.lockTimeoutMs))}ms'`);
      /**
       * Шаг 58 (ревью шага 57, находка 1): пересчёты тенанта идут ПО ОЧЕРЕДИ. Работа заказов, Inbound API (`propagate`), импорт остатков и
       * включение синхронизации считали следующую версию записи одной единицы из одной и той же «последней»; проигравший получал отказ
       * триггера «version … is not greater», а повтор его запроса видел строку уже учтённой и не пересчитывал ничего — завышенное количество
       * оставалось в канале. Блокировка транзакции на тенанта: второй пересчёт ждёт первого и затем читает свежий снимок (READ COMMITTED,
       * новый оператор). Одна блокировка, а не по единицам: взаимоблокировки пересекающихся наборов нет. Длительность — замер задания long
       * (`bulk-dispatch.pg.test.ts`: пересчёт 10 000 единиц без изменений и с 10 000 изменений)
       */
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('repracer.stock_recalculate:' || $1::text, 0))", [tenantId]);
      // Одним оператором на все изменившиеся единицы: новая версия вытесняет ждущую сама (триггеры channel_write) [Р-64]
      const { rows } = await tx.query(
        `WITH t AS (${PgStockStore.TARGETS_SQL} AND s.quantity_sync_enabled AND ($2::uuid[] IS NULL OR s.product_id = ANY($2))),
         target AS (SELECT t.write_scope_id, t.last_quantity, coalesce(t.latest_version_created, 0) + 1 AS version, ${PgStockStore.PUBLISHED_SQL} AS q FROM t WHERE t.allocation_active AND t.on_hand IS NOT NULL),
         created AS (
           INSERT INTO tenant_data.channel_write (tenant_id, write_scope_id, field, quantity, version, origin, idempotency_key, budget_scope_key, budget_day)
           -- Время строки ставит триггер channel_write_before_insert часами базы
          /**
           * Шаг 64 (живой прогон продавца из США): у eBay бюджет правок — на листинг и для количества тоже [Р-19, Р-163]. Пересчёт не ставил
           * ключ бюджета, и триггер отклонял КАЖДУЮ запись количества eBay («budget_scope_key must match write_scope») — синхронизация
           * остатков на eBay не работала ни на одной витрине, и ни один прогон её не проходил. Ключ — ключ единицы, день — местный день
           * витрины, как у записи цены (store.ts); неподтверждённый пояс держат триггеры (Р-65, Р-188)
           */
          SELECT $1, g.write_scope_id, 'QUANTITY', g.q, g.version, 'STOCK_RECALC', 'stock:' || g.write_scope_id || ':' || g.version,
                 qs.budget_scope_key,
                 CASE WHEN qs.budget_scope_key IS NOT NULL THEN (
                   SELECT (now() AT TIME ZONE m.time_zone)::date
                     FROM tenant_data.offer_mapping om JOIN platform.marketplace m ON m.channel = qs.channel AND m.marketplace = om.marketplace
                    WHERE om.tenant_id = qs.tenant_id AND om.quantity_write_scope_id = qs.write_scope_id
                    ORDER BY om.created_at LIMIT 1) END
             FROM target g JOIN tenant_data.write_scope qs ON qs.tenant_id = $1 AND qs.write_scope_id = g.write_scope_id
            WHERE g.last_quantity IS NULL OR g.last_quantity <> g.q
           /**
            * Шаг 66 (OQ-247): сортировка забирает и считает ВЕСЬ источник до первой вставки. Без неё подзапросы цели по очереди записей
            * шли на каждой строке ВПЕРЕМЕШКУ со вставкой, и при статистике «0 строк на N страниц» каждый проходил индекс тенанта со всеми
            * строками, уже вставленными этим же оператором: пересчёт 50 000 единиц — минуты. Обновление статистики триггером (0171)
            * этому оператору не помогает — его план выбран до первой строки
            */
           ORDER BY g.write_scope_id
           RETURNING write_scope_id, quantity, version)
         SELECT (SELECT json_agg(json_build_object('writeScopeId', c.write_scope_id, 'quantity', c.quantity, 'version', c.version)) FROM created c) AS writes,
                (SELECT count(*) FROM target g WHERE g.last_quantity = g.q)::int AS unchanged,
                -- Шаг 223: включённые единицы товаров, о которых источник ничего не прислал, — записи по ним нет, и продавцу это говорится числом
                (SELECT count(*) FROM t WHERE t.allocation_active AND t.on_hand IS NULL)::int AS without_figure`,
        [tenantId, productIds ? [...productIds] : null]);
      const r = rows[0]!;
      return { writes: ((r.writes ?? []) as Array<{ writeScopeId: string; quantity: number; version: number }>).map((w) => ({ ...w, quantity: Number(w.quantity), version: Number(w.version) })), unchanged: Number(r.unchanged), withoutFigure: Number(r.without_figure) };
    });
  }

  /**
   * Р-157 (шаг 36, OQ-217): источник Inbound API сообщает «заказ учтён» — резервации этого заказа переходят в
   * CONFIRMED_BY_SOURCE функцией базы `confirm_reservations_by_source` (она же сверяет, что пул принадлежит источнику).
   * Повтор вызова безвреден: уже подтверждённые заказы названы отдельно, как и заказы, которых у источника нет.
   */
  async confirmInboundOrders(tenantId: string, stockSourceId: string, orderRefs: readonly string[]): Promise<ConfirmOrdersOutcome> {
    return inTenant(this.options.stockPool, tenantId, async (tx) => {
      const out: ConfirmOrdersOutcome = { confirmed: 0, alreadyConfirmed: [], releasedOrders: [], unknownOrders: [] };
      // Повтор одного номера в одном запросе — один заказ, а не два [находка 27 ревью шага 36]
      for (const ref of [...new Set(orderRefs)]) {
        const { rows: [r] } = await tx.query(`SELECT channel_data.confirm_reservations_by_source($1, $2) AS n`, [stockSourceId, ref]);
        const n = Number(r!.n);
        if (n > 0) { out.confirmed += n; continue; }
        // Ноль подтверждённых — либо заказ уже закрыт, либо его резерваций у этого источника нет; продавцу это разные вещи
        /**
         * Ноль подтверждённых — три РАЗНЫХ случая, и складу они не одно и то же [находка 8 ревью шага 36]: заказ уже
         * подтверждён (и, может быть, списан), его резерв СНЯТ (отменён или освобождён по сроку — товар мог уйти
         * другому покупателю), или резерваций этого заказа у источника нет вовсе.
         */
        const { rows: [known] } = await tx.query(
          `SELECT count(*) FILTER (WHERE r.status IN ('CONFIRMED_BY_SOURCE', 'CONSUMED'))::int AS confirmed,
                  count(*) FILTER (WHERE r.status = 'RELEASED')::int AS released
             FROM channel_data.reservation r JOIN tenant_data.stock_pool sp
                  ON sp.tenant_id = r.tenant_id AND sp.stock_pool_id = r.stock_pool_id
            WHERE r.tenant_id = $1 AND r.channel_order_ref = $2 AND sp.stock_source_id = $3`, [tenantId, ref, stockSourceId]);
        if (Number(known!.confirmed) > 0) out.alreadyConfirmed.push(ref);
        else if (Number(known!.released) > 0) out.releasedOrders.push(ref);
        else out.unknownOrders.push(ref);
      }
      return out;
    });
  }

  /**
   * Шаг 52 (п. 8): товары аккаунта, у которых последняя запись количества упёрлась в бюджет правок прошлого дня витрины, и (шаг 54)
   * удержана тенью, когда аккаунт уже в бою. Их пересчитывает работа чтения заказов — значение уходит в канал без новых заказов,
   * а не ждёт изменения остатка
   */
  async budgetRolledOverProducts(tenantId: string, channelAccountId: string): Promise<string[]> {
    return inTenant(this.options.stockPool, tenantId, async (tx) => {
      /**
       * Ревью шага 54, находка 2: товар берётся, только если его цель ОТЛИЧАЕТСЯ от того, что держит канал. Без этого товар, у которого
       * цель совпала с прежним применённым значением, пересчитывался каждые 5 минут бессрочно (новой версии нет — последняя так и
       * остаётся удержанной тенью), а у аккаунта из тени это весь каталог
       */
      const { rows } = await tx.query(
        `WITH candidates AS (
           SELECT s.write_scope_id FROM tenant_data.write_scope s
             JOIN tenant_data.write_scope_sync_state ss ON ss.tenant_id = s.tenant_id AND ss.write_scope_id = s.write_scope_id
             JOIN tenant_data.channel_write_history h ON h.tenant_id = s.tenant_id AND h.write_scope_id = s.write_scope_id
                  AND h.field = 'QUANTITY' AND h.version = ss.latest_version_created
            WHERE s.tenant_id = $1 AND s.channel_account_id = $2 AND s.field = 'QUANTITY' AND s.quantity_sync_enabled AND s.status <> 'RETIRED'
              AND (h.final_status = 'BUDGET_EXHAUSTED' AND ${PgStockStore.BUDGET_DAY_PASSED_SQL}
                   -- Шаг 54 (ревью шага 53, находка 5): аккаунт переведён в бой, а последняя версия удержана тенью — канал её не видел
                   OR h.final_status = 'SHADOW_HELD' AND EXISTS (SELECT 1 FROM tenant_data.channel_account ca
                        WHERE ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id AND ca.write_mode = 'LIVE'))
         )
         -- Ревью шага 55, находка 7: цели — только кандидатов (внутри подзапроса, а не по всему каталогу тенанта) и только с включённым
         -- распределением: при выключенном пересчёт (recalculate) записи не создаёт, и товар возвращался бы каждые 5 минут бессрочно
         SELECT DISTINCT t.product_id FROM (${PgStockStore.TARGETS_SQL} AND s.write_scope_id IN (SELECT write_scope_id FROM candidates)) t
          WHERE t.allocation_active AND t.on_hand IS NOT NULL AND t.in_flight_write_id IS NULL
            AND t.last_quantity IS DISTINCT FROM (${PgStockStore.PUBLISHED_SQL})`, [tenantId, channelAccountId]);
      return rows.map((r) => String(r.product_id));
    });
  }

  async quantityWritesState(tenantId: string, channelAccountId: string): Promise<QuantityWritesState | null> {
    return inTenant(this.options.adminPool, tenantId, async (tx) => {
      const { rows: [a] } = await tx.query(`SELECT external_account_id, other_tools, quantity_writes_confirmed FROM tenant_data.channel_account WHERE tenant_id = $1 AND channel_account_id = $2`,
        [tenantId, channelAccountId]);
      return a ? { externalAccountId: String(a.external_account_id), otherTools: (a.other_tools as OtherTools | null) ?? null, confirmed: a.quantity_writes_confirmed === true } : null;
    });
  }

  /** Шаг 60 [Р-202]: ответ владельца о других инструментах канала; автор и время ставит база, противоречие подтверждению отклоняет она же */
  async answerOtherTools(tenantId: string, channelAccountId: string, answer: OtherTools, actor: StockActor): Promise<AnswerOtherToolsResult> {
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rowCount } = await tx.query(`UPDATE tenant_data.channel_account SET other_tools = $3 WHERE tenant_id = $1 AND channel_account_id = $2`, [tenantId, channelAccountId, answer]);
        return rowCount ? { status: 'ANSWERED' as const } : { status: 'NOT_FOUND' as const };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      const message = String((error as Error).message ?? '');
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      if (/would make two writers/.test(message)) return { status: 'CONFLICT', reason: 'QUANTITY_WRITES_CONFIRMED' };
      throw error;
    }
  }

  /** Шаг 60 [Р-202]: подтверждение записи количества — строка журнала; кто, чем и после какого ответа — проверяет база, её отказы разобраны */
  async confirmQuantityWrites(tenantId: string, channelAccountId: string, typedConfirmation: string, actor: StockActor): Promise<ConfirmQuantityWritesResult> {
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rows: [a] } = await tx.query(`SELECT quantity_writes_confirmed FROM tenant_data.channel_account WHERE tenant_id = $1 AND channel_account_id = $2`, [tenantId, channelAccountId]);
        if (!a) return { status: 'NOT_FOUND' as const };
        // Шаг 62 (ревью шага 61, находка 3): состояние решает страж базы — после проверки роли, как хранилище в памяти
        await tx.query(
          `INSERT INTO tenant_data.channel_quantity_writes_confirmation (tenant_id, channel_account_id, typed_confirmation, confirmed_by_membership_id) VALUES ($1, $2, $3, $4)`,
          [tenantId, channelAccountId, typedConfirmation, actor.membershipId]);
        return { status: 'CONFIRMED' as const };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      const message = String((error as Error).message ?? '');
      if (/only the owner (or a manager )?confirms/.test(message)) return { status: 'NOT_OWNER' };
      if (/are already confirmed/.test(message)) return { status: 'ALREADY_CONFIRMED' };
      if (/does not name the channel account/.test(message)) return { status: 'CONFIRMATION_MISMATCH' };
      if (/answer first whether another tool/.test(message)) return { status: 'ANSWER_FIRST' };
      // Шаг 62: запрет двух писателей держит страж аккаунта на итоговой строке — его отказ и есть «остатки ведёт другой инструмент»
      if (/another tool managing stock would make two writers/.test(message)) return { status: 'OTHER_TOOL_MANAGES_STOCK' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Шаг 61 [Р-202]: отзыв подтверждения — строка REVOKE того же журнала; кто и чем отзывает, проверяет база, она же в той же транзакции
   * выключает синхронизацию и снимает неотправленные версии. Счётчики — до вставки, под той же транзакцией: показать продавцу, что снято
   */
  async revokeQuantityWrites(tenantId: string, channelAccountId: string, typedConfirmation: string, actor: StockActor): Promise<RevokeQuantityWritesResult> {
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rows: [a] } = await tx.query(`SELECT quantity_writes_confirmed FROM tenant_data.channel_account WHERE tenant_id = $1 AND channel_account_id = $2`, [tenantId, channelAccountId]);
        if (!a) return { status: 'NOT_FOUND' as const };
        // Шаг 62 (ревью шага 61, находка 3): «отзывать нечего» решает страж базы — после проверки роли, как хранилище в памяти
        /**
         * Ревью шага 61, находка 2: счётчики — под той же исключительной блокировкой аккаунта, что берёт страж журнала (захваты
         * диспетчера ждут её), а снятое — по самой строке отзыва в истории, а не прикидкой до вставки
         */
        /**
         * Шаг 63 (ревью шага 62, находка 5): блокировку и счётчики берёт только владелец — иначе отказ «не владелец» держал бы захваты
         * диспетчера этого аккаунта на время отказа. Решает по-прежнему страж базы: роль здесь лишь говорит, стоит ли брать блокировку
         */
        // Шаг 64 (ревью шага 63, находка 5): только действующее членство — как в формуле стража базы
        const { rows: [member] } = await tx.query(`SELECT role FROM tenant_data.membership WHERE tenant_id = $1 AND membership_id = $2 AND status = 'ACTIVE'`, [tenantId, actor.membershipId]);
        // Шаг 98 [Р-222]: отзывает владелец или менеджер — блокировку и счётчики берут оба
        const owner = member?.role === 'OWNER' || member?.role === 'MANAGER';
        if (owner) await tx.query(`SELECT pg_advisory_xact_lock(202, hashtext($1::text))`, [channelAccountId]);
        const { rows: [c] } = owner ? await tx.query(
          `SELECT (SELECT count(*) FROM tenant_data.write_scope WHERE tenant_id = $1 AND channel_account_id = $2 AND field = 'QUANTITY' AND quantity_sync_enabled)::int AS scopes,
                  (SELECT count(*) FROM tenant_data.channel_write w JOIN tenant_data.write_scope ws ON ws.tenant_id = w.tenant_id AND ws.write_scope_id = w.write_scope_id
                    WHERE w.tenant_id = $1 AND ws.channel_account_id = $2 AND w.field = 'QUANTITY' AND w.status IN ('DISPATCHED', 'ACCEPTED'))::int AS in_flight`,
          [tenantId, channelAccountId]) : { rows: [{ scopes: 0, in_flight: 0 }] };
        const { rows: [r] } = await tx.query(
          `INSERT INTO tenant_data.channel_quantity_writes_confirmation (tenant_id, channel_account_id, typed_confirmation, confirmed_by_membership_id, action)
           VALUES ($1, $2, $3, $4, 'REVOKE') RETURNING confirmation_id`,
          [tenantId, channelAccountId, typedConfirmation, actor.membershipId]);
        const { rows: [d] } = await tx.query(
          `SELECT count(*)::int AS n FROM tenant_data.channel_write_history
            WHERE tenant_id = $1 AND end_reason = 'QUANTITY_WRITES_REVOKED' AND end_params->>'confirmationId' = $2::text`, [tenantId, r.confirmation_id]);
        return { status: 'REVOKED' as const, disabledScopes: Number(c.scopes), discardedWrites: Number(d.n), inFlightWrites: Number(c.in_flight) };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      const message = String((error as Error).message ?? '');
      if (/only the owner (or a manager )?confirms or revokes/.test(message)) return { status: 'NOT_OWNER' };
      if (/does not name the channel account/.test(message)) return { status: 'CONFIRMATION_MISMATCH' };
      if (/nothing to revoke/.test(message)) return { status: 'NOT_CONFIRMED' };
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /** Шаг 59 [Р-199]: возвраты тенанта — ждущие решения первыми */
  async listReturns(tenantId: string, limit: number): Promise<OrderReturnRow[]> {
    return inTenant(this.options.adminPool, tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT o.order_return_id, o.product_id, p.sku, o.channel, o.channel_order_line_ref, o.quantity, o.source_mode, o.status, o.reported_at, o.decided_at, o.note
           FROM channel_data.order_return o JOIN tenant_data.product p ON p.tenant_id = o.tenant_id AND p.product_id = o.product_id
          WHERE o.tenant_id = $1
          ORDER BY (o.status = 'PENDING') DESC, o.reported_at DESC LIMIT $2`, [tenantId, Math.max(1, Math.min(limit, 500))]);
      const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)) as Instant;
      return rows.map((r) => ({
        orderReturnId: String(r.order_return_id), productId: String(r.product_id), sku: String(r.sku), channel: String(r.channel),
        channelOrderLineRef: String(r.channel_order_line_ref), quantity: Number(r.quantity), sourceMode: String(r.source_mode),
        status: r.status as OrderReturnRow['status'], reportedAt: iso(r.reported_at), decidedAt: r.decided_at ? iso(r.decided_at) : null, note: (r.note as string | null) ?? null,
      }));
    });
  }

  /**
   * Шаг 59 [Р-199]: «принять на склад» — движение RETURN во внутренний пул возврата на его количество, с автором; «не принимать» — только
   * решение. Одна транзакция: движение без решения или решение без движения база не примет (страж 0156). Права — MANAGE_CATALOG у базы
   */
  async decideReturn(tenantId: string, orderReturnId: string, decision: { accept: boolean; note: string | null }, actor: StockActor): Promise<DecideReturnOutcome> {
    // Не идентификатор — не найдено, а не 22P02 из базы (консоль проверяет и сама; хранилище не полагается на вызывающего)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderReturnId)) return { status: 'NOT_FOUND' };
    try {
      return await inTenant(this.options.adminPool, tenantId, async (tx) => {
        const { rows: [r] } = await tx.query(
          `SELECT status, stock_pool_id, quantity, product_id FROM channel_data.order_return WHERE tenant_id = $1 AND order_return_id = $2 FOR UPDATE`, [tenantId, orderReturnId]);
        if (!r) return { status: 'NOT_FOUND' as const };
        if (r.status !== 'PENDING') return { status: 'NOT_PENDING' as const };
        let movement: string | null = null;
        if (decision.accept) {
          const { rows: [m] } = await tx.query(
            `INSERT INTO tenant_data.stock_movement (tenant_id, stock_pool_id, delta, reason, created_by_membership_id, occurred_at)
             VALUES ($1, $2, $3, 'RETURN', $4, now()) RETURNING stock_movement_id`, [tenantId, r.stock_pool_id, r.quantity, actor.membershipId]);
          movement = String(m!.stock_movement_id);
        }
        await tx.query(
          `UPDATE channel_data.order_return SET status = $3, stock_movement_id = $4, decided_by_membership_id = $5, decided_at = now(), note = $6
            WHERE tenant_id = $1 AND order_return_id = $2`,
          [tenantId, orderReturnId, decision.accept ? 'ACCEPTED' : 'DISMISSED', movement, actor.membershipId, decision.note?.slice(0, 500) ?? null]);
        return { status: 'DECIDED' as const, productId: String(r.product_id), accepted: decision.accept };
      }, actor.userId, { mfa: actor.mfa });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return { status: 'FORBIDDEN' };
      throw error;
    }
  }

  /**
   * Шаг 59 [Р-200]: источники Inbound API, молчащие сутки после подтверждения отгруженного заказа, — вычитание отгруженного держится, но
   * о том, что источник не прислал остаток, продавец должен узнать. Отметка ставится на резервацию: WARNING один раз, а не каждые 5 минут.
   * Время — часы базы, как у `confirmed_at`
   */
  async markSilentInboundSources(tenantId: string): Promise<Array<{ stockSourceId: string; reservations: number; oldestConfirmedAt: Instant }>> {
    return inTenant(this.options.stockPool, tenantId, async (tx) => {
      const { rows } = await tx.query(
        `WITH marked AS (
           UPDATE channel_data.reservation r SET source_silence_alerted_at = now()
            WHERE r.tenant_id = $1 AND r.status = 'CONSUMED' AND r.source_mode = 'INBOUND_API' AND r.source_silence_alerted_at IS NULL
              AND r.confirmed_at < now() - interval '24 hours'
              AND NOT EXISTS (SELECT 1 FROM tenant_data.stock_pool sp WHERE sp.tenant_id = r.tenant_id AND sp.stock_pool_id = r.stock_pool_id AND sp.source_as_of > r.confirmed_at)
           RETURNING r.stock_pool_id, r.confirmed_at)
         SELECT p.stock_source_id, count(*)::int AS reservations, min(m.confirmed_at) AS oldest
           FROM marked m JOIN tenant_data.stock_pool p ON p.tenant_id = $1 AND p.stock_pool_id = m.stock_pool_id
          GROUP BY p.stock_source_id`, [tenantId]);
      return rows.map((r) => ({ stockSourceId: String(r.stock_source_id), reservations: Number(r.reservations),
        oldestConfirmedAt: (r.oldest instanceof Date ? r.oldest.toISOString() : String(r.oldest)) as Instant }));
    });
  }

  async recordOrderLines(tenantId: string, channelAccountId: string, lines: readonly OrderLine[], now: Instant): Promise<OrderLinesOutcome> {
    return inTenant(this.options.stockPool, tenantId, async (tx) => {
      const out: OrderLinesOutcome = { created: 0, consumed: 0, released: 0, unknownOffers: 0, awaitingConfirmation: 0, returns: 0, productIds: [] };
      const touched = new Set<string>();
      for (const line of lines) {
        const id = line.identity;
        const { rows: [offer] } = await tx.query(
          `SELECT om.product_id, om.channel FROM tenant_data.offer_mapping om
            WHERE om.tenant_id = $1 AND om.channel_account_id = $2 AND om.status = 'ACTIVE'
              AND (($3::text IS NOT NULL AND om.external_offer_id = $3) OR ($4::text IS NOT NULL AND om.external_sku = $4) OR ($5::text IS NOT NULL AND om.external_unit_id = $5))
            LIMIT 1`, [tenantId, channelAccountId, id.externalOfferId ?? null, id.externalSku ?? null, id.externalUnitId ?? null]);
        if (!offer) { out.unknownOffers += 1; continue; }
        touched.add(offer.product_id); // шаг 57: пересчёт — у всех сопоставленных строк, см. OrderLinesOutcome.productIds
        const { rows: [existing] } = await tx.query(
          `SELECT reservation_id, status, stock_pool_id FROM channel_data.reservation WHERE tenant_id = $1 AND channel_account_id = $2 AND channel_order_line_ref = $3 AND product_id = $4`,
          [tenantId, channelAccountId, line.externalOrderLineRef, offer.product_id]);
        if (!existing) {
          if (line.status === 'CANCELLED' || line.status === 'RETURNED') continue;
          // Пул товара с наибольшим остатком; товар без пула резервировать негде — строка ждёт остатка
          const { rows: [pool] } = await tx.query(`SELECT stock_pool_id, source_mode, stock_source_id FROM tenant_data.stock_pool WHERE tenant_id = $1 AND product_id = $2 ORDER BY on_hand DESC LIMIT 1`, [tenantId, offer.product_id]);
          if (!pool) { out.unknownOffers += 1; continue; }
          const { rows: [r] } = await tx.query(
            `INSERT INTO channel_data.reservation (tenant_id, stock_pool_id, source_mode, product_id, quantity, channel_account_id, channel, channel_order_ref, channel_order_line_ref, order_created_at, managed_listing, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, 'CREATED') RETURNING reservation_id`,
            [tenantId, pool.stock_pool_id, pool.source_mode, offer.product_id, line.quantity, channelAccountId, offer.channel, line.externalOrderRef, line.externalOrderLineRef, line.orderedAt]);
          out.created += 1; touched.add(offer.product_id);
          /**
           * Р-25: подтверждает источник. У внутреннего пула источник — мы сами: резервация подтверждается сразу, тем же
           * источником; у Inbound API её подтвердит вызов `confirm_reservations_by_source` с номером заказа.
           */
          if (pool.source_mode === 'INTERNAL_POOL') {
            await tx.query(`UPDATE channel_data.reservation SET status = 'CONFIRMED_BY_SOURCE', confirmed_at = now(), confirmed_by_stock_source_id = $3, confirmed_external_order_ref = $4 WHERE tenant_id = $1 AND reservation_id = $2`,
              [tenantId, r!.reservation_id, pool.stock_source_id, line.externalOrderRef]);
          }
          // Отгрузка по только что созданной резервации: списать пул можно лишь после подтверждения источником [Р-25]
          if (line.status === 'SHIPPED') {
            if (pool.source_mode === 'INTERNAL_POOL') await this.consume(tx, tenantId, r!.reservation_id, out, offer.product_id, touched);
            else await this.reportShipped(tx, tenantId, r!.reservation_id, out);
          }
          continue;
        }
        /**
         * Шаг 59 [Р-199]: «возвращено» по отгруженной резервации — строка возврата: у внутреннего пула её ставит на полку человек, у
         * источника Inbound API — только сведения. Возврат, пришедший раньше отгрузки (опрос не застал `sent`), сначала закрывает отгрузку:
         * раньше такая строка не делала ничего, и резервация висела до алерта Р-30 (найдено разбором каналов шага 59)
         */
        if (line.status === 'RETURNED') {
          if (existing.status === 'RELEASED') continue;
          if (existing.status === 'CONFIRMED_BY_SOURCE') await this.consume(tx, tenantId, existing.reservation_id, out, offer.product_id, touched);
          else if (existing.status === 'CREATED') await this.reportShipped(tx, tenantId, existing.reservation_id, out);
          const { rowCount } = await tx.query(
            `INSERT INTO channel_data.order_return (tenant_id, reservation_id, product_id, stock_pool_id, source_mode, quantity, channel, channel_order_line_ref, status)
             SELECT r.tenant_id, r.reservation_id, r.product_id, r.stock_pool_id, r.source_mode, r.quantity, r.channel, r.channel_order_line_ref,
                    CASE WHEN r.source_mode = 'INTERNAL_POOL' THEN 'PENDING' ELSE 'INFO_ONLY' END
               FROM channel_data.reservation r WHERE r.tenant_id = $1 AND r.reservation_id = $2
             ON CONFLICT (tenant_id, reservation_id) DO NOTHING`, [tenantId, existing.reservation_id]);
          out.returns += rowCount ?? 0;
          continue;
        }
        if (existing.status === 'CONSUMED' || existing.status === 'RELEASED') continue;
        if (line.status === 'SHIPPED' && existing.status === 'CONFIRMED_BY_SOURCE') await this.consume(tx, tenantId, existing.reservation_id, out, offer.product_id, touched);
        // Р-157: отгружено, но источник заказ ещё не подтвердил — факт отгрузки ЗАПОМИНАЕТСЯ, иначе подтверждение
        // придёт позже и закрывать будет нечего (находка 7 ревью шага 36)
        else if (line.status === 'SHIPPED') await this.reportShipped(tx, tenantId, existing.reservation_id, out);
        else if (line.status === 'CANCELLED') {
          await tx.query(`UPDATE channel_data.reservation SET status = 'RELEASED', released_at = now(), release_reason = 'ORDER_CANCELLED' WHERE tenant_id = $1 AND reservation_id = $2`, [tenantId, existing.reservation_id]);
          out.released += 1; touched.add(offer.product_id);
        }
      }
      out.productIds = [...touched];
      return out;
    });
  }

  /**
   * Канал сообщил об отгрузке по резервации, которую источник ещё не подтвердил [Р-157]. Пул списать нельзя — остаток
   * источника не наш [Р-6], — но факт запоминается: подтверждение закроет такую резервацию сразу (0122).
   */
  private async reportShipped(tx: Tx, tenantId: string, reservationId: string, out: OrderLinesOutcome): Promise<void> {
    await tx.query(
      `UPDATE channel_data.reservation SET shipped_reported_at = coalesce(shipped_reported_at, now())
        WHERE tenant_id = $1 AND reservation_id = $2 AND status IN ('CREATED', 'CONFIRMED_BY_SOURCE')`, [tenantId, reservationId]);
    out.awaitingConfirmation += 1;
  }

  /** Отгрузка: CONSUMED; движение ORDER_SHIPPED во внутреннем пуле вставляет триггер базы (0020), а не код */
  private async consume(tx: Tx, tenantId: string, reservationId: string, out: OrderLinesOutcome, productId: string, touched: Set<string>): Promise<void> {
    await tx.query(`UPDATE channel_data.reservation SET status = 'CONSUMED', consumed_at = now() WHERE tenant_id = $1 AND reservation_id = $2`, [tenantId, reservationId]);
    out.consumed += 1; touched.add(productId);
  }

  private static readonly CHANNEL_ROWS_SQL = `
    SELECT t.*, ca.channel,
           (SELECT array_agg(DISTINCT om.marketplace ORDER BY om.marketplace) FROM tenant_data.offer_mapping om WHERE om.tenant_id = $1 AND om.quantity_write_scope_id = t.write_scope_id) AS marketplaces,
           cap.requires_side_effects_ack, cap.side_effects, ws.side_effects_ack_at,
           lw.quantity AS sent_quantity, lw.status AS sent_status, lw.at AS sent_at, lw.version AS sent_version, lw.last_error_code AS sent_error,
           coalesce(${'__DIVERGED__'}, false) AS diverged,
           ap.quantity AS confirmed_quantity, ap.accepted_at AS confirmed_at, ap.confirmed_by_own_record AS confirmed_own_record
      FROM (${'__TARGETS__'}) t
      JOIN tenant_data.write_scope ws ON ws.tenant_id = $1 AND ws.write_scope_id = t.write_scope_id
      JOIN tenant_data.channel_account ca ON ca.tenant_id = $1 AND ca.channel_account_id = t.channel_account_id
      JOIN platform.channel_capability cap ON cap.capability_id = ws.capability_id AND cap.version = ws.capability_version
      LEFT JOIN LATERAL (${'__LAST_WRITE__'}) lw ON true
      LEFT JOIN LATERAL (
        SELECT h.quantity, h.accepted_at, h.confirmed_by_own_record FROM tenant_data.channel_write_history h
         WHERE h.tenant_id = $1 AND h.write_scope_id = t.write_scope_id AND h.field = 'QUANTITY' AND h.final_status = 'APPLIED'
         ORDER BY h.version DESC LIMIT 1) ap ON true`;

  /**
   * ПОСЛЕДНЯЯ запись остатка единицы: в полёте и завершённые в одном порядке версий. Один текст на все три места, где
   * расхождение показывается (бейдж строки, список, счётчик сводки), — иначе они разойдутся [находка 11 ревью шага 35].
   */
  private static readonly LAST_WRITE_SQL = `
        SELECT u.quantity, u.status, u.at, u.version, u.last_error_code, u.finished FROM (
          SELECT w.quantity, w.status, coalesce(w.accepted_at, w.dispatched_at, w.created_at) AS at, w.version, w.last_error_code, false AS finished
            FROM tenant_data.channel_write w WHERE w.tenant_id = $1 AND w.write_scope_id = t.write_scope_id AND w.field = 'QUANTITY'
          UNION ALL
          SELECT h.quantity, h.final_status, coalesce(h.accepted_at, h.dispatched_at, h.created_at), h.version, h.last_error_code, true
            FROM tenant_data.channel_write_history h WHERE h.tenant_id = $1 AND h.write_scope_id = t.write_scope_id AND h.field = 'QUANTITY'
        ) u ORDER BY u.version DESC LIMIT 1`;

  /**
   * ОДНО определение расхождения: последняя запись единицы ЗАВЕРШЕНА не применением и не вытеснением, и повтора уже нет
   * (записи в полёте у единицы не осталось — пока она есть, продавцу показывают ход, а не расхождение). Считается в SQL,
   * как и публикуемое количество; в памяти то же правило — `InMemoryStockStore.channelRow`.
   */
  /**
   * Шаг 64 (проход консоли глазами клиента): удержанная тенью запись — не расхождение. В канал она не уходила, и «канал показывает
   * другое» было бы неправдой: экран демо в тени красил каждую строку с заказом в «DIVERGED», а сводка при этом говорила «расхождений 0»
   * (кандидаты сводки — только отправленные версии). Определение одно для строки, списка и сводки
   */
  private static readonly DIVERGED_SQL = `lw.finished AND lw.status NOT IN ('APPLIED', 'SUPERSEDED', 'SHADOW_HELD')
    AND NOT EXISTS (SELECT 1 FROM tenant_data.channel_write w WHERE w.tenant_id = $1 AND w.write_scope_id = t.write_scope_id AND w.field = 'QUANTITY')`;

  /**
   * Кандидаты в расхождение — по водяным знакам единицы (одна таблица, без подробностей): на каталоге целевого клиента
   * подробности по всем 10 000 единицам стоили 5,7 с при пустом результате [Р-154]. Окончательное решение — всё равно
   * `DIVERGED_SQL`: кандидат, у которого расхождения нет, из списка и из счёта выпадает.
   */
  private static readonly DIVERGENCE_CANDIDATES_SQL = `
    SELECT ss.write_scope_id FROM tenant_data.write_scope_sync_state ss
      JOIN tenant_data.write_scope s ON s.tenant_id = ss.tenant_id AND s.write_scope_id = ss.write_scope_id AND s.field = 'QUANTITY' AND s.status <> 'RETIRED'
     WHERE ss.tenant_id = $1 AND ss.latest_version_dispatched > 0 AND ss.latest_version_applied < ss.latest_version_dispatched
       AND NOT EXISTS (SELECT 1 FROM tenant_data.channel_write w WHERE w.tenant_id = ss.tenant_id AND w.write_scope_id = ss.write_scope_id)`;

  /**
   * Шаг 159 (#26): товары, требующие внимания, — правило `stockNeedsAttention` (stock-sync) запросом: три причины одним множеством.
   * Расхождение — по последней записи КАЖДОЙ единицы количества тем же `DIVERGED_SQL`, что бейдж строки (не по кандидатам списка: строка
   * говорит о единице, а не о сводке); остаток у канала — наблюдение предложения CHANNEL; порог выставления — `belowMinimumToList`
   */
  private static readonly ATTENTION_SQL = `
    SELECT ws.product_id FROM tenant_data.write_scope ws
      CROSS JOIN LATERAL (SELECT ws.write_scope_id) t
      JOIN LATERAL (${PgStockStore.LAST_WRITE_SQL}) lw ON true
     WHERE ws.tenant_id = $1 AND ws.field = 'QUANTITY' AND ws.status <> 'RETIRED' AND ${PgStockStore.DIVERGED_SQL}
    UNION
    SELECT om.product_id FROM tenant_data.offer_mapping om
      JOIN channel_data.channel_quantity_current o ON o.tenant_id = om.tenant_id AND o.offer_mapping_id = om.offer_mapping_id
     WHERE om.tenant_id = $1 AND om.fulfillment = 'CHANNEL' AND om.status <> 'ENDED'
    UNION
    SELECT s.product_id FROM tenant_data.write_scope s
      JOIN (SELECT DISTINCT ON (a.channel_account_id) a.channel_account_id, a.buffer_units, a.max_quantity, a.min_quantity_to_list
              FROM tenant_data.stock_allocation a WHERE a.tenant_id = $1 AND a.scope_type = 'CHANNEL_ACCOUNT' ORDER BY a.channel_account_id, a.version DESC) al
        ON al.channel_account_id = s.channel_account_id
      CROSS JOIN LATERAL (SELECT greatest(
          coalesce((SELECT sum(sp.on_hand) FROM tenant_data.stock_pool sp ${PgStockStore.activeSource('sp')} WHERE sp.tenant_id = s.tenant_id AND sp.product_id = s.product_id), 0)
        - coalesce((SELECT sum(r.quantity) FROM channel_data.reservation r WHERE r.tenant_id = s.tenant_id AND r.product_id = s.product_id AND ${PgStockStore.RESERVED_SQL}), 0), 0) AS available) av
     WHERE s.tenant_id = $1 AND s.field = 'QUANTITY' AND s.status <> 'RETIRED' AND s.quantity_sync_enabled AND al.min_quantity_to_list > 0
       AND least(coalesce(al.max_quantity, 2147483647), greatest(av.available - al.buffer_units, 0)) BETWEEN 1 AND al.min_quantity_to_list - 1`;

  /** Счёт расхождений для сводки экрана: те же кандидаты и то же правило, что у списка */
  private static divergedCountSql(): string {
    return `(SELECT count(*) FROM (${PgStockStore.DIVERGENCE_CANDIDATES_SQL}) t
               JOIN LATERAL (${PgStockStore.LAST_WRITE_SQL}) lw ON true
              WHERE ${PgStockStore.DIVERGED_SQL})::int`;
  }

  private static channelRowsSql(): string {
    return PgStockStore.CHANNEL_ROWS_SQL.replace('__DIVERGED__', PgStockStore.DIVERGED_SQL).replace('__LAST_WRITE__', PgStockStore.LAST_WRITE_SQL);
  }

  private channelRow(r: Row): StockChannelRow {
    const allocation = { bufferUnits: Number(r.buffer_units ?? 0), maxQuantity: r.max_quantity === null || r.max_quantity === undefined ? null : Number(r.max_quantity), minQuantityToList: Number(r.min_quantity_to_list ?? 0) };
    const diverged = r.diverged === true;
    return {
      writeScopeId: r.write_scope_id, channelAccountId: r.channel_account_id, channel: r.channel, marketplaces: (r.marketplaces ?? []) as string[],
      syncEnabled: r.quantity_sync_enabled === true,
      published: r.on_hand === null || r.on_hand === undefined ? null : publishedQuantity(availableOf(Number(r.on_hand), Number(r.reserved)), allocation),
      // Шаг 138 (INV-01): настройки аккаунта, по которым посчитано число, — у строки, чтобы экран показал расчёт
      allocation: r.buffer_units === null || r.buffer_units === undefined ? null : allocation,
      sent: r.sent_quantity === null || r.sent_quantity === undefined ? null : { quantity: Number(r.sent_quantity), status: r.sent_status, at: iso(r.sent_at), version: Number(r.sent_version) },
      confirmed: r.confirmed_quantity === null || r.confirmed_quantity === undefined ? null
        : { quantity: Number(r.confirmed_quantity), at: iso(r.confirmed_at), ...(r.confirmed_own_record === true ? { ownRecordOnly: true } : {}) },
      divergence: diverged ? { status: r.sent_status, since: iso(r.sent_at), errorCode: r.sent_error ?? null } : null,
      sideEffects: { requiresAck: r.requires_side_effects_ack === true, acknowledged: r.side_effects_ack_at !== null && r.side_effects_ack_at !== undefined, text: r.side_effects ?? null },
    };
  }

  async stockPage(tenantId: string, query: StockPageQuery): Promise<StockPage> {
    return inTenant(this.options.adminPool, tenantId, async (tx) => {
      /**
       * Страница товаров — по каталогу (единицы записи цены и остатка — предложения), итог и сводка — агрегатом [Р-154]. Шаг 69 (K8):
       * поиск — часть названия или SKU без учёта регистра (`%` и `_` продавца — буквы, а не шаблон), фильтр — товары с открытыми
       * резервациями по тому же правилу, что у счёта доступного. Индекса под поиск нет намеренно: подстрока по одному тенанту — проход
       * его товаров (50 000 строк — доли секунды), а btree подстроку не ищет
       */
      const search = query.search?.trim() ? query.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`) : null;
      /**
       * Шаг 159 (#26): канал — у товара действующее предложение этого канала (как `offerChannels` строки); «требует внимания» — правило
       * `stockNeedsAttention` (stock-sync) одним множеством товаров: расхождение по последней записи единицы количества (тот же `DIVERGED_SQL`,
       * что у бейджа строки), остаток у канала (наблюдение предложения CHANNEL, как `channelManaged`) и «есть что опубликовать, но меньше порога
       * выставления» (`belowMinimumToList`). Подзапрос множества не зависит от строки — считается один раз на запрос
       */
      const matches = `p.tenant_id = $1
             AND ($2::text IS NULL OR p.sku ILIKE '%' || $2 || '%' OR p.title ILIKE '%' || $2 || '%')
             AND (NOT $3::boolean OR EXISTS (SELECT 1 FROM channel_data.reservation r WHERE r.tenant_id = p.tenant_id AND r.product_id = p.product_id AND ${PgStockStore.RESERVED_SQL}))
             AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM tenant_data.offer_mapping om JOIN tenant_data.channel_account ca ON ca.tenant_id = om.tenant_id AND ca.channel_account_id = om.channel_account_id
                                               WHERE om.tenant_id = p.tenant_id AND om.product_id = p.product_id AND om.status <> 'ENDED' AND ca.channel = $4))
             AND (NOT $5::boolean OR p.product_id IN (${PgStockStore.ATTENTION_SQL}))`;
      const filter = [tenantId, search, query.withReservations === true, query.channel ?? null, query.attention === true];
      /**
       * Шаг 166 (решение владельца по #26): «по публикуемому» — только внутри выбранного канала, правилом `compareStockRows`: число
       * единственной включённой единицы количества этого канала (`publishedQuantity`: буфер, потолок, порог аккаунта; без строки настроек —
       * нули, как `channelRow`), нет её или их несколько — NULL, такие товары после. Без канала — отказ: число принадлежит каналу
       */
      if (query.sort === 'TO_PUBLISH' && !query.channel) throw new Error(TO_PUBLISH_NEEDS_CHANNEL);
      const toPublish = query.sort !== 'TO_PUBLISH' ? 'NULL::int' : `(
        -- Шаг 223: остаток неизвестен (NULL) — числа нет: GREATEST пропускает NULL и дал бы ноль
        SELECT CASE WHEN count(*) = 1 AND q.on_hand IS NOT NULL THEN min(CASE
                 WHEN least(greatest(0, greatest(0, q.on_hand - q.reserved) - coalesce(al.buffer_units, 0)), coalesce(al.max_quantity, 2147483647)) < coalesce(al.min_quantity_to_list, 0) THEN 0
                 ELSE least(greatest(0, greatest(0, q.on_hand - q.reserved) - coalesce(al.buffer_units, 0)), coalesce(al.max_quantity, 2147483647)) END) END
          FROM tenant_data.write_scope s
          JOIN tenant_data.channel_account ca ON ca.tenant_id = s.tenant_id AND ca.channel_account_id = s.channel_account_id
          LEFT JOIN LATERAL (SELECT a.buffer_units, a.max_quantity, a.min_quantity_to_list FROM tenant_data.stock_allocation a
                              WHERE a.tenant_id = s.tenant_id AND a.scope_type = 'CHANNEL_ACCOUNT' AND a.channel_account_id = s.channel_account_id
                              ORDER BY a.version DESC LIMIT 1) al ON true
         WHERE s.tenant_id = $1 AND s.product_id = q.product_id AND s.field = 'QUANTITY' AND s.status <> 'RETIRED' AND s.quantity_sync_enabled AND ca.channel = $4)`;
      // Шаг 223: товар, о котором источник молчит, — после товаров с посчитанным нулём (`compareStockRows`)
      const byAvailable = '(z.on_hand IS NULL), greatest(z.on_hand - z.reserved, 0) DESC';
      const order = query.sort === 'RESERVED' ? `z.reserved DESC, ${byAvailable}`
        : query.sort === 'TO_PUBLISH' ? `(z.to_publish IS NULL), z.to_publish DESC, ${byAvailable}, z.reserved DESC`
        : `${byAvailable}, z.reserved DESC`;
      /**
       * Шаг 84.1: сначала товары, которые есть чем продавать, — по убыванию доступного, при равенстве — по резервам, затем по SKU; нули —
       * вниз (у демо прежний порядок по SKU ставил наверх товары США без остатка, и экран открывался строками нулей). Остаток и резервы —
       * коррелированными подзапросами по индексам товара, как прежде: план не зависит от свежести статистики (шаг 67)
       */
      const { rows: products } = await tx.query(
        `SELECT z.* FROM (SELECT q.*, ${toPublish} AS to_publish FROM (
           SELECT p.product_id, p.sku, p.title, p.color, p.gtin,
                  (SELECT sum(sp.on_hand) FROM tenant_data.stock_pool sp ${PgStockStore.activeSource('sp')} WHERE sp.tenant_id = p.tenant_id AND sp.product_id = p.product_id)::int AS on_hand,
                  coalesce((SELECT sum(r.quantity) FROM channel_data.reservation r WHERE r.tenant_id = p.tenant_id AND r.product_id = p.product_id AND ${PgStockStore.RESERVED_SQL}), 0)::int AS reserved
             FROM tenant_data.product p WHERE ${matches}) q) z
          ORDER BY ${order}, z.sku, z.product_id
          LIMIT $6 OFFSET $7`, [...filter, query.limit, query.offset]);
      const filtered = search !== null || query.withReservations === true || (query.channel ?? null) !== null || query.attention === true;
      const { rows: [matched] } = filtered
        ? await tx.query(`SELECT count(*)::int AS n FROM tenant_data.product p WHERE ${matches}`, filter)
        : { rows: [null] };
      const ids = products.map((p) => p.product_id as string);
      const { rows: channels } = ids.length === 0 ? { rows: [] as Row[] } : await tx.query(
        PgStockStore.channelRowsSql().replace('__TARGETS__', `${PgStockStore.TARGETS_SQL} AND s.product_id = ANY($2::uuid[])`) + ' ORDER BY ca.channel, t.write_scope_id', [tenantId, ids]);
      const byProduct = new Map<string, StockChannelRow[]>();
      for (const c of channels) byProduct.set(c.product_id, [...(byProduct.get(c.product_id) ?? []), this.channelRow(c)]);
      // Шаг 52: количество, которым управляет канал (FBA), — последнее наблюдение каждого предложения CHANNEL товара, только чтение
      const { rows: managed } = ids.length === 0 ? { rows: [] as Row[] } : await tx.query(
        `SELECT om.product_id, om.channel, om.marketplace, o.quantity, o.observed_at
           FROM tenant_data.offer_mapping om
           -- Р-196: проекция текущего значения предложения (0146)
           JOIN channel_data.channel_quantity_current o ON o.tenant_id = om.tenant_id AND o.offer_mapping_id = om.offer_mapping_id
          WHERE om.tenant_id = $1 AND om.product_id = ANY($2::uuid[]) AND om.fulfillment = 'CHANNEL' AND om.status <> 'ENDED'
          ORDER BY om.channel, om.marketplace`, [tenantId, ids]);
      // Шаг 159 (#26): каналы действующих предложений товара — фильтр «канал» экрана и правило равенства с ним
      const { rows: offerChannels } = ids.length === 0 ? { rows: [] as Row[] } : await tx.query(
        `SELECT DISTINCT om.product_id, ca.channel FROM tenant_data.offer_mapping om
           JOIN tenant_data.channel_account ca ON ca.tenant_id = om.tenant_id AND ca.channel_account_id = om.channel_account_id
          WHERE om.tenant_id = $1 AND om.product_id = ANY($2::uuid[]) AND om.status <> 'ENDED' ORDER BY ca.channel`, [tenantId, ids]);
      const channelsOf = new Map<string, string[]>();
      for (const c of offerChannels) channelsOf.set(c.product_id, [...(channelsOf.get(c.product_id) ?? []), c.channel as string]);
      const managedOf = new Map<string, NonNullable<StockRow['channelManaged']>>();
      for (const m of managed) managedOf.set(m.product_id, [...(managedOf.get(m.product_id) ?? []), { channel: m.channel, marketplace: m.marketplace, quantity: Number(m.quantity), observedAt: iso(m.observed_at) }]);
      const items: StockRow[] = products.map((p) => ({
        productId: p.product_id, sku: p.sku, title: p.title ?? null, color: p.color ?? null, gtin: p.gtin ?? null, onHand: p.on_hand === null ? null : Number(p.on_hand), reserved: Number(p.reserved), available: p.on_hand === null ? null : availableOf(Number(p.on_hand), Number(p.reserved)),
        channels: byProduct.get(p.product_id) ?? [],
        offerChannels: channelsOf.get(p.product_id) ?? [],
        ...(managedOf.has(p.product_id) ? { channelManaged: managedOf.get(p.product_id)! } : {}),
      }));
      const { rows: [s] } = await tx.query(
        `SELECT (SELECT count(*) FROM tenant_data.product p WHERE p.tenant_id = $1)::int AS products,
                (SELECT count(DISTINCT sp.product_id) FROM tenant_data.stock_pool sp ${PgStockStore.activeSource('sp')} WHERE sp.tenant_id = $1 AND sp.on_hand > 0)::int AS with_stock,
                (SELECT count(*) FROM tenant_data.write_scope s WHERE s.tenant_id = $1 AND s.field = 'QUANTITY' AND s.status <> 'RETIRED' AND s.quantity_sync_enabled)::int AS synced,
                (SELECT count(*) FROM tenant_data.channel_write w WHERE w.tenant_id = $1 AND w.field = 'QUANTITY' AND w.status IN ('PENDING', 'DISPATCHED', 'ACCEPTED', 'FAILED', 'BLOCKED'))::int AS pending,
                (SELECT count(*) FROM channel_data.reservation r WHERE r.tenant_id = $1 AND r.status IN ('CREATED', 'CONFIRMED_BY_SOURCE'))::int AS open_reservations,
                -- Расхождение — ТО ЖЕ правило и те же кандидаты, что у списка расхождений
                ${PgStockStore.divergedCountSql()} AS diverged`,
        [tenantId]);
      return {
        items, total: matched ? Number(matched.n) : Number(s!.products),
        summary: { products: Number(s!.products), withStock: Number(s!.with_stock), synced: Number(s!.synced), pendingWrites: Number(s!.pending), diverged: Number(s!.diverged), openReservations: Number(s!.open_reservations) },
      };
    });
  }

  async stockDivergences(tenantId: string, limit: number): Promise<StockDivergenceRow[]> {
    return inTenant(this.options.adminPool, tenantId, async (tx) => {
      const { rows: candidates } = await tx.query(
        `${PgStockStore.DIVERGENCE_CANDIDATES_SQL} ORDER BY ss.updated_at DESC LIMIT $2`, [tenantId, limit]);
      if (candidates.length === 0) return [];
      const { rows } = await tx.query(
        PgStockStore.channelRowsSql().replace('__TARGETS__', `${PgStockStore.TARGETS_SQL} AND s.write_scope_id = ANY($2::uuid[])`) + ` ORDER BY lw.at DESC`,
        [tenantId, candidates.map((c) => c.write_scope_id)]);
      const { rows: skus } = await tx.query(`SELECT product_id, sku FROM tenant_data.product WHERE tenant_id = $1 AND product_id = ANY($2::uuid[])`, [tenantId, rows.map((r) => r.product_id)]);
      const skuOf = new Map(skus.map((s) => [s.product_id, s.sku as string]));
      return rows.map((r) => {
        const c = this.channelRow(r);
        return { writeScopeId: c.writeScopeId, productId: r.product_id, sku: skuOf.get(r.product_id) ?? '', channel: c.channel, marketplaces: c.marketplaces,
          sent: c.sent?.quantity ?? 0, confirmed: c.confirmed?.quantity ?? null, status: c.sent?.status ?? 'UNKNOWN', errorCode: c.divergence?.errorCode ?? null, since: c.sent?.at ?? systemClock.now() };
      });
    });
  }
}
