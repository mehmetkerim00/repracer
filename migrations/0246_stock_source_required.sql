-- 0246_stock_source_required.sql: «нет записи» — не ноль (шаг 223).
--
-- Зачем. Публикуемое количество — общий пул минус буфер [Р-6]. Если источник остатков о товаре ничего не прислал, остаток неизвестен, а не
-- ноль, и отправлять в канал нечего. Правило держит база. Найдено при обзоре экрана Inventory (D-13).
--
-- Что меняется. (1) Синхронизация количества включается только у тенанта с действующим источником остатков. (2) Запись количества создаётся
-- только по товару, у которого есть строка пула: её заводит лишь число, присланное источником (импорт файла, Inbound API); посчитанный
-- источником ноль — такая же строка, и он уходит в канал, как прежде. Уменьшение остатка известного товара не блокируется никогда
-- [инвариант 5]. Оба правила повторяет хранилище — своим ответом, до базы; здесь — на случай любого другого пути. (3) Последний рубеж —
-- отправка: перед КАЖДОЙ отправкой количества база спрашивает заново, назвал ли число действующий источник, — как пол цены [Р-83]. Запись,
-- созданная мимо правила (2) или дождавшаяся выключения источника, в канал не уходит; диспетчер завершает её `STOCK_FIGURE_MISSING`.
--
-- «Источник назвал число» — строка пула ДЕЙСТВУЮЩЕГО источника: число выключенного источника не считается числом.
--
-- Имена триггеров — порядок: отказ «запись количества не подтверждена владельцем» (a3, Р-202) раньше отказа «нет источника» (a4).

BEGIN;
SET ROLE repracer_owner;

CREATE FUNCTION tenant_data.write_scope_stock_source_required() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  -- Условие поля — отдельным ветвлением до подзапроса: роль каталога, создающая единицы ЦЕНЫ, прав на источники остатков не имеет, а общий
  -- план PL/pgSQL оставил бы подзапрос в одном выражении с условием (ловушка шагов 35, 61 и 155)
  IF NEW.field <> 'QUANTITY' OR NOT coalesce(NEW.quantity_sync_enabled, false) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.quantity_sync_enabled THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenant_data.stock_source s WHERE s.tenant_id = NEW.tenant_id AND s.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'the workspace has no active stock source: quantity sync is not switched on (step 223)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $fn$;

COMMENT ON FUNCTION tenant_data.write_scope_stock_source_required() IS
  'Шаг 223: синхронизация количества включается только у тенанта с действующим источником остатков — без него отправлять нечего';

CREATE TRIGGER a4_write_scope_stock_source_required BEFORE INSERT OR UPDATE OF quantity_sync_enabled ON tenant_data.write_scope
  FOR EACH ROW EXECUTE FUNCTION tenant_data.write_scope_stock_source_required();

-- ---------------------------------------------------------------- Число источника — при создании записи и перед каждой отправкой
RESET ROLE;
/**
 * Отправляет записи роль диспетчера, а остатков она не читает и читать не должна [Р-96]: вопрос «есть ли число» задаёт сама база функцией
 * узкой роли — по трём столбцам пула, источника и единицы, в пределах тенанта сессии. Исполнить функцию напрямую нельзя никому: она триггер
 */
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'repracer_stock_figure') THEN CREATE ROLE repracer_stock_figure NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA tenant_data, security TO repracer_stock_figure;
GRANT EXECUTE ON FUNCTION security.current_tenant_id() TO repracer_stock_figure;
GRANT SELECT (tenant_id, stock_source_id, product_id) ON tenant_data.stock_pool TO repracer_stock_figure;
GRANT SELECT (tenant_id, stock_source_id, status) ON tenant_data.stock_source TO repracer_stock_figure;
GRANT SELECT (tenant_id, write_scope_id, product_id) ON tenant_data.write_scope TO repracer_stock_figure;
CREATE POLICY stock_figure_read ON tenant_data.stock_pool FOR SELECT TO repracer_stock_figure USING (tenant_id = security.current_tenant_id());
CREATE POLICY stock_figure_read ON tenant_data.stock_source FOR SELECT TO repracer_stock_figure USING (tenant_id = security.current_tenant_id());
CREATE POLICY stock_figure_read ON tenant_data.write_scope FOR SELECT TO repracer_stock_figure USING (tenant_id = security.current_tenant_id());

CREATE FUNCTION tenant_data.channel_write_stock_figure_required() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  product uuid;
BEGIN
  IF NEW.field <> 'QUANTITY' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (NEW.status = 'DISPATCHED' AND OLD.status IS DISTINCT FROM 'DISPATCHED') THEN
    RETURN NEW;
  END IF;
  SELECT ws.product_id INTO product FROM tenant_data.write_scope ws
   WHERE ws.tenant_id = NEW.tenant_id AND ws.write_scope_id = NEW.write_scope_id;
  IF NOT EXISTS (SELECT 1 FROM tenant_data.stock_pool p
                   JOIN tenant_data.stock_source s ON s.tenant_id = p.tenant_id AND s.stock_source_id = p.stock_source_id AND s.status = 'ACTIVE'
                  WHERE p.tenant_id = NEW.tenant_id AND p.product_id = product) THEN
    RAISE EXCEPTION 'the stock source has no figure for product %: nothing is sent (step 223)', product USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $fn$;
ALTER FUNCTION tenant_data.channel_write_stock_figure_required() OWNER TO repracer_stock_figure;
REVOKE EXECUTE ON FUNCTION tenant_data.channel_write_stock_figure_required() FROM PUBLIC;
-- Владельцу схемы — чтобы завести триггер; срабатывание триггера прав вызывающего не требует
GRANT EXECUTE ON FUNCTION tenant_data.channel_write_stock_figure_required() TO repracer_owner;

COMMENT ON FUNCTION tenant_data.channel_write_stock_figure_required() IS
  'Шаг 223: запись количества — только по товару, о котором действующий источник остатков прислал число; проверяется при создании и перед каждой отправкой';

SET ROLE repracer_owner;
-- После стражей остановок, отзыва и закрытой базы (bb_…bf_): они называют себя сами
CREATE TRIGGER bg_channel_write_stock_figure_required BEFORE INSERT OR UPDATE OF status ON tenant_data.channel_write
  FOR EACH ROW EXECUTE FUNCTION tenant_data.channel_write_stock_figure_required();

-- ---------------------------------------------------------------- Причина завершения записи
ALTER TABLE tenant_data.channel_write DROP CONSTRAINT channel_write_end_reason_known;
ALTER TABLE tenant_data.channel_write
  ADD CONSTRAINT channel_write_end_reason_known CHECK (end_reason IS NULL OR end_reason = ANY (ARRAY[
    'WRITE_SUPERSEDED_BY_NEWER_VERSION', 'WRITE_NOT_ACCEPTED_BY_CHANNEL', 'WRITE_RETRIES_EXHAUSTED',
    'WRITE_BLOCKED_BY_BOUND_RECHECK', 'CHANNEL_HALTED', 'CHANNEL_DISTRUSTED', 'PRICING_STOPPED',
    'WRITE_PRICING_MODE_CHANGED', 'WRITE_EDIT_BUDGET_EXHAUSTED', 'WRITE_BUDGET_DAY_UNCONFIRMED',
    'WRITE_HELD_IN_SHADOW', 'QUANTITY_WRITES_REVOKED', 'WRITE_LIVE_WRITES_FORBIDDEN', 'WRITE_SUPERSEDED_BY_STOP', 'STOCK_FIGURE_MISSING']));

-- Реестры параметров причин (0099) — значением прежнего реестра плюс новая причина, как в 0160, 0224 и 0241
DO $do$
BEGIN
  EXECUTE format($f$CREATE OR REPLACE FUNCTION security.eternal_param_keys() RETURNS jsonb
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $b$ SELECT %L::jsonb $b$$f$,
    security.eternal_param_keys() || '{"STOCK_FIGURE_MISSING":["productId"]}'::jsonb);
  EXECUTE format($f$CREATE OR REPLACE FUNCTION security.eternal_param_kinds() RETURNS jsonb
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $b$ SELECT %L::jsonb $b$$f$,
    security.eternal_param_kinds() || '{"STOCK_FIGURE_MISSING":{"productId":{"k":"id"}}}'::jsonb);
END $do$;

RESET ROLE;
COMMIT;
