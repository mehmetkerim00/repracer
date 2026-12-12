import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { periodRange, type Period } from '@repracer/console-model';
import { PgPricingStore, seedPricingWorld } from '@repracer/pricing-store-pg';
import { createIsolatedDatabase, type IsolatedDatabase } from '../../../packages/pricing-store-pg/test/isolated-db.ts';

/**
 * Шаг 195 (P0 передачи QA): точные границы «Today» и «Last 24 hours» в поясе пространства — не в модели, а в ответе базы. Окно считает
 * сервер (`periodRange` по поясу пространства из базы, у пресета верх открыт — шаг 96), строки отбирает запрос хранилища полуоткрытым
 * окном [since, …). Строки журнала аудита ставятся ровно на границы: местная полночь и миллисекунда до неё, ровно 24 часа назад и
 * миллисекунда раньше, оба часа 01:30 в ночь перевода часов. Пространство — в поясе America/New_York (пояс США по умолчанию).
 *
 * Отдельно — правило: каждый пояс, который база разрешает пространству (`security.time_zone_known`), знает и часы консоли (Intl).
 * Иначе сервер молча посчитал бы сутки в UTC, а экран назвал бы пояс пространства. Данные синтетические.
 */

let db: IsolatedDatabase;
let store: PgPricingStore;
let tenantId = '';
const ZONE = 'America/New_York';

before(async () => {
  db = await createIsolatedDatabase('period195');
  const world = await seedPricingWorld(db.pool('svc_app'), {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: db.pool('svc_admin', 2),
    fixtureTenantId: '10000000-0000-4000-8000-000000019501', fixtureChannelAccountId: '20000000-0000-4000-8000-000000019501',
    marketplaces: ['de'], clock: new Date().toISOString(), seed: { scopes: [] },
  });
  tenantId = world.tenantId;
  await db.superuser(`UPDATE tenant_data.tenant SET time_zone = '${ZONE}' WHERE tenant_id = '${tenantId}'`);
  store = new PgPricingStore(db.pool('svc_app', 2), { adminPool: db.pool('svc_admin', 2) });
});

after(async () => {
  await db?.drop();
});

/** Строка журнала остановок со временем действия `at` — как её пишет остановка цен (время действия — `changes.at`) */
async function auditAt(label: string, at: string): Promise<void> {
  await db.superuser(
    `INSERT INTO audit.audit_event (tenant_id, occurred_at, actor_type, action, entity_type, entity_id, changes)
     VALUES ($1, now(), 'SYSTEM', 'pricing.stop_created', 'price_stop', $2, jsonb_build_object('at', $3::text, 'label', $4::text))`,
    [tenantId, randomUUID(), at, label]);
}

test('step 195 (P0): «Today» and «Last 24 hours» on an ordinary day — the local midnight and exactly 24 hours ago are in, a millisecond earlier is out', async () => {
  const now = '2026-12-04T17:00:00.000Z'; // 4 декабря, 12:00 по Нью-Йорку (EST, UTC−5)
  await auditAt('d1 local midnight', '2026-12-04T05:00:00.000Z');
  await auditAt('d1 a millisecond before midnight', '2026-12-04T04:59:59.999Z');
  await auditAt('d1 exactly 24 hours ago', '2026-12-03T17:00:00.000Z');
  await auditAt('d1 24 hours and a millisecond ago', '2026-12-03T16:59:59.999Z');
  await auditAt('d1 now', now);
  assert.deepEqual(await labelsShown({ preset: 'today' }, now, 'd1'), ['d1 local midnight', 'd1 now']);
  assert.deepEqual(await labelsShown({ preset: '24h' }, now, 'd1'),
    ['d1 a millisecond before midnight', 'd1 exactly 24 hours ago', 'd1 local midnight', 'd1 now']);
});

test('step 195 (P0): on the 25-hour day both 01:30 hours are «Today»; «Today» is longer than «Last 24 hours»', async () => {
  const now = '2026-11-02T04:59:59.999Z'; // 1 ноября, 23:59:59.999 по Нью-Йорку (EST); полночь была в EDT
  await auditAt('d2 local midnight (EDT)', '2026-11-01T04:00:00.000Z');
  await auditAt('d2 a millisecond before midnight', '2026-11-01T03:59:59.999Z');
  await auditAt('d2 01:30 EDT, the first one', '2026-11-01T05:30:00.000Z');
  await auditAt('d2 01:30 EST, the second one', '2026-11-01T06:30:00.000Z');
  assert.deepEqual(await labelsShown({ preset: 'today' }, now, 'd2'),
    ['d2 01:30 EDT, the first one', 'd2 01:30 EST, the second one', 'd2 local midnight (EDT)']);
  // Ровно 24 часа назад — 1 ноября 04:59:59.999 UTC: полночь (04:00 UTC) уже за окном
  assert.deepEqual(await labelsShown({ preset: '24h' }, now, 'd2'), ['d2 01:30 EDT, the first one', 'd2 01:30 EST, the second one']);
});

test('step 195 (P0): on the 23-hour day «Today» starts at the EST midnight; «Last 24 hours» reaches into the day before', async () => {
  const now = '2026-03-09T03:59:59.999Z'; // 8 марта, 23:59:59.999 по Нью-Йорку (EDT); полночь была в EST
  await auditAt('d3 local midnight (EST)', '2026-03-08T05:00:00.000Z');
  await auditAt('d3 the evening before, 23:30 EST', '2026-03-08T04:30:00.000Z');
  assert.deepEqual(await labelsShown({ preset: 'today' }, now, 'd3'), ['d3 local midnight (EST)']);
  assert.deepEqual(await labelsShown({ preset: '24h' }, now, 'd3'), ['d3 local midnight (EST)', 'd3 the evening before, 23:30 EST']);
});

test('step 195 (P0, rule): every time zone the database allows a workspace is known to the console clock — no silent fall back to UTC', async () => {
  const zones = (await db.rows<{ name: string }>(`SELECT name FROM pg_timezone_names WHERE security.time_zone_known(name) ORDER BY 1`)).map((r) => r.name);
  assert.ok(zones.length > 300 && zones.includes(ZONE) && zones.includes('Europe/Berlin'), `the database allows the usual zones (${zones.length})`);
  const unknown = zones.filter((z) => { try { new Intl.DateTimeFormat('en-US', { timeZone: z }).format(0); return false; } catch { return true; } });
  assert.deepEqual(unknown, [], 'zones the database accepts but the console clock does not know');
  // Положительный контроль правила: пояс, которого Intl не знает, база и не принимает
  const [bad] = await db.rows<{ known: boolean }>(`SELECT security.time_zone_known('Mars/Olympus_Mons') AS known`);
  assert.equal(bad!.known, false);
});

/**
 * Подписи строк, которые показал бы экран: страница журнала из хранилища тем окном, что считает сервер (пояс пространства — из базы,
 * у пресета верх открыт). Подпись синтетической строки — в `changes.label`, строка страницы находится по идентификатору события.
 */
async function labelsShown(period: Period, now: string, prefix: string): Promise<string[]> {
  const [zone] = await db.rows<{ tz: string }>(`SELECT tenant_data.display_time_zone($1) AS tz`, [tenantId]);
  assert.equal(zone!.tz, ZONE, 'the workspace zone comes from the database');
  const range = periodRange(period, now, zone!.tz, 30);
  const page = await store.auditPage(tenantId, { since: range.since as never, offset: 0, limit: 100 });
  const labels = new Map((await db.rows<{ id: string; label: string }>(
    `SELECT audit_event_id::text AS id, changes ->> 'label' AS label FROM audit.audit_event WHERE tenant_id = $1`, [tenantId])).map((r) => [r.id, r.label]));
  return page.items.map((i) => labels.get(i.eventId) ?? `unknown ${i.eventId}`).filter((l) => l.startsWith(prefix)).sort();
}
