import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCALES, messagesFor } from './i18n/index.ts';
import { storefrontChoices } from './offer-buybox.ts';
import { stopView } from './stop.ts';

/**
 * Шаг 196.2 (D-05): у продавца два аккаунта одного канала на одной витрине (агентство, второй аккаунт Amazon) — фильтр витрин Offers
 * показывал «amazon.com · Amazon» дважды, а карточки Stop pricing — «Amazon account» дважды: какой из них остановлен, не понять.
 * Аккаунт называется так же, как на Channels (имя аккаунта или его идентификатор в канале), и только там, где без этого неоднозначно.
 * Данные синтетические
 */

const NOW = '2026-12-13T12:00:00.000Z';
const US = 'ATVPDKIKX0DER';
type Acc = { channelAccountId: string; channel: string; marketplaces: string[]; name?: string | null };
function world(accounts: Acc[], stops: unknown[] = []) {
  return {
    id: 'w', title: 'w', description: '', tenantId: 't', now: NOW, viewer: { role: 'OWNER', membershipId: 'mb-owner' }, people: {}, accounts,
    state: { scopes: [], writes: [], strategies: [], strategyVersions: [], explanationRulesets: [], fxRates: [], divergenceCases: [], stops, halts: [], distrusts: [], haltReviews: [],
      offerChannelPricing: [], pricingHealth: [], listingStatus: [], members: [{ membershipId: 'mb-owner', role: 'OWNER' }] },
  } as never;
}
const MAIN: Acc = { channelAccountId: 'acc-main', channel: 'AMAZON', marketplaces: [US], name: 'A1SYNMAIN' };
const SECOND: Acc = { channelAccountId: 'acc-second', channel: 'AMAZON', marketplaces: [US], name: 'A1SYNSTOP' };
const stopOf = (scope: 'CHANNEL_ACCOUNT' | 'STOREFRONT', channelAccountId: string) => ({ stopId: `s-${scope}`, scope, channelAccountId,
  marketplace: scope === 'STOREFRONT' ? US : null, stoppedAt: NOW, stoppedByMembershipId: 'mb-owner', note: 'Synthetic', releasedAt: null, releasedByMembershipId: null, releaseNote: null });
/** Подписи — строкой: проверка читает фактическое значение */
const labels = (xs: Array<{ label: string }>) => xs.map((x) => x.label).join(' | ');

test('step 196.2 (D-05): two accounts of one channel on one storefront — the storefront filter names each account, as Channels does; four languages', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const choices = storefrontChoices(world([MAIN, SECOND]), m);
    assert.equal(new Set(choices.map((c) => c.label)).size, 2, `${l}: two different labels — ${labels(choices)}`);
    assert.ok(choices[0]!.label.includes('A1SYNMAIN') && choices[1]!.label.includes('A1SYNSTOP'), `${l}: each label names its account — ${labels(choices)}`);
  }
});

test('step 196.2 (D-05): the account name is added only where it is needed — one account per channel keeps the plain storefront', () => {
  const m = messagesFor('en');
  const one = storefrontChoices(world([MAIN, { channelAccountId: 'acc-ebay', channel: 'EBAY', marketplaces: ['EBAY_US'], name: 'syn-ebay' }]), m);
  assert.equal(labels(one), 'amazon.com | ebay.com', 'no sibling of the same channel — no account name');
  const cards = stopView(world([MAIN, { channelAccountId: 'acc-ebay', channel: 'EBAY', marketplaces: ['EBAY_US'], name: 'syn-ebay' }]), [], m);
  assert.equal(`${labels(cards.accounts)} / ${labels(cards.storefronts)}`, 'Amazon account | eBay account / amazon.com | ebay.com',
    'no sibling of the same channel — Stop pricing cards keep the channel words only');
});

test('step 196.2 (D-05): Stop pricing names which account and which storefront of it — the cards and the headline differ; four languages', () => {
  for (const l of LOCALES) {
    const m = messagesFor(l);
    const v = stopView(world([MAIN, SECOND], [stopOf('CHANNEL_ACCOUNT', 'acc-second')]), [], m);
    assert.equal(new Set(v.accounts.map((c) => c.label)).size, 2, `${l}: two account cards, two labels — ${labels(v.accounts)}`);
    assert.equal(new Set(v.storefronts.map((c) => c.label)).size, 2, `${l}: two storefront cards, two labels — ${labels(v.storefronts)}`);
    assert.ok(v.accounts.find((c) => c.target.kind === 'CHANNEL_ACCOUNT' && c.target.channelAccountId === 'acc-second')!.label.includes('A1SYNSTOP'),
      `${l}: the stopped account is named — ${labels(v.accounts)}`);
    assert.ok(v.headline.text.includes('A1SYNSTOP'), `${l}: the headline says which account is stopped — ${v.headline.text}`);
  }
});
