import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

/**
 * Шаг 195.3 (решение владельца 2026-12-12): сброс QA-B чистит аналитическую базу ClickHouse сам — на настоящем ClickHouse полного прогона. База — своя
 * (`repracer_analytics_qab_<pid>`, DDL с подстановкой имени): общую аналитическую базу соседних тестов сброс не трогает. Свойство: строка, оставленная
 * репетицией, видна проверке «следов»; после сброса — те же таблицы DDL, проверка 099 пуста, ни строки ни в одной таблице, чужой таблицы нет
 */
const CH_URL = process.env.REPRACER_CH_URL;
const USER = process.env.REPRACER_CH_USER;
const PASSWORD = process.env.REPRACER_CH_PASSWORD;
if (!CH_URL || !USER || !PASSWORD) throw new Error('REPRACER_CH_URL, REPRACER_CH_USER and REPRACER_CH_PASSWORD are required: the test does not skip (Р-84)');
const DB = `repracer_analytics_qab_${process.pid}`;

const run = async (sql: string): Promise<string> => {
  const response = await fetch(`${CH_URL}/`, { method: 'POST', headers: { 'X-ClickHouse-User': USER, 'X-ClickHouse-Key': PASSWORD }, body: sql });
  const body = await response.text();
  if (!response.ok) throw new Error(`${response.status}: ${body.trim().slice(0, 300)}`);
  return body;
};

test('step 195.3: the QA-B reset wipes the analytics database on a real ClickHouse — a row left by the rehearsal is seen, then nothing is left', { timeout: 300_000 }, async () => {
  const mod = await import(pathToFileURL(new URL('../../../deploy/pilot/clickhouse-reset.mjs', import.meta.url).pathname).href) as {
    resetAnalytics(r: typeof run, o: { stand: string; database: string }): Promise<number>;
    analyticsTraces(r: typeof run, database: string): Promise<{ tables: number; traces: Array<{ table: string; rows: number }> }>;
  };
  try {
    // Первая сборка базы — тем же сбросом; затем «репетиция» оставляет строку
    const tables = await mod.resetAnalytics(run, { stand: 'qa-b', database: DB });
    assert.ok(tables > 5, `the DDL made the tables: ${tables}`);
    await run(`CREATE TABLE ${DB}.qa_b_rehearsal (seller String) ENGINE = MergeTree ORDER BY seller`);
    await run(`INSERT INTO ${DB}.qa_b_rehearsal VALUES ('synthetic seller of the rehearsal')`);
    assert.deepEqual((await mod.analyticsTraces(run, DB)).traces, [{ table: 'qa_b_rehearsal', rows: 1 }], 'a row left by the rehearsal is a trace');
    // Сброс: ни строки, ни чужой таблицы; таблиц DDL — столько же
    assert.equal(await mod.resetAnalytics(run, { stand: 'qa-b', database: DB }), tables, 'the same DDL tables again');
    assert.deepEqual(await mod.analyticsTraces(run, DB), { tables, traces: [] }, 'step 195.3: no traces in the analytics database after the reset');
    assert.equal((await run(`SELECT count() FROM system.tables WHERE database = '${DB}' AND name = 'qa_b_rehearsal' FORMAT TSV`)).trim(), '0');
  } finally {
    await run(`DROP DATABASE IF EXISTS ${DB} SYNC`);
  }
});
