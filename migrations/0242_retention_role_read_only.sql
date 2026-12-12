-- 0242_retention_role_read_only.sql: роль удаления по сроку, которую наследует процесс, — только чтение и запуск функций (шаг 195, P0).
--
-- Зачем. Передача QA 2026-12-12, раздел 5: «журнал аудита нельзя неправомерно изменить или удалить». Проверка шага 195 перебрала все роли
-- входа процессов — сами по себе и через каждую роль, в которую они могут переключиться (`SET ROLE`), — и нашла две дыры у одной:
--   1. `svc_scheduler` (планировщик; её же строку подключения держит процесс консоли) входит в `repracer_retention`. `SET ROLE
--      repracer_retention` делает current_user ровно тем, кого пропускает исключение триггера неизменяемости (`security.forbid_mutation`), —
--      и сессия удаляла свежие строки живого тенанта: журнал аудита, версии минимальной и максимальной цены, себестоимости, назначения
--      стратегии (входы пола — в обход всех стражей пола).
--   2. Без всякого переключения роль входа наследует право DELETE роли хранения с политикой `USING (true)` — и удаляла действующую
--      остановку цен человеком (`price_stop`) и системную остановку (`pricing_halt`) любого тенанта: снятие без второго фактора, без
--      записки и без аудита.
-- ADR-0003 описывает роль иначе: «удаление по сроку и закрытие тенанта … только внутри своих функций». Функции так и устроены (SECURITY
-- DEFINER от владельца) — разошлось членство: удаляла не функция, а сессия процесса.
--
-- Что меняется.
-- 1. Новая роль `repracer_purger` (NOLOGIN, без единого члена) — владелец функций удаления по сроку и закрытия тенанта. Она наследует всё,
--    что видит роль хранения (чтение, запуск), и одна держит запись: DELETE, INSERT и UPDATE, которые раньше были у роли хранения.
-- 2. `repracer_retention` — то, что наследует процесс: чтение, запуск функций и только своё состояние планировщика
--    (`maintenance.scheduled_job`, `maintenance.scheduled_job_run` — их пишет сам процесс, `services/scheduler/src/pg-state.ts`).
-- 3. Функции, которыми владела роль хранения, переходят к `repracer_purger`; право запуска у роли хранения остаётся тем же (смена
--    владельца переносит запись владельца в ACL — право возвращается явно).
-- 4. Политики записи роли хранения переходят к `repracer_purger`. Политика ALL оставляет роли хранения чтение отдельной политикой с тем же
--    условием: процесс читает журнал удалений (`maintenance.retention_run`, алерт принудительного удаления).
-- 5. Исключение триггера неизменяемости и стража удаления записи канала — `repracer_purger`, а не роль хранения.
-- 6. `security.grant_retention()` для новых таблиц: чтение — роли хранения, удаление — `repracer_purger`.
-- Поведение удаления по сроку и закрытия тенанта не меняется: функции те же, их владелец может то же, что раньше роль хранения.
-- Правило — проверка схемы 0243 (v70); строки каталога мутаций шага 195.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'repracer_purger') THEN
    CREATE ROLE repracer_purger NOLOGIN;
  END IF;
END $$;
-- Владелец функций видит и запускает всё, что роль хранения (наследование), но не наоборот: роль хранения в repracer_purger не входит
GRANT repracer_retention TO repracer_purger;

-- 3. Функции роли хранения — новому владельцу; право запуска роли хранения — как было
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, has_function_privilege('repracer_retention', p.oid, 'EXECUTE') AS could
             FROM pg_proc p WHERE p.proowner = 'repracer_retention'::regrole LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO repracer_purger', f.sig);
    IF f.could THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO repracer_retention', f.sig);
    END IF;
  END LOOP;
END $$;

-- 1–2. Запись на таблицах: у роли хранения остаётся только состояние планировщика, остальное — repracer_purger
DO $$
DECLARE
  g record;
  keep regclass[] := ARRAY['maintenance.scheduled_job'::regclass, 'maintenance.scheduled_job_run'::regclass];
BEGIN
  FOR g IN SELECT c.oid::regclass AS t, a.privilege_type AS priv
             FROM pg_class c, aclexplode(c.relacl) a
            WHERE a.grantee = 'repracer_retention'::regrole AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
              AND c.relkind IN ('r', 'p') AND c.oid <> ALL (keep) LOOP
    EXECUTE format('GRANT %s ON %s TO repracer_purger', g.priv, g.t);
    EXECUTE format('REVOKE %s ON %s FROM repracer_retention', g.priv, g.t);
  END LOOP;
  -- Права по столбцам (надгробие тенанта, истечение названия из канала)
  FOR g IN SELECT c.oid::regclass AS t, at.attname AS col, x.privilege_type AS priv
             FROM pg_attribute at JOIN pg_class c ON c.oid = at.attrelid, aclexplode(at.attacl) x
            WHERE x.grantee = 'repracer_retention'::regrole AND x.privilege_type IN ('INSERT', 'UPDATE')
              AND c.oid <> ALL (keep) LOOP
    EXECUTE format('GRANT %s (%I) ON %s TO repracer_purger', g.priv, g.col, g.t);
    EXECUTE format('REVOKE %s (%I) ON %s FROM repracer_retention', g.priv, g.col, g.t);
  END LOOP;
END $$;

-- 4. Политики записи роли хранения — к repracer_purger; у политики ALL роль хранения сохраняет чтение
DO $$
DECLARE
  p record;
  keep text[] := ARRAY['maintenance.scheduled_job', 'maintenance.scheduled_job_run'];
BEGIN
  FOR p IN SELECT schemaname, tablename, policyname, cmd, roles, qual
             FROM pg_policies
            WHERE 'repracer_retention' = ANY (roles) AND cmd <> 'SELECT'
              AND (schemaname || '.' || tablename) <> ALL (keep) LOOP
    IF p.cmd = 'ALL' THEN
      EXECUTE format('CREATE POLICY %I ON %I.%I FOR SELECT TO repracer_retention USING (%s)',
                     p.policyname || '_read', p.schemaname, p.tablename, coalesce(p.qual, 'true'));
    END IF;
    EXECUTE format('ALTER POLICY %I ON %I.%I TO %s', p.policyname, p.schemaname, p.tablename,
                   (SELECT string_agg(quote_ident(CASE WHEN r = 'repracer_retention' THEN 'repracer_purger' ELSE r END), ', ')
                      FROM unnest(p.roles) AS r));
  END LOOP;
END $$;

-- 5. Исключения: удаляет функция, а не сессия процесса
CREATE OR REPLACE FUNCTION security.forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user IN ('repracer_purger', 'repracer_identity_purger') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'append-only table %.%: % is forbidden', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

DO $$
DECLARE
  def text := pg_get_functiondef('tenant_data.channel_write_delete_guard()'::regprocedure);
BEGIN
  IF position('current_user = ''repracer_retention''' IN def) = 0 THEN
    RAISE EXCEPTION 'tenant_data.channel_write_delete_guard: the retention exemption is not where step 195 expects it';
  END IF;
  EXECUTE replace(def, 'current_user = ''repracer_retention''', 'current_user = ''repracer_purger''');
END $$;

-- 6. Новые таблицы: чтение — роли хранения, удаление — владельцу функций удаления
CREATE OR REPLACE FUNCTION security.grant_retention(p_table regclass) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE POLICY retention_read ON %s FOR SELECT TO repracer_retention USING (true)', p_table);
  EXECUTE format('CREATE POLICY retention_delete ON %s FOR DELETE TO repracer_purger USING (true)', p_table);
  EXECUTE format('GRANT SELECT ON %s TO repracer_retention', p_table);
  EXECUTE format('GRANT DELETE ON %s TO repracer_purger', p_table);
END $$;

COMMIT;
