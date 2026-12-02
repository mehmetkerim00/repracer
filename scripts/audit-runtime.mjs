#!/usr/bin/env node
// Блокирующая проверка уязвимостей РАБОЧИХ зависимостей (OWASP A06, шаги 52–53; шаг 190.3).
// Как прежний `npm audit --omit=dev --audit-level=high`: предупреждение уровня high или critical — красная сборка. Исключения —
// только из scripts/audit-exceptions.mjs: названные предупреждения названного пакета, названные пути в дереве, срок пересмотра.
//
//   node scripts/audit-runtime.mjs                       — спросить npm и проверить
//   node scripts/audit-runtime.mjs --audit <json> --tree tar=<json> --today 2026-12-02   — по сохранённым ответам npm
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { AUDIT_EXCEPTIONS } from './audit-exceptions.mjs';

const GATED = new Set(['high', 'critical']);
const advisoryId = (url) => String(url ?? '').split('/').pop();

/** Все цепочки имён от корня дерева `npm ls --json` до пакета `name` (повторы `deduped` — тоже цепочки). */
export function pathsTo(tree, name) {
  const out = [];
  const walk = (node, chain) => {
    for (const [dep, child] of Object.entries(node?.dependencies ?? {})) {
      const next = [...chain, dep];
      if (dep === name) out.push(next);
      walk(child, next);
    }
  };
  walk(tree, []);
  return out;
}

/**
 * @param {{ audit: any, trees: Record<string, any>, today: string, exceptions?: any[] }} input
 * @returns {{ findings: string[], notes: string[], excepted: string[] }}
 */
export function checkAudit({ audit, trees, today, exceptions = AUDIT_EXCEPTIONS }) {
  const findings = [];
  const notes = [];
  const byName = new Map(exceptions.map((e) => [e.package, e]));
  const gated = Object.values(audit?.vulnerabilities ?? {}).filter((v) => GATED.has(v?.severity));

  // Проход 1: собственные предупреждения пакета. Пакет без исключения — находка; с исключением — срок, список, пути.
  const ownOk = new Map();
  for (const v of gated) {
    const own = (v.via ?? []).filter((x) => x && typeof x === 'object' && GATED.has(x.severity));
    if (own.length === 0) continue;
    const ids = [...new Set(own.map((x) => advisoryId(x.url)))].sort();
    const ex = byName.get(v.name);
    if (!ex) {
      findings.push(`${v.name}: ${ids.join(', ')} — уровень ${v.severity}, исключения нет`);
      ownOk.set(v.name, false);
      continue;
    }
    const problems = [];
    if (today > ex.until) problems.push(`срок исключения истёк ${ex.until} — пересмотреть (docs/deferred.md, «${ex.deferred}»)`);
    const unknown = ids.filter((id) => !ex.advisories.includes(id));
    if (unknown.length > 0) problems.push(`новые предупреждения ${unknown.join(', ')} — в исключении их нет`);
    const paths = pathsTo(trees?.[v.name], v.name);
    if (paths.length === 0) {
      problems.push('пакета нет в дереве зависимостей (npm ls) — пути не проверить');
    } else {
      const bad = paths.filter((p) => !p.includes(ex.requiredAncestor) || !ex.allowedParents.includes(p[p.length - 2]));
      if (bad.length > 0) problems.push(`путь вне исключения: ${bad.map((p) => p.join(' → ')).join('; ')}`);
    }
    if (problems.length > 0) findings.push(`${v.name}: ${problems.join('; ')}`);
    ownOk.set(v.name, problems.length === 0);
  }

  // Проход 2: пакет уязвим через другой пакет — проходит, только если тот прошёл свою проверку исключением
  for (const v of gated) {
    const refs = (v.via ?? []).filter((x) => typeof x === 'string');
    const badRefs = refs.filter((r) => ownOk.get(r) !== true);
    if (badRefs.length > 0 && ownOk.get(v.name) !== false) findings.push(`${v.name}: уязвим через ${badRefs.join(', ')}`);
  }

  const excepted = [...ownOk].filter(([name, ok]) => ok && byName.has(name)).map(([name]) => name);
  for (const ex of exceptions) {
    if (!gated.some((v) => v.name === ex.package)) {
      notes.push(`исключение для ${ex.package} больше не нужно: удалить его из scripts/audit-exceptions.mjs и строку «${ex.deferred}»`);
    }
  }
  return { findings, notes, excepted };
}

function npmJson(args) {
  try {
    return JSON.parse(execFileSync('npm', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  } catch (e) {
    // npm audit и npm ls выходят ненулевым кодом, когда есть что сказать; ответ — в stdout
    if (e && typeof e.stdout === 'string' && e.stdout.trim().startsWith('{')) return JSON.parse(e.stdout);
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const auditFile = opt('--audit');
  const audit = auditFile ? JSON.parse(readFileSync(auditFile, 'utf8')) : npmJson(['audit', '--omit=dev', '--json']);
  const trees = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tree') { const [pkg, file] = args[i + 1].split('='); trees[pkg] = JSON.parse(readFileSync(file, 'utf8')); }
  }
  for (const ex of AUDIT_EXCEPTIONS) {
    if (!(ex.package in trees) && !auditFile) trees[ex.package] = npmJson(['ls', ex.package, '--omit=dev', '--all', '--json']);
  }
  const today = opt('--today') ?? new Date().toISOString().slice(0, 10);
  const { findings, notes, excepted } = checkAudit({ audit, trees, today });
  const meta = audit?.metadata?.vulnerabilities ?? {};
  console.log(`npm audit, рабочие зависимости: high ${meta.high ?? 0}, critical ${meta.critical ?? 0}; по исключению: ${excepted.join(', ') || 'нет'}`);
  for (const ex of AUDIT_EXCEPTIONS.filter((e) => excepted.includes(e.package))) {
    console.log(`  исключение ${ex.package}: ${ex.advisories.length} предупреждений, пути через ${ex.requiredAncestor}, до ${ex.until} включительно`);
  }
  for (const n of notes) console.log(`ЗАМЕТКА: ${n}`);
  for (const f of findings) console.log(`КРАСНОЕ: ${f}`);
  process.exit(findings.length > 0 ? 1 : 0);
}
