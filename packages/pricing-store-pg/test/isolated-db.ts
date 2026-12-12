import { randomBytes } from 'node:crypto';
import { createPool, type PgPool, type Tx } from '../src/index.ts';

/**
 * Отдельная база для теста, которому нужны глобальные данные платформы (курсы ЕЦБ, справочник витрин): в общей базе
 * они влияли бы на другие тесты. Копия шаблона с применёнными миграциями (REPRACER_PG_TEMPLATE, по умолчанию
 * repracer_template) — CREATE DATABASE … TEMPLATE, без повторного применения миграций: роли кластера уже созданы.
 * Нужны REPRACER_PG_URL (роль приложения) и REPRACER_PG_ADMIN_URL (суперпользователь стенда). Без них тест падает [Р-84].
 */
export type TestRole = 'svc_app' | 'svc_fx_loader' | 'svc_dispatcher' | 'svc_exporter' | 'svc_admin' | 'svc_provisioning' | 'svc_authenticator' | 'svc_scheduler' | 'svc_relay' | 'svc_bulk_worker' | 'svc_stock' | 'svc_alert_delivery' | 'svc_onboarding' | 'svc_operator' | 'svc_credentials' | 'svc_ebay_deletion' | 'svc_inbound';

export interface IsolatedDatabase {
  name: string;
  url(role: TestRole): string;
  pool(role: TestRole, max?: number): PgPool;
  /** Суперпользователь стенда в этой базе — только для данных платформы теста (строки возможностей, статус витрины) */
  superuser(sql: string, params?: unknown[]): Promise<void>;
  /**
   * То же соединение, но с результатом: прогон смотрит на таблицу ИЗВНЕ — так, как смотрел бы человек с доступом к
   * базе. Нужно там, где проверяемая таблица не видна НИ ОДНОЙ роли процесса (приглашения входа, шаг 40).
   */
  rows<T>(sql: string, params?: unknown[]): Promise<T[]>;
  /**
   * Шаг 195: записи, которые в работе делает только код удаления по сроку и закрытия суток (свёртка цен, состояние
   * закрытия). Право на них — у роли repracer_purger, которую не наследует ни одна роль входа: посев теста идёт от неё
   * (суперпользователь стенда, SET LOCAL ROLE), а не от роли процесса.
   */
  asPurger<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T>;
  /** Шаг 65: закрыть пулы теста, не удаляя базу — учение восстановления губит базу само и не должно оставлять ей соединений */
  endPools(): Promise<void>;
  drop(): Promise<void>;
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required: database tests do not skip (Р-84)`);
  return value;
}

/** Шаг 64 [Р-60]: регион базы — место клиента; клиент из США живёт в базе региона US */
export async function createIsolatedDatabase(prefix: string, options: { region?: 'EU' | 'US' } = {}): Promise<IsolatedDatabase> {
  const appUrl = new URL(requireEnv('REPRACER_PG_URL'));
  const adminUrl = requireEnv('REPRACER_PG_ADMIN_URL');
  const template = process.env.REPRACER_PG_TEMPLATE ?? 'repracer_template';
  if (!/^[a-z_][a-z0-9_]*$/.test(template) || !/^[a-z_][a-z0-9_]*$/.test(prefix)) throw new Error('database names must be plain identifiers');
  const name = `${prefix}_${randomBytes(4).toString('hex')}`;
  const admin = createPool(adminUrl, { max: 1, applicationName: 'repracer-isolated-db' });
  try {
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${template}`);
    // Настройки базы шаблон не переносит
    await admin.query(`ALTER DATABASE ${name} SET repracer.region = '${options.region === 'US' ? 'US' : 'EU'}'`);
  } finally {
    await admin.end();
  }
  const pools: PgPool[] = [];
  const url = (role: string) => {
    const u = new URL(appUrl);
    u.username = role;
    u.pathname = `/${name}`;
    return u.toString();
  };
  return {
    name,
    url,
    pool(role, max = 4) {
      const p = createPool(url(role), { max, applicationName: `repracer-${prefix}` });
      pools.push(p);
      return p;
    },
    async superuser(sql, params = []) {
      const u = new URL(adminUrl);
      u.pathname = `/${name}`;
      const a = createPool(u.toString(), { max: 1, applicationName: 'repracer-isolated-db' });
      try {
        await a.query(sql, params);
      } finally {
        await a.end();
      }
    },
    async rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      const u = new URL(adminUrl);
      u.pathname = `/${name}`;
      const a = createPool(u.toString(), { max: 1, applicationName: 'repracer-isolated-db' });
      try {
        const { rows } = await a.query(sql, params);
        return rows as T[];
      } finally {
        await a.end();
      }
    },
    async asPurger(tenantId, work) {
      const u = new URL(adminUrl);
      u.pathname = `/${name}`;
      const a = createPool(u.toString(), { max: 1, applicationName: 'repracer-isolated-db-purger' });
      const client = await a.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
        await client.query('SET LOCAL ROLE repracer_purger');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
        await a.end();
      }
    },
    async endPools() {
      for (const p of pools.splice(0)) await p.end();
    },
    async drop() {
      for (const p of pools.splice(0)) await p.end();
      const a = createPool(adminUrl, { max: 1, applicationName: 'repracer-isolated-db' });
      try {
        await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await a.end();
      }
    },
  };
}
