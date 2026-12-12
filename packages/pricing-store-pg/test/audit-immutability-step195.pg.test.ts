import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { MemorySeedScope } from '@repracer/pricing-pipeline';
import { createPool, seedPricingWorld, type PgPool } from '../src/index.ts';
import { createIsolatedDatabase, requireEnv, type TestRole } from './isolated-db.ts';
import { engineCost } from './drafts.ts';

/**
 * Шаг 195 (P0 передачи QA, 2026-12-12): журнал аудита, неизменяемые журналы и действующие остановки цен нельзя переписать или удалить
 * НИ ОДНОЙ ролью входа процессов — ни ею самой (по унаследованным правам), ни ролью, в которую она может переключиться (`SET ROLE`).
 * Прежние проверки пробовали UPDATE суперпользователем (`smoke_append_only.sql`) и UPDATE/DELETE административной ролью
 * (`identity.pg.test.ts`); DELETE остальными ролями не пробовал никто (принятый риск 10 — о пробеле проверки, не о доступе).
 *
 * Свойство: строка живого тенанта после любой попытки на месте. Отказ — ошибка с причиной («permission denied»,
 * «append-only table … is forbidden») или ноль затронутых строк (RLS их не показывает): ни одна строка не изменилась и не исчезла.
 * Удаление по сроку и закрытие тенанта идут функциями базы (SECURITY DEFINER) — их проверяют свои тесты, а не сессия процесса.
 * Каждая попытка — в откатываемой транзакции. Данные синтетические.
 */

const FIXTURE_TENANT = '10000000-0000-4000-8000-000000000195';
const ACCOUNT = '20000000-0000-4000-8000-000000000195';
const db = await createIsolatedDatabase('audit_immutable_step195');
after(() => db.drop());

const superuser = (() => {
  const u = new URL(requireEnv('REPRACER_PG_ADMIN_URL'));
  u.pathname = `/${db.name}`;
  return createPool(u.toString(), { max: 1, applicationName: 'repracer-step195-superuser' });
})();
after(() => superuser.end());

const scope: MemorySeedScope = {
  writeScopeId: 'ws-195', productId: 'prod-195', channelAccountId: ACCOUNT, marketplace: 'de', externalUnitId: '19501', channelProductRef: '3619501',
  condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', cost: engineCost(), strategy: { strategyId: 'st-195', version: 1, params: { type: 'FIXED', priceMinor: 2000 }, deadbandMinor: 0 },
  currentPriceMinor: 1850, minPrice: { amountMinor: 1500, id: 'min-195' }, maxPrice: { amountMinor: 2500, id: 'max-195' },
};

let tenant = '';
let logins: string[] = [];

before(async () => {
  const stamp = new Date().toISOString();
  const w = await seedPricingWorld(db.pool('svc_app'), {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: db.pool('svc_admin', 2),
    fixtureTenantId: FIXTURE_TENANT, fixtureChannelAccountId: ACCOUNT, marketplaces: ['de'], clock: stamp,
    // Действующие остановки: человеком (витрина) и системная (выборка конкурентов)
    seed: { scopes: [scope], stops: [{ scope: 'STOREFRONT', marketplace: 'de', stoppedAt: stamp, note: 'Synthetic active stop, step 195' }],
      halts: [{ marketplace: 'de', haltedAt: stamp }] },
  });
  tenant = w.tenantId;
  logins = (await superuser.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname LIKE 'svc\\_%' ORDER BY 1`)).rows.map((r) => r.rolname);
  assert.ok(logins.includes('svc_scheduler') && logins.length >= 15, `the login roles of the processes exist (${logins.join(', ')})`);
});

interface Attempt { login: string; as: string; table: string; op: 'UPDATE' | 'DELETE'; result: string }

async function attempt(pool: PgPool, as: string | null, table: string, op: 'UPDATE' | 'DELETE'): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
    if (as) await client.query(`SET LOCAL ROLE ${as}`);
    const sql = op === 'DELETE' ? `DELETE FROM ${table} WHERE tenant_id = $1` : `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1`;
    const r = await client.query(sql, [tenant]);
    return `rows ${r.rowCount}`;
  } catch (e) {
    return `refused: ${(e as Error).message}`;
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

const rowsOf = async (t: string) => Number((await superuser.query<{ n: string }>(`SELECT count(*) AS n FROM ${t} WHERE tenant_id = $1`, [tenant])).rows[0]!.n);

/** Каждая роль входа — сама и через каждую роль, в которую может переключиться, — пробует ops над строками тенанта в tables */
async function sweep(tables: readonly string[], ops: ReadonlyArray<'UPDATE' | 'DELETE'>): Promise<Attempt[]> {
  const attempts: Attempt[] = [];
  for (const login of logins) {
    const pool = db.pool(login as TestRole, 1);
    // Роли, в которые эта роль входа может переключиться (любой цепочкой членства с правом SET), — как их видит сам процесс
    const { rows } = await pool.query<{ rolname: string }>(
      `SELECT rolname FROM pg_roles WHERE pg_has_role(current_user, oid, 'SET') AND rolname <> current_user ORDER BY 1`);
    for (const as of [null, ...rows.map((r) => r.rolname)]) {
      for (const t of tables) for (const op of ops) attempts.push({ login, as: as ?? login, table: t, op, result: await attempt(pool, as, t, op) });
    }
  }
  return attempts;
}

function verdict(attempts: readonly Attempt[], what: string): void {
  const changed = attempts.filter((a) => !a.result.startsWith('refused') && a.result !== 'rows 0');
  assert.equal(changed.map((a) => `${a.login} as ${a.as}: ${a.op} ${a.table} → ${a.result}`).join('; '), '', `no login role changes or removes ${what}`);
  for (const a of attempts.filter((x) => x.result.startsWith('refused'))) {
    assert.match(a.result, /permission denied|append-only table .* is forbidden/, `${a.login} as ${a.as}: ${a.op} ${a.table} is refused for a named reason`);
  }
}

test('step 195 (P0): no login role — directly or through SET ROLE — updates or deletes a fresh audit row or any append-only journal row', async () => {
  // Неизменяемые таблицы тенанта со строками этого тенанта — попытки только там, где есть что удалить
  const registered = (await superuser.query<{ t: string }>(
    `SELECT r.table_name::text AS t FROM security.table_registry r
      WHERE r.mutation_mode = 'append_only'
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = r.table_name AND a.attname = 'tenant_id' AND NOT a.attisdropped)
        AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = r.table_name)
      ORDER BY 1`)).rows.map((r) => r.t);
  const tables: Array<{ t: string; n: number }> = [];
  for (const t of registered) {
    const n = await rowsOf(t);
    if (n > 0) tables.push({ t, n });
  }
  for (const must of ['audit.audit_event', 'tenant_data.min_price', 'tenant_data.max_price', 'tenant_data.cost_profile']) {
    assert.ok(tables.some((x) => x.t === must), `the seeded tenant has rows in ${must} (tables with rows: ${tables.map((x) => x.t).join(', ')})`);
  }

  const attempts = await sweep(tables.map((x) => x.t), ['UPDATE', 'DELETE']);
  verdict(attempts, 'a fresh append-only row');
  for (const { t, n } of tables) assert.equal(await rowsOf(t), n, `${t}: all ${n} rows still there`);
  assert.ok(attempts.length >= logins.length * tables.length * 2, `every login role tried every table (${attempts.length} attempts)`);
});

test('step 195 (P0): no login role deletes an active price stop or a system halt — a stop is released only by its guarded release', async () => {
  const stops = ['tenant_data.price_stop', 'channel_data.pricing_halt'];
  for (const t of stops) assert.ok((await rowsOf(t)) >= 1, `${t}: the seeded tenant has an active stop`);
  const attempts = await sweep(stops, ['DELETE']);
  verdict(attempts, 'an active stop');
  for (const t of stops) assert.ok((await rowsOf(t)) >= 1, `${t}: the active stop is still there`);
});
