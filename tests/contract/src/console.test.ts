import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import {
  boundsView, decisionItems, decisionTrace, LOCALES, messagesFor, planStop, productList, rejectedView,
  type HumanReason, type Messages, type StandWorld, type Viewer,
} from '@repracer/console-model';
import { decisionsOf, rejectedOf, stopOf, traceOf } from './console/streams.ts';
import { buildStandWorlds, STAND_USERS, type LiveWorld } from './console/stand.ts';
import { standUserOf } from '@repracer/pricing-pipeline';
import { AMAZON_DESCRIPTOR } from '@repracer/amazon-adapter';
import { CLICKHOUSE_SNAPSHOT_SOURCES } from '@repracer/analytics-export';
import { EBAY_DESCRIPTOR } from '@repracer/ebay-adapter';
import { KAUFLAND_DESCRIPTOR } from '@repracer/kaufland-adapter';
import { WALMART_DESCRIPTOR } from '@repracer/walmart-adapter';

/**
 * Р-67, шаг 12: экраны строятся из состояния хранилища (readConsoleState) и слепков объяснения [Р-68], тексты — из словаря
 * DE/EN [Р-72]. Этот тест — на хранилище в памяти; то же на PostgreSQL — console.pg.test.ts.
 */

let worlds: LiveWorld[] = [];
before(async () => {
  worlds = await buildStandWorlds();
});

const user = (role: Viewer['role']): Viewer => STAND_USERS.find((u) => u.role === role)!;
const en = messagesFor('en');
const de = messagesFor('de');

const live = (id: string): LiveWorld => {
  const w = worlds.find((x) => x.id === id);
  assert.ok(w, `world ${id}`);
  return w;
};

// Р-154: потоки экранов — от хранилища (страницей, окном, агрегатом), как у сервера стенда
async function allViews(w: LiveWorld, world: StandWorld, m: Messages) {
  const decisions = await decisionsOf(w.store, world, m);
  return {
    products: productList(world, m),
    decisions,
    traces: await Promise.all(decisions.map((d) => traceOf(w.store, world, d.decisionId, m))),
    rejected: await rejectedOf(w.store, world, m),
    bounds: world.state.scopes.map((s) => boundsView(world, s.writeScopeId, m)),
    stop: await stopOf(w.store, world, m),
  };
}

export function reasonsIn(value: unknown, out: HumanReason[] = []): HumanReason[] {
  if (Array.isArray(value)) value.forEach((v) => reasonsIn(v, out));
  else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (typeof o.code === 'string' && typeof o.text === 'string' && Array.isArray(o.problems)) out.push(o as unknown as HumanReason);
    else Object.values(o).forEach((v) => reasonsIn(v, out));
  }
  return out;
}

test('Р-67, Р-72: every pricing world renders all screens in German and English without invented or empty values', async () => {
  assert.ok(worlds.length >= 20, `stand worlds: ${worlds.length}`);
  for (const w of worlds) {
    assert.deepEqual(w.failures, [], `${w.id}: the scenario itself must pass`);
    const world = await w.view(user('OWNER'));
    for (const locale of LOCALES) {
      const m = messagesFor(locale);
      const views = await allViews(w, world, m);
      assert.equal(views.products.rows.length, world.state.scopes.length);
      assert.ok(views.traces.every((t) => t !== null), `${w.id}: every decision has a trace`);
      assert.ok(views.bounds.every((b) => b !== null));
      const json = JSON.stringify(views);
      for (const bad of ['undefined', 'NaN', '[object Object]', 'Infinity']) assert.ok(!json.includes(bad), `${w.id} ${locale}: "${bad}" on a screen`);
      for (const row of views.products.rows) assert.equal(row.nextCheck.label, m.ui.nextCheck.label, 'no schedule is stored — the cell says so');
    }
  }
});

test('Р-68, Р-74: decisions that change or reject a price carry an explanation; a NO_OP decision keeps only its reason code and says so', async () => {
  let noOps = 0;
  let explained = 0;
  for (const w of worlds) {
    const world = await w.view(user('OWNER'));
    for (const d of (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items) {
      const trace = (await traceOf(w.store, world, d.decisionId, en))!;
      if (d.decisionClass === 'NO_OP') {
        noOps += 1;
        assert.equal(d.explanation ?? null, null, `${w.id}: a NO_OP decision keeps no explanation (Р-74)`);
        assert.ok(d.noChangeReason, `${w.id}: a NO_OP decision keeps its reason code`);
        assert.ok(trace.gaps.some((g) => g.code === 'NO_OP_NOT_EXPLAINED'), `${w.id}: the screen names why the steps are missing`);
        assert.equal(trace.steps.find((s) => s.key === 'STRATEGY')!.summary, `Keep the price: ${(en.titles as Record<string, string>)[d.noChangeReason!]}`);
        continue;
      }
      explained += 1;
      assert.ok(d.explanation, `${w.id}: decision ${d.decisionId} has no explanation`);
      assert.ok(!trace.gaps.some((g) => g.code === 'NO_EXPLANATION' || g.code === 'EXPLANATION_DICTIONARY_MISSING'), `${w.id}: ${JSON.stringify(trace.gaps)}`);
      for (const key of ['STRATEGY', 'GATE'] as const) assert.notEqual(trace.steps.find((s) => s.key === key)?.status, 'UNKNOWN', `${w.id}: ${key}`);
    }
  }
  assert.ok(noOps > 0 && explained > 0, `NO_OP ${noOps}, explained ${explained}`);
});

test('Р-71, Р-72: every reason the stand shows is fully explained in both languages, or its limit is named', async (t) => {
  const codes = new Set<string>();
  const problems: string[] = [];
  for (const w of worlds) {
    const world = await w.view(user('OWNER'));
    for (const locale of LOCALES) {
      for (const r of reasonsIn(await allViews(w, world, messagesFor(locale)))) {
        codes.add(r.code);
        if (r.problems.length > 0) problems.push(`${w.id} ${locale} ${r.code}: ${r.problems.join('; ')} :: ${r.text}`);
      }
    }
  }
  t.diagnostic(`reason codes seen on stand screens: ${codes.size}`);
  assert.deepEqual([...new Set(problems)], []);
  assert.ok(codes.size >= 25);
});

/**
 * Шаг 93 [Р-146]: источник снимка на «почему эта цена» — словами на обоих языках. Источники берутся оттуда, где их объявляют: описания
 * всех каналов (`competitorSources`) и список, который принимает хранилище снимков. У каждого есть слова в словаре, и экран показывает
 * их, а не код (шаг 89 объявил WALMART_BUY_BOX, а слов не дал — экран показывал код). Возврат сырого кода ловит контроль: источник без
 * слов в словаре называется общими словами, и код не выходит нигде в объяснении
 */
test('step 93: the snapshot source on «Why this price» is words in both languages for every source a channel declares — never a raw code', async () => {
  const w = live('kaufland/pipeline/happy-path');
  const world = await w.view(user('OWNER'));
  const approved = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items.find((d) => d.outcome === 'APPROVED')!;
  const detail = (await w.store.decisionDetail(world.tenantId, approved.decisionId))!;
  assert.ok(detail.decision.explanation?.snapshot, 'решение со снимком: шаг «снимок» есть в объяснении');
  const withSource = (source: string) => ({ ...detail, decision: { ...detail.decision, explanation: { ...detail.decision.explanation!, snapshot: { source } } } });
  const declared = [KAUFLAND_DESCRIPTOR, AMAZON_DESCRIPTOR, EBAY_DESCRIPTOR, WALMART_DESCRIPTOR].flatMap((d) => (d.competitorSources ?? []).map((s) => s.source));
  const sources = [...new Set([...declared, ...CLICKHOUSE_SNAPSHOT_SOURCES])].sort();
  // правило не зеленеет на пустом списке (OQ-204): источников Kaufland, Amazon и Walmart — шесть
  assert.ok(sources.length >= 6 && sources.includes('WALMART_BUY_BOX'), `источники: ${sources.join(', ')}`);
  const snapshotStep = (source: string, m: Messages) => decisionTrace(world, withSource(source), m).steps.find((s) => s.key === 'SNAPSHOT')!;
  for (const [lang, m] of [['EN', en], ['DE', de]] as const) {
    for (const source of sources) {
      const words = (m.ui.sources as Record<string, string | undefined>)[source];
      assert.ok(words !== undefined && words !== source, `${lang} ${source}: у источника есть слова в словаре`);
      const step = snapshotStep(source, m);
      // Шаг 143: за словами источника — способ доставки (уведомление, опрос, отчёт); его проверяет тест шага 143
      assert.ok(step.items.find((i) => i.label === m.ui.trace.source)?.value?.startsWith(words), `${lang} ${source}: строка «источник» — словами`);
      assert.ok(step.summary.startsWith(words), `${lang} ${source}: итог шага начинается со слов: ${step.summary}`);
      assert.ok(!JSON.stringify(step).includes(source), `${lang} ${source}: кода источника на экране нет`);
    }
    // Положительный контроль: источник, которого словарь не знает, — общими словами; код не выходит ни в шаге, ни в объяснении целиком
    const unnamed = decisionTrace(world, withSource('SYN_UNNAMED_SOURCE'), m);
    assert.equal(unnamed.steps.find((s) => s.key === 'SNAPSHOT')!.items.find((i) => i.label === m.ui.trace.source)?.value, m.ui.trace.sourceUnnamed);
    assert.ok(!JSON.stringify(unnamed).includes('SYN_UNNAMED_SOURCE'), `${lang}: неизвестный источник не выходит кодом`);
  }
});

/**
 * Шаг 143 (внешний аудит UX, корзина 1.1): квитанция называет, КАК пришёл снимок, — уведомление канала, наш опрос, отчёт канала или
 * симулятор демо. Было: демо США подаёт снимки модели amazon.com прямо в путь решения (приёмника уведомлений нет — Channels честно
 * пишет «polling only»), а квитанция говорила «Amazon, notification of a competitor price change». Признак симулятора — тенант демо из
 * БАЗЫ (`tenant.demo`, Р-151): данные демо синтетические целиком. У настоящего продавца способ — свойство источника в описании канала
 */
test('step 143: the receipt names how the competitor reading arrived — notification, polling, report, or the demo simulator', async () => {
  const w = live('kaufland/pipeline/happy-path');
  const world = await w.view(user('OWNER'));
  const approved = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items.find((d) => d.outcome === 'APPROVED')!;
  const detail = (await w.store.decisionDetail(world.tenantId, approved.decisionId))!;
  const withSource = (source: string) => ({ ...detail, decision: { ...detail.decision, explanation: { ...detail.decision.explanation!, snapshot: { source } } } });
  const demo: StandWorld = { ...world, state: { ...world.state, demo: true } };
  const shown = (wd: StandWorld, source: string, m: Messages) => decisionTrace(wd, withSource(source), m).steps.find((s) => s.key === 'SNAPSHOT')!.items.find((i) => i.label === m.ui.trace.source)?.value;
  // Демо: снимок пришёл от симулятора, а не уведомлением Amazon
  assert.equal(shown(demo, 'AMAZON_ANY_OFFER_CHANGED', en), 'Amazon, competitor price change · simulator (demo data, not read from the channel)');
  // Настоящий продавец: способ — свойство источника канала
  assert.equal(shown(world, 'AMAZON_ANY_OFFER_CHANGED', en), 'Amazon, competitor price change · notification from the channel');
  assert.equal(shown(world, 'AMAZON_COMPETITIVE_SUMMARY', en), 'Amazon, competitive summary · polling (our request to the channel)');
  assert.equal(shown(world, 'KAUFLAND_BUYBOX', en), 'Kaufland, Buy Box · polling (our request to the channel)');
  assert.equal(shown(world, 'KAUFLAND_COMPETITORS_COMPARER', en), 'Kaufland, competitors comparer (reconciliation) · report from the channel');
  // Способ в консоли = `kind` описания канала у каждого объявленного источника; демо — симулятор у всех, на всех языках
  const declared = [KAUFLAND_DESCRIPTOR, AMAZON_DESCRIPTOR, EBAY_DESCRIPTOR, WALMART_DESCRIPTOR].flatMap((d) => d.competitorSources ?? []);
  assert.ok(declared.length >= 6, 'правило не зеленеет на пустом списке');
  const how = { PUSH: 'NOTIFICATION', PULL: 'POLLING', REPORT: 'REPORT' } as const;
  for (const m of LOCALES.map((l) => messagesFor(l))) {
    for (const s of declared) {
      assert.ok(shown(world, s.source, m)!.endsWith(m.ui.sourceDelivery[how[s.kind]]), `${m.locale} ${s.source}: способ доставки — ${s.kind}`);
      assert.ok(shown(demo, s.source, m)!.endsWith(m.ui.sourceDelivery.SIMULATOR), `${m.locale} ${s.source}: демо — симулятор`);
    }
  }
  // Контроль: источник без слов и без способа — общими словами, без придуманного способа доставки
  assert.equal(shown(world, 'SYN_UNNAMED_SOURCE', en), en.ui.trace.sourceUnnamed);
});

test('B: the happy path decision shows the whole way from snapshot to channel confirmation, in both languages', async () => {
  const w = live('kaufland/pipeline/happy-path');
  const world = await w.view(user('OWNER'));
  const decisions = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items;
  const approved = decisions.find((d) => d.outcome === 'APPROVED')!;
  const trace = (await traceOf(w.store, world, approved.decisionId, en))!;
  assert.deepEqual(trace.steps.map((s) => s.key), ['SNAPSHOT', 'SANITY', 'ANCHORS', 'STRATEGY', 'GATE', 'WRITE', 'CHANNEL']);
  assert.deepEqual(trace.steps.map((s) => s.status), ['OK', 'OK', 'OK', 'OK', 'OK', 'OK', 'OK']);
  assert.equal(trace.headline, 'The price €17.75 was set and applied by the channel');
  assert.equal((await traceOf(w.store, world, approved.decisionId, de))!.headline, 'Der Preis 17,75 € wurde gesetzt und vom Kanal übernommen');
  const gate = trace.steps.find((s) => s.key === 'GATE')!;
  assert.equal(gate.summary, 'Price €17.75 approved within €15.00–€25.00.');
  assert.ok(['LOWER_BOUND', 'UPPER_BOUND'].every((c) => gate.items.some((i) => i.outcome === 'PASS' && i.label === en.ui.gateChecks[c as 'LOWER_BOUND'])));
  const strategy = trace.steps.find((s) => s.key === 'STRATEGY')!;
  /**
   * Buy Box — цена конкурента, данные канала: в вечном слепке её нет [Р-68, Р-85]. Шаг 68 (K11): пока у решения есть горячее
   * намерение (3 дня, Р-28), строка стратегии называет суммы из него; без намерения — правило словами, а не заглушка на месте сумм
   */
  assert.match(strategy.summary, /^Proposed €17\.75 \(.+\): Undercut the Buy Box €17\.80 by €0\.05: €17\.75\.$/);
  const detail = (await w.store.decisionDetail(world.tenantId, approved.decisionId))!;
  const aged = decisionTrace(world, { ...detail, intent: null }, en);
  const agedStrategy = aged.steps.find((s) => s.key === 'STRATEGY')!;
  // Подрез — параметр версии стратегии [Р-91]: известен и без намерения; суммы Buy Box и цели — нет
  assert.match(agedStrategy.summary, /^Proposed €17\.75 \(.+?\): Undercut the Buy Box price seen at that moment by €0\.05\. The decision keeps amounts taken from competitor prices for 3 days/);
  assert.ok(!JSON.stringify(aged.steps).includes(en.ui.common.withheld), 'без горячего намерения — ни одной заглушки');
  /**
   * Трек R, R4: пробел «значения канала не хранятся» назван у решения без намерения — строкой сроков хранения под станциями
   * (`retention`), а не отдельным списком пробелов; изменённое ожидание шага R4
   */
  assert.ok((aged.retention ?? '').includes(en.gaps.CHANNEL_VALUES_WITHHELD.why), 'пробел «значения канала не хранятся» назван у решения без намерения');
  assert.ok(!aged.gaps.some((g) => g.code === 'CHANNEL_VALUES_WITHHELD'), 'R4: один раз — в строке сроков, не вторым пробелом');
  // Шаг 69 (K5): заметка разработчика «как канал подтвердил» убрана из экрана вместе с кодом пробела
  const anchors = trace.steps.find((s) => s.key === 'ANCHORS')!;
  assert.ok(anchors.items.some((i) => i.outcome === 'PASS'), 'at least one anchor was used');
  const noChange = decisions.find((d) => d.outcome === 'NO_CHANGE')!;
  assert.match((await traceOf(w.store, world, noChange.decisionId, en))!.headline, /^The price stayed: /);
});

/**
 * Шаг 103 [Р-228]: стратегию решения назначило правило умолчания аккаунта — квитанция говорит это и называет человека, задавшего умолчание,
 * и когда; если после правила стратегию сменили (другая версия) — строки нет
 */
test('step 103: the receipt says the strategy was assigned by the default rule of the channel account, and who set it', async () => {
  const w = live('kaufland/pipeline/happy-path');
  const world = await w.view(user('OWNER'));
  world.people = { 'alex@example.test': 'Alex Porter' };
  const approved = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items.find((d) => d.outcome === 'APPROVED')!;
  const detail = (await w.store.decisionDetail(world.tenantId, approved.decisionId))!;
  const plain = decisionTrace(world, detail, en).steps.find((s) => s.key === 'STRATEGY')!;
  assert.equal(plain.items.some((i) => i.label === en.ui.trace.assignedHow), false, 'assigned by a person — no line');
  const strategy = world.state.scopes.find((sc) => sc.writeScopeId === approved.writeScopeId)!.strategy!;
  const assignment = (version: number) => ({
    outcome: 'ASSIGNED' as const, source: 'DEFAULT_RULE' as const, reason: null, strategyId: strategy.strategyId, version, channelAccountId: world.accounts[0]!.channelAccountId,
    at: '2026-10-20T09:00:00.000Z', rule: { changeId: 'c-1', setAt: '2026-10-19T08:00:00.000Z', setByMembershipId: 'mb-1', setByName: null, setByEmail: 'alex@example.test' },
  });
  const items = (v: number) => decisionTrace(world, { ...detail, assignment: assignment(v) }, en).steps.find((s) => s.key === 'STRATEGY')!.items;
  const line = items(strategy.version).find((i) => i.label === en.ui.trace.assignedHow);
  assert.match(line?.value ?? '', /^By the default rule of Kaufland · kaufland\.de, kaufland\.at, set by Alex Porter, Oct 19, 2026/, JSON.stringify(line));
  assert.equal(items(strategy.version + 1).some((i) => i.label === en.ui.trace.assignedHow), false, 'another version — changed after the rule, no line');
});

test('Р-73, C: a Gate rejection more than 10 % beyond the bound is dangerous; the screen counts it with the limit and the deviation', async () => {
  const w = live('kaufland/pipeline/above-max-price');
  const world = await w.view(user('OWNER'));
  const view = await rejectedOf(w.store, world, en);
  const item = view.items.find((i) => i.kind === 'GATE')!;
  // Шаг 102 [Р-227]: себестоимость сценария выросла до €15.00 (а не €20.00 — безубыточность осталась ниже потолка), цель — €28.73
  assert.deepEqual([item.proposed, item.limit, item.status, item.dangerous], ['€28.73', 'your maximum price €25.00', 'REJECTED', true]);
  assert.equal(view.summary.dangerous, 1);
  assert.match(view.headline, /^Your bounds adjusted \d+ prices? to a limit and rejected 1 proposal, 1 of them dangerous$/);
  assert.equal(item.deviation, '14.92%');
  assert.equal((await rejectedOf(w.store, world, de)).items.find((i) => i.kind === 'GATE')!.deviation, '14,92 %');
  const shiftWorld = live('kaufland/pipeline/mass-shift-halt');
  const shift = await rejectedOf(shiftWorld.store, await shiftWorld.view(user('OWNER')), en);
  assert.ok(shift.items.some((i) => i.kind === 'HALT' && i.reason.code === 'CHANNEL_MASS_SHIFT'));
  assert.equal(shift.summary.dangerous, 0, 'a channel halt is not a bound intervention');
});

/**
 * Шаг 137 (BUG-03 отчёта Мердана «QA-A Bug & Findings Report 1.0», UX-08): один словарь статусов цены у Protections, квитанции и журнала
 * решений. Отказ Gate в пределах 10 % от границы — «Rejected» (цена не менялась), а не «corrected»; «Adjusted to limit» — только цель
 * стратегии, поставленная на границу (цена стала равна ей). Сводка «adjusted» отказы не считает. Случай Мердана: Desk lamp · ebay.com,
 * предложено $11.99 при минимуме $12.00 — 0.09 %. Здесь — настоящий отказ Gate сценария, отклонение уменьшено до того же 0.09 %
 */
test('step 137 (BUG-03): one status vocabulary — a Gate rejection within 10 % of a bound is Rejected, not adjusted; the receipt and the decision list say the same', async () => {
  const w = live('kaufland/pipeline/above-max-price');
  const world = await w.view(user('OWNER'));
  const slice = await w.store.interventions(world.tenantId, new Date(Date.parse(world.now) - 7 * 86_400_000).toISOString() as never, world.now as never);
  const rejectedDecision = slice.decisions.find((d) => d.outcome === 'REJECTED' && d.rejectionReason === 'ABOVE_MAX_PRICE')!;
  const near = { ...slice, decisions: slice.decisions.map((d) => (d.decisionId === rejectedDecision.decisionId ? { ...d, boundDeviationBp: 9 } : d)) };
  const view = rejectedView(world, near, en);
  const gate = view.items.find((i) => i.decisionId === rejectedDecision.decisionId && i.kind === 'GATE')!;
  assert.deepEqual([gate.status, gate.dangerous, gate.set], ['REJECTED', false, gate.current], 'a rejection within 10 % is Rejected and the price stayed');
  const caps = view.items.filter((i) => i.kind === 'STRATEGY_CAP');
  assert.ok(caps.every((i) => i.status === 'ADJUSTED_TO_LIMIT'), 'a target set to a bound is Adjusted to limit');
  assert.equal(view.summary.adjusted, caps.length, 'the adjusted count is the bound adjustments only — no rejections in it');
  assert.equal(view.summary.rejected, view.items.filter((i) => i.status === 'REJECTED').length);
  assert.doesNotMatch(view.headline, /corrected/i, 'the word that hid the rejection is gone');
  // Квитанция того же решения — то же слово, и строка отклонения не говорит «corrected»
  const detail = (await w.store.decisionDetail(world.tenantId, rejectedDecision.decisionId))!;
  const trace = decisionTrace(world, { ...detail, decision: { ...detail.decision, boundDeviationBp: 9 } }, en);
  assert.equal(trace.status.label, en.ui.statuses.REJECTED, 'the receipt names the decision with the word Protections uses');
  const deviation = trace.steps.find((s) => s.key === 'GATE')!.items.find((i) => i.label === en.ui.trace.deviation)!;
  assert.doesNotMatch(deviation.value ?? '', /corrected/i, 'the deviation line does not call a rejection corrected');
  // Журнал решений: одобренное в тени — «Held in shadow mode», а не «Approved», будто цена ушла
  const approved = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items.find((d) => d.outcome === 'APPROVED');
  if (approved) {
    assert.equal(decisionItems(world, [{ ...approved, shadow: true }], en)[0]!.outcome, en.ui.statuses.HELD_IN_SHADOW, 'an approved decision in shadow is held, not sent');
    assert.equal(decisionItems(world, [{ ...approved, shadow: false }], en)[0]!.outcome, en.ui.statuses.APPROVED_LIVE);
  }
});

test('D, F: the product list shows the effective floor with min_price as its part; the floor is broken down to the cent and matches the Gate', async () => {
  const w = live('kaufland/pipeline/fx-usd-floor-eur-cost');
  const world = await w.view(user('OWNER'));
  const decisions = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items;
  const rows = productList(world, en).rows;
  const deRow = rows.find((r) => r.unit.writeScopeId === 'ws-price-de-4501')!;
  assert.deepEqual([deRow.floor.amount, deRow.floor.parts, deRow.minPrice], ['€19.15', 'from minimum margin 20% (your minimum price €10.00)', '€10.00']);
  assert.equal(productList(world, de).rows.find((r) => r.unit.writeScopeId === 'ws-price-de-4501')!.floor.amount, '19,15 €');
  for (const scope of world.state.scopes) {
    const view = boundsView(world, scope.writeScopeId, en)!;
    const rejected = decisions.find((d) => d.writeScopeId === scope.writeScopeId && d.rejectionReason === 'BELOW_MARGIN_FLOOR')!;
    assert.equal(view.effectiveFloor.minor, rejected.reason.params.floorMinor, 'the screen floor is the Gate floor');
    assert.equal(rows.find((r) => r.unit.writeScopeId === scope.writeScopeId)!.floor.minor, view.effectiveFloor.minor);
    const b = view.floorBreakdown!;
    assert.equal(b.balanced, true);
    assert.equal(b.lines[0]!.minor, view.effectiveFloor.minor);
    if (scope.currency === 'USD') {
      assert.equal(b.lines.find((l) => l.key === 'TAX')!.minor, 0);
      assert.match(b.lines.find((l) => l.key === 'COST')!.formula, /^1 EUR = 1\.1551 USD \(ECB rate of \d{4}-\d{2}-\d{2}\): €10\.00 → \$11\.56, rounded up$/);
    } else {
      assert.equal(b.lines.find((l) => l.key === 'TAX')!.label, 'VAT 19%');
    }
  }
});

test('Р-69, Р-70, OQ-125: the kill switch stops every price of the tenant; only the owner or a manager resumes a tenant stop', async () => {
  const w = live('kaufland/pipeline/happy-path');
  // Шаг 98 [Р-222]: наблюдателя нет — участник без прав на цены в мире стенда — менеджер остатков
  const viewer = await w.view(user('INVENTORY_MANAGER'));
  assert.deepEqual((await stopOf(w.store, viewer, en)).permissions, { canStop: false, canResumeTenant: false, canResumeChannel: false, canReleaseHalt: false, canReleaseDistrust: false });
  assert.equal(productList(viewer, en).rows.some((r) => r.canEnable), false);

  const operatorWorld = await w.view(user('OPERATOR'));
  const plan = planStop(operatorWorld, { kind: 'TENANT' }, en);
  assert.equal(plan.alreadyActive, false);
  // Возобновить остановку тенанта может владелец или менеджер (матрица с шага 88; текст окна говорил «только владелец» — шаг 98)
  assert.match(plan.confirmText, /The owner or a manager can resume it with two-factor authentication \(2FA\)\.$/);
  const ctx = w.callContext(operatorWorld.accounts[0]!.channelAccountId);
  const stopped = await w.pipeline.stopPricing(ctx, {
    scope: 'TENANT', channelAccountId: null, marketplace: null, stoppedAt: w.clock.iso(), stoppedByMembershipId: user('OPERATOR').membershipId,
    stoppedByUserId: standUserOf(user('OPERATOR').membershipId), note: 'Synthetic kill switch check',
  });
  assert.equal(stopped.status, 'STOPPED');

  const after = await w.view(user('OPERATOR'));
  assert.ok(productList(after, en).rows.every((r) => r.enabled.label === 'Stopped'), 'all prices, not only competitor-derived ones');
  const view = await stopOf(w.store, after, en);
  assert.equal(view.tenant.coveredBy?.by, 'Operator (you)');
  assert.ok(view.storefronts.every((s) => s.coveredBy?.scope === 'TENANT' && !s.canStop), 'a tenant stop covers every storefront');
  assert.equal(view.stops.active[0]!.canResume, false, 'an operator may not resume a tenant stop');
  assert.equal(planStop(after, { kind: 'TENANT' }, en).alreadyActive, true);
  const stopId = view.stops.active[0]!.stopId;
  assert.equal((await w.pipeline.resumePricing(ctx, stopId, { membershipId: user('OPERATOR').membershipId, userId: standUserOf(user('OPERATOR').membershipId), mfa: true, note: 'Operator tries to resume', at: w.clock.iso() })).status, 'FORBIDDEN');

  const owner = await w.view(user('OWNER'));
  assert.equal((await stopOf(w.store, owner, de)).stops.active[0]!.canResume, true);
  assert.equal((await w.pipeline.resumePricing(ctx, stopId, { membershipId: user('OWNER').membershipId, userId: standUserOf(user('OWNER').membershipId), mfa: true, note: 'Kill switch checked, resuming', at: w.clock.iso() })).status, 'RELEASED');
  const resumed = await stopOf(w.store, await w.view(user('OWNER')), en);
  assert.equal(resumed.stops.active.length, 0);
  assert.match(resumed.stops.history[0]!.released!, /by Owner \(you\): “Kill switch checked, resuming”$/);
});

test('Р-69: the kill-switch world holds a fixed price with PRICING_STOPPED; a system halt is shown separately and never blocks fixed prices', async () => {
  const w = live('kaufland/pipeline/kill-switch-tenant-stop');
  const world = await w.view(user('OWNER'));
  const held = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items.find((d) => d.rejectionReason === 'PRICING_STOPPED')!;
  const trace = (await traceOf(w.store, world, held.decisionId, en))!;
  const gate = trace.steps.find((s) => s.key === 'GATE')!;
  assert.equal(gate.status, 'WARN');
  assert.ok(gate.items.some((i) => i.label === en.ui.gateChecks.PRICE_STOP && i.outcome === 'FAIL'));
  assert.ok(gate.items.some((i) => i.label === en.ui.trace.priceStop && i.value?.startsWith('the whole workspace since ')));
  assert.equal(trace.steps[0]!.status, 'SKIPPED', 'a fixed price uses no competitor snapshot');
  assert.ok((await rejectedOf(w.store, world, en)).items.some((i) => i.kind === 'STOP' && i.reason.code === 'PRICING_STOPPED'));

  const haltedWorld = live('kaufland/pipeline/mass-shift-halt');
  const halted = await haltedWorld.view(user('OPERATOR'));
  const view = await stopOf(haltedWorld.store, halted, en);
  assert.ok(view.halts.active.length + view.halts.history.length > 0);
  assert.equal(view.stops.active.length, 0, 'a system halt is not a human stop');
});

/**
 * Шаг 175 (QA-A Testing 2.0, этап 4): в тени квитанция не намекает, что цена уходит в магазин — станция отправки и строка итога называются
 * «Not sent — shadow mode», а не «Sending to your store»; у отправленной в бою — прежнее имя. Четыре языка
 */
test('step 175: in shadow mode the receipt never says «Sending to your store» — the write station is «Not sent — shadow mode»', async () => {
  const w = live('kaufland/pipeline/happy-path');
  const world = await w.view(user('OWNER'));
  const approved = (await w.store.decisionPage(world.tenantId, { offset: 0, limit: 200 })).items.find((d) => d.outcome === 'APPROVED')!;
  const detail = (await w.store.decisionDetail(world.tenantId, approved.decisionId))!;
  assert.ok(detail.writes.length > 0, 'the approved decision has its write');
  const shadowWrites = detail.writes.map((x) => ({ ...x, status: 'SHADOW_HELD' as const }));
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const title = (d: typeof detail) => decisionTrace(world, d, m).steps.find((s) => s.key === 'WRITE')!.title;
    assert.equal(title({ ...detail, writes: shadowWrites }), m.ui.trace.titles.WRITE_SHADOW, `${l}: held by shadow mode — not sent`);
    assert.equal(title({ ...detail, decision: { ...detail.decision, shadow: true }, writes: [] }), m.ui.trace.titles.WRITE_SHADOW, `${l}: a shadow decision without its write`);
    assert.equal(title(detail), m.ui.trace.titles.WRITE, `${l}: sent live — the station keeps its name`);
    assert.notEqual(m.ui.trace.titles.WRITE_SHADOW, m.ui.trace.titles.WRITE);
  }
});
