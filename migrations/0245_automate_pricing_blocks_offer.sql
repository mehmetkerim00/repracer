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

BEGIN;
SET ROLE repracer_owner;

CREATE FUNCTION channel_data.offer_channel_pricing_blocks_engine() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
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
  FOR EACH ROW WHEN (NEW.automated_pricing) EXECUTE FUNCTION channel_data.offer_channel_pricing_blocks_engine();

RESET ROLE;
COMMIT;
