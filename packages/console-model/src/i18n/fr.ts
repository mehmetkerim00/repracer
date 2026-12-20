import type { AnyReasonCode, FloorRaiseReason, SanityNoteCode } from '@repracer/pricing-model';
import type { LimitCode } from '../explain.ts';
import type { GapCode } from '../world.ts';
import type { Messages } from './index.ts';
import { numberFormat, type AlertNumbers, type ReasonEffectCode, type ValueKey } from './shape.ts';
import type { Fmt, Locale, Template } from './types.ts';

const noValue = 'aucune valeur';
const opt = (f: Fmt, key: string, render: () => string): string => (f.has(key) ? render() : '');

const titles: Record<AnyReasonCode, string> = {
  INVALID_AMOUNT: 'Montant invalide dans les données de la concurrence', CURRENCY_MISMATCH: 'Devise étrangère dans les données de la concurrence', PRICE_BASIS_MISMATCH: 'TTC et HT confondus',
  INCONSISTENT_SNAPSHOT: 'Données de la concurrence incohérentes', SNAPSHOT_FROM_FUTURE: 'Données de la concurrence datées du futur', SNAPSHOT_TOO_OLD: 'Données de la concurrence périmées', OUT_OF_ORDER: 'Anciennes données de la concurrence ignorées',
  CHANNEL_HALTED: 'Prix basés sur la concurrence suspendus', CHANNEL_MASS_SHIFT: 'Variation massive des prix — site suspendu', UNIT_SCALE_X100: 'Prix exactement ×100',
  UNIT_SCALE_X0_01: 'Prix exactement ×0.01', PRICE_BELOW_COST_ANCHOR: 'Prix concurrent inférieur au coût', PRICE_ABOVE_COST_ANCHOR: 'Prix concurrent très supérieur au coût',
  SNAPSHOT_INTERNAL_OUTLIER: 'Valeur aberrante dans les données de la concurrence', CROSS_CHANNEL_MISMATCH: 'Écart avec un autre canal', OUTSIDE_HISTORY_BAND: 'Hors de l’historique des prix',
  NO_PLAUSIBILITY_ANCHOR: 'Données de la concurrence non vérifiables', OWN_PRICE_DEVIATION: 'Loin de notre prix', SELF_OFFER_DIVERGENCE: 'Notre prix diffère sur le canal',
  INTERNAL_OUTLIER_IGNORED: 'Valeur aberrante non utilisée', MARKET_SHIFT_DISPERSED: 'Mouvement des prix du marché', MARKET_SHIFT_SINGLE_SELLER: 'Un vendeur a modifié ses prix',
  CROSS_CHANNEL_FX_UNAVAILABLE: 'Pas de taux de change pour le contrôle entre canaux',
  FIXED_PRICE: 'Prix fixe', MARGIN_TARGET: 'Prix à marge cible', BUYBOX_MATCH: 'S’aligner sur la Buy Box', BUYBOX_UNDERCUT: 'Passer sous la Buy Box',
  LOWEST_MATCH: 'S’aligner sur le prix le plus bas', LOWEST_UNDERCUT: 'Passer sous le prix le plus bas', CAPPED_AT_MIN_PRICE: 'Cible ramenée à votre prix minimum',
  CAPPED_AT_MAX_PRICE: 'Cible ramenée à votre prix maximum', CAPPED_AT_MARGIN_FLOOR: 'Cible ramenée au plancher de marge', CLEARANCE_FLOOR: 'Mode déstockage', CAPPED_AT_CLEARANCE_FLOOR: 'Cible ramenée au plancher de déstockage', RAISED_TO_FLOOR: 'Relevé au plancher', RAISED_TOWARD_FLOOR: 'Relevé d’un palier vers le plancher', ALREADY_AT_TARGET: 'Déjà à la cible', WITHIN_DEADBAND: 'Écart sous le seuil', SHADOW_ALREADY_PROPOSED: 'Déjà proposé en mode fantôme', LADDER_PACED: 'Prochain palier vers le plancher plus tard',
  ALREADY_WINNING_BUYBOX: 'Buy Box déjà remportée', NO_COMPETITOR_OFFERS: 'Aucun concurrent', TARGET_OUTSIDE_BOUNDS_HOLD: 'Cible hors limites — prix maintenu', CHANNEL_BOUNDS_HOLD: 'Hors des limites de prix du canal — non envoyé', CLEARANCE_BELOW_CHANNEL_MIN: 'Déstockage sous le minimum du canal',
  BUYBOX_WIN_TARGET: 'Remporter la Buy Box', CREEP_UP: 'Relevé d’un palier en tenant la Buy Box', CREEP_STEP_BACK: 'Buy Box perdue — retour au dernier prix gagnant',
  CAPPED_AT_CREEP_CEILING: 'Maintenu sous le prix qui a fait perdre la Buy Box', BUYBOX_HOLDER_UNKNOWN: 'Détenteur de la Buy Box non indiqué — prix maintenu',
  BUYBOX_HOLDER_REQUIRED: 'Pas de détenteur unique de la Buy Box — prix maintenu',
  ANCHOR_UNDERCUT: 'Prix depuis votre référence', COMPETITORS_FILTERED: 'Concurrents filtrés par mode d’expédition', NO_ELIGIBLE_COMPETITORS: 'Aucun concurrent après votre filtre — prix maintenu',
  CREEP_PACED: 'Prochaine hausse plus tard', CREEP_PAUSED: 'Hausses en pause après la perte de la Buy Box', CREEP_AT_MAX: 'À votre prix maximum — pas de hausse',
  COMPETITOR_REQUIREMENT_NOT_MET: 'Données du canal insuffisantes', COST_INPUTS_MISSING: 'Données de coût manquantes', MARGIN_UNATTAINABLE: 'Marge inatteignable',
  BOUNDS_INVALID: 'Limites invalides', ENGINE_CURRENCY_MISMATCH: 'Devises différentes', INVALID_STRATEGY_PARAMS: 'Réglage de stratégie invalide',
  APPROVED: 'Approuvé', NO_CHANGE: 'Aucun changement', BELOW_MIN_PRICE: 'Sous votre prix minimum', BELOW_MARGIN_FLOOR: 'Sous la marge minimale', ABOVE_MAX_PRICE: 'Au-dessus de votre prix maximum',
  BOUND_UNRESOLVABLE: 'Limite impossible à calculer', STEP_LIMIT: 'Palier trop grand', CHANGE_RATE_LIMIT: 'Changements trop fréquents', INTENT_EXPIRED: 'Proposition expirée',
  INTENT_INVALID: 'Erreur interne de proposition', SCOPE_NOT_ACTIVE: 'Offre inactive', PRICING_STOPPED: 'Tarification arrêtée par une personne', INTERNAL_BOUND_VIOLATION: 'Erreur interne de limite',
  COST_REQUIRED: 'coût manquant',
  MIN_PRICE_MISSING: 'Prix minimum manquant', MAX_PRICE_MISSING: 'Prix maximum manquant', BOUNDS_INVERTED: 'Prix minimum supérieur au prix maximum', BOUND_CURRENCY_MISMATCH: 'Limite dans une autre devise',
  SCOPE_NOT_ENGINE: 'Tarification automatique désactivée', NO_SCOPE_FOR_PRODUCT: 'Produit sans tarification automatique', WRITE_BLOCKED_BY_BOUND_RECHECK: 'Arrêté par le nouveau contrôle des limites',
  WRITE_NOT_ACCEPTED_BY_CHANNEL: 'Refusé par le canal', BOUNDS_VERSION_CHANGED: 'Limites modifiées pendant la décision', DIVERGENCE_CASE_OPENED: 'Écart avec le canal',
  HALT_AUTO_RELEASED: 'Suspension levée automatiquement', HALT_REVIEW_FAILED: 'Suspension prolongée', HALT_MANUALLY_RELEASED: 'Suspension levée manuellement',
  MARGIN_WITHOUT_COST: 'Marge sans coût', STRATEGY_MISSING: 'Aucune stratégie', WRITE_SUPERSEDED_BY_NEWER_VERSION: 'Remplacé par un prix plus récent', WRITE_RETRIES_EXHAUSTED: 'Tentatives épuisées',
  WRITE_PRICING_MODE_CHANGED: 'Mode de tarification modifié', WRITE_EDIT_BUDGET_EXHAUSTED: 'Budget de modifications épuisé', WRITE_QUEUED_BEHIND_IN_FLIGHT: 'En attente de la mise à jour précédente',
  WRITE_RETRY_SCHEDULED: 'Nouvelle tentative prévue', WRITE_OUTCOME_RECONCILED: 'Résultat vérifié', WRITE_SCOPE_BLOCKED: 'Offre bloquée', WRITE_BUDGET_DAY_UNCONFIRMED: 'Journée du site non confirmée', QUANTITY_WRITES_REVOKED: 'Mises à jour du stock révoquées', STOCK_FIGURE_MISSING: 'Aucun chiffre de la source de stock', WRITE_HELD_IN_SHADOW: 'Retenu par le mode fantôme', WRITE_LIVE_WRITES_FORBIDDEN: 'Envois réels désactivés dans cet environnement', WRITE_SUPERSEDED_BY_STOP: 'Décidé avant un arrêt — décidé à nouveau',
  CHANNEL_PRICE_BASIS_MISMATCH: 'Mauvaise base de prix — défiance envers le canal',
  CHANNEL_DISTRUSTED: 'Défiance envers le canal — tous les prix bloqués',
};

/** Р-209, Р-210: после чего поднята цена без наблюдения конкурентов */
const RAISE_AFTER_TEXT: Readonly<Record<FloorRaiseReason, string>> = {
  // Шаг 102: рост себестоимости называет фраза впереди (costRaise), а не хвост «после чего»
  COST_UPDATE: '',
  FLOOR_RECHECK: ' après le recalcul du plancher avant l’envoi (coût, commissions, taux de change et TVA actuels)',
  FX_UPDATE: ' après la variation du taux de change BCE',
  BOUNDS_UPDATE: ' après la modification de votre prix minimum ou maximum',
  GUARDRAIL_UPDATE: ' après la modification de votre marge minimale ou de votre limite de palier',
  VAT_UPDATE: ' après la modification du taux de TVA',
  CLEARANCE_ENDED: ' après la fin du déstockage',
};
const raiseAfter = (f: Fmt): string => RAISE_AFTER_TEXT[String(f.get('after') ?? '') as FloorRaiseReason] ?? '';
/** Шаг 102 [Р-227]: рост себестоимости поднял пол — словами владельца, впереди фразы; граница пола — словами */
const costRaise = (f: Fmt): string => (f.get('after') === 'COST_UPDATE' ? 'Le coût unitaire a augmenté : le plancher monte. ' : '');
const floorWord = (f: Fmt): string => ({ margin_floor: 'votre plancher de marge', break_even: 'votre seuil de rentabilité', clearance: 'votre plancher de déstockage' } as Record<string, string>)[String(f.get('bound'))] ?? 'votre prix minimum';
const deviation = (f: Fmt) => opt(f, 'deviationBp', () => ` (écart de ${f.bp('deviationBp')})`);

/** Шаг 101 [Р-226]: фильтр «Compete with», ориентир и почему Buy Box не участвовал — словами */
const COMPETE_WITH_TEXT: Readonly<Record<string, string>> = { CHANNEL: 'FBA uniquement', MERCHANT: 'FBM uniquement' };
const competeWithText = (f: Fmt) => COMPETE_WITH_TEXT[String(f.get('competeWith'))] ?? noValue;
const BUYBOX_UNUSED_TEXT: Readonly<Record<string, string>> = {
  ABSENT: 'le canal n’a pas donné de prix de Buy Box', SELF: 'la Buy Box est à vous', UNKNOWN: 'le canal n’indique pas son détenteur',
  EXCLUDED: 'son détenteur est exclu par votre filtre', NO_SHIPPING: 'son prix de livraison est inconnu',
};
const anchorLine = (f: Fmt): string => {
  const [name, other] = f.get('anchorUsed') === 'BUYBOX' ? ['Buy Box', 'prix le plus bas'] : ['prix le plus bas', 'Buy Box'];
  const note = f.has('otherAnchorMinor')
    ? (f.get('otherAnchorMinor') === f.get('anchorMinor') ? ` (${other} ${f.money('otherAnchorMinor')} : identique)` : ` (inférieur à ${other} ${f.money('otherAnchorMinor')})`)
    : f.has('buyboxUnused') ? ` (Buy Box non utilisée : ${BUYBOX_UNUSED_TEXT[String(f.get('buyboxUnused'))] ?? noValue})`
    : f.get('anchorSetting') === 'LOWER_OF_TWO' ? ' (aucun prix le plus bas à comparer)' : '';
  return `Référence : ${name} ${f.money('anchorMinor')}${note}`;
};

const reasons: Record<AnyReasonCode, Template> = {
  INVALID_AMOUNT: (f) => `Données de la concurrence rejetées : montant invalide dans ${f.value('field')}${opt(f, 'offerRank', () => ` (offre n° ${f.count('offerRank')})`)}${opt(f, 'valueMinor', () => ` : ${f.money('valueMinor')}`)}.`,
  CURRENCY_MISMATCH: (f) => `Données de la concurrence rejetées : ${f.value('field')} est en ${f.raw('actual')}, alors que l’offre est en ${f.raw('expected')}.`,
  PRICE_BASIS_MISMATCH: (f) => `Données de la concurrence rejetées : ${f.value('field')} est ${f.value('actual')}, alors que les prix de ce site sont ${f.value('expected')}.`,
  INCONSISTENT_SNAPSHOT: (f) => {
    switch (f.get('inconsistency')) {
      case 'OFFER_TOTAL_NOT_PRICE_PLUS_SHIPPING':
        return `Données de la concurrence rejetées : l’offre n° ${f.count('offerRank')} totalise ${f.money('totalMinor')}, mais le prix ${f.money('offerPriceMinor')} plus la livraison ${f.money('shippingMinor')} donne un autre montant.`;
      case 'MORE_OFFERS_THAN_TOP_N':
        return `Données de la concurrence rejetées : elles listent ${f.count('offers')} offres alors que le canal promettait les ${f.count('topN')} premières.`;
      default:
        return `Données de la concurrence rejetées : la Buy Box ${f.money('buyboxMinor')} diffère de l’offre classée n° 1 (${f.money('rankOneMinor')}).`;
    }
  },
  SNAPSHOT_FROM_FUTURE: (f) => `Données de la concurrence rejetées : observées ${f.seconds('skewSeconds')} dans le futur (tolérance ${f.seconds('maxSkewSeconds')}).`,
  SNAPSHOT_TOO_OLD: (f) => `Données de la concurrence rejetées : elles datent de ${f.seconds('ageSeconds')} (limite ${f.seconds('maxAgeSeconds')}).`,
  OUT_OF_ORDER: (f) => `D’anciennes données de la concurrence sont arrivées en retard et ont été ignorées : des données plus récentes (${f.when('lastAcceptedAt')}) sont déjà utilisées. Votre prix n’est pas affecté — rien à faire.`,
  CHANNEL_HALTED: (f) => {
    const since = opt(f, 'haltedAt', () => ` depuis ${f.when('haltedAt')}`);
    const why = opt(f, 'haltReason', () => ` (${f.value('haltReason')})`);
    switch (f.get('stage')) {
      case 'INPUT': return `Les données de la concurrence de ce site sont suspendues${since}${why} ; elles ne sont pas utilisées avant la reprise.`;
      case 'GATE': return `Retenu : les prix basés sur la concurrence sont suspendus sur ce site${since}${why}.`;
      case 'DISPATCH': return 'Non envoyé : le site a été suspendu pour les prix basés sur la concurrence avant l’envoi.';
      default: return 'Refusé par la base de données : le site est suspendu pour les prix basés sur la concurrence.';
    }
  },
  CHANNEL_MASS_SHIFT: (f) => `Prix basés sur la concurrence suspendus : ${f.count('sameDirection')} produits sur ${f.count('products')} ont évolué ${f.value('direction')} d’un facteur presque identique, ${f.ratio('medianFactor')}, en ${f.minutes('windowMinutes')} (dispersion ${f.ratio('spread')}) — cela ressemble à une erreur de lecture des données.`,
  UNIT_SCALE_X100: (f) => `Données de la concurrence rejetées : ${f.value('field')} ${f.money('valueMinor')} vaut exactement 100 fois la référence ${f.money('referenceMinor')} (${f.value('anchor')}) — probablement une erreur de virgule.`,
  UNIT_SCALE_X0_01: (f) => `Données de la concurrence rejetées : ${f.value('field')} ${f.money('valueMinor')} vaut exactement 1/100 de la référence ${f.money('referenceMinor')} (${f.value('anchor')}) — probablement une erreur de virgule.`,
  PRICE_BELOW_COST_ANCHOR: (f) => `Données de la concurrence rejetées : ${f.value('field')} ${f.money('valueMinor')} se situe sous ${f.ratio('limit')} le coût unitaire ${f.money('costMinor')} — invraisemblable.`,
  PRICE_ABOVE_COST_ANCHOR: (f) => `Données de la concurrence rejetées : ${f.value('field')} ${f.money('valueMinor')} dépasse ${f.ratio('limit')} le coût unitaire ${f.money('costMinor')} — invraisemblable.`,
  SNAPSHOT_INTERNAL_OUTLIER: (f) => `Données de la concurrence rejetées : une offre à ${f.money('valueMinor')} s’écarte de plus de ${f.ratio('outlierFactor')} de la médiane ${f.money('medianMinor')} de ${f.count('offers')} offres.`,
  CROSS_CHANNEL_MISMATCH: (f) => `Données de la concurrence rejetées : ${f.value('field')} ${f.money('valueMinor')} s’écarte de ${f.ratio('ratio')} du même EAN sur ${f.list('referenceStorefronts')} (${f.money('referenceMinor')}, limite ${f.ratio('limit')})${opt(f, 'fxRateDate', () => `, converti au taux BCE du ${f.date('fxRateDate')}`)}.`,
  OUTSIDE_HISTORY_BAND: (f) => `Données de la concurrence rejetées : ${f.value('field')} ${f.money('valueMinor')} sort de la fourchette ${f.money('bandLowMinor')}–${f.money('bandHighMinor')} observée sur ${f.count('days')} jours.`,
  NO_PLAUSIBILITY_ANCHOR: (f) => `Données de la concurrence non utilisées : nous n’avions rien pour les vérifier (${f.count('competitorOffers')} offres concurrentes, ${f.count('historyDays')} jours d’historique des prix, coût unitaire ${f.get('costDeclared') ? 'déclaré' : 'manquant'}). Votre prix reste tel quel. Déclarez le coût unitaire — les prix de la concurrence pourront alors être vérifiés.`,
  OWN_PRICE_DEVIATION: (f) => `Avertissement : ${f.value('field')} ${f.money('valueMinor')} s’écarte de ${f.ratio('ratio')} de notre prix ${f.money('ourPriceMinor')} ; les données de la concurrence ont été acceptées.`,
  SELF_OFFER_DIVERGENCE: (f) => `Notre offre affiche ${f.money('valueMinor')} sur le canal, mais notre prix est ${f.money('ourPriceMinor')} — un dossier d’écart a été ouvert.`,
  INTERNAL_OUTLIER_IGNORED: (f) => `Avertissement : une offre à ${f.money('valueMinor')} est loin de la médiane ${f.money('medianMinor')}, mais la stratégie ne l’utilise pas.`,
  MARKET_SHIFT_DISPERSED: (f) => `Mouvement de marché : ${f.count('sameDirection')} produits sur ${f.count('products')} ont évolué ${f.value('direction')} avec des facteurs différents (dispersion ${f.ratio('spread')}) ; la tarification continue normalement.`,
  MARKET_SHIFT_SINGLE_SELLER: (f) => `Mouvement de marché : un vendeur (${f.raw('seller')}) a modifié les prix de ${f.count('sameDirection')} produits ; la tarification continue normalement.`,
  CROSS_CHANNEL_FX_UNAVAILABLE: (f) => `Le contrôle du même EAN a ignoré ${f.value('channel')} ${f.raw('marketplace')} : son prix est en ${f.raw('currency')} et il n’existe pas de taux BCE vers ${f.raw('expected')} (${f.value('cause')}).`,

  FIXED_PRICE: (f) => `Prix fixe de la stratégie : ${f.money('targetMinor')}.`,
  MARGIN_TARGET: (f) => `Prix pour la marge cible ${f.bp('marginBp')} : ${f.money('targetMinor')}.`,
  BUYBOX_MATCH: (f) => `S’aligner sur la Buy Box ${f.money('buyboxMinor')} : ${f.money('targetMinor')}.`,
  BUYBOX_UNDERCUT: (f) => `Passer de ${f.money('undercutMinor')} sous la Buy Box ${f.money('buyboxMinor')} : ${f.money('targetMinor')}.`,
  LOWEST_MATCH: (f) => `S’aligner sur le prix le plus bas ${f.get('scope') === 'MARKET' ? 'du marché' : 'parmi les offres visibles'} ${f.money('lowestMinor')} : ${f.money('targetMinor')}.`,
  LOWEST_UNDERCUT: (f) => `Passer de ${f.money('undercutMinor')} sous le prix le plus bas ${f.money('lowestMinor')} : ${f.money('targetMinor')}.`,
  CAPPED_AT_MIN_PRICE: (f) => `Visé ${f.money('targetMinor')}, ramené à votre minimum de ${f.money('minMinor')}.`,
  CAPPED_AT_MAX_PRICE: (f) => `La cible ${f.money('targetMinor')} dépasse votre prix maximum — ramenée à ${f.money('maxMinor')}.`,
  CAPPED_AT_MARGIN_FLOOR: (f) => `La cible ${f.money('targetMinor')} est sous votre plancher de marge ${f.money('floorMinor')} (marge ${f.bp('minMarginBp')}) — fixée au plancher de marge.`,
  // Шаг 102 [Р-227]: режим распродажи — пол ниже безубыточности намеренно; убыток на штуку называется суммой
  CLEARANCE_FLOOR: (f) => (f.has('lossPerUnitMinor') ? `Mode déstockage : le plancher ${f.money('floorMinor')} est sous le seuil de rentabilité ${f.money('breakEvenMinor')} (−${f.money('lossPerUnitMinor')} par unité).` : f.has('breakEvenMinor') ? `Mode déstockage : plancher ${f.money('floorMinor')}, seuil de rentabilité ${f.money('breakEvenMinor')}.` : `Mode déstockage : plancher ${f.money('floorMinor')} — le seuil de rentabilité n’est pas calculable.`),
  CAPPED_AT_CLEARANCE_FLOOR: (f) => `La cible ${f.money('targetMinor')} est sous votre plancher de déstockage ${f.money('floorMinor')} — fixée au plancher de déstockage.`,
  CLEARANCE_BELOW_CHANNEL_MIN: (f) => `Votre plancher de déstockage ${f.money('floorMinor')} est sous le minimum défini sur le canal (${f.money('channelMinMinor')}) : les prix inférieurs sont envoyés, comme vous l’avez confirmé, et le canal peut désactiver cette offre.`,
  RAISED_TO_FLOOR: (f) => costRaise(f) + (f.get('bound') === 'break_even'
    ? `Votre prix ${f.money('currentMinor')} était sous votre seuil de rentabilité — relevé à ${f.money('floorMinor')}${raiseAfter(f)}.`
    : f.get('bound') === 'clearance'
    ? `Votre prix ${f.money('currentMinor')} était sous votre plancher de déstockage — relevé à ${f.money('floorMinor')}${raiseAfter(f)}.`
    : f.get('bound') === 'margin_floor'
    ? `Votre prix ${f.money('currentMinor')} était sous votre plancher de marge — relevé à votre plancher de marge ${f.money('floorMinor')}${raiseAfter(f)}${opt(f, 'minMarginBp', () => ` (marge ${f.bp('minMarginBp')})`)}.`
    : `Votre prix ${f.money('currentMinor')} était sous votre prix minimum — relevé à ${f.money('floorMinor')}${raiseAfter(f)}.`),
  RAISED_TOWARD_FLOOR: (f) => costRaise(f) + `Votre prix ${f.money('currentMinor')} est sous ${floorWord(f)} ${f.money('floorMinor')} — relevé d’un palier${raiseAfter(f)}, dans la limite de palier de ${f.bp('stepLimitBp')} ; encore environ ${f.count('stepsLeft')} ${f.get('stepsLeft') === 1 ? 'palier' : 'paliers'} jusqu’au plancher.`,
  ALREADY_AT_TARGET: (f) => `Le prix est déjà égal à la cible ${f.money('targetMinor')}.`,
  WITHIN_DEADBAND: (f) => `L’écart de ${f.money('deltaMinor')} est sous le seuil de ${f.money('deadbandMinor')} — le prix reste inchangé.`,
  // Р-171 (шаг 41): то же предложение уже удержано тенью — повторять его незачем
  LADDER_PACED: (f) => `Votre prix ${f.money('currentMinor')} est sous le plancher ${f.money('floorMinor')} ; le prochain palier vers celui-ci arrive au plus tôt à ${f.when('nextStepAt')} — un palier par recalcul planifié, les mouvements des concurrents ne l’accélèrent pas.`,
  SHADOW_ALREADY_PROPOSED: (f) => `Rien n’a été envoyé : le mode fantôme retient déjà exactement ce prix (${f.money('heldMinor')}), le moteur ne le propose donc pas de nouveau. Les prix n’arrivent dans votre boutique qu’une fois l’envoi des prix activé.`,
  ALREADY_WINNING_BUYBOX: () => 'Nous détenons déjà la Buy Box — le prix reste inchangé.',
  // Шаг 97 [Р-219, Р-221]: «Win the Buy Box» и держатель, которого канал не называет
  BUYBOX_WIN_TARGET: (f) => `La Buy Box coûte ${f.money('winnerLandedMinor')} à l’acheteur, livraison comprise ; ${f.money('undercutMinor')} en dessous${(f.get('handicapMinor') as number) > 0 ? `, ${f.money('handicapMinor')} de plus parce que le canal expédie pour le gagnant et pas pour vous` : ''}, moins votre livraison ${f.money('ownShippingMinor')} : ${f.money('targetMinor')}.`,
  CREEP_UP: (f) => `Vous détenez la Buy Box — relevé d’un palier de ${f.bp('creepStepBp')}, de ${f.money('fromMinor')} à ${f.money('toMinor')}.`,
  CREEP_STEP_BACK: (f) => `La Buy Box a été perdue à ${f.money('lostAtMinor')} juste après une hausse — retour à ${f.money('backToMinor')}, le dernier prix qui la détenait ; les hausses sont en pause jusqu’à ${f.when('pausedUntil')}.`,
  CAPPED_AT_CREEP_CEILING: (f) => `Pendant la pause des hausses, ${f.money('ceilingMinor')} — le prix auquel la Buy Box a été perdue — sert de plafond : la cible ${f.money('targetMinor')} est maintenue en dessous.`,
  BUYBOX_HOLDER_UNKNOWN: (f) => `Ce canal n’indique pas qui détient la Buy Box. Votre prix ${f.money('currentMinor')} est égal au prix de la Buy Box ${f.money('buyboxMinor')} : la Buy Box est donc peut-être à vous, et passer en dessous ferait baisser votre propre prix ; le prix reste inchangé.`,
  BUYBOX_HOLDER_REQUIRED: (f) => `${f.get('buyboxHolder') === 'NO_MAJORITY' ? 'Aucun vendeur n’a plus de la moitié des vues, donc personne ne compte comme détenteur de la Buy Box.' : 'Ce canal n’a pas indiqué qui détient la Buy Box.'} Votre stratégie suit un détenteur indiqué, le prix reste donc inchangé.`,
  // Шаг 101 [Р-226]: ориентир, фильтр и «никого после фильтра»
  ANCHOR_UNDERCUT: (f) => `${anchorLine(f)} ; ${(f.get('undercutMinor') as number) > 0 ? `${f.money('undercutMinor')} en dessous` : 'aligné'}${(f.get('handicapMinor') as number) > 0 ? `, ${f.money('handicapMinor')} de plus parce que le canal expédie cette offre et pas la vôtre` : ''}${(f.get('ownShippingMinor') as number) > 0 ? `, moins votre livraison ${f.money('ownShippingMinor')}` : ''} : ${f.money('targetMinor')}.`,
  COMPETITORS_FILTERED: (f) => `Concurrence avec : ${competeWithText(f)} — ${f.count('offersConsidered')} ${f.get('offersConsidered') === 1 ? 'offre prise' : 'offres prises'} en compte sur ${f.count('offersTotal')}${(f.get('offersUnknown') as number) > 0 ? ` ; ${f.count('offersUnknown')} ${f.get('offersUnknown') === 1 ? 'exclue' : 'exclues'} : mode d’expédition inconnu` : ''}.`,
  NO_ELIGIBLE_COMPETITORS: (f) => `Concurrence avec : ${competeWithText(f)} — ${f.get('buyboxHolder') === 'EXCLUDED' ? 'le détenteur de la Buy Box est exclu par votre filtre, et cette stratégie ne suit que la Buy Box'
    : f.get('buyboxHolder') === 'UNKNOWN' ? 'le canal n’indique pas le mode d’expédition du détenteur de la Buy Box, et cette stratégie ne suit que la Buy Box'
    : `aucun concurrent ne passe votre filtre (${f.count('offersTotal')} ${f.get('offersTotal') === 1 ? 'offre' : 'offres'}${(f.get('offersUnknown') as number) > 0 ? `, dont ${f.count('offersUnknown')} au mode d’expédition inconnu` : ''})`}. Le prix est maintenu : votre filtre reste en place et n’est pas élargi à tous les concurrents.`,
  CREEP_PACED: (f) => `Vous détenez la Buy Box à ${f.money('currentMinor')} ; la prochaine hausse arrive au plus tôt à ${f.when('nextStepAt')} — un palier par recalcul planifié.`,
  CREEP_PAUSED: (f) => `Vous détenez la Buy Box à ${f.money('currentMinor')} ; les hausses sont en pause jusqu’à ${f.when('pausedUntil')}, car la Buy Box a été perdue lors d’une hausse.`,
  CREEP_AT_MAX: (f) => `Vous détenez la Buy Box à ${f.money('currentMinor')}, votre prix maximum ${f.money('maxMinor')} — pas de hausse.`,
  NO_COMPETITOR_OFFERS: () => 'Aucune offre concurrente — rien à suivre.',
  TARGET_OUTSIDE_BOUNDS_HOLD: (f) => `La cible ${f.money('targetMinor')} est hors de ${f.money('minMinor')}–${f.money('maxMinor')} ; la stratégie est réglée pour maintenir le prix.`,
  CHANNEL_BOUNDS_HOLD: (f) => (f.get('side') === 'MAX'
    ? `Le prix ${f.money('targetMinor')} est au-dessus du maximum défini sur le canal (${f.money('channelMaxMinor')}) : le canal désactiverait cette offre, le prix n’a donc pas été envoyé.`
    : `Le prix ${f.money('targetMinor')} est sous le minimum défini sur le canal (${f.money('channelMinMinor')}) : le canal désactiverait cette offre, le prix n’a donc pas été envoyé.`),
  COMPETITOR_REQUIREMENT_NOT_MET: (f) => `Stratégie non évaluée — il manque dans les données du canal : ${f.list('unmet')}${opt(f, 'requiredCompleteness', () => ` (requis : ${f.value('requiredCompleteness')}${opt(f, 'requiredN', () => ` ${f.count('requiredN')}`)}, obtenu : ${f.has('actualCompleteness') ? f.value('actualCompleteness') : noValue}${opt(f, 'actualN', () => ` ${f.count('actualN')}`)})`)}${opt(f, 'ageSeconds', () => ` ; âge des données ${f.seconds('ageSeconds')}${opt(f, 'maxStalenessSeconds', () => `, limite ${f.seconds('maxStalenessSeconds')}`)}`)}.`,
  COST_INPUTS_MISSING: (f) => `Stratégie non évaluée : il manque ${f.value('missing')}.`,
  MARGIN_UNATTAINABLE: (f) => `La marge cible ${f.bp('marginBp')} est inatteignable : commission ${f.bp('feeRateBp')}, commission fixe ${f.money('fixedFeeMinor')}, coût unitaire ${f.money('unitCostMinor')}${opt(f, 'vatRateBp', () => `, TVA ${f.bp('vatRateBp')}`)}.`,
  BOUNDS_INVALID: (f) => `Stratégie non évaluée : les limites ${f.money('minMinor')}–${f.money('maxMinor')} sont invalides.`,
  ENGINE_CURRENCY_MISMATCH: (f) => `Stratégie non évaluée : devise ${f.raw('actual')} pour ${f.value('source')}, ${f.raw('expected')} pour l’offre.`,
  INVALID_STRATEGY_PARAMS: (f) => `Stratégie non évaluée : le réglage « ${f.value('param')} »${opt(f, 'settingMinor', () => ` ${f.money('settingMinor')}`)}${opt(f, 'settingBp', () => ` ${f.bp('settingBp')}`)} doit être ${f.value('allowed')}.`,

  // Р-208: ступень лестницы ниже пола — одобрена как шаг к полу, а не «в границах»
  APPROVED: (f) => (Number(f.get('finalMinor')) < Number(f.get('floorMinor'))
    ? `Palier jusqu’à ${f.money('finalMinor')} vers le plancher ${f.money('floorMinor')} approuvé ; le prix reste sous le plancher.`
    : `Prix ${f.money('finalMinor')} approuvé dans la fourchette ${f.money('floorMinor')}–${f.money('ceilingMinor')}.`),
  NO_CHANGE: () => 'Aucun changement de prix — la décision est enregistrée sans envoi.',
  BELOW_MIN_PRICE: (f) => f.get('floor') === 'CLEARANCE' ? `Rejeté : ${f.money('proposedMinor')} est sous votre plancher de déstockage ${f.money('minMinor')}${deviation(f)}.` : `Rejeté : ${f.money('proposedMinor')} est sous votre prix minimum ${f.money('minMinor')}${deviation(f)}.`,
  BELOW_MARGIN_FLOOR: (f) => `Rejeté : ${f.money('proposedMinor')} est sous le plancher de marge ${f.money('floorMinor')}${opt(f, 'minMarginBp', () => ` (marge ${f.bp('minMarginBp')})`)}${deviation(f)}.`,
  ABOVE_MAX_PRICE: (f) => `Rejeté : ${f.money('proposedMinor')} dépasse votre prix maximum ${f.money('maxMinor')}${deviation(f)}.`,
  BOUND_UNRESOLVABLE: (f) => f.get('cause') === 'MARGIN_FLOOR_ABOVE_MAX_PRICE'
    ? `Rejeté : ${f.value('bound')} est au-dessus de votre prix maximum${opt(f, 'minMarginBp', () => ` (marge minimale ${f.bp('minMarginBp')})`)} — aucun prix ne convient, les prix sont gelés. Relevez le prix maximum ou activez le déstockage. Rien n’est envoyé.`
    : `Rejeté : impossible de calculer ${f.value('bound')} — ${f.value('cause')}${opt(f, 'boundCurrency', () => ` (limite ${f.raw('boundCurrency')} ${f.value('boundBasis')}, offre ${f.raw('scopeCurrency')} ${f.value('scopeBasis')})`)}${opt(f, 'minMarginBp', () => ` (marge minimale ${f.bp('minMarginBp')})`)}. Rien n’est envoyé.`,
  STEP_LIMIT: (f) => `Retenu : le passage de ${f.money('currentMinor')} à ${f.money('proposedMinor')} représente ${f.bp('stepBp')}, le palier autorisé est de ${f.bp('limitBp')}.`,
  CHANGE_RATE_LIMIT: (f) => `Retenu : déjà ${f.count('changes')} changements au cours de la dernière heure, la limite est de ${f.count('limit')}.`,
  INTENT_EXPIRED: (f) => `Rejeté : le prix proposé a attendu ${f.seconds('waitedSeconds')} et a expiré à ${f.when('expiresAt')}.`,
  INTENT_INVALID: (f) => `Rejeté : erreur interne — ${f.value('problem')}.`,
  SCOPE_NOT_ACTIVE: (f) => `Retenu : l’offre est ${f.value('status')} (mode de tarification : ${f.value('mode')})${opt(f, 'blockedByErrorCode', () => ` depuis ${f.when('blockedSince')} (cause : ${f.value('blockedByErrorCode')})`)}${opt(f, 'action', () => `. ${f.value('action')}`)}.`,
  PRICING_STOPPED: (f) => {
    switch (f.get('stage')) {
      case 'GATE': return `Retenu : la tarification est arrêtée pour ${f.value('scope')} depuis ${f.when('stoppedAt')} — aucun changement de prix tant qu’une personne ne l’a pas reprise.`;
      case 'DISPATCH': return 'Non envoyé : une personne a arrêté la tarification avant l’envoi.';
      default: return 'Refusé par la base de données : la tarification est arrêtée par une personne.';
    }
  },
  INTERNAL_BOUND_VIOLATION: (f) => `Rejeté : erreur interne — ${f.value('check')} a trouvé ${f.money('amountMinor')} hors de ${f.money('floorMinor')}–${f.money('ceilingMinor')} ; une alerte a été levée.`,

  // Р-131 (step 27): the requirement is shown when the seller tries to enable the strategy, not as silently missing decisions
  COST_REQUIRED: (f) => `Tarification automatique non activée : sans coût unitaire déclaré, rien ne permet de contrôler les prix concurrents${opt(f, 'cause', () => ` — ${f.value('cause')}`)} ; saisissez le coût unitaire.`,
  MIN_PRICE_MISSING: () => 'Tarification automatique non activée : votre prix minimum n’est pas défini.',
  MAX_PRICE_MISSING: () => 'Tarification automatique non activée : votre prix maximum n’est pas défini.',
  BOUNDS_INVERTED: (f) => `Tarification automatique non activée : votre prix minimum ${f.money('minMinor')} dépasse votre prix maximum ${f.money('maxMinor')}.`,
  BOUND_CURRENCY_MISMATCH: (f) => `Tarification automatique non activée : ${f.value('bound')} — ${f.has('cause') ? f.value('cause') : 'valeur incohérente'}${opt(f, 'boundCurrency', () => ` (${f.raw('boundCurrency')} ${f.has('boundBasis') ? f.value('boundBasis') : ''})`)} ; l’offre est en ${f.raw('scopeCurrency')} ${f.value('scopeBasis')}.`,
  SCOPE_NOT_ENGINE: () => 'La tarification automatique est désactivée pour cette offre.',
  NO_SCOPE_FOR_PRODUCT: () => 'Ces données de la concurrence ne concernent aucune de nos offres en tarification automatique.',
  WRITE_BLOCKED_BY_BOUND_RECHECK: (f) => f.get('violated') === 'FLOOR_UNRESOLVABLE'
    ? `Non envoyé : à l’envoi, le plancher n’a pas pu être recalculé — ${f.value('cause')}.`
    : `Non envoyé : à l’envoi, ${f.money('amountMinor')} est ${f.get('violated') === 'FLOOR' ? `sous le plancher ${f.money('floorMinor')}${opt(f, 'marginFloorMinor', () => ` (plancher de marge ${f.money('marginFloorMinor')} à la marge minimale ${f.bp('minMarginBp')}, recalculé à partir du coût, de la commission, du taux de change et de la TVA actuels)`)}` : `au-dessus du plafond ${f.money('ceilingMinor')}`}.`,
  WRITE_NOT_ACCEPTED_BY_CHANNEL: (f) => `Le canal a refusé le prix : ${f.value('status')}${opt(f, 'httpStatus', () => ` (HTTP ${f.raw('httpStatus')})`)}${opt(f, 'channelCode', () => `, code du canal ${f.raw('channelCode')}`)}.`,
  BOUNDS_VERSION_CHANGED: (f) => `Modifié pendant la décision (tentative ${f.count('attempt')}) : ${f.has('changed') ? f.list('changed') : 'le contexte de la décision'}${f.get('oldMinMinor') !== f.get('newMinMinor') && f.has('newMinMinor') ? ` — votre prix minimum ${f.money('oldMinMinor')} → ${f.money('newMinMinor')}` : ''}${f.get('oldMaxMinor') !== f.get('newMaxMinor') && f.has('newMaxMinor') ? ` — votre prix maximum ${f.money('oldMaxMinor')} → ${f.money('newMaxMinor')}` : ''} ; le prix a été recalculé.`,
  DIVERGENCE_CASE_OPENED: (f) => `Dossier d’écart ouvert : le canal affiche ${f.money('observedMinor')}, nous attendons ${f.money('expectedMinor')}.`,
  HALT_AUTO_RELEASED: (f) => `La suspension a été levée automatiquement : un nouvel échantillon de ${f.count('sampleSize')} produits a passé le contrôle.`,
  HALT_REVIEW_FAILED: (f) => `La suspension est maintenue : un échantillon de ${f.count('sampleSize')} produits a présenté ${f.count('failed')} échecs${opt(f, 'nextReviewAt', () => ` ; prochain contrôle à ${f.when('nextReviewAt')}`)}.`,
  HALT_MANUALLY_RELEASED: (f) => `La suspension a été levée manuellement${opt(f, 'note', () => ` : « ${f.raw('note')} »`)}.`,
  MARGIN_WITHOUT_COST: (f) => {
    const needs = String(f.get('requiredBy') ?? '').split(',').filter(Boolean).map((r) => (r === 'STRATEGY' ? `la stratégie « ${f.value('strategyType')} »` : `la marge minimale ${f.bp('minMarginBp')}`));
    return `Avertissement : ${needs.join(' et ')} ${needs.length > 1 ? 'exigent' : 'exige'} le coût unitaire, mais ${f.value('cause')}. Chaque prix sera rejeté tant qu’il ne sera pas disponible.`;
  },
  STRATEGY_MISSING: () => 'Tarification automatique non activée : l’offre n’a pas de stratégie.',

  WRITE_SUPERSEDED_BY_NEWER_VERSION: (f) => `Non envoyé : un prix plus récent (version ${f.count('newerVersion')}) l’a remplacé avant l’envoi.`,
  WRITE_RETRIES_EXHAUSTED: (f) => `Non envoyé : le canal a échoué ${f.count('attempts')} fois (${f.value('code')}) ; une alerte a été levée.`,
  WRITE_PRICING_MODE_CHANGED: (f) => `Non envoyé : le mode de tarification est désormais : ${f.value('mode')}.`,
  WRITE_EDIT_BUDGET_EXHAUSTED: (f) => `Non envoyé : le budget quotidien de modifications est épuisé${f.has('used') && f.has('limit') ? ` (${f.count('used')} sur ${f.count('limit')})` : ''}${opt(f, 'budgetDay', () => ` pour le ${f.date('budgetDay')}`)}${opt(f, 'timeZone', () => ` (${f.raw('timeZone')})`)}${opt(f, 'resetsAt', () => ` ; il se renouvelle à ${f.when('resetsAt')}`)}.`,
  // Р-169 (шаг 41): аккаунт ушёл в тень, пока запись была в полёте — повтор в канал не идёт
  WRITE_HELD_IN_SHADOW: (f) => `Mode fantôme : les prix sont calculés, pas envoyés. Lancez l’envoi depuis Mode fantôme.`,
  // Шаг 119 (P0-09): QA — база закрыта для боевых записей
  WRITE_LIVE_WRITES_FORBIDDEN: () => `Non envoyé : cet environnement n’envoie jamais rien à un canal — les envois réels sont désactivés dans sa base de données. La décision est conservée ; rien n’est arrivé à la boutique.`,
  WRITE_SUPERSEDED_BY_STOP: (f) => {
    const before = f.get('stopKind') === 'CHANNEL_DISTRUST' ? 'que tous les prix de ce canal soient bloqués ; le blocage est levé depuis'
      : f.get('stopKind') === 'PRICING_HALT' ? 'que les prix basés sur la concurrence soient suspendus ; la suspension est levée depuis'
        : 'qu’une personne arrête la tarification ; l’arrêt est levé depuis';
    return `Non envoyé : ce prix a été décidé avant ${before}. Un prix décidé avant un arrêt n’arrive jamais dans votre boutique après celui-ci — le prix est décidé à nouveau à partir des données actuelles.`;
  },
  QUANTITY_WRITES_REVOKED: (f) => `Non envoyé : les mises à jour du stock pour le compte du canal ${f.raw('channelAccountId')} ont été révoquées ; aucun stock n’est donc envoyé à votre boutique. La synchronisation du stock ne se réactive qu’après une nouvelle confirmation qu’aucun autre outil ne gère le stock sur ce canal.`,
  STOCK_FIGURE_MISSING: () => `Non envoyé : aucune source de stock active ne donne de chiffre pour ce produit ; aucune quantité n’est donc envoyée à votre boutique, pas même 0. Elle le sera dès que la source indiquera un nombre ; 0 en est un.`,
  WRITE_BUDGET_DAY_UNCONFIRMED: (f) => `Non envoyé : la nouvelle tentative a besoin du budget de modifications du jour en cours, mais la limite de journée du site ${f.raw('marketplace')} n’est pas confirmée. Cette mise à jour a été abandonnée ; une nouvelle décision de prix sera possible une fois le fuseau horaire du site confirmé.`,
  CHANNEL_DISTRUSTED: (f) => `Tous les prix bloqués (${f.value('stage')}) : nous ne faisons pas confiance à la façon dont le canal applique nos prix${opt(f, 'distrustReason', () => ` — ${f.value('distrustReason')}`)}${opt(f, 'detectedAt', () => ` depuis ${f.when('detectedAt')}`)}. Un prix fixe ou à marge prendrait le même chemin défaillant. Seule une personne peut lever ce blocage.`,
  CHANNEL_PRICE_BASIS_MISMATCH: (f) => `Tous les prix du site ${f.raw('marketplace')} sont suspendus : nous avons envoyé ${f.money('sentMinor')}, les acheteurs voient ${f.money('observedMinor')} — exactement le taux de TVA ${f.bp('vatRateBp')} ${f.value('basisError')}. Le canal utilise une autre base de prix que la nôtre ; chaque prix suivant serait faux de la même proportion. Vérifiez les réglages de prix du compte du canal et levez la défiance manuellement.`,
  WRITE_QUEUED_BEHIND_IN_FLIGHT: () => 'En file d’attente : le canal n’a pas encore répondu à la mise à jour précédente ; celle-ci sera envoyée ensuite.',
  WRITE_RETRY_SCHEDULED: (f) => `Erreur temporaire du canal (${f.value('code')}) ; tentative ${f.count('attempt')} après ${f.when('at')}.`,
  WRITE_OUTCOME_RECONCILED: (f) => `Le résultat était inconnu ; la relecture a montré que le prix était ${f.value('result')}.`,
  WRITE_SCOPE_BLOCKED: (f) => `L’offre est bloquée : ${f.value('code')}. ${f.value('action')}.`,
};

const notes: Record<SanityNoteCode, Template> = {
  COST_NOT_DECLARED: () => 'le coût unitaire n’est pas déclaré',
  TOO_FEW_COMPETITOR_OFFERS: (f) => `${f.count('offers')} offres concurrentes, il en faut au moins ${f.count('minOffers')}`,
  HISTORY_TOO_SHORT: (f) => `${f.count('days')} jours d’historique, il en faut au moins ${f.count('minHistoryDays')}`,
  HISTORY_AVAILABLE: (f) => `${f.count('days')} jours d’historique`,
  NO_SCALE_REFERENCE: () => 'rien pour comparer l’ordre de grandeur',
  SINGLE_SELLER_MARKET_EVENT: (f) => `un seul vendeur (${f.raw('seller')}) a bougé — mouvement de marché`,
  DISPERSED_MARKET_EVENT: (f) => `facteurs différents (dispersion ${f.ratio('spread')} au-dessus de ${f.ratio('maxSpread')}) — mouvement de marché`,
  SHIFT_BELOW_SHARE: (f) => `${f.count('sameDirection')} produits sur ${f.count('products')} ont bougé, une suspension en exige ${f.count('minProducts')} et une part de ${f.ratio('share')}`,
  SMALL_MOVE: (f) => `faible mouvement (sous ${f.ratio('minFactor')})`,
  NO_PREVIOUS_SNAPSHOT: () => 'pas de données de la concurrence précédentes',
  REFERENCES_CONVERTED_AT_ECB: (f) => `références converties ${f.raw('fxFrom')}→${f.raw('currency')} au taux BCE du ${f.date('fxRateDate')}`,
  REFERENCES_WITHOUT_ECB_RATE: () => 'références dans une autre devise sans taux BCE',
  NO_FRESH_CROSS_CHANNEL_REFERENCE: (f) => `aucune référence pour le même EAN sur un autre canal datant de moins de ${f.seconds('maxAgeSeconds')}`,
};

/**
 * Шаг 68 (K11): заголовки заметок проверок входов. Без них «почему эта цена» показывал коды (`SMALL_MOVE`,
 * `NO_FRESH_CROSS_CHANNEL_REFERENCE`) вместо названия проверки
 */
const noteTitles: Record<SanityNoteCode, string> = {
  COST_NOT_DECLARED: 'Coût unitaire non déclaré',
  TOO_FEW_COMPETITOR_OFFERS: 'Trop peu d’offres concurrentes',
  HISTORY_TOO_SHORT: 'Historique des prix trop court',
  HISTORY_AVAILABLE: 'Historique des prix disponible',
  NO_SCALE_REFERENCE: 'Rien pour contrôler l’ordre de grandeur',
  SINGLE_SELLER_MARKET_EVENT: 'Un seul vendeur a bougé',
  DISPERSED_MARKET_EVENT: 'Le marché a bougé de façon inégale',
  SHIFT_BELOW_SHARE: 'Trop peu de produits ont bougé pour une suspension',
  SMALL_MOVE: 'Faible mouvement',
  NO_PREVIOUS_SNAPSHOT: 'Pas de données de la concurrence précédentes',
  REFERENCES_CONVERTED_AT_ECB: 'Références converties au taux BCE',
  REFERENCES_WITHOUT_ECB_RATE: 'Références sans taux BCE',
  NO_FRESH_CROSS_CHANNEL_REFERENCE: 'Aucun prix récent sur un autre canal',
};

/**
 * Шаг 68 (K11): причина стратегии, у которой суммы конкурента в объяснении уже не хранятся [Р-85]. Горячее намерение держит их
 * 3 дня, и «почему эта цена» берёт суммы оттуда; у решения старше — этот текст вместо заглушки на месте каждой суммы
 */
const keptNote = 'La décision ne conserve les montants tirés des prix concurrents que 3 jours ; ils ne sont donc plus affichés. Les données de la concurrence complètes restent accessibles par le lien de leur étape.';
/** Подрез — параметр стратегии: известен, пока его версия в справочнике (18 месяцев после замены, Р-91) */
const step = (f: Fmt) => (typeof f.get('undercutMinor') === 'number' ? f.money('undercutMinor') : 'l’écart défini par la stratégie');
const reasonsWithoutChannel: Partial<Record<AnyReasonCode | SanityNoteCode, Template>> = {
  // Ревью шага 68, находка 4: суммы из цены конкурента решение держит 3 суток [Р-28]; сам снимок — 18 месяцев по ссылке шага снимка
  BUYBOX_MATCH: () => `Aligné sur le prix de la Buy Box observé à ce moment. ${keptNote}`,
  BUYBOX_UNDERCUT: (f) => `Passé sous le prix de la Buy Box observé à ce moment, de ${step(f)}. ${keptNote}`,
  LOWEST_MATCH: (f) => `Aligné sur le prix le plus bas ${f.get('scope') === 'MARKET' ? 'du marché' : 'parmi les offres visibles'} observé à ce moment. ${keptNote}`,
  LOWEST_UNDERCUT: (f) => `Passé sous le prix le plus bas observé à ce moment, de ${step(f)}. ${keptNote}`,
  // Шаг 97: цель «Win the Buy Box» и цена, на которой Buy Box ушёл, выведены из данных канала [Р-85]
  BUYBOX_WIN_TARGET: (f) => `Passé sous le prix livraison comprise du gagnant de la Buy Box observé à ce moment, de ${step(f)}. ${keptNote}`,
  CREEP_STEP_BACK: (f) => `La Buy Box a été perdue juste après une hausse — retour à ${f.money('backToMinor')}, le dernier prix qui la détenait ; hausses en pause jusqu’à ${f.when('pausedUntil')}.`,
  CAPPED_AT_CREEP_CEILING: () => 'Pendant la pause des hausses, la cible a été maintenue sous le prix auquel la Buy Box a été perdue.',
  BUYBOX_HOLDER_UNKNOWN: (f) => `Ce canal n’indique pas qui détient la Buy Box ; votre prix ${f.money('currentMinor')} était égal au prix de la Buy Box, elle était donc peut-être à vous — le prix est resté inchangé.`,
  BUYBOX_HOLDER_REQUIRED: () => 'Comme aucun détenteur unique de la Buy Box n’a été indiqué, votre stratégie, qui suit un détenteur indiqué, a maintenu le prix.',
  // Шаг 101 [Р-226]: цены, число предложений, ориентир и фильтр — не вечные (ориентир и фильтр живут 18 месяцев рядом с подрезом)
  ANCHOR_UNDERCUT: (f) => `Passé sous la référence de votre stratégie observée à ce moment, de ${step(f)}. ${keptNote}`,
  COMPETITORS_FILTERED: () => `Seuls les concurrents passant votre filtre de mode d’expédition ont été pris en compte. ${keptNote}`,
  NO_ELIGIBLE_COMPETITORS: () => 'Aucun concurrent ne passait votre filtre de mode d’expédition, le prix est resté ; le filtre n’a pas été élargi à tous les concurrents.',
  /**
   * Заметки и предупреждения проверки входов: их числа (сколько предложений, дней истории, какой продавец) — данные канала, и их нет ни
   * в вечном объяснении, ни в горячем намерении. Текст называет правило и его порог, а не пустое место
   */
  TOO_FEW_COMPETITOR_OFFERS: (f) => `moins d’offres concurrentes que les ${f.count('minOffers')} requises`,
  HISTORY_TOO_SHORT: (f) => `moins d’historique des prix que les ${f.count('minHistoryDays')} jours requis`,
  HISTORY_AVAILABLE: () => 'assez d’historique des prix pour contrôler',
  SINGLE_SELLER_MARKET_EVENT: () => 'un seul vendeur a bougé — mouvement de marché',
  DISPERSED_MARKET_EVENT: (f) => `facteurs différents (dispersion au-dessus de ${f.ratio('maxSpread')}) — mouvement de marché`,
  SHIFT_BELOW_SHARE: (f) => `moins de produits ont bougé qu’il n’en faut pour une suspension (${f.count('minProducts')} et une part de ${f.ratio('share')})`,
  NO_PLAUSIBILITY_ANCHOR: (f) => `Données de la concurrence non utilisées : nous n’avions rien pour les vérifier (coût unitaire ${f.get('costDeclared') ? 'déclaré' : 'manquant'}). Votre prix est resté tel quel. Déclarez le coût unitaire — les prix de la concurrence pourront alors être vérifiés.`,
  OWN_PRICE_DEVIATION: (f) => `Avertissement : ${f.value('field')} s’écartait de notre prix ${f.money('ourPriceMinor')} de plus de ${f.ratio('limit')} ; les données de la concurrence ont été acceptées.`,
  SELF_OFFER_DIVERGENCE: (f) => `Notre offre affichait sur le canal un autre prix que notre prix ${f.money('ourPriceMinor')} — un dossier d’écart a été ouvert.`,
  INTERNAL_OUTLIER_IGNORED: () => 'Avertissement : une offre était loin de la médiane des données de la concurrence, mais la stratégie ne l’utilise pas.',
  MARKET_SHIFT_DISPERSED: () => 'Mouvement de marché : les produits ont évolué avec des facteurs différents ; la tarification continue normalement.',
  MARKET_SHIFT_SINGLE_SELLER: () => 'Mouvement de marché : un seul vendeur a modifié les prix de plusieurs produits ; la tarification continue normalement.',
  // Цель стратегии выведена из цены конкурента [Р-85]: граница и решение — наши, их сумма остаётся
  CAPPED_AT_MIN_PRICE: (f) => `La cible issue des prix concurrents était sous votre prix minimum — ramenée à ${f.money('minMinor')}.`,
  CAPPED_AT_MAX_PRICE: (f) => `La cible issue des prix concurrents dépassait votre prix maximum — ramenée à ${f.money('maxMinor')}.`,
  CAPPED_AT_MARGIN_FLOOR: (f) => `La cible issue des prix concurrents était sous votre plancher de marge — fixée au plancher de marge ${f.money('floorMinor')} (marge ${f.bp('minMarginBp')}).`,
  CAPPED_AT_CLEARANCE_FLOOR: (f) => `La cible issue des prix concurrents était sous votre plancher de déstockage — fixée au plancher de déstockage ${f.money('floorMinor')}.`,
  CLEARANCE_BELOW_CHANNEL_MIN: (f) => `Votre plancher de déstockage ${f.money('floorMinor')} était sous le minimum défini sur le canal : les prix inférieurs ont été envoyés, comme vous l’avez confirmé, et le canal pouvait désactiver cette offre. La décision ne conserve les montants du canal que 3 jours ; le minimum n’est donc plus affiché.`,
  ALREADY_AT_TARGET: () => 'Le prix était déjà égal à la cible.',
  WITHIN_DEADBAND: (f) => `L’écart avec la cible était sous le seuil de ${f.money('deadbandMinor')} — le prix reste inchangé.`,
  TARGET_OUTSIDE_BOUNDS_HOLD: (f) => `La cible était hors de ${f.money('minMinor')}–${f.money('maxMinor')} ; la stratégie est réglée pour maintenir le prix.`,
  CHANNEL_BOUNDS_HOLD: (f) => `Le prix était ${f.get('side') === 'MAX' ? 'au-dessus du maximum défini sur le canal' : 'sous le minimum défini sur le canal'} : le canal aurait désactivé cette offre, il n’a donc pas été envoyé. La décision ne conserve les montants du canal que 3 jours ; ils ne sont donc plus affichés.`,
  COMPETITOR_REQUIREMENT_NOT_MET: () => 'Stratégie non évaluée : les données du canal ne fournissaient pas ce dont la stratégie a besoin.',
  ENGINE_CURRENCY_MISMATCH: (f) => `Stratégie non évaluée : autre devise que celle de l’offre (${f.raw('expected')}) pour ${f.value('source')}.`,
  DIVERGENCE_CASE_OPENED: (f) => `Dossier d’écart ouvert : le canal affichait un autre prix que ${f.money('expectedMinor')}, celui que nous attendons.`,
  // Отказ Gate у цены из данных конкурента: предложенная цена и отклонение выведены из цены конкурента [Р-85]; граница — наша
  BELOW_MIN_PRICE: (f) => f.get('floor') === 'CLEARANCE' ? `Rejeté : le prix proposé était sous votre plancher de déstockage ${f.money('minMinor')}.` : `Rejeté : le prix proposé était sous votre prix minimum ${f.money('minMinor')}.`,
  BELOW_MARGIN_FLOOR: (f) => `Rejeté : le prix proposé était sous le plancher de marge ${f.money('floorMinor')}${opt(f, 'minMarginBp', () => ` (marge ${f.bp('minMarginBp')})`)}.`,
  ABOVE_MAX_PRICE: (f) => `Rejeté : le prix proposé dépassait votre prix maximum ${f.money('maxMinor')}.`,
  STEP_LIMIT: (f) => `Retenu : le changement depuis ${f.money('currentMinor')} dépassait le palier autorisé de ${f.bp('limitBp')}.`,
  INTERNAL_BOUND_VIOLATION: (f) => `Rejeté : erreur interne — ${f.value('check')} a trouvé le prix hors de ${f.money('floorMinor')}–${f.money('ceilingMinor')} ; une alerte a été levée.`,
};

const values: Record<ValueKey, string> = {
  SELLER_DECLARED: 'déclarée par le vendeur', FEE_SCHEDULE: 'barème des commissions', CHANNEL_API: 'fournie par le canal', CALIBRATED: 'calibrée sur les versements',
  buybox: 'la Buy Box', lowest: 'le prix concurrent le plus bas', suggested: 'la suggestion du canal',
  BUYBOX_PRICE: 'le prix de la Buy Box', SUGGESTED_PRICE: 'la suggestion du canal', OFFER_PRICE: 'le prix d’une offre', OFFER_SHIPPING: 'le prix de livraison d’une offre', OFFER_TOTAL: 'le total d’une offre', OBSERVED_AT: 'l’heure d’observation',
  GROSS: 'TTC (TVA incluse)', NET: 'HT (taxe de vente ajoutée au paiement)',
  OFFER_TOTAL_NOT_PRICE_PLUS_SHIPPING: 'le total de l’offre diffère du prix plus la livraison', MORE_OFFERS_THAN_TOP_N: 'plus d’offres que promis', BUYBOX_NOT_RANK_ONE_PRICE: 'la Buy Box diffère du rang 1',
  INPUT: 'contrôle des données', GATE: 'contrôles de sécurité', DISPATCH: 'envoi', DATABASE: 'base de données',
  CHANNEL_MASS_SHIFT: 'variation massive des prix', UP: 'à la hausse', DOWN: 'à la baisse',
  PRICE_BASIS_MISMATCH: 'mauvaise base de prix', TAX_ADDED: 'ajouté en plus', TAX_REMOVED: 'retiré',
  COST: 'le coût unitaire', INTERNAL: 'les autres offres des mêmes données de la concurrence', CROSS_CHANNEL: 'le même EAN sur un autre canal', HISTORY: 'l’historique des prix', LAST_ACCEPTED: 'les dernières données de la concurrence acceptées',
  KAUFLAND: 'Kaufland', AMAZON: 'Amazon', EBAY: 'eBay', OTTO: 'Otto', WALMART: 'Walmart', UNKNOWN_CHANNEL: 'canal inconnu',
  FX_RATE_UNAVAILABLE: 'aucun taux BCE', FX_RATE_STALE: 'le taux BCE est périmé', UNSUPPORTED_CURRENCY: 'la devise n’est pas prise en charge', INVALID_INPUT: 'les données de coût sont invalides',
  FIXED: 'prix fixe', TARGET_MARGIN: 'marge cible', MATCH_BUYBOX: 'suivre la Buy Box', BEAT_LOWEST: 'battre le prix le plus bas', POSITION: 'position', WIN_BUYBOX: 'remporter la Buy Box',
  VISIBLE_TOP_N: 'offres visibles', MARKET: 'tout le marché',
  NO_COMPETITOR_SOURCE: 'aucune source de données de la concurrence sur ce canal', NO_SNAPSHOT: 'des données de la concurrence', COMPLETENESS: 'une liste d’offres complète', BUYBOX_WINNER: 'le gagnant de la Buy Box', OWN_RANK: 'notre rang', SHIPPING: 'les prix de livraison des concurrents',
  CONDITION: 'l’état du produit', STALENESS: 'des données récentes', OWN_SHIPPING: 'notre prix de livraison', FULFILMENT: 'le mode d’expédition de chaque offre concurrente (requis par le filtre « Concurrence avec »)',
  TOP_N: 'meilleures offres', CHEAPEST_ONLY: 'prix les plus bas uniquement', FULL: 'toutes les offres',
  COST_PROFILE: 'le coût unitaire', VAT_RATE: 'le taux de TVA du produit', SNAPSHOT: 'les données de la concurrence',
  deadbandMinor: 'seuil', priceMinor: 'prix fixe', targetMarginBp: 'marge cible', undercutMinor: 'écart à la baisse', fulfillmentHandicapMinor: 'handicap logistique', creepStepBp: 'palier de hausse', MERCHANT: 'le vendeur',
  POSITIVE: 'positif', NON_NEGATIVE: 'nul ou positif', MARGIN_BELOW_100_PERCENT: 'inférieur à 100% commissions comprises',
  min: 'votre prix minimum', max: 'votre prix maximum', margin_floor: 'le plancher de marge', both: 'les limites de prix', break_even: 'le seuil de rentabilité',
  MISSING: 'non défini', CURRENCY_MISMATCH: 'dans une autre devise', BASIS_MISMATCH: 'sur une autre base de prix', INVALID_AMOUNT: 'montant invalide',
  MIN_ABOVE_MAX: 'votre prix minimum dépasse votre prix maximum', COST_PROFILE_MISSING: 'le coût unitaire n’est pas défini', COST_CURRENCY_MISMATCH: 'le coût unitaire est dans une autre devise',
  VAT_UNKNOWN: 'le taux de TVA du produit n’est pas défini', UNATTAINABLE: 'inatteignable avec les commissions actuelles', MARGIN_FLOOR_ABOVE_MAX_PRICE: 'le prix à marge minimale dépasse votre prix maximum',
  WRITE_SCOPE_MISMATCH: 'la proposition concerne une autre offre', CURRENCY_OR_BASIS_MISMATCH: 'la devise ou la base de prix diffère', NON_POSITIVE_AMOUNT: 'le montant n’est pas positif',
  ACTIVE: 'active', HELD: 'retenue', CONTESTED: 'contestée', BLOCKED: 'bloquée', RETIRED: 'retirée',
  OFF: 'désactivé', ENGINE: 'automatique', KAUFLAND_SMART_PRICING: 'Kaufland Smart Pricing',
  TENANT: 'tout l’espace de travail', CHANNEL_ACCOUNT: 'un compte du canal', STOREFRONT: 'un site',
  CURRENT_WITHIN_BOUNDS: 'le contrôle du prix actuel', FINAL_RECHECK: 'le contrôle final', FLOOR: 'plancher', FLOOR_UNRESOLVABLE: 'plancher impossible à calculer', CEILING: 'plafond',
  OUTCOME_UNRESOLVED: 'le résultat de la mise à jour n’a pas pu être relu', RATE_LIMITED: 'limite de débit du canal', CHANNEL_UNAVAILABLE: 'canal indisponible', TIMEOUT: 'délai du canal dépassé', NETWORK: 'erreur réseau',
  AUTH_INVALID: 'identifiants invalides', AUTH_EXPIRED: 'identifiants expirés', ACCOUNT_INACTIVE: 'compte du canal inactif', FORBIDDEN: 'action interdite par le canal',
  VALIDATION: 'valeur refusée par le canal', NOT_FOUND: 'offre introuvable sur le canal', DUPLICATE_ACTION: 'action en double', STALE_VERSION: 'version périmée de la mise à jour',
  CHANNEL_REPRICER_ACTIVE: 'la tarification automatique propre au canal est active pour cette offre', CHANNEL_BOUNDS_PRESENT: 'l’offre a des limites de prix définies sur le canal',
  RESPONSE_MISMATCH: 'le canal a répondu au sujet d’une autre offre ou d’un autre site que ceux demandés : la réponse n’a pas été utilisée',
  TELL_PLATFORM_TEAM: 'Prévenez-nous : le canal a répondu au sujet d’une autre offre que celle demandée — la cause est du côté du canal ou dans notre contrôle, et le support du canal ne peut pas la corriger',
  DISABLE_CHANNEL_REPRICER: 'Retirez de l’offre la règle de tarification automatique du canal (notre moteur ne fonctionne pas tant qu’elle est en place)', REMOVE_CHANNEL_BOUNDS: 'Supprimez les prix minimum et maximum définis sur le canal : leurs valeurs n’ont pas été lues, elles ne peuvent donc pas être comparées à votre plancher et à votre prix maximum',
  ACTION_NOT_ALLOWED: 'action non autorisée par le canal', PRECONDITION_FAILED: 'condition préalable du canal non remplie', EDIT_BUDGET_EXHAUSTED: 'budget de modifications épuisé',
  OFFER_NOT_LIVE: 'offre non en ligne', POLICY_VIOLATION: 'violation des règles du canal', TENANT_MISMATCH: 'le compte appartient à un autre espace de travail', SIGNATURE_INVALID: 'signature invalide',
  UNSUPPORTED: 'non pris en charge par le canal', UNKNOWN: 'erreur inconnue', MAX_ATTEMPTS: 'nombre maximal de tentatives', NOT_APPLIED: 'non appliqué',
  SCOPE_HELD: 'offre retenue', SCOPE_CONTESTED: 'offre contestée', SCOPE_BLOCKED: 'offre bloquée', SCOPE_RETIRED: 'offre retirée',
  TRANSIENT: 'temporaire', PERMANENT: 'permanente', REQUIRES_HUMAN: 'requiert une personne',
  MIN_PRICE: 'votre prix minimum', MAX_PRICE: 'votre prix maximum', CHANNEL_HALT: 'la suspension du site', CHANNEL_DISTRUST: 'la défiance envers le canal', PRICING_STOP: 'l’arrêt de la tarification', CLEARANCE: 'le mode déstockage',
  APPLIED: 'appliqué',
  RECONNECT_ACCOUNT: 'Reconnectez le compte du canal', CHECK_ACCOUNT_STATUS: 'Vérifiez le statut du compte du canal', CHECK_LISTING: 'Vérifiez l’offre sur le canal',
  REVIEW_CHANNEL_POLICY: 'Consultez l’avis du canal sur ses règles', CONTACT_CHANNEL_SUPPORT: 'Contactez le support du canal', REVIEW_OFFER_STATUS: 'Vérifiez le statut de l’offre',
  FEE_ESTIMATE_MISSING: 'l’estimation de la commission du canal manque', VAT_RATE_MISSING: 'le taux de TVA du produit n’est pas défini',
  CHANNEL: 'le canal',
  OWNER: 'Propriétaire', MANAGER: 'Gestionnaire', ADMIN: 'Administrateur', OPERATOR: 'Opérateur', PRICING_MANAGER: 'Gestionnaire des prix', INVENTORY_MANAGER: 'Gestionnaire des stocks', GUEST: 'Invité de la démo',
  STRATEGY: 'la stratégie', MIN_MARGIN: 'la marge minimale',
  VAT_INCLUDED: 'TVA incluse dans le prix (UE)', SALES_TAX_EXCLUDED: 'taxe de vente ajoutée au paiement (États-Unis)',
};

const limits: Record<LimitCode, string> = {
  SELLER_NAME_NOT_IN_CHANNEL_DATA: 'Le canal n’identifie les concurrents que par une référence vendeur interne ; leurs noms ne figurent pas dans les données que nous recevons.',
  CHANNEL_MESSAGE_NOT_STORED: 'Le texte de la réponse du canal n’est pas conservé : pour Amazon, il relève d’Amazon Information. Le code d’erreur, la classe et le code du canal sont affichés.',
  DELAY_CAUSE_NOT_RECORDED: 'On sait combien de temps la proposition a attendu ; ce qui l’a retardée (file d’attente, nouvelles tentatives) n’est pas enregistré.',
  CHANNEL_BUDGET_COUNTERS_UNKNOWN: 'Quand le canal signale lui-même le budget épuisé, il ne donne aucun compteur ; la consommation et la limite ne sont connues que par notre propre budget (à vérifier).',
};

const gaps: Record<GapCode, { what: string; why: string }> = {
  // Шаг 69 (K5): пробел — то, что продавцу полезно знать об экране, его словами; заметок разработчика здесь нет
  NO_EXPLANATION: { what: 'Explication de cette décision', why: 'Cette décision a été enregistrée sans son explication ; ses étapes ne peuvent donc pas être affichées.' },
  SNAPSHOT_CONTENT: { what: 'Offres concurrentes de ce moment', why: 'Ce sont des données du canal : le tableau des concurrents reste 30 jours avec une décision, la lecture complète 18 mois, séparément de la décision.' },
  SNAPSHOT_REF_EXPIRED: { what: 'Offres concurrentes de ce moment', why: 'Elles ont plus de 18 mois et ne sont plus conservées.' },
  CHANNEL_VALUES_WITHHELD: { what: 'Prix concurrents dans les décisions plus anciennes', why: 'L’explication d’une décision est conservée sans limite de durée et ne contient donc aucun prix concurrent : ce sont des données du canal, conservées 18 mois au maximum.' },
  COST_COMPONENTS: { what: 'Composantes du coût', why: 'Votre coût unitaire est un seul montant : achat, livraison et emballage ne sont pas détaillés.' },
  NO_OP_NOT_EXPLAINED: { what: 'Étapes d’une décision qui a maintenu le prix', why: 'Quand le prix ne change pas, seule la raison est conservée — pas l’explication complète.' },
  EXPLANATION_DICTIONARY_MISSING: { what: 'Une partie de cette explication', why: 'Une partie de cette explication n’a pas pu être chargée. Merci de nous le signaler.' },
  PREVIEW_LAST_SNAPSHOT: { what: 'Historique du marché dans l’aperçu', why: 'L’aperçu utilise les derniers prix concurrents de chaque produit. Le comportement de la stratégie au cours des semaines passées n’est pas montré ici.' },
  PREVIEW_CURRENT_BOUNDS: { what: 'Limites et coûts dans l’aperçu', why: 'L’aperçu utilise les limites, coûts et arrêts d’aujourd’hui, et non ceux en vigueur au moment des prix concurrents.' },
  BOUND_LEVELS: { what: 'Limite définie sur le produit', why: 'L’écran affiche la limite qui s’applique. Votre modification la définit pour l’offre ; une limite plus stricte définie sur le produit continue de s’appliquer — l’écran des différences montre le résultat avant que vous ne l’appliquiez.' },
  MASS_EDIT_MFA_PER_TRANSACTION: { what: 'Authentification à deux facteurs (2FA) pour modifier de nombreuses offres', why: 'Modifier les coûts ou les limites de plusieurs offres à la fois exige une connexion avec l’authentification à deux facteurs (2FA). Sans elle, les modifications de plus de cinq offres en dix minutes sont refusées, même une par une.' },
  IMPORT_NO_FX: { what: 'L’import ne convertit pas les devises', why: 'Une ligne dont la devise n’est pas celle de l’offre est listée comme non associée au lieu d’être convertie.' },
  IMPORT_OFFER_KEYS: { what: 'Comment une ligne trouve son offre', why: 'Par votre SKU, l’identifiant d’offre du canal, la référence produit du canal ou l’EAN. Une clé qui correspond à deux offres est listée comme non associée : vous seul savez de quelle offre parle la ligne.' },
  INTERVENTIONS_TRUNCATED: { what: 'Interventions plus anciennes de cette période', why: 'Le rapport montre les 5000 interventions les plus récentes de la période. Réduisez la période pour voir les plus anciennes.' },
  STOCK_CHANNEL_NOT_READ: { what: 'Ce que le canal affiche en ce moment', why: 'Nous lisons le stock du canal quand il confirme une mise à jour du stock que nous avons envoyée ; entre deux mises à jour, le canal n’est pas interrogé. Une commande que le canal déduit lui-même devient visible à la mise à jour suivante. L’écran montre ce que le canal a confirmé.' },
  FEED_WINDOW: { what: 'Changements de prix plus anciens', why: 'Le journal couvre les 30 derniers jours.' },
  DANGEROUS_REPORT_WINDOW: { what: 'Changements dangereux de plus de 30 jours', why: 'Le rapport couvre les 30 derniers jours.' },
  FLOOR_HOLD_TARGET_WINDOW: { what: 'De combien moins cher, au-delà de 3 jours', why: 'Ce que voulait la stratégie vient d’un prix concurrent et est conservé 3 jours. Un maintien au plancher plus ancien est compté, mais son montant est inconnu — et non nul.' },
  DISTRUST_DETAILS: { what: 'Prix acheteur affiché par le canal', why: 'Le blocage conserve la raison, le prix que nous avons envoyé et le taux de taxe, pas le prix acheteur lu sur le canal. Comparez le prix dans l’espace vendeur du canal.' },
  CHANNEL_PRICING_OFFERS_WITHOUT_SCOPE: { what: 'Noms des offres avec la tarification automatique du canal', why: 'Une offre dont nous ne gérons pas le prix peut n’être affichée que par votre SKU.' },
  PRICING_HEALTH_ISSUES: { what: 'Type de problème signalé par Amazon', why: 'Amazon nomme le type de problème avec ses propres mots ; il est affiché tel qu’Amazon l’a envoyé.' },
  POSITION_STRATEGY: { what: 'Stratégie « position dans le classement »', why: 'Pas encore proposée : elle ne peut être ni rédigée ni prévisualisée.' },
  OMNIBUS_OUTSIDE_PRICES: { what: 'Prix définis en dehors de TMPrice', why: 'La fenêtre de 30 jours est construite à partir de notre historique des prix. Un prix défini dans l’espace vendeur du canal ou avant la connexion de l’offre n’y figure pas — une fenêtre qui commence avant notre premier prix est « non vérifiable », pas « correcte ».' },
  OMNIBUS_TIME_ZONE_TO_VERIFY: { what: 'Limite de journée du site', why: 'Les jours sont comptés dans le fuseau horaire du site. Pour Kaufland de et at, il est encore en cours de confirmation avec Kaufland.' },
  DANGEROUS_THRESHOLD: { what: 'Pourquoi « dangereux »', why: 'Une proposition rejetée par les contrôles de sécurité qui dépasse de plus de 10% la limite enfreinte. Un rejet plus petit est « Rejeté » ; un objectif de la stratégie ramené à une limite est « Ajusté à la limite ».' },
};

/** Шаг R7 (решение владельца): что случилось с ценой и нужно ли действие — короткой строкой под причиной на Protections */
const reasonEffects: Readonly<Record<ReasonEffectCode, string>> = {
  OUT_OF_ORDER: 'Prix non affecté — rien à faire',
  NO_PLAUSIBILITY_ANCHOR: 'Prix inchangé — déclarez le coût unitaire',
};

export const fr: Messages = {
  locale: 'fr' as Locale,
  /** Шаг 98 [Р-223]: разделитель подписи и значения («Source: …»); во французском — неразрывный пробел перед двоеточием */
  colon: '\u00a0: ',
  ...numberFormat('fr', noValue),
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
      learnMore: 'En savoir plus', showLess: 'Afficher moins',
      datePattern: 'mm/jj/aaaa', dateTimePattern: 'mm/jj/aaaa hh:mm', formatHint: (pattern: string) => `Format : ${pattern}`,
      withheld: 'valeur du canal non conservée',
      /** Шаг 68 (K11): у причины без своего текста без канала — правило словами, а не пустое место посреди фразы */
      withheldReason: (title: string) => `${title}. Les chiffres du canal pour cette étape sont conservés avec les données de la concurrence, pas avec la décision.`,
      amountWithoutCurrency: (v: string) => `${v} (devise manquante)`,
      boundUnresolved: (cause: string) => `non défini : ${cause}`,
      /** Шаг 68 (K10): предложение — название или SKU продавца и витрина словами, а не «Kaufland de · unit 100200» */
      unitLabel: (product: string, storefront: string) => `${product} · ${storefront}`,
      /** Предложение без SKU и названия — номер единицы канала, но словом */
      unitRef: (unit: string) => `offre ${unit}`,
      unknownReason: (code: string) => `Raison inconnue ${code}`,
    },
    app: {
      /** Шаг 92 [Р-216], шаг 111 [Р-237]: знак и строчное имя «tmprice» в шапке; вкладка — имя в прозе (documentTitle) */
      title: 'tmprice · console vendeur',
      documentTitle: 'TMPrice · console vendeur',
      /** Шаг 93: тема — свойство устройства */
      // Шаг 94: тема — кнопкой-иконкой; подпись называет нынешний выбор и следующий по кругу
      // Шаг 96.1: кнопка темы — солнце или луна; подсказка называет, куда переключит
      theme: { label: 'Thème', light: 'Clair', dark: 'Sombre', toLight: 'Passer au thème clair', toDark: 'Passer au thème sombre' },
      stand: 'environnement de test, données synthétiques',
      // Шаг 64 (проход консоли): имя и описание демо-мира на языке интерфейса, а не строкой посева по-немецки
      demoWorldTitle: 'Boutique de démonstration (simulateur)', demoWorldDescription: 'Boutique synthétique sur le simulateur de canaux : chaque offre a trois concurrents — l’un dérive, l’autre passe sous nos prix, le troisième fait des vagues de prix.',
      /** Шаг 87 [Р-214]: демо профиля us — американский продавец */
      demoWorldDescriptionUs: 'Vendeur américain synthétique sur le simulateur de canaux : offres sur amazon.com, ebay.com et walmart.com, entrepôt à Newark, dans le Delaware.',
      /** Шаг 91 (вид преп-центра): лёгкий продавец рядом с главным демо — у него своё имя, описание общее */
      demoSellerDescription: 'Vendeur américain synthétique sur le simulateur de canaux : offres sur amazon.com et ebay.com, en mode fantôme.',
      demoClientViewDescription: 'Vendeur américain synthétique sur le simulateur de canaux, tel qu’un client le voit : offres sur amazon.com uniquement, en mode fantôme.',
      /** Шаг 121 (QA-A): подвал страницы — какой код работает; SHA короткий, полный — подсказкой */
      build: (sha: string, when: string | null) => `Version ${sha}${when ? ` · ${when}` : ''}`,
      demoBadge: 'Démo', demoBanner: 'Espace de travail de démonstration : données synthétiques, parcours réel. Tous les montants sont fictifs.', demoBannerShort: 'Données synthétiques',
      languages: { de: 'Deutsch', en: 'English', es: 'Español', fr: 'Français' },
      // Шаг 100 (C): кнопка меню языков — глобус и код текущего; подпись для диктора — «Language: English»
      languageMenu: 'Langue',
      worlds: 'Vos espaces de travail',
      worldsHint: 'Chaque espace de travail correspond à l’activité d’un vendeur, avec ses propres comptes des canaux.',
      backToWorlds: '← Tous les espaces de travail',
      invitation: {
        bad: 'Ce lien d’invitation est incomplet. Ouvrez-le de nouveau depuis l’e-mail.',
        refused: 'Cette invitation ne peut pas être acceptée : elle a expiré, a déjà été utilisée ou appartient à une autre adresse. Demandez-en une nouvelle à l’expéditeur.',
        unverified: 'Votre fournisseur d’identité n’a pas confirmé l’adresse e-mail de cette connexion. Confirmez l’adresse chez lui, reconnectez-vous et ouvrez le lien une nouvelle fois.',
        providerUnavailable: 'Le fournisseur de connexion n’a pas répondu. Rien n’est perdu — rouvrez le lien d’invitation dans une minute.',
        accepted: 'Invitation acceptée. Votre espace de travail est prêt.',
        signInFirst: 'Connectez-vous pour accepter l’invitation.',
      },
      signIn: 'Se connecter',
      navGroups: { start: 'Début', overview: 'Aperçu', pricing: 'Prix', stock: 'Stocks', account: 'Espace de travail' },
      // Шаг 79: подзаголовок страницы — одно предложение у экранов без своего вступления
      subtitles: {
        overview: 'Vos prix en un coup d’œil — chaque chiffre ouvre la liste dont il est tiré.',
        shadow: 'Ce que le moteur ferait sur vos canaux — avant que quoi que ce soit ne soit envoyé à vos boutiques.',
        compliance: 'Preuves de vos prix antérieurs pour les remises sur les sites de l’UE (Omnibus).',
        products: 'Chaque offre avec son prix, ses limites et sa stratégie — une ligne par offre.',
        decisions: 'Chaque décision de prix, la plus récente en premier ; ouvrez-en une pour voir pourquoi le prix est celui-là.',
        trace: 'Une décision, étape par étape : les données de la concurrence, les contrôles, la stratégie, les contrôles de sécurité et si le prix est parti vers votre boutique.',
        strategies: 'Comment les prix sont calculés : vos stratégies, où elles s’appliquent et un aperçu avant tout enregistrement.',
        feed: 'Chaque prix envoyé à un canal ou retenu, et chaque décision qui le sous-tend — ouvrez-en une pour voir pourquoi le prix est celui-là.',
        rejected: 'Les changements que vos limites ont rejetés, bloqués ou ajustés à une limite — les dangereux sont présentés à part.',
        dangerous: 'Ce que votre plancher et vos limites ont empêché sur une période.',
        boundsDetail: 'D’où vient le plancher de cette offre, au centime près.',
        'cost-import': 'Importez les coûts unitaires depuis votre fichier d’export : d’abord un aperçu, puis tout d’un coup.',
        jobs: 'Opérations groupées de cet espace de travail : avancement, résultat et fichiers à télécharger.',
        stop: 'Arrêtez les changements de prix de l’espace de travail, d’un compte du canal ou d’un site. Vos offres restent en vente.',
        costs: 'Prix minimum et maximum de chaque offre et coûts unitaires derrière son plancher ; ouvrez une offre pour voir d’où vient son plancher.',
        protections: 'Changements de prix arrêtés par des personnes, ou empêchés par votre plancher, vos limites et le contrôle des données.',
        channels: 'Vos comptes des canaux — connexion, mises à jour du stock, langue et fuseau horaire — et la liste de configuration tant qu’elle n’est pas terminée.',
      },
      brand: 'tmprice',
      screens: { connections: 'Comptes des canaux', onboarding: 'Configuration', shadow: 'Mode fantôme', stock: 'Stock', products: 'Offres', decisions: 'Pourquoi ce prix', rejected: 'Changements arrêtés', bounds: 'Limites', 'cost-import': 'Import des coûts unitaires', stop: 'Arrêter les prix', strategies: 'Stratégies', feed: 'Changements de prix', dangerous: 'Changements dangereux', compliance: 'Omnibus', jobs: 'Opérations groupées',
        // Шаг 95 [Р-217]: слитые экраны меню — 9 пунктов вместо 14; прежние имена остаются заголовками разделов и ссылок
        costs: 'Coûts et planchers', protections: 'Protections', channels: 'Canaux',
        // Шаг 96 (В19): страница и пункт остатков — Inventory; Offers — в разделе Pricing
        inventory: 'Stocks',
        // Шаг 171 (#34): первый пункт меню — Daily Overview
        overview: 'Aperçu',
        // Шаг 169 (#36): имя страницы ответа — для «назад» квитанции, открытой с неё
        unchanged: 'Pourquoi mon prix n’a-t-il pas changé ?' },
      loading: (seconds: number) => `Chargement… Sans réponse dans les ${seconds} s, une erreur s’affiche.`,
      timeout: (seconds: number) => `Le service n’a pas répondu dans les ${seconds} s. Réessayez dans une minute.`,
      unavailable: (detail: string) => `Le serveur est indisponible : ${detail}`,
      badResponse: (status: number) => `Le serveur a répondu avec le statut ${status}.`,
      retry: 'Réessayer',
      // Шаг 79: по глоссарию — workspace, а не «account»
      worldNotFound: (id: string) => `Espace de travail « ${id} » introuvable.`,
      screenNotFound: 'Cet écran n’existe pas.',
      connectChannel: 'Connecter un canal →', notFoundTitle: 'Page introuvable', worldNotFoundTitle: 'Espace de travail introuvable', loadFailedTitle: 'Impossible de charger cet écran',
      gapsTitle: 'Bon à savoir sur cet écran',
      /** Шаг 84: мини-показатели карточки рабочего пространства — подпись над числом */
      /** Шаг 85: кнопки выдвижной навигации на узких экранах — доступные имена */
      menu: 'Menu', collapseNav: 'Réduire le menu', expandNav: 'Déplier le menu', closeMenu: 'Fermer le menu', closeMessage: 'Fermer le message',
      /** Шаг R7: обновление экрана без скелета — у заголовка: идёт, затем время последнего ответа в поясе пространства */
      updating: 'Mise à jour…', updated: (time: string) => `Mis à jour à ${time}`,
      /** Шаг 182 (#38): таблица во всю ширину окна и обратно — доступные имена кнопки в шапке таблицы */
      maximizeTable: 'Agrandir le tableau', restoreTable: 'Rétablir le tableau',
      /** Шаг 183 (#38): ручка ширины колонки и сброс всех ширин таблицы — доступные имена */
      resizeColumn: (name: string) => `Redimensionner la colonne « ${name} »`, resetColumns: 'Réinitialiser la largeur des colonnes',
      // Шаг R6f (трек R): колонки списка пространств — шесть частей спецификации R6
      worldColumns: { workspace: 'Espace de travail', prices: 'Prix', stops: 'Arrêts', attention: 'Vous attendent', data: 'Données de la concurrence', role: 'Votre rôle' },
      metrics: { offers: 'Offres', decisions: 'Vérifications de prix 24 h',
        checksHint: 'Chaque vérification de prix des dernières 24 heures, répétitions comprises — le même nombre que « Vérifications de prix » dans Aperçu pour 24 heures.' },
      diverged: (n: number) => `le scénario s’écarte de ses attentes : ${n}`,
      activeStops: (n: number) => `arrêts ${n}`,
      activeHalts: (n: number) => `suspensions ${n}`,
      login: {
        title: 'Connexion',
        hint: 'La connexion, l’authentification à deux facteurs (2FA), la réinitialisation du mot de passe et les invitations sont gérés par le fournisseur d’identité. Vos rôles proviennent de vos appartenances aux espaces de travail et sont vérifiés à chaque action.',
        simulator: 'Environnement de test : le fournisseur d’identité est simulé localement. Choisissez un compte synthétique ; le simulateur signe son jeton.',
        noSimulator: 'La connexion passe par le fournisseur d’identité, qui n’est pas encore raccordé.',
        /** Шаг 84: что может роль — строкой рядом с именем роли на входе (по матрице прав, policy.ts) */
        roleCan: {
          OWNER: 'tout : prix, stock, personnes, comptes des canaux et envoi des prix à votre boutique ; seul un propriétaire attribue le rôle de propriétaire',
          MANAGER: 'tout ce que fait le propriétaire, sauf attribuer ou retirer le rôle de propriétaire', ADMIN: 'gère l’espace de travail, les prix et le stock, peut arrêter les prix',
          OPERATOR: 'peut arrêter les prix et activer la tarification automatique, ne modifie pas les prix', PRICING_MANAGER: 'modifie les prix, les limites et les stratégies, peut arrêter les prix',
          INVENTORY_MANAGER: 'gère les produits et le stock, voit les prix en lecture seule', GUEST: 'lecture seule (démo publique)',
        },
        roleMarks: { OWNER: 'Pr', MANAGER: 'Ge', ADMIN: 'Ad', OPERATOR: 'Op', PRICING_MANAGER: 'GP', INVENTORY_MANAGER: 'GS', GUEST: 'In' }, asAccount: (role: string) => `Se connecter en tant que ${role}`,
        signedIn: (name: string) => `Connecté : ${name}`,
        logout: 'Se déconnecter',
        noWorlds: 'Vous n’avez encore accès à aucun espace de travail. Demandez une invitation au propriétaire ou à un gestionnaire de l’espace de travail.',
        demoGuest: 'Voir la démo',
        /** Шаг 81: строка бренд-панели входа */
        tagline: 'Des prix automatiques que vous pouvez auditer',
        demoGuestHint: 'Sans inscription : vous voyez un espace de travail de démonstration en lecture seule. Les données sont synthétiques, le parcours est réel — vous ne pouvez rien y modifier.',
      },
      dialog: {
        noteLabel: 'Note', noteCaption: (min: number) => `Pourquoi vous le faites — au moins ${min} caractères.`,
        cancel: 'Annuler',
        busy: (seconds: number) => `En cours… (jusqu’à ${seconds} s)`,
        confirmStop: 'Oui, arrêter',
        confirmResume: 'Oui, reprendre',
        confirmRelease: 'Oui, lever',
        resumeTitle: (label: string) => `Reprendre la tarification : ${label} ?`,
        resumeText: 'Les prix recommencent à changer. La reprise exige l’authentification à deux facteurs (2FA) ; la décision est consignée avec votre note.',
        releaseTitle: (label: string) => `Lever la suspension : ${label} ?`,
        releaseText: 'Les prix basés sur la concurrence recommencent à changer. La levée est consignée avec votre note.',
        confirmReleaseDistrust: 'Oui, refaire confiance au canal',
        releaseDistrustTitle: (label: string) => `Refaire confiance au canal : ${label} ?`,
        releaseDistrustText: 'Ne levez la défiance qu’après avoir vérifié comment le canal traite nos prix (par exemple la base de prix dans le compte du canal). Tous les prix recommencent à changer ; la levée est consignée avec votre nom, l’authentification à deux facteurs (2FA) et votre note.',
        close: 'Fermer', enabledTitle: (unit: string) => `Tarification automatique activée : ${unit}`, refusedTitle: (unit: string) => `Tarification automatique non activée : ${unit}`, refused: 'Refusé', setupRequired: 'Configuration requise', enabledBadge: 'Activé', addCost: 'Ajouter le coût unitaire',
        enableTitle: (unit: string) => `Activer la tarification automatique : ${unit} ?`,
        enableWarnings: 'Avant l’activation :',
        enableAnyway: 'Activer quand même',
        enableProblems: 'La tarification automatique ne peut pas être activée :',
        enabled: 'Tarification automatique activée.',
      },
    },
    server: {
      released: 'La suspension du site a été levée.',
      demoBusy: 'La démo ne distribue plus de sessions invité pour le moment — merci de réessayer dans une minute.',
      unauthenticated: 'Connectez-vous d’abord.',
      unknownAccount: 'Ce compte de test n’existe pas.',
      mfaRequired: 'Reprendre un arrêt exige une connexion avec l’authentification à deux facteurs (2FA).',
      forbidden: 'Votre rôle ne permet pas cette action.',
      notConfirmed: 'Cette action doit être confirmée.',
      noteRequired: (min: number, max: number) => `Une note de ${min} à ${max} caractères est requise.`,
      alreadyStopped: 'Cet arrêt est déjà actif.',
      notActive: 'Cet arrêt ou cette suspension n’est pas actif.',
      badTarget: 'La cible de l’arrêt n’est pas claire.',
      notFound: 'Introuvable.',
      badJson: 'Le corps de la requête n’est pas du JSON.',
      tooLarge: 'La requête est trop volumineuse.',
      rateLimited: 'Trop de requêtes. Patientez un instant et réessayez.',
      standError: 'Erreur du serveur.',
      noChannel: 'Aucun canal connecté pour l’instant : cette action nécessite un compte du canal. Commencez par la configuration.',
      method: 'Méthode non prise en charge.',
      tooManyScopes: (asked: number, limit: number) => `${asked} offres sélectionnées ; ${limit} au maximum sont modifiées à la fois. Sélectionnez-en moins ou utilisez l’import.`,
      badRequest: 'La requête n’est pas valide.',
      busy: 'Le stock de ce vendeur est en cours de recalcul — renvoyez la même requête dans quelques secondes.',
      planChanged: 'Les données ont changé depuis l’affichage de l’écran des différences. Revoyez les différences.',
      previewChanged: 'L’aperçu a changé depuis son affichage. Relancez l’aperçu avant d’enregistrer.',
      strategyUnavailable: 'Cette stratégie ne peut pas être attribuée : le canal ne fournit pas les données de la concurrence dont elle a besoin.',
      mfaRequiredBounds: 'Modifier les limites de plusieurs offres exige une connexion avec l’authentification à deux facteurs (2FA).',
      boundsConflict: 'Les limites d’une offre ont changé entre-temps. Revoyez les différences.',
      badDiscount: 'La remise est incomplète : offre, prix antérieur, prix remisé et date de début sont requis ; le prix remisé doit être inférieur au prix antérieur et la fin postérieure au début.',
      evidenceTooLarge: (rows: number, limit: number) => `La plage produit ${rows} lignes ; ${limit} au maximum sont exportées. Choisissez une offre ou une plage plus courte.`,
      evidenceTooLong: (days: number) => `La période des preuves ne peut pas dépasser ${days} jours.`,
      versionNotActive: 'Seule une version active d’une stratégie peut être attribuée.',
      repricingEnabledUnassign: (offer: string) => `La tarification automatique est activée pour ${offer} : désactivez-la avant de retirer la stratégie.`,
      boundsConflictAt: (offer: string, min: string, max: string) => `Les limites de ${offer} ont changé entre-temps : désormais votre prix minimum ${min}, votre prix maximum ${max}. Revoyez les différences.`,
      channelPricingActive: (offer: string) => `Le canal fixe lui-même le prix de ${offer} (Automate Pricing ou limites du canal) : impossible d’attribuer une stratégie.`,
      distrustReleased: 'La défiance envers le canal a été levée. Les prix sont de nouveau calculés et envoyés.',
      mfaRequiredDistrust: 'Lever une défiance envers le canal exige une connexion avec l’authentification à deux facteurs (2FA).',
    },
    strategy: {
      none: 'Non définie', noneDetail: 'Le prix n’est pas calculé', fixed: 'Prix fixe', targetMargin: 'Marge cible',
      marginOfNet: (pct: string) => `${pct} du revenu net`, buybox: 'Buy Box', lowest: 'Battre le plus bas', undercut: (amount: string) => `${amount} en dessous`,
      undercutNotKept: 'écart non conservé (18 mois après le remplacement de la version de la stratégie)',
      match: 'alignement', holdWhenWinning: 'maintien si Buy Box gagnée', capAtBound: 'hors limites — utiliser la limite', holdAtBound: 'hors limites — maintenir le prix',
      marketScope: 'face à tout le marché', visibleScope: 'face aux offres visibles', landed: 'livraison comprise',
      deadband: (amount: string) => `seuil ${amount}`, version: (n: number) => `version ${n}`,
      winBuybox: 'Remporter la Buy Box', winLanded: 'face au prix du gagnant livraison comprise',
      handicap: (amount: string) => `${amount} de plus quand le canal expédie pour le gagnant et pas pour vous`,
      creep: (pct: string) => `hausse de ${pct} par palier tant que la Buy Box est gagnée`, noCreep: 'pas de hausse tant que la Buy Box est gagnée',
      anchor: (text: string) => `référence : ${text}`, competeWith: (text: string) => `concurrence avec : ${text}`,
    },
    enabled: {
      off: 'Désactivé', offDetail: 'Le prix n’est pas modifié automatiquement', smart: 'Kaufland Smart Pricing', smartDetail: 'Notre moteur est désactivé pour cette offre',
      // Шаг 148 (#27, UX-03): включено, но аккаунт в тени — цена считается и не уходит; кто остановил — в ячейке
      onShadow: 'Activée · fantôme', onShadowShort: 'Calculé, non envoyé à votre boutique', onShadowDetail: 'Le prix est calculé automatiquement ; rien n’est envoyé à votre boutique : le compte du canal est en mode fantôme.',
      stoppedBy: (who: string, when: string) => `par ${who}, ${when}`,
      stopped: 'Arrêté', stoppedDetail: (scope: string, when: string) => `Une personne a arrêté tous les changements de prix pour ${scope} depuis ${when}`,
      inactive: (status: string) => `Activé, mais offre ${status}`, inactiveDetail: 'Les nouveaux prix ne sont pas appliqués tant que l’offre n’est pas active',
      halted: 'Suspendu', haltedDetail: (when: string) => `Les prix basés sur la concurrence sont suspendus sur ce site depuis ${when}`,
      haltedButWorks: 'Le site est suspendu pour les prix basés sur la concurrence ; cette stratégie ne les utilise pas', on: 'Activé', onDetail: 'Le prix est calculé automatiquement',
      distrusted: 'Bloqué : défiance envers le canal', distrustedDetail: (when: string) => `Le canal n’applique pas nos prix tels qu’envoyés — tous les prix de ce site sont bloqués depuis ${when}, jusqu’à ce qu’une personne lève le blocage`,
      offBy: (who: string, when: string) => `Désactivé par ${who}, ${when}`, offByNote: (who: string, when: string, note: string) => `Désactivé par ${who}, ${when}. Note : ${note}`,
      offByWho: (who: string) => `Désactivé par ${who}`, offByNoNote: (who: string, when: string) => `Désactivé par ${who}, ${when}. Aucune note n’a été laissée.`,
      resume: {
        button: 'Reprendre', notBlocked: 'Cette offre n’est pas bloquée : il n’y a rien à reprendre.',
        mfa: 'Reprendre une offre exige une connexion avec l’authentification à deux facteurs (2FA).',
        notSelfResolvable: (cause: string | null) => `Cette offre ne peut pas être reprise ici : elle est arrêtée parce que ${cause ?? 'une cause n’a pas pu être déterminée'}. Ce type d’arrêt est levé par notre équipe : contactez le support.`,
      },
      disable: {
        button: 'Désactiver', title: (unit: string) => `Désactiver la tarification automatique : ${unit} ?`, done: (unit: string) => `Tarification automatique désactivée : ${unit}`, doneBadge: 'Désactivé',
        body: 'Nous cessons de calculer cette offre. Son prix actuel reste sur le canal, et les prix qui attendent encore d’être envoyés ne sont pas envoyés. Vous pouvez la réactiver à tout moment avec Activer.',
        note: 'Note (facultative)', noteHint: 'Pourquoi — votre équipe le voit à côté du statut.', confirm: 'Désactiver', cancel: 'Annuler', close: 'Fermer',
        notOn: 'La tarification automatique n’est pas activée pour cette offre — il n’y a rien à désactiver.', noteTooLong: (max: number) => `La note dépasse ${max} caractères.`,
      },
    },
    channelNotes: {
      automatedPricing: 'Tarification automatique du canal active',
      automatedPricingBlocked: 'Amazon Automate Pricing est activé : nous ne modifions donc pas ce prix. Désactivez-le dans Seller Central, puis «Reprendre».',
      automatedPricingDetail: (when: string) => `Automate Pricing est rattaché à cette offre (constaté le ${when}) : notre moteur ne peut pas en fixer le prix — désactivez-le d’abord sur le canal`,
      channelBounds: 'Prix retenu : limites Amazon',
      channelBoundsDetail: (when: string) => `Cette offre a sur Amazon des prix minimum et maximum autorisés du vendeur (constatés le ${when}) dont nous n’avons pas pu lire les valeurs. Les décisions sont calculées et affichées, mais un nouveau prix pour cette offre est retenu et n’est pas envoyé, en réel aussi : nous n’envoyons pas un prix qui pourrait sortir de limites que nous ne voyons pas. Retirez les limites dans Seller Central pour que les prix partent.`,
      // Шаг 128 (решение владельца по П1): у аккаунта в бою те же рамки — отказ включения своей причиной, как до шага 127
      channelBoundsLive: 'Bloqué : limites Amazon',
      channelBoundsLiveDetail: (when: string) => `Cette offre a sur Amazon des prix minimum et maximum autorisés du vendeur (constatés le ${when}) dont nous n’avons pas pu lire les valeurs. En mode réel, la tarification automatique ne peut pas être activée pour cette offre : nous n’envoyons pas un prix qui pourrait sortir de limites que nous ne voyons pas. Retirez les limites dans Seller Central pour l’activer. Si la tarification automatique est déjà activée, les nouveaux prix de cette offre sont retenus et vous recevez une alerte.`,
      pricingHealth: (issue: string) => `Canal : ${issue}`,
      pricingHealthDetail: (when: string, threshold: string | null) => `L’offre a perdu l’offre vedette (Featured Offer) à cause de son prix (${when})${threshold ? ` ; seuil de prix compétitif du canal : ${threshold}` : ''}`,
      /** Шаг 89: Walmart снял предложение с публикации — правило неконкурентной цены; движок за это цену не меняет */
      unpublished: 'Non publiée (prix non compétitif)',
      /** Шаг 89: строка таблицы — коротко; полное объяснение — подсказкой и в журнале */
      unpublishedShort: (when: string, elsewhere: string | null) => `${elsewhere ? `Moins cher ailleurs : ${elsewhere}.` : 'Moins cher ailleurs.'} Depuis ${when} ; TMPrice ne modifie pas le prix ici.`,
      unpublishedDetail: (when: string, elsewhere: string | null) => `Walmart a retiré cette offre de walmart.com le ${when} : le même produit est moins cher ailleurs${elsewhere ? ` (${elsewhere})` : ''} — sur un autre canal ou vendu par Walmart lui-même — et les acheteurs de walmart.com ne la voient plus. Rapprochez le prix walmart.com de ce prix et Walmart republiera l’offre ; TMPrice ne modifie pas le prix à votre place ici.`,
      /** Шаг 114: Amazon больше не продаёт предложение — статус без BUYABLE (уведомление, чтение после записи или обнаружение) */
      notBuyable: 'Indisponible à l’achat sur Amazon',
      notBuyableShort: (when: string, why: string | null) => `${why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}.` : 'Amazon ne la vend pas.'} Depuis ${when}.`,
      notBuyableDetail: (when: string, source: string, why: string | null, deleted: boolean) => `${deleted ? 'Amazon indique que cette offre est supprimée' : 'Amazon indique que cette offre est indisponible à l’achat'} (${source}, ${when})${why ? ` : ${why}` : ''}. Les acheteurs ne peuvent pas l’acheter tant qu’Amazon ne la rend pas à nouveau achetable ; TMPrice continue de calculer et d’envoyer son prix comme d’habitude.`,
      notBuyableWhatToDo: 'Ouvrez l’offre dans Seller Central et regardez ses problèmes : un prix en dehors du prix minimum ou maximum du SKU en est une cause fréquente.',
      listingSources: { NOTIFICATION: 'notification d’Amazon', READBACK: 'lu après notre dernière mise à jour de prix', DISCOVERY: 'parcours du catalogue' },
      enforcement: { LISTING_SUPPRESSED: 'l’offre est supprimée', SEARCH_SUPPRESSED: 'elle est masquée dans la recherche', ATTRIBUTE_SUPPRESSED: 'une information produit a été refusée', CATALOG_ITEM_REMOVED: 'le produit a été retiré du catalogue Amazon', OTHER: 'une autre restriction d’Amazon' },
    },
    applying: {
      idle: 'Rien en cours', idleDetail: 'Chaque prix décidé est arrivé au canal ou s’est terminé avec une raison',
      queued: (amount: string) => `En file d’attente : ${amount}`, queuedDetail: (when: string) => `Attend la mise à jour précédente depuis ${when}`,
      dispatching: (amount: string) => `Envoi : ${amount}`, dispatchingDetail: (when: string) => `Envoyé (${when}), pas encore de réponse du canal`,
      accepted: (amount: string) => `Accepté : ${amount}`, acceptedDetail: (when: string) => `Le canal l’a accepté (${when}) ; application non confirmée`,
      retry: (amount: string) => `Nouvelle tentative : ${amount}`, retryDetail: (error: string, attempt: number, when: string) => `Erreur temporaire (${error}) ; tentative ${attempt} après ${when}`,
      blocked: (amount: string) => `Bloqué : ${amount}`, blockedDetail: (error: string) => `Le canal requiert une personne (${error})`, noErrorCode: 'aucun code d’erreur',
    },
    /** Шаг 49 [Р-190], находка 9 ревью: запись подтверждена только нашей записью у канала (eBay в бою без Browse) */
    ownRecordConfirmation: 'confirmé par la mise à jour que nous avons envoyée, pas par la lecture du prix en ligne',
    writeStatus: {
      // Шаг 64 (проход консоли): удержанное тенью — словами, а не кодом SHADOW_HELD
      SHADOW_HELD: 'retenu par le mode fantôme (non envoyé)',
      PENDING: 'en file d’attente', DISPATCHED: 'envoyé, en attente du canal', ACCEPTED: 'accepté par le canal', APPLIED: 'appliqué par le canal', FAILED: 'erreur temporaire du canal',
      SUPERSEDED: 'remplacé par un prix plus récent', DISCARDED_STALE: 'non envoyé', BUDGET_EXHAUSTED: 'budget de modifications épuisé', NOT_APPLIED: 'non appliqué par le canal', BLOCKED: 'bloqué',
    },
    lastChange: {
      none: 'Aucun changement par le service', noneDetail: 'Le prix actuel tel que lu sur le canal',
      applied: (when: string) => `Appliqué par le canal : ${when}`, acceptedOnly: (when: string) => `Accepté par le canal, application non confirmée : ${when}`,
    },
    nextCheck: { label: 'Aucune donnée', detail: 'Le calendrier des contrôles n’est pas enregistré' },
    onboarding: {
      title: 'Configuration',
      // Шаг 96 (решение по варианту шага 95, В22): путь, который ждёт только решения владельца, — одной строкой; следующий шаг — карточкой на Shadow mode
      collapsed: (n: number, total: number, step: string, progress: string) => `Configuration : étape ${n} sur ${total} — ${step} (${progress}) attend votre décision ci-dessous.`,
      showChecklist: 'Afficher la liste', hideChecklist: 'Masquer la liste',
      next: { title: 'Étape suivante', todo: { TENANT: 'créer un espace de travail', CHANNEL: 'connecter un compte de canal', STOCK_SOURCE: 'connecter une source de stock (fichier ou Inbound API)', STOCK_SYNC: 'activer la synchronisation du stock', COSTS: 'importer les coûts unitaires', BOUNDS: 'définir les prix minimum et maximum', STRATEGY: 'choisir une stratégie', ENABLE: 'activer la tarification automatique' }, yourDecision: 'En attente de votre décision', stockOff: 'La synchronisation du stock est désactivée pour l’instant — nous ne modifions que les prix.', open: 'Ouvrir Canaux' },
      intro: 'Un parcours guidé plutôt qu’un ensemble d’écrans : canal → coûts → limites → stratégie → activation. Chaque étape aboutit à un état vérifiable ; l’avancement est enregistré en base de données, et le parcours reprend là où il s’est arrêté.',
      demoIntro: 'Espace de travail de démonstration : les données sont synthétiques, le parcours est réel — les mêmes écrans, le même moteur, les mêmes décisions avec leurs explications.',
      introStock: 'Un parcours guidé : canal → source de stock → synchronisation. Chaque étape aboutit à un état vérifiable ; l’avancement est enregistré en base de données, et le parcours reprend là où vous vous êtes arrêté.',
      steps: {
        TENANT: 'Espace de travail créé', CHANNEL: 'Canal connecté', STOCK_SOURCE: 'Source de stock connectée', STOCK_SYNC: 'Synchronisation du stock activée',
        COSTS: 'Coûts unitaires importés', BOUNDS: 'Limites définies', STRATEGY: 'Stratégie choisie', ENABLE: 'Tarification automatique activée',
      },
      // Р-152: два пути. Path of stock only needs no costs, bounds or strategies — Р-131 is about repricing
      paths: {
        title: 'Que doit faire le service pour vous en premier ?',
        STOCK: { title: 'Stock', detail: 'Synchronisez le stock de chaque canal à partir d’une seule source : un fichier ou votre système d’entrepôt via l’Inbound API. Ni coûts, ni limites, ni tarification nécessaires.' },
        STOCK_AND_PRICING: { title: 'Stock + tarification automatique', detail: 'D’abord le stock ; ensuite les coûts unitaires, les limites et une stratégie — et le service gère aussi vos prix.' },
        choose: 'Choisir ce parcours', selected: 'Votre parcours', included: 'Inclus dans votre parcours',
        awaitingNote: 'Connecté ; un compte du canal attend encore un accès — voir Canaux ci-dessous.',
        chosen: (path: string) => `Parcours : ${path}. Il peut être changé à tout moment ; ce qui est fait reste fait.`,
        addPricing: 'Ajouter la tarification automatique',
      },
      stepHints: {
        TENANT: 'L’espace de travail existe ; les membres le rejoignent sur invitation.',
        STOCK_SOURCE: 'D’où vient le stock : un fichier que vous téléversez, ou votre système d’entrepôt qui envoie vers l’Inbound API. La source est connectée dès qu’elle a fourni au moins un chiffre de stock.',
        // Шаг 87 [Р-214]: подсказка верна в любом профиле рынка — ловушки называет экран остатков по аккаунтам, а не перечень каналов здесь
        STOCK_SYNC: 'La quantité publiée est le stock commun moins une réserve par canal. Lorsqu’une même valeur de stock d’un canal couvre plusieurs sites — par exemple une seule valeur pour toute une région Amazon —, c’est indiqué avant tout envoi de stock.',
        CHANNEL: 'Un canal compte comme connecté lorsqu’un compte avec accès existe. Un compte sans accès indique ce qui manque.',
        COSTS: 'La tarification automatique ne démarre pas sans coûts unitaires déclarés ET sans la commission du canal (taux et part fixe) : sans la commission, le plancher de marge ne peut pas être calculé. Cette étape ne peut pas être ignorée — seul l’ensemble des offres peut être réduit.',
        BOUNDS: 'Chaque offre a besoin d’un plancher et d’un plafond.',
        STRATEGY: 'La stratégie est prévisualisée sur toutes les offres choisies avant d’être enregistrée.',
        ENABLE: 'L’activation s’exécute en opération groupée ; les offres qui n’ont pas pu être activées sont listées une par une avec la raison.',
      },
      progress: (done: number, total: number) => `${done} sur ${total}`,
      done: 'terminé', pending: 'en attente', current: 'étape en cours',
      resumeAt: (step: string) => `Reprendre à : ${step}`,
      completed: 'La configuration est terminée : le moteur tourne pour les offres choisies.',
      narrow: 'Réduire aux offres avec coûts unitaires',
      narrowHint: (withCost: number, total: number) => `${withCost} offres sur ${total} ont des coûts unitaires. La réduction poursuit le parcours avec celles-ci ; les autres restent désactivées jusqu’à l’import de leurs coûts.`,
      narrowed: (n: number) => `Le parcours est réduit à ${n} offres.`,
      widen: 'Annuler la réduction',
      enable: (n: number) => `Activer la tarification automatique pour ${n} offres`,
      goTo: { CHANNEL: 'Voir les canaux', STOCK_SOURCE: 'Aller au stock', STOCK_SYNC: 'Aller au stock', COSTS: 'Aller à l’import', BOUNDS: 'Aller aux limites', STRATEGY: 'Aller aux stratégies', ENABLE: 'Aller aux offres' },
      noRight: 'Réduire l’ensemble des offres est réservé à qui peut gérer la tarification.',
      noRightEnable: 'Votre rôle peut suivre le parcours de configuration, mais pas activer la tarification automatique.',
      result: {
        title: 'Résultat de l’activation',
        enabled: (enabled: number, already: number) => `Activées : ${enabled}${already > 0 ? ` ; déjà en cours : ${already}` : ''}.`,
        skipped: (n: number) => `Non activées : ${n}. Chacune reste désactivée jusqu’à ce que sa raison soit résolue :`,
        more: (n: number) => `…et ${n} autres pour les mêmes raisons.`,
        dismiss: 'Masquer le résultat',
      },
      channels: {
        title: 'Canaux',
        none: 'Aucun canal connecté pour l’instant.',
        status: {
          ACTIVE: 'connecté', REAUTH_REQUIRED: 'nouvelle autorisation requise', REVOKED: 'accès révoqué', DISCONNECTED: 'déconnecté',
          AWAITING_ACCESS: 'en attente d’accès',
        },
        awaitingHint: 'Le compte existe, mais ce qui est listé ci-dessous manque. D’ici là, rien n’est lu sur le canal ni envoyé vers lui — ce n’est ni une erreur ni un vide, c’est l’état actuel des choses.',
        blockers: {
          PARTNER_REGISTRATION: 'Inscription comme partenaire technologique auprès du canal',
          DEVELOPER_KEYS: 'Clés de développeur du canal',
          NOTIFICATION_QUEUE: 'File de notifications en direct du canal',
          SELLER_AUTHORIZATION: 'Autorisation du vendeur dans le compte du canal',
        },
      },
      empty: {
        stock: 'Pas encore de stock. Connectez une source — un fichier ou l’Inbound API — et les chiffres apparaîtront ici.',
        products: 'Pas encore d’offres. Elles apparaissent dès qu’un canal avec accès est connecté et que ses offres ont été lues.',
        bounds: 'Pas encore de limites : il n’y a aucune offre pour laquelle les définir.',
        strategies: 'Pas encore de stratégies ni d’offres auxquelles en attribuer une.',
        startHere: 'Commencer la configuration',
      },
    },
    stock: {
      title: 'Stocks',
      /** Шаг R7: источника остатков нет — вместо чисел превью и сравнения с каналом */
      noData: 'Pas encore de données de stock',
      intro: 'Chaque canal reçoit votre stock commun moins sa réserve ; le stock ne nous appartient jamais. Il vient de votre source : les chiffres ci-dessous sont par produit, et ce qui a été envoyé à chaque canal et ce que le canal a confirmé sont affichés côte à côte.',
      summary: (s: { products: number; withStock: number; synced: number; pendingWrites: number; diverged: number; openReservations: number }) =>
        `Produits ${s.products} : avec stock ${s.withStock} ; offres synchronisées ${s.synced} ; mises à jour en cours d’envoi ${s.pendingWrites} ; notre chiffre diffère de celui de la boutique ${s.diverged} ; réservations ouvertes ${s.openReservations}.`,
      columns: { product: 'Produit', onHand: 'En stock', reserved: 'Réservé', available: 'Disponible', channels: 'Canaux' },
      // Шаг 69 (K8): поиск по названию или SKU и фильтр «с резервациями»
      filter: {
        searchLabel: 'Trouver un produit', search: 'Rechercher par nom ou SKU', withReservations: 'Seulement les produits avec réservations', apply: 'Rechercher', reset: 'Tout afficher',
        // Шаг 159 (#26): канал предложения, «требует внимания», порядок
        channelLabel: 'Canal', allChannels: 'Tous les canaux', attention: 'Demande de l’attention', attentionCaption: 'Écart, stock sous le minimum de publication ou stock géré par le canal.', sortLabel: 'Trier par', sorts: { AVAILABLE: 'Disponible', RESERVED: 'Réservé', TO_PUBLISH: 'À publier' }, sortHint: { noChannel: 'Choisissez un canal pour trier par « À publier ».', withChannel: 'Les produits sans un seul nombre à publier sur ce canal viennent à la fin.' },
        matched: (n: number, total: number) => `${n} produits sur ${total} correspondent.`,
        none: 'Aucun produit ne correspond à la recherche ou au filtre.',
      },
      channel: {
        states: { off: 'synchro désactivée', awaiting: 'confirmation requise', diverged: 'écart', shadow: 'retenu par le mode fantôme', synced: 'synchronisé', sending: 'en attente de confirmation', idle: 'rien d’envoyé', unknown: 'aucun chiffre de stock' },
        published: (n: number) => `à publier : ${n}`,
        sent: (n: number, status: string, when: string) => `envoyé ${n} (${status}, ${when})`,
        notSent: 'rien d’envoyé pour l’instant',
        heldInShadow: (n: number, when: string) => `retenu par le mode fantôme : ${n} serait envoyé (${when}) — rien n’a été envoyé`,
        confirmed: (n: number, when: string) => `confirmé par le canal : ${n} (${when})`,
        notConfirmed: 'le canal n’a pas encore confirmé',
        off: 'synchronisation désactivée',
        awaitingAck: 'en attente de votre confirmation de l’effet de bord',
        shared: (marketplaces: string) => `une seule valeur pour : ${marketplaces}`,
        managedByChannel: (channel: string, marketplace: string, n: number, when: string) => `géré par ${channel} · ${marketplace} : ${n} (${when}) — affiché seulement, nous ne le modifions jamais`,
        // Шаг 96.1: строка — коротко; что значит состояние и на какой момент — один раз над таблицей
        toPublish: (n: number) => `${n} à publier`,
        // Шаг 223: источник остатков о товаре ничего не прислал — это не ноль, и в канал не уходит ничего
        noFigure: 'aucun chiffre de votre source de stock — rien n’est envoyé',
        // Шаг 138 (INV-01): к публикации — с расчётом; источник каждой удержанной штуки на строке
        toPublishCalc: (x: { published: number; available: number; buffer: number; afterBuffer: number; cap: number | null; min: number | null }) => `${x.published} à publier = ${x.available} disponibles − réserve ${x.buffer}${x.cap !== null ? `, plafonné au maximum publié ${x.cap}` : ''}${x.min !== null ? ` = ${x.afterBuffer}, sous le minimum pour publier ${x.min}` : ''}`,
        channelShows: (n: number) => `le canal affiche ${n}`,
        managedShort: (channel: string, marketplace: string, n: number) => `${channel} · ${marketplace} — ${n}, géré par ${channel}`,
        asOf: (when: string) => `Chiffres du canal : ${when}.`,
        legend: {
          shadow: 'Retenu par le mode fantôme — le nombre à publier est calculé, mais rien n’est envoyé à la boutique ; le canal ne l’a donc pas confirmé.',
          synced: 'Synchronisé — le canal a confirmé le nombre que nous avons envoyé.',
          sending: 'En attente de confirmation — le nombre a été envoyé, le canal ne l’a pas encore confirmé.',
          idle: 'Rien d’envoyé — le nombre à publier est calculé, aucune mise à jour n’a été envoyée.',
          diverged: 'Écart — la dernière mise à jour s’est terminée par une erreur ou le canal affiche un autre nombre ; la ligne sous le produit précise lequel.',
          awaiting: 'Confirmation requise — la synchronisation démarre dès que vous confirmez l’effet de bord du canal, sous le tableau.',
          unknown: 'Aucun chiffre de stock — votre source n’a donné aucun chiffre pour ce produit, rien n’est donc envoyé au canal.',
          off: 'Synchro désactivée — rien n’est envoyé à ce canal.',
          managed: 'Géré par le canal (par exemple Amazon FBA) — affiché seulement, nous ne le modifions jamais.',
        },
        diverged: (status: string, when: string) => `La dernière mise à jour du stock s’est terminée ainsi : ${status} (${when}) — le canal affiche autre chose`,
      },
      // Р-153: the traps are named BEFORE the first write, from the channel capability, not discovered afterwards
      traps: {
        title: 'Avant tout envoi de stock',
        // шаг 94: суть ловушки в одну-две строки — плашка; полный текст ниже — по раскрытию
        summary: {
          AMAZON: 'Une seule valeur de stock par SKU pour toute la région Amazon — pas seulement ce site. L’activation nécessite votre confirmation.',
          AMAZON_NA: 'Une seule valeur de stock par SKU pour toute la région Amazon Amérique du Nord. L’activation nécessite votre confirmation.',
          KAUFLAND: 'Une seule valeur de stock pour tous les sites d’un même identifiant d’offre Kaufland.',
          WALMART: 'Une seule valeur de stock par SKU, envoyée au nœud d’expédition par défaut du compte.',
          generic: 'Sur ce canal, une mise à jour du stock va plus loin qu’une mise à jour du prix — vérifiez-le avant d’activer.',
        },
        AMAZON: 'Amazon : le stock MFN est UNE SEULE valeur par SKU pour toute la région. La définir pour amazon.de modifie aussi amazon.fr, .it, .es — même si vous ne travaillez qu’avec un seul site. L’activation nécessite votre confirmation.',
        KAUFLAND: 'Kaufland : le stock est partagé par tous les sites d’un même identifiant d’offre Kaufland. Une seule valeur pour de et at ; l’ordre dans lequel les sites l’appliquent n’est pas garanti.',
        // Шаг 64: у amazon.com регион — Северная Америка; текст про amazon.fr, .it, .es продавцу из США неверен (A-16 открыт)
        AMAZON_NA: 'Amazon : nous traitons le stock MFN comme UNE SEULE valeur par SKU pour toute la région Amazon du compte — pour amazon.com, c’est l’Amérique du Nord. Une mise à jour du stock pour amazon.com peut aussi modifier le stock de vos autres sites nord-américains : Amazon n’a pas encore confirmé la portée, nous retenons donc la plus large. L’activation nécessite votre confirmation.',
        // Шаг 89: у Walmart область цены и остатка одна (аккаунт + витрина + SKU); неизвестное — склады продавца (W-04)
        WALMART: 'Walmart : nous envoyons UNE SEULE valeur de stock par SKU à walmart.com — au nœud d’expédition par défaut du compte. Si vous expédiez depuis plusieurs nœuds d’expédition Walmart, Walmart n’a pas confirmé comment cette valeur s’y applique — vérifiez-le avant d’activer.',
        generic: (channel: string) => `${channel} : une mise à jour du stock va plus loin qu’une mise à jour du prix — vérifiez-le avant d’activer.`,
      },
      sources: {
        title: 'Sources',
        none: 'Aucune source pour l’instant.',
        /** Шаг R6c: действие карточки «Next step» на самом Inventory — раскрыть раздел источников на этой странице */
        jump: 'Aller aux sources',
        modes: { INTERNAL_POOL: 'Import de fichier (stock interne)', INBOUND_API: 'Inbound API (votre système d’entrepôt envoie)' },
        products: (n: number) => `${n} produits avec chiffres`,
        lastFigure: (age: string) => `Dernier chiffre de stock : ${age}`, noFigures: 'Pas encore de chiffres',
        create: 'Ajouter une source',
        name: 'Nom',
        nameCaption: 'Votre propre nom pour cette source, par exemple l’entrepôt.',
        mode: 'Mode d’arrivée du stock',
        keyOnce: 'Clé API — affichée UNE SEULE FOIS. Copiez-la maintenant : le service n’en conserve que l’empreinte.',
        keyHint: (origin: string) => `POST ${origin}/inbound/v1/stock avec l’en-tête Authorization: Bearer <clé> et le corps {"rows":[{"sku":"…","quantity":12,"asOf":"2026-09-23T10:00:00Z"}]}. Une valeur dont l’asOf est antérieur à celui déjà connu n’est pas appliquée.`,
        keyPresent: 'clé émise',
      },
      importFile: {
        chooseFile: 'Choisissez votre fichier de stock (CSV ou XLSX)',
        source: 'Source', sourceCaption: 'La source d’import de fichier qui reçoit l’inventaire.', file: 'Fichier',
        title: 'Fichier de stock',
        // Шаг 96.2 (решение шага 87, Р-214): в профиле us о немецких заголовках не говорим — только в профилях eu и global
        hint: 'Deux colonnes : SKU et quantité (en-têtes en anglais). Le fichier devient un inventaire du stock interne : chaque produit listé reçoit exactement le chiffre indiqué.',
        hintBilingual: 'Deux colonnes : SKU et quantité (en-têtes en allemand ou en anglais). Le fichier devient un inventaire du stock interne : chaque produit listé reçoit exactement le chiffre indiqué.',
        choose: 'Choisir un fichier',
        submit: 'Importer le stock',
        created: 'Le fichier de stock est appliqué en arrière-plan. Vous pouvez quitter cette page.',
        enableCreated: 'La synchronisation est activée en arrière-plan : les offres sont préparées et les premières quantités calculées. Vous pouvez quitter cette page.',
        result: (r: { matched: number; changed: number; unmatched: number; writes: number }) => `Lignes associées : ${r.matched} ; produits modifiés : ${r.changed} ; lignes non associées : ${r.unmatched} ; mises à jour du stock à envoyer : ${r.writes}.`,
        unmatched: { UNKNOWN_SKU: 'SKU inconnu', BAD_QUANTITY: 'la quantité n’est pas un nombre entier positif ou nul', DUPLICATE_SKU: 'SKU listé deux fois', EMPTY_SKU: 'SKU vide', AMBIGUOUS_SKU: 'le SKU correspond à deux produits — il n’est pas deviné' },
      },
      enable: {
        // Шаг 160 (#26): превью синхронизации до включения
        previewTitle: 'Avec ces réglages', previewSummary: (n: number, pieces: number, zero: number) => `Sur cette page : ${n} ${n === 1 ? 'produit publierait' : 'produits publieraient'} ${pieces} ${pieces === 1 ? 'pièce' : 'pièces'}${zero > 0 ? ` ; ${zero} ${zero === 1 ? 'afficherait' : 'afficheraient'} 0 (sous le minimum de publication)` : ''}.`,
        title: 'Synchronisation',
        // шаг 94: подпись короткая, пояснение — под полем, а не в скобках подписи
        buffer: 'Réserve par canal', bufferCaption: 'Pièces non publiées sur chaque canal. S’applique au compte que vous activez ci-dessous ; la réserve en vigueur figure sur chaque ligne ci-dessus.',
        maxQuantity: 'Maximum publié', maxQuantityCaption: 'Laissez vide pour ne pas plafonner.',
        minToList: 'Minimum pour publier', minToListCaption: 'En dessous de ce nombre, l’offre est publiée avec 0.',
        acknowledgeCaption: 'Sans votre confirmation, la synchronisation de ce compte ne démarre pas.',
        acknowledge: 'Je comprends l’effet de bord de ce canal et le confirme',
        // Шаг 96 (А8): галочка называет саму нагрузку канала, а не «нагрузку»
        acknowledgeOf: {
          AMAZON: 'Je comprends : UN SEUL chiffre de stock couvrira tous les sites Amazon en Europe',
          AMAZON_NA: 'Je comprends : UN SEUL chiffre de stock couvrira tout Amazon Amérique du Nord',
        } as Record<string, string | undefined>,
        submit: 'Activer la synchronisation',
        // Находка шага 44: при ждущем подтверждении заголовок не говорит «включено» — синхронизация этих единиц ещё не идёт
        done: (r: { scopes: number; created: number; awaitingAck: number; writes: number }) => r.awaitingAck > 0
          ? `La synchronisation ne tourne PAS encore pour ${r.awaitingAck} offres sur ${r.scopes} : elles attendent votre confirmation de l’effet de bord (${r.created} nouvelles, mises à jour du stock à envoyer : ${r.writes}).`
          : `Synchronisation activée pour ${r.scopes} offres (${r.created} nouvelles). Mises à jour du stock à envoyer : ${r.writes}.`,
        // Шаг 223: по товару без числа источника остатков в канал не уходит ничего — итог включения называет, сколько таких
        doneWithoutFigure: (n: number) => `Rien n’est envoyé pour ${n} d’entre elles : votre source de stock n’a pas de chiffre.`,
        // Шаг 223: без источника остатков и по товару без числа источника в канал не отправляется ничего
        noSource: 'Ajoutez d’abord une source de stock : sans elle, il n’y a aucun chiffre à envoyer.',
        previewWithoutFigure: (n: number) => `${n} ${n === 1 ? 'produit n’a' : 'produits n’ont'} aucun chiffre de votre source de stock : rien n’est envoyé pour ${n === 1 ? 'lui' : 'eux'}.`,
        noOffers: 'Ce compte n’a aucune offre dont nous gérons le stock.',
        // Шаг 60 [Р-202]: запись количества выключена до подтверждения владельца на экране подключений
        notConfirmed: (otherToolManagesStock: boolean): string => otherToolManagesStock
          ? 'Les mises à jour du stock vers ce canal sont désactivées : vous nous avez indiqué sur l’écran Comptes des canaux qu’un autre outil met à jour le stock ici, et deux outils qui envoient du stock s’écrasent mutuellement. Désactivez d’abord cet outil et modifiez la réponse sur cet écran.'
          : 'Les mises à jour du stock vers ce canal sont désactivées : le propriétaire ou un gestionnaire n’a pas encore confirmé sur l’écran Comptes des canaux qu’aucun autre outil ne gère le stock ici. Répondez à la question sur cet écran et confirmez ; activez ensuite la synchronisation.',
      },
      divergences: {
        title: 'Écarts : nous vs canal',
        none: 'Aucun écart : chaque dernière mise à jour du stock a été confirmée par son canal.',
        // Шаг 158 (#26): пустое состояние — что цифры сходятся, и на какой момент канал прочитан
        agree: 'Nos chiffres et ceux du canal concordent.',
        row: (sent: number, confirmed: string, status: string, when: string) => `envoyé ${sent}, confirmé par le canal ${confirmed} ; dernière mise à jour : ${status} (${when})`,
        cannot: 'Entre deux mises à jour du stock, le canal n’est pas lu : une baisse due à une commande côté canal ne devient visible qu’à la mise à jour suivante. Cet écran montre ce que le canal a confirmé, pas ce qu’il affiche en ce moment.',
      },
      // Шаг 59 [Р-199]: возвраты — на полку ставит человек; у источника Inbound API — только сведения [Р-6]
      returns: {
        title: 'Retours',
        intro: 'Un retour signalé par le canal n’est pas ajouté automatiquement au stock : la marchandise peut revenir abîmée. Pour le stock interne, vous décidez si elle retourne en rayon ; pour une source Inbound API, votre système tient le stock et enverra lui-même le nouveau chiffre.',
        none: 'Aucun retour.',
        pendingCount: (n: number): string => (n === 0 ? 'Aucun retour en attente de décision.' : `${n} ${n === 1 ? 'retour' : 'retours'} en attente de votre décision.`),
        status: { PENDING: 'en attente de décision', ACCEPTED: 'remis en stock', DISMISSED: 'non remis en stock', INFO_ONLY: 'pour information seulement' },
        awaiting: (n: number, when: string) => `${n} ${n === 1 ? 'pièce retournée' : 'pièces retournées'} (${when}) — en attente de votre décision ; le stock reste inchangé d’ici là.`,
        infoOnly: (n: number, when: string) => `${n} ${n === 1 ? 'pièce retournée' : 'pièces retournées'} (${when}) — pour information seulement : le stock est tenu par votre système, qui enverra le nouveau chiffre.`,
        accepted: (n: number, when: string) => `${n} ${n === 1 ? 'pièce remise' : 'pièces remises'} en stock (${when}).`,
        dismissed: (n: number, when: string) => `non remis en stock (${when}) ; stock inchangé (${n} ${n === 1 ? 'pièce retournée' : 'pièces retournées'}).`,
        accept: 'Remettre en stock',
        dismiss: 'Ne pas remettre en stock',
        note: 'Note (facultative)',
        decided: (accepted: boolean): string => (accepted ? 'Le retour a été remis en stock ; les quantités des canaux sont recalculées.' : 'Le retour n’a pas été remis en stock.'),
        notPending: 'Ce retour a déjà été traité — la liste a été rechargée.',
        notFound: 'Ce retour est introuvable.',
      },
      noRight: 'Votre rôle peut consulter le stock, mais pas modifier les sources ni la synchronisation.',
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
      subject: (tenant: string) => `TMPrice : vous êtes invité en tant que propriétaire de ${tenant}`,
      intro: (tenant: string) => `Votre espace de travail « ${tenant} » a été créé dans TMPrice.`,
      roleLine: 'Vous êtes invité en tant que PROPRIÉTAIRE : vous décidez qui d’autre obtient l’accès et ce que le moteur a le droit de faire.',
      acceptLine: (url: string) => `Acceptez l’invitation : ${url}`,
      expiresLine: (when: string) => `L’invitation est valable jusqu’à ${when}. Passé ce délai, demandez-nous-en une nouvelle.`,
      nextLine: 'Après l’acceptation, vous êtes guidé pas à pas : canal, coût unitaire, limites, stratégie, mise en marche du moteur. Rien ne modifie les prix tant que vous ne l’avez pas mis en marche vous-même.',
      signature: 'TMPrice',
    },
    /**
     * Шаг 41 [Р-169…Р-171]: теневой режим. Тексты написаны для продавца, который каналу пока не верит: они говорят, что
     * произошло БЫ, и ни слова о том, сколько бы он заработал — этого мы не знаем.
     */
    connections: {
      /** Шаг 103 [Р-228]: стратегия по умолчанию для новых предложений аккаунта */
      defaultStrategy: {
        title: 'Stratégie par défaut pour les nouvelles offres',
        line: (name: string) => `Stratégie par défaut pour les nouvelles offres : ${name}`,
        none: 'Aucune — attribuer manuellement', unnamed: 'une stratégie sans nom', someone: 'un membre de cet espace de travail',
        setBy: (who: string, when: string) => `définie par ${who}, ${when}`,
        hint: 'Les nouvelles offres trouvées sur ce compte du canal reçoivent cette stratégie, comme si vous cliquiez sur Attribuer. Les prix ne bougent pas d’eux-mêmes : le repricing d’une nouvelle offre reste désactivé jusqu’à ce que vous l’activiez, et il lui faut un coût unitaire et des limites. Un changement ne concerne que les offres trouvées plus tard.',
        save: 'Enregistrer par défaut',
        choose: 'Choisir la stratégie par défaut',
        unavailable: (needs: string) => `indisponible sur ce canal : il faut ${needs}`,
        assigned: (n: number) => (n === 1 ? 'Attribuée à 1 nouvelle offre jusqu’ici' : `Attribuée à ${n} nouvelles offres jusqu’ici`),
        notAssigned: (n: number, reason: string) => `non attribuée à ${n} : ${reason}`,
        reasons: {
          CHANNEL_PRICING: 'le canal fixe lui-même le prix de l’offre', NOT_WRITABLE: 'nous ne pouvons pas envoyer de prix à l’annonce eBay (enchère ou non migrée)',
          STRATEGY_UNAVAILABLE: 'la stratégie n’est plus disponible sur ce canal',
        },
        saved: (name: string) => `Enregistré. Les nouvelles offres de ce compte du canal recevront : ${name}.`,
        errors: {
          unavailable: (needs: string) => `Cette stratégie ne peut pas être celle par défaut sur ce canal : il lui faut ${needs}.`,
          versionNotActive: 'Cette stratégie n’a pas de version active.', disconnected: 'Ce compte du canal est déconnecté.',
          notFound: 'La stratégie ou le compte du canal est introuvable.', noRight: 'Seul le propriétaire ou un gestionnaire peut changer la stratégie par défaut.',
        },
      },
      noChannels: 'Aucun compte du canal pour l’instant, et la connexion des canaux n’est pas encore configurée sur ce serveur — l’équipe de la plateforme l’active.',
      title: 'Comptes des canaux',
      intro: 'Vous connectez un canal vous-même : le bouton ouvre la page de consentement du canal, vous y autorisez l’accès, et le canal vous renvoie ici. Une nouvelle connexion démarre en mode fantôme — le moteur fonctionne entièrement et n’envoie rien à votre boutique.',
      noRight: 'Seul le propriétaire ou un gestionnaire de l’espace de travail peut connecter des comptes des canaux.',
      tokenNote: 'Nous conservons l’accès au canal chiffré et ne l’affichons jamais — ni ici, ni dans les e-mails, ni dans les journaux. Vous pouvez le retirer à tout moment sur le canal lui-même ; nous le remarquons et vous prévenons.',
      /** Шаг 49 [Р-190, E-21]: что мы на eBay в бою пока не видим — у каждого аккаунта eBay, словами */
      /** Шаг 60 [Р-202]: внешние писатели канала — вопрос при подключении, запись количества по подтверждению владельца, внешние правки */
      otherTools: {
        // Шаг 96 (Б15): неотвеченный вопрос держит путь подключения
        answerToFinish: 'Répondez pour terminer la configuration',
        question: 'Un autre outil met-il à jour le stock ou les prix sur ce canal ?',
        unanswered: 'Pas encore de réponse.',
        current: (answer: string) => `Votre réponse : ${answer}.`,
        answers: { NONE: 'aucun autre outil', STOCK: 'un autre outil met à jour le stock', PRICES: 'un autre outil met à jour les prix', STOCK_AND_PRICES: 'un autre outil met à jour le stock et les prix' } as Record<'NONE' | 'STOCK' | 'PRICES' | 'STOCK_AND_PRICES', string>,
        options: { NONE: 'Aucun autre outil', STOCK: 'Oui — le stock', PRICES: 'Oui — les prix', STOCK_AND_PRICES: 'Oui — le stock et les prix' } as Record<'NONE' | 'STOCK' | 'PRICES' | 'STOCK_AND_PRICES', string>,
        twoRepricers: 'Deux outils de tarification automatique sur un même canal ne sont pas autorisés : chacun réagirait aux prix de l’autre. Désactivez l’autre outil pour ce canal — ou tenez notre moteur à l’écart (laissez le compte en mode fantôme et n’activez pas la tarification automatique).',
        answered: 'Réponse enregistrée.',
      },
      quantityWrites: {
        off: 'Mises à jour du stock vers ce canal : désactivées — le propriétaire ou un gestionnaire doit confirmer qu’aucun autre outil ne gère le stock ici.',
        on: 'Mises à jour du stock vers ce canal : activées — confirmé par le propriétaire ou un gestionnaire.',
        answerFirst: 'Répondez d’abord à la question ci-dessus.',
        otherToolManagesStock: 'Un autre outil met à jour le stock sur ce canal : si nous envoyions aussi du stock, les deux s’écraseraient mutuellement. Les mises à jour du stock restent désactivées jusqu’à ce que cet outil soit désactivé et la réponse modifiée.',
        ownerOnly: 'Seul le propriétaire ou un gestionnaire peut confirmer les mises à jour du stock.',
        hint: (id: string) => `Pour confirmer qu’aucun autre outil ne gère le stock sur ce canal, saisissez l’identifiant du compte du canal : ${id}`,
        submit: 'Confirmer et autoriser les mises à jour du stock',
        confirmed: 'Confirmé : les mises à jour du stock vers ce canal sont autorisées. Activez la synchronisation sur l’écran Stocks.',
        revokeHint: (id: string) => `Pour révoquer, saisissez l’identifiant du compte du canal : ${id}`,
        // Шаг 94: пояснение под полем отзыва — что будет, а не подпись в три предложения
        revokeCaption: 'Un autre outil commence à gérer le stock ici ? Les mises à jour du stock s’arrêtent aussitôt, celles non envoyées sont abandonnées, et les réactiver exige une nouvelle confirmation.',
        revoke: 'Révoquer les mises à jour du stock',
        revoked: (scopes: number, writes: number, inFlight: number) => `Révoqué : les mises à jour du stock vers ce canal sont désactivées. Synchronisation désactivée pour ${scopes} ${scopes === 1 ? 'offre' : 'offres'}, ${writes} ${writes === 1 ? 'mise à jour du stock non envoyée abandonnée' : 'mises à jour du stock non envoyées abandonnées'}.${inFlight > 0 ? ` ${inFlight} ${inFlight === 1 ? 'mise à jour avait déjà été envoyée au canal avant la révocation : elle ne peut être ni rappelée ni retentée' : 'mises à jour avaient déjà été envoyées au canal avant la révocation : elles ne peuvent être ni rappelées ni retentées'}.` : ''}`,
      },
      /** Шаг 114: откуда данные аккаунта Amazon — уведомления за сутки или только опрос */
      dataSource: {
        notifications: (when: string, parts: string) => `Source des données : notifications d’Amazon, la dernière ${when} ; en 24 heures : ${parts}. La vérification après chaque mise à jour de prix et le parcours du catalogue continuent en parallèle.`,
        polling: 'Source des données : interrogations seulement — aucune notification d’Amazon ne nous est parvenue en 24 heures, et la synthèse concurrentielle n’a pas encore été lue. Le statut des offres vient de la vérification après chaque mise à jour de prix et du parcours du catalogue.',
        // Шаг 115 [Р-240]: опрос сводки — источник конкурентов; сколько лет самому давнему чтению
        polled: (minutes: number) => `Source des données : interrogations seulement — aucune notification d’Amazon ne nous est parvenue en 24 heures. Les offres de la concurrence pour le prix viennent de la synthèse concurrentielle d’Amazon, lue à tour de rôle : la lecture la plus ancienne date de ${minutes} min. Le statut des offres vient de la vérification après chaque mise à jour de prix et du parcours du catalogue.`,
        polledAlongside: (minutes: number) => ` La synthèse concurrentielle est aussi lue à tour de rôle : la lecture la plus ancienne date de ${minutes} min.`,
        parts: {
          offers: (n: number) => `${n} ${n === 1 ? 'changement' : 'changements'} de la concurrence`,
          status: (n: number) => `${n} ${n === 1 ? 'changement' : 'changements'} de statut des offres`,
          pricing: (n: number) => `${n} ${n === 1 ? 'alerte' : 'alertes'} de prix`,
        },
      },
      externalEdits: {
        count: (n: number) => `Modifications externes au cours des dernières 24 heures : ${n}`,
        note: 'Une modification externe est un prix ou une quantité de stock sur le canal que nous n’avons pas envoyé et qui diffère de notre cible : quelqu’un d’autre — un autre outil ou une modification manuelle — modifie ce canal.',
      },
      ebayLiveLimits: 'En mode réel, nous ne voyons pas encore sur eBay le prix vu par les acheteurs ni les modifications faites par d’autres programmes : nos mises à jour sont confirmées par l’enregistrement de l’offre, et le contrôle de la base de prix est limité.',
      connect: (channel: string) => `Connecter ${channel}`,
      connectAnother: (channel: string) => `Connecter un autre compte ${channel}`,
      reconnect: 'Renouveler l’accès',
      reconnectRevoked: 'Reconnecter',
      cancel: 'Annuler cette tentative de connexion',
      pending: (until: string) => `En attente de votre consentement sur la page du canal — jusqu’à ${until}.`,
      failed: (why: string) => `La dernière tentative n’a pas abouti : ${why}`,
      platformMissing: (what: string) => `Pas encore disponible : ${what}. Vous n’avez rien à faire — le bouton apparaîtra dès que ce sera en place.`,
      // Шаг 156 (#25): состояние настройки аккаунта — пилюлей в строке аккаунта
      setup: { complete: 'Configuration terminée', incomplete: (what: string) => `Configuration incomplète : ${what}`, missing: { RECONNECT: 'reconnecter', ACCESS: 'en attente d’accès', OTHER_TOOLS: 'répondez à la question sur les autres outils' } },
      states: {
        NOT_CONNECTED: 'non connecté',
        AWAITING_CONSENT: 'en attente de votre consentement',
        AWAITING_PLATFORM: 'en attente de l’accès de la plateforme',
        AWAITING_ACCESS: 'en attente d’accès',
        SHADOW: 'fantôme : connecté, rien n’est envoyé à votre boutique',
        LIVE: 'réel : les prix sont envoyés à votre boutique',
        REVOKED: 'accès retiré sur le canal',
      } as Record<string, string>,
      progress: {
        discovering: 'Recherche de vos offres sur le canal — les premières apparaissent ici en quelques minutes.',
        shadow: (offers: number, decisions: number) => `${offers} offres trouvées ; le mode fantôme a pris ${decisions} décisions au cours des dernières 24 heures.`,
        shadowWaiting: (offers: number) => `${offers} offres trouvées. Le mode fantôme commence à compter dès que les offres ont des coûts, des limites et une stratégie — continuez dans Configuration : sans coût déclaré, le moteur ne démarre pas, pas même en mode fantôme.`,
        live: (offers: number) => `${offers} offres trouvées sur le canal.`,
        unmanaged: (unmanaged: number, writable: number) => `Parmi elles, nous pouvons en mettre à jour ${writable} ; ${unmanaged === 1 ? '1 n’est pas ouverte' : `${unmanaged} ne sont pas ouvertes`} à nos mises à jour (pour eBay : annonces hors de l’Inventory API, que seul le propriétaire ou un gestionnaire peut migrer, ou enchères, qui ne sont jamais gérées).`,
        awaitingAccess: (what: string) => `Manquant : ${what}.`,
      },
      discovery: {
        // Шаг 57 (ревью шага 56, находка 5): честная граница — остаток текущего круга, пауза до нового (сутки после закрытия, плюс час
        // захода) и ещё один круг: листинг, появившийся позади курсора, текущий круг уже не увидит
        // Шаг 58 (ревью шага 56, находка 9): пояснение о старых листингах eBay — только у аккаунта eBay
        running: (h: number, hadCircle: boolean, ebay: boolean) => `Découverte du catalogue : le cycle en cours tourne depuis ${h < 1 ? 'moins d’une heure' : `${h} h`}${hadCircle ? '' : ' (le premier)'} — une offre que seul un cycle complet voit${ebay ? ' (anciennes annonces eBay)' : ''} apparaît en environ deux cycles et un jour ; la durée en heures s’affiche une fois un cycle terminé.`,
        completed: (h: number, at: string, boundH: number, ebay: boolean) => `Découverte du catalogue : le dernier cycle complet a duré ${h < 1 ? 'moins d’une heure' : `${h} h`}, terminé le ${at} — une offre que seul un cycle complet voit${ebay ? ' (anciennes annonces eBay)' : ''} apparaît en environ ${boundH} h (deux cycles et un jour), si le prochain cycle n’est pas plus long que le dernier.`,
      },
      // Шаг 117 (P0-16): источник каталога витрины — отчёт Amazon или поиск; поиск, упёршийся в предел, говорит это словами
      catalog: {
        incompletePill: 'peut-être incomplet',
        report: (store: string, n: number, when: string) => `${store} : le catalogue vient du rapport de catalogue d’Amazon — ${n} offres, lu ${when}.`,
        notFound: (n: number, skus: readonly string[], more: number) => ` Introuvables lors de la demande des détails à Amazon, donc absents du catalogue pour ce tour : ${n} — ${skus.join(', ')}${more > 0 ? ` et ${more} de plus` : ''}.`,
        search: (store: string, n: number | null, when: string, incomplete: boolean) => `${store} : Amazon ne nous a pas fourni son rapport de catalogue, le catalogue a donc été lu par la recherche, ${when}${n === null ? '' : ` ; Amazon compte ${n} offres`}${incomplete ? ' — la recherche s’arrête à 1,000 offres, le catalogue n’est donc peut-être visible qu’en partie' : ''}.`,
      },
      authorization: {
        revoked: 'L’accès a été retiré sur le canal : reconnectez le compte pour continuer.',
        external: 'L’accès est configuré par la plateforme, pas depuis cet écran.',
        obtained: (when: string) => `Accès accordé le ${when} ; pas encore vérifié.`,
        verified: (when: string, failures: number) => `Accès confirmé pour la dernière fois par le canal le ${when}${failures > 0 ? ` (${failures} vérifications échouées depuis)` : ''}.`,
      },
      marketplaces: {
        A1PA6795UKMFR9: 'amazon.de',
        ATVPDKIKX0DER: 'amazon.com',
        EBAY_DE: 'ebay.de',
        EBAY_US: 'ebay.com',
        WALMART_US: 'walmart.com',
      } as Record<string, string | undefined>,
      missing: {
        AMAZON_APPLICATION: 'notre application Amazon (SP-API) n’est pas encore enregistrée',
        EBAY_DEVELOPER_KEYS: 'nos clés de développeur eBay ne sont pas encore émises',
        WALMART_API_KEYS: 'nos clés API Walmart ne sont pas encore émises — d’ici là, Walmart fonctionne sur le simulateur',
        EBAY_ACCOUNT_DELETION_ENDPOINT: 'les notifications de suppression de compte eBay ne sont pas reçues pour cette région — eBay ne peut pas être connecté tant que notre adresse n’est pas enregistrée dans le portail développeur eBay',
      } as Record<string, string | undefined>,
      failures: {
        DENIED: 'vous avez refusé sur la page du canal',
        EXPIRED: 'le consentement est revenu trop tard — recommencez',
        EXCHANGE_REVOKED: 'le canal n’a pas accepté le code de consentement — recommencez',
        EXCHANGE_PLATFORM: 'le canal a refusé notre application — le problème vient de notre côté ; réessayez plus tard',
        EXCHANGE_TRANSIENT: 'le canal n’a pas répondu — recommencez dans quelques minutes',
        SELLER_TAKEN: 'ce compte du canal est déjà connecté ailleurs',
        MFA_REQUIRED: 'renouveler une connexion existante nécessite l’authentification à deux facteurs (2FA)',
        BAD_CALLBACK: 'le retour du canal ne correspondait pas à cette connexion — recommencez',
      } as Record<string, string | undefined>,
      errors: {
        badMarketplaces: 'Choisissez des sites d’une même région.',
        unavailable: 'Ce canal ne peut pas encore être connecté.',
        unknownState: 'Ce retour ne correspond à aucune connexion lancée depuis ce compte. Recommencez depuis cet écran.',
        loginWithoutConnect: 'Cet onglet du navigateur n’a pas lancé de connexion à Amazon. Ouvrez Canaux, choisissez « Connecter Amazon » et accordez l’accès dans Seller Central à partir de là.',
        loginRefused: 'Amazon a envoyé une adresse vers laquelle nous ne poursuivons pas : rien n’a été connecté. Recommencez depuis Canaux ; si cela se reproduit, prévenez l’équipe de la plateforme.',
        expired: 'Le consentement est revenu trop tard. Recommencez depuis cet écran.',
        alreadyDone: 'Cette connexion est déjà terminée.',
        denied: 'Vous avez refusé sur la page du canal. Rien n’a été connecté.',
        exchange: 'Le canal n’a pas confirmé le consentement. Rien n’a été connecté ; recommencez.',
        identityUnknown: 'eBay ne nous indique pas quel vendeur s’est connecté ; une deuxième connexion eBay pourrait donc être deux fois le même vendeur. La reconnexion d’eBay deviendra possible dès que nous pourrons identifier le vendeur.',
        sellerTaken: 'Ce compte du canal est déjà connecté — dans un autre espace de travail TMPrice ou comme autre compte du canal. Rien n’a été connecté ; contactez le support si c’est inattendu.',
        mfa: 'Renouveler l’accès d’une connexion existante nécessite l’authentification à deux facteurs (2FA). Reconnectez-vous avec celle-ci et recommencez.',
        connected: (reconnected: boolean): string => reconnected ? 'Accès renouvelé. Le compte fonctionne comme avant.' : 'Connecté. Le compte démarre en mode fantôme ; vos offres apparaissent en quelques minutes.',
        // Шаг 60 [Р-202]: ответ о других инструментах и подтверждение записи количества — каждый исход своим текстом
        badAnswer: 'Choisissez l’une des réponses.',
        accountNotFound: 'Ce compte du canal n’est pas connecté dans cet espace de travail TMPrice.',
        answerConflictConfirmed: 'Les mises à jour du stock vers ce canal sont déjà confirmées : si un autre outil mettait aussi à jour le stock ici, les deux s’écraseraient mutuellement. Cette réponse n’est pas acceptée.',
        notOwner: 'Seul le propriétaire ou un gestionnaire peut confirmer ou révoquer les mises à jour du stock vers un canal.',
        alreadyConfirmed: 'Les mises à jour du stock vers ce canal sont déjà confirmées.',
        notConfirmedToRevoke: 'Les mises à jour du stock vers ce canal ne sont pas confirmées : il n’y a rien à révoquer.',
        confirmationMismatch: 'Le texte saisi ne correspond pas à l’identifiant du compte du canal. Saisissez-le exactement tel qu’il est affiché.',
        answerFirst: 'Indiquez d’abord si un autre outil met à jour le stock ou les prix sur ce canal.',
        otherToolManagesStock: 'Vous nous avez indiqué qu’un autre outil met à jour le stock sur ce canal : nos mises à jour du stock écraseraient les siennes, et inversement. Les mises à jour du stock restent désactivées ; désactivez d’abord cet outil et modifiez votre réponse.',
      },
    },
    shadow: {
      /** Шаг 82: подпись графика в hero тени */
      chartToday: 'Aujourd’hui', chartPartialDay: 'journée partielle',
      /** Шаг 84: сводка экрана — списком «показатель — значение», оговорки — сноской под ним (смысл тот же, что у строк summary) */
      list: {
        period: 'Période', floorHeld: 'Prix arrivé exactement au plancher', floorHeldHint: 'le plancher a décidé, et sans lui le prix serait descendu plus bas',
        ceilingHeld: 'Prix arrivé exactement au plafond', times: (n: number) => `${n} fois`, held: 'Mises à jour retenues par le mode fantôme',
        heldSplit: (all: number, prices: number, stock: number) => `${all} — prix ${prices}, stock ${stock}`,
        budget: 'Aurait consommé le budget de modifications externe du canal', about: (n: number) => `environ ${n}`,
        budgetNote: 'Approximatif : la limite de journée du site n’est pas confirmée ; le budget ne peut donc pas être réparti par jour.',
        savings: 'Écarts de prix proposés retenus par votre plancher', savingsHolds: (events: number, offers: number) => `${events} ${events === 1 ? 'baisse bloquée' : 'baisses bloquées'}, ${offers} ${offers <= 1 ? 'offre' : 'offres'} — chaque baisse bloquée comptée une fois, quel que soit le nombre de vérifications`,
      },
      // Шаг 96 (аудит А1–А3): у каждой плитки — подпись, что значит число; «удержано» — цены, которые мы НЕ отправили в магазин
      stats: { changes: 'Le prix aurait changé', changesSub: 'fois où le prix aurait bougé', held: 'Retenu', heldOne: 'Aurait changé — retenu', heldOneSub: 'changements de prix que le mode fantôme n’a pas envoyés à votre boutique', heldOneDiffers: (n: number) => `${n} ${n === 1 ? 'décision de prix approuvée' : 'décisions de prix approuvées'} sur la même période`, heldSub: 'changements de prix que nous n’avons PAS envoyés à votre boutique', savings: 'Baisses de prix évitées par votre plancher', notForecast: 'pas un bénéfice réalisé',
        caption: (phrase: string) => `Chiffres ${phrase}. Cliquez sur un chiffre pour ouvrir la liste dont il est tiré.`,
        savingsSub: (events: number, offers: number) => `en écarts de prix proposés · ${events} ${events === 1 ? 'baisse bloquée' : 'baisses bloquées'} sur ${offers} ${offers <= 1 ? 'offre' : 'offres'} — pas un bénéfice réalisé` },
      // Шаг 96 (Б13, Б16, В21): копирование имени аккаунта, вид удержанного, сворачиваемые блоки
      kinds: { PRICE: 'prix', QUANTITY: 'stock' } as Record<string, string | undefined>,
      heldTableTitle: (n: number) => `Chaque changement retenu, un par un (${n})`,
      moreTitle: 'Bon à savoir',
      title: 'Mode fantôme',
      intro: 'Rien n’est envoyé à votre boutique : le moteur fonctionne entièrement, et chaque changement ci-dessous a été retenu. Données de la concurrence, contrôles, stratégie, limites et explication fonctionnent comme lorsque les prix sont envoyés.',
      modes: { SHADOW: 'fantôme (rien n’est envoyé à votre boutique)', LIVE: 'réel (les prix sont envoyés à votre boutique)' },
      changed: (from: string, when: string) => `changé le ${when} (auparavant : ${from})`,
      confirmationHint: (account: string) => `Pour commencer à envoyer les prix à votre boutique, saisissez exactement le nom du compte : ${account}`,
      period: (days: number) => `${days} derniers jours`,
      liveButton: 'Commencer à envoyer les prix',
      shadowButton: 'Revenir en mode fantôme',
      mfaHint: 'Une fois l’envoi activé, les prix sont réellement envoyés à votre boutique. Seul le propriétaire ou un gestionnaire peut l’activer, et cela nécessite l’authentification à deux facteurs (2FA) ; revenir en mode fantôme ne nécessite ni l’un ni l’autre.',
      none: 'Rien n’a été retenu sur cette période : soit le moteur n’a trouvé aucune raison de changer un prix, soit les offres ne sont pas encore activées.',
      quantity: (n: number) => `${n} pièces`,
      columns: { offer: 'Offre', value: 'Aurait été envoyé', when: 'Retenu le', why: 'Pourquoi ce prix', account: 'Compte du canal', mode: 'Mode', action: 'Envoi des prix' },
      errors: {
        live: 'L’envoi des prix est activé : les prochaines décisions de prix seront envoyées à votre boutique.',
        shadow: 'De retour en mode fantôme : plus rien n’est envoyé à votre boutique.',
        mfa: 'Commencer à envoyer les prix nécessite l’authentification à deux facteurs (2FA). Reconnectez-vous avec celle-ci et recommencez.',
        notOwner: 'Seul le propriétaire ou un gestionnaire peut commencer à envoyer les prix.',
        /** Шаг 89: обратно в тень — право владельца и менеджера */
        noShadowRight: 'Seul le propriétaire ou un gestionnaire peut remettre un compte en mode fantôme.',
        confirmation: 'Le texte saisi ne correspond pas au nom du compte. Saisissez-le exactement tel qu’il est affiché.',
        marketplacesInvisible: (list: string) => `L’envoi des prix ne peut pas être activé : ce compte ne mentionne aucun site que nous connaissons (${list || 'aucun indiqué'}). Connectez ses sites, sinon il reste en mode fantôme.`,
        /** Шаг 68 (K2): отказ перевода в бой — витрина словами, что не подтверждено и кто подтверждает */
        liveClosed: (storefront: string, property: string, where: string) => `L’envoi des prix vers ${storefront} ne peut pas être activé : un point n’est pas encore confirmé pour ce site — ${property.toLowerCase()}. ${where} D’ici là, le mode fantôme continue de fonctionner — vous voyez toujours ce que ferait le moteur, et rien n’est envoyé à votre boutique.`,
        liveClosedUnknown: 'L’envoi des prix ne peut pas être activé : nous ne pouvons pas confirmer ce que nous devons savoir sur les sites de ce compte — l’un d’eux n’est peut-être pas encore un site que nous prenons en charge. Le mode fantôme continue de fonctionner en attendant.',
        modeMismatch: 'Le compte est déjà dans ce mode — quelqu’un l’a changé pendant que cet écran était ouvert.',
        /** Шаг 119 (P0-09): эта среда не пишет в каналы ничего — база закрыта для боевых записей */
        liveWritesForbidden: 'L’envoi des prix ne peut pas être activé ici : cet environnement n’envoie jamais rien à un canal — les envois réels sont désactivés dans sa base de données. Les espaces de travail de démonstration font exception. Le mode fantôme continue de fonctionner.',
        boundsUnread: (count: number, offers: string, more: number) => `L’envoi des prix reste désactivé : ${count === 1 ? '1 offre active a' : `${count} offres actives ont`} des limites de prix minimum/maximum Amazon dont nous ne pouvons pas lire les valeurs : ${offers}${more > 0 ? ` et ${more} de plus` : ''}. Pour chacune, retirez les limites dans Seller Central ou désactivez la tarification automatique (Offres → Désactiver), puis réessayez. Rien n’a été modifié ; le mode fantôme continue de fonctionner.`,
      },
      noAccounts: 'Aucun compte du canal n’est encore connecté. Chaque nouveau compte du canal commence ici, en mode fantôme : vous voyez ce que ferait le moteur avant que quoi que ce soit ne soit envoyé à votre boutique.',
      noAccess: {
        AWAITING_ACCESS: 'Rien à activer pour l’instant : ce compte attend encore un accès. Ce qui manque est listé sous Comptes des canaux.',
        REVOKED: 'L’accès a été retiré sur le canal. Reconnectez le compte sous Comptes des canaux avant de commencer à envoyer les prix.',
      },
      volume: (offers: number, scopes: number) => `${offers} offres, dont ${scopes} avec le moteur activé`,
      properties: {
        title: 'Ce que nous vérifions encore sur vos boutiques',
        // Шаг 96 (А4): каждая строка — людскими словами; первой строкой — что от продавца ничего не нужно, если это так
        nothingNeeded: 'Vous n’avez rien à faire.',
        human: {
          DAY_BOUNDARY: 'À quelle heure commence la journée de la boutique — cela détermine à quel jour appartient un prix et quand la limite quotidienne de modifications est remise à zéro.',
          PRICE_TAX_BASIS: 'Si le prix de la boutique inclut la taxe.',
          QUANTITY_SCOPE: 'Si un même chiffre de stock couvre une seule boutique ou toute une région.',
        } as Record<string, string | undefined>,
        humanStatus: {
          CONFIRMED: 'Confirmé.',
          CONSERVATIVE: 'Pas encore confirmé — d’ici là, nous appliquons l’hypothèse prudente.',
          UNKNOWN: 'Encore inconnu — aucun prix n’est envoyé à cette boutique tant que ce n’est pas le cas.',
        } as Record<string, string | undefined>,
        humanCloses: {
          SHADOW_READ: 'Notre équipe le confirme à partir de la semaine d’essai.',
          FIRST_LIVE_WRITE: 'Le premier prix réellement envoyé à la boutique le confirme.',
          CHANNEL_SUPPORT: 'Seul le canal peut le confirmer ; la question lui a été posée.',
        } as Record<string, string | undefined>,
        unknownValue: 'inconnu',
        someProperty: 'une propriété',
        /** Шаг 68 (K2): значения ревизии витрин словами */
        valueWords: {
          'GROSS / VAT_INCLUDED': 'TTC, TVA incluse',
          'NET / SALES_TAX_EXCLUDED': 'HT, taxe de vente ajoutée au paiement',
          ACCOUNT_REGION_SKU: 'une valeur par SKU pour toute la région',
          ACCOUNT_MARKETPLACE_SKU: 'une valeur par SKU et par site',
          ACCOUNT_OFFER: 'une valeur par offre, partagée par tous les sites de l’offre',
        } as Record<string, string | undefined>,
        /** Кто подтверждает свойство — по способу закрытия из ревизии витрин */
        confirmWhere: {
          // Ревью шага 68, находка 2: ни автоматики, ни срока — подтверждение ставит команда платформы руками, и текст это говорит
          SHADOW_READ: 'Cela peut être confirmé à partir de ce que le canal affiche pendant le mode fantôme ; notre équipe le fait manuellement, et aucune date n’est encore fixée. Vous n’avez rien à faire — l’écran Mode fantôme l’indique dès que c’est confirmé.',
          FIRST_LIVE_WRITE: 'Cela ne peut être confirmé que par des prix réellement envoyés à votre boutique ; le mode fantôme ne peut donc pas le trancher, et aucune date n’est encore fixée.',
          CHANNEL_SUPPORT: 'Seul le canal peut le confirmer — par son support ou sa documentation ; la question est ouverte et aucune date de réponse n’est connue. Vous n’avez rien à faire — l’écran Mode fantôme l’indique dès que c’est confirmé.',
        } as Record<string, string | undefined>,
        confirmWhereUnknown: 'L’écran Mode fantôme indique comment cela sera confirmé.',
        /** Шаг 69 [Р-204]: граница суток — процесс недели тени, а не ожидание ответа канала */
        dayBoundaryProcess: 'Cela se règle généralement en une semaine de mode fantôme : après sept jours de décisions en mode fantôme, notre équipe vérifie vos données — pour un canal avec un budget quotidien de modifications, que le budget tiendrait sur n’importe quelle période de 24 heures, quelle que soit la limite de journée du canal — puis l’envoi des prix vers votre boutique peut être activé. Vous n’avez rien à faire.',
        names: {
          DAY_BOUNDARY: 'Limite de journée de l’historique des prix',
          PRICE_TAX_BASIS: 'Base fiscale du prix',
          QUANTITY_SCOPE: 'Portée d’une mise à jour du stock',
        } as Record<string, string | undefined>,
        statuses: {
          CONFIRMED: 'confirmé',
          CONSERVATIVE: 'valeur prudente, question ouverte',
          UNKNOWN: 'inconnu — aucun prix n’est envoyé à cette boutique tant que ce n’est pas le cas',
        } as Record<string, string | undefined>,
        closesBy: {
          SHADOW_READ: 'le mode fantôme le tranche : nous lisons réellement le canal et n’envoyons rien',
          FIRST_LIVE_WRITE: 'seul le premier prix réellement envoyé à la boutique le tranche : en mode fantôme, il n’y a pas de prix envoyé à comparer',
          CHANNEL_SUPPORT: 'seul le canal peut répondre — son support ou sa documentation',
        } as Record<string, string | undefined>,
        blocksLive: (list: string) => `L’envoi des prix ne peut pas encore être activé : il nous manque une information — ${list}. Le mode fantôme continue de fonctionner, et vous voyez toujours ce que ferait le moteur.`,
      },
      digest: {
        subject: (tenant: string) => `TMPrice : ce que le moteur aurait fait cette semaine (${tenant})`,
        intro: (tenant: string, accounts: number, zone: string) => `Votre espace de travail « ${tenant} » fait fonctionner ${accounts} ${accounts === 1 ? 'compte du canal' : 'comptes des canaux'} en mode fantôme : le moteur fonctionne entièrement et n’envoie rien à votre boutique. Voici ce qu’il aurait fait la semaine dernière (du lundi au dimanche, ${zone}). L’écran Mode fantôme compte les sept derniers jours jusqu’à maintenant ; ses chiffres diffèrent donc de ceux de cet e-mail.`,
        cta: 'Si ces chiffres vous semblent justes, commencez à envoyer les prix à votre boutique dans la console — écran Mode fantôme. Le propriétaire ou un gestionnaire peut le faire, avec l’authentification à deux facteurs (2FA).',
        previewIntro: (tenant: string, accounts: number) => `Votre espace de travail « ${tenant} » fait fonctionner ${accounts} ${accounts === 1 ? 'compte du canal' : 'comptes des canaux'} en mode fantôme : le moteur fonctionne entièrement et n’envoie rien à votre boutique. Voici ce qu’il aurait fait au cours des sept derniers jours.`,
        previewTitle: 'E-mail hebdomadaire — aperçu',
        previewSynthetic: 'Démo : données synthétiques. C’est l’e-mail qu’un vendeur en mode fantôme reçoit chaque lundi ; le vrai couvre la semaine précédente, du lundi au dimanche dans votre fuseau horaire.',
        historyTitle: 'Rapports hebdomadaires que nous vous avons envoyés',
        notDelivered: 'pas encore distribué',
        delivered: (when: string, kind: string) => `distribué le ${when}${kind === 'DRY_RUN' ? ' (essai à blanc : l’e-mail a été préparé et n’a été envoyé nulle part)' : ''}`,
      },
      wouldSpend: 'aurait consommé le budget de modifications du canal',
      cannot: 'L’écran ne promet aucun gain : nous ne savons pas si un acheteur aurait acheté à ce prix.',
      summary: {
        period: (from: string, to: string) => `Période : ${from} — ${to}`,
        decisions: (all: number, changes: number) => `Décisions prises : ${all} ; le prix aurait changé ${changes} fois`,
        floorHeld: (n: number) => `Le prix est arrivé exactement au plancher ${n} fois — le plancher a décidé, et sans lui le prix serait descendu plus bas`,
        ceilingHeld: (n: number) => `Le prix est arrivé exactement au plafond ${n} fois`,
        held: (all: number, prices: number, quantities: number) => `Mises à jour retenues par le mode fantôme : ${all} (prix ${prices}, stock ${quantities})`,
        budget: (n: number, approximate = false) => approximate
          ? `Dont environ ${n} auraient consommé le budget de modifications externe du canal — approximatif : la limite de journée du site n’est pas confirmée ; le budget ne peut donc pas être réparti par jour`
          : `Dont ${n} auraient consommé le budget de modifications externe du canal`,
        savings: (money: string, events: number) => `Votre plancher a évité ${events} ${events === 1 ? 'baisse' : 'baisses'} de prix : ${money} d’écarts de prix proposés au total`,
        savingsNote: 'Pas un bénéfice réalisé : nous ne savons pas si un acheteur aurait acheté au prix inférieur. Un événement est un maintien, quel que soit le nombre de vérifications du prix pendant sa durée ; plusieurs événements peuvent concerner le même SKU.',
      },
    },
    alerts: {
      subject: (severity: string, what: string, tenant: string) => `TMPrice ${severity} : ${what} (${tenant})`,
      severity: { CRITICAL: 'urgent', WARNING: 'attention' },
      tenantLine: (tenant: string) => `Espace de travail : ${tenant}`,
      channelLine: (channel: string, marketplaces: string) => `Canal : ${channel} (${marketplaces})`,
      whenLine: (when: string) => `Date : ${when}`,
      codeLine: (code: string) => `Code de l’événement : ${code} (indiquez-le si vous nous contactez à propos de cet événement)`,
      firstStepLine: (step: string) => `Première étape : ${step}`,
      digestSubject: (count: number, tenant: string) => `TMPrice : ${count} événements de la dernière heure (${tenant})`,
      digestIntro: (count: number) => `${count} événements ne nécessitant pas de réaction immédiate sont survenus au cours de la dernière heure :`,
      digestRow: (code: string, what: string, count: number, when: string) => `- ${what} (${code}) — ${count} fois, la dernière à ${when}`,
      digestFirstStep: 'Première étape : ouvrez la console et vérifiez les offres des canaux mentionnés ci-dessus.',
      repeated: (count: number, last: string) => `C’est arrivé ${count} fois, la dernière à ${last}. Un seul e-mail pour toutes.`,
      unknown: (code: string) => `événement ${code}`,
      unknownStep: 'Ouvrez la console : l’événement y est enregistré avec ses détails.',
      digestDetailsMore: (count: number) => `…et ${count} autres de ce type.`,
      codes: {
        // --- События ПРОДАВЦА: письмо уходит владельцу тенанта, и «первый шаг» — то, что делает он сам ---
        PRICING_STOPPED_BY_PERSON: { what: 'la tarification est arrêtée par une personne', step: 'Si ce n’était pas vous, levez l’arrêt dans la console et vérifiez qui l’a posé : l’auteur figure dans le journal d’audit.' },
        PRICING_RESUMED_BY_PERSON: { what: 'la tarification a été reprise par une personne', step: 'Si ce n’était pas vous, vérifiez dans le journal d’audit qui l’a reprise, et arrêtez de nouveau la tarification si la raison de l’arrêt vaut toujours.' },
        PRICING_CHANNEL_HALTED: { what: 'un site est suspendu : les prix concurrents ont tous bougé d’un coup', step: 'Ouvrez la console : sur ce site, les prix basés sur les données de la concurrence sont figés, tandis que les prix fixes et à marge continuent de fonctionner. Examinez quelques offres dans l’espace vendeur du canal avant de lever la suspension.' },
        PRICING_CHANNEL_RESUMED: { what: 'la suspension d’un site a été levée, les prix basés sur la concurrence fonctionnent de nouveau', step: 'Vérifiez dans la console les premiers changements de prix après la levée : ils montrent si les données de la concurrence sont de nouveau fiables.' },
        PRICING_CHANNEL_DISTRUSTED: { what: 'le canal affiche un autre prix que celui que nous avons envoyé', step: 'Ouvrez la console : les prix de ce canal sont bloqués jusqu’à ce qu’une personne lève la défiance. Comparez notre prix avec celui de l’espace vendeur du canal.' },
        PRICING_CHANNEL_TRUST_RESTORED: { what: 'la défiance envers le canal a été levée et les prix fonctionnent de nouveau', step: 'Vérifiez dans la console si le canal affiche les prochains prix exactement tels que nous les avons envoyés.' },
        PRICING_BOUND_UNRESOLVABLE: { what: 'les limites de prix d’une offre ne peuvent pas être calculées', step: 'Ouvrez l’offre dans la console : il manque le prix minimum, le prix maximum ou une donnée servant au calcul de la marge minimale. Sans les deux limites, le prix reste inchangé.',
          // Шаг 102: пол выше потолка — суть словами: цены заморожены, что сделать
          detail: (d: Readonly<Record<string, unknown>>) => (d.cause === 'MARGIN_FLOOR_ABOVE_MAX_PRICE' ? `${d.offer ? `${String(d.offer)} : ` : ''}plancher au-dessus du plafond — prix gelés. Relevez le prix maximum ou activez le déstockage.` : ''),
        },
        PRICE_REJECTED_BY_BOUND: { what: 'un prix calculé a été rejeté par une limite', step: 'Ouvrez « Pourquoi ce prix » dans la console : vous y verrez quelle limite a tenu. Élargissez la limite si elle est trop serrée ; sinon, rien à faire.' },
        PRICE_GATE_INTERNAL_VIOLATION: { what: 'un contrôle interne a arrêté un prix juste avant l’envoi', step: 'Le prix n’a PAS été envoyé et vous n’avez rien à faire. Contactez-nous avec le code de l’événement : nous voyons aussi l’événement.' },
        CURRENT_PRICE_OUTSIDE_BOUNDS: { what: 'le prix actuel d’une offre est hors de vos limites', step: 'Ouvrez l’offre dans la console : soit le prix a été modifié à la main dans l’espace vendeur du canal, soit les limites ne correspondent plus au coût unitaire.' },
        PRICE_WRITE_SCOPE_BLOCKED: { what: 'une offre est bloquée : son changement de prix n’est pas passé', step: 'Ouvrez l’offre dans la console : la raison du refus y est indiquée. La plupart des refus nécessitent une action dans l’espace vendeur du canal.' },
        // Р-212 (шаг 74): старт лестницы к полу — один раз на лестницу; суммы и число ступеней — из события
        PRICE_LADDER_STARTED: {
          what: 'un prix inférieur à votre plancher est relevé vers celui-ci palier par palier',
          step: 'Rien à faire : chaque palier reste dans votre limite de palier. Pour atteindre le plancher plus vite, augmentez la limite de palier ; si le plancher semble trop haut, vérifiez le coût unitaire et la marge minimale dans la console.',
          detail: (d: Readonly<Record<string, unknown>>, n: AlertNumbers) => `${String(d.offer)} : ${n.money(Number(d.currentMinor), String(d.currency))} → ${n.money(Number(d.floorMinor), String(d.currency))}, environ ${Number(d.steps)} paliers de ${n.percentBp(Number(d.stepLimitBp))} au maximum chacun, au plus un palier toutes les ${Number(d.paceMinutes)} minutes.`,
        },
        // Шаг 102 [Р-227]: распродажа закончилась по дате — пол снова расчётный, цена вернётся к нему лестницей
        CLEARANCE_ENDED: {
          what: 'le déstockage d’une offre a pris fin à sa date — le plancher est de nouveau le plancher calculé',
          step: 'Rien à faire : le prix remonte au plancher dans la limite de votre palier. Si la vente doit continuer, réactivez le déstockage sur la page du plancher de l’offre.',
          detail: (d: Readonly<Record<string, unknown>>, n: AlertNumbers) => `${String(d.offer)} : ${Number(d.steps) > 0 ? `le prix revient au plancher ${n.money(Number(d.floorMinor), String(d.currency))} en environ ${Number(d.steps)} ${Number(d.steps) === 1 ? 'palier' : 'paliers'} (~${Number(d.minutes)} minutes).` : 'le prix est déjà au plancher ou au-dessus.'}`,
        },
        // Шаг 120 (P1-04): оценка комиссии кончается — за 14 суток предупреждение, в момент истечения — цены замерзают
        FEE_ESTIMATE_EXPIRING: {
          what: 'l’estimation des frais de certaines offres se termine bientôt — ensuite leurs prix ne changent plus',
          step: 'Avant la date, importez de nouveau votre fichier de coûts unitaires avec les colonnes fee_percent et fixed_fee (Coûts et planchers) : une nouvelle estimation dure 90 jours.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'offre' : 'offres'} ; la première se termine dans ${Number(d.days)} ${Number(d.days) === 1 ? 'jour' : 'jours'} : ${String(d.offer)}.`,
        },
        // Шаг 142: в распродаже цена не замерзает — продажа идёт на пол распродажи, убыток мог устареть
        FEE_ESTIMATE_CLEARANCE: {
          what: 'l’estimation des frais de certaines offres en déstockage se termine bientôt ou est terminée — elles continuent de se vendre à votre plancher de déstockage, mais la perte par unité que vous avez confirmée n’est peut-être plus exacte',
          step: 'Pour voir la perte par unité actuelle, importez de nouveau votre fichier de coûts unitaires avec les colonnes fee_percent et fixed_fee (Coûts et planchers). Si le déstockage se termine alors que l’estimation est périmée, ces prix ne changent plus.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'offre' : 'offres'} en déstockage ; ${Number(d.days) === 0 ? 'la première est déjà terminée' : `la première se termine dans ${Number(d.days)} ${Number(d.days) === 1 ? 'jour' : 'jours'}`} : ${String(d.offer)}.`,
        },
        FEE_ESTIMATE_EXPIRED: {
          what: 'l’estimation des frais de certaines offres est terminée — leurs prix ne changent plus',
          step: 'Importez de nouveau votre fichier de coûts unitaires avec les colonnes fee_percent et fixed_fee (Coûts et planchers). D’ici là, chaque prix reste où il est.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'offre' : 'offres'}, par exemple ${String(d.offer)}.`,
        },
        PRICE_WRITE_NOT_SENT: { what: 'un changement de prix n’a pas été envoyé au canal', step: 'Ouvrez le journal des prix dans la console et vérifiez les offres de ce canal.' },
        QUANTITY_WRITE_SCOPE_BLOCKED: { what: 'les mises à jour du stock d’une offre sont bloquées : le canal a refusé une mise à jour du stock et l’offre attend une personne', step: 'Ouvrez l’écran Stocks dans la console, vérifiez l’offre et la réponse du canal, puis levez le blocage.' },
        QUANTITY_WRITE_NOT_SENT: { what: 'une mise à jour du stock n’a pas été envoyée au canal ; le canal peut donc afficher un stock que nous n’avions pas prévu', step: 'Ouvrez l’écran Stocks dans la console et vérifiez cette offre : la raison est indiquée à côté de la mise à jour. Si les mises à jour du stock ont été révoquées volontairement, rien d’autre n’est nécessaire.' },
        DISCOVERY_PAGE_LIMIT_REACHED: { what: 'la découverte des offres a atteint sa limite de pages avant que le canal ait renvoyé toutes les offres', step: 'Les offres au-delà de la limite ne sont pas encore dans le catalogue. Contactez-nous avec le code de l’événement — la limite sera ajustée à votre catalogue.' },
        INBOUND_SOURCE_SILENT: { what: 'votre système de stock n’a envoyé aucun chiffre de stock depuis un jour après avoir confirmé une commande expédiée — nous continuons de déduire les pièces expédiées pour que les canaux n’affichent pas ce qui est déjà parti', step: 'Vérifiez que votre système envoie toujours le stock via l’Inbound API. Dès qu’il envoie un chiffre plus récent que la confirmation de commande, la déduction s’arrête d’elle-même.' },
        ORDER_LINES_FIRST_WINDOW_CAPPED: { what: 'la première lecture des commandes d’un compte nouvellement connecté n’est pas remontée jusqu’au moment de la connexion — seul le dernier jour a été lu', step: 'Les commandes passées plus tôt sont censées figurer déjà dans votre source de stock. Si une commande plus ancienne a modifié votre stock, corrigez le stock dans la source ; contactez-nous avec le code de l’événement si cela se répète.' },
        ORDER_LINES_PAGE_LIMIT_REACHED: { what: 'la lecture des commandes a atteint la limite de pages d’une exécution', step: 'Rien n’est perdu : ce qui a été lu est enregistré et l’exécution suivante reprend au même endroit. Si l’alerte se répète pendant des heures, contactez-nous avec le code de l’événement.' },
        DISCOVERY_CIRCLE_RESET: { what: 'la découverte des offres a de nouveau échoué au même endroit et recommence son cycle', step: 'En général, rien à faire : le cycle suivant relit le catalogue. Si l’alerte se répète, contactez-nous avec le code de l’événement.' },
        CHANNEL_PAGE_CURSOR_REPEATED: { what: 'le canal a renvoyé une page déjà fournie ; la lecture s’est donc arrêtée plus tôt', step: 'Rien n’est perdu : ce qui a été lu est conservé et l’exécution suivante relit la même fenêtre. Si l’alerte se répète, contactez-nous avec le code de l’événement.' },
        PRICE_WRITE_BLOCKED_BY_RECHECK: { what: 'un changement de prix a été retenu juste avant l’envoi : le plancher avait changé entre-temps', step: 'En général, rien à faire — le prix est recalculé avec le nouveau coût. Si le message se répète pour la même offre, vérifiez son coût unitaire.' },
        PRICE_WRITE_DISPATCH_ERROR: { what: 'un changement de prix en attente n’a pas pu être envoyé', step: 'Vérifiez l’état du compte du canal dans la console : des identifiants expirés sont la cause la plus fréquente.' },
        PRICING_COMMIT_CONFLICT: { what: 'une décision de prix a été abandonnée parce que les limites ont changé pendant qu’elle était prise', step: 'Rien à faire : la décision est reprise avec les nouvelles limites. Si le message se répète, vérifiez qui modifie les limites en ce moment.' },
        PRICING_COMMIT_FAILED: { what: 'une décision de prix n’a pas pu être enregistrée', step: 'Rien n’a été envoyé. Si les prix ne changent pas pendant plus d’une heure, contactez-nous avec le code de l’événement.' },
        COMPETITOR_SNAPSHOT_REJECTED: { what: 'des données de la concurrence ont été écartées comme invraisemblables', step: 'Le prix reste inchangé jusqu’à l’arrivée de données vraisemblables. Vérifiez dans l’espace vendeur du canal si l’offre y est toujours correctement présentée.' },
        COMPETITOR_UNIT_SCALE_SUSPECT: { what: 'un prix concurrent est arrivé décalé d’un facteur exactement 100', step: 'Ouvrez l’offre concernée dans la console : le prix n’a pas été utilisé. Nous vérifions aussi la source.' },
        NOTIFICATION_LOSS_SUSPECTED: { what: 'le canal n’a probablement pas signalé certains changements de prix concurrents', step: 'Les offres concernées sont interrogées au lieu d’être attendues. Si le message se répète chaque jour, contactez-nous.' },
        NOTIFICATION_LATE: { what: 'les notifications du canal arrivent en retard', step: 'Les prix continuent d’être calculés, simplement sur des données un peu plus anciennes. Vérifiez dans la console quand la dernière observation est arrivée.' },
        OFFER_PRICING_HEALTH: { what: 'le canal signale un problème avec le prix d’une offre', step: 'Ouvrez l’offre dans l’espace vendeur du canal : ces signalements concernent généralement un prix que le canal juge invraisemblable.' },
        OFFERS_WITH_CHANNEL_PRICING: { what: 'la tarification automatique du canal est activée pour certaines offres', step: 'Ouvrez la liste des offres dans la console : notre moteur ne fonctionne pas pour ces offres. Désactivez la règle de tarification dans l’espace vendeur du canal si vous voulez que nous gérions les prix.' },
        KAUFLAND_SMART_PRICING_ACTIVE: { what: 'Smart Pricing est actif pour une offre chez Kaufland', step: 'Tant que Smart Pricing fonctionne, c’est Kaufland qui fixe le prix, pas nous. Désactivez-le dans l’espace vendeur Kaufland si vous voulez que nous gérions les prix.' },
        KAUFLAND_SUBSCRIPTION_EVENT_REJECTED: { what: 'Kaufland a rejeté une notification d’événement', step: 'Les données de la concurrence sont interrogées jusqu’au retour des notifications. Si le message se répète chaque jour, contactez-nous.' },
        KAUFLAND_WEBHOOK_SIGNATURE_INVALID: { what: 'un message avec une signature incorrecte s’est fait passer pour Kaufland', step: 'Le message a été écarté. Prévenez-nous si vous venez de reconfigurer vous-même le webhook.' },
        KAUFLAND_TENANT_MISMATCH: { what: 'un compte Kaufland n’appartient pas à l’espace de travail pour lequel il a été utilisé', step: 'Ouvrez Comptes des canaux dans la console : rien n’est envoyé pour ce compte tant que l’affectation n’est pas correcte.' },
        KAUFLAND_ACCOUNT_UNAVAILABLE: { what: 'le compte Kaufland ne peut pas être utilisé pour le moment', step: 'Vérifiez les identifiants du compte dans la console : des clés expirées sont la cause la plus fréquente.' },
        AMAZON_RESPONSE_MISMATCH: { what: 'Amazon a répondu à une mise à jour de prix ou de stock au sujet d’une autre offre que celle envoyée : la réponse n’a pas été utilisée, et la mise à jour est vérifiée par une relecture de l’offre', step: 'Aucune action immédiate n’est nécessaire. Si l’offre s’avère inchangée, la mise à jour est renvoyée ; si Amazon continue de répondre au sujet d’une autre offre, les mises à jour de cette offre s’arrêtent et elle apparaît comme bloquée — prévenez-nous alors : la cause est du côté d’Amazon ou dans notre contrôle.' },
        AMAZON_TENANT_MISMATCH: { what: 'un compte Amazon n’appartient pas à l’espace de travail pour lequel il a été utilisé', step: 'Ouvrez Comptes des canaux dans la console : rien n’est envoyé pour ce compte tant que l’affectation n’est pas correcte.' },
        WALMART_TENANT_MISMATCH: { what: 'un compte Walmart n’appartient pas à l’espace de travail pour lequel il a été utilisé', step: 'Ouvrez Comptes des canaux dans la console : rien n’est envoyé pour ce compte tant que l’affectation n’est pas correcte.' },
        EBAY_TENANT_MISMATCH: { what: 'un compte eBay n’appartient pas à l’espace de travail pour lequel il a été utilisé', step: 'Ouvrez Comptes des canaux dans la console : rien n’est envoyé pour ce compte tant que l’affectation n’est pas correcte.' },
        EBAY_ACCOUNT_UNAVAILABLE: { what: 'le compte eBay ne peut pas recevoir nos mises à jour (déconnecté ou introuvable)', step: 'Ouvrez Comptes des canaux dans la console et reconnectez eBay si le compte doit rester actif.' },
        SCHEDULED_RECOMPUTE_FAILURES: { what: 'le recalcul quotidien des prix fixes et à marge a échoué pour certaines offres', step: 'Les autres offres ont été calculées ; celles en échec sont retentées à la prochaine exécution. Contactez-nous si cela se répète.' },
        EBAY_BUYER_PRICE_VAT_ON_TOP: { what: 'eBay affiche aux acheteurs votre prix plus la TVA : les acheteurs paient le taux de taxe en plus du prix que nous envoyons (signalé aussi en mode fantôme)', step: 'Vérifiez dans votre compte eBay si vos prix sont considérés comme TTC (compte professionnel, TVA). Tant que ce n’est pas réglé, ce site n’est pas traité comme une mauvaise base de prix — vérifiez vos prix avant de passer en mode réel.' },
        EBAY_OFFER_LISTING_DIVERGENCE: { what: 'le prix de l’annonce eBay en ligne diffère du prix que nous avons enregistré pour l’offre : un autre programme modifie cette annonce', step: 'Vérifiez quels outils modifient encore cette annonce via la Trading API ; leurs changements écrasent les nôtres et ne sont pas visibles par la tarification automatique.' },
        // Шаг 49 [Р-189, E-22]: режим пакетов eBay; [Р-192]: удаление данных пользователем eBay — оба поднимает функция базы (0142)
        EBAY_MULTI_SKU_REFUSED: { what: 'eBay a refusé de mettre à jour plusieurs produits en un seul appel pour ce compte : désormais, nous envoyons vos changements de prix et de stock eBay à raison d’un produit par appel', step: 'Vous n’avez rien à faire : les changements arrivent toujours, simplement avec plus d’appels. Nous avons demandé à eBay si plusieurs produits par appel sont autorisés et ne reviendrons en arrière qu’après une réponse.' },
        EBAY_BATCH_OUTCOME_NOT_RECORDED: { what: 'nous n’avons pas pu enregistrer si eBay accepte plusieurs produits en un seul appel pour ce compte', step: 'Vos changements ont été envoyés et leurs résultats enregistrés ; seul le mode par lots reste tel quel et sera revérifié au prochain lot. Contactez-nous si cela se répète.' },
        LISTING_NOT_BUYABLE: { what: 'le canal a cessé de vendre une offre dont TMPrice calcule le prix', step: 'Ouvrez l’offre dans l’espace vendeur du canal et regardez ses problèmes : un prix en dehors des limites de prix fixées dans le canal en est une cause fréquente. TMPrice continue de calculer et d’envoyer son prix.' },
        LISTING_STATUS_NOT_RECORDED: { what: 'nous n’avons pas pu enregistrer le statut de l’offre lu après une mise à jour de prix', step: 'La mise à jour de prix et son résultat ont été enregistrés ; seul le statut de l’offre attend la prochaine lecture ou la prochaine notification. Contactez-nous si cela se répète.' },
        EBAY_ACCOUNT_DELETED_BY_USER: { what: 'l’utilisateur eBay de ce compte a demandé à eBay de supprimer ses données : nous avons supprimé les jetons d’accès et déconnecté le compte', step: 'Plus rien n’est envoyé à ce compte eBay. Il ne peut être reconnecté qu’avec un nouveau consentement sur eBay — ouvrez Comptes des canaux dans la console si ce compte doit continuer de fonctionner.' },
        C10_OTHER_TOOLS: { what: 'avant de migrer une annonce eBay : les autres programmes qui la modifient via la Trading API doivent être nommés', step: 'Déclarez chaque outil qui modifie cette annonce eBay ; après la migration, leurs modifications et les nôtres divergent.' },
        C11_OUT_OF_STOCK_CONTROL: { what: 'avant de migrer une annonce eBay : le contrôle de rupture de stock est désactivé', step: 'Activez le contrôle de rupture de stock (out-of-stock control) dans vos paramètres eBay pour qu’une quantité de 0 ne mette pas fin à l’annonce.' },
        C13_SITE_UNCONFIRMED: { what: 'avant de migrer une annonce eBay : son site eBay n’a pas pu être associé à un site de ce compte — l’annonce a été rattachée d’après sa devise', step: 'Vérifiez sur eBay sur quel site se trouve l’annonce ; ne la migrez que si elle appartient au site affiché ici.' },
        C12_VARIATIONS: { what: 'avant de migrer une annonce eBay : elle comporte des variantes — les 250 modifications quotidiennes sont partagées entre toutes, et le prix d’une variante ne peut pas être confirmé sur l’annonce en ligne', step: 'Décidez si le prix de cette annonce doit vraiment être géré automatiquement ; les prix de ses variantes restent non confirmés tant qu’eBay n’a pas confirmé comment les lire.' },
        AMAZON_ACCOUNT_UNAVAILABLE: { what: 'le compte Amazon ne peut pas être utilisé pour le moment', step: 'Vérifiez les identifiants du compte dans la console : un accès d’application expiré est la cause la plus fréquente.' },
        AMAZON_NOTIFICATION_SELLER_MISMATCH: { what: 'une notification Amazon mentionne un autre vendeur que le compte par lequel elle est arrivée', step: 'Ouvrez Comptes des canaux dans la console : la notification n’a pas été utilisée.' },
        // Шаг 43 [Р-177]: отзыв авторизации продавцом на стороне канала — не тихая ошибка, а письмо владельцу
        CHANNEL_AUTHORIZATION_REVOKED: { what: 'le canal n’accepte plus notre accès à ce compte : l’autorisation a très probablement été retirée sur le canal', step: 'Ouvrez Comptes des canaux dans la console et reconnectez le compte : d’ici là, rien n’est envoyé à ce canal, et le mode fantôme cesse de compter.' },
        CHANNEL_AUTHORIZATION_CHECK_FAILING: { what: 'l’accès à un compte du canal n’a pas pu être vérifié plusieurs fois de suite', step: 'Ouvrez Comptes des canaux dans la console : si le canal est joignable et que cela se répète, reconnectez le compte.' },
        /**
         * --- События ПЛАТФОРМЫ: получатель — ОПЕРАТОР, а не продавец [находка 3 ревью шага 36].
         *
         * Первая редакция писала их голосом продавца («от вас пока ничего не требуется, мы тоже это видим»), а уходили
         * они человеку, который как раз и есть «мы». Такое письмо не говорит оператору НИЧЕГО: ни что случилось в
         * системе, ни куда смотреть. Теперь «что» называет механизм, а «первый шаг» — первое действие оператора.
         */
        CHANNEL_APP_CREDENTIALS_REJECTED: { what: 'le point de terminaison des jetons d’un canal a refusé les clés de notre application', step: 'Vérifiez l’identifiant client et le secret du canal concerné dans les fichiers de secrets du déploiement : les vendeurs n’y sont pour rien, et leurs comptes restent connectés.' },
        CHANNEL_REVOCATIONS_SUSPICIOUS: { what: 'la plupart des comptes des canaux vérifiés ont été refusés avec invalid_grant en un seul passage — plus probablement une panne de notre côté qu’un retrait d’accès par les vendeurs', step: 'Vérifiez les clés de l’application, le fichier de trousseau et les changements récents de l’application du canal avant de dire quoi que ce soit aux vendeurs : leurs comptes ont été laissés connectés.' },
        CHANNEL_KEYRING_UNREADABLE: { what: 'les jetons de canal enregistrés ne peuvent pas être ouverts avec le trousseau du processus', step: 'Vérifiez que le fichier de trousseau du planificateur contient la clé indiquée dans les jetons enregistrés : une clé supprimée ou remplacée rend les jetons illisibles, alors que les vendeurs sont toujours considérés comme connectés.' },
        ALERT_NOT_STORED: { what: 'un événement n’a pas pu être enregistré dans la base de données', step: 'Vérifiez que la base de données est joignable depuis le processus d’origine : l’événement n’existe que dans le journal du processus, et aucun e-mail n’est envoyé à son sujet.' },
        ANALYTICS_EXPORT_BACKLOG: { what: 'l’export de l’historique de la concurrence vers ClickHouse est en retard', step: 'Vérifiez dans le journal d’exécution du planificateur depuis quand la tâche `analytics-export` est en retard, et vérifiez que ClickHouse est joignable. À partir de 14 jours de retard, les jours les plus anciens de l’historique sont perdus.' },
        ANALYTICS_EXPORT_FAILED: { what: 'l’export d’une journée vers ClickHouse a échoué', step: 'Vérifiez d’abord que ClickHouse est joignable et lisez la ligne d’erreur dans le journal du processus ; la journée est reprise depuis le retard accumulé.' },
        ANALYTICS_EXPORT_UNVERIFIED: { what: 'une partition exportée n’a pas passé le contrôle croisé dans ClickHouse', step: 'Comparez le nombre de lignes de la partition indiquée dans PostgreSQL et ClickHouse avant que la rétention ne la supprime de PostgreSQL.' },
        ANALYTICS_EXPORT_PARTITION_MISSING: { what: 'une partition attendue manque dans ClickHouse', step: 'Relancez l’export des jours indiqués avant que la rétention ne les supprime de PostgreSQL.' },
        ANALYTICS_PARTITION_FORCE_DROPPED: { what: 'une partition jamais exportée a été supprimée de force — cet historique est perdu', step: 'Notez les partitions indiquées et trouvez la cause de l’échec de l’export : ces jours ne peuvent pas être restaurés.' },
        COMPETITOR_POLL_BUDGET_EXCEEDED: { what: 'l’interrogation des concurrents ne tient plus dans le budget de requêtes du canal', step: 'Vérifiez dans l’événement combien d’offres ont été rétrogradées au niveau froid, et décidez du budget ou de la cadence.' },
        COMPETITOR_POLL_FAILURES: { what: 'une grande part des requêtes sur la concurrence d’un compte échoue', step: 'Vérifiez le premier code d’erreur de l’événement : identifiants du compte, joignabilité du canal ou sa limite de débit.' },
        AMAZON_SUMMARY_ROUND_SLOW: { what: 'le tour des offres Amazon au prix fixé selon la concurrence prend plus d’une heure', step: 'Les offres au prix fixé selon la concurrence suivent le marché plus lentement sur ce compte : elles dépassent ce que couvre une requête toutes les 31 secondes en une heure (les offres sans ce prix sont lues moins souvent, à dessein). Comparez les offres de l’événement à la limite de requêtes ; une limite plus élevée s’obtient auprès du support Amazon.' },
        AMAZON_CATALOG_MAY_BE_INCOMPLETE: { what: 'le catalogue Amazon de ce site n’est peut-être visible qu’en partie', step: 'Amazon ne nous a pas fourni son rapport de catalogue : nous lisons donc le catalogue par la recherche, qui s’arrête à 1,000 offres ; les offres au-delà ne sont pas encore dans votre catalogue. Nous redemandons le rapport à chaque tour du catalogue ; vous n’avez rien à faire.' },
        SCHEDULER_JOB_FAILING: { what: 'une tâche périodique du planificateur échoue plusieurs fois de suite', step: 'Relevez le nom de la tâche et le code d’erreur dans l’événement et consultez le journal du processus planificateur.' },
        SCHEDULER_JOB_LAGGING: { what: 'une tâche périodique est en retard sur son calendrier', step: 'Vérifiez que le processus planificateur tourne et si une tâche détient son bail ; pour l’export, un retard signifie un historique perdu.' },
        SCHEDULER_LEASE_LOST: { what: 'le planificateur a perdu le bail d’une tâche pendant son exécution', step: 'Vérifiez si plusieurs processus planificateurs tournent : un seul est prévu.' },
        BROKER_MESSAGE_POISONED: { what: 'un message du broker n’a pas pu être traité et n’est pas retenté', step: 'Relevez le topic, la partition et l’offset dans l’événement : la portée d’écriture reste au balayage du répartiteur, le message lui-même n’est pas traité.' },
        OUTBOX_SCOPE_SEQ_GAP_RELEASED: { what: 'le relais outbox a libéré un trou dans l’ordre d’une portée d’écriture', step: 'Examinez la portée d’écriture indiquée : un trou récurrent signale une défaillance du relais.' },
        WRITE_DISPATCH_SWEEP_FAILED: { what: 'le balayage du répartiteur d’écritures a échoué', step: 'Vérifiez d’abord que la base de données est joignable depuis le processus worker : sans le balayage, les écritures en attente restent où elles sont.' },
        NOTIFICATION_QUEUE_SILENT: { what: 'rien n’est arrivé de la file de notifications depuis longtemps', step: 'Vérifiez la file et les abonnements : un silence ressemble exactement à une panne de distribution.' },
        NOTIFICATION_UNPARSEABLE: { what: 'un message de la file n’a pas pu être lu', step: 'Relevez l’identifiant du message dans l’événement : le message n’est pas supprimé et finit dans la file dead-letter après plusieurs tentatives.' },
        NOTIFICATION_UNKNOWN_SELLER: { what: 'une notification mentionne un vendeur qui n’a pas de compte du canal ici', step: 'Vérifiez si le compte a été supprimé ou pas encore créé : la notification est écartée.' },
        NOTIFICATION_FOREIGN_APPLICATION: { what: 'la file contenait une notification d’une application tierce', step: 'Vérifiez quelles applications écrivent dans cette file : le message n’a pas été traité.' },
        NOTIFICATION_GIVING_UP: { what: 'une notification est abandonnée après plusieurs tentatives de distribution', step: 'Relevez l’identifiant du message dans l’événement et consultez la file dead-letter : cette notification est perdue si personne ne la regarde.' },
      },
    },
    products: {
      title: 'Offres',
      /** Шаг R3a (трек R): «More filters» — остальные поля фильтра; число заданных там — в подписи, они не прячутся */
      moreFilters: (n: number) => (n === 0 ? 'Plus de filtres' : `Plus de filtres · ${n}`),
      /** Шаг 95 [Р-217]: массовые операции — кнопкой с Offers, пункта меню у них нет */
      bulkEdit: 'Opérations groupées',
      noMatch: 'Aucune offre ne correspond à ces filtres.', resetFilters: 'Réinitialiser les filtres',
      totals: (t: { total: number; enabled: number; applying: number; stopped: number; off: number }) => `Total ${t.total} : activées ${t.enabled}, en cours ${t.applying}, arrêtées ${t.stopped}, désactivées ${t.off}.`,
      // Шаг 191 (E1): счётчики статусов — отдельными пунктами; при фильтре рядом — итог всего пространства
      counters: { label: 'Offres par état', total: 'Total', on: 'Activées', applying: 'En cours', stopped: 'Arrêtées', off: 'Désactivées', ofWorkspace: (n: number) => `sur ${n} dans l’espace de travail` },
      clock: (now: string) => `Heure simulée : ${now}.`,
      columns: { margin: 'Marge', health: 'État', number: 'Numéro de ligne (#)', unit: 'Offre', current: 'Prix', floor: 'Plancher', ceiling: 'Prix maximum', strategy: 'Stratégie', enabled: 'Activé', applying: 'En cours', lastChange: 'Dernier changement', nextCheck: 'Prochain contrôle', channel: 'Problèmes signalés par le canal', status: 'Statut', bbHolder: 'Détenteur de la Buy Box', bbPrice: 'Prix de la Buy Box', bbGap: 'Écart', bbShare: 'Part de Buy Box (7 jours)', actions: 'Actions' },
      // Шаг 96 (А6): у пилюли «снят с публикации» — короткое «что делать»
      whatToDo: 'Que faire',
      /** Шаг 174: что делать у причин внимания без заметки канала — пункт Health */
      healthNoUnitCost: 'Saisissez le coût unitaire et les commissions de cette offre sur sa page, ou importez-les pour de nombreuses offres dans Coûts et planchers.', healthNoUnitCostLink: 'Saisir le coût unitaire et les commissions',
      healthTurnedOff: 'Une personne a désactivé la tarification automatique de cette offre. Pour que TMPrice fixe de nouveau son prix, choisissez « Activer » dans la colonne Statut.',
      // Шаг 216: цена ниже безубыточности — причина строки состояния и пункт Health; ссылка — на страницу пола предложения
      healthBelowBreakEven: 'Chaque vente à ce prix fait perdre de l’argent, car il est sous votre coût unitaire et vos commissions. TMPrice ne fixe pas de prix sous le seuil de rentabilité. Vérifiez le coût unitaire et le prix sur la page de l’offre.', healthBelowBreakEvenLink: 'Voir le plancher',
      unpublishedWhatToDo: (elsewhere: string | null) => `Walmart masque cette offre parce que le même produit est moins cher ailleurs${elsewhere ? ` (${elsewhere})` : ''}. Pour qu’elle réapparaisse, rapprochez le prix walmart.com de ce prix — seulement si votre plancher le permet. TMPrice ne modifie jamais le prix de lui-même pour cette raison.`,
      conditions: { used: 'occasion', refurbished: 'reconditionné', collectible: 'de collection' }, viewOptions: { columns: 'Colonnes' },
      healthDetails: 'Détails', healthMore: (n: number) => `+${n} de plus`, rowNumberHead: '#',
      density: { label: 'Densité des lignes', COMPACT: 'Compacte', STANDARD: 'Normale', COMFORTABLE: 'Aérée' },
      productRef: (ref: string, condition: string, gtin: string | null) => `produit ${ref} · ${condition}${gtin ? ` · EAN ${gtin}` : ''}`,
      // Шаг 112 [Р-238]: идентификатор товара в канале — именем канала (у Amazon — ASIN), а не словом «product»; пустой — не показывается.
      // «Item ID» Walmart и eBay — нет: «item» в глоссарии K9 — запрещённый синоним товара и предложения
      productId: (channel: string, ref: string, gtin: string | null) => [ref ? `${({ AMAZON: 'ASIN', WALMART: 'ID Walmart', EBAY: 'ID eBay', KAUFLAND: 'ID Kaufland' } as Record<string, string>)[channel] ?? 'ID produit'} ${ref}` : '', gtin ? `EAN ${gtin}` : ''].filter(Boolean).join(' · '),
      competitorBadge: 'données de la concurrence',
      floorHint: 'le plus élevé entre votre prix minimum, votre plancher de marge et votre seuil de rentabilité',
      why: 'Pourquoi ce prix', bounds: 'Limites et plancher', noDecisions: 'Pas encore de décision', moreActions: 'Autres actions pour cette offre', enable: 'Activer',
      /** Шаг R3c (трек R): главное действие строки без себестоимости — ввод на странице пола (шаг 187) */
      addCost: 'Ajouter le coût',
      // Шаг 148 (#27, UX-04, UX-05): пустое — словами; что добавить для включения; распродажа с истёкшей комиссией
      // Шаг 162 (#27): маржа без себестоимости — словами
      noUnitCost: 'Pas de coût unitaire',
      noPriceYet: 'Pas encore de prix', notSet: 'Non défini', feeExpired: 'Estimation des frais expirée : la perte signée peut être obsolète',
      missingTitle: 'Pour l’activer, ajoutez :', missingItems: { UNIT_COST: 'Coût unitaire et frais', MIN_PRICE: 'Prix minimum', MAX_PRICE: 'Prix maximum' },
      floorNoMin: 'Le prix minimum n’est pas défini',
      floorFromMin: (_min: string) => 'issu de votre prix minimum',
      floorFromMargin: (pct: string, _margin: string, min: string) => `issu de la marge minimale ${pct} (votre prix minimum ${min})`,
      floorMarginUnavailable: (min: string, cause: string) => `Votre prix minimum ${min} ; plancher de marge indisponible : ${cause}`,
      // Шаг 102 [Р-227]: безубыточность — третий источник пола; распродажа заменяет пол
      floorFromBreakEven: (min: string) => `du seuil de rentabilité (votre prix minimum ${min})`, floorFromClearance: 'du plancher de déstockage — sous le seuil de rentabilité à dessein', clearancePill: 'Déstockage',
      notAssigned: (reason: string) => `Non attribuée : ${reason}`,
      // Шаг 102: безубыточность выше потолка — пометка строки, а не молча замороженный товар
      floorAboveCeiling: 'Plancher au-dessus du plafond', frozenDetail: 'prix gelés — relevez le prix maximum ou activez le déstockage',
      // Шаг 213 (D-06, #19): короткая строка источника пола на Offers; полный текст — в раскрытии ячейки
      floorShort: { min: 'issu de votre prix minimum', margin: 'issu de la marge minimum', breakEven: 'issu du seuil de rentabilité', clearance: 'issu du déstockage', marginUnavailable: 'plancher de marge indisponible', frozen: 'prix gelés' },
      belowChannelMin: 'Sous le minimum du canal', aboveChannelMax: 'Au-dessus du maximum du canal',
      // Шаг 105 [Р-230]: сводка Buy Box — колонки за выбором Columns, фильтры строки и сортировка по колонкам
      buybox: {
        you: 'Vous', unknown: 'Inconnu', none: 'Personne', noShipping: 'livraison non indiquée',
        asOf: (when: string, age: string) => `Dernières données de la concurrence\u00a0: ${when} — ${age}`,
        age: (minutes: number) => (minutes < 1 ? 'à l’instant' : minutes < 60 ? `il y a ${minutes} min` : minutes < 2880 ? `il y a ${Math.floor(minutes / 60)} h` : `il y a ${Math.floor(minutes / 1440)} jours`),
        noSnapshot: 'Pas encore de données de la concurrence', noData: (channel: string) => `${channel} ne fournit pas de données de la concurrence`,
        shareUnknown: (channel: string) => `${channel} n’indique pas le détenteur de la Buy Box — pas de part`,
        sortBy: (label: string) => `Trier par ${label}`,
      },
      filters: {
        storefront: 'Site', allStorefronts: 'Tous les sites', holder: 'Buy Box', anyHolder: 'Tous',
        pricing: 'Tarification automatique', anyPricing: 'Toutes', pricingValues: { ON: 'Activée', OFF: 'Désactivée' },
        holders: { SELF: 'Vous', OTHER: 'Un autre vendeur', NONE: 'Personne', UNKNOWN: 'Détenteur inconnu', NO_DATA: 'Pas de données de la concurrence' },
        search: 'Rechercher', searchPlaceholder: 'SKU, EAN ou nom',
        matched: (n: number, total: number) => `${n} offres affichées sur ${total}`,
        attention: 'Demande de l’attention', anyAttention: 'Toutes les offres',
        attentionValues: { ANY: 'Tous les problèmes', NO_UNIT_COST: 'Sans coût unitaire ni frais', AUTOMATED_PRICING: 'Amazon Automate Pricing activé', CHANNEL_BOUNDS: 'Limites de prix Amazon inconnues', NOT_BUYABLE: 'Indisponible à l’achat', TURNED_OFF: 'Désactivée', BELOW_BREAK_EVEN: 'Sous le seuil de rentabilité' },
        // Шаг 171 (#34): финансовые исключения
        money: 'Argent', anyMoney: 'Toutes', moneyValues: { CLEARANCE: 'Déstockage actif', BELOW_BREAK_EVEN: 'Sous le seuil de rentabilité' },
        // Шаг 170 (#35): чего не хватает для включения
        setup: 'Configuration', anySetup: 'Toutes', setupValues: { NO_STRATEGY: 'Sans stratégie', NO_BOUNDS: 'Sans prix minimum ou maximum' },
      },
    },
    outcomes: { APPROVED: 'Approuvé', NO_CHANGE: 'Aucun changement', REJECTED: 'Rejeté', HELD: 'Retenu' },
    // Шаг 137 (BUG-03): один словарь статусов цены у Protections, журнала решений и квитанции
    statuses: { APPROVED_LIVE: 'Approuvé pour l’envoi', HELD_IN_SHADOW: 'Retenu en mode fantôme', NO_CHANGE: 'Aucun changement', ADJUSTED_TO_LIMIT: 'Ajusté à la limite', REJECTED: 'Rejeté', BLOCKED: 'Bloqué' },
    // Шаг 146 (#34, ярус 1): строка состояния продавца — каждое число ведёт в свою выборку
    statusLine: {
      label: 'État de l’espace de travail',
      unavailable: 'L’état n’est pas disponible pour le moment',
      mode: {
        stopped: (who: string, since: string) => `Prix arrêtés par ${who} depuis le ${since}`,
        shadow: 'Mode fantôme : les prix ne sont pas envoyés',
        sending: 'Envoi des prix',
        mixed: (live: number, total: number, shadow: number) => `Envoi sur ${live} des ${total} comptes du canal ; ${shadow} en mode fantôme`,
        none: 'Aucun compte du canal connecté',
      },
      noStops: 'Aucun arrêt actif',
      stops: (n: number) => (n === 1 ? '1 arrêt actif' : `${n} arrêts actifs`),
      oldest: (account: string, age: string) => `${account} · lecture la plus ancienne : ${age}`,
      unread: (account: string, n: number) => `${account} · ${n} ${n === 1 ? 'offre' : 'offres'} pas encore lue${n === 1 ? '' : 's'}`,
      minutes: (n: number) => `${n} min`,
      hours: (h: number, min: number) => (min === 0 ? `${h} h` : `${h} h ${min} min`),
      levels: { FRESH: 'Données récentes', AGEING: 'Données vieillissantes', STALE: 'Données périmées' },
      effect: { AGEING: 'les prix qui suivent la concurrence attendent · aucune action', STALE: 'les prix qui suivent la concurrence attendent · vérifiez le canal si cela dure' },
      detail: {
        ageing: (account: string, age: string) => `La plus ancienne lecture de la concurrence pour ${account} date de ${age}. Les prix qui suivent la concurrence attendent une lecture plus récente ; les prix fixes et par marge ne sont pas concernés. Aucune action : la prochaine tournée de consultation la relit normalement en moins d’une heure.`,
        stale: (account: string, age: string) => `La plus ancienne lecture de la concurrence pour ${account} date de ${age}, plus d’une heure. Les prix qui suivent la concurrence attendent des données plus récentes ; les prix fixes et par marge ne sont pas concernés. Si cela dure, vérifiez le compte du canal dans Channels.`,
        unread: (account: string, n: number) => `${n} ${n === 1 ? 'offre' : 'offres'} sur ${account} n’ont pas encore de lecture de la concurrence. Les prix qui suivent la concurrence démarrent après la première lecture ; les prix fixes et par marge ne sont pas concernés. Si cela dure plus d’une heure, vérifiez le compte du canal dans Channels.`,
      },
      channelsLine: (text: string, level: string) => `Données de la concurrence : ${text} — ${level}`,
      nothing: 'Aucune offre ne vous attend',
      attention: (n: number) => (n === 1 ? '1 offre vous attend' : `${n} offres vous attendent`),
      accountShadow: 'Mode fantôme · rien n’est envoyé',
      dataAge: (age: string) => `données · il y a ${age}`,
      unreadShort: (n: number) => `${n} ${n === 1 ? 'offre' : 'offres'} pas encore lue${n === 1 ? '' : 's'}`,
      showAll: 'Afficher l’état de l’espace de travail', hideAll: 'Masquer l’état de l’espace de travail',
      reasonNames: { NO_UNIT_COST: 'sans coût unitaire ni frais', AUTOMATED_PRICING: 'Amazon Automate Pricing activé', CHANNEL_BOUNDS: 'limites de prix Amazon inconnues', NOT_BUYABLE: 'indisponible à l’achat', TURNED_OFF: 'désactivée', BELOW_BREAK_EVEN: 'sous le seuil de rentabilité' },
    },
    rules: {
      CHANNEL_HALTED: 'Site non suspendu', STRUCTURE: 'Structure des données de la concurrence : montants, devise, base de prix', FRESHNESS: 'Fraîcheur et ordre',
      CHANNEL_MASS_SHIFT: 'Variation massive des prix sur le site', UNIT_SCALE: 'Erreur de virgule (exactement ×100 ou ×0.01)',
      COST_ANCHOR: 'Repère 1 : coût unitaire', INTERNAL_ANCHOR: 'Repère 2 : cohérence des données de la concurrence', CROSS_CHANNEL_ANCHOR: 'Repère 3 : même EAN sur un autre canal', HISTORY_ANCHOR: 'Repère 4 : historique des prix',
    },
    gateChecks: {
      PRICE_STOP: 'Tarification non arrêtée par une personne', SCOPE: 'Offre active et en tarification automatique', CHANNEL_DISTRUST: 'Le canal applique nos prix tels qu’envoyés', CHANNEL_HALT: 'Site non suspendu pour les prix basés sur la concurrence',
      INTENT: 'Proposition valide et non expirée', BOUNDS_RESOLVED: 'Prix minimum et maximum définis', MARGIN_FLOOR: 'Plancher de marge calculé',
      CURRENT_WITHIN_BOUNDS: 'Prix actuel dans les limites', LOWER_BOUND: 'Pas sous le plancher', UPPER_BOUND: 'Pas au-dessus du plafond', STEP: 'Palier dans la limite',
      RATE: 'Fréquence des changements dans la limite', FINAL_RECHECK: 'Contrôle final des limites',
    },
    triggers: {
      COMPETITOR_CHANGE: 'les données de la concurrence ont changé', COST_CHANGE: 'le coût a changé', STOCK_CHANGE: 'le stock a changé', SCHEDULE: 'contrôle planifié', MANUAL: 'lancé manuellement',
      DIVERGENCE_REASSERT: 'rétablissement du prix après un écart',
    },
    sources: {
      KAUFLAND_BUYBOX: 'Kaufland, Buy Box', KAUFLAND_BUY_BOX_CHANGED: 'Kaufland, changement de Buy Box', KAUFLAND_COMPETITORS_COMPARER: 'Kaufland, comparateur de concurrents (rapprochement)',
      AMAZON_ANY_OFFER_CHANGED: 'Amazon, changement de prix concurrent', AMAZON_COMPETITIVE_SUMMARY: 'Amazon, synthèse concurrentielle',
      // шаг 93: опрос Buy Box Walmart (Р-215) — словами, как у Kaufland; код источника на экран не выходит
      WALMART_BUY_BOX: 'Walmart, Buy Box',
    },
    sourceDelivery: {
      NOTIFICATION: 'notification du canal', POLLING: 'interrogation (notre requête au canal)', REPORT: 'rapport du canal',
      SIMULATOR: 'simulateur (données de démonstration, non lues depuis le canal)',
      line: (what: string, how: string) => `${what} · ${how}`,
    },
    /** Шаг 97 [Р-218…Р-221]: страница Competition предложения — не пункт меню, ссылка из Offers */
    // Шаг 171 (#34, ярус 2): Daily Overview — четыре вопроса из сохранённого, без генерации текста
    overview: {
      // Шаг R2 (трек R, эталон Overview): заголовок с периодом и визитом, четыре карточки-KPI, «Needs you», «Worth knowing», «What changed and why»
      periods: { today: 'Aujourd’hui', '24h': '24 heures', '7d': '7 jours' }, periodLabel: 'Période',
      windowFrom: (label: string, when: string) => `${label} · depuis ${when}`,
      visit: (n: number) => `depuis votre dernière visite : ${n} ${n === 1 ? 'nouvelle décision' : 'nouvelles décisions'}`,
      kpi: {
        checks: 'Vérifications de prix', checksNote: 'chaque vérification faite par le système, répétitions comprises',
        held: 'Aurait changé', heldNote: 'prix · non envoyés, mode fantôme',
        sent: 'Prix envoyés', sentNote: 'appliqués dans votre boutique',
        floor: 'Votre plancher a bloqué', floorValue: (n: number, value: string) => `${value} ${n === 1 ? 'baisse' : 'baisses'}`,
        floorNote: (offers: number, amounts: string) => `sur ${offers} ${offers <= 1 ? 'offre' : 'offres'} · ${amounts} d’écart au total, pas un bénéfice`, floorNone: 'aucune baisse n’a atteint votre plancher',
        stops: 'Arrêts actifs', stopsNone: 'les prix fonctionnent normalement', stopsSome: 'voir ce qui est arrêté',
      },
      needsTitle: 'Demande votre action', needsEmpty: 'Rien ne demande votre action pour le moment.', worthTitle: 'Bon à savoir',
      buttons: { addCost: 'Ajouter le coût', review: 'Vérifier', reviewPrices: 'Vérifier les prix', answer: 'Répondre', connect: 'Connecter', view: 'Voir' },
      goLive: (n: number) => `Passer en direct : ${n === 1 ? 'encore 1 étape' : `encore ${n} étapes`}, de notre côté`,
      changedTitle: 'Ce qui a changé et pourquoi',
      chartTitle: 'Vérifications de prix par jour',
      chartNote: 'Les barres comptent les vérifications selon le jour de leur décision. La carte « Vérifications de prix » compte aussi les répétitions encore en cours ; elle peut donc être plus élevée.',
      riskTitle: 'Propositions risquées ou données anciennes', riskNone: 'aucune',
      changedShadow: (period: string) => `Décisions ${period}, par cause — calculées en mode fantôme ; rien n’a été envoyé à votre boutique.`,
      changedLive: (period: string) => `Décisions ${period}, par cause.`,
      counted: (decisions: number, offers: number) => `${decisions} ${decisions === 1 ? 'décision' : 'décisions'} sur ${offers} ${offers === 1 ? 'offre' : 'offres'}`,
      floorHoldsNote: 'Vérifications de prix où votre plancher a fixé ou maintenu le prix, hausses jusqu’au plancher comprises ; « Votre plancher a bloqué » compte chaque baisse bloquée une fois, quel que soit le nombre de vérifications.',
      causes: { STOPS: 'Arrêts et pauses', DATA_QUALITY: 'Qualité des données', FLOOR_HOLDS: 'Fixé par votre plancher', STRATEGY_CHANGE: 'Changement de stratégie', COST_CHANGE: 'Coût unitaire et frais', COMPETITORS: 'Concurrence', OTHER: 'Vérifications planifiées et autres' },
      noChanges: (period: string) => `Aucune décision n’a été enregistrée ${period}.`,
      risk: {
        dangerous: (n: number) => `${n === 1 ? '1 proposition dangereuse a été arrêtée' : `${n} propositions dangereuses ont été arrêtées`} par vos limites (plus de 10 % au-delà d’une limite)`,
        stale: (text: string) => `Les données de la concurrence sont anciennes — ${text}`,
      },
      money: {
        CLEARANCE: (n: number) => `${n === 1 ? '1 offre est' : `${n} offres sont`} en déstockage — vente sous le seuil de rentabilité, volontairement`,
        BELOW_BREAK_EVEN: (n: number) => `${n === 1 ? '1 offre a' : `${n} offres ont`} un prix sous le seuil de rentabilité`,
      },
    },
    // Шаг 170 (#35): чеклист готовности к бою — «нельзя» (перевод откажет) и «не стоит» (советуем), у каждого пункта — своя выборка
    readiness: {
      title: 'Prêt à envoyer les prix ?',
      headline: {
        blocks: (n: number) => (n === 1 ? 'Un point empêche d’envoyer les prix sur ce compte.' : `${n} points empêchent d’envoyer les prix sur ce compte.`),
        advice: (n: number) => (n === 1 ? 'Rien n’empêche d’envoyer les prix ; un point mérite d’être réglé avant.' : `Rien n’empêche d’envoyer les prix ; ${n} points méritent d’être réglés avant.`),
        ready: 'Rien n’empêche d’envoyer les prix, et rien n’est à régler avant.',
      },
      badge: { blocks: 'Pas encore', advice: 'Prêt, avec conseils', ready: 'Prêt' },
      switchBlocked: 'Indisponible : le passage serait refusé — voir « Empêche le passage » ci-dessus.',
      blocksTitle: 'Empêche le passage', adviceTitle: 'À régler avant — le passage ne l’attend pas',
      fine: (list: string) => `Vérifié et correct : ${list}.`,
      storefrontCount: (storefront: string, n: number) => `${storefront} : ${n}`,
      checks: { NO_ACCESS: 'accès au canal', PROPERTY_UNKNOWN: 'ce que nous savons de la boutique', BOUNDS_UNREAD: 'limites de prix Amazon des offres activées', OFFERS_OFF: 'toutes les offres sont activées',
        NO_UNIT_COST: 'coût unitaire et frais', NO_STRATEGY: 'stratégies', NO_BOUNDS: 'prix minimum et maximum', AUTOMATED_PRICING: 'pas d’Amazon Automate Pricing', OTHER_TOOL: 'aucun autre outil ne change les prix', STALE_DATA: 'données de la concurrence à jour' },
      items: {
        liveWritesForbidden: 'Cet environnement n’envoie jamais de prix à un canal ; le mode fantôme continue ici.',
        revoked: 'L’accès au canal a été révoqué — reconnectez-le.',
        noAccess: 'Nous n’avons pas encore accès au canal — terminez la connexion.',
        unknownProperty: {
          DAY_BOUNDARY: (storefront: string) => `Nous confirmons comment ${storefront} date votre historique de prix, en général juste après votre première semaine en mode fantôme — vous n’avez rien à faire.`,
          PRICE_TAX_BASIS: (storefront: string) => `Nous confirmons si les prix sur ${storefront} incluent la taxe — vous n’avez rien à faire.`,
          QUANTITY_SCOPE: (storefront: string) => `Nous confirmons si un chiffre de stock sur ${storefront} couvre une boutique ou toute la région — vous n’avez rien à faire.`,
          other: (storefront: string) => `Nous confirmons un point sur ${storefront} — vous n’avez rien à faire.`,
        },
        boundsUnread: (n: number) => `${n === 1 ? '1 offre activée a' : `${n} offres activées ont`} des limites de prix min/max Amazon que nous ne pouvons pas lire — désactivez leur prix automatique ou retirez les limites dans Seller Central.`,
        offersOff: (n: number, total: number) => `${n} offres sur ${total} sont désactivées — l’essai ne calcule pas leur prix.`,
        noUnitCost: (n: number) => `${n === 1 ? '1 offre n’a' : `${n} offres n’ont`} pas de coût unitaire ni de frais — elles ne peuvent pas être activées.`,
        noStrategy: (n: number) => `${n === 1 ? '1 offre n’a' : `${n} offres n’ont`} pas de stratégie.`,
        noBounds: (n: number) => `${n === 1 ? '1 offre n’a' : `${n} offres n’ont`} pas de prix minimum ou maximum.`,
        automatedPricing: (n: number) => `${n === 1 ? '1 offre a' : `${n} offres ont`} Amazon Automate Pricing activé — nous ne calculons pas leur prix.`,
        otherTool: 'Vous nous avez indiqué qu’un autre outil change aussi les prix dans ce canal — deux outils de prix sur un canal se contrarient.',
        otherToolUnanswered: 'Dites-nous si un autre outil met à jour les stocks ou les prix dans ce canal.',
        staleData: (text: string) => `Les données de la concurrence sont anciennes — ${text}.`,
      },
    },
    // Шаг 169 (#36): «Why didn't my price change?» — только из сохранённых причин решений
    unchanged: {
      title: 'Pourquoi mon prix n’a-t-il pas changé ?', link: 'Pourquoi mon prix n’a-t-il pas changé ?',
      subtitle: 'À partir des décisions enregistrées pour cette offre : rien n’est deviné après coup.',
      lead: {
        UNCHANGED: (period: string) => `Le prix est resté le même — la dernière décision ${period} :`,
        CHANGED: (period: string) => `La dernière décision ${period} a fixé un nouveau prix :`,
      },
      none: (period: string) => `Aucune vérification de prix ${period}.`,
      noneWhen: 'Nous ignorons une offre tant que son prix automatique est désactivé, que la tarification est arrêtée ou que ses limites ne peuvent pas être calculées.',
      noneDetails: 'Une vérification a lieu à l’arrivée de nouvelles données de la concurrence, au recalcul planifié (au moins une fois par jour) ou quand le coût unitaire, les frais ou les limites de l’offre changent.', noneDetailsTitle: 'Ce qui déclenche une vérification de prix',
      since: (when: string) => `Depuis ${when}`,
      sinceAtLeast: (when: string) => `Au moins depuis ${when} — aucune décision antérieure n’est affichée ici`,
      lastChange: (price: string, when: string) => `Dernier changement de prix sur cette période : ${price}, ${when}`,
      evidence: 'Afficher «Pourquoi ce prix»', history: 'Décisions de cette offre sur cette période', openReceipt: 'Ouvrir «Pourquoi ce prix»',
      pickOffer: 'Pour demander pourquoi le prix d’une offre n’a pas changé, choisissez l’offre dans le filtre ci-dessus.',
    },
    competition: {
      pageTitle: 'Concurrence', back: '← Offres', link: 'Concurrence →', subtitle: 'Qui détient la Buy Box, où se situe votre offre, et pourquoi.',
      missingTitle: 'Offre introuvable', missingText: 'Ce lien ne mène à aucune offre de cet espace de travail.',
      noCompetitorData: (channel: string) => `${channel} ne nous fournit pas les offres concurrentes ; il n’y a donc rien à comparer ici — comme dans l’aperçu de la stratégie.`,
      noSnapshot: 'Aucune donnée de la concurrence n’a encore été lue pour cette offre. Elles apparaîtront à la première lecture.',
      nowTitle: 'En ce moment', observed: 'Vu', offersTitle: 'Offres des concurrents',
      holderSelf: 'Vous détenez la Buy Box', holderOther: (seller: string) => `${seller} détient la Buy Box`, holderNone: 'Personne ne détient la Buy Box en ce moment',
      holderUnknown: (channel: string) => `Détenteur de la Buy Box inconnu sur ${channel} (pour l’instant)`, holderUnknownWhy: 'Le canal donne le prix de la Buy Box, mais pas son détenteur.',
      buyBoxPrice: (amount: string) => `Prix de la Buy Box livraison comprise : ${amount}`,
      buyBoxPriceNoShipping: (amount: string) => `Prix de la Buy Box\u00a0: ${amount} (livraison non indiquée)`,
      columns: { seller: 'Vendeur', landed: 'Prix livraison comprise', shipping: 'Livraison', fulfilment: 'Expédié par', rating: 'Évaluation', buyBox: 'Buy Box', price: 'Prix' },
      // Шаг 96.2 [Р-146]: колонка из одного значения — фразой подписи, а не колонкой
      uniform: (column: string, value: string) => `${column} : ${value} — pour toutes les offres listées.`,
      noShipping: 'Le canal n’a pas indiqué la livraison pour certaines de ces offres : leurs prix sont sans livraison.',
      you: 'Vous', unnamedSeller: 'vendeur sans nom', buyBoxBadge: 'Buy Box', sellerPage: (seller: string) => `${seller} — ouvrir la page du vendeur dans un nouvel onglet`, notNamed: 'non indiqué',
      fulfilment: { channel: (channel: string) => channel === 'Amazon' ? 'Amazon (FBA)' : channel, merchant: 'Vendeur' },
      rating: (pct: string, count: number) => `${pct} (${count} avis)`,
      position: (rank: number, total: number) => `Votre offre est n° ${rank} sur ${total} par prix livraison comprise`,
      notListed: 'Votre offre ne figure pas parmi les offres listées par le canal',
      gapAbove: (amount: string) => `${amount} au-dessus du gagnant de la Buy Box, livraison comprise`, gapNone: 'Au prix du gagnant ou en dessous, livraison comprise',
      // Шаг 109 [Р-234]: купон — рядом с базовой ценой; стратегии считают по базовой
      withCoupon: (price: string) => `(${price} avec coupon)`,
      // Шаг 109 [Р-234, Р-235]: последняя сводка конкурентов канала — Buy Box по группам покупателей и купоны, со своим моментом
      summary: {
        title: (channel: string) => `Synthèse de la concurrence ${channel}`, observed: 'Au',
        segmentsTitle: 'Buy Box selon les vues des clients', viewsOf: (pct: string) => `${pct} des vues`,
        group: { PRIME: 'clients Prime', NON_PRIME: 'clients sans Prime', DEFAULT: 'statut Prime inconnu', OTHER: 'autres clients' },
        majority: (seller: string, pct: string) => `${seller} a la plupart des vues (${pct}) et compte comme détenteur de la Buy Box dans votre part.`,
        majoritySelf: (pct: string) => `Vous avez la plupart des vues (${pct}), ce qui compte comme vôtre dans votre part.`,
        noMajority: 'Aucun vendeur n’a plus de la moitié des vues, cette lecture ne compte donc pas dans votre part.',
        couponsTitle: 'Coupons',
        couponNote: 'Les prix sont décidés sur le prix de base\u00a0: un coupon s’active au paiement et tous les clients ne le voient pas.',
        // Шаг 109.1 [Р-71]: суммы предложений не в валюте витрины не печатаются — строка называет валюту, если она одна
        hiddenOffers: (n: number, currency: string | null) => `${n} ${n === 1 ? 'offre' : 'offres'} ${currency ? `en ${currency}` : 'dans d’autres devises'} ${n === 1 ? 'n’est pas affichée' : 'ne sont pas affichées'}`,
        note: (channel: string) => `${channel} indique dans cette synthèse l’offre de la Buy Box pour chaque groupe de clients. Le vendeur qui a plus de la moitié des vues compte comme détenteur de la Buy Box, et les prix sont décidés à partir de cette synthèse.`,
      },
      share: {
        title: 'Part de Buy Box', caption: 'D’après les lectures des données de la concurrence, pas d’après les ventes : chaque lecture compte jusqu’à la suivante, 24 heures au plus.',
        of: 'du temps où le détenteur de la Buy Box était connu : vous ÷ (vous + un autre vendeur + personne).', coverage: (pct: string) => `Les lectures couvrent ${pct} de la période.`,
        noData: 'Aucune lecture avec un détenteur connu sur cette période.',
        unknown: (channel: string) => `Non compté : ${channel} n’indique pas le détenteur de la Buy Box.`,
        limit: 'La part de Buy Box est conservée pour les 45 derniers jours.',
      },
      why: {
        title: 'Pourquoi pas dans la Buy Box',
        priceGap: (amount: string) => `Votre prix livraison comprise est supérieur de ${amount} à celui du gagnant.`,
        priceNotTheReason: 'Le prix n’est pas en cause : vous êtes au prix du gagnant livraison comprise, ou en dessous.',
        fulfilment: (channel: string) => `Le gagnant est expédié par ${channel === 'Amazon' ? 'Amazon (FBA)' : channel} — vous non.`,
        rating: (winner: string, own: string) => `L’évaluation vendeur du gagnant est de ${winner} ; la vôtre est de ${own}.`,
        floor: (floor: string) => `Descendre plus bas est bloqué par votre plancher ${floor}, pas par le moteur.`,
        footnote: 'La Buy Box ne se joue pas que sur le prix ; la part liée au prix est déjà optimisée par le moteur dans vos limites.',
      },
    },
    trace: {
      // Шаг 102 [Р-227]: квитанция в режиме распродажи называет, кто включил, когда и зачем
      clearanceBy: (who: string, when: string, note: string) => `Activé par ${who}, ${when}, note : « ${note} »`, clearancePill: 'Déstockage',
      // Шаг 97 [Р-218]: таблица конкурентов в шаге снимка и «кто подвинул цену»
      competitors: {
        title: 'Concurrents à ce moment', you: 'Vous', unnamedSeller: 'vendeur sans nom',
        filterHead: (competeWith: string, considered: number, total: number) => `Concurrence avec : ${competeWith} — ${considered} ${considered === 1 ? 'offre prise' : 'offres prises'} en compte sur ${total}`,
        filterUnknown: (n: number) => `${n} ${n === 1 ? 'exclue' : 'exclues'} : mode d’expédition inconnu`,
        excluded: { FILTER: 'exclue par votre filtre', UNKNOWN: 'mode d’expédition inconnu — exclue' },
        trigger: (seller: string, from: string, to: string) => `Déclenché par ${seller} : ${from} → ${to}`,
        triggerAppeared: (seller: string, price: string) => `Déclenché par ${seller} : apparu à ${price}`,
        triggerGone: (seller: string, price: string) => `Déclenché par ${seller} : a quitté la liste (était à ${price})`,
        noTrigger: 'Aucun concurrent n’a bougé depuis la lecture précédente — ou c’était la première.',
        chip: {
          DOWN: (seller: string, price: string) => `${seller} ↓ ${price}`, UP: (seller: string, price: string) => `${seller} ↑ ${price}`,
          APPEARED: (seller: string, price: string) => `${seller} nouveau ${price}`, GONE: (seller: string, price: string) => `${seller} parti ${price}`,
        },
        moved: { UP: 'hausse', DOWN: 'baisse', APPEARED: 'nouveau', GONE: 'parti' },
        was: (from: string, to: string) => `${from} → ${to}`,
        kept: (until: string | null) => `Les détails de la concurrence restent avec cette décision pendant 30 jours ; les données de la concurrence complètes sont conservées 18 mois${until ? `, jusqu’au ${until}` : ''} — le maximum autorisé pour les données du canal.`,
        expired: (until: string | null) => `Les détails de la concurrence ne sont plus conservés : ils restent 30 jours avec une décision. Les données de la concurrence complètes sont conservées 18 mois${until ? `, jusqu’au ${until}` : ''}.`,
      },
      missingTitle: 'Décision introuvable', missingText: 'Ce lien ne mène à aucune décision de prix de cet espace de travail. La liste montre chaque décision avec son explication.', pageTitle: 'Pourquoi ce prix', back: '← Changements de prix', noDecisions: 'Pas encore de décision de prix. Elles apparaissent dès que la tarification automatique ou le mode fantôme tourne pour une offre.',
      columns: { when: 'Quand', unit: 'Offre', outcome: 'Résultat', price: 'Prix', reason: 'Raison' }, why: 'Pourquoi ce prix',
      // Шаг 139 (BUG-02): «назад» квитанции называет экран, с которого её открыли
      backTo: (screen: string) => `← ${screen}`,
      meta: (unit: string, _id: string, when: string) => `${unit} · ${when}`,
      dangerousBadge: 'changement dangereux', limitNote: (text: string) => `Impossible d’expliquer davantage : ${text}`,
      status: { OK: 'réussi', STOP: 'arrêté', WARN: 'avec remarques', SKIPPED: 'non nécessaire', UNKNOWN: 'aucune donnée', SHADOW: 'retenu · fantôme' },
      marks: { PASS: '✓ réussi', FAIL: '✗ échoué', SKIPPED: '– ignoré', NOT_RUN: '· non vérifié', INFO: '•' },
      titles: { SNAPSHOT: 'Données de la concurrence', SANITY: 'Contrôle des données', ANCHORS: 'Contrôles de cohérence', STRATEGY: 'Stratégie', GATE: 'Contrôles de sécurité', WRITE_SHADOW: 'Non envoyé (mode fantôme)', WRITE: 'Envoi à votre boutique', CHANNEL: 'Confirmation du canal' },
      // Шаг 116 [Р-241]: повторы не пишутся строками журнала: строка называет их число
      checkedSince: (n: number, when: string) => `Même état sur ${n} ${n === 1 ? 'vérification de plus' : 'vérifications de plus'}, la dernière le ${when}`,
      checkedBefore: (n: number) => `Après ${n} ${n === 1 ? 'vérification' : 'vérifications'} sans changement d’état`,
      noOpNotExplained: 'Non conservé pour les décisions qui n’ont pas changé le prix',
      // Шаг 153 (#29): следующие станции того же решения — коротко, полная фраза — у первой
      notKept: 'Non conservé',
      noExplanation: 'Aucune explication n’est enregistrée pour cette décision',
      snapshotNotUsed: 'La stratégie n’utilise pas les données de la concurrence',
      snapshotSummary: (source: string, observed: string) => `${source}, observation : ${observed}`,
      // шаг 93: источник без слов в словаре — общими словами, а не кодом
      sourceUnnamed: 'Données de la concurrence du canal',
      source: 'Source', observed: 'Observé', readingAge: 'Âge lors de la décision', ageValue: (min: number) => (min < 1 ? 'moins d’une minute' : `${min} min`),
      ageQuiet: (min: number) => `${min} min — plus de 15 minutes : une lecture aussi ancienne ne sert qu’à un palier de hausse tant que la Buy Box est à vous`,
      refExpired: 'lien expiré',
      sanityMissing: 'Le résultat du contrôle des données n’a pas été enregistré avec les données de la concurrence',
      warning: 'Avertissement',
      sanityTitle: (_ruleset: string) => 'Contrôle des données',
      sanityAccepted: (checks: number, warnings: number) => `Données de la concurrence acceptées : ${checks} règles vérifiées${warnings ? `, ${warnings} avertissements` : ''}`,
      anchorNotRun: 'non vérifié : le contrôle s’est arrêté avant', anchorPassed: 'réussi',
      assignedHow: 'Comment elle a été attribuée', assignedByDefault: (account: string, who: string, when: string) => `Par la règle par défaut de ${account}, définie par ${who}, ${when}`,
      someone: 'un membre de cet espace de travail', someAccount: 'un compte du canal',
      anchorsUsed: (list: string) => `Utilisés : ${list}`, noAnchor: 'Aucun repère n’a été utilisé',
      proposed: (price: string, change: string | null, text: string) => `Proposé ${price}${change ? ` (${change})` : ''} : ${text}`,
      keep: (text: string) => `Maintenir le prix : ${text}`,
      strategy: 'Stratégie', trigger: 'Déclencheur', before: 'Prix avant', boundsAtStrategy: 'Limites au moment du calcul', step: 'Étape du calcul', notRun: 'non vérifié : décidé avant',
      gateOrderUnknown: 'L’ordre des contrôles finaux du prix n’est pas connu pour cette décision',
      floor: 'Plancher', ceiling: 'Plafond', minMargin: 'Marge minimale', fx: 'Taux de change du coût', deviation: 'Écart par rapport à la limite',
      deviationValue: (pct: string, dangerous: boolean) => `${pct} au-delà de la limite — ${dangerous ? 'rejeté, un changement dangereux (plus de 10%)' : 'rejeté ; le prix n’a pas changé'}`,
      // Шаг 137 (INV-03): в распродаже нижнюю границу заменяет пол распродажи
      boundsInClearance: (range: string, floor: string) => `${range} ; en mode déstockage, le plancher de déstockage ${floor} remplace la limite inférieure`,
      priceStop: 'Arrêt de la tarification', priceStopValue: (scope: string, when: string) => `${scope} depuis ${when}`,
      channelHalt: 'Suspension du site', channelHaltValue: (when: string) => `depuis ${when}`,
      headlineApplied: (price: string) => `Le prix ${price} a été fixé et appliqué par le canal`,
      headlineApproved: (price: string, status: string) => `Le prix ${price} a été approuvé ; envoi à votre boutique : ${status}`,
      headlineNoWrite: (price: string) => `Le prix ${price} a été approuvé, mais aucune mise à jour n’a été créée pour votre boutique`,
      // Шаг 147 (#24): краткий вид квитанции и блок доказательств
      // Шаг R4 (трек R): «What decided it», заголовок станций, пометка решающей станции и счёт проверок
      decidedTitle: 'Ce qui a décidé', decidingStep: 'étape décisive', stepsTitle: (n: number) => `Comment le prix a été décidé · ${n} étapes`,
      tally: (passed: number, total: number, skipped: number, failed: number) => `${passed} sur ${total} réussis${failed ? `, ${failed} échoués` : ''}${skipped ? `, ${skipped} ignorés` : ''}`,
      headlineNoChange: (text: string) => `Le prix est resté inchangé : ${text}`,
      // Шаг 214 (D-10): у цены, удержанной тенью, шапка квитанции — «было → стало (изменение) · Not sent (shadow mode)»
      verdictShadow: 'Non envoyé · mode fantôme',
      headlineShadowProposed: (held: string | null, store: string | null) => `Déjà proposé ${held ?? 'plus tôt'}, retenu en mode fantôme ; ${store ? `le prix de votre boutique reste ${store}` : 'le prix de votre boutique n’a pas changé'}`,
      shadowStore: (price: string) => `Le prix de votre boutique reste ${price}.`, shadowStoreUnknown: 'Le prix de votre boutique n’a pas changé.',
      nothingSent: 'Rien n’a été envoyé au canal', noReply: 'Aucune réponse attendue', replyNotShown: 'La réponse n’est plus affichée ici', writeMissing: 'Le prix a été approuvé ; sa mise à jour n’est plus affichée ici — les mises à jour terminées restent sur cet écran environ une journée',
      writeDetail: (status: string, sent: string | null) => `${status}${sent ? ` ; envoyé le ${sent}` : ''}`,
      writeMeta: (version: number, attempts: number) => `version ${version} · ${attempts} ${attempts <= 1 ? 'tentative' : 'tentatives'}`,
      endReason: 'Terminé parce que', divergence: 'Écart',
      channelBoundsHeld: { label: 'Limites de prix Amazon', text: (when: string) => `Cette offre a sur Amazon des prix minimum et maximum (constatés le ${when}) dont nous n’avons pas pu lire les valeurs : ce prix est retenu et n’est pas envoyé, en réel aussi, pas seulement en fantôme.` },
      channelApplied: (price: string, when: string) => `Le canal a appliqué ${price} (accepté le ${when})`,
      channelAccepted: (price: string, when: string) => `Le canal a accepté ${price} le ${when} ; application pas encore confirmée`,
      channelWaiting: (when: string) => `Aucune réponse du canal depuis ${when}`,
      channelNotApplied: 'Le canal a accepté la mise à jour, mais le prix n’a pas été appliqué',
      channelNotConfirmed: (status: string) => `Aucune confirmation du canal — état de la mise à jour : ${status}`,
    },
    rejected: {
      pageTitle: 'Changements arrêtés',
      headline: (adjusted: number, rejected: number, dangerous: number) => `Vos limites ont ajusté ${adjusted} ${adjusted === 1 ? 'prix' : 'prix'} à la limite et rejeté ${rejected} ${rejected === 1 ? 'proposition' : 'propositions'}${dangerous > 0 ? `, dont ${dangerous} dangereuses` : ''}`,
      summary: (s: { dangerous: number; adjusted: number; rejected: number; unresolvable: number; limiterHolds: number; stops: number; inputRejects: number; halts: number }) =>
        `Ajustés à la limite : ${s.adjusted} · rejetés : ${s.rejected} (dangereux, plus de 10% au-delà d’une limite : ${s.dangerous}) · limite impossible à calculer : ${s.unresolvable} · limites de palier et de fréquence : ${s.limiterHolds} · arrêtés par une personne : ${s.stops} · données de la concurrence rejetées : ${s.inputRejects} · suspensions de site : ${s.halts}`,
      // Шаг 68 (K10): пустой экран объясняет, что значит пустота и когда здесь что-то появится
      none: 'Rien n’a été ajusté, rejeté ni bloqué ces 7 derniers jours. Chaque fois qu’une limite, une personne ou la vérification des données ajuste, rejette ou bloque un prix, il apparaît ici avec la raison.',
      kinds: { GATE: 'Contrôles de sécurité', STRATEGY_CAP: 'Stratégie ramenée à une limite', WRITE_RECHECK: 'Nouveau contrôle à l’envoi', STOP: 'Arrêté par une personne', INPUT: 'Contrôle des données', HALT: 'Suspension du site' },
      dangerousMark: 'dangereux',
      // Шаг 96.2: одна пилюля состояния, одна история цены, короткая причина с чипом «×N · период», счётчики чипами, фильтр по причине
      stateColumn: 'État', historyColumn: 'Prix', historyLegend: 'avant → voulu → fixé',
      stats: { dangerous: 'Dangereux', adjusted: 'Ajustés à la limite', rejected: 'Rejetés', unresolvable: 'Limite non calculable', floorAboveCeiling: 'Plancher au-dessus du plafond', limiterHolds: 'Limites de palier et de fréquence', stops: 'Arrêtés par une personne', inputRejects: 'Données de la concurrence rejetées', halts: 'Suspensions de site' },
      statsLabel: 'Décisions de cette période, par catégorie',
      filters: { label: 'Afficher une seule raison', clear: 'Afficher toutes les raisons' },
      repeat: (n: number, period: string) => `×${n} · ${period}`,
      // решение владельца по G2: одно значение у всех строк страницы — фразой в подписи таблицы, а не колонкой
      uniformState: 'Toutes les lignes ci-dessous :', uniformReason: (category: string) => `Raison de toutes les lignes ci-dessous : ${category}`, eachRepeat: (chip: string) => `${chip} chacune`,
      columns: { when: 'Quand', where: 'Où', kind: 'Arrêté par', proposed: 'Proposé', before: 'Avant', change: 'Variation', limit: 'Limite', deviation: 'Au-delà de la limite', reason: 'Raison' },
      path: 'Pourquoi ce prix',
      limitMin: (amount: string) => `votre prix minimum ${amount}`, limitFloor: (amount: string) => `plancher de marge ${amount}`, limitClearance: (amount: string) => `plancher de déstockage ${amount}`, limitMax: (amount: string) => `votre prix maximum ${amount}`,
      productRef: (marketplace: string, ref: string) => `${marketplace} · produit ${ref}`,
    },
    // Шаг 94: почему кнопка формы недоступна — подсказкой при наведении и строкой под рядом кнопок
    forms: {
      why: {
        name: 'Saisissez d’abord un nom.',
        source: 'Choisissez d’abord une source.',
        file: 'Choisissez d’abord un fichier.',
        jobRunning: 'Attendez la fin de l’opération en cours.',
        confirmSideEffect: 'Confirmez d’abord l’effet de bord de ce canal.',
        selectOffers: 'Sélectionnez d’abord au moins une offre.',
        previewFirst: 'Affichez d’abord l’aperçu : l’enregistrement applique exactement ce que l’aperçu a montré.',
        storefront: 'Choisissez d’abord au moins un site.',
        typeName: 'Saisissez d’abord exactement l’identifiant affiché ci-dessus.',
        chooseOther: 'Choisissez d’abord une autre stratégie.',
        period: 'Saisissez d’abord les deux dates.',
        note: (min: number) => `Saisissez d’abord une note d’au moins ${min} caractères.`,
      },
    },
    offerPicker: {
      search: 'Rechercher une offre (SKU, EAN, nom)', choose: 'Offre',
      found: (n: number) => `${n} ${n === 1 ? 'offre trouvée' : 'offres trouvées'}`,
      /** Шаг 84.1: счётчик — о предложениях в выпадающем списке, а не о записях ленты рядом: слово «offers» говорит это прямо */
      narrow: (shown: number, total: number) => `${shown} offres sur ${total} dans la liste — affinez la recherche`,
    },
    bounds: {
      /** Шаг 96 (В20): со страницы предложения — в правку границ с этим предложением */
      changeFloor: 'Modifier ce plancher',
      feeUsed: 'le plancher est calculé à partir de celle-ci (l’estimation la plus élevée)',
      feeEstimate: (source: string, rate: string, fixed: string, scheduleVersion: string | null) => `${source} : ${rate} + ${fixed}${scheduleVersion ? ` (${scheduleVersion})` : ''}`,
      indexColumns: { offer: 'Offre', min: 'Prix minimum', max: 'Prix maximum', floor: 'Plancher' }, missingTitle: 'Offre introuvable', missingText: 'Ce lien ne mène à aucune offre de cet espace de travail. La liste montre les limites de chaque offre.', pageTitle: 'Limites et prix plancher', back: '← Coûts et planchers',
      minPrice: 'Prix minimum', maxPrice: 'Prix maximum', minMargin: 'Marge minimale', marginNotSet: 'non définie — le plancher est au moins le seuil de rentabilité dès que le coût unitaire est déclaré',
      marginAtLeast: (pct: string) => `marge d’au moins ${pct}`, marginSuspended: 'ne s’applique pas tant que le déstockage est actif', effectiveFloor: 'Plancher effectif', costAndFees: 'Coût et commissions',
      columns: { part: 'Composante', amount: (currency: string) => `Montant, ${currency}`, formula: 'Mode de calcul' },
      exactMargin: (text: string) => `Marge exacte : ${text}.`, balance: (ok: boolean): string => (ok ? 'Taxe, commissions, coût et marge correspondent au prix au centime près.' : 'Taxe, commissions, coût et marge NE correspondent PAS au prix — erreur de calcul.'),
      // Шаг 149 (#27): сверху — главное; расчёт пола — панелью
      glance: 'En un coup d’œil', calculation: 'Comment le plancher est calculé',
      calculator: 'Vérifier avec le calculateur de commissions du canal',
      fxText: (rate: string, quote: string, date: string, from: string, to: string, up: boolean) => `1 EUR = ${rate} ${quote} (taux BCE du ${date}) : ${from} → ${to}, arrondi ${up ? 'au centime supérieur' : 'au centime le plus proche'}`,
      noPrice: 'aucun prix', price: 'Prix sur le site', priceGross: 'TTC, TVA incluse', priceNet: 'HT, taxe de vente ajoutée au paiement',
      vat: (pct: string) => `TVA ${pct}`, vatFormula: (price: string, factor: string) => `${price} − ${price} ÷ ${factor}`,
      salesTax: 'Taxe de vente', salesTaxFormula: 'ne fait pas partie du prix sur le site et n’est pas un revenu', net: 'Revenu net', netFormula: 'base de la marge',
      fee: (pct: string) => `Commission du canal ${pct}`, feeFormula: (price: string, pct: string, gross: boolean) => `${price} × ${pct} — du prix sur le site${gross ? ' TVA incluse' : ''} (à vérifier avec le barème du canal)`,
      fixedFee: 'Commission fixe', fixedFeeFormula: 'par vente, selon le barème du canal', cost: 'Coût unitaire', costFormula: 'un montant par pièce',
      margin: 'Marge', marginFormula: (net: string, fee: string, fixed: string, cost: string) => `${net} − ${fee} − ${fixed} − ${cost}`,
      marginNotComputed: 'non calculable', marginOfNet: (pct: string) => `${pct} du revenu net`,
      roundingNote: 'Les montants sont arrondis au centime le plus proche (la moitié vers le haut) ; le pourcentage de marge est calculé exactement comme au contrôle final du prix, puis arrondi vers le bas',
      boundSource: (_ids: string) => 'votre réglage', boundUnresolved: 'non défini',
      marginUnavailable: (cause: string) => `non calculable : ${cause} — d’ici là, chaque prix est rejeté`,
      floorNoMin: 'Le prix minimum n’est pas défini — la tarification automatique ne peut pas être activée',
      floorFromMargin: (pct: string, min: string) => `marge minimale ${pct} : au-dessus de votre prix minimum ${min}`, floorFromMin: 'issu de votre prix minimum',
      floorFromBreakEven: (min: string) => `seuil de rentabilité : au-dessus de votre prix minimum ${min}`,
      floorFromClearance: (min: string) => `plancher de déstockage : remplace votre prix minimum ${min} et le plancher de marge tant que le déstockage est actif`,
      frozen: (floor: string, max: string) => `Plancher au-dessus du plafond — prix gelés. Votre plancher ${floor} dépasse votre prix maximum ${max} : aucun prix ne convient et aucun changement de prix n’est envoyé. Relevez le prix maximum ou activez le déstockage.`,
      // Шаг 107 [Р-233]: рамки цены, заданные продавцом в самом канале (Amazon Min/Max на SKU), рядом с нашими
      channelBounds: {
        title: 'Limites de prix du canal',
        lead: 'Le minimum et le maximum définis pour cette offre sur le canal lui-même. À un prix en dehors, le canal désactive l’offre.',
        min: 'Minimum du canal', max: 'Maximum du canal', notSetSide: 'non défini',
        notProvided: 'Non fournies par le canal.',
        notSet: (when: string) => `Aucune définie sur le canal (constaté le ${when}). Le canal peut tout de même appliquer des limites qu’il n’affiche pas.`,
        notRead: (when: string) => `Définies sur le canal (constaté le ${when}), mais les valeurs n’ont pas été lues. Les décisions sont calculées ; les nouveaux prix de cette offre sont retenus et ne sont pas envoyés tant que les limites ne sont pas retirées dans Seller Central ou que leurs valeurs ne peuvent pas être lues.`,
        notReadLive: (when: string) => `Définies sur le canal (constaté le ${when}), mais les valeurs n’ont pas été lues. En mode réel, la tarification automatique de cette offre ne peut pas être activée tant que les limites ne sont pas retirées dans Seller Central ou que leurs valeurs ne peuvent pas être lues.`,
        seen: (when: string) => `Constaté le ${when}.`,
        withoutShipping: 'Hors livraison : comparées à votre plancher et à votre prix maximum, eux aussi hors livraison.',
        inside: 'Votre plancher et votre prix maximum sont dans les limites du canal.',
        belowMin: (floor: string, min: string) => `Sous le minimum du canal lui-même — le canal désactivera cette offre. Votre plancher ${floor} est sous le minimum du canal ${min} ; les prix sous ${min} ne sont pas envoyés.`,
        belowMinClearance: (floor: string, min: string) => `Sous le minimum du canal lui-même — le canal désactivera cette offre. Votre plancher de déstockage ${floor} est sous le minimum du canal ${min} ; les prix sous ${min} sont envoyés, comme vous l’avez confirmé en activant le déstockage.`,
        aboveMax: (max: string, channelMax: string) => `Au-dessus du maximum du canal lui-même — le canal désactivera cette offre. Votre prix maximum ${max} dépasse le maximum du canal ${channelMax} ; les prix au-dessus de ${channelMax} ne sont pas envoyés.`,
      },
      // Шаг 187 (письмо Мердана 28.11, §5)
      costEntry: {
        title: 'Coût unitaire et commissions',
        intro: 'Saisissez-les pour cette offre, sans tableur. Chaque enregistrement crée une nouvelle version du coût unitaire et le plancher est recalculé. Pour de nombreuses offres à la fois, utilisez l’import dans Coûts et planchers.',
        unitCost: (currency: string) => `Coût unitaire (${currency})`,
        feePercent: 'Commission du canal (% du prix)',
        fixedFee: (currency: string) => `Commission fixe par vente (${currency})`,
        keepHint: 'Un champ vide garde sa valeur actuelle.',
        save: 'Enregistrer',
        saved: 'Enregistré. Le plancher est calculé avec les nouvelles valeurs.',
        readOnly: 'Seul le propriétaire ou un gestionnaire peut modifier le coût unitaire et les commissions.',
        otherCurrency: (amount: string) => `Le coût unitaire actuel est de ${amount}. Saisissez-le dans la devise de l’offre pour le remplacer.`,
        why: { nothing: 'Saisissez au moins une valeur', invalid: 'Vérifiez les montants : nombres avec deux décimales au plus, la commission sous 100 %' },
        causes: {
          NOTHING_TO_SAVE: 'Rien à enregistrer : saisissez au moins une valeur.',
          AMOUNT_INVALID: 'Un montant n’est pas valide : nombres avec deux décimales au plus, la commission sous 100 %.',
          SCOPE_NOT_FOUND: 'Cette offre est introuvable.',
          CURRENCY_MISMATCH: 'Les montants sont uniquement dans la devise de l’offre.',
          COST_REQUIRED: 'Saisissez d’abord le coût unitaire : une commission seule n’a rien à quoi se rattacher.',
          MFA_REQUIRED_WINDOW: 'Plus de cinq offres ont été modifiées au cours des dix dernières minutes : connectez-vous avec l’authentification à deux facteurs (2FA) pour continuer.',
          FORBIDDEN: 'Votre rôle ne peut pas modifier le coût unitaire ni les commissions.',
        },
      },
      // Шаг 102 [Р-227]: режим распродажи на странице пола
      clearance: {
        title: 'Plancher de déstockage — autoriser la vente sous le seuil de rentabilité',
        intro: 'Pour le stock à écouler. Tant que le déstockage est actif, ce plancher remplace votre prix minimum et le plancher de marge ; le prix maximum, la limite de palier, la fréquence des changements et tous les contrôles restent.',
        breakEven: 'Seuil de rentabilité', breakEvenUnknown: 'non calculable : le coût unitaire, la commission ou le taux de TVA manque',
        floor: 'Plancher de déstockage', floorHint: 'Un plancher absolu : le prix ne descend jamais en dessous tant que le déstockage est actif.',
        lossPerUnit: 'Perte par unité', noLoss: 'aucune — à ce plancher une vente couvre encore ses coûts',
        maxLoss: 'Perte totale maximale', stock: (pieces: number) => `avec le stock actuel de ${pieces} ${pieces === 1 ? 'unité' : 'unités'}`, stockUnknown: 'stock inconnu — seule la perte par unité est affichée',
        ack: (breakEven: string) => `Je comprends : chaque vente sous ${breakEven} fait perdre de l’argent`,
        // Шаг 107 [Р-233]: пол распродажи ниже Min канала — предупреждение до галочки; цена всё равно уходит (решение владельца)
        channelMinWarning: (floor: string, min: string) => `Le minimum du canal lui-même pour cette offre est ${min}. Avec un plancher de déstockage de ${floor}, les prix sous ${min} sont tout de même envoyés, et le canal désactivera cette offre à ces prix.`,
        ackWithChannel: (breakEven: string, min: string) => `Je comprends : chaque vente sous ${breakEven} fait perdre de l’argent, et sous ${min} le canal désactive cette offre`,
        note: 'Pourquoi', noteHint: 'Obligatoire — conservé dans le journal d’audit avec votre nom.', notePlaceholder: 'Écouler le stock d’été',
        endsAt: 'Terminer automatiquement', endsAtHint: 'Facultatif — après cette date, le plancher redevient le plancher calculé.',
        enable: 'Activer le déstockage', addCosts: 'Ajouter le coût unitaire et les commissions', mfaHint: 'Déplace le plancher : l’authentification à deux facteurs (2FA) est requise.', readOnly: 'Seul le propriétaire ou un responsable peut activer le déstockage.',
        on: 'Le déstockage est actif', onBy: (who: string, when: string) => `Activé par ${who}, ${when}`, onNote: (note: string) => `Note : « ${note} »`, onEnds: (when: string) => `Se termine automatiquement ${when}`,
        disable: 'Désactiver le déstockage',
        returns: (floor: string, steps: number, minutes: number) => (steps === 0
          ? `Le plancher revient à ${floor} immédiatement ; le prix est déjà au plancher ou au-dessus.`
          : `Le plancher revient à ${floor} immédiatement ; le prix y remonte en environ ${steps} ${steps === 1 ? 'palier' : 'paliers'} (~${minutes} minutes).`),
        enabled: 'Le déstockage est actif.', disabled: 'Le déstockage est désactivé.',
        history: 'Journal du déstockage', columns: { when: 'Quand', what: 'Quoi', who: 'Qui', note: 'Note' }, system: 'automatiquement',
        actions: { ENABLE: (floor: string) => `Activé, plancher ${floor}`, DISABLE: 'Désactivé', EXPIRE: 'Terminé à sa date' },
        causes: {
          ACK_REQUIRED: 'Cochez la case : chaque vente sous le seuil de rentabilité fait perdre de l’argent.', NOTE_REQUIRED: 'Indiquez pourquoi l’offre est déstockée.',
          FLOOR_INVALID: 'Le plancher de déstockage doit être supérieur à zéro et ne pas dépasser votre prix maximum.', CURRENCY_MISMATCH: 'Le plancher de déstockage doit être dans la devise de l’offre.',
          ENDS_IN_PAST: 'La date de fin doit être dans le futur.', BREAK_EVEN_UNKNOWN: 'La perte ne peut pas être calculée : ajoutez d’abord le coût unitaire et les commissions.', MFA_REQUIRED: 'Le déstockage déplace le plancher : connectez-vous avec l’authentification à deux facteurs (2FA) et réessayez.',
          NOT_ACTIVE: 'Le déstockage n’est pas actif pour cette offre.',
        },
      },
      unitCost: 'Coût unitaire', costProfile: (_id: string) => 'tel que vous l’avez déclaré', feeRate: 'Commission du canal', feeOfPrice: 'du prix sur le site', perSale: 'par vente',
      floorBreakdown: 'Détail du plancher effectif', currentBreakdown: 'Détail du prix actuel',
      calculatorSteps: (vat: boolean) => [
        'Saisissez dans le calculateur de commissions du canal le prix sur le site indiqué dans le détail du plancher',
        'Comparez le pourcentage de commission et la commission fixe',
        vat ? 'Comparez la TVA : le calculateur la déduit du prix TVA incluse' : 'La taxe de vente n’intervient pas dans le calculateur',
        'La marge doit correspondre au centime près ; un écart signifie que le barème des commissions doit être vérifié',
      ],
    },
    strategies: {
      importAction: 'Importer les attributions de stratégie ↓',
      // Шаг 94: пояснения под полями черновика — что параметр делает, а не скобки в подписи
      captions: {
        name: 'Votre nom pour la stratégie ; il apparaît dans les listes et dans Pourquoi ce prix.',
        priceMinor: 'Le prix que garde l’offre — toujours dans vos limites.',
        targetMarginBp: 'La marge visée par le prix, après coût unitaire et commissions.',
        undercutMinor: 'De combien descendre sous le prix concurrent.',
        atBound: 'Ce qui se passe quand la cible tombe hors de vos limites.',
        scope: 'Quelles offres concurrentes comptent.',
        deadbandMinor: 'Les changements plus petits ne sont pas appliqués — le prix ne fait pas le yo-yo.',
        holdWhenWinning: 'Tant que la Buy Box est à vous, le prix n’est pas baissé.',
        compareLanded: 'Comparer les prix livraison comprise.',
        fulfillmentHandicapMinor: 'Descendre de ce montant en plus quand le canal expédie pour le gagnant et pas pour vous (par exemple FBA). 0 — pas d’écart supplémentaire.',
        creepUp: 'Désactivé par défaut. Tant que vous détenez la Buy Box, le prix monte d’un palier à chaque recalcul planifié ; après l’avoir perdue, il revient en arrière et marque une pause.',
        creepStepBp: 'Chaque hausse, en pourcentage du prix ; jamais plus que la limite de palier de vos garde-fous.',
        anchor: 'Le prix concurrent dont part la cible. « Le plus bas des deux » prend le plus bas entre le prix de la Buy Box et le prix le plus bas.',
        competeWith: 'Quelles offres concurrentes comptent, selon qui les expédie. Une offre dont le canal n’indique pas le mode d’expédition est écartée et comptée.',
        // Шаг 176 [Р-256]: про Walmart — только пространству с аккаунтом Walmart; клиентский тенант при «только Amazon US» его не видит
        competeWithWalmart: 'Walmart n’indique pas qui expédie une offre : le filtre n’y est pas disponible.',
      },
      /** Шаг 178 (#39): колонка таблицы выбора назначения — стратегия предложения и его режим */
      pickColumns: { strategy: 'Stratégie et mode' },
      pageTitle: 'Stratégies', inUse: 'Stratégies utilisées', offers: 'Offres', draftTitle: 'Brouillon', name: 'Nom', type: 'Type',
      types: { FIXED: 'Prix fixe', TARGET_MARGIN: 'Marge cible', MATCH_BUYBOX: 'S’aligner sur la Buy Box', BEAT_LOWEST: 'Battre le prix le plus bas', WIN_BUYBOX: 'Remporter la Buy Box' },
      fields: { priceMinor: 'Prix', targetMarginBp: 'Marge, %', undercutMinor: 'Écart à la baisse', deadbandMinor: 'Seuil', holdWhenWinning: 'Maintenir si Buy Box gagnée', atBound: 'Hors limites', scope: 'Comparer avec', compareLanded: 'Livraison comprise',
        fulfillmentHandicapMinor: 'Handicap logistique', creepUp: 'Hausse si Buy Box gagnée', creepStepBp: 'Palier de hausse, %', anchor: 'Référence', competeWith: 'Concurrence avec' },
      // Шаг 97 [Р-219]: что делает «Win the Buy Box» — карточка типа
      winBuyboxAbout: 'Sans la Buy Box : le prix passe sous celui du gagnant, livraison comprise. Avec la Buy Box : le prix reste — ou, si vous l’activez, monte d’un palier par période jusqu’à la perte de la Buy Box, puis revient en arrière. Vos limites, votre limite de palier et les contrôles s’appliquent toujours ; la victoire n’est pas garantie.',
      atBound: { CAP: 'utiliser la limite', HOLD: 'maintenir le prix' }, scopes: { VISIBLE_TOP_N: 'les offres visibles', MARKET: 'tout le marché' },
      anchors: { BUYBOX: 'Prix de la Buy Box', LOWEST: 'Prix le plus bas', LOWER_OF_TWO: 'Le plus bas des deux' }, competeWithOptions: { ALL: 'Toutes', CHANNEL: 'FBA uniquement', MERCHANT: 'FBM uniquement' },
      anchorsInline: { BUYBOX: 'prix de la Buy Box', LOWEST: 'prix le plus bas', LOWER_OF_TWO: 'le plus bas des deux' }, competeWithInline: { ALL: 'toutes', CHANNEL: 'FBA uniquement', MERCHANT: 'FBM uniquement' },
      problems: { REQUIRED: 'obligatoire', NOT_A_WHOLE_AMOUNT: 'un montant comme 19.99 ou un pourcentage comme 12.5', OUT_OF_RANGE: 'hors plage', UNKNOWN_TYPE: 'type inconnu', UNSUPPORTED_TYPE: 'non calculé par le moteur' },
      pick: 'Offres pour l’aperçu', preview: 'Aperçu sur ces offres', save: 'Enregistrer et attribuer', saveHint: 'L’enregistrement n’est possible que pour l’aperçu affiché : le serveur le recalcule et refuse si quoi que ce soit a changé.',
      columns: { offer: 'Offre', asOf: 'Données du', current: 'Actuel', proposed: 'Proposé', final: 'Prix final', change: 'Variation', outcome: 'Résultat', reason: 'Pourquoi' },
      headline: (s: { changes: number; unchanged: number; rejected: number; dangerous: number; notEvaluated: number }) =>
        `Changeraient : ${s.changes} · inchangées : ${s.unchanged} · rejetées à vos limites : ${s.rejected}${s.dangerous ? ` (dangereuses : ${s.dangerous})` : ''} · non calculées : ${s.notEvaluated}`,
      asOfSnapshot: (when: string) => `données de la concurrence du ${when}`, asOfNow: (when: string) => `sans données de la concurrence, ${when}`, notEvaluated: 'Non calculé',
      unavailable: (text: string) => `Le canal ne fournit pas ce dont cette stratégie a besoin : ${text}`,
      dangerous: 'dangereux', saved: (version: number, offers: number) => `Enregistrée en version ${version}, attribuée à ${offers} ${offers === 1 ? 'offre' : 'offres'}.`,
      noRight: 'Votre rôle peut prévisualiser les stratégies, mais pas les enregistrer.',
      usedBy: (n: number) => `— ${n} offres au total`,
      offersOn: (n: number, where: string) => `${n} ${n === 1 ? 'offre' : 'offres'} · ${where}`, showOffers: 'Afficher les offres', hideOffers: 'Masquer les offres',
      moreOffers: (n: number) => `et ${n} de plus`, you: 'vous',
      unnamed: 'sans nom', versionShort: (n: number) => `v${n}`, notUsed: 'non attribuée',
      newStrategy: 'Nouvelle stratégie', newVersion: 'Nouvelle version', editing: (name: string, version: number) => `Nouvelle version de « ${name} » (après la version ${version})`,
      selectAllCatalog: (n: number) => `Les ${n} offres du catalogue — y compris celles des autres pages`,
      selectPage: (n: number) => `Sélectionner les ${n} de cette page`,
      selectNone: 'Tout désélectionner', notAssignable: 'attribution impossible',
      selectionCount: (n: number, total: number) => `Sélection : ${n} offres sur ${total}`,
      selectionWhole: (total: number) => `Sélection : les ${total} offres du catalogue`,
      selectionNone: 'Aucune sélection',
      selectionReset: 'Changer de page ou de filtre efface la sélection de lignes individuelles.',
      channelPricingTitle: 'Offres dont le canal fixe lui-même le prix',
      channelPricingIntro: 'Repérées à la lecture des offres du compte, avant toute attribution de stratégie. Désactivez d’abord la tarification automatique du canal ou les limites du canal ; d’ici là, la base de données refuse toute stratégie.',
      noOffers: 'Pas encore d’offres : une stratégie s’attribue aux offres une fois qu’un compte du canal est connecté et que ses offres sont trouvées.', channelPricingNone: 'Le canal ne fixe lui-même le prix d’aucune offre — chaque offre peut recevoir une stratégie.',
      channelPricingMore: (n: number) => `…et ${n} de plus.`,
      blockedUnavailable: 'Enregistrement impossible : le canal ne fournit pas les données de la concurrence dont cette stratégie a besoin pour au moins une offre.',
      blockedChannelPricing: (offers: string) => `Enregistrement impossible : le canal fixe lui-même le prix de ces offres — ${offers}.`,
      confirmTitle: (offers: number) => `Enregistrer et attribuer à ${offers} ${offers === 1 ? 'offre' : 'offres'} ?`,
      confirmText: 'L’aperçu affiché est enregistré comme nouvelle version ; les prix de ces offres sont calculés avec elle dès la prochaine évaluation.',
      confirmSave: 'Oui, enregistrer et attribuer', cancel: 'Annuler',
      rePreviewed: 'Les offres ont changé depuis l’aperçu. L’aperçu a été relancé — vérifiez-le et enregistrez de nouveau.',
      sample: (shown: number, total: number) => `Aperçu de ${shown} offres sur ${total} : la stratégie est appliquée aux ${total}. La base de données vérifie chaque offre individuellement.`,
      // Шаг 150 (#27): таблица стратегий — колонки, цель по типу с пояснением, раскрытие параметров и версий
      table: { strategy: 'Stratégie', goal: 'Objectif', offers: 'Offres', lastChange: 'Dernière modification', actions: 'Actions' }, details: 'Détails',
      goals: { FOLLOW_MARKET: 'Suivre le marché', PROTECT_MARGIN: 'Protéger la marge', FIXED_PRICE: 'Prix fixe' },
      goalHints: {
        FOLLOW_MARKET: 'Suit les prix des concurrents, jamais sous votre plancher ni au-dessus de votre prix maximum.',
        PROTECT_MARGIN: 'Vise une marge au-dessus de votre coût unitaire et des frais, entre votre plancher et votre prix maximum.',
        FIXED_PRICE: 'Garde le prix que vous fixez, entre votre plancher et votre prix maximum.',
      },
      versionsTitle: 'Versions', statuses: { DRAFT: 'brouillon', ACTIVE: 'active', ARCHIVED: 'archivée' }, statusUnknown: 'statut non enregistré', authorUnknown: 'auteur non enregistré',
      defaultFor: (accounts: string) => `Par défaut pour les nouvelles offres sur : ${accounts}`, byDefaultRule: 'par règle par défaut',
      versionBy: (author: string, when: string) => `${author} · ${when}`,
      assignVersion: 'Attribuer', assigning: (name: string, version: number) => `Attribuer « ${name} » version ${version} sans nouvelle version`,
      assignConfirmText: 'La version affichée est attribuée telle quelle ; aucune nouvelle version n’est créée.',
      assigned: (version: number, offers: number) => `Version ${version} attribuée à ${offers} ${offers === 1 ? 'offre' : 'offres'}.`,
      assignedDone: (name: string, n: number, storefronts: readonly string[]) => `« ${name} » attribuée à ${n} ${n === 1 ? 'offre' : 'offres'}${storefronts.length > 0 ? ` sur ${storefronts.join(', ')}` : ''}.`,
      unassign: 'Retirer la stratégie', unassignTitle: (offer: string) => `Retirer la stratégie de ${offer} ?`,
      unassignText: 'L’offre garde son prix actuel ; la tarification automatique étant désactivée, rien n’est calculé. La version elle-même est conservée.',
      unassigned: 'Stratégie retirée.',
    },
    /** Шаг 104 [Р-229]: выгрузка экрана в файл */
    export: {
      competitors: 'Exporter les concurrents', button: 'Exporter', csv: 'CSV', xlsx: 'XLSX', label: 'Exporter ce que montre cet écran',
      choose: 'Choisir le format',
      headerNote: 'Les en-têtes de colonnes du fichier sont toujours en anglais.',
      guest: 'L’export n’est pas disponible dans la démo publique',
      created: 'Le fichier est préparé en arrière-plan. Vous pouvez quitter cette page.',
      tooMany: (rows: number, limit: number) => `Cet export aurait ${rows} lignes, au-delà de la limite de ${limit}. Réduisez la période.`,
      tooManyFilter: (rows: number, limit: number) => `Cet export aurait ${rows} lignes, au-delà de la limite de ${limit}. Affinez le filtre.`,
      empty: 'Rien à exporter : l’écran n’affiche aucune ligne.',
    },
    jobs: {
      // Шаг 96 (решение по варианту шага 95): на странице — три ссылки на массовые правки
      /** Шаг 179 (#39): импорт описания товара (цвет) — свёрнутым разделом: он не весит столько же, сколько себестоимость и границы */
      moreImports: 'Autres importations',
      links: { title: 'Lancer une modification groupée', bounds: 'Définir les prix minimum et maximum de nombreuses offres', strategies: 'Attribuer une stratégie à de nombreuses offres', costs: 'Importer les coûts unitaires', products: 'Importer les détails des produits (couleur)' },
      pageTitle: 'Opérations groupées', back: '← Offres', historyTitle: 'Opérations passées', none: 'Pas encore d’opérations groupées. Elles apparaissent ici quand vous importez des coûts unitaires, modifiez les limites de nombreuses offres ou attribuez une stratégie à de nombreuses offres.',
      kinds: {
        COST_IMPORT: 'Importer les coûts unitaires', REPRICING_ENABLE: 'Activer la tarification automatique', STOCK_IMPORT: 'Importer le stock', STOCK_SYNC_ENABLE: 'Activer la synchronisation du stock', BOUNDS_EDIT: 'Modifier les limites', BOUNDS_PLAN: 'Calculer les différences de limites',
        STRATEGY_ASSIGN: 'Attribuer une stratégie', STRATEGY_PREVIEW: 'Prévisualiser une stratégie', PRICE_EVIDENCE: 'Exporter les preuves de prix',
        PRICE_FEED_EXPORT: 'Exporter le journal des prix',
        SCREEN_EXPORT: 'Exporter un écran',
        IMPORT_TEMPLATE: 'Préparer un modèle d’import', IMPORT_CHECK: 'Vérifier un fichier d’import', PRODUCT_IMPORT: 'Importer les détails des produits',
      },
      queued: 'En file d’attente — l’opération démarre sous peu.',
      preparing: (done: number, total: number | null) => (total === null ? 'Préparation…' : `Préparation : ${done} sur ${total}`),
      applying: (done: number, total: number | null) => (total === null ? 'Application…' : `Application : ${done} sur ${total}`),
      applyingInOneGo: (total: number) => `Application de ${total === 1 ? '1 ligne' : `${total} lignes`} en une seule fois : rien ne change avant que toutes soient écrites…`,
      elapsed: (seconds: number) => `En cours depuis ${seconds} s`,
      producing: (done: number, total: number | null) => (total === null ? 'Création du fichier…' : `Création du fichier : ${done} sur ${total}`),
      interrupted: 'L’opération a été interrompue et redémarre.',
      failed: (reason: string) => `Non effectuée : ${reason}`,
      // Шаг 174 (BUG-02): продавцу — слова без кода; код остаётся в журнале задания для поддержки
      errorUnknown: (_code: string) => 'une erreur inattendue — rien n’a été modifié ; si elle se reproduit, indiquez au support quand vous avez lancé l’opération',
      doneCostImport: (rows: number, offers: number, skipped: number) =>
        `Terminé : coûts unitaires importés pour ${offers} ${offers === 1 ? 'offre' : 'offres'} (${rows} lignes, ${skipped} non associées).`,
      donePlan: (offers: number) => `Terminé : différences calculées pour ${offers} ${offers === 1 ? 'offre' : 'offres'}.`,
      createdPlan: 'Les différences sont calculées en arrière-plan. Le résultat apparaîtra ici.',
      doneBounds: (offers: number, changed: number) => (changed === 0 ? `Aucune offre modifiée : ${offers === 1 ? 'l’offre avait' : `les ${offers} offres avaient`} déjà ces limites.`
        : changed === offers ? `${changed} ${changed === 1 ? 'offre mise' : 'offres mises'} à jour avec succès.`
        : `${changed} offres sur ${offers} mises à jour avec succès — les autres avaient déjà ces limites.`),
      doneStrategy: (offers: number, version: number) => `Terminé : version ${version} attribuée à ${offers} ${offers === 1 ? 'offre' : 'offres'}.`,
      doneFeedExport: (rows: number, bytes: number) => `Terminé : ${rows} entrées, ${Math.round(bytes / 1024)} Ko — le fichier est prêt à être téléchargé.`,
      doneScreenExport: (rows: number, bytes: number) => `Terminé : ${rows} ${rows === 1 ? 'ligne' : 'lignes'}, ${Math.round(bytes / 1024)} Ko — le fichier est prêt à être téléchargé.`,
      reportReady: (rows: number) => `Lignes non appliquées : ${rows} — la liste complète est disponible sous forme de fichier.`,
      donePreview: (offers: number) => `Terminé : calculé pour ${offers} ${offers === 1 ? 'offre' : 'offres'}.`,
      doneEnable: (enabled: number, already: number, skipped: number) => `Terminé : tarification automatique activée pour ${enabled} offres${already > 0 ? `, ${already} tournaient déjà` : ''}${skipped > 0 ? `, ${skipped} n’ont pas pu être activées — voir la liste` : ''}.`,
      doneEvidence: (rows: number, bytes: number) => `Terminé : ${rows} lignes, ${Math.round(bytes / 1024)} Ko — le fichier est prêt à être téléchargé.`,
      doneTemplate: (rows: number) => `Terminé : un modèle de ${rows} ${rows === 1 ? 'ligne' : 'lignes'} — prêt à être téléchargé.`,
      doneCheck: (c: { total: number; changed: number; rejected: number }) => `Terminé : ${c.total} ${c.total === 1 ? 'ligne vérifiée' : 'lignes vérifiées'} — ${c.changed} seront modifiées, ${c.rejected} en erreur.`,
      doneImport: (applied: number, seconds: number) => `Terminé : ${applied} ${applied === 1 ? 'ligne appliquée' : 'lignes appliquées'} en ${String(seconds).replace('.', ',')} s.`,
      createdTemplate: 'Le modèle est préparé à partir de vos données actuelles.',
      createdCheck: 'Le fichier est comparé à vos données actuelles.',
      createdImport: 'L’import est appliqué en arrière-plan. Vous pouvez quitter cette page.',
      statusLabels: { PENDING: 'En file d’attente', RUNNING: 'En cours', SUCCEEDED: 'Terminé', FAILED: 'Échec', INTERRUPTED: 'Interrompu', CANCELLED: 'Annulé' },
      donePrefix: 'Terminé : ',
      effectReadOnly: 'Cette opération ne fait que lire : rien ne change dans la base de données.',
      effectPending: 'Rien n’a encore changé dans la base de données : l’opération est appliquée entièrement ou pas du tout.',
      effectApplied: 'Les changements sont entièrement enregistrés dans la base de données.',
      effectNothing: 'Rien n’a changé dans la base de données.',
      effectInterrupted: 'Le processus s’est arrêté en cours d’application. Rien n’a changé dans la base de données — l’opération redémarre.',
      createdCostImport: 'L’import s’exécute en arrière-plan. Vous pouvez quitter cette page.',
      createdBounds: 'Les limites sont modifiées en arrière-plan. Vous pouvez quitter cette page.',
      createdStrategy: 'La stratégie est attribuée en arrière-plan. Vous pouvez quitter cette page.',
      createdPreview: 'La stratégie est calculée pour chaque offre sélectionnée. Le résultat apparaîtra ici.',
      createdEvidence: 'Les preuves de prix sont constituées en arrière-plan. Vous pouvez quitter cette page.',
      download: 'Télécharger le fichier', checksum: (sha: string) => `Somme de contrôle SHA-256 : ${sha}`,
      notFound: 'Cette opération n’existe pas.',
      cancel: 'Annuler', cancelled: 'Annulée avant son démarrage.',
      notWaiting: 'L’opération est déjà en cours ou terminée : elle est appliquée entièrement ou pas du tout et n’est pas annulée en cours de route.',
      queueFull: 'Trop d’opérations groupées sont en attente. Attendez qu’elles se terminent ou annulez-en une.', noFile: 'Cette opération n’a pas de fichier.',
      attempts: (n: number) => (n > 1 ? `Tentatives : ${n}` : ''),
      errors: {
        NO_SOURCE: 'l’espace de travail n’a aucune source de stock active',
        PLAN_CHANGED: 'les données ont changé après l’aperçu', COLUMNS_MISSING: 'il manque des colonnes dans le fichier',
        NO_ROWS: 'aucune ligne à appliquer', BAD_REQUEST: 'la requête est incomplète', BAD_DRAFT: 'le brouillon de stratégie est incomplet',
        BAD_SCOPES: 'aucune offre sélectionnée', CONFLICT: 'les limites ont changé entre-temps',
        MFA_REQUIRED: 'l’authentification à deux facteurs (2FA) manque', MFA_REQUIRED_WINDOW: 'plus de cinq offres ont été modifiées au cours des dix dernières minutes : connectez-vous avec l’authentification à deux facteurs (2FA) pour continuer', FORBIDDEN: 'le rôle ne permet pas cette action', JOB_FAILED: 'erreur inattendue',
        TOO_MANY_ROWS: 'plus de 50 000 lignes — réduisez la période',
        TOO_MANY_ROWS_FILTER: 'plus de 50 000 lignes — affinez le filtre',
        UNKNOWN_JOB_KIND: 'le processus d’arrière-plan ne connaît pas cette opération',
        TOO_MANY_ATTEMPTS: 'l’opération a échoué à plusieurs reprises et n’est plus retentée',
        DATA_CHANGED: 'vos données ont changé après la vérification — vérifiez à nouveau le fichier', HAS_ERRORS: 'le fichier a des lignes en erreur — rien n’a été appliqué',
        NOTHING_TO_APPLY: 'rien à modifier', CHECK_MISSING: 'la vérification de ce fichier manque — vérifiez-le à nouveau', NOT_INTERNAL_POOL: 'la source de stock n’accepte pas de fichiers',
        INVALID: 'les données n’ont pas passé les contrôles de la base de données', BAD_FILE: 'le fichier n’a pas pu être lu',
        // Шаг 174 (BUG-02): причины правки границ, которые прежде доходили до продавца кодом
        MIN_ABOVE_MAX: 'le prix minimum serait au-dessus du prix maximum pour au moins une offre (une limite fixée sur le produit décide) — rien n’a été modifié',
        SCOPE_NOT_FOUND: 'une offre n’est plus dans votre catalogue — rechargez la page et choisissez à nouveau', BAD_EDIT: 'la modification est incomplète — relancez l’aperçu',
      },
    },
    /** Шаг 95 [Р-217]: Costs & floors — границы сверху, импорт себестоимости — разделом того же экрана */
    costs: { bulkEditAction: 'Modifier en masse les prix minimum et maximum ↓', importAction: 'Importer les coûts unitaires ↓', importBoundsAction: 'Importer les prix minimum et maximum ↓' },
    /** Шаг 95 [Р-217]: Protections — два вида защиты одной страницей */
    protections: {
      people: 'Arrêtés par des personnes', rules: 'Empêchés par des règles',
      peopleHeadline: (n: number, phrase: string) => n === 0 ? `Aucun changement de prix n’a été arrêté par une personne ${phrase}` : `Des personnes ont arrêté ${n} ${n === 1 ? 'changement' : 'changements'} de prix ${phrase}`,
      peopleNone: 'Rien ici : un changement apparaît quand quelqu’un arrête les prix depuis Arrêter les prix alors qu’un prix était en cours d’envoi.',
      whoStopped: 'Qui a arrêté quoi — Arrêter les prix',
      otherTitle: (phrase: string) => `Également rejetés, bloqués ou ajustés à une limite ${phrase}`,
      pageOf: (from: number, to: number, total: number) => `${from}–${to} sur ${total}`,
      rulesNone: (phrase: string) => `Rien d’autre n’a été rejeté, bloqué ni ajusté à une limite ${phrase}. Chaque fois qu’une limite, le contrôle des données ou une suspension de site rejette, bloque ou ajuste un prix, cela apparaît ici avec la raison.`,
    },
    /** Шаг 96: период экранов — 24 часа, 7 и 30 дней или свой диапазон дат в поясе пространства */
    period: {
      label: 'Période',
      // Шаг 96.1: один контрол диапазона — кнопка с датами, календарь, пресеты слева, Apply / Cancel внизу
      presetsLong: { today: 'Aujourd’hui', '24h': 'Dernières 24 heures', '7d': '7 derniers jours', '30d': '30 derniers jours' },
      // Шаг 96.2: короткая подпись периода — в чипе повторов «×11 · 7d»
      short: { today: 'auj.', '24h': '24 h', '7d': '7 j', '30d': '30 j' },
      dialog: 'Choisir une période', prevMonth: 'Mois précédent', nextMonth: 'Mois suivant', cancel: 'Annuler', applyRange: 'Appliquer',
      pickEnd: (start: string) => `Choisissez maintenant le dernier jour — ${start} ou plus tard.`,
      endBeforeStart: (start: string) => `La fin ne peut pas précéder le début : choisissez ${start} ou un jour suivant.`,
      chosen: (range: string) => `Sélection : ${range}.`,
      limit: (days: number) => `Seuls les ${days} derniers jours peuvent être choisis.`,
      phrase: { today: 'aujourd’hui', '24h': 'au cours des dernières 24 heures', '7d': 'au cours des 7 derniers jours', '30d': 'au cours des 30 derniers jours' },
      between: (from: string, to: string) => `du ${from} au ${to}`,
      clipped: (days: number) => `Seuls les ${days} derniers jours sont conservés ici : les jours antérieurs ne sont pas affichés.`,
      // Шаг 172 (#34): «с момента» — окно Daily Overview от прошлого визита
      since: (when: string) => `depuis ${when}`,
      exact: (from: string, to: string) => `Du ${from} au ${to}`, now: 'maintenant',
    },
    /** Шаг 99 [Р-224, Р-225]: импорты продавца — заголовки колонок файла английские во всех языках; пояснение — на языке пространства */
    imports: {
      titles: { COSTS: 'Importer les coûts unitaires', STOCK: 'Importer les stocks', BOUNDS: 'Importer les prix minimum et maximum', STRATEGY: 'Importer les attributions de stratégie', PRODUCTS: 'Importer les détails des produits' },
      intros: {
        COSTS: 'Téléchargez le modèle avec vos coûts unitaires actuels, modifiez ce qu’il faut et chargez-le. Vous voyez chaque modification avant que rien ne soit appliqué.',
        STOCK: 'Téléchargez le modèle avec les quantités de cette source de stock, modifiez ce qu’il faut et chargez-le. Vous voyez chaque modification avant que rien ne soit appliqué.',
        BOUNDS: 'Téléchargez le modèle avec vos prix minimum et maximum et vos marges minimales actuels, modifiez ce qu’il faut et chargez-le.',
        STRATEGY: 'Téléchargez le modèle avec la stratégie de chaque offre, indiquez la stratégie voulue et chargez-le. Vous voyez chaque modification avant que rien ne soit appliqué.',
        PRODUCTS: 'Téléchargez le modèle avec la couleur de chaque produit, indiquez la couleur voulue et chargez-le. Vous voyez chaque modification avant que rien ne soit appliqué.',
      },
      templateCsv: 'Télécharger le modèle (CSV)', templateXlsx: 'Télécharger le modèle (XLSX)',
      templateCaption: 'Le modèle contient déjà vos valeurs actuelles : modifiez seulement les cellules à changer.',
      templateReady: 'Le modèle est prêt.',
      fileLabel: 'Fichier à importer', fileCaption: 'CSV ou XLSX. Rien ne change tant que vous n’avez pas appliqué la vérification.', file: 'Choisissez un fichier (CSV ou XLSX)',
      check: 'Vérifier le fichier', apply: 'Appliquer', back: 'Choisir un autre fichier',
      checking: 'Le fichier est comparé à vos données actuelles…',
      stats: { total: 'Lignes', changed: 'Seront modifiées', unchanged: 'Inchangées', rejected: 'En erreur' },
      statsLabel: 'Résumé de la vérification',
      sourceRead: (format: string, delimiter: string | null) => `Lu comme ${format}${delimiter ? ` avec le séparateur « ${delimiter === '\t' ? 'tabulation' : delimiter} »` : ''}`,
      encodingLabel: 'Jeu de caractères', encodingRead: (encoding: string, confident: boolean) => confident ? `Jeu de caractères : ${encoding}` : `Le jeu de caractères est probablement ${encoding} — vérifiez-le et modifiez-le si nécessaire`,
      columnsTitle: 'Colonnes du fichier', columnsCaption: 'Nous avons associé les colonnes par leurs en-têtes. Corrigez une colonne si nous nous sommes trompés.',
      columnOption: (name: string, header: string, sample: string) => `${name}${header ? ` — ${header}` : ''}${sample ? ` (ex. ${sample})` : ''}`,
      errorsTitle: (shown: number, total: number) => (shown < total ? `Lignes en erreur : ${shown} premières sur ${total}` : `Lignes en erreur : ${total}`),
      errorsReport: 'Toutes les lignes en erreur dans un fichier',
      errorColumns: { line: 'Ligne', key: 'SKU', column: 'Colonne', problem: 'Ce qui ne va pas' },
      changesTitle: (shown: number, total: number) => (shown < total ? `Modifications : ${shown} premières lignes sur ${total}` : `Modifications : ${total} ${total === 1 ? 'ligne' : 'lignes'}`),
      changeColumns: { line: 'Ligne', offer: 'Offre', field: 'Champ', from: 'Actuel', to: 'Après' },
      applyBlocked: {
        errors: (n: number) => `Corrigez ${n === 1 ? 'la ligne' : `les ${n} lignes`} en erreur et vérifiez à nouveau le fichier : un fichier avec des erreurs n’est pas appliqué du tout.`,
        nothing: 'Rien à modifier : chaque ligne correspond à vos valeurs actuelles.',
      },
      blocked: (missing: readonly string[]) => `Le fichier n’a pas de colonne pour : ${missing.join(', ')}. Choisissez les colonnes ou téléchargez le modèle.`,
      allOrNothing: 'Appliquer modifie exactement les lignes vérifiées ici — toutes ou aucune. Si vos données changent après la vérification, l’application s’arrête et vous demande de vérifier à nouveau.',
      mfa: 'Appliquer exige une connexion avec l’authentification à deux facteurs (2FA).',
      applied: (n: number, seconds: number) => `${n} ${n === 1 ? 'ligne appliquée' : 'lignes appliquées'} en ${String(seconds).replace('.', ',')} s`,
      noRight: 'Votre rôle peut consulter ces valeurs, mais pas les importer.',
      stockSource: 'Source de stock', stockSourceCaption: 'Les quantités vont dans cette source. Seule une source tenue dans TMPrice accepte un fichier.',
      noStockSource: 'Ajoutez d’abord une source de stock tenue dans TMPrice — le fichier va dans celle-ci.',
      fields: {
        sku: 'SKU', storefront: 'Site', title: 'Titre', unit_cost: 'Coût unitaire', currency: 'Devise', fee_percent: 'Commission du canal, %', fixed_fee: 'Frais fixes',
        quantity: 'Quantité', min_price: 'Prix minimum', max_price: 'Prix maximum', min_margin_percent: 'Marge minimale, %', strategy: 'Stratégie', color: 'Couleur',
      },
      problems: {
        KEY_EMPTY: 'pas de SKU dans la ligne',
        NOT_FOUND: 'rien dans votre catalogue n’a ce SKU',
        AMBIGUOUS: 'ce SKU est sur plus d’un site ou d’un produit — remplissez la colonne storefront',
        STOREFRONT_NOT_FOUND: 'ce SKU n’est pas vendu sur ce site',
        DUPLICATE: 'la même offre figure sur plus d’une ligne — gardez-en une',
        NOT_A_NUMBER: 'ce n’est pas un nombre',
        AMBIGUOUS_SEPARATOR: 'le nombre est ambigu : « 10.505 » vaut 10 505 ou 10,505 — l’import ne devine pas',
        NEGATIVE: 'le montant est négatif',
        TOO_LARGE: 'le montant est invraisemblablement élevé',
        NOT_POSITIVE: 'le prix doit être supérieur à zéro',
        CURRENCY_UNSUPPORTED: 'la devise n’est ni EUR ni USD',
        CURRENCY_NOT_OF_OFFER: 'ce n’est pas la devise de l’offre — l’import ne convertit pas les devises',
        PERCENT_OUT_OF_RANGE: 'le pourcentage est de 100 ou plus',
        PERCENT_AMBIGUOUS: 'moins d’un pour cent sans signe % : « 0.15 » vaut 15 % ou 0,15 %',
        QUANTITY_INVALID: 'la quantité doit être un nombre entier de pièces, 0 ou plus',
        COST_MISSING: 'une commission sans coût unitaire : ajoutez le coût unitaire',
        MIN_ABOVE_MAX: (min: string, max: string) => `le prix minimum ${min} serait au-dessus du prix maximum ${max}`,
        MARGIN_HELD_WIDER: (wider: string) => `une marge minimale de ${wider} s’applique à tout l’espace de travail, au compte du canal ou au produit — une marge plus basse pour cette offre ne change rien`,
        MARGIN_FLOOR_ABOVE_MAX: (floor: string, max: string) => `avec cette marge minimale, le prix plancher serait de ${floor}, au-dessus du prix maximum ${max} — aucun prix ne passerait`,
        BOUND_HELD_ELSEWHERE: 'une limite fixée pour tout le produit l’emporte — cette valeur de l’offre ne change rien',
        STRATEGY_NOT_FOUND: 'aucune stratégie ne porte ce nom',
        STRATEGY_AMBIGUOUS: 'plusieurs stratégies portent ce nom — renommez-en une sur la page Stratégies',
        STRATEGY_NOT_ACTIVE: 'la stratégie n’a pas de version active',
        STRATEGY_UNAVAILABLE: (why: string) => `le canal ne fournit pas les données dont cette stratégie a besoin : ${why}`,
        CHANNEL_PRICING: 'le canal fixe lui-même le prix de cette offre — TMPrice n’attribue pas de stratégie',
        COLOR_INVALID: 'la couleur doit être un mot de 40 caractères au plus, sans saut de ligne',
      },
      notes: {
        COSTS: [
          'Comment le remplir : une ligne par offre. Modifiez les cellules voulues ; une cellule vide garde la valeur actuelle.',
          'unit_cost — ce que vous coûte une pièce, dans la devise de l’offre (ex. 7.50). currency — EUR ou USD ; l’import ne convertit pas les devises.',
          'fee_percent — la commission du canal en pourcentage du prix (ex. 15%). fixed_fee — des frais fixes par vente (ex. 0.30). Vide — la commission reste telle quelle.',
          'Les lignes qui commencent par # sont ignorées. Chargez le fichier, vérifiez-le, puis appliquez-le : une seule ligne en erreur arrête tout l’import.',
        ],
        STOCK: [
          'Comment le remplir : une ligne par produit. Indiquez dans quantity le nombre de pièces que vous avez ; vide garde la valeur actuelle.',
          'quantity — des pièces entières dans cette source de stock. Chaque canal la reçoit moins sa propre réserve.',
          'Les lignes qui commencent par # sont ignorées. Chargez le fichier, vérifiez-le, puis appliquez-le : une seule ligne en erreur arrête tout l’import.',
        ],
        BOUNDS: [
          'Comment le remplir : une ligne par offre. Modifiez les cellules voulues ; une cellule vide garde la valeur actuelle.',
          'min_price et max_price — votre prix minimum et votre prix maximum dans la devise de l’offre (ex. 14.00). min_margin_percent — la marge la plus basse que vous acceptez (ex. 12%).',
          'TMPrice n’envoie jamais un prix en dessous du prix minimum ou du plancher de marge, ni au-dessus du prix maximum.',
          'Les lignes qui commencent par # sont ignorées. Chargez le fichier, vérifiez-le, puis appliquez-le : une seule ligne en erreur arrête tout l’import.',
        ],
        STRATEGY: [
          'Comment le remplir : une ligne par offre. Écrivez le nom d’une stratégie exactement comme sur la page Stratégies ; vide garde la stratégie actuelle.',
          'Si la tarification automatique est active pour une offre, sa prochaine décision de prix utilise la nouvelle stratégie.',
          'Les lignes qui commencent par # sont ignorées. Chargez le fichier, vérifiez-le, puis appliquez-le : une seule ligne en erreur arrête tout l’import.',
        ],
        PRODUCTS: [
          'Comment le remplir : une ligne par produit. Écrivez la couleur du produit en un mot (par ex. gris) ; vide garde la couleur actuelle, - la retire.',
          'La couleur apparaît sous le nom du produit. Les mots de couleur courants (noir, blanc, gris, rouge, vert, bleu…) ont en plus un cercle d’échantillon ; tout autre mot s’affiche en texte.',
          'Les lignes qui commencent par # sont ignorées. Chargez le fichier, vérifiez-le, puis appliquez-le : une seule ligne en erreur arrête tout l’import.',
        ],
      },
      exampleKey: 'exemple : ABC-123', exampleTitle: 'Tuyau d’arrosage, 15 m', exampleStrategy: 'Battre le prix le plus bas', exampleColor: 'gris',
      sheets: { data: 'Données', help: 'Aide' },
      historyTitle: 'Historique des imports', historyEmpty: 'Aucun import pour l’instant.',
      historyColumns: { when: 'Quand', who: 'Qui', outcome: 'Résultat', file: 'Fichier', rows: 'Lignes', time: 'Durée' },
      historyRows: (c: { total: number; changed: number; unchanged: number; rejected: number }) => `${c.total} ${c.total === 1 ? 'ligne' : 'lignes'} · ${c.changed} à modifier · ${c.rejected} en erreur`,
      historyApplied: (changed: number, total: number) => `${changed} ${changed === 1 ? 'ligne appliquée' : 'lignes appliquées'} sur ${total}`,
      seconds: (s: number) => `${String(s).replace('.', ',')} s`,
      checksum: (sha: string) => `Somme de contrôle SHA-256 : ${sha}`,
      you: 'vous',
      outcomes: { CHECKED: 'Vérifié', APPLIED: 'Appliqué', REFUSED: 'Non appliqué' },
      reasons: {
        DATA_CHANGED: 'vos données ont changé après la vérification', HAS_ERRORS: 'le fichier a des lignes en erreur', NOTHING_TO_APPLY: 'rien à modifier',
        MFA_REQUIRED: 'l’authentification à deux facteurs (2FA) est nécessaire', MFA_REQUIRED_WINDOW: 'plus de cinq offres modifiées en dix minutes sans authentification à deux facteurs (2FA)', FORBIDDEN: 'le rôle ne peut pas le faire',
        NOT_INTERNAL_POOL: 'la source de stock n’accepte pas de fichiers', INVALID: 'les données n’ont pas passé les contrôles de la base de données',
      },
    },
    /** Шаг 177 (#39, уточнение Р-140): выбор для массовых операций — виден всегда, переживает страницы и фильтры */
    selection: {
      toBounds: 'Modifier les bornes de la sélection', toStrategy: 'Attribuer une stratégie à la sélection',
      /** Шаг R3a (трек R): ничего не выбрано — на месте строки выбора подсказка и «Select all N» */
      hint: 'Sélectionnez des offres pour modifier bornes ou stratégie en masse',
      counter: (n: number, outside: number) => (n === 0 ? 'Rien de sélectionné' : `${n} sélectionnées · ${outside} hors de la vue actuelle`),
      review: 'Revoir la sélection', reviewBack: 'Afficher toutes les offres', reviewTitle: 'Seulement les offres sélectionnées', clear: 'Effacer la sélection',
      selectAllMatching: (n: number) => (n === 1 ? 'Sélectionner l’offre correspondante' : `Sélectionner les ${n} correspondantes`), selectAll: (n: number) => (n === 1 ? 'Sélectionner l’offre' : `Sélectionner les ${n} offres`),
      badge: (filter: string) => `Toutes les correspondantes : ${filter}`, wholeCatalog: 'tout le catalogue', remove: 'Retirer',
      column: 'Sélectionner', pick: (label: string) => `Sélectionner ${label}`,
      // Шаг 210: галочка строки, которую решает ответ сервера о выборе, пока ответа нет
      waiting: 'Vérification de la sélection de cette offre…',
      limit: (max: number) => `Vous pouvez cocher à la main jusqu’à ${max} offres. Au-delà, filtrez la liste et utilisez « Sélectionner les correspondantes ».`,
      bad: (max: number) => `La sélection n’a pas pu être lue : cochez à la main jusqu’à ${max} offres, ou filtrez la liste et utilisez « Sélectionner les correspondantes ». Rien n’a été modifié.`,
      planAll: (n: number) => `Toutes les offres de cette modification (${n})`,
    },
    boundsEdit: {
      amountLabel: 'Nouveau montant', percentLabel: 'Variation, %',
      pageTitle: 'Définir les prix minimum et maximum', select: 'Offres', minPrice: 'Prix minimum', maxPrice: 'Prix maximum', keep: 'inchangé', set: 'fixer à (montant)', percent: 'modifier de (%)',
      shownRows: (shown: number, of: number) => `${shown} lignes affichées sur ${of} — les lignes signalées en premier`,
      selectPage: (n: number) => `Sélectionner les ${n} de cette page`,
      selectAllCatalog: (n: number) => `Les ${n} offres du catalogue — y compris celles des autres pages`,
      selectionCount: (n: number, total: number) => `Sélection : ${n} offres sur ${total}`,
      selectionWhole: (total: number) => `Sélection : les ${total} offres du catalogue`,
      selectionNone: 'Aucune sélection',
      selectionReset: 'Changer de page ou de filtre efface la sélection de lignes individuelles.',
      selectNone: 'Tout désélectionner', badInput: (text: string) => `« ${text} » n’est ni un montant ni un pourcentage`,
      plan: 'Aperçu des changements', apply: 'Appliquer', back: 'Modifier la demande',
      /** Шаг 175: применять нечего — кнопка неактивна и говорит почему */
      nothingWouldChange: 'Rien ne changerait : toutes les offres choisies ont déjà ces limites.',
      columns: { offer: 'Offre', minBefore: 'min avant', minAfter: 'min après', maxBefore: 'max avant', maxAfter: 'max après', price: 'Prix actuel', notes: 'Attention' },
      stats: { offers: 'Offres', changed: 'Seront modifiées', unchanged: 'Inchangées', flagged: 'À vérifier', pricesOutside: 'Prix hors des nouvelles limites' },
      statsLabel: 'Résumé des modifications',
      mfa: 'Plusieurs offres : l’application exige une connexion avec l’authentification à deux facteurs (2FA).',
      flags: {
        PRICE_BELOW_NEW_FLOOR: (price: string, floor: string) => `le prix actuel ${price} est sous le nouveau prix minimum ${floor}`,
        PRICE_ABOVE_NEW_CEILING: (price: string, ceiling: string) => `le prix actuel ${price} dépasse le nouveau prix maximum ${ceiling}`,
        /** Шаг 175: в тени новые цены только считаются — пометка не обещает, что цену поправит следующее решение */
        shadowNote: 'mode fantôme : les nouveaux prix sont seulement calculés, rien n’est envoyé à votre boutique',
        BIG_CHANGE: (pct: string) => `une limite bouge de plus de ${pct}`,
        MARGIN_FLOOR_ABOVE_MIN: (floor: string) => `le plancher de marge ${floor} reste au-dessus de votre prix minimum — les prix ne descendent toujours jamais sous ${floor}`,
        NO_EFFECT: 'aucun effet : la limite au niveau du produit reste déterminante',
      },
      /** Шаг 174 (BUG-02): отказ правки — один текст словами: предложения подписью, суммы — с валютой, «ничего не изменено» */
      problems: {
        NO_SCOPES: 'Choisissez au moins une offre.',
        NOTHING_TO_CHANGE: 'Choisissez ce qui change : le prix minimum, le prix maximum ou les deux.',
        UNKNOWN_SCOPE: (n: number) => `${n === 1 ? 'Une offre choisie n’est plus' : `${n} offres choisies ne sont plus`} dans votre catalogue — rechargez la page et choisissez à nouveau.`,
        MIN_ABOVE_MAX: (n: number, list: string) => `Le prix minimum serait au-dessus du prix maximum pour ${n === 1 ? '1 offre' : `${n} offres`} : ${list}. Corrigez les valeurs et relancez l’aperçu.`,
        crossedOffer: (offer: string, min: string, max: string) => `${offer} (minimum ${min}, maximum ${max})`,
        BAD_AMOUNT: (bound: string, n: number, list: string) => `Le nouveau ${bound} serait nul ou négatif pour ${n === 1 ? '1 offre' : `${n} offres`} : ${list}.`,
        BOUND_NOT_SET: (bound: string, n: number, list: string) => `Une variation en pourcentage nécessite un ${bound} existant ; il n’est pas défini pour ${n === 1 ? '1 offre' : `${n} offres`} : ${list}.`,
        list: (shown: readonly string[], more: number) => `${shown.join(' ; ')}${more > 0 ? ` et ${more} autres` : ''}`,
        minPrice: 'prix minimum', maxPrice: 'prix maximum', unknownOffer: 'une offre qui n’est plus dans votre catalogue',
        nothingChanged: 'Rien n’a été modifié.',
      },
      applied: (n: number) => `Limites de ${n} ${n === 1 ? 'offre' : 'offres'} modifiées.`,
      noRight: 'Votre rôle peut consulter les limites, mais pas les modifier.',
    },
    feed: {
      /** Шаг 95 [Р-217]: единственный журнал цен — записи в канал или все решения (с записью и без) */
      // Шаг 171 (#34): причина решения — выборка группы карточки «What changed» Daily Overview
      cause: { label: 'Motif', all: 'Tout motif' },
      kind: { label: 'Type', writes: 'Changements proposés', decisions: 'Décisions de prix', writesCaption: 'Changements de prix proposés par le moteur : envoyés à une boutique, retenus en mode fantôme ou arrêtés.', decisionsCaption: 'Chaque décision de prix, avec ou sans changement proposé. Le statut ne concerne que les changements.' },
      countsLead: (phrase: string) => `Changements ${phrase}, par statut :`,
      // Шаг 96: решения — с периодом и исходом (вариант шага 95 принят)
      outcome: { label: 'Résultat', all: 'tous', CHANGED: 'approuvé (envoyé ou retenu en mode fantôme)', NO_CHANGE: 'aucun changement', REJECTED: 'rejeté ou bloqué' },
      // Шаг 96 (А5): в тени нули сводки объясняет фраза над ней
      // Шаг 96 (Б11): поиск фильтрует таблицу по первым найденным предложениям — если нашлось больше, экран это говорит
      searchLimited: (shown: number, total: number) => `${total} offres correspondent — la liste affiche les ${shown} premières.`,
      pageTitle: 'Changements de prix', empty: 'Pas encore de changement de prix. Ils apparaissent dès que la tarification automatique est activée et qu’un prix est envoyé à un canal.',
      columns: { when: 'Quand', offer: 'Offre', from: 'De', to: 'À', change: 'Variation', status: 'Statut', source: 'Source', reason: 'Raison' },
      counts: (c: { applied: number; inFlight: number; notSent: number; superseded: number; shadowHeld: number }) => `${c.shadowHeld > 0 ? `Retenus par le mode fantôme ${c.shadowHeld} · appliqués` : 'Appliqués'} ${c.applied} · en cours ${c.inFlight} · non envoyés ${c.notSent} · remplacés ${c.superseded}`,
      statuses: { PENDING: 'En file d’attente', DISPATCHED: 'Envoyé', ACCEPTED: 'Accepté, non confirmé', APPLIED: 'Appliqué', NOT_APPLIED: 'Non appliqué', FAILED: 'Échec', BLOCKED: 'Bloqué', SUPERSEDED: 'Remplacé par un prix plus récent', DISCARDED_STALE: 'Non envoyé', BUDGET_EXHAUSTED: 'Budget de modifications épuisé', SHADOW_HELD: 'Retenu par le mode fantôme' },
      sourceManual: 'Prix manuel', sourceUnknown: 'décision inconnue', sourceRule: (code: string) => `règle ${code}`,
      filters: { status: 'Statut', offer: 'Offre', period: 'Période', all: 'tous', apply: 'Afficher' },
      statusGroups: { APPLIED: 'appliqués', IN_FLIGHT: 'en cours', NOT_SENT: 'non envoyés', SUPERSEDED: 'remplacés par un prix plus récent', SHADOW_HELD: 'retenus par le mode fantôme' },
      periodDays: (days: number) => `${days === 1 ? 'dernier jour' : `${days} derniers jours`}`,
      page: (from: number, to: number, total: number) => (total === 0 ? 'Aucune entrée' : `${from}–${to} sur ${total}`),
      previous: '← Plus récents', next: 'Plus anciens →',
    },
    dangerous: {
      floorHeadline: (n: number, phrase: string, amounts: string[], offers = n) => n === 0
        ? `Le plancher n’a eu à retenir aucun prix ${phrase}`
        : `Votre plancher a bloqué ${n} ${n === 1 ? 'baisse' : 'baisses'} de prix sur ${offers} ${offers <= 1 ? 'offre' : 'offres'}${amounts.length ? ` : ${amounts.join(' + ')} d’écart total, pas un profit` : ''}`,
      floorNote: 'Chaque baisse bloquée est comptée une fois, quel que soit le nombre de vérifications du prix pendant sa durée.',
      floorShadowOnly: 'Uniquement les maintiens des comptes du canal en mode fantôme, comme sur l’écran Mode fantôme.', floorShowAll: 'Afficher tous les comptes du canal',
      floorDetailsGone: 'Les détails de ce maintien ne sont plus conservés.',
      // Шаг 96 (Б12): одинаковые удержания одного предложения — одной строкой «×N»
      repeated: (n: number, phrase: string) => `×${n} ${phrase}`,
      // Шаг 102 [Р-227]: удержания пола распродажи — отдельной строкой, в «пол удержал» не входят
      clearanceHeld: (n: number, phrase: string) => `Le plancher de déstockage a maintenu le prix ${n} fois ${phrase} — une perte voulue, non comptée ci-dessus`, clearanceKind: 'plancher de déstockage',
      floorTitle: 'Maintiens au plancher', floorKinds: { CAPPED: 'fixé au plancher', HELD: 'maintenu inchangé' },
      // Шаг 96.2: «как удержано» — свойство секции, одной фразой; строка отмечает только вид, который отличается от остальных
      floorCaption: { CAPPED: 'Chaque maintien a fixé le prix à votre plancher.', HELD: 'Chaque maintien a gardé le prix inchangé à votre plancher.', MIXED: 'Chaque maintien a fixé le prix à votre plancher ; les lignes marquées « maintenu inchangé » l’y ont gardé.' },
      floorColumns: { when: 'Quand', offer: 'Offre', kind: 'Type de maintien', target: 'Voulu par la stratégie', floor: 'Plancher', below: 'Moins cher de', reason: 'Raison' },
      gateTitle: 'Rejetés par les contrôles de sécurité (normalement aucun)',
      headline: (n: number, phrase: string) => `Vos limites ont arrêté ${n} ${n === 1 ? 'changement dangereux' : 'changements dangereux'} ${phrase}`,
      period: (days: number) => `${days} ${days === 1 ? 'jour' : 'jours'}`,
      prevented: 'Écart à la limite, au total', worst: 'Le plus au-delà d’une limite', byUnit: 'Par offre', byBound: 'Par limite', none: 'Aucun sur cette période.',
      truncated: 'La période dépasse les 30 jours de conservation des décisions : le rapport est incomplet.',
      columns: { when: 'Quand', offer: 'Offre', proposed: 'Proposé', bound: 'Limite', deviation: 'Au-delà de la limite', reason: 'Raison' },
    },
    /** Шаг 69 (K1, K4): язык и пояс показа тенанта */
    settings: {
      title: 'Langue et fuseau horaire de cet espace de travail',
      intro: 'Les écrans et les e-mails de cet espace de travail utilisent cette langue, et les heures sont affichées dans ce fuseau horaire. Dans le système, toutes les heures sont conservées en UTC.',
      language: 'Langue', timeZone: 'Fuseau horaire',
      timeZoneHint: 'Les heures de chaque écran et de chaque e-mail de cet espace de travail sont affichées dans ce fuseau horaire.', timeZoneFromStorefront: (zone: string) => `D’après votre premier site — ${zone}`,
      save: 'Enregistrer', saved: 'Enregistré.', readOnly: 'Seul le propriétaire ou un gestionnaire de cet espace de travail peut modifier ces réglages.',
      timeZoneDefault: (zone: string) => `Actuellement ${zone} — la valeur par défaut issue de votre premier site ; choisissez un fuseau horaire pour définir le vôtre.`,
      invalid: 'Ces réglages ne peuvent pas être enregistrés : choisissez une langue et un fuseau horaire dans la liste.',
      timeZoneUnknown: 'Ce fuseau horaire est inconnu. Choisissez-en un dans la liste.',
    },
    compliance: {
      /** Шаг 68 (K3): прямой адрес вкладки у тенанта без витрин ЕС */
      notApplicable: 'La règle Omnibus sur les prix remisés relève du droit de l’UE. Aucun de vos sites connectés n’est situé dans l’UE ; il n’y a donc rien à vérifier ici.',
      intro: 'Le prix antérieur d’une remise peut être au plus le prix le plus bas des 30 jours précédant son début. La règle s’applique par canal et par site, les jours selon le fuseau horaire du site ; la base de données refuse une annonce qui l’enfreint.',
      checkTitle: 'Vérifier une remise avant de l’annoncer',
      fields: { offer: 'Offre', reference: 'Prix antérieur indiqué', sale: 'Prix remisé', startsAt: 'Début de la remise', endsAt: 'Fin de la remise (facultative)' },
      check: 'Vérifier', checking: 'Vérification…', announce: 'Annoncer la remise', announcing: 'Annonce…',
      verdicts: { COMPLIANT: 'Contrôle réussi', VIOLATION: 'Contrôle échoué', UNVERIFIED: 'Non vérifiable' }, announceTitle: 'Annoncer cette remise ?', announceConfirm: 'La remise et son contrôle sont conservés comme preuves et ne peuvent pas être supprimés.',
      announced: 'Remise annoncée et enregistrée avec son contrôle.',
      violation: (reference: string, lowest: string, days: number) => `Cette remise enfreint la règle : le prix antérieur indiqué ${reference} est supérieur au prix le plus bas ${lowest} des ${days} derniers jours.`,
      compliant: (reference: string, lowest: string) => `Le prix antérieur indiqué ${reference} n’est pas supérieur au prix le plus bas ${lowest} de la fenêtre.`,
      unverified: 'Vérification impossible : l’historique des prix ne couvre pas toute la fenêtre.',
      statuses: {
        OK: (_since: string) => 'L’historique des prix couvre toute la fenêtre de 30 jours.',
        INCOMPLETE_HISTORY: (since: string) => `L’historique des prix ne commence que le ${since} ; le prix le plus bas avant cette date est inconnu.`,
        NO_PRICE_HISTORY: (_since: string) => 'Aucun prix de notre part pour cette offre avant le début de la remise.',
        TIME_ZONE_UNKNOWN: (_since: string) => 'Le fuseau horaire du site n’est pas défini : les jours du site ne peuvent pas être comptés.',
        WINDOW_OPEN: (_since: string) => 'La remise commence plus tard : les prix jusqu’à son début ne sont pas encore connus — revérifiez à son début.',
        EXTERNAL_CHANGES: (_since: string) => 'Des prix définis en dehors de TMPrice ont été repérés dans la fenêtre : ils sont inclus, le contrôle n’est pas fiable.',
      },
      window: (from: string, to: string, tz: string) => `Fenêtre ${from} – ${to} (${tz})`,
      windowUnknown: 'Fenêtre inconnue',
      lowest: 'Prix le plus bas de la fenêtre',
      period: (from: string, to: string | null) => (to ? `${from} – ${to}` : `à partir du ${from}`),
      reportTitle: 'Remises annoncées',
      headline: (c: { COMPLIANT: number; VIOLATION: number; UNVERIFIED: number }) => `Correctes ${c.COMPLIANT} · incorrectes ${c.VIOLATION} · non vérifiables ${c.UNVERIFIED}`,
      columns: { offer: 'Offre', reference: 'Prix antérieur', sale: 'Prix remisé', period: 'Période', atAnnouncement: 'À l’annonce', now: 'Revérifié maintenant' },
      empty: 'Aucune remise annoncée pour l’instant. Avant d’annoncer une remise avec un prix barré, vérifiez-la ci-dessus : le prix antérieur peut être au plus le prix le plus bas de l’offre au cours des 30 jours précédant le début de la remise. Les remises annoncées et leur contrôle apparaissent ici.',
      evidenceByOffer: (n: number) => `Les preuves s’exportent par offre (${n} dans le catalogue) : un litige porte toujours sur une seule offre.`,
      evidenceTitle: 'Preuves : historique des prix sur une période',
      evidenceHint: 'Jours du site avec prix le plus bas, le plus haut, le premier et le dernier ; les corrections sont signalées. Le fichier porte une somme de contrôle SHA-256.',
      evidenceFrom: 'Du', evidenceTo: 'Au', evidenceAll: 'toutes les offres', download: 'Télécharger le CSV',
      depth: {
        title: 'Profondeur de l’historique des prix que nous voyons',
        notAGuarantee: 'Ce module ne garantit pas la conformité. Il vérifie par rapport à l’historique des prix que nous connaissons et en indique la profondeur.',
        seen: (days: number, since: string) => `Nous voyons ${days} ${days === 1 ? 'jour' : 'jours'} d’historique des prix pour cette offre (depuis le ${since}).`,
        none: 'Nous ne voyons aucun historique des prix pour cette offre.',
        reliableShort: 'Fiable', incompleteShort: 'Incomplet', reliable: 'Le contrôle est fiable pour l’historique que nous connaissons.',
        incomplete: {
          INCOMPLETE_HISTORY: (days: number, needed: number) => `Le contrôle est incomplet : la fenêtre nécessite ${needed} jours, nous en voyons ${days}.`,
          NO_PRICE_HISTORY: (_days: number, _needed: number) => 'Le contrôle est incomplet : nous ne connaissons aucun prix de cette offre.',
          EXTERNAL_CHANGES: (_days: number, _needed: number) => 'Le contrôle est incomplet : des prix ont été définis en dehors de TMPrice dans la fenêtre.',
          WINDOW_OPEN: (_days: number, _needed: number) => 'Le contrôle est incomplet : la remise commence plus tard, les prix d’ici là ne sont pas encore connus.',
          TIME_ZONE_UNKNOWN: (_days: number, _needed: number) => 'Le contrôle est incomplet : la limite de journée du site n’est pas définie.',
        },
        external: (n: number) => `${n} ${n === 1 ? 'changement de prix effectué en dehors de TMPrice repéré' : 'changements de prix effectués en dehors de TMPrice repérés'} dans la fenêtre — inclus dans le prix le plus bas.`,
        limit: 'Les prix définis dans l’espace vendeur du canal ou par un autre outil, que notre rapprochement n’a pas repérés, ne sont pas visibles.',
        columns: { offer: 'Offre', seen: 'Historique visible', reliability: 'Contrôle' },
      },
      cannotCheckTitle: 'Ce que ce module ne peut pas vérifier',
      cannotCheck: [
        'Les prix définis en dehors de TMPrice (dans l’espace vendeur du canal, par un autre outil) avant la connexion de l’offre : l’historique commence avec notre premier prix.',
        'Les remises affichées par le canal lui-même (prix barrés, coupons, ventes flash) qui n’ont pas été annoncées ici.',
        'Les sites sans fuseau horaire confirmé (amazon.com, eBay US) : les jours du site ne peuvent pas être comptés.',
        'Si le canal a réellement affiché le prix antérieur indiqué : le canal ne renvoie pas le prix de référence affiché.',
        'Les baisses de prix sans prix antérieur indiqué et les exceptions pour denrées périssables ou baisses progressives : appréciation juridique, pas règle de prix.',
      ],
    },
    stop: {
      pageTitle: 'Arrêter les prix',
      // Шаг 96 (А10): первой строкой — что пауза безопасна
      pauseSafe: 'La pause est sans risque : les prix actuels restent tels quels, et vous pouvez reprendre à tout moment avec une note.',
      humanTitle: 'Arrêt par une personne',
      humanIntro: 'Arrête TOUS les changements de prix sans exception — prix fixes et à marge compris. Un arrêt de tout l’espace de travail couvre aussi les comptes des canaux connectés plus tard. Seule une personne, avec une note, peut reprendre la tarification.',
      systemTitle: 'Suspensions de site par le système',
      systemIntro: 'Le contrôle des données ne suspend que les prix basés sur la concurrence quand un site fournit des données défectueuses. Un nouvel échantillon lève la suspension automatiquement là où le canal permet l’interrogation ; sur Amazon, il n’y a pas d’interrogation des concurrents, seule une personne peut donc la lever.',
      distrustTitle: 'Défiance envers le canal par le système',
      distrustIntro: 'Le canal n’applique pas nos chiffres tels que nous les envoyons — par exemple, il a ajouté la taxe à un prix qui l’inclut déjà. Un prix fixe prendrait le même chemin défaillant ; TOUS les prix et le seuil de prix du canal sont donc bloqués. Seule une personne qui en a le droit, avec l’authentification à deux facteurs (2FA) et une note, peut lever ce blocage.',
      activeDistrusts: 'Défiances actives', distrustHistory: 'Défiances levées', releaseDistrust: 'Refaire confiance',
      distrustHolds: 'Bloque tous les prix, y compris les prix fixes et à marge, ainsi que le seuil de prix du canal',
      haltManualOnly: (channel: string) => `${channel} ne fournit pas d’échantillon de concurrents : seule une personne peut lever cette suspension`,
      // Шаг 157 (#28): строка состояния Stop pricing и одна строка, пока системных остановок нет
      headline: { running: 'Les prix fonctionnent', runningShadow: 'Les prix fonctionnent (mode fantôme : rien n’est envoyé)', runningSomeShadow: (n: number, total: number) => `Les prix fonctionnent (${n} ${n === 1 ? 'compte de canal' : 'comptes de canal'} sur ${total} en mode fantôme : rien n’en est envoyé)`, stopped: (scope: string, by: string, when: string, note: string) => `Arrêté : ${scope} — par ${by}, ${when}. Note : ${note}`, more: (n: number) => `${n} ${n === 1 ? 'autre arrêt' : 'autres arrêts'}`, halts: (n: number) => `${n} ${n === 1 ? 'site suspendu' : 'sites suspendus'} par le système`, distrusts: (n: number) => `${n} ${n === 1 ? 'canal en défiance' : 'canaux en défiance'} par le système` },
      systemNone: 'Le système n’a arrêté aucun prix.', systemHow: 'Comment le système arrête les prix',
      kindsTitle: 'Trois types d’arrêt',
      kindsColumns: { kind: 'Type', holds: 'Ce qu’il bloque', setBy: 'Qui le pose', release: 'Comment il prend fin', active: 'Actifs' },
      kinds: {
        HUMAN: { title: 'Arrêt par une personne', holds: 'Tous les prix', setBy: 'Propriétaire ou gestionnaire, avec une note', release: 'Propriétaire ou gestionnaire, avec une note et l’authentification à deux facteurs (2FA)' },
        SYSTEM_HALT: { title: 'Suspension du site', holds: 'Seulement les prix basés sur la concurrence', setBy: 'Système : données d’entrée défectueuses', release: 'Nouvel échantillon là où le canal le permet, sinon une personne' },
        CHANNEL_DISTRUST: { title: 'Défiance envers le canal', holds: 'Tous les prix et le seuil de prix du canal', setBy: 'Système : le canal modifie nos chiffres', release: 'Seulement une personne : le propriétaire ou un gestionnaire, authentification à deux facteurs (2FA), note' },
      },
      running: 'En marche', stopped: 'Arrêté', stoppedAt: (when: string) => `arrêté le ${when}`, coveredBy: (label: string, since: string) => `Arrêté par : ${label} depuis ${since}`,
      stillStoppedBy: (label: string) => `Également arrêté par : ${label}. Reprendre cet arrêt laisse l’autre en place.`,
      stopTenant: 'Arrêter tout l’espace de travail', stopTarget: 'Arrêter', resume: 'Reprendre', release: 'Lever',
      activeStops: 'Arrêts actifs', stopHistory: 'Repris', activeHalts: 'Suspensions actives', haltHistory: 'Suspensions levées', none: 'Aucun.', noAccounts: 'Aucun compte du canal pour l’instant.', noneStops: 'Aucun arrêt actif — les prix changent normalement.', noneHalts: 'Aucun site suspendu — les prix basés sur la concurrence changent normalement.', noneDistrusts: 'Confiance accordée à tous les canaux — aucun prix n’est bloqué.',
      by: (who: string) => `Par : ${who}`, noteLabel: (note: string) => `Note : « ${note} »`, notStoppedTitle: 'Non arrêté :',
      noRight: 'Votre rôle peut consulter cet écran, mais pas arrêter ni reprendre la tarification.',
      tenantTitle: 'Tout l’espace de travail', sameCover: (n: number, labels: readonly string[]) => `Ceux-ci couvrent ${n === 1 ? 'la même offre' : `les mêmes ${n} offres`} : ${labels.join(', ')}.`, narrowerTitle: 'N’arrêter qu’un compte de canal ou un site', accountsTitle: 'Comptes des canaux', storefrontsTitle: 'Sites',
      impact: (prices: number, pending: number) => `Tous les prix de ${prices} ${prices === 1 ? 'offre' : 'offres'} cessent de changer${pending ? ` ; ${pending} ${pending === 1 ? 'mise à jour de prix en attente n’est pas envoyée' : 'mises à jour de prix en attente ne sont pas envoyées'}` : ''}`,
      done: {
        where: { TENANT: (_label: string) => 'dans tout l’espace de travail', CHANNEL_ACCOUNT: (label: string) => `dans le ${label}`, STOREFRONT: (label: string) => `sur ${label}` },
        stopped: (n: number, where: string) => `${n === 1 ? '1 offre arrêtée' : `${n} offres arrêtées`} ${where}. Les prix restent.`,
        stoppedNone: (where: string) => `L’arrêt ${where} est actif. Aucune offre n’y avait de prix automatiques.`,
        queued: (n: number) => ` ${n} ${n === 1 ? 'mise à jour de prix en attente n’est pas envoyée' : 'mises à jour de prix en attente ne sont pas envoyées'}.`,
        resumed: (n: number, where: string) => `Les prix automatiques fonctionnent à nouveau pour ${n} ${n === 1 ? 'offre' : 'offres'} ${where}.`,
        resumedScope: (where: string) => `Les prix automatiques fonctionnent à nouveau ${where}.`,
        resumedNone: (where: string) => `L’arrêt ${where} est levé. Aucune offre n’y a de prix automatiques.`,
        lifted: (where: string) => `L’arrêt ${where} est levé, mais les prix restent.`,
        stillStopped: (labels: readonly string[]) => ` Toujours arrêté : ${labels.join(', ')}.`,
        halted: (labels: readonly string[]) => ` Les prix qui suivent la concurrence attendent encore : le système a suspendu ${labels.join(', ')}.`,
      },
      wholeTenant: 'tout l’espace de travail', account: (channel: string) => `compte ${channel}`, storefront: (_channel: string, storefront: string) => storefront,
      unknownMember: 'membre inconnu', you: (role: string) => `${role} (vous)`,
      releasedBy: (when: string, who: string, note: string) => `${when} par ${who}${note ? ` : « ${note} »` : ''}`,
      haltReview: (when: string) => `Contrôle par nouvel échantillon après ${when}`, haltReleasedAuto: (when: string) => `automatiquement par un nouvel échantillon le ${when}`,
      notStopped: ['La synchronisation du stock', 'Une mise à jour déjà envoyée au canal : son résultat est accepté'],
      auditTitle: 'Journal d’audit : arrêts, rôles et événements des canaux',
      auditColumns: { when: 'Quand', action: 'Opération', who: 'Initié par', subject: 'Objet', note: 'Remarque' },
      // Шаг 191 (B): пустой журнал — за выбранный период; что журнал содержит, говорит его заголовок
      auditEmpty: 'Aucun événement trouvé pour la période sélectionnée.',
      auditActions: { 'pricing.stop_created': 'Tarification arrêtée', 'pricing.stop_released': 'Tarification reprise', 'pricing.halt_created': 'Site suspendu par le système', 'pricing.halt_released': 'Suspension du site levée', 'pricing.distrust_created': 'Défiance envers le canal par le système — tous les prix bloqués', 'pricing.distrust_released': 'Défiance envers le canal levée', 'membership.role_changed': 'Rôle modifié', 'channel.offer_unpublished': 'Offre non publiée : prix non compétitif' },
      /** Шаг 89: почему канал снял предложение — словами и с ценой «в другом месте», если канал её назвал */
      offerUnpublishedDetail: (elsewhere: string | null) => `Le même produit est moins cher ailleurs${elsewhere ? ` (${elsewhere})` : ''} — sur un autre canal ou vendu par Walmart lui-même. TMPrice ne modifie pas le prix à votre place ici.`,
      /** Шаг 88 [Р-213]: чья роль и как сменилась — прежняя и новая роль; в памяти стенда адреса участника нет */
      roleChanged: (member: string | null, from: string, to: string) => (member ? `${member} : ${from} → ${to}` : `${from} → ${to}`),
      system: 'Système',
      confirmTitle: (label: string) => `Arrêter tous les changements de prix : ${label} ?`,
      confirmTenant: (impact: string) => `${impact}. L’arrêt couvre aussi les comptes des canaux connectés plus tard. Le propriétaire ou un gestionnaire peut le lever avec l’authentification à deux facteurs (2FA).`,
      confirmChannel: (impact: string) => `${impact}. Le propriétaire ou un gestionnaire peut le lever avec une note.`,
    },
  },
};
