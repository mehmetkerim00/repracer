// Применяет DDL аналитического слоя к ClickHouse по HTTP и проверяет 099_verify.sql (каждый запрос — 0 строк).
// HTTP-интерфейс принимает один оператор на запрос: файл делится по «;» в конце строки, комментарии-строки отбрасываются.
//   REPRACER_CH_PASSWORD=... node infra/local/apply-clickhouse.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../../schemas/clickhouse/', import.meta.url));

/**
 * Шаг 124 (находка при сборке deploy/pilot): файлы DDL — из каталога, по порядку номера, проверка 099 — последней и отдельно. Список руками с шагов 97 и 109
 * пропускал 097 и 098: выгрузка писала столбцы, которых ClickHouse, поднятый этим скриптом, не знал
 */
export function ddlFiles() {
  return readdirSync(dir).filter((f) => /^\d{3}_.*\.sql$/.test(f) && f !== '099_verify.sql').sort();
}

/**
 * Шаг 195.3: `database` — имя аналитической базы, если не `repracer_analytics` (проверка сброса QA-B на настоящем ClickHouse CI идёт в своей базе,
 * чтобы не тронуть общую соседних тестов). Роли и их имена — общие, подставляется только имя базы
 */
export function statements(file, database = 'repracer_analytics') {
  const text = readFileSync(dir + file, 'utf8').split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
  const list = text.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
  return database === 'repracer_analytics' ? list : list.map((s) => s.replaceAll('repracer_analytics', database));
}

/** DDL по порядку и проверка 099 (каждый запрос — 0 строк); `run(sql)` — один оператор по HTTP. Возвращает строки проверки, которые не пусты */
export async function applyDdl(run, database = 'repracer_analytics', log = () => {}) {
  for (const file of ddlFiles()) {
    const list = statements(file, database);
    log(`== ${file} (${list.length} statements)`);
    for (const sql of list) await run(sql);
  }
  log('== 099_verify.sql');
  const failed = [];
  for (const sql of statements('099_verify.sql', database)) {
    const out = (await run(`${sql} FORMAT TSV`)).trim();
    if (out) failed.push(`${sql}\n${out}`);
  }
  return failed;
}

const url = process.env.REPRACER_CH_URL ?? 'http://127.0.0.1:18123';
let auth = {};

async function run(sql) {
  const response = await fetch(`${url}/`, { method: 'POST', headers: auth, body: sql });
  const body = await response.text();
  if (!response.ok) throw new Error(`${response.status}: ${body.trim()}\n--- statement ---\n${sql}`);
  return body;
}

async function main() {
  const password = process.env.REPRACER_CH_PASSWORD;
  if (!password) {
    console.error('REPRACER_CH_PASSWORD is required');
    process.exit(2);
  }
  auth = { 'X-ClickHouse-User': process.env.REPRACER_CH_USER ?? 'repracer_local_admin', 'X-ClickHouse-Key': password };
  const failed = await applyDdl(run, 'repracer_analytics', (line) => console.log(line));
  for (const f of failed) console.log(`VERIFY FAILED:\n${f}`);
  if (failed.length > 0) process.exit(1);
  console.log('OK');
}

// Запуск скриптом; импорт (тест списка файлов) ничего не применяет
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
