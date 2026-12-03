-- 0241_write_superseded_by_stop.sql: запись, ждавшая всю остановку, после снятия не уходит — цена решается заново (шаг 192, Р-258).
--
-- Зачем. Матрица C отчёта QA Мердана 2 декабря, п. 7, и строка отложенного шага 191: запись цены, поставленная в очередь ДО остановки,
-- под остановкой не уходит (страж отправки, Р-69), но если диспетчер её не трогал всю остановку — процесс стоял или впереди была запись
-- в полёте, — после снятия она уходила как есть: цена, решённая по данным до остановки, попадала в магазин после неё. Решение владельца
-- 2026-12-03 — не отложенное, до QA-B: такая запись не отправляется, она завершается своей причиной, а цена решается заново по свежим
-- данным обычным путём (пол, потолок, свежесть, комиссия, распродажа).
--
-- Что меняется.
-- 1. У трёх остановок — человеком (`price_stop`, Р-69), недоверия каналу (`channel_distrust`, Р-118) и системной (`pricing_halt`, Р-51) —
--    момент снятия ПО ЧАСАМ БАЗЫ (`release_recorded_at`). `released_at` приходит от процесса (консоль ставит часы мира, в демо они
--    виртуальные), а время создания записи — часы базы: сравнивать их нельзя. Момент ставит только триггер (`release_moment`): при
--    вставке — NULL (остановка создаётся действующей; снятая сразу — момент вставки), при снятии — now() транзакции снятия, иначе —
--    прежнее значение. Задать его руками нельзя: триггер перезаписывает любое присланное значение. У остановок, снятых до этой миграции,
--    момента нет — правило их не видит (до шага в бою записей не было, базы QA и пилота пересоздаются).
-- 2. Страж отправки `bf_channel_write_superseded_by_stop`: перед КАЖДОЙ отправкой цены (и порога цены канала) — как пол цены [Р-83] —
--    база ищет остановку, снятую ПОСЛЕ создания записи и покрывающую её единицу: остановку человеком (тенант, аккаунт, витрина),
--    недоверие каналу (аккаунт или витрина), системную остановку — только для цены из данных конкурентов (Р-51). Нашлась — отказ с
--    идентификатором остановки; диспетчер завершает запись `WRITE_SUPERSEDED_BY_STOP` (`DISCARDED_STALE`). Действующие остановки по-прежнему
--    называют свои стражи (`PRICING_STOPPED`, `CHANNEL_DISTRUSTED`, `CHANNEL_HALTED`): этот страж смотрит только на снятые и идёт после них.
--    Порядок по времени без гонки: запись, созданная транзакцией, начавшейся раньше снятия, отклоняется (момент снятия — начало его
--    транзакции); запись, вставленная, пока снятие не зафиксировано, остановку видит действующей и не создаётся вовсе.
-- 3. Запрос на переоценку (`floor_raise_request`, повод STOP_HELD) ставит база, когда запись цены завершена остановкой — действующей
--    (`PRICING_STOPPED`, `CHANNEL_DISTRUSTED`) или снятой (`WRITE_SUPERSEDED_BY_STOP`). Пока остановка действует, пересчёт по расписанию
--    единицу не берёт (FLOOR_RAISE_NOT_HELD); после снятия первый же заход решает цену заново. Системная остановка (Р-51) запроса не
--    ставит: она держит только цены из данных конкурентов, а их решает следующий снимок.
-- 4. Причина завершения записи `WRITE_SUPERSEDED_BY_STOP` — в перечне записи и в реестрах параметров причин (как 0224).

BEGIN;

SET ROLE repracer_owner;

-- ---------------------------------------------------------------- 1. Момент снятия по часам базы
ALTER TABLE tenant_data.price_stop ADD COLUMN release_recorded_at timestamptz;
ALTER TABLE channel_data.channel_distrust ADD COLUMN release_recorded_at timestamptz;
ALTER TABLE channel_data.pricing_halt ADD COLUMN release_recorded_at timestamptz;
COMMENT ON COLUMN tenant_data.price_stop.release_recorded_at IS
  'Шаг 192 [Р-258]: момент снятия по часам базы (начало транзакции снятия); ставит только триггер. released_at — часы процесса';
COMMENT ON COLUMN channel_data.channel_distrust.release_recorded_at IS
  'Шаг 192 [Р-258]: момент снятия по часам базы (начало транзакции снятия); ставит только триггер. released_at — часы процесса';
COMMENT ON COLUMN channel_data.pricing_halt.release_recorded_at IS
  'Шаг 192 [Р-258]: момент снятия по часам базы (начало транзакции снятия); ставит только триггер. released_at — часы процесса';

/**
 * Момент снятия ставит база: вставка — NULL (снятая сразу — now()), снятие (released_at: NULL → значение) — now(), иначе — прежний.
 * Присланное значение перезаписывается всегда: в обход часов базы момент не задать
 */
CREATE FUNCTION tenant_data.stop_release_moment() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.release_recorded_at := CASE WHEN NEW.released_at IS NULL THEN NULL ELSE now() END;
  ELSIF OLD.released_at IS NULL AND NEW.released_at IS NOT NULL THEN
    NEW.release_recorded_at := now();
  ELSE
    NEW.release_recorded_at := OLD.release_recorded_at;
  END IF;
  RETURN NEW;
END $fn$;

-- Имена — после стражей прав и неизменяемости каждой таблицы: они проверяют присланную строку, момент ставится последним
CREATE TRIGGER b_price_stop_release_moment BEFORE INSERT OR UPDATE ON tenant_data.price_stop
  FOR EACH ROW EXECUTE FUNCTION tenant_data.stop_release_moment();
CREATE TRIGGER cb_channel_distrust_release_moment BEFORE INSERT OR UPDATE ON channel_data.channel_distrust
  FOR EACH ROW EXECUTE FUNCTION tenant_data.stop_release_moment();
CREATE TRIGGER cb_pricing_halt_release_moment BEFORE INSERT OR UPDATE ON channel_data.pricing_halt
  FOR EACH ROW EXECUTE FUNCTION tenant_data.stop_release_moment();

-- ---------------------------------------------------------------- 2. Страж отправки: запись старше снятой остановки
/**
 * Перед каждой отправкой цены — остановка, снятая после создания записи и покрывавшая её единицу. Запросы — после раннего выхода для
 * количества: роль остатков (Р-102) не читает остановок и решений, а общий план PL/pgSQL проверяет права на всё, что в операторе (шаг 35)
 */
CREATE FUNCTION tenant_data.channel_write_superseded_by_stop() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  held text;
BEGIN
  IF NEW.field NOT IN ('PRICE', 'CHANNEL_MIN_PRICE') THEN
    RETURN NEW;
  END IF;
  IF NOT (NEW.status = 'DISPATCHED' AND OLD.status IS DISTINCT FROM 'DISPATCHED') THEN
    RETURN NEW;
  END IF;
  /**
   * Запись этой же транзакции (путь решения отправляет свою запись сразу): её решение страж решения пропустил, когда остановка уже была
   * снята, — она моложе снятия, хотя время её создания — начало транзакции
   */
  IF NEW.created_at >= now() THEN
    RETURN NEW;
  END IF;
  -- Остановка человеком [Р-69, Р-70]: тенант, аккаунт или витрина одного из предложений единицы
  SELECT 'price_stop ' || st.price_stop_id INTO held
    FROM tenant_data.price_stop st
   WHERE st.tenant_id = NEW.tenant_id AND st.release_recorded_at > NEW.created_at
     AND (st.scope_type = 'TENANT'
          OR EXISTS (
               SELECT 1 FROM tenant_data.write_scope s
                WHERE s.tenant_id = NEW.tenant_id AND s.write_scope_id = NEW.write_scope_id AND s.channel_account_id = st.channel_account_id
                  AND (st.scope_type = 'CHANNEL_ACCOUNT' OR EXISTS (
                        SELECT 1 FROM tenant_data.offer_mapping m
                         WHERE m.tenant_id = s.tenant_id AND m.price_write_scope_id = s.write_scope_id AND m.marketplace = st.marketplace))))
   ORDER BY st.release_recorded_at DESC
   LIMIT 1;
  -- Недоверие каналу [Р-118]: все цены аккаунта или витрины
  IF held IS NULL THEN
    SELECT 'channel_distrust ' || d.channel_distrust_id INTO held
      FROM tenant_data.write_scope s
      JOIN channel_data.channel_distrust d
        ON d.tenant_id = s.tenant_id AND d.channel_account_id = s.channel_account_id AND d.release_recorded_at > NEW.created_at
     WHERE s.tenant_id = NEW.tenant_id AND s.write_scope_id = NEW.write_scope_id
       AND (d.marketplace IS NULL OR EXISTS (
             SELECT 1 FROM tenant_data.offer_mapping m
              WHERE m.tenant_id = s.tenant_id AND m.price_write_scope_id = s.write_scope_id AND m.marketplace = d.marketplace))
     ORDER BY d.release_recorded_at DESC
     LIMIT 1;
  END IF;
  -- Системная остановка [Р-51]: только цена из данных конкурентов
  IF held IS NULL AND NEW.field = 'PRICE' THEN
    SELECT 'pricing_halt ' || h.pricing_halt_id INTO held
      FROM tenant_data.write_scope s
      JOIN channel_data.pricing_halt h
        ON h.tenant_id = s.tenant_id AND h.channel_account_id = s.channel_account_id AND h.release_recorded_at > NEW.created_at
     WHERE s.tenant_id = NEW.tenant_id AND s.write_scope_id = NEW.write_scope_id
       AND (h.marketplace IS NULL OR EXISTS (
             SELECT 1 FROM tenant_data.offer_mapping m
              WHERE m.tenant_id = s.tenant_id AND m.price_write_scope_id = s.write_scope_id AND m.marketplace = h.marketplace))
       AND EXISTS (SELECT 1 FROM channel_data.price_decision pd
                    WHERE pd.tenant_id = NEW.tenant_id AND pd.price_decision_id = NEW.price_decision_id AND pd.competitor_derived)
     ORDER BY h.release_recorded_at DESC
     LIMIT 1;
  END IF;
  IF held IS NOT NULL THEN
    RAISE EXCEPTION 'write % was queued before % and is superseded by it: the price is decided again (Р-258)', NEW.channel_write_id, held
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $fn$;

-- После стражей действующих остановок (ba_, bb_, bc_): действующая остановка называет себя сама
CREATE TRIGGER bf_channel_write_superseded_by_stop BEFORE UPDATE OF status ON tenant_data.channel_write
  FOR EACH ROW EXECUTE FUNCTION tenant_data.channel_write_superseded_by_stop();

-- ---------------------------------------------------------------- 4. Причина завершения записи
ALTER TABLE tenant_data.channel_write DROP CONSTRAINT channel_write_end_reason_known;
ALTER TABLE tenant_data.channel_write
  ADD CONSTRAINT channel_write_end_reason_known CHECK (end_reason IS NULL OR end_reason = ANY (ARRAY[
    'WRITE_SUPERSEDED_BY_NEWER_VERSION', 'WRITE_NOT_ACCEPTED_BY_CHANNEL', 'WRITE_RETRIES_EXHAUSTED',
    'WRITE_BLOCKED_BY_BOUND_RECHECK', 'CHANNEL_HALTED', 'CHANNEL_DISTRUSTED', 'PRICING_STOPPED',
    'WRITE_PRICING_MODE_CHANGED', 'WRITE_EDIT_BUDGET_EXHAUSTED', 'WRITE_BUDGET_DAY_UNCONFIRMED',
    'WRITE_HELD_IN_SHADOW', 'QUANTITY_WRITES_REVOKED', 'WRITE_LIVE_WRITES_FORBIDDEN', 'WRITE_SUPERSEDED_BY_STOP']));

-- Реестры параметров причин (0099) — значением прежнего реестра плюс новая причина, как в 0160 и 0224
DO $do$
BEGIN
  EXECUTE format($f$CREATE OR REPLACE FUNCTION security.eternal_param_keys() RETURNS jsonb
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $b$ SELECT %L::jsonb $b$$f$,
    security.eternal_param_keys() || '{"WRITE_SUPERSEDED_BY_STOP":["stopId","stopKind"]}'::jsonb);
  EXECUTE format($f$CREATE OR REPLACE FUNCTION security.eternal_param_kinds() RETURNS jsonb
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $b$ SELECT %L::jsonb $b$$f$,
    security.eternal_param_kinds()
      || '{"WRITE_SUPERSEDED_BY_STOP":{"stopKind":{"k":"enum","v":["PRICE_STOP","CHANNEL_DISTRUST","PRICING_HALT"]},"stopId":{"k":"id"}}}'::jsonb);
END $do$;

RESET ROLE;

-- ---------------------------------------------------------------- 3. Запрос на переоценку после остановки
/**
 * Функция запросов принадлежит узкой роли (0180, SECURITY DEFINER): правится точечно через pg_get_functiondef — владелец, search_path и
 * прежние ветки (0182) сохраняются; замена проверяет, что нашла свой фрагмент
 */
CREATE FUNCTION pg_temp.patch(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'step 192: % does not contain «%» exactly once', p_fn, p_from;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END $fn$;

SELECT pg_temp.patch('tenant_data.request_floor_raise()',
  $s$    why := 'FLOOR_RECHECK';
  ELSE$s$,
  $s$    why := 'FLOOR_RECHECK';
  -- Шаг 192 [Р-258]: цена не ушла из-за остановки — действующей или снятой после создания записи. Пока остановка действует, пересчёт
  -- единицу не берёт; после снятия решает цену заново. Системная остановка (CHANNEL_HALTED) запроса не ставит: цены из данных конкурентов
  -- решает следующий снимок
  ELSIF TG_ARGV[0] = 'channel_write_history'
        AND NEW.field = 'PRICE' AND NEW.end_reason IN ('PRICING_STOPPED', 'CHANNEL_DISTRUSTED', 'WRITE_SUPERSEDED_BY_STOP') THEN
    why := 'STOP_HELD';
  ELSE$s$);

COMMIT;
