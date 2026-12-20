-- 0247_floor_hold_totals_offers.sql: удержания пола считаются по предложениям, а не по товарам (шаг R6a трека R).
--
-- Зачем. Консоль везде считает предложения и говорит «offers» (решение владельца 2026-12-18, R6; 2026-12-20 — вариант А). Число рядом с
-- «Your floor blocked N price cuts on M …» (Protections, Overview, Shadow mode) база считала по ТОВАРАМ: `count(DISTINCT product_id)` —
-- у товара на двух витринах два удержания давали одну единицу. Теперь — по предложениям: единица записи цены одного предложения
-- (`write_scope_id` эпизода), соединения с единицами записи больше нет.
--
-- Как. Только CREATE OR REPLACE (решение владельца): подпись, тип результата и права прежние, данные не трогаются. Имя столбца результата
-- `skus` остаётся — имена выходных параметров входят в тип результата, и CREATE OR REPLACE их не меняет; смысл — число предложений
-- (код читает его как `offers`). Тот же владелец, что у 0234 (функция создана без SET ROLE), тот же search_path, без SECURITY DEFINER.

BEGIN;

/** События (эпизоды без распродажи), предложения с удержаниями (столбец `skus` — число предложений), суммы по валюте и удержания пола распродажи — отдельно [Р-227] */
CREATE OR REPLACE FUNCTION platform.floor_hold_totals(p_tenant_id uuid, p_from timestamptz, p_to timestamptz, p_shadow_only boolean)
  RETURNS TABLE (savings jsonb, events bigint, skus bigint, clearance_events bigint)
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  WITH e AS (SELECT * FROM platform.floor_hold_episodes(p_tenant_id, p_from, p_to, p_shadow_only))
  SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('currency', g.currency, 'minor', g.total) ORDER BY g.currency)
                     FROM (SELECT e.currency, sum(e.below_minor)::bigint AS total FROM e WHERE NOT e.clearance GROUP BY e.currency) g), '[]'::jsonb),
         (SELECT count(*) FROM e WHERE NOT e.clearance),
         -- Шаг R6a: предложения, а не товары — единица записи цены эпизода и есть предложение (аккаунт, витрина, единица канала)
         (SELECT count(DISTINCT e.write_scope_id) FROM e WHERE NOT e.clearance),
         (SELECT count(*) FROM e WHERE e.clearance)
$fn$;

COMMIT;
