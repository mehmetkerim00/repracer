// Шаг 193 (п. 7) [Р-146]: запрос на соединение pg, которое ещё выполняет другой запрос, — красная сборка.
//
// Предупреждение стенда QA-A «Calling client.query() when the client is already executing a query» печатал pg 8: экраны консоли пускали
// запросы одной транзакции через `Promise.all`, и библиотека ставила их в свою очередь. Гонки не было (соединение выполняет запросы по
// одному), но порядок держала библиотека, а в pg 9 этой очереди не будет; запросы транзакции идут через `inSequence`
// (packages/pricing-store-pg/src/db.ts). Предупреждение pg печатается один раз на процесс и без места вызова — поэтому правило своё.
//
// Подключается scripts/test-all.mjs через NODE_OPTIONS=--import в каждый процесс прогона, как журнал тестов (scripts/test-ledger.mjs).
// При заданном REPRACER_PG_CONCURRENT_LEDGER каждое место, где запрос уходит на занятое соединение, дописывается строкой JSON;
// test-all в конце называет места и краснеет. Без переменной модуль ничего не меняет.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);

/** Занято ли соединение — то же условие, при котором pg 8.23 печатает предупреждение (node_modules/pg/lib/client.js, `query`) */
export function busy(client) {
  return Boolean(client._getActiveQuery?.()) || (client._sentQueryQueue?.length ?? 0) > 0 || (client._queryQueue?.length ?? 0) > 0;
}

/** Кадры стека из файлов репозитория (без node_modules и без этого модуля), путями от корня репозитория: машина в журнал не попадает [Р-148] */
export function repoFrames(stack, limit = 6) {
  const frames = [];
  for (const line of String(stack ?? '').split('\n').slice(1)) {
    const m = /(?:file:\/\/)?(\/[^\s():]+):(\d+):\d+/.exec(line);
    if (!m) continue;
    const file = m[1];
    if (file === SELF || file.includes('/node_modules/') || !file.startsWith(`${ROOT}/`)) continue;
    frames.push(`${relative(ROOT, file)}:${m[2]}`);
    if (frames.length >= limit) break;
  }
  return frames;
}

/** Наблюдение на классе клиента: `onHit({ site, text })` — у каждого запроса на занятое соединение. Возвращает снятие наблюдения */
export function guardClientClass(ClientClass, onHit) {
  const original = ClientClass.prototype.query;
  ClientClass.prototype.query = function guardedQuery(...args) {
    if (busy(this)) {
      const q = args[0];
      onHit({ site: repoFrames(new Error().stack), text: String(typeof q === 'string' ? q : q?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) });
    }
    return original.apply(this, args);
  };
  return () => { ClientClass.prototype.query = original; };
}

/** Места из журнала прогона — по одному на место вызова (первые кадры стека), в порядке появления */
export function busyLedgerFindings(path) {
  if (!existsSync(path)) return [];
  const seen = new Map();
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const hit = JSON.parse(line);
    const key = hit.site.slice(0, 3).join(' < ');
    if (!seen.has(key)) seen.set(key, { site: hit.site, text: hit.text, file: hit.file, count: 0 });
    seen.get(key).count += 1;
  }
  return [...seen.values()];
}

const ledger = process.env.REPRACER_PG_CONCURRENT_LEDGER;
if (ledger) {
  // pg — тот, что у репозитория (корневой node_modules), а не из каталога, где запущен процесс
  const pg = createRequire(resolve(ROOT, 'package.json'))('pg');
  const file = process.argv[1] ? relative(ROOT, resolve(process.argv[1])) : null;
  guardClientClass(pg.Client, ({ site, text }) => { appendFileSync(ledger, `${JSON.stringify({ site, text, file })}\n`); });
}
