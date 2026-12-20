import type { AnyReasonCode, FloorRaiseReason, SanityNoteCode } from '@repracer/pricing-model';
import type { LimitCode } from '../explain.ts';
import type { GapCode } from '../world.ts';
import { numberFormat, type AlertNumbers, type ReasonEffectCode, type ValueKey } from './shape.ts';
import type { Fmt, Locale, Template } from './types.ts';

const noValue = 'no value';
const opt = (f: Fmt, key: string, render: () => string): string => (f.has(key) ? render() : '');

const titles: Record<AnyReasonCode, string> = {
  INVALID_AMOUNT: 'Invalid amount in snapshot', CURRENCY_MISMATCH: 'Foreign currency in snapshot', PRICE_BASIS_MISMATCH: 'Gross and net mixed up',
  INCONSISTENT_SNAPSHOT: 'Inconsistent snapshot', SNAPSHOT_FROM_FUTURE: 'Snapshot from the future', SNAPSHOT_TOO_OLD: 'Stale snapshot', OUT_OF_ORDER: 'Older competitor data skipped',
  CHANNEL_HALTED: 'Competitor-derived prices halted', CHANNEL_MASS_SHIFT: 'Mass price shift — storefront halted', UNIT_SCALE_X100: 'Price exactly ×100',
  UNIT_SCALE_X0_01: 'Price exactly ×0.01', PRICE_BELOW_COST_ANCHOR: 'Competitor price below cost', PRICE_ABOVE_COST_ANCHOR: 'Competitor price far above cost',
  SNAPSHOT_INTERNAL_OUTLIER: 'Outlier within snapshot', CROSS_CHANNEL_MISMATCH: 'Mismatch with another channel', OUTSIDE_HISTORY_BAND: 'Outside price history',
  NO_PLAUSIBILITY_ANCHOR: 'Competitor data could not be checked', OWN_PRICE_DEVIATION: 'Far from our price', SELF_OFFER_DIVERGENCE: 'Our price differs in the channel',
  INTERNAL_OUTLIER_IGNORED: 'Outlier not used', MARKET_SHIFT_DISPERSED: 'Market price shift', MARKET_SHIFT_SINGLE_SELLER: 'One seller shifted prices',
  CROSS_CHANNEL_FX_UNAVAILABLE: 'No exchange rate for cross-channel check',
  FIXED_PRICE: 'Fixed price', MARGIN_TARGET: 'Target margin price', BUYBOX_MATCH: 'Match the Buy Box', BUYBOX_UNDERCUT: 'Undercut the Buy Box',
  LOWEST_MATCH: 'Match the lowest price', LOWEST_UNDERCUT: 'Undercut the lowest price', CAPPED_AT_MIN_PRICE: 'Target capped at your minimum price',
  CAPPED_AT_MAX_PRICE: 'Target capped at your maximum price', CAPPED_AT_MARGIN_FLOOR: 'Target capped at the margin floor', CLEARANCE_FLOOR: 'Clearance mode', CAPPED_AT_CLEARANCE_FLOOR: 'Target capped at the clearance floor', RAISED_TO_FLOOR: 'Raised to the floor', RAISED_TOWARD_FLOOR: 'Raised one step toward the floor', ALREADY_AT_TARGET: 'Already at target', WITHIN_DEADBAND: 'Change below threshold', SHADOW_ALREADY_PROPOSED: 'Already proposed in shadow mode', LADDER_PACED: 'Next step to the floor later',
  ALREADY_WINNING_BUYBOX: 'Already winning the Buy Box', NO_COMPETITOR_OFFERS: 'No competitors', TARGET_OUTSIDE_BOUNDS_HOLD: 'Target outside bounds — kept', CHANNEL_BOUNDS_HOLD: 'Outside the channel\'s own price bounds — not sent', CLEARANCE_BELOW_CHANNEL_MIN: 'Clearance below the channel\'s own minimum',
  BUYBOX_WIN_TARGET: 'Win the Buy Box', CREEP_UP: 'Raised one step while winning', CREEP_STEP_BACK: 'Buy Box lost — back to the last winning price',
  CAPPED_AT_CREEP_CEILING: 'Kept below the price that lost the Buy Box', BUYBOX_HOLDER_UNKNOWN: 'Buy Box holder not named — kept',
  BUYBOX_HOLDER_REQUIRED: 'No single Buy Box holder — kept',
  ANCHOR_UNDERCUT: 'Price from your anchor', COMPETITORS_FILTERED: 'Competitors filtered by fulfillment', NO_ELIGIBLE_COMPETITORS: 'No competitors left after your filter — kept',
  CREEP_PACED: 'Next raise later', CREEP_PAUSED: 'Raises paused after losing the Buy Box', CREEP_AT_MAX: 'At your maximum price — no raise',
  COMPETITOR_REQUIREMENT_NOT_MET: 'Not enough channel data', COST_INPUTS_MISSING: 'Cost data missing', MARGIN_UNATTAINABLE: 'Margin unattainable',
  BOUNDS_INVALID: 'Invalid bounds', ENGINE_CURRENCY_MISMATCH: 'Currency mismatch', INVALID_STRATEGY_PARAMS: 'Invalid strategy setting',
  APPROVED: 'Approved', NO_CHANGE: 'No change', BELOW_MIN_PRICE: 'Below your minimum price', BELOW_MARGIN_FLOOR: 'Below minimum margin', ABOVE_MAX_PRICE: 'Above your maximum price',
  BOUND_UNRESOLVABLE: 'Bound cannot be computed', STEP_LIMIT: 'Step too large', CHANGE_RATE_LIMIT: 'Changes too frequent', INTENT_EXPIRED: 'Proposal expired',
  INTENT_INVALID: 'Internal proposal error', SCOPE_NOT_ACTIVE: 'Offer not active', PRICING_STOPPED: 'Pricing stopped by a person', INTERNAL_BOUND_VIOLATION: 'Internal bound error',
  COST_REQUIRED: 'cost missing',
  MIN_PRICE_MISSING: 'Minimum price missing', MAX_PRICE_MISSING: 'Maximum price missing', BOUNDS_INVERTED: 'Minimum price above maximum price', BOUND_CURRENCY_MISMATCH: 'Bound in another currency',
  SCOPE_NOT_ENGINE: 'Repricing off', NO_SCOPE_FOR_PRODUCT: 'Product not repriced', WRITE_BLOCKED_BY_BOUND_RECHECK: 'Stopped by bound recheck',
  WRITE_NOT_ACCEPTED_BY_CHANNEL: 'Refused by the channel', BOUNDS_VERSION_CHANGED: 'Bounds changed during decision', DIVERGENCE_CASE_OPENED: 'Channel divergence',
  HALT_AUTO_RELEASED: 'Halt released automatically', HALT_REVIEW_FAILED: 'Halt extended', HALT_MANUALLY_RELEASED: 'Halt released manually',
  MARGIN_WITHOUT_COST: 'Margin without cost', STRATEGY_MISSING: 'No strategy', WRITE_SUPERSEDED_BY_NEWER_VERSION: 'Replaced by a newer price', WRITE_RETRIES_EXHAUSTED: 'Retries exhausted',
  WRITE_PRICING_MODE_CHANGED: 'Pricing mode changed', WRITE_EDIT_BUDGET_EXHAUSTED: 'Edit budget used up', WRITE_QUEUED_BEHIND_IN_FLIGHT: 'Waiting for the previous update',
  WRITE_RETRY_SCHEDULED: 'Retry scheduled', WRITE_OUTCOME_RECONCILED: 'Outcome reconciled', WRITE_SCOPE_BLOCKED: 'Offer blocked', WRITE_BUDGET_DAY_UNCONFIRMED: 'Storefront day not confirmed', QUANTITY_WRITES_REVOKED: 'Stock updates revoked', STOCK_FIGURE_MISSING: 'No figure from the stock source', WRITE_HELD_IN_SHADOW: 'Held by shadow mode', WRITE_LIVE_WRITES_FORBIDDEN: 'Live writes off on this database', WRITE_SUPERSEDED_BY_STOP: 'Decided before a stop — decided again',
  CHANNEL_PRICE_BASIS_MISMATCH: 'Wrong price basis — channel distrusted',
  CHANNEL_DISTRUSTED: 'Channel distrusted — all prices held',
};

/** Р-209, Р-210: после чего поднята цена без наблюдения конкурентов */
const RAISE_AFTER_TEXT: Readonly<Record<FloorRaiseReason, string>> = {
  // Шаг 102: рост себестоимости называет фраза впереди (costRaise), а не хвост «после чего»
  COST_UPDATE: '',
  FLOOR_RECHECK: ' after the floor was recomputed before sending (current cost, fees, exchange rate and VAT)',
  FX_UPDATE: ' after the ECB exchange rate changed',
  BOUNDS_UPDATE: ' after your minimum or maximum price changed',
  GUARDRAIL_UPDATE: ' after your minimum margin or step limit changed',
  VAT_UPDATE: ' after the VAT rate changed',
  CLEARANCE_ENDED: ' after clearance ended',
};
const raiseAfter = (f: Fmt): string => RAISE_AFTER_TEXT[String(f.get('after') ?? '') as FloorRaiseReason] ?? '';
/** Шаг 102 [Р-227]: рост себестоимости поднял пол — словами владельца, впереди фразы; граница пола — словами */
const costRaise = (f: Fmt): string => (f.get('after') === 'COST_UPDATE' ? 'Unit cost increased: floor moved up. ' : '');
const floorWord = (f: Fmt): string => ({ margin_floor: 'your margin floor', break_even: 'break-even', clearance: 'your clearance floor' } as Record<string, string>)[String(f.get('bound'))] ?? 'your minimum price';
const deviation = (f: Fmt) => opt(f, 'deviationBp', () => ` by ${f.bp('deviationBp')}`);

/** Шаг 101 [Р-226]: фильтр «Compete with», ориентир и почему Buy Box не участвовал — словами */
const COMPETE_WITH_TEXT: Readonly<Record<string, string>> = { CHANNEL: 'FBA only', MERCHANT: 'FBM only' };
const competeWithText = (f: Fmt) => COMPETE_WITH_TEXT[String(f.get('competeWith'))] ?? noValue;
const BUYBOX_UNUSED_TEXT: Readonly<Record<string, string>> = {
  ABSENT: 'the channel gave no Buy Box price', SELF: 'the Buy Box is yours', UNKNOWN: 'the channel does not name its holder',
  EXCLUDED: 'its holder is excluded by your filter', NO_SHIPPING: 'its shipping price is unknown',
};
const anchorLine = (f: Fmt): string => {
  const [name, other] = f.get('anchorUsed') === 'BUYBOX' ? ['Buy Box', 'lowest'] : ['lowest', 'Buy Box'];
  const note = f.has('otherAnchorMinor')
    ? (f.get('otherAnchorMinor') === f.get('anchorMinor') ? ` (${other} ${f.money('otherAnchorMinor')} is the same)` : ` (lower than ${other} ${f.money('otherAnchorMinor')})`)
    : f.has('buyboxUnused') ? ` (Buy Box not used: ${BUYBOX_UNUSED_TEXT[String(f.get('buyboxUnused'))] ?? noValue})`
    : f.get('anchorSetting') === 'LOWER_OF_TWO' ? ' (no lowest offer to compare)' : '';
  return `Anchor: ${name} ${f.money('anchorMinor')}${note}`;
};

const reasons: Record<AnyReasonCode, Template> = {
  INVALID_AMOUNT: (f) => `Snapshot rejected: invalid amount in ${f.value('field')}${opt(f, 'offerRank', () => ` of offer #${f.count('offerRank')}`)}${opt(f, 'valueMinor', () => `: ${f.money('valueMinor')}`)}.`,
  CURRENCY_MISMATCH: (f) => `Snapshot rejected: ${f.value('field')} is in ${f.raw('actual')}, the offer is priced in ${f.raw('expected')}.`,
  PRICE_BASIS_MISMATCH: (f) => `Snapshot rejected: ${f.value('field')} is ${f.value('actual')}, prices of this storefront are ${f.value('expected')}.`,
  INCONSISTENT_SNAPSHOT: (f) => {
    switch (f.get('inconsistency')) {
      case 'OFFER_TOTAL_NOT_PRICE_PLUS_SHIPPING':
        return `Snapshot rejected: offer #${f.count('offerRank')} totals ${f.money('totalMinor')}, but price ${f.money('offerPriceMinor')} plus shipping ${f.money('shippingMinor')} is different.`;
      case 'MORE_OFFERS_THAN_TOP_N':
        return `Snapshot rejected: it lists ${f.count('offers')} offers although the channel promised the top ${f.count('topN')}.`;
      default:
        return `Snapshot rejected: the Buy Box ${f.money('buyboxMinor')} differs from the rank 1 offer ${f.money('rankOneMinor')}.`;
    }
  },
  SNAPSHOT_FROM_FUTURE: (f) => `Snapshot rejected: observed ${f.seconds('skewSeconds')} in the future (allowed ${f.seconds('maxSkewSeconds')}).`,
  SNAPSHOT_TOO_OLD: (f) => `Snapshot rejected: the data is ${f.seconds('ageSeconds')} old (limit ${f.seconds('maxAgeSeconds')}).`,
  OUT_OF_ORDER: (f) => `Older competitor data arrived late and was skipped: newer data from ${f.when('lastAcceptedAt')} is already in use. Your price is not affected — nothing to do.`,
  CHANNEL_HALTED: (f) => {
    const since = opt(f, 'haltedAt', () => ` since ${f.when('haltedAt')}`);
    const why = opt(f, 'haltReason', () => ` (${f.value('haltReason')})`);
    switch (f.get('stage')) {
      case 'INPUT': return `Competitor data of this storefront is halted${since}${why}; the snapshot is not used until it resumes.`;
      case 'GATE': return `Held: prices derived from competitor data are halted on this storefront${since}${why}.`;
      case 'DISPATCH': return 'Not sent: the storefront was halted for competitor-derived prices before dispatch.';
      default: return 'Refused by the database: the storefront is halted for competitor-derived prices.';
    }
  },
  CHANNEL_MASS_SHIFT: (f) => `Competitor-derived prices halted: ${f.count('sameDirection')} of ${f.count('products')} products moved ${f.value('direction')} by almost the same factor ${f.ratio('medianFactor')} within ${f.minutes('windowMinutes')} (spread ${f.ratio('spread')}) — this looks like a parsing error.`,
  UNIT_SCALE_X100: (f) => `Snapshot rejected: ${f.value('field')} ${f.money('valueMinor')} is exactly 100× the reference ${f.money('referenceMinor')} (${f.value('anchor')}) — likely a decimal-point error.`,
  UNIT_SCALE_X0_01: (f) => `Snapshot rejected: ${f.value('field')} ${f.money('valueMinor')} is exactly 1/100 of the reference ${f.money('referenceMinor')} (${f.value('anchor')}) — likely a decimal-point error.`,
  PRICE_BELOW_COST_ANCHOR: (f) => `Snapshot rejected: ${f.value('field')} ${f.money('valueMinor')} is below ${f.ratio('limit')} of the unit cost ${f.money('costMinor')} — implausible.`,
  PRICE_ABOVE_COST_ANCHOR: (f) => `Snapshot rejected: ${f.value('field')} ${f.money('valueMinor')} is more than ${f.ratio('limit')} the unit cost ${f.money('costMinor')} — implausible.`,
  SNAPSHOT_INTERNAL_OUTLIER: (f) => `Snapshot rejected: an offer at ${f.money('valueMinor')} is more than ${f.ratio('outlierFactor')} away from the median ${f.money('medianMinor')} of ${f.count('offers')} offers.`,
  CROSS_CHANNEL_MISMATCH: (f) => `Snapshot rejected: ${f.value('field')} ${f.money('valueMinor')} is ${f.ratio('ratio')} away from the same EAN on ${f.list('referenceStorefronts')} (${f.money('referenceMinor')}, limit ${f.ratio('limit')})${opt(f, 'fxRateDate', () => `, converted at the ECB rate of ${f.date('fxRateDate')}`)}.`,
  OUTSIDE_HISTORY_BAND: (f) => `Snapshot rejected: ${f.value('field')} ${f.money('valueMinor')} is outside ${f.money('bandLowMinor')}–${f.money('bandHighMinor')} seen over ${f.count('days')} days.`,
  NO_PLAUSIBILITY_ANCHOR: (f) => `Competitor data not used: we had nothing to compare it with (${f.count('competitorOffers')} competitor offers, ${f.count('historyDays')} days of price history, unit cost ${f.get('costDeclared') ? 'declared' : 'missing'}). Your price stays as it is. Add the unit cost — then competitor prices can be checked.`,
  OWN_PRICE_DEVIATION: (f) => `Warning: ${f.value('field')} ${f.money('valueMinor')} differs from our price ${f.money('ourPriceMinor')} by ${f.ratio('ratio')}; the snapshot was accepted.`,
  SELF_OFFER_DIVERGENCE: (f) => `Our offer shows ${f.money('valueMinor')} in the channel, but our price is ${f.money('ourPriceMinor')} — a divergence case was opened.`,
  INTERNAL_OUTLIER_IGNORED: (f) => `Warning: an offer at ${f.money('valueMinor')} is far from the median ${f.money('medianMinor')}, but the strategy does not use it.`,
  MARKET_SHIFT_DISPERSED: (f) => `Market event: ${f.count('sameDirection')} of ${f.count('products')} products moved ${f.value('direction')} with different factors (spread ${f.ratio('spread')}); prices keep working.`,
  MARKET_SHIFT_SINGLE_SELLER: (f) => `Market event: one seller (${f.raw('seller')}) moved the prices of ${f.count('sameDirection')} products; prices keep working.`,
  CROSS_CHANNEL_FX_UNAVAILABLE: (f) => `The same-EAN check skipped ${f.value('channel')} ${f.raw('marketplace')}: its price is in ${f.raw('currency')} and there is no ECB rate to ${f.raw('expected')} (${f.value('cause')}).`,

  FIXED_PRICE: (f) => `Fixed price of the strategy: ${f.money('targetMinor')}.`,
  MARGIN_TARGET: (f) => `Price for the target margin ${f.bp('marginBp')}: ${f.money('targetMinor')}.`,
  BUYBOX_MATCH: (f) => `Match the Buy Box ${f.money('buyboxMinor')}: ${f.money('targetMinor')}.`,
  BUYBOX_UNDERCUT: (f) => `Undercut the Buy Box ${f.money('buyboxMinor')} by ${f.money('undercutMinor')}: ${f.money('targetMinor')}.`,
  LOWEST_MATCH: (f) => `Match the lowest price ${f.get('scope') === 'MARKET' ? 'of the market' : 'among the visible offers'} ${f.money('lowestMinor')}: ${f.money('targetMinor')}.`,
  LOWEST_UNDERCUT: (f) => `Undercut the lowest price ${f.money('lowestMinor')} by ${f.money('undercutMinor')}: ${f.money('targetMinor')}.`,
  CAPPED_AT_MIN_PRICE: (f) => `Wanted ${f.money('targetMinor')}, capped at your ${f.money('minMinor')} minimum.`,
  CAPPED_AT_MAX_PRICE: (f) => `Target ${f.money('targetMinor')} is above your maximum price — capped at ${f.money('maxMinor')}.`,
  CAPPED_AT_MARGIN_FLOOR: (f) => `Target ${f.money('targetMinor')} is below your margin floor ${f.money('floorMinor')} (margin ${f.bp('minMarginBp')}) — set to the margin floor.`,
  // Шаг 102 [Р-227]: режим распродажи — пол ниже безубыточности намеренно; убыток на штуку называется суммой
  CLEARANCE_FLOOR: (f) => (f.has('lossPerUnitMinor') ? `Clearance mode: floor ${f.money('floorMinor')} is below break-even ${f.money('breakEvenMinor')} (−${f.money('lossPerUnitMinor')} per piece).` : f.has('breakEvenMinor') ? `Clearance mode: floor ${f.money('floorMinor')}, break-even ${f.money('breakEvenMinor')}.` : `Clearance mode: floor ${f.money('floorMinor')} — break-even is not computed.`),
  CAPPED_AT_CLEARANCE_FLOOR: (f) => `Target ${f.money('targetMinor')} is below your clearance floor ${f.money('floorMinor')} — set to the clearance floor.`,
  CLEARANCE_BELOW_CHANNEL_MIN: (f) => `Your clearance floor ${f.money('floorMinor')} is below the channel's own minimum ${f.money('channelMinMinor')}: prices below it are sent, as you confirmed, and the channel may deactivate this offer.`,
  RAISED_TO_FLOOR: (f) => costRaise(f) + (f.get('bound') === 'break_even'
    ? `Your price ${f.money('currentMinor')} was below break-even — raised to break-even ${f.money('floorMinor')}${raiseAfter(f)}.`
    : f.get('bound') === 'clearance'
    ? `Your price ${f.money('currentMinor')} was below your clearance floor — raised to ${f.money('floorMinor')}${raiseAfter(f)}.`
    : f.get('bound') === 'margin_floor'
    ? `Your price ${f.money('currentMinor')} was below your margin floor — raised to your margin floor ${f.money('floorMinor')}${raiseAfter(f)}${opt(f, 'minMarginBp', () => ` (margin ${f.bp('minMarginBp')})`)}.`
    : `Your price ${f.money('currentMinor')} was below your minimum price — raised to ${f.money('floorMinor')}${raiseAfter(f)}.`),
  RAISED_TOWARD_FLOOR: (f) => costRaise(f) + `Your price ${f.money('currentMinor')} is below ${floorWord(f)} ${f.money('floorMinor')} — raised one step${raiseAfter(f)}, as far as the step limit of ${f.bp('stepLimitBp')} allows; about ${f.count('stepsLeft')} more ${f.get('stepsLeft') === 1 ? 'step' : 'steps'} to the floor.`,
  ALREADY_AT_TARGET: (f) => `The price already equals the target ${f.money('targetMinor')}.`,
  WITHIN_DEADBAND: (f) => `The difference ${f.money('deltaMinor')} is below the threshold ${f.money('deadbandMinor')} — the price stays.`,
  // Р-171 (шаг 41): то же предложение уже удержано тенью — повторять его незачем
  LADDER_PACED: (f) => `Your price ${f.money('currentMinor')} is below the floor ${f.money('floorMinor')}; the next step toward it comes at ${f.when('nextStepAt')} at the earliest — one step per scheduled recompute, competitor moves do not speed it up.`,
  SHADOW_ALREADY_PROPOSED: (f) => `Nothing sent: the shadow mode already holds this very price (${f.money('heldMinor')}), so the engine does not propose it again. Prices reach your store only after sending prices is switched on.`,
  ALREADY_WINNING_BUYBOX: () => 'We already win the Buy Box — the price stays.',
  // Шаг 97 [Р-219, Р-221]: «Win the Buy Box» и держатель, которого канал не называет
  BUYBOX_WIN_TARGET: (f) => `The Buy Box costs the buyer ${f.money('winnerLandedMinor')} with shipping; ${f.money('undercutMinor')} below it${(f.get('handicapMinor') as number) > 0 ? `, ${f.money('handicapMinor')} more because the channel fulfils the winner and not you` : ''}, minus your shipping ${f.money('ownShippingMinor')}: ${f.money('targetMinor')}.`,
  CREEP_UP: (f) => `You hold the Buy Box — raised one step of ${f.bp('creepStepBp')} from ${f.money('fromMinor')} to ${f.money('toMinor')}.`,
  CREEP_STEP_BACK: (f) => `The Buy Box was lost at ${f.money('lostAtMinor')} right after a raise — back to ${f.money('backToMinor')}, the last price that held it; raises pause until ${f.when('pausedUntil')}.`,
  CAPPED_AT_CREEP_CEILING: (f) => `While raises are paused, ${f.money('ceilingMinor')} — the price at which the Buy Box was lost — is the ceiling: the target ${f.money('targetMinor')} is kept below it.`,
  BUYBOX_HOLDER_UNKNOWN: (f) => `This channel does not say who holds the Buy Box. Your price ${f.money('currentMinor')} equals the Buy Box price ${f.money('buyboxMinor')}, so the Buy Box may be yours — undercutting it would chase your own price down; the price stays.`,
  BUYBOX_HOLDER_REQUIRED: (f) => `${f.get('buyboxHolder') === 'NO_MAJORITY' ? 'No seller has more than half of the views, so nobody counts as the Buy Box holder.' : 'This channel did not say who holds the Buy Box.'} Your strategy follows a named holder, so the price stays.`,
  // Шаг 101 [Р-226]: ориентир, фильтр и «никого после фильтра»
  ANCHOR_UNDERCUT: (f) => `${anchorLine(f)}; ${(f.get('undercutMinor') as number) > 0 ? `${f.money('undercutMinor')} below it` : 'matched'}${(f.get('handicapMinor') as number) > 0 ? `, ${f.money('handicapMinor')} more because the channel fulfills that offer and not you` : ''}${(f.get('ownShippingMinor') as number) > 0 ? `, minus your shipping ${f.money('ownShippingMinor')}` : ''}: ${f.money('targetMinor')}.`,
  COMPETITORS_FILTERED: (f) => `Compete with: ${competeWithText(f)} — considered ${f.count('offersConsidered')} of ${f.count('offersTotal')} ${f.get('offersTotal') === 1 ? 'offer' : 'offers'}${(f.get('offersUnknown') as number) > 0 ? `; ${f.count('offersUnknown')} excluded: fulfillment unknown` : ''}.`,
  NO_ELIGIBLE_COMPETITORS: (f) => `Compete with: ${competeWithText(f)} — ${f.get('buyboxHolder') === 'EXCLUDED' ? 'the Buy Box holder is excluded by your filter, and this strategy follows the Buy Box only'
    : f.get('buyboxHolder') === 'UNKNOWN' ? 'the channel does not name the fulfillment of the Buy Box holder, and this strategy follows the Buy Box only'
    : `no competitor passes your filter (${f.count('offersTotal')} ${f.get('offersTotal') === 1 ? 'offer' : 'offers'}${(f.get('offersUnknown') as number) > 0 ? `, ${f.count('offersUnknown')} of them with fulfillment unknown` : ''})`}. The price stays: your filter is kept, not widened to all competitors.`,
  CREEP_PACED: (f) => `You hold the Buy Box at ${f.money('currentMinor')}; the next raise comes at ${f.when('nextStepAt')} at the earliest — one step per scheduled recompute.`,
  CREEP_PAUSED: (f) => `You hold the Buy Box at ${f.money('currentMinor')}; raises are paused until ${f.when('pausedUntil')} after the Buy Box was lost on a raise.`,
  CREEP_AT_MAX: (f) => `You hold the Buy Box at ${f.money('currentMinor')}, your maximum price ${f.money('maxMinor')} — no raise.`,
  NO_COMPETITOR_OFFERS: () => 'No competitor offers — nothing to follow.',
  TARGET_OUTSIDE_BOUNDS_HOLD: (f) => `Target ${f.money('targetMinor')} is outside ${f.money('minMinor')}–${f.money('maxMinor')}; the strategy is set to keep the price.`,
  CHANNEL_BOUNDS_HOLD: (f) => (f.get('side') === 'MAX'
    ? `Price ${f.money('targetMinor')} is above the channel's own maximum ${f.money('channelMaxMinor')} — the channel would deactivate this offer, so the price was not sent.`
    : `Price ${f.money('targetMinor')} is below the channel's own minimum ${f.money('channelMinMinor')} — the channel would deactivate this offer, so the price was not sent.`),
  COMPETITOR_REQUIREMENT_NOT_MET: (f) => `Strategy not evaluated: the channel data does not provide ${f.list('unmet')}${opt(f, 'requiredCompleteness', () => ` (needs ${f.value('requiredCompleteness')}${opt(f, 'requiredN', () => ` ${f.count('requiredN')}`)}, got ${f.has('actualCompleteness') ? f.value('actualCompleteness') : noValue}${opt(f, 'actualN', () => ` ${f.count('actualN')}`)})`)}${opt(f, 'ageSeconds', () => `; data age ${f.seconds('ageSeconds')}${opt(f, 'maxStalenessSeconds', () => `, limit ${f.seconds('maxStalenessSeconds')}`)}`)}.`,
  COST_INPUTS_MISSING: (f) => `Strategy not evaluated: ${f.value('missing')} is missing.`,
  MARGIN_UNATTAINABLE: (f) => `The target margin ${f.bp('marginBp')} cannot be reached: fee ${f.bp('feeRateBp')}, fixed fee ${f.money('fixedFeeMinor')}, unit cost ${f.money('unitCostMinor')}${opt(f, 'vatRateBp', () => `, VAT ${f.bp('vatRateBp')}`)}.`,
  BOUNDS_INVALID: (f) => `Strategy not evaluated: the bounds ${f.money('minMinor')}–${f.money('maxMinor')} are invalid.`,
  ENGINE_CURRENCY_MISMATCH: (f) => `Strategy not evaluated: ${f.value('source')} is in ${f.raw('actual')}, the offer in ${f.raw('expected')}.`,
  INVALID_STRATEGY_PARAMS: (f) => `Strategy not evaluated: the setting ${f.value('param')}${opt(f, 'settingMinor', () => ` ${f.money('settingMinor')}`)}${opt(f, 'settingBp', () => ` ${f.bp('settingBp')}`)} must be ${f.value('allowed')}.`,

  // Р-208: ступень лестницы ниже пола — одобрена как шаг к полу, а не «в границах»
  APPROVED: (f) => (Number(f.get('finalMinor')) < Number(f.get('floorMinor'))
    ? `Step to ${f.money('finalMinor')} toward the floor ${f.money('floorMinor')} approved; the price is still below the floor.`
    : `Price ${f.money('finalMinor')} approved within ${f.money('floorMinor')}–${f.money('ceilingMinor')}.`),
  NO_CHANGE: () => 'No price change — the decision is recorded without sending.',
  BELOW_MIN_PRICE: (f) => f.get('floor') === 'CLEARANCE' ? `Rejected: ${f.money('proposedMinor')} is below your clearance floor ${f.money('minMinor')}${deviation(f)}.` : `Rejected: ${f.money('proposedMinor')} is below your minimum price ${f.money('minMinor')}${deviation(f)}.`,
  BELOW_MARGIN_FLOOR: (f) => `Rejected: ${f.money('proposedMinor')} is below the minimum-margin floor ${f.money('floorMinor')}${opt(f, 'minMarginBp', () => ` (margin ${f.bp('minMarginBp')})`)}${deviation(f)}.`,
  ABOVE_MAX_PRICE: (f) => `Rejected: ${f.money('proposedMinor')} is above your maximum price ${f.money('maxMinor')}${deviation(f)}.`,
  // Шаг 102 [Р-227]: пол выше потолка — законное состояние; квитанция говорит, что цены заморожены и что сделать
  BOUND_UNRESOLVABLE: (f) => f.get('cause') === 'MARGIN_FLOOR_ABOVE_MAX_PRICE'
    ? `Rejected: ${f.value('bound')} is above your maximum price${opt(f, 'minMarginBp', () => ` (minimum margin ${f.bp('minMarginBp')})`)} — no price fits, so prices are frozen. Raise the maximum price or enable clearance. Nothing is sent.`
    : `Rejected: ${f.value('bound')} cannot be computed — ${f.value('cause')}${opt(f, 'boundCurrency', () => ` (bound ${f.raw('boundCurrency')} ${f.value('boundBasis')}, offer ${f.raw('scopeCurrency')} ${f.value('scopeBasis')})`)}${opt(f, 'minMarginBp', () => ` (minimum margin ${f.bp('minMarginBp')})`)}. Nothing is sent.`,
  STEP_LIMIT: (f) => `Held: the change from ${f.money('currentMinor')} to ${f.money('proposedMinor')} is ${f.bp('stepBp')}, the allowed step is ${f.bp('limitBp')}.`,
  CHANGE_RATE_LIMIT: (f) => `Held: already ${f.count('changes')} changes in the last hour, the limit is ${f.count('limit')}.`,
  INTENT_EXPIRED: (f) => `Rejected: the proposed price waited ${f.seconds('waitedSeconds')} and expired at ${f.when('expiresAt')}.`,
  INTENT_INVALID: (f) => `Rejected: internal error — ${f.value('problem')}.`,
  SCOPE_NOT_ACTIVE: (f) => `Held: the offer is ${f.value('status')} with pricing mode ${f.value('mode')}${opt(f, 'blockedByErrorCode', () => ` since ${f.when('blockedSince')} because of ${f.value('blockedByErrorCode')}`)}${opt(f, 'action', () => `. ${f.value('action')}`)}.`,
  PRICING_STOPPED: (f) => {
    switch (f.get('stage')) {
      case 'GATE': return `Held: pricing is stopped for ${f.value('scope')} since ${f.when('stoppedAt')} — no price changes at all until a person resumes it.`;
      case 'DISPATCH': return 'Not sent: pricing was stopped by a person before dispatch.';
      default: return 'Refused by the database: pricing is stopped by a person.';
    }
  },
  INTERNAL_BOUND_VIOLATION: (f) => `Rejected: internal error — ${f.value('check')} found ${f.money('amountMinor')} outside ${f.money('floorMinor')}–${f.money('ceilingMinor')}; an alert was raised.`,

  // Р-131 (step 27): the requirement is shown when the seller tries to enable the strategy, not as silently missing decisions
  COST_REQUIRED: (f) => `Repricing not enabled: without the declared unit cost there is nothing to check competitor prices against${opt(f, 'cause', () => ` — ${f.value('cause')}`)}; enter the unit cost.`,
  MIN_PRICE_MISSING: () => 'Repricing not enabled: your minimum price is not set.',
  MAX_PRICE_MISSING: () => 'Repricing not enabled: your maximum price is not set.',
  BOUNDS_INVERTED: (f) => `Repricing not enabled: your minimum price ${f.money('minMinor')} is above your maximum price ${f.money('maxMinor')}.`,
  BOUND_CURRENCY_MISMATCH: (f) => `Repricing not enabled: ${f.value('bound')} is ${f.has('cause') ? f.value('cause') : 'inconsistent'}${opt(f, 'boundCurrency', () => ` (${f.raw('boundCurrency')} ${f.has('boundBasis') ? f.value('boundBasis') : ''})`)}; the offer is ${f.raw('scopeCurrency')} ${f.value('scopeBasis')}.`,
  SCOPE_NOT_ENGINE: () => 'Repricing is off for this offer.',
  NO_SCOPE_FOR_PRODUCT: () => 'The snapshot does not belong to any of our offers with repricing.',
  WRITE_BLOCKED_BY_BOUND_RECHECK: (f) => f.get('violated') === 'FLOOR_UNRESOLVABLE'
    ? `Not sent: at dispatch the floor could not be computed again — ${f.value('cause')}.`
    : `Not sent: at dispatch ${f.money('amountMinor')} is ${f.get('violated') === 'FLOOR' ? `below the floor ${f.money('floorMinor')}${opt(f, 'marginFloorMinor', () => ` (margin floor ${f.money('marginFloorMinor')} at minimum margin ${f.bp('minMarginBp')}, recomputed from current cost, fee, rate and VAT)`)}` : `above the ceiling ${f.money('ceilingMinor')}`}.`,
  WRITE_NOT_ACCEPTED_BY_CHANNEL: (f) => `The channel refused the price: ${f.value('status')}${opt(f, 'httpStatus', () => ` (HTTP ${f.raw('httpStatus')})`)}${opt(f, 'channelCode', () => `, channel code ${f.raw('channelCode')}`)}.`,
  BOUNDS_VERSION_CHANGED: (f) => `${f.has('changed') ? f.list('changed') : 'The decision context'} changed while the decision was being made (attempt ${f.count('attempt')})${f.get('oldMinMinor') !== f.get('newMinMinor') && f.has('newMinMinor') ? ` — your minimum price ${f.money('oldMinMinor')} → ${f.money('newMinMinor')}` : ''}${f.get('oldMaxMinor') !== f.get('newMaxMinor') && f.has('newMaxMinor') ? ` — your maximum price ${f.money('oldMaxMinor')} → ${f.money('newMaxMinor')}` : ''}; the price was recalculated.`,
  DIVERGENCE_CASE_OPENED: (f) => `Divergence case opened: the channel shows ${f.money('observedMinor')}, we expect ${f.money('expectedMinor')}.`,
  HALT_AUTO_RELEASED: (f) => `The halt was released automatically: a fresh sample of ${f.count('sampleSize')} products passed.`,
  HALT_REVIEW_FAILED: (f) => `The halt stays: a sample of ${f.count('sampleSize')} products had ${f.count('failed')} failures${opt(f, 'nextReviewAt', () => `; next check ${f.when('nextReviewAt')}`)}.`,
  HALT_MANUALLY_RELEASED: (f) => `The halt was released manually${opt(f, 'note', () => `: “${f.raw('note')}”`)}.`,
  MARGIN_WITHOUT_COST: (f) => {
    const needs = String(f.get('requiredBy') ?? '').split(',').filter(Boolean).map((r) => (r === 'STRATEGY' ? `the ${f.value('strategyType')} strategy` : `the minimum margin ${f.bp('minMarginBp')}`));
    return `Warning: ${needs.join(' and ')} ${needs.length > 1 ? 'need' : 'needs'} the unit cost, but ${f.value('cause')}. Every price would be rejected until it is available.`;
  },
  STRATEGY_MISSING: () => 'Repricing not enabled: the offer has no strategy.',

  WRITE_SUPERSEDED_BY_NEWER_VERSION: (f) => `Not sent: a newer price (version ${f.count('newerVersion')}) replaced it before dispatch.`,
  WRITE_RETRIES_EXHAUSTED: (f) => `Not sent: the channel failed ${f.count('attempts')} times (${f.value('code')}); an alert was raised.`,
  WRITE_PRICING_MODE_CHANGED: (f) => `Not sent: the pricing mode changed to ${f.value('mode')}.`,
  WRITE_EDIT_BUDGET_EXHAUSTED: (f) => `Not sent: the daily edit budget is used up${f.has('used') && f.has('limit') ? ` (${f.count('used')} of ${f.count('limit')})` : ''}${opt(f, 'budgetDay', () => ` for ${f.date('budgetDay')}`)}${opt(f, 'timeZone', () => ` (${f.raw('timeZone')})`)}${opt(f, 'resetsAt', () => `; it renews at ${f.when('resetsAt')}`)}.`,
  // Р-169 (шаг 41): аккаунт ушёл в тень, пока запись была в полёте — повтор в канал не идёт
  WRITE_HELD_IN_SHADOW: (f) => `Shadow mode: prices are calculated, not sent. Start sending in Shadow mode.`,
  // Шаг 119 (P0-09): QA — база закрыта для боевых записей
  WRITE_LIVE_WRITES_FORBIDDEN: () => `Not sent: this environment never sends anything to a channel — live writes are switched off on its database. The decision is kept; nothing reached the store.`,
  WRITE_SUPERSEDED_BY_STOP: (f) => {
    const before = f.get('stopKind') === 'CHANNEL_DISTRUST' ? 'all prices of this channel were held, and the hold has since been released'
      : f.get('stopKind') === 'PRICING_HALT' ? 'competitor-derived prices were halted, and the halt has since been released'
        : 'a person stopped pricing, and the stop has since been lifted';
    return `Not sent: this price was decided before ${before}. A price decided before a stop never reaches your store after it — the price is decided again from current data.`;
  },
  QUANTITY_WRITES_REVOKED: (f) => `Not sent: stock updates for the channel account ${f.raw('channelAccountId')} were revoked, so no stock is sent to your store. Stock sync switches on again only after a new confirmation that no other tool manages stock there.`,
  STOCK_FIGURE_MISSING: () => `Not sent: no active stock source gives a figure for this product, so no quantity goes to your store — not even 0. It is sent once the source names a number; 0 counts as a number.`,
  WRITE_BUDGET_DAY_UNCONFIRMED: (f) => `Not sent: the retry needs the edit budget of the current day, but the day boundary of storefront ${f.raw('marketplace')} is not confirmed. This update was dropped; a new price decision is possible once the storefront time zone is confirmed.`,
  CHANNEL_DISTRUSTED: (f) => `All prices held (${f.value('stage')}): we do not trust how the channel applies our prices${opt(f, 'distrustReason', () => ` — ${f.value('distrustReason')}`)}${opt(f, 'detectedAt', () => ` since ${f.when('detectedAt')}`)}. A fixed or margin price would take the same broken path. Only a person can release this.`,
  CHANNEL_PRICE_BASIS_MISMATCH: (f) => `All prices on storefront ${f.raw('marketplace')} halted: we sent ${f.money('sentMinor')}, buyers see ${f.money('observedMinor')} — exactly the VAT rate ${f.bp('vatRateBp')} ${f.value('basisError')}. The channel uses a different price basis than ours; every further price would be wrong by the same share. Check the price settings of the channel account and release the distrust manually.`,
  WRITE_QUEUED_BEHIND_IN_FLIGHT: () => 'Queued: the channel has not answered the previous update yet; this one is sent next.',
  WRITE_RETRY_SCHEDULED: (f) => `Temporary channel error (${f.value('code')}); attempt ${f.count('attempt')} after ${f.when('at')}.`,
  WRITE_OUTCOME_RECONCILED: (f) => `The outcome was unknown; reading back showed the price was ${f.value('result')}.`,
  WRITE_SCOPE_BLOCKED: (f) => `The offer is blocked: ${f.value('code')}. ${f.value('action')}.`,
};

const notes: Record<SanityNoteCode, Template> = {
  COST_NOT_DECLARED: () => 'unit cost is not declared',
  TOO_FEW_COMPETITOR_OFFERS: (f) => `${f.count('offers')} competitor offers, at least ${f.count('minOffers')} needed`,
  HISTORY_TOO_SHORT: (f) => `${f.count('days')} days of history, at least ${f.count('minHistoryDays')} needed`,
  HISTORY_AVAILABLE: (f) => `${f.count('days')} days of history`,
  NO_SCALE_REFERENCE: () => 'nothing to compare the scale with',
  SINGLE_SELLER_MARKET_EVENT: (f) => `one seller (${f.raw('seller')}) moved — market event`,
  DISPERSED_MARKET_EVENT: (f) => `different factors (spread ${f.ratio('spread')} above ${f.ratio('maxSpread')}) — market event`,
  SHIFT_BELOW_SHARE: (f) => `${f.count('sameDirection')} of ${f.count('products')} products moved, a halt needs ${f.count('minProducts')} and ${f.ratio('share')} of them`,
  SMALL_MOVE: (f) => `small move (below ${f.ratio('minFactor')})`,
  NO_PREVIOUS_SNAPSHOT: () => 'no previous snapshot',
  REFERENCES_CONVERTED_AT_ECB: (f) => `references converted ${f.raw('fxFrom')}→${f.raw('currency')} at the ECB rate of ${f.date('fxRateDate')}`,
  REFERENCES_WITHOUT_ECB_RATE: () => 'references in another currency without an ECB rate',
  NO_FRESH_CROSS_CHANNEL_REFERENCE: (f) => `no reference for the same EAN on another channel younger than ${f.seconds('maxAgeSeconds')}`,
};

/**
 * Шаг 68 (K11): заголовки заметок проверок входов. Без них «почему эта цена» показывал коды (`SMALL_MOVE`,
 * `NO_FRESH_CROSS_CHANNEL_REFERENCE`) вместо названия проверки
 */
const noteTitles: Record<SanityNoteCode, string> = {
  COST_NOT_DECLARED: 'Unit cost not declared',
  TOO_FEW_COMPETITOR_OFFERS: 'Too few competitor offers',
  HISTORY_TOO_SHORT: 'Price history too short',
  HISTORY_AVAILABLE: 'Price history available',
  NO_SCALE_REFERENCE: 'Nothing to check the scale against',
  SINGLE_SELLER_MARKET_EVENT: 'One seller moved',
  DISPERSED_MARKET_EVENT: 'The market moved unevenly',
  SHIFT_BELOW_SHARE: 'Too few products moved for a halt',
  SMALL_MOVE: 'Small move',
  NO_PREVIOUS_SNAPSHOT: 'No previous snapshot',
  REFERENCES_CONVERTED_AT_ECB: 'References converted at the ECB rate',
  REFERENCES_WITHOUT_ECB_RATE: 'References without an ECB rate',
  NO_FRESH_CROSS_CHANNEL_REFERENCE: 'No recent price on another channel',
};

/**
 * Шаг 68 (K11): причина стратегии, у которой суммы конкурента в объяснении уже не хранятся [Р-85]. Горячее намерение держит их
 * 3 дня, и «почему эта цена» берёт суммы оттуда; у решения старше — этот текст вместо заглушки на месте каждой суммы
 */
const keptNote = 'The decision keeps amounts taken from competitor prices for 3 days, so they are no longer shown; the full snapshot is linked in the snapshot step.';
/** Подрез — параметр стратегии: известен, пока его версия в справочнике (18 месяцев после замены, Р-91) */
const step = (f: Fmt) => (typeof f.get('undercutMinor') === 'number' ? f.money('undercutMinor') : 'the strategy step');
const reasonsWithoutChannel: Partial<Record<AnyReasonCode | SanityNoteCode, Template>> = {
  // Ревью шага 68, находка 4: суммы из цены конкурента решение держит 3 суток [Р-28]; сам снимок — 18 месяцев по ссылке шага снимка
  BUYBOX_MATCH: () => `Matched the Buy Box price seen at that moment. ${keptNote}`,
  BUYBOX_UNDERCUT: (f) => `Undercut the Buy Box price seen at that moment by ${step(f)}. ${keptNote}`,
  LOWEST_MATCH: (f) => `Matched the lowest price ${f.get('scope') === 'MARKET' ? 'of the market' : 'among the visible offers'} seen at that moment. ${keptNote}`,
  LOWEST_UNDERCUT: (f) => `Undercut the lowest price seen at that moment by ${step(f)}. ${keptNote}`,
  // Шаг 97: цель «Win the Buy Box» и цена, на которой Buy Box ушёл, выведены из данных канала [Р-85]
  BUYBOX_WIN_TARGET: (f) => `Went below the landed price of the Buy Box winner seen at that moment by ${step(f)}. ${keptNote}`,
  CREEP_STEP_BACK: (f) => `The Buy Box was lost right after a raise — back to ${f.money('backToMinor')}, the last price that held it; raises paused until ${f.when('pausedUntil')}.`,
  CAPPED_AT_CREEP_CEILING: () => 'While raises were paused, the target was kept below the price at which the Buy Box was lost.',
  BUYBOX_HOLDER_UNKNOWN: (f) => `This channel does not say who holds the Buy Box; your price ${f.money('currentMinor')} equalled the Buy Box price, so it may have been yours — the price stayed.`,
  BUYBOX_HOLDER_REQUIRED: () => 'No single Buy Box holder was named, so your strategy, which follows a named holder, kept the price.',
  // Шаг 101 [Р-226]: цены, число предложений, ориентир и фильтр — не вечные (ориентир и фильтр живут 18 месяцев рядом с подрезом)
  ANCHOR_UNDERCUT: (f) => `Went below the anchor of your strategy seen at that moment by ${step(f)}. ${keptNote}`,
  COMPETITORS_FILTERED: () => `Only competitors that passed your fulfillment filter were considered. ${keptNote}`,
  NO_ELIGIBLE_COMPETITORS: () => 'No competitor passed your fulfillment filter, so the price stayed; the filter was not widened to all competitors.',
  /**
   * Заметки и предупреждения проверки входов: их числа (сколько предложений, дней истории, какой продавец) — данные канала, и их нет ни
   * в вечном объяснении, ни в горячем намерении. Текст называет правило и его порог, а не пустое место
   */
  TOO_FEW_COMPETITOR_OFFERS: (f) => `fewer competitor offers than the ${f.count('minOffers')} needed`,
  HISTORY_TOO_SHORT: (f) => `less price history than the ${f.count('minHistoryDays')} days needed`,
  HISTORY_AVAILABLE: () => 'enough price history to check against',
  SINGLE_SELLER_MARKET_EVENT: () => 'one seller moved — market event',
  DISPERSED_MARKET_EVENT: (f) => `different factors (spread above ${f.ratio('maxSpread')}) — market event`,
  SHIFT_BELOW_SHARE: (f) => `fewer products moved than a halt needs (${f.count('minProducts')} and ${f.ratio('share')} of them)`,
  NO_PLAUSIBILITY_ANCHOR: (f) => `Competitor data not used: we had nothing to compare it with (unit cost ${f.get('costDeclared') ? 'declared' : 'missing'}). Your price stayed as it was. Add the unit cost — then competitor prices can be checked.`,
  OWN_PRICE_DEVIATION: (f) => `Warning: ${f.value('field')} differed from our price ${f.money('ourPriceMinor')} by more than ${f.ratio('limit')}; the snapshot was accepted.`,
  SELF_OFFER_DIVERGENCE: (f) => `Our offer showed a different price in the channel than our price ${f.money('ourPriceMinor')} — a divergence case was opened.`,
  INTERNAL_OUTLIER_IGNORED: () => 'Warning: one offer was far from the median of the snapshot, but the strategy does not use it.',
  MARKET_SHIFT_DISPERSED: () => 'Market event: products moved with different factors; prices keep working.',
  MARKET_SHIFT_SINGLE_SELLER: () => 'Market event: one seller moved the prices of several products; prices keep working.',
  // Цель стратегии выведена из цены конкурента [Р-85]: граница и решение — наши, их сумма остаётся
  CAPPED_AT_MIN_PRICE: (f) => `The target from competitor prices was below your minimum price — capped at ${f.money('minMinor')}.`,
  CAPPED_AT_MAX_PRICE: (f) => `The target from competitor prices was above your maximum price — capped at ${f.money('maxMinor')}.`,
  CAPPED_AT_MARGIN_FLOOR: (f) => `The target from competitor prices was below your margin floor — set to the margin floor ${f.money('floorMinor')} (margin ${f.bp('minMarginBp')}).`,
  CAPPED_AT_CLEARANCE_FLOOR: (f) => `The target from competitor prices was below your clearance floor — set to the clearance floor ${f.money('floorMinor')}.`,
  CLEARANCE_BELOW_CHANNEL_MIN: (f) => `Your clearance floor ${f.money('floorMinor')} was below the channel's own minimum: prices below it were sent, as you confirmed, and the channel could deactivate this offer. Amounts from the channel are kept with the decision for 3 days, so the minimum is no longer shown.`,
  ALREADY_AT_TARGET: () => 'The price already equalled the target.',
  WITHIN_DEADBAND: (f) => `The difference to the target was below the threshold ${f.money('deadbandMinor')} — the price stays.`,
  TARGET_OUTSIDE_BOUNDS_HOLD: (f) => `The target was outside ${f.money('minMinor')}–${f.money('maxMinor')}; the strategy is set to keep the price.`,
  CHANNEL_BOUNDS_HOLD: (f) => `The price was ${f.get('side') === 'MAX' ? 'above the channel\'s own maximum' : 'below the channel\'s own minimum'} — the channel would deactivate this offer, so it was not sent. Amounts from the channel are kept with the decision for 3 days, so they are no longer shown.`,
  COMPETITOR_REQUIREMENT_NOT_MET: () => 'Strategy not evaluated: the channel data did not give what the strategy needs.',
  ENGINE_CURRENCY_MISMATCH: (f) => `Strategy not evaluated: ${f.value('source')} was in another currency than the offer (${f.raw('expected')}).`,
  DIVERGENCE_CASE_OPENED: (f) => `Divergence case opened: the channel showed another price than the ${f.money('expectedMinor')} we expect.`,
  // Отказ Gate у цены из данных конкурента: предложенная цена и отклонение выведены из цены конкурента [Р-85]; граница — наша
  BELOW_MIN_PRICE: (f) => f.get('floor') === 'CLEARANCE' ? `Rejected: the proposed price was below your clearance floor ${f.money('minMinor')}.` : `Rejected: the proposed price was below your minimum price ${f.money('minMinor')}.`,
  BELOW_MARGIN_FLOOR: (f) => `Rejected: the proposed price was below the minimum-margin floor ${f.money('floorMinor')}${opt(f, 'minMarginBp', () => ` (margin ${f.bp('minMarginBp')})`)}.`,
  ABOVE_MAX_PRICE: (f) => `Rejected: the proposed price was above your maximum price ${f.money('maxMinor')}.`,
  STEP_LIMIT: (f) => `Held: the change from ${f.money('currentMinor')} was larger than the allowed step ${f.bp('limitBp')}.`,
  INTERNAL_BOUND_VIOLATION: (f) => `Rejected: internal error — ${f.value('check')} found the price outside ${f.money('floorMinor')}–${f.money('ceilingMinor')}; an alert was raised.`,
};

const values: Record<ValueKey, string> = {
  SELLER_DECLARED: 'declared by the seller', FEE_SCHEDULE: 'fee schedule', CHANNEL_API: 'from the channel', CALIBRATED: 'calibrated from payouts',
  buybox: 'the Buy Box', lowest: 'the lowest competitor price', suggested: 'the channel suggestion',
  BUYBOX_PRICE: 'the Buy Box price', SUGGESTED_PRICE: 'the channel suggestion', OFFER_PRICE: 'an offer price', OFFER_SHIPPING: 'an offer shipping price', OFFER_TOTAL: 'an offer total', OBSERVED_AT: 'the observation time',
  GROSS: 'gross (VAT included)', NET: 'net (sales tax added at checkout)',
  OFFER_TOTAL_NOT_PRICE_PLUS_SHIPPING: 'offer total differs from price plus shipping', MORE_OFFERS_THAN_TOP_N: 'more offers than promised', BUYBOX_NOT_RANK_ONE_PRICE: 'Buy Box differs from rank 1',
  INPUT: 'data checks', GATE: 'safety checks', DISPATCH: 'dispatch', DATABASE: 'database',
  CHANNEL_MASS_SHIFT: 'mass price shift', UP: 'up', DOWN: 'down',
  PRICE_BASIS_MISMATCH: 'wrong price basis', TAX_ADDED: 'added on top', TAX_REMOVED: 'taken out',
  COST: 'unit cost', INTERNAL: 'other offers in the snapshot', CROSS_CHANNEL: 'the same EAN on another channel', HISTORY: 'price history', LAST_ACCEPTED: 'the last accepted snapshot',
  KAUFLAND: 'Kaufland', AMAZON: 'Amazon', EBAY: 'eBay', OTTO: 'Otto', WALMART: 'Walmart', UNKNOWN_CHANNEL: 'unknown channel',
  FX_RATE_UNAVAILABLE: 'no ECB rate', FX_RATE_STALE: 'the ECB rate is outdated', UNSUPPORTED_CURRENCY: 'the currency is not supported', INVALID_INPUT: 'the cost data is invalid',
  FIXED: 'fixed price', TARGET_MARGIN: 'target margin', MATCH_BUYBOX: 'follow the Buy Box', BEAT_LOWEST: 'beat the lowest price', POSITION: 'position', WIN_BUYBOX: 'win the Buy Box',
  VISIBLE_TOP_N: 'visible offers', MARKET: 'whole market',
  NO_COMPETITOR_SOURCE: 'no competitor data source on this channel', NO_SNAPSHOT: 'a competitor snapshot', COMPLETENESS: 'a complete offer list', BUYBOX_WINNER: 'the Buy Box winner', OWN_RANK: 'our rank', SHIPPING: 'competitor shipping prices',
  CONDITION: 'the product condition', STALENESS: 'fresh data', OWN_SHIPPING: 'our shipping price', FULFILMENT: 'who fulfills each competitor offer (needed by the Compete with filter)',
  TOP_N: 'top offers', CHEAPEST_ONLY: 'cheapest prices only', FULL: 'all offers',
  COST_PROFILE: 'the unit cost', VAT_RATE: 'the product VAT rate', SNAPSHOT: 'competitor data',
  deadbandMinor: 'threshold', priceMinor: 'fixed price', targetMarginBp: 'target margin', undercutMinor: 'undercut', fulfillmentHandicapMinor: 'fulfilment handicap', creepStepBp: 'raise step', MERCHANT: 'the seller',
  POSITIVE: 'positive', NON_NEGATIVE: 'zero or more', MARGIN_BELOW_100_PERCENT: 'below 100% including fees',
  min: 'your minimum price', max: 'your maximum price', margin_floor: 'the minimum-margin floor', both: 'the price bounds', break_even: 'the break-even price',
  MISSING: 'not set', CURRENCY_MISMATCH: 'in another currency', BASIS_MISMATCH: 'on another price basis', INVALID_AMOUNT: 'an invalid amount',
  MIN_ABOVE_MAX: 'your minimum price is above your maximum price', COST_PROFILE_MISSING: 'the unit cost is not set', COST_CURRENCY_MISMATCH: 'the unit cost is in another currency',
  VAT_UNKNOWN: 'the product VAT rate is not set', UNATTAINABLE: 'unattainable with the current fees', MARGIN_FLOOR_ABOVE_MAX_PRICE: 'the minimum-margin price is above your maximum price',
  WRITE_SCOPE_MISMATCH: 'the proposal belongs to another offer', CURRENCY_OR_BASIS_MISMATCH: 'currency or price basis differ', NON_POSITIVE_AMOUNT: 'the amount is not positive',
  ACTIVE: 'active', HELD: 'held', CONTESTED: 'contested', BLOCKED: 'blocked', RETIRED: 'retired',
  OFF: 'off', ENGINE: 'automatic', KAUFLAND_SMART_PRICING: 'Kaufland Smart Pricing',
  TENANT: 'the whole workspace', CHANNEL_ACCOUNT: 'a channel account', STOREFRONT: 'a storefront',
  CURRENT_WITHIN_BOUNDS: 'the current-price check', FINAL_RECHECK: 'the final recheck', FLOOR: 'floor', FLOOR_UNRESOLVABLE: 'floor not computable', CEILING: 'ceiling',
  OUTCOME_UNRESOLVED: 'outcome of the update could not be read back', RATE_LIMITED: 'rate limit of the channel', CHANNEL_UNAVAILABLE: 'channel unavailable', TIMEOUT: 'channel timeout', NETWORK: 'network error',
  AUTH_INVALID: 'invalid credentials', AUTH_EXPIRED: 'expired credentials', ACCOUNT_INACTIVE: 'inactive channel account', FORBIDDEN: 'action forbidden by the channel',
  VALIDATION: 'value refused by the channel', NOT_FOUND: 'offer not found in the channel', DUPLICATE_ACTION: 'duplicate action', STALE_VERSION: 'outdated version of the update',
  CHANNEL_REPRICER_ACTIVE: 'the channel\'s own automated pricing is active for this offer', CHANNEL_BOUNDS_PRESENT: 'the offer has price bounds set in the channel',
  RESPONSE_MISMATCH: 'the channel answered about a different offer or storefront than we asked for: the answer was not used',
  TELL_PLATFORM_TEAM: 'Tell us: the channel answered about a different offer than we asked for — the cause is on the channel side or in our check, and the support of the channel cannot fix it',
  DISABLE_CHANNEL_REPRICER: 'Remove the automated pricing rule from the offer in the channel (our engine does not work while it is set)', REMOVE_CHANNEL_BOUNDS: 'Remove the minimum and maximum price set in the channel: their values were not read, so they cannot be checked against your floor and maximum price',
  ACTION_NOT_ALLOWED: 'action not allowed by the channel', PRECONDITION_FAILED: 'channel precondition not met', EDIT_BUDGET_EXHAUSTED: 'edit budget used up',
  OFFER_NOT_LIVE: 'offer not live', POLICY_VIOLATION: 'channel policy violation', TENANT_MISMATCH: 'the account belongs to another workspace', SIGNATURE_INVALID: 'invalid signature',
  UNSUPPORTED: 'not supported by the channel', UNKNOWN: 'unknown error', MAX_ATTEMPTS: 'maximum attempts', NOT_APPLIED: 'not applied',
  SCOPE_HELD: 'offer held', SCOPE_CONTESTED: 'offer contested', SCOPE_BLOCKED: 'offer blocked', SCOPE_RETIRED: 'offer retired',
  TRANSIENT: 'temporary', PERMANENT: 'permanent', REQUIRES_HUMAN: 'needs a person',
  MIN_PRICE: 'your minimum price', MAX_PRICE: 'your maximum price', CHANNEL_HALT: 'the storefront halt', CHANNEL_DISTRUST: 'the distrust of the channel', PRICING_STOP: 'the pricing stop', CLEARANCE: 'clearance mode',
  APPLIED: 'applied',
  RECONNECT_ACCOUNT: 'Reconnect the channel account', CHECK_ACCOUNT_STATUS: 'Check the channel account status', CHECK_LISTING: 'Check the offer in the channel',
  REVIEW_CHANNEL_POLICY: 'Review the channel policy notice', CONTACT_CHANNEL_SUPPORT: 'Contact the channel support', REVIEW_OFFER_STATUS: 'Review the offer status',
  FEE_ESTIMATE_MISSING: 'the channel fee estimate is missing', VAT_RATE_MISSING: 'the product VAT rate is not set',
  CHANNEL: 'the channel',
  OWNER: 'Owner', MANAGER: 'Manager', ADMIN: 'Admin', OPERATOR: 'Operator', PRICING_MANAGER: 'Pricing manager', INVENTORY_MANAGER: 'Inventory manager', GUEST: 'Demo guest',
  STRATEGY: 'the strategy', MIN_MARGIN: 'the minimum margin',
  VAT_INCLUDED: 'VAT included in the price (EU)', SALES_TAX_EXCLUDED: 'sales tax added at checkout (US)',
};

const limits: Record<LimitCode, string> = {
  SELLER_NAME_NOT_IN_CHANNEL_DATA: 'The channel identifies competitors only by an internal seller reference; their names are not in the data we receive.',
  CHANNEL_MESSAGE_NOT_STORED: 'The text of the channel response is not kept: for Amazon it is Amazon Information. Error code, class and channel code are shown.',
  DELAY_CAUSE_NOT_RECORDED: 'How long the proposal waited is known; what delayed it (queue, retries) is not recorded.',
  CHANNEL_BUDGET_COUNTERS_UNKNOWN: 'When the channel itself reports the exhausted budget, it gives no counters; used and limit are known only from our own budget (to verify).',
};

const gaps: Record<GapCode, { what: string; why: string }> = {
  // Шаг 69 (K5): пробел — то, что продавцу полезно знать об экране, его словами; заметок разработчика здесь нет
  NO_EXPLANATION: { what: 'Explanation of this decision', why: 'This decision was saved without its explanation, so its steps cannot be shown.' },
  SNAPSHOT_CONTENT: { what: 'Competitor offers of that moment', why: 'They are channel data: the table of competitors stays with a decision for 30 days, the full reading — 18 months, separately from the decision.' },
  SNAPSHOT_REF_EXPIRED: { what: 'Competitor offers of that moment', why: 'They are older than 18 months and are no longer kept.' },
  CHANNEL_VALUES_WITHHELD: { what: 'Competitor prices in older decisions', why: 'The explanation of a decision is kept forever and therefore holds no competitor prices: they are channel data and are kept for at most 18 months.' },
  COST_COMPONENTS: { what: 'Cost components', why: 'Your unit cost is one amount: purchase, shipping and packaging are not split.' },
  NO_OP_NOT_EXPLAINED: { what: 'Steps of a decision that kept the price', why: 'When the price stays the same, only the reason is kept — not the full explanation.' },
  EXPLANATION_DICTIONARY_MISSING: { what: 'Part of this explanation', why: 'Part of this explanation could not be loaded. Please tell us about it.' },
  PREVIEW_LAST_SNAPSHOT: { what: 'Market history in the preview', why: 'The preview uses the latest competitor prices of each product. How the strategy would have behaved over past weeks is not shown here.' },
  PREVIEW_CURRENT_BOUNDS: { what: 'Bounds and costs in the preview', why: 'The preview uses today’s bounds, costs and stops, not those at the time of the competitor prices.' },
  BOUND_LEVELS: { what: 'Bound set on the product', why: 'The screen shows the bound that applies. Your edit sets it for the offer; a stricter bound set on the product still applies — the difference screen shows the result before you apply it.' },
  MASS_EDIT_MFA_PER_TRANSACTION: { what: 'Two-factor authentication (2FA) for edits of many offers', why: 'Changing costs or bounds of more than one offer at once needs a sign-in with two-factor authentication (2FA). Without it, changes to more than five offers within ten minutes are refused, even one by one.' },
  IMPORT_NO_FX: { what: 'The import does not convert currencies', why: 'A row whose currency is not the currency of the offer is listed as unmatched instead of being converted.' },
  IMPORT_OFFER_KEYS: { what: 'How a row finds its offer', why: 'By your SKU, the channel’s offer ID, the channel product reference or the EAN. A key that matches two offers is listed as unmatched: only you know which one the row is about.' },
  INTERVENTIONS_TRUNCATED: { what: 'Older interventions of this period', why: 'The report shows the most recent 5000 interventions of the period. Narrow the period to see older ones.' },
  STOCK_CHANNEL_NOT_READ: { what: 'What the channel shows right now', why: 'We read the channel’s stock when it confirms a stock update we sent; between updates the channel is not polled. An order the channel subtracts by itself becomes visible with the next update. The screen shows what the channel confirmed.' },
  FEED_WINDOW: { what: 'Older price changes', why: 'The feed covers the last 30 days.' },
  DANGEROUS_REPORT_WINDOW: { what: 'Dangerous changes older than 30 days', why: 'The report covers the last 30 days.' },
  FLOOR_HOLD_TARGET_WINDOW: { what: 'How much cheaper, older than 3 days', why: 'What the strategy wanted comes from a competitor price and is kept for 3 days. An older floor hold is counted, but its amount is unknown — not zero.' },
  DISTRUST_DETAILS: { what: 'Buyer price the channel showed', why: 'The stop keeps the reason, the price we sent and the tax rate, not the buyer price read from the channel. Compare the price in the channel back office.' },
  CHANNEL_PRICING_OFFERS_WITHOUT_SCOPE: { what: 'Names of offers with the channel’s own repricer', why: 'An offer we do not reprice may be shown by your SKU only.' },
  PRICING_HEALTH_ISSUES: { what: 'Issue type reported by Amazon', why: 'Amazon names the issue type in its own words; it is shown as Amazon sent it.' },
  POSITION_STRATEGY: { what: 'Strategy “position in the ranking”', why: 'Not offered yet: it cannot be drafted or previewed.' },
  OMNIBUS_OUTSIDE_PRICES: { what: 'Prices set outside TMPrice', why: 'The 30-day window is built from our price history. A price set in the channel back office or before the offer was connected is not in it — a window that starts before our first price is “not verifiable”, not “correct”.' },
  OMNIBUS_TIME_ZONE_TO_VERIFY: { what: 'Storefront day boundary', why: 'Days are counted in the time zone of the storefront. For Kaufland de and at it is still being confirmed with Kaufland.' },
  DANGEROUS_THRESHOLD: { what: 'Why “dangerous”', why: 'A proposal the safety checks rejected that is more than 10% beyond the bound it broke. A smaller rejection is “Rejected”; a strategy target set to a bound is “Adjusted to limit”.' },
};

/** Шаг R7 (решение владельца): что случилось с ценой и нужно ли действие — короткой строкой под причиной на Protections */
const reasonEffects: Readonly<Record<ReasonEffectCode, string>> = {
  OUT_OF_ORDER: 'Price not affected — nothing to do',
  NO_PLAUSIBILITY_ANCHOR: 'Price unchanged — add the unit cost',
};

export const en = {
  locale: 'en' as Locale,
  /** Шаг 98 [Р-223]: разделитель подписи и значения («Source: …»); во французском — неразрывный пробел перед двоеточием */
  colon: ': ',
  ...numberFormat('en', noValue),
  titles,
  reasons,
  reasonEffects,
  notes,
  noteTitles,
  reasonsWithoutChannel,
  values,
  limits,
  gaps,
  ui: {
    common: {
      noValue,
      learnMore: 'Learn more', showLess: 'Show less',
      datePattern: 'mm/dd/yyyy', dateTimePattern: 'mm/dd/yyyy hh:mm', formatHint: (pattern: string) => `Format: ${pattern}`,
      withheld: 'channel value not kept',
      /** Шаг 68 (K11): у причины без своего текста без канала — правило словами, а не пустое место посреди фразы */
      withheldReason: (title: string) => `${title}. The channel's figures for this step are kept with the snapshot, not with the decision.`,
      amountWithoutCurrency: (v: string) => `${v} (currency missing)`,
      boundUnresolved: (cause: string) => `not set: ${cause}`,
      /** Шаг 68 (K10): предложение — название или SKU продавца и витрина словами, а не «Kaufland de · unit 100200» */
      unitLabel: (product: string, storefront: string) => `${product} · ${storefront}`,
      /** Предложение без SKU и названия — номер единицы канала, но словом */
      unitRef: (unit: string) => `offer ${unit}`,
      unknownReason: (code: string) => `Unknown reason ${code}`,
    },
    app: {
      /** Шаг 92 [Р-216], шаг 111 [Р-237]: знак и строчное имя «tmprice» в шапке; вкладка — имя в прозе (documentTitle) */
      title: 'tmprice · seller console',
      documentTitle: 'TMPrice · seller console',
      /** Шаг 93: тема — свойство устройства */
      // Шаг 94: тема — кнопкой-иконкой; подпись называет нынешний выбор и следующий по кругу
      // Шаг 96.1: кнопка темы — солнце или луна; подсказка называет, куда переключит
      theme: { label: 'Theme', light: 'Light', dark: 'Dark', toLight: 'Switch to light theme', toDark: 'Switch to dark theme' },
      stand: 'test environment, synthetic data',
      // Шаг 64 (проход консоли): имя и описание демо-мира на языке интерфейса, а не строкой посева по-немецки
      demoWorldTitle: 'Demo store (simulator)', demoWorldDescription: 'Synthetic store on the channel simulator: every offer has three competitors — one drifting, one undercutting, one in price waves.',
      /** Шаг 87 [Р-214]: демо профиля us — американский продавец */
      demoWorldDescriptionUs: 'Synthetic American seller on the channel simulator: offers on amazon.com, ebay.com and walmart.com, a warehouse in Newark, Delaware.',
      /** Шаг 91 (вид преп-центра): лёгкий продавец рядом с главным демо — у него своё имя, описание общее */
      demoSellerDescription: 'Synthetic American seller on the channel simulator: offers on amazon.com and ebay.com, in shadow mode.',
      // Шаг 193 (п. 5): мир в виде клиента — только amazon.com (Р-256), описание не называет других каналов
      demoClientViewDescription: 'Synthetic American seller on the channel simulator, as a client sees it: offers on amazon.com only, in shadow mode.',
      /** Шаг 121 (QA-A): подвал страницы — какой код работает; SHA короткий, полный — подсказкой */
      build: (sha: string, when: string | null) => `Build ${sha}${when ? ` · ${when}` : ''}`,
      demoBadge: 'Demo', demoBanner: 'Demo workspace: synthetic data, real path. Every amount is made up.', demoBannerShort: 'Synthetic data',
      languages: { de: 'Deutsch', en: 'English', es: 'Español', fr: 'Français' },
      // Шаг 100 (C): кнопка меню языков — глобус и код текущего; подпись для диктора — «Language: English»
      languageMenu: 'Language',
      worlds: 'Your workspaces',
      worldsHint: 'Each workspace is one seller business with its own channel accounts.',
      backToWorlds: '← All workspaces',
      invitation: {
        bad: 'This invitation link is incomplete. Open it again from the email.',
        refused: 'This invitation cannot be accepted: it has expired, was already used, or belongs to another address. Ask the sender for a new one.',
        unverified: 'Your identity provider has not confirmed the email address of this sign-in. Confirm the address there, sign in again and open the link once more.',
        providerUnavailable: 'The sign-in provider did not answer. Nothing is lost — open the invitation link again in a minute.',
        accepted: 'Invitation accepted. Your workspace is ready.',
        signInFirst: 'Sign in to accept the invitation.',
      },
      signIn: 'Sign in',
      navGroups: { start: 'Start', overview: 'Overview', pricing: 'Pricing', stock: 'Inventory', account: 'Workspace' },
      // Шаг 79: подзаголовок страницы — одно предложение у экранов без своего вступления
      subtitles: {
        overview: 'Your prices at a glance — every number opens the list it was counted from.',
        shadow: 'What the engine would do on your channels — before anything is sent to your stores.',
        compliance: 'Evidence of your prior prices for discounts on EU storefronts (Omnibus).',
        products: 'Every offer with its price, bounds and strategy — one row per offer.',
        decisions: 'Every price decision, newest first; open one to see why the price is what it is.',
        trace: 'One decision, step by step: the competitor snapshot, the checks, the strategy, the safety checks and whether the price went to your store.',
        strategies: 'How prices are computed: your strategies, where they apply and a preview before anything is saved.',
        feed: 'Every price sent to a channel or held, and every decision behind it — open one to see why the price is what it is.',
        rejected: 'Changes your bounds rejected, blocked or adjusted to a limit — dangerous ones are shown separately.',
        dangerous: 'What your floor and your bounds prevented over a period.',
        boundsDetail: 'Where the floor of this offer comes from, to the cent.',
        'cost-import': 'Import unit costs from your export file: a preview first, then everything at once.',
        jobs: 'Bulk operations of this workspace: progress, result and files to download.',
        // Шаг 145 (решение владельца по аудиту UX, «Your listings remain for sale»): что остановка НЕ делает — предложения продаются дальше по нынешним ценам; «listing» вне eBay запрещён глоссарием (K9) — «offers»
        stop: 'Stop price changes of the workspace, a channel account or a storefront. Your offers remain for sale.',
        costs: 'Minimum and maximum price of every offer and the unit costs behind its floor; open an offer to see where its floor comes from.',
        protections: 'Price changes stopped by people, or prevented by your floor, your bounds and the data checks.',
        channels: 'Your channel accounts — connection, stock updates, language and time zone — and the setup checklist until it is done.',
      },
      brand: 'tmprice',
      screens: { connections: 'Channel accounts', onboarding: 'Setup', shadow: 'Shadow mode', stock: 'Stock', products: 'Offers', decisions: 'Why this price', rejected: 'Stopped changes', bounds: 'Bounds', 'cost-import': 'Unit cost import', stop: 'Stop pricing', strategies: 'Strategies', feed: 'Price changes', dangerous: 'Dangerous changes', compliance: 'Omnibus', jobs: 'Bulk operations',
        // Шаг 95 [Р-217]: слитые экраны меню — 9 пунктов вместо 14; прежние имена остаются заголовками разделов и ссылок
        costs: 'Costs & floors', protections: 'Protections', channels: 'Channels',
        // Шаг 96 (В19): страница и пункт остатков — Inventory; Offers — в разделе Pricing
        inventory: 'Inventory',
        // Шаг 171 (#34): первый пункт меню — Daily Overview
        overview: 'Overview',
        // Шаг 169 (#36): имя страницы ответа — для «назад» квитанции, открытой с неё
        unchanged: 'Why didn\'t my price change?' },
      loading: (seconds: number) => `Loading… If there is no answer within ${seconds} s, an error is shown.`,
      timeout: (seconds: number) => `The service did not answer within ${seconds} s. Try again in a minute.`,
      unavailable: (detail: string) => `The server is unavailable: ${detail}`,
      badResponse: (status: number) => `The server answered with status ${status}.`,
      retry: 'Retry',
      // Шаг 79: по глоссарию — workspace, а не «account»
      worldNotFound: (id: string) => `Workspace “${id}” was not found.`,
      screenNotFound: 'There is no such screen.',
      connectChannel: 'Connect a channel →', notFoundTitle: 'Page not found', worldNotFoundTitle: 'Workspace not found', loadFailedTitle: 'This screen could not be loaded',
      gapsTitle: 'Good to know about this screen',
      /** Шаг 84: мини-показатели карточки рабочего пространства — подпись над числом */
      /** Шаг 85: кнопки выдвижной навигации на узких экранах — доступные имена */
      menu: 'Menu', collapseNav: 'Collapse the menu', expandNav: 'Expand the menu', closeMenu: 'Close menu', closeMessage: 'Close message',
      /** Шаг R7: обновление экрана без скелета — у заголовка: идёт, затем время последнего ответа в поясе пространства */
      updating: 'Updating…', updated: (time: string) => `Updated ${time}`,
      /** Шаг 182 (#38): таблица во всю ширину окна и обратно — доступные имена кнопки в шапке таблицы */
      maximizeTable: 'Maximize the table', restoreTable: 'Restore the table',
      /** Шаг 183 (#38): ручка ширины колонки и сброс всех ширин таблицы — доступные имена */
      resizeColumn: (name: string) => `Resize the column “${name}”`, resetColumns: 'Reset column widths',
      // Шаг R6f (трек R): колонки списка пространств — шесть частей спецификации R6
      worldColumns: { workspace: 'Workspace', prices: 'Prices', stops: 'Stops', attention: 'Needs you', data: 'Competitor data', role: 'Your role' },
      metrics: { offers: 'Offers', decisions: 'Price checks 24h',
        // Шаг 193 (п. 2): число — проверки цены с повторами [Р-241]; Overview считает строки журнала решений
        checksHint: 'Every price check of the last 24 hours, repeats included — the same count as Price checks on Overview for 24 hours.' },
      diverged: (n: number) => `scenario differs from its expectations: ${n}`,
      activeStops: (n: number) => `stops ${n}`,
      activeHalts: (n: number) => `halts ${n}`,
      login: {
        title: 'Sign in',
        hint: 'Sign-in, two-factor authentication (2FA), password reset and invitations are handled by the identity provider. Your roles come from your memberships and are checked on every action.',
        simulator: 'Test environment: the identity provider is simulated locally. Choose a synthetic account; the simulator signs its token.',
        noSimulator: 'Sign-in goes through the identity provider, which is not connected yet.',
        /** Шаг 84: что может роль — строкой рядом с именем роли на входе (по матрице прав, policy.ts) */
        roleCan: {
          OWNER: 'everything: prices, stock, people, channel accounts and sending prices to your store; only an owner grants the owner role',
          MANAGER: 'everything the owner does, except granting or removing the owner role', ADMIN: 'manages the workspace, prices and stock, can stop pricing',
          OPERATOR: 'can stop pricing and switch repricing on, does not edit prices', PRICING_MANAGER: 'edits prices, bounds and strategies, can stop pricing',
          INVENTORY_MANAGER: 'manages products and stock, sees prices read-only', GUEST: 'reads only (public demo)',
        },
        roleMarks: { OWNER: 'Ow', MANAGER: 'Mg', ADMIN: 'Ad', OPERATOR: 'Op', PRICING_MANAGER: 'PM', INVENTORY_MANAGER: 'IM', GUEST: 'Gu' }, asAccount: (role: string) => `Sign in as ${role}`,
        signedIn: (name: string) => `Signed in: ${name}`,
        logout: 'Sign out',
        noWorlds: 'You don’t have access to any workspace yet. Ask the owner or a manager of the workspace for an invitation.',
        demoGuest: 'View the demo',
        /** Шаг 81: строка бренд-панели входа */
        tagline: 'Repricing you can audit',
        demoGuestHint: 'No sign-up needed: you see a demo workspace as an observer. The data is synthetic, the path is real — you cannot change anything in it.',
      },
      dialog: {
        noteLabel: 'Note', noteCaption: (min: number) => `Why you do it — at least ${min} characters.`,
        cancel: 'Cancel',
        busy: (seconds: number) => `Working… (up to ${seconds} s)`,
        confirmStop: 'Yes, stop',
        confirmResume: 'Yes, resume',
        confirmRelease: 'Yes, release',
        resumeTitle: (label: string) => `Resume pricing: ${label}?`,
        resumeText: 'Prices start changing again. Resuming needs two-factor authentication (2FA); the decision is logged with your note.',
        releaseTitle: (label: string) => `Release the halt: ${label}?`,
        releaseText: 'Competitor-derived prices start changing again. The release is logged with your note.',
        confirmReleaseDistrust: 'Yes, trust the channel again',
        releaseDistrustTitle: (label: string) => `Trust the channel again: ${label}?`,
        releaseDistrustText: 'Release only after checking how the channel treats our prices (for example the price basis in the channel account). All prices start changing again; the release is logged with your name, two-factor authentication (2FA) and your note.',
        close: 'Close', enabledTitle: (unit: string) => `Repricing enabled: ${unit}`, refusedTitle: (unit: string) => `Repricing not enabled: ${unit}`, refused: 'Refused', setupRequired: 'Setup required', enabledBadge: 'Enabled', addCost: 'Add the unit cost',
        enableTitle: (unit: string) => `Enable repricing: ${unit}?`,
        enableWarnings: 'Before enabling:',
        enableAnyway: 'Enable anyway',
        enableProblems: 'Repricing cannot be enabled:',
        enabled: 'Repricing enabled.',
      },
    },
    server: {
      released: 'The storefront halt was released.',
      demoBusy: 'The demo is not handing out more guest sessions right now — please try again in a minute.',
      unauthenticated: 'Sign in first.',
      unknownAccount: 'There is no such test account.',
      mfaRequired: 'Resuming a stop requires signing in with two-factor authentication (2FA).',
      forbidden: 'Your role may not do this.',
      notConfirmed: 'The action needs a confirmation.',
      noteRequired: (min: number, max: number) => `A note of ${min} to ${max} characters is required.`,
      alreadyStopped: 'This stop is already active.',
      notActive: 'This stop or halt is not active.',
      badTarget: 'It is not clear what to stop.',
      notFound: 'Not found.',
      badJson: 'The request body is not JSON.',
      tooLarge: 'The request is too large.',
      rateLimited: 'Too many requests. Please wait a moment and try again.',
      standError: 'Server error.',
      noChannel: 'No channel connected yet: this action needs a channel account. Start with the setup.',
      method: 'Method not supported.',
      tooManyScopes: (asked: number, limit: number) => `${asked} offers selected; at most ${limit} are changed at once. Select fewer or use the import.`,
      badRequest: 'The request is not valid.',
      busy: 'Stock is being recalculated for this seller right now — send the same request again in a few seconds.',
      planChanged: 'The data changed since the difference screen was shown. Review the differences again.',
      previewChanged: 'The preview changed since it was shown. Run the preview again before saving.',
      strategyUnavailable: 'This strategy cannot be assigned: the channel does not deliver the competitor data it needs.',
      mfaRequiredBounds: 'Changing bounds of more than one offer requires a sign-in with two-factor authentication (2FA).',
      boundsConflict: 'The bounds of an offer changed meanwhile. Review the differences again.',
      badDiscount: 'The discount is incomplete: offer, prior price, discount price and a start date are required; the discount price must be below the prior price and the end after the start.',
      evidenceTooLarge: (rows: number, limit: number) => `The range produces ${rows} rows; at most ${limit} are exported. Pick an offer or a shorter range.`,
      evidenceTooLong: (days: number) => `The evidence period may be at most ${days} days.`,
      versionNotActive: 'Only an active strategy version can be assigned.',
      repricingEnabledUnassign: (offer: string) => `Repricing is on for ${offer}: switch it off before removing the strategy.`,
      boundsConflictAt: (offer: string, min: string, max: string) => `The bounds of ${offer} changed meanwhile: now your minimum price ${min}, your maximum price ${max}. Review the differences again.`,
      channelPricingActive: (offer: string) => `The channel prices ${offer} itself (Automate Pricing or channel bounds): a strategy cannot be assigned.`,
      distrustReleased: 'The distrust of the channel was released. Prices are calculated and sent again.',
      mfaRequiredDistrust: 'Releasing a distrust of the channel requires a sign-in with two-factor authentication (2FA).',
    },
    strategy: {
      none: 'Not set', noneDetail: 'The price is not calculated', fixed: 'Fixed price', targetMargin: 'Target margin',
      marginOfNet: (pct: string) => `${pct} of net revenue`, buybox: 'Buy Box', lowest: 'Beat the lowest', undercut: (amount: string) => `undercut by ${amount}`,
      undercutNotKept: 'undercut not kept (18 months after the strategy version was replaced)',
      match: 'match', holdWhenWinning: 'keep when winning', capAtBound: 'outside bounds — use the bound', holdAtBound: 'outside bounds — keep the price',
      marketScope: 'against the whole market', visibleScope: 'against visible offers', landed: 'including shipping',
      deadband: (amount: string) => `threshold ${amount}`, version: (n: number) => `version ${n}`,
      winBuybox: 'Win the Buy Box', winLanded: 'against the winner price with shipping',
      handicap: (amount: string) => `${amount} more when the channel fulfils the winner and not you`,
      creep: (pct: string) => `raise by ${pct} per step while winning`, noCreep: 'no raises while winning',
      anchor: (text: string) => `anchor: ${text}`, competeWith: (text: string) => `compete with: ${text}`,
    },
    enabled: {
      off: 'Off', offDetail: 'The price is not changed automatically', smart: 'Kaufland Smart Pricing', smartDetail: 'Our engine is off for this offer',
      // Шаг 148 (#27, UX-03): включено, но аккаунт в тени — цена считается и не уходит; кто остановил — в ячейке
      onShadow: 'On · shadow', onShadowShort: 'Calculated, not sent to your store', onShadowDetail: 'The price is calculated automatically; nothing is sent to your store — the channel account is in shadow mode.',
      stoppedBy: (who: string, when: string) => `by ${who}, ${when}`,
      stopped: 'Stopped', stoppedDetail: (scope: string, when: string) => `A person stopped all price changes for ${scope} since ${when}`,
      inactive: (status: string) => `On, but ${status}`, inactiveDetail: 'New prices are not applied until the offer is active',
      halted: 'Halted', haltedDetail: (when: string) => `Competitor-derived prices are halted on this storefront since ${when}`,
      haltedButWorks: 'The storefront is halted for competitor-derived prices, this strategy does not use them', on: 'On', onDetail: 'The price is calculated automatically',
      distrusted: 'Held: channel distrusted', distrustedDetail: (when: string) => `The channel does not apply our prices as sent — all prices of this storefront are held since ${when} until a person releases it`,
      offBy: (who: string, when: string) => `Turned off by ${who}, ${when}`, offByNote: (who: string, when: string, note: string) => `Turned off by ${who}, ${when}. Note: ${note}`,
      offByWho: (who: string) => `Turned off by ${who}`, offByNoNote: (who: string, when: string) => `Turned off by ${who}, ${when}. No note was left.`,
      /** Шаг 196.1 (D-04): снять блок предложения — человек; заблокировать снова может следующее наблюдение канала */
      resume: {
        button: 'Resume', notBlocked: 'This offer is not blocked — there is nothing to resume.',
        mfa: 'Resuming an offer requires signing in with two-factor authentication (2FA).',
        notSelfResolvable: (cause: string | null) => `This offer cannot be resumed here: it is stopped because ${cause ?? 'of a cause we could not determine'}. Our team lifts this kind of stop — contact support.`,
      },
      disable: {
        button: 'Turn off', title: (unit: string) => `Turn off repricing: ${unit}?`, done: (unit: string) => `Repricing turned off: ${unit}`, doneBadge: 'Off',
        body: 'We stop calculating this offer. Its current price stays in the channel, and prices still waiting to be sent are not sent. You can turn it back on with Enable at any time.',
        note: 'Note (optional)', noteHint: 'Why — your team sees it next to the status.', confirm: 'Turn off', cancel: 'Cancel', close: 'Close',
        notOn: 'Repricing is not on for this offer — there is nothing to turn off.', noteTooLong: (max: number) => `The note is longer than ${max} characters.`,
      },
    },
    channelNotes: {
      automatedPricing: 'Channel repricer active',
      /** Шаг 196.1 (D-04): блок Automate Pricing — что случилось и что сделать, одной фразой на строке, в Health и в «Why didn't my price change?» */
      automatedPricingBlocked: 'Amazon Automate Pricing is on, so we don’t change this price. Turn it off in Seller Central, then Resume.',
      automatedPricingDetail: (when: string) => `Automate Pricing is attached to this offer (seen ${when}): our engine cannot price it — switch it off in the channel first`,
      channelBounds: 'Price held: Amazon bounds',
      // Шаг 127 [Р-250] (П1): рамки без прочитанных значений — решения считаются, новая цена удержана (в бою — тоже: её не отправит адаптер)
      channelBoundsDetail: (when: string) => `This offer has Amazon minimum/maximum seller allowed prices (seen ${when}), and we could not read their values. Decisions are calculated and shown, but a new price for this offer is held and not sent — in live too: we do not send a price that could fall outside bounds we cannot see. Remove the bounds in Seller Central to let prices go.`,
      // Шаг 128 (решение владельца по П1): у аккаунта в бою те же рамки — отказ включения своей причиной, как до шага 127
      channelBoundsLive: 'Blocked: Amazon bounds',
      channelBoundsLiveDetail: (when: string) => `This offer has Amazon minimum/maximum seller allowed prices (seen ${when}), and we could not read their values. On a live account repricing cannot be turned on for this offer: we do not send a price that could fall outside bounds we cannot see. Remove the bounds in Seller Central to turn it on. If repricing is already on, new prices for this offer are held and you get an alert.`,
      pricingHealth: (issue: string) => `Channel: ${issue}`,
      pricingHealthDetail: (when: string, threshold: string | null) => `The offer lost the Featured Offer because of its price (${when})${threshold ? `; competitive price threshold of the channel ${threshold}` : ''}`,
      /** Шаг 89: Walmart снял предложение с публикации — правило неконкурентной цены; движок за это цену не меняет */
      unpublished: 'Unpublished (uncompetitive price)',
      /** Шаг 89: строка таблицы — коротко; полное объяснение — подсказкой и в журнале */
      unpublishedShort: (when: string, elsewhere: string | null) => `${elsewhere ? `Cheaper elsewhere: ${elsewhere}.` : 'Cheaper elsewhere.'} Since ${when}; TMPrice does not change the price here.`,
      unpublishedDetail: (when: string, elsewhere: string | null) => `Walmart took this offer off walmart.com on ${when}: the same product is cheaper elsewhere${elsewhere ? ` (${elsewhere})` : ''} — on another channel or sold by Walmart itself — and shoppers on walmart.com no longer see it. Bring the walmart.com price close to that price and Walmart publishes the offer again; TMPrice does not change the price for you here.`,
      /** Шаг 114: Amazon больше не продаёт предложение — статус без BUYABLE (уведомление, чтение после записи или обнаружение) */
      notBuyable: 'Unavailable for purchase on Amazon',
      notBuyableShort: (when: string, why: string | null) => `${why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}.` : 'Amazon does not sell it.'} Since ${when}.`,
      notBuyableDetail: (when: string, source: string, why: string | null, deleted: boolean) => `${deleted ? 'Amazon reports this offer as deleted' : 'Amazon reports this offer as unavailable for purchase'} (${source}, ${when})${why ? `: ${why}` : ''}. Shoppers cannot buy it until Amazon makes it buyable again; TMPrice keeps calculating and sending its price as usual.`,
      notBuyableWhatToDo: 'Open the offer in Seller Central and look at its issues: a price outside the Min/Max price of the SKU is a common cause.',
      listingSources: { NOTIFICATION: 'Amazon notification', READBACK: 'read after our last price update', DISCOVERY: 'catalog scan' },
      enforcement: { LISTING_SUPPRESSED: 'the offer is suppressed', SEARCH_SUPPRESSED: 'it is hidden from search', ATTRIBUTE_SUPPRESSED: 'a product detail was rejected', CATALOG_ITEM_REMOVED: 'the product was removed from the Amazon catalog', OTHER: 'another restriction by Amazon' },
    },
    applying: {
      idle: 'Nothing in progress', idleDetail: 'Every decided price reached the channel or ended with a reason',
      queued: (amount: string) => `Queued: ${amount}`, queuedDetail: (when: string) => `Waits for the previous update since ${when}`,
      dispatching: (amount: string) => `Sending: ${amount}`, dispatchingDetail: (when: string) => `Sent ${when}, no channel answer yet`,
      accepted: (amount: string) => `Accepted: ${amount}`, acceptedDetail: (when: string) => `The channel accepted it ${when}; application not confirmed`,
      retry: (amount: string) => `Retry: ${amount}`, retryDetail: (error: string, attempt: number, when: string) => `Temporary error (${error}); attempt ${attempt} after ${when}`,
      blocked: (amount: string) => `Blocked: ${amount}`, blockedDetail: (error: string) => `The channel needs a person (${error})`, noErrorCode: 'no error code',
    },
    /** Шаг 49 [Р-190], находка 9 ревью: запись подтверждена только нашей записью у канала (eBay в бою без Browse) */
    ownRecordConfirmation: 'confirmed by the update we sent, not by reading the live price',
    writeStatus: {
      // Шаг 64 (проход консоли): удержанное тенью — словами, а не кодом SHADOW_HELD
      SHADOW_HELD: 'held by shadow mode (not sent)',
      PENDING: 'queued', DISPATCHED: 'sent, waiting for the channel', ACCEPTED: 'accepted by the channel', APPLIED: 'applied by the channel', FAILED: 'temporary channel error',
      SUPERSEDED: 'replaced by a newer price', DISCARDED_STALE: 'not sent', BUDGET_EXHAUSTED: 'edit budget used up', NOT_APPLIED: 'not applied by the channel', BLOCKED: 'blocked',
    },
    lastChange: {
      none: 'No change by the service', noneDetail: 'The current price as read from the channel',
      applied: (when: string) => `Applied by the channel: ${when}`, acceptedOnly: (when: string) => `Accepted by the channel, application not confirmed: ${when}`,
    },
    nextCheck: { label: 'No data', detail: 'The check schedule is not stored' },
    onboarding: {
      title: 'Setup',
      // Шаг 96 (решение по варианту шага 95, В22): путь, который ждёт только решения владельца, — одной строкой; следующий шаг — карточкой на Shadow mode
      collapsed: (n: number, total: number, step: string, progress: string) => `Setup: step ${n} of ${total} — ${step} (${progress}) waits for your decision below.`,
      showChecklist: 'Show the checklist', hideChecklist: 'Hide the checklist',
      next: { title: 'Next step', todo: { TENANT: 'create a workspace', CHANNEL: 'connect a channel account', STOCK_SOURCE: 'connect a stock source (file or Inbound API)', STOCK_SYNC: 'switch on stock synchronization', COSTS: 'import unit costs', BOUNDS: 'set minimum and maximum prices', STRATEGY: 'choose a strategy', ENABLE: 'switch on repricing' }, yourDecision: 'Waiting for your decision', stockOff: 'Stock synchronization is off for now — we change prices only.', open: 'Open Channels' },
      intro: 'A guided path rather than a set of screens: channel → costs → bounds → strategy → enable. Every step ends in a verifiable state; progress lives in the database, and the path resumes where it stopped.',
      demoIntro: 'Demo workspace: the data is synthetic, the path is real — the same screens, the same engine, the same decisions with explanations.',
      introStock: 'A guided path: channel → stock source → synchronization. Every step ends in a verifiable state; progress lives in the database, and the path resumes where you stopped.',
      steps: {
        TENANT: 'Workspace created', CHANNEL: 'Channel connected', STOCK_SOURCE: 'Stock source connected', STOCK_SYNC: 'Stock synchronization enabled',
        COSTS: 'Unit costs imported', BOUNDS: 'Bounds set', STRATEGY: 'Strategy chosen', ENABLE: 'Repricing enabled',
      },
      // Р-152: два пути. Path of stock only needs no costs, bounds or strategies — Р-131 is about repricing
      paths: {
        title: 'What should the service do for you first?',
        STOCK: { title: 'Stock', detail: 'Keep the stock of every channel in sync from one source: a file or your warehouse system via the Inbound API. No costs, bounds or pricing needed.' },
        STOCK_AND_PRICING: { title: 'Stock + repricing', detail: 'Stock first; then unit costs, bounds and a strategy — and the service moves your prices too.' },
        choose: 'Choose this path', selected: 'Your path', included: 'Included in your path',
        awaitingNote: 'Connected; a channel account is still waiting for access — see Channels below.',
        chosen: (path: string) => `Path: ${path}. It can be changed at any time; what is done stays done.`,
        addPricing: 'Add repricing',
      },
      stepHints: {
        TENANT: 'The workspace exists; members join by invitation.',
        STOCK_SOURCE: 'Where the stock comes from: a file you upload, or your warehouse system pushing to the Inbound API. The source is connected once it has delivered at least one stock figure.',
        // Шаг 87 [Р-214]: подсказка верна в любом профиле рынка — ловушки называет экран остатков по аккаунтам, а не перечень каналов здесь
        STOCK_SYNC: 'The published quantity is the shared stock minus a per-channel buffer. Where one stock value of a channel covers more than one storefront — for example one value for a whole Amazon region — this is shown before any stock is sent.',
        CHANNEL: 'A channel counts as connected when an account with access exists. An account without access shows what is missing.',
        COSTS: 'Repricing does not start without declared unit costs AND the channel commission (rate and fixed part): without the commission the margin floor cannot be computed. This step cannot be skipped — only the set of offers can be narrowed.',
        BOUNDS: 'Every offer needs a floor and a ceiling.',
        STRATEGY: 'The strategy is previewed for all chosen offers before it is saved.',
        ENABLE: 'Enabling runs as a bulk job; offers that could not be enabled are listed one by one with the reason.',
      },
      progress: (done: number, total: number) => `${done} of ${total}`,
      done: 'done', pending: 'pending', current: 'current step',
      resumeAt: (step: string) => `Resume at: ${step}`,
      completed: 'Setup is complete: the engine runs for the chosen offers.',
      narrow: 'Narrow to offers with unit costs',
      narrowHint: (withCost: number, total: number) => `${withCost} of ${total} offers have unit costs. Narrowing continues the path with those; the rest stay off until their costs are imported.`,
      narrowed: (n: number) => `The path is narrowed to ${n} offers.`,
      widen: 'Undo narrowing',
      enable: (n: number) => `Enable repricing for ${n} offers`,
      goTo: { CHANNEL: 'See channels', STOCK_SOURCE: 'Go to inventory', STOCK_SYNC: 'Go to inventory', COSTS: 'Go to import', BOUNDS: 'Go to bounds', STRATEGY: 'Go to strategies', ENABLE: 'Go to offers' },
      noRight: 'Narrowing the set of offers is for whoever may manage pricing.',
      noRightEnable: 'Your role may follow the setup path but not enable repricing.',
      result: {
        title: 'Result of enabling',
        enabled: (enabled: number, already: number) => `Enabled: ${enabled}${already > 0 ? `; already running: ${already}` : ''}.`,
        skipped: (n: number) => `Not enabled: ${n}. Each of them stays off until its reason is resolved:`,
        more: (n: number) => `…and ${n} more with the same reasons.`,
        dismiss: 'Hide result',
      },
      channels: {
        title: 'Channels',
        none: 'No channel connected yet.',
        status: {
          ACTIVE: 'connected', REAUTH_REQUIRED: 'needs reauthorization', REVOKED: 'access revoked', DISCONNECTED: 'disconnected',
          AWAITING_ACCESS: 'awaiting access',
        },
        awaitingHint: 'The account exists, but what is listed below is missing. Until then nothing is read from the channel and nothing is sent to it — that is not an error and not emptiness, it is the state of things.',
        blockers: {
          PARTNER_REGISTRATION: 'Registration as a technology partner with the channel',
          DEVELOPER_KEYS: 'Developer keys of the channel',
          NOTIFICATION_QUEUE: 'Live notification queue of the channel',
          SELLER_AUTHORIZATION: 'Authorization of the seller in the channel account',
        },
      },
      empty: {
        stock: 'No stock yet. Connect a source — a file or the Inbound API — and the figures appear here.',
        products: 'No offers yet. They appear once a channel with access is connected and its offers have been read.',
        bounds: 'No bounds yet: there are no offers to set them for.',
        strategies: 'No strategies yet and no offers to assign one to.',
        startHere: 'Start the setup',
      },
    },
    stock: {
      title: 'Inventory',
      /** Шаг R7: источника остатков нет — вместо чисел превью и сравнения с каналом */
      noData: 'No stock data yet',
      intro: 'Every channel gets your shared stock minus its buffer; we never own the stock. It comes from your source: the figures below are per product, and what was sent to each channel and what the channel confirmed are shown side by side.',
      summary: (s: { products: number; withStock: number; synced: number; pendingWrites: number; diverged: number; openReservations: number }) =>
        `Products ${s.products}: with stock ${s.withStock}; offers in sync ${s.synced}; updates being sent now ${s.pendingWrites}; our number differs from the store’s ${s.diverged}; open reservations ${s.openReservations}.`,
      columns: { product: 'Product', onHand: 'On hand', reserved: 'Reserved', available: 'Available', channels: 'Channels' },
      // Шаг 69 (K8): поиск по названию или SKU и фильтр «с резервациями»
      filter: {
        searchLabel: 'Find a product', search: 'Search by name or SKU', withReservations: 'Only products with reservations', apply: 'Search', reset: 'Show all',
        // Шаг 159 (#26): канал предложения, «требует внимания», порядок
        channelLabel: 'Channel', allChannels: 'All channels', attention: 'Needs attention', attentionCaption: 'Divergence, stock below the minimum to list, or stock managed by the channel.', sortLabel: 'Sort by', sorts: { AVAILABLE: 'Available', RESERVED: 'Reserved', TO_PUBLISH: 'To publish' }, sortHint: { noChannel: 'Choose a channel to sort by “To publish”.', withChannel: 'Products with no single number to publish on this channel come last.' },
        matched: (n: number, total: number) => `${n} of ${total} products match.`,
        none: 'No product matches the search or the filter.',
      },
      channel: {
        states: { off: 'sync off', awaiting: 'needs your confirmation', diverged: 'diverged', shadow: 'held by shadow mode', synced: 'in sync', sending: 'awaiting confirmation', idle: 'nothing sent yet', unknown: 'no stock figure' },
        published: (n: number) => `to publish: ${n}`,
        sent: (n: number, status: string, when: string) => `sent ${n} (${status}, ${when})`,
        notSent: 'nothing sent yet',
        heldInShadow: (n: number, when: string) => `held by shadow mode: ${n} would be sent (${when}) — nothing was sent`,
        confirmed: (n: number, when: string) => `channel confirmed ${n} (${when})`,
        notConfirmed: 'channel has not confirmed yet',
        off: 'synchronization off',
        awaitingAck: 'waiting for your confirmation of the side effect',
        shared: (marketplaces: string) => `one value for: ${marketplaces}`,
        managedByChannel: (channel: string, marketplace: string, n: number, when: string) => `managed by ${channel} · ${marketplace}: ${n} (${when}) — shown only, we never change it`,
        // Шаг 96.1: строка — коротко; что значит состояние и на какой момент — один раз над таблицей
        toPublish: (n: number) => `${n} to publish`,
        // Шаг 223: источник остатков о товаре ничего не прислал — это не ноль, и в канал не уходит ничего
        noFigure: 'no figure from your stock source — nothing is sent',
        // Шаг 138 (INV-01): к публикации — с расчётом; источник каждой удержанной штуки на строке
        toPublishCalc: (x: { published: number; available: number; buffer: number; afterBuffer: number; cap: number | null; min: number | null }) => `${x.published} to publish = ${x.available} available − buffer ${x.buffer}${x.cap !== null ? `, capped at the maximum published ${x.cap}` : ''}${x.min !== null ? ` = ${x.afterBuffer}, below the minimum to list ${x.min}` : ''}`,
        channelShows: (n: number) => `channel shows ${n}`,
        managedShort: (channel: string, marketplace: string, n: number) => `${channel} · ${marketplace} — ${n}, managed by ${channel}`,
        asOf: (when: string) => `Channel figures as of ${when}.`,
        legend: {
          shadow: 'Held by shadow mode — the number to publish is computed, but nothing is sent to the store, so the channel has not confirmed it.',
          synced: 'In sync — the channel confirmed the number we sent.',
          sending: 'Awaiting confirmation — the number was sent, the channel has not confirmed it yet.',
          idle: 'Nothing sent yet — the number to publish is computed, no update has been sent.',
          diverged: 'Diverged — the last update ended with an error or the channel shows another number; the line under the product says which.',
          awaiting: 'Needs your confirmation — sync starts once you confirm the side effect of the channel below the table.',
          unknown: 'No stock figure — your stock source has not named a number for this product, so nothing is sent to the channel.',
          off: 'Sync off — nothing is sent to this channel.',
          managed: 'Managed by the channel (for example Amazon FBA) — shown only, we never change it.',
        },
        diverged: (status: string, when: string) => `The last stock update ended ${status} (${when}) — the channel shows something else`,
      },
      // Р-153: the traps are named BEFORE the first write, from the channel capability, not discovered afterwards
      traps: {
        title: 'Before any stock is sent',
        // шаг 94: суть ловушки в одну-две строки — плашка; полный текст ниже — по раскрытию
        summary: {
          AMAZON: 'One stock value per SKU for the whole Amazon region — not only this storefront. Enabling needs your confirmation.',
          AMAZON_NA: 'One stock value per SKU for the whole North American region of Amazon. Enabling needs your confirmation.',
          KAUFLAND: 'One stock value for all storefronts of the same Kaufland offer ID.',
          WALMART: 'One stock value per SKU, sent to the default ship node of the account.',
          generic: 'On this channel a stock update reaches wider than a price update — check it before enabling.',
        },
        AMAZON: 'Amazon: the MFN stock is ONE value per SKU for the whole region. Setting it for amazon.de changes amazon.fr, .it, .es too — even if you only work with one storefront. Enabling requires your confirmation.',
        KAUFLAND: 'Kaufland: the stock is shared by all storefronts of the same Kaufland offer ID. One value for de and at; the order in which storefronts apply it is not guaranteed.',
        // Шаг 64: у amazon.com регион — Северная Америка; текст про amazon.fr, .it, .es продавцу из США неверен (A-16 открыт)
        AMAZON_NA: 'Amazon: we treat the MFN stock as ONE value per SKU for the whole Amazon region of the account — for amazon.com that is North America. A stock update for amazon.com may change the stock of your other North American storefronts too: Amazon has not confirmed the scope yet, so we assume the wider one. Enabling requires your confirmation.',
        // Шаг 89: у Walmart область цены и остатка одна (аккаунт + витрина + SKU); неизвестное — склады продавца (W-04)
        WALMART: 'Walmart: we send ONE stock value per SKU to walmart.com — to the default ship node of the account. If you ship from several Walmart ship nodes, Walmart has not confirmed how that value applies to them — check it before enabling.',
        generic: (channel: string) => `${channel}: a stock update reaches wider than a price update — check it before enabling.`,
      },
      sources: {
        title: 'Sources',
        none: 'No source yet.',
        /** Шаг R6c: действие карточки «Next step» на самом Inventory — раскрыть раздел источников на этой странице */
        jump: 'Go to sources',
        modes: { INTERNAL_POOL: 'File import (internal pool)', INBOUND_API: 'Inbound API (your warehouse system pushes)' },
        products: (n: number) => `${n} ${n === 1 ? 'product' : 'products'} with figures`,
        // Шаг R7: когда источник в последний раз назвал число
        lastFigure: (age: string) => `Last stock figure: ${age}`, noFigures: 'No figures yet',
        create: 'Add source',
        name: 'Name',
        nameCaption: 'Your own name for this source, for example the warehouse.',
        mode: 'How the stock arrives',
        keyOnce: 'API key — shown ONCE. Copy it now: the service keeps only its fingerprint.',
        keyHint: (origin: string) => `POST ${origin}/inbound/v1/stock with header Authorization: Bearer <key> and body {"rows":[{"sku":"…","quantity":12,"asOf":"2026-09-23T10:00:00Z"}]}. A value with an older asOf than the known one is not applied.`,
        keyPresent: 'key issued',
      },
      importFile: {
        chooseFile: 'Choose your stock file (CSV or XLSX)',
        source: 'Source', sourceCaption: 'The file import source the stocktake goes to.', file: 'File',
        title: 'Stock file',
        // Шаг 96.2 (решение шага 87, Р-214): в профиле us о немецких заголовках не говорим — только в профилях eu и global
        hint: 'Two columns: SKU and quantity (headers in English). The file becomes a stocktake of the internal pool: every listed product gets exactly the listed figure.',
        hintBilingual: 'Two columns: SKU and quantity (headers in German or English). The file becomes a stocktake of the internal pool: every listed product gets exactly the listed figure.',
        choose: 'Choose file',
        submit: 'Import stock',
        created: 'The stock file is being applied in the background. You can leave this page.',
        enableCreated: 'Synchronization is being enabled in the background: offers are prepared and the first quantities computed. You can leave this page.',
        result: (r: { matched: number; changed: number; unmatched: number; writes: number }) => `Rows matched: ${r.matched}; products changed: ${r.changed}; rows not matched: ${r.unmatched}; stock updates to send: ${r.writes}.`,
        unmatched: { UNKNOWN_SKU: 'SKU unknown', BAD_QUANTITY: 'quantity is not a whole non-negative number', DUPLICATE_SKU: 'SKU listed twice', EMPTY_SKU: 'empty SKU', AMBIGUOUS_SKU: 'the SKU matches two products — it is not guessed' },
      },
      enable: {
        // Шаг 160 (#26): превью синхронизации до включения
        previewTitle: 'With these settings', previewSummary: (n: number, pieces: number, zero: number) => `On this page: ${n} ${n === 1 ? 'product' : 'products'} would publish ${pieces} ${pieces === 1 ? 'piece' : 'pieces'}${zero > 0 ? `; ${zero} would show 0 (below the minimum to list)` : ''}.`,
        title: 'Synchronization',
        // шаг 94: подпись короткая, пояснение — под полем, а не в скобках подписи
        buffer: 'Buffer per channel', bufferCaption: 'Pieces kept back from every channel. Applies to the account you enable below; the buffer in force is shown on every row above.',
        maxQuantity: 'Maximum published', maxQuantityCaption: 'Leave empty for no cap.',
        minToList: 'Minimum to list', minToListCaption: 'Below this number the offer is listed as 0.',
        acknowledgeCaption: 'Without your confirmation synchronization of this account does not start.',
        acknowledge: 'I understand the side effect of this channel and confirm it',
        // Шаг 96 (А8): галочка называет саму нагрузку канала, а не «нагрузку»
        acknowledgeOf: {
          AMAZON: 'I understand: ONE stock number will cover all Amazon storefronts in Europe',
          AMAZON_NA: 'I understand: ONE stock number will cover all of Amazon North America',
        } as Record<string, string | undefined>,
        submit: 'Enable synchronization',
        // Находка шага 44: при ждущем подтверждении заголовок не говорит «включено» — синхронизация этих единиц ещё не идёт
        done: (r: { scopes: number; created: number; awaitingAck: number; writes: number }) => r.awaitingAck > 0
          ? `Synchronization is NOT running yet for ${r.awaitingAck} of ${r.scopes} offers: they wait for your confirmation of the side effect (${r.created} new, stock updates to send: ${r.writes}).`
          : `Synchronization enabled for ${r.scopes} offers (${r.created} new). Stock updates to send: ${r.writes}.`,
        // Шаг 223: по товару без числа источника остатков в канал не уходит ничего — итог включения называет, сколько таких
        doneWithoutFigure: (n: number) => `Nothing is sent for ${n} of them: your stock source has no figure for ${n === 1 ? 'that product' : 'those products'}.`,
        // Шаг 223: без источника остатков и по товару без числа источника в канал не отправляется ничего
        noSource: 'Add a stock source first: without one there is no number to send.',
        previewWithoutFigure: (n: number) => `${n} ${n === 1 ? 'product has' : 'products have'} no figure from your stock source: nothing is sent for ${n === 1 ? 'it' : 'them'}.`,
        noOffers: 'This account has no offers whose stock we manage.',
        // Шаг 60 [Р-202]: запись количества выключена до подтверждения владельца на экране подключений
        notConfirmed: (otherToolManagesStock: boolean): string => otherToolManagesStock
          ? 'Stock updates to this channel are off: you told us on the Channel accounts screen that another tool updates stock here, and two tools sending stock overwrite each other. Switch that tool off and change the answer there first.'
          : 'Stock updates to this channel are off: the owner or a manager has not yet confirmed on the Channel accounts screen that no other tool manages stock here. Answer the question there and confirm; then enable the synchronization.',
      },
      divergences: {
        title: 'Divergences: ours vs channel',
        none: 'No divergences: every last stock update was confirmed by its channel.',
        // Шаг 158 (#26): пустое состояние — что цифры сходятся, и на какой момент канал прочитан
        agree: 'Our figures and the channel agree.',
        row: (sent: number, confirmed: string, status: string, when: string) => `sent ${sent}, channel confirmed ${confirmed}; last update ${status} (${when})`,
        cannot: 'Between stock updates the channel is not read: an order decrement on the channel side becomes visible only with the next update. This screen shows what the channel confirmed, not what it shows right now.',
      },
      // Шаг 59 [Р-199]: возвраты — на полку ставит человек; у источника Inbound API — только сведения [Р-6]
      returns: {
        title: 'Returns',
        intro: 'A return reported by the channel is not added to stock automatically: the goods may come back damaged. For the internal pool you decide whether it goes back on the shelf; for an Inbound API source your system keeps the stock and will send the new figure itself.',
        none: 'No returns.',
        pendingCount: (n: number): string => (n === 0 ? 'No returns waiting for a decision.' : `${n} ${n === 1 ? 'return' : 'returns'} waiting for your decision.`),
        status: { PENDING: 'waiting for a decision', ACCEPTED: 'put back in stock', DISMISSED: 'not put back', INFO_ONLY: 'for information only' },
        awaiting: (n: number, when: string) => `${n} ${n === 1 ? 'piece' : 'pieces'} returned (${when}) — waiting for your decision; stock is unchanged until then.`,
        infoOnly: (n: number, when: string) => `${n} ${n === 1 ? 'piece' : 'pieces'} returned (${when}) — for information only: the stock is kept by your system, it will send the new figure.`,
        accepted: (n: number, when: string) => `${n} ${n === 1 ? 'piece' : 'pieces'} put back in stock (${when}).`,
        dismissed: (n: number, when: string) => `not put back in stock (${when}); stock unchanged (${n} ${n === 1 ? 'piece' : 'pieces'} returned).`,
        accept: 'Put back in stock',
        dismiss: 'Do not put back',
        note: 'Note (optional)',
        decided: (accepted: boolean): string => (accepted ? 'The return was put back in stock; channel quantities are being recalculated.' : 'The return was not put back in stock.'),
        notPending: 'This return has already been decided — the list has been reloaded.',
        notFound: 'This return was not found.',
      },
      noRight: 'Your role may view stock but not change sources or synchronization.',
    },
    /**
     * Шаг 36 [Р-156]: письмо владельцу. Называет тенанта, канал, причину человеческим языком и ПЕРВОЕ действие —
     * письмо без первого действия заставляет владельца искать, что делать, и это худшее время для поиска.
     */
    /**
     * Шаг 40 [Р-166, Р-167]: письмо-приглашение владельцу пилота. Его отправляет ОПЕРАТОР платформы из панели, а
     * дальше продавец идёт своим онбордингом [Р-149] — поэтому письмо говорит, что будет дальше, а не «добро пожаловать».
     */
    invitation: {
      subject: (tenant: string) => `TMPrice: you are invited as the owner of ${tenant}`,
      intro: (tenant: string) => `Your workspace "${tenant}" has been created in TMPrice.`,
      roleLine: 'You are invited as the OWNER: you decide who else gets access and what the engine is allowed to do.',
      acceptLine: (url: string) => `Accept the invitation: ${url}`,
      expiresLine: (when: string) => `The invitation is valid until ${when}. After that ask us for a new one.`,
      nextLine: 'After accepting you are guided step by step: channel, unit cost, bounds, strategy, switching the engine on. Nothing changes prices until you switch it on yourself.',
      signature: 'TMPrice',
    },
    /**
     * Шаг 41 [Р-169…Р-171]: теневой режим. Тексты написаны для продавца, который каналу пока не верит: они говорят, что
     * произошло БЫ, и ни слова о том, сколько бы он заработал — этого мы не знаем.
     */
    connections: {
      /** Шаг 103 [Р-228]: стратегия по умолчанию для новых предложений аккаунта */
      defaultStrategy: {
        title: 'Default strategy for new offers',
        line: (name: string) => `Default strategy for new offers: ${name}`,
        none: 'None — assign manually', unnamed: 'a strategy without a name', someone: 'a member of this workspace',
        setBy: (who: string, when: string) => `set by ${who}, ${when}`,
        hint: 'New offers found on this channel account get this strategy, as if you pressed Assign. Prices do not move by themselves: repricing of a new offer stays off until you switch it on, and it needs a unit cost and bounds. A change affects only offers found later.',
        save: 'Save default',
        choose: 'Choose the default',
        unavailable: (needs: string) => `not available on this channel: needs ${needs}`,
        assigned: (n: number) => (n === 1 ? 'Assigned to 1 new offer so far' : `Assigned to ${n} new offers so far`),
        notAssigned: (n: number, reason: string) => `not assigned to ${n}: ${reason}`,
        reasons: {
          CHANNEL_PRICING: 'the channel prices the offer itself', NOT_WRITABLE: 'we cannot send prices to the eBay listing (auction or not migrated)',
          STRATEGY_UNAVAILABLE: 'the strategy is no longer available on this channel',
        },
        saved: (name: string) => `Saved. New offers on this channel account will get: ${name}.`,
        errors: {
          unavailable: (needs: string) => `This strategy cannot be the default on this channel: it needs ${needs}.`,
          versionNotActive: 'This strategy has no active version.', disconnected: 'This channel account is disconnected.',
          notFound: 'The strategy or the channel account was not found.', noRight: 'Only the owner or a manager can change the default strategy.',
        },
      },
      noChannels: 'No channel account yet, and connecting channels is not set up on this server yet — the platform team enables it.', 
      title: 'Channel accounts',
      intro: 'You connect a channel yourself: the button opens the consent page of the channel, you allow access there, and the channel sends you back here. A new connection starts in the shadow — the engine works completely and sends nothing to your store.',
      noRight: 'Only the owner or a manager of the workspace connects channel accounts.',
      tokenNote: 'We keep the access of the channel encrypted and never show it — not here, not in emails, not in logs. You can withdraw it at any time in the channel itself; we notice that and tell you.',
      /** Шаг 49 [Р-190, E-21]: что мы на eBay в бою пока не видим — у каждого аккаунта eBay, словами */
      /** Шаг 60 [Р-202]: внешние писатели канала — вопрос при подключении, запись количества по подтверждению владельца, внешние правки */
      otherTools: {
        // Шаг 96 (Б15): неотвеченный вопрос держит путь подключения
        answerToFinish: 'Answer this to finish setup',
        question: 'Does another tool update stock or prices in this channel?',
        unanswered: 'Not answered yet.',
        current: (answer: string) => `Your answer: ${answer}.`,
        answers: { NONE: 'no other tool', STOCK: 'another tool updates stock', PRICES: 'another tool updates prices', STOCK_AND_PRICES: 'another tool updates stock and prices' } as Record<'NONE' | 'STOCK' | 'PRICES' | 'STOCK_AND_PRICES', string>,
        options: { NONE: 'No other tool', STOCK: 'Yes — stock', PRICES: 'Yes — prices', STOCK_AND_PRICES: 'Yes — stock and prices' } as Record<'NONE' | 'STOCK' | 'PRICES' | 'STOCK_AND_PRICES', string>,
        twoRepricers: 'Two repricers on one channel are not allowed: each would react to the prices of the other. Switch off the other tool for this channel — or keep our engine out of it (leave the account in the shadow and do not switch on repricing).',
        answered: 'Answer saved.',
      },
      quantityWrites: {
        off: 'Stock updates to this channel: off — the owner or a manager has to confirm that no other tool manages stock here.',
        on: 'Stock updates to this channel: on — confirmed by the owner or a manager.',
        answerFirst: 'Answer the question above first.',
        otherToolManagesStock: 'Another tool updates stock in this channel: if we sent stock too, the two would overwrite each other. Stock updates stay off until that tool is switched off and the answer is changed.',
        ownerOnly: 'Only the owner or a manager confirms stock updates.',
        hint: (id: string) => `To confirm that no other tool manages stock in this channel, type the channel account ID: ${id}`,
        submit: 'Confirm and allow stock updates',
        confirmed: 'Confirmed: stock updates to this channel are allowed. Enable the synchronization on the Inventory screen.',
        revokeHint: (id: string) => `To revoke, type the channel account ID: ${id}`,
        // Шаг 94: пояснение под полем отзыва — что будет, а не подпись в три предложения
        revokeCaption: 'Another tool starts managing stock here? Stock updates stop at once, unsent ones are dropped, and switching them on again needs a new confirmation.',
        revoke: 'Revoke stock updates',
        revoked: (scopes: number, writes: number, inFlight: number) => `Revoked: stock updates to this channel are off. Synchronization switched off for ${scopes} ${scopes === 1 ? 'offer' : 'offers'}, ${writes} unsent stock ${writes === 1 ? 'update' : 'updates'} dropped.${inFlight > 0 ? ` ${inFlight} ${inFlight === 1 ? 'update' : 'updates'} had already been sent to the channel before the revocation and cannot be recalled; they are not retried.` : ''}`,
      },
      /** Шаг 114: откуда данные аккаунта Amazon — уведомления за сутки или только опрос */
      dataSource: {
        notifications: (when: string, parts: string) => `Data source: Amazon notifications, the last one ${when}; in 24 hours: ${parts}. The check after each price update and the catalog scan keep running alongside.`,
        polling: 'Data source: polling only — no Amazon notifications reached us in 24 hours, and no competitor summary has been read yet. Offer status comes from the check after each price update and from the catalog scan.',
        // Шаг 115 [Р-240]: опрос сводки — источник конкурентов; сколько лет самому давнему чтению
        polled: (minutes: number) => `Data source: polling only — no Amazon notifications reached us in 24 hours. Competitor offers for pricing come from the Amazon competitive summary, read in turns: the oldest reading is ${minutes} min old. Offer status comes from the check after each price update and from the catalog scan.`,
        polledAlongside: (minutes: number) => ` The competitive summary is read in turns too: the oldest reading is ${minutes} min old.`,
        parts: {
          offers: (n: number) => `${n} competitor ${n === 1 ? 'update' : 'updates'}`,
          status: (n: number) => `${n} offer status ${n === 1 ? 'change' : 'changes'}`,
          pricing: (n: number) => `${n} price ${n === 1 ? 'warning' : 'warnings'}`,
        },
      },
      externalEdits: {
        count: (n: number) => `External edits in the last 24 hours: ${n}`,
        note: 'An external edit is a price or a stock quantity in the channel that we did not send and that differs from our target: someone else — another tool or a manual edit — changes this channel.',
      },
      ebayLiveLimits: 'In live mode we do not yet see on eBay the price buyers see or edits made by other programs: our updates are confirmed by the offer record, and the price-basis check is limited.',
      connect: (channel: string) => `Connect ${channel}`,
      connectAnother: (channel: string) => `Connect another ${channel} account`,
      reconnect: 'Renew the access',
      reconnectRevoked: 'Connect again',
      cancel: 'Cancel this connection attempt',
      pending: (until: string) => `Waiting for your consent on the page of the channel — until ${until}.`,
      failed: (why: string) => `The last attempt did not connect: ${why}`,
      platformMissing: (what: string) => `Not available yet: ${what}. Nothing is to be done by you — the button appears as soon as this is in place.`,
      // Шаг 156 (#25): состояние настройки аккаунта — пилюлей в строке аккаунта
      setup: { complete: 'Setup complete', incomplete: (what: string) => `Setup incomplete: ${what}`, missing: { RECONNECT: 'connect again', ACCESS: 'waiting for access', OTHER_TOOLS: 'answer the other-tools question' } },
      states: {
        NOT_CONNECTED: 'not connected',
        AWAITING_CONSENT: 'waiting for your consent',
        AWAITING_PLATFORM: 'waiting for access of the platform',
        AWAITING_ACCESS: 'waiting for access',
        SHADOW: 'shadow: connected, nothing is sent to your store',
        LIVE: 'live: prices are sent to your store',
        REVOKED: 'access withdrawn in the channel',
      } as Record<string, string>,
      progress: {
        discovering: 'Looking for your offers in the channel — the first ones appear here within minutes.',
        shadow: (offers: number, decisions: number) => `Found ${offers} offers; the shadow made ${decisions} decisions in the last 24 hours.`,
        shadowWaiting: (offers: number) => `Found ${offers} offers. The shadow starts counting once the offers have costs, bounds and a strategy — continue in Setup: without a declared cost the engine does not start, not even in the shadow.`,
        live: (offers: number) => `${offers} offers found in the channel.`,
        unmanaged: (unmanaged: number, writable: number) => `Of them we can update ${writable}; ${unmanaged === 1 ? '1 is' : `${unmanaged} are`} not open to our updates (for eBay: listings not under the Inventory API, which only the owner or a manager can migrate, or auctions, which are never managed).`,
        awaitingAccess: (what: string) => `Missing: ${what}.`,
      },
      discovery: {
        // Шаг 57 (ревью шага 56, находка 5): честная граница — остаток текущего круга, пауза до нового (сутки после закрытия, плюс час
        // захода) и ещё один круг: листинг, появившийся позади курсора, текущий круг уже не увидит
        // Шаг 58 (ревью шага 56, находка 9): пояснение о старых листингах eBay — только у аккаунта eBay
        running: (h: number, hadCircle: boolean, ebay: boolean) => `Catalog discovery: the current circle has been running ${h < 1 ? 'less than an hour' : `${h} h`}${hadCircle ? '' : ' (the first one)'} — an offer only a full circle sees${ebay ? ' (older eBay listings)' : ''} appears within about two circles and a day; the hours are named once a circle closes.`,
        completed: (h: number, at: string, boundH: number, ebay: boolean) => `Catalog discovery: the last full circle took ${h < 1 ? 'less than an hour' : `${h} h`}, closed ${at} — an offer only a full circle sees${ebay ? ' (older eBay listings)' : ''} appears within about ${boundH} h (two circles and a day), if the next circle is not longer than the last one.`,
      },
      // Шаг 117 (P0-16): источник каталога витрины — отчёт Amazon или поиск; поиск, упёршийся в предел, говорит это словами
      catalog: {
        incompletePill: 'may be incomplete',
        report: (store: string, n: number, when: string) => `${store}: the catalog comes from Amazon's catalog report — ${n} offers, read ${when}.`,
        // Шаг 122 (П7, A-39): SKU отчёта, которых поиск подробностей не вернул — число, первые 20 по имени, остальные числом
        notFound: (n: number, skus: readonly string[], more: number) => ` Not found when we asked Amazon for details, so not in the catalog this circle: ${n} — ${skus.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
        search: (store: string, n: number | null, when: string, incomplete: boolean) => `${store}: Amazon did not give us its catalog report, so the catalog was read by search, ${when}${n === null ? '' : `; Amazon counts ${n} offers`}${incomplete ? ' — search stops at 1,000 offers, so the catalog may be visible only in part' : ''}.`,
      },
      authorization: {
        revoked: 'Access was withdrawn in the channel: connect again to continue.',
        external: 'Access is configured by the platform, not through this screen.',
        obtained: (when: string) => `Access granted ${when}; not checked yet.`,
        verified: (when: string, failures: number) => `Access last confirmed by the channel ${when}${failures > 0 ? ` (${failures} checks failed since)` : ''}.`,
      },
      marketplaces: {
        A1PA6795UKMFR9: 'amazon.de',
        ATVPDKIKX0DER: 'amazon.com',
        EBAY_DE: 'ebay.de',
        EBAY_US: 'ebay.com',
        WALMART_US: 'walmart.com',
      } as Record<string, string | undefined>,
      missing: {
        AMAZON_APPLICATION: 'our Amazon application (SP-API) is not registered yet',
        EBAY_DEVELOPER_KEYS: 'our eBay developer keys are not issued yet',
        WALMART_API_KEYS: 'our Walmart API keys are not issued yet — until then Walmart runs on the simulator',
        EBAY_ACCOUNT_DELETION_ENDPOINT: 'eBay account deletion notifications are not received for this region — eBay cannot be connected until our address is registered in the eBay developer portal',
      } as Record<string, string | undefined>,
      failures: {
        DENIED: 'you declined on the page of the channel',
        EXPIRED: 'the consent came back too late — start again',
        EXCHANGE_REVOKED: 'the channel did not accept the consent code — start again',
        EXCHANGE_PLATFORM: 'the channel refused our application — this is on our side; please try again later',
        EXCHANGE_TRANSIENT: 'the channel did not answer — start again in a few minutes',
        SELLER_TAKEN: 'this channel account is already connected elsewhere',
        MFA_REQUIRED: 'renewing an existing connection needs two-factor authentication (2FA)',
        BAD_CALLBACK: 'the return from the channel did not belong to this connection — start again',
      } as Record<string, string | undefined>,
      errors: {
        badMarketplaces: 'Choose storefronts of one region.',
        unavailable: 'This channel cannot be connected yet.',
        unknownState: 'This return does not belong to a connection started in this account. Start again from this screen.',
        // Шаг 125 (П6): log-in URI Amazon — вкладка не начинала подключение, или Amazon прислал адрес, куда мы не продолжаем
        loginWithoutConnect: 'This browser tab did not start a connection to Amazon. Open Channels, choose Connect Amazon and allow access in Seller Central from there.',
        loginRefused: 'Amazon sent an address we do not continue to, so nothing was connected. Start again from Channels; if it happens again, tell the platform team.',
        expired: 'The consent came back too late. Start again from this screen.',
        alreadyDone: 'This connection is already finished.',
        denied: 'You declined on the page of the channel. Nothing was connected.',
        exchange: 'The channel did not confirm the consent. Nothing was connected; start again.',
        identityUnknown: 'eBay does not tell us which seller signed in, so a second eBay connection could be the same seller twice. Reconnecting eBay becomes possible once we can identify the seller.',
        sellerTaken: 'This channel account is already connected — in another TMPrice workspace or as another channel account. Nothing was connected; contact support if this is unexpected.',
        mfa: 'Renewing the access of an existing connection needs two-factor authentication (2FA). Sign in again with it and repeat.',
        connected: (reconnected: boolean): string => reconnected ? 'Access renewed. The account works as before.' : 'Connected. The account starts in the shadow; your offers appear within minutes.',
        // Шаг 60 [Р-202]: ответ о других инструментах и подтверждение записи количества — каждый исход своим текстом
        badAnswer: 'Choose one of the answers.',
        accountNotFound: 'This channel account is not connected in this TMPrice workspace.',
        answerConflictConfirmed: 'Stock updates to this channel are already confirmed: with another tool updating stock here, the two would overwrite each other. This answer is not accepted.',
        notOwner: 'Only the owner or a manager confirms or revokes stock updates to a channel.',
        alreadyConfirmed: 'Stock updates to this channel are already confirmed.',
        notConfirmedToRevoke: 'Stock updates to this channel are not confirmed: there is nothing to revoke.',
        confirmationMismatch: 'The typed text does not match the channel account ID. Type it exactly as shown.',
        answerFirst: 'Answer first whether another tool updates stock or prices in this channel.',
        otherToolManagesStock: 'You told us another tool updates stock in this channel: our stock updates would overwrite it and it would overwrite ours. Stock updates stay off; switch that tool off and change your answer first.',
      },
    },
    shadow: {
      /** Шаг 82: подпись графика в hero тени */
      chartToday: 'Today', chartPartialDay: 'partial day',
      /** Шаг 84: сводка экрана — списком «показатель — значение», оговорки — сноской под ним (смысл тот же, что у строк summary) */
      list: {
        period: 'Period', floorHeld: 'Price landed exactly on the floor', floorHeldHint: 'the floor decided it, and without the floor it would have gone lower',
        ceilingHeld: 'Price landed exactly on the ceiling', times: (n: number) => `${n} times`, held: 'Updates held back by the shadow',
        heldSplit: (all: number, prices: number, stock: number) => `${all} — prices ${prices}, stock ${stock}`,
        budget: 'Would have used the external edit budget of the channel', about: (n: number) => `about ${n}`,
        budgetNote: 'Approximate: the day boundary of the storefront is not confirmed, so the budget cannot be split by day.',
        // Шаг 144 (аудит UX, 1.2–1.3): событие — одно удержание (эпизод); сумма — разница предложенных цен, не прибыль
        savings: 'Proposed price differences held by your floor', savingsHolds: (events: number, offers: number) => `${events} ${events === 1 ? 'cut' : 'cuts'} blocked, ${offers} ${offers === 1 ? 'offer' : 'offers'} — each blocked cut counted once, however many checks it took`,
      },
      // Шаг 96 (аудит А1–А3): у каждой плитки — подпись, что значит число; «удержано» — цены, которые мы НЕ отправили в магазин
      stats: { changes: 'Price would change', changesSub: 'times the price would have moved', held: 'Held back', heldOne: 'Would change — held back', heldOneSub: 'price changes shadow mode did not send to your store', heldOneDiffers: (n: number) => `${n} approved price ${n === 1 ? 'decision' : 'decisions'} in the same period`, heldSub: 'price changes we did NOT send to your store', savings: 'Price reductions your floor prevented', notForecast: 'not realized profit',
        // Шаг 145 (аудит UX, 1.2): период у чисел, и что число — ссылка на свою выборку
        caption: (phrase: string) => `Counts ${phrase}. Click a number to open the list it was counted from.`,
        savingsSub: (events: number, offers: number) => `in proposed price differences · ${events} ${events === 1 ? 'cut' : 'cuts'} blocked on ${offers} ${offers === 1 ? 'offer' : 'offers'} — not realized profit` },
      // Шаг 96 (Б13, Б16, В21): копирование имени аккаунта, вид удержанного, сворачиваемые блоки
      kinds: { PRICE: 'price', QUANTITY: 'stock' } as Record<string, string | undefined>,
      heldTableTitle: (n: number) => `Every held change, one by one (${n})`,
      moreTitle: 'Good to know',
      title: 'Shadow mode',
      intro: 'Nothing is sent to your store: the engine runs in full, and every change below was held back. Competitor data, checks, strategy, bounds and the explanation all run as they would when prices are sent.',
      modes: { SHADOW: 'shadow (nothing is sent to your store)', LIVE: 'live (prices are sent to your store)' },
      changed: (from: string, when: string) => `switched from ${from} at ${when}`,
      confirmationHint: (account: string) => `To start sending prices to your store, type the account name exactly: ${account}`,
      period: (days: number) => `Last ${days} days`,
      liveButton: 'Start sending prices',
      shadowButton: 'Back to shadow',
      mfaHint: 'Once switched on, prices are really sent to your store. Only the owner or a manager can switch it on, and it needs two-factor authentication (2FA); going back to shadow needs neither.',
      none: 'Nothing was held in this period: either the engine found no reason to change a price, or the offers are not switched on yet.',
      quantity: (n: number) => `${n} pieces`,
      columns: { offer: 'Offer', value: 'Would have been sent', when: 'Held at', why: 'Why this price', account: 'Channel account', mode: 'Mode', action: 'Sending prices' },
      errors: {
        live: 'Sending prices is switched on: the next price decisions are sent to your store.',
        shadow: 'Back in the shadow: nothing is sent to your store any more.',
        mfa: 'Starting to send prices needs two-factor authentication (2FA). Sign in again with it and repeat.',
        notOwner: 'Only the owner or a manager can start sending prices.',
        /** Шаг 89: обратно в тень — право владельца и менеджера */
        noShadowRight: 'Only the owner or a manager switches an account back to shadow mode.',
        confirmation: 'The typed text does not match the account name. Type it exactly as shown.',
        marketplacesInvisible: (list: string) => `Sending prices cannot be switched on: this account names no storefront we know (${list || 'none named'}). Connect its storefronts, or it stays in the shadow.`,
        /** Шаг 68 (K2): отказ перевода в бой — витрина словами, что не подтверждено и кто подтверждает */
        liveClosed: (storefront: string, property: string, where: string) => `Sending prices to ${storefront} cannot be switched on: the ${property.toLowerCase()} of this storefront is not confirmed yet. ${where} Until then the shadow keeps working — you keep seeing what the engine would do, and nothing is sent to your store.`,
        liveClosedUnknown: 'Sending prices cannot be switched on: we cannot confirm what we need to know about the storefronts of this account — one of them may not be a storefront we support yet. The shadow keeps working meanwhile.',
        modeMismatch: 'The account is already in that mode — someone switched it while this screen was open.',
        /** Шаг 119 (P0-09): эта среда не пишет в каналы ничего — база закрыта для боевых записей */
        liveWritesForbidden: 'Sending prices cannot be switched on here: this environment never sends anything to a channel — live writes are switched off on its database. Demo workspaces are the exception. The shadow keeps working.',
        // Шаг 136 (отложенное «128»): бой закрыт, пока включены предложения с рамками Amazon без прочитанных значений — список и что сделать
        boundsUnread: (count: number, offers: string, more: number) => `Sending prices stays off: ${count === 1 ? '1 enabled offer has' : `${count} enabled offers have`} Amazon Min/Max price limits whose values we cannot read: ${offers}${more > 0 ? ` and ${more} more` : ''}. For each of them, remove the limits in Seller Central or turn repricing off (Offers → Turn off), then try again. Nothing was changed; the shadow keeps working.`,
      },
      noAccounts: 'No channel account is connected yet. Every new channel account starts here, in shadow mode: you see what the engine would do before anything is sent to your store.', 
      noAccess: {
        AWAITING_ACCESS: 'Nothing to switch on yet: this account is still waiting for access. What is missing is listed under Channel accounts.',
        REVOKED: 'Access was withdrawn in the channel. Connect again under Channel accounts before you start sending prices.',
      },
      volume: (offers: number, scopes: number) => `${offers} offers, ${scopes} of them with the engine on`,
      properties: {
        title: 'What we are still checking about your stores',
        // Шаг 96 (А4): каждая строка — людскими словами; первой строкой — что от продавца ничего не нужно, если это так
        nothingNeeded: 'Nothing is needed from you.',
        human: {
          DAY_BOUNDARY: 'When the store’s day starts — it decides which day a price belongs to and when the daily edit limit resets.',
          PRICE_TAX_BASIS: 'Whether the store’s price includes tax.',
          QUANTITY_SCOPE: 'Whether one stock number covers one store or a whole region.',
        } as Record<string, string | undefined>,
        humanStatus: {
          CONFIRMED: 'Confirmed.',
          CONSERVATIVE: 'Not confirmed yet — until then we use the safe assumption.',
          UNKNOWN: 'Not known yet — prices are not sent to this store until it is.',
        } as Record<string, string | undefined>,
        humanCloses: {
          SHADOW_READ: 'Our team confirms it from the trial week.',
          FIRST_LIVE_WRITE: 'The first price really sent to the store confirms it.',
          CHANNEL_SUPPORT: 'Only the channel can confirm it; the question is with them.',
        } as Record<string, string | undefined>,
        unknownValue: 'not known',
        someProperty: 'a property',
        /** Шаг 68 (K2): значения ревизии витрин словами */
        valueWords: {
          'GROSS / VAT_INCLUDED': 'gross, VAT included',
          'NET / SALES_TAX_EXCLUDED': 'net, sales tax added at checkout',
          ACCOUNT_REGION_SKU: 'one value per SKU for the whole region',
          ACCOUNT_MARKETPLACE_SKU: 'one value per SKU per storefront',
          ACCOUNT_OFFER: 'one value per offer, shared by all storefronts of the offer',
        } as Record<string, string | undefined>,
        /** Кто подтверждает свойство — по способу закрытия из ревизии витрин */
        confirmWhere: {
          // Ревью шага 68, находка 2: ни автоматики, ни срока — подтверждение ставит команда платформы руками, и текст это говорит
          SHADOW_READ: 'It can be confirmed from what the channel shows while you are in the shadow; our team does that by hand, and there is no date for it yet. Nothing is needed from you — the Shadow mode screen shows it once it is confirmed.',
          FIRST_LIVE_WRITE: 'It can only be confirmed by prices really sent to your store, so it is not something the shadow can settle; there is no date for it yet.',
          CHANNEL_SUPPORT: 'Only the channel can confirm it — through its support or its documentation; the question is open and there is no date for an answer. Nothing is needed from you — the Shadow mode screen shows it once it is confirmed.',
        } as Record<string, string | undefined>,
        confirmWhereUnknown: 'The Shadow mode screen lists how it gets confirmed.',
        /** Шаг 69 [Р-204]: граница суток — процесс недели тени, а не ожидание ответа канала */
        dayBoundaryProcess: 'This is usually settled within a week of shadow mode: after seven days of shadow decisions our team checks your shadow data — for a channel with a daily edit budget, that the budget would hold in any 24 hours whatever the day boundary of the channel is — and then sending prices to your store can be switched on. Nothing is needed from you.',
        names: {
          DAY_BOUNDARY: 'Day boundary of the price history',
          PRICE_TAX_BASIS: 'Tax basis of the price',
          QUANTITY_SCOPE: 'Scope of a stock update',
        } as Record<string, string | undefined>,
        statuses: {
          CONFIRMED: 'confirmed',
          CONSERVATIVE: 'conservative value, question open',
          UNKNOWN: 'not known — prices are not sent to this store until it is',
        } as Record<string, string | undefined>,
        closesBy: {
          SHADOW_READ: 'the shadow closes it: we read the channel for real and send nothing',
          FIRST_LIVE_WRITE: 'only the first price really sent to the store closes it: in the shadow there is no sent price to compare with',
          CHANNEL_SUPPORT: 'only the channel can answer it — support or its documentation',
        } as Record<string, string | undefined>,
        blocksLive: (list: string) => `Sending prices cannot be switched on yet: we do not know ${list}. The shadow keeps working, and you keep seeing what the engine would do.`,
      },
      digest: {
        subject: (tenant: string) => `TMPrice: what the engine would have done this week (${tenant})`,
        intro: (tenant: string, accounts: number, zone: string) => `Your workspace "${tenant}" runs ${accounts} channel ${accounts === 1 ? 'account' : 'accounts'} in shadow mode: the engine works completely and sends nothing to your store. Here is what it would have done last week (Monday to Sunday, ${zone}). The Shadow mode screen counts the last seven days up to now, so its numbers differ from this email.`,
        cta: 'If these numbers look right, start sending prices to your store in the console — Shadow mode screen. The owner or a manager can do it, with two-factor authentication (2FA).',
        previewIntro: (tenant: string, accounts: number) => `Your workspace "${tenant}" runs ${accounts} channel ${accounts === 1 ? 'account' : 'accounts'} in shadow mode: the engine works completely and sends nothing to your store. Here is what it would have done in the last seven days.`,
        previewTitle: 'Weekly email — preview',
        previewSynthetic: 'Demo: synthetic data. This is the email a seller in shadow mode receives every Monday; the real one covers the previous week, Monday to Sunday in your time zone.',
        historyTitle: 'Weekly reports we sent you',
        notDelivered: 'not delivered yet',
        delivered: (when: string, kind: string) => `delivered ${when}${kind === 'DRY_RUN' ? ' (dry run: the email was built and sent nowhere)' : ''}`,
      },
      wouldSpend: 'would have used the edit budget of the channel',
      cannot: 'The screen does not promise earnings: whether a buyer would have bought at that price is not something we know.',
      summary: {
        period: (from: string, to: string) => `Period: ${from} — ${to}`,
        decisions: (all: number, changes: number) => `Decisions made: ${all}; of them the price would have changed ${changes} times`,
        floorHeld: (n: number) => `The price landed exactly on the floor ${n} times — the floor decided it, and without the floor it would have gone lower`,
        ceilingHeld: (n: number) => `The price landed exactly on the ceiling ${n} times`,
        held: (all: number, prices: number, quantities: number) => `Updates held back by the shadow: ${all} (prices ${prices}, stock ${quantities})`,
        budget: (n: number, approximate = false) => approximate
          ? `Of them about ${n} would have used the external edit budget of the channel — approximate: the day boundary of the storefront is not confirmed, so the budget cannot be split by day`
          : `Of them ${n} would have used the external edit budget of the channel`,
        savings: (money: string, events: number) => `Your floor prevented ${events} price ${events === 1 ? 'reduction' : 'reductions'}: ${money} in aggregate proposed price differences`,
        savingsNote: 'Not realized profit: whether a buyer would have bought at the lower price is something we do not know. One event is one hold, however many times the price was re-checked while it lasted; several events may be the same SKU.',
      },
    },
    alerts: {
      subject: (severity: string, what: string, tenant: string) => `TMPrice ${severity}: ${what} (${tenant})`,
      severity: { CRITICAL: 'urgent', WARNING: 'attention' },
      tenantLine: (tenant: string) => `Workspace: ${tenant}`,
      channelLine: (channel: string, marketplaces: string) => `Channel: ${channel} (${marketplaces})`,
      whenLine: (when: string) => `Happened: ${when}`,
      codeLine: (code: string) => `Event code: ${code} (name it when you ask us about the event)`,
      firstStepLine: (step: string) => `First step: ${step}`,
      digestSubject: (count: number, tenant: string) => `TMPrice: ${count} events of the last hour (${tenant})`,
      digestIntro: (count: number) => `${count} events that do not need an immediate reaction happened in the last hour:`,
      digestRow: (code: string, what: string, count: number, when: string) => `- ${what} (${code}) — ${count} times, last at ${when}`,
      digestFirstStep: 'First step: open the console and check the offers of the channels named above.',
      repeated: (count: number, last: string) => `This happened ${count} times, the last at ${last}. One email for all of them.`,
      unknown: (code: string) => `event ${code}`,
      unknownStep: 'Open the console: the event is recorded there with its details.',
      digestDetailsMore: (count: number) => `…and ${count} more of these.`,
      codes: {
        // --- События ПРОДАВЦА: письмо уходит владельцу тенанта, и «первый шаг» — то, что делает он сам ---
        PRICING_STOPPED_BY_PERSON: { what: 'pricing is stopped by a person', step: 'If this was not you, remove the stop in the console and check who did it: the author is in the audit log.' },
        PRICING_RESUMED_BY_PERSON: { what: 'pricing was resumed by a person', step: 'If this was not you, check in the audit log who resumed it, and stop pricing again if the reason for the stop still holds.' },
        PRICING_CHANNEL_HALTED: { what: 'a storefront is halted: competitor prices shifted all at once', step: 'Open the console: on this storefront prices derived from competitor data stand still, while fixed and margin-based prices keep running. Look at a few offers in the channel back office before you lift the halt.' },
        PRICING_CHANNEL_RESUMED: { what: 'the halt of a storefront was lifted, competitor-derived prices run again', step: 'Check the first price changes after the release in the console: they show whether the competitor data is sound again.' },
        PRICING_CHANNEL_DISTRUSTED: { what: 'the channel shows a price other than the one we sent', step: 'Open the console: prices of this channel are stopped until a person lifts the distrust. Compare our price with the price in the channel back office.' },
        PRICING_CHANNEL_TRUST_RESTORED: { what: 'the distrust of the channel was lifted and prices run again', step: 'Check in the console whether the channel shows the next prices exactly as we sent them.' },
        PRICING_BOUND_UNRESOLVABLE: { what: 'the price bounds of an offer cannot be computed', step: 'Open the offer in the console: the minimum price, the maximum price or the input the minimum margin is computed from is missing. Without both bounds the price stays unchanged.',
          // Шаг 102: пол выше потолка — суть словами: цены заморожены, что сделать
          detail: (d: Readonly<Record<string, unknown>>) => (d.cause === 'MARGIN_FLOOR_ABOVE_MAX_PRICE' ? `${d.offer ? `${String(d.offer)}: ` : ''}floor above ceiling — prices frozen. Raise the maximum price or enable clearance.` : ''),
        },
        PRICE_REJECTED_BY_BOUND: { what: 'a computed price was rejected by a bound', step: 'Open “Why this price” in the console: it says which bound held. Widen the bound if it is set too tight; otherwise nothing is to be done.' },
        PRICE_GATE_INTERNAL_VIOLATION: { what: 'an internal check stopped a price right before sending', step: 'The price was NOT sent and nothing is to be done by you. Contact us with the event code: we see the event as well.' },
        CURRENT_PRICE_OUTSIDE_BOUNDS: { what: 'the current price of an offer lies outside your bounds', step: 'Open the offer in the console: either the price was changed by hand in the channel back office, or the bounds no longer match the unit cost.' },
        PRICE_WRITE_SCOPE_BLOCKED: { what: 'an offer is blocked: its price change did not go through', step: 'Open the offer in the console: the reason of the refusal is shown there. Most refusals need an action in the channel back office.' },
        // Р-212 (шаг 74): старт лестницы к полу — один раз на лестницу; суммы и число ступеней — из события
        PRICE_LADDER_STARTED: {
          what: 'a price below your floor is being raised to it step by step',
          step: 'Nothing to do: every step stays within your step limit. To reach the floor faster, raise the step limit; if the floor looks too high, check the unit cost and the minimum margin in the console.',
          detail: (d: Readonly<Record<string, unknown>>, n: AlertNumbers) => `${String(d.offer)}: ${n.money(Number(d.currentMinor), String(d.currency))} → ${n.money(Number(d.floorMinor), String(d.currency))}, about ${Number(d.steps)} steps of at most ${n.percentBp(Number(d.stepLimitBp))} each, one step every ${Number(d.paceMinutes)} minutes at most.`,
        },
        // Шаг 102 [Р-227]: распродажа закончилась по дате — пол снова расчётный, цена вернётся к нему лестницей
        CLEARANCE_ENDED: {
          what: 'clearance of an offer ended on its date — the floor is the computed one again',
          step: 'Nothing to do: the price climbs back to the floor within your step limit. If the sale must go on, enable clearance again on the floor page of the offer.',
          detail: (d: Readonly<Record<string, unknown>>, n: AlertNumbers) => `${String(d.offer)}: ${Number(d.steps) > 0 ? `the price returns to the floor ${n.money(Number(d.floorMinor), String(d.currency))} in about ${Number(d.steps)} ${Number(d.steps) === 1 ? 'step' : 'steps'} (~${Number(d.minutes)} minutes).` : 'the price is already at or above the floor.'}`,
        },
        // Шаг 120 (P1-04): оценка комиссии кончается — за 14 суток предупреждение, в момент истечения — цены замерзают
        FEE_ESTIMATE_EXPIRING: {
          what: 'the fee estimate of some offers ends soon — after that their prices stop changing',
          step: 'Before the date, import your unit cost file again with the fee_percent and fixed_fee columns (Costs & floors): a new estimate lasts 90 days.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'offer' : 'offers'}; the first one ends in ${Number(d.days)} ${Number(d.days) === 1 ? 'day' : 'days'}: ${String(d.offer)}.`,
        },
        // Шаг 142 (решение владельца по строке «140»): в распродаже цена не замерзает — продажа идёт на пол распродажи, убыток мог устареть
        FEE_ESTIMATE_CLEARANCE: {
          what: 'the fee estimate of some offers on clearance ends soon or has ended — they keep selling at your clearance floor, but the loss per piece you confirmed may no longer be accurate',
          step: 'To see the current loss per piece, import your unit cost file again with the fee_percent and fixed_fee columns (Costs & floors). If clearance ends while the estimate is out of date, these prices stop changing.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'offer' : 'offers'} on clearance; ${Number(d.days) === 0 ? 'the first one has already ended' : `the first one ends in ${Number(d.days)} ${Number(d.days) === 1 ? 'day' : 'days'}`}: ${String(d.offer)}.`,
        },
        FEE_ESTIMATE_EXPIRED: {
          what: 'the fee estimate of some offers has ended — their prices no longer change',
          step: 'Import your unit cost file again with the fee_percent and fixed_fee columns (Costs & floors). Until then each price stays where it is.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'offer' : 'offers'}, for example ${String(d.offer)}.`,
        },
        PRICE_WRITE_NOT_SENT: { what: 'a price change was not sent to the channel', step: 'Open the price feed in the console and check the offers of this channel.' },
        QUANTITY_WRITE_SCOPE_BLOCKED: { what: 'stock updates of an offer are blocked: the channel refused a stock update and the offer waits for a person', step: 'Open the Inventory screen in the console, check the offer and the answer of the channel, then release the block.' },
        QUANTITY_WRITE_NOT_SENT: { what: 'a stock update was not sent to the channel, so the channel may show a stock we did not intend', step: 'Open the Inventory screen in the console and check this offer: the reason is shown next to the update. If stock updates were revoked on purpose, nothing else is needed.' },
        DISCOVERY_PAGE_LIMIT_REACHED: { what: 'offer discovery reached its page limit before the channel had returned every offer', step: 'Offers beyond the limit are not in the catalog yet. Contact us with the event code — the limit will be adjusted for your catalog.' },
        INBOUND_SOURCE_SILENT: { what: 'your stock system has not sent a stock figure for a day after confirming a shipped order — we keep subtracting the shipped pieces so the channels do not show what has left', step: 'Check that your system still sends stock through the Inbound API. Once it sends a figure newer than the order confirmation, the subtraction ends by itself.' },
        ORDER_LINES_FIRST_WINDOW_CAPPED: { what: 'the first reading of orders for a newly connected account did not go back to the moment of connection — only the last day was read', step: 'Orders placed earlier are expected to be in your stock source already. If an older order changed your stock, correct the stock in the source; contact us with the event code if this repeats.' },
        ORDER_LINES_PAGE_LIMIT_REACHED: { what: 'reading the orders reached the page limit of one run', step: 'Nothing is lost: what was read is recorded and the next run continues from the same place. If the alert keeps repeating for hours, contact us with the event code.' },
        DISCOVERY_CIRCLE_RESET: { what: 'offer discovery failed again at the same place and starts its circle over', step: 'Usually nothing is to be done: the next circle reads the catalog again. If the alert repeats, contact us with the event code.' },
        CHANNEL_PAGE_CURSOR_REPEATED: { what: 'the channel returned a page it had already given, so reading stopped early', step: 'Nothing is lost: what was read is kept and the next run reads the same window again. If the alert repeats, contact us with the event code.' },
        PRICE_WRITE_BLOCKED_BY_RECHECK: { what: 'a price change was held right before sending: the floor had changed in the meantime', step: 'Usually nothing is to be done — the price is recomputed with the new cost. If the message repeats for the same offer, check its unit cost.' },
        PRICE_WRITE_DISPATCH_ERROR: { what: 'a waiting price change could not be sent off', step: 'Check the state of the channel account in the console: expired credentials are the most common cause.' },
        PRICING_COMMIT_CONFLICT: { what: 'a price decision was discarded because the bounds changed while it was being made', step: 'Nothing is to be done: the decision is repeated with the new bounds. If the message keeps repeating, check who is changing the bounds right now.' },
        PRICING_COMMIT_FAILED: { what: 'a price decision could not be stored', step: 'Nothing was sent. If prices do not change for more than an hour, contact us with the event code.' },
        COMPETITOR_SNAPSHOT_REJECTED: { what: 'competitor data was discarded as implausible', step: 'The price stays unchanged until plausible data arrives. Check in the channel back office whether the offer is still listed correctly there.' },
        COMPETITOR_UNIT_SCALE_SUSPECT: { what: 'a competitor price arrived shifted by exactly a factor of 100', step: 'Open the affected offer in the console: the price was not used. We are checking the source as well.' },
        NOTIFICATION_LOSS_SUSPECTED: { what: 'the channel probably did not report some competitor price changes', step: 'The affected offers are polled instead of waited for. If the message repeats daily, contact us.' },
        NOTIFICATION_LATE: { what: 'notifications of the channel arrive late', step: 'Prices keep being computed, only on slightly older data. Check in the console when the last observation arrived.' },
        OFFER_PRICING_HEALTH: { what: 'the channel reports a problem with the price of an offer', step: 'Open the offer in the channel back office: such reports usually concern a price the channel considers implausible.' },
        OFFERS_WITH_CHANNEL_PRICING: { what: 'the automatic pricing of the channel is switched on for some offers', step: 'Open the offer list in the console: our engine does not work for those offers. Switch the pricing rule off in the channel back office if we are to run the prices.' },
        KAUFLAND_SMART_PRICING_ACTIVE: { what: 'Smart Pricing is active for an offer at Kaufland', step: 'While Smart Pricing runs, Kaufland sets the price, not we. Switch it off in the Kaufland cabinet if we are to run the prices.' },
        KAUFLAND_SUBSCRIPTION_EVENT_REJECTED: { what: 'Kaufland rejected an event notification', step: 'Competitor data is polled until notifications arrive again. If the message repeats daily, contact us.' },
        KAUFLAND_WEBHOOK_SIGNATURE_INVALID: { what: 'a message with a wrong signature pretended to be Kaufland', step: 'The message was discarded. Tell us if you have just re-configured the webhook yourself.' },
        KAUFLAND_TENANT_MISMATCH: { what: 'a Kaufland account does not belong to the workspace it was used for', step: 'Open Channel accounts in the console: nothing is sent for this account until the assignment is right.' },
        KAUFLAND_ACCOUNT_UNAVAILABLE: { what: 'the Kaufland account cannot be used at the moment', step: 'Check the credentials of the account in the console: expired keys are the most common cause.' },
        AMAZON_RESPONSE_MISMATCH: { what: 'Amazon answered a price or stock update about a different offer than the one we sent: the answer was not used, and the update is being checked by reading the offer back', step: 'No action is needed right away. If the offer turns out unchanged, the update is sent again; if Amazon keeps answering about another offer, updates to this offer stop and it is shown as blocked — then tell us, the cause is on the Amazon side or in our check.' },
        AMAZON_TENANT_MISMATCH: { what: 'an Amazon account does not belong to the workspace it was used for', step: 'Open Channel accounts in the console: nothing is sent for this account until the assignment is right.' },
        WALMART_TENANT_MISMATCH: { what: 'a Walmart account does not belong to the workspace it was used for', step: 'Open Channel accounts in the console: nothing is sent for this account until the assignment is right.' },
        EBAY_TENANT_MISMATCH: { what: 'an eBay account does not belong to the workspace it was used for', step: 'Open Channel accounts in the console: nothing is sent for this account until the assignment is right.' },
        EBAY_ACCOUNT_UNAVAILABLE: { what: 'the eBay account cannot receive our updates (disconnected or not found)', step: 'Open Channel accounts in the console and connect eBay again if the account should stay active.' },
        SCHEDULED_RECOMPUTE_FAILURES: { what: 'the daily recalculation of fixed and margin prices failed for some offers', step: 'The other offers were calculated; the failed ones are retried on the next run. Contact us if this keeps repeating.' },
        EBAY_BUYER_PRICE_VAT_ON_TOP: { what: 'eBay shows buyers your price plus VAT: buyers pay the tax rate more than the price we send (also reported in shadow mode)', step: 'Check in your eBay account whether your prices count as gross prices (business account, VAT). Until that is settled this storefront is not treated as a wrong price basis — review your prices before going live.' },
        EBAY_OFFER_LISTING_DIVERGENCE: { what: 'the live eBay listing price differs from the price we recorded for the offer: another program edits this listing', step: 'Check which tools still edit this listing through the Trading API; their changes override ours and are not visible to repricing.' },
        // Шаг 49 [Р-189, E-22]: режим пакетов eBay; [Р-192]: удаление данных пользователем eBay — оба поднимает функция базы (0142)
        EBAY_MULTI_SKU_REFUSED: { what: 'eBay refused to update several products in one call for this account: from now on we send your eBay price and stock changes one product per call', step: 'Nothing is to be done by you: the changes still arrive, only with more calls. We have asked eBay whether several products per call are allowed and switch back only after an answer.' },
        EBAY_BATCH_OUTCOME_NOT_RECORDED: { what: 'we could not store whether eBay accepts several products in one call for this account', step: 'Your changes were sent and their results recorded; only the batch mode stays as it was and is checked again with the next batch. Contact us if this repeats.' },
        LISTING_NOT_BUYABLE: { what: 'the channel stopped selling an offer that TMPrice prices', step: 'Open the offer in the channel back office and look at its issues: a price outside the price limits set in the channel is a common cause. TMPrice keeps calculating and sending its price.' },
        LISTING_STATUS_NOT_RECORDED: { what: 'we could not store the offer status read after a price update', step: 'The price update and its result were recorded; only the offer status waits for the next read or notification. Contact us if this repeats.' },
        EBAY_ACCOUNT_DELETED_BY_USER: { what: 'the eBay user of this account asked eBay to delete their data: we deleted the access tokens and disconnected the account', step: 'Nothing is sent to this eBay account any more. It can be connected again only with a new consent on eBay — open Channel accounts in the console if this account should keep working.' },
        C10_OTHER_TOOLS: { what: 'before migrating an eBay listing: other programs that edit it through the Trading API must be named', step: 'Declare every tool that edits this eBay listing; after migration their edits and ours diverge.' },
        C11_OUT_OF_STOCK_CONTROL: { what: 'before migrating an eBay listing: out-of-stock control is off', step: 'Turn on out-of-stock control in your eBay settings so that quantity 0 does not end the listing.' },
        C13_SITE_UNCONFIRMED: { what: 'before migrating an eBay listing: its eBay site could not be matched to a storefront of this account — the listing was placed by its currency', step: 'Check on eBay which site the listing is on; migrate it only if it belongs to the storefront shown here.' },
        C12_VARIATIONS: { what: 'before migrating an eBay listing: it has variations — the 250 daily edits are shared by all of them, and a variation price cannot be confirmed on the live listing', step: 'Decide whether this listing should be repriced at all; prices of its variations stay unconfirmed until eBay confirms how to read them.' },
        AMAZON_ACCOUNT_UNAVAILABLE: { what: 'the Amazon account cannot be used at the moment', step: 'Check the credentials of the account in the console: an expired application access is the most common cause.' },
        AMAZON_NOTIFICATION_SELLER_MISMATCH: { what: 'an Amazon notification names a seller other than the account it came through', step: 'Open Channel accounts in the console: the notification was not used.' },
        // Шаг 43 [Р-177]: отзыв авторизации продавцом на стороне канала — не тихая ошибка, а письмо владельцу
        CHANNEL_AUTHORIZATION_REVOKED: { what: 'the channel no longer accepts our access to this account: most likely the authorization was withdrawn in the channel', step: 'Open Channel accounts in the console and connect the account again: until then nothing is sent to this channel, and the shadow stops counting.' },
        CHANNEL_AUTHORIZATION_CHECK_FAILING: { what: 'the access to a channel account could not be checked several times in a row', step: 'Open Channel accounts in the console: if the channel is reachable and this repeats, connect the account again.' },
        /**
         * --- События ПЛАТФОРМЫ: получатель — ОПЕРАТОР, а не продавец [находка 3 ревью шага 36].
         *
         * Первая редакция писала их голосом продавца («от вас пока ничего не требуется, мы тоже это видим»), а уходили
         * они человеку, который как раз и есть «мы». Такое письмо не говорит оператору НИЧЕГО: ни что случилось в
         * системе, ни куда смотреть. Теперь «что» называет механизм, а «первый шаг» — первое действие оператора.
         */
        CHANNEL_APP_CREDENTIALS_REJECTED: { what: 'the token endpoint of a channel refused the keys of our application', step: 'Check the client id and secret of the named channel in the secret files of the deployment: sellers are not affected by their own doing, and their accounts stay connected.' },
        CHANNEL_REVOCATIONS_SUSPICIOUS: { what: 'most checked channel accounts were refused with invalid_grant in one pass — more likely our failure than sellers withdrawing access', step: 'Check the application keys, the keyring file and recent changes of the channel application before telling sellers anything: their accounts were left connected.' },
        CHANNEL_KEYRING_UNREADABLE: { what: 'stored channel tokens cannot be opened with the keyring of the process', step: 'Check that the keyring file of the scheduler holds the key named in the stored tokens: a removed or replaced key makes the tokens unreadable, while the sellers still count as connected.' },
        ALERT_NOT_STORED: { what: 'an event could not be stored in the database', step: 'Check that the database is reachable from the process it came from: the event exists only in the process log, and no letter is sent about it.' },
        ANALYTICS_EXPORT_BACKLOG: { what: 'the export of competitor history to ClickHouse is behind', step: 'Check in the scheduler run log since when the `analytics-export` job is behind, and check that ClickHouse is reachable. From 14 days of backlog on, the oldest days of the history are lost.' },
        ANALYTICS_EXPORT_FAILED: { what: 'the export of a day to ClickHouse failed', step: 'Check first that ClickHouse is reachable and read the error line in the process log; the day is repeated from the backlog.' },
        ANALYTICS_EXPORT_UNVERIFIED: { what: 'an exported partition did not pass the counter-check in ClickHouse', step: 'Compare the row counts of the named partition in PostgreSQL and ClickHouse before retention drops it from PostgreSQL.' },
        ANALYTICS_EXPORT_PARTITION_MISSING: { what: 'an expected partition is missing in ClickHouse', step: 'Repeat the export of the named days before retention drops them from PostgreSQL.' },
        ANALYTICS_PARTITION_FORCE_DROPPED: { what: 'a partition that was never exported was force-dropped — that history is lost', step: 'Write down the named partitions and find the cause of the failed export: those days cannot be restored.' },
        COMPETITOR_POLL_BUDGET_EXCEEDED: { what: 'competitor polling no longer fits into the request budget of the channel', step: 'Check in the event how many offers were demoted to the cold tier, and decide about the budget or the cadence.' },
        COMPETITOR_POLL_FAILURES: { what: 'a large share of the competitor queries of one account fails', step: 'Check the first error code from the event: credentials of the account, reachability of the channel, or its rate limit.' },
        AMAZON_SUMMARY_ROUND_SLOW: { what: 'the round of Amazon offers priced from competitors takes longer than an hour', step: 'Offers priced from competitors follow the market more slowly on this account: there are more of them than one request every 31 seconds covers in an hour (offers without such a price are read less often by design). Compare the offers in the event with the request limit; a higher limit comes from Amazon support.' },
        AMAZON_CATALOG_MAY_BE_INCOMPLETE: { what: 'the Amazon catalog of this storefront may be visible only in part', step: 'Amazon did not give us its catalog report, so we read the catalog by search, and search stops at 1,000 offers: offers beyond them are not in your catalog yet. We ask for the report again on every catalog circle; nothing is needed from you.' },
        SCHEDULER_JOB_FAILING: { what: 'a periodic job of the scheduler fails several times in a row', step: 'Take the job name and the error code from the event and check the log of the scheduler process.' },
        SCHEDULER_JOB_LAGGING: { what: 'a periodic job is running behind its schedule', step: 'Check that the scheduler process is running and whether a job is holding its lease; for the export, lag means lost history.' },
        SCHEDULER_LEASE_LOST: { what: 'the scheduler lost the lease of a job while it was running', step: 'Check whether more than one scheduler process is running: exactly one is intended.' },
        BROKER_MESSAGE_POISONED: { what: 'a broker message could not be processed and is not retried', step: 'Take topic, partition and offset from the event: the write scope stays with the dispatcher sweep, the message itself is not processed.' },
        OUTBOX_SCOPE_SEQ_GAP_RELEASED: { what: 'the outbox relay released a gap in the order of a write scope', step: 'Look at the named write scope: a recurring gap points at a failure of the relay.' },
        WRITE_DISPATCH_SWEEP_FAILED: { what: 'the sweep of the write dispatcher failed', step: 'Check first that the database is reachable from the worker process: without the sweep, waiting writes stay where they are.' },
        NOTIFICATION_QUEUE_SILENT: { what: 'nothing arrived from the notification queue for a long time', step: 'Check the queue and the subscriptions: silence looks exactly like a failure of delivery.' },
        NOTIFICATION_UNPARSEABLE: { what: 'a message of the queue could not be read', step: 'Take the message id from the event: the message is not deleted and ends up in the dead-letter queue after several attempts.' },
        NOTIFICATION_UNKNOWN_SELLER: { what: 'a notification names a seller that has no channel account here', step: 'Check whether the account was deleted or not created yet: the notification is discarded.' },
        NOTIFICATION_FOREIGN_APPLICATION: { what: 'the queue held a notification of a foreign application', step: 'Check which applications write to this queue: the message was not processed.' },
        NOTIFICATION_GIVING_UP: { what: 'a notification is given up after several delivery attempts', step: 'Take the message id from the event and look into the dead-letter queue: this notification is lost if nobody looks at it.' },
      },
    },
    products: {
      title: 'Offers',
      /** Шаг R3a (трек R): «More filters» — остальные поля фильтра; число заданных там — в подписи, они не прячутся */
      moreFilters: (n: number) => (n === 0 ? 'More filters' : `More filters · ${n}`),
      /** Шаг 95 [Р-217]: массовые операции — кнопкой с Offers, пункта меню у них нет */
      bulkEdit: 'Bulk operations',
      // Шаг 193 (п. 4): выборка Offers, которой ничего не подходит
      noMatch: 'No offers match these filters.', resetFilters: 'Reset filters',
      totals: (t: { total: number; enabled: number; applying: number; stopped: number; off: number }) => `Total ${t.total}: on ${t.enabled}, in progress ${t.applying}, stopped ${t.stopped}, off ${t.off}.`,
      // Шаг 191 (E1): счётчики статусов — отдельными пунктами; при фильтре рядом — итог всего пространства
      counters: { label: 'Offers by status', total: 'Total', on: 'On', applying: 'In progress', stopped: 'Stopped', off: 'Off', ofWorkspace: (n: number) => `of ${n} in the workspace` },
      clock: (now: string) => `Simulated time: ${now}.`,
      columns: { margin: 'Margin', health: 'Health', number: 'Row number (#)', unit: 'Offer', current: 'Price', floor: 'Floor', ceiling: 'Maximum price', strategy: 'Strategy', enabled: 'On', applying: 'In progress', lastChange: 'Last change', nextCheck: 'Next check', channel: 'Issues from the channel', status: 'Status', bbHolder: 'Buy Box holder', bbPrice: 'Buy Box price', bbGap: 'Gap', bbShare: 'Buy Box share (7 days)', actions: 'Actions' },
      // Шаг 96 (А6): у пилюли «снят с публикации» — короткое «что делать»
      whatToDo: 'What to do',
      /** Шаг 174: что делать у причин внимания без заметки канала — пункт Health */
      healthNoUnitCost: 'Type the unit cost and fees of this offer on its page, or import them for many offers on Costs & floors.', healthNoUnitCostLink: 'Enter unit cost and fees',
      healthTurnedOff: 'A person turned off automatic pricing for this offer. To let TMPrice price it again, choose “Enable” in the Status column.',
      // Шаг 216: цена ниже безубыточности — причина строки состояния и пункт Health; ссылка — на страницу пола предложения
      healthBelowBreakEven: 'Each sale at this price loses money — it is below your unit cost and fees. TMPrice does not set prices below break-even; check the unit cost and the price on the offer page.', healthBelowBreakEvenLink: 'See the floor',
      unpublishedWhatToDo: (elsewhere: string | null) => `Walmart hides this offer because the same product is cheaper elsewhere${elsewhere ? ` (${elsewhere})` : ''}. To show it again, bring the walmart.com price close to that price — only if your floor allows. TMPrice never changes the price for this on its own.`,
      conditions: { used: 'used', refurbished: 'refurbished', collectible: 'collectible' }, viewOptions: { columns: 'Columns' },
      // Шаг 199 (#19, #12, #22)
      healthDetails: 'Details', healthMore: (n: number) => `+${n} more`, rowNumberHead: '#',
      density: { label: 'Row density', COMPACT: 'Compact', STANDARD: 'Standard', COMFORTABLE: 'Comfortable' },
      productRef: (ref: string, condition: string, gtin: string | null) => `product ${ref} · ${condition}${gtin ? ` · EAN ${gtin}` : ''}`,
      // Шаг 112 [Р-238]: идентификатор товара в канале — именем канала (у Amazon — ASIN), а не словом «product»; пустой — не показывается.
      // «Item ID» Walmart и eBay — нет: «item» в глоссарии K9 — запрещённый синоним товара и предложения
      productId: (channel: string, ref: string, gtin: string | null) => [ref ? `${({ AMAZON: 'ASIN', WALMART: 'Walmart ID', EBAY: 'eBay ID', KAUFLAND: 'Kaufland ID' } as Record<string, string>)[channel] ?? 'Product ID'} ${ref}` : '', gtin ? `EAN ${gtin}` : ''].filter(Boolean).join(' · '),
      competitorBadge: 'competitor data',
      floorHint: 'the highest of your minimum price, margin floor and break-even',
      why: 'Why this price', bounds: 'Bounds and floor', noDecisions: 'No decisions yet', moreActions: 'More actions for this offer', enable: 'Enable',
      /** Шаг R3c (трек R): главное действие строки без себестоимости — ввод на странице пола (шаг 187) */
      addCost: 'Add cost',
      // Шаг 148 (#27, UX-04, UX-05): пустое — словами; что добавить для включения; распродажа с истёкшей комиссией
      // Шаг 162 (#27): маржа без себестоимости — словами
      noUnitCost: 'No unit cost',
      noPriceYet: 'No price yet', notSet: 'Not set', feeExpired: 'Fee estimate expired — signed loss may be stale',
      missingTitle: 'To switch it on, add:', missingItems: { UNIT_COST: 'Unit cost and fees', MIN_PRICE: 'Minimum price', MAX_PRICE: 'Maximum price' },
      floorNoMin: 'Minimum price is not set',
      floorFromMin: (_min: string) => 'from your minimum price',
      floorFromMargin: (pct: string, _margin: string, min: string) => `from minimum margin ${pct} (your minimum price ${min})`,
      floorMarginUnavailable: (min: string, cause: string) => `Your minimum price ${min}; minimum-margin floor unavailable: ${cause}`,
      // Шаг 102 [Р-227]: безубыточность — третий источник пола; распродажа заменяет пол
      floorFromBreakEven: (min: string) => `from break-even (your minimum price ${min})`, floorFromClearance: 'from the clearance floor — below break-even on purpose', clearancePill: 'Clearance',
      notAssigned: (reason: string) => `Not assigned: ${reason}`,
      // Шаг 102: безубыточность выше потолка — пометка строки, а не молча замороженный товар
      floorAboveCeiling: 'Floor above ceiling', frozenDetail: 'prices frozen — raise the maximum price or enable clearance',
      // Шаг 213 (D-06, #19): короткая строка источника пола на Offers; полный текст — в раскрытии ячейки
      floorShort: { min: 'from your minimum price', margin: 'from minimum margin', breakEven: 'from break-even', clearance: 'from the clearance floor', marginUnavailable: 'margin floor unavailable', frozen: 'prices frozen' },
      belowChannelMin: 'Below the channel minimum', aboveChannelMax: 'Above the channel maximum',
      // Шаг 105 [Р-230]: сводка Buy Box — колонки за выбором Columns, фильтры строки и сортировка по колонкам
      buybox: {
        you: 'You', unknown: 'Unknown', none: 'No one', noShipping: 'shipping not named',
        asOf: (when: string, age: string) => `Last snapshot ${when} — ${age}`,
        age: (minutes: number) => (minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 2880 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} days ago`),
        noSnapshot: 'No competitor snapshot yet', noData: (channel: string) => `${channel} gives no competitor data`,
        shareUnknown: (channel: string) => `${channel} does not name the Buy Box holder — no share`,
        sortBy: (label: string) => `Sort by ${label}`,
      },
      filters: {
        storefront: 'Storefront', allStorefronts: 'All storefronts', holder: 'Buy Box', anyHolder: 'Any',
        pricing: 'Repricing', anyPricing: 'Any', pricingValues: { ON: 'On', OFF: 'Off' },
        holders: { SELF: 'You', OTHER: 'Another seller', NONE: 'No one', UNKNOWN: 'Holder unknown', NO_DATA: 'No competitor data' },
        search: 'Search', searchPlaceholder: 'SKU, EAN or name',
        matched: (n: number, total: number) => `Showing ${n} of ${total} offers`,
        attention: 'Needs attention', anyAttention: 'All offers',
        attentionValues: { ANY: 'All issues', NO_UNIT_COST: 'Missing cost or fees', AUTOMATED_PRICING: 'Amazon Automate Pricing on', CHANNEL_BOUNDS: 'Amazon price limits unknown', NOT_BUYABLE: 'Unavailable for purchase', TURNED_OFF: 'Turned off', BELOW_BREAK_EVEN: 'Below break-even' },
        // Шаг 171 (#34): финансовые исключения
        money: 'Money', anyMoney: 'Any', moneyValues: { CLEARANCE: 'Clearance on', BELOW_BREAK_EVEN: 'Below break-even' },
        // Шаг 170 (#35): чего не хватает для включения
        setup: 'Setup', anySetup: 'Any', setupValues: { NO_STRATEGY: 'No strategy', NO_BOUNDS: 'No minimum or maximum price' },
      },
    },
    outcomes: { APPROVED: 'Approved', NO_CHANGE: 'No change', REJECTED: 'Rejected', HELD: 'Held' },
    // Шаг 137 (BUG-03): один словарь статусов цены у Protections, журнала решений и квитанции
    statuses: { APPROVED_LIVE: 'Approved for sending', HELD_IN_SHADOW: 'Held in shadow mode', NO_CHANGE: 'No change', ADJUSTED_TO_LIMIT: 'Adjusted to limit', REJECTED: 'Rejected', BLOCKED: 'Blocked' },
    // Шаг 146 (#34, ярус 1): строка состояния продавца — каждое число ведёт в свою выборку
    statusLine: {
      label: 'Workspace status',
      unavailable: 'Status is not available right now',
      mode: {
        stopped: (who: string, since: string) => `Repricing stopped by ${who} since ${since}`,
        shadow: 'Shadow mode — prices are not sent',
        sending: 'Sending prices',
        mixed: (live: number, total: number, shadow: number) => `Sending on ${live} of ${total} channel accounts; ${shadow} in shadow mode`,
        none: 'No channel account connected',
      },
      noStops: 'No active stops',
      stops: (n: number) => (n === 1 ? '1 active stop' : `${n} active stops`),
      oldest: (account: string, age: string) => `${account} · oldest reading ${age}`,
      unread: (account: string, n: number) => `${account} · ${n} ${n === 1 ? 'offer' : 'offers'} not read yet`,
      minutes: (n: number) => `${n} min`,
      hours: (h: number, min: number) => (min === 0 ? `${h} h` : `${h} h ${min} min`),
      levels: { FRESH: 'Fresh data', AGEING: 'Ageing data', STALE: 'Stale data' },
      // Шаг 191 (B1): что устарело, что это делает с ценами, нужно ли действие — коротко на строке, целиком подсказкой
      effect: { AGEING: 'prices that follow competitors wait · no action needed', STALE: 'prices that follow competitors wait · check the channel if it lasts' },
      detail: {
        ageing: (account: string, age: string) => `The oldest competitor reading for ${account} is ${age} old. Prices that follow competitors hold until a fresher reading; fixed and margin prices are not affected. No action needed: the next polling round normally reads it again within the hour.`,
        stale: (account: string, age: string) => `The oldest competitor reading for ${account} is ${age} old — older than an hour. Prices that follow competitors hold until fresher data arrives; fixed and margin prices are not affected. If it lasts, check the channel account on Channels.`,
        unread: (account: string, n: number) => `${n} ${n === 1 ? 'offer' : 'offers'} on ${account} have no competitor reading yet. Prices that follow competitors start after the first reading; fixed and margin prices are not affected. If it lasts more than an hour, check the channel account on Channels.`,
      },
      channelsLine: (text: string, level: string) => `Competitor data: ${text} — ${level}`,
      // Шаг R1b (трек R, спека 1.3): одна плашка внимания — «N … need you →»; запись аккаунта — режим и возраст данных
      // Шаг R5.1 (разбор владельца, п. 1): строка считает предложения — и ноль говорит о предложениях, а не «ничего не нужно»
      nothing: 'No offers need you',
      attention: (n: number) => (n === 1 ? '1 offer needs you' : `${n} offers need you`),
      accountShadow: 'Shadow mode · nothing is sent',
      dataAge: (age: string) => `data · ${age} old`,
      unreadShort: (n: number) => `${n} ${n === 1 ? 'offer' : 'offers'} not read yet`,
      showAll: 'Show the workspace status', hideAll: 'Hide the workspace status',
      reasonNames: { NO_UNIT_COST: 'missing cost or fees', AUTOMATED_PRICING: 'Amazon Automate Pricing on', CHANNEL_BOUNDS: 'Amazon price limits unknown', NOT_BUYABLE: 'unavailable for purchase', TURNED_OFF: 'turned off', BELOW_BREAK_EVEN: 'below break-even' },
    },
    rules: {
      CHANNEL_HALTED: 'Storefront not halted', STRUCTURE: 'Snapshot structure: amounts, currency, price basis', FRESHNESS: 'Freshness and order',
      CHANNEL_MASS_SHIFT: 'Mass price shift on the storefront', UNIT_SCALE: 'Decimal-point error (exactly ×100 or ×0.01)',
      COST_ANCHOR: 'Anchor 1: unit cost', INTERNAL_ANCHOR: 'Anchor 2: consistency of the snapshot', CROSS_CHANNEL_ANCHOR: 'Anchor 3: same EAN on another channel', HISTORY_ANCHOR: 'Anchor 4: price history',
    },
    gateChecks: {
      PRICE_STOP: 'Pricing not stopped by a person', SCOPE: 'Offer active and on automatic pricing', CHANNEL_DISTRUST: 'The channel applies our prices as sent', CHANNEL_HALT: 'Storefront not halted for competitor-derived prices',
      INTENT: 'Proposal valid and not expired', BOUNDS_RESOLVED: 'Minimum and maximum price set', MARGIN_FLOOR: 'Minimum-margin floor computed',
      CURRENT_WITHIN_BOUNDS: 'Current price within bounds', LOWER_BOUND: 'Not below the floor', UPPER_BOUND: 'Not above the ceiling', STEP: 'Step within limit',
      RATE: 'Change frequency within limit', FINAL_RECHECK: 'Final bound recheck',
    },
    triggers: {
      COMPETITOR_CHANGE: 'competitor data changed', COST_CHANGE: 'cost changed', STOCK_CHANGE: 'stock changed', SCHEDULE: 'scheduled check', MANUAL: 'started manually',
      DIVERGENCE_REASSERT: 'restoring the price after a divergence',
    },
    sources: {
      // Шаг 143: ЧТО прочитано; КАК пришло (уведомление, опрос, отчёт, симулятор демо) — sourceDelivery, не в этих словах
      KAUFLAND_BUYBOX: 'Kaufland, Buy Box', KAUFLAND_BUY_BOX_CHANGED: 'Kaufland, Buy Box change', KAUFLAND_COMPETITORS_COMPARER: 'Kaufland, competitors comparer (reconciliation)',
      AMAZON_ANY_OFFER_CHANGED: 'Amazon, competitor price change', AMAZON_COMPETITIVE_SUMMARY: 'Amazon, competitive summary',
      // шаг 93: опрос Buy Box Walmart (Р-215) — словами, как у Kaufland; код источника на экран не выходит
      WALMART_BUY_BOX: 'Walmart, Buy Box',
    },
    /** Шаг 143 (аудит UX, 1.1): как пришёл снимок конкурентов — фактический способ, у демо — симулятор */
    sourceDelivery: {
      NOTIFICATION: 'notification from the channel', POLLING: 'polling (our request to the channel)', REPORT: 'report from the channel',
      SIMULATOR: 'simulator (demo data, not read from the channel)',
      line: (what: string, how: string) => `${what} · ${how}`,
    },
    /** Шаг 97 [Р-218…Р-221]: страница Competition предложения — не пункт меню, ссылка из Offers */
    // Шаг 171 (#34, ярус 2): Daily Overview — четыре вопроса из сохранённого, без генерации текста
    overview: {
      // Шаг R2 (трек R, эталон Overview): заголовок с периодом и визитом, четыре карточки-KPI, «Needs you», «Worth knowing», «What changed and why»
      periods: { today: 'Today', '24h': '24 hours', '7d': '7 days' }, periodLabel: 'Period',
      windowFrom: (label: string, when: string) => `${label} · from ${when}`,
      visit: (n: number) => `since your last visit: ${n} new ${n === 1 ? 'decision' : 'decisions'}`,
      kpi: {
        checks: 'Price checks', checksNote: 'every check the engine ran, repeats included',
        held: 'Would have changed', heldNote: 'prices · not sent, shadow mode',
        sent: 'Prices sent', sentNote: 'applied in your store',
        floor: 'Your floor blocked', floorValue: (n: number, value: string) => `${value} ${n === 1 ? 'cut' : 'cuts'}`,
        floorNote: (offers: number, amounts: string) => `on ${offers} ${offers === 1 ? 'offer' : 'offers'} · ${amounts} total gap, not profit`, floorNone: 'no price cut reached your floor',
        stops: 'Active stops', stopsNone: 'pricing runs normally', stopsSome: 'see what is stopped',
      },
      needsTitle: 'Needs you', needsEmpty: 'Nothing needs you right now.', worthTitle: 'Worth knowing',
      buttons: { addCost: 'Add cost', review: 'Review', reviewPrices: 'Review prices', answer: 'Answer', connect: 'Connect', view: 'View' },
      goLive: (n: number) => `Go live: ${n} ${n === 1 ? 'step' : 'steps'} left, on our side`,
      changedTitle: 'What changed and why',
      chartTitle: 'Price checks per day',
      chartNote: 'Bars count checks by the day they were decided. The “Price checks” card also counts repeats that are still running, so it can be higher.',
      riskTitle: 'Risky proposals or stale data', riskNone: 'none',
      changedShadow: (period: string) => `Decisions ${period}, by cause — calculated in shadow mode; nothing was sent to your store.`,
      changedLive: (period: string) => `Decisions ${period}, by cause.`,
      counted: (decisions: number, offers: number) => `${decisions} ${decisions === 1 ? 'decision' : 'decisions'} on ${offers} ${offers === 1 ? 'offer' : 'offers'}`,
      // Шаг R5.1 (разбор владельца, п. 4): решения причины «пол» и удержания карточки — разные числа; строка называет разницу
      floorHoldsNote: 'Price checks where your floor set or kept the price, raises to the floor included; “Your floor blocked” counts each blocked cut once, however many checks it took.',
      causes: { STOPS: 'Stops and pauses', DATA_QUALITY: 'Data quality', FLOOR_HOLDS: 'Set by your floor', STRATEGY_CHANGE: 'Strategy change', COST_CHANGE: 'Unit cost and fees', COMPETITORS: 'Competitors', OTHER: 'Scheduled checks and other' },
      noChanges: (period: string) => `No decision was recorded ${period}.`,
      risk: {
        dangerous: (n: number) => `${n === 1 ? '1 dangerous proposal was' : `${n} dangerous proposals were`} stopped by your bounds (more than 10% beyond a bound)`,
        stale: (text: string) => `Competitor data is stale — ${text}`,
      },
      money: {
        CLEARANCE: (n: number) => `${n === 1 ? '1 offer is' : `${n} offers are`} in clearance — selling below break-even on purpose`,
        BELOW_BREAK_EVEN: (n: number) => `${n === 1 ? '1 offer is' : `${n} offers are`} priced below break-even`,
      },
    },
    // Шаг 170 (#35): чеклист готовности к бою — «нельзя» (перевод откажет) и «не стоит» (советуем), у каждого пункта — своя выборка
    readiness: {
      title: 'Ready to send prices?',
      headline: {
        blocks: (n: number) => (n === 1 ? 'One thing stops sending prices on this account.' : `${n} things stop sending prices on this account.`),
        advice: (n: number) => (n === 1 ? 'Nothing stops sending prices; one thing is worth fixing first.' : `Nothing stops sending prices; ${n} things are worth fixing first.`),
        ready: 'Nothing stops sending prices, and nothing is worth fixing first.',
      },
      badge: { blocks: 'Not yet', advice: 'Ready, with advice', ready: 'Ready' },
      switchBlocked: 'Unavailable: the switch would be refused — see “Stops the switch” above.',
      blocksTitle: 'Stops the switch', adviceTitle: 'Worth fixing first — the switch does not wait for it',
      fine: (list: string) => `Checked and fine: ${list}.`,
      storefrontCount: (storefront: string, n: number) => `${storefront}: ${n}`,
      checks: { NO_ACCESS: 'access to the channel', PROPERTY_UNKNOWN: 'what we know about the storefront', BOUNDS_UNREAD: 'Amazon price limits of offers that are on', OFFERS_OFF: 'every offer is on',
        NO_UNIT_COST: 'unit cost and fees', NO_STRATEGY: 'strategies', NO_BOUNDS: 'minimum and maximum prices', AUTOMATED_PRICING: 'no Amazon Automate Pricing', OTHER_TOOL: 'no other tool changes prices', STALE_DATA: 'competitor data is fresh' },
      items: {
        liveWritesForbidden: 'This environment never sends prices to a channel; the shadow keeps working here.',
        revoked: 'Access to the channel was revoked — connect it again.',
        noAccess: 'We have no access to the channel yet — finish connecting it.',
        // Шаг R5.1 (разбор владельца, п. 2): одна фраза продавца на свойство — что это значит для него и что от него ничего не нужно [Р-204]
        unknownProperty: {
          DAY_BOUNDARY: (storefront: string) => `We’re confirming how ${storefront} dates your price history, usually right after your first week in shadow mode — nothing is needed from you.`,
          PRICE_TAX_BASIS: (storefront: string) => `We’re confirming whether ${storefront} prices include tax — nothing is needed from you.`,
          QUANTITY_SCOPE: (storefront: string) => `We’re confirming whether one stock number on ${storefront} covers one store or the whole region — nothing is needed from you.`,
          other: (storefront: string) => `We’re confirming one detail of ${storefront} — nothing is needed from you.`,
        },
        boundsUnread: (n: number) => `${n === 1 ? '1 offer that is on has' : `${n} offers that are on have`} Amazon price limits (Min/Max) we cannot read — turn their automatic pricing off or remove the bounds in Seller Central.`,
        offersOff: (n: number, total: number) => `${n} of ${total} offers are off — the trial does not price them.`,
        noUnitCost: (n: number) => `${n === 1 ? '1 offer is' : `${n} offers are`} missing cost or fees — they cannot be switched on.`,
        noStrategy: (n: number) => `${n === 1 ? '1 offer has' : `${n} offers have`} no strategy.`,
        noBounds: (n: number) => `${n === 1 ? '1 offer has' : `${n} offers have`} no minimum or maximum price.`,
        automatedPricing: (n: number) => `${n === 1 ? '1 offer has' : `${n} offers have`} Amazon Automate Pricing on — we do not price them.`,
        otherTool: 'You told us another tool also changes prices in this channel — two repricers on one channel work against each other.',
        otherToolUnanswered: 'Tell us whether another tool updates stock or prices in this channel.',
        staleData: (text: string) => `Competitor data is stale — ${text}.`,
      },
    },
    // Шаг 169 (#36): «Why didn't my price change?» — только из сохранённых причин решений
    unchanged: {
      title: 'Why didn\'t my price change?', link: 'Why didn\'t my price change?',
      subtitle: 'From the decisions we stored for this offer — nothing is guessed after the fact.',
      lead: {
        UNCHANGED: (period: string) => `The price stayed as it was — the latest decision ${period}:`,
        CHANGED: (period: string) => `The latest decision ${period} set a new price:`,
      },
      none: (period: string) => `No price check ${period}.`,
      noneWhen: 'We skip an offer while its repricing is off, pricing is stopped, or its bounds can’t be computed.',
      noneDetails: 'A check runs when new competitor data arrives, on the scheduled recompute (at least once a day), or when the offer’s unit cost, fees or bounds change.', noneDetailsTitle: 'What starts a price check',
      since: (when: string) => `Since ${when}`,
      sinceAtLeast: (when: string) => `At least since ${when} — no earlier decision is shown here`,
      lastChange: (price: string, when: string) => `Last price change in this period: ${price}, ${when}`,
      evidence: 'Show “Why this price”', history: 'Decisions for this offer in this period', openReceipt: 'Open “Why this price”',
      pickOffer: 'To ask why the price of one offer did not change, choose the offer in the filter above.',
    },
    competition: {
      pageTitle: 'Competition', back: '← Offers', link: 'Competition →', subtitle: 'Who holds the Buy Box, where your offer stands, and why.',
      missingTitle: 'Offer not found', missingText: 'This link does not lead to an offer of this workspace.',
      noCompetitorData: (channel: string) => `${channel} does not give us competitor offers, so there is nothing to compare here — the same as in the strategy preview.`,
      noSnapshot: 'No competitor data has been read for this offer yet. It appears with the first competitor reading.',
      nowTitle: 'Right now', observed: 'Seen', offersTitle: 'Competitor offers',
      holderSelf: 'You hold the Buy Box', holderOther: (seller: string) => `${seller} holds the Buy Box`, holderNone: 'Nobody holds the Buy Box right now',
      holderUnknown: (channel: string) => `Buy Box holder unknown on ${channel} (for now)`, holderUnknownWhy: 'The channel gives the Buy Box price but not who holds it.',
      buyBoxPrice: (amount: string) => `Buy Box price with shipping: ${amount}`,
      buyBoxPriceNoShipping: (amount: string) => `Buy Box price: ${amount} (shipping not named)`,
      columns: { seller: 'Seller', landed: 'Price with shipping', shipping: 'Shipping', fulfilment: 'Fulfilled by', rating: 'Rating', buyBox: 'Buy Box', price: 'Price' },
      // Шаг 96.2 [Р-146]: колонка из одного значения — фразой подписи, а не колонкой
      uniform: (column: string, value: string) => `${column}: ${value} — every offer listed.`,
      noShipping: 'The channel gave no shipping for some of these offers: their prices are without shipping.',
      you: 'You', unnamedSeller: 'unnamed seller', buyBoxBadge: 'Buy Box', sellerPage: (seller: string) => `${seller} — open the seller’s page in a new tab`, notNamed: 'not named',
      fulfilment: { channel: (channel: string) => channel === 'Amazon' ? 'Amazon (FBA)' : channel, merchant: 'Seller' },
      rating: (pct: string, count: number) => `${pct} of ${count}`,
      position: (rank: number, total: number) => `Your offer is #${rank} of ${total} by price with shipping`,
      notListed: 'Your offer is not among the offers the channel listed',
      gapAbove: (amount: string) => `${amount} above the Buy Box winner, with shipping`, gapNone: 'At or below the winner’s price with shipping',
      // Шаг 109 [Р-234]: купон — рядом с базовой ценой; стратегии считают по базовой
      withCoupon: (price: string) => `(${price} with coupon)`,
      // Шаг 109 [Р-234, Р-235]: последняя сводка конкурентов канала — Buy Box по группам покупателей и купоны, со своим моментом
      summary: {
        title: (channel: string) => `${channel} competitive summary`, observed: 'As of',
        segmentsTitle: 'Buy Box by customer views', viewsOf: (pct: string) => `${pct} of views`,
        group: { PRIME: 'Prime customers', NON_PRIME: 'non-Prime customers', DEFAULT: 'Prime status unknown', OTHER: 'other customers' },
        majority: (seller: string, pct: string) => `${seller} has most of the views (${pct}) and counts as the Buy Box holder in your share.`,
        majoritySelf: (pct: string) => `You have most of the views (${pct}), which counts as yours in your share.`,
        noMajority: 'No seller has more than half of the views, so this reading is not counted in your share.',
        couponsTitle: 'Coupons',
        couponNote: 'Prices are decided on the base price: a coupon is clipped at checkout and not every customer sees it.',
        // Шаг 109.1 [Р-71]: суммы предложений не в валюте витрины не печатаются — строка называет валюту, если она одна
        hiddenOffers: (n: number, currency: string | null) => `${n} ${n === 1 ? 'offer' : 'offers'} in ${currency ?? 'other currencies'} ${n === 1 ? 'is' : 'are'} not shown`,
        note: (channel: string) => `${channel} names the Buy Box offer for each group of customers in this summary. The seller with more than half of the views counts as the Buy Box holder, and prices are decided from this summary.`,
      },
      share: {
        title: 'Buy Box share', caption: 'By snapshots, not by sales: each reading counts until the next one, at most 24 hours.',
        of: 'of the time the Buy Box holder was known: yours ÷ (yours + another seller + nobody).', coverage: (pct: string) => `Readings cover ${pct} of the period.`,
        noData: 'No readings with a known holder in this period.',
        unknown: (channel: string) => `Not counted: ${channel} does not name the Buy Box holder.`,
        limit: 'Buy Box share is kept for the last 45 days.',
      },
      why: {
        title: 'Why not in the Buy Box',
        priceGap: (amount: string) => `Your price with shipping is ${amount} higher than the winner’s.`,
        priceNotTheReason: 'Price is not the reason: you are at or below the winner’s price with shipping.',
        fulfilment: (channel: string) => `The winner is fulfilled by ${channel === 'Amazon' ? 'Amazon (FBA)' : channel} — you are not.`,
        rating: (winner: string, own: string) => `The winner’s seller rating is ${winner}; yours is ${own}.`,
        floor: (floor: string) => `Going lower is blocked by your floor ${floor}, not by the engine.`,
        footnote: 'The Buy Box is decided not only by price; the price part is already squeezed by the engine within your bounds.',
      },
    },
    trace: {
      // Шаг 102 [Р-227]: квитанция в режиме распродажи называет, кто включил, когда и зачем
      clearanceBy: (who: string, when: string, note: string) => `Enabled by ${who}, ${when}, note: “${note}”`, clearancePill: 'Clearance',
      // Шаг 97 [Р-218]: таблица конкурентов в шаге снимка и «кто подвинул цену»
      competitors: {
        title: 'Competitors at that moment', you: 'You', unnamedSeller: 'unnamed seller',
        filterHead: (competeWith: string, considered: number, total: number) => `Compete with: ${competeWith} — considered ${considered} of ${total} ${total === 1 ? 'offer' : 'offers'}`,
        filterUnknown: (n: number) => `${n} excluded: fulfillment unknown`,
        excluded: { FILTER: 'excluded by your filter', UNKNOWN: 'fulfillment unknown — excluded' },
        trigger: (seller: string, from: string, to: string) => `Triggered by ${seller}: ${from} → ${to}`,
        triggerAppeared: (seller: string, price: string) => `Triggered by ${seller}: appeared at ${price}`,
        triggerGone: (seller: string, price: string) => `Triggered by ${seller}: left the list (was ${price})`,
        noTrigger: 'No competitor moved since the previous reading — or this was the first one.',
        chip: {
          DOWN: (seller: string, price: string) => `${seller} ↓ ${price}`, UP: (seller: string, price: string) => `${seller} ↑ ${price}`,
          APPEARED: (seller: string, price: string) => `${seller} new ${price}`, GONE: (seller: string, price: string) => `${seller} left ${price}`,
        },
        moved: { UP: 'up', DOWN: 'down', APPEARED: 'new', GONE: 'left' },
        was: (from: string, to: string) => `${from} → ${to}`,
        // Шаг 145 (аудит UX, 1.4): рядом два срока — что хранится сколько, одной фразой
        kept: (until: string | null) => `Competitor details stay with this decision for 30 days; the full market snapshot is kept for 18 months${until ? `, until ${until}` : ''} — the longest we may keep channel data.`,
        expired: (until: string | null) => `Competitor details are no longer kept: they stay with a decision for 30 days. The full market snapshot is kept for 18 months${until ? `, until ${until}` : ''}.`,
      },
      missingTitle: 'Decision not found', missingText: 'This link does not lead to a price decision of this workspace. The list shows every decision with its explanation.', pageTitle: 'Why this price', back: '← Price changes', noDecisions: 'No pricing decisions yet. They appear once repricing or Shadow mode runs for an offer.',
      columns: { when: 'When', unit: 'Offer', outcome: 'Outcome', price: 'Price', reason: 'Reason' }, why: 'Why this price',
      // Шаг 139 (BUG-02): «назад» квитанции называет экран, с которого её открыли
      backTo: (screen: string) => `← ${screen}`,
      meta: (unit: string, _id: string, when: string) => `${unit} · ${when}`,
      dangerousBadge: 'dangerous change', limitNote: (text: string) => `Cannot be explained further: ${text}`,
      status: { OK: 'passed', STOP: 'stopped', WARN: 'with remarks', SKIPPED: 'not needed', UNKNOWN: 'no data', SHADOW: 'held · shadow' },
      marks: { PASS: '✓ passed', FAIL: '✗ failed', SKIPPED: '– skipped', NOT_RUN: '· not checked', INFO: '•' },
      titles: { SNAPSHOT: 'Competitor snapshot', SANITY: 'Data checks', ANCHORS: 'Sanity checks', STRATEGY: 'Strategy', GATE: 'Safety checks', WRITE_SHADOW: 'Not sent (shadow mode)', WRITE: 'Sending to your store', CHANNEL: 'Channel confirmation' },
      // Шаг 116 [Р-241]: повторы не пишутся строками журнала: строка называет их число
      checkedSince: (n: number, when: string) => `Same state on ${n} more ${n === 1 ? 'check' : 'checks'}, last ${when}`,
      checkedBefore: (n: number) => `After ${n} ${n === 1 ? 'check' : 'checks'} with no change of state`,
      noOpNotExplained: 'Not kept for decisions that did not change the price',
      // Шаг 153 (#29): следующие станции того же решения — коротко, полная фраза — у первой
      notKept: 'Not kept',
      noExplanation: 'No explanation is stored for this decision',
      snapshotNotUsed: 'The strategy does not use competitor data',
      snapshotSummary: (source: string, observed: string) => `${source}, observed ${observed}`,
      // шаг 93: источник без слов в словаре — общими словами, а не кодом
      sourceUnnamed: 'Competitor data from the channel',
      source: 'Source', observed: 'Observed', readingAge: 'Age at the decision', ageValue: (min: number) => (min < 1 ? 'under a minute' : `${min} min`),
      ageQuiet: (min: number) => `${min} min — older than 15 minutes: such a reading serves only a raise step while the Buy Box is yours`,
      refExpired: 'reference expired',
      sanityMissing: 'The result of the data checks was not stored with the snapshot',
      warning: 'Warning',
      sanityTitle: (_ruleset: string) => 'Data checks',
      sanityAccepted: (checks: number, warnings: number) => `Snapshot accepted: ${checks} rules checked${warnings ? `, ${warnings} warnings` : ''}`,
      anchorNotRun: 'not checked: the check stopped earlier', anchorPassed: 'passed',
      assignedHow: 'How it was assigned', assignedByDefault: (account: string, who: string, when: string) => `By the default rule of ${account}, set by ${who}, ${when}`,
      someone: 'a member of this workspace', someAccount: 'a channel account',
      anchorsUsed: (list: string) => `Used: ${list}`, noAnchor: 'No anchor was used',
      proposed: (price: string, change: string | null, text: string) => `Proposed ${price}${change ? ` (${change})` : ''}: ${text}`,
      keep: (text: string) => `Keep the price: ${text}`,
      strategy: 'Strategy', trigger: 'Trigger', before: 'Price before', boundsAtStrategy: 'Bounds at calculation', step: 'Calculation step', notRun: 'not checked: decided earlier',
      gateOrderUnknown: 'The order of the final price checks is not known for this decision',
      floor: 'Floor', ceiling: 'Ceiling', minMargin: 'Minimum margin', fx: 'Exchange rate of the cost', deviation: 'Distance from the bound',
      deviationValue: (pct: string, dangerous: boolean) => `${pct} beyond the bound — ${dangerous ? 'rejected, a dangerous change (over 10%)' : 'rejected; the price did not change'}`,
      // Шаг 137 (INV-03): в распродаже нижнюю границу заменяет пол распродажи
      boundsInClearance: (range: string, floor: string) => `${range}; in clearance mode the clearance floor ${floor} replaces the lower bound`,
      priceStop: 'Pricing stop', priceStopValue: (scope: string, when: string) => `${scope} since ${when}`,
      channelHalt: 'Storefront halt', channelHaltValue: (when: string) => `since ${when}`,
      headlineApplied: (price: string) => `The price ${price} was set and applied by the channel`,
      headlineApproved: (price: string, status: string) => `The price ${price} was approved; sending to your store: ${status}`,
      headlineNoWrite: (price: string) => `The price ${price} was approved, but no update for your store was created`,
      // Шаг 147 (#24): краткий вид квитанции и блок доказательств
      // Шаг R4 (трек R): «What decided it», заголовок станций, пометка решающей станции и счёт проверок
      decidedTitle: 'What decided it', decidingStep: 'deciding step', stepsTitle: (n: number) => `How the price was decided · ${n} steps`,
      tally: (passed: number, total: number, skipped: number, failed: number) => `${passed} of ${total} passed${failed ? `, ${failed} failed` : ''}${skipped ? `, ${skipped} skipped` : ''}`,
      headlineNoChange: (text: string) => `The price stayed: ${text}`,
      // Шаг 193 (п. 1): тень снова пришла к удержанной цене — обе суммы; без горячего намерения — без сумм
      // Шаг 214 (D-10): у цены, удержанной тенью, шапка квитанции — «было → стало (изменение) · Not sent (shadow mode)»
      verdictShadow: 'Not sent · shadow mode',
      headlineShadowProposed: (held: string | null, store: string | null) => `Already proposed ${held ?? 'earlier'}, held in shadow mode; ${store ? `your store price stays ${store}` : 'your store price did not change'}`,
      shadowStore: (price: string) => `Your store price stays ${price}.`, shadowStoreUnknown: 'Your store price did not change.',
      nothingSent: 'Nothing was sent to the channel', noReply: 'No reply expected', replyNotShown: 'The reply is no longer shown here', writeMissing: 'The price was approved; its update is no longer shown here — finished updates stay on this screen for about a day',
      writeDetail: (status: string, sent: string | null) => `${status}${sent ? `; sent ${sent}` : ''}`,
      writeMeta: (version: number, attempts: number) => `version ${version} · ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`,
      endReason: 'Ended because', divergence: 'Divergence',
      // Шаг 127 [Р-250] (П1): у предложения рамки Amazon без прочитанных значений — цена удержана и в бою
      channelBoundsHeld: { label: 'Amazon price bounds', text: (when: string) => `Amazon minimum/maximum prices are set on this offer (seen ${when}), and we could not read their values: this price is held and not sent — in live too, not only in the shadow.` },
      channelApplied: (price: string, when: string) => `The channel applied ${price} (accepted ${when})`,
      channelAccepted: (price: string, when: string) => `The channel accepted ${price} ${when}; application not confirmed yet`,
      channelWaiting: (when: string) => `No channel answer since ${when}`,
      channelNotApplied: 'The channel accepted the update, but the price was not applied',
      channelNotConfirmed: (status: string) => `No channel confirmation: the update is ${status}`,
    },
    rejected: {
      pageTitle: 'Stopped changes',
      headline: (adjusted: number, rejected: number, dangerous: number) => `Your bounds adjusted ${adjusted} ${adjusted === 1 ? 'price' : 'prices'} to a limit and rejected ${rejected} ${rejected === 1 ? 'proposal' : 'proposals'}${dangerous > 0 ? `, ${dangerous} of them dangerous` : ''}`,
      summary: (s: { dangerous: number; adjusted: number; rejected: number; unresolvable: number; limiterHolds: number; stops: number; inputRejects: number; halts: number }) =>
        `Adjusted to limit: ${s.adjusted} · rejected: ${s.rejected} (dangerous, over 10% beyond a bound: ${s.dangerous}) · bound not computable: ${s.unresolvable} · step and frequency limits: ${s.limiterHolds} · stopped by a person: ${s.stops} · rejected snapshots: ${s.inputRejects} · storefront halts: ${s.halts}`,
      // Шаг 68 (K10): пустой экран объясняет, что значит пустота и когда здесь что-то появится
      none: 'Nothing was adjusted, rejected or blocked in the last 7 days. Every time a bound, a person or the data checks adjust, reject or block a price, it appears here with the reason.',
      kinds: { GATE: 'Safety checks', STRATEGY_CAP: 'Strategy capped at a bound', WRITE_RECHECK: 'Recheck at dispatch', STOP: 'Stopped by a person', INPUT: 'Data checks', HALT: 'Storefront halt' },
      dangerousMark: 'dangerous',
      // Шаг 96.2: одна пилюля состояния, одна история цены, короткая причина с чипом «×N · период», счётчики чипами, фильтр по причине
      stateColumn: 'State', historyColumn: 'Price', historyLegend: 'was → wanted → set',
      stats: { dangerous: 'Dangerous', adjusted: 'Adjusted to limit', rejected: 'Rejected', unresolvable: 'Bound not computable', floorAboveCeiling: 'Floor above ceiling', limiterHolds: 'Step and frequency limits', stops: 'Stopped by a person', inputRejects: 'Rejected snapshots', halts: 'Storefront halts' },
      // Шаг 145 (аудит UX, 1.2): эти числа — решения (у удержаний пола — события), подпись у чисел
      statsLabel: 'Decisions in this period, by category',
      filters: { label: 'Show one reason only', clear: 'Show all reasons' },
      repeat: (n: number, period: string) => `×${n} · ${period}`,
      // решение владельца по G2: одно значение у всех строк страницы — фразой в подписи таблицы, а не колонкой
      uniformState: 'Every row below:', uniformReason: (category: string) => `Reason of every row below: ${category}`, eachRepeat: (chip: string) => `${chip} each`,
      columns: { when: 'When', where: 'Where', kind: 'Stopped by', proposed: 'Proposed', before: 'Before', change: 'Change', limit: 'Bound', deviation: 'Beyond bound', reason: 'Reason' },
      path: 'Why this price',
      limitMin: (amount: string) => `your minimum price ${amount}`, limitFloor: (amount: string) => `minimum-margin floor ${amount}`, limitClearance: (amount: string) => `clearance floor ${amount}`, limitMax: (amount: string) => `your maximum price ${amount}`,
      productRef: (marketplace: string, ref: string) => `${marketplace} · product ${ref}`,
    },
    // Шаг 94: почему кнопка формы недоступна — подсказкой при наведении и строкой под рядом кнопок
    forms: {
      why: {
        name: 'Enter a name first.',
        source: 'Choose a source first.',
        file: 'Choose a file first.',
        jobRunning: 'Wait until the running job finishes.',
        confirmSideEffect: 'Confirm the side effect of this channel first.',
        selectOffers: 'Select at least one offer first.',
        previewFirst: 'Show the preview first: saving applies exactly what the preview showed.',
        storefront: 'Choose at least one storefront first.',
        typeName: 'Type the identifier shown above exactly first.',
        chooseOther: 'Choose a different strategy first.',
        period: 'Enter both dates first.',
        note: (min: number) => `Enter a note of at least ${min} characters first.`,
      },
    },
    offerPicker: {
      search: 'Search an offer (SKU, EAN, name)', choose: 'Offer',
      found: (n: number) => `${n} ${n === 1 ? 'offer' : 'offers'} found`,
      /** Шаг 84.1: счётчик — о предложениях в выпадающем списке, а не о записях ленты рядом: слово «offers» говорит это прямо */
      narrow: (shown: number, total: number) => `${shown} of ${total} offers in the list — narrow the search`,
    },
    bounds: {
      /** Шаг 96 (В20): со страницы предложения — в правку границ с этим предложением */
      changeFloor: 'Change this floor',
      feeUsed: 'the floor is computed from this one (the higher estimate)',
      feeEstimate: (source: string, rate: string, fixed: string, scheduleVersion: string | null) => `${source}: ${rate} + ${fixed}${scheduleVersion ? ` (${scheduleVersion})` : ''}`,
      indexColumns: { offer: 'Offer', min: 'Minimum price', max: 'Maximum price', floor: 'Floor' }, missingTitle: 'Offer not found', missingText: 'This link does not lead to an offer of this workspace. The list shows the bounds of every offer.', pageTitle: 'Bounds and price floor', back: '← Costs & floors',
      minPrice: 'Minimum price', maxPrice: 'Maximum price', minMargin: 'Minimum margin', marginNotSet: 'not set — the floor is at least break-even once the unit cost is declared',
      marginAtLeast: (pct: string) => `margin at least ${pct}`, marginSuspended: 'not applied while clearance is on', effectiveFloor: 'Effective floor', costAndFees: 'Cost and fees',
      columns: { part: 'Component', amount: (currency: string) => `Amount, ${currency}`, formula: 'How it is calculated' },
      exactMargin: (text: string) => `Exact margin: ${text}.`, balance: (ok: boolean): string => (ok ? 'Tax, fees, cost and margin add up to the price to the cent.' : 'Tax, fees, cost and margin do NOT add up to the price — calculation error.'),
      // Шаг 149 (#27): сверху — главное; расчёт пола — панелью
      glance: 'At a glance', calculation: 'How the floor is calculated',
      calculator: 'Check against the channel’s fee calculator',
      fxText: (rate: string, quote: string, date: string, from: string, to: string, up: boolean) => `1 EUR = ${rate} ${quote} (ECB rate of ${date}): ${from} → ${to}, rounded ${up ? 'up' : 'to the nearest cent'}`,
      noPrice: 'no price', price: 'Storefront price', priceGross: 'gross, VAT included', priceNet: 'net, sales tax added at checkout',
      vat: (pct: string) => `VAT ${pct}`, vatFormula: (price: string, factor: string) => `${price} − ${price} ÷ ${factor}`,
      salesTax: 'Sales tax', salesTaxFormula: 'not part of the storefront price and not revenue', net: 'Net revenue', netFormula: 'base of the margin',
      fee: (pct: string) => `Channel fee ${pct}`, feeFormula: (price: string, pct: string, gross: boolean) => `${price} × ${pct} — of the storefront price${gross ? ' including VAT' : ''} (to verify with the channel tariff)`,
      fixedFee: 'Fixed fee', fixedFeeFormula: 'per sale, from the channel tariff', cost: 'Unit cost', costFormula: 'one amount per piece',
      margin: 'Margin', marginFormula: (net: string, fee: string, fixed: string, cost: string) => `${net} − ${fee} − ${fixed} − ${cost}`,
      marginNotComputed: 'not computable', marginOfNet: (pct: string) => `${pct} of net revenue`,
      roundingNote: 'Amounts are rounded half up to the cent; the margin percentage is calculated exactly as in the final price check and rounded down',
      boundSource: (_ids: string) => 'your setting', boundUnresolved: 'not set',
      marginUnavailable: (cause: string) => `not computable: ${cause} — until then every price is rejected`,
      floorNoMin: 'Minimum price is not set — repricing cannot be enabled',
      floorFromMargin: (pct: string, min: string) => `minimum margin ${pct}: above your minimum price ${min}`, floorFromMin: 'from your minimum price',
      floorFromBreakEven: (min: string) => `break-even: above your minimum price ${min}`,
      floorFromClearance: (min: string) => `clearance floor: replaces your minimum price ${min} and the margin floor while clearance is on`,
      frozen: (floor: string, max: string) => `Floor above ceiling — prices frozen. Your floor ${floor} is above your maximum price ${max}: no price fits, and no price change is sent. Raise the maximum price or enable clearance.`,
      // Шаг 107 [Р-233]: рамки цены, заданные продавцом в самом канале (Amazon Min/Max на SKU), рядом с нашими
      channelBounds: {
        title: 'Channel price bounds',
        lead: 'The minimum and maximum set for this offer in the channel itself. At a price outside them the channel deactivates the offer.',
        min: 'Channel minimum', max: 'Channel maximum', notSetSide: 'not set',
        notProvided: 'Not provided by the channel.',
        notSet: (when: string) => `None set in the channel (seen ${when}). The channel may still apply limits it does not show.`,
        notRead: (when: string) => `Set in the channel (seen ${when}), but the values were not read. Decisions are calculated; new prices for this offer are held and not sent until the bounds are removed in Seller Central or their values can be read.`,
        notReadLive: (when: string) => `Set in the channel (seen ${when}), but the values were not read. On a live account repricing for this offer cannot be turned on until the bounds are removed in Seller Central or their values can be read.`,
        seen: (when: string) => `Seen ${when}.`,
        withoutShipping: 'Without shipping — compared with your floor and maximum price, which are without shipping too.',
        inside: 'Your floor and maximum price are inside the channel bounds.',
        belowMin: (floor: string, min: string) => `Below the channel's own minimum — the channel will deactivate this offer. Your floor ${floor} is below the channel minimum ${min}; prices below ${min} are not sent.`,
        belowMinClearance: (floor: string, min: string) => `Below the channel's own minimum — the channel will deactivate this offer. Your clearance floor ${floor} is below the channel minimum ${min}; prices below ${min} are sent, as you confirmed when you enabled clearance.`,
        aboveMax: (max: string, channelMax: string) => `Above the channel's own maximum — the channel will deactivate this offer. Your maximum price ${max} is above the channel maximum ${channelMax}; prices above ${channelMax} are not sent.`,
      },
      // Шаг 187 (письмо Мердана 28.11, §5): себестоимость и комиссии одного предложения — вводом на странице, без таблицы
      costEntry: {
        title: 'Unit cost and fees',
        intro: 'Type them for this offer — no spreadsheet needed. Each save is a new version of the unit cost, and the floor is recalculated. For many offers at once, use the import on Costs & floors.',
        unitCost: (currency: string) => `Unit cost (${currency})`,
        feePercent: 'Channel fee (% of the price)',
        fixedFee: (currency: string) => `Fixed fee per sale (${currency})`,
        keepHint: 'Leave a field empty to keep its current value.',
        save: 'Save',
        saved: 'Saved. The floor is recalculated with the new values.',
        readOnly: 'Only an owner or a manager can change the unit cost and fees.',
        otherCurrency: (amount: string) => `The current unit cost is ${amount}. Type it in the offer currency to replace it.`,
        why: { nothing: 'Type at least one value', invalid: 'Check the amounts: numbers with up to two decimals, the fee below 100 %' },
        causes: {
          NOTHING_TO_SAVE: 'Nothing to save: type at least one value.',
          AMOUNT_INVALID: 'An amount is not valid: numbers with up to two decimals, the fee below 100 %.',
          SCOPE_NOT_FOUND: 'This offer was not found.',
          CURRENCY_MISMATCH: 'Amounts are in the offer currency only.',
          COST_REQUIRED: 'Type the unit cost first: a fee alone has nothing to attach to.',
          MFA_REQUIRED_WINDOW: 'More than five offers were changed in the last ten minutes: sign in with two-factor authentication (2FA) to continue.',
          FORBIDDEN: 'Your role may not change the unit cost and fees.',
        },
      },
      // Шаг 102 [Р-227]: режим распродажи на странице пола
      clearance: {
        title: 'Clearance floor — allow selling below break-even',
        intro: 'For stock you want gone. While clearance is on, this floor replaces your minimum price and the margin floor; the maximum price, the step limit, the change frequency and every check stay.',
        breakEven: 'Break-even', breakEvenUnknown: 'not computed: the unit cost, the fee or the VAT rate is missing',
        floor: 'Clearance floor', floorHint: 'An absolute floor: the price never goes below it while clearance is on.',
        lossPerUnit: 'Loss per piece', noLoss: 'none — at this floor a sale still covers its costs',
        maxLoss: 'Maximum total loss', stock: (pieces: number) => `with the current stock of ${pieces} ${pieces === 1 ? 'piece' : 'pieces'}`, stockUnknown: 'stock not known — only the loss per piece is shown',
        ack: (breakEven: string) => `I understand: every sale below ${breakEven} loses money`,
        // Шаг 107 [Р-233]: пол распродажи ниже Min канала — предупреждение до галочки; цена всё равно уходит (решение владельца)
        channelMinWarning: (floor: string, min: string) => `The channel's own minimum for this offer is ${min}. With a clearance floor of ${floor}, prices below ${min} are still sent, and the channel will deactivate this offer at them.`,
        ackWithChannel: (breakEven: string, min: string) => `I understand: every sale below ${breakEven} loses money, and the channel deactivates this offer below ${min}`,
        note: 'Why', noteHint: 'Required — it is kept in the audit log with your name.', notePlaceholder: 'Clearing summer stock',
        endsAt: 'End automatically', endsAtHint: 'Optional — after this date the floor is the computed one again.',
        enable: 'Enable clearance', addCosts: 'Add unit cost and fees', mfaHint: 'Moves the floor: needs two-factor authentication (2FA).', readOnly: 'Only the owner or a manager can enable clearance.',
        on: 'Clearance is on', onBy: (who: string, when: string) => `Enabled by ${who}, ${when}`, onNote: (note: string) => `Note: “${note}”`, onEnds: (when: string) => `Ends automatically ${when}`,
        disable: 'Turn clearance off',
        returns: (floor: string, steps: number, minutes: number) => (steps === 0
          ? `The floor returns to ${floor} at once; the price is already at or above it.`
          : `The floor returns to ${floor} at once; the price climbs back to it in about ${steps} ${steps === 1 ? 'step' : 'steps'} (~${minutes} minutes).`),
        enabled: 'Clearance is on.', disabled: 'Clearance is off.',
        history: 'Clearance log', columns: { when: 'When', what: 'What', who: 'Who', note: 'Note' }, system: 'automatically',
        actions: { ENABLE: (floor: string) => `Enabled, floor ${floor}`, DISABLE: 'Turned off', EXPIRE: 'Ended on its date' },
        causes: {
          ACK_REQUIRED: 'Tick the box: every sale below break-even loses money.', NOTE_REQUIRED: 'Write why the offer is cleared.',
          FLOOR_INVALID: 'The clearance floor must be above zero and not above your maximum price.', CURRENCY_MISMATCH: 'The clearance floor must be in the currency of the offer.',
          ENDS_IN_PAST: 'The end date must be in the future.', BREAK_EVEN_UNKNOWN: 'Loss cannot be calculated — add unit cost and fees first.', MFA_REQUIRED: 'Enabling clearance moves the floor: sign in with two-factor authentication (2FA) and try again.',
          NOT_ACTIVE: 'Clearance is not on for this offer.',
        },
      },
      unitCost: 'Unit cost', costProfile: (_id: string) => 'as you declared it', feeRate: 'Channel fee', feeOfPrice: 'of the storefront price', perSale: 'per sale',
      floorBreakdown: 'Breakdown of the effective floor', currentBreakdown: 'Breakdown of the current price',
      calculatorSteps: (vat: boolean) => [
        'Enter the storefront price of the floor breakdown into the channel’s fee calculator',
        'Compare the fee percentage and the fixed fee',
        vat ? 'Compare the VAT: the calculator takes it from the price including VAT' : 'Sales tax does not take part in the calculator',
        'The margin must match to the cent; a difference means the fee tariff needs checking',
      ],
    },
    strategies: {
      importAction: 'Import strategy assignments ↓',
      // Шаг 94: пояснения под полями черновика — что параметр делает, а не скобки в подписи
      captions: {
        name: 'Your name for the strategy; it shows in lists and on Why this price.',
        priceMinor: 'The price the offer keeps — always within your bounds.',
        targetMarginBp: 'The margin the price aims at, after unit cost and fees.',
        undercutMinor: 'How far below the competitor price to go.',
        atBound: 'What happens when the target lands outside your bounds.',
        scope: 'Which competitor offers count.',
        deadbandMinor: 'Smaller changes than this are not made — the price does not flap.',
        holdWhenWinning: 'While the Buy Box is yours, the price is not lowered.',
        compareLanded: 'Compare prices with shipping included.',
        fulfillmentHandicapMinor: 'Go this much lower when the channel fulfils the winner and not you (for example FBA). 0 — no extra step.',
        creepUp: 'Off by default. While you hold the Buy Box, raise the price one step per scheduled recompute; after losing it, step back and pause.',
        creepStepBp: 'Each raise, as a percentage of the price; never more than the step limit of your guardrails.',
        anchor: 'Which competitor price the target starts from. Lower of the two takes whichever of the Buy Box and the lowest price is lower.',
        competeWith: 'Which competitor offers count, by who fulfills them. An offer whose fulfillment the channel does not name is left out and counted.',
        // Шаг 176 [Р-256]: про Walmart — только пространству с аккаунтом Walmart; клиентский тенант при «только Amazon US» его не видит
        competeWithWalmart: 'Walmart does not say who fulfills an offer — there the filter is unavailable.',
      },
      /** Шаг 178 (#39): колонка таблицы выбора назначения — стратегия предложения и его режим */
      pickColumns: { strategy: 'Strategy and mode' },
      pageTitle: 'Strategies', inUse: 'Strategies in use', offers: 'Offers', draftTitle: 'Draft', name: 'Name', type: 'Type',
      types: { FIXED: 'Fixed price', TARGET_MARGIN: 'Target margin', MATCH_BUYBOX: 'Match the Buy Box', BEAT_LOWEST: 'Beat the lowest price', WIN_BUYBOX: 'Win the Buy Box' },
      fields: { priceMinor: 'Price', targetMarginBp: 'Margin, %', undercutMinor: 'Undercut', deadbandMinor: 'Threshold', holdWhenWinning: 'Keep when winning', atBound: 'Outside bounds', scope: 'Compare against', compareLanded: 'Including shipping',
        fulfillmentHandicapMinor: 'Fulfilment handicap', creepUp: 'Raise while winning', creepStepBp: 'Raise step, %', anchor: 'Anchor', competeWith: 'Compete with' },
      // Шаг 97 [Р-219]: что делает «Win the Buy Box» — карточка типа
      winBuyboxAbout: 'Not holding the Buy Box: the price goes below the winner’s price with shipping. Holding it: the price stays — or, if you switch it on, rises one step per period until the Buy Box is lost, then steps back. Your bounds, step limit and checks still apply; winning is not guaranteed.',
      atBound: { CAP: 'use the bound', HOLD: 'keep the price' }, scopes: { VISIBLE_TOP_N: 'visible offers', MARKET: 'the whole market' },
      anchors: { BUYBOX: 'Buy Box price', LOWEST: 'Lowest price', LOWER_OF_TWO: 'Lower of the two' }, competeWithOptions: { ALL: 'All', CHANNEL: 'FBA only', MERCHANT: 'FBM only' },
      // Шаг 101: те же варианты внутри фразы — описание стратегии и шапка квитанции
      anchorsInline: { BUYBOX: 'Buy Box price', LOWEST: 'lowest price', LOWER_OF_TWO: 'lower of the two' }, competeWithInline: { ALL: 'all', CHANNEL: 'FBA only', MERCHANT: 'FBM only' },
      problems: { REQUIRED: 'required', NOT_A_WHOLE_AMOUNT: 'an amount like 19.99 or a percentage like 12.5', OUT_OF_RANGE: 'out of range', UNKNOWN_TYPE: 'unknown type', UNSUPPORTED_TYPE: 'not calculated by the engine' },
      pick: 'Offers for the preview', preview: 'Preview on these offers', save: 'Save and assign', saveHint: 'Saving is possible only for the preview shown: the server recomputes it and refuses if anything changed.',
      columns: { offer: 'Offer', asOf: 'As of', current: 'Current', proposed: 'Proposed', final: 'Final price', change: 'Change', outcome: 'Outcome', reason: 'Why' },
      headline: (s: { changes: number; unchanged: number; rejected: number; dangerous: number; notEvaluated: number }) =>
        `Would change ${s.changes} · keep ${s.unchanged} · rejected at your limits ${s.rejected}${s.dangerous ? ` (dangerous ${s.dangerous})` : ''} · not calculated ${s.notEvaluated}`,
      asOfSnapshot: (when: string) => `snapshot of ${when}`, asOfNow: (when: string) => `no snapshot, ${when}`, notEvaluated: 'Not calculated',
      unavailable: (text: string) => `The channel does not deliver what this strategy needs: ${text}`,
      dangerous: 'dangerous', saved: (version: number, offers: number) => `Saved as version ${version}, assigned to ${offers} ${offers === 1 ? 'offer' : 'offers'}.`,
      noRight: 'Your role may preview strategies but not save them.',
      usedBy: (n: number) => `— ${n} offers in total`,
      offersOn: (n: number, where: string) => `${n} ${n === 1 ? 'offer' : 'offers'} · ${where}`, showOffers: 'Show offers', hideOffers: 'Hide offers',
      moreOffers: (n: number) => `and ${n} more`, you: 'you',
      unnamed: 'no name', versionShort: (n: number) => `v${n}`, notUsed: 'not assigned',
      newStrategy: 'New strategy', newVersion: 'New version', editing: (name: string, version: number) => `New version of “${name}” (after version ${version})`,
      selectAllCatalog: (n: number) => `All ${n} offers of the catalog — including those on other pages`,
      selectPage: (n: number) => `Select the ${n} on this page`,
      selectNone: 'Select none', notAssignable: 'cannot be assigned',
      selectionCount: (n: number, total: number) => `Selected: ${n} of ${total} offers`,
      selectionWhole: (total: number) => `Selected: all ${total} offers of the catalog`,
      selectionNone: 'Nothing selected',
      selectionReset: 'Paging or changing the filter clears the selection of individual rows.',
      channelPricingTitle: 'Offers priced by the channel itself',
      channelPricingIntro: 'Found when reading the offers of the account, before any strategy is assigned. Switch the channel repricer or the channel bounds off first; until then the database refuses a strategy.',
      noOffers: 'No offers yet: a strategy is assigned to offers once a channel account is connected and its offers are found.', channelPricingNone: 'No offer is priced by the channel itself — every offer can get a strategy.',
      channelPricingMore: (n: number) => `…and ${n} more.`,
      blockedUnavailable: 'Cannot be saved: the channel does not deliver the competitor data this strategy needs for at least one offer.',
      blockedChannelPricing: (offers: string) => `Cannot be saved: the channel prices these offers itself — ${offers}.`,
      confirmTitle: (offers: number) => `Save and assign to ${offers} ${offers === 1 ? 'offer' : 'offers'}?`,
      confirmText: 'The shown preview is saved as a new version; prices of these offers are calculated with it from the next evaluation.',
      confirmSave: 'Yes, save and assign', cancel: 'Cancel',
      rePreviewed: 'The offers changed since the preview. The preview was run again — check it and save again.',
      sample: (shown: number, total: number) => `Preview of ${shown} of ${total} offers: the strategy is applied to all ${total}. The database checks every offer on its own.`,
      // Шаг 150 (#27): таблица стратегий — колонки, цель по типу с пояснением, раскрытие параметров и версий
      table: { strategy: 'Strategy', goal: 'Goal', offers: 'Offers', lastChange: 'Last change', actions: 'Actions' }, details: 'Details',
      goals: { FOLLOW_MARKET: 'Follow the market', PROTECT_MARGIN: 'Protect margin', FIXED_PRICE: 'Fixed price' },
      goalHints: {
        FOLLOW_MARKET: 'Moves with competitor prices — never below your floor or above your maximum price.',
        PROTECT_MARGIN: 'Aims at a margin over your unit cost and fees — within your floor and maximum price.',
        FIXED_PRICE: 'Keeps the one price you set — within your floor and maximum price.',
      },
      versionsTitle: 'Versions', statuses: { DRAFT: 'draft', ACTIVE: 'active', ARCHIVED: 'archived' }, statusUnknown: 'status not recorded', authorUnknown: 'author not recorded',
      defaultFor: (accounts: string) => `Default for new offers on: ${accounts}`, byDefaultRule: 'by default rule',
      versionBy: (author: string, when: string) => `${author} · ${when}`,
      assignVersion: 'Assign', assigning: (name: string, version: number) => `Assign “${name}” version ${version} without a new version`,
      assignConfirmText: 'The shown version is assigned as it is; no new version is created.',
      assigned: (version: number, offers: number) => `Version ${version} assigned to ${offers} ${offers === 1 ? 'offer' : 'offers'}.`,
      /** Шаг R7: подтверждение назначения — имя, число предложений и витрины */
      assignedDone: (name: string, n: number, storefronts: readonly string[]) => `Assigned “${name}” to ${n} ${n === 1 ? 'offer' : 'offers'}${storefronts.length > 0 ? ` on ${storefronts.join(', ')}` : ''}.`,
      unassign: 'Remove strategy', unassignTitle: (offer: string) => `Remove the strategy from ${offer}?`,
      unassignText: 'The offer keeps its current price; with repricing off nothing is calculated. The version itself stays.',
      unassigned: 'Strategy removed.',
    },
    /** Шаг 104 [Р-229]: выгрузка экрана в файл */
    export: {
      competitors: 'Export competitors', button: 'Export', csv: 'CSV', xlsx: 'XLSX', label: 'Export what this screen shows',
      choose: 'Choose a format',
      headerNote: 'Column headers in the file are always in English.',
      guest: 'Export is not available in the public demo',
      created: 'The file is being prepared in the background. You can leave this page.',
      tooMany: (rows: number, limit: number) => `This export would have ${rows} rows — more than the limit of ${limit}. Narrow the period.`,
      tooManyFilter: (rows: number, limit: number) => `This export would have ${rows} rows — more than the limit of ${limit}. Narrow the filter.`,
      empty: 'Nothing to export: the screen shows no rows.',
    },
    jobs: {
      // Шаг 96 (решение по варианту шага 95): на странице — три ссылки на массовые правки
      /** Шаг 179 (#39): импорт описания товара (цвет) — свёрнутым разделом: он не весит столько же, сколько себестоимость и границы */
      moreImports: 'More imports',
      links: { title: 'Start a bulk change', bounds: 'Set minimum & maximum price for many offers', strategies: 'Assign a strategy to many offers', costs: 'Import unit costs', products: 'Import product details (color)' },
      pageTitle: 'Bulk operations', back: '← Offers', historyTitle: 'Past operations', none: 'No bulk operations yet. They appear here when you import unit costs, change the bounds of many offers or assign a strategy to many offers.',
      kinds: {
        COST_IMPORT: 'Import unit costs', REPRICING_ENABLE: 'Enable repricing', STOCK_IMPORT: 'Import stock', STOCK_SYNC_ENABLE: 'Enable stock synchronization', BOUNDS_EDIT: 'Change bounds', BOUNDS_PLAN: 'Compute the bounds differences',
        STRATEGY_ASSIGN: 'Assign strategy', STRATEGY_PREVIEW: 'Preview strategy', PRICE_EVIDENCE: 'Export price evidence',
        PRICE_FEED_EXPORT: 'Export the price feed',
        SCREEN_EXPORT: 'Export a screen',
        IMPORT_TEMPLATE: 'Build an import template', IMPORT_CHECK: 'Check an import file', PRODUCT_IMPORT: 'Import product details',
      },
      queued: 'Queued — the operation starts shortly.',
      preparing: (done: number, total: number | null) => (total === null ? 'Preparing…' : `Preparing: ${done} of ${total}`),
      applying: (done: number, total: number | null) => (total === null ? 'Applying…' : `Applying: ${done} of ${total}`),
      applyingInOneGo: (total: number) => `Applying ${total === 1 ? '1 row' : `${total} rows`} in one go — nothing changes until all are written…`,
      elapsed: (seconds: number) => `Working for ${seconds} s`,
      producing: (done: number, total: number | null) => (total === null ? 'Building the file…' : `Building the file: ${done} of ${total}`),
      interrupted: 'The operation was interrupted and starts again.',
      failed: (reason: string) => `Not carried out: ${reason}`,
      // Шаг 174 (BUG-02): продавцу — слова без кода; код остаётся в журнале задания для поддержки
      errorUnknown: (_code: string) => 'an unexpected error — nothing was changed; if it happens again, tell support when you ran the operation',
      doneCostImport: (rows: number, offers: number, skipped: number) =>
        `Done: unit costs imported for ${offers} ${offers === 1 ? 'offer' : 'offers'} (${rows} rows, ${skipped} unmatched).`,
      donePlan: (offers: number) => `Done: differences computed for ${offers} ${offers === 1 ? 'offer' : 'offers'}.`,
      createdPlan: 'The differences are being computed in the background. The result appears here.',
      doneBounds: (offers: number, changed: number) => (changed === 0 ? `No offer changed: ${offers === 1 ? 'the offer already had' : `all ${offers} offers already had`} these bounds.`
        : changed === offers ? `Successfully updated ${changed} ${changed === 1 ? 'offer' : 'offers'}.`
        : `Successfully updated ${changed} of ${offers} offers — the others already had these bounds.`),
      doneStrategy: (offers: number, version: number) => `Done: version ${version} assigned to ${offers} ${offers === 1 ? 'offer' : 'offers'}.`,
      doneFeedExport: (rows: number, bytes: number) => `Done: ${rows} entries, ${Math.round(bytes / 1024)} KB — the file is ready to download.`,
      doneScreenExport: (rows: number, bytes: number) => `Done: ${rows} ${rows === 1 ? 'row' : 'rows'}, ${Math.round(bytes / 1024)} KB — the file is ready to download.`,
      reportReady: (rows: number) => `Rows not applied: ${rows} — the full list is ready as a file.`,
      donePreview: (offers: number) => `Done: computed for ${offers} ${offers === 1 ? 'offer' : 'offers'}.`,
      doneEnable: (enabled: number, already: number, skipped: number) => `Done: repricing enabled for ${enabled} offers${already > 0 ? `, ${already} were already running` : ''}${skipped > 0 ? `, ${skipped} could not be enabled — see the list` : ''}.`,
      doneEvidence: (rows: number, bytes: number) => `Done: ${rows} rows, ${Math.round(bytes / 1024)} KB — the file is ready to download.`,
      doneTemplate: (rows: number) => `Done: a template with ${rows} ${rows === 1 ? 'row' : 'rows'} — ready to download.`,
      doneCheck: (c: { total: number; changed: number; rejected: number }) => `Done: ${c.total} ${c.total === 1 ? 'row' : 'rows'} checked — ${c.changed} will change, ${c.rejected} with errors.`,
      doneImport: (applied: number, seconds: number) => `Done: ${applied} ${applied === 1 ? 'row' : 'rows'} applied in ${seconds} s.`,
      createdTemplate: 'The template is being built from your current data.',
      createdCheck: 'The file is being checked against your current data.',
      createdImport: 'The import is being applied in the background. You can leave this page.',
      statusLabels: { PENDING: 'Queued', RUNNING: 'Running', SUCCEEDED: 'Done', FAILED: 'Failed', INTERRUPTED: 'Interrupted', CANCELLED: 'Cancelled' },
      donePrefix: 'Done: ',
      effectReadOnly: 'This operation only reads: nothing in the database changes.',
      effectPending: 'Nothing has changed in the database yet: the operation is applied in full or not at all.',
      effectApplied: 'The changes are in the database in full.',
      effectNothing: 'Nothing has changed in the database.',
      effectInterrupted: 'The process died halfway through applying. Nothing has changed in the database — the operation starts again.',
      createdCostImport: 'The import runs in the background. You can leave this page.',
      createdBounds: 'The bounds are being changed in the background. You can leave this page.',
      createdStrategy: 'The strategy is being assigned in the background. You can leave this page.',
      createdPreview: 'The strategy is being computed for every selected offer. The result appears here.',
      createdEvidence: 'The price evidence is being built in the background. You can leave this page.',
      download: 'Download the file', checksum: (sha: string) => `SHA-256 checksum: ${sha}`,
      notFound: 'There is no such operation.',
      cancel: 'Cancel', cancelled: 'Cancelled before it started.',
      notWaiting: 'The operation is already running or finished: it is applied in full or not at all and is not cancelled halfway.',
      queueFull: 'Too many bulk operations are waiting. Wait for them to finish or cancel one.', noFile: 'This operation has no file.',
      attempts: (n: number) => (n > 1 ? `Attempts: ${n}` : ''),
      errors: {
        NO_SOURCE: 'the workspace has no active stock source',
        PLAN_CHANGED: 'the data changed after the preview', COLUMNS_MISSING: 'the file is missing columns',
        NO_ROWS: 'no rows to apply', BAD_REQUEST: 'the request is incomplete', BAD_DRAFT: 'the strategy draft is incomplete',
        BAD_SCOPES: 'no offers selected', CONFLICT: 'the bounds changed in the meantime',
        MFA_REQUIRED: 'two-factor authentication (2FA) is missing', MFA_REQUIRED_WINDOW: 'more than five offers were changed in the last ten minutes: sign in with two-factor authentication (2FA) to continue', FORBIDDEN: 'the role may not do this', JOB_FAILED: 'unexpected error',
        TOO_MANY_ROWS: 'more than 50,000 rows — narrow the period',
        TOO_MANY_ROWS_FILTER: 'more than 50,000 rows — narrow the filter',
        UNKNOWN_JOB_KIND: 'the background process does not know this operation',
        TOO_MANY_ATTEMPTS: 'the operation failed repeatedly and is not retried any further',
        DATA_CHANGED: 'your data changed after the check — check the file again', HAS_ERRORS: 'the file has rows with errors — nothing was applied',
        NOTHING_TO_APPLY: 'nothing to change', CHECK_MISSING: 'the check of this file is missing — check it again', NOT_INTERNAL_POOL: 'the stock source does not take files',
        INVALID: 'the data did not pass the database checks', BAD_FILE: 'the file could not be read',
        // Шаг 174 (BUG-02): причины правки границ, которые прежде доходили до продавца кодом
        MIN_ABOVE_MAX: 'the minimum price would be above the maximum price for at least one offer (a bound set on the product decides) — nothing was changed',
        SCOPE_NOT_FOUND: 'an offer is no longer in your catalog — reload the page and choose again', BAD_EDIT: 'the change is not complete — preview it again',
      },
    },
    /** Шаг 95 [Р-217]: Costs & floors — границы сверху, импорт себестоимости — разделом того же экрана */
    costs: { bulkEditAction: 'Bulk edit minimum & maximum prices ↓', importAction: 'Import unit costs ↓', importBoundsAction: 'Import minimum & maximum prices ↓' },
    /** Шаг 95 [Р-217]: Protections — два вида защиты одной страницей */
    protections: {
      people: 'Stopped by people', rules: 'Prevented by rules',
      peopleHeadline: (n: number, phrase: string) => n === 0 ? `No price change was stopped by a person ${phrase}` : `People stopped ${n} price ${n === 1 ? 'change' : 'changes'} ${phrase}`,
      peopleNone: 'Nothing here: a change appears when someone stops prices on Stop pricing while a price was on its way.',
      whoStopped: 'Who stopped what — Stop pricing',
      otherTitle: (phrase: string) => `Also rejected, blocked or adjusted to a limit ${phrase}`,
      pageOf: (from: number, to: number, total: number) => `${from}–${to} of ${total}`,
      rulesNone: (phrase: string) => `Nothing else was rejected, blocked or adjusted to a limit ${phrase}. Every time a bound, the data checks or a storefront halt rejects, blocks or adjusts a price, it appears here with the reason.`,
    },
    /** Шаг 96: период экранов — 24 часа, 7 и 30 дней или свой диапазон дат в поясе пространства */
    period: {
      label: 'Period',
      // Шаг 96.1: один контрол диапазона — кнопка с датами, календарь, пресеты слева, Apply / Cancel внизу
      presetsLong: { today: 'Today', '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days' },
      // Шаг 96.2: короткая подпись периода — в чипе повторов «×11 · 7d»
      short: { today: 'today', '24h': '24h', '7d': '7d', '30d': '30d' },
      dialog: 'Choose a period', prevMonth: 'Previous month', nextMonth: 'Next month', cancel: 'Cancel', applyRange: 'Apply',
      pickEnd: (start: string) => `Now pick the last day — ${start} or later.`,
      endBeforeStart: (start: string) => `The end can’t be before the start: pick ${start} or a later day.`,
      chosen: (range: string) => `Selected: ${range}.`,
      limit: (days: number) => `Only the last ${days} days can be chosen.`,
      phrase: { today: 'today', '24h': 'in the last 24 hours', '7d': 'in the last 7 days', '30d': 'in the last 30 days' },
      between: (from: string, to: string) => `from ${from} to ${to}`,
      clipped: (days: number) => `Only the last ${days} days are kept here: earlier days are not shown.`,
      // Шаг 172 (#34): «с момента» — окно Daily Overview от прошлого визита
      since: (when: string) => `since ${when}`,
      // Шаг 200 (#05): точный интервал под полем периода — начало и конец в поясе пространства
      exact: (from: string, to: string) => `From ${from} to ${to}`, now: 'now',
    },
    /**
     * Шаг 99 [Р-224, Р-225]: импорты продавца — шаблон с текущими значениями, примерка, применение ровно примерки, журнал. Заголовки
     * колонок файла — английские во всех языках (их читает разбор); пояснение в файле — на языке пространства
     */
    imports: {
      titles: { COSTS: 'Import unit costs', STOCK: 'Import stock', BOUNDS: 'Import minimum & maximum prices', STRATEGY: 'Import strategy assignments', PRODUCTS: 'Import product details' },
      intros: {
        COSTS: 'Download the template with your current unit costs, change what you need and upload it. You see every change before anything is applied.',
        STOCK: 'Download the template with the quantities of this stock source, change what you need and upload it. You see every change before anything is applied.',
        BOUNDS: 'Download the template with your current minimum and maximum prices and minimum margins, change what you need and upload it.',
        STRATEGY: 'Download the template with the strategy of every offer, write the strategy you want and upload it. You see every change before anything is applied.',
        PRODUCTS: 'Download the template with the color of every product, write the color you want and upload it. You see every change before anything is applied.',
      },
      templateCsv: 'Download template (CSV)', templateXlsx: 'Download template (XLSX)',
      templateCaption: 'The template already holds your current values: edit only the cells you want to change.',
      templateReady: 'The template is ready.',
      fileLabel: 'File to import', fileCaption: 'CSV or XLSX. Nothing changes until you apply the check.', file: 'Choose a file (CSV or XLSX)',
      check: 'Check the file', apply: 'Apply', back: 'Choose another file',
      checking: 'The file is being checked against your current data…',
      stats: { total: 'Rows', changed: 'Will change', unchanged: 'Unchanged', rejected: 'With errors' },
      statsLabel: 'Summary of the check',
      sourceRead: (format: string, delimiter: string | null) => `Read as ${format}${delimiter ? ` with the separator “${delimiter === '\t' ? 'tab' : delimiter}”` : ''}`,
      encodingLabel: 'Character set', encodingRead: (encoding: string, confident: boolean) => confident ? `Character set: ${encoding}` : `Character set is probably ${encoding} — check it and change if needed`,
      columnsTitle: 'Columns of the file', columnsCaption: 'We matched the columns by their headers. Correct a column if we got it wrong.',
      columnOption: (name: string, header: string, sample: string) => `${name}${header ? ` — ${header}` : ''}${sample ? ` (e.g. ${sample})` : ''}`,
      errorsTitle: (shown: number, total: number) => (shown < total ? `Rows with errors: first ${shown} of ${total}` : `Rows with errors: ${total}`),
      errorsReport: 'All rows with errors as a file',
      errorColumns: { line: 'Row', key: 'SKU', column: 'Column', problem: 'What is wrong' },
      changesTitle: (shown: number, total: number) => (shown < total ? `Changes: first ${shown} of ${total} rows` : `Changes: ${total} ${total === 1 ? 'row' : 'rows'}`),
      changeColumns: { line: 'Row', offer: 'Offer', field: 'Field', from: 'Now', to: 'After' },
      applyBlocked: {
        errors: (n: number) => `Fix the ${n} ${n === 1 ? 'row' : 'rows'} with errors and check the file again: a file with errors is not applied at all.`,
        nothing: 'Nothing to change: every row matches your current values.',
      },
      blocked: (missing: readonly string[]) => `The file has no column for: ${missing.join(', ')}. Choose the columns or download the template.`,
      allOrNothing: 'Apply changes exactly the rows checked here — all of them or none. If your data changes after the check, applying stops and asks you to check again.',
      mfa: 'Applying requires a sign-in with two-factor authentication (2FA).',
      applied: (n: number, seconds: number) => `${n} ${n === 1 ? 'row' : 'rows'} applied in ${seconds} s`,
      noRight: 'Your role may view these values but not import them.',
      stockSource: 'Stock source', stockSourceCaption: 'Quantities go to this source. Only a source kept in TMPrice takes a file.',
      noStockSource: 'Add a stock source kept in TMPrice first — the file goes into it.',
      fields: {
        sku: 'SKU', storefront: 'Storefront', title: 'Title', unit_cost: 'Unit cost', currency: 'Currency', fee_percent: 'Channel fee, %', fixed_fee: 'Fixed fee',
        quantity: 'Quantity', min_price: 'Minimum price', max_price: 'Maximum price', min_margin_percent: 'Minimum margin, %', strategy: 'Strategy', color: 'Color',
      },
      problems: {
        KEY_EMPTY: 'no SKU in the row',
        NOT_FOUND: 'nothing in your catalog has this SKU',
        AMBIGUOUS: 'this SKU is on more than one storefront or product — fill in the storefront column',
        STOREFRONT_NOT_FOUND: 'this SKU is not sold on that storefront',
        DUPLICATE: 'the same offer is in more than one row — keep one of them',
        NOT_A_NUMBER: 'not a number',
        AMBIGUOUS_SEPARATOR: 'the number is ambiguous: “10.505” is either 10,505 or 10.505 — the import does not guess',
        NEGATIVE: 'the amount is negative',
        TOO_LARGE: 'the amount is implausibly large',
        NOT_POSITIVE: 'the price must be above zero',
        CURRENCY_UNSUPPORTED: 'the currency is neither EUR nor USD',
        CURRENCY_NOT_OF_OFFER: 'not the currency of the offer — the import does not convert currencies',
        PERCENT_OUT_OF_RANGE: 'the percentage is 100 or more',
        PERCENT_AMBIGUOUS: 'below one percent without a % sign: “0.15” is either 15% or 0.15%',
        QUANTITY_INVALID: 'the quantity must be a whole number of pieces, 0 or more',
        COST_MISSING: 'a fee without a unit cost: add the unit cost',
        MIN_ABOVE_MAX: (min: string, max: string) => `the minimum price ${min} would be above the maximum price ${max}`,
        MARGIN_HELD_WIDER: (wider: string) => `a minimum margin of ${wider} is set for the whole workspace, channel account or product — a lower one for this offer changes nothing`,
        MARGIN_FLOOR_ABOVE_MAX: (floor: string, max: string) => `with this minimum margin the price floor would be ${floor}, above the maximum price ${max} — no price would pass`,
        BOUND_HELD_ELSEWHERE: 'a bound set for the whole product decides — this offer value changes nothing',
        STRATEGY_NOT_FOUND: 'no strategy with this name',
        STRATEGY_AMBIGUOUS: 'more than one strategy has this name — rename one on the Strategies page',
        STRATEGY_NOT_ACTIVE: 'the strategy has no active version',
        STRATEGY_UNAVAILABLE: (why: string) => `the channel does not give the data this strategy needs: ${why}`,
        CHANNEL_PRICING: 'the channel prices this offer itself — TMPrice does not assign a strategy',
        COLOR_INVALID: 'the color must be a word of at most 40 characters, without line breaks',
      },
      notes: {
        COSTS: [
          'How to fill in: one row per offer. Change the cells you want; leave a cell empty to keep the current value.',
          'unit_cost — what one piece costs you, in the currency of the offer (e.g. 7.50). currency — EUR or USD; the import does not convert currencies.',
          'fee_percent — the channel fee as a percentage of the price (e.g. 15%). fixed_fee — a fixed fee per sale (e.g. 0.30). Empty — the fee stays as it is.',
          'Rows that start with # are ignored. Upload the file, check it, then apply: a single row with an error stops the whole import.',
        ],
        STOCK: [
          'How to fill in: one row per product. Change quantity to the pieces you have; leave it empty to keep the current value.',
          'quantity — whole pieces in this stock source. Each channel gets it minus the buffer of that channel.',
          'Rows that start with # are ignored. Upload the file, check it, then apply: a single row with an error stops the whole import.',
        ],
        BOUNDS: [
          'How to fill in: one row per offer. Change the cells you want; leave a cell empty to keep the current value.',
          'min_price and max_price — your minimum and maximum price in the currency of the offer (e.g. 14.00). min_margin_percent — the lowest margin you accept (e.g. 12%).',
          'TMPrice never sends a price below the minimum price or the margin floor, nor above the maximum price.',
          'Rows that start with # are ignored. Upload the file, check it, then apply: a single row with an error stops the whole import.',
        ],
        STRATEGY: [
          'How to fill in: one row per offer. Write the name of a strategy exactly as on the Strategies page; leave it empty to keep the current strategy.',
          'If repricing is on for an offer, its next price decision uses the new strategy.',
          'Rows that start with # are ignored. Upload the file, check it, then apply: a single row with an error stops the whole import.',
        ],
        PRODUCTS: [
          'How to fill in: one row per product. Write the color of the product as a word (e.g. grey); leave the cell empty to keep the current color, write - to remove it.',
          'The color appears under the product name. Common color words (black, white, grey, red, green, blue…) also get a sample circle; any other word is shown as text.',
          'Rows that start with # are ignored. Upload the file, check it, then apply: a single row with an error stops the whole import.',
        ],
      },
      exampleKey: 'example: ABC-123', exampleTitle: 'Garden hose, 15 m', exampleStrategy: 'Beat the lowest price', exampleColor: 'grey',
      sheets: { data: 'Data', help: 'Help' },
      historyTitle: 'Import history', historyEmpty: 'No imports yet.',
      historyColumns: { when: 'When', who: 'Who', outcome: 'Result', file: 'File', rows: 'Rows', time: 'Time' },
      historyRows: (c: { total: number; changed: number; unchanged: number; rejected: number }) => `${c.total} ${c.total === 1 ? 'row' : 'rows'} · ${c.changed} to change · ${c.rejected} with errors`,
      historyApplied: (changed: number, total: number) => `${changed} of ${total} ${total === 1 ? 'row' : 'rows'} applied`,
      seconds: (s: number) => `${s} s`,
      checksum: (sha: string) => `SHA-256 checksum: ${sha}`,
      you: 'you',
      outcomes: { CHECKED: 'Checked', APPLIED: 'Applied', REFUSED: 'Not applied' },
      reasons: {
        DATA_CHANGED: 'your data changed after the check', HAS_ERRORS: 'the file has rows with errors', NOTHING_TO_APPLY: 'nothing to change',
        MFA_REQUIRED: 'two-factor authentication (2FA) is needed', MFA_REQUIRED_WINDOW: 'more than five offers changed in ten minutes without two-factor authentication (2FA)', FORBIDDEN: 'the role may not do this',
        NOT_INTERNAL_POOL: 'the stock source does not take files', INVALID: 'the data did not pass the database checks',
      },
    },
    /** Шаг 177 (#39, уточнение Р-140): выбор для массовых операций — виден всегда, переживает страницы и фильтры */
    selection: {
      toBounds: 'Change bounds of the selected', toStrategy: 'Assign a strategy to the selected',
      /** Шаг R3a (трек R): ничего не выбрано — на месте строки выбора подсказка и «Select all N» */
      hint: 'Select offers to change bounds or strategy in bulk',
      counter: (n: number, outside: number) => (n === 0 ? 'Nothing selected' : `${n} selected · ${outside} outside current view`),
      review: 'Review selection', reviewBack: 'Show all offers', reviewTitle: 'Only the selected offers', clear: 'Clear selection',
      selectAllMatching: (n: number) => (n === 1 ? 'Select the 1 matching offer' : `Select all ${n} matching`), selectAll: (n: number) => (n === 1 ? 'Select the 1 offer' : `Select all ${n} offers`),
      badge: (filter: string) => `All matching: ${filter}`, wholeCatalog: 'the whole catalog', remove: 'Remove',
      column: 'Select', pick: (label: string) => `Select ${label}`,
      // Шаг 210: галочка строки, которую решает ответ сервера о выборе, пока ответа нет
      waiting: 'Checking whether this offer is selected…',
      limit: (max: number) => `You can tick up to ${max} offers by hand. For more, filter the list and use “Select all matching”.`,
      bad: (max: number) => `The selection could not be read: tick up to ${max} offers by hand, or filter the list and use “Select all matching”. Nothing was changed.`,
      planAll: (n: number) => `Every offer in this edit (${n})`,
    },
    boundsEdit: {
      amountLabel: 'New amount', percentLabel: 'Change, %',
      pageTitle: 'Set minimum & maximum price', select: 'Offers', minPrice: 'Minimum price', maxPrice: 'Maximum price', keep: 'unchanged', set: 'set to (amount)', percent: 'change by (%)',
      shownRows: (shown: number, of: number) => `Showing ${shown} of ${of} rows — the flagged ones first`,
      selectPage: (n: number) => `Select the ${n} on this page`,
      selectAllCatalog: (n: number) => `All ${n} offers of the catalog — including those on other pages`,
      selectionCount: (n: number, total: number) => `Selected: ${n} of ${total} offers`,
      selectionWhole: (total: number) => `Selected: all ${total} offers of the catalog`,
      selectionNone: 'Nothing selected',
      selectionReset: 'Paging or changing the filter clears the selection of individual rows.',
      selectNone: 'Select none', badInput: (text: string) => `“${text}” is not an amount or a percentage`,
      plan: 'Preview changes', apply: 'Apply', back: 'Change the request',
      /** Шаг 175: применять нечего — кнопка неактивна и говорит почему */
      nothingWouldChange: 'Nothing would change: every selected offer already has these bounds.',
      columns: { offer: 'Offer', minBefore: 'min before', minAfter: 'min after', maxBefore: 'max before', maxAfter: 'max after', price: 'Current price', notes: 'Attention' },
      stats: { offers: 'Offers', changed: 'Will change', unchanged: 'Unchanged', flagged: 'Need attention', pricesOutside: 'Price outside the new bounds' },
      statsLabel: 'Summary of the changes',
      mfa: 'More than one offer: applying requires a sign-in with two-factor authentication (2FA).',
      flags: {
        PRICE_BELOW_NEW_FLOOR: (price: string, floor: string) => `the current price ${price} is below the new minimum price ${floor}`,
        PRICE_ABOVE_NEW_CEILING: (price: string, ceiling: string) => `the current price ${price} is above the new maximum price ${ceiling}`,
        /** Шаг 175: в тени новые цены только считаются — пометка не обещает, что цену поправит следующее решение */
        shadowNote: 'shadow mode: new prices are only calculated, nothing is sent to your store',
        BIG_CHANGE: (pct: string) => `a bound moves by more than ${pct}`,
        MARGIN_FLOOR_ABOVE_MIN: (floor: string) => `the minimum-margin floor ${floor} stays above your minimum price — prices still never go below ${floor}`,
        NO_EFFECT: 'no effect: the product-level bound stays decisive',
      },
      /** Шаг 174 (BUG-02): отказ правки — один текст словами: предложения подписью, суммы — с валютой, «ничего не изменено» */
      problems: {
        NO_SCOPES: 'Choose at least one offer.',
        NOTHING_TO_CHANGE: 'Choose what to change: the minimum price, the maximum price or both.',
        UNKNOWN_SCOPE: (n: number) => `${n === 1 ? 'One selected offer is' : `${n} selected offers are`} no longer in your catalog — reload the page and choose again.`,
        MIN_ABOVE_MAX: (n: number, list: string) => `The minimum price would be above the maximum price for ${n === 1 ? '1 offer' : `${n} offers`}: ${list}. Fix the values and preview again.`,
        crossedOffer: (offer: string, min: string, max: string) => `${offer} (minimum ${min}, maximum ${max})`,
        BAD_AMOUNT: (bound: string, n: number, list: string) => `The new ${bound} would be zero or below for ${n === 1 ? '1 offer' : `${n} offers`}: ${list}.`,
        BOUND_NOT_SET: (bound: string, n: number, list: string) => `A percentage change needs an existing ${bound}; it is not set for ${n === 1 ? '1 offer' : `${n} offers`}: ${list}.`,
        list: (shown: readonly string[], more: number) => `${shown.join('; ')}${more > 0 ? ` and ${more} more` : ''}`,
        minPrice: 'minimum price', maxPrice: 'maximum price', unknownOffer: 'an offer no longer in your catalog',
        nothingChanged: 'Nothing was changed.',
      },
      applied: (n: number) => `Bounds of ${n} ${n === 1 ? 'offer' : 'offers'} changed.`,
      noRight: 'Your role may view bounds but not change them.',
    },
    feed: {
      /** Шаг 95 [Р-217]: единственный журнал цен — записи в канал или все решения (с записью и без) */
      // Шаг 145 (аудит UX): «sent» — только о настоящих отправках; в тени цены не уходят
      // Шаг 171 (#34): причина решения — выборка группы карточки «What changed» Daily Overview
      cause: { label: 'Cause', all: 'Any cause' },
      kind: { label: 'Kind', writes: 'Proposed updates', decisions: 'Price decisions', writesCaption: 'Price updates the engine proposed: sent to a store, held back in shadow mode, or stopped.', decisionsCaption: 'Every price decision, with or without a proposed update. Status belongs to updates only.' },
      countsLead: (phrase: string) => `Updates ${phrase}, by status:`,
      // Шаг 96: решения — с периодом и исходом (вариант шага 95 принят)
      outcome: { label: 'Outcome', all: 'all', CHANGED: 'approved (sent, or held in shadow mode)', NO_CHANGE: 'no change', REJECTED: 'rejected or blocked' },
      // Шаг 96 (А5): в тени нули сводки объясняет фраза над ней
      // Шаг 96 (Б11): поиск фильтрует таблицу по первым найденным предложениям — если нашлось больше, экран это говорит
      searchLimited: (shown: number, total: number) => `${total} offers match — the list shows the first ${shown} of them.`,
      pageTitle: 'Price changes', empty: 'No price changes yet. They appear once repricing is on and a price is sent to a channel.',
      columns: { when: 'When', offer: 'Offer', from: 'From', to: 'To', change: 'Change', status: 'Status', source: 'Source', reason: 'Reason' },
      counts: (c: { applied: number; inFlight: number; notSent: number; superseded: number; shadowHeld: number }) => `${c.shadowHeld > 0 ? `Held by shadow mode ${c.shadowHeld} · applied` : 'Applied'} ${c.applied} · in progress ${c.inFlight} · not sent ${c.notSent} · replaced ${c.superseded}`,
      statuses: { PENDING: 'Queued', DISPATCHED: 'Sent', ACCEPTED: 'Accepted, not confirmed', APPLIED: 'Applied', NOT_APPLIED: 'Not applied', FAILED: 'Failed', BLOCKED: 'Blocked', SUPERSEDED: 'Replaced by a newer price', DISCARDED_STALE: 'Not sent', BUDGET_EXHAUSTED: 'Edit budget used up', SHADOW_HELD: 'Held by shadow mode' },
      sourceManual: 'Manual price', sourceUnknown: 'unknown decision', sourceRule: (code: string) => `rule ${code}`,
      filters: { status: 'Status', offer: 'Offer', period: 'Period', all: 'all', apply: 'Show' },
      statusGroups: { APPLIED: 'applied', IN_FLIGHT: 'in progress', NOT_SENT: 'not sent', SUPERSEDED: 'replaced by a newer price', SHADOW_HELD: 'held by shadow mode' },
      periodDays: (days: number) => `last ${days} ${days === 1 ? 'day' : 'days'}`,
      page: (from: number, to: number, total: number) => (total === 0 ? 'No entries' : `${from}–${to} of ${total}`),
      previous: '← Newer', next: 'Older →',
    },
    dangerous: {
      // Шаг 144 (аудит UX, 1.3): честная формулировка — снижения, которые предотвратил пол, и сумма разниц предложенных цен, а не «продали бы дешевле»
      floorHeadline: (n: number, phrase: string, amounts: string[], offers = n) => n === 0
        ? `The floor did not have to hold a price ${phrase}`
        : `Your floor blocked ${n} price ${n === 1 ? 'cut' : 'cuts'} on ${offers} ${offers === 1 ? 'offer' : 'offers'}${amounts.length ? `: ${amounts.join(' + ')} total gap, not profit` : ''}`,
      floorNote: 'One blocked cut is counted once, however many times the price was re-checked while it lasted.',
      floorShadowOnly: 'Holds on channel accounts in shadow mode only, as on the Shadow mode screen.', floorShowAll: 'Show all channel accounts',
      floorDetailsGone: 'The details of this hold are no longer kept.',
      // Шаг 96 (Б12): одинаковые удержания одного предложения — одной строкой «×N»
      repeated: (n: number, phrase: string) => `×${n} ${phrase}`,
      // Шаг 102 [Р-227]: удержания пола распродажи — отдельной строкой, в «пол удержал» не входят
      clearanceHeld: (n: number, phrase: string) => `The clearance floor held the price ${n} ${n === 1 ? 'time' : 'times'} ${phrase} — an intentional loss, not counted above`, clearanceKind: 'clearance floor',
      floorTitle: 'Floor holds', floorKinds: { CAPPED: 'set to the floor', HELD: 'kept unchanged' },
      // Шаг 96.2: «как удержано» — свойство секции, одной фразой; строка отмечает только вид, который отличается от остальных
      floorCaption: { CAPPED: 'Each hold set the price to your floor.', HELD: 'Each hold kept the price unchanged at your floor.', MIXED: 'Each hold set the price to your floor; rows marked “kept unchanged” kept it there.' },
      floorColumns: { when: 'When', offer: 'Offer', kind: 'Held how', target: 'Strategy wanted', floor: 'Floor', below: 'Cheaper by', reason: 'Reason' },
      gateTitle: 'Rejected by the safety checks (normally none)',
      headline: (n: number, phrase: string) => `Your bounds stopped ${n} dangerous ${n === 1 ? 'change' : 'changes'} ${phrase}`,
      period: (days: number) => `${days} ${days === 1 ? 'day' : 'days'}`,
      prevented: 'Distance to the bound, in total', worst: 'Furthest beyond a bound', byUnit: 'By offer', byBound: 'By bound', none: 'None in this period.',
      truncated: 'The period is longer than the 30 days decisions are kept: the report is incomplete.',
      columns: { when: 'When', offer: 'Offer', proposed: 'Proposed', bound: 'Bound', deviation: 'Beyond bound', reason: 'Reason' },
    },
    /** Шаг 69 (K1, K4): язык и пояс показа тенанта */
    settings: {
      title: 'Language and time zone of this workspace',
      intro: 'Screens and emails of this workspace use this language, and times are shown in this time zone. Inside the system all times are kept in UTC.',
      language: 'Language', timeZone: 'Time zone',
      timeZoneHint: 'Times on every screen and in every email of this workspace are shown in this time zone.', timeZoneFromStorefront: (zone: string) => `From your first storefront — ${zone}`,
      save: 'Save', saved: 'Saved.', readOnly: 'Only the owner or a manager of this workspace can change these settings.',
      timeZoneDefault: (zone: string) => `Now ${zone} — the default from your first storefront; choose a time zone to set your own.`,
      invalid: 'These settings cannot be saved: choose a language and a time zone from the list.',
      timeZoneUnknown: 'This time zone is not known. Choose one from the list.',
    },
    compliance: {
      /** Шаг 68 (K3): прямой адрес вкладки у тенанта без витрин ЕС */
      notApplicable: 'The Omnibus rule for discount prices is EU law. None of your connected storefronts is in the EU, so there is nothing to check here.',
      intro: 'A discount’s prior price may be at most the lowest price of the 30 days before it starts. The rule applies per channel and storefront, with days by the storefront time zone; the database refuses an announcement that breaks it.',
      checkTitle: 'Check a discount before announcing it',
      fields: { offer: 'Offer', reference: 'Stated prior price', sale: 'Discount price', startsAt: 'Discount starts', endsAt: 'Discount ends (optional)' },
      check: 'Check', checking: 'Checking…', announce: 'Announce discount', announcing: 'Announcing…',
      verdicts: { COMPLIANT: 'Check passed', VIOLATION: 'Check failed', UNVERIFIED: 'Not verifiable' }, announceTitle: 'Announce this discount?', announceConfirm: 'The discount and its check are stored as evidence and cannot be deleted.',
      announced: 'Discount announced and stored with its check.',
      violation: (reference: string, lowest: string, days: number) => `This discount breaks the rule: the stated prior price ${reference} is above the lowest price ${lowest} of the last ${days} days.`,
      compliant: (reference: string, lowest: string) => `The stated prior price ${reference} is not above the lowest price ${lowest} of the window.`,
      unverified: 'Cannot be verified: the price history does not cover the whole window.',
      statuses: {
        OK: (_since: string) => 'Price history covers the whole 30-day window.',
        INCOMPLETE_HISTORY: (since: string) => `Price history starts only at ${since}; the lowest price before that is unknown.`,
        NO_PRICE_HISTORY: (_since: string) => 'No price of ours for this offer before the discount starts.',
        TIME_ZONE_UNKNOWN: (_since: string) => 'The storefront time zone is not set: storefront days cannot be counted.',
        WINDOW_OPEN: (_since: string) => 'The discount starts later: prices until its start are not known yet — check again when it starts.',
        EXTERNAL_CHANGES: (_since: string) => 'Prices set outside TMPrice were noticed in the window: they are included, the check is not reliable.',
      },
      window: (from: string, to: string, tz: string) => `Window ${from} – ${to} (${tz})`,
      windowUnknown: 'Window unknown',
      lowest: 'Lowest price in the window',
      period: (from: string, to: string | null) => (to ? `${from} – ${to}` : `from ${from}`),
      reportTitle: 'Announced discounts',
      headline: (c: { COMPLIANT: number; VIOLATION: number; UNVERIFIED: number }) => `Correct ${c.COMPLIANT} · incorrect ${c.VIOLATION} · not verifiable ${c.UNVERIFIED}`,
      columns: { offer: 'Offer', reference: 'Prior price', sale: 'Discount price', period: 'Period', atAnnouncement: 'At announcement', now: 'Checked again now' },
      empty: 'No discounts announced yet. Before you announce a discount with a "was" price, check it above: the prior price may be at most the lowest price of the offer in the 30 days before the discount starts. Announced discounts and their check appear here.',
      evidenceByOffer: (n: number) => `The evidence is exported per offer (${n} in the catalog): a dispute is always about one offer.`,
      evidenceTitle: 'Evidence: price history for a period',
      evidenceHint: 'Storefront days with lowest, highest, first and last price; corrections are marked. The file carries a SHA-256 checksum.',
      evidenceFrom: 'From', evidenceTo: 'To', evidenceAll: 'all offers', download: 'Download CSV',
      depth: {
        title: 'How much price history we see',
        notAGuarantee: 'This module does not guarantee compliance. It checks against the price history we know and shows how deep it is.',
        seen: (days: number, since: string) => `We see ${days} ${days === 1 ? 'day' : 'days'} of price history for this offer (since ${since}).`,
        none: 'We see no price history for this offer.',
        reliableShort: 'Reliable', incompleteShort: 'Incomplete', reliable: 'The check is reliable for the history we know.',
        incomplete: {
          INCOMPLETE_HISTORY: (days: number, needed: number) => `The check is incomplete: the window needs ${needed} days, we see ${days}.`,
          NO_PRICE_HISTORY: (_days: number, _needed: number) => 'The check is incomplete: we know no price of this offer.',
          EXTERNAL_CHANGES: (_days: number, _needed: number) => 'The check is incomplete: prices were set outside TMPrice in the window.',
          WINDOW_OPEN: (_days: number, _needed: number) => 'The check is incomplete: the discount starts later, prices until then are not known yet.',
          TIME_ZONE_UNKNOWN: (_days: number, _needed: number) => 'The check is incomplete: the storefront day boundary is not set.',
        },
        external: (n: number) => `${n} ${n === 1 ? 'price change' : 'price changes'} made outside TMPrice noticed in the window — included in the lowest price.`,
        limit: 'Prices set in the channel back office or by another tool that our reconciliation did not notice are not visible.',
        columns: { offer: 'Offer', seen: 'History we see', reliability: 'Check' },
      },
      cannotCheckTitle: 'What this module cannot check',
      cannotCheck: [
        'Prices set outside TMPrice (in the channel back office, by another tool) before the offer was connected: the history starts with our first price.',
        'Discounts shown by the channel itself (strike-through prices, coupons, Lightning Deals) that were not announced here.',
        'Storefronts without a confirmed time zone (amazon.com, eBay US): storefront days cannot be counted.',
        'Whether the channel actually displayed the stated prior price: the channel does not return the displayed reference price.',
        'Price reductions without a stated prior price and exceptions for perishable goods or gradual reductions: legal assessment, not a price rule.',
      ],
    },
    stop: {
      pageTitle: 'Stop pricing',
      // Шаг 96 (А10): первой строкой — что пауза безопасна
      pauseSafe: 'Pause is safe: current prices stay as they are, and you can resume anytime with a note.',
      humanTitle: 'Stop by a person',
      humanIntro: 'Stops ALL price changes without exceptions — fixed and margin prices too. A stop of the whole workspace also covers channel accounts connected later. Only a person with a note can resume it.',
      systemTitle: 'Storefront halts by the system',
      systemIntro: 'The data checks halt only competitor-derived prices when a storefront delivers broken data. A fresh sample releases the halt automatically where the channel allows polling; on Amazon there is no competitor polling, so only a person releases it.',
      distrustTitle: 'Channel distrusted by the system',
      distrustIntro: 'The channel does not apply our numbers as we send them — for example it added tax to a price that already includes it. A fixed price would take the same broken path, so ALL prices and the channel price threshold are held. Only a person with the right, two-factor authentication (2FA) and a note releases it.',
      activeDistrusts: 'Active distrusts', distrustHistory: 'Released distrusts', releaseDistrust: 'Trust again',
      distrustHolds: 'Holds all prices, including fixed and margin prices, and the channel price threshold',
      haltManualOnly: (channel: string) => `${channel} gives no competitor sample: only a person releases this halt`,
      // Шаг 157 (#28): строка состояния Stop pricing и одна строка, пока системных остановок нет
      headline: { running: 'Pricing is running', runningShadow: 'Pricing is running (shadow mode: nothing is sent)', runningSomeShadow: (n: number, total: number) => `Pricing is running (${n} of ${total} channel accounts in shadow mode: nothing is sent from ${n === 1 ? 'it' : 'them'})`, stopped: (scope: string, by: string, when: string, note: string) => `Stopped: ${scope} — by ${by}, ${when}. Note: ${note}`, more: (n: number) => `${n} more ${n === 1 ? 'stop' : 'stops'}`, halts: (n: number) => `${n} storefront ${n === 1 ? 'halt' : 'halts'} by the system`, distrusts: (n: number) => `${n} ${n === 1 ? 'channel' : 'channels'} distrusted by the system` },
      systemNone: 'The system has not stopped any prices.', systemHow: 'How the system stops prices',
      kindsTitle: 'Three kinds of stop',
      kindsColumns: { kind: 'Kind', holds: 'What it holds', setBy: 'Who sets it', release: 'How it ends', active: 'Active' },
      kinds: {
        HUMAN: { title: 'Stop by a person', holds: 'All prices', setBy: 'Owner or manager, with a note', release: 'Owner or manager, with a note and two-factor authentication (2FA)' },
        SYSTEM_HALT: { title: 'Storefront halt', holds: 'Only competitor-derived prices', setBy: 'System: broken input data', release: 'Fresh sample where the channel allows it, otherwise a person' },
        CHANNEL_DISTRUST: { title: 'Channel distrust', holds: 'All prices and the channel price threshold', setBy: 'System: the channel changes our numbers', release: 'Only a person: the owner or a manager, two-factor authentication (2FA), note' },
      },
      running: 'Running', stopped: 'Stopped', stoppedAt: (when: string) => `stopped ${when}`, coveredBy: (label: string, since: string) => `Stopped by: ${label} since ${since}`,
      stillStoppedBy: (label: string) => `Also stopped by: ${label}. Resuming this stop leaves that one in place.`,
      stopTenant: 'Stop the whole workspace', stopTarget: 'Stop', resume: 'Resume', release: 'Release',
      activeStops: 'Active stops', stopHistory: 'Resumed', activeHalts: 'Active halts', haltHistory: 'Released halts', none: 'None.', noAccounts: 'No channel account yet.', noneStops: 'No active stops — prices change normally.', noneHalts: 'No storefront is halted — competitor-derived prices change normally.', noneDistrusts: 'Every channel is trusted — no prices are held.',
      by: (who: string) => `By: ${who}`, noteLabel: (note: string) => `Note: “${note}”`, notStoppedTitle: 'Not stopped:',
      noRight: 'Your role may view this screen but not stop or resume pricing.',
      tenantTitle: 'Whole workspace', sameCover: (n: number, labels: readonly string[]) => `These cover the same ${n} ${n === 1 ? 'offer' : 'offers'}: ${labels.join(', ')}.`, narrowerTitle: 'Stop only a channel account or a storefront', accountsTitle: 'Channel accounts', storefrontsTitle: 'Storefronts',
      impact: (prices: number, pending: number) => `All prices of ${prices} ${prices === 1 ? 'offer' : 'offers'} stop changing${pending ? `; ${pending} queued price ${pending === 1 ? 'update is' : 'updates are'} not sent` : ''}`,
      /** Шаг R7 (трек R): подтверждение действия — точная область: сколько предложений и где; что ещё держит цены */
      done: {
        where: { TENANT: (_label: string) => 'in the whole workspace', CHANNEL_ACCOUNT: (label: string) => `in the ${label}`, STOREFRONT: (label: string) => `on ${label}` },
        stopped: (n: number, where: string) => `Stopped ${n} ${n === 1 ? 'offer' : 'offers'} ${where}. Prices stay.`,
        stoppedNone: (where: string) => `The stop ${where} is on. No offer was being repriced there.`,
        queued: (n: number) => ` ${n} queued price ${n === 1 ? 'update is' : 'updates are'} not sent.`,
        resumed: (n: number, where: string) => `Repricing is on again for ${n} ${n === 1 ? 'offer' : 'offers'} ${where}.`,
        resumedScope: (where: string) => `Repricing is on again ${where}.`,
        resumedNone: (where: string) => `The stop ${where} is lifted. No offer is repriced there.`,
        lifted: (where: string) => `The stop ${where} is lifted, but prices stay.`,
        stillStopped: (labels: readonly string[]) => ` Still stopped: ${labels.join(', ')}.`,
        halted: (labels: readonly string[]) => ` Prices that follow competitors still wait: the system halted ${labels.join(', ')}.`,
      },
      wholeTenant: 'the whole workspace', account: (channel: string) => `${channel} account`, storefront: (_channel: string, storefront: string) => storefront,
      unknownMember: 'unknown member', you: (role: string) => `${role} (you)`,
      releasedBy: (when: string, who: string, note: string) => `${when} by ${who}${note ? `: “${note}”` : ''}`,
      haltReview: (when: string) => `Fresh sample check after ${when}`, haltReleasedAuto: (when: string) => `automatically by a fresh sample ${when}`,
      notStopped: ['Stock synchronization', 'An update already sent to the channel: its outcome is accepted'],
      auditTitle: 'Audit log: stops, roles and channel events',
      auditColumns: { when: 'When', action: 'Action', who: 'Initiated by', subject: 'Subject', note: 'Note' },
      // Шаг 191 (B): пустой журнал — за выбранный период; что журнал содержит, говорит его заголовок
      auditEmpty: 'No events found for the selected date range.',
      auditActions: { 'pricing.stop_created': 'Pricing stopped', 'pricing.stop_released': 'Pricing resumed', 'pricing.halt_created': 'Storefront halted by the system', 'pricing.halt_released': 'Storefront halt released', 'pricing.distrust_created': 'Channel distrusted by the system — all prices held', 'pricing.distrust_released': 'Distrust of the channel released', 'membership.role_changed': 'Role changed', 'channel.offer_unpublished': 'Offer unpublished: uncompetitive price' },
      /** Шаг 89: почему канал снял предложение — словами и с ценой «в другом месте», если канал её назвал */
      offerUnpublishedDetail: (elsewhere: string | null) => `The same product is cheaper elsewhere${elsewhere ? ` (${elsewhere})` : ''} — on another channel or sold by Walmart itself. TMPrice does not change the price for you here.`,
      /** Шаг 88 [Р-213]: чья роль и как сменилась — прежняя и новая роль; в памяти стенда адреса участника нет */
      roleChanged: (member: string | null, from: string, to: string) => (member ? `${member}: ${from} → ${to}` : `${from} → ${to}`),
      system: 'System',
      confirmTitle: (label: string) => `Stop all price changes: ${label}?`,
      confirmTenant: (impact: string) => `${impact}. The stop also covers channel accounts connected later. The owner or a manager can resume it with two-factor authentication (2FA).`,
      confirmChannel: (impact: string) => `${impact}. The owner or a manager can resume it with a note.`,
    },
  },
};
