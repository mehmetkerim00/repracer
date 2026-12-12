// Шаг 195.3 (решение владельца 2026-12-12): сброс QA-B чистит и ClickHouse — не руками. Аналитическая база удаляется целиком (DROP DATABASE … SYNC: строки,
// части, внутренние таблицы представлений), DDL ставится заново тем же `infra/local/apply-clickhouse.mjs`, что у выкладки, и проверка «следов нет» считает
// строки КАЖДОЙ таблицы базы (у представлений строк нет — их пропускаем, их внутренние таблицы — нет). Отказ — до первого запроса, если стенд не qa-b:
// на пилоте история снимков конкурентов [Р-122] живёт 18 месяцев, и сброс её не трогает никогда. Вторая защита — порядок в reset.sh: этот шаг идёт
// только после того, как `db.sh --reset-qa-b` пересобрал базу, отмеченную стендом qa-b (на машине пилота отметка базы — pilot, и сброс стоит раньше).
//   deploy/pilot/compose.sh run --rm -T -e REPRACER_PILOT_STAND=qa-b tools node deploy/pilot/clickhouse-reset.mjs
// Логины выгрузки после сброса заводит снова deploy/pilot/clickhouse-users.mjs (у reset.sh — следующей командой).
import { fileURLToPath } from 'node:url';
import { applyDdl } from '../../infra/local/apply-clickhouse.mjs';

const ENGINE_WITHOUT_ROWS = new Set(['View', 'MaterializedView', 'LiveView', 'WindowView', 'Dictionary']);
const NAME = /^[a-z][a-z0-9_]{0,62}$/;

/** Таблицы базы со строками: [{ table, rows }]; пустой список — следов нет. `tables` — сколько таблиц проверено (ноль — DDL не стоит) */
export async function analyticsTraces(run, database = 'repracer_analytics') {
  if (!NAME.test(database)) throw new Error(`unexpected database name ${database}`);
  const listed = (await run(`SELECT name, engine FROM system.tables WHERE database = '${database}' FORMAT TSV`)).trim();
  const tables = listed ? listed.split('\n').map((l) => l.split('\t')).filter(([, engine]) => !ENGINE_WITHOUT_ROWS.has(engine)).map(([name]) => name) : [];
  const traces = [];
  for (const name of tables) {
    const rows = Number((await run(`SELECT count() FROM \`${database}\`.\`${name.replaceAll('`', '``')}\` FORMAT TSV`)).trim());
    if (rows !== 0) traces.push({ table: name, rows });
  }
  return { tables: tables.length, traces };
}

/**
 * Сброс аналитической базы QA-B: отказ вне qa-b (ни одного запроса), удаление, DDL заново и проверка 099, затем «следов нет». Бросает при любом отказе;
 * возвращает число проверенных таблиц
 */
export async function resetAnalytics(run, { stand, database = 'repracer_analytics', log = () => {} }) {
  if (stand !== 'qa-b') throw new Error(`QA-B ANALYTICS RESET RED: only QA-B — the stand is «${stand ?? 'pilot'}». The pilot's analytics history is never wiped (README, §12)`);
  if (!NAME.test(database)) throw new Error(`unexpected database name ${database}`);
  log(`== аналитическая база ${database}: удаление`);
  await run(`DROP DATABASE IF EXISTS \`${database}\` SYNC`);
  log('== аналитическая база: DDL заново');
  const failed = await applyDdl(run, database, log);
  if (failed.length > 0) throw new Error(`QA-B ANALYTICS RESET RED: 099_verify after the reset:\n${failed.join('\n')}`);
  const { tables, traces } = await analyticsTraces(run, database);
  if (tables === 0) throw new Error('QA-B ANALYTICS RESET RED: no tables after the DDL — nothing was checked');
  if (traces.length > 0) throw new Error(`QA-B ANALYTICS RESET RED: rows left after the reset: ${traces.map((t) => `${t.table} ${t.rows}`).join(', ')}`);
  log(`== следов нет: ${tables} таблиц, 0 строк`);
  return tables;
}

async function main() {
  const url = process.env.REPRACER_CH_URL ?? 'http://clickhouse:8123';
  const password = process.env.REPRACER_CH_PASSWORD;
  if (!password) {
    console.error('REPRACER_CH_PASSWORD is required');
    process.exit(2);
  }
  const auth = { 'X-ClickHouse-User': process.env.REPRACER_CH_USER ?? 'pilot_admin', 'X-ClickHouse-Key': password };
  const run = async (sql) => {
    const response = await fetch(`${url}/`, { method: 'POST', headers: auth, body: sql });
    const body = await response.text();
    if (!response.ok) throw new Error(`${response.status}: ${body.trim().slice(0, 500)}`);
    return body;
  };
  try {
    await resetAnalytics(run, { stand: process.env.REPRACER_PILOT_STAND, log: (line) => console.log(line) });
    console.log('QA-B ANALYTICS RESET GREEN');
  } catch (error) {
    console.error(String(error.message ?? error));
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
