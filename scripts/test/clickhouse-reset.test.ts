import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

/**
 * Шаг 195.3 (решение владельца 2026-12-12): сброс QA-B чистит и аналитическую базу ClickHouse — не руками. Здесь — без ClickHouse: отказ вне qa-b
 * до первого запроса (история снимков пилота не стирается ничем) и разбор «следов»: строки считаются у каждой таблицы, у представлений строк нет.
 * На настоящем ClickHouse — packages/pricing-store-pg/test/clickhouse-reset-qa-b.pg.test.ts (полный прогон)
 */
const mod = await import(pathToFileURL(new URL('../../deploy/pilot/clickhouse-reset.mjs', import.meta.url).pathname).href) as {
  resetAnalytics(run: (sql: string) => Promise<string>, o: { stand?: string; database?: string }): Promise<number>;
  analyticsTraces(run: (sql: string) => Promise<string>, database?: string): Promise<{ tables: number; traces: Array<{ table: string; rows: number }> }>;
};

test('step 195.3: the analytics reset refuses outside QA-B before a single request — the pilot history is never wiped', async () => {
  for (const stand of ['pilot', undefined, 'QA-B', 'qa-a']) {
    const calls: string[] = [];
    await assert.rejects(mod.resetAnalytics(async (sql) => { calls.push(sql); return ''; }, stand === undefined ? {} : { stand }), /only QA-B/);
    assert.deepEqual(calls, [], `stand ${String(stand)}: no request reached ClickHouse`);
  }
});

test('step 195.3: «no traces» counts the rows of every table of the analytics database; views have no rows of their own and are not counted', async () => {
  const rows: Record<string, number> = { competitor_snapshot: 0, price_decision: 3, '.inner_id.abc': 2 };
  const run = async (sql: string) => {
    if (sql.startsWith('SELECT name, engine FROM system.tables')) return 'competitor_snapshot\tReplacingMergeTree\nprice_decision\tMergeTree\n.inner_id.abc\tAggregatingMergeTree\nno_op_hourly\tMaterializedView\n';
    const table = /`([^`]+)`\.`([^`]+)`/.exec(sql)?.[2] ?? '';
    if (!(table in rows)) throw new Error(`a view was counted: ${sql}`);
    return `${rows[table]}\n`;
  };
  assert.deepEqual(await mod.analyticsTraces(run), { tables: 3, traces: [{ table: 'price_decision', rows: 3 }, { table: '.inner_id.abc', rows: 2 }] });
});
