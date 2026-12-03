-- 0240_resume_any_stop_requires_mfa.sql: возобновление ЛЮБОЙ остановки человеком — только со вторым фактором (шаг 191, Р-257).
--
-- Зачем. Р-88 (0053) требовал второй фактор только для снятия остановки всего тенанта. Остановку аккаунта и витрины снимал участник с
-- правом одним паролем. Отчёт QA Мердана 2 декабря (A2): «resume без 2FA». Решение владельца 2026-12-03 — расширить Р-88: снятие
-- остановки аккаунта и витрины снова двигает цены, значит, требует того же, что снятие остановки тенанта. Ставить остановку по-прежнему
-- можно без второго фактора: остановить безопасно, и стоп-кран не должен ждать телефона.
--
-- Что меняется: в `tenant_data.price_stop_role_guard()` условие второго фактора больше не смотрит на область остановки. Остальное — как в
-- 0053: создаётся действующей, снятие — отдельное действие, роль и пользователь сессии сверяются, повторное снятие — отказ. Функция не
-- SECURITY DEFINER и без своего search_path (как в 0053) — CREATE OR REPLACE их не сбрасывает.

BEGIN;

SET ROLE repracer_owner;

CREATE OR REPLACE FUNCTION tenant_data.price_stop_role_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  member_id uuid;
  r         text;
  u         uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'price stop % is already released', OLD.price_stop_id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- Находка 2 (0053): снятие — отдельное действие с автором и событием аудита, не часть вставки
  IF TG_OP = 'INSERT' AND (NEW.released_at IS NOT NULL OR NEW.released_by_membership_id IS NOT NULL OR NEW.release_note IS NOT NULL) THEN
    RAISE EXCEPTION 'a price stop is created active; its release is a separate action' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  member_id := CASE TG_OP WHEN 'INSERT' THEN NEW.stopped_by_membership_id ELSE NEW.released_by_membership_id END;
  IF TG_OP = 'UPDATE' AND NEW.released_at IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT m.role, m.user_id INTO r, u FROM tenant_data.membership m
   WHERE m.tenant_id = NEW.tenant_id AND m.membership_id = member_id AND m.status = 'ACTIVE';
  IF r IS NULL
     OR (TG_OP = 'INSERT' AND NOT security.pricing_permission(r, 'STOP_PRICING'))
     OR (TG_OP = 'UPDATE' AND NOT security.pricing_permission(r, CASE WHEN NEW.scope_type = 'TENANT' THEN 'RESUME_TENANT_STOP' ELSE 'RESUME_CHANNEL_STOP' END)) THEN
    RAISE EXCEPTION 'membership % (role %) may not % a % price stop', member_id, coalesce(r, 'none'),
      CASE TG_OP WHEN 'INSERT' THEN 'create' ELSE 'release' END, NEW.scope_type USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF security.current_user_id() IS NULL OR u IS DISTINCT FROM security.current_user_id() THEN
    RAISE EXCEPTION 'membership % is not the membership of the session user', member_id USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Р-88, Р-257 (шаг 191): снятие ЛЮБОЙ остановки человеком — тенанта, аккаунта, витрины — только со вторым фактором
  IF TG_OP = 'UPDATE' AND NOT security.session_mfa() THEN
    RAISE EXCEPTION 'releasing the % price stop % requires a second factor (Р-88, Р-257)', NEW.scope_type, NEW.price_stop_id USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

RESET ROLE;

COMMIT;
