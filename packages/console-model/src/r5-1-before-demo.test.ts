import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { overviewView, type OverviewInput } from './overview.ts';
import { periodRange } from './period.ts';
import { readinessView, type ReadinessInput, type ReadinessView } from './readiness.ts';
import { shadowChart, shadowView } from './shadow.ts';
import { statusLineView } from './status-line.ts';
import { decisionTrace } from './trace.ts';

/**
 * Шаг R5.1 (трек R, разбор владельца 2026-12-18, «до демо», пп. 1–5). Ожидания — из разбора, а не из кода; данные синтетические.
 *  1. Строка состояния считает предложения и не говорит «ничего не нужно», когда «Needs you» не пуст: «No offers need you».
 *  2. Неизвестная граница суток витрины — одной фразой продавца без «·», не ссылкой; на экране тени — один раз.
 *  3. «Stops the switch» — выше формы, и подсказка говорит «above»; английские кавычки — “ ”, а не «».
 *  4. Один термин и одно объяснение: плитка и график тени — «Price checks», как на Overview; удержание пола — одно слово «cuts»,
 *     а решения причины «пол» — названная разница.
 *  5. Отправка, удержанная тенью, — нейтральная станция «held · shadow», а не «with remarks».
 */
const NOW = '2026-12-18T17:00:00.000Z';
const US = 'ATVPDKIKX0DER';
const OFFER_WORD: Readonly<Record<string, RegExp>> = { en: /\boffers?\b/i, de: /\bAngebot/i, es: /\bofertas?\b/i, fr: /\boffres?\b/i };

function status(m: ReturnType<typeof messagesFor>, any = 0) {
  return statusLineView({ worldId: 'w', now: NOW, tenantStop: null, activeStops: 0,
    accounts: [{ channelAccountId: 'a1', channel: 'AMAZON', marketplaces: [US], writeMode: 'SHADOW', authStatus: 'ACTIVE', label: 'amazon.com' }],
    freshness: [], attention: { any, byReason: { NO_UNIT_COST: any, AUTOMATED_PRICING: 0, CHANNEL_BOUNDS: 0, NOT_BUYABLE: 0, TURNED_OFF: 0, BELOW_BREAK_EVEN: 0 } } } as never, m);
}
function readiness(blocks: Array<{ code: string; cls: 'BLOCKS' | 'ADVISE'; text: string }>): ReadinessView {
  const items = blocks.map((b) => ({ ...b, count: null, links: [{ label: '', target: ['channels', 'accounts'], count: null }] }));
  return { worldId: 'w', accounts: [{ channelAccountId: 'a1', writeMode: 'SHADOW', account: 'amazon.com', headline: '', fine: null, canSwitch: true,
    blocks: items.filter((x) => x.cls === 'BLOCKS'), advice: items.filter((x) => x.cls === 'ADVISE') }] } as never;
}
function overview(m: ReturnType<typeof messagesFor>, over: Partial<OverviewInput> = {}) {
  return overviewView({
    worldId: 'w', period: { preset: '7d' }, now: NOW, timeZone: 'America/New_York', range: { since: '2026-12-11T17:00:00.000Z', until: NOW }, visit: null,
    status: status(m), checks: { checks: 2017, byHour: [] }, feed: { APPLIED: 0, IN_FLIGHT: 0, NOT_SENT: 0, SUPERSEDED: 0, SHADOW_HELD: 501 },
    floor: { count: 110, offers: 11, withoutFloor: [{ currency: 'USD', amount: '$175.60', minor: 17560 }] },
    causes: [{ cause: 'FLOOR_HOLDS', decisions: 119, offers: 11 }, { cause: 'COMPETITORS', decisions: 916, offers: 12 }],
    dangerous: 0, money: { CLEARANCE: 0, BELOW_BREAK_EVEN: 0 }, readiness: readiness([]), ...over,
  } as OverviewInput, m);
}

test('step R5.1, item 1: the status line counts offers — «No offers need you» while «Needs you» holds a store-level question; the two never contradict', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    // Вопрос уровня магазина (другой инструмент) — в «Needs you», но не предложение: строка состояния его не считает
    const v = overview(m, { readiness: readiness([{ code: 'OTHER_TOOL_UNANSWERED', cls: 'ADVISE', text: m.ui.readiness.items.otherToolUnanswered }]) });
    const line = v.needs.items.length > 0 ? status(m) : null;
    assert.ok(line, `${l}: «Needs you» holds the store-level question`);
    assert.equal(line.attention.count, 0, `${l}: the status line counts offers only`);
    assert.match(line.attention.text, OFFER_WORD[l]!, `${l}: «${line.attention.text}» must say it counts offers, not that nothing needs the seller`);
    // Счётчик предложений строки и пункты «Needs you» с числом — одни и те же числа
    for (const n of [1, 3]) {
      const s = status(m, n);
      const w = overview(m, { status: s });
      assert.equal(w.needs.items.filter((x) => x.count !== null).reduce((a, x) => a + x.count!, 0), s.attention.count, `${l}: ${n} — the same offers on both`);
      assert.match(s.attention.text, OFFER_WORD[l]!, `${l}: ${s.attention.text}`);
    }
  }
  assert.equal(messagesFor('en').ui.statusLine.nothing, 'No offers need you');
});

const dayBoundary = { channel: 'AMAZON', marketplace: US, country: 'US', property: 'DAY_BOUNDARY', value: null, status: 'UNKNOWN', question: 'A-03', closesBy: 'SHADOW_READ', source: 'synthetic' } as never;
const readinessInput = (): ReadinessInput => ({
  worldId: 'w', now: NOW, accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: [US], authStatus: 'ACTIVE', writeMode: 'SHADOW', otherTools: 'NONE' }],
  facts: { storefronts: [{ channelAccountId: 'acc-1', marketplace: US, offers: 12, off: 0, noUnitCost: 0, noStrategy: 0, noBounds: 0, automatedPricing: 0, boundsUnreadOn: 0 }], blockingBounds: [] },
  properties: [dayBoundary], liveWritesRefused: false, freshness: [], viewer: null,
});

test('step R5.1, item 2: an unknown day boundary is one seller sentence — no «·», not a link, nothing needed from the seller; Shadow mode names it once', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const item = readinessView(readinessInput(), m).accounts[0]!.blocks.find((x) => x.code === 'PROPERTY_UNKNOWN');
    assert.ok(item, `${l}: the day boundary stops the switch`);
    assert.ok(!item.text.includes('·'), `${l}: one sentence, not «storefront · property» — ${item.text}`);
    assert.ok(item.text.includes('amazon.com'), `${l}: the storefront in words — ${item.text}`);
    assert.deepEqual(item.links, [], `${l}: plain text, not a link`);
    assert.equal(item.text, m.ui.readiness.items.unknownProperty.DAY_BOUNDARY('amazon.com'), `${l}: the seller sentence of the day boundary`);
    // Экран тени: аккаунт в тени — чеклист называет свойство; ни плашка над формой, ни «Good to know» его не повторяют
    const account = { channelAccountId: 'acc-1', channel: 'AMAZON', displayName: null, externalAccountId: 'syn-acc-1', writeMode: 'SHADOW' as const,
      authStatus: 'ACTIVE', changedAt: null, changedByMembershipId: null, changedFrom: null, offers: 12, engineScopes: 12 };
    const v = shadowView(
      { id: 'w', title: 't', description: 'd', tenantId: 't', now: NOW, accounts: [], viewer: { membershipId: 'membership-owner', role: 'OWNER' }, state: {} as never },
      { summary: { since: NOW, until: NOW, decisions: 0, changes: 0, floorHeld: 0, ceilingHeld: 0, heldWrites: 0, heldPriceWrites: 0, heldQuantityWrites: 0,
        wouldSpendBudget: 0, wouldSpendUnconfirmed: 0, floorSavings: [], floorSavingsHolds: 0, floorHoldOffers: 0 } as never,
        rows: [], total: 0, accounts: [account], properties: [dayBoundary], digests: [], decisionsByHour: [] },
      { offset: 0, limit: 20 } as never, m, { preset: '7d' }, periodRange({ preset: '7d' }, NOW, null, 30));
    const mentions = [item.text, v.liveBlockedText ?? '', ...v.storeChecks.map((p) => `${p.storefrontText} ${p.humanText}`)].filter((x) => x.includes('amazon.com'));
    assert.equal(mentions.length, 1, `${l}: Shadow mode names the unknown day boundary once — ${JSON.stringify(mentions)}`);
  }
  assert.equal(messagesFor('en').ui.readiness.items.unknownProperty.DAY_BOUNDARY('amazon.com'),
    'We’re confirming how amazon.com dates your price history, usually right after your first week in shadow mode — nothing is needed from you.');
});

/** Тексты английского словаря, которые видит человек: строковые литералы и куски шаблонов (комментарии — не тексты) */
function englishDisplayStrings(): Array<{ line: number; text: string }> {
  const file = new URL('./i18n/en.ts', import.meta.url);
  const src = ts.createSourceFile('en.ts', readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: Array<{ line: number; text: string }> = [];
  const visit = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      out.push({ line: src.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: n.text });
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

test('step R5.1, item 3: «Stops the switch» is above the form and the hint says above; English texts quote with “ ”, never «»', () => {
  const ABOVE: Readonly<Record<string, RegExp>> = { en: /\babove\b/, de: /\boben\b/, es: /\barriba\b/, fr: /ci-dessus/ };
  for (const l of LOCALES) {
    const m = messagesFor(l);
    assert.ok(m.ui.readiness.switchBlocked.includes(m.ui.readiness.blocksTitle), `${l}: names the block — ${m.ui.readiness.switchBlocked}`);
    assert.match(m.ui.readiness.switchBlocked, ABOVE[l]!, `${l}: the block is above the form — ${m.ui.readiness.switchBlocked}`);
  }
  assert.equal(messagesFor('en').ui.readiness.switchBlocked, 'Unavailable: the switch would be refused — see “Stops the switch” above.');
  const strings = englishDisplayStrings();
  assert.ok(strings.length > 1000 && strings.some((s) => s.text.includes('“')), 'positive control: the scan reads the English texts');
  const guillemets = strings.filter((s) => /[«»]/.test(s.text));
  assert.deepEqual(guillemets, [], 'English texts use “ ” quotes');
});

test('step R5.1, item 4: one term and one explanation — Shadow mode says «Price checks» as Overview does; the floor is «cuts» on both, and the floor decisions name the difference', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const sh = m.ui.shadow;
    const ov = m.ui.overview;
    // Плитка тени — та же карточка, что на Overview (её подпись проверяет отрисовка, apps/console/test/console.test.ts); график — тот же текст
    const chart = shadowChart([], NOW, 7, m, 'America/New_York');
    assert.deepEqual([chart.title, chart.note], [ov.chartTitle, ov.chartNote], `${l}: the chart and its explanation are the Overview ones`);
    // Удержания пола: одно и то же число (эпизоды) — одним словом на обоих экранах
    const cuts = ov.kpi.floorValue(110, '110');
    assert.ok(sh.stats.savingsSub(110, 11).includes(cuts), `${l}: «${sh.stats.savingsSub(110, 11)}» says «${cuts}» as Overview does`);
    assert.ok(sh.list.savingsHolds(110, 11).includes(cuts), `${l}: «${sh.list.savingsHolds(110, 11)}» says «${cuts}»`);
    // Решения причины «пол» — другое число: экран называет разницу, а не повторяет имя удержаний Protections
    const v = overview(m);
    const floor = v.changed.groups.find((g) => g.cause === 'FLOOR_HOLDS')!;
    assert.ok(floor.note && floor.note.includes(ov.kpi.floor), `${l}: the floor row names the difference to «${ov.kpi.floor}» — ${floor.note}`);
    assert.notEqual(floor.title, m.ui.dangerous.floorTitle, `${l}: «${floor.title}» counts decisions, not the floor holds of Protections`);
    assert.equal(v.changed.groups.find((g) => g.cause === 'COMPETITORS')!.note, null, `${l}: only the floor row has a note`);
  }
});

// Мир и решение — те же, что у теста R4 (квитанция товара amazon.com в тени)
function world(writeMode: 'SHADOW' | 'LIVE') {
  const scope = {
    writeScopeId: 'ws-1', productId: 'p-1', channelAccountId: 'acc-1', marketplace: US, externalUnitId: 'SYN-SKU-214', channelProductRef: 'B0SYN214',
    condition: 'new', gtin: null, currency: 'USD', basis: 'NET', taxRegime: 'SALES_TAX_EXCLUDED', productTitle: 'Plant pot, green', productSku: 'SYN-SKU-214',
    pricingMode: 'ENGINE', status: 'ACTIVE', currentPriceMinor: 1850, minMarginBp: null, cost: null, declaredCost: null, clearance: null, strategy: null,
    bounds: { currency: 'USD', basis: 'NET', min: { status: 'RESOLVED', amountMinor: 1000, sourceIds: ['m'] }, max: { status: 'RESOLVED', amountMinor: 5000, sourceIds: ['x'] } },
    feeEstimates: [], fees: [], channelNotes: [],
  };
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER' }, people: {},
    accounts: [{ channelAccountId: 'acc-1', channel: 'AMAZON', marketplaces: [US], writeMode }],
    state: { scopes: [scope], writes: [], strategies: [], explanationRulesets: [], fxRates: [], members: [], divergenceCases: [], offerChannelPricing: [], pricingHealth: [], halts: [] },
  } as never;
}
const detail = (status: string, intent: boolean) => ({
  decision: {
    decisionId: 'd-1', intentId: 'i-1', writeScopeId: 'ws-1', decidedAt: '2026-12-18T16:00:00.000Z', outcome: 'APPROVED', decisionClass: 'CHANGED',
    currency: 'USD', basis: 'NET', finalMinor: 1400, proposedMinor: 1400, rejectionReason: null, boundDeviationBp: null, noChangeReason: null,
    reason: { code: 'FIXED_PRICE', params: { priceMinor: 1400, currency: 'USD' } }, explanation: null, checks: [], clearanceChangeId: null,
  },
  intent: intent ? { intentId: 'i-1', writeScopeId: 'ws-1', createdAt: '2026-12-18T16:00:00.000Z', currency: 'USD', currentMinor: 1850,
    reason: { code: 'FIXED_PRICE', params: { priceMinor: 1400, currency: 'USD' } }, explanation: [] } : null,
  writes: [{ channelWriteId: 'cw-1', writeScopeId: 'ws-1', field: 'PRICE', version: 1, amountMinor: 1400, status, attemptCount: 0, dispatchedAt: null, acceptedAt: null, endReason: null, endParams: {} }],
} as never);

test('step R5.1, item 5: a price held by shadow mode — the sending step is neutral «held · shadow», not amber «with remarks»', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const t = decisionTrace(world('SHADOW'), detail('SHADOW_HELD', true), m);
    const write = t.steps.find((s) => s.key === 'WRITE')!;
    assert.equal(write.status, 'SHADOW', `${l}: the shadow step has its own neutral status`);
    assert.equal(m.ui.trace.status.SHADOW, { en: 'held · shadow', de: 'zurückgehalten · Schatten', es: 'retenido · sombra', fr: 'retenu · fantôme' }[l]);
    assert.equal(t.summary.remarks, t.steps.filter((s) => s.status === 'WARN' || s.status === 'STOP').length, `${l}: held by shadow is not a remark`);
    // Отправленная запись в ожидании — по-прежнему «with remarks»: нейтрален только итог тени
    assert.equal(decisionTrace(world('LIVE'), detail('PENDING', true), m).steps.find((s) => s.key === 'WRITE')!.status, 'WARN', `${l}: a pending live write stays a remark`);
  }
});
