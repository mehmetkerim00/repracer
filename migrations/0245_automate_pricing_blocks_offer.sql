-- 0245_automate_pricing_blocks_offer.sql: Amazon Automate Pricing у включённого предложения блокирует его и в тени (шаг 196.1, D-04) [Р-115].
--
-- Зачем. Р-115: у предложения с правилом автоматического ценообразования канала наш движок не работает. До шага единицу блокировал только путь
-- записи в бою (адаптер читает листинг перед отправкой) — в тени записи нет, и движок продолжал считать решения, которых бой не отправит
-- (найдено при посеве пространства «QA scenarios — Amazon US»). Решение владельца 2026-12-13, вариант «б»: наблюдение «Automate Pricing
-- включён» блокирует предложение так же, как путь записи в бою; снимает блок только человек (Resume с обычными правами). Тень = бой.
--
-- Что меняется. Строка наблюдения ценообразования канала с `automated_pricing` переводит единицу записи цены этого предложения из ACTIVE в
-- BLOCKED — только у предложения с включённым движком (выключенное и так не обсчитывается, а включить его не даст страж 0082). Права —
-- вызывающего: наблюдение пишут путь решения и административный сервис, оба вправе блокировать (переход ACTIVE → BLOCKED разрешён и пути
-- решения, правило шага 17); обратный переход — только человек (`write_scope_path_status_guard`), Resume консоли.
--
-- Поправки владельца к 196.1 (2026-12-13, до слияния). Снять блок (BLOCKED → ACTIVE) можно только: (1) со вторым фактором — как любое
-- возобновление цен [Р-88, Р-257]; (2) если причина блока — из явного списка причин, которые продавец устраняет сам в канале
-- (`security.self_resolvable_block_reasons()`, сейчас только Amazon Automate Pricing). Причину блока называет база
-- (`tenant_data.write_scope_block_reason`) — одно правило у стража, консоли (кнопка Resume) и движка (не оценивать). Любая другая причина
-- и неизвестная — отказ с названной причиной, как до шага: такой блок снимает команда платформы.

BEGIN;
SET ROLE repracer_owner;

CREATE FUNCTION channel_data.offer_channel_pricing_blocks_engine() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- Условие — внутри функции, а не WHEN триггера: условия WHEN проверка схемы держит списком (шаг 19)
  IF NOT NEW.automated_pricing THEN
    RETURN NULL;
  END IF;
  UPDATE tenant_data.write_scope ws
     SET status = 'BLOCKED'
    FROM tenant_data.offer_mapping om
   WHERE om.tenant_id = NEW.tenant_id AND om.channel_account_id = NEW.channel_account_id AND om.marketplace = NEW.marketplace
     AND om.external_sku = NEW.external_sku AND om.status <> 'ENDED'
     AND ws.tenant_id = om.tenant_id AND ws.write_scope_id = om.price_write_scope_id
     AND ws.pricing_mode = 'ENGINE' AND ws.status = 'ACTIVE';
  RETURN NULL;
END $$;

COMMENT ON FUNCTION channel_data.offer_channel_pricing_blocks_engine() IS
  'Шаг 196.1 [Р-115]: наблюдение «Automate Pricing включён» блокирует включённое предложение — в тени так же, как путь записи в бою; снимает человек (Resume)';

CREATE TRIGGER zb_offer_channel_pricing_blocks_engine AFTER INSERT ON channel_data.offer_channel_pricing
  FOR EACH ROW EXECUTE FUNCTION channel_data.offer_channel_pricing_blocks_engine();

/**
 * Причины блока единицы записи, которые продавец устраняет сам в канале, — только их снимает Resume консоли. Список — здесь, а не в
 * интерфейсе: кнопку консоль показывает по ответу базы. Сейчас одна причина: правило Amazon Automate Pricing у предложения [Р-115]
 */
CREATE FUNCTION security.self_resolvable_block_reasons() RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT ARRAY['CHANNEL_REPRICER_ACTIVE']::text[]
$$;
COMMENT ON FUNCTION security.self_resolvable_block_reasons() IS
  'Шаг 196.1: причины блока, которые продавец устраняет сам в канале и снимает кнопкой Resume (со вторым фактором); остальные снимает команда платформы';

/**
 * Причина блока единицы записи — по данным базы. Не заблокирована — NULL. Последняя запись цены единицы завершена ошибкой канала, требующей
 * человека (путь записи в бою ставит блок вместе с ней), — её код. Иначе, если канал назвал у предложения правило Automate Pricing
 * (наблюдение ценообразования канала, блок 0245 — в тени записи нет), — CHANNEL_REPRICER_ACTIVE: блок ставит наблюдение, и продавец мог уже
 * выключить правило (следующее наблюдение — «выключено»), а причина блока остаётся той же. Иначе — NULL (неизвестная причина).
 * Права вызывающего: читает только то, что читают путь решения и административный сервис
 */
CREATE FUNCTION tenant_data.write_scope_block_reason(p_tenant_id uuid, p_write_scope_id uuid) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN s.status <> 'BLOCKED' THEN NULL ELSE coalesce(
    (SELECT CASE WHEN w.status IN ('FAILED', 'BLOCKED', 'ACCEPTED') AND w.next_attempt_at IS NULL THEN w.last_error_code END
       FROM tenant_data.channel_write w
      WHERE w.tenant_id = s.tenant_id AND w.write_scope_id = s.write_scope_id AND w.field = 'PRICE'
      ORDER BY w.version DESC LIMIT 1),
    (SELECT 'CHANNEL_REPRICER_ACTIVE'
       FROM tenant_data.offer_mapping m
      WHERE m.tenant_id = s.tenant_id AND m.price_write_scope_id = s.write_scope_id AND m.external_sku IS NOT NULL
        AND EXISTS (SELECT 1 FROM channel_data.offer_channel_pricing x
                     WHERE x.tenant_id = m.tenant_id AND x.channel_account_id = m.channel_account_id AND x.marketplace = m.marketplace
                       AND x.external_sku = m.external_sku AND x.automated_pricing)
      LIMIT 1)) END
    FROM tenant_data.write_scope s
   WHERE s.tenant_id = p_tenant_id AND s.write_scope_id = p_write_scope_id
$$;
COMMENT ON FUNCTION tenant_data.write_scope_block_reason(uuid, uuid) IS
  'Шаг 196.1: причина блока единицы записи — код ошибки последней записи цены, требующей человека, иначе Amazon Automate Pricing по наблюдению канала, иначе NULL';

/**
 * Страж снятия блока: BLOCKED → ACTIVE — только со вторым фактором и только при причине из списка устранимых продавцом. Порядок: после
 * стража пути решения (a1, «снимает только человек»), поэтому путь решения получает прежнюю причину отказа. Суперпользователь стенда — вне
 * стража (оператор в базе, посев тестов), как у стража пути решения
 */
CREATE FUNCTION tenant_data.write_scope_resume_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  reason text;
BEGIN
  -- Вложенно: функции сессии вызываются только при снятии блока (порядок вычисления условий одного IF не гарантирован)
  IF OLD.status = 'BLOCKED' AND NEW.status = 'ACTIVE' THEN
    IF security.superuser_session() THEN
      RETURN NEW;
    END IF;
    IF NOT security.session_mfa() THEN
      RAISE EXCEPTION 'resuming the blocked write scope % requires a second factor (Р-88, Р-257)', NEW.write_scope_id
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    reason := tenant_data.write_scope_block_reason(OLD.tenant_id, OLD.write_scope_id);
    IF reason IS NULL OR NOT reason = ANY (security.self_resolvable_block_reasons()) THEN
      RAISE EXCEPTION 'write scope % is blocked for % — not a cause the seller resolves in the channel; the platform team releases it (step 196.1)',
        NEW.write_scope_id, coalesce(reason, 'an unknown cause') USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMENT ON FUNCTION tenant_data.write_scope_resume_guard() IS
  'Шаг 196.1 [Р-257]: снять блок единицы записи — только со вторым фактором и только при причине из security.self_resolvable_block_reasons()';

CREATE TRIGGER a2_write_scope_resume_guard BEFORE UPDATE OF status ON tenant_data.write_scope
  FOR EACH ROW EXECUTE FUNCTION tenant_data.write_scope_resume_guard();

REVOKE ALL ON FUNCTION security.self_resolvable_block_reasons() FROM PUBLIC;
REVOKE ALL ON FUNCTION tenant_data.write_scope_block_reason(uuid, uuid) FROM PUBLIC;
-- Административный сервис — страж снятия и экран Offers (кнопка Resume); путь решения — «не оценивать заблокированное под Automate Pricing»
GRANT EXECUTE ON FUNCTION security.self_resolvable_block_reasons() TO repracer_admin, repracer_app;
GRANT EXECUTE ON FUNCTION tenant_data.write_scope_block_reason(uuid, uuid) TO repracer_admin, repracer_app;

RESET ROLE;
COMMIT;
