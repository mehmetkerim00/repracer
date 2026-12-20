// Р-95: мутационная проверка схемы. Каждая мутация снимает одну защиту (триггер, ограничение, право или проверку в теле функции) в копии
// шаблона базы. Проверка, которая остаётся зелёной без своей защиты, не существует [Р-94].
//
// Р-99 (шаг 18): у КАЖДОЙ мутации — свои проверки (own). Мутация поймана, только если упала своя проверка и с совпавшей причиной;
// падение проверки соседней мутации той же строки — не поимка.
//
// Проверка:
//   { smoke: 'метка', reached? }                      — смоук-тест tests/db с этой меткой провален: pg_temp.expect_fail сам сверяет причину
//                                                        (не случился отказ или отказ по другой причине); reached — строка успеха для
//                                                        проверок DO-блоком, у которых метка есть только в тексте провала;
//   { node: 'путь/к/файлу.test.ts', test, reason }    — тест с подстрокой test в названии провален И текст провала совпал с reason
//                                                        (регулярное выражение: сообщение утверждения или ожидаемый шаблон отказа);
//   { verify: 'migrations/00NN_….sql', reason }       — проверка схемы падает с сообщением, совпавшим с reason.

const dropTrigger = (name, table) => `DROP TRIGGER ${name} ON ${table}`;
const dropConstraint = (name, table) => `ALTER TABLE ${table} DROP CONSTRAINT ${name}`;
/** Проверка в теле функции делается недостижимой: текст from заменяется на to */
const replaceInFunction = (fn, from, to) => ({ fn, from, to });
/** Мутация и её собственные проверки */
const m = (apply, ...own) => ({ apply, own });

const VERIFY = 'migrations/0243_verify_schema_invariants_v70.sql';
const T = (file) => `packages/pricing-store-pg/test/${file}`;
const smoke = (label, reached) => (reached ? { smoke: label, reached } : { smoke: label });
// Шаг 19, ревью шага 19 (находка 1): у проверки теста — точная метка утверждения (строка или { re } для метки с подстановкой; группа
// выражения — фактический результат) и результат «без защиты»: 'resolved' — отказа не было вовсе, иначе — выражение над фактическим
// результатом. Отказ по другой причине своей поимкой не считается
const node = (file, test, label, unprotected) => ({ node: file, test, label, unprotected });
const verify = (reason) => ({ verify: VERIFY, reason });

// Шаг 30, задача E [OQ-203]: `critical: true` — строки, которые идут в БЫСТРОМ прогоне CI. Мутационная проверка целиком занимает
// около получаса и потому живёт в полном прогоне; но быстрый не должен пропускать регрессию в защитах, которыми держится цена.
// Критичными объявлены четыре области: обе границы и пол маржи (Price Gate), проверка входов, диспетчер записей и роли подключения
// вместе со вторым фактором массового изменения. Всё остальное ловится полным прогоном при слиянии в main.
export const R93_ROWS = [
  {
    row: '12', critical: true, invariant: 'Р-43, Р-44: потолок при создании и отправке записи',
    mutations: [
      m(dropTrigger('ba_channel_write_ceiling_insert', 'tenant_data.channel_write'), smoke('write created above lowered max_price (Р-44, check 2)')),
      m(dropTrigger('ba_channel_write_ceiling_dispatch', 'tenant_data.channel_write'), smoke('dispatch above lowered max_price (Р-44, check 3)')),
    ],
  },
  {
    row: '13', critical: true, invariant: 'Р-44: без округления до границы, причина отказа обязательна',
    mutations: [
      m(dropConstraint('price_decision_no_bound_clamp', 'channel_data.price_decision'), smoke('clamp to floor instead of rejection (Р-44)')),
      m(dropConstraint('price_decision_rejection_reason_iff', 'channel_data.price_decision'), smoke('REJECTED without a reason')),
    ],
  },
  {
    row: '14', critical: true, invariant: 'Р-43: потолок не в guardrail',
    mutations: [m(dropConstraint('guardrail_ceiling_moved_to_max_price', 'tenant_data.guardrail'), smoke('guardrail carrying a ceiling (moved to max_price, Р-43)'))],
  },
  {
    row: '16', invariant: 'Р-52: снятие остановки только с записью журнала',
    mutations: [m(dropTrigger('c_pricing_halt_release_journal', 'channel_data.pricing_halt'), smoke('manual release without a journal record (Р-52)'))],
  },
  {
    row: '17', critical: true, invariant: 'Р-51: признак цены по конкурентам копируется в решение',
    mutations: [m(dropTrigger('aa_price_decision_copy_derivation', 'channel_data.price_decision'),
      smoke('competitor_derived is not derived from rule_code', 'competitor_derived: from intent rule_code, copied into the decision (Р-51)'))],
  },
  {
    row: '18', invariant: 'Р-57: валюты EUR и USD',
    mutations: [m(dropConstraint('write_scope_supported_currency', 'tenant_data.write_scope'), smoke('currency outside EUR and USD'))],
  },
  {
    row: '19', invariant: 'Р-58: налоговый режим единицы записи цены',
    mutations: [m(dropConstraint('write_scope_tax_regime_for_price', 'tenant_data.write_scope'),
      smoke('net price basis with VAT regime (Р-58)'), smoke('price write scope without tax regime (Р-58)'))],
  },
  {
    row: '20, 21', invariant: 'OQ-98: отказ хранит параметры причины',
    mutations: [m(dropConstraint('price_decision_rejection_explained', 'channel_data.price_decision'), smoke('rejection without its reason parameters (OQ-98)'),
      node(T('store.pg.test.ts'), 'OQ-93, OQ-94, OQ-98', 'OQ-98: a rejection without its reason parameters is refused', 'resolved'))],
  },
  {
    row: '22', critical: true, invariant: 'Р-64: завершение записи — с причиной; ждущая запись объявляется событием',
    mutations: [
      // Шаг 19 [Р-104]: channel_write_end_explained удалено (0072) — его отказ давало ограничение истории записей
      m(dropConstraint('channel_write_history_end_explained', 'tenant_data.channel_write_history'),
        smoke('write discarded without a reason (Р-64)'), smoke('write history ended without a reason (Р-64)')),
      m(dropTrigger('zz_channel_write_announce_dispatch', 'tenant_data.channel_write'),
        node(T('write-queue.pg.test.ts'), 'control — without the dispatcher', 'a PENDING write has no scope.write.v1 event: nobody would ever learn about it', '^[1-9][0-9]*$')),
    ],
  },
  {
    row: '23', invariant: 'Р-61: курс ЕЦБ неизменяем; курс — в решении с переводом себестоимости',
    mutations: [
      m(dropTrigger('zz_fx_rate_immutable', 'platform.fx_rate'), smoke('ECB rate is immutable (Р-61)')),
      m(dropTrigger('aa_price_decision_fx_recorded', 'channel_data.price_decision'),
        node(T('fx-day-boundary.pg.test.ts'), 'Р-61 in the database', 'Р-61: a decision on a converted cost without its exchange rate is refused', 'resolved')),
      m(dropConstraint('price_decision_fx_shape', 'channel_data.price_decision'), smoke('decision exchange rate without its fields (Р-61)')),
    ],
  },
  {
    row: '24, 26', invariant: 'Р-62, Р-65: граница суток — пояс витрины',
    mutations: [
      m(dropConstraint('marketplace_time_zone_known_if_confirmed', 'platform.marketplace'), smoke('US storefront confirmed without a time zone')),
      m(dropTrigger('aa_channel_write_budget_day_tz', 'tenant_data.channel_write'),
        smoke('budgeted write while the storefront day boundary is unconfirmed (Р-65)'), smoke('budget day is not the current storefront day (Р-65)')),
      m(dropTrigger('aa_price_daily_day_tz', 'tenant_data.price_daily'),
        node(T('fx-day-boundary.pg.test.ts'), 'Р-65: a US storefront', ['Р-65: a price day of a US storefront is not closed in Europe/Berlin', 'Р-65: a price day of a US storefront is not closed in America/Los_Angeles'], 'resolved')),
    ],
  },
  {
    row: '25', invariant: 'Р-60: тенант в базе своего региона',
    mutations: [m(dropTrigger('tenant_region_guard', 'tenant_data.tenant'), smoke('tenant in wrong region DB (Р-60)'))],
  },
  {
    row: '27', invariant: 'Р-69, Р-70: остановки человеком и системные',
    mutations: [
      m(dropConstraint('pricing_halt_system_only', 'channel_data.pricing_halt'),
        node(T('step12.pg.test.ts'), 'Р-69: a system halt is only for broken channel data', 'Р-69: a person cannot create a system halt', 'resolved')),
      m(dropTrigger('aa_price_stop_role_guard', 'tenant_data.price_stop'),
        node(T('step12.pg.test.ts'), 'Р-69, Р-70, OQ-125 in the database', ['OQ-129: an inventory manager does not stop pricing', 'OQ-125: an operator does not resume a tenant stop'], '^(STOPPED|RELEASED)$')),
      m(dropTrigger('ab_price_decision_stop_guard', 'channel_data.price_decision'), smoke('approval while the tenant is stopped by a person (Р-69)')),
      m(dropTrigger('bb_channel_write_stop_guard', 'tenant_data.channel_write'), smoke('dispatch while the tenant is stopped by a person (Р-69)')),
      m(dropTrigger('ca_pricing_halt_release_role_guard', 'channel_data.pricing_halt'), smoke('manual halt release without a second factor (finding 12, Р-88)')),
    ],
  },
  {
    row: '28, 32, 39, 40', invariant: 'Р-68, Р-74, Р-80: слепок по классам, код причины NO_OP, столбцы intent в решении, NO_OP без ссылки на снимок',
    mutations: [
      m(dropConstraint('price_decision_explanation_by_class', 'channel_data.price_decision'), smoke('NO_OP decision with an explanation (Р-74)')),
      m(dropConstraint('price_decision_no_change_reason_code', 'channel_data.price_decision'), smoke('NO_OP decision with an unknown no-change reason (Р-74)')),
      m(dropTrigger('a0_price_decision_intent_columns', 'channel_data.price_decision'),
        smoke('decision intent columns are taken from the client, not from the intent (Р-80)', 'decision intent columns come from the intent, not from the client (Р-80)')),
      m(dropTrigger('a_price_decision_snapshot_ref_guard', 'channel_data.price_decision_snapshot_ref'),
        node(T('step14.pg.test.ts'), 'finding 10, Р-80', 'finding 10: a snapshot reference of a NO_OP decision is refused', '"command":"INSERT"')),
    ],
  },
  {
    row: '29', invariant: 'Р-71: сумма с валютой',
    mutations: [
      m(dropConstraint('price_decision_amounts_have_currency', 'channel_data.price_decision'), smoke('rejection parameters with an amount without its currency (Р-71)')),
      m(dropConstraint('channel_write_end_params_currency', 'tenant_data.channel_write'), smoke('write ended with an amount without its currency (Р-71)')),
      m(dropConstraint('rejected_competitor_snapshot_details_currency', 'channel_data.rejected_competitor_snapshot'),
        smoke('rejected snapshot details: an amount without its currency (Р-71)')),
    ],
  },
  {
    row: '30', invariant: 'Р-73: «опасное» согласовано с отклонением',
    mutations: [m(dropConstraint('price_intent_core_dangerous_consistent', 'tenant_data.price_intent_core'), smoke('eternal core: dangerous flag against the deviation (Р-73)'))],
  },
  {
    row: '31, 37, 38', invariant: 'OQ-125, OQ-129, находка 4: матрица прав остановок, автор — пользователь сессии',
    mutations: [
      m(`CREATE OR REPLACE FUNCTION security.pricing_permission(p_role text, p_action text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT true $$`,
        node(T('step14.pg.test.ts'), 'finding 2', { re: '[A-Z_]+ × [A-Z_]+' }, '^true$')),
      m(replaceInFunction('tenant_data.price_stop_role_guard()', 'IF security.current_user_id() IS NULL OR u IS DISTINCT FROM security.current_user_id() THEN', 'IF false THEN'),
        node(T('step14.pg.test.ts'), 'finding 4', 'finding 4: a stop is not written in the name of another membership', '^STOPPED$')),
    ],
  },
  {
    row: '33', invariant: 'Р-75: справочник объяснения неизменяем',
    mutations: [m(dropTrigger('explanation_ruleset_immutable', 'platform.explanation_ruleset'), smoke('explanation ruleset is immutable (Р-75)'))],
  },
  {
    row: '34', invariant: 'Р-76: остановки и снятия — в журнале аудита',
    mutations: [
      m(dropTrigger('zb_price_stop_audit', 'tenant_data.price_stop'),
        node(T('role-separation.pg.test.ts'), 'the audit log is still written', 'Р-76: the stop is written to the audit log by the trigger with the session user as author', '\\+ \\[\\]')),
      m(dropTrigger('zb_pricing_halt_audit', 'channel_data.pricing_halt'),
        smoke('the system halt is not in the audit log', 'the system halt is written to the audit log by the trigger (Р-76)')),
      m(dropTrigger('zb_pricing_halt_review_audit', 'channel_data.pricing_halt_review'),
        smoke('the manual release is not in the audit log with its author', 'the audit event of the release is written by the trigger with the session user as author (Р-76)')),
    ],
  },
  {
    row: '35', invariant: 'Р-77: движок без стратегии не включается',
    mutations: [m(dropConstraint('write_scope_engine_has_strategy', 'tenant_data.write_scope'), smoke('ENGINE without a strategy (Р-77)'))],
  },
  {
    row: '41', invariant: 'Р-79: подтверждённый архив ядра — со справочниками',
    mutations: [m(dropConstraint('partition_export_core_archive_self_contained', 'maintenance.partition_export'),
      node(T('step14.pg.test.ts'), 'Р-79', 'Р-79: a verified archive of the core without the explanation dictionary is refused', '"command":"INSERT"'))],
  },
  {
    row: '42', critical: true, invariant: 'Р-83: пол с полом маржи перед каждой отправкой',
    // Шаг 73 (0180): вызов получает решение записи — ступень лестницы к полу [Р-208]; без пересчёта пола — по-прежнему только min_price
    mutations: [m(replaceInFunction('tenant_data.channel_write_before_update()',
      "NEW.floor_at_dispatch_minor := tenant_data.assert_price_floor(NEW.tenant_id, NEW.write_scope_id, NEW.amount_minor, 'at dispatch', NEW.price_decision_id);",
      'NEW.floor_at_dispatch_minor := (SELECT f.min_price_minor FROM tenant_data.effective_price_floor(NEW.tenant_id, NEW.write_scope_id) f);'),
    verify('below the recomputed margin floor was dispatched'),
    node(T('write-recheck.pg.test.ts'), 'the unit cost rose between decision and dispatch', { re: 'cost: the write reached the channel: .*' }, '^false$'))],
  },
  {
    row: '43', invariant: 'Р-85, Р-91, находка 15: из вечного ядра не выводится значение канала',
    mutations: [
      m(dropConstraint('price_intent_core_competitor_rejection_not_kept', 'tenant_data.price_intent_core'),
        smoke('eternal core: a competitor-derived rejection keeps its proposed price (Р-85)')),
      // Шаг 19 [Р-104]: price_decision_explanation_keys_declared удалено (0072) — тот же слепок в той же вставке проверяет ядро
      m(dropConstraint('price_intent_core_explanation_keys_declared', 'tenant_data.price_intent_core'),
        smoke('eternal core: an undeclared reason parameter in the explanation (finding 15)'), smoke('decision explanation with an undeclared reason parameter (finding 15)'),
        verify('undeclared reason parameter was stored')),
    ],
  },
  {
    row: '44', invariant: 'Находки 1–3, Р-88: журнал проверок, автоматическое снятие, второй фактор',
    mutations: [
      m(dropTrigger('a_pricing_halt_review_guard', 'channel_data.pricing_halt_review'), smoke('automatic review recorded in a user session (finding 3)')),
      m(dropTrigger('zc_pricing_halt_review_released_in_tx', 'channel_data.pricing_halt_review'),
        node(T('audit-guards.pg.test.ts'), 'finding 1', 'a release record without the release fails at commit', '^accepted$')),
      m(replaceInFunction('tenant_data.price_stop_role_guard()', 'AND NOT security.session_mfa() THEN', 'AND false THEN'),
        node(T('audit-guards.pg.test.ts'), 'Р-88: releasing the tenant stop needs a second factor', 'Р-88: the tenant stop is not released without a second factor', '^RELEASED$')),
    ],
  },
  {
    row: '45', invariant: 'C2: день бюджета при повторе — текущий день витрины',
    mutations: [m(dropTrigger('ab_channel_write_budget_day_retry', 'tenant_data.channel_write'),
      smoke('retry after midnight is charged to today, whose budget is exhausted (C2, Р-19)'), smoke('retry while the storefront day boundary is unconfirmed (C2, Р-65)'))],
  },
];

const AG = T('audit-guards.pg.test.ts');
const UE = T('undercut-eternal.pg.test.ts');
const ID = 'packages/identity/test/identity.pg.test.ts';
const pathRight = (table, privilege) => verify(`${table.replace('.', '\\.')}: ${privilege} of the decision path does not match the allow list`);

/** Защиты шага 17 и строки, пропущенные в каталоге шага 17 (находка 7 ревью шага 17) */
export const STEP17_ROWS = [
  {
    row: 'Р-96', critical: true, invariant: 'путь решения — только вычисление и запись цены',
    mutations: [
      m('GRANT INSERT ON tenant_data.migration_consent TO repracer_app', smoke('path creates an eBay migration consent (Р-96, Р-2)'), pathRight('tenant_data.migration_consent', 'INSERT')),
      m('GRANT UPDATE ON tenant_data.tenant TO repracer_app', smoke('path opts the tenant into Kaufland Smart Pricing (Р-96, Р-12, Р-41)'), pathRight('tenant_data.tenant', 'UPDATE')),
      m('GRANT INSERT ON tenant_data.min_price TO repracer_app', smoke('path lowers min_price (Р-96, Р-5)'), pathRight('tenant_data.min_price', 'INSERT')),
      m('GRANT INSERT ON tenant_data.cost_profile TO repracer_app', smoke('path changes the unit cost (Р-96, Р-83)'), pathRight('tenant_data.cost_profile', 'INSERT')),
      m('GRANT UPDATE ON channel_data.pricing_halt TO repracer_app', smoke('path schedules the review of a halt (finding 2 ревью шага 16)'), pathRight('channel_data.pricing_halt', 'UPDATE')),
      m('GRANT INSERT ON channel_data.pricing_halt_review TO repracer_app', smoke('path writes an automatic halt review (finding 2 ревью шага 16)'),
        pathRight('channel_data.pricing_halt_review', 'INSERT')),
      m('GRANT INSERT ON audit.audit_event TO repracer_app', smoke('path forges an audit event (finding 5, Р-90)'), pathRight('audit.audit_event', 'INSERT')),
      m('GRANT EXECUTE ON FUNCTION security.invite_member(uuid, text, text, bytea, interval) TO repracer_app', smoke('path invites a member (Р-90)'),
        verify('security\\.invite_member.*SECURITY DEFINER function executable by the decision path')),
      m(`CREATE OR REPLACE FUNCTION tenant_data.lock_decision_products(p_tenant_id uuid, p_write_scope_ids uuid[]) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$ BEGIN NULL; END $$`,
        node(T('store.pg.test.ts'), 'Р-54: a concurrent bound change serialises', 'decision commit must wait for the bound change', '^true$')),
    ],
  },
  {
    row: 'находка 2', invariant: 'автоматическое снятие — итог базы по выборке, не запись пути решения',
    mutations: [
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamptz)', 'IF failed > 0 THEN', 'IF false THEN'), node(AG, 'finding 3', 'SAMPLE_FAILED: one failed observation fails the review', '^RELEASED$')),
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamptz)', 'IF accepted < required THEN', 'IF false THEN'), node(AG, 'finding 3', 'NO_SAMPLE: fewer accepted products than the sample requires', '^RELEASED$')),
      // Шаг 19 [Р-104]: ветка NOT_DUE — код ответа, не защита: до срока наблюдение, записанное базой после срока, существовать не может,
      // и без ветки ответ — NO_SAMPLE. Окно держит фильтр по моменту записи — он и снимается
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamptz)', 'sm.recorded_at >= h.next_review_at AND ', ''),
        node(AG, 'finding 3', 'NO_SAMPLE: an observation recorded before the review window elapsed does not count', '^RELEASED$')),
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamptz)', 'v_at      timestamptz := least(p_at, now());', 'v_at      timestamptz := p_at;'),
        node(AG, 'finding 3', 'finding 3: the next review is scheduled from the database clock, not from a moment in the future', '^false$')),
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamptz)', 'AND sm.observed_at <= v_at;', ';'), node(AG, 'finding 3', 'NO_SAMPLE: an observation after the review moment does not count', '^RELEASED$')),
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamptz)', 'AND om.channel_product_ref = sm.channel_product_ref))', '))'),
        node(AG, 'finding 3', 'NO_SAMPLE: a stale observation and a product outside the storefront do not count', '^RELEASED$')),
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamptz)', 'IF p_tenant_id IS DISTINCT FROM security.current_tenant_id() THEN', 'IF false THEN'),
        node(AG, 'finding 3', 'the review of a halt runs only in the context of its own tenant', '^accepted$')),
    ],
  },
  {
    row: 'находка 4', invariant: 'неизменяемость проверяется попыткой изменения',
    mutations: [
      m('ALTER TABLE tenant_data.min_price DISABLE TRIGGER zz_append_only', smoke('append-only tenant_data.min_price')),
      m('ALTER TABLE channel_data.price_decision DISABLE TRIGGER zz_append_only', smoke('append-only channel_data.price_decision')),
      m('ALTER TABLE channel_data.price_intent DISABLE TRIGGER zz_append_only', smoke('append-only channel_data.price_intent')),
      m('ALTER TABLE tenant_data.pricing_strategy DISABLE TRIGGER zz_append_only', smoke('append-only tenant_data.pricing_strategy')),
      m(`CREATE OR REPLACE FUNCTION security.forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN coalesce(NEW, OLD); END $$`,
        smoke('append-only tenant_data.min_price'), verify('forbid_mutation does not refuse an UPDATE')),
    ],
  },
  {
    row: 'Р-97', critical: true, invariant: 'административная запись — только по действию человека и вся в аудите',
    mutations: [
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.product'), smoke('administrative change without a person (Р-97)'),
        verify('tenant_data\\.product: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.product'),
        smoke('an administrative change is not in the audit log (Р-97)', 'administrative change by a person is written to the audit log (Р-97)'),
        verify('tenant_data\\.product: administrative INSERT is not written to the audit log')),
      m(dropTrigger('a0_admin_write_person_insert', 'channel_data.pricing_halt_review'), smoke('the administrative service records an automatic review without a person (Р-97)')),
      // Шаг 19 [Р-104]: проверка участника в страже удалена как дубль (0072) — постороннего отклоняет журнал аудита: событие USER без членства
      m(dropConstraint('audit_event_check1', 'audit.audit_event'),
        smoke('administrative change by a user outside the tenant (Р-97)'), smoke('administrative change in the platform tenant (step 17 finding 9)')),
      m(replaceInFunction('security.audit_admin_write()', 'IF NOT security.admin_session() THEN', 'IF true THEN'),
        smoke('an administrative change is not in the audit log (Р-97)', 'administrative change by a person is written to the audit log (Р-97)')),
      m(replaceInFunction('security.admin_session()', "pg_has_role(session_user, 'repracer_admin', 'MEMBER')", 'false'), smoke('administrative change without a person (Р-97)')),
    ],
  },
  {
    row: 'находка 5', invariant: 'создание тенанта не присоединяет существующего пользователя мимо приглашения',
    mutations: [
      // Шаг 19 [Р-104]: роль и адрес проверяются у уже входившего пользователя (smoke_setup.sql) — отказ «никогда не входил» их не маскирует
      m(replaceInFunction('security.provision_tenant(uuid,text,text,jsonb,boolean)', "IF m ->> 'role' IS DISTINCT FROM 'OWNER' THEN", 'IF false THEN'),
        smoke('existing user attached as a member without an invitation (step 16 finding 5)')),
      m(replaceInFunction('security.provision_tenant(uuid,text,text,jsonb,boolean)', "IF lower(trim(m ->> 'email')) IS DISTINCT FROM existing.email THEN", 'IF false THEN'),
        smoke('existing user provisioned as owner under another email (step 16 finding 5)')),
      m(replaceInFunction('security.provision_tenant(uuid,text,text,jsonb,boolean)', 'IF NOT EXISTS (SELECT 1 FROM platform.external_identity e WHERE e.user_id = existing.user_id',
        'IF false AND NOT EXISTS (SELECT 1 FROM platform.external_identity e WHERE e.user_id = existing.user_id'),
        smoke('existing user who never signed in provisioned as owner (step 16 finding 5)')),
    ],
  },
  {
    row: 'Р-98', invariant: 'перепривязка входа — только приглашением владельца, прежний вход отозван',
    mutations: [
      m(replaceInFunction('security.accept_identity_invitation(bytea,text,text,text,boolean)', 'IF NOT inv.relink THEN', 'IF false THEN'),
        node(ID, 'Р-98', 'an ordinary invitation does not relink', 'resolved')),
      m(replaceInFunction('security.accept_identity_invitation(bytea,text,text,text,boolean)',
        'IF EXISTS (SELECT 1 FROM platform.external_identity_revocation rv WHERE rv.issuer = p_issuer AND rv.subject = p_subject) THEN', 'IF false THEN'),
        node(ID, 'Р-98', 'the revoked sign-in accepts nothing', 'resolved')),
      m(replaceInFunction('security.invite_relink(uuid,uuid,bytea,interval)', 'IF NOT security.session_mfa() THEN', 'IF false THEN'), node(ID, 'Р-98', 'Р-98: a relink invitation without a second factor', 'resolved')),
      m(replaceInFunction('security.invite_relink(uuid,uuid,bytea,interval)', "AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'MANAGER')) THEN", "AND m.status = 'ACTIVE') THEN"),
        node(ID, 'Р-98', 'Р-98: only an active owner or manager relinks', 'resolved')),
      m(replaceInFunction('security.invite_relink(uuid,uuid,bytea,interval)',
        "IF NOT EXISTS (SELECT 1 FROM tenant_data.membership m WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id AND m.status = 'ACTIVE') THEN", 'IF false THEN'),
        node(ID, 'Р-98', 'Р-98: a relink is issued only to a member of the tenant', 'resolved')),
      m(dropTrigger('a_external_identity_one_active', 'platform.external_identity'), node(ID, 'step 17 finding 3', ['Р-98: the second acceptance waits for the first', { re: 'Р-98: two active sign-ins of one provider for one user: ([0-9a-f-]{36})' }], '^(true|[0-9a-f-]{36})$')),
      m(replaceInFunction('platform.external_identity_one_active()', "PERFORM pg_advisory_xact_lock(hashtextextended('platform.external_identity:' || NEW.user_id::text || ':' || NEW.issuer, 0));", ''),
        node(ID, 'step 17 finding 3', 'Р-98: the second acceptance waits for the first', '^true$')),
      m(replaceInFunction('security.resolve_external_identity(text,text)',
        'AND NOT EXISTS (SELECT 1 FROM platform.external_identity_revocation rv WHERE rv.issuer = e.issuer AND rv.subject = e.subject)', ''),
        node(ID, 'Р-98', 'the revoked sign-in resolves nobody', 'userId')),
      m(dropTrigger('zz_identity_relinked_audit', 'platform.identity_invitation'), node(ID, 'Р-98', 'Р-98: the invitation and the relink are audited', '^(?!.*identity\\.relinked\\b)')),
      m(dropTrigger('zz_identity_relink_invited_audit', 'platform.identity_invitation'), node(ID, 'Р-98', 'Р-98: the invitation and the relink are audited', '^(?!.*identity\\.relink_invited)')),
    ],
  },
  {
    row: 'OQ-151', invariant: 'подрез закреплённой версии стратегии не начинает срок хранения',
    mutations: [
      m(replaceInFunction('channel_data.pricing_strategy_undercut_guard()', 'IF EXISTS (SELECT 1 FROM tenant_data.write_scope s', 'IF false AND EXISTS (SELECT 1 FROM tenant_data.write_scope s'),
        node(UE, 'Р-91: the strategy version keeps its type', 'OQ-151: the undercut of a pinned version does not start expiring', '^accepted$')),
      m(dropTrigger('b_write_scope_pins_live_strategy_version', 'tenant_data.write_scope'),
        node(UE, 'Р-91: the strategy version keeps its type', 'OQ-151: a scope is not pinned back to a version whose undercut expires', '^accepted$')),
      m(dropTrigger('zb_write_scope_release_strategy_version', 'tenant_data.write_scope'),
        node(UE, 'Р-91: the strategy version keeps its type', 'the released version starts its 18 months', '0: version: 1 superseded: false')),
      m(replaceInFunction('tenant_data.pricing_strategy_supersede_undercut()', "AND s.status <> 'RETIRED')", 'AND false)'),
        node(UE, 'Р-91: the strategy version keeps its type', 'OQ-151: a new version is created while the old one is still pinned', 'still pinned by a write scope')),
    ],
  },
  {
    row: 'находка 6', invariant: 'слепок проверяется по видам и значениям параметров, а не только по именам ключей',
    mutations: [
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', "RETURN t = 'number' AND v::text ~ '^-?[0-9]+$';", "RETURN t = 'number';"),
        node(UE, 'finding 15', 'an amount that is not minor units', '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', "RETURN t = 'string' AND s IN ('EUR', 'USD');", "RETURN t = 'string';"),
        node(UE, 'finding 15', ['a currency that is not an ISO code', 'a currency outside EUR and USD'], '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', "RETURN t = 'string' AND (NOT spec ? 'v' OR (spec -> 'v') ? s);", "RETURN t = 'string';"),
        node(UE, 'finding 15', 'an enum value outside the registry', '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', "RETURN t = 'number' AND v::text ~ '^-?[0-9]+$';", "RETURN t IN ('number', 'string') AND v::text ~ '^\"?-?[0-9]+\"?$';"),
        node(UE, 'finding 15', 'an amount as a string', '^true$')),
      // Формат r80.1 держит вид поля $.format (0070); отдельная проверка формата в теле функции удалена как дубль
      m(replaceInFunction('security.explanation_field_kinds()', '"$.format":{"k":"enum","v":["r80.1"]}', '"$.format":{"k":"code"}'),
        node(UE, 'finding 15', 'finding 6: an explanation format shaped as a code other than r80.1 is refused', '^true$')),
      m(replaceInFunction('security.explanation_node_declared(jsonb,text,boolean)', "OR (w.value #>> '{}') !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'", ''),
        node(UE, 'finding 15', 'a withheld name that is not an identifier', '^true$')),
    ],
  },
];

const SA = 'packages/pricing-store-pg/test/audit-guards.pg.test.ts';
/** Защиты шага 18 */
export const STEP18_ROWS = [
  {
    row: 'Р-101', invariant: 'согласие на миграцию eBay — только владелец, от своего имени, со вторым фактором',
    mutations: [
      m(replaceInFunction('tenant_data.migration_consent_guard()', 'AND (security.current_user_id() IS NULL OR NEW.user_id IS DISTINCT FROM security.current_user_id()) THEN', 'AND false THEN'),
        smoke('eBay consent in the name of another owner (Р-101)')),
      // Шаг 19 [Р-104]: проверка владельца удалена из стража согласия (0072) — роль проверяет общий страж (строка Р-100)
      m(replaceInFunction('tenant_data.migration_consent_guard()', 'AND NOT security.session_mfa() THEN', 'AND false THEN'), smoke('eBay consent by the owner without a second factor (Р-101)')),
    ],
  },
  {
    row: 'Р-100', critical: true, invariant: 'административная запись проверяет роль и административные столбцы',
    mutations: [
      m(replaceInFunction('security.require_person_for_admin_write()', "IF action <> 'OWN_GUARD' AND r IS NOT NULL AND NOT security.pricing_permission(r, action) THEN", 'IF false THEN'),
        smoke('an operator lowers min_price (Р-100)'), smoke('eBay consent by an admin in their own name (Р-101)'), smoke('write scope status changed by an inventory manager (step 18 finding 1)'),
        smoke('consent revoked by an admin (Р-101)')),
      m(dropTrigger('a0_admin_write_person_update', 'tenant_data.write_scope'), smoke('pricing mode changed without a person (step 17 finding 1)'),
        verify('tenant_data\\.write_scope: administrative UPDATE without the person guard')),
      m(replaceInFunction('security.admin_write_action(text)', "('tenant_data.min_price', 'MANAGE_PRICING'), ", ''),
        verify('tenant_data\\.min_price: no administrative action is declared')),
      // Шаг 19: отдельная проверка платформенного тенанта удалена (0072) — у него нет участников, отказывает проверка членства (строка Р-97)
    ],
  },
  {
    row: 'находка 4 (шаг 17)', invariant: 'путь решения не пишет действия человека в свои таблицы',
    mutations: [
      m('GRANT INSERT ON channel_data.pricing_halt TO repracer_app', smoke('path inserts a halt released by a person (step 17 finding 4)'), pathRight('channel_data.pricing_halt', 'INSERT')),
      m('GRANT UPDATE ON channel_data.divergence_case TO repracer_app', smoke('path resolves a divergence case for a person (step 17 finding 4)'),
        pathRight('channel_data.divergence_case', 'UPDATE')),
      m(dropTrigger('a1_write_scope_path_status_guard', 'tenant_data.write_scope'), smoke('path unblocks a write scope (step 17 finding 4)'), smoke('path holds a write scope (step 17 finding 4)')),
    ],
  },
  {
    row: 'находка 5 (шаг 17)', invariant: 'срок проверки остановки переносится со вторым фактором и в аудите',
    mutations: [
      m(dropTrigger('a1_pricing_halt_review_schedule_guard', 'channel_data.pricing_halt'), smoke('the review of a halt moved without a second factor (step 17 finding 5)')),
      m(dropTrigger('zz_admin_write_audit_update', 'channel_data.pricing_halt'),
        smoke('the moved review of a halt is not in the audit log (step 17 finding 5)', 'a moved review of a halt is written to the audit log (step 17 finding 5)'),
        verify('channel_data\\.pricing_halt: administrative UPDATE is not written to the audit log')),
    ],
  },
  {
    row: 'находка 8 (шаг 17)', invariant: 'виды значений у каждого скалярного поля слепка',
    mutations: [
      m(replaceInFunction('security.explanation_node_declared(jsonb,text,boolean)', "ELSIF NOT security.param_value_valid(v, fields -> (path || '.' || k)) THEN", 'ELSIF false THEN'),
        node(UE, 'finding 15', 'a free text in strategy.currentMinor', '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', "RETURN t = 'string' AND s IN ('EUR', 'USD');", "RETURN t = 'string' AND s ~ '^[A-Z]{3}$';"),
        node(UE, 'finding 15', 'a currency outside EUR and USD', '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', 'PERFORM s::timestamptz;', 'NULL;'), node(UE, 'finding 15', 'an invalid moment in the price stop context', '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', 'BETWEEN 0 AND 1000;', 'IS NOT NULL;'), node(UE, 'finding 15', 'a ratio outside its range', '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', "RETURN t = 'number' AND v::text ~ '^[0-9]+$';", "RETURN t = 'number';"), node(UE, 'finding 15', 'a negative count', '^true$')),
      m(replaceInFunction('security.param_value_valid(jsonb,jsonb)', "RETURN t = 'string' AND s ~ '^[A-Za-z0-9_.:@-]{1,128}$';", "RETURN t = 'string';"),
        node(UE, 'finding 15', 'a free text as an id', '^true$')),
    ],
  },
  {
    row: 'Р-102', critical: true, invariant: 'роль остатков — только остатки и резервации',
    mutations: [
      m('GRANT SELECT ON tenant_data.min_price TO repracer_stock', smoke('stock role reads prices (Р-102)'), verify('tenant_data\\.min_price: SELECT of the stock role does not match its allow list')),
      m('GRANT UPDATE ON tenant_data.write_scope TO repracer_stock', verify('tenant_data\\.write_scope: UPDATE of the stock role does not match its allow list')),
      m('GRANT UPDATE (pricing_mode) ON tenant_data.write_scope TO repracer_stock',
        smoke('stock role changes the pricing of a write scope (Р-102)'), verify('tenant_data\\.write_scope\\.pricing_mode: UPDATE of the stock role is not in its allow list')),
      // Членство ролей общее для кластера, а не для копии базы: такую мутацию нельзя откатить удалением копии — в каталог не входит
    ],
  },
  {
    row: 'Р-103', invariant: 'неизменяемость таблиц, у которых раньше не было строк, проверяется попыткой изменения',
    mutations: [
      m('ALTER TABLE tenant_data.guardrail DISABLE TRIGGER zz_append_only', smoke('append-only tenant_data.guardrail')),
      m('ALTER TABLE channel_data.pricing_halt_review DISABLE TRIGGER zz_append_only', smoke('append-only channel_data.pricing_halt_review')),
      m('ALTER TABLE platform.external_identity_revocation DISABLE TRIGGER zz_append_only', smoke('append-only platform.external_identity_revocation')),
      m('ALTER TABLE tenant_data.price_daily_correction DISABLE TRIGGER zz_append_only', smoke('append-only tenant_data.price_daily_correction')),
    ],
  },
  {
    row: 'OQ-153', invariant: 'привязки входа удаляются только у отключённого пользователя',
    mutations: [
      m(replaceInFunction('maintenance.purge_user_identities(uuid)', 'IF NOT EXISTS (SELECT 1 FROM platform.app_user u WHERE u.user_id = p_user_id AND u.status = \'DISABLED\') THEN', 'IF false THEN'),
        smoke('sign-ins of an active user are purged (OQ-153)')),
    ],
  },
];

const PERSON_GUARD = 'security.require_person_for_admin_write()';
/** Защиты шага 19: находки ревью шага 18, Р-101 для элементов и отзывов, Р-105, Р-107, проверка схемы 0073 */
export const STEP19_ROWS = [
  {
    row: 'находка 1 (шаг 18)', invariant: 'в сессии административного сервиса любое изменение строки — под стражем человека и в аудите',
    mutations: [
      // Пропуск стража для рабочих столбцов удалён (0072); мутация, возвращающая пропуск, ловится только журналом аудита: событие USER без
      // пользователя сессии не пишется (audit_event_check). Две защиты держат одно — отдельной строки у добавленного кода нет (ADR-0019)
      m(replaceInFunction(PERSON_GUARD, 'IF u IS NULL THEN', 'IF false THEN'),
        smoke('the administrative service records an automatic review without a person (Р-97)')),
      m(replaceInFunction('security.audit_admin_write()', '    -- Находка 1 ревью шага 18: в журнал попадает и изменение рабочих столбцов административным сервисом\n  END IF;',
        "    IF NOT cols && TG_ARGV THEN RETURN NULL; END IF;\n  END IF;"),
        smoke('a status change of a write scope by a person is not in the audit log (step 18 finding 1)', 'a status change of a write scope by a person is written to the audit log (step 18 finding 1)')),
    ],
  },
  {
    row: 'Р-101 (находка 2, шаг 18)', invariant: 'листинг в согласие добавляет владелец, давший его, со вторым фактором, в той же транзакции, по предполётной проверке; отзыв — владелец от своего имени со вторым фактором',
    mutations: [
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', 'IF c.user_id IS NULL OR c.user_id IS DISTINCT FROM security.current_user_id() THEN', 'IF false THEN'),
        smoke('listing added to a consent by another owner (Р-101)')),
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', 'IF NOT security.session_mfa() THEN', 'IF false THEN'), smoke('listing added to a consent without a second factor (Р-101)')),
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', 'IF c.given_at <> now() THEN', 'IF false THEN'), smoke('listing added to a consent given in an earlier transaction (Р-101)')),
      // Шаг 20 (0074): «нет предполётной проверки» и «вердикт не совпадает» — одно условие; мутация — в строке Р-109
      m(replaceInFunction('tenant_data.migration_consent_revocation_guard()', 'IF mem.membership_id IS NULL OR NEW.revoked_by_membership_id IS DISTINCT FROM mem.membership_id THEN', 'IF false THEN'),
        smoke('consent revoked in the name of another owner (Р-101)')),
      m(replaceInFunction('tenant_data.migration_consent_revocation_guard()', 'IF NOT security.session_mfa() THEN', 'IF false THEN'), smoke('consent revoked without a second factor (Р-101)')),
    ],
  },
  {
    row: 'Р-107 (находка 3, шаг 18)', invariant: 'ручной intent — только человек в административном сервисе, от своего имени, с правом менять цену',
    mutations: [
      m(replaceInFunction('channel_data.price_intent_manual_guard()', 'IF mem.membership_id IS NULL OR NEW.created_by_membership_id IS DISTINCT FROM mem.membership_id THEN', 'IF false THEN'),
        smoke('manual price intent in the name of another member (Р-107)')),
      m(replaceInFunction('channel_data.price_intent_manual_guard()', "IF NOT security.pricing_permission(mem.role, 'ENABLE_REPRICING') THEN", 'IF false THEN'),
        smoke('manual price intent by an inventory manager (Р-107)')),
      m(replaceInFunction('channel_data.price_intent_manual_guard()', "NOT (NEW.trigger_type = 'MANUAL' OR coalesce(NEW.rule_code, '') = 'MANUAL' OR NEW.created_by_membership_id IS NOT NULL)",
        "NOT (NEW.trigger_type = 'MANUAL' AND NEW.created_by_membership_id IS NULL)"),
        smoke('path creates a manual price intent of the owner (Р-107)')),
    ],
  },
  {
    row: 'находка 4 (шаг 18)', critical: true, invariant: 'системную остановку ставит проверка входов пути решения, а не человек',
    mutations: [
      m(replaceInFunction('channel_data.pricing_halt_insert_guard()', 'IF security.admin_session() THEN', 'IF false THEN'), smoke('system halt created by a person (step 18 finding 4)')),
      m(replaceInFunction('channel_data.pricing_halt_sample_insert_guard()', 'IF security.admin_session() THEN', 'IF false THEN'),
        smoke('halt sample observation recorded by an inventory manager in the administrative service (step 19 review finding 3)')),
      m(`DROP TRIGGER a00_pricing_halt_insert_guard ON channel_data.pricing_halt;
         CREATE TRIGGER a00_pricing_halt_insert_guard BEFORE INSERT ON channel_data.pricing_halt FOR EACH ROW WHEN (false) EXECUTE FUNCTION channel_data.pricing_halt_insert_guard()`,
        smoke('system halt created by a person (step 18 finding 4)'), verify('pricing_halt: trigger a00_pricing_halt_insert_guard has a WHEN condition that is not in the list')),
    ],
  },
  {
    row: 'находка 6 (шаг 18)', invariant: 'одна действующая привязка входа — и при изоляции строже READ COMMITTED',
    mutations: [
      m(replaceInFunction('platform.external_identity_one_active()', "IF current_setting('transaction_isolation') <> 'read committed' THEN", 'IF false THEN'),
        node(ID, 'step 18 finding 6', 'step 18 finding 6: a link in REPEATABLE READ is refused', '^linked$')),
      m('ALTER FUNCTION platform.external_identity_one_active() SECURITY INVOKER', verify('platform\\.external_identity_one_active\\(\\): owned by repracer_resolver but not SECURITY DEFINER')),
    ],
  },
  {
    row: 'находка 5 (шаг 18)', invariant: 'привязки входа удаляет только удаление привязок отключённого пользователя',
    mutations: [
      m('GRANT DELETE ON platform.external_identity_revocation TO repracer_retention',
        smoke('retention role deletes sign-in revocations directly (step 18 finding 5)'), verify('role repracer_retention may delete sign-in links')),
      m('GRANT DELETE ON platform.external_identity TO repracer_retention',
        smoke('retention role deletes sign-in links directly (step 18 finding 5)'), verify('role repracer_retention may delete sign-in links')),
      m(replaceInFunction('security.forbid_mutation()', "IF TG_OP = 'DELETE' AND current_user IN ('repracer_purger', 'repracer_identity_purger') THEN", "IF TG_OP = 'DELETE' THEN"),
        verify('security\\.forbid_mutation does not refuse a DELETE')),
    ],
  },
  {
    row: 'находка 7 (шаг 18)', invariant: 'скаляр на месте узла слепка — отказ',
    mutations: [
      m(replaceInFunction('security.explanation_node_declared(jsonb,text,boolean)', "IF jsonb_typeof(node) NOT IN ('object', 'array') THEN", 'IF false THEN'),
        node(UE, 'finding 15', 'step 18 finding 7: a scalar among the sanity checks is refused as a declared-keys violation', '^error: cannot call jsonb_each')),
      // Сама находка: элементы массива проверялись только если это объекты
      m(replaceInFunction('security.explanation_node_declared(jsonb,text,boolean)', 'IF NOT security.explanation_node_declared(v, path || \'[]\', p_competitor_derived) THEN',
        "IF jsonb_typeof(v) = 'object' AND NOT security.explanation_node_declared(v, path || '[]', p_competitor_derived) THEN"),
        node(UE, 'finding 15', ['step 18 finding 7: a scalar among the strategy steps is refused', 'step 18 finding 7: a scalar among the sanity checks is refused'], '^true$')),
    ],
  },
  {
    row: 'Р-105', critical: true, invariant: 'роль остатков пишет в канал только поле QUANTITY',
    mutations: [
      m("ALTER POLICY stock_quantity ON tenant_data.channel_write_history USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())",
        smoke('stock role writes price history of a channel write (Р-105)'), verify('channel_write_history: policy stock_quantity of the stock role is not limited to the QUANTITY field')),
      m("ALTER POLICY stock_quantity ON tenant_data.channel_write USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())",
        smoke('the stock role sees price writes or does not see quantity writes (Р-105)', 'the stock role sees only quantity writes and their write scopes (Р-105)'),
        verify('channel_write: policy stock_quantity of the stock role is not limited to the QUANTITY field')),
      m("ALTER POLICY stock_quantity ON tenant_data.write_scope USING (tenant_id = security.current_tenant_id())",
        smoke('the stock role sees price writes or does not see quantity writes (Р-105)', 'the stock role sees only quantity writes and their write scopes (Р-105)'),
        verify('write_scope: policy stock_quantity of the stock role is not limited to the QUANTITY field')),
      m('GRANT UPDATE (pricing_mode) ON tenant_data.write_scope TO repracer_stock', verify('tenant_data\\.write_scope\\.pricing_mode: UPDATE of the stock role is not in its allow list')),
      m("ALTER POLICY stock_quantity ON channel_data.write_submission USING (tenant_id = security.current_tenant_id())",
        verify('write_submission: policy stock_quantity of the stock role is not limited to the QUANTITY field')),
    ],
  },
  {
    row: 'шаг 19: атрибуты функций защит', invariant: 'функция служебной роли исполняется её правами',
    mutations: [
      m('ALTER FUNCTION security.audit_admin_write() SECURITY INVOKER',
        smoke('an administrative change is not in the audit log (Р-97)', 'administrative change by a person is written to the audit log (Р-97)'),
        verify('security\\.audit_admin_write\\(\\): owned by repracer_audit_writer but not SECURITY DEFINER')),
    ],
  },
];

/** Защиты шага 20 — в каталоге при создании [Р-108] */
export const STEP20_ROWS = [
  {
    row: 'Р-109', invariant: 'элемент согласия eBay — по вердикту, последней и свежей предполётной проверке, с поимённо принятыми потерями',
    mutations: [
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', 'IF lc.verdict IS NULL OR lc.verdict IS DISTINCT FROM NEW.verdict_at_consent THEN', 'IF false THEN'),
        smoke('consent to a listing whose preflight verdict is INELIGIBLE (Р-109)'), smoke('listing added to a consent without a preflight check (Р-101, Р-2)')),
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', 'AND l.listing_migration_check_id <> NEW.listing_migration_check_id AND l.checked_at >= lc.checked_at) THEN', 'AND false) THEN'),
        smoke('consent to a superseded preflight check (Р-109)')),
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', "IF lc.checked_at < now() - interval '24 hours' THEN", 'IF false THEN'),
        smoke('consent to a preflight check older than 24 hours (Р-109)')),
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', 'IF losses IS DISTINCT FROM (SELECT', 'IF false AND losses IS DISTINCT FROM (SELECT'),
        smoke('consent acknowledging other losses than the preflight check found (Р-109)')),
      m(dropConstraint('listing_migration_check_findings_shape', 'channel_data.listing_migration_check'),
        smoke('preflight LOSS finding without the name of the loss (Р-109)')),
      // Ревью шага 20
      m(dropTrigger('a00_listing_migration_check_not_future', 'channel_data.listing_migration_check'), smoke('preflight check dated in the future (Р-109, step 20 review)')),
      m(dropConstraint('listing_migration_check_verdict_matches_findings', 'channel_data.listing_migration_check'),
        smoke('preflight verdict READY with a blocking finding (Р-109, step 20 review)')),
      m(replaceInFunction('tenant_data.migration_consent_item_guard()', 'AND l.listing_migration_check_id <> NEW.listing_migration_check_id AND l.checked_at >= lc.checked_at) THEN',
        'AND l.checked_at > lc.checked_at) THEN'),
        smoke('consent to one of two preflight checks recorded at the same moment (Р-109, step 20 review)')),
      m(replaceInFunction('tenant_data.offer_mapping_migration_guard()', 'OR latest.verdict IS DISTINCT FROM i.verdict_at_consent', ''),
        smoke('migration started after the fresh check became INELIGIBLE (INV-12, step 20 review)')),
      m(replaceInFunction('tenant_data.offer_mapping_migration_guard()', `OR channel_data.migration_check_losses(latest.findings)
                           IS DISTINCT FROM (SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest(i.acknowledged_losses) x)`, ''),
        smoke('migration started with a loss the owner did not acknowledge (INV-12, Р-109, step 20 review)')),
    ],
  },
];

export const STEP21_ROWS = [
  {
    row: 'Р-111', invariant: 'собственный пол цены канала (Kaufland minimum_price, Amazon minimum_seller_allowed_price) не пишется: поле — только у Kaufland и только в явном режиме Smart Pricing',
    mutations: [
      m(dropConstraint('channel_capability_channel_min_price_only_kaufland', 'platform.channel_capability'),
        smoke('Amazon capability for the channel repricer floor (Р-111)')),
      m(dropConstraint('write_scope_smart_pricing_only_kaufland', 'tenant_data.write_scope'),
        smoke('Amazon write scope in Smart Pricing mode (Р-111)')),
      m(replaceInFunction('tenant_data.channel_write_before_insert()', "IF s.field <> 'PRICE' OR s.pricing_mode <> 'KAUFLAND_SMART_PRICING' THEN", 'IF false THEN'),
        smoke('CHANNEL_MIN_PRICE write in ENGINE mode (Р-12)')),
    ],
  },
  {
    row: 'Р-88/OQ-144', invariant: 'границы больше чем одного предложения одной транзакцией административного сервиса — только со вторым фактором; версия границы — время транзакции',
    mutations: [
      m(dropTrigger('zc_min_price_mass_edit_requires_mfa', 'tenant_data.min_price'), smoke('min_price of two offers in one transaction without a second factor (Р-88)')),
      m(dropTrigger('zc_max_price_mass_edit_requires_mfa', 'tenant_data.max_price'), smoke('max_price of two offers in one transaction without a second factor (Р-88)')),
      m(replaceInFunction('tenant_data.bounds_mass_edit_requires_mfa()', 'IF offers > 1 THEN', 'IF false THEN'),
        smoke('min_price of two offers in one transaction without a second factor (Р-88)'), smoke('max_price of two offers in one transaction without a second factor (Р-88)')),
      // Шаг 31: страж считает один раз на оператор, и тенант берётся из таблицы переходов, а не из строки
      m(replaceInFunction('tenant_data.bounds_mass_edit_requires_mfa()', `WHERE b.tenant_id = tenant AND b.created_at = now() AND tenant_data.row_in_current_transaction(b.xmin)
  ) edited;`, `WHERE false
  ) edited;`), smoke('min_price of one offer and max_price of another in one transaction without a second factor (Р-88)')),
      m(replaceInFunction('tenant_data.row_in_current_transaction(xid)', "= 'in progress'", "= 'committed'"),
        smoke('min_price of two offers in one transaction without a second factor (Р-88)'), smoke('max_price of two offers in one transaction without a second factor (Р-88)')),
      /**
       * Шаг 31 (задача D): проверка «время версии — время транзакции» стала своим строковым триггером, а подсчёт окна ушёл на
       * уровень оператора. Защита та же и ловится тем же утверждением; снимается теперь два раза — по разу на таблицу границ.
       */
      m(dropTrigger('za_min_price_created_now', 'tenant_data.min_price'),
        smoke('backdated bound version from the administrative service (Р-88)')),
      m(dropTrigger('za_max_price_created_now', 'tenant_data.max_price'),
        smoke('backdated max_price version from the administrative service (Р-88)')),
    ],
  },
];

// Шаг 23: защиты строки «Р-116» шага 22 (0080) удалены миграцией 0082 — неверная база цены стала причиной остановки по недоверию каналу [Р-118]
export const STEP22_ROWS = [];

// Шаг 24
export const STEP25_ROWS = [
  {
    row: 'Р-126', invariant: 'периодическую работу выполняет один планировщик — аренда; состояние и журнал запусков известной формы; журнал неизменяем',
    mutations: [
      m(dropTrigger('a_scheduled_job_lease_guard', 'maintenance.scheduled_job'), smoke('a scheduled job taken over while another scheduler holds its lease (Р-126)')),
      m(replaceInFunction('maintenance.scheduled_job_lease_guard()', 'AND OLD.lease_until > now()', 'AND false'), smoke('a scheduled job taken over while another scheduler holds its lease (Р-126)')),
      m(replaceInFunction('maintenance.scheduled_job_lease_guard()', "AND current_setting('repracer.scheduler_owner', true) IS DISTINCT FROM OLD.lease_owner THEN", 'AND false THEN'),
        smoke('an active scheduled job lease released by another scheduler (Р-126)')),
      m(dropConstraint('scheduled_job_key_format', 'maintenance.scheduled_job'), smoke('a scheduled job key outside the job and account format (Р-126)')),
      m(dropConstraint('scheduled_job_catch_up_known', 'maintenance.scheduled_job'), smoke('a scheduled job with an unknown catch-up rule (Р-126)')),
      m(dropConstraint('scheduled_job_interval_positive', 'maintenance.scheduled_job'), smoke('a scheduled job without a positive interval (Р-126)')),
      m(dropConstraint('scheduled_job_scope_pair', 'maintenance.scheduled_job'), smoke('a scheduled job scoped to a tenant without an account (Р-126)')),
      m(dropConstraint('scheduled_job_lease_pair', 'maintenance.scheduled_job'), smoke('a scheduled job lease without its end (Р-126)')),
      m(dropConstraint('scheduled_job_outcome_known', 'maintenance.scheduled_job'), smoke('a scheduled job with an unknown last outcome (Р-126)')),
      m(dropConstraint('scheduled_job_run_outcome_known', 'maintenance.scheduled_job_run'), smoke('a scheduler run with an unknown outcome (Р-126)')),
      m(dropConstraint('scheduled_job_run_order', 'maintenance.scheduled_job_run'), smoke('a scheduler run finished before it started (Р-126)')),
      m(dropTrigger('zz_append_only', 'maintenance.scheduled_job_run'), smoke('append-only maintenance.scheduled_job_run')),
      m(dropTrigger('zz_no_truncate', 'maintenance.scheduled_job_run'), smoke('truncate maintenance.scheduled_job_run')),
    ],
  },
];

export const STEP25_B_ROWS = [
  {
    row: 'Р-124', invariant: 'проверка Omnibus показывает глубину видимой истории и цены, выставленные мимо нас; такие цены — в окне, проверка с ними не достоверна',
    mutations: [
      m(replaceInFunction('tenant_data.omnibus_lowest_prior_price(uuid,uuid,timestamp with time zone)', "WHEN external_n > 0 THEN 'EXTERNAL_CHANGES'", "WHEN false THEN 'EXTERNAL_CHANGES'"),
        smoke('a price set outside repracer does not make the Omnibus check unverifiable (Р-124)', 'a price set outside repracer makes the Omnibus check unverifiable (Р-124)')),
      m(replaceInFunction('tenant_data.omnibus_lowest_prior_price(uuid,uuid,timestamp with time zone)', 'AND c.opened_at >= from_ts AND c.opened_at < p_starts_at', 'AND false'),
        smoke('a price set outside repracer does not make the Omnibus check unverifiable (Р-124)', 'a price set outside repracer makes the Omnibus check unverifiable (Р-124)')),
      // Начало видимой истории — самое раннее из подключения и первых цен; «самое позднее» отсчитывало бы глубину с подключения в смоук-мире
      m(replaceInFunction('tenant_data.omnibus_lowest_prior_price(uuid,uuid,timestamp with time zone)', 'SELECT least(', 'SELECT greatest('),
        smoke('the history depth of an offer is not counted from its first known price (Р-124)', 'the history depth of an offer is counted from its first known price (Р-124)')),
    ],
  },
  {
    row: 'риск 28', invariant: 'цена, которую канал не применил, отмечается и не входит ни в суточную свёртку, ни в окно Omnibus',
    mutations: [
      m(dropTrigger('a_price_history_not_applied_guard', 'tenant_data.price_history_not_applied'), smoke('a price of an applied write marked as not applied (risk 28)')),
      m(replaceInFunction('tenant_data.price_history_not_applied_guard()', "AND w.final_status = 'NOT_APPLIED'", ''), smoke('a price of a write the channel applied marked as not applied (risk 28)')),
      m(dropTrigger('b_price_history_mark_not_applied', 'tenant_data.channel_write_history'),
        smoke('a price write the channel did not apply is not marked (risk 28)', 'a price write the channel did not apply is marked (risk 28)')),
      m(replaceInFunction('tenant_data.omnibus_raw_prices(uuid,uuid,text,timestamp with time zone)', 'na.price_history_id = h.price_history_id)', 'na.price_history_id = h.price_history_id AND false)'),
        smoke('a price the channel did not apply is in the Omnibus window (risk 28)', 'a price the channel did not apply is not in the Omnibus window (risk 28)')),
      m(replaceInFunction('tenant_data.omnibus_lowest_prior_price(uuid,uuid,timestamp with time zone)', 'na.price_history_id = h.price_history_id)', 'na.price_history_id = h.price_history_id AND false)'),
        smoke('a price the channel did not apply is in the Omnibus window (risk 28)', 'a price the channel did not apply is not in the Omnibus window (risk 28)')),
      m(replaceInFunction('maintenance.close_price_days(timestamp with time zone,integer)', 'na.price_history_id = h.price_history_id)', 'na.price_history_id = h.price_history_id AND false)'),
        node(T('omnibus-not-applied.pg.test.ts'), 'risk 28', 'risk 28: a price the channel did not apply is rolled up into the daily price', '^900$')),
      m(dropTrigger('zz_append_only', 'tenant_data.price_history_not_applied'), smoke('append-only tenant_data.price_history_not_applied')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.price_history_not_applied'), smoke('truncate tenant_data.price_history_not_applied')),
    ],
  },
];

export const STEP25_D_ROWS = [
  {
    row: 'OQ-181', invariant: 'пропущенный выгрузкой снимок записан и разобран человеком с именем и заметкой; секция с неразобранным пропуском не отмечается проверенной',
    mutations: [
      m(dropTrigger('a_partition_export_skip_guard', 'maintenance.partition_export'), smoke('a partition with an unresolved skipped snapshot marked as verified (OQ-181)')),
      m(replaceInFunction('maintenance.partition_export_skip_guard()', 'IF open_skips > 0 THEN', 'IF false THEN'), smoke('a partition with an unresolved skipped snapshot marked as verified (OQ-181)')),
      m(dropConstraint('snapshot_export_skip_reason_known', 'maintenance.snapshot_export_skip'), smoke('a skipped snapshot with an unknown reason (OQ-181)')),
      m(dropConstraint('snapshot_export_skip_resolution_known', 'maintenance.snapshot_export_skip_resolution'), smoke('a skipped snapshot resolution of an unknown kind (OQ-181)')),
      m(dropConstraint('snapshot_export_skip_resolution_operator', 'maintenance.snapshot_export_skip_resolution'), smoke('a skipped snapshot resolved without the operator (OQ-181)')),
      m(dropConstraint('snapshot_export_skip_resolution_note', 'maintenance.snapshot_export_skip_resolution'), smoke('a skipped snapshot resolved without a note (OQ-181)')),
      m(dropTrigger('zz_append_only', 'maintenance.snapshot_export_skip'), smoke('append-only maintenance.snapshot_export_skip')),
      m(dropTrigger('zz_no_truncate', 'maintenance.snapshot_export_skip'), smoke('truncate maintenance.snapshot_export_skip')),
      m(dropTrigger('zz_append_only', 'maintenance.snapshot_export_skip_resolution'), smoke('append-only maintenance.snapshot_export_skip_resolution')),
      m(dropTrigger('zz_no_truncate', 'maintenance.snapshot_export_skip_resolution'), smoke('truncate maintenance.snapshot_export_skip_resolution')),
    ],
  },
];

export const STEP24_ROWS = [
  {
    row: 'OQ-172', invariant: 'остановка человеком держит и порог цены канала CHANNEL_MIN_PRICE — создание и отправку',
    mutations: [
      m(replaceInFunction('tenant_data.channel_write_stop_guard()', "IF NEW.field NOT IN ('PRICE', 'CHANNEL_MIN_PRICE')", "IF NEW.field NOT IN ('PRICE')"),
        smoke('channel price floor write created while pricing is stopped by a person (Р-69, OQ-172)'),
        smoke('dispatch of a channel price floor write while pricing is stopped by a person (Р-69, OQ-172)')),
    ],
  },
  {
    row: 'Р-122', invariant: 'журнал полных снимков конкурентов не переписывается и не очищается целиком; вердикт и форма снимка известны',
    mutations: [
      m(dropTrigger('zz_append_only', 'channel_data.competitor_snapshot_log'), smoke('append-only channel_data.competitor_snapshot_log')),
      m(dropTrigger('zz_no_truncate', 'channel_data.competitor_snapshot_log'), smoke('truncate channel_data.competitor_snapshot_log')),
      m(dropConstraint('competitor_snapshot_log_verdict_known', 'channel_data.competitor_snapshot_log'), smoke('competitor snapshot log with an unknown sanity verdict (Р-122)')),
      m(dropConstraint('competitor_snapshot_log_snapshot_object', 'channel_data.competitor_snapshot_log'), smoke('competitor snapshot log whose snapshot is not an object (Р-122)')),
    ],
  },
  {
    row: 'Р-123', invariant: 'объявленная прежняя цена скидки не выше наименьшей цены оффера за 30 суток витрины; проверку вычисляет база; объявления не переписываются',
    mutations: [
      m(dropTrigger('a1_discount_announcement_guard', 'tenant_data.discount_announcement'),
        smoke('discount announced with a prior price above the lowest price of 30 days (Omnibus, Р-123)'), smoke('discount announced in a currency other than the currency of the offer (Р-71, Р-123)'),
        smoke('the Omnibus check of a discount announcement is not computed by the database (Р-123)', 'the Omnibus check of a discount announcement is computed by the database (Р-123)')),
      m(replaceInFunction('tenant_data.discount_announcement_guard()', 'IF p.lowest_minor IS NOT NULL AND NEW.reference_price_minor > p.lowest_minor THEN', 'IF false THEN'),
        smoke('discount announced with a prior price above the lowest price of 30 days (Omnibus, Р-123)')),
      m(replaceInFunction('tenant_data.discount_announcement_guard()', 'IF scope IS NULL OR scope.currency IS DISTINCT FROM NEW.currency THEN', 'IF false THEN'),
        smoke('discount announced in a currency other than the currency of the offer (Р-71, Р-123)')),
      m(replaceInFunction('tenant_data.omnibus_lowest_prior_price(uuid,uuid,timestamp with time zone)', "AND d.price_day < wfrom", 'AND false'),
        smoke('the Omnibus check of a discount announcement is not computed by the database (Р-123)', 'the Omnibus check of a discount announcement is computed by the database (Р-123)')),
      m(replaceInFunction('tenant_data.discount_announcement_guard()', 'IF NEW.starts_at < (', 'IF false AND NEW.starts_at < ('),
        smoke('discount announced to start before the current storefront day (Omnibus, Р-123)')),
      m(replaceInFunction('tenant_data.omnibus_lowest_prior_price(uuid,uuid,timestamp with time zone)', "CASE WHEN p_starts_at > now() THEN 'WINDOW_OPEN'", "CASE WHEN false THEN 'WINDOW_OPEN'"),
        smoke('a discount starting later is confirmed before its window closes (Р-123)', 'a discount starting later is not confirmed before its window closes (Р-123)')),
      m(replaceInFunction('tenant_data.omnibus_lowest_prior_price(uuid,uuid,timestamp with time zone)', 'AND coalesce(ap.applied_at, h.accepted_at) >= to_ts AND coalesce(ap.applied_at, h.accepted_at) < p_starts_at', 'AND false'),
        smoke('the prices of the discount day before its start are not in the window (Р-123)', 'the prices of the discount day before its start are in the window (Р-123)')),
      m(dropConstraint('discount_announcement_prices', 'tenant_data.discount_announcement'), smoke('discount whose sale price is not below the prior price (Р-123)')),
      m(dropConstraint('discount_announcement_period', 'tenant_data.discount_announcement'), smoke('discount ending before it starts (Р-123)')),
      m(dropTrigger('zz_append_only', 'tenant_data.discount_announcement'), smoke('append-only tenant_data.discount_announcement')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.discount_announcement'), smoke('truncate tenant_data.discount_announcement')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.discount_announcement'), verify('tenant_data\\.discount_announcement: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.discount_announcement'), verify('tenant_data\\.discount_announcement: administrative INSERT is not written to the audit log')),
    ],
  },
  {
    row: 'Р-121', invariant: 'сверка опросом: проверка потери уведомления — только при расхождении и со сроком после опроса; вердикт ставит база и только по снимку уведомления того же товара до срока',
    mutations: [
      m(dropConstraint('competitor_snapshot_log_delivery_known', 'channel_data.competitor_snapshot_log'), smoke('competitor snapshot log with an unknown delivery (Р-121)')),
      m(dropConstraint('notification_loss_check_diverged', 'channel_data.notification_loss_check'), smoke('notification loss check without a divergence (Р-121)')),
      m(dropConstraint('notification_loss_check_order', 'channel_data.notification_loss_check'), smoke('notification loss check due before the poll (Р-121)')),
      m(dropConstraint('notification_loss_check_compared_known', 'channel_data.notification_loss_check'), smoke('notification loss check comparing an unknown value (Р-121)')),
      m(dropConstraint('notification_loss_verdict_evidence', 'channel_data.notification_loss_verdict'), smoke('notification loss verdict delayed without the notification snapshot (Р-121)')),
      m(dropConstraint('notification_loss_verdict_known', 'channel_data.notification_loss_verdict'), smoke('notification loss verdict of an unknown kind (Р-121)')),
      m(replaceInFunction('channel_data.review_notification_loss(uuid,uuid,timestamp with time zone)', 'AND l.received_at <= d.due_at', ''),
        smoke('a notification after the due time resolves a loss check (Р-121)', 'a notification after the due time does not resolve a loss check (Р-121)')),
      m(replaceInFunction('channel_data.review_notification_loss(uuid,uuid,timestamp with time zone)', "AND l.delivery IN ('PUSH', 'PUSH_FETCH') AND", 'AND'),
        smoke('a polled snapshot counts as a delivered notification (Р-121)', 'a polled snapshot does not count as a delivered notification (Р-121)')),
      m(replaceInFunction('channel_data.review_notification_loss(uuid,uuid,timestamp with time zone)', 'AND c.due_at <= v_at', ''),
        smoke('a loss check is decided before its due time (Р-121)', 'a loss check is not decided before its due time (Р-121)')),
      // Выбор вердикта в теле функции своей мутации не имеет: «потеря» при найденном уведомлении отклоняет notification_loss_verdict_evidence (Р-104)
      m(replaceInFunction('channel_data.review_notification_loss(uuid,uuid,timestamp with time zone)', 'AND (l.channel_account_id, l.marketplace, l.channel_product_ref, l.condition) = (d.channel_account_id, d.marketplace, d.channel_product_ref, d.condition)', ''),
        smoke('a notification of another product resolves a loss check (Р-121)', 'a notification of another product does not resolve a loss check (Р-121)')),
      m(replaceInFunction('channel_data.review_notification_loss(uuid,uuid,timestamp with time zone)', "AND l.delivery IN ('PUSH', 'PUSH_FETCH') AND l.observed_at > d.held_observed_at", "AND l.delivery IN ('PUSH', 'PUSH_FETCH')"),
        smoke('a notification observed before the held state resolves a loss check (Р-121)', 'a notification observed before the held state does not resolve a loss check (Р-121)')),
      m('GRANT INSERT ON channel_data.notification_loss_verdict TO repracer_admin', verify('channel_data\\.notification_loss_verdict: administrative INSERT without the person guard')),
      m('GRANT INSERT ON channel_data.notification_loss_verdict TO repracer_app', smoke('path sets a notification loss verdict itself (Р-121)'), pathRight('channel_data.notification_loss_verdict', 'INSERT')),
      m(dropTrigger('zz_append_only', 'channel_data.notification_loss_check'), smoke('append-only channel_data.notification_loss_check')),
      m(dropTrigger('zz_no_truncate', 'channel_data.notification_loss_check'), smoke('truncate channel_data.notification_loss_check')),
      m(dropTrigger('zz_append_only', 'channel_data.notification_loss_verdict'), smoke('append-only channel_data.notification_loss_verdict')),
      m(dropTrigger('zz_no_truncate', 'channel_data.notification_loss_verdict'), smoke('truncate channel_data.notification_loss_verdict')),
    ],
  },
  {
    row: 'OQ-169', invariant: 'единице записи назначается только действующая версия стратегии',
    mutations: [
      m(replaceInFunction('tenant_data.write_scope_strategy_guard()', "AND status IS DISTINCT FROM 'ACTIVE' THEN", 'AND false THEN'),
        smoke('a draft strategy version assigned to an offer (OQ-169)')),
    ],
  },
];

export const STEP23_ROWS = [
  {
    row: 'Р-118', invariant: 'остановка по недоверию каналу держит любую цену и порог цены канала, ставит её система, снимает только человек с правом, от своего имени, со вторым фактором',
    mutations: [
      m(dropTrigger('ac_price_decision_distrust_guard', 'channel_data.price_decision'), smoke('fixed-price approval while the channel is distrusted (Р-118)')),
      m(dropTrigger('bc_channel_write_distrust_guard', 'tenant_data.channel_write'),
        smoke('dispatch of a fixed-price write while the channel is distrusted (Р-118)'), smoke('fixed-price write created while the channel is distrusted (Р-118)')),
      m(replaceInFunction('tenant_data.channel_write_distrust_guard()', "IF NEW.field NOT IN ('PRICE', 'CHANNEL_MIN_PRICE') OR (TG_OP = 'UPDATE'", "IF NEW.field NOT IN ('PRICE', 'CHANNEL_MIN_PRICE') OR TG_OP = 'INSERT' OR (TG_OP = 'UPDATE'"),
        smoke('fixed-price write created while the channel is distrusted (Р-118)')),
      m(replaceInFunction('tenant_data.channel_write_distrust_guard()', "IF NEW.field NOT IN ('PRICE', 'CHANNEL_MIN_PRICE')", "IF NEW.field NOT IN ('PRICE')"),
        smoke('channel price floor write created while the channel is distrusted (Р-118, OQ-166)'), smoke('dispatch of a channel price floor write while the channel is distrusted (Р-118, OQ-166)')),
      m(replaceInFunction('channel_data.channel_distrust_for(uuid,uuid)', 'AND d.released_at IS NULL', 'AND false'),
        smoke('fixed-price approval while the channel is distrusted (Р-118)'), smoke('dispatch of a fixed-price write while the channel is distrusted (Р-118)')),
      m(dropTrigger('a00_channel_distrust_insert_guard', 'channel_data.channel_distrust'), smoke('a person creates a channel distrust (Р-118)')),
      m(dropTrigger('ca_channel_distrust_release_guard', 'channel_data.channel_distrust'),
        smoke('channel distrust released without a second factor (Р-118)'), smoke('channel distrust released in the name of another member (Р-118)'), smoke('channel distrust released twice (Р-118)')),
      m(replaceInFunction('channel_data.channel_distrust_release_guard()', 'IF security.current_user_id() IS NULL OR u IS DISTINCT FROM security.current_user_id() THEN', 'IF false THEN'),
        smoke('channel distrust released in the name of another member (Р-118)')),
      m(replaceInFunction('channel_data.channel_distrust_release_guard()', 'IF NOT security.session_mfa() THEN', 'IF false THEN'), smoke('channel distrust released without a second factor (Р-118)')),
      m(replaceInFunction('channel_data.channel_distrust_release_guard()', 'IF OLD.released_at IS NOT NULL THEN', 'IF false THEN'), smoke('channel distrust released twice (Р-118)')),
      m(dropConstraint('channel_distrust_details_check', 'channel_data.channel_distrust'), smoke('buyer price read from the channel kept in a distrust (Р-3, Р-118)')),
      m(dropConstraint('channel_distrust_reason_known', 'channel_data.channel_distrust'), smoke('channel distrust with an unknown reason (Р-118)')),
      m(dropConstraint('channel_distrust_release_by_person', 'channel_data.channel_distrust'), smoke('channel distrust released with a note shorter than 10 characters (Р-118)')),
      m('GRANT UPDATE ON channel_data.channel_distrust TO repracer_admin', smoke('channel distrust reason changed (Р-118)')),
      m(dropTrigger('zb_channel_distrust_audit', 'channel_data.channel_distrust'),
        smoke('a channel distrust is created without an audit event (Р-76, Р-118)', 'a channel distrust is created with an audit event (Р-76, Р-118)')),
      m(replaceInFunction('channel_data.channel_distrust_audit()', 'IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL THEN', 'IF true THEN'),
        smoke('a channel distrust is released without an audit event with its author and note (Р-76, Р-118)', 'a channel distrust is released with an audit event with its author and note (Р-76, Р-118)')),
      m(dropTrigger('a0_admin_write_person_insert', 'channel_data.channel_distrust'), verify('channel_data\\.channel_distrust: administrative INSERT without the person guard')),
      m(dropTrigger('a0_admin_write_person_update', 'channel_data.channel_distrust'), verify('channel_data\\.channel_distrust: administrative UPDATE without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'channel_data.channel_distrust'), verify('channel_data\\.channel_distrust: administrative INSERT is not written to the audit log')),
      m(dropTrigger('zz_admin_write_audit_update', 'channel_data.channel_distrust'), verify('channel_data\\.channel_distrust: administrative UPDATE is not written to the audit log')),
    ],
  },
  {
    row: 'Р-39/OQ-166, Р-120', invariant: 'стратегия назначается, только если канал даёт нужные ей данные конкурентов и у предложения нет собственного ценообразования канала',
    mutations: [
      m(dropTrigger('a2_write_scope_strategy_guard', 'tenant_data.write_scope'),
        smoke('strategy unavailable on the channel assigned to an offer (Р-39, OQ-166)'), smoke('strategy assigned to an offer with the channel repricer active (Р-120)')),
      m(replaceInFunction('tenant_data.write_scope_strategy_guard()', "IF unmet <> '{}'::jsonb THEN", 'IF false THEN'), smoke('strategy unavailable on the channel assigned to an offer (Р-39, OQ-166)')),
      m(replaceInFunction('tenant_data.write_scope_strategy_guard()', 'IF pricing IS NOT NULL THEN', 'IF false THEN'), smoke('strategy assigned to an offer with the channel repricer active (Р-120)')),
      m(replaceInFunction('channel_data.strategy_unmet(text,jsonb)', "u := u || 'COMPLETENESS'::text;", 'NULL;'), smoke('strategy unavailable on the channel assigned to an offer (Р-39, OQ-166)')),
      m(dropConstraint('offer_channel_pricing_source_known', 'channel_data.offer_channel_pricing'), smoke('channel pricing observation from an unknown source (Р-120)')),
      // Ревью шага 23, находки 1 и 3
      m(replaceInFunction('tenant_data.write_scope_strategy_guard()', "OR NEW.pricing_mode <> 'ENGINE')", 'OR false)'),
        node(T('channel-pricing-guard.pg.test.ts'), 'finding 1 [Р-120]', 'finding 1: switching repricing off is not refused by channel-owned pricing', 'channel-owned pricing')),
      m(dropTrigger('a2_offer_mapping_channel_pricing_guard', 'tenant_data.offer_mapping'),
        node(T('channel-pricing-guard.pg.test.ts'), 'finding 3 [Р-120]', 'finding 3: an offer with channel-owned pricing is mapped to a strategy write scope', 'resolved')),
      m(replaceInFunction('tenant_data.offer_mapping_channel_pricing_guard()', 'IF pricing IS NOT NULL THEN', 'IF false THEN'),
        node(T('channel-pricing-guard.pg.test.ts'), 'finding 3 [Р-120]', 'finding 3: an offer with channel-owned pricing is mapped to a strategy write scope', 'resolved')),
      // Р-119: канал без выборки — только человек (ревью шага 23, находка 8)
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamp with time zone)', "RETURN 'MANUAL_ONLY';", 'NULL;'),
        node('tests/contract/src/channel-reference.pg.test.ts', 'Р-119: a storefront halt on Amazon', 'Р-119: a clean sample does not release a halt on a channel without competitor polling', '^(?!MANUAL_ONLY$).+')),
      m(dropTrigger('zz_append_only', 'channel_data.offer_channel_pricing'), smoke('append-only channel_data.offer_channel_pricing')),
      m(dropTrigger('zz_no_truncate', 'channel_data.offer_channel_pricing'), smoke('truncate channel_data.offer_channel_pricing')),
    ],
  },
  {
    row: 'Шаг 23 A (приёмник уведомлений)', invariant: 'журнал обработанных уведомлений и состояния PRICING_HEALTH не переписываются и не очищаются целиком',
    mutations: [
      // Маршрут продавца: межтенантный поиск только функцией у роли приёмника, только подключённые аккаунты Amazon (ревью шага 23, находка 9)
      m('ALTER POLICY inbound_router_resolve ON tenant_data.channel_account USING (true)',
        node(T('inbound.pg.test.ts'), 'step 23: the receiver role routes', 'a disconnected account receives no notifications', '.+')),
      m('GRANT EXECUTE ON FUNCTION security.resolve_amazon_seller(text, text) TO repracer_app',
        node(T('inbound.pg.test.ts'), 'step 23: the receiver role routes', 'the decision path role may not search accounts across tenants', 'resolved')),
      m(dropConstraint('offer_pricing_health_threshold_money', 'channel_data.offer_pricing_health'), smoke('pricing health threshold without its currency (Р-71)')),
      m(dropTrigger('zz_append_only', 'channel_data.inbound_notification'), smoke('append-only channel_data.inbound_notification')),
      m(dropTrigger('zz_no_truncate', 'channel_data.inbound_notification'), smoke('truncate channel_data.inbound_notification')),
      m(dropTrigger('zz_append_only', 'channel_data.offer_pricing_health'), smoke('append-only channel_data.offer_pricing_health')),
      m(dropTrigger('zz_no_truncate', 'channel_data.offer_pricing_health'), smoke('truncate channel_data.offer_pricing_health')),
    ],
  },
];

/** Строки таблицы, у которых нечего снимать: правило проверяло отсутствие объектов или свойства каталога, оставшиеся в проверке схемы */
export const R93_NOT_MUTATED = [
  { row: '1–11', why: 'свойства каталога остались в проверке схемы (0067)' },
  { row: '15', why: 'данные справочника НДС остались в проверке схемы (0067)' },
  { row: '36', why: 'правило проверяло отсутствие объектов входа' },
];

export const STEP26_ROWS = [
  {
    row: 'риск 31', invariant: 'уровень отставания работы планировщика хранится в базе: перезапуск и второй процесс алерт не повторяют',
    mutations: [
      m(dropConstraint('scheduled_job_lag_level_known', 'maintenance.scheduled_job'), smoke('a scheduled job with an unknown lag level (риск 31)')),
    ],
  },
  {
    row: 'OQ-182', invariant: 'разбор пропущенного снимка — от действующей учётной записи оператора платформы со вторым фактором; «выгружен после исправления» — только со сверкой ClickHouse',
    mutations: [
      m(dropTrigger('a_snapshot_export_skip_resolution_guard', 'maintenance.snapshot_export_skip_resolution'),
        smoke('a skipped snapshot resolved without a platform operator account (OQ-182)')),
      m(replaceInFunction('maintenance.snapshot_export_skip_resolution_guard()', 'o.operator_id = NEW.operator_id AND o.active', 'o.operator_id = NEW.operator_id'),
        smoke('a skipped snapshot resolved by a retired operator account (OQ-182)')),
      m(replaceInFunction('maintenance.snapshot_export_skip_resolution_guard()', 'IF NOT NEW.mfa THEN', 'IF false THEN'),
        smoke('a skipped snapshot resolved without the second factor (OQ-182)')),
      m(replaceInFunction('maintenance.partition_export_skip_guard()', "AND (r.resolution = 'LOSS_ACCEPTED'", 'AND (true'),
        smoke('a partition verified on the operator word that the snapshot was exported after the fix (OQ-182)')),
      m(dropConstraint('snapshot_export_skip_verification_rows', 'maintenance.snapshot_export_skip_verification'), smoke('a skip verification with no rows in ClickHouse (OQ-182)')),
      m(dropConstraint('snapshot_export_skip_verification_platform_tenant', 'maintenance.snapshot_export_skip_verification'), smoke('a skip verification that belongs to a tenant (OQ-182)')),
      m(dropConstraint('platform_operator_platform_tenant', 'platform.platform_operator'), smoke('a platform operator that belongs to a tenant (OQ-182)')),
      m(dropConstraint('platform_operator_issuer_url', 'platform.platform_operator'), smoke('a platform operator without an identity provider (OQ-182)')),
      m(dropConstraint('platform_operator_subject_present', 'platform.platform_operator'), smoke('a platform operator without a subject (OQ-182)')),
      m(dropConstraint('platform_operator_name_present', 'platform.platform_operator'), smoke('a platform operator without a name (OQ-182)')),
      m(dropTrigger('zz_append_only', 'maintenance.snapshot_export_skip_verification'), smoke('append-only maintenance.snapshot_export_skip_verification')),
      m(dropTrigger('zz_no_truncate', 'maintenance.snapshot_export_skip_verification'), smoke('truncate maintenance.snapshot_export_skip_verification')),
    ],
  },
  {
    row: 'OQ-180', invariant: 'цена входит в окно Omnibus и в суточную свёртку по времени, когда канал её применил',
    mutations: [
      m(dropTrigger('a_price_history_applied_guard', 'tenant_data.price_history_applied'),
        smoke('a price of a write the channel did not confirm marked with a time of application (OQ-180)')),
      m(replaceInFunction('tenant_data.price_history_applied_guard()', "AND w.final_status = 'APPLIED'", ''),
        smoke('a price of a write the channel reported a time for but did not apply marked with a time of application (OQ-180)')),
      m(dropTrigger('b_price_history_mark_applied', 'tenant_data.channel_write_history'),
        smoke('the time the channel applied a price is not recorded for its price history (OQ-180)', 'the Omnibus window counts the price at the time the channel applied it (OQ-180)')),
      m(replaceInFunction('tenant_data.omnibus_raw_prices(uuid,uuid,text,timestamp with time zone)', 'SELECT coalesce(ap.applied_at, h.accepted_at), h.amount_minor', 'SELECT h.accepted_at, h.amount_minor'),
        smoke('the Omnibus window uses the time the price was accepted, not applied (OQ-180)', 'the Omnibus window counts the price at the time the channel applied it (OQ-180)')),
      m(replaceInFunction('maintenance.close_price_days(timestamp with time zone,integer)', 'WHERE coalesce(ap.applied_at, h.accepted_at) >= day_start AND coalesce(ap.applied_at, h.accepted_at) < day_end', 'WHERE h.accepted_at >= day_start AND h.accepted_at < day_end'),
        node(T('omnibus-applied-time.pg.test.ts'), 'OQ-180', 'OQ-180: a price applied after midnight is rolled up into the day it was accepted', '^0$')),
      // Шаг 27, D [OQ-192]: правило «цена закрытых суток остаётся в них» заменено поправкой — мутации в строке OQ-192
      // Закрытие тенанта удаляет отметки времени применения: таблица названа в purge_tenant_data (правило проверки схемы)
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.price_history_applied', ", ''),
        verify('tenant_data\\.price_history_applied: tenant closure does not delete the table')),
      m(dropTrigger('zz_append_only', 'tenant_data.price_history_applied'), smoke('append-only tenant_data.price_history_applied')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.price_history_applied'), smoke('truncate tenant_data.price_history_applied')),
    ],
  },
];

export const STEP27_ROWS = [
  {
    row: 'Р-131', invariant: 'единица записи переходит в ENGINE только с объявленной себестоимостью товара',
    mutations: [
      m(dropTrigger('zw_write_scope_cost_required_guard', 'tenant_data.write_scope'), smoke('ENGINE without the declared unit cost (Р-131)')),
      m(replaceInFunction('tenant_data.write_scope_cost_required_guard()', "IF NEW.pricing_mode = 'ENGINE'", 'IF false'),
        smoke('ENGINE without the declared unit cost (Р-131)')),
      m(replaceInFunction('tenant_data.write_scope_has_cost(uuid,uuid,timestamp with time zone)', 'SELECT EXISTS (', 'SELECT true OR EXISTS ('),
        smoke('ENGINE without the declared unit cost (Р-131)')),
    ],
  },
  {
    row: 'OQ-192', invariant: 'подтверждение применения после закрытия суток переносит цену строкой-поправкой [Р-29]: свёртка не меняется, повтор пересчёта ничего не пишет',
    mutations: [
      m(replaceInFunction('maintenance.correct_closed_price_days(timestamp with time zone)', 'AND c.closed_at < m.recorded_at', 'AND false'),
        smoke('the closed day of acceptance is recomputed without the price that moved (Р-29, OQ-192)',
          'a late confirmation moves the price by a correction row, not by changing the rollup (Р-29, OQ-192)')),
      m(replaceInFunction('maintenance.correct_closed_price_days(timestamp with time zone)', "CONTINUE WHEN eff.corrected_by = 'HUMAN';", ''),
        smoke('the recomputation does not touch a day a person corrected (Р-29, OQ-192)',
          'a late confirmation moves the price by a correction row, not by changing the rollup (Р-29, OQ-192)')),
      m(replaceInFunction('maintenance.price_day_rollup(uuid,uuid,text,date,text)', 'coalesce(ap.applied_at, h.accepted_at) >= (p_day::timestamp AT TIME ZONE p_tz)', 'h.accepted_at >= (p_day::timestamp AT TIME ZONE p_tz)'),
        smoke('the price is counted in the day the channel applied it (OQ-192)',
          'a late confirmation moves the price by a correction row, not by changing the rollup (Р-29, OQ-192)')),
      m(dropTrigger('a_price_daily_system_correction_chain', 'tenant_data.price_daily_system_correction'),
        smoke('a system correction that does not continue the chain of the day (Р-29)')),
      m(dropConstraint('price_daily_system_correction_shape', 'tenant_data.price_daily_system_correction'),
        smoke('a system correction of a day with prices but without the amounts (Р-29)')),
      m(dropConstraint('price_daily_system_correction_bounds', 'tenant_data.price_daily_system_correction'),
        smoke('a system correction whose lowest price is above its highest (OQ-192)')),
      m(dropConstraint('price_daily_system_correction_reason_check', 'tenant_data.price_daily_system_correction'),
        smoke('a system correction with an unknown reason (OQ-192)')),
      m(dropTrigger('zz_append_only', 'tenant_data.price_daily_system_correction'), smoke('append-only tenant_data.price_daily_system_correction')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.price_daily_system_correction'), smoke('truncate tenant_data.price_daily_system_correction')),
      // Закрытие тенанта удаляет поправки: таблица названа в очистке (правило проверки схемы шага 27, задача F)
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', ", 'tenant_data.price_daily_system_correction'", ''),
        verify('tenant_data\\.price_daily_system_correction: tenant closure does not delete the table')),
    ],
  },
  {
    row: 'шаг 27, F', invariant: 'закрытие тенанта удаляет и таблицы данных канала, которые раньше ждали срока',
    mutations: [
      m(replaceInFunction('maintenance.purge_tenant_channel_data(uuid)', "'channel_data.pricing_halt_sample', ", ''),
        verify('channel_data\\.pricing_halt_sample: tenant closure does not delete the table')),
      m(replaceInFunction('maintenance.purge_tenant_channel_data(uuid)', "'channel_data.price_decision_snapshot_ref', ", ''),
        verify('channel_data\\.price_decision_snapshot_ref: tenant closure does not delete the table')),
      m(replaceInFunction('maintenance.purge_tenant_channel_data(uuid)', "'channel_data.pricing_strategy_undercut',", ''),
        verify('channel_data\\.pricing_strategy_undercut: tenant closure does not delete the table')),
    ],
  },
];

export const STEP28_ROWS = [
  {
    row: 'Р-134', invariant: 'массовый импорт себестоимости применяется целиком: строки живут только в транзакции своего пакета, пакет приносит ровно объявленное число строк, значения пакета не выдумываются',
    mutations: [
      m(dropTrigger('zd_cost_profile_import_guard', 'tenant_data.cost_profile'),
        smoke('a cost import row that belongs to a batch of another transaction (Р-134)')),
      m(replaceInFunction('tenant_data.cost_profile_import_guard()', 'IF batch_xmin IS NULL OR NOT tenant_data.row_in_current_transaction(batch_xmin) THEN', 'IF false THEN'),
        smoke('a cost import row that belongs to a batch of another transaction (Р-134)')),
      m(dropTrigger('ze_cost_import_all_or_nothing', 'tenant_data.cost_import'),
        smoke('a cost import that brings fewer rows than it declared (Р-134)')),
      m(replaceInFunction('tenant_data.cost_import_all_or_nothing()', 'IF brought <> NEW.row_count THEN', 'IF false THEN'),
        smoke('a cost import that brings fewer rows than it declared (Р-134)')),
      m(dropConstraint('cost_profile_import_source', 'tenant_data.cost_profile'), smoke('a cost row of source IMPORT without a batch (Р-134)')),
      m(dropConstraint('cost_import_source_format_check', 'tenant_data.cost_import'), smoke('a cost import of an unknown file format (Р-134)')),
      m(dropConstraint('cost_import_source_name_check', 'tenant_data.cost_import'), smoke('a cost import without a file name (Р-134)')),
      m(dropConstraint('cost_import_row_count_check', 'tenant_data.cost_import'), smoke('a cost import of no rows (Р-134)')),
      m(dropConstraint('cost_import_fingerprint_check', 'tenant_data.cost_import'), smoke('a cost import without the fingerprint of the preview (Р-134)')),
      m(dropConstraint('cost_import_skipped_rows_check', 'tenant_data.cost_import'), smoke('a cost import with a negative number of skipped rows (Р-134)')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.cost_import'),
        verify('tenant_data\\.cost_import: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.cost_import'), verify('tenant_data\\.cost_import: administrative INSERT is not written to the audit log')),
      m(dropTrigger('zz_append_only', 'tenant_data.cost_import'), smoke('append-only tenant_data.cost_import')),
      // Страж TRUNCATE у пакета наблюдаем только без внешнего ключа строк импорта: с ключом база всегда очищает обе таблицы, и
      // отказ даёт страж строк себестоимости — чужая защита [Р-99]. Мутация снимает обе связанные вещи, иначе её видит только сосед
      m(`${dropConstraint('cost_profile_import_batch_fk', 'tenant_data.cost_profile')}; ${dropTrigger('zz_no_truncate', 'tenant_data.cost_import')}`,
        smoke('truncate tenant_data.cost_import')),
      // Закрытие тенанта удаляет пакеты импорта: таблица названа в очистке (правило проверки схемы шага 27, задача F)
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', ", 'tenant_data.cost_import'", ''),
        verify('tenant_data\\.cost_import: tenant closure does not delete the table')),
    ],
  },
  {
    row: 'Р-135', critical: true, invariant: 'массовое изменение цен требует второго фактора, и разбиение на отдельные транзакции его не обходит (риск 17)',
    mutations: [
      m(dropTrigger('zc_cost_import_requires_mfa', 'tenant_data.cost_import'), smoke('a cost import without a second factor (Р-135)')),
      // Этот страж не должен мешать законному импорту: без раннего выхода по второму фактору он отказывал бы всем
      // Шаг 30 [Р-139]: ранний выход теперь «второй фактор сессии ИЛИ применяющееся задание импорта» — текст мутации обновлён вместе с ним
      m(replaceInFunction('tenant_data.cost_import_requires_mfa()', "IF security.second_factor_present(ARRAY['COST_IMPORT']) THEN RETURN NULL; END IF;", ''),
        smoke('a cost import batch and its row in one transaction are accepted (Р-134)')),
      m(dropTrigger('zf_cost_profile_mass_window_requires_mfa', 'tenant_data.cost_profile'),
        smoke('prices of more than five offers changed within ten minutes without a second factor (Р-135)')),
      m(replaceInFunction('tenant_data.mass_change_window_requires_mfa()', 'IF offers > 5 THEN', 'IF false THEN'),
        smoke('prices of more than five offers changed within ten minutes without a second factor (Р-135)')),
      // Окно длиной в ноль внутри одной транзакции незаметно: у всех её строк время транзакции. Видно его на правках, разложенных
      // по транзакциям, — там строки прежних транзакций перестают считаться
      m(replaceInFunction('tenant_data.mass_change_window_requires_mfa()', "window_start timestamptz := now() - interval '10 minutes';", 'window_start timestamptz := now();'),
        smoke('min_price of a sixth offer within ten minutes without a second factor (Р-135)')),
      // Признак второго фактора ставит база: без него окно считало бы и законные массовые правки
      m(dropTrigger('a_cost_profile_created_with_mfa', 'tenant_data.cost_profile'),
        smoke('a manual cost edit after a second-factor mass change is still accepted (Р-135)')),
      m(dropTrigger('a_min_price_created_with_mfa', 'tenant_data.min_price'),
        smoke('a manual min_price edit after a second-factor mass change is still accepted (Р-135)')),
      m(dropTrigger('a_max_price_created_with_mfa', 'tenant_data.max_price'),
        smoke('a manual max_price edit after a second-factor mass change is still accepted (Р-135)')),
      m(dropTrigger('zf_min_price_mass_window_requires_mfa', 'tenant_data.min_price'),
        smoke('min_price of a sixth offer within ten minutes without a second factor (Р-135)')),
      m(dropTrigger('zf_max_price_mass_window_requires_mfa', 'tenant_data.max_price'),
        smoke('max_price of a sixth offer within ten minutes without a second factor (Р-135)')),
      // Ревью шага 28, находка 1: без времени транзакции у версии себестоимости окно обходится датой задним числом
      m(dropTrigger('a1_cost_profile_transaction_time', 'tenant_data.cost_profile'),
        smoke('a backdated cost version from the administrative service (Р-135)')),
      m(replaceInFunction('tenant_data.cost_version_is_transaction_time()', 'IF NEW.created_at IS DISTINCT FROM now() THEN', 'IF false THEN'),
        smoke('a backdated cost version from the administrative service (Р-135)')),
      // Ревью шага 28, находка 2: гардрейл тенанта и аккаунта — изменение массовее любого импорта
      m(dropTrigger('zg_guardrail_wide_scope_requires_mfa', 'tenant_data.guardrail'),
        smoke('a tenant-wide guardrail without a second factor (Р-135)')),
      m(replaceInFunction('tenant_data.wide_guardrail_requires_mfa()', "IF NEW.scope_type IN ('TENANT', 'CHANNEL_ACCOUNT') THEN", 'IF false THEN'),
        smoke('a tenant-wide guardrail without a second factor (Р-135)')),
      // Ревью шага 28, находка 9: окно считает предложения; если считать строки, честная ручная правка упрётся в порог
      m(replaceInFunction('tenant_data.mass_change_window_requires_mfa()', "SELECT 'PRODUCT:' || coalesce(b.product_id, w.product_id)::text FROM tenant_data.min_price b",
        "SELECT 'MIN:' || b.min_price_id::text FROM tenant_data.min_price b"),
        smoke('onboarding of offer 3 in the window is accepted without a second factor (Р-135)'),
        smoke('cost and both bounds of a fifth offer in the window are accepted without a second factor (Р-135)')),
    ],
  },
  {
    row: 'Р-138', invariant: 'комиссия от продавца — свой источник оценки и не смешивается с тарифной таблицей репозитория; пол считается по большей оценке',
    mutations: [
      m(dropConstraint('fee_estimate_source_check', 'channel_data.fee_estimate'), smoke('a fee estimate of an unknown source (Р-138)')),
      m(dropConstraint('fee_estimate_seller_declared_has_no_schedule_version', 'channel_data.fee_estimate'),
        smoke('a seller-declared fee carrying a schedule version (Р-138)')),
      m(dropConstraint('fee_estimate_schedule_version_iff', 'channel_data.fee_estimate'),
        smoke('a fee schedule estimate without its version (Р-32)')),
      // Пол считается по САМОЙ ДОРОГОЙ оценке: если брать последнюю из перебора, заниженная комиссия опускает пол [Р-83]
      m(replaceInFunction('tenant_data.effective_price_floor(uuid,uuid,timestamptz)',
        'margin_floor_minor := greatest(coalesce(margin_floor_minor, 0), candidate);',
        'margin_floor_minor := candidate;'),
        node(T('cost-import.pg.test.ts'), 'Р-138',
          ['пол считается по большей комиссии, а не по объявленной продавцом', 'дороже — не значит «больше ставка»: пол посчитан по оценке с фиксированной частью'], 'false')),
      // Задача D шага 29: гардрейл шире предложения попадает в окно массовой правки
      m(replaceInFunction('tenant_data.mass_change_window_requires_mfa()', 'IF wide THEN', 'IF false THEN'),
        smoke('a manual edit right after a tenant-wide guardrail change (Р-135)')),
    ],
  },
  {
    row: 'Р-133', invariant: 'вид повтора работы хранится в базе: у внутренних работ пауза растёт от минуты, у работ канала — от периода работы',
    mutations: [
      m(dropConstraint('scheduled_job_retry_kind_known', 'maintenance.scheduled_job'), smoke('a scheduled job with an unknown retry kind (Р-133)')),
    ],
  },
];

export const STEP30_ROWS = [
  {
    row: 'Р-139', critical: true, invariant: 'массовая операция — фоновое задание: создаёт человек со вторым фактором и правом, ведёт роль исполнителя, итог не переписывается',
    mutations: [
      // Создание задания — административная запись человека: автор и аудит [Р-97]
      /**
       * Страж и аудит административной записи на таблице заданий. Своя проверка — правило проверки схемы: на этой таблице
       * «человек в сессии» дублируется столбцом автора (NOT NULL), а проверка участника из стража удалена ещё шагом 19 как
       * дубль журнала аудита [Р-104]. Правило же видит ровно отсутствие стража.
       */
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.bulk_job'),
        verify('tenant_data\\.bulk_job: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.bulk_job'),
        smoke('creating a bulk job is written to the audit log (Р-97)'),
        verify('tenant_data\\.bulk_job: administrative INSERT is not written to the audit log')),
      // Р-135: второй фактор предъявляется при создании задания, меняющего цены; ставит признак база, а не вызывающий [Р-90]
      m(dropTrigger('zb_bulk_job_requires_mfa', 'tenant_data.bulk_job'), smoke('cost import job created without a second factor (Р-135, Р-139)')),
      m(dropTrigger('a_bulk_job_created_with_mfa', 'tenant_data.bulk_job'),
        smoke('the database sets the second factor of a bulk job, not the caller (Р-90)')),
      // Р-100: право — по тому, что задание делает; выгрузка доказательства доступна и зрителю
      m(dropTrigger('zc_bulk_job_requires_right', 'tenant_data.bulk_job'), smoke('cost import job created by an inventory manager with a second factor (Р-100, Р-139)')),
      // Аренда: чужую живую аренду не перехватить и не отпустить — иначе задание применилось бы дважды
      m(dropTrigger('a_bulk_job_lease_guard', 'tenant_data.bulk_job'),
        smoke('another process takes a live lease of a bulk job (Р-139)'),
        smoke('another process releases a live lease of a bulk job (Р-139)')),
      // Итог задания неизменяем, и задание не прыгает через состояния
      m(dropTrigger('b_bulk_job_status_forward_only', 'tenant_data.bulk_job'),
        smoke('a finished bulk job is started again (Р-139)'),
        smoke('a pending bulk job jumps straight to succeeded (Р-139)')),
      // Виды значений строки задания: экран хода читает их как данность
      /**
       * Шаг 34: неизвестный вид задания отклоняют теперь ДВЕ защиты — эта проверка значений и страж создания, у которого
       * больше нет ветки «иначе» (виду без права достаётся право, которого нет ни у кого). Смоук «unknown kind» без проверки
       * значений по-прежнему получает отказ, но чужой, — своей поимкой он быть перестал [Р-99]. Собственная роль проверки —
       * быть ПЕРЕЧНЕМ видов для правил схемы: без неё правило 14е не находит ни одного вида и обязано сказать это.
       */
      m(dropConstraint('bulk_job_kind_known', 'tenant_data.bulk_job'), verify('rule 14е found no bulk job kind accepted by the table: the rule checks nothing')),
      m(dropConstraint('bulk_job_status_known', 'tenant_data.bulk_job'), smoke('bulk job in an unknown status')),
      m(dropConstraint('bulk_job_phase_known', 'tenant_data.bulk_job'), smoke('bulk job in an unknown phase')),
      m(dropConstraint('bulk_job_total_non_negative', 'tenant_data.bulk_job'), smoke('bulk job with a negative total')),
      m(dropConstraint('bulk_job_done_non_negative', 'tenant_data.bulk_job'), smoke('bulk job with a negative progress')),
      m(dropConstraint('bulk_job_attempts_non_negative', 'tenant_data.bulk_job'), smoke('bulk job with a negative attempt count')),
      m(dropConstraint('bulk_job_lease_pair', 'tenant_data.bulk_job'), smoke('bulk job leased by nobody until a moment')),
      m(dropConstraint('bulk_job_finished_has_outcome', 'tenant_data.bulk_job'), smoke('bulk job finished without a moment of finishing')),
      m(dropConstraint('bulk_job_failed_has_reason', 'tenant_data.bulk_job'), smoke('bulk job failed without a reason')),
      // Файл задания [OQ-202]: продавец сверяет контрольную сумму с тем, что скачал
      m(dropConstraint('bulk_job_artifact_file_name_check', 'tenant_data.bulk_job_artifact'), smoke('artifact with an empty file name')),
      m(dropConstraint('bulk_job_artifact_content_type_check', 'tenant_data.bulk_job_artifact'), smoke('artifact of a kind the console cannot show')),
      // Шаг 32 [Р-104]: проверка формата суммы удалена как дубль — страж Р-145 требует не «похоже на сумму», а «эта сумма этого файла»
      m(dropConstraint('bulk_job_artifact_rows_count_check', 'tenant_data.bulk_job_artifact'), smoke('artifact with a negative row count')),
      /**
       * OQ-207 (шаг 31): отмена и предел очереди. Отмена — административная запись ЧЕЛОВЕКА: у неё автор и строка аудита, как
       * у создания задания; очередь тенанта одна, и без предела один участник задерживает массовые операции всех остальных.
       */
      m(dropTrigger('a0_admin_write_person_update', 'tenant_data.bulk_job'),
        verify('tenant_data\\.bulk_job: administrative UPDATE without the person guard')),
      m(dropTrigger('zz_admin_write_audit_update', 'tenant_data.bulk_job'),
        smoke('cancelling a bulk job is written to the audit log (Р-97)'),
        verify('tenant_data\\.bulk_job: administrative UPDATE is not written to the audit log')),
      m(dropTrigger('zd_bulk_job_queue_limit', 'tenant_data.bulk_job'), smoke('a member queues more bulk jobs than their own limit (OQ-207)')),
      // Отмена — только у ждущего задания: применение целиком или никак, и на полпути его не отменяют [Р-134]
      m(replaceInFunction('tenant_data.bulk_job_status_forward_only()', "IF NEW.status = 'CANCELLED' AND OLD.status <> 'PENDING' THEN", 'IF false THEN'),
        smoke('a running bulk job is cancelled halfway (Р-134, OQ-207)')),
      /**
       * Сам механизм «второй фактор предъявлен при создании задания» [Р-139]. Снимаем по одному условию: вид задания, живая
       * аренда, состояние «выполняется» и признак второго фактора при создании. Без каждого из них массовое изменение цен
       * открывается тем, чем открываться не должно, — и это ловит свой тест.
       */
      m(replaceInFunction('security.second_factor_present(text[])', 'AND j.kind = ANY (p_kinds)', 'AND true'),
        node(T('cost-import.pg.test.ts'), 'задание НЕ ТОГО вида', 'задание выгрузки не открывает импорт себестоимости', '^APPLIED$')),
      /**
       * Р-143 (шаг 31): записи задания, которому второй фактор предъявлен при создании, помечаются подтверждёнными. Иначе
       * окно массовой правки [Р-135] считает своими ровно те правки, которые человек только что подтвердил.
       */
      m(replaceInFunction('tenant_data.mark_created_with_mfa()', "security.second_factor_present(ARRAY['COST_IMPORT', 'BOUNDS_EDIT'])", 'security.session_mfa()'),
        node(T('cost-import.pg.test.ts'), 'помечена как подтверждённая вторым фактором',
          'запись задания подтверждена вторым фактором, который человек предъявил при его создании', '^false$')),
      m(replaceInFunction('security.second_factor_present(text[])', 'AND j.created_with_mfa', 'AND true'),
        node(T('cost-import.pg.test.ts'), 'не открывает массовую правку',
          'массовая правка под заданием без второго фактора не проходит', '^APPLIED$')),
      m(replaceInFunction('security.second_factor_present(text[])', "AND j.status = 'RUNNING' AND j.lease_until > now()", 'AND true'),
        node(T('cost-import.pg.test.ts'), 'завершённое задание', 'завершённое задание не открывает массовое изменение', '^APPLIED$')),
      /**
       * Р-143 (шаг 31), OQ-210: вид задания, которому второй фактор не нужен, не может стоять в списке стража. Ровно эта
       * ошибка и была на шаге 30 у стража широкого гардрейла, и нашла её тогда мутационная проверка, а не правило схемы.
       */
      /**
       * Сам список видов, которым второй фактор не нужен (находка 9 ревью шага 31). Добавить в него вид, который МЕНЯЕТ цены,
       * значит снять право `MANAGE_PRICING` при создании такого задания — первый рубеж, — и правило 14г этого не увидит: оно
       * смотрит на аргументы стражей, а не на сам список.
       */
      m(replaceInFunction('security.read_only_job_kinds()', "ARRAY['BOUNDS_PLAN', 'STRATEGY_PREVIEW', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT']",
        "ARRAY['BOUNDS_PLAN', 'STRATEGY_PREVIEW', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT', 'COST_IMPORT']"),
        smoke('cost import job created by an inventory manager with a second factor (Р-100, Р-139)')),
      m(replaceInFunction('tenant_data.cost_import_requires_mfa()', "ARRAY['COST_IMPORT']", "ARRAY['COST_IMPORT', 'PRICE_EVIDENCE']"),
        verify('a bulk job kind that needs no second factor \\(PRICE_EVIDENCE\\) opens an operation that needs one')),
      // Страж широкого гардрейла требует второго фактора ЧЕЛОВЕКА: задание пол маржи всего тенанта не меняет [Р-139]
      m(replaceInFunction('tenant_data.wide_guardrail_requires_mfa()', 'IF security.session_mfa() THEN RETURN NULL; END IF;',
        "IF security.second_factor_present(ARRAY['PRICE_EVIDENCE']) THEN RETURN NULL; END IF;"),
        node(T('cost-import.pg.test.ts'), 'не открывает гардрейл уровня тенанта',
          'гардрейл всего тенанта требует второго фактора человека', '^accepted$')),
    ],
  },

];

/**
 * Шаг 32 [Р-145]: выгрузка идёт ОДНИМ путём, и база это проверяет. До шага 32 у таблицы файлов задания не было ни одной
 * защиты: файл клался любому заданию, с любой контрольной суммой, любому виду задания. Каждый страж снимается своей мутацией.
 */
export const STEP32_ROWS = [
  {
    row: 'Р-145', critical: true,
    invariant: 'файл задания собирается одним путём: контрольную сумму считает база, файл кладётся к своему идущему заданию и только у вида, который файлы делает',
    mutations: [
      // Сумма, объявленная тем же кодом, который собрал файл, подтверждает только себя: база считает её сама
      m(dropTrigger('a_bulk_job_artifact_digest_matches', 'tenant_data.bulk_job_artifact'),
        smoke('a file whose checksum does not match its content (Р-145)')),
      // Файл кладётся к СВОЕМУ идущему заданию: процесс, потерявший аренду, не дописывает чужое
      m(replaceInFunction('tenant_data.bulk_job_artifact_own_job()',
        "IF j.status <> 'RUNNING' OR j.lease_until <= now()\n     OR j.lease_owner IS DISTINCT FROM nullif(current_setting('app.bulk_lease_owner', true), '') THEN",
        'IF false THEN'),
        smoke('a file written to a job this process does not lease (Р-145)')),
      // Файл бывает только у вида задания, который файлы и делает
      m(replaceInFunction('tenant_data.bulk_job_artifact_own_job()',
        'IF j.kind NOT IN (SELECT k FROM security.file_producing_job_kinds() AS k) THEN', 'IF false THEN'),
        smoke('a file attached to a job kind that gives the seller no file (Р-145)')),
      // Сам список видов, отдающих файл: добавить в него вид, который файлов не делает, — снять страж для него
      // Шаг 99: импорт себестоимости файла больше не отдаёт, отдают шаблон и примерка (0193) — текст списка другой, проверка та же
      m(replaceInFunction('security.file_producing_job_kinds()', "ARRAY['IMPORT_TEMPLATE', 'IMPORT_CHECK', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT']",
        "ARRAY['IMPORT_TEMPLATE', 'IMPORT_CHECK', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT', 'BOUNDS_EDIT']"),
        smoke('a file attached to a job kind that gives the seller no file (Р-145)')),
      /**
       * Правило 14д: список называет вид, которого нет. Опечатка молча выводит вид из-под правила, и ни один тест её не
       * заметит — каждый смотрит на свой вид. Ловит это только проверка схемы.
       */
      m(replaceInFunction('security.file_producing_job_kinds()', "'PRICE_FEED_EXPORT'", "'PRICE_FEED_EXPORTS'"),
        verify('names a bulk job kind that does not exist: PRICE_FEED_EXPORTS')),
    ],
  },
  {
    row: 'Р-143 (шаг 32, D)',
    invariant: 'чужое задание отменяет тот, у кого есть право на ЕГО вид операции; своё — любой участник',
    mutations: [
      m(dropTrigger('ze_bulk_job_cancel_requires_right', 'tenant_data.bulk_job'),
        smoke('a member cancels the bounds diff job of another member without the right to it (Р-143)')),
      // Сам разбор видов: объявить экран различий «только просмотром» значит отдать чужую начатую правку любому участнику
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "p_kind IN ('PRICE_EVIDENCE', 'PRICE_FEED_EXPORT')", 'true'),
        smoke('a member cancels the bounds diff job of another member without the right to it (Р-143)')),
    ],
  },
];

/**
 * Шаг 36 [Р-156, Р-157]: алерт в базе и его доставка владельцу, отгрузка до подтверждения резервации. Каждая новая защита —
 * своя строка при создании [Р-108], и каждая ловится своей проверкой [Р-99].
 */
export const STEP36_ROWS = [
  {
    row: 'Р-157',
    invariant: 'отгруженную резервацию нельзя закрыть как свободную: товар уже уехал со склада',
    mutations: [
      m(dropConstraint('reservation_shipped_before_close', 'channel_data.reservation'),
        smoke('release a shipped reservation as free stock (Р-157)')),
    ],
  },
  {
    row: 'Р-156',
    invariant: 'алерт неизменяем, поднимается недоставленным, доставка отмечается один раз и видом, который соответствует уровню',
    mutations: [
      m(dropConstraint('alert_delivered_names_kind', 'tenant_data.alert'), smoke('delivery recorded without naming how (Р-156)')),
      m(dropConstraint('alert_digest_is_warning_only', 'tenant_data.alert'), smoke('a CRITICAL alert delivered as an hourly digest (Р-156)')),
      m(dropConstraint('alert_severity_known', 'tenant_data.alert'), smoke('an alert of an unknown severity (Р-156)')),
      m(dropConstraint('alert_code_shape', 'tenant_data.alert'), smoke('an alert code that is not a code (Р-156)')),
      // Неизменяемость события держится правом ПО СТОЛБЦАМ: дай доставке всю таблицу — и она перепишет код события
      m('GRANT UPDATE ON tenant_data.alert TO repracer_alert_delivery', smoke('rewriting the code of a raised alert (Р-156)')),
      // Поднять алерт «уже доставленным» — получить отметку, не отправив письма
      m(replaceInFunction('tenant_data.alert_before_write()',
        "IF NEW.delivered_at IS NOT NULL THEN\n      RAISE EXCEPTION 'an alert cannot be raised as already delivered (Р-156)' USING ERRCODE = 'integrity_constraint_violation';\n    END IF;", ''),
        smoke('an alert raised as already delivered (Р-156)')),
      // Вторая отметка доставки скрыла бы второе письмо о том же событии
      m(replaceInFunction('tenant_data.alert_before_write()', 'IF OLD.delivered_at IS NOT NULL THEN', 'IF false THEN'),
        smoke('recording a second delivery of the same alert (Р-156)')),
      // Находка 5 ревью шага 36: правка доставленной строки, не трогающая время доставки, переставляла его молча
      m(replaceInFunction('tenant_data.alert_before_write()', 'IF OLD.delivered_at IS NOT NULL THEN', 'IF OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS DISTINCT FROM OLD.delivered_at THEN'),
        smoke('changing a delivered alert without touching the delivery time (Р-156)')),
      /**
       * Шаг 40 [Р-166]: страж сузился — у ДОСТАВЛЕННОЙ строки меняются ровно два столбца отметки «оператор увидел» и
       * ни один другой. Снимите внутреннее сравнение — и доставленную строку можно переписать целиком, заодно с
       * доказательством отправки; ловит это та же проверка, что нашла находку 5 ревью шага 36
       */
      m(replaceInFunction('tenant_data.alert_before_write()',
        "IF to_jsonb(NEW) - 'acknowledged_at' - 'acknowledged_by' IS DISTINCT FROM to_jsonb(OLD) - 'acknowledged_at' - 'acknowledged_by' THEN", 'IF false THEN'),
        smoke('changing a delivered alert without touching the delivery time (Р-156)')),
      m(dropConstraint('alert_details_object', 'tenant_data.alert'), smoke('alert details that are not an object (Р-156)')),
      m(dropConstraint('alert_delivery_kind_known', 'tenant_data.alert'), smoke('delivery of an unknown kind (Р-156)')),
      m(dropConstraint('alert_delivery_attempts_non_negative', 'tenant_data.alert'), smoke('a negative number of delivery attempts (Р-156)')),
    ],
  },
];

/**
 * Шаг 37 [Р-160, Р-161]: гость публичного демо и язык тенанта. Гостевое членство заводится БЕЗ приглашения (исключение из
 * Р-98), и держат его стражи, а не интерфейс: демо-тенант, неизменная роль, ни одного задания.
 */
export const STEP37_ROWS = [
  {
    row: 'Р-160',
    invariant: 'гость демо: только в демо-тенанте, роль не повышается, заданий не создаёт — даже «ничего не меняющих»',
    mutations: [
      m(dropTrigger('b_membership_guest_demo_only', 'tenant_data.membership'),
        smoke('a guest of a tenant that is not a demo (Р-160)')),
      // Шаг 98 [Р-222]: «гость не повышается» держит ограничение «GUEST — тогда и только тогда, когда членство гостевое» (страж смены роли
      // гостя стал его дублем и удалён, Р-104); то же ограничение не даёт назначить человеку техническую роль гостя
      m(dropConstraint('membership_guest_role', 'tenant_data.membership'),
        smoke('a demo guest is promoted to a pricing manager (Р-160)'), smoke('a demo guest is promoted to a manager (Р-160, Р-222)'),
        smoke('an owner invites a person with the technical guest role (Р-222)')),
      m(dropTrigger('zz_bulk_job_no_guest', 'tenant_data.bulk_job'),
        smoke('a demo guest creates a price evidence job (Р-160)')),
      // Издатель гостя закреплён в базе: снимите проверку — и публичная кнопка заведёт привязку к настоящему поставщику
      m(replaceInFunction('security.create_demo_guest(uuid, text, text, text)',
        "IF p_issuer IS DISTINCT FROM security.guest_issuer() THEN", 'IF false THEN'),
        smoke('a guest linked to the identity provider of the sellers (Р-160, Р-98)')),
    ],
  },
  {
    row: 'Р-161',
    invariant: 'язык тенанта — из списка словаря консоли: письмо на языке, которого у нас нет, ушло бы кодами',
    mutations: [
      m(dropConstraint('tenant_locale_known', 'tenant_data.tenant'),
        smoke('a tenant language the console dictionary does not have (Р-161)')),
    ],
  },
];

/**
 * Шаг 35 [Р-152, Р-153, Р-154]: путь «только остатки», экраны остатков, права остатков. Каждая новая защита — своя строка
 * при создании [Р-108], и каждая ловится своей проверкой [Р-99].
 */
export const STEP35_ROWS = [
  {
    row: 'Р-152',
    invariant: 'путь онбординга — один из двух названных; состояние шагов остатков выводится из данных; импорт остатков — задание с правом на каталог',
    mutations: [
      m(dropConstraint('onboarding_path_known', 'tenant_data.onboarding_progress'), smoke('the onboarding path is a name that does not exist (Р-152)')),
      // Источник «есть», когда он ОТДАЛ остаток: без этого условия шаг зеленеет от пустого источника
      m(replaceInFunction('tenant_data.onboarding_status(uuid)',
        "AND EXISTS (SELECT 1 FROM tenant_data.stock_pool pl WHERE pl.tenant_id = p_tenant_id AND pl.stock_source_id = src.stock_source_id\n                             AND (pl.on_hand > 0 OR pl.source_as_of IS NOT NULL))",
        ''),
        smoke('a stock source without a single figure is not counted as delivering (Р-152)')),
      // Шаг синхронизации считает ВКЛЮЧЁННЫЕ единицы; без условия он считал бы все заведённые
      m(replaceInFunction('tenant_data.onboarding_status(uuid)', 'count(*) FILTER (WHERE q.quantity_sync_enabled)::int', 'count(*)::int'),
        smoke('the sync step follows the enabled quantity scopes (Р-152)')),
      // Сужение набора в шаге синхронизации (находка 17 ревью шага 35): без условия шаг считает весь каталог
      m(replaceInFunction('tenant_data.onboarding_status(uuid)',
        "OR om.price_write_scope_id = ANY (ARRAY(SELECT unnest(c.ids) FROM chosen c)))", 'OR true)'),
        smoke('the sync step follows the narrowed set like every other step (Р-152)')),
      // Право вида задания: остатки ведёт тот, кто ведёт каталог, — не тот, кто правит цены
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "WHEN p_kind IN ('STOCK_IMPORT', 'STOCK_SYNC_ENABLE') THEN 'MANAGE_CATALOG'", "WHEN p_kind IN ('STOCK_IMPORT', 'STOCK_SYNC_ENABLE') THEN 'MANAGE_PRICING'"),
        smoke('an inventory manager creates a stock import job (Р-152)')),
      // Административное действие таблиц остатков: MANAGE_CATALOG; поставить MANAGE_PRICING значит отдать остатки тому, кто правит цены
      m(replaceInFunction('security.admin_write_action(text)', "('tenant_data.stock_source', 'MANAGE_CATALOG')", "('tenant_data.stock_source', 'MANAGE_PRICING')"),
        smoke('an inventory manager creates a stock source (Р-152)')),
      // Ключ Inbound API — своя строка матрицы и своя проверка [Р-108, находка 16 ревью шага 35]: одна строка не сторожит другую
      m(replaceInFunction('security.admin_write_action(text)', "('tenant_data.inbound_api_key', 'MANAGE_CATALOG')", "('tenant_data.inbound_api_key', 'MANAGE_PRICING')"),
        smoke('an inventory manager creates an inbound API key (Р-152)')),
    ],
  },
  {
    row: 'Р-105 (шаг 35)',
    invariant: 'шестая запись остатка в сессии: проверка «цена равна решению» не читает price_decision у записи количества',
    mutations: [
      // Вернуть проверку в ОДНО выражение с field = 'PRICE' — и с шестого исполнения роль остатков получает отказ права
      m(replaceInFunction('tenant_data.channel_write_before_insert()',
        "IF NEW.field = 'PRICE' THEN\n    IF NOT EXISTS (", "IF true THEN\n    IF NEW.field = 'PRICE' AND NOT EXISTS ("),
        smoke('the stock role creates the sixth quantity write of a session (Р-105, шаг 35)')),
    ],
  },
];

/**
 * Шаг 34 [Р-149, Р-150, Р-151]: онбординг, канал без доступов, демо-тенант.
 */
export const STEP34_ROWS = [
  {
    row: 'Р-150',
    invariant: 'канал без доступов — честное состояние: ждущий доступа аккаунт называет, чего ждёт, кодами из списка; активный без ключей невозможен',
    mutations: [
      m(dropConstraint('channel_account_awaiting_names_blockers', 'tenant_data.channel_account'),
        smoke('a channel account awaiting access without naming what it waits for (Р-150)'),
        smoke('an active channel account that names access blockers (Р-150)')),
      m(dropTrigger('a_channel_account_blockers_known', 'tenant_data.channel_account'),
        smoke('a channel account names an access blocker that does not exist (Р-150)')),
      m(dropConstraint('channel_account_credentials_unless_no_access', 'tenant_data.channel_account'),
        smoke('an active channel account without credentials (Р-150)')),
    ],
  },
  {
    row: 'Р-151',
    invariant: 'признак демо задаётся при создании и не меняется — этим же платформенный тенант демо быть не может',
    mutations: [
      m(dropTrigger('a_tenant_demo_is_immutable', 'tenant_data.tenant'),
        smoke('a customer tenant is turned into a demo after creation (Р-151)'), smoke('the platform tenant is marked as a demo (Р-151)')),
    ],
  },
  {
    row: 'Р-149',
    invariant: 'путь онбординга: один на тенанта, сужение не бывает пустым; запись — человеком и в аудит; включение движка набора — задание со СВОИМ правом',
    mutations: [
      m(dropConstraint('onboarding_progress_tenant_id_key', 'tenant_data.onboarding_progress'), smoke('a second onboarding path for the same tenant (Р-149)')),
      m(dropConstraint('onboarding_narrowed_set_not_empty', 'tenant_data.onboarding_progress'), smoke('the onboarding set is narrowed to nothing (Р-131, Р-149)')),
      m(dropTrigger('a0_admin_write_person', 'tenant_data.onboarding_progress'),
        verify('tenant_data\\.onboarding_progress: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit', 'tenant_data.onboarding_progress'),
        smoke('starting the onboarding is written to the audit log (Р-97)'),
        verify('tenant_data\\.onboarding_progress: administrative INSERT is not written to the audit log')),
      // Право по виду [Р-143]: одно на создание и на отмену. Снять его у стража создания — значит пустить зрителя
      m(replaceInFunction('tenant_data.bulk_job_requires_right()', "needed := coalesce(security.bulk_job_cancel_action(NEW.kind), 'NO_DECLARED_RIGHT');",
        "needed := 'VIEW_PRICING';"),
        smoke('an inventory manager creates a repricing enablement job (Р-143)')),
      // Объявить включение «как всё остальное» — значит отнять его у оператора: он включает движок, но цен не правит
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "WHEN p_kind = 'REPRICING_ENABLE' THEN 'ENABLE_REPRICING'", "WHEN p_kind = 'REPRICING_ENABLE' THEN 'MANAGE_PRICING'"),
        smoke('an operator creates a repricing enablement job (Р-143, Р-149)')),
      /**
       * Правило 14е: у каждого вида задания, который принимает таблица, есть право на отмену, известное матрице. Вид, для
       * которого функция отдаёт неизвестное действие, — это вид без решения о праве.
       */
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "WHEN p_kind = 'REPRICING_ENABLE' THEN 'ENABLE_REPRICING'", "WHEN p_kind = 'REPRICING_ENABLE' THEN 'NO_SUCH_RIGHT'"),
        verify('bulk job kind REPRICING_ENABLE has no cancel right known to the permission matrix')),
      // Тот самый случай, ради которого правило написано (ревью шага 34, находка 1): вид ДОБАВИЛИ, а о праве забыли
      m(`ALTER TABLE tenant_data.bulk_job DROP CONSTRAINT bulk_job_kind_known;
         ALTER TABLE tenant_data.bulk_job ADD CONSTRAINT bulk_job_kind_known CHECK (kind IN ('COST_IMPORT', 'BOUNDS_EDIT', 'BOUNDS_PLAN',
           'STRATEGY_ASSIGN', 'STRATEGY_PREVIEW', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT', 'REPRICING_ENABLE', 'KIND_WITHOUT_A_RIGHT'))`,
        verify('bulk job kind KIND_WITHOUT_A_RIGHT has no cancel right known to the permission matrix')),
      // Положительный контроль правила («проверки видов нет — правило говорит это») — своя проверка строки Р-139: мутация та же
    ],
  },
];

/**
 * Шаг 40 [Р-165, Р-166]: панель оператора платформы. Держится она не интерфейсом: у роли панели нет прав ни на одну
 * таблицу, а каждое из четырёх действий требует ДЕЙСТВУЮЩЕЙ учётной записи и второго фактора. Каждая мутация ниже —
 * это ровно тот способ, которым панель превратилась бы в доступ ко всем тенантам сразу [Р-97].
 */
export const STEP40_ROWS = [
  {
    row: 'Р-165',
    invariant: 'действие панели: действующая учётная запись оператора и второй фактор; отозванная запись не отличается от несуществующей',
    mutations: [
      m(replaceInFunction('security.operator_acting(uuid)',
        "SELECT o.display_name INTO name FROM platform.platform_operator o WHERE o.operator_id = p_operator_id AND o.active;",
        "SELECT o.display_name INTO name FROM platform.platform_operator o WHERE o.operator_id = p_operator_id;"),
        smoke('a revoked operator account acts (Р-165)')),
      m(replaceInFunction('security.operator_acting(uuid)', "IF coalesce(current_setting('app.auth_mfa', true), '') <> 'on' THEN", 'IF false THEN'),
        smoke('the operator acknowledges an alert without a second factor (Р-165)'),
        smoke('the operator creates a tenant without a second factor (Р-165)')),
    ],
  },
  {
    row: 'Р-166',
    invariant: 'ровно четыре действия: приглашение уходит владельцу, отметка «увиден» ставится один раз, данных продавца панель не видит',
    mutations: [
      m(replaceInFunction('security.operator_invite_owner(uuid, uuid, text, bytea, interval)',
        "IF NOT EXISTS (SELECT 1 FROM tenant_data.membership m JOIN platform.app_user u ON u.user_id = m.user_id\n                  WHERE m.tenant_id = p_tenant_id AND m.role = 'OWNER' AND u.email = lower(btrim(p_email))) THEN",
        'IF false THEN'),
        smoke('the operator invites an address that is not the owner (Р-166)')),
      m(replaceInFunction('security.operator_acknowledge_alert(uuid, uuid, uuid)',
        'AND acknowledged_at IS NULL;', ';'),
        smoke('the same alert is acknowledged twice (Р-166)')),
      /**
       * Задача D шага 40: оператор видит ОПЕРАЦИОННОЕ состояние и не видит денег продавца. Это не намерение и не
       * договорённость — это отсутствие права, и каждая строка ниже возвращает его обратно.
       */
      m('GRANT SELECT ON tenant_data.cost_profile TO repracer_operator', smoke('the operator reads the unit cost of a tenant (шаг 40, D)')),
      m('GRANT SELECT ON tenant_data.min_price TO repracer_operator', smoke('the operator reads the price floors of a tenant (шаг 40, D)')),
      m('GRANT SELECT ON channel_data.price_decision TO repracer_operator', smoke('the operator reads the price decisions of a tenant (шаг 40, D)')),
      m('GRANT SELECT ON tenant_data.tenant TO repracer_operator', smoke('the operator reads the tenants table directly (Р-165)')),
      /**
       * Находка 4 ревью шага 40: четыре защиты панели жили без своей проверки. Три из них проверяемы, и вот они.
       * Самая опасная — политика, отделяющая аудит ОПЕРАТОРОВ от аудита продавцов: расширь её до `USING (true)`, и
       * панель увидит все административные действия всех тенантов.
       */
      m("ALTER POLICY operator_actions_audit ON audit.audit_event TO repracer_operator_actions USING (true)",
        smoke('the operator sees the audit log of a seller (Р-165)', 'the operator does not see the audit log of sellers (Р-165)')),
      m('GRANT EXECUTE ON FUNCTION security.operator_audit(uuid, uuid, text, text, uuid, jsonb) TO repracer_operator',
        smoke('the operator writes the audit log directly (Р-165)')),
      // Функции панели не исполняет кто попало: у них отозван PUBLIC, и это проверяет путь решения своей ролью
      m('GRANT EXECUTE ON FUNCTION platform.operator_tenants() TO PUBLIC',
        smoke('the decision path calls a read screen of the operator panel (Р-96)')),
      m('GRANT EXECUTE ON FUNCTION security.operator_create_tenant(uuid, uuid, text, text, uuid, text, text) TO PUBLIC',
        smoke('the decision path creates a tenant through the operator panel (Р-96)')),
      // Приглашение панели — только ПЕРВЫЙ вход владельца пилота [находка 7 ревью шага 40]
      m(replaceInFunction('security.operator_invite_owner(uuid, uuid, text, bytea, interval)',
        'JOIN platform.external_identity e ON e.user_id = m.user_id', 'JOIN platform.external_identity e ON false'),
        smoke('the operator invites an owner who already has a sign-in (Р-98)')),
      // Язык пилота ставит действие оператора; без этой строки у каждого пилота немецкий, и письмо уходит не на его языке
      m(replaceInFunction('security.operator_create_tenant(uuid, uuid, text, text, uuid, text, text)',
        'UPDATE tenant_data.tenant SET locale = p_locale WHERE tenant_id = p_tenant_id;', ''),
        smoke('the language of the pilot is not the one the operator named (Р-161)', 'the pilot is created in the language its owner reads (Р-161)')),
      /**
       * Строки для остановки цен здесь НЕТ намеренно [Р-104, прецедент шага 38]: дайте роли панели INSERT на
       * `tenant_data.price_stop` — и отказ придёт от СОСЕДНЕЙ защиты (страж остановки читает членства, и права на них у
       * панели тоже нет), то есть своей проверкой мутация не ловится. Прогон это и показал; сама проверка остановки
       * в смоуке остаётся и названа там же.
       */
    ],
  },
];

/**
 * Шаг 41 [Р-169…Р-171]: теневой режим. Инвариант «ни одна запись не уходит из тени» держат ТРИ механизма на трёх путях
 * отправки, и каждый снимается здесь по одному. Плюс переключение режима: журнал, направление, роль, второй фактор и
 * набранное подтверждение — каждое своей строкой [Р-99].
 */
export const STEP41_ROWS = [
  {
    row: 'Р-169', critical: true,
    invariant: 'теневая запись не уходит в канал ни очередью, ни прямой отправкой, ни повтором после отказа канала',
    mutations: [
      // Путь 1: снимите ветку вставки — и теневая запись встанет в очередь диспетчера как обычная
      m(replaceInFunction('tenant_data.channel_write_before_insert()',
        "IF (SELECT ca.write_mode FROM tenant_data.channel_account ca\n       WHERE ca.tenant_id = NEW.tenant_id AND ca.channel_account_id = s.channel_account_id) = 'SHADOW' THEN",
        'IF false THEN'),
        smoke('a write of a shadow account is born finished and never queued (Р-169)')),
      // Путь 3: аккаунт ушёл в тень, пока запись была в полёте; повтор после отказа канала обязан упереться в режим
      m(replaceInFunction('tenant_data.channel_write_before_update()',
        "IF (SELECT ca.write_mode FROM tenant_data.channel_account ca\n         WHERE ca.tenant_id = NEW.tenant_id AND ca.channel_account_id = s.channel_account_id) = 'SHADOW' THEN",
        'IF false THEN'),
        smoke('a retry after the channel failure leaves the shadow (Р-169, путь 3)')),
      // Путь 2: состояние тени со следами отправки — запись, собранная мимо переходов
      m(dropConstraint('channel_write_history_shadow_never_left', 'tenant_data.channel_write_history'),
        smoke('a held write is recorded with a dispatch time (Р-169, путь 2)')),
      // Теневая запись завершается УЖЕ ПРИ ВСТАВКЕ: без этого триггера она осталась бы в очереди диспетчера
      m(dropTrigger('ea_channel_write_complete_shadow', 'tenant_data.channel_write'),
        smoke('a write of a shadow account is born finished and never queued (Р-169)')),
      // Уже уходившая запись тенью не помечается: её судьба — отказ, а не «удержано»
      // Уход в тень УДЕРЖИВАЕТ ждущие записи: без ветки они остались бы в очереди, и диспетчер бился бы о страж режима
      m(replaceInFunction('tenant_data.channel_write_mode_apply()', "AND w.status IN ('PENDING', 'BLOCKED');", "AND w.status IN ('NOTHING');"),
        smoke('going to shadow holds the writes that were still waiting (Р-170)')),
      m(replaceInFunction('tenant_data.channel_write_mode_apply()', "AND w.status = 'FAILED';", "AND w.status = 'NOTHING';"),
        smoke('a write that had already left is ended by its refusal, not marked as held (Р-169)')),
    ],
  },
  {
    /**
     * Шаг 89 (ADR-0054, решение владельца): обратно в тень — право матрицы RETURN_TO_SHADOW (владелец, менеджер, прежний администратор).
     * До шага ту же границу держал и общий страж административной записи аккаунта (MANAGE_TENANT) — ветка журнала была дублем; теперь
     * смену режима общий страж оставляет журналу (0186), и ветка — единственная, кто не пускает роль без права (с шага 98 наблюдателя нет —
     * отказ проверяется на операторе)
     */
    row: 'шаг 89 (ADR-0054)', invariant: 'обратно в тень переводит только роль с правом RETURN_TO_SHADOW: менеджер — да, оператор — нет',
    mutations: [
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()', "ELSIF NOT security.pricing_permission(m.role, 'RETURN_TO_SHADOW') THEN", 'ELSIF false THEN'),
        node(T('roles-step89.pg.test.ts'), 'a manager switches a live account back to shadow', 'step 89: an operator does not switch an account back to SHADOW', '^SWITCHED$')),
    ],
  },
  {
    row: 'Р-170', critical: true,
    invariant: 'режим переключает строка журнала: направление, текущий режим, роль владельца, второй фактор и набранное подтверждение',
    mutations: [
      m(dropTrigger('a_channel_account_write_mode_only_from_journal', 'tenant_data.channel_account'),
        smoke('the write mode is changed by a direct update (Р-170)')),
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()',
        'IF NEW.from_mode IS DISTINCT FROM a.write_mode THEN', 'IF false THEN'),
        smoke('a mode change that names the wrong current mode (Р-170)')),
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()', "IF m.role NOT IN ('OWNER', 'MANAGER') THEN", 'IF false THEN'),
        smoke('an admin switches the account to LIVE (Р-170)')),
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()', 'IF NOT security.session_mfa() THEN', 'IF false THEN'),
        smoke('switching to LIVE without a second factor (Р-170)'),
        // Шаг 195 (P0, п. 12): прямой HTTP-запрос входом одним паролем — консоль второй фактор перевода в бой не проверяет, отказывает база
        node('apps/console/test/direct-api-step195.pg.test.ts',
          'step 195 (P0, items 3 and 12): with a password only the owner may stop, but resumes no stop, enables no clearance and switches nothing to live',
          'without a second factor every resume, clearance and live switch is refused for that reason', 'live: (200|409)')),
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()',
        'IF btrim(NEW.typed_confirmation) IS DISTINCT FROM a.external_account_id THEN', 'IF false THEN'),
        smoke('switching to LIVE with a confirmation that does not name the account (Р-170)')),
      m(dropConstraint('channel_write_mode_change_direction', 'tenant_data.channel_write_mode_change'),
        smoke('a mode change that changes nothing (Р-170)')),
      m(dropConstraint('channel_write_mode_change_live_confirmed', 'tenant_data.channel_write_mode_change'),
        smoke('a switch back to SHADOW that carries a typed confirmation (Р-170)')),
      m(dropConstraint('channel_account_write_mode_known', 'tenant_data.channel_account'),
        smoke('a channel account with an unknown write mode (Р-169)'), smoke('a mode change to a mode that does not exist (Р-170)')),
      // Автор перехода — человек сессии, а не любой участник тенанта [Р-97]
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()',
        'IF security.current_user_id() IS NOT NULL AND (m.user_id IS NULL OR m.user_id IS DISTINCT FROM security.current_user_id()) THEN', 'IF false THEN'),
        smoke('a mode change signed with the membership of someone else (Р-97)')),
      /**
       * Строки мутации на `'a0_admin_write_person_insert', 'tenant_data.channel_write_mode_change'` НЕТ намеренно
       * [Р-104]: применение строки журнала ВСЕГДА правит `tenant_data.channel_account`, и её собственный страж человека
       * отвечает тем же отказом — изолировать журнальный нечем. Свойство «административная запись только при человеке»
       * держится и проверяется на аккаунте; смоук журнала утверждает его наличие своей проверкой.
       */
      m(dropTrigger('zc_channel_write_mode_change_audit', 'tenant_data.channel_write_mode_change'),
        smoke('switching the write mode is not written to the audit log (Р-97)',
          'the database marks a decision of a shadow account and only it, and every switch is audited (Р-171, Р-97)')),
      m(dropTrigger('zz_append_only', 'tenant_data.channel_write_mode_change'),
        smoke('append-only tenant_data.channel_write_mode_change')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.channel_write_mode_change'),
        smoke('truncate tenant_data.channel_write_mode_change')),
    ],
  },
  {
    row: 'Р-171',
    invariant: '«потратило бы бюджет» — только у тени; решение теневого аккаунта помечает база',
    mutations: [
      m(dropConstraint('channel_write_history_would_spend_only_in_shadow', 'tenant_data.channel_write_history'),
        smoke('a live write claims it would have spent the budget (Р-171)')),
      // Признак «потратило бы» ставит база при создании: без него продавец не узнает цену перехода в бой
      m(replaceInFunction('tenant_data.channel_write_before_insert()',
        'NEW.would_spend_budget := NEW.budget_scope_key IS NOT NULL;', 'NEW.would_spend_budget := false;'),
        smoke('the shadow write does not say it would have spent the edit budget (Р-171)',
          'the shadow write would have spent the budget and spent none of it (Р-171)')),
      // Признак тени доходит до ВЕЧНОГО ядра: без него через 30 суток теневое решение неотличимо от боевого [Р-38]
      m(replaceInFunction('channel_data.price_decision_record_core()', 'NEW.sanity_ruleset, NEW.gate_profile, NEW.shadow', 'NEW.sanity_ruleset, NEW.gate_profile, false'),
        smoke('the shadow flag of a decision does not reach the eternal core (Р-171, Р-38)',
          'the database marks a decision of a shadow account and only it, and every switch is audited (Р-171, Р-97)')),
      m(dropTrigger('ab_price_decision_copy_shadow', 'channel_data.price_decision'),
        smoke('a decision of a shadow account is not marked as shadow (Р-171)',
          'the database marks a decision of a shadow account and only it, and every switch is audited (Р-171, Р-97)')),
    ],
  },
];

/**
 * Шаг 42 [Р-172…Р-174]: свойства витрин США с честным статусом, деньги дайджеста и его отметка доставки.
 *
 * Главное здесь — страж Р-172: пока у витрины аккаунта есть свойство со статусом UNKNOWN, бой не включается. Он снимается
 * двумя мутациями, потому что обходов у него два: убрать проверку неизвестного и убрать проверку «свойства вообще видны»
 * (первая редакция стража зеленела именно на второй — роль не видела справочник и «неизвестных свойств» не находила).
 */
export const STEP42_ROWS = [
  {
    row: 'Р-172', critical: true,
    invariant: 'неизвестное свойство витрины держит БОЙ; статус, вопрос и способ закрытия — из закрытых списков',
    mutations: [
      m(replaceInFunction('security.marketplace_properties_unknown(text, text[])', 'IF u.unknown > 0 THEN', 'IF false THEN'),
        smoke('switching to LIVE on a marketplace with an unknown property (Р-172)',
          'switching to LIVE on a marketplace whose properties are known (Р-172)')),
      /**
       * Fail-closed: роль, не видящая справочник, не должна включать бой «потому что неизвестного не нашлось». Ловится
       * СВОЕЙ проверкой — аккаунтом, который не называет ни одной витрины из справочника (находка 2 ревью шага 42: до
       * неё эту мутацию не ловило ничто, и строка каталога держалась соседней проверкой).
       */
      m(replaceInFunction('security.marketplace_properties_unknown(text, text[])', 'IF u.seen = 0 THEN', 'IF false THEN'),
        smoke('switching to LIVE an account whose marketplaces are not visible (Р-172, находка 2 ревью шага 42)')),
      /**
       * Второй вход того же правила: боевой аккаунт не получает витрину с неизвестными свойствами ни правкой, ни при
       * создании (находки 1 и 6 ревью шага 42 — до них это делалось обычным UPDATE и обычным INSERT).
       */
      m(dropTrigger('a_channel_account_live_marketplaces_known', 'tenant_data.channel_account'),
        smoke('adding amazon.com to a LIVE account (Р-172, находка 1 ревью шага 42)',
          'a channel account born LIVE on amazon.com (Р-172, находка 6 ревью шага 42)',
          'adding a known marketplace to a LIVE account (Р-172)')),
      m(dropConstraint('marketplace_property_status_known', 'platform.marketplace'),
        smoke('an unknown property status (Р-172)')),
      m(dropConstraint('marketplace_property_closes_by_known', 'platform.marketplace'),
        smoke('an unknown way to close a property (Р-172)')),
      m(dropConstraint('marketplace_tax_question_named_while_unconfirmed', 'platform.marketplace'),
        smoke('an unconfirmed tax basis without a named question (Р-172)')),
      m(dropConstraint('marketplace_time_zone_question_named_while_unconfirmed', 'platform.marketplace'),
        smoke('an unconfirmed day boundary without a named question (Р-172)')),
      m(dropConstraint('marketplace_question_shape', 'platform.marketplace'),
        smoke('a question that is not a question code (Р-172)')),
      m(dropConstraint('marketplace_tax_source_named', 'platform.marketplace'),
        smoke('a tax basis without a named source (Р-172)')),
      m(dropTrigger('a_marketplace_confirmed_has_no_question', 'platform.marketplace'),
        smoke('confirming a property clears its open question (Р-172)')),
      m(dropConstraint('channel_capability_write_scope_status_known', 'platform.channel_capability'),
        smoke('an unknown write scope status (Р-172)')),
      m(dropConstraint('channel_capability_write_scope_closes_by_known', 'platform.channel_capability'),
        smoke('an unknown way to close the write scope question (Р-172)')),
      m(dropConstraint('channel_capability_write_scope_question_iff_unconfirmed', 'platform.channel_capability'),
        smoke('a conservative write scope without a question (Р-172)')),
    ],
  },
  {
    row: 'Р-174', critical: false,
    invariant: 'дайджест тени — событие с отметкой доставки: один на период, числа неизменяемы, доставка отмечается один раз',
    mutations: [
      m(dropConstraint('shadow_digest_one_per_period', 'tenant_data.shadow_digest'),
        smoke('a second digest for the same period (Р-174)')),
      m(dropConstraint('shadow_digest_period_sane', 'tenant_data.shadow_digest'),
        smoke('a digest period that ends before it starts (Р-174)')),
      m(dropConstraint('shadow_digest_numbers_non_negative', 'tenant_data.shadow_digest'),
        smoke('a digest with a negative count (Р-174)')),
      m(dropConstraint('shadow_digest_delivered_names_kind', 'tenant_data.shadow_digest'),
        smoke('a delivery mark without its kind (Р-174)')),
      m(dropConstraint('shadow_digest_delivery_kind_known', 'tenant_data.shadow_digest'),
        smoke('an unknown delivery kind (Р-174)')),
      // Р-173, Р-71: сумма без валюты — не деньги; ограничение зовёт `platform.money_list_valid`
      m(dropConstraint('shadow_digest_savings_are_money', 'tenant_data.shadow_digest'),
        smoke('a saving without a currency (Р-173, Р-71)', 'a saving that is a bare number (Р-173, Р-71)')),
      m(dropTrigger('b_shadow_digest_before_write', 'tenant_data.shadow_digest'),
        smoke('a digest recorded as already delivered (Р-174)', 'marking a delivered digest again (Р-174)')),
    ],
  },
];

/**
 * Шаг 43 [Р-175…Р-177]: подключение канала продавцом по OAuth. Главное — строка Р-177: КТО может прочитать токен. Права
 * по столбцам проверяются мутацией «выдать право» — если бы защиты не было, своя проверка это показала бы: консоль прочла бы
 * шифротекст, путь решения увидел бы таблицу, роль адаптеров переписала бы токен. Плюс OQ-231 и OQ-232 (хвосты шага 42).
 */
const CHECKED = 'security.channel_authorization_checked(uuid, uuid, text, text)';
export const STEP43_ROWS = [
  {
    row: 'Р-175', critical: false,
    invariant: 'запрос согласия живёт не больше десяти минут, хранит только отпечаток state, завершается один раз и не после срока',
    mutations: [
      m(dropConstraint('channel_authorization_request_short_lived', 'tenant_data.channel_authorization_request'),
        smoke('an authorization request that lives thirty minutes (Р-175)')),
      m(dropConstraint('channel_authorization_request_state_is_sha256', 'tenant_data.channel_authorization_request'),
        smoke('an authorization request that keeps the state itself (Р-177)')),
      m(dropConstraint('channel_authorization_request_state_unique', 'tenant_data.channel_authorization_request'),
        smoke('the same state twice (Р-175)')),
      m(dropConstraint('channel_authorization_request_channel_oauth', 'tenant_data.channel_authorization_request'),
        smoke('an OAuth request for a channel without OAuth (Р-175)')),
      m(dropConstraint('channel_authorization_request_region_for_amazon', 'tenant_data.channel_authorization_request'),
        smoke('an Amazon request without a region (Р-175)')),
      m(dropConstraint('channel_authorization_request_status_known', 'tenant_data.channel_authorization_request'),
        smoke('an unknown request status (Р-175)')),
      m(dropConstraint('channel_authorization_request_completed_names_account', 'tenant_data.channel_authorization_request'),
        smoke('a completed request that names no account (Р-175)')),
      m(dropConstraint('channel_authorization_request_failure_named', 'tenant_data.channel_authorization_request'),
        smoke('a denied request without a code (Р-175)')),
      m(dropTrigger('b_channel_authorization_request_guard', 'tenant_data.channel_authorization_request'),
        smoke('an authorization request born completed (Р-175)')),
      // Второе завершение в FAILED держит и CHECK «COMPLETED называет аккаунт»; своя проверка — переезд на другой аккаунт
      m(replaceInFunction('tenant_data.channel_authorization_request_guard()', "IF OLD.status <> 'PENDING' THEN", 'IF false THEN'),
        smoke('moving a completed request to another account (Р-175)')),
      // Код согласия живёт пять минут: возврат после срока запроса — чужой или устаревший, его отклоняет база
      m(replaceInFunction('tenant_data.channel_authorization_request_guard()', "IF NEW.status = 'COMPLETED' AND now() > OLD.expires_at + (CASE WHEN OLD.exchange_started_at <= OLD.expires_at THEN interval '2 minutes' ELSE interval '0' END) THEN", 'IF false THEN'),
        smoke('a consent that came back after the request expired (Р-175)')),
      // Находка 11 ревью шага 43: срок держит перезапись времени запроса, а не ограничение само по себе
      m(replaceInFunction('tenant_data.channel_authorization_request_guard()', 'NEW.requested_at := now();', 'NULL;'),
        smoke('an authorization request dated a year ahead (Р-175)')),
      // Находка 9: обмен кода захватывается один раз и не после срока
      // Находка 12 ревью шага 44: окно завершения захваченного обмена — две минуты, не больше и не меньше «вовсе нет»
      m(replaceInFunction('tenant_data.channel_authorization_request_guard()', "THEN interval '2 minutes' ELSE interval '0' END", "THEN interval '0' ELSE interval '0' END"),
        smoke('an exchange claimed in time completes shortly after the deadline (Р-175)')),
      m(replaceInFunction('tenant_data.channel_authorization_request_guard()', 'IF OLD.exchange_started_at IS NOT NULL THEN', 'IF false THEN'),
        smoke('claiming the code exchange twice (Р-175)')),
      m(replaceInFunction('tenant_data.channel_authorization_request_guard()', 'IF now() > OLD.expires_at THEN', 'IF false THEN'),
        smoke('claiming the code exchange of an expired request (Р-175)')),
      m(dropTrigger('channel_authorization_request_restrict_update', 'tenant_data.channel_authorization_request'),
        smoke('rewriting the state of a request (Р-177)')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.channel_authorization_request'),
        // Запись без человека отклоняет и журнал аудита (событие USER без пользователя); своя проверка стража — право роли
        smoke('an inventory manager starts an authorization request (Р-175, Р-100)')),
      m(dropTrigger('a0_admin_write_person_update', 'tenant_data.channel_authorization_request'),
        smoke('an inventory manager closes an authorization request (Р-175, Р-100)')),
      m(dropTrigger('zc_channel_authorization_request_audit', 'tenant_data.channel_authorization_request'),
        smoke('starting a request is written to the audit log (Р-97)')),
    ],
  },
  {
    row: 'Р-177', critical: true,
    invariant: 'токен канала — шифротекст AES-GCM; читает только роль адаптеров, пишет человек, версию и вытеснение ведёт база',
    mutations: [
      // КТО читает: у каждой роли — своя проверка, и «выдать лишнее право» она ловит отказом, которого не случилось
      m('GRANT SELECT ON tenant_data.channel_credential TO repracer_admin',
        smoke('the administrative role reads the ciphertext (Р-177)')),
      m('GRANT UPDATE ON tenant_data.channel_credential TO repracer_admin',
        smoke('the administrative role rewrites a token (Р-177)')),
      m('GRANT SELECT ON tenant_data.channel_credential TO repracer_app',
        smoke('the decision path reads channel tokens (Р-177)')),
      // Находка 21 ревью шага 43: статус аккаунта и алерт — только функцией проверки узкой роли-хранителя
      m('GRANT UPDATE (auth_status) ON tenant_data.channel_account TO repracer_credentials',
        smoke('the adapter role sets the auth status of an account directly (Р-177)')),
      // Право вставки без политики строк ловит RLS — мутация снимает защиту целиком: право и политику, как было до находки 21
      m('GRANT INSERT ON tenant_data.alert TO repracer_credentials; CREATE POLICY mutation_credentials_alert ON tenant_data.alert FOR INSERT TO repracer_credentials WITH CHECK (true)',
        smoke('the adapter role raises an alert directly (Р-177)')),
      m('GRANT UPDATE (ciphertext) ON tenant_data.channel_credential TO repracer_credentials',
        smoke('the adapter role rewrites a token (Р-177)')),
      // Находка 1 ревью шага 43: роль удаления по сроку (в ней планировщик и пул консоли) читала шифротекст целиком
      m('GRANT SELECT ON tenant_data.channel_credential TO repracer_retention',
        smoke('no login role except the adapter role reads the ciphertext of channel tokens (Р-177)')),
      // Находка 4: ссылка `db:` — только на токен своего аккаунта
      m(dropConstraint('channel_account_db_credentials_own', 'tenant_data.channel_account'),
        smoke('an account that points at the token of another account (Р-177)')),
      // Находка 6: аккаунт eBay без названного продавца (E-11) в бой не переводится
      m(dropConstraint('channel_account_pending_identity_not_live', 'tenant_data.channel_account'),
        smoke('an eBay account without a known seller goes live (Р-177, E-11)')),
      m(`GRANT EXECUTE ON FUNCTION ${CHECKED} TO repracer_admin`,
        smoke('the console declares a token verified (Р-177)')),
      m(dropConstraint('channel_credential_not_plaintext', 'tenant_data.channel_credential'),
        smoke('storing a refresh token in the clear (Р-177)')),
      m(dropConstraint('channel_credential_iv_gcm', 'tenant_data.channel_credential'),
        smoke('a sealed token with a wrong nonce length (Р-177)')),
      m(dropConstraint('channel_credential_tag_gcm', 'tenant_data.channel_credential'),
        smoke('a sealed token without its authentication tag (Р-177)')),
      m(dropConstraint('channel_credential_key_id_shape', 'tenant_data.channel_credential'),
        smoke('a key id that is not a key name (Р-177)')),
      m(dropConstraint('channel_credential_failures_non_negative', 'tenant_data.channel_credential'),
        smoke('a negative count of failed checks (Р-177)')),
      m('DROP INDEX tenant_data.channel_credential_one_current',
        smoke('two current versions of a token (Р-177)')),
      // Без триггера версию не считает никто — законная запись токена отклоняется
      m(dropTrigger('a_channel_credential_before_insert', 'tenant_data.channel_credential'),
        smoke('the console stores the sealed refresh token (Р-177)')),
      m(replaceInFunction('tenant_data.channel_credential_before_insert()',
        'UPDATE tenant_data.channel_credential SET superseded_at = now()', 'UPDATE tenant_data.channel_credential SET superseded_at = superseded_at'),
        smoke('a second authorization supersedes the first and is numbered by the database (Р-177)')),
      m(replaceInFunction('tenant_data.channel_credential_before_insert()', 'coalesce(max(c.version), 0) + 1', '1'),
        smoke('a second authorization supersedes the first and is numbered by the database (Р-177)')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.channel_credential'),
        smoke('an inventory manager stores a channel token (Р-177, Р-100)')),
      m(dropTrigger('zc_channel_credential_audit', 'tenant_data.channel_credential'),
        smoke('storing a token is written to the audit log without the token (Р-97, Р-177)')),
    ],
  },
  {
    row: 'Р-177, отзыв', critical: false,
    invariant: 'отзыв продавцом переводит аккаунт в REVOKED с CRITICAL-алертом; сеть — не отзыв; вытесненный токен аккаунт не трогает',
    mutations: [
      m(replaceInFunction(CHECKED, "IF p_outcome NOT IN ('OK', 'REVOKED', 'TRANSIENT', 'PLATFORM') THEN", 'IF false THEN'),
        smoke('an unknown check outcome (Р-177)')),
      m(replaceInFunction(CHECKED, 'SET verified_at = now(), check_failures = 0', 'SET verified_at = NULL, check_failures = 0'),
        smoke('a successful check marks the token verified (Р-177)')),
      m(replaceInFunction(CHECKED, 'AND failures = 3 THEN', 'AND false THEN'),
        smoke('three transient failures raise one warning and keep the account connected (Р-177)')),
      m(replaceInFunction(CHECKED, "UPDATE tenant_data.channel_account SET auth_status = 'REVOKED'", 'UPDATE tenant_data.channel_account SET auth_status = auth_status'),
        smoke('a revoked authorization moves the account to REVOKED and raises a critical alert (Р-177)')),
      m(replaceInFunction(CHECKED, "'CHANNEL_AUTHORIZATION_REVOKED', 'CRITICAL'", "'CHANNEL_AUTHORIZATION_REVOKED', 'WARNING'"),
        smoke('a revoked authorization moves the account to REVOKED and raises a critical alert (Р-177)')),
      m(replaceInFunction(CHECKED, 'IF c.superseded_at IS NOT NULL THEN', 'IF false THEN'),
        smoke('a check of a superseded token changes nothing (Р-177)')),
    ],
  },
  {
    row: 'OQ-231, OQ-232', critical: false,
    invariant: 'витрина вне справочника держит бой; удержание полом пишет база при вставке намерения — деньги с валютой, неизменяемо',
    mutations: [
      m(replaceInFunction('security.marketplace_properties_unknown(text, text[])', 'IF outside IS NOT NULL THEN', 'IF false THEN'),
        smoke('a LIVE account with a marketplace outside the reference (OQ-231)')),
      m(dropTrigger('zd_price_intent_record_floor_hold', 'channel_data.price_intent'),
        smoke('the database records how far below the floor the strategy wanted (OQ-232)')),
      // OQ-233: признак тени строки удержания — режим аккаунта; неверный признак унёс бы сумму дайджеста в ноль или в бой
      m(replaceInFunction('channel_data.price_intent_record_floor_hold()', 'coalesce(in_shadow, false)', 'NOT coalesce(in_shadow, false)'),
        smoke('the database records how far below the floor the strategy wanted (OQ-232)')),
      // Находка 12 ревью шага 43: удержание пишет только триггер намерения — путь решения суммы не подделает
      m('GRANT INSERT ON channel_data.floor_hold TO repracer_app',
        smoke('the decision path writes a floor hold directly (Р-173)')),
      m(dropConstraint('floor_hold_currency_iso', 'channel_data.floor_hold'),
        smoke('a floor hold without a currency code (OQ-232, Р-71)')),
      m(dropConstraint('floor_hold_below_positive', 'channel_data.floor_hold'),
        smoke('a floor hold that is not below the floor (OQ-232)')),
      m(dropTrigger('zz_append_only', 'channel_data.floor_hold'),
        smoke('append-only channel_data.floor_hold')),
      m(dropTrigger('zz_no_truncate', 'channel_data.floor_hold'),
        smoke('truncate channel_data.floor_hold')),
    ],
  },
  {
    row: 'Р-173, находка 15 шага 42', critical: false,
    invariant: 'сумма дайджеста — деньги: объект ровно из валюты и неотрицательной суммы',
    mutations: [
      m(replaceInFunction('platform.money_list_valid(jsonb)', "OR (e->>'minor')::numeric < 0", ''),
        smoke('a negative saving (Р-173)')),
      m(replaceInFunction('platform.money_list_valid(jsonb)', 'OR (SELECT count(*) FROM jsonb_object_keys(e)) <> 2)', ')'),
        smoke('a saving that carries an extra key (Р-173, Р-85)')),
    ],
  },
];

/**
 * Шаг 44 [Р-178, Р-179]: миры тенантов в консоли и каталог из обнаружения офферов.
 */
export const STEP44_ROWS = [
  {
    row: 'Р-178', critical: false,
    invariant: 'мир тенанта строится только для клиентского тенанта, не демо; список миров пользователя видит только роль входа',
    mutations: [
      m(replaceInFunction('security.console_tenant_worlds(uuid)', 'AND NOT t.demo', ''),
        smoke('the console builds tenant worlds without the demo tenant (Р-178)')),
      m('GRANT EXECUTE ON FUNCTION security.console_tenant_worlds(uuid) TO repracer_app',
        smoke('the decision path lists the worlds of a user (Р-178)')),
      m(replaceInFunction('security.console_tenant_worlds(uuid)', "AND m.status = 'ACTIVE'", ''),
        smoke('a revoked membership gives no tenant world (Р-178)')),
      m(replaceInFunction('security.console_tenant_worlds(uuid)', "AND t.status NOT IN ('OFFBOARDING', 'CLOSED')", ''),
        smoke('a tenant being closed gives no tenant world (Р-178)')),
      m(replaceInFunction('security.bulk_job_waiting_tenants()', 'WHERE NOT t.demo AND', 'WHERE'),
        smoke('the all-tenants worker sees waiting tenants but never the demo tenant (Р-178)')),
      m('GRANT EXECUTE ON FUNCTION security.bulk_job_waiting_tenants() TO repracer_app',
        smoke('the decision path lists tenants with waiting jobs (Р-178)')),
    ],
  },
  {
    row: 'Р-179', critical: false,
    invariant: 'обнаружение пишет каталог только своего тенанта, только витрин аккаунта и один раз; движок выключен',
    mutations: [
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid, uuid, jsonb)', 'AND o.marketplace = ANY (acc.marketplaces)', ''),
        smoke('discovered offers become the catalog: only storefronts of the account, once (Р-179)')),
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid, uuid, jsonb)', "CASE WHEN o.fulfillment = 'CHANNEL' THEN 'CHANNEL' ELSE 'MERCHANT' END", "'MERCHANT'"),
        smoke('one Kaufland offer on two storefronts is one product; a channel-fulfilled offer stays out of stock sync (Р-35, Р-179)')),
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid, uuid, jsonb)', 'AND a.disconnected_at IS NULL', ''),
        smoke('discovered offers of a disconnected account (Р-179)')),
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid, uuid, jsonb)', 'p.sku = coalesce(o.external_sku, o.external_offer_id, o.external_unit_id)', 'p.sku = coalesce(o.external_sku, o.external_unit_id)'),
        smoke('one Kaufland offer on two storefronts is one product; a channel-fulfilled offer stays out of stock sync (Р-35, Р-179)')),
      // Движок выключен: обнаружение цен не включает [Р-131]
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid, uuid, jsonb)', "mk.tax_regime, 'OFF', 'ACTIVE',", "mk.tax_regime, 'ENGINE', 'ACTIVE',"),
        smoke('discovered offers become the catalog: only storefronts of the account, once (Р-179)')),
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid, uuid, jsonb)', 'CONTINUE WHEN EXISTS', 'CONTINUE WHEN false AND EXISTS'),
        smoke('discovered offers become the catalog: only storefronts of the account, once (Р-179)')),
      // Чужой тенант держат ДВЕ политики (чтение аккаунта и WITH CHECK вставки): снятие одной ловит вторая — отдельной
      // строки нет [Р-104]; проверка «чужой тенант» остаётся положительным утверждением поведения
    ],
  },
];

/**
 * Шаг 45: хвосты ревью шагов 43 и 44 (0138). Каталог из обнаружения — идемпотентность по ключу единицы записи и
 * возврат завершённого предложения; вытесненные токены — срок функцией хранителя, действующую версию держит политика;
 * перевод аккаунта в REVOKED — событие аудита системы.
 */
const DISCOVER = 'tenant_data.record_discovered_offers(uuid, uuid, jsonb)';
export const STEP45_ROWS = [
  {
    row: 'Р-179', critical: false,
    invariant: 'обнаружение не рождает вторую единицу записи с тем же ключом и возвращает в каталог завершённое предложение',
    mutations: [
      m(replaceInFunction(DISCOVER, "AND s.scope_key = v_scope_key AND s.status <> 'RETIRED'", 'AND false'),
        smoke('the same channel unit written differently is catalogued once, by the write scope key (step 45)')),
      m(replaceInFunction(DISCOVER, 'CONTINUE WHEN scope IS NOT NULL AND EXISTS', 'CONTINUE WHEN false AND EXISTS'),
        smoke('the same channel unit written differently is catalogued once, by the write scope key (step 45)')),
      m(replaceInFunction(DISCOVER, "AND om.price_write_scope_id = scope AND om.status <> 'ENDED'", 'AND om.price_write_scope_id = scope'),
        smoke('an ended offer listed again returns to the catalog on its own write scope (step 45)')),
      // Находка 7 ревью шага 45: первый пропуск «уже сопоставлено» тоже смотрит на статус — своя мутация
      // Шаг 65: проверка переписана без выражения над столбцами (0169) — фрагмент мутации тот же по смыслу: снят только статус
      m(replaceInFunction(DISCOVER, "AND om.status <> 'ENDED'\n                             -- Шаг 65:", '-- Шаг 65:'),
        smoke('an ended offer listed again returns to the catalog on its own write scope (step 45)')),
    ],
  },
  {
    row: 'Р-177', critical: false,
    invariant: 'вытесненный токен канала живёт не дольше срока, действующий не удаляется; перевод в REVOKED — в аудите',
    mutations: [
      // Находка 4 ревью шага 45: срок — не «сразу»
      m(replaceInFunction('security.purge_superseded_channel_credentials()', "interval '30 days'", "interval '0 days'"),
        smoke('a superseded channel token is deleted after its term, the current one is kept (step 45)')),
      m('DROP POLICY keeper_purge_superseded ON tenant_data.channel_credential',
        smoke('a superseded channel token is deleted after its term, the current one is kept (step 45)')),
      m('ALTER POLICY keeper_purge_superseded ON tenant_data.channel_credential USING (true)',
        smoke('the keeper cannot delete the current channel token (step 45)')),
      m(dropTrigger('zb_channel_account_revoked_audit', 'tenant_data.channel_account'),
        smoke('a revoked authorization is an audit event of the system (step 45)')),
    ],
  },
];

/** Шаг 47 [Р-164]: каталог из обнаружения eBay — честный статус записи у каждого листинга (0140) */
export const STEP47_ROWS = [
  {
    row: 'Р-164', critical: false,
    invariant: 'немигрированный листинг и аукцион eBay попадают в каталог без единицы записи; писать можно только под Inventory API',
    mutations: [
      m(replaceInFunction(DISCOVER, "WHEN o.writable THEN 'NOT_REQUIRED'", "WHEN true THEN 'NOT_REQUIRED'"),
        smoke('eBay listings enter the catalog with an honest write status (step 47, Р-164)')),
      m(replaceInFunction(DISCOVER, "IF v_ebay IN ('REQUIRED', 'INELIGIBLE') THEN", 'IF false THEN'),
        smoke('eBay listings enter the catalog with an honest write status (step 47, Р-164)')),
      m(replaceInFunction(DISCOVER, "WHEN o.listing_format = 'AUCTION' THEN 'INELIGIBLE'", "WHEN false THEN 'INELIGIBLE'"),
        smoke('eBay listings enter the catalog with an honest write status (step 47, Р-164)')),
      // Находка 2 ревью шага 47: мигрированный листинг получает единицу записи при повторном обнаружении
      m(replaceInFunction(DISCOVER, "AND om.status IN ('MIGRATION_REQUIRED', 'INELIGIBLE') AND om.external_sku = o.external_sku", 'AND false'),
        smoke('eBay listings enter the catalog with an honest write status (step 47, Р-164)')),
      // Находка 3 ревью шага 47: SKU-less листинг узнаётся по номеру листинга и не дублируется
      // Шаг 65 (0169): ветка eBay — своя проверка; мутация та же по смыслу — ветку «листинг без SKU узнаётся по номеру листинга» выключить
      m(replaceInFunction(DISCOVER, "OR (acc.channel = 'EBAY' AND o.external_sku IS NULL AND EXISTS", 'OR (false AND EXISTS'),
        smoke('eBay listings enter the catalog with an honest write status (step 47, Р-164)')),
      m(dropConstraint('offer_mapping_ebay_identity', 'tenant_data.offer_mapping'),
        smoke('an eBay mapping without a listing id (step 47)')),
      /**
       * Хвост шага 47 (находка 13 ревью): у ветки «ключ бюджета из атрибута справочника» в 0140 своей строки НЕТ намеренно
       * [Р-104]: это вычисление, а не защита. Значение ключа сверяет триггер `offer_mapping_scope_guard` (0034, базовый
       * список шага 19): чужой ключ он отклоняет при вставке сопоставления, и мутацию ветки ловит он, а не проверка 0140
       * (ревью шага 48, находка 1).
       */
    ],
  },
  /**
   * Р-188 (решение владельца после ревью шага 47): граница суток нужна только боевой записи. Ослабление для тени не
   * должно уметь протечь в бой — у каждого края исключения своя проверка.
   */
  {
    row: 'Р-188', critical: true,
    invariant: 'теневая запись — без дня бюджета; боевая при неподтверждённой границе суток невозможна, и бой на такой витрине не включается',
    mutations: [
      // Исключение «тень» протекло в бой: страж пропускает запись любого режима, день бюджета остаётся — ограничение
      // «ключ ⇔ день» её уже не остановит, и боевая запись при неподтверждённой границе уходит
      m(replaceInFunction('tenant_data.channel_write_budget_day_guard()', "= 'SHADOW' THEN\n    NEW.budget_day := NULL;", 'IS NOT NULL THEN'),
        smoke('a LIVE budgeted write at an unconfirmed day boundary stays impossible next to the shadow exception (Р-188)')),
      // Тень снова требует границу и день — теневая запись eBay без подтверждения невозможна (склейка прогона пилота)
      m(replaceInFunction('tenant_data.channel_write_budget_day_guard()', 'NEW.budget_day := NULL;', 'NEW.budget_day := NEW.budget_day;'),
        smoke('a shadow budgeted write needs no confirmed day boundary and gets no budget day (Р-188)')),
      m(dropConstraint('channel_write_budget_day_iff_key', 'tenant_data.channel_write'),
        smoke('a budgeted write without a budget day outside the shadow (Р-188)'), smoke('a budget day without a budget key (Р-19, Р-188)')),
      // Исключение ограничения без условия статуса — запись без дня при ключе бюджета принимается в любом статусе
      m(`ALTER TABLE tenant_data.channel_write DROP CONSTRAINT channel_write_budget_day_iff_key;
         ALTER TABLE tenant_data.channel_write ADD CONSTRAINT channel_write_budget_day_iff_key
           CHECK ((budget_scope_key IS NULL) = (budget_day IS NULL) OR (budget_scope_key IS NOT NULL AND budget_day IS NULL)) NOT VALID`,
        smoke('a budgeted write without a budget day outside the shadow (Р-188)')),
      // Условие 1: у канала с бюджетом правок неподтверждённая граница держит бой (0130, одно правило, два входа)
      m(replaceInFunction('platform.marketplace_readiness()', "c.budget_scope_attribute IS NOT NULL) THEN 'UNKNOWN'", "false) THEN 'UNKNOWN'"),
        smoke('a LIVE eBay account on a storefront with an unconfirmed day boundary (Р-188, Р-172)')),
      // Условие 2: «потратило бы» при неподтверждённой границе помечено приблизительным
      m(replaceInFunction('platform.shadow_would_spend_unconfirmed(uuid, timestamptz, timestamptz)', "AND (m.time_zone IS NULL OR m.time_zone_status <> 'CONFIRMED')", 'AND false'),
        smoke('a shadow budgeted write needs no confirmed day boundary and gets no budget day (Р-188)')),
    ],
  },
];

/**
 * Шаг 49 [Р-189, Р-192]: режим пакетов eBay (только вперёд, только у боевого аккаунта eBay) и удаление данных продавца по
 * уведомлению eBay Marketplace Account Deletion (токены, идентификатор, отключение, алерт, аудит, журнал по хэшу).
 */
const BATCH = 'channel_data.record_ebay_batch_outcome(uuid, uuid, boolean)';
const DELETION = 'security.ebay_account_deletion(text, text, timestamp with time zone, integer)';
const TRANSITIONS = 'tenant_data.channel_account_ebay_transitions()';
export const STEP49_ROWS = [
  {
    row: 'Р-190', critical: false,
    invariant: 'применение, подтверждённое только нашей записью у канала, помечено и бывает только у применённой записи',
    mutations: [
      m(dropConstraint('channel_write_history_own_record_only_applied', 'tenant_data.channel_write_history'),
        smoke('a write confirmed by our own offer record that was not applied (Р-190)')),
    ],
  },
  {
    row: 'Р-189', critical: false,
    invariant: 'режим пакетов eBay меняется только вперёд и только итогом боевой записи; отказ мультипакета — SINGLE и алерт с E-22',
    mutations: [
      m(replaceInFunction(TRANSITIONS, "OR (OLD.ebay_batch_mode = 'MULTI' AND NEW.ebay_batch_mode = 'SINGLE')", 'OR true'),
        smoke('the eBay batch mode goes back from SINGLE to MULTI (Р-189)')),
      m(dropConstraint('channel_account_ebay_batch_mode_known', 'tenant_data.channel_account'),
        smoke('a batch mode on a non-eBay account (Р-189)')),
      m(replaceInFunction(BATCH, "IF a.write_mode <> 'LIVE' THEN", 'IF false THEN'),
        smoke('a batch outcome of an eBay account in the shadow (Р-169, Р-189)')),
      m(replaceInFunction(BATCH, "UPDATE tenant_data.channel_account SET ebay_batch_mode = 'SINGLE'", "UPDATE tenant_data.channel_account SET ebay_batch_mode = ebay_batch_mode"),
        smoke('an accepted multi-SKU batch moves the eBay account from the probe to MULTI; a refusal moves it to SINGLE with an E-22 alert (Р-189)')),
      m(replaceInFunction(BATCH, "'EBAY_MULTI_SKU_REFUSED', 'WARNING'", "'EBAY_BATCH_OTHER', 'WARNING'"),
        smoke('the refused multi-SKU batch raises one alert naming E-22 (Р-189)')),
      // Находка 8 ревью: тенант вызова — тенант сессии
      m(replaceInFunction(BATCH, 'IF p_tenant_id IS DISTINCT FROM security.current_tenant_id() THEN', 'IF false THEN'),
        smoke('an eBay batch outcome for an account of another tenant (Р-189)')),
    ],
  },
  {
    row: 'Р-192', critical: true,
    invariant: 'уведомление eBay об удалении стирает токены и идентификатор продавца, отключает аккаунт, извещает и пишет аудит; журнал хранит хэш; приёмник не видит таблиц',
    mutations: [
      m(replaceInFunction(DELETION, 'DELETE FROM tenant_data.channel_credential WHERE', 'DELETE FROM tenant_data.channel_credential WHERE false AND'),
        smoke('after the deletion notice nothing in the database names the eBay user (Р-192)')),
      m(replaceInFunction(DELETION, "external_account_id = 'deleted:' || a.channel_account_id::text", 'external_account_id = external_account_id'),
        smoke('after the deletion notice nothing in the database names the eBay user (Р-192)')),
      m(replaceInFunction(DELETION, "'EBAY_ACCOUNT_DELETED_BY_USER', 'CRITICAL'", "'EBAY_ACCOUNT_OTHER', 'CRITICAL'"),
        smoke('after the deletion notice nothing in the database names the eBay user (Р-192)')),
      m(replaceInFunction(DELETION, "sha256(convert_to(p_user_id, 'UTF8'))", "sha256(convert_to(p_notification_id, 'UTF8'))"),
        smoke('after the deletion notice nothing in the database names the eBay user (Р-192)')),
      // Повтор того же уведомления — один раз: без проверки номера второй вызов упирается в ключ журнала
      m(replaceInFunction(DELETION, 'IF FOUND THEN\n    RETURN QUERY SELECT n', 'IF false THEN\n    RETURN QUERY SELECT n'),
        smoke('an eBay deletion notice removes the tokens, disconnects the account, forgets the eBay user id and is audited (Р-192)')),
      m(dropTrigger('zc_channel_account_deleted_audit', 'tenant_data.channel_account'),
        smoke('after the deletion notice nothing in the database names the eBay user (Р-192)')),
      m(replaceInFunction(TRANSITIONS, "AND NOT (OLD.channel = 'EBAY' AND NEW.auth_status = 'DISCONNECTED' AND NEW.external_account_id = 'deleted:' || NEW.channel_account_id::text)", 'AND false'),
        smoke('the eBay user id of an account changes to anything but deleted:<account> (Р-192)')),
      m(replaceInFunction(TRANSITIONS, "NEW.auth_status = 'DISCONNECTED' AND NEW.external_account_id", 'NEW.external_account_id'),
        smoke('an eBay user id is erased while the account stays connected (Р-192)')),
      // Роль входа не видит даже схему таблиц (находка 12 ревью) — утечка моделируется целиком: схема и таблица
      m('GRANT USAGE ON SCHEMA tenant_data TO repracer_ebay_deletion; GRANT SELECT ON tenant_data.channel_account TO repracer_ebay_deletion',
        smoke('the eBay deletion receiver reads accounts directly (Р-192)')),
      m('GRANT USAGE ON SCHEMA tenant_data TO repracer_ebay_deletion; GRANT SELECT, DELETE ON tenant_data.channel_credential TO repracer_ebay_deletion',
        smoke('the eBay deletion receiver deletes tokens directly (Р-192)')),
      m(dropConstraint('ebay_account_deletion_notice_id_shape', 'platform.ebay_account_deletion_notice'), smoke('an eBay deletion notice with a strange notification id (Р-192)')),
      m(dropConstraint('ebay_account_deletion_notice_hash_len', 'platform.ebay_account_deletion_notice'), smoke('an eBay deletion notice keeps something other than a SHA-256 of the user (Р-192)')),
      m(dropConstraint('ebay_account_deletion_notice_attempt', 'platform.ebay_account_deletion_notice'), smoke('an eBay deletion notice with no publish attempt (Р-192)')),
      m(dropConstraint('ebay_account_deletion_notice_accounts', 'platform.ebay_account_deletion_notice'), smoke('an eBay deletion notice with a negative count of deleted accounts (Р-192)')),
      m(dropConstraint('ebay_account_deletion_notice_platform_tenant', 'platform.ebay_account_deletion_notice'), smoke('an eBay deletion notice in a seller tenant (Р-192)')),
      m(dropTrigger('zz_append_only', 'platform.ebay_account_deletion_notice'), smoke('append-only platform.ebay_account_deletion_notice')),
      m(dropTrigger('zz_no_truncate', 'platform.ebay_account_deletion_notice'), smoke('truncate platform.ebay_account_deletion_notice')),
      // Находка 3 ревью: о пользователе, которого у нас нет, журнал не пишет ничего
      m(replaceInFunction(DELETION, 'IF n > 0 THEN', 'IF true THEN'),
        smoke('an eBay deletion notice for a user we do not know deletes nothing and records nothing (Р-192)')),
      // Находка 2 ревью: журнал переключения в бой хранит отметку, а не набранный идентификатор (userId у eBay)
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()', "NEW.typed_confirmation := 'matched';", ''),
        smoke('the LIVE switch keeps a mark, not the typed account id (Р-192)')),
    ],
  },
];

/**
 * Шаг 52 (0144): количество, которым управляет канал (Amazon FBA), — наблюдение предложения CHANNEL; пишет только функция роли каталога
 */
export const STEP52_ROWS = [
  {
    // Шаг 53 (Р-196): журнал 0144 заменён проекцией текущего значения (0146) — строка каталога держит защиты проекции
    row: 'шаг 52, п. 7 (Р-6), шаг 53 (Р-196)', critical: false,
    invariant: 'количество «управляет канал» — только у предложения, которое исполняет канал (вставка и обновление), не отрицательное; путь решения его не пишет',
    mutations: [
      m(dropTrigger('channel_quantity_current_channel_only', 'channel_data.channel_quantity_current'),
        smoke('channel managed quantity of a merchant fulfilled offer (Р-6)')),
      m(replaceInFunction('channel_data.channel_quantity_observation_guard()', "AND om.fulfillment = 'CHANNEL'", ''),
        smoke('channel managed quantity moved to a merchant fulfilled offer (Р-6)')),
      m(dropConstraint('channel_quantity_current_quantity_nonnegative', 'channel_data.channel_quantity_current'),
        smoke('negative channel managed quantity')),
      m('GRANT USAGE ON SCHEMA channel_data TO repracer_app; GRANT INSERT ON channel_data.channel_quantity_current TO repracer_app',
        smoke('the decision path writes a channel managed quantity directly (Р-96)')),
      // Шаг 55 (ревью шага 53, находка 9): страж обязан стоять и на обновлении — перевод предложения в FBM ловит своя проверка
      m(`DROP TRIGGER channel_quantity_current_channel_only ON channel_data.channel_quantity_current;
         CREATE TRIGGER channel_quantity_current_channel_only BEFORE INSERT ON channel_data.channel_quantity_current
           FOR EACH ROW EXECUTE FUNCTION channel_data.channel_quantity_observation_guard()`,
        smoke('channel managed quantity moved to a merchant fulfilled offer (Р-6)')),
    ],
  },
];

/**
 * Шаг 55 (0148, OQ-240): суточная квота вызовов канала на приложение — размазана по суткам; круг обнаружения — курсор закрытого круга
 * снят, чужой аккаунт круга не получает, чужой тенант круга не видит
 */
export const STEP55_ROWS = [
  {
    row: 'шаг 55 (OQ-240)', critical: false,
    invariant: 'квота приложения не выдаёт больше доли суток; закрытый круг без курсора, прерванный — с курсором; круг виден только своему тенанту',
    mutations: [
      m(replaceInFunction('platform.reserve_channel_app_call(text,text,integer,timestamp with time zone)', 'WHERE q.spent < per_hour', 'WHERE true'),
        smoke('the app quota grants more than the slice of the hour (OQ-240)')),
      m(replaceInFunction('platform.reserve_channel_app_call(text,text,integer,timestamp with time zone)', 'per_hour := p_day_limit / 25;', 'per_hour := p_day_limit;'),
        smoke('the app quota grants more than the slice of the hour (OQ-240)')),
      // Шаг 58 (0154): корзина floor(L / 25), а не прежняя ceil(L / 24) — окно в 24 часа задевает 25 корзин
      m(replaceInFunction('platform.reserve_channel_app_call(text,text,integer,timestamp with time zone)', 'per_hour := p_day_limit / 25;', 'per_hour := ceil(p_day_limit / 24.0)::integer;'),
        smoke('the app quota grants more than the slice of the hour (OQ-240)')),
      m(replaceInFunction('platform.reserve_channel_app_call(text,text,integer,timestamp with time zone)', 'IF p_day_limit IS NULL OR p_day_limit < 25 THEN', 'IF p_day_limit IS NULL OR p_day_limit <= 0 THEN'),
        smoke('an app quota below 25 a day gives an empty hourly slice (step 58)')),
      m(replaceInFunction('tenant_data.save_discovery_circle(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,boolean)', "IF p_stop = 'COMPLETED' AND p_cursor IS NOT NULL OR", 'IF false AND'),
        smoke('a completed discovery circle keeps a cursor (OQ-240)')),
      m('ALTER POLICY discovery_circle ON tenant_data.channel_discovery_circle USING (true) WITH CHECK (true)',
        smoke('another tenant reads the discovery circle (OQ-240)')),
      // Шаг 57 (0152, ревью шага 56, находка 6): сброс — только на третьем отказе подряд
      m(replaceInFunction('tenant_data.save_discovery_circle(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone,boolean)', 'IF failures >= 3 THEN', 'IF failures >= 1 THEN'),
        smoke('one failure at the resume point resets the discovery circle (step 57)')),
    ],
  },
  {
    // Шаг 56 (0150, ревью шага 54, находка 8): чтение заказов, упёршееся в предел страниц, продолжается с записанного места
    row: 'шаг 56 (место чтения заказов)', critical: false,
    invariant: 'курсор места чтения заказов — только вместе с началом окна (начало окна без курсора держит окно, шаг 57)',
    mutations: [
      m(replaceInFunction('tenant_data.save_order_read_position(uuid,uuid,timestamp with time zone,text,timestamp with time zone,integer,timestamp with time zone)', 'IF p_cursor IS NOT NULL AND (p_since IS NULL OR p_read_from IS NULL) THEN', 'IF false THEN'),
        smoke('an order read position without its cursor (step 56)')),
      m(replaceInFunction('tenant_data.save_order_read_position(uuid,uuid,timestamp with time zone,text,timestamp with time zone,integer,timestamp with time zone)', 'OR p_read_from IS NULL', ''),
        smoke('an order read cursor without the start of its reading (step 59)')),
      m(dropConstraint('channel_discovery_circle_order_cursor_failures_check', 'tenant_data.channel_discovery_circle'),
        smoke('negative failures on an order read cursor (step 59)')),
    ],
  },
];

/**
 * Шаг 59 (0156): решения владельца — возврат на полку ставит человек [Р-199]; закрытие тенанта — выгрузка, 30 суток льготы, удержание
 * только с основанием [Р-201]. Правило Р-200 (вычитание отгруженного Inbound API) — в запросах пересчёта, это код, проверяется тестом
 */
export const STEP59_ROWS = [
  {
    row: 'шаг 59 (Р-199)', critical: false,
    invariant: 'возврат внутреннего пула решает человек один раз; принятый на склад — движение RETURN своего пула на своё количество тем же человеком; у чужого пула — только сведения',
    mutations: [
      m(dropTrigger('b_order_return_decision_guard', 'channel_data.order_return'), smoke('a decided return is decided again (Р-199)')),
      m(replaceInFunction('channel_data.order_return_decision_guard()', "IF OLD.status <> 'PENDING' THEN", 'IF false THEN'), smoke('a decided return is decided again (Р-199)')),
      m(replaceInFunction('channel_data.order_return_decision_guard()', 'OR mv.delta IS DISTINCT FROM NEW.quantity', ''),
        smoke('a return is accepted with a movement of another quantity (Р-199)')),
      m(dropConstraint('order_return_info_only_iff_foreign_pool', 'channel_data.order_return'), smoke('a return of the internal pool is born for information only (Р-199)')),
      m(dropConstraint('order_return_accepted_has_movement', 'channel_data.order_return'), smoke('a return is born accepted without a stock movement (Р-199)')),
      m(dropConstraint('order_return_decision_has_author', 'channel_data.order_return'), smoke('a return is dismissed without its author (Р-199)')),
      m(dropConstraint('order_return_status_known', 'channel_data.order_return'), smoke('a return with a status that does not exist (Р-199)')),
      m(dropConstraint('order_return_quantity_check', 'channel_data.order_return'), smoke('a return of zero pieces (Р-199)')),
      m(dropTrigger('a0_admin_write_person_insert', 'channel_data.order_return'), verify('channel_data\\.order_return: administrative INSERT without the person guard')),
      m(dropTrigger('a0_admin_write_person_update', 'channel_data.order_return'), verify('channel_data\\.order_return: administrative UPDATE without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'channel_data.order_return'), verify('channel_data\\.order_return: administrative INSERT is not written to the audit log')),
      m(dropTrigger('zz_admin_write_audit_update', 'channel_data.order_return'), verify('channel_data\\.order_return: administrative UPDATE is not written to the audit log')),
    ],
  },
  {
    row: 'шаг 59 (Р-201)', critical: false,
    invariant: 'закрытый тенант удаляется только после 30 суток льготы и выгрузки доказательств клиенту; удержание доказательств — с основанием, и пока оно есть, не удаляется ничего',
    mutations: [
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "IF closed_ts > now() - interval '30 days' THEN", 'IF false THEN'),
        smoke('purge during the 30-day grace period after closure (Р-201)')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', 'IF hold IS NOT NULL THEN', 'IF false THEN'), smoke('purge while the price evidence is held (Р-201)')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', 'AND NOT EXISTS (SELECT 1 FROM maintenance.tenant_purge_status WHERE subject_tenant_id = p_tenant_id AND evidence_exported_at IS NOT NULL) THEN', 'AND false THEN'),
        smoke('purge the price evidence before it is exported to the customer (Р-201)')),
      m(replaceInFunction('maintenance.record_closure_evidence_export(uuid,text,bigint)', "IF NOT EXISTS (SELECT 1 FROM tenant_data.tenant WHERE tenant_id = p_tenant_id AND kind = 'CUSTOMER' AND status = 'CLOSED') THEN", 'IF false THEN'),
        smoke('closure evidence export recorded for a tenant that is not closed (Р-201)')),
      m(dropConstraint('tenant_purge_status_evidence_export_whole', 'maintenance.tenant_purge_status'), smoke('closure evidence export without a SHA-256 (Р-201)')),
      m(dropConstraint('tenant_purge_status_evidence_hold_explained', 'maintenance.tenant_purge_status'), smoke('price evidence held by a direct write without a reason (Р-201)')),
    ],
  },
];

/**
 * Шаг 60 (0158) [Р-202]: внешние писатели канала — запись количества выключена до подтверждения владельца; ответ «остатки ведёт другой
 * инструмент» подтверждение запрещает и не ставится поверх него; журнал правок канала — только известных полей
 */
export const STEP60_ROWS = [
  {
    row: 'шаг 60 (Р-202)', critical: false,
    invariant: 'количество в канал пишется только у аккаунта с подтверждением владельца; подтверждает только владелец набранным идентификатором после ответа без «остатков»; подтверждённый аккаунт не получает ответа «остатки ведёт другой инструмент»',
    mutations: [
      m(dropTrigger('a3_write_scope_quantity_writes_confirmed', 'tenant_data.write_scope'), smoke('quantity sync on an account without the owner confirmation (Р-202)')),
      m(dropTrigger('b_channel_quantity_writes_confirmation_guard', 'tenant_data.channel_quantity_writes_confirmation'),
        smoke('quantity writes confirmed before the answer about other tools (Р-202)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', "IF m.role IS DISTINCT FROM 'OWNER' AND m.role IS DISTINCT FROM 'MANAGER' THEN", 'IF false THEN'),
        smoke('quantity writes confirmed by an admin (Р-202, Р-222)'), smoke('quantity writes revoked by an admin (Р-202, Р-222)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', 'IF a.other_tools IS NULL THEN', 'IF false THEN'),
        smoke('quantity writes confirmed before the answer about other tools (Р-202)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', 'IF btrim(NEW.typed_confirmation) IS DISTINCT FROM a.external_account_id THEN', 'IF false THEN'),
        smoke('quantity writes confirmed with a mistyped account (Р-202)')),
      m(dropTrigger('a_channel_account_other_tools_guard', 'tenant_data.channel_account'),
        smoke('the answer about other tools is stored with its author and time (Р-202)'), smoke('quantity writes switched on by a direct update (Р-202)')),
      m(replaceInFunction('tenant_data.channel_account_other_tools_guard()', "IF NEW.other_tools IN ('STOCK', 'STOCK_AND_PRICES') AND NEW.quantity_writes_confirmed THEN", 'IF false THEN'),
        smoke('another tool declared for stock after quantity writes are confirmed (Р-202)')),
      m(dropConstraint('channel_account_other_tools_known', 'tenant_data.channel_account'), smoke('an answer about other tools that does not exist (Р-202)')),
      m(dropConstraint('external_edit_currency_of_price', 'channel_data.external_edit'), smoke('an external quantity edit carrying a currency (Р-202)')),
      m(dropConstraint('external_edit_field_known', 'channel_data.external_edit'), smoke('an external edit of a field that does not exist (Р-202)')),
      m(dropTrigger('c_channel_quantity_writes_confirmation_apply', 'tenant_data.channel_quantity_writes_confirmation'),
        smoke('another tool declared for stock after quantity writes are confirmed (Р-202)')),
      m(dropTrigger('zz_append_only', 'tenant_data.channel_quantity_writes_confirmation'), smoke('append-only tenant_data.channel_quantity_writes_confirmation')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.channel_quantity_writes_confirmation'), smoke('truncate tenant_data.channel_quantity_writes_confirmation')),
      m(dropTrigger('zz_append_only', 'channel_data.external_edit'), smoke('append-only channel_data.external_edit')),
      m(dropTrigger('zz_no_truncate', 'channel_data.external_edit'), smoke('truncate channel_data.external_edit')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.channel_quantity_writes_confirmation'),
        verify('tenant_data\\.channel_quantity_writes_confirmation: administrative INSERT without the person guard')),
      m(dropTrigger('zc_channel_quantity_writes_confirmation_audit', 'tenant_data.channel_quantity_writes_confirmation'),
        verify('tenant_data\\.channel_quantity_writes_confirmation: administrative INSERT is not written to the audit log')),
    ],
  },
];

/**
 * Шаг 61 (0160) [Р-202, решение владельца]: отзыв подтверждения записи количества — тем же журналом, что выдача (владелец, набранный
 * идентификатор, аудит); отзыв сразу выключает синхронизацию количества и снимает неотправленные версии, повтор ушедшей записи держит
 * страж отправки; повторное включение — только новым подтверждением. Смоук — tests/db/smoke_quantity_revoke.sql
 */
export const STEP61_ROWS = [
  {
    row: 'шаг 61 (Р-202, отзыв)', critical: false,
    invariant: 'после отзыва подтверждения количество в канал не уходит: синхронизация выключена, неотправленные версии сняты, повтор ушедшей записи отклонён; выдача и отзыв — по очереди, повторная выдача — только после отзыва',
    mutations: [
      m(dropConstraint('channel_quantity_writes_confirmation_action_known', 'tenant_data.channel_quantity_writes_confirmation'),
        smoke('a journal row of an unknown action (Р-202)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', 'IF NOT a.quantity_writes_confirmed THEN', 'IF false THEN'),
        smoke('quantity writes revoked twice (Р-202)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', 'IF a.quantity_writes_confirmed THEN', 'IF false THEN'),
        smoke('quantity writes confirmed twice (Р-202)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_apply()', "quantity_writes_confirmed = (NEW.action = 'CONFIRM')", 'quantity_writes_confirmed = true'),
        smoke('a revocation switches quantity sync of the account off at once (Р-202)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_apply()', 'UPDATE tenant_data.write_scope SET quantity_sync_enabled = false',
        'UPDATE tenant_data.write_scope SET quantity_sync_enabled = quantity_sync_enabled'),
        smoke('a revocation switches quantity sync of the account off at once (Р-202)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_apply()', "AND f.field = 'QUANTITY' AND f.status IN ('PENDING', 'BLOCKED', 'FAILED')", 'AND false'),
        smoke('a revocation discards the unsent quantity versions with its reason (Р-202)')),
      m(dropTrigger('bd_channel_write_quantity_writes_guard', 'tenant_data.channel_write'), smoke('a retry sends quantity after the revocation (Р-202)')),
      // Полный прогон CI шага 61: подзапрос к аккаунту — только в ветке количества; без ранней ветки роль каталога упирается в право
      m(replaceInFunction('tenant_data.write_scope_quantity_writes_confirmed()', "IF NEW.field <> 'QUANTITY' OR NOT coalesce(NEW.quantity_sync_enabled, false) THEN", 'IF false THEN'),
        smoke('discovery creates price write scopes on a generic plan without reading the account (Р-202, шаг 35)')),
    ],
  },
];

/**
 * Шаг 62 (0162): отложенный список шага 61 [Р-202] — блокировка аккаунта у выдачи и отзыва (исключительная) и у отправки количества
 * (разделяемая), внешние правки количества только у синхронизируемой единицы. Блокировка строки аккаунта FOR UPDATE снята как дубль [Р-104]
 */
export const STEP62_ROWS = [
  {
    row: 'шаг 62 (Р-202, блокировка и правки)', critical: false,
    invariant: 'отзыв и выдача берут исключительную блокировку аккаунта, отправка количества — разделяемую; после отзыва чужое количество — не внешняя правка',
    mutations: [
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', 'PERFORM pg_advisory_xact_lock(202, hashtext(NEW.channel_account_id::text));', 'PERFORM 1;'),
        smoke('a revocation takes the exclusive lock of the account (Р-202, шаг 62)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', 'PERFORM pg_advisory_xact_lock(202,', 'PERFORM pg_advisory_xact_lock_shared(202,'),
        smoke('a revocation takes the exclusive lock of the account (Р-202, шаг 62)')),
      // Шаг 63: блокировку отправки проверяет гонка двух сеансов — в одной сессии её уже держит включение единиц
      m(replaceInFunction('tenant_data.channel_write_quantity_writes_guard()', 'PERFORM pg_advisory_xact_lock_shared(202, hashtext(account::text));', 'PERFORM 1;'),
        node(T('stock.pg.test.ts'), 'step 63', 'step 63: a retry of a quantity write waits for a revocation in progress', 'resolved')),
      // Ревью шага 62, находка 1: запрет двух писателей — на итоговой строке при любой глубине, а не только при смене ответа
      m(replaceInFunction('tenant_data.channel_account_other_tools_guard()', "IF NEW.other_tools IN ('STOCK', 'STOCK_AND_PRICES') AND NEW.quantity_writes_confirmed THEN",
        "IF NEW.other_tools IS DISTINCT FROM OLD.other_tools AND NEW.other_tools IN ('STOCK', 'STOCK_AND_PRICES') AND NEW.quantity_writes_confirmed THEN"),
        smoke('a confirmation applied over another tool managing stock (Р-202, гонка, шаг 62)')),
      m(replaceInFunction('channel_data.record_channel_observations(uuid, uuid, jsonb)', 'AND qs.quantity_sync_enabled) THEN', ') THEN'),
        node(T('stock.pg.test.ts'), 'step 62', 'step 62: after the revocation a higher quantity of another tool is not an external edit', '^1$')),
    ],
  },
];

/**
 * Шаг 63 (0164): включение синхронизации количества упорядочено той же блокировкой аккаунта, что выдача, отзыв и отправка; ключ блокировки —
 * аккаунт. Гонку двух сеансов проверяет stock.pg.test.ts (шаг 63), взятие блокировки своей сессией с ключом — смоук отзыва
 */
export const STEP63_ROWS = [
  {
    row: 'шаг 63 (Р-202, блокировка включения и ключ)', critical: false,
    invariant: 'включение синхронизации количества ждёт идущего отзыва и отзыв ждёт идущего включения; все три стража берут блокировку по ключу своего аккаунта',
    mutations: [
      m(replaceInFunction('tenant_data.write_scope_quantity_writes_confirmed()', 'PERFORM pg_advisory_xact_lock_shared(202, hashtext(NEW.channel_account_id::text));', 'PERFORM 1;'),
        smoke('enabling quantity sync takes the shared lock of its account (Р-202, шаг 63)'),
        node(T('stock.pg.test.ts'), 'step 63', 'step 63: enabling quantity sync waits for a revocation in progress', 'resolved'),
        node(T('stock.pg.test.ts'), 'step 63', 'step 63: a revocation waits for an enabling in progress', 'resolved')),
      m(replaceInFunction('tenant_data.write_scope_quantity_writes_confirmed()', 'hashtext(NEW.channel_account_id::text)', 'hashtext(NEW.tenant_id::text)'),
        smoke('enabling quantity sync takes the shared lock of its account (Р-202, шаг 63)')),
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_guard()', 'hashtext(NEW.channel_account_id::text)', 'hashtext(NEW.tenant_id::text)'),
        smoke('a revocation takes the exclusive lock of the account (Р-202, шаг 62)')),
      // Ревью шага 63, находка 3: без SKIP LOCKED отзыв ждёт строку, занятую захватом, а захват — блокировку отзыва: цикл, 40P01
      m(replaceInFunction('tenant_data.channel_quantity_writes_confirmation_apply()', 'FOR UPDATE OF f SKIP LOCKED', 'FOR UPDATE OF f'),
        node(T('stock.pg.test.ts'), 'step 63', 'step 63: the revocation skips the write held by a claim instead of waiting for it', '^40P01$'),
        node(T('stock.pg.test.ts'), 'step 63', 'step 63: a claim racing a revocation ends with the refusal of the dispatch guard, not a deadlock', '^40P01$')),
      m(replaceInFunction('tenant_data.channel_write_quantity_writes_guard()', 'hashtext(account::text)', 'hashtext(NEW.tenant_id::text)'),
        node(T('stock.pg.test.ts'), 'step 63', 'step 63: a retry of a quantity write waits for a revocation in progress', 'resolved')),
    ],
  },
];

/**
 * Шаг 64 (ревью шага): теневой режим на профиле США — дайджест не адресован демо-тенанту, смена режима забывает предложение тени (0167).
 * Обе правки — тексты функций; своя проверка каждой — смоук, который без неё отказывает своей причиной [Р-99]
 */
export const STEP64_ROWS = [
  {
    row: 'шаг 64 (Р-171, демо и предложение тени)', critical: false,
    invariant: 'недельный дайджест тени не пишет владельцу демо-тенанта; смена режима записи забывает предложение прошлого периода тени',
    mutations: [
      m(replaceInFunction('platform.shadow_digest_targets(interval)', "AND t.kind = 'CUSTOMER' AND NOT t.demo AND", "AND t.kind = 'CUSTOMER' AND"),
        smoke('the weekly shadow digest skips a demo tenant (step 64 review, finding 3)')),
      m(replaceInFunction('tenant_data.channel_write_mode_apply()', 'AND ss.last_shadow_amount_minor IS NOT NULL;', 'AND false;'),
        smoke('going live forgets the proposal of the previous shadow (step 64 review, finding 5)')),
    ],
  },
];

/**
 * Шаг 66 (OQ-247, Р-203): большая транзакция обновляет статистику очереди записей сама — иначе после «пустой» статистики её поиски по
 * единице идут индексом тенанта (O(n²)). Снять триггер — статистика после пересчёта остаётся «0 строк»
 */
export const STEP66_ROWS = [
  {
    row: 'шаг 66 (Р-203, статистика очереди)', critical: false,
    invariant: 'транзакция, поставившая в очередь сотую запись, обновляет статистику очереди — поиски по единице идут индексом единицы',
    mutations: [
      m(dropTrigger('aa_channel_write_queue_stats', 'tenant_data.channel_write'),
        node('packages/pricing-store-pg/test/write-queue-stats.pg.test.ts', 'step 66 (OQ-247): a transaction putting many writes',
          'step 66: the bulk transaction refreshed the queue statistics with its own rows', '^false$')),
    ],
  },
];

/**
 * Шаг 69 (0173): пояс показа тенанта [K4] и граница суток витрины, принятая худшим окном после недели тени [Р-204]. Статус ставит
 * только журнал; журнал принимает неделю тени, решения, худшее окно в пределах бюджета правок, заметку и пояс IANA; подтверждённую
 * границу принятие не трогает. Смоук — tests/db/smoke_append_only.sql
 */
export const STEP69_ROWS = [
  {
    row: 'шаг 69 (Р-204, K4)', critical: false,
    invariant: 'граница суток витрины принимается худшим окном только строкой журнала с неделей тени, решениями и худшим окном в пределах бюджета правок; пояс показа тенанта — пояс IANA',
    mutations: [
      m(dropConstraint('tenant_time_zone_known', 'tenant_data.tenant'), smoke('a tenant display time zone that is not a time zone (K4)')),
      m(dropConstraint('marketplace_time_zone_status_check', 'platform.marketplace'), smoke('a day boundary status that does not exist (Р-204)')),
      m(dropTrigger('a0_marketplace_worst_case_only_by_journal', 'platform.marketplace'), smoke('a worst-case day boundary set without the journal (Р-204)')),
      m(dropTrigger('b_day_boundary_acceptance_apply', 'platform.day_boundary_acceptance'),
        smoke('an accepted day boundary keeps live writes open as a conservative value (Р-204)')),
      m(dropConstraint('day_boundary_acceptance_week_of_shadow', 'platform.day_boundary_acceptance'), smoke('a day boundary accepted after less than a week of shadow (Р-204)')),
      m(dropConstraint('day_boundary_acceptance_worst_window_within_limit', 'platform.day_boundary_acceptance'),
        smoke('a day boundary accepted although the worst window exceeds the edit budget (Р-204)')),
      m(dropConstraint('day_boundary_acceptance_decisions_seen', 'platform.day_boundary_acceptance'), smoke('a day boundary accepted without a single shadow decision (Р-204)')),
      m(dropConstraint('day_boundary_acceptance_note_present', 'platform.day_boundary_acceptance'), smoke('a day boundary accepted without a note (Р-204)')),
      m(dropConstraint('day_boundary_acceptance_time_zone_known', 'platform.day_boundary_acceptance'),
        smoke('a day boundary accepted with a zone abbreviation instead of a zone (Р-204)')),
      m(dropTrigger('zz_append_only', 'platform.day_boundary_acceptance'), smoke('append-only platform.day_boundary_acceptance')),
      m(dropTrigger('zz_no_truncate', 'platform.day_boundary_acceptance'), smoke('truncate platform.day_boundary_acceptance')),
      // Ревью шага 69: находка 3 — неделя тени подряд (перерыв между решениями не дольше 36 часов); находка 1 — принятие не меняет уже
      // заданный пояс витрины
      m(dropConstraint('day_boundary_acceptance_no_long_gap', 'platform.day_boundary_acceptance'),
        smoke('a day boundary accepted although the shadow paused longer than a day and a half (Р-204)')),
      m(replaceInFunction('platform.day_boundary_acceptance_apply()', 'IF zone IS NOT NULL AND zone <> NEW.time_zone THEN', 'IF false THEN'),
        smoke('a worst-case acceptance moves the time zone of a storefront that already has one (Р-204)')),
      // Находка 2: кто бывает доказательством — смоук tests/db/smoke_us_digest.sql
      m(replaceInFunction('platform.day_boundary_candidates()', 'AND NOT t.demo', ''), smoke('a demo tenant is never evidence of a day boundary (Р-204, Р-151)')),
      m(replaceInFunction('platform.day_boundary_candidates()', "AND a.auth_status = 'ACTIVE'", ''), smoke('a revoked account is never evidence of a day boundary (Р-204)')),
      m(replaceInFunction('platform.day_boundary_candidates()', "AND r.status = 'UNKNOWN'", ''),
        smoke('a storefront whose day boundary does not hold live writes is not a candidate (Р-204)')),
      // Находка 7: письмо за ту же неделю в прежнем поясе закрывает пересекающийся период [Р-174]
      m(replaceInFunction('platform.shadow_digest_targets(interval)', 'sd.period_start <> w.from_ts AND sd.period_start < w.to_ts AND sd.period_end > w.from_ts', 'false'),
        smoke('a digest of the same week in an earlier time zone closes the period (step 69 review, finding 7)')),
    ],
  },
  {
    row: 'шаг 69 (OQ-249, Р-3)', critical: false,
    invariant: 'название товара из канала — данные канала: обнаружение не затирает название продавца, удаление по сроку стирает название, не читавшееся 18 месяцев',
    mutations: [
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid, uuid, jsonb)', 'AND (p.title IS NULL OR p.title_channel_read_at IS NOT NULL)', ''),
        smoke('a channel title names a new product and is refreshed; the seller title is never overwritten (OQ-249, Р-3)')),
      m(replaceInFunction('maintenance.delete_expired_rows(timestamptz, integer)',
        "UPDATE tenant_data.product SET title = NULL, title_channel_read_at = NULL WHERE title_channel_read_at < p_now - interval '18 months';", ''),
        smoke('a channel title not read for 18 months is erased by retention (OQ-249, Р-3)')),
    ],
  },
];

/**
 * Шаг 73 [Р-208…Р-210]: ступень лестницы к полу — единственная цена ниже пола, которую пропускает база, и только выше нынешней цены,
 * которую база знает сама; запросы на переоценку единицы ставит база (себестоимость, оценка комиссии, отказ перепроверки пола)
 */
export const STEP73_ROWS = [
  {
    row: 'шаг 73 (Р-208)', critical: true,
    invariant: 'ниже пола — только ступень лестницы: решение-ступень с той же суммой, сумма выше нынешней цены по базе, форма ступени в решении',
    mutations: [
      m(dropConstraint('price_decision_ladder_step', 'channel_data.price_decision'), smoke('a ladder step not above the price it starts from')),
      m(replaceInFunction('tenant_data.price_ladder_step_allowed(uuid,uuid,bigint,uuid)',
        'RETURN current_minor IS NOT NULL AND p_amount_minor > current_minor;', 'RETURN true;'),
        node(T('floor-raise.pg.test.ts'), 'below the floor the database lets a write through only as a step', { re: 'a step below the current price: .*' }, '^false$')),
      m(replaceInFunction('tenant_data.price_ladder_step_allowed(uuid,uuid,bigint,uuid)',
        "IF d.ladder_from_minor IS NULL OR d.outcome IS DISTINCT FROM 'APPROVED' OR d.final_amount_minor IS DISTINCT FROM p_amount_minor THEN", 'IF false THEN'),
        node(T('floor-raise.pg.test.ts'), 'below the floor the database lets a write through only as a step', { re: 'a plain decision below the floor: .*' }, '^false$')),
      m(replaceInFunction('tenant_data.assert_price_floor(uuid,uuid,bigint,text,uuid)',
        'IF p_decision_id IS NOT NULL AND tenant_data.price_ladder_step_allowed(p_tenant_id, p_write_scope_id, p_amount_minor, p_decision_id) THEN', 'IF true THEN'),
        node(T('floor-raise.pg.test.ts'), 'below the floor the database lets a write through only as a step', { re: 'a step below the current price: .*' }, '^false$')),
      // Ревью шага 73, находка 3: витрина разошлась с отправленным — ступень выше и цены на витрине
      m(replaceInFunction('tenant_data.price_ladder_step_allowed(uuid,uuid,bigint,uuid)',
        "IF observed_status = 'DIVERGED' AND observed_minor IS NOT NULL THEN", 'IF false THEN'),
        node(T('floor-raise.pg.test.ts'), 'after an external edit above our last price', { re: 'a step below the storefront price after an external edit: .*' }, '^false$')),
      // Ревью шага 73, находка 4: удержанной у ступени считается сама ступень, а не пол — дайджест не приписывает полу денег
      m(replaceInFunction('channel_data.price_intent_record_floor_hold()', "WHERE x ->> 'code' = 'RAISED_TOWARD_FLOOR') THEN", 'WHERE false) THEN'),
        smoke('the database records how far below the floor the strategy wanted (OQ-232)')),
    ],
  },
  {
    row: 'шаг 73 (Р-209, Р-210)', critical: false,
    invariant: 'запрос на переоценку единицы ставит база: новая версия себестоимости, изменение оценки комиссии, запись цены, завершённая отказом перепроверки пола',
    mutations: [
      m(dropTrigger('zf_cost_profile_request_floor_raise', 'tenant_data.cost_profile'),
        node(T('floor-raise.pg.test.ts'), 'Р-210: the unit cost rose above the price', 'a new cost version is a request, set by the database', '^false$')),
      m(dropTrigger('zf_fee_estimate_changed_request_floor_raise', 'channel_data.fee_estimate'),
        node(T('floor-raise.pg.test.ts'), 'Р-210: the unit cost rose above the price', 'a fee estimate change is a request too', '^false$')),
      m(dropTrigger('zf_fee_estimate_request_floor_raise', 'channel_data.fee_estimate'),
        node(T('floor-raise.pg.test.ts'), 'Р-210: the unit cost rose above the price', 'a new fee estimate is a request too', '^false$')),
      // Шаг 75 (ревью шага 73, находка 8): перезапись той же оценки комиссии — не повод
      m(replaceInFunction('tenant_data.request_floor_raise()', 'IF TG_OP = \'UPDATE\' AND OLD.fee_model IS NOT DISTINCT FROM NEW.fee_model THEN', 'IF false THEN'),
        node(T('floor-raise.pg.test.ts'), 'Р-210: the unit cost rose above the price', 'a rewrite of the same fee estimate is not a request', '^false$')),
      m(dropTrigger('zf_channel_write_history_request_floor_raise', 'tenant_data.channel_write_history'),
        node(T('floor-raise.pg.test.ts'), 'Р-209: a write refused by the floor recheck', 'a write refused by the floor recheck is a request for a re-evaluation', '^false$')),
    ],
  },
];

/**
 * Шаг 74 [Р-211]: запрос на переоценку единицы ставит база при ЛЮБОМ изменении входов пола — версии min_price, гардрейла и НДС товара
 * (триггеры), курс ЕЦБ и НДС по умолчанию (функция платформенных входов с отметкой аккаунта: один запрос на курс)
 */
export const STEP74_ROWS = [
  {
    row: 'шаг 74 (Р-211)', critical: false,
    invariant: 'любое изменение входов пола — запрос на переоценку: версии min_price и max_price, гардрейла и НДС товара, курс ЕЦБ (только поднявший пол) и НДС по умолчанию; один запрос на курс',
    mutations: [
      m(dropTrigger('zf_min_price_request_floor_raise', 'tenant_data.min_price'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a new min_price, guardrail or product VAT', 'a new min_price version is a request, set by the database', '^false$')),
      m(dropTrigger('zf_max_price_request_floor_raise', 'tenant_data.max_price'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a new min_price, guardrail or product VAT', 'a new max_price version is a request too', '^false$')),
      m(dropTrigger('zf_guardrail_request_floor_raise', 'tenant_data.guardrail'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a new min_price, guardrail or product VAT', 'a new guardrail version is a request, set by the database', '^false$')),
      m(dropTrigger('zf_product_vat_rate_request_floor_raise', 'tenant_data.product_vat_rate'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a new min_price, guardrail or product VAT', 'a new VAT rate of the product is a request, set by the database', '^false$')),
      m(replaceInFunction('tenant_data.request_floor_raise_for_platform_inputs(uuid,timestamp with time zone)',
        'ON q.new_ratio > coalesce(q.old_ratio, 0)', 'ON false'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a new ECB rate is a request', 'a new ECB rate is a request for an offer priced from a cost in another currency', '^false$')),
      // Ревью шага 74, находка 4 по Р-211: курс, понизивший пол, — не запрос (иначе ежедневный курс ставил бы запрос всему каталогу)
      m(replaceInFunction('tenant_data.request_floor_raise_for_platform_inputs(uuid,timestamp with time zone)',
        'ON q.new_ratio > coalesce(q.old_ratio, 0)', 'ON q.new_ratio IS NOT NULL'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a new ECB rate is a request', 'a rate that lowers the floor is not a request', '^false$')),
      m(replaceInFunction('tenant_data.request_floor_raise_for_platform_inputs(uuid,timestamp with time zone)',
        'UPDATE tenant_data.floor_raise_watermark SET fx_seen = fx_now, vat_seen = vat_now', 'UPDATE tenant_data.floor_raise_watermark SET fx_seen = w.fx_seen, vat_seen = w.vat_seen'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a new ECB rate is a request', 'the same rate is not requested twice', '^false$')),
      m(replaceInFunction('tenant_data.request_floor_raise_for_platform_inputs(uuid,timestamp with time zone)',
        '(vat_now -> mk.country) IS DISTINCT FROM (w.vat_seen -> mk.country)', 'false'),
        node(T('floor-raise.pg.test.ts'), 'Р-211: a default VAT rate', 'a default VAT rate coming into force is a request for offers with VAT in the price', '^false$')),
    ],
  },
  {
    row: 'шаг 74 (ADR-0052)', critical: false,
    invariant: 'роль доставки писем читает полезную нагрузку событий уведомлений, но не таблицы цен, решений, себестоимости и границ: права — ровно свой список',
    mutations: [
      m('GRANT SELECT ON channel_data.price_decision TO repracer_alert_delivery',
        verify('channel_data\\.price_decision\\.[a-z_]+: SELECT of the alert delivery role is not in its allow list')),
      m('GRANT SELECT (amount_minor) ON tenant_data.price_history TO repracer_alert_delivery',
        verify('tenant_data\\.price_history\\.amount_minor: SELECT of the alert delivery role is not in its allow list')),
      m('GRANT EXECUTE ON FUNCTION tenant_data.price_ladder_from(uuid,uuid) TO repracer_alert_delivery',
        verify('tenant_data\\.price_ladder_from\\(uuid,uuid\\): SECURITY DEFINER function executable by the alert delivery role')),
    ],
  },
];

/**
 * Шаг 97 [Р-218…Р-221]: картина рынка в квитанции решения (0187), отрезки держателя Buy Box (0188), стратегия «Win the Buy Box» и её
 * гандикап, доступность стратегий по держателю и цене Buy Box, единый список правил из данных конкурентов (0189)
 */
const CP = T('competitors.pg.test.ts');
const CDR = T('competitor-derived-rules.pg.test.ts');
export const STEP97_ROWS = [
  {
    row: 'шаг 97 (Р-218)', critical: false,
    invariant: 'картина рынка — только у цены из данных конкурентов, решения не «без изменения» и в валюте решения, и только полями списка (ответ проверки формы — никогда не NULL)',
    mutations: [
      m(dropConstraint('price_decision_competitor_view_shape', 'channel_data.price_decision'),
        node(CP, 'the database refuses a malformed competitor view', 'a competitor view with a field outside the list is refused', 'resolved')),
      // Ревью шага 97 (г3): валюта картины сверяется тем же CHECK области — первым краснеет утверждение о валюте
      m(dropConstraint('price_decision_competitor_view_scope', 'channel_data.price_decision'),
        node(CP, 'the database refuses a malformed competitor view', 'the view is in the currency of the decision', 'resolved'),
        node(CP, 'the database refuses a malformed competitor view', 'a fixed price carries no competitor view', 'resolved')),
    ],
  },
  {
    row: 'шаг 97 (Р-220)', critical: false,
    invariant: 'отрезок держателя Buy Box: держатель из перечня, продавец — только у чужого, видим не раньше начала, хотя бы один снимок; меняется только продление вперёд',
    mutations: [
      m(dropConstraint('buybox_span_holder_known', 'channel_data.buybox_span'),
        node(CP, 'the database refuses a malformed competitor view', 'a holder outside SELF, OTHER, NONE is refused', 'resolved')),
      m(dropConstraint('buybox_span_winner_only_other', 'channel_data.buybox_span'),
        node(CP, 'the database refuses a malformed competitor view', 'a seller is named only for another holder', 'resolved')),
      m(dropConstraint('buybox_span_seen_after_start', 'channel_data.buybox_span'),
        node(CP, 'the database refuses a malformed competitor view', 'a span is not seen before it starts', 'resolved')),
      m(dropConstraint('buybox_span_snapshots_positive', 'channel_data.buybox_span'),
        node(CP, 'the database refuses a malformed competitor view', 'a span has at least one snapshot', 'resolved')),
      m(dropTrigger('a_buybox_span_guard', 'channel_data.buybox_span'),
        node(CP, 'the database refuses a malformed competitor view', 'the holder of a span is not rewritten', 'resolved')),
      m(replaceInFunction('channel_data.buybox_span_guard()', 'IF NEW.last_seen_at < OLD.last_seen_at OR NEW.snapshots < OLD.snapshots THEN', 'IF false THEN'),
        node(CP, 'the database refuses a malformed competitor view', 'a span is not shortened', 'resolved')),
    ],
  },
  {
    row: 'шаг 97 (Р-219, Р-91)', critical: false,
    invariant: 'гандикап «Win the Buy Box» — рядом с подрезом, не в вечной версии стратегии, не отрицательный и не пропущенный',
    mutations: [
      m(dropConstraint('pricing_strategy_handicap_not_eternal', 'tenant_data.pricing_strategy'),
        node(CP, 'the fulfilment handicap lives with the undercut', 'the handicap is not kept in the eternal strategy version', 'resolved')),
      m(dropConstraint('pricing_strategy_undercut_handicap_non_negative', 'channel_data.pricing_strategy_undercut'),
        node(CP, 'the fulfilment handicap lives with the undercut', 'a negative handicap is refused', 'resolved')),
      m(replaceInFunction('tenant_data.pricing_strategy_requires_undercut()', "IF NEW.type = 'WIN_BUYBOX' AND NOT EXISTS (", 'IF false AND NOT EXISTS ('),
        node(CP, 'the fulfilment handicap lives with the undercut', 'Win the Buy Box without a handicap is refused', 'resolved')),
    ],
  },
  {
    row: 'шаг 97 (Р-39, Р-221)', critical: false,
    invariant: '«Win the Buy Box» недоступна, где ни один источник канала не называет держателя Buy Box (уведомление Amazon его не называет, A-29; называет сводка, Р-240); «Match the Buy Box» нужна только цена Buy Box',
    mutations: [
      m(replaceInFunction('channel_data.strategy_unmet(text,jsonb)', "IF bb_winner AND NOT s.has_buybox_winner THEN u := u || 'BUYBOX_WINNER'::text; END IF;", 'NULL;'),
        node(CP, 'Win the Buy Box needs a named holder', 'Win the Buy Box is unavailable where the channel does not name the holder', '^\\{\\}$')),
    ],
  },
  {
    row: 'шаг 97 (правило-страж)', critical: false,
    invariant: 'правило «цена из данных конкурентов» в коде одно, и база отвечает так же: намерение, вечное ядро, снятие остановки выборкой',
    mutations: [
      m(`ALTER TABLE channel_data.price_intent DROP COLUMN competitor_derived;
         ALTER TABLE channel_data.price_intent ADD COLUMN competitor_derived boolean GENERATED ALWAYS AS (coalesce(rule_code IN ('MATCH_BUYBOX', 'BEAT_LOWEST', 'POSITION'), false)) STORED`,
        node(CDR, 'the competitor-derived rule list of the code equals the database', 'channel_data.price_intent.competitor_derived agrees with COMPETITOR_DERIVED_RULES', 'WIN_BUYBOX: database false')),
      m(replaceInFunction('channel_data.review_halt_by_sample(uuid,uuid,timestamp with time zone)', "'POSITION', 'WIN_BUYBOX')", "'POSITION')"),
        node(CDR, 'the competitor-derived rule list of the code equals the database', 'the halt review samples offers of every competitor-derived strategy type', '^(?!.*WIN_BUYBOX)')),
    ],
  },
];

/**
 * Шаг 98 [Р-222]: ролей для людей две — владелец и менеджер, права одинаковые, кроме денег (0191). Наблюдателя нет; техническая роль
 * гостя демо — только у гостевого членства (строка Р-160). Различие ролей одно — роль и вход ВЛАДЕЛЬЦА трогает только владелец: смену роли
 * держит строка «находка 9» (страж смены ролей), перепривязку входа — строка ниже
 */
const R98 = T('roles-step98.pg.test.ts');
export const STEP98_ROWS = [
  {
    row: 'шаг 98 (Р-222)', critical: false,
    invariant: 'ролей для людей две: наблюдателя в базе нет; вход владельца перепривязывает только владелец',
    mutations: [
      m(dropConstraint('membership_role_check', 'tenant_data.membership'),
        smoke('an owner invites a member as a viewer (Р-222)')),
      m(replaceInFunction('security.invite_relink(uuid,uuid,bytea,interval)',
        "AND EXISTS (SELECT 1 FROM tenant_data.membership m WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id AND m.status = 'ACTIVE' AND m.role = 'OWNER') THEN", 'AND false THEN'),
        node(R98, 'relinks the sign-in of a member, but not the sign-in of the owner', 'step 98: a manager does not relink the sign-in of the owner', '^"string"$')),
    ],
  },
];

/**
 * Шаг 99 [Р-224, Р-225]: импорты продавца — журнал импортов пишет только своё идущее задание и только своего вида, автор и длительность —
 * из задания, применённый импорт без отклонённых строк; минимальная маржа многих предложений — со вторым фактором; файл задания XLSX —
 * сумма по байтам книги; шаблон и примерка — виды без второго фактора, отдающие файл. Каждая защита — своей проверкой с причиной [Р-108]
 */
const R99 = T('imports-step99.pg.test.ts');
const J99 = 'the import journal is written only by its own job while it runs';
const M99 = 'the run matches its job — a check writes CHECKED of its own import, an import apply writes APPLIED or REFUSED';
const A99 = 'the database sets the author and the duration of a run, not the caller';
const V99 = 'the values of a run are checked by the database';
export const STEP99_ROWS = [
  {
    row: 'шаг 99 (Р-224, журнал)', critical: false,
    invariant: 'строку журнала импортов пишет задание, которое сейчас идёт и назвало себя базе, своего вида; автора и длительность ставит база',
    mutations: [
      m(dropTrigger('a_import_run_from_its_job', 'tenant_data.import_run'), node(R99, J99, 'a job writes no run of another job', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "OR NEW.bulk_job_id::text IS DISTINCT FROM nullif(current_setting('app.bulk_job_id', true), '') THEN", 'THEN'),
        node(R99, J99, 'a job writes no run of another job', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "IF j.bulk_job_id IS NULL OR j.status <> 'RUNNING' OR j.lease_until <= now()", 'IF j.bulk_job_id IS NULL'),
        node(R99, J99, 'a finished job writes no import run', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "AND NEW.kind = j.params ->> 'importKind')", ')'),
        node(R99, M99, 'a check of stock writes no unit-cost run', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "IF NOT coalesce((j.kind = 'IMPORT_CHECK' AND NEW.outcome = 'CHECKED'", "IF NOT coalesce((j.kind = 'IMPORT_CHECK'"),
        node(R99, M99, 'a check writes no APPLIED run', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "AND j.params ? 'checkJobId'", ''),
        node(R99, M99, 'a catalog bounds edit writes no import run', '^accepted$')),
      // Шаг 99 (мутационная проверка): сопоставление вида у чужого задания — NULL, и без coalesce `IF NOT NULL` пропускало строку
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "END), false) THEN", "END), NULL) THEN"),
        node(R99, M99, 'a job of another kind writes no run even if it names a check', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "WHEN 'COST_IMPORT' THEN 'COSTS'", "WHEN 'COST_IMPORT' THEN NEW.kind"),
        node(R99, M99, 'a unit-cost apply writes no bounds run', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "OR (NEW.outcome IN ('APPLIED', 'REFUSED') AND j.params ? 'checkJobId'", "OR (j.params ? 'checkJobId'"),
        node(R99, M99, 'an outcome outside the list is refused', '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', 'NEW.created_by_membership_id := j.created_by_membership_id;', ''),
        node(R99, A99, 'the author is the creator of the job, not the caller', '^[0-9a-f-]{36}$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "NEW.duration_ms := greatest(0, round(extract(epoch FROM clock_timestamp() - j.created_at) * 1000))::int;", ''),
        node(R99, A99, { re: 'the duration is counted by the database from the job, not declared: (\\d+)' }, '^99999999$')),
      // Страж и аудит административной записи — правило 14а: строку журнала пишет человек через задание, и она в аудите [Р-97]
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.import_run'),
        verify('tenant_data\\.import_run: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.import_run'),
        verify('tenant_data\\.import_run: administrative INSERT is not written to the audit log')),
      // Журнал только на добавление: изменение строки и TRUNCATE отклоняют триггеры неизменяемости [Р-103]
      m(dropTrigger('zz_append_only', 'tenant_data.import_run'), smoke('append-only tenant_data.import_run')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.import_run'), smoke('truncate tenant_data.import_run')),
      // Закрытие тенанта уносит журнал импортов (правило 0102)
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.import_run', ", ''),
        verify('tenant_data\\.import_run: tenant closure does not delete the table')),
    ],
  },
  {
    row: 'шаг 99 (Р-224, значения)', critical: false,
    invariant: 'значения строки журнала: вид импорта из перечня, причина — только у отказа и кодом, файл назван и с суммой SHA-256, строки складываются, «применено» — без отклонённых и с изменениями, одна строка на задание',
    mutations: [
      m(dropConstraint('import_run_kind_known', 'tenant_data.import_run'), node(R99, V99, 'an import kind outside the list is refused', '^accepted$')),
      m(dropConstraint('import_run_reason_only_refused', 'tenant_data.import_run'), node(R99, V99, 'a refusal names its reason', '^accepted$')),
      m(dropConstraint('import_run_file_name_length', 'tenant_data.import_run'), node(R99, V99, 'a run names its file', '^accepted$')),
      m(dropConstraint('import_run_file_sha256_form', 'tenant_data.import_run'), node(R99, V99, 'the checksum of the file is a SHA-256', '^accepted$')),
      m(dropConstraint('import_run_rows_non_negative', 'tenant_data.import_run'), node(R99, V99, 'row counts are not negative', '^accepted$')),
      m(dropConstraint('import_run_rows_add_up', 'tenant_data.import_run'), node(R99, V99, 'changed, unchanged and rejected rows add up to the rows of the file', '^accepted$')),
      // Частично-молчаливых применений не бывает [Р-224]
      m(dropConstraint('import_run_applied_whole', 'tenant_data.import_run'), node(R99, V99, 'an applied import had no rejected rows', '^accepted$')),
      m(dropConstraint('import_run_one_per_job', 'tenant_data.import_run'), node(R99, V99, 'a job writes one run (the database)', '^accepted$')),
    ],
  },
  {
    row: 'шаг 99 (Р-135, Р-143, Р-145)', critical: true,
    invariant: 'минимальная маржа многих предложений — со вторым фактором; шаблон и примерка не требуют права на цены, но чужую примерку отменяет только право на цены; XLSX задания — сумма по байтам книги',
    mutations: [
      m(dropTrigger('zh_guardrail_mass_edit_requires_mfa', 'tenant_data.guardrail'),
        node(R99, 'minimum margins of more than one offer in one transaction need a second factor', 'a mass minimum-margin edit without a second factor is refused', '^accepted$')),
      m(replaceInFunction('tenant_data.guardrail_mass_edit_requires_mfa()', 'IF offers > 1 THEN', 'IF false THEN'),
        node(R99, 'minimum margins of more than one offer in one transaction need a second factor', 'a mass minimum-margin edit without a second factor is refused', '^accepted$')),
      m(replaceInFunction('security.read_only_job_kinds()', "UNION ALL SELECT unnest(ARRAY['IMPORT_TEMPLATE', 'IMPORT_CHECK'])", ''),
        node(R99, 'a check needs no right to change prices', 'an inventory manager creates a check of a stock file', '^FORBIDDEN$')),
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "WHEN p_kind = 'IMPORT_CHECK' THEN 'MANAGE_PRICING'", "WHEN p_kind = 'IMPORT_CHECK' THEN 'VIEW_PRICING'"),
        node(R99, 'a check needs no right to change prices', "an inventory manager does not cancel another member's check", '^CANCELLED$')),
      // Правило 14е: у шаблона — право, известное матрице
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "WHEN p_kind = 'IMPORT_TEMPLATE' THEN 'VIEW_PRICING'", "WHEN p_kind = 'IMPORT_TEMPLATE' THEN 'NO_SUCH_RIGHT'"),
        verify('bulk job kind IMPORT_TEMPLATE has no cancel right known to the permission matrix')),
      m(replaceInFunction('tenant_data.bulk_job_artifact_digest_matches()', "bytes := decode(NEW.content, 'base64');", "bytes := convert_to(NEW.content, 'UTF8');"),
        node(R99, 'an XLSX file of a job is checked by the bytes of the workbook', 'the checksum of the base64 text is not the checksum of the file', '^accepted$')),
      m(replaceInFunction('security.file_producing_job_kinds()', "ARRAY['IMPORT_TEMPLATE', 'IMPORT_CHECK', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT']", "ARRAY['IMPORT_CHECK', 'PRICE_EVIDENCE', 'PRICE_FEED_EXPORT']"),
        node(R99, 'an XLSX file of a job is checked by the bytes of the workbook', 'the checksum of the workbook bytes is accepted', 'does not give the seller a file')),
    ],
  },
];

/**
 * Шаг 101 [Р-226]: ориентир цены и фильтр «Compete with» — рядом с подрезом (0195): не в вечной версии стратегии, известные значения,
 * неизменяемы, ориентир только у «Beat the lowest» и «Win the Buy Box»; фильтр — только там, где источник называет исполнение, и страж
 * назначения видит его из таблицы подреза; пометки фильтра в картине рынка решения — только своего вида. Каждая — своей проверкой [Р-108]
 */
const R101 = T('anchor-filter-step101.pg.test.ts');
const S101 = 'the anchor and the filter live with the undercut';
const A101 = 'the filter needs a source that names fulfilment';
const V101 = 'the database refuses a malformed filter on the competitor view';
export const STEP101_ROWS = [
  {
    row: 'шаг 101 (Р-226, Р-91)', critical: false,
    invariant: 'ориентир и фильтр — рядом с подрезом: не в вечной версии стратегии, известные значения, неизменяемы; ориентир — только у «Beat the lowest» и «Win the Buy Box»',
    mutations: [
      m(dropConstraint('pricing_strategy_choice_not_eternal', 'tenant_data.pricing_strategy'),
        node(R101, S101, 'the anchor and the filter are not kept in the eternal strategy version', 'resolved')),
      m(dropConstraint('pricing_strategy_undercut_anchor_known', 'channel_data.pricing_strategy_undercut'),
        node(R101, S101, 'an unknown anchor is refused', 'resolved')),
      m(dropConstraint('pricing_strategy_undercut_compete_with_known', 'channel_data.pricing_strategy_undercut'),
        node(R101, S101, 'an unknown compete-with value is refused', 'resolved')),
      // Без сравнения ориентира и фильтра строку держит следующий страж — «версия ещё закреплена», другой причиной
      m(replaceInFunction('channel_data.pricing_strategy_undercut_guard()', 'NEW.anchor, NEW.compete_with, NEW.created_at)', 'OLD.anchor, OLD.compete_with, NEW.created_at)'),
        node(R101, S101, ['the anchor of a version is not rewritten', 'the filter of a version is not rewritten'], 'still pinned')),
      m(replaceInFunction('tenant_data.pricing_strategy_requires_undercut()', "IF NEW.type NOT IN ('BEAT_LOWEST', 'WIN_BUYBOX') AND EXISTS (", 'IF false AND EXISTS ('),
        node(R101, S101, 'Match the Buy Box takes no anchor', 'resolved')),
    ],
  },
  {
    row: 'шаг 101 (Р-39, Р-226)', critical: false,
    invariant: 'фильтр «Compete with» доступен только там, где источник называет исполнение; под фильтром ориентир «только Buy Box» требует держателя; страж назначения видит фильтр версии',
    mutations: [
      m(replaceInFunction('channel_data.strategy_unmet(text,jsonb)', "IF fulfilment AND NOT s.has_fulfilment THEN u := u || 'FULFILMENT'::text; END IF;", 'NULL;'),
        node(R101, A101, 'a filter is unavailable where the channel does not name fulfilment', '^\\{\\}$')),
      m(replaceInFunction('channel_data.strategy_unmet(text,jsonb)', 'bb_winner := bb_price AND filtered;', 'bb_winner := false;'),
        node(R101, A101, 'under a filter a Buy Box anchor needs the holder', '^null$')),
      m(replaceInFunction('channel_data.strategy_unmet(text,jsonb)', "req_kind := 'TOP_N'; bb_price := true; bb_winner := filtered;", "req_kind := 'TOP_N'; bb_price := true; bb_winner := false;"),
        node(R101, A101, 'a filtered Match the Buy Box is not assigned where the holder is not named', 'resolved')),
      m(replaceInFunction('tenant_data.write_scope_strategy_guard()', "|| jsonb_strip_nulls(jsonb_build_object('anchor', u.anchor, 'competeWith', u.compete_with))", ''),
        node(R101, A101, 'a filtered Match the Buy Box is not assigned where the holder is not named', 'resolved')),
    ],
  },
  {
    row: 'шаг 101 (Р-218, Р-226)', critical: false,
    invariant: 'картина рынка: пометка исключения — только FILTER или UNKNOWN; итог фильтра — FBA или FBM, поля списка, прошедших и неизвестных не больше, чем предложений',
    mutations: [
      m(replaceInFunction('channel_data.competitor_view_valid(jsonb)', "OR (o ? 'excluded' AND coalesce(o ->> 'excluded', '') NOT IN ('FILTER', 'UNKNOWN'))", ''),
        node(R101, V101, 'an exclusion mark outside FILTER and UNKNOWN is refused', 'resolved')),
      m(replaceInFunction('channel_data.competitor_view_valid(jsonb)', "AND channel_data.competitor_view_filter_valid(v -> 'filter')", ''),
        node(R101, V101, ['a filter that considered more offers than the snapshot had is refused', 'a filter summary of all competitors is refused',
          'a filter summary with a field outside the list is refused'], 'resolved')),
      m(replaceInFunction('channel_data.competitor_view_filter_valid(jsonb)', "AND (f ->> 'considered')::numeric + (f ->> 'unknown')::numeric <= (f ->> 'total')::numeric", ''),
        node(R101, V101, 'a filter that considered more offers than the snapshot had is refused', 'resolved')),
      m(replaceInFunction('channel_data.competitor_view_filter_valid(jsonb)', "OR (f ->> 'competeWith') NOT IN ('CHANNEL', 'MERCHANT') THEN false", 'THEN false'),
        node(R101, V101, 'a filter summary of all competitors is refused', 'resolved')),
      m(replaceInFunction('channel_data.competitor_view_filter_valid(jsonb)', "WHEN EXISTS (SELECT 1 FROM jsonb_object_keys(f) k WHERE k <> ALL (ARRAY['competeWith', 'total', 'considered', 'unknown'])) THEN false", 'WHEN false THEN false'),
        node(R101, V101, 'a filter summary with a field outside the list is refused', 'resolved')),
    ],
  },
];

// Шаг 102 [Р-227]: режим распродажи — журнал, страж включения, пол базы с распродажей и безубыточностью, пометка удержаний, конец режима
const R102 = T('clearance-step102.pg.test.ts');
const D1_102 = 'the database refuses clearance without the acknowledgement';
const D2_102 = 'no path puts the effective floor below break-even outside clearance';
const D3_102 = 'after clearance is switched off the first recompute starts the climb';
const D5_102 = 'holds of the clearance floor are marked and never counted';
const G102 = 'the journal guard — own membership';
const E102 = 'clearance ends by its date';
export const STEP102_ROWS = [
  {
    row: 'шаг 102 (Р-227, Р-225)', critical: false,
    invariant: 'режим распродажи включает человек от своего имени, со вторым фактором, подтверждением убытка и запиской; пол — в валюте предложения, не выше потолка, дата окончания — в будущем; выключить можно только действующий режим, закончить по дате — только наступившей; журнал только на добавление, в аудите, уходит с тенантом',
    mutations: [
      m(replaceInFunction('tenant_data.clearance_change_guard()', 'IF NOT NEW.acknowledged THEN', 'IF false THEN'),
        node(R102, D1_102, 'no acknowledgement — refused by the database', '^accepted$')),
      m(replaceInFunction('tenant_data.clearance_change_guard()', "IF btrim(coalesce(NEW.note, '')) = '' THEN", 'IF false THEN'),
        node(R102, D1_102, 'no note — refused by the database', '^accepted$')),
      m(replaceInFunction('tenant_data.clearance_change_guard()', 'IF NOT security.session_mfa() THEN', 'IF false THEN'),
        node(R102, D1_102, 'no second factor — refused by the database', '^accepted$')),
      m(replaceInFunction('tenant_data.clearance_change_guard()', 'IF active.clearance_change_id IS NULL THEN', 'IF false THEN'),
        node(R102, D1_102, 'nothing to disable — refused by the database', 'DISABLED')),
      // Без проверки «членство — того человека» строку держит внешний ключ — другой причиной
      m(replaceInFunction('tenant_data.clearance_change_guard()',
        'IF security.current_user_id() IS NOT NULL AND (m.user_id IS NULL OR m.user_id IS DISTINCT FROM security.current_user_id()) THEN', 'IF false THEN'),
        node(R102, G102, 'enabled in the name of another membership', 'foreign key')),
      m(replaceInFunction('tenant_data.clearance_change_guard()', "IF ws.field IS DISTINCT FROM 'PRICE' OR NEW.currency IS DISTINCT FROM ws.currency THEN", 'IF false THEN'),
        node(R102, G102, 'a clearance floor in another currency than the offer', '^accepted$')),
      m(replaceInFunction('tenant_data.clearance_change_guard()', 'IF NEW.floor_minor IS NULL OR NEW.floor_minor <= 0 OR ceiling IS NULL OR NEW.floor_minor > ceiling THEN', 'IF false THEN'),
        node(R102, G102, 'a clearance floor above the max price', '^accepted$')),
      m(replaceInFunction('tenant_data.clearance_change_guard()', 'IF NEW.ends_at IS NOT NULL AND NEW.ends_at <= now() THEN', 'IF false THEN'),
        node(R102, G102, 'a clearance that ends in the past', '^accepted$')),
      m(replaceInFunction('tenant_data.clearance_change_guard()', 'IF NOT EXISTS (SELECT 1 FROM tenant_data.active_clearance(NEW.tenant_id, NEW.write_scope_id', 'IF false AND NOT EXISTS (SELECT 1 FROM tenant_data.active_clearance(NEW.tenant_id, NEW.write_scope_id'),
        node(R102, G102, 'an expiry before the date', '^accepted$')),
      m(dropConstraint('clearance_change_action_known', 'tenant_data.clearance_change'), node(R102, G102, 'an unknown clearance action', '^accepted$')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.clearance_change'),
        verify('tenant_data\\.clearance_change: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.clearance_change'),
        verify('tenant_data\\.clearance_change: administrative INSERT is not written to the audit log')),
      m(dropTrigger('zz_append_only', 'tenant_data.clearance_change'), smoke('append-only tenant_data.clearance_change')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.clearance_change'), smoke('truncate tenant_data.clearance_change')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.clearance_change', ", ''),
        verify('tenant_data\\.clearance_change: tenant closure does not delete the table')),
    ],
  },
  {
    row: 'шаг 102 (Р-227, Р-83, Р-5)', critical: true,
    invariant: 'пол перед каждой отправкой и пол решения: в режиме распродажи — пол распродажи вместо min_price и пола маржи; вне режима — не ниже безубыточности, если себестоимость объявлена',
    mutations: [
      m(replaceInFunction('tenant_data.effective_price_floor(uuid,uuid,timestamptz)', 'IF min_margin_bp IS NULL AND c IS NULL THEN', 'IF min_margin_bp IS NULL THEN'),
        node(R102, D2_102, 'single edit: the floor stays at break-even', '^1000$')),
      m(replaceInFunction('tenant_data.effective_price_floor(uuid,uuid,timestamptz)',
        'SELECT ac.floor_minor INTO candidate FROM tenant_data.active_clearance(p_tenant_id, p_write_scope_id, p_at) ac;', 'candidate := NULL;'),
        node(R102, D2_102, 'clearance: the floor is the clearance floor', '^1594$')),
      // Пол решения без распродажи — min_price: решение на полу распродажи база отклоняет, и решений нет вовсе
      m(replaceInFunction('channel_data.price_decision_floor_guard()',
        'coalesce((SELECT ac.floor_minor FROM tenant_data.active_clearance(NEW.tenant_id, NEW.write_scope_id, now()) ac),', 'coalesce(NULL::bigint,'),
        node(R102, D3_102, 'every decision in clearance names its clearance', 'false')),
    ],
  },
  // Шаг 140 (решение владельца по #27, вариант (а)): без посчитанной безубыточности распродажа не включается — иначе у предложения в бою без
  // действующей оценки комиссии цена уходила в канал на пол распродажи, хотя вне режима пол не вычислить. Критичная: это пол цены
  {
    row: 'шаг 140 (Р-227, Р-83)', critical: true,
    invariant: 'режим распродажи включается только при посчитанной безубыточности — тем же расчётом, что пол перед отправкой, при марже 0 и без распродажи; без себестоимости, действующей оценки комиссии, курса или НДС — отказ базы с причиной',
    mutations: [
      m(replaceInFunction('tenant_data.clearance_change_guard()', 'IF be.margin_floor_minor IS NULL THEN', 'IF false THEN'),
        node(R102, 'clearance does not turn on while break-even is not computed', 'no fee estimate — clearance is refused', 'ENABLED')),
    ],
  },
  {
    row: 'шаг 144 (аудит UX, 1.2–1.3)', critical: false,
    invariant: 'удержание пола — эпизод: повторы одного удержания (одобренное решение и «уже предложено в тени») — одно событие с наибольшей разницей; одно определение у тени, письма и Protections',
    mutations: [
      m(replaceInFunction('channel_data.price_intent_record_floor_hold()', 'coalesce(episode, NEW.price_intent_id), held, hold)', 'NEW.price_intent_id, held, hold)'),
        node(T('floor-hold-episodes-step144.pg.test.ts'), 'one floor hold in shadow is ONE event', 'one hold, priced once', '^2: ')),
      m(replaceInFunction('platform.floor_hold_episodes(uuid,timestamptz,timestamptz,boolean)', 'coalesce(fh.episode_intent_id, fh.price_intent_id) AS episode', 'fh.price_intent_id AS episode'),
        node(T('floor-hold-episodes-step144.pg.test.ts'), 'one floor hold in shadow is ONE event', 'one hold, priced once', '^2: ')),
    ],
  },
  {
    row: 'шаг 102 (Р-227, Р-117, Р-208)', critical: false,
    invariant: 'удержание пола распродажи помечено и в «пол удержал» не входит; конец распродажи — запрос на переоценку, по дате — строкой EXPIRE системы с событием аудита',
    mutations: [
      m(replaceInFunction('channel_data.price_intent_record_floor_hold()',
        "EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(NEW.rationale -> 'explanation', '[]'::jsonb)) y WHERE y ->> 'code' = 'CLEARANCE_FLOOR')", 'false'),
        node(R102, D5_102, 'the clearance hold is marked', 'false\\]\\]$')),
      m(replaceInFunction('channel_data.price_intent_record_floor_hold()', "'CAPPED_AT_MARGIN_FLOOR', 'CAPPED_AT_CLEARANCE_FLOOR', 'TARGET_OUTSIDE_BOUNDS_HOLD'", "'CAPPED_AT_MARGIN_FLOOR', 'TARGET_OUTSIDE_BOUNDS_HOLD'"),
        node(R102, D5_102, 'the clearance hold is marked', 'false\\]\\]$')),
      // Шаг 144: исключение распродажи — в сумме по эпизодам (0234)
      m(replaceInFunction('platform.shadow_floor_savings_between(uuid,timestamptz,timestamptz)', 'true) e WHERE NOT e.clearance)', 'true) e)'),
        node(R102, D5_102, '«saved you» counts only the regular floor', '^\\[2,')),
      m(replaceInFunction('tenant_data.request_floor_raise()', "    why := 'CLEARANCE_ENDED';", '    RETURN NULL;'),
        node(R102, D3_102, 'switching off asks for a re-evaluation', '^\\[\\]$')),
      m(dropTrigger('zf_clearance_change_request_floor_raise', 'tenant_data.clearance_change'),
        node(R102, D3_102, 'switching off asks for a re-evaluation', '^\\[\\]$')),
      m(replaceInFunction('tenant_data.expire_clearance_floors(uuid)',
        "INSERT INTO tenant_data.clearance_change (tenant_id, write_scope_id, action) VALUES (t, r.write_scope_id, 'EXPIRE');", 'NULL;'),
        node(R102, E102, 'the database wrote the expiry', '^ENABLE$')),
      m(dropTrigger('zb_clearance_expired_audit', 'tenant_data.clearance_change'),
        node(R102, E102, 'the expiry is a system event in the audit log', '^0$')),
    ],
  },
];

// Шаг 103 [Р-228]: стратегия по умолчанию для новых предложений аккаунта — журнал умолчания (правило человека) и журнал назначений
// (каждая смена стратегии единицы; решение правила — только то, что из действующего правила следует, и только о новичке)
const R103 = T('default-strategy-step103.pg.test.ts');
const E1_103 = 'a new offer gets the default strategy of its account';
const E4_103 = 'a strategy the channel gives no data for cannot become the default';
const P103 = 'the default is the rule of a person';
const G103 = 'a «default rule» row is only what the current rule entails';
const M103 = 'every manual assignment and removal is a journal row of the person';
const EB103 = 'eBay listings we may not write to';
export const STEP103_ROWS = [
  {
    row: 'шаг 103 (Р-228, Р-39, OQ-169)', critical: false,
    invariant: 'умолчание аккаунта задаёт человек от своего имени, для подключённого аккаунта, только стратегией с активной версией, которой канал даёт данные; журнал только на добавление, в аудите, уходит с тенантом',
    mutations: [
      m(replaceInFunction('tenant_data.default_strategy_change_guard()', 'IF person IS NULL OR person IS DISTINCT FROM security.current_user_id() THEN', 'IF false THEN'),
        node(R103, P103, 'set in the name of another member', '^accepted$')),
      m(replaceInFunction('tenant_data.default_strategy_change_guard()', 'IF acc.disconnected_at IS NOT NULL THEN', 'IF false THEN'),
        node(R103, P103, 'a disconnected account', '"SET"')),
      // Без проверки активной версии отказ остаётся (у пустых параметров тип неизвестен), но причина ложная — «канал не даёт данных» [Р-94]
      m(replaceInFunction('tenant_data.default_strategy_change_guard()', 'IF NOT FOUND THEN', 'IF false THEN'),
        node(R103, P103, 'a strategy without an active version', '"cause":"STRATEGY_UNAVAILABLE"')),
      m(replaceInFunction('tenant_data.default_strategy_change_guard()', "IF unmet <> '{}'::jsonb THEN", 'IF false THEN'),
        node(R103, E4_103, 'refused: the channel gives no data for the strategy', '^\\["SET",null\\]$')),
      m(dropTrigger('b_default_strategy_change_guard', 'tenant_data.default_strategy_change'), node(R103, P103, 'set in the name of another member', '^accepted$')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.default_strategy_change'),
        verify('tenant_data\\.default_strategy_change: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.default_strategy_change'),
        verify('tenant_data\\.default_strategy_change: administrative INSERT is not written to the audit log')),
      m(replaceInFunction('security.admin_write_action(text)', "('tenant_data.default_strategy_change', 'MANAGE_PRICING'),", ''),
        verify('tenant_data\\.default_strategy_change: no administrative action is declared')),
      m(dropTrigger('zz_append_only', 'tenant_data.default_strategy_change'), smoke('append-only tenant_data.default_strategy_change')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.default_strategy_change'), smoke('truncate tenant_data.default_strategy_change')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.default_strategy_change', ", ''),
        verify('tenant_data\\.default_strategy_change: tenant closure does not delete the table')),
    ],
  },
  {
    row: 'шаг 103 (Р-228, Р-97)', critical: false,
    invariant: 'строка правила умолчания — только по действующему правилу аккаунта, не «None», его стратегией и последней активной версией и только о предложении, созданном этой транзакцией; каждое автоназначение — событие системы в аудите и ведёт к человеку; ручные назначения и снятия — строками человека; журнал только на добавление, уходит с тенантом',
    mutations: [
      m(replaceInFunction('tenant_data.strategy_assignment_guard()', 'IF d.channel_account_id IS DISTINCT FROM NEW.channel_account_id OR d.pricing_strategy_id IS NULL THEN', 'IF false THEN'),
        node(R103, G103, 'a «None» rule', 'does not follow default rule')),
      m(replaceInFunction('tenant_data.strategy_assignment_guard()', 'IF EXISTS (SELECT 1 FROM tenant_data.default_strategy_change n', 'IF false AND EXISTS (SELECT 1 FROM tenant_data.default_strategy_change n'),
        node(R103, G103, 'a rule that is no longer current', 'is not a new offer')),
      m(replaceInFunction('tenant_data.strategy_assignment_guard()', 'IF NEW.pricing_strategy_id IS DISTINCT FROM d.pricing_strategy_id OR NEW.pricing_strategy_version IS DISTINCT FROM latest THEN', 'IF false THEN'),
        node(R103, G103, 'not the latest active version', 'is not a new offer')),
      m(replaceInFunction('tenant_data.strategy_assignment_guard()', 'IF NEW.write_scope_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_data.write_scope s', 'IF false AND NOT EXISTS (SELECT 1 FROM tenant_data.write_scope s'),
        node(R103, G103, 'an existing offer', '^accepted$')),
      m(replaceInFunction('tenant_data.strategy_assignment_guard()', 'IF NEW.write_scope_id IS NULL AND NOT EXISTS (SELECT 1 FROM tenant_data.offer_mapping m', 'IF false AND NOT EXISTS (SELECT 1 FROM tenant_data.offer_mapping m'),
        node(R103, G103, 'an existing listing', '^accepted$')),
      m(dropTrigger('b_strategy_assignment_guard', 'tenant_data.strategy_assignment'), node(R103, G103, 'a rule that is no longer current', '^accepted$')),
      m(dropConstraint('strategy_assignment_shape', 'tenant_data.strategy_assignment'), node(R103, G103, 'a «not assigned» row of a person', '^accepted$')),
      m(dropTrigger('zb_strategy_assigned_by_default_audit', 'tenant_data.strategy_assignment'), node(R103, E1_103, 'each automatic assignment is a system event in the audit log', '^0$')),
      m(dropTrigger('zc_write_scope_strategy_journal', 'tenant_data.write_scope'), node(R103, M103, 'manual assign and removal — rows of the person', '^\\[\\]$')),
      m(replaceInFunction('tenant_data.write_scope_strategy_journal()', 'AND a.created_at = now()) THEN', 'AND false) THEN'),
        node(R103, E1_103, 'one journal row per automatic assignment', '^4$')),
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid,uuid,jsonb)', 'PERFORM tenant_data.apply_default_strategy(p_tenant_id, p_channel_account_id, scope, v_mapping);', 'NULL;'),
        node(R103, E1_103, 'SYN-103-NEW-1: default strategy v2, engine off', '^\\[null,null,"OFF"\\]$')),
      m(replaceInFunction('tenant_data.record_discovered_offers(uuid,uuid,jsonb)', 'PERFORM tenant_data.apply_default_strategy(p_tenant_id, p_channel_account_id, NULL, v_mapping);', 'NULL;'),
        node(R103, EB103, 'not assigned: listings we may not write to', '^\\[\\["ASSIGNED",null,false,true\\]\\]$')),
      m(dropTrigger('zz_append_only', 'tenant_data.strategy_assignment'), smoke('append-only tenant_data.strategy_assignment')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.strategy_assignment'), smoke('truncate tenant_data.strategy_assignment')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.strategy_assignment', ", ''),
        verify('tenant_data\\.strategy_assignment: tenant closure does not delete the table')),
    ],
  },
];

// Шаг 104 [Р-229]: выгрузка экранов — потолок 50 000 строк у файла выгрузки и событие аудита при сохранении файла (0201)
const R104 = T('screen-export-step104.pg.test.ts');
const CAP104 = 'the database refuses a screen export file over 50 000 rows';
const AUD104 = 'every saved export file is an audit event of the person who asked for it';
export const STEP104_ROWS = [
  {
    row: 'шаг 104 (Р-229, потолок)', critical: false,
    invariant: 'файл выгрузки экрана больше 50 000 строк база не сохраняет — отказ «narrow the period», а не обрезанный файл; ровно 50 000 — сохраняет; файл другого вида потолком выгрузки не ограничен; выгрузка экрана — вид, отдающий файл, с правом на отмену',
    mutations: [
      m(dropTrigger('c_bulk_job_artifact_export_cap', 'tenant_data.bulk_job_artifact'), node(R104, CAP104, 'an export over the limit', '^accepted$')),
      m(replaceInFunction('tenant_data.bulk_job_artifact_export_cap()', 'IF NEW.rows_count > 50000 AND EXISTS', 'IF false AND EXISTS'),
        node(R104, CAP104, 'an export over the limit', '^accepted$')),
      // Потолок — только у выгрузки экрана: без условия вида он ловил бы и шаблон импорта
      m(replaceInFunction('tenant_data.bulk_job_artifact_export_cap()', "AND j.kind = 'SCREEN_EXPORT') THEN", 'AND true) THEN'),
        node(R104, CAP104, 'an import template is not capped', 'over the limit of 50 000 rows')),
      // Без вида в списке «отдаёт файл» файл выгрузки не сохраняется вовсе — страж файла задания (0113) отказывает своей причиной
      m(replaceInFunction('security.file_producing_job_kinds()', "UNION ALL SELECT unnest(ARRAY['SCREEN_EXPORT'])", ''),
        node(R104, CAP104, 'an export over the limit', 'does not give the seller a file: see security.file_producing_job_kinds')),
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "WHEN p_kind = 'SCREEN_EXPORT' THEN 'VIEW_PRICING'", ''),
        verify('bulk job kind SCREEN_EXPORT has no cancel right known to the permission matrix')),
    ],
  },
  {
    row: 'шаг 104 (Р-229, аудит)', critical: false,
    invariant: 'каждый сохранённый файл выгрузки экрана — событие аудита от имени человека, создавшего задание (кто, что, сколько строк); файл другого вида события выгрузки не пишет',
    mutations: [
      m(dropTrigger('zb_screen_export_audit', 'tenant_data.bulk_job_artifact'), node(R104, AUD104, 'one event for one file', '^0$')),
      m(replaceInFunction('tenant_data.screen_export_audit()', "IF j.kind IS DISTINCT FROM 'SCREEN_EXPORT' THEN", 'IF false THEN'),
        node(R104, AUD104, 'an import template writes no export event', '^2$')),
    ],
  },
];


// Шаг 105.1 [Р-230]: доставка и продавец Buy Box в проекции снимка (0203) — форма: доставка не отрицательна и только при цене Buy Box,
// продавец — только у чужого держателя и не длиннее 200 знаков
const R1051 = T('buybox-state-step105-1.pg.test.ts');
const FORM1051 = 'the database refuses a malformed Buy Box in the snapshot projection';
export const STEP105_1_ROWS = [
  {
    row: 'шаг 105.1 (Р-230)', critical: false,
    invariant: 'доставка Buy Box в проекции снимка не отрицательна и есть только при цене Buy Box; продавец Buy Box назван только у чужого держателя (не у нашего и не у неизвестного) и не пуст и не длиннее 200 знаков',
    mutations: [
      m(dropConstraint('competitor_state_buybox_shipping_nonnegative', 'channel_data.competitor_state'), node(R1051, FORM1051, 'a negative Buy Box shipping is refused', 'resolved')),
      m(dropConstraint('competitor_state_buybox_shipping_with_price', 'channel_data.competitor_state'), node(R1051, FORM1051, 'Buy Box shipping without a Buy Box price is refused', 'resolved')),
      m(dropConstraint('competitor_state_buybox_seller_other', 'channel_data.competitor_state'), node(R1051, FORM1051, 'a seller is named only for another holder', 'resolved')),
      m(dropConstraint('competitor_state_buybox_seller_length', 'channel_data.competitor_state'), node(R1051, FORM1051, 'a seller name is at most 200 characters', 'resolved')),
    ],
  },
];

// Шаг 107 [Р-233, Р-231]: значения рамок цены канала у наблюдения (0205) и блок предложения целиком — только у рамок с неизвестными значениями
const R107 = T('channel-bounds-step107.pg.test.ts');
const SHAPE107 = 'the observation keeps values only next to bounds, with the currency, positive and ordered';
export const STEP107_ROWS = [
  {
    row: 'шаг 107 (Р-233)', critical: false,
    invariant: 'значения рамок канала — только у рамок, с валютой ровно тогда, когда названа хоть одна сторона; суммы положительные, Min не выше Max',
    mutations: [
      m(dropConstraint('offer_channel_pricing_bound_values_shape', 'channel_data.offer_channel_pricing'), node(R107, SHAPE107, 'values without bounds', '^OK$')),
      m(dropConstraint('offer_channel_pricing_bound_values_range', 'channel_data.offer_channel_pricing'), node(R107, SHAPE107, 'the minimum above the maximum', '^OK$')),
    ],
  },
  // Шаг 127 [Р-250] (П1): строка «рамки без значений блокируют предложение целиком» снята вместе с самим блоком (0230) — решение владельца.
  // Блок предложения правилом автоматического ценообразования канала держат строки шага 23 (Р-120); блок записи с рамками — адаптер (AMZ_C03)
];

/**
 * Шаг 128 [Р-250] (решение владельца по П1 в бою, 0231): рамки Amazon без прочитанных значений — блок предложения целиком у аккаунта В БОЮ
 * (назначение стратегии, включение движка, стратегия по умолчанию, привязка), а в тени — нет (решения считаются, пометка шага 127). Обе стороны —
 * своими проверками: снятая ветка боя ловится отказом в бою, снятое условие «в бою» — отказом в тени
 */
const GUARD128 = 'channel_data.offer_channel_pricing_active(uuid,uuid)';
const MAP128 = 'tenant_data.offer_mapping_channel_pricing_guard()';
export const STEP128_ROWS = [
  {
    row: 'шаг 128 (Р-250, Р-120)', critical: true,
    invariant: 'у аккаунта в бою рамки канала без прочитанных значений или со значениями не в валюте предложения блокируют предложение целиком — при назначении стратегии, включении движка, стратегии по умолчанию и привязке предложения; у аккаунта в тени — не блокируют',
    mutations: [
      m(replaceInFunction(GUARD128, "WHEN o.channel_bounds AND o.bounds_currency IS DISTINCT FROM s.currency AND a.write_mode = 'LIVE' THEN 'CHANNEL_BOUNDS_PRESENT'", "WHEN false THEN 'CHANNEL_BOUNDS_PRESENT'"),
        node(R107, 'on a live account channel bounds with values the channel named', 'live, values not read: the whole offer stays blocked (fail-closed)', '^OK$')),
      m(replaceInFunction(GUARD128, "AND a.write_mode = 'LIVE'", ''),
        node(T('channel-bounds-unread-step127.pg.test.ts'), 'the offer takes a strategy and the engine', 'offer 1: bounds whose values we cannot compare no longer block the whole offer (П1)', 'CHANNEL_BOUNDS_PRESENT')),
      m(replaceInFunction(MAP128, "WHEN x.channel_bounds AND x.bounds_currency IS DISTINCT FROM currency AND live THEN 'CHANNEL_BOUNDS_PRESENT'", "WHEN false THEN 'CHANNEL_BOUNDS_PRESENT'"),
        node(T('channel-pricing-guard.pg.test.ts'), 'on a live account the mapping guard', 'step 128: live — bounds without values block the mapping', 'resolved')),
      m(replaceInFunction(MAP128, 'AND live THEN', 'THEN'),
        node(T('channel-pricing-guard.pg.test.ts'), 'in the shadow the mapping guard', 'step 128: shadow — bounds without values do not block the mapping', 'CHANNEL_BOUNDS_PRESENT')),
    ],
  },
];

/**
 * Шаг 136 (отложенное «128», вариант (а) решения владельца 2026-11-15): перевод аккаунта в бой отказывает, пока у него включены предложения с
 * рамками Amazon Min/Max без прочитанных значений, и называет их (0232). Правило — функция списка; страж журнала режимов — её вызов
 */
const R136 = T('live-switch-bounds-step136.pg.test.ts');
const J136 = 'step 136 (deferred 128): going live is refused while enabled offers have Amazon Min/Max we cannot read';
const LIST136 = 'tenant_data.live_switch_blocking_offers(uuid,uuid)';
export const STEP136_ROWS = [
  {
    row: 'шаг 136 (отложенное 128, Р-250)', critical: true,
    invariant: 'перевод аккаунта канала в бой отказывает, пока у него включены предложения с рамками Amazon Min/Max без прочитанных значений в валюте предложения, и называет их; выключенные и с известными значениями бой не держат',
    mutations: [
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()', 'IF blocked_total IS NOT NULL THEN', 'IF false THEN'),
        node(R136, J136, 'going live is refused while such offers are enabled', '^SWITCHED$')),
      m(replaceInFunction(LIST136, "AND s.pricing_mode = 'ENGINE'", ''),
        node(R136, J136, 'two enabled offers block: limits without values and limits in another currency', '^3$')),
      m(replaceInFunction(LIST136, 'AND o.bounds_currency IS DISTINCT FROM s.currency', 'AND o.bounds_currency IS NULL'),
        node(R136, J136, 'two enabled offers block: limits without values and limits in another currency', '^1$')),
    ],
  },
];

/**
 * Шаг 109 [Р-234]: цена с купоном у строки картины рынка решения (0207) — целое число центов и строго ниже базовой цены строки. Отрезки
 * держателя из снимков сверки [Р-235] пишет прежнее правило в прежнюю таблицу — её защиты (0188) в каталоге шага 97
 */
const R109 = T('summary-step109.pg.test.ts');
const C109 = 'step 109 [Р-234]: the database refuses a coupon that is not a whole number of cents or not below the price of its row';
export const STEP109_ROWS = [
  {
    row: 'шаг 109 (Р-234)', critical: false,
    invariant: 'купон в картине рынка решения — целое число центов, не больше триллиона, строго ниже базовой цены своей строки',
    mutations: [
      m(replaceInFunction('channel_data.competitor_view_valid(jsonb)', "'rank', 'ratingCount', 'couponMinor']) n", "'rank', 'ratingCount']) n"),
        node(R109, C109, ['a coupon as text is refused', 'a coupon with a fraction of a cent is refused'], 'resolved')),
      m(replaceInFunction('channel_data.competitor_view_valid(jsonb)', "THEN (o ->> 'couponMinor')::numeric >= (o ->> 'priceMinor')::numeric ELSE false END)", 'THEN false ELSE false END)'),
        node(R109, C109, ['a coupon not below the price is refused', 'a coupon above the price is refused'], 'resolved')),
    ],
  },
];

/**
 * Шаг 112 [Р-238]: цвет товара (0209) — форма значения; применение импорта «Product details» (задание PRODUCT_IMPORT) пишет в журнал
 * импортов только строку своего вида; право на вид задания — каталог (правило 14е)
 */
const R112 = T('product-details-step112.pg.test.ts');
const C112 = 'step 112 [Р-238]: the database keeps the form of a product color';
const J112 = 'step 112 [Р-238]: a Product details apply writes only a PRODUCTS run';
export const STEP112_ROWS = [
  {
    row: 'шаг 112 (Р-238)', critical: false,
    invariant: 'цвет товара — слово продавца без пробелов по краям и двойных, без управляющих знаков, 1–40 знаков, «нет цвета» — NULL; применение импорта «Product details» пишет в журнал импортов только строку вида PRODUCTS; у вида задания PRODUCT_IMPORT есть право на отмену, известное матрице',
    mutations: [
      m(dropConstraint('product_color_form', 'tenant_data.product'),
        node(R112, C112, ['a color with spaces around is refused', 'a color with a double space is refused', 'a color with a line break is refused',
          'a color longer than 40 characters is refused', 'an empty color is refused — no color is NULL'], '^accepted$')),
      m(replaceInFunction('tenant_data.import_run_from_its_job()', "WHEN 'PRODUCT_IMPORT' THEN 'PRODUCTS'", "WHEN 'PRODUCT_IMPORT' THEN NEW.kind"),
        node(R112, J112, 'a Product details apply writes no unit-cost run', '^accepted$')),
      m(replaceInFunction('security.bulk_job_cancel_action(text)', "WHEN p_kind = 'PRODUCT_IMPORT' THEN 'MANAGE_CATALOG'", "WHEN p_kind = 'PRODUCT_IMPORT' THEN 'NO_SUCH_RIGHT'"),
        verify('bulk job kind PRODUCT_IMPORT has no cancel right known to the permission matrix')),
    ],
  },
];

/**
 * Шаг 114: приёмник уведомлений Amazon, часть А (0213). Журнал сырья — одна строка на уведомление и формы (конверт, вид идентификатора и
 * типа, размер тела); статус листинга — источник, ссылка на уведомление ровно у уведомления, части статуса и проблем, значения проблем,
 * форма SKU, одно наблюдение на уведомление. Каждая снятая защита ловится своим утверждением теста шага [Р-99]
 */
const R114 = T('notifications-step114.pg.test.ts');
const J114 = 'step 114: the database keeps the form of the raw journal';
const L114 = 'step 114: the database keeps the form of a listing status observation';
export const STEP114_ROWS = [
  {
    row: 'шаг 114 (журнал сырья уведомлений)', critical: false,
    invariant: 'журнал сырья уведомлений — одна строка на уведомление тенанта и канала; конверт — SQS или EVENTBRIDGE; идентификатор и тип — вида приёмника; тело — не больше мегабайта',
    mutations: [
      m(dropConstraint('notification_journal_once', 'channel_data.notification_journal'), node(R114, J114, 'a second row of the same notification is refused', '^accepted$')),
      m(dropConstraint('notification_journal_envelope_known', 'channel_data.notification_journal'), node(R114, J114, 'an unknown envelope is refused', '^accepted$')),
      m(dropConstraint('notification_journal_ids_form', 'channel_data.notification_journal'),
        node(R114, J114, ['a notification id outside the receiver form is refused', 'a notification type that is not a channel word is refused'], '^accepted$')),
      m(dropConstraint('notification_journal_body_size', 'channel_data.notification_journal'), node(R114, J114, 'a body over a megabyte is refused', '^accepted$')),
      // Только на добавление — общими проверками смоук-мира (строка у таблицы есть, Р-103)
      m(dropTrigger('zz_append_only', 'channel_data.notification_journal'), smoke('append-only channel_data.notification_journal')),
      m(dropTrigger('zz_no_truncate', 'channel_data.notification_journal'), smoke('truncate channel_data.notification_journal')),
    ],
  },
  {
    row: 'шаг 114 (статус листинга)', critical: false,
    invariant: 'наблюдение статуса листинга — известного источника; идентификатор уведомления ровно у наблюдения из уведомления; статус — тремя флагами или никак, проблемы — серьёзностями и действиями или никак, хотя бы одна часть; значения проблем — слова канала; SKU без управляющих знаков; одно наблюдение на уведомление',
    mutations: [
      m(dropConstraint('listing_status_source_known', 'channel_data.listing_status'), node(R114, L114, 'an unknown source is refused', '^accepted$')),
      m(dropConstraint('listing_status_notification_ref', 'channel_data.listing_status'),
        node(R114, L114, ['a notification observation without its notification id is refused', 'a polled observation with a notification id is refused'], '^accepted$')),
      m(dropConstraint('listing_status_parts', 'channel_data.listing_status'),
        node(R114, L114, ['a status with a missing flag is refused', 'an observation with neither status nor issues is refused', 'issues without their enforcement actions are refused'], '^accepted$')),
      m(dropConstraint('listing_status_issue_values', 'channel_data.listing_status'),
        node(R114, L114, ['an unknown severity is refused', 'an enforcement action that is not a channel word is refused'], '^accepted$')),
      m(dropConstraint('listing_status_sku_form', 'channel_data.listing_status'), node(R114, L114, 'a SKU with a control character is refused', '^accepted$')),
      m(dropConstraint('listing_status_once_per_notification', 'channel_data.listing_status'), node(R114, L114, 'a second observation of the same notification is refused', '^accepted$')),
      m(dropTrigger('zz_append_only', 'channel_data.listing_status'), smoke('append-only channel_data.listing_status')),
      m(dropTrigger('zz_no_truncate', 'channel_data.listing_status'), smoke('truncate channel_data.listing_status')),
    ],
  },
];

// Шаг 116 [Р-241]: живая строка «без изменения» — данные тенанта: закрытие тенанта её удаляет (правило проверки схемы называет таблицу)
export const STEP116_ROWS = [
  {
    row: 'шаг 116 (Р-241)', critical: false,
    invariant: 'живая строка «без изменения» удаляется при закрытии тенанта вместе с остальными данными тенанта',
    mutations: [
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.price_no_change_state', ", ''),
        verify('tenant_data\\.price_no_change_state: tenant closure does not delete the table')),
    ],
  },
];

// Шаг 117 (P0-16, 0220): источник каталога витрины — форма строки держится базой, у каждой формы — своя проверка с причиной [Р-94, Р-99]
const R117 = T('discovery-catalog-step117.pg.test.ts');
const J117 = 'step 117: the database keeps the form of the catalog source';
export const STEP117_ROWS = [
  {
    row: 'шаг 117 (источник каталога)', critical: false,
    invariant: 'источник каталога витрины: у отчёта нет причины отказа и неполноты и есть число, у поиска — причина из списка; число не отрицательное; витрина — идентификатором канала; закрытие тенанта удаляет строки',
    mutations: [
      m(dropConstraint('discovery_catalog_source_shape', 'tenant_data.discovery_catalog_source'),
        node(R117, J117, ['a report with a fallback reason is refused', 'a report that may be incomplete is refused', 'a report without a count is refused',
          'a search without a reason is refused', 'a search with an unknown reason is refused', 'an unknown source is refused'], '^accepted$')),
      m(dropConstraint('discovery_catalog_source_listed', 'tenant_data.discovery_catalog_source'), node(R117, J117, 'a negative count is refused', '^accepted$')),
      m(dropConstraint('discovery_catalog_source_marketplace_form', 'tenant_data.discovery_catalog_source'), node(R117, J117, 'a storefront outside the form is refused', '^accepted$')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.discovery_catalog_source', ", ''),
        verify('tenant_data\\.discovery_catalog_source: tenant closure does not delete the table')),
    ],
  },
];


// Шаг 118 (0222): выключение автоцены одного предложения — журнал держит база, у каждой формы и ветки — своя проверка с причиной [Р-94, Р-99]
const R118 = T('offer-pricing-switch-step118.pg.test.ts');
const G118 = 'step 118: the database keeps the journal honest';
const W118 = 'step 118: turning off with a write in flight is accepted';
export const STEP118_ROWS = [
  {
    row: 'шаг 118 (выключение автоцены)', critical: false,
    invariant: 'выключает и включает автоцену человек от своего имени; выключить можно только включённое, включить — только выключенное; действие известно, записка — по желанию и не пустая; журнал только на добавление, в аудите, уходит с тенантом; выключить можно и с записью в полёте, а цена выключенного предложения в канал не уходит; Р-12 держит переходы Smart Pricing',
    mutations: [
      // Без проверки «членство — того человека» несуществующее членство держит внешний ключ — другой причиной
      m(replaceInFunction('tenant_data.offer_pricing_switch_guard()', 'IF person IS NULL OR person IS DISTINCT FROM security.current_user_id() THEN', 'IF false THEN'),
        node(R118, G118, 'turned off in the name of another membership', 'foreign key')),
      m(replaceInFunction('tenant_data.offer_pricing_switch_guard()', "IF NEW.action = 'OFF' AND mode IS DISTINCT FROM 'ENGINE' THEN", 'IF false THEN'),
        node(R118, G118, 'turning off an offer that is off is refused', '^accepted$')),
      m(replaceInFunction('tenant_data.offer_pricing_switch_guard()', "IF NEW.action = 'ON' AND mode IS DISTINCT FROM 'OFF' THEN", 'IF false THEN'),
        node(R118, G118, 'turning on an offer that is on is refused', '^accepted$')),
      m(dropConstraint('offer_pricing_switch_action_known', 'tenant_data.offer_pricing_switch'), node(R118, G118, 'an unknown action is refused', '^accepted$')),
      m(dropConstraint('offer_pricing_switch_note_form', 'tenant_data.offer_pricing_switch'),
        node(R118, G118, ['an empty note is refused', 'a note longer than 500 characters is refused'], '^accepted$')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.offer_pricing_switch'),
        verify('tenant_data\\.offer_pricing_switch: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.offer_pricing_switch'),
        verify('tenant_data\\.offer_pricing_switch: administrative INSERT is not written to the audit log')),
      m(dropTrigger('zz_append_only', 'tenant_data.offer_pricing_switch'), smoke('append-only tenant_data.offer_pricing_switch')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.offer_pricing_switch'), smoke('truncate tenant_data.offer_pricing_switch')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.offer_pricing_switch', ", ''),
        verify('tenant_data\\.offer_pricing_switch: tenant closure does not delete the table')),
      // Р-12 остаётся для Smart Pricing Kaufland: снятое исключение целиком — переход в Smart Pricing при записи в полёте проходит
      m(replaceInFunction('tenant_data.write_scope_mode_switch_guard()',
        "AND NOT (OLD.pricing_mode IN ('ENGINE', 'OFF') AND NEW.pricing_mode IN ('ENGINE', 'OFF')) AND (", 'AND false AND ('),
        smoke('pricing_mode switch to Smart Pricing with an in-flight write (Р-12)')),
      // Исключение снято — «не трогай» снова ждёт очереди
      m(replaceInFunction('tenant_data.write_scope_mode_switch_guard()',
        "AND NOT (OLD.pricing_mode IN ('ENGINE', 'OFF') AND NEW.pricing_mode IN ('ENGINE', 'OFF')) AND (", 'AND ('),
        node(R118, W118, 'turning off with a write in flight is accepted', 'unfinished writes')),
      // До шага ветка была почти недостижима (Р-12 не давал сменить режим при записях в очереди); теперь она держит «цена выключенного не уходит»
      m(replaceInFunction('tenant_data.channel_write_before_update()', "IF (NEW.field = 'PRICE' AND s.pricing_mode <> 'ENGINE')", 'IF (false)'),
        node(R118, W118, { re: 'the write of a turned-off offer reached the channel: .*' }, '^true$')),
    ],
  },
];


// Шаг 119 (P0-09, 0224): база, где боевые записи запрещены (QA). Правило — одной функцией у трёх входов (рождение аккаунта, перевод в бой,
// каждая отправка); у каждого входа и у каждой части правила — своя проверка смоука с причиной [Р-94, Р-99]. Критично: QA с настоящим
// Amazon не должен изменить настоящую цену ни одним путём
const SW = 'switching a non-demo account to LIVE on a database with live writes forbidden (P0-09)';
const DW = 'dispatching a write of a non-demo LIVE account on a database with live writes forbidden (P0-09)';
export const STEP119_ROWS = [
  {
    row: 'шаг 119 (QA: боевые записи запрещены)', critical: true,
    invariant: 'на базе с настройкой repracer.live_writes (кроме allowed) аккаунт тенанта не демо не переводится в бой, не рождается боевым и не отправляет ни одной записи; настройку видит только уровень базы, сессия её не снимает; демо-тенант — исключение',
    mutations: [
      // Перевод в бой: без проверки в начале ветки «в бой» владелец со вторым фактором и подтверждением переводит аккаунт
      m(replaceInFunction('tenant_data.channel_write_mode_change_guard()', 'IF security.live_writes_refused(NEW.tenant_id) THEN', 'IF false THEN'), smoke(SW)),
      m(dropTrigger('a0_channel_account_born_live_guard', 'tenant_data.channel_account'),
        smoke('a non-demo channel account born LIVE on a database with live writes forbidden (P0-09)')),
      // Отправка: аккаунт был боевым до того, как базу закрыли, — без стража перед отправкой запись уходит в канал
      m(dropTrigger('be_channel_write_live_writes_guard', 'tenant_data.channel_write'), smoke(DW)),
      // Правило целиком выключено — отказывает каждый вход; своя проверка — отправка
      m(replaceInFunction('security.live_writes_refused(uuid)', 'SELECT security.live_writes_forbidden()', 'SELECT false'), smoke(DW)),
      // Демо-тенант больше не исключение: боевой путь симулятора на QA закрылся бы вместе с клиентским
      m(replaceInFunction('security.live_writes_refused(uuid)', 'AND NOT EXISTS (SELECT 1 FROM tenant_data.tenant t WHERE t.tenant_id = p_tenant_id AND t.demo)', ''),
        smoke('a demo channel account switches to LIVE on a database with live writes forbidden (P0-09)')),
      // Настройка читается сессией: `SET repracer.live_writes = 'allowed'` в любом соединении снимал бы страж
      m(replaceInFunction('security.live_writes_forbidden()', 'SELECT coalesce(bool_or(',
        "SELECT current_setting('repracer.live_writes', true) IS DISTINCT FROM 'allowed' AND coalesce(bool_or("),
        smoke('a session SET does not lift the database guard (P0-09)')),
      // Разрешающее значение по умолчанию: опечатка открыла бы базу, а не закрыла (fail-closed)
      m(replaceInFunction('security.live_writes_forbidden()', "cfg <> 'repracer.live_writes=allowed'", "cfg = 'repracer.live_writes=forbidden'"),
        smoke('an unknown value of the database setting forbids live writes too (P0-09, fail-closed)')),
    ],
  },
];

// Шаг 120 (P1-04, 0226): журнал уведомлений об истечении оценки комиссии — однократность и форма держит база, у каждой защиты своя проверка
const R120 = T('fee-expiry-step120.pg.test.ts');
const J120 = 'step 120 (P1-04): the database keeps the notice journal honest — a known kind that matches the time';
const N120 = 'step 120 (P1-04): the next run says nothing — no second warning for the same expiry';
export const STEP120_ROWS = [
  {
    row: 'шаг 120 (истечение оценки комиссии)', critical: false,
    invariant: 'уведомление об истечении оценки комиссии — одно на предложение, момент истечения и вид; вид — EXPIRING или EXPIRED и согласован с часами базы; журнал только на добавление и уходит с тенантом',
    mutations: [
      // Без ключа повторный заход пишет ту же строку снова — и владелец получает второе письмо о том же сроке
      m(dropConstraint('fee_expiry_notice_pkey', 'channel_data.fee_expiry_notice'), node(R120, N120, 'no second warning for the same expiry', 'FEE_ESTIMATE_EXPIR')),
      m(dropConstraint('fee_expiry_notice_kind_known', 'channel_data.fee_expiry_notice'), node(R120, J120, 'an unknown kind is refused', '^accepted$')),
      m(dropConstraint('fee_expiry_notice_kind_matches_time', 'channel_data.fee_expiry_notice'),
        node(R120, J120, ['an expiry announced before its moment is refused', 'a warning about a moment already past is refused'], '^accepted$')),
      m(dropTrigger('zz_append_only', 'channel_data.fee_expiry_notice'), smoke('append-only channel_data.fee_expiry_notice')),
      m(dropTrigger('zz_no_truncate', 'channel_data.fee_expiry_notice'), smoke('truncate channel_data.fee_expiry_notice')),
      m(replaceInFunction('maintenance.purge_tenant_channel_data(uuid)', "'channel_data.fee_expiry_notice', ", ''),
        verify('channel_data\\.fee_expiry_notice: tenant closure does not delete the table')),
    ],
  },
];

// Шаг 122 (П7, 0227): пропуски отчёта каталога у источника витрины — форму числа и образца держит база, своей проверкой с причиной [Р-94, Р-99]
const R122 = T('discovery-not-found-step122.pg.test.ts');
const J122 = 'step 122 (П7): the database keeps the form of the count — never negative, at most 20 named, never more named than counted, only for a report';
export const STEP122_ROWS = [
  {
    row: 'шаг 122 (пропуски отчёта каталога)', critical: false,
    invariant: 'SKU отчёта каталога, которых поиск подробностей не вернул: число не отрицательное, названо не больше 20 и не больше числа; у поиска по витрине — ноль',
    mutations: [
      m(dropConstraint('discovery_catalog_source_not_found', 'tenant_data.discovery_catalog_source'),
        node(R122, J122, ['a negative count is refused', 'more than 20 named is refused', 'more named than counted is refused', 'a search source with a count is refused'], '^accepted$')),
    ],
  },
];

// Шаг 123 [Р-245] (0229): показ ссылки приглашения оператору — только в транзакции выдачи и один раз; каждая ветка — своей проверкой с причиной [Р-94, Р-99]
const R123 = 'apps/operator/test/invite-reveal.pg.test.ts';
const J123 = 'step 123 [Р-245]: the database keeps the reveal honest — in the issuing transaction only, once only';
export const STEP123_ROWS = [
  {
    row: 'шаг 123 (показ ссылки приглашения, Р-245)', critical: false,
    invariant: 'ссылку приглашения оператор видит только в транзакции, которая выдала приглашение, этим же оператором для этого тенанта, и только один раз; показ — событие аудита',
    mutations: [
      m(replaceInFunction('security.operator_reveal_invitation_link(uuid, uuid, uuid)',
        'AND a.actor_user_id = p_operator_id AND a.occurred_at = now()) THEN', 'AND a.actor_user_id = p_operator_id AND a.occurred_at = now()) AND false THEN'),
        node(R123, J123, 'a reveal outside the issuing transaction is refused', '^accepted$')),
      m(replaceInFunction('security.operator_reveal_invitation_link(uuid, uuid, uuid)',
        "IF EXISTS (SELECT 1 FROM audit.audit_event a WHERE a.action = 'operator.invitation_link_revealed' AND a.entity_id = p_invitation_id) THEN", 'IF false THEN'),
        node(R123, J123, 'a second reveal is refused', '^accepted$')),
    ],
  },
];


// Шаг 172 (0237): визиты Daily Overview — журнал держит база, у каждой защиты — своя проверка с причиной [Р-94, Р-99]
const R172 = T('overview-visit-step172.pg.test.ts');
const G172 = 'step 172: the database keeps the journal honest — the visit of the session person only, the time of the database, append-only';
export const STEP172_ROWS = [
  {
    row: 'шаг 172 (визиты Daily Overview)', critical: false,
    invariant: 'визит пишет человек от своего имени; момент визита — часы базы; журнал только на добавление, в аудите, уходит с тенантом',
    mutations: [
      // Без проверки «членство — того человека» несуществующее членство держит внешний ключ — другой причиной
      m(replaceInFunction('tenant_data.overview_visit_guard()', 'IF person IS NULL OR person IS DISTINCT FROM security.current_user_id() THEN', 'IF false THEN'),
        node(R172, G172, 'a visit in the name of another membership is refused', 'foreign key')),
      m(replaceInFunction('tenant_data.overview_visit_guard()', 'NEW.visited_at := now();', ''),
        node(R172, G172, { re: 'the time of a visit is the database time, not the one asked: (.*)' }, '^2020')),
      m(dropTrigger('a0_admin_write_person_insert', 'tenant_data.overview_visit'),
        verify('tenant_data\\.overview_visit: administrative INSERT without the person guard')),
      m(dropTrigger('zz_admin_write_audit_insert', 'tenant_data.overview_visit'),
        verify('tenant_data\\.overview_visit: administrative INSERT is not written to the audit log')),
      m(dropTrigger('zz_append_only', 'tenant_data.overview_visit'), smoke('append-only tenant_data.overview_visit')),
      m(dropTrigger('zz_no_truncate', 'tenant_data.overview_visit'), smoke('truncate tenant_data.overview_visit')),
      m(replaceInFunction('maintenance.purge_tenant_data(uuid)', "'tenant_data.overview_visit', ", ''),
        verify('tenant_data\\.overview_visit: tenant closure does not delete the table')),
    ],
  },
];

// Шаг 176 [Р-256] (0239): клиентский тенант — только amazon.com на базе с настройкой repracer.client_channels. Правило — одной функцией
// у двух входов (аккаунт канала, запрос подключения); у каждого входа и у каждой части правила — своя проверка смоука с причиной [Р-94, Р-99]
const CE = 'a client tenant connects an eBay account on a database with client channels Amazon US only (R-256)';
export const STEP176_ROWS = [
  {
    row: 'шаг 176 (клиентский тенант — только Amazon US)', critical: false,
    invariant: 'на базе с настройкой repracer.client_channels (кроме all) у тенанта не демо аккаунт канала заводится и меняется только на amazon.com, подключение другого канала не начинается; настройку видит только уровень базы; демо-тенант — исключение',
    mutations: [
      m(dropTrigger('a00_channel_account_client_channels_guard', 'tenant_data.channel_account'), smoke(CE)),
      m(dropTrigger('a00_channel_authorization_request_client_channels_guard', 'tenant_data.channel_authorization_request'),
        smoke('a client tenant starts an eBay authorization on a database with client channels Amazon US only (R-256)')),
      // Только вставка: витрины заведённого аккаунта amazon.com расширялись бы правкой
      m(`DROP TRIGGER a00_channel_account_client_channels_guard ON tenant_data.channel_account;
         CREATE TRIGGER a00_channel_account_client_channels_guard BEFORE INSERT ON tenant_data.channel_account
           FOR EACH ROW EXECUTE FUNCTION tenant_data.channel_account_client_channels_guard()`,
        smoke('a client amazon.com account gains a European storefront on a database with client channels Amazon US only (R-256)')),
      m(replaceInFunction('security.client_channel_refused(uuid,text,text[])', 'SELECT security.client_channels_restricted()', 'SELECT false'), smoke(CE)),
      // Демо больше не исключение: три канала симулятора на QA закрылись бы вместе с клиентскими
      m(replaceInFunction('security.client_channel_refused(uuid,text,text[])', 'AND NOT EXISTS (SELECT 1 FROM tenant_data.tenant t WHERE t.tenant_id = p_tenant_id AND t.demo)', ''),
        smoke('a demo tenant connects eBay on a database with client channels Amazon US only (R-256)')),
      // Любая витрина Amazon — amazon.de прошла бы
      m(replaceInFunction('security.client_channel_refused(uuid,text,text[])', "p_marketplaces <@ ARRAY['ATVPDKIKX0DER']::text[]", 'true'),
        smoke('a client tenant connects amazon.de on a database with client channels Amazon US only (R-256)')),
      // Пустой список витрин содержится в любом — аккаунт без витрин прошёл бы как amazon.com
      m(replaceInFunction('security.client_channel_refused(uuid,text,text[])', 'cardinality(p_marketplaces) > 0 AND ', ''),
        smoke('an account without storefronts is not Amazon US (R-256, fail-closed)')),
      // Настройка читается сессией: `SET repracer.client_channels = 'all'` в любом соединении снимал бы страж
      m(replaceInFunction('security.client_channels_restricted()', 'SELECT coalesce(bool_or(',
        "SELECT current_setting('repracer.client_channels', true) IS DISTINCT FROM 'all' AND coalesce(bool_or("),
        smoke('a session SET does not lift the client channels guard (R-256)')),
      // Разрешающее значение по умолчанию: опечатка открыла бы базу, а не закрыла (fail-closed)
      m(replaceInFunction('security.client_channels_restricted()', "cfg <> 'repracer.client_channels=all'", "cfg = 'repracer.client_channels=amazon_us'"),
        smoke('an unknown value of the database setting restricts client channels too (R-256, fail-closed)')),
    ],
  },
];

// Шаг 191 [Р-257] (0240): снятие ЛЮБОЙ остановки человеком — тенанта, аккаунта, витрины — только со вторым фактором (отчёт Мердана 2 декабря, A2)
const R191 = T('audit-guards.pg.test.ts');
export const STEP191_ROWS = [
  {
    row: 'шаг 191 (снятие любой остановки — второй фактор)', critical: true,
    invariant: 'остановку аккаунта и витрины, как и остановку тенанта, снимает только участник со вторым фактором; отказывает база (Р-88, Р-257)',
    mutations: [
      // Прежнее условие 0053 — второй фактор только у тенанта: остановку аккаунта снимал бы вход одним паролем
      m(replaceInFunction('tenant_data.price_stop_role_guard()', "IF TG_OP = 'UPDATE' AND NOT security.session_mfa() THEN",
        "IF TG_OP = 'UPDATE' AND NEW.scope_type = 'TENANT' AND NOT security.session_mfa() THEN"),
        node(R191, 'step 191 [Р-257]: releasing an account or a storefront stop needs a second factor too; stopping does not',
          'step 191: the CHANNEL_ACCOUNT stop is not released without a second factor', '^RELEASED$')),
    ],
  },
  {
    // Матрица C (отчёт Мердана, раздел 4): остановка аккаунта и витрины держит запись, уже стоящую в очереди, и повтор отказавшей записи —
    // прежние проверки применения брали только остановку пространства
    row: 'шаг 191 (остановка держит очередь и повторы)', critical: true,
    invariant: 'перед каждой отправкой цены база ищет действующую остановку пространства, аккаунта или витрины; ждущая запись и повтор отказавшей под остановкой не уходят (Р-69)',
    mutations: [
      // Без ветки аккаунта и витрины страж видел бы только остановку пространства
      m(replaceInFunction('tenant_data.pricing_stop_for(uuid,uuid)', 'OR EXISTS (', 'OR false AND EXISTS ('),
        node(T('stop-paths-step191.pg.test.ts'), 'step 191 (C1, C3, C7): a write queued before a CHANNEL_ACCOUNT stop is not sent — the dispatcher ends it PRICING_STOPPED; a new decision under the stop is not committed',
          'step 191: the write queued before the CHANNEL_ACCOUNT stop is not dispatched', '^DISPATCH$')),
      // Страж только на первой отправке: повтор отказавшей записи (FAILED → DISPATCHED) ушёл бы под остановкой
      m(replaceInFunction('tenant_data.channel_write_stop_guard()', "OLD.status IS DISTINCT FROM 'DISPATCHED'", "OLD.status = 'PENDING'"),
        node(T('stop-paths-step191.pg.test.ts'), 'step 191 (C7): a write that failed before a storefront stop is not retried while the stop holds',
          'step 191: the retry under the storefront stop is not sent', '^DISPATCH$')),
    ],
  },
];

// Шаг 192 (решение владельца 2026-12-03 по матрице C, п. 7): строки стражей системной остановки Р-51 — их держали смоук-проверки без строки
// каталога (строка отложенного «191 (матрица C, Р-51)»), — и новых проверок 0241: запись, ждавшая всю остановку, после снятия не уходит,
// база ставит запрос на переоценку. Критичные: это последний рубеж перед отправкой цены в магазин
const R192 = T('stop-superseded-step192.pg.test.ts');
const R192_TENANT = 'step 192 (1) [Р-258]: a write that waited in the queue through a TENANT stop is not sent after the resume — it is superseded and the price is decided again';
const R192_ACCOUNT = 'step 192 (1) [Р-258]: a write that waited in the queue through a CHANNEL_ACCOUNT stop is not sent after the resume — it is superseded and the price is decided again';
const R192_STOREFRONT = 'step 192 (1) [Р-258]: a write that waited in the queue through a STOREFRONT stop is not sent after the resume — it is superseded and the price is decided again';
const R192_DISTRUST = 'step 192 (1) [Р-258, Р-118]: a write that waited through a channel distrust is superseded after its release';
const R192_HALT = 'step 192 (1) [Р-258, Р-51]: a competitor-derived write that waited through a system halt is superseded after the release';
const R192_RETRY = 'step 192 (3) [Р-258]: a retry during a stop stays PRICING_STOPPED and is decided again after the resume; a retry due after the resume is superseded';
const R192_CONTROL = 'step 192 (control): a write created after the resume goes out; a halt does not touch a price that is not competitor-derived';
const R1923 = 'services/pricing-worker/test/tenant-routing.pg.test.ts';
const R1923_TEST = 'step 192.3 [Р-31]: a write of tenant A never leaves through the account or the keys of tenant B — one dispatcher, writes of both tenants at once';
export const STEP192_ROWS = [
  {
    row: 'шаг 192 (Р-51: системная остановка витрины)', critical: true,
    invariant: 'пока действует системная остановка витрины, цена из данных конкурентов не одобряется и не отправляется; фиксированная и маржинальная — да (Р-51)',
    mutations: [
      // Страж решения: одобрение цены из данных конкурентов под остановкой прошло бы
      m(replaceInFunction('channel_data.price_decision_floor_guard()', "IF NEW.outcome = 'APPROVED' AND NEW.competitor_derived THEN", 'IF false THEN'),
        smoke('competitor-derived approval while halted (Р-51)')),
      // Страж отправки: ждавшая запись из данных конкурентов ушла бы под остановкой
      m(replaceInFunction('tenant_data.channel_write_ceiling_guard()', 'IF halt_id IS NOT NULL AND EXISTS (', 'IF false AND EXISTS ('),
        smoke('dispatch of a competitor-derived write while halted (Р-51)')),
      // Остановка ВИТРИНЫ: без сверки витрины предложения поиск остановки видел бы только остановку всего аккаунта
      m(replaceInFunction('channel_data.pricing_halt_for(uuid,uuid)', '(h.marketplace IS NULL OR EXISTS (', '(h.marketplace IS NULL OR false AND EXISTS ('),
        smoke('competitor-derived approval while halted (Р-51)')),
    ],
  },
  {
    row: 'шаг 192 (запись старше снятой остановки не уходит)', critical: true,
    invariant: 'перед каждой отправкой цены база ищет остановку, снятую после создания записи: человеком (тенант, аккаунт, витрина), недоверие каналу, системную — для цены из данных конкурентов; момент снятия — по часам базы (Р-258)',
    mutations: [
      m(dropTrigger('bf_channel_write_superseded_by_stop', 'tenant_data.channel_write'),
        node(R192, R192_TENANT, 'step 192: the write queued before the TENANT stop is not sent after the resume', '^DISPATCH$')),
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', 'AND s.channel_account_id = st.channel_account_id', 'AND false'),
        node(R192, R192_ACCOUNT, 'step 192: the write queued before the CHANNEL_ACCOUNT stop is not sent after the resume', '^DISPATCH$')),
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', 'm.marketplace = st.marketplace', 'false'),
        node(R192, R192_STOREFRONT, 'step 192: the write queued before the STOREFRONT stop is not sent after the resume', '^DISPATCH$')),
      // Часы процесса вместо часов базы: консоль, отстающая на час (часы мира в демо), прятала бы остановку от правила
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', 'st.release_recorded_at > NEW.created_at', 'st.released_at > NEW.created_at'),
        node(R192, R192_STOREFRONT, 'step 192: the write queued before the STOREFRONT stop is not sent after the resume', '^DISPATCH$')),
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', 'd.release_recorded_at > NEW.created_at', 'false'),
        node(R192, R192_DISTRUST, 'step 192: the write queued before the distrust is not sent after its release', '^DISPATCH$')),
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', 'h.release_recorded_at > NEW.created_at', 'false'),
        node(R192, R192_HALT, 'step 192: the competitor-derived write queued before the halt is not sent after its release', '^DISPATCH$')),
      // Системная остановка не держит фиксированную цену (Р-51) — и после снятия её запись не вытесняется
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', 'AND pd.competitor_derived)', ')'),
        node(R192, R192_CONTROL, 'step 192 (control): Р-51 — a fixed price is not held by a system halt, before or after', '^ENDED$')),
      // Момент снятия ставит база: без триггера момента у остановки его нет, и правило её не видит
      m(dropTrigger('b_price_stop_release_moment', 'tenant_data.price_stop'),
        node(R192, R192_TENANT, 'step 192: the write queued before the TENANT stop is not sent after the resume', '^DISPATCH$')),
      m(dropTrigger('cb_channel_distrust_release_moment', 'channel_data.channel_distrust'),
        node(R192, R192_DISTRUST, 'step 192: the write queued before the distrust is not sent after its release', '^DISPATCH$')),
      m(dropTrigger('cb_pricing_halt_release_moment', 'channel_data.pricing_halt'),
        node(R192, R192_HALT, 'step 192: the competitor-derived write queued before the halt is not sent after its release', '^DISPATCH$')),
    ],
  },
  {
    row: 'шаг 192 (цена после остановки решается заново)', critical: true,
    invariant: 'запись цены, завершённая остановкой — действующей или снятой после её создания, — ставит запрос на переоценку; после снятия пересчёт решает цену заново (Р-258)',
    mutations: [
      m(replaceInFunction('tenant_data.request_floor_raise()', "NEW.end_reason IN ('PRICING_STOPPED', 'CHANNEL_DISTRUSTED', 'WRITE_SUPERSEDED_BY_STOP')", "NEW.end_reason IN ('PRICING_STOPPED', 'CHANNEL_DISTRUSTED')"),
        node(R192, R192_TENANT, 'step 192: the database asks to decide the price again', '^none$')),
      m(replaceInFunction('tenant_data.request_floor_raise()', "NEW.end_reason IN ('PRICING_STOPPED', 'CHANNEL_DISTRUSTED', 'WRITE_SUPERSEDED_BY_STOP')", "NEW.end_reason IN ('CHANNEL_DISTRUSTED', 'WRITE_SUPERSEDED_BY_STOP')"),
        node(R192, R192_RETRY, 'step 192: a retry held by the stop asks to decide the price again', '^none$')),
    ],
  },
  {
    row: 'шаг 192.3 (Р-31: запись тенанта не уходит через аккаунт другого тенанта)', critical: true,
    invariant: 'тенант из сообщения сверяется с аккаунтом канала под RLS: пара «тенант B, аккаунт A» не открывает сессию канала ключами A, запрос в канал не уходит',
    mutations: [
      // Политика изоляции аккаунтов пропускает любой тенант: каталог процесса отдал бы тенанту B аккаунт A, и адаптер подписал бы запрос ключами A
      m('ALTER POLICY tenant_isolation ON tenant_data.channel_account USING (true)',
        node(R1923, R1923_TEST, 'a call naming tenant B with the account of tenant A reached the channel', '^[1-9][0-9]*$')),
    ],
  },
];

// Шаг 195 (P0, финансовая безопасность, п. 1 и 13): роль удаления по сроку наследует процесс планировщика (и консоль, у которой
// есть его строка подключения). До шага через неё сессия планировщика удаляла свежие строки аудита и входов пола (SET ROLE) и
// действующие остановки цен (напрямую). Запись — только у repracer_purger, в которую не входит ни одна роль входа (0242, 0243).
// Членство в роли — свойство кластера, а не базы, поэтому «выдать repracer_purger роли входа» мутацией не проверяется: прогон
// мутаций идёт по копиям одной базы параллельно, и такая мутация задела бы соседей; её держит правило 14и проверки схемы.
const R195 = 'packages/pricing-store-pg/test/audit-immutability-step195.pg.test.ts';
const R195_JOURNAL = 'step 195 (P0): no login role — directly or through SET ROLE — updates or deletes a fresh audit row or any append-only journal row';
const R195_STOPS = 'step 195 (P0): no login role deletes an active price stop or a system halt — a stop is released only by its guarded release';
export const STEP195_ROWS = [
  {
    row: 'шаг 195 (роль удаления по сроку только читает: аудит и остановки не удаляются)', critical: true,
    invariant: 'ни одна роль входа — ни напрямую, ни через SET ROLE — не меняет и не удаляет строки журналов только на добавление (аудит, min_price, max_price, себестоимость) и не удаляет действующую остановку цен; запись по сроку — только функциями от repracer_purger, в которую не входит ни одна роль входа',
    mutations: [
      // Шаг до правки целиком для аудита: право, политика удаления и исключение в защите неизменяемости — у роли хранения
      m(`GRANT DELETE ON audit.audit_event TO repracer_retention; ALTER POLICY retention_delete ON audit.audit_event TO repracer_retention, repracer_purger;
         DO $mut$ BEGIN EXECUTE replace(pg_get_functiondef('security.forbid_mutation()'::regprocedure),
           $q$current_user IN ('repracer_purger', 'repracer_identity_purger')$q$, $q$current_user IN ('repracer_retention', 'repracer_purger', 'repracer_identity_purger')$q$); END $mut$`,
        node(R195, R195_JOURNAL, 'no login role changes or removes a fresh append-only row', 'DELETE audit\\.audit_event → rows [1-9]'),
        smoke('scheduler deletes audit rows through SET ROLE repracer_retention (step 195)'),
        verify('role repracer_retention may DELETE audit\\.audit_event')),
      // Действующая остановка человеком: право и политика удаления у роли хранения — процесс планировщика снимает её DELETE
      m('GRANT DELETE ON tenant_data.price_stop TO repracer_retention; ALTER POLICY retention_delete ON tenant_data.price_stop TO repracer_retention, repracer_purger',
        node(R195, R195_STOPS, 'no login role changes or removes an active stop', 'DELETE tenant_data\\.price_stop → rows [1-9]'),
        smoke('scheduler deletes an active price stop (step 195)'),
        verify('role repracer_retention may DELETE tenant_data\\.price_stop')),
      // Системная остановка витрины — тем же путём
      m('GRANT DELETE ON channel_data.pricing_halt TO repracer_retention; ALTER POLICY retention_delete ON channel_data.pricing_halt TO repracer_retention, repracer_purger',
        node(R195, R195_STOPS, 'no login role changes or removes an active stop', 'DELETE channel_data\\.pricing_halt → rows [1-9]'),
        verify('role repracer_retention may DELETE channel_data\\.pricing_halt')),
      // Состояние закрытия тенанта писала роль хранения напрямую: сессия планировщика сбросила бы отметку выгрузки доказательств
      m('GRANT UPDATE ON maintenance.tenant_purge_status TO repracer_retention',
        smoke('scheduler writes the purge state directly (step 195)'),
        verify('role repracer_retention may UPDATE maintenance\\.tenant_purge_status')),
      // Свёртку цен суток вставляла роль хранения: сессия планировщика записала бы «доказательство Omnibus» своей цены
      m('GRANT INSERT ON tenant_data.price_daily TO repracer_retention',
        verify('role repracer_retention may INSERT tenant_data\\.price_daily')),
      m('CREATE POLICY mutation_retention_write ON tenant_data.price_daily FOR INSERT TO repracer_retention WITH CHECK (true)',
        verify('role repracer_retention has the INSERT policy mutation_retention_write')),
      // Функция удаления, принадлежащая роли хранения, удаляет правами роли, в которую процесс входит SET ROLE
      m('ALTER FUNCTION maintenance.close_price_days(timestamp with time zone, integer) OWNER TO repracer_retention',
        verify('role repracer_retention owns a function')),
    ],
  },
  {
    // Шаг 195.2 (P0-10 передачи QA): заблокированное предложение не пишется — у стража статуса единицы не было ни теста, ни строки
    row: 'шаг 195 (P0-10: заблокированная единица записи не пишется)', critical: true,
    invariant: 'запись единицы в статусе BLOCKED не отправляется и не выходит из BLOCKED: повтор отказавшей записи и вывод ждущей отклоняет база',
    mutations: [
      m(replaceInFunction('tenant_data.channel_write_before_update()', "OR (s.status IN ('HELD', 'CONTESTED', 'BLOCKED') AND NOT", "OR (s.status IN ('HELD', 'CONTESTED') AND NOT"),
        node('packages/pricing-store-pg/test/write-recheck.pg.test.ts',
          'step 195 (P0-10): a blocked write scope sends nothing — the dispatcher holds the write and a direct dispatch is refused by the database',
          // Без стража сам диспетчер отправляет запись заблокированной единицы — его захват держится на этом страже
          'step 195 (P0-10): the dispatcher sends nothing of a blocked scope', 'was sent|was retried')),
    ],
  },
  {
    // Шаг 195.2 (P0-02b, P0-04b, P0-05b передачи QA): остановки РАЗНЫХ видов держат цену каждая сама — шаг 191 проверял перекрытие одного
    // вида, шаг 192 — каждый вид по отдельности. Дефектов не нашлось: красное сначала заменено мутациями (заявлено в доказательстве шага)
    row: 'шаг 195 (P0-02b, P0-04b, P0-05b: остановки разных видов, запрос после остановки, запись своей транзакции)', critical: true,
    invariant: 'снятие остановки человеком оставляет в силе недоверие каналу и системную остановку (и наоборот); запись, завершённая действующим недоверием, ставит запрос на переоценку, действующей системной остановкой — нет; запись транзакции, начавшейся до снятия, уходит этой транзакцией; порог цены канала после снятой остановки не уходит (Р-69, Р-118, Р-51, Р-258)',
    mutations: [
      // Страж отправки недоверия: после снятия остановки человеком ждавшая запись ушла бы (или была бы вытеснена снятой остановкой —
      // но не названа действующим недоверием)
      m(replaceInFunction('tenant_data.channel_write_distrust_guard()', 'IF distrust_id IS NOT NULL THEN', 'IF false THEN'),
        node(T('stop-overlap-step195.pg.test.ts'),
          'step 195 (P0-02b, P0-05b): a person stop and a channel distrust hold on their own — resuming the stop leaves the distrust in force; the write it ends asks to decide the price again',
          'step 195 (P0-02b): after the person stop is resumed the distrust still holds the queued write', '^(DISPATCH|ENDED WRITE_SUPERSEDED_BY_STOP)$')),
      // Страж отправки системной остановки: цена из данных конкурентов после снятия остановки человеком ушла бы мимо действующей остановки
      m(replaceInFunction('tenant_data.channel_write_ceiling_guard()', 'IF halt_id IS NOT NULL AND EXISTS (', 'IF false AND EXISTS ('),
        node(T('stop-overlap-step195.pg.test.ts'),
          'step 195 (P0-02b, P0-05b): a person stop and a system halt hold on their own — resuming the stop leaves the halt holding competitor-derived prices; the halt asks for nothing',
          'step 195 (P0-02b): after the person stop is resumed the system halt still holds the competitor-derived write', '^(DISPATCH|ENDED WRITE_SUPERSEDED_BY_STOP)$')),
      // Запрос на переоценку после действующего недоверия: без него после снятия цена ждала бы следующего снимка
      m(replaceInFunction('tenant_data.request_floor_raise()', "NEW.end_reason IN ('PRICING_STOPPED', 'CHANNEL_DISTRUSTED', 'WRITE_SUPERSEDED_BY_STOP')", "NEW.end_reason IN ('PRICING_STOPPED', 'WRITE_SUPERSEDED_BY_STOP')"),
        node(T('stop-overlap-step195.pg.test.ts'),
          'step 195 (P0-02b, P0-05b): a person stop and a channel distrust hold on their own — resuming the stop leaves the distrust in force; the write it ends asks to decide the price again',
          'step 195 (P0-05b): a write ended by an active distrust asks to decide the price again', '^none$')),
      // Действующая системная остановка запроса не ставит (0241, п. 3): цены из данных конкурентов решает следующий снимок
      m(replaceInFunction('tenant_data.request_floor_raise()', "NEW.end_reason IN ('PRICING_STOPPED', 'CHANNEL_DISTRUSTED', 'WRITE_SUPERSEDED_BY_STOP')", "NEW.end_reason IN ('PRICING_STOPPED', 'CHANNEL_DISTRUSTED', 'WRITE_SUPERSEDED_BY_STOP', 'CHANNEL_HALTED')"),
        node(T('stop-overlap-step195.pg.test.ts'),
          'step 195 (P0-02b, P0-05b): a person stop and a system halt hold on their own — resuming the stop leaves the halt holding competitor-derived prices; the halt asks for nothing',
          'step 195 (P0-05b): a write ended by an active system halt asks for nothing — the next snapshot decides the price', 'STOP_HELD')),
      // Исключение «запись своей транзакции»: без него решение, начатое до снятия и пропущенное стражем решения, вытеснялось бы снятием
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', 'IF NEW.created_at >= now() THEN', 'IF false THEN'),
        node(T('stop-overlap-step195.pg.test.ts'),
          'step 195 (P0-04b): a decision whose transaction began before the resume and sends its own write in that transaction goes out — the guard does not supersede it',
          'step 195 (P0-04b): the write of a transaction that began before the resume is sent by that transaction', '^(QUEUED|CONTEXT_CHANGED|COMMITTED|ENDED)')),
      // Порог цены канала (Smart Pricing): без своей ветки поля он ушёл бы после снятой остановки по данным до неё
      m(replaceInFunction('tenant_data.channel_write_superseded_by_stop()', "IF NEW.field NOT IN ('PRICE', 'CHANNEL_MIN_PRICE') THEN", "IF NEW.field NOT IN ('PRICE') THEN"),
        smoke('dispatch of a channel price floor write queued before a released stop (Р-258, step 195)')),
    ],
  },  {
    // Шаг 195.2 (P0-08b передачи QA): потолок перепроверяет сам диспетчер (прежде — только смоук прямым UPDATE), а у веток пола перед
    // отправкой — срока оценки комиссии, перевода курсом ЕЦБ и ставки НДС — свои мутации своими проверками
    row: 'шаг 195 (P0-08b: потолок у диспетчера, срок комиссии, курс и НДС перед отправкой)', critical: true,
    invariant: 'перед каждой отправкой цены база заново считает потолок и пол маржи по текущим оценке комиссии (только действующей), курсу ЕЦБ и ставке НДС; запись вне границ диспетчер завершает перепроверкой границ (Р-44, Р-83, Р-244)',
    mutations: [
      m(dropTrigger('ba_channel_write_ceiling_dispatch', 'tenant_data.channel_write'),
        node(T('write-recheck.pg.test.ts'), 'step 195 (P0-08b): max_price was lowered between decision and dispatch — the dispatcher itself does not send the write',
          'step 195 (P0-08b): the dispatcher does not send a write above the lowered max_price', '^sent')),
      // Истёкшая оценка комиссии считалась бы действующей: пол — по устаревшей комиссии, а не «цена замерзает» [Р-244]
      m(replaceInFunction('tenant_data.effective_price_floor(uuid,uuid,timestamptz)', 'fe.valid_until > p_at', 'true'),
        node(T('write-recheck.pg.test.ts'), 'step 195 (P0-08b): the fee estimate expired between decision and dispatch — the floor cannot be computed and the write does not go out',
          'step 195 (P0-08b): the dispatcher does not send a write once the fee estimate has expired', '^sent')),
      // Шаг 195.3: курс старше 6 дней считался бы годным — пол по устаревшему курсу, а не «цена замерзает» [Р-61]
      m(replaceInFunction('tenant_data.effective_price_floor(uuid,uuid,timestamptz)', "ELSIF (p_at AT TIME ZONE 'UTC')::date - rate_day > 6 THEN", 'ELSIF false THEN'),
        node(T('write-recheck.pg.test.ts'), 'step 195.3 (P0-08b): the ECB rate went stale between decision and dispatch — the floor cannot be computed and the write does not go out',
          'step 195.3 (P0-08b): the dispatcher does not send a write once the ECB rate is stale', '^sent')),
      // Себестоимость в другой валюте без перевода курсом: число евро считалось бы долларами — пол ниже настоящего [Р-61]
      m(replaceInFunction('tenant_data.effective_price_floor(uuid,uuid,timestamptz)', 'unit := tenant_data.convert_cost_up(unit, c.currency, s.currency, micros);', 'NULL;'),
        node(T('write-recheck.pg.test.ts'), 'Р-83: the ECB rate changed between decision and dispatch — the converted cost blocks the write',
          { re: 'FX: the write reached the channel: .*' }, '^false$')),
      // Ставка НДС не входит в пол: пол цены брутто ниже настоящего [Р-53]
      m(replaceInFunction('tenant_data.effective_price_floor(uuid,uuid,timestamptz)', 't := vat;', 't := 0;'),
        node(T('write-recheck.pg.test.ts'), 'Р-83: the VAT rate rose between decision and dispatch — the margin floor blocks the write',
          { re: 'VAT: the write reached the channel: .*' }, '^false$')),
    ],
  },
  {
    row: 'шаг 196.1 (D-04: Automate Pricing блокирует включённое предложение, снятие — с 2FA и только устранимой причины)', critical: true,
    invariant: 'наблюдение Amazon Automate Pricing у включённого предложения блокирует его единицу записи в базе — в тени и в бою одинаково; выключенное предложение и наблюдение без Automate Pricing не блокируют ничего; снимает блок только человек — со вторым фактором и только при причине из списка базы, которую продавец устраняет сам в канале (Р-115, Р-257, решения владельца 2026-12-13)',
    mutations: [
      // Блока нет вовсе: тень считала бы решения у предложения, которое оценивает Amazon (D-04)
      m(dropTrigger('zb_offer_channel_pricing_blocks_engine', 'channel_data.offer_channel_pricing'),
        node(T('automate-pricing-block-step196.pg.test.ts'), 'step 196.1 (D-04) [Р-115]: Automate Pricing seen on an enabled offer blocks it in the database; an offer that is off and an observation without Automate Pricing block nothing',
          'step 196.1 (D-04): Automate Pricing blocks the enabled offer', '^ACTIVE ')),
      // Блок и выключенного предложения: «Enable» отказывал бы, а снять было бы нечем — у выключенного нет Resume
      m(replaceInFunction('channel_data.offer_channel_pricing_blocks_engine()', "AND ws.pricing_mode = 'ENGINE'", ''),
        node(T('automate-pricing-block-step196.pg.test.ts'), 'step 196.1 (D-04) [Р-115]: Automate Pricing seen on an enabled offer blocks it in the database; an offer that is off and an observation without Automate Pricing block nothing',
          'step 196.1 (D-04): Automate Pricing blocks the enabled offer', '^BLOCKED BLOCKED ')),
      // Поправки владельца к 196.1: снять блок — только со вторым фактором [Р-257] и только устранимой продавцом причины
      m(dropTrigger('a2_write_scope_resume_guard', 'tenant_data.write_scope'),
        node(T('automate-pricing-block-step196.pg.test.ts'), 'step 196.1 (2FA) [Р-257]: without a second factor the database refuses to resume a blocked offer',
          'step 196.1 (2FA): the database refuses to resume without a second factor', '^resumed$')),
      m(replaceInFunction('tenant_data.write_scope_resume_guard()', 'IF NOT security.session_mfa() THEN', 'IF false THEN'),
        node(T('automate-pricing-block-step196.pg.test.ts'), 'step 196.1 (2FA) [Р-257]: without a second factor the database refuses to resume a blocked offer',
          'step 196.1 (2FA): the database refuses to resume without a second factor', '^resumed$')),
      // «Снять любой блок»: причина не сверяется со списком — продавец снимал бы блок, который должна разобрать команда платформы
      m(replaceInFunction('tenant_data.write_scope_resume_guard()', 'IF reason IS NULL OR NOT reason = ANY (security.self_resolvable_block_reasons()) THEN', 'IF false THEN'),
        node(T('automate-pricing-block-step196.pg.test.ts'), 'step 196.1 (cause): a block for a cause the seller cannot resolve in the channel is not resumed — not in the database, not by Resume',
          'step 196.1 (cause): the database refuses to resume a block the seller cannot resolve', '^resumed$')),
      // Список шире: причина, которую продавец в канале не устраняет, стала бы снимаемой
      m(replaceInFunction('security.self_resolvable_block_reasons()', "ARRAY['CHANNEL_REPRICER_ACTIVE']", "ARRAY['CHANNEL_REPRICER_ACTIVE', 'RESPONSE_MISMATCH']"),
        node(T('automate-pricing-block-step196.pg.test.ts'), 'step 196.1 (cause): a block for a cause the seller cannot resolve in the channel is not resumed — not in the database, not by Resume',
          'step 196.1 (cause): the database refuses to resume a block the seller cannot resolve', '^resumed$')),
    ],
  },
  {
    // Шаг 223 (0246): «нет записи источника остатков» — не ноль: отправлять по такому товару нечего
    row: 'шаг 223 (остатки: источник обязателен, товар без числа источника в канал не отправляется)', critical: true,
    invariant: 'синхронизация количества включается только у тенанта с действующим источником остатков; запись количества создаётся и отправляется только по товару, о котором действующий источник прислал число: проверка — при создании и перед каждой отправкой',
    mutations: [
      m(dropTrigger('a4_write_scope_stock_source_required', 'tenant_data.write_scope'), smoke('quantity sync without an active stock source (шаг 223)')),
      // Выключенный источник считался бы источником
      m(replaceInFunction('tenant_data.write_scope_stock_source_required()', "AND s.status = 'ACTIVE'", ''), smoke('quantity sync without an active stock source (шаг 223)')),
      // Правило — о включении, а не о единице: без условия источника требовала бы и единица с выключенной синхронизацией
      m(replaceInFunction('tenant_data.write_scope_stock_source_required()', "IF NEW.field <> 'QUANTITY' OR NOT coalesce(NEW.quantity_sync_enabled, false) THEN", "IF NEW.field <> 'QUANTITY' THEN"),
        smoke('a quantity write scope with the sync off needs no stock source (шаг 223)')),
      m(dropTrigger('bg_channel_write_stock_figure_required', 'tenant_data.channel_write'), smoke('a quantity write for a product the stock source says nothing about (шаг 223)')),
      // Последний рубеж: правило только о создании записи не видит источника, выключенного, пока запись ждала отправки
      m(replaceInFunction('tenant_data.channel_write_stock_figure_required()', "IF TG_OP = 'UPDATE' AND NOT (NEW.status = 'DISPATCHED' AND OLD.status IS DISTINCT FROM 'DISPATCHED') THEN", "IF TG_OP = 'UPDATE' THEN"),
        smoke('dispatch of a quantity write whose stock source is switched off (шаг 223)')),
      m(replaceInFunction('tenant_data.channel_write_stock_figure_required()', " AND s.status = 'ACTIVE'", ''),
        smoke('dispatch of a quantity write whose stock source is switched off (шаг 223)')),
    ],
  },
];
