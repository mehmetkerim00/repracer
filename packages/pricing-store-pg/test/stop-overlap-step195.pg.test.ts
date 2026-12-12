import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { FieldWrite } from '@repracer/channel-port';
import { standUserOf, type MemorySeedScope, type StopRecord } from '@repracer/pricing-pipeline';
import { DEFAULT_RETRY_POLICY } from '@repracer/write-dispatcher';
import { inTenant, PgPricingStore, PgWriteQueueStore, seedPricingWorld, type PgPool, type SeededPricingWorld } from '../src/index.ts';
import { approved, commit, contextOf, engineCost, explained } from './drafts.ts';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.ts';

/**
 * Шаг 195.2 (передача QA Мердана 12 декабря, раздел 5; матрица P0 трекера): остановки РАЗНЫХ видов держат цену каждая сама по себе.
 * Шаг 191 проверил перекрытие остановок одного вида (тенант, аккаунт, витрина), шаг 192 — каждый вид по отдельности. Здесь:
 *  P0-02b: остановка человеком и недоверие каналу, остановка человеком и системная остановка — снятие одной оставляет другую в силе,
 *          в обе стороны; ждавшая запись не уходит, новое решение не фиксируется;
 *  P0-05b: запись, завершённая ДЕЙСТВУЮЩИМ недоверием, ставит запрос на переоценку (после снятия цена решается заново); действующая
 *          системная остановка запроса не ставит — цены из данных конкурентов решает следующий снимок (0241, п. 3);
 *  P0-04b: запись, созданная транзакцией решения, начавшейся ДО снятия остановки, и отправленная этой же транзакцией, уходит — её решение
 *          страж уже пропустил (0241: «запись этой же транзакции»). Порог цены канала после снятой остановки — смоук `smoke_app.sql`.
 * Данные синтетические.
 */

const ACCOUNT = '20000000-0000-4000-8000-000000001952';
const CASES = ['distrust', 'reverse', 'halt', 'sametx'] as const;
type Case = (typeof CASES)[number];
const now = () => new Date().toISOString();
const FIXED = { strategyId: 'st-fixed', version: 1, params: { type: 'FIXED', priceMinor: 2000 }, deadbandMinor: 0 } as const;
const MATCH = { strategyId: 'st-match', version: 1, params: { type: 'MATCH_BUYBOX', undercutMinor: 1, holdWhenWinning: true, atBound: 'CAP' }, deadbandMinor: 0 } as const;

function scope(c: Case): MemorySeedScope {
  const n = CASES.indexOf(c) + 1;
  return {
    writeScopeId: `ws-${c}`, productId: `prod-${c}`, channelAccountId: ACCOUNT, marketplace: 'de', externalUnitId: String(19520 + n), channelProductRef: `39529${n}`,
    condition: 'new', currency: 'EUR', basis: 'GROSS', pricingMode: 'ENGINE', cost: engineCost(), strategy: c === 'halt' ? MATCH : FIXED,
    currentPriceMinor: 1850, minPrice: { amountMinor: 1500, id: `min-${c}` }, maxPrice: { amountMinor: 2500, id: `max-${c}` },
  };
}

let db: IsolatedDatabase;
let pool: PgPool;
let admin: PgPool;
let world: SeededPricingWorld;
let store: PgPricingStore;
let queue: PgWriteQueueStore;
let owner: { membershipId: string; userId: string };

before(async () => {
  db = await createIsolatedDatabase('step1952');
  pool = db.pool('svc_app');
  admin = db.pool('svc_admin', 2);
  world = await seedPricingWorld(pool, {
    provisioningPool: db.pool('svc_provisioning', 1), adminPool: admin,
    fixtureTenantId: '10000000-0000-4000-8000-000000001952', fixtureChannelAccountId: ACCOUNT, marketplaces: ['de'], clock: now(),
    seed: { scopes: CASES.map(scope) },
  });
  store = new PgPricingStore(pool, { adminPool: admin });
  queue = new PgWriteQueueStore(pool, { scanPool: db.pool('svc_dispatcher', 1) });
  owner = { membershipId: world.ids.dbId('membership-owner'), userId: world.ids.dbId(standUserOf('membership-owner')) };
  // У каждой единицы — решение, применённое каналом: слот единицы свободен
  for (const c of CASES) {
    const r = await decide(c, 1860);
    assert.ok(r.status === 'COMMITTED' && r.decisions[0]!.write, JSON.stringify(r));
    await applied(r.decisions[0]!.write!);
  }
});

after(async () => {
  await db?.drop();
});

const ws = (c: Case) => world.ids.dbId(`ws-${c}`);

/** Цена из данных конкурентов (единица «halt») несёт ссылку на снимок — без неё база слепок решения из данных конкурентов не примет */
async function decide(c: Case, price: number, on: PgPricingStore = store) {
  const draft = approved(await contextOf(store, world.tenantId, ws(c)), price);
  if (c !== 'halt') return commit(on, world.tenantId, draft);
  const s = draft.context.scope;
  return on.commitEvaluation(world.tenantId, {
    key: { channelAccountId: s.channelAccountId, marketplace: s.marketplace, channelProductRef: s.channelProductRef, condition: s.condition }, now: now(),
    decisions: [explained(draft, { competitorSnapshotId: randomUUID(), source: 'KAUFLAND_BUYBOX', observedAt: now() })],
  });
}

/** Первая версия уходит сразу и остаётся в полёте; вторая ждёт за ней в очереди */
async function queuedBehindInFlight(c: Case): Promise<{ first: FieldWrite; queuedId: string }> {
  const first = await decide(c, 1900);
  assert.ok(first.status === 'COMMITTED' && first.decisions[0]!.write, JSON.stringify(first));
  const second = await decide(c, 1950);
  const queuedId = second.status === 'COMMITTED' ? (second.decisions[0] as { pendingWriteId?: string }).pendingWriteId : undefined;
  assert.ok(queuedId, `the second version waits in the queue — ${JSON.stringify(second)}`);
  return { first: first.decisions[0]!.write!, queuedId };
}

const applied = (write: FieldWrite) =>
  queue.recordOutcome(world.tenantId, write, { channelWriteId: write.channelWriteId, status: 'ACCEPTED', appliedImmediately: true } as never, now() as never, DEFAULT_RETRY_POLICY);

async function stopPricing(scopeType: StopRecord['scope']): Promise<string> {
  const r = await store.stopPricing(world.tenantId, {
    scope: scopeType, channelAccountId: scopeType === 'TENANT' ? null : world.channelAccountId, marketplace: scopeType === 'STOREFRONT' ? 'de' : null,
    stoppedAt: now(), stoppedByMembershipId: owner.membershipId, stoppedByUserId: owner.userId, note: `Synthetic ${scopeType} stop, step 195.2`,
  });
  assert.ok(r.status === 'STOPPED', JSON.stringify(r));
  return r.stop.stopId;
}
const resume = async (stopId: string) =>
  assert.equal((await store.releaseStop(world.tenantId, stopId, { ...owner, mfa: true, note: 'Synthetic resume, step 195.2', at: now() })).status, 'RELEASED');

/** Недоверие каналу ставит система (путь решения) — витрине аккаунта */
const distrust = () => inTenant(pool, world.tenantId, async (tx) => String((await tx.query(
  `INSERT INTO channel_data.channel_distrust (tenant_id, channel_account_id, channel, marketplace, reason_code, details, detected_at)
   VALUES ($1, $2, 'KAUFLAND', 'de', 'PRICE_BASIS_MISMATCH', '{}', now()) RETURNING channel_distrust_id`, [world.tenantId, world.channelAccountId])).rows[0].channel_distrust_id));
/**
 * Снятие не раньше обнаружения (ограничение базы): время снятия — часы процесса с точностью до миллисекунды, время обнаружения — часы
 * базы с микросекундами; снятие в ту же миллисекунду, что обнаружение, было бы «раньше» на доли миллисекунды
 */
const releaseDistrust = async (id: string) => {
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await store.releaseDistrust(world.tenantId, id, { ...owner, mfa: true, note: 'Synthetic distrust release, step 195.2', at: now() }), 'RELEASED');
};

/** Системная остановка витрины (Р-51) — её ставит путь решения при массовом сдвиге */
const halt = () => inTenant(pool, world.tenantId, async (tx) => String((await tx.query(
  `INSERT INTO channel_data.pricing_halt (tenant_id, channel_account_id, channel, marketplace, reason_code, halted_at, review_window)
   VALUES ($1, $2, 'KAUFLAND', 'de', 'CHANNEL_MASS_SHIFT', now(), interval '30 minutes') RETURNING pricing_halt_id`, [world.tenantId, world.channelAccountId])).rows[0].pricing_halt_id));
const releaseHalt = (id: string) => store.releaseHalt(world.tenantId, id, {
  kind: 'MANUAL_RELEASE', outcome: 'RELEASED', sampleSize: 0, failedCount: 0, details: {}, ...owner, mfa: true, note: 'Synthetic halt release, step 195.2', at: now(),
});

/** Захват диспетчера — строкой: «отправлено» или «завершено <причина>» (проверка мутаций читает фактическое значение) */
const claim = async (c: Case): Promise<string> => {
  const r = await queue.claimNext(world.tenantId, ws(c), now() as never, DEFAULT_RETRY_POLICY);
  return r.kind === 'DISPATCH' ? 'DISPATCH' : r.kind === 'ENDED' ? `ENDED ${r.reason.code}` : r.kind;
};
/** Решение — строкой: «COMMITTED» или «CONTEXT_CHANGED <причина>» */
const decided = async (c: Case, price: number): Promise<string> => {
  const r = await decide(c, price);
  return r.status === 'CONTEXT_CHANGED' ? `CONTEXT_CHANGED ${r.reason.code}` : r.status;
};

/** Запросы на переоценку единицы — строкой (`none` — нет ни одного) */
const requests = (c: Case) => inTenant(pool, world.tenantId, async (tx) => (await tx.query(
  `SELECT reason FROM tenant_data.floor_raise_request WHERE tenant_id = $1 AND write_scope_id = $2 ORDER BY reason`, [world.tenantId, ws(c)])).rows.map((r) => String(r.reason)).join(',') || 'none');

test('step 195 (P0-02b, P0-05b): a person stop and a channel distrust hold on their own — resuming the stop leaves the distrust in force; the write it ends asks to decide the price again', async () => {
  const { first } = await queuedBehindInFlight('distrust');
  const stopId = await stopPricing('STOREFRONT');
  const distrustId = await distrust();
  assert.equal(await decided('distrust', 1960), 'CONTEXT_CHANGED PRICING_STOPPED', 'while both hold the person stop is named first');
  await resume(stopId);
  await applied(first);
  assert.equal(await claim('distrust'), 'ENDED CHANNEL_DISTRUSTED', 'step 195 (P0-02b): after the person stop is resumed the distrust still holds the queued write');
  assert.equal(await decided('distrust', 1970), 'CONTEXT_CHANGED CHANNEL_DISTRUSTED', 'step 195 (P0-02b): no decision is committed while the distrust holds');
  assert.equal(await requests('distrust'), 'STOP_HELD', 'step 195 (P0-05b): a write ended by an active distrust asks to decide the price again');
  const whileHeld = await store.listFloorRaiseScopes(world.tenantId, world.channelAccountId, now() as never, 10);
  assert.ok(!whileHeld.some((x) => x.writeScopeId === ws('distrust')), 'while the distrust holds the scheduled recompute leaves the unit alone');
  await releaseDistrust(distrustId);
  const afterRelease = await store.listFloorRaiseScopes(world.tenantId, world.channelAccountId, now() as never, 10);
  assert.ok(afterRelease.some((x) => x.writeScopeId === ws('distrust') && x.after === 'STOP_HELD'), `after the release the scheduled recompute takes the unit — ${JSON.stringify(afterRelease)}`);
  assert.equal(await decided('distrust', 2000), 'COMMITTED', 'the last stop released — prices move');
});

test('step 195 (P0-02b): releasing the channel distrust first leaves the person stop in force', async () => {
  const { first } = await queuedBehindInFlight('reverse');
  const stopId = await stopPricing('CHANNEL_ACCOUNT');
  const distrustId = await distrust();
  await releaseDistrust(distrustId);
  await applied(first);
  assert.equal(await claim('reverse'), 'ENDED PRICING_STOPPED', 'step 195 (P0-02b): after the distrust is released the person stop still holds the queued write');
  assert.equal(await decided('reverse', 1970), 'CONTEXT_CHANGED PRICING_STOPPED', 'step 195 (P0-02b): no decision is committed while the person stop holds');
  await resume(stopId);
  assert.equal(await decided('reverse', 2000), 'COMMITTED', 'the last stop released — prices move');
});

test('step 195 (P0-02b, P0-05b): a person stop and a system halt hold on their own — resuming the stop leaves the halt holding competitor-derived prices; the halt asks for nothing', async () => {
  const { first } = await queuedBehindInFlight('halt');
  const stopId = await stopPricing('TENANT');
  const haltId = await halt();
  await resume(stopId);
  await applied(first);
  assert.equal(await claim('halt'), 'ENDED CHANNEL_HALTED', 'step 195 (P0-02b): after the person stop is resumed the system halt still holds the competitor-derived write');
  assert.equal(await decided('halt', 1970), 'CONTEXT_CHANGED CHANNEL_HALTED', 'step 195 (P0-02b): no competitor-derived decision is committed while the halt holds');
  assert.equal(await requests('halt'), 'none', 'step 195 (P0-05b): a write ended by an active system halt asks for nothing — the next snapshot decides the price');
  await releaseHalt(haltId);
  assert.equal(await decided('halt', 2000), 'COMMITTED', 'the halt released — prices move');
});

/**
 * Пул, который останавливает ПЕРВУЮ транзакцию после взвода сразу после её начала: время транзакции (`now()`) уже зафиксировано, а
 * остальная её работа ждёт, пока тест не сделает своё другой сессией
 */
function pausingPool(base: PgPool, begun: () => void, proceed: Promise<void>): PgPool {
  let armed = true;
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop !== 'connect') return Reflect.get(target, prop, receiver);
      return async () => {
        const client = await target.connect();
        return new Proxy(client, {
          get(c, p, r) {
            if (p !== 'query') return Reflect.get(c, p, r);
            return async (...args: unknown[]) => {
              const result = await (c.query as (...a: unknown[]) => Promise<unknown>)(...args);
              if (armed && typeof args[0] === 'string' && args[0].startsWith('BEGIN')) {
                armed = false;
                begun();
                await proceed;
              }
              return result;
            };
          },
        });
      };
    },
  }) as PgPool;
}

test('step 195 (P0-04b): a decision whose transaction began before the resume and sends its own write in that transaction goes out — the guard does not supersede it', async () => {
  const draftContext = await contextOf(store, world.tenantId, ws('sametx'));
  const stopId = await stopPricing('STOREFRONT');
  let begun!: () => void;
  const started = new Promise<void>((r) => { begun = r; });
  let proceed!: () => void;
  const go = new Promise<void>((r) => { proceed = r; });
  const paused = new PgPricingStore(pausingPool(pool, begun, go), { adminPool: admin });
  // Решение по контексту без остановки: к моменту его фиксации остановка снята, и версия контекста совпадает
  const pending = commit(paused, world.tenantId, approved(draftContext, 1950));
  await started;
  await resume(stopId);
  proceed();
  const r = await pending;
  const write = r.status === 'COMMITTED' ? r.decisions[0]!.write : null;
  assert.equal(r.status === 'COMMITTED' ? (write ? 'SENT IN ITS TRANSACTION' : 'QUEUED') : `${r.status} ${(r as { reason?: { code: string } }).reason?.code}`,
    'SENT IN ITS TRANSACTION', 'step 195 (P0-04b): the write of a transaction that began before the resume is sent by that transaction');
  // Сценарий настоящий: запись старше снятия по часам базы — без исключения «своя транзакция» страж её вытеснил бы
  const order = await inTenant(pool, world.tenantId, async (tx) => (await tx.query(
    `SELECT w.created_at < st.release_recorded_at AS older
       FROM tenant_data.channel_write w, tenant_data.price_stop st
      WHERE w.tenant_id = $1 AND w.channel_write_id = $2 AND st.tenant_id = $1 AND st.price_stop_id = $3`, [world.tenantId, write!.channelWriteId, stopId])).rows[0]);
  assert.equal(order?.older, true, 'the write was created before the stop was released (database clock)');
  await applied(write!);
});
