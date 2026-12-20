import type { AnyReasonCode, FloorRaiseReason, SanityNoteCode } from '@repracer/pricing-model';
import type { LimitCode } from '../explain.ts';
import type { GapCode } from '../world.ts';
import type { Messages } from './index.ts';
import { numberFormat, type AlertNumbers, type ReasonEffectCode, type ValueKey } from './shape.ts';
import type { Fmt, Locale, Template } from './types.ts';

const noValue = 'sin valor';
const opt = (f: Fmt, key: string, render: () => string): string => (f.has(key) ? render() : '');

const titles: Record<AnyReasonCode, string> = {
  INVALID_AMOUNT: 'Importe no válido en los datos de la competencia', CURRENCY_MISMATCH: 'Otra moneda en los datos de la competencia', PRICE_BASIS_MISMATCH: 'Bruto y neto confundidos',
  INCONSISTENT_SNAPSHOT: 'Datos de la competencia incoherentes', SNAPSHOT_FROM_FUTURE: 'Datos de la competencia con fecha futura', SNAPSHOT_TOO_OLD: 'Datos de la competencia desactualizados', OUT_OF_ORDER: 'Datos antiguos de la competencia omitidos',
  CHANNEL_HALTED: 'Precios basados en la competencia suspendidos', CHANNEL_MASS_SHIFT: 'Cambio masivo de precios — sitio suspendido', UNIT_SCALE_X100: 'Precio exactamente ×100',
  UNIT_SCALE_X0_01: 'Precio exactamente ×0.01', PRICE_BELOW_COST_ANCHOR: 'Precio de la competencia por debajo del costo', PRICE_ABOVE_COST_ANCHOR: 'Precio de la competencia muy por encima del costo',
  SNAPSHOT_INTERNAL_OUTLIER: 'Valor atípico en los datos de la competencia', CROSS_CHANNEL_MISMATCH: 'No coincide con otro canal', OUTSIDE_HISTORY_BAND: 'Fuera del historial de precios',
  NO_PLAUSIBILITY_ANCHOR: 'No se pudieron verificar los datos de la competencia', OWN_PRICE_DEVIATION: 'Muy lejos de nuestro precio', SELF_OFFER_DIVERGENCE: 'Nuestro precio es otro en el canal',
  INTERNAL_OUTLIER_IGNORED: 'Valor atípico no utilizado', MARKET_SHIFT_DISPERSED: 'Movimiento de precios del mercado', MARKET_SHIFT_SINGLE_SELLER: 'Un vendedor cambió sus precios',
  CROSS_CHANNEL_FX_UNAVAILABLE: 'Sin tipo de cambio para comparar canales',
  FIXED_PRICE: 'Precio fijo', MARGIN_TARGET: 'Precio para el margen objetivo', BUYBOX_MATCH: 'Igualar la Buy Box', BUYBOX_UNDERCUT: 'Quedar por debajo de la Buy Box',
  LOWEST_MATCH: 'Igualar el precio más bajo', LOWEST_UNDERCUT: 'Quedar por debajo del precio más bajo', CAPPED_AT_MIN_PRICE: 'Objetivo limitado a su precio mínimo',
  CAPPED_AT_MAX_PRICE: 'Objetivo limitado a su precio máximo', CAPPED_AT_MARGIN_FLOOR: 'Objetivo limitado al piso de margen', CLEARANCE_FLOOR: 'Modo liquidación', CAPPED_AT_CLEARANCE_FLOOR: 'Objetivo limitado al piso de liquidación', RAISED_TO_FLOOR: 'Subido hasta el piso', RAISED_TOWARD_FLOOR: 'Subido un paso hacia el piso', ALREADY_AT_TARGET: 'Ya está en el objetivo', WITHIN_DEADBAND: 'Cambio por debajo del umbral', SHADOW_ALREADY_PROPOSED: 'Ya propuesto en modo sombra', LADDER_PACED: 'Siguiente paso hacia el piso, más tarde',
  ALREADY_WINNING_BUYBOX: 'Ya tiene la Buy Box', NO_COMPETITOR_OFFERS: 'Sin competidores', TARGET_OUTSIDE_BOUNDS_HOLD: 'Objetivo fuera de los límites — se mantiene', CHANNEL_BOUNDS_HOLD: 'Fuera de los límites de precio del canal — no se envía', CLEARANCE_BELOW_CHANNEL_MIN: 'Liquidación por debajo del mínimo del canal',
  BUYBOX_WIN_TARGET: 'Ganar la Buy Box', CREEP_UP: 'Subido un paso mientras gana', CREEP_STEP_BACK: 'Buy Box perdida — vuelta al último precio ganador',
  CAPPED_AT_CREEP_CEILING: 'Por debajo del precio que perdió la Buy Box', BUYBOX_HOLDER_UNKNOWN: 'Titular de la Buy Box no indicado — se mantiene',
  BUYBOX_HOLDER_REQUIRED: 'Sin titular único de la Buy Box — se mantiene',
  ANCHOR_UNDERCUT: 'Precio según su referencia', COMPETITORS_FILTERED: 'Competidores filtrados por logística', NO_ELIGIBLE_COMPETITORS: 'Sin competidores tras su filtro — se mantiene',
  CREEP_PACED: 'Siguiente subida, más tarde', CREEP_PAUSED: 'Subidas en pausa tras perder la Buy Box', CREEP_AT_MAX: 'En su precio máximo — sin subida',
  COMPETITOR_REQUIREMENT_NOT_MET: 'Datos del canal insuficientes', COST_INPUTS_MISSING: 'Faltan datos de costos', MARGIN_UNATTAINABLE: 'Margen inalcanzable',
  BOUNDS_INVALID: 'Límites no válidos', ENGINE_CURRENCY_MISMATCH: 'Monedas distintas', INVALID_STRATEGY_PARAMS: 'Ajuste de estrategia no válido',
  APPROVED: 'Aprobado', NO_CHANGE: 'Sin cambio', BELOW_MIN_PRICE: 'Por debajo de su precio mínimo', BELOW_MARGIN_FLOOR: 'Por debajo del margen mínimo', ABOVE_MAX_PRICE: 'Por encima de su precio máximo',
  BOUND_UNRESOLVABLE: 'No se puede calcular el límite', STEP_LIMIT: 'Paso demasiado grande', CHANGE_RATE_LIMIT: 'Cambios demasiado frecuentes', INTENT_EXPIRED: 'Propuesta vencida',
  INTENT_INVALID: 'Error interno en la propuesta', SCOPE_NOT_ACTIVE: 'Oferta inactiva', PRICING_STOPPED: 'Precios detenidos por una persona', INTERNAL_BOUND_VIOLATION: 'Error interno de límites',
  COST_REQUIRED: 'falta el costo',
  MIN_PRICE_MISSING: 'Falta el precio mínimo', MAX_PRICE_MISSING: 'Falta el precio máximo', BOUNDS_INVERTED: 'Precio mínimo por encima del máximo', BOUND_CURRENCY_MISMATCH: 'Límite en otra moneda',
  SCOPE_NOT_ENGINE: 'Precios automáticos desactivados', NO_SCOPE_FOR_PRODUCT: 'Producto sin precios automáticos', WRITE_BLOCKED_BY_BOUND_RECHECK: 'Detenido por la revisión de límites',
  WRITE_NOT_ACCEPTED_BY_CHANNEL: 'Rechazado por el canal', BOUNDS_VERSION_CHANGED: 'Límites cambiados durante la decisión', DIVERGENCE_CASE_OPENED: 'Discrepancia en el canal',
  HALT_AUTO_RELEASED: 'Suspensión levantada automáticamente', HALT_REVIEW_FAILED: 'Suspensión prolongada', HALT_MANUALLY_RELEASED: 'Suspensión levantada manualmente',
  MARGIN_WITHOUT_COST: 'Margen sin costo', STRATEGY_MISSING: 'Sin estrategia', WRITE_SUPERSEDED_BY_NEWER_VERSION: 'Reemplazado por un precio más reciente', WRITE_RETRIES_EXHAUSTED: 'Reintentos agotados',
  WRITE_PRICING_MODE_CHANGED: 'Modo de precios cambiado', WRITE_EDIT_BUDGET_EXHAUSTED: 'Presupuesto de ediciones agotado', WRITE_QUEUED_BEHIND_IN_FLIGHT: 'Esperando la actualización anterior',
  WRITE_RETRY_SCHEDULED: 'Reintento programado', WRITE_OUTCOME_RECONCILED: 'Resultado verificado', WRITE_SCOPE_BLOCKED: 'Oferta bloqueada', WRITE_BUDGET_DAY_UNCONFIRMED: 'Día del sitio sin confirmar', QUANTITY_WRITES_REVOKED: 'Actualizaciones de inventario revocadas', STOCK_FIGURE_MISSING: 'Sin cifra de la fuente de inventario', WRITE_HELD_IN_SHADOW: 'Retenido por el modo sombra', WRITE_LIVE_WRITES_FORBIDDEN: 'Envíos reales desactivados en este entorno', WRITE_SUPERSEDED_BY_STOP: 'Decidido antes de una detención — se decide de nuevo',
  CHANNEL_PRICE_BASIS_MISMATCH: 'Base de precio incorrecta — canal no confiable',
  CHANNEL_DISTRUSTED: 'Canal no confiable — todos los precios retenidos',
};

/** Р-209, Р-210: после чего поднята цена без наблюдения конкурентов */
const RAISE_AFTER_TEXT: Readonly<Record<FloorRaiseReason, string>> = {
  // Шаг 102: рост себестоимости называет фраза впереди (costRaise), а не хвост «после чего»
  COST_UPDATE: '',
  FLOOR_RECHECK: ' después de recalcular el piso antes del envío (costo, comisiones, tipo de cambio e IVA actuales)',
  FX_UPDATE: ' tras la actualización del tipo de cambio del BCE',
  BOUNDS_UPDATE: ' después de que cambiara su precio mínimo o máximo',
  GUARDRAIL_UPDATE: ' después de que cambiara su margen mínimo o su límite de paso',
  VAT_UPDATE: ' después de que cambiara la tasa de IVA',
  CLEARANCE_ENDED: ' después de terminar la liquidación',
};
const raiseAfter = (f: Fmt): string => RAISE_AFTER_TEXT[String(f.get('after') ?? '') as FloorRaiseReason] ?? '';
/** Шаг 102 [Р-227]: рост себестоимости поднял пол — словами владельца, впереди фразы; граница пола — словами */
const costRaise = (f: Fmt): string => (f.get('after') === 'COST_UPDATE' ? 'El costo unitario subió: el piso subió. ' : '');
const floorWord = (f: Fmt): string => ({ margin_floor: 'su piso de margen', break_even: 'su punto de equilibrio', clearance: 'su piso de liquidación' } as Record<string, string>)[String(f.get('bound'))] ?? 'su precio mínimo';
const deviation = (f: Fmt) => opt(f, 'deviationBp', () => ` en un ${f.bp('deviationBp')}`);

/** Шаг 101 [Р-226]: фильтр «Compete with», ориентир и почему Buy Box не участвовал — словами */
const COMPETE_WITH_TEXT: Readonly<Record<string, string>> = { CHANNEL: 'solo FBA', MERCHANT: 'solo FBM' };
const competeWithText = (f: Fmt) => COMPETE_WITH_TEXT[String(f.get('competeWith'))] ?? noValue;
const BUYBOX_UNUSED_TEXT: Readonly<Record<string, string>> = {
  ABSENT: 'el canal no dio precio de Buy Box', SELF: 'la Buy Box es suya', UNKNOWN: 'el canal no indica su titular',
  EXCLUDED: 'su titular queda excluido por su filtro', NO_SHIPPING: 'su precio de envío es desconocido',
};
const anchorLine = (f: Fmt): string => {
  const [name, other] = f.get('anchorUsed') === 'BUYBOX' ? ['Buy Box', 'precio más bajo'] : ['precio más bajo', 'Buy Box'];
  const note = f.has('otherAnchorMinor')
    ? (f.get('otherAnchorMinor') === f.get('anchorMinor') ? ` (${other} ${f.money('otherAnchorMinor')}: igual)` : ` (menor que ${other} ${f.money('otherAnchorMinor')})`)
    : f.has('buyboxUnused') ? ` (Buy Box no usada: ${BUYBOX_UNUSED_TEXT[String(f.get('buyboxUnused'))] ?? noValue})`
    : f.get('anchorSetting') === 'LOWER_OF_TWO' ? ' (sin precio más bajo con que comparar)' : '';
  return `Referencia: ${name} ${f.money('anchorMinor')}${note}`;
};

const reasons: Record<AnyReasonCode, Template> = {
  INVALID_AMOUNT: (f) => `Datos de la competencia rechazados: importe no válido en ${f.value('field')}${opt(f, 'offerRank', () => ` de la oferta n.º ${f.count('offerRank')}`)}${opt(f, 'valueMinor', () => `: ${f.money('valueMinor')}`)}.`,
  CURRENCY_MISMATCH: (f) => `Datos de la competencia rechazados: ${f.value('field')} está en ${f.raw('actual')}, y la oferta tiene precio en ${f.raw('expected')}.`,
  PRICE_BASIS_MISMATCH: (f) => `Datos de la competencia rechazados: llegó ${f.value('field')} como precio ${f.value('actual')}, pero este sitio usa precio ${f.value('expected')}.`,
  INCONSISTENT_SNAPSHOT: (f) => {
    switch (f.get('inconsistency')) {
      case 'OFFER_TOTAL_NOT_PRICE_PLUS_SHIPPING':
        return `Datos de la competencia rechazados: la oferta n.º ${f.count('offerRank')} suma ${f.money('totalMinor')} en total, pero el precio ${f.money('offerPriceMinor')} más el envío ${f.money('shippingMinor')} da otra cifra.`;
      case 'MORE_OFFERS_THAN_TOP_N':
        return `Datos de la competencia rechazados: incluyen ${f.count('offers')} ofertas, aunque el canal prometía las ${f.count('topN')} mejores.`;
      default:
        return `Datos de la competencia rechazados: la Buy Box (${f.money('buyboxMinor')}) no coincide con la oferta en primer lugar (${f.money('rankOneMinor')}).`;
    }
  },
  SNAPSHOT_FROM_FUTURE: (f) => `Datos de la competencia rechazados: observados ${f.seconds('skewSeconds')} en el futuro (se permite ${f.seconds('maxSkewSeconds')}).`,
  SNAPSHOT_TOO_OLD: (f) => `Datos de la competencia rechazados: tienen ${f.seconds('ageSeconds')} de antigüedad (límite ${f.seconds('maxAgeSeconds')}).`,
  OUT_OF_ORDER: (f) => `Llegaron tarde datos antiguos de la competencia y se omitieron: ya se usan datos más recientes (${f.when('lastAcceptedAt')}). Su precio no se ve afectado: no hay nada que hacer.`,
  CHANNEL_HALTED: (f) => {
    const since = opt(f, 'haltedAt', () => ` desde ${f.when('haltedAt')}`);
    const why = opt(f, 'haltReason', () => ` (${f.value('haltReason')})`);
    switch (f.get('stage')) {
      case 'INPUT': return `Los datos de la competencia de este sitio están suspendidos${since}${why}; no se usan hasta que se reanuden.`;
      case 'GATE': return `Retenido: los precios basados en datos de la competencia están suspendidos en este sitio${since}${why}.`;
      case 'DISPATCH': return 'No enviado: el sitio quedó suspendido para precios basados en la competencia antes del envío.';
      default: return 'Rechazado por la base de datos: el sitio está suspendido para precios basados en la competencia.';
    }
  },
  CHANNEL_MASS_SHIFT: (f) => `Precios basados en la competencia suspendidos: ${f.count('sameDirection')} de ${f.count('products')} productos se movieron ${f.value('direction')} casi con el mismo factor ${f.ratio('medianFactor')} en ${f.minutes('windowMinutes')} (dispersión ${f.ratio('spread')}); parece un error al leer los datos.`,
  UNIT_SCALE_X100: (f) => `Datos de la competencia rechazados: ${f.value('field')} ${f.money('valueMinor')} es exactamente 100 veces la referencia ${f.money('referenceMinor')} (${f.value('anchor')}); probablemente un error en el punto decimal.`,
  UNIT_SCALE_X0_01: (f) => `Datos de la competencia rechazados: ${f.value('field')} ${f.money('valueMinor')} es exactamente 1/100 de la referencia ${f.money('referenceMinor')} (${f.value('anchor')}); probablemente un error en el punto decimal.`,
  PRICE_BELOW_COST_ANCHOR: (f) => `Datos de la competencia rechazados: ${f.value('field')} ${f.money('valueMinor')} está por debajo de ${f.ratio('limit')} el costo unitario ${f.money('costMinor')}; no es creíble.`,
  PRICE_ABOVE_COST_ANCHOR: (f) => `Datos de la competencia rechazados: ${f.value('field')} ${f.money('valueMinor')} es más de ${f.ratio('limit')} el costo unitario ${f.money('costMinor')}; no es creíble.`,
  SNAPSHOT_INTERNAL_OUTLIER: (f) => `Datos de la competencia rechazados: una oferta de ${f.money('valueMinor')} se aleja más de ${f.ratio('outlierFactor')} de la mediana ${f.money('medianMinor')} de ${f.count('offers')} ofertas.`,
  CROSS_CHANNEL_MISMATCH: (f) => `Datos de la competencia rechazados: ${f.value('field')} ${f.money('valueMinor')} difiere ${f.ratio('ratio')} del mismo EAN en ${f.list('referenceStorefronts')} (${f.money('referenceMinor')}, límite ${f.ratio('limit')})${opt(f, 'fxRateDate', () => `, convertido al tipo de cambio del BCE (${f.date('fxRateDate')})`)}.`,
  OUTSIDE_HISTORY_BAND: (f) => `Datos de la competencia rechazados: ${f.value('field')} ${f.money('valueMinor')} está fuera del rango ${f.money('bandLowMinor')}–${f.money('bandHighMinor')} observado en ${f.count('days')} días.`,
  NO_PLAUSIBILITY_ANCHOR: (f) => `Datos de la competencia no usados: no teníamos datos con los que verificarlos (${f.count('competitorOffers')} ofertas de la competencia, ${f.count('historyDays')} días de historial de precios, costo unitario ${f.get('costDeclared') ? 'declarado' : 'sin declarar'}). Su precio sigue igual. Declare el costo unitario: así se pueden verificar los precios de la competencia.`,
  OWN_PRICE_DEVIATION: (f) => `Advertencia: ${f.value('field')} ${f.money('valueMinor')} difiere ${f.ratio('ratio')} de nuestro precio ${f.money('ourPriceMinor')}; los datos de la competencia se aceptaron.`,
  SELF_OFFER_DIVERGENCE: (f) => `Nuestra oferta muestra ${f.money('valueMinor')} en el canal, pero nuestro precio es ${f.money('ourPriceMinor')}; se abrió un caso de discrepancia.`,
  INTERNAL_OUTLIER_IGNORED: (f) => `Advertencia: una oferta de ${f.money('valueMinor')} está lejos de la mediana ${f.money('medianMinor')}, pero la estrategia no la usa.`,
  MARKET_SHIFT_DISPERSED: (f) => `Movimiento del mercado: ${f.count('sameDirection')} de ${f.count('products')} productos se movieron ${f.value('direction')} con factores distintos (dispersión ${f.ratio('spread')}); los precios siguen funcionando.`,
  MARKET_SHIFT_SINGLE_SELLER: (f) => `Movimiento del mercado: un vendedor (${f.raw('seller')}) cambió los precios de ${f.count('sameDirection')} productos; los precios siguen funcionando.`,
  CROSS_CHANNEL_FX_UNAVAILABLE: (f) => `La comparación por EAN omitió ${f.value('channel')} ${f.raw('marketplace')}: su precio está en ${f.raw('currency')} y no hay tipo de cambio del BCE a ${f.raw('expected')} (${f.value('cause')}).`,

  FIXED_PRICE: (f) => `Precio fijo de la estrategia: ${f.money('targetMinor')}.`,
  MARGIN_TARGET: (f) => `Precio para el margen objetivo de ${f.bp('marginBp')}: ${f.money('targetMinor')}.`,
  BUYBOX_MATCH: (f) => `Igualar la Buy Box (${f.money('buyboxMinor')}): ${f.money('targetMinor')}.`,
  BUYBOX_UNDERCUT: (f) => `Quedar ${f.money('undercutMinor')} por debajo de la Buy Box (${f.money('buyboxMinor')}): ${f.money('targetMinor')}.`,
  LOWEST_MATCH: (f) => `Igualar el precio más bajo ${f.get('scope') === 'MARKET' ? 'del mercado' : 'entre las ofertas visibles'} (${f.money('lowestMinor')}): ${f.money('targetMinor')}.`,
  LOWEST_UNDERCUT: (f) => `Quedar ${f.money('undercutMinor')} por debajo del precio más bajo (${f.money('lowestMinor')}): ${f.money('targetMinor')}.`,
  CAPPED_AT_MIN_PRICE: (f) => `Se quería ${f.money('targetMinor')}, limitado a su mínimo de ${f.money('minMinor')}.`,
  CAPPED_AT_MAX_PRICE: (f) => `El objetivo ${f.money('targetMinor')} está por encima de su precio máximo — se limita a ${f.money('maxMinor')}.`,
  CAPPED_AT_MARGIN_FLOOR: (f) => `El objetivo ${f.money('targetMinor')} está por debajo de su piso de margen ${f.money('floorMinor')} (margen ${f.bp('minMarginBp')}) — se fija en el piso de margen.`,
  // Шаг 102 [Р-227]: режим распродажи — пол ниже безубыточности намеренно; убыток на штуку называется суммой
  CLEARANCE_FLOOR: (f) => (f.has('lossPerUnitMinor') ? `Modo liquidación: el piso de ${f.money('floorMinor')} está por debajo del punto de equilibrio de ${f.money('breakEvenMinor')} (−${f.money('lossPerUnitMinor')} por unidad).` : f.has('breakEvenMinor') ? `Modo liquidación: piso de ${f.money('floorMinor')}, punto de equilibrio de ${f.money('breakEvenMinor')}.` : `Modo liquidación: piso de ${f.money('floorMinor')} — el punto de equilibrio no se puede calcular.`),
  CAPPED_AT_CLEARANCE_FLOOR: (f) => `El objetivo ${f.money('targetMinor')} está por debajo de su piso de liquidación de ${f.money('floorMinor')} — se fija en el piso de liquidación.`,
  CLEARANCE_BELOW_CHANNEL_MIN: (f) => `Su piso de liquidación de ${f.money('floorMinor')} está por debajo del mínimo definido en el canal (${f.money('channelMinMinor')}): los precios inferiores se envían, como usted confirmó, y el canal puede desactivar esta oferta.`,
  RAISED_TO_FLOOR: (f) => costRaise(f) + (f.get('bound') === 'break_even'
    ? `Su precio ${f.money('currentMinor')} estaba por debajo de su punto de equilibrio — subido a ${f.money('floorMinor')}${raiseAfter(f)}.`
    : f.get('bound') === 'clearance'
    ? `Su precio ${f.money('currentMinor')} estaba por debajo de su piso de liquidación — subido a ${f.money('floorMinor')}${raiseAfter(f)}.`
    : f.get('bound') === 'margin_floor'
    ? `Su precio ${f.money('currentMinor')} estaba por debajo de su piso de margen — subido a su piso de margen ${f.money('floorMinor')}${raiseAfter(f)}${opt(f, 'minMarginBp', () => ` (margen ${f.bp('minMarginBp')})`)}.`
    : `Su precio ${f.money('currentMinor')} estaba por debajo de su precio mínimo — subido a ${f.money('floorMinor')}${raiseAfter(f)}.`),
  RAISED_TOWARD_FLOOR: (f) => costRaise(f) + `Su precio ${f.money('currentMinor')} está por debajo de ${floorWord(f)} ${f.money('floorMinor')} — subido un paso${raiseAfter(f)}, hasta donde lo permite el límite de paso de ${f.bp('stepLimitBp')}; ${f.get('stepsLeft') === 1 ? `falta aproximadamente ${f.count('stepsLeft')} paso` : `faltan unos ${f.count('stepsLeft')} pasos`} hasta el piso.`,
  ALREADY_AT_TARGET: (f) => `El precio ya es igual al objetivo ${f.money('targetMinor')}.`,
  WITHIN_DEADBAND: (f) => `La diferencia de ${f.money('deltaMinor')} está por debajo del umbral de ${f.money('deadbandMinor')} — el precio se mantiene.`,
  // Р-171 (шаг 41): то же предложение уже удержано тенью — повторять его незачем
  LADDER_PACED: (f) => `Su precio ${f.money('currentMinor')} está por debajo del piso ${f.money('floorMinor')}; el siguiente paso hacia él llegará no antes de ${f.when('nextStepAt')} — un paso por cada recálculo programado; los movimientos de la competencia no lo aceleran.`,
  SHADOW_ALREADY_PROPOSED: (f) => `No se envió nada: el modo sombra ya retiene este mismo precio (${f.money('heldMinor')}), así que el motor no lo vuelve a proponer. Los precios llegan a su tienda solo después de activar el envío de precios.`,
  ALREADY_WINNING_BUYBOX: () => 'Ya tiene la Buy Box — el precio se mantiene.',
  // Шаг 97 [Р-219, Р-221]: «Win the Buy Box» и держатель, которого канал не называет
  BUYBOX_WIN_TARGET: (f) => `La Buy Box le cuesta al comprador ${f.money('winnerLandedMinor')} con envío; ${f.money('undercutMinor')} por debajo${(f.get('handicapMinor') as number) > 0 ? `, ${f.money('handicapMinor')} más porque el canal gestiona los envíos del ganador y no los suyos` : ''}, menos su envío de ${f.money('ownShippingMinor')}: ${f.money('targetMinor')}.`,
  CREEP_UP: (f) => `Usted tiene la Buy Box — subido un paso de ${f.bp('creepStepBp')}, de ${f.money('fromMinor')} a ${f.money('toMinor')}.`,
  CREEP_STEP_BACK: (f) => `La Buy Box se perdió en ${f.money('lostAtMinor')} justo después de una subida — vuelta a ${f.money('backToMinor')}, el último precio que la mantuvo; las subidas se pausan hasta ${f.when('pausedUntil')}.`,
  CAPPED_AT_CREEP_CEILING: (f) => `Mientras las subidas están en pausa, ${f.money('ceilingMinor')}, el precio con el que se perdió la Buy Box, es el tope: el objetivo ${f.money('targetMinor')} se mantiene por debajo.`,
  BUYBOX_HOLDER_UNKNOWN: (f) => `Este canal no indica quién tiene la Buy Box. Su precio ${f.money('currentMinor')} es igual al de la Buy Box (${f.money('buyboxMinor')}), así que la Buy Box puede ser suya; ponerse por debajo sería perseguir su propio precio a la baja. El precio se mantiene.`,
  BUYBOX_HOLDER_REQUIRED: (f) => `${f.get('buyboxHolder') === 'NO_MAJORITY' ? 'Ningún vendedor tiene más de la mitad de las visitas, así que nadie cuenta como titular de la Buy Box.' : 'Este canal no indicó quién tiene la Buy Box.'} Su estrategia sigue a un titular indicado, así que el precio se mantiene.`,
  // Шаг 101 [Р-226]: ориентир, фильтр и «никого после фильтра»
  ANCHOR_UNDERCUT: (f) => `${anchorLine(f)}; ${(f.get('undercutMinor') as number) > 0 ? `${f.money('undercutMinor')} por debajo` : 'igualado'}${(f.get('handicapMinor') as number) > 0 ? `, ${f.money('handicapMinor')} más porque el canal gestiona el envío de esa oferta y no el suyo` : ''}${(f.get('ownShippingMinor') as number) > 0 ? `, menos su envío de ${f.money('ownShippingMinor')}` : ''}: ${f.money('targetMinor')}.`,
  COMPETITORS_FILTERED: (f) => `Competir con: ${competeWithText(f)} — ${f.get('offersConsidered') === 1 ? 'se consideró' : 'se consideraron'} ${f.count('offersConsidered')} de ${f.count('offersTotal')} ${f.get('offersTotal') === 1 ? 'oferta' : 'ofertas'}${(f.get('offersUnknown') as number) > 0 ? `; ${f.count('offersUnknown')} ${f.get('offersUnknown') === 1 ? 'excluida' : 'excluidas'}: logística desconocida` : ''}.`,
  NO_ELIGIBLE_COMPETITORS: (f) => `Competir con: ${competeWithText(f)} — ${f.get('buyboxHolder') === 'EXCLUDED' ? 'el titular de la Buy Box queda excluido por su filtro y esta estrategia solo sigue la Buy Box'
    : f.get('buyboxHolder') === 'UNKNOWN' ? 'el canal no indica la logística del titular de la Buy Box y esta estrategia solo sigue la Buy Box'
    : `ningún competidor cumple su filtro (${f.count('offersTotal')} ${f.get('offersTotal') === 1 ? 'oferta' : 'ofertas'}${(f.get('offersUnknown') as number) > 0 ? `, ${f.count('offersUnknown')} con logística desconocida` : ''})`}. El precio se mantiene: su filtro sigue vigente y no se amplía a todos los competidores.`,
  CREEP_PACED: (f) => `Usted tiene la Buy Box en ${f.money('currentMinor')}; la siguiente subida llegará no antes de ${f.when('nextStepAt')} — un paso por cada recálculo programado.`,
  CREEP_PAUSED: (f) => `Usted tiene la Buy Box en ${f.money('currentMinor')}; las subidas están en pausa hasta ${f.when('pausedUntil')} porque la Buy Box se perdió tras una subida.`,
  CREEP_AT_MAX: (f) => `Usted tiene la Buy Box en ${f.money('currentMinor')}, que es su precio máximo (${f.money('maxMinor')}) — sin subida.`,
  NO_COMPETITOR_OFFERS: () => 'No hay ofertas de la competencia: nada que seguir.',
  TARGET_OUTSIDE_BOUNDS_HOLD: (f) => `El objetivo ${f.money('targetMinor')} está fuera de ${f.money('minMinor')}–${f.money('maxMinor')}; la estrategia está configurada para mantener el precio.`,
  CHANNEL_BOUNDS_HOLD: (f) => (f.get('side') === 'MAX'
    ? `El precio ${f.money('targetMinor')} está por encima del máximo definido en el canal (${f.money('channelMaxMinor')}): el canal desactivaría esta oferta, así que el precio no se envió.`
    : `El precio ${f.money('targetMinor')} está por debajo del mínimo definido en el canal (${f.money('channelMinMinor')}): el canal desactivaría esta oferta, así que el precio no se envió.`),
  COMPETITOR_REQUIREMENT_NOT_MET: (f) => `Estrategia no evaluada: los datos del canal no aportan ${f.list('unmet')}${opt(f, 'requiredCompleteness', () => ` (necesita ${f.value('requiredCompleteness')}${opt(f, 'requiredN', () => ` ${f.count('requiredN')}`)}, recibió ${f.has('actualCompleteness') ? f.value('actualCompleteness') : noValue}${opt(f, 'actualN', () => ` ${f.count('actualN')}`)})`)}${opt(f, 'ageSeconds', () => `; antigüedad de los datos ${f.seconds('ageSeconds')}${opt(f, 'maxStalenessSeconds', () => `, límite ${f.seconds('maxStalenessSeconds')}`)}`)}.`,
  COST_INPUTS_MISSING: (f) => `Estrategia no evaluada: falta ${f.value('missing')}.`,
  MARGIN_UNATTAINABLE: (f) => `No se puede alcanzar el margen objetivo de ${f.bp('marginBp')}: comisión ${f.bp('feeRateBp')}, comisión fija ${f.money('fixedFeeMinor')}, costo unitario ${f.money('unitCostMinor')}${opt(f, 'vatRateBp', () => `, IVA ${f.bp('vatRateBp')}`)}.`,
  BOUNDS_INVALID: (f) => `Estrategia no evaluada: los límites ${f.money('minMinor')}–${f.money('maxMinor')} no son válidos.`,
  ENGINE_CURRENCY_MISMATCH: (f) => `Estrategia no evaluada: la moneda no coincide (${f.value('source')}: ${f.raw('actual')}; oferta: ${f.raw('expected')}).`,
  INVALID_STRATEGY_PARAMS: (f) => `Estrategia no evaluada: el ajuste “${f.value('param')}”${opt(f, 'settingMinor', () => ` ${f.money('settingMinor')}`)}${opt(f, 'settingBp', () => ` ${f.bp('settingBp')}`)} debe ser ${f.value('allowed')}.`,

  // Р-208: ступень лестницы ниже пола — одобрена как шаг к полу, а не «в границах»
  APPROVED: (f) => (Number(f.get('finalMinor')) < Number(f.get('floorMinor'))
    ? `Paso a ${f.money('finalMinor')} hacia el piso ${f.money('floorMinor')} aprobado; el precio sigue por debajo del piso.`
    : `Precio ${f.money('finalMinor')} aprobado dentro de ${f.money('floorMinor')}–${f.money('ceilingMinor')}.`),
  NO_CHANGE: () => 'Sin cambio de precio: la decisión se registra sin enviar nada.',
  BELOW_MIN_PRICE: (f) => f.get('floor') === 'CLEARANCE' ? `Rechazado: ${f.money('proposedMinor')} está por debajo de su piso de liquidación de ${f.money('minMinor')}${deviation(f)}.` : `Rechazado: ${f.money('proposedMinor')} está por debajo de su precio mínimo de ${f.money('minMinor')}${deviation(f)}.`,
  BELOW_MARGIN_FLOOR: (f) => `Rechazado: ${f.money('proposedMinor')} está por debajo del piso de margen de ${f.money('floorMinor')}${opt(f, 'minMarginBp', () => ` (margen ${f.bp('minMarginBp')})`)}${deviation(f)}.`,
  ABOVE_MAX_PRICE: (f) => `Rechazado: ${f.money('proposedMinor')} está por encima de su precio máximo de ${f.money('maxMinor')}${deviation(f)}.`,
  BOUND_UNRESOLVABLE: (f) => f.get('cause') === 'MARGIN_FLOOR_ABOVE_MAX_PRICE'
    ? `Rechazado: ${f.value('bound')} está por encima de su precio máximo${opt(f, 'minMarginBp', () => ` (margen mínimo ${f.bp('minMarginBp')})`)}: ningún precio cabe, los precios quedan congelados. Suba el precio máximo o active la liquidación. No se envía nada.`
    : `Rechazado: no se puede calcular ${f.value('bound')} — ${f.value('cause')}${opt(f, 'boundCurrency', () => ` (límite ${f.raw('boundCurrency')} ${f.value('boundBasis')}, oferta ${f.raw('scopeCurrency')} ${f.value('scopeBasis')})`)}${opt(f, 'minMarginBp', () => ` (margen mínimo ${f.bp('minMarginBp')})`)}. No se envía nada.`,
  STEP_LIMIT: (f) => `Retenido: el cambio de ${f.money('currentMinor')} a ${f.money('proposedMinor')} es de ${f.bp('stepBp')}, y el paso permitido es de ${f.bp('limitBp')}.`,
  CHANGE_RATE_LIMIT: (f) => `Retenido: ya hubo ${f.count('changes')} cambios en la última hora, y el límite es ${f.count('limit')}.`,
  INTENT_EXPIRED: (f) => `Rechazado: el precio propuesto esperó ${f.seconds('waitedSeconds')} y venció (${f.when('expiresAt')}).`,
  INTENT_INVALID: (f) => `Rechazado: error interno — ${f.value('problem')}.`,
  SCOPE_NOT_ACTIVE: (f) => `Retenido: la oferta está ${f.value('status')}, con modo de precios ${f.value('mode')}${opt(f, 'blockedByErrorCode', () => ` desde ${f.when('blockedSince')} por ${f.value('blockedByErrorCode')}`)}${opt(f, 'action', () => `. ${f.value('action')}`)}.`,
  PRICING_STOPPED: (f) => {
    switch (f.get('stage')) {
      case 'GATE': return `Retenido: los precios están detenidos para ${f.value('scope')} desde ${f.when('stoppedAt')}; ningún precio cambia hasta que una persona los reanude.`;
      case 'DISPATCH': return 'No enviado: una persona detuvo los precios antes del envío.';
      default: return 'Rechazado por la base de datos: una persona detuvo los precios.';
    }
  },
  INTERNAL_BOUND_VIOLATION: (f) => `Rechazado: error interno — ${f.value('check')} encontró ${f.money('amountMinor')} fuera de ${f.money('floorMinor')}–${f.money('ceilingMinor')}; se generó una alerta.`,

  // Р-131 (step 27): the requirement is shown when the seller tries to enable the strategy, not as silently missing decisions
  COST_REQUIRED: (f) => `Precios automáticos no activados: sin el costo unitario declarado no hay con qué comparar los precios de la competencia${opt(f, 'cause', () => ` — ${f.value('cause')}`)}; ingrese el costo unitario.`,
  MIN_PRICE_MISSING: () => 'Precios automáticos no activados: su precio mínimo no está definido.',
  MAX_PRICE_MISSING: () => 'Precios automáticos no activados: su precio máximo no está definido.',
  BOUNDS_INVERTED: (f) => `Precios automáticos no activados: su precio mínimo de ${f.money('minMinor')} está por encima de su precio máximo de ${f.money('maxMinor')}.`,
  BOUND_CURRENCY_MISMATCH: (f) => `Precios automáticos no activados: ${f.value('bound')} — ${f.has('cause') ? f.value('cause') : 'no coincide'}${opt(f, 'boundCurrency', () => ` (${f.raw('boundCurrency')} ${f.has('boundBasis') ? f.value('boundBasis') : ''})`)}; la oferta está en ${f.raw('scopeCurrency')}, ${f.value('scopeBasis')}.`,
  SCOPE_NOT_ENGINE: () => 'Los precios automáticos están desactivados para esta oferta.',
  NO_SCOPE_FOR_PRODUCT: () => 'Estos datos de la competencia no corresponden a ninguna de nuestras ofertas con precios automáticos.',
  WRITE_BLOCKED_BY_BOUND_RECHECK: (f) => f.get('violated') === 'FLOOR_UNRESOLVABLE'
    ? `No enviado: al enviar no se pudo volver a calcular el piso — ${f.value('cause')}.`
    : `No enviado: al enviar, ${f.money('amountMinor')} está ${f.get('violated') === 'FLOOR' ? `por debajo del piso de ${f.money('floorMinor')}${opt(f, 'marginFloorMinor', () => ` (piso de margen de ${f.money('marginFloorMinor')} con un margen mínimo de ${f.bp('minMarginBp')}, recalculado con el costo, la comisión, el tipo de cambio y el IVA actuales)`)}` : `por encima del techo de ${f.money('ceilingMinor')}`}.`,
  WRITE_NOT_ACCEPTED_BY_CHANNEL: (f) => `El canal rechazó el precio: ${f.value('status')}${opt(f, 'httpStatus', () => ` (HTTP ${f.raw('httpStatus')})`)}${opt(f, 'channelCode', () => `, código del canal ${f.raw('channelCode')}`)}.`,
  BOUNDS_VERSION_CHANGED: (f) => `Hubo un cambio en ${f.has('changed') ? f.list('changed') : 'el contexto de la decisión'} mientras se tomaba la decisión (intento ${f.count('attempt')})${f.get('oldMinMinor') !== f.get('newMinMinor') && f.has('newMinMinor') ? ` — su precio mínimo ${f.money('oldMinMinor')} → ${f.money('newMinMinor')}` : ''}${f.get('oldMaxMinor') !== f.get('newMaxMinor') && f.has('newMaxMinor') ? ` — su precio máximo ${f.money('oldMaxMinor')} → ${f.money('newMaxMinor')}` : ''}; el precio se recalculó.`,
  DIVERGENCE_CASE_OPENED: (f) => `Caso de discrepancia abierto: el canal muestra ${f.money('observedMinor')} y esperamos ${f.money('expectedMinor')}.`,
  HALT_AUTO_RELEASED: (f) => `La suspensión se levantó automáticamente: una muestra nueva de ${f.count('sampleSize')} productos pasó la revisión.`,
  HALT_REVIEW_FAILED: (f) => `La suspensión sigue: una muestra de ${f.count('sampleSize')} productos tuvo ${f.count('failed')} fallos${opt(f, 'nextReviewAt', () => `; próxima revisión: ${f.when('nextReviewAt')}`)}.`,
  HALT_MANUALLY_RELEASED: (f) => `La suspensión se levantó manualmente${opt(f, 'note', () => `: “${f.raw('note')}”`)}.`,
  MARGIN_WITHOUT_COST: (f) => {
    const needs = String(f.get('requiredBy') ?? '').split(',').filter(Boolean).map((r) => (r === 'STRATEGY' ? `la estrategia de ${f.value('strategyType')}` : `el margen mínimo de ${f.bp('minMarginBp')}`));
    return `Advertencia: ${needs.join(' y ')} ${needs.length > 1 ? 'necesitan' : 'necesita'} el costo unitario, pero ${f.value('cause')}. Todos los precios se rechazarán hasta que esté disponible.`;
  },
  STRATEGY_MISSING: () => 'Precios automáticos no activados: la oferta no tiene estrategia.',

  WRITE_SUPERSEDED_BY_NEWER_VERSION: (f) => `No enviado: un precio más reciente (versión ${f.count('newerVersion')}) lo reemplazó antes del envío.`,
  WRITE_RETRIES_EXHAUSTED: (f) => `No enviado: el canal falló ${f.count('attempts')} veces (${f.value('code')}); se generó una alerta.`,
  WRITE_PRICING_MODE_CHANGED: (f) => `No enviado: el modo de precios cambió a ${f.value('mode')}.`,
  WRITE_EDIT_BUDGET_EXHAUSTED: (f) => `No enviado: el presupuesto diario de ediciones está agotado${f.has('used') && f.has('limit') ? ` (${f.count('used')} de ${f.count('limit')})` : ''}${opt(f, 'budgetDay', () => ` para ${f.date('budgetDay')}`)}${opt(f, 'timeZone', () => ` (${f.raw('timeZone')})`)}${opt(f, 'resetsAt', () => `; se renovará: ${f.when('resetsAt')}`)}.`,
  // Р-169 (шаг 41): аккаунт ушёл в тень, пока запись была в полёте — повтор в канал не идёт
  WRITE_HELD_IN_SHADOW: (f) => `Modo sombra: los precios se calculan, no se envían. Active el envío en Modo sombra.`,
  // Шаг 119 (P0-09): QA — база закрыта для боевых записей
  WRITE_LIVE_WRITES_FORBIDDEN: () => `No enviado: este entorno nunca envía nada a un canal; los envíos reales están desactivados en su base de datos. La decisión se conserva; nada llegó a la tienda.`,
  WRITE_SUPERSEDED_BY_STOP: (f) => {
    const before = f.get('stopKind') === 'CHANNEL_DISTRUST' ? 'se retuvieran todos los precios de este canal; la retención ya se levantó'
      : f.get('stopKind') === 'PRICING_HALT' ? 'se suspendieran los precios basados en la competencia; la suspensión ya se levantó'
        : 'una persona detuviera los precios; la detención ya se levantó';
    return `No enviado: este precio se decidió antes de que ${before}. Un precio decidido antes de una detención nunca llega a su tienda después de ella: el precio se decide de nuevo con datos actuales.`;
  },
  QUANTITY_WRITES_REVOKED: (f) => `No enviado: se revocaron las actualizaciones de inventario de la cuenta del canal ${f.raw('channelAccountId')}, así que no se envía inventario a su tienda. La sincronización de inventario se vuelve a activar solo con una nueva confirmación de que ninguna otra herramienta gestiona el inventario allí.`,
  STOCK_FIGURE_MISSING: () => `No enviado: ninguna fuente de inventario activa da una cifra para este producto, así que no se envía ninguna cantidad a su tienda, ni siquiera 0. Se enviará cuando la fuente indique un número; 0 también cuenta.`,
  WRITE_BUDGET_DAY_UNCONFIRMED: (f) => `No enviado: el reintento necesita el presupuesto de ediciones del día en curso, pero el límite del día del sitio ${f.raw('marketplace')} no está confirmado. Esta actualización se descartó; podrá haber una nueva decisión de precio cuando se confirme la zona horaria del sitio.`,
  CHANNEL_DISTRUSTED: (f) => `Todos los precios retenidos (${f.value('stage')}): no confiamos en cómo el canal aplica nuestros precios${opt(f, 'distrustReason', () => ` — ${f.value('distrustReason')}`)}${opt(f, 'detectedAt', () => ` desde ${f.when('detectedAt')}`)}. Un precio fijo o basado en margen seguiría el mismo camino defectuoso. Solo una persona puede levantar esta retención.`,
  CHANNEL_PRICE_BASIS_MISMATCH: (f) => `Todos los precios del sitio ${f.raw('marketplace')} suspendidos: enviamos ${f.money('sentMinor')} y los compradores ven ${f.money('observedMinor')}, exactamente la tasa de IVA de ${f.bp('vatRateBp')} ${f.value('basisError')}. El canal usa otra base de precio distinta de la nuestra; cada precio siguiente tendría el mismo error proporcional. Revise la configuración de precios de la cuenta del canal y levante la desconfianza manualmente.`,
  WRITE_QUEUED_BEHIND_IN_FLIGHT: () => 'En cola: el canal todavía no respondió a la actualización anterior; esta se envía a continuación.',
  WRITE_RETRY_SCHEDULED: (f) => `Error temporal del canal (${f.value('code')}); intento ${f.count('attempt')} después de ${f.when('at')}.`,
  WRITE_OUTCOME_RECONCILED: (f) => `El resultado era desconocido; al volver a leer, el precio resultó ${f.value('result')}.`,
  WRITE_SCOPE_BLOCKED: (f) => `La oferta está bloqueada: ${f.value('code')}. ${f.value('action')}.`,
};

const notes: Record<SanityNoteCode, Template> = {
  COST_NOT_DECLARED: () => 'el costo unitario no está declarado',
  TOO_FEW_COMPETITOR_OFFERS: (f) => `${f.count('offers')} ofertas de la competencia; se necesitan al menos ${f.count('minOffers')}`,
  HISTORY_TOO_SHORT: (f) => `${f.count('days')} días de historial; se necesitan al menos ${f.count('minHistoryDays')}`,
  HISTORY_AVAILABLE: (f) => `${f.count('days')} días de historial`,
  NO_SCALE_REFERENCE: () => 'nada con qué comparar la escala',
  SINGLE_SELLER_MARKET_EVENT: (f) => `un vendedor (${f.raw('seller')}) cambió sus precios — movimiento del mercado`,
  DISPERSED_MARKET_EVENT: (f) => `factores distintos (dispersión ${f.ratio('spread')}, mayor que ${f.ratio('maxSpread')}) — movimiento del mercado`,
  SHIFT_BELOW_SHARE: (f) => `se movieron ${f.count('sameDirection')} de ${f.count('products')} productos; una suspensión requiere ${f.count('minProducts')} y ${f.ratio('share')} de ellos`,
  SMALL_MOVE: (f) => `movimiento pequeño (menor que ${f.ratio('minFactor')})`,
  NO_PREVIOUS_SNAPSHOT: () => 'no hay datos de la competencia anteriores',
  REFERENCES_CONVERTED_AT_ECB: (f) => `referencias convertidas ${f.raw('fxFrom')}→${f.raw('currency')} al tipo de cambio del BCE (${f.date('fxRateDate')})`,
  REFERENCES_WITHOUT_ECB_RATE: () => 'referencias en otra moneda sin tipo de cambio del BCE',
  NO_FRESH_CROSS_CHANNEL_REFERENCE: (f) => `no hay referencia del mismo EAN en otro canal con menos de ${f.seconds('maxAgeSeconds')} de antigüedad`,
};

/**
 * Шаг 68 (K11): заголовки заметок проверок входов. Без них «почему эта цена» показывал коды (`SMALL_MOVE`,
 * `NO_FRESH_CROSS_CHANNEL_REFERENCE`) вместо названия проверки
 */
const noteTitles: Record<SanityNoteCode, string> = {
  COST_NOT_DECLARED: 'Costo unitario no declarado',
  TOO_FEW_COMPETITOR_OFFERS: 'Pocas ofertas de la competencia',
  HISTORY_TOO_SHORT: 'Historial de precios demasiado corto',
  HISTORY_AVAILABLE: 'Historial de precios disponible',
  NO_SCALE_REFERENCE: 'Nada con qué comprobar la escala',
  SINGLE_SELLER_MARKET_EVENT: 'Un vendedor cambió sus precios',
  DISPERSED_MARKET_EVENT: 'El mercado se movió de forma desigual',
  SHIFT_BELOW_SHARE: 'Pocos productos se movieron para suspender',
  SMALL_MOVE: 'Movimiento pequeño',
  NO_PREVIOUS_SNAPSHOT: 'Sin datos de la competencia anteriores',
  REFERENCES_CONVERTED_AT_ECB: 'Referencias convertidas al tipo de cambio del BCE',
  REFERENCES_WITHOUT_ECB_RATE: 'Referencias sin tipo de cambio del BCE',
  NO_FRESH_CROSS_CHANNEL_REFERENCE: 'Sin precio reciente en otro canal',
};

/**
 * Шаг 68 (K11): причина стратегии, у которой суммы конкурента в объяснении уже не хранятся [Р-85]. Горячее намерение держит их
 * 3 дня, и «почему эта цена» берёт суммы оттуда; у решения старше — этот текст вместо заглушки на месте каждой суммы
 */
const keptNote = 'La decisión conserva durante 3 días los importes tomados de los precios de la competencia, por eso ya no se muestran; los datos completos de la competencia están enlazados en el paso “Datos de la competencia”.';
/** Подрез — параметр стратегии: известен, пока его версия в справочнике (18 месяцев после замены, Р-91) */
const step = (f: Fmt) => (typeof f.get('undercutMinor') === 'number' ? f.money('undercutMinor') : 'según la estrategia');
const reasonsWithoutChannel: Partial<Record<AnyReasonCode | SanityNoteCode, Template>> = {
  // Ревью шага 68, находка 4: суммы из цены конкурента решение держит 3 суток [Р-28]; сам снимок — 18 месяцев по ссылке шага снимка
  BUYBOX_MATCH: () => `Igualó el precio de la Buy Box visto en ese momento. ${keptNote}`,
  BUYBOX_UNDERCUT: (f) => `Quedó por debajo del precio de la Buy Box visto en ese momento (rebaja: ${step(f)}). ${keptNote}`,
  LOWEST_MATCH: (f) => `Igualó el precio más bajo ${f.get('scope') === 'MARKET' ? 'del mercado' : 'entre las ofertas visibles'} visto en ese momento. ${keptNote}`,
  LOWEST_UNDERCUT: (f) => `Quedó por debajo del precio más bajo visto en ese momento (rebaja: ${step(f)}). ${keptNote}`,
  // Шаг 97: цель «Win the Buy Box» и цена, на которой Buy Box ушёл, выведены из данных канала [Р-85]
  BUYBOX_WIN_TARGET: (f) => `Quedó por debajo del precio con envío del ganador de la Buy Box visto en ese momento (rebaja: ${step(f)}). ${keptNote}`,
  CREEP_STEP_BACK: (f) => `La Buy Box se perdió justo después de una subida — vuelta a ${f.money('backToMinor')}, el último precio que la mantuvo; subidas en pausa hasta ${f.when('pausedUntil')}.`,
  CAPPED_AT_CREEP_CEILING: () => 'Mientras las subidas estaban en pausa, el objetivo se mantuvo por debajo del precio con el que se perdió la Buy Box.',
  BUYBOX_HOLDER_UNKNOWN: (f) => `Este canal no indica quién tiene la Buy Box; su precio ${f.money('currentMinor')} era igual al de la Buy Box, así que podía ser suya — el precio se mantuvo.`,
  BUYBOX_HOLDER_REQUIRED: () => 'No se indicó un titular único de la Buy Box y su estrategia sigue a un titular indicado, así que el precio se mantuvo.',
  // Шаг 101 [Р-226]: цены, число предложений, ориентир и фильтр — не вечные (ориентир и фильтр живут 18 месяцев рядом с подрезом)
  ANCHOR_UNDERCUT: (f) => `Quedó por debajo de la referencia de su estrategia vista en ese momento (rebaja: ${step(f)}). ${keptNote}`,
  COMPETITORS_FILTERED: () => `Solo se consideraron los competidores que cumplían su filtro de logística. ${keptNote}`,
  NO_ELIGIBLE_COMPETITORS: () => 'Ningún competidor cumplía su filtro de logística y el precio se mantuvo; el filtro no se amplió a todos los competidores.',
  /**
   * Заметки и предупреждения проверки входов: их числа (сколько предложений, дней истории, какой продавец) — данные канала, и их нет ни
   * в вечном объяснении, ни в горячем намерении. Текст называет правило и его порог, а не пустое место
   */
  TOO_FEW_COMPETITOR_OFFERS: (f) => `menos ofertas de la competencia que las ${f.count('minOffers')} necesarias`,
  HISTORY_TOO_SHORT: (f) => `menos historial de precios que los ${f.count('minHistoryDays')} días necesarios`,
  HISTORY_AVAILABLE: () => 'historial de precios suficiente para comparar',
  SINGLE_SELLER_MARKET_EVENT: () => 'un vendedor cambió sus precios — movimiento del mercado',
  DISPERSED_MARKET_EVENT: (f) => `factores distintos (dispersión mayor que ${f.ratio('maxSpread')}) — movimiento del mercado`,
  SHIFT_BELOW_SHARE: (f) => `se movieron menos productos de los que requiere una suspensión (${f.count('minProducts')} y ${f.ratio('share')} de ellos)`,
  NO_PLAUSIBILITY_ANCHOR: (f) => `Datos de la competencia no usados: no teníamos datos con los que verificarlos (costo unitario ${f.get('costDeclared') ? 'declarado' : 'sin declarar'}). Su precio siguió igual. Declare el costo unitario: así se pueden verificar los precios de la competencia.`,
  OWN_PRICE_DEVIATION: (f) => `Advertencia: ${f.value('field')} difería de nuestro precio ${f.money('ourPriceMinor')} en más de ${f.ratio('limit')}; los datos de la competencia se aceptaron.`,
  SELF_OFFER_DIVERGENCE: (f) => `Nuestra oferta mostraba en el canal un precio distinto de nuestro precio ${f.money('ourPriceMinor')}; se abrió un caso de discrepancia.`,
  INTERNAL_OUTLIER_IGNORED: () => 'Advertencia: una oferta estaba lejos de la mediana de los datos de la competencia, pero la estrategia no la usa.',
  MARKET_SHIFT_DISPERSED: () => 'Movimiento del mercado: los productos se movieron con factores distintos; los precios siguen funcionando.',
  MARKET_SHIFT_SINGLE_SELLER: () => 'Movimiento del mercado: un vendedor cambió los precios de varios productos; los precios siguen funcionando.',
  // Цель стратегии выведена из цены конкурента [Р-85]: граница и решение — наши, их сумма остаётся
  CAPPED_AT_MIN_PRICE: (f) => `El objetivo calculado con los precios de la competencia estaba por debajo de su precio mínimo — se limitó a ${f.money('minMinor')}.`,
  CAPPED_AT_MAX_PRICE: (f) => `El objetivo calculado con los precios de la competencia estaba por encima de su precio máximo — se limitó a ${f.money('maxMinor')}.`,
  CAPPED_AT_MARGIN_FLOOR: (f) => `El objetivo calculado con los precios de la competencia estaba por debajo de su piso de margen — se fijó en el piso de margen de ${f.money('floorMinor')} (margen ${f.bp('minMarginBp')}).`,
  CAPPED_AT_CLEARANCE_FLOOR: (f) => `El objetivo calculado con los precios de la competencia estaba por debajo de su piso de liquidación — se fijó en ${f.money('floorMinor')}.`,
  CLEARANCE_BELOW_CHANNEL_MIN: (f) => `Su piso de liquidación de ${f.money('floorMinor')} estaba por debajo del mínimo definido en el canal: los precios inferiores se enviaron, como usted confirmó, y el canal podía desactivar esta oferta. La decisión conserva durante 3 días los importes del canal, por eso el mínimo ya no se muestra.`,
  ALREADY_AT_TARGET: () => 'El precio ya era igual al objetivo.',
  WITHIN_DEADBAND: (f) => `La diferencia con el objetivo estaba por debajo del umbral de ${f.money('deadbandMinor')} — el precio se mantiene.`,
  TARGET_OUTSIDE_BOUNDS_HOLD: (f) => `El objetivo estaba fuera de ${f.money('minMinor')}–${f.money('maxMinor')}; la estrategia está configurada para mantener el precio.`,
  CHANNEL_BOUNDS_HOLD: (f) => `El precio estaba ${f.get('side') === 'MAX' ? 'por encima del máximo definido en el canal' : 'por debajo del mínimo definido en el canal'}: el canal habría desactivado esta oferta, así que no se envió. La decisión conserva durante 3 días los importes del canal, por eso ya no se muestran.`,
  COMPETITOR_REQUIREMENT_NOT_MET: () => 'Estrategia no evaluada: los datos del canal no aportaron lo que la estrategia necesita.',
  ENGINE_CURRENCY_MISMATCH: (f) => `Estrategia no evaluada: la moneda no coincide (${f.value('source')} en otra moneda; oferta: ${f.raw('expected')}).`,
  DIVERGENCE_CASE_OPENED: (f) => `Caso de discrepancia abierto: el canal mostraba un precio distinto del esperado (${f.money('expectedMinor')}).`,
  // Отказ Gate у цены из данных конкурента: предложенная цена и отклонение выведены из цены конкурента [Р-85]; граница — наша
  BELOW_MIN_PRICE: (f) => f.get('floor') === 'CLEARANCE' ? `Rechazado: el precio propuesto estaba por debajo de su piso de liquidación de ${f.money('minMinor')}.` : `Rechazado: el precio propuesto estaba por debajo de su precio mínimo de ${f.money('minMinor')}.`,
  BELOW_MARGIN_FLOOR: (f) => `Rechazado: el precio propuesto estaba por debajo del piso de margen de ${f.money('floorMinor')}${opt(f, 'minMarginBp', () => ` (margen ${f.bp('minMarginBp')})`)}.`,
  ABOVE_MAX_PRICE: (f) => `Rechazado: el precio propuesto estaba por encima de su precio máximo de ${f.money('maxMinor')}.`,
  STEP_LIMIT: (f) => `Retenido: el cambio desde ${f.money('currentMinor')} superaba el paso permitido de ${f.bp('limitBp')}.`,
  INTERNAL_BOUND_VIOLATION: (f) => `Rechazado: error interno — ${f.value('check')} encontró el precio fuera de ${f.money('floorMinor')}–${f.money('ceilingMinor')}; se generó una alerta.`,
};

const values: Record<ValueKey, string> = {
  SELLER_DECLARED: 'declarada por el vendedor', FEE_SCHEDULE: 'tabla de tarifas', CHANNEL_API: 'del canal', CALIBRATED: 'calibrada con los pagos',
  buybox: 'la Buy Box', lowest: 'el precio más bajo de la competencia', suggested: 'la sugerencia del canal',
  BUYBOX_PRICE: 'el precio de la Buy Box', SUGGESTED_PRICE: 'la sugerencia del canal', OFFER_PRICE: 'el precio de una oferta', OFFER_SHIPPING: 'el envío de una oferta', OFFER_TOTAL: 'el total de una oferta', OBSERVED_AT: 'la hora de observación',
  GROSS: 'bruto (IVA incluido)', NET: 'neto (impuesto sobre las ventas al pagar)',
  OFFER_TOTAL_NOT_PRICE_PLUS_SHIPPING: 'el total de la oferta no es precio más envío', MORE_OFFERS_THAN_TOP_N: 'más ofertas de las prometidas', BUYBOX_NOT_RANK_ONE_PRICE: 'la Buy Box no coincide con el primer lugar',
  INPUT: 'revisión de datos', GATE: 'controles de seguridad', DISPATCH: 'envío', DATABASE: 'base de datos',
  CHANNEL_MASS_SHIFT: 'cambio masivo de precios', UP: 'al alza', DOWN: 'a la baja',
  PRICE_BASIS_MISMATCH: 'base de precio incorrecta', TAX_ADDED: 'sumada encima', TAX_REMOVED: 'descontada',
  COST: 'costo unitario', INTERNAL: 'otras ofertas de los datos de la competencia', CROSS_CHANNEL: 'el mismo EAN en otro canal', HISTORY: 'historial de precios', LAST_ACCEPTED: 'los últimos datos de la competencia aceptados',
  KAUFLAND: 'Kaufland', AMAZON: 'Amazon', EBAY: 'eBay', OTTO: 'Otto', WALMART: 'Walmart', UNKNOWN_CHANNEL: 'canal desconocido',
  FX_RATE_UNAVAILABLE: 'no hay tipo de cambio del BCE', FX_RATE_STALE: 'el tipo de cambio del BCE está desactualizado', UNSUPPORTED_CURRENCY: 'la moneda no es compatible', INVALID_INPUT: 'los datos de costo no son válidos',
  FIXED: 'precio fijo', TARGET_MARGIN: 'margen objetivo', MATCH_BUYBOX: 'igualar la Buy Box', BEAT_LOWEST: 'superar el precio más bajo', POSITION: 'posición', WIN_BUYBOX: 'ganar la Buy Box',
  VISIBLE_TOP_N: 'ofertas visibles', MARKET: 'todo el mercado',
  NO_COMPETITOR_SOURCE: 'ninguna fuente de datos de la competencia en este canal', NO_SNAPSHOT: 'datos de la competencia', COMPLETENESS: 'una lista completa de ofertas', BUYBOX_WINNER: 'el ganador de la Buy Box', OWN_RANK: 'nuestra posición', SHIPPING: 'los precios de envío de la competencia',
  CONDITION: 'el estado del producto', STALENESS: 'datos recientes', OWN_SHIPPING: 'nuestro precio de envío', FULFILMENT: 'quién gestiona el envío de cada oferta de la competencia (lo necesita el filtro «Competir con»)',
  TOP_N: 'mejores ofertas', CHEAPEST_ONLY: 'solo los precios más bajos', FULL: 'todas las ofertas',
  COST_PROFILE: 'el costo unitario', VAT_RATE: 'la tasa de IVA del producto', SNAPSHOT: 'datos de la competencia',
  deadbandMinor: 'umbral', priceMinor: 'precio fijo', targetMarginBp: 'margen objetivo', undercutMinor: 'rebaja', fulfillmentHandicapMinor: 'desventaja logística', creepStepBp: 'paso de subida', MERCHANT: 'el vendedor',
  POSITIVE: 'positivo', NON_NEGATIVE: 'cero o más', MARGIN_BELOW_100_PERCENT: 'inferior al 100% con comisiones',
  min: 'su precio mínimo', max: 'su precio máximo', margin_floor: 'el piso de margen', both: 'los límites de precio', break_even: 'el punto de equilibrio',
  MISSING: 'sin definir', CURRENCY_MISMATCH: 'en otra moneda', BASIS_MISMATCH: 'en otra base de precio', INVALID_AMOUNT: 'un importe no válido',
  MIN_ABOVE_MAX: 'su precio mínimo está por encima de su precio máximo', COST_PROFILE_MISSING: 'el costo unitario no está definido', COST_CURRENCY_MISMATCH: 'el costo unitario está en otra moneda',
  VAT_UNKNOWN: 'la tasa de IVA del producto no está definida', UNATTAINABLE: 'inalcanzable con las comisiones actuales', MARGIN_FLOOR_ABOVE_MAX_PRICE: 'el precio con el margen mínimo supera su precio máximo',
  WRITE_SCOPE_MISMATCH: 'la propuesta pertenece a otra oferta', CURRENCY_OR_BASIS_MISMATCH: 'la moneda o la base de precio no coinciden', NON_POSITIVE_AMOUNT: 'el importe no es positivo',
  ACTIVE: 'activa', HELD: 'retenida', CONTESTED: 'en disputa', BLOCKED: 'bloqueada', RETIRED: 'retirada',
  OFF: 'desactivado', ENGINE: 'automático', KAUFLAND_SMART_PRICING: 'Kaufland Smart Pricing',
  TENANT: 'todo el espacio de trabajo', CHANNEL_ACCOUNT: 'una cuenta del canal', STOREFRONT: 'un sitio',
  CURRENT_WITHIN_BOUNDS: 'la revisión del precio actual', FINAL_RECHECK: 'la revisión final', FLOOR: 'piso', FLOOR_UNRESOLVABLE: 'piso no calculable', CEILING: 'techo',
  OUTCOME_UNRESOLVED: 'no se pudo leer el resultado de la actualización', RATE_LIMITED: 'límite de solicitudes del canal', CHANNEL_UNAVAILABLE: 'canal no disponible', TIMEOUT: 'el canal no respondió a tiempo', NETWORK: 'error de red',
  AUTH_INVALID: 'credenciales no válidas', AUTH_EXPIRED: 'credenciales vencidas', ACCOUNT_INACTIVE: 'cuenta del canal inactiva', FORBIDDEN: 'acción prohibida por el canal',
  VALIDATION: 'valor rechazado por el canal', NOT_FOUND: 'oferta no encontrada en el canal', DUPLICATE_ACTION: 'acción duplicada', STALE_VERSION: 'versión desactualizada de la actualización',
  CHANNEL_REPRICER_ACTIVE: 'los precios automáticos del propio canal están activos para esta oferta', CHANNEL_BOUNDS_PRESENT: 'la oferta tiene límites de precio definidos en el canal',
  RESPONSE_MISMATCH: 'el canal respondió sobre una oferta o un sitio distintos de los que pedimos: la respuesta no se usó',
  TELL_PLATFORM_TEAM: 'Avísenos: el canal respondió sobre una oferta distinta de la que pedimos; la causa está en el canal o en nuestra verificación, y el soporte del canal no puede resolverlo',
  DISABLE_CHANNEL_REPRICER: 'Quite de la oferta la regla de precios automáticos del canal (nuestro motor no funciona mientras esté activa)', REMOVE_CHANNEL_BOUNDS: 'Quite el precio mínimo y el máximo definidos en el canal: sus valores no se leyeron, así que no se pueden comparar con su piso y su precio máximo',
  ACTION_NOT_ALLOWED: 'acción no permitida por el canal', PRECONDITION_FAILED: 'no se cumple una condición previa del canal', EDIT_BUDGET_EXHAUSTED: 'presupuesto de ediciones agotado',
  OFFER_NOT_LIVE: 'oferta no publicada', POLICY_VIOLATION: 'infracción de las políticas del canal', TENANT_MISMATCH: 'la cuenta pertenece a otro espacio de trabajo', SIGNATURE_INVALID: 'firma no válida',
  UNSUPPORTED: 'no compatible con el canal', UNKNOWN: 'error desconocido', MAX_ATTEMPTS: 'máximo de intentos', NOT_APPLIED: 'no aplicado',
  SCOPE_HELD: 'oferta retenida', SCOPE_CONTESTED: 'oferta en disputa', SCOPE_BLOCKED: 'oferta bloqueada', SCOPE_RETIRED: 'oferta retirada',
  TRANSIENT: 'temporal', PERMANENT: 'permanente', REQUIRES_HUMAN: 'requiere una persona',
  MIN_PRICE: 'su precio mínimo', MAX_PRICE: 'su precio máximo', CHANNEL_HALT: 'la suspensión del sitio', CHANNEL_DISTRUST: 'la desconfianza en el canal', PRICING_STOP: 'la detención de precios', CLEARANCE: 'el modo liquidación',
  APPLIED: 'aplicado',
  RECONNECT_ACCOUNT: 'Vuelva a conectar la cuenta del canal', CHECK_ACCOUNT_STATUS: 'Revise el estado de la cuenta del canal', CHECK_LISTING: 'Revise la oferta en el canal',
  REVIEW_CHANNEL_POLICY: 'Revise el aviso de políticas del canal', CONTACT_CHANNEL_SUPPORT: 'Contacte al soporte del canal', REVIEW_OFFER_STATUS: 'Revise el estado de la oferta',
  FEE_ESTIMATE_MISSING: 'falta la estimación de comisión del canal', VAT_RATE_MISSING: 'la tasa de IVA del producto no está definida',
  CHANNEL: 'el canal',
  OWNER: 'Propietario', MANAGER: 'Gerente', ADMIN: 'Administrador', OPERATOR: 'Operador', PRICING_MANAGER: 'Gerente de precios', INVENTORY_MANAGER: 'Gerente de inventario', GUEST: 'Invitado de la demo',
  STRATEGY: 'la estrategia', MIN_MARGIN: 'el margen mínimo',
  VAT_INCLUDED: 'IVA incluido en el precio (UE)', SALES_TAX_EXCLUDED: 'impuesto sobre las ventas al pagar (EE. UU.)',
};

const limits: Record<LimitCode, string> = {
  SELLER_NAME_NOT_IN_CHANNEL_DATA: 'El canal identifica a los competidores solo con una referencia interna de vendedor; sus nombres no vienen en los datos que recibimos.',
  CHANNEL_MESSAGE_NOT_STORED: 'El texto de la respuesta del canal no se guarda: en Amazon es Amazon Information. Se muestran el código de error, la clase y el código del canal.',
  DELAY_CAUSE_NOT_RECORDED: 'Se sabe cuánto esperó la propuesta; no se registra qué la retrasó (cola, reintentos).',
  CHANNEL_BUDGET_COUNTERS_UNKNOWN: 'Cuando el propio canal informa que el presupuesto se agotó, no da contadores; lo usado y el límite solo se conocen por nuestro propio presupuesto (por verificar).',
};

const gaps: Record<GapCode, { what: string; why: string }> = {
  // Шаг 69 (K5): пробел — то, что продавцу полезно знать об экране, его словами; заметок разработчика здесь нет
  NO_EXPLANATION: { what: 'Explicación de esta decisión', why: 'Esta decisión se guardó sin su explicación, así que no se pueden mostrar sus pasos.' },
  SNAPSHOT_CONTENT: { what: 'Ofertas de la competencia en ese momento', why: 'Son datos del canal: la tabla de competidores se conserva con la decisión 30 días, y la lectura completa, 18 meses, por separado.' },
  SNAPSHOT_REF_EXPIRED: { what: 'Ofertas de la competencia en ese momento', why: 'Tienen más de 18 meses y ya no se conservan.' },
  CHANNEL_VALUES_WITHHELD: { what: 'Precios de la competencia en decisiones antiguas', why: 'La explicación de una decisión se conserva para siempre y por eso no incluye precios de la competencia: son datos del canal y se conservan como máximo 18 meses.' },
  COST_COMPONENTS: { what: 'Componentes del costo', why: 'Su costo unitario es un solo importe: compra, envío y empaque no se desglosan.' },
  NO_OP_NOT_EXPLAINED: { what: 'Pasos de una decisión que mantuvo el precio', why: 'Cuando el precio no cambia, solo se guarda el motivo, no la explicación completa.' },
  EXPLANATION_DICTIONARY_MISSING: { what: 'Parte de esta explicación', why: 'No se pudo cargar una parte de esta explicación. Por favor, avísenos.' },
  PREVIEW_LAST_SNAPSHOT: { what: 'Historial del mercado en la vista previa', why: 'La vista previa usa los precios más recientes de la competencia de cada producto. Aquí no se muestra cómo se habría comportado la estrategia en semanas anteriores.' },
  PREVIEW_CURRENT_BOUNDS: { what: 'Límites y costos en la vista previa', why: 'La vista previa usa los límites, costos y detenciones de hoy, no los del momento de los precios de la competencia.' },
  BOUND_LEVELS: { what: 'Límite definido en el producto', why: 'La pantalla muestra el límite que se aplica. Su edición lo define para la oferta; un límite más estricto definido en el producto sigue aplicándose: la pantalla de diferencias muestra el resultado antes de aplicarlo.' },
  MASS_EDIT_MFA_PER_TRANSACTION: { what: 'Autenticación de dos factores (2FA) para editar muchas ofertas', why: 'Para cambiar costos o límites de más de una oferta a la vez hay que iniciar sesión con autenticación de dos factores (2FA). Sin ella, se rechazan los cambios a más de cinco ofertas en diez minutos, aunque se hagan de una en una.' },
  IMPORT_NO_FX: { what: 'La importación no convierte monedas', why: 'Una fila cuya moneda no es la de la oferta aparece como no emparejada en lugar de convertirse.' },
  IMPORT_OFFER_KEYS: { what: 'Cómo una fila encuentra su oferta', why: 'Por su SKU, el ID de la oferta en el canal, la referencia del producto en el canal o el EAN. Una clave que coincide con dos ofertas aparece como no emparejada: solo usted sabe a cuál se refiere la fila.' },
  INTERVENTIONS_TRUNCATED: { what: 'Intervenciones más antiguas de este período', why: 'El informe muestra las 5000 intervenciones más recientes del período. Acorte el período para ver las anteriores.' },
  STOCK_CHANNEL_NOT_READ: { what: 'Lo que el canal muestra ahora mismo', why: 'Leemos el inventario del canal cuando confirma una actualización de inventario que enviamos; entre actualizaciones no se consulta al canal. Un pedido que el canal descuenta por su cuenta se ve con la siguiente actualización. La pantalla muestra lo que el canal confirmó.' },
  FEED_WINDOW: { what: 'Cambios de precio más antiguos', why: 'El registro cubre los últimos 30 días.' },
  DANGEROUS_REPORT_WINDOW: { what: 'Cambios peligrosos de hace más de 30 días', why: 'El informe cubre los últimos 30 días.' },
  FLOOR_HOLD_TARGET_WINDOW: { what: 'Cuánto más barato, con más de 3 días', why: 'Lo que quería la estrategia viene de un precio de la competencia y se conserva 3 días. Un caso más antiguo en que el piso contuvo el precio se cuenta, pero su importe se desconoce; no es cero.' },
  DISTRUST_DETAILS: { what: 'Precio para el comprador que mostró el canal', why: 'La detención guarda el motivo, el precio que enviamos y la tasa de impuesto, no el precio para el comprador leído del canal. Compare el precio en el panel de vendedor del canal.' },
  CHANNEL_PRICING_OFFERS_WITHOUT_SCOPE: { what: 'Nombres de ofertas con precios automáticos del propio canal', why: 'Una oferta a la que no le ajustamos el precio puede mostrarse solo con su SKU.' },
  PRICING_HEALTH_ISSUES: { what: 'Tipo de problema que informa Amazon', why: 'Amazon nombra el tipo de problema con sus propias palabras; se muestra tal como Amazon lo envió.' },
  POSITION_STRATEGY: { what: 'Estrategia “posición en el ranking”', why: 'Aún no está disponible: no se puede crear como borrador ni ver en vista previa.' },
  OMNIBUS_OUTSIDE_PRICES: { what: 'Precios definidos fuera de TMPrice', why: 'La ventana de 30 días se construye con nuestro historial de precios. Un precio definido en el panel de vendedor del canal o antes de conectar la oferta no está incluido: una ventana que empieza antes de nuestro primer precio es “no verificable”, no “correcta”.' },
  OMNIBUS_TIME_ZONE_TO_VERIFY: { what: 'Límite del día del sitio', why: 'Los días se cuentan en la zona horaria del sitio. Para Kaufland de y at, todavía se está confirmando con Kaufland.' },
  DANGEROUS_THRESHOLD: { what: 'Por qué “peligroso”', why: 'Una propuesta rechazada por los controles de seguridad que supera en más de un 10% el límite que infringió. Un rechazo menor es “Rechazado”; un objetivo de la estrategia llevado a un límite es “Ajustado al límite”.' },
};

/** Шаг R7 (решение владельца): что случилось с ценой и нужно ли действие — короткой строкой под причиной на Protections */
const reasonEffects: Readonly<Record<ReasonEffectCode, string>> = {
  OUT_OF_ORDER: 'El precio no cambia: no hay nada que hacer',
  NO_PLAUSIBILITY_ANCHOR: 'El precio no cambia: declare el costo unitario',
};

export const es: Messages = {
  locale: 'es' as Locale,
  /** Шаг 98 [Р-223]: разделитель подписи и значения («Source: …»); во французском — неразрывный пробел перед двоеточием */
  colon: ': ',
  ...numberFormat('es', noValue),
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
      learnMore: 'Más información', showLess: 'Mostrar menos',
      datePattern: 'mm/dd/aaaa', dateTimePattern: 'mm/dd/aaaa hh:mm', formatHint: (pattern: string) => `Formato: ${pattern}`,
      withheld: 'valor del canal no conservado',
      /** Шаг 68 (K11): у причины без своего текста без канала — правило словами, а не пустое место посреди фразы */
      withheldReason: (title: string) => `${title}. Las cifras del canal para este paso se conservan con los datos de la competencia, no con la decisión.`,
      amountWithoutCurrency: (v: string) => `${v} (falta la moneda)`,
      boundUnresolved: (cause: string) => `sin definir: ${cause}`,
      /** Шаг 68 (K10): предложение — название или SKU продавца и витрина словами, а не «Kaufland de · unit 100200» */
      unitLabel: (product: string, storefront: string) => `${product} · ${storefront}`,
      /** Предложение без SKU и названия — номер единицы канала, но словом */
      unitRef: (unit: string) => `oferta ${unit}`,
      unknownReason: (code: string) => `Motivo desconocido ${code}`,
    },
    app: {
      /** Шаг 92 [Р-216], шаг 111 [Р-237]: знак и строчное имя «tmprice» в шапке; вкладка — имя в прозе (documentTitle) */
      title: 'tmprice · consola de vendedor',
      documentTitle: 'TMPrice · consola de vendedor',
      /** Шаг 93: тема — свойство устройства */
      // Шаг 94: тема — кнопкой-иконкой; подпись называет нынешний выбор и следующий по кругу
      // Шаг 96.1: кнопка темы — солнце или луна; подсказка называет, куда переключит
      theme: { label: 'Tema', light: 'Claro', dark: 'Oscuro', toLight: 'Cambiar al tema claro', toDark: 'Cambiar al tema oscuro' },
      stand: 'entorno de prueba, datos sintéticos',
      // Шаг 64 (проход консоли): имя и описание демо-мира на языке интерфейса, а не строкой посева по-немецки
      demoWorldTitle: 'Tienda demo (simulador)', demoWorldDescription: 'Tienda sintética en el simulador de canales: cada oferta tiene tres competidores — uno que cambia poco a poco, otro que se pone por debajo y otro que sube y baja por oleadas.',
      /** Шаг 87 [Р-214]: демо профиля us — американский продавец */
      demoWorldDescriptionUs: 'Vendedor estadounidense sintético en el simulador de canales: ofertas en amazon.com, ebay.com y walmart.com, y un almacén en Newark, Delaware.',
      /** Шаг 91 (вид преп-центра): лёгкий продавец рядом с главным демо — у него своё имя, описание общее */
      demoSellerDescription: 'Vendedor estadounidense sintético en el simulador de canales: ofertas en amazon.com y ebay.com, en modo sombra.',
      demoClientViewDescription: 'Vendedor estadounidense sintético en el simulador de canales, tal como lo ve un cliente: ofertas solo en amazon.com, en modo sombra.',
      /** Шаг 121 (QA-A): подвал страницы — какой код работает; SHA короткий, полный — подсказкой */
      build: (sha: string, when: string | null) => `Versión ${sha}${when ? ` · ${when}` : ''}`,
      demoBadge: 'Demo', demoBanner: 'Espacio de trabajo demo: datos sintéticos, proceso real. Todos los importes son inventados.', demoBannerShort: 'Datos sintéticos',
      languages: { de: 'Deutsch', en: 'English', es: 'Español', fr: 'Français' },
      // Шаг 100 (C): кнопка меню языков — глобус и код текущего; подпись для диктора — «Language: English»
      languageMenu: 'Idioma',
      worlds: 'Sus espacios de trabajo',
      worldsHint: 'Cada espacio de trabajo es el negocio de un vendedor, con sus propias cuentas de canal.',
      backToWorlds: '← Todos los espacios de trabajo',
      invitation: {
        bad: 'Este enlace de invitación está incompleto. Ábralo de nuevo desde el correo.',
        refused: 'No se puede aceptar esta invitación: venció, ya se usó o pertenece a otra dirección. Pida una nueva a quien se la envió.',
        unverified: 'Su proveedor de identidad no confirmó la dirección de correo de este inicio de sesión. Confírmela allí, vuelva a iniciar sesión y abra el enlace otra vez.',
        providerUnavailable: 'El proveedor de inicio de sesión no respondió. No se perdió nada: vuelva a abrir el enlace de invitación en un minuto.',
        accepted: 'Invitación aceptada. Su espacio de trabajo está listo.',
        signInFirst: 'Inicie sesión para aceptar la invitación.',
      },
      signIn: 'Iniciar sesión',
      navGroups: { start: 'Inicio', overview: 'Resumen', pricing: 'Precios', stock: 'Inventario', account: 'Espacio de trabajo' },
      // Шаг 79: подзаголовок страницы — одно предложение у экранов без своего вступления
      subtitles: {
        overview: 'Sus precios de un vistazo: cada número abre la lista de la que se contó.',
        shadow: 'Lo que haría el motor en sus canales, antes de enviar nada a sus tiendas.',
        compliance: 'Prueba de sus precios anteriores para descuentos en sitios de la UE (Omnibus).',
        products: 'Cada oferta con su precio, límites y estrategia: una fila por oferta.',
        decisions: 'Todas las decisiones de precio, de la más reciente a la más antigua; abra una para ver por qué el precio es el que es.',
        trace: 'Una decisión, paso a paso: los datos de la competencia, las revisiones, la estrategia, los controles de seguridad y si el precio se envió a su tienda.',
        strategies: 'Cómo se calculan los precios: sus estrategias, dónde se aplican y una vista previa antes de guardar nada.',
        feed: 'Cada precio enviado a un canal o retenido, y cada decisión detrás de él: abra uno para ver por qué el precio es el que es.',
        rejected: 'Cambios que sus límites rechazaron, bloquearon o ajustaron a un límite; los peligrosos se muestran aparte.',
        dangerous: 'Lo que su piso y sus límites evitaron durante un período.',
        boundsDetail: 'De dónde sale el piso de esta oferta, al centavo.',
        'cost-import': 'Importe los costos unitarios desde su archivo de exportación: primero una vista previa y luego todo a la vez.',
        jobs: 'Operaciones masivas de este espacio de trabajo: avance, resultado y archivos para descargar.',
        stop: 'Detenga los cambios de precio del espacio de trabajo, de una cuenta del canal o de un sitio. Sus ofertas siguen a la venta.',
        costs: 'Precio mínimo y máximo de cada oferta y los costos unitarios detrás de su piso; abra una oferta para ver de dónde sale su piso.',
        protections: 'Cambios de precio detenidos por personas o evitados por su piso, sus límites y la revisión de datos.',
        channels: 'Sus cuentas de canal (conexión, actualizaciones de inventario, idioma y zona horaria) y la lista de configuración inicial hasta completarla.',
      },
      brand: 'tmprice',
      screens: { connections: 'Cuentas de canal', onboarding: 'Configuración inicial', shadow: 'Modo sombra', stock: 'Inventario', products: 'Ofertas', decisions: 'Por qué este precio', rejected: 'Cambios detenidos', bounds: 'Límites', 'cost-import': 'Importación de costos unitarios', stop: 'Detener precios', strategies: 'Estrategias', feed: 'Cambios de precio', dangerous: 'Cambios peligrosos', compliance: 'Omnibus', jobs: 'Operaciones masivas',
        // Шаг 95 [Р-217]: слитые экраны меню — 9 пунктов вместо 14; прежние имена остаются заголовками разделов и ссылок
        costs: 'Costos y pisos', protections: 'Protecciones', channels: 'Canales',
        // Шаг 96 (В19): страница и пункт остатков — Inventory; Offers — в разделе Pricing
        inventory: 'Inventario',
        // Шаг 171 (#34): первый пункт меню — Daily Overview
        overview: 'Resumen',
        // Шаг 169 (#36): имя страницы ответа — для «назад» квитанции, открытой с неё
        unchanged: '¿Por qué no cambió mi precio?' },
      loading: (seconds: number) => `Cargando… Si no hay respuesta en ${seconds} s, se mostrará un error.`,
      timeout: (seconds: number) => `El servicio no respondió en ${seconds} s. Inténtelo de nuevo en un minuto.`,
      unavailable: (detail: string) => `El servidor no está disponible: ${detail}`,
      badResponse: (status: number) => `El servidor respondió con el estado ${status}.`,
      retry: 'Reintentar',
      // Шаг 79: по глоссарию — workspace, а не «account»
      worldNotFound: (id: string) => `No se encontró el espacio de trabajo “${id}”.`,
      screenNotFound: 'Esta pantalla no existe.',
      connectChannel: 'Conectar un canal →', notFoundTitle: 'Página no encontrada', worldNotFoundTitle: 'Espacio de trabajo no encontrado', loadFailedTitle: 'No se pudo cargar esta pantalla',
      gapsTitle: 'Información útil sobre esta pantalla',
      /** Шаг 84: мини-показатели карточки рабочего пространства — подпись над числом */
      /** Шаг 85: кнопки выдвижной навигации на узких экранах — доступные имена */
      menu: 'Menú', collapseNav: 'Contraer el menú', expandNav: 'Expandir el menú', closeMenu: 'Cerrar menú', closeMessage: 'Cerrar mensaje',
      /** Шаг R7: обновление экрана без скелета — у заголовка: идёт, затем время последнего ответа в поясе пространства */
      updating: 'Actualizando…', updated: (time: string) => `Actualizado a las ${time}`,
      /** Шаг 182 (#38): таблица во всю ширину окна и обратно — доступные имена кнопки в шапке таблицы */
      maximizeTable: 'Ampliar la tabla', restoreTable: 'Restaurar la tabla',
      /** Шаг 183 (#38): ручка ширины колонки и сброс всех ширин таблицы — доступные имена */
      resizeColumn: (name: string) => `Cambiar el ancho de la columna «${name}»`, resetColumns: 'Restablecer el ancho de las columnas',
      // Шаг R6f (трек R): колонки списка пространств — шесть частей спецификации R6
      worldColumns: { workspace: 'Espacio de trabajo', prices: 'Precios', stops: 'Detenciones', attention: 'Le esperan', data: 'Datos de la competencia', role: 'Su rol' },
      metrics: { offers: 'Ofertas', decisions: 'Revisiones de precio 24 h',
        checksHint: 'Cada revisión de precio de las últimas 24 horas, repeticiones incluidas: el mismo número que «Revisiones de precio» en Resumen para 24 horas.' },
      diverged: (n: number) => `el escenario no coincide con lo esperado: ${n}`,
      activeStops: (n: number) => `detenciones ${n}`,
      activeHalts: (n: number) => `suspensiones ${n}`,
      login: {
        title: 'Iniciar sesión',
        hint: 'El inicio de sesión, la autenticación de dos factores (2FA), el restablecimiento de contraseña y las invitaciones los gestiona el proveedor de identidad. Sus roles vienen de sus membresías y se verifican en cada acción.',
        simulator: 'Entorno de prueba: el proveedor de identidad se simula localmente. Elija una cuenta sintética; el simulador firma su token.',
        noSimulator: 'El inicio de sesión pasa por el proveedor de identidad, que todavía no está conectado.',
        /** Шаг 84: что может роль — строкой рядом с именем роли на входе (по матрице прав, policy.ts) */
        roleCan: {
          OWNER: 'todo: precios, inventario, personas, cuentas de canal y envío de precios a su tienda; solo un propietario otorga el rol de propietario',
          MANAGER: 'todo lo que hace el propietario, salvo otorgar o quitar el rol de propietario', ADMIN: 'gestiona el espacio de trabajo, los precios y el inventario; puede detener precios',
          OPERATOR: 'puede detener precios y activar los precios automáticos; no edita precios', PRICING_MANAGER: 'edita precios, límites y estrategias; puede detener precios',
          INVENTORY_MANAGER: 'gestiona productos e inventario; ve los precios en solo lectura', GUEST: 'solo lectura (demo pública)',
        },
        roleMarks: { OWNER: 'Pr', MANAGER: 'Ge', ADMIN: 'Ad', OPERATOR: 'Op', PRICING_MANAGER: 'GP', INVENTORY_MANAGER: 'GI', GUEST: 'In' }, asAccount: (role: string) => `Iniciar sesión como ${role}`,
        signedIn: (name: string) => `Sesión iniciada: ${name}`,
        logout: 'Cerrar sesión',
        noWorlds: 'Todavía no tiene acceso a ningún espacio de trabajo. Pida una invitación al propietario o a un gerente del espacio de trabajo.',
        demoGuest: 'Ver la demo',
        /** Шаг 81: строка бренд-панели входа */
        tagline: 'Precios automáticos que puede auditar',
        demoGuestHint: 'Sin registro: ve un espacio de trabajo demo como observador. Los datos son sintéticos y el proceso es real; no puede cambiar nada.',
      },
      dialog: {
        noteLabel: 'Nota', noteCaption: (min: number) => `Por qué lo hace: al menos ${min} caracteres.`,
        cancel: 'Cancelar',
        busy: (seconds: number) => `Procesando… (hasta ${seconds} s)`,
        confirmStop: 'Sí, detener',
        confirmResume: 'Sí, reanudar',
        confirmRelease: 'Sí, levantar',
        resumeTitle: (label: string) => `¿Reanudar los precios: ${label}?`,
        resumeText: 'Los precios vuelven a cambiar. Reanudar requiere autenticación de dos factores (2FA); la decisión queda registrada con su nota.',
        releaseTitle: (label: string) => `¿Levantar la suspensión: ${label}?`,
        releaseText: 'Los precios basados en la competencia vuelven a cambiar. La acción queda registrada con su nota.',
        confirmReleaseDistrust: 'Sí, volver a confiar en el canal',
        releaseDistrustTitle: (label: string) => `¿Volver a confiar en el canal: ${label}?`,
        releaseDistrustText: 'Hágalo solo después de comprobar cómo trata el canal nuestros precios (por ejemplo, la base de precio en la cuenta del canal). Todos los precios vuelven a cambiar; la acción queda registrada con su nombre, la autenticación de dos factores (2FA) y su nota.',
        close: 'Cerrar', enabledTitle: (unit: string) => `Precios automáticos activados: ${unit}`, refusedTitle: (unit: string) => `Precios automáticos no activados: ${unit}`, refused: 'Rechazado', setupRequired: 'Falta configuración', enabledBadge: 'Activado', addCost: 'Agregar el costo unitario',
        enableTitle: (unit: string) => `¿Activar los precios automáticos: ${unit}?`,
        enableWarnings: 'Antes de activar:',
        enableAnyway: 'Activar de todos modos',
        enableProblems: 'No se pueden activar los precios automáticos:',
        enabled: 'Precios automáticos activados.',
      },
    },
    server: {
      released: 'Se levantó la suspensión del sitio.',
      demoBusy: 'La demo no está entregando más sesiones de invitado en este momento; vuelva a intentarlo en un minuto.',
      unauthenticated: 'Primero inicie sesión.',
      unknownAccount: 'No existe esa cuenta de prueba.',
      mfaRequired: 'Para reanudar una detención hay que iniciar sesión con autenticación de dos factores (2FA).',
      forbidden: 'Su rol no permite hacer esto.',
      notConfirmed: 'La acción necesita una confirmación.',
      noteRequired: (min: number, max: number) => `Se necesita una nota de ${min} a ${max} caracteres.`,
      alreadyStopped: 'Esta detención ya está activa.',
      notActive: 'Esta detención o suspensión no está activa.',
      badTarget: 'No está claro qué detener.',
      notFound: 'No encontrado.',
      badJson: 'El cuerpo de la solicitud no es JSON.',
      tooLarge: 'La solicitud es demasiado grande.',
      rateLimited: 'Demasiadas solicitudes. Espere un momento y vuelva a intentarlo.',
      standError: 'Error del servidor.',
      noChannel: 'Todavía no hay ningún canal conectado: esta acción necesita una cuenta del canal. Empiece por la configuración inicial.',
      method: 'Método no admitido.',
      tooManyScopes: (asked: number, limit: number) => `${asked} ofertas seleccionadas; se cambian como máximo ${limit} a la vez. Seleccione menos o use la importación.`,
      badRequest: 'La solicitud no es válida.',
      busy: 'El inventario de este vendedor se está recalculando en este momento; envíe la misma solicitud otra vez en unos segundos.',
      planChanged: 'Los datos cambiaron desde que se mostró la pantalla de diferencias. Revise las diferencias otra vez.',
      previewChanged: 'La vista previa cambió desde que se mostró. Vuelva a generar la vista previa antes de guardar.',
      strategyUnavailable: 'No se puede asignar esta estrategia: el canal no entrega los datos de la competencia que necesita.',
      mfaRequiredBounds: 'Para cambiar los límites de más de una oferta hay que iniciar sesión con autenticación de dos factores (2FA).',
      boundsConflict: 'Los límites de una oferta cambiaron mientras tanto. Revise las diferencias otra vez.',
      badDiscount: 'El descuento está incompleto: se necesitan la oferta, el precio anterior, el precio con descuento y una fecha de inicio; el precio con descuento debe ser menor que el anterior, y el fin, posterior al inicio.',
      evidenceTooLarge: (rows: number, limit: number) => `El rango produce ${rows} filas; se exportan como máximo ${limit}. Elija una oferta o un rango más corto.`,
      evidenceTooLong: (days: number) => `El período de la prueba puede ser de ${days} días como máximo.`,
      versionNotActive: 'Solo se puede asignar una versión activa de la estrategia.',
      repricingEnabledUnassign: (offer: string) => `Los precios automáticos están activados para ${offer}: desactívelos antes de quitar la estrategia.`,
      boundsConflictAt: (offer: string, min: string, max: string) => `Los límites de ${offer} cambiaron mientras tanto: ahora su precio mínimo es ${min} y su precio máximo, ${max}. Revise las diferencias otra vez.`,
      channelPricingActive: (offer: string) => `El canal fija por su cuenta el precio de ${offer} (Automate Pricing o límites del canal): no se puede asignar una estrategia.`,
      distrustReleased: 'Se levantó la desconfianza en el canal. Los precios se vuelven a calcular y enviar.',
      mfaRequiredDistrust: 'Para levantar una desconfianza en el canal hay que iniciar sesión con autenticación de dos factores (2FA).',
    },
    strategy: {
      none: 'Sin definir', noneDetail: 'El precio no se calcula', fixed: 'Precio fijo', targetMargin: 'Margen objetivo',
      marginOfNet: (pct: string) => `${pct} del ingreso neto`, buybox: 'Buy Box', lowest: 'Superar el precio más bajo', undercut: (amount: string) => `rebaja de ${amount}`,
      undercutNotKept: 'rebaja no conservada (18 meses después de reemplazar la versión de la estrategia)',
      match: 'igualar', holdWhenWinning: 'mantener al ganar', capAtBound: 'fuera de límites: usar el límite', holdAtBound: 'fuera de límites: mantener el precio',
      marketScope: 'frente a todo el mercado', visibleScope: 'frente a las ofertas visibles', landed: 'con envío incluido',
      deadband: (amount: string) => `umbral de ${amount}`, version: (n: number) => `versión ${n}`,
      winBuybox: 'Ganar la Buy Box', winLanded: 'frente al precio con envío del ganador',
      handicap: (amount: string) => `${amount} más cuando el canal gestiona los envíos del ganador y no los suyos`,
      creep: (pct: string) => `subir ${pct} por paso mientras gana`, noCreep: 'sin subidas mientras gana',
      anchor: (text: string) => `referencia: ${text}`, competeWith: (text: string) => `competir con: ${text}`,
    },
    enabled: {
      off: 'Desactivado', offDetail: 'El precio no se cambia automáticamente', smart: 'Kaufland Smart Pricing', smartDetail: 'Nuestro motor está desactivado para esta oferta',
      // Шаг 148 (#27, UX-03): включено, но аккаунт в тени — цена считается и не уходит; кто остановил — в ячейке
      onShadow: 'Activado · sombra', onShadowShort: 'Calculado, no enviado a su tienda', onShadowDetail: 'El precio se calcula automáticamente; no se envía nada a su tienda: la cuenta del canal está en modo sombra.',
      stoppedBy: (who: string, when: string) => `por ${who}, ${when}`,
      stopped: 'Detenido', stoppedDetail: (scope: string, when: string) => `Una persona detuvo todos los cambios de precio para ${scope} desde ${when}`,
      inactive: (status: string) => `Activado, pero la oferta está ${status}`, inactiveDetail: 'Los precios nuevos no se aplican hasta que la oferta esté activa',
      halted: 'Suspendido', haltedDetail: (when: string) => `Los precios basados en la competencia están suspendidos en este sitio desde ${when}`,
      haltedButWorks: 'El sitio está suspendido para precios basados en la competencia; esta estrategia no los usa', on: 'Activado', onDetail: 'El precio se calcula automáticamente',
      distrusted: 'Retenido: canal no confiable', distrustedDetail: (when: string) => `El canal no aplica nuestros precios tal como los enviamos: todos los precios de este sitio están retenidos desde ${when} hasta que una persona levante la retención`,
      offBy: (who: string, when: string) => `Desactivado por ${who}, ${when}`, offByNote: (who: string, when: string, note: string) => `Desactivado por ${who}, ${when}. Nota: ${note}`,
      offByWho: (who: string) => `Desactivado por ${who}`, offByNoNote: (who: string, when: string) => `Desactivado por ${who}, ${when}. No se dejó ninguna nota.`,
      resume: {
        button: 'Reanudar', notBlocked: 'Esta oferta no está bloqueada: no hay nada que reanudar.',
        mfa: 'Para reanudar una oferta hay que iniciar sesión con autenticación de dos factores (2FA).',
        notSelfResolvable: (cause: string | null) => `Esta oferta no se puede reanudar aquí: está detenida porque ${cause ?? 'hay una causa que no pudimos determinar'}. Este tipo de detención lo levanta nuestro equipo: contacte con soporte.`,
      },
      disable: {
        button: 'Desactivar', title: (unit: string) => `¿Desactivar los precios automáticos: ${unit}?`, done: (unit: string) => `Precios automáticos desactivados: ${unit}`, doneBadge: 'Desactivado',
        body: 'Dejamos de calcular esta oferta. Su precio actual se queda en el canal, y los precios que aún esperan ser enviados no se envían. Puede volver a activarla con Activar en cualquier momento.',
        note: 'Nota (opcional)', noteHint: 'Por qué: su equipo lo ve junto al estado.', confirm: 'Desactivar', cancel: 'Cancelar', close: 'Cerrar',
        notOn: 'Los precios automáticos no están activados para esta oferta: no hay nada que desactivar.', noteTooLong: (max: number) => `La nota tiene más de ${max} caracteres.`,
      },
    },
    channelNotes: {
      automatedPricing: 'Precios automáticos del canal activos',
      automatedPricingBlocked: 'Amazon Automate Pricing está activado, así que no cambiamos este precio. Desactívelo en Seller Central y luego pulse «Reanudar».',
      automatedPricingDetail: (when: string) => `Automate Pricing está vinculado a esta oferta (visto ${when}): nuestro motor no puede fijar su precio; primero desactívelo en el canal`,
      channelBounds: 'Precio retenido: límites de Amazon',
      channelBoundsDetail: (when: string) => `Esta oferta tiene en Amazon un precio mínimo y uno máximo permitidos al vendedor (visto ${when}) cuyos valores no pudimos leer. Las decisiones se calculan y se muestran, pero un precio nuevo para esta oferta se retiene y no se envía, también en vivo: no enviamos un precio que podría quedar fuera de límites que no vemos. Quite los límites en Seller Central para que los precios se envíen.`,
      // Шаг 128 (решение владельца по П1): у аккаунта в бою те же рамки — отказ включения своей причиной, как до шага 127
      channelBoundsLive: 'Bloqueado: límites de Amazon',
      channelBoundsLiveDetail: (when: string) => `Esta oferta tiene en Amazon un precio mínimo y uno máximo permitidos al vendedor (visto ${when}) cuyos valores no pudimos leer. En una cuenta en vivo no se pueden activar los precios automáticos de esta oferta: no enviamos un precio que podría quedar fuera de límites que no vemos. Quite los límites en Seller Central para activarlos. Si los precios automáticos ya están activados, los precios nuevos de esta oferta se retienen y usted recibe una alerta.`,
      pricingHealth: (issue: string) => `Canal: ${issue}`,
      pricingHealthDetail: (when: string, threshold: string | null) => `La oferta perdió la Oferta destacada por su precio (${when})${threshold ? `; umbral de precio competitivo del canal: ${threshold}` : ''}`,
      /** Шаг 89: Walmart снял предложение с публикации — правило неконкурентной цены; движок за это цену не меняет */
      unpublished: 'Despublicada (precio no competitivo)',
      /** Шаг 89: строка таблицы — коротко; полное объяснение — подсказкой и в журнале */
      unpublishedShort: (when: string, elsewhere: string | null) => `${elsewhere ? `Más barata en otro lugar: ${elsewhere}.` : 'Más barata en otro lugar.'} Desde ${when}; TMPrice no cambia el precio aquí.`,
      unpublishedDetail: (when: string, elsewhere: string | null) => `Walmart retiró esta oferta de walmart.com (${when}): el mismo producto está más barato en otro lugar${elsewhere ? ` (${elsewhere})` : ''} — en otro canal o vendido por el propio Walmart — y los compradores de walmart.com ya no la ven. Acerque el precio en walmart.com a ese precio y Walmart volverá a publicar la oferta; TMPrice no cambia el precio por usted aquí.`,
      /** Шаг 114: Amazon больше не продаёт предложение — статус без BUYABLE (уведомление, чтение после записи или обнаружение) */
      notBuyable: 'No disponible para la compra en Amazon',
      notBuyableShort: (when: string, why: string | null) => `${why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}.` : 'Amazon no la vende.'} Desde ${when}.`,
      notBuyableDetail: (when: string, source: string, why: string | null, deleted: boolean) => `${deleted ? 'Amazon informa que esta oferta fue eliminada' : 'Amazon informa que esta oferta no está disponible para la compra'} (${source}, ${when})${why ? `: ${why}` : ''}. Los compradores no pueden comprarla hasta que Amazon la habilite de nuevo; TMPrice sigue calculando y enviando su precio como siempre.`,
      notBuyableWhatToDo: 'Abra la oferta en Seller Central y revise sus problemas: una causa habitual es un precio fuera del precio mínimo o máximo del SKU.',
      listingSources: { NOTIFICATION: 'aviso de Amazon', READBACK: 'leído tras nuestra última actualización de precio', DISCOVERY: 'revisión del catálogo' },
      enforcement: { LISTING_SUPPRESSED: 'la oferta está suprimida', SEARCH_SUPPRESSED: 'está oculta en la búsqueda', ATTRIBUTE_SUPPRESSED: 'se rechazó un dato del producto', CATALOG_ITEM_REMOVED: 'el producto se retiró del catálogo de Amazon', OTHER: 'otra restricción de Amazon' },
    },
    applying: {
      idle: 'Nada en curso', idleDetail: 'Cada precio decidido llegó al canal o terminó con un motivo',
      queued: (amount: string) => `En cola: ${amount}`, queuedDetail: (when: string) => `Espera la actualización anterior desde ${when}`,
      dispatching: (amount: string) => `Enviando: ${amount}`, dispatchingDetail: (when: string) => `Enviado ${when}, aún sin respuesta del canal`,
      accepted: (amount: string) => `Aceptado: ${amount}`, acceptedDetail: (when: string) => `El canal lo aceptó ${when}; aplicación no confirmada`,
      retry: (amount: string) => `Reintento: ${amount}`, retryDetail: (error: string, attempt: number, when: string) => `Error temporal (${error}); intento ${attempt} después de ${when}`,
      blocked: (amount: string) => `Bloqueado: ${amount}`, blockedDetail: (error: string) => `El canal necesita a una persona (${error})`, noErrorCode: 'sin código de error',
    },
    /** Шаг 49 [Р-190], находка 9 ревью: запись подтверждена только нашей записью у канала (eBay в бою без Browse) */
    ownRecordConfirmation: 'confirmado por la actualización que enviamos, no por la lectura del precio publicado',
    writeStatus: {
      // Шаг 64 (проход консоли): удержанное тенью — словами, а не кодом SHADOW_HELD
      SHADOW_HELD: 'retenido por el modo sombra (no enviado)',
      PENDING: 'en cola', DISPATCHED: 'enviado, esperando al canal', ACCEPTED: 'aceptado por el canal', APPLIED: 'aplicado por el canal', FAILED: 'error temporal del canal',
      SUPERSEDED: 'reemplazado por un precio más reciente', DISCARDED_STALE: 'no enviado', BUDGET_EXHAUSTED: 'presupuesto de ediciones agotado', NOT_APPLIED: 'no aplicado por el canal', BLOCKED: 'bloqueado',
    },
    lastChange: {
      none: 'Sin cambios del servicio', noneDetail: 'El precio actual tal como se leyó del canal',
      applied: (when: string) => `Aplicado por el canal: ${when}`, acceptedOnly: (when: string) => `Aceptado por el canal, aplicación no confirmada: ${when}`,
    },
    nextCheck: { label: 'Sin datos', detail: 'El calendario de revisiones no se guarda' },
    onboarding: {
      title: 'Configuración inicial',
      // Шаг 96 (решение по варианту шага 95, В22): путь, который ждёт только решения владельца, — одной строкой; следующий шаг — карточкой на Shadow mode
      collapsed: (n: number, total: number, step: string, progress: string) => `Configuración inicial: paso ${n} de ${total} — ${step} (${progress}) espera su decisión más abajo.`,
      showChecklist: 'Mostrar la lista', hideChecklist: 'Ocultar la lista',
      next: { title: 'Siguiente paso', todo: { TENANT: 'crear un espacio de trabajo', CHANNEL: 'conectar una cuenta de canal', STOCK_SOURCE: 'conectar una fuente de inventario (archivo o Inbound API)', STOCK_SYNC: 'activar la sincronización de inventario', COSTS: 'importar los costos unitarios', BOUNDS: 'definir precios mínimos y máximos', STRATEGY: 'elegir una estrategia', ENABLE: 'activar los precios automáticos' }, yourDecision: 'Esperando su decisión', stockOff: 'La sincronización de inventario está desactivada por ahora — solo cambiamos precios.', open: 'Abrir Canales' },
      intro: 'Un recorrido guiado en lugar de un conjunto de pantallas: canal → costos → límites → estrategia → activación. Cada paso termina en un estado verificable; el avance se guarda en la base de datos y el recorrido continúa donde se quedó.',
      demoIntro: 'Espacio de trabajo demo: los datos son sintéticos y el proceso es real — las mismas pantallas, el mismo motor, las mismas decisiones con explicación.',
      introStock: 'Un recorrido guiado: canal → fuente de inventario → sincronización. Cada paso termina en un estado verificable; el avance se guarda en la base de datos y el recorrido continúa donde lo dejó.',
      steps: {
        TENANT: 'Espacio de trabajo creado', CHANNEL: 'Canal conectado', STOCK_SOURCE: 'Fuente de inventario conectada', STOCK_SYNC: 'Sincronización de inventario activada',
        COSTS: 'Costos unitarios importados', BOUNDS: 'Límites definidos', STRATEGY: 'Estrategia elegida', ENABLE: 'Precios automáticos activados',
      },
      // Р-152: два пути. Path of stock only needs no costs, bounds or strategies — Р-131 is about repricing
      paths: {
        title: '¿Qué debe hacer primero el servicio por usted?',
        STOCK: { title: 'Inventario', detail: 'Mantenga sincronizado el inventario de todos los canales desde una sola fuente: un archivo o su sistema de almacén mediante la Inbound API. No hacen falta costos, límites ni precios.' },
        STOCK_AND_PRICING: { title: 'Inventario + precios automáticos', detail: 'Primero el inventario; luego costos unitarios, límites y una estrategia, y el servicio también ajusta sus precios.' },
        choose: 'Elegir este recorrido', selected: 'Su recorrido', included: 'Incluido en su recorrido',
        awaitingNote: 'Conectado; una cuenta del canal todavía espera acceso: vea Canales más abajo.',
        chosen: (path: string) => `Recorrido: ${path}. Puede cambiarlo en cualquier momento; lo ya hecho se conserva.`,
        addPricing: 'Agregar precios automáticos',
      },
      stepHints: {
        TENANT: 'El espacio de trabajo existe; los miembros se unen por invitación.',
        STOCK_SOURCE: 'De dónde viene el inventario: un archivo que usted sube o su sistema de almacén, que envía los datos a la Inbound API. La fuente queda conectada cuando entrega al menos una cifra de inventario.',
        // Шаг 87 [Р-214]: подсказка верна в любом профиле рынка — ловушки называет экран остатков по аккаунтам, а не перечень каналов здесь
        STOCK_SYNC: 'La cantidad publicada es el inventario común menos un colchón por canal. Cuando un valor de inventario de un canal abarca más de un sitio (por ejemplo, un solo valor para toda una región de Amazon), se indica antes de enviar cualquier inventario.',
        CHANNEL: 'Un canal cuenta como conectado cuando existe una cuenta con acceso. Una cuenta sin acceso muestra lo que falta.',
        COSTS: 'Los precios automáticos no empiezan sin costos unitarios declarados Y sin la comisión del canal (porcentaje y parte fija): sin la comisión no se puede calcular el piso de margen. Este paso no se puede omitir; solo se puede reducir el conjunto de ofertas.',
        BOUNDS: 'Cada oferta necesita un piso y un techo.',
        STRATEGY: 'La estrategia se ve en vista previa para todas las ofertas elegidas antes de guardarla.',
        ENABLE: 'La activación se ejecuta como una operación masiva; las ofertas que no se pudieron activar aparecen una por una con el motivo.',
      },
      progress: (done: number, total: number) => `${done} de ${total}`,
      done: 'hecho', pending: 'pendiente', current: 'paso actual',
      resumeAt: (step: string) => `Continuar en: ${step}`,
      completed: 'La configuración inicial está completa: el motor funciona para las ofertas elegidas.',
      narrow: 'Reducir a ofertas con costo unitario',
      narrowHint: (withCost: number, total: number) => `${withCost} de ${total} ofertas tienen costo unitario. Al reducir, el recorrido continúa con esas; las demás quedan desactivadas hasta que se importen sus costos.`,
      narrowed: (n: number) => `El recorrido se redujo a ${n} ofertas.`,
      widen: 'Deshacer la reducción',
      enable: (n: number) => `Activar precios automáticos para ${n} ofertas`,
      goTo: { CHANNEL: 'Ver canales', STOCK_SOURCE: 'Ir a inventario', STOCK_SYNC: 'Ir a inventario', COSTS: 'Ir a la importación', BOUNDS: 'Ir a límites', STRATEGY: 'Ir a estrategias', ENABLE: 'Ir a ofertas' },
      noRight: 'Reducir el conjunto de ofertas corresponde a quien puede gestionar los precios.',
      noRightEnable: 'Su rol puede seguir el recorrido de configuración, pero no activar los precios automáticos.',
      result: {
        title: 'Resultado de la activación',
        enabled: (enabled: number, already: number) => `Activadas: ${enabled}${already > 0 ? `; ya en marcha: ${already}` : ''}.`,
        skipped: (n: number) => `No activadas: ${n}. Cada una sigue desactivada hasta que se resuelva su motivo:`,
        more: (n: number) => `…y ${n} más con los mismos motivos.`,
        dismiss: 'Ocultar resultado',
      },
      channels: {
        title: 'Canales',
        none: 'Todavía no hay ningún canal conectado.',
        status: {
          ACTIVE: 'conectado', REAUTH_REQUIRED: 'requiere nueva autorización', REVOKED: 'acceso revocado', DISCONNECTED: 'desconectado',
          AWAITING_ACCESS: 'esperando acceso',
        },
        awaitingHint: 'La cuenta existe, pero falta lo que se indica abajo. Hasta entonces no se lee nada del canal ni se le envía nada: no es un error ni un vacío, es el estado actual de las cosas.',
        blockers: {
          PARTNER_REGISTRATION: 'Registro como socio tecnológico en el canal',
          DEVELOPER_KEYS: 'Claves de desarrollador del canal',
          NOTIFICATION_QUEUE: 'Cola de notificaciones en vivo del canal',
          SELLER_AUTHORIZATION: 'Autorización del vendedor en la cuenta del canal',
        },
      },
      empty: {
        stock: 'Todavía no hay inventario. Conecte una fuente (un archivo o la Inbound API) y las cifras aparecerán aquí.',
        products: 'Todavía no hay ofertas. Aparecen cuando se conecta un canal con acceso y se leen sus ofertas.',
        bounds: 'Todavía no hay límites: no hay ofertas para las que definirlos.',
        strategies: 'Todavía no hay estrategias ni ofertas a las que asignarlas.',
        startHere: 'Empezar la configuración',
      },
    },
    stock: {
      title: 'Inventario',
      /** Шаг R7: источника остатков нет — вместо чисел превью и сравнения с каналом */
      noData: 'Aún no hay datos de inventario',
      intro: 'Cada canal recibe su inventario común menos su colchón; el inventario nunca es nuestro. Viene de su fuente: las cifras de abajo son por producto, y lo enviado a cada canal y lo que el canal confirmó se muestran lado a lado.',
      summary: (s: { products: number; withStock: number; synced: number; pendingWrites: number; diverged: number; openReservations: number }) =>
        `Productos ${s.products}: con inventario ${s.withStock}; ofertas sincronizadas ${s.synced}; actualizaciones enviándose ahora ${s.pendingWrites}; nuestra cifra difiere de la de la tienda ${s.diverged}; reservas abiertas ${s.openReservations}.`,
      columns: { product: 'Producto', onHand: 'En existencia', reserved: 'Reservado', available: 'Disponible', channels: 'Canales' },
      // Шаг 69 (K8): поиск по названию или SKU и фильтр «с резервациями»
      filter: {
        searchLabel: 'Buscar un producto', search: 'Buscar por nombre o SKU', withReservations: 'Solo productos con reservas', apply: 'Buscar', reset: 'Mostrar todo',
        // Шаг 159 (#26): канал предложения, «требует внимания», порядок
        channelLabel: 'Canal', allChannels: 'Todos los canales', attention: 'Requiere atención', attentionCaption: 'Discrepancia, inventario por debajo del mínimo para publicar o inventario gestionado por el canal.', sortLabel: 'Ordenar por', sorts: { AVAILABLE: 'Disponible', RESERVED: 'Reservado', TO_PUBLISH: 'Para publicar' }, sortHint: { noChannel: 'Elija un canal para ordenar por «Para publicar».', withChannel: 'Los productos sin un único número para publicar en este canal van al final.' },
        matched: (n: number, total: number) => `${n} de ${total} productos coinciden.`,
        none: 'Ningún producto coincide con la búsqueda o el filtro.',
      },
      channel: {
        states: { off: 'sincronización desactivada', awaiting: 'requiere su confirmación', diverged: 'con discrepancia', shadow: 'retenido por el modo sombra', synced: 'sincronizado', sending: 'esperando confirmación', idle: 'nada enviado aún', unknown: 'sin cifra de inventario' },
        published: (n: number) => `para publicar: ${n}`,
        sent: (n: number, status: string, when: string) => `enviado ${n} (${status}, ${when})`,
        notSent: 'nada enviado aún',
        heldInShadow: (n: number, when: string) => `retenido por el modo sombra: se enviarían ${n} (${when}); no se envió nada`,
        confirmed: (n: number, when: string) => `el canal confirmó ${n} (${when})`,
        notConfirmed: 'el canal aún no confirmó',
        off: 'sincronización desactivada',
        awaitingAck: 'esperando su confirmación del efecto secundario',
        shared: (marketplaces: string) => `un solo valor para: ${marketplaces}`,
        managedByChannel: (channel: string, marketplace: string, n: number, when: string) => `gestionado por ${channel} · ${marketplace}: ${n} (${when}); solo se muestra, nunca lo cambiamos`,
        // Шаг 96.1: строка — коротко; что значит состояние и на какой момент — один раз над таблицей
        toPublish: (n: number) => `${n} para publicar`,
        // Шаг 223: источник остатков о товаре ничего не прислал — это не ноль, и в канал не уходит ничего
        noFigure: 'sin cifra de su fuente de inventario: no se envía nada',
        // Шаг 138 (INV-01): к публикации — с расчётом; источник каждой удержанной штуки на строке
        toPublishCalc: (x: { published: number; available: number; buffer: number; afterBuffer: number; cap: number | null; min: number | null }) => `${x.published} para publicar = ${x.available} disponibles − colchón ${x.buffer}${x.cap !== null ? `, limitado al máximo publicado ${x.cap}` : ''}${x.min !== null ? ` = ${x.afterBuffer}, por debajo del mínimo para publicar ${x.min}` : ''}`,
        channelShows: (n: number) => `el canal muestra ${n}`,
        managedShort: (channel: string, marketplace: string, n: number) => `${channel} · ${marketplace} — ${n}, gestionado por ${channel}`,
        asOf: (when: string) => `Cifras del canal con fecha ${when}.`,
        legend: {
          shadow: 'Retenido por el modo sombra: la cifra para publicar se calcula, pero no se envía nada a la tienda, así que el canal no la confirmó.',
          synced: 'Sincronizado: el canal confirmó la cifra que enviamos.',
          sending: 'Esperando confirmación: la cifra se envió y el canal aún no la confirmó.',
          idle: 'Nada enviado aún: la cifra para publicar está calculada, pero no se envió ninguna actualización.',
          diverged: 'Con discrepancia: la última actualización terminó con un error o el canal muestra otra cifra; la línea bajo el producto indica cuál.',
          awaiting: 'Requiere su confirmación: la sincronización empieza cuando confirme el efecto secundario del canal, debajo de la tabla.',
          unknown: 'Sin cifra de inventario: su fuente no indicó ninguna cifra para este producto, así que no se envía nada al canal.',
          off: 'Sincronización desactivada: no se envía nada a este canal.',
          managed: 'Gestionado por el canal (por ejemplo, Amazon FBA): solo se muestra, nunca lo cambiamos.',
        },
        diverged: (status: string, when: string) => `La última actualización de inventario terminó así: ${status} (${when}); el canal muestra otra cosa`,
      },
      // Р-153: the traps are named BEFORE the first write, from the channel capability, not discovered afterwards
      traps: {
        title: 'Antes de enviar cualquier inventario',
        // шаг 94: суть ловушки в одну-две строки — плашка; полный текст ниже — по раскрытию
        summary: {
          AMAZON: 'Un solo valor de inventario por SKU para toda la región de Amazon, no solo para este sitio. La activación requiere su confirmación.',
          AMAZON_NA: 'Un solo valor de inventario por SKU para toda la región de Norteamérica de Amazon. La activación requiere su confirmación.',
          KAUFLAND: 'Un solo valor de inventario para todos los sitios del mismo ID de oferta de Kaufland.',
          WALMART: 'Un solo valor de inventario por SKU, enviado al nodo de envío predeterminado de la cuenta.',
          generic: 'En este canal, una actualización de inventario llega más lejos que una de precio: revíselo antes de activar.',
        },
        AMAZON: 'Amazon: el inventario MFN es UN SOLO valor por SKU para toda la región. Si lo fija para amazon.de, también cambia amazon.fr, .it y .es, aunque solo trabaje con un sitio. La activación requiere su confirmación.',
        KAUFLAND: 'Kaufland: el inventario lo comparten todos los sitios del mismo ID de oferta de Kaufland. Un solo valor para de y at; el orden en que los sitios lo aplican no está garantizado.',
        // Шаг 64: у amazon.com регион — Северная Америка; текст про amazon.fr, .it, .es продавцу из США неверен (A-16 открыт)
        AMAZON_NA: 'Amazon: tratamos el inventario MFN como UN SOLO valor por SKU para toda la región de Amazon de la cuenta; para amazon.com, esa región es Norteamérica. Una actualización de inventario para amazon.com puede cambiar también el inventario de sus otros sitios de Norteamérica: Amazon aún no ha confirmado el alcance, así que suponemos el más amplio. La activación requiere su confirmación.',
        // Шаг 89: у Walmart область цены и остатка одна (аккаунт + витрина + SKU); неизвестное — склады продавца (W-04)
        WALMART: 'Walmart: enviamos UN SOLO valor de inventario por SKU a walmart.com, al nodo de envío predeterminado de la cuenta. Si envía desde varios nodos de envío de Walmart, Walmart no ha confirmado cómo se aplica ese valor a cada uno: revíselo antes de activar.',
        generic: (channel: string) => `${channel}: una actualización de inventario llega más lejos que una de precio; revíselo antes de activar.`,
      },
      sources: {
        title: 'Fuentes',
        none: 'Todavía no hay fuentes.',
        /** Шаг R6c: действие карточки «Next step» на самом Inventory — раскрыть раздел источников на этой странице */
        jump: 'Ir a las fuentes',
        modes: { INTERNAL_POOL: 'Importación de archivo (inventario interno)', INBOUND_API: 'Inbound API (su sistema de almacén envía los datos)' },
        products: (n: number) => `${n} productos con cifras`,
        lastFigure: (age: string) => `Última cifra de inventario: ${age}`, noFigures: 'Aún no hay cifras',
        create: 'Agregar fuente',
        name: 'Nombre',
        nameCaption: 'Su propio nombre para esta fuente, por ejemplo, el almacén.',
        mode: 'Cómo llega el inventario',
        keyOnce: 'Clave de API: se muestra UNA SOLA VEZ. Cópiela ahora: el servicio solo guarda su huella.',
        keyHint: (origin: string) => `POST ${origin}/inbound/v1/stock con el encabezado Authorization: Bearer <clave> y el cuerpo {"rows":[{"sku":"…","quantity":12,"asOf":"2026-09-23T10:00:00Z"}]}. Un valor con un asOf más antiguo que el ya conocido no se aplica.`,
        keyPresent: 'clave emitida',
      },
      importFile: {
        chooseFile: 'Elija su archivo de inventario (CSV o XLSX)',
        source: 'Fuente', sourceCaption: 'La fuente de importación de archivo a la que va el recuento.', file: 'Archivo',
        title: 'Archivo de inventario',
        // Шаг 96.2 (решение шага 87, Р-214): в профиле us о немецких заголовках не говорим — только в профилях eu и global
        hint: 'Dos columnas: SKU y cantidad (encabezados en inglés). El archivo se convierte en un recuento del inventario interno: cada producto que figura en el archivo recibe exactamente la cifra indicada.',
        hintBilingual: 'Dos columnas: SKU y cantidad (encabezados en alemán o inglés). El archivo se convierte en un recuento del inventario interno: cada producto que figura en el archivo recibe exactamente la cifra indicada.',
        choose: 'Elegir archivo',
        submit: 'Importar inventario',
        created: 'El archivo de inventario se está aplicando en segundo plano. Puede salir de esta página.',
        enableCreated: 'La sincronización se está activando en segundo plano: se preparan las ofertas y se calculan las primeras cantidades. Puede salir de esta página.',
        result: (r: { matched: number; changed: number; unmatched: number; writes: number }) => `Filas emparejadas: ${r.matched}; productos cambiados: ${r.changed}; filas no emparejadas: ${r.unmatched}; actualizaciones de inventario por enviar: ${r.writes}.`,
        unmatched: { UNKNOWN_SKU: 'SKU desconocido', BAD_QUANTITY: 'la cantidad no es un número entero no negativo', DUPLICATE_SKU: 'SKU repetido', EMPTY_SKU: 'SKU vacío', AMBIGUOUS_SKU: 'el SKU coincide con dos productos; no se adivina' },
      },
      enable: {
        // Шаг 160 (#26): превью синхронизации до включения
        previewTitle: 'Con estos ajustes', previewSummary: (n: number, pieces: number, zero: number) => `En esta página: ${n} ${n === 1 ? 'producto publicaría' : 'productos publicarían'} ${pieces} ${pieces === 1 ? 'unidad' : 'unidades'}${zero > 0 ? `; ${zero} ${zero === 1 ? 'mostraría' : 'mostrarían'} 0 (por debajo del mínimo para publicar)` : ''}.`,
        title: 'Sincronización',
        // шаг 94: подпись короткая, пояснение — под полем, а не в скобках подписи
        buffer: 'Colchón por canal', bufferCaption: 'Unidades que se descuentan de lo publicado en cada canal. Se aplica a la cuenta que active abajo; el colchón vigente se muestra en cada fila de arriba.',
        maxQuantity: 'Máximo publicado', maxQuantityCaption: 'Déjelo vacío para no poner tope.',
        minToList: 'Mínimo para publicar', minToListCaption: 'Por debajo de esta cifra, la oferta se publica con 0.',
        acknowledgeCaption: 'Sin su confirmación, la sincronización de esta cuenta no empieza.',
        acknowledge: 'Entiendo el efecto secundario de este canal y lo confirmo',
        // Шаг 96 (А8): галочка называет саму нагрузку канала, а не «нагрузку»
        acknowledgeOf: {
          AMAZON: 'Entiendo: UNA SOLA cifra de inventario abarcará todos los sitios de Amazon en Europa',
          AMAZON_NA: 'Entiendo: UNA SOLA cifra de inventario abarcará todo Amazon Norteamérica',
        } as Record<string, string | undefined>,
        submit: 'Activar la sincronización',
        // Находка шага 44: при ждущем подтверждении заголовок не говорит «включено» — синхронизация этих единиц ещё не идёт
        done: (r: { scopes: number; created: number; awaitingAck: number; writes: number }) => r.awaitingAck > 0
          ? `La sincronización AÚN NO funciona para ${r.awaitingAck} de ${r.scopes} ofertas: esperan su confirmación del efecto secundario (${r.created} nuevas, actualizaciones de inventario por enviar: ${r.writes}).`
          : `Sincronización activada para ${r.scopes} ofertas (${r.created} nuevas). Actualizaciones de inventario por enviar: ${r.writes}.`,
        // Шаг 223: по товару без числа источника остатков в канал не уходит ничего — итог включения называет, сколько таких
        doneWithoutFigure: (n: number) => `Para ${n} de ellas no se envía nada: su fuente de inventario no tiene cifra.`,
        // Шаг 223: без источника остатков и по товару без числа источника в канал не отправляется ничего
        noSource: 'Primero agregue una fuente de inventario: sin ella no hay cifra que enviar.',
        previewWithoutFigure: (n: number) => `${n} ${n === 1 ? 'producto no tiene' : 'productos no tienen'} cifra de su fuente de inventario: no se envía nada para ${n === 1 ? 'él' : 'ellos'}.`,
        noOffers: 'Esta cuenta no tiene ofertas cuyo inventario gestionemos.',
        // Шаг 60 [Р-202]: запись количества выключена до подтверждения владельца на экране подключений
        notConfirmed: (otherToolManagesStock: boolean): string => otherToolManagesStock
          ? 'Las actualizaciones de inventario a este canal están desactivadas: en la pantalla Cuentas de canal nos indicó que otra herramienta actualiza el inventario aquí, y dos herramientas que envían inventario se sobrescriben entre sí. Primero desactive esa herramienta y cambie allí la respuesta.'
          : 'Las actualizaciones de inventario a este canal están desactivadas: el propietario o un gerente aún no confirmó en la pantalla Cuentas de canal que ninguna otra herramienta gestiona el inventario aquí. Responda allí la pregunta y confirme; luego active la sincronización.',
      },
      divergences: {
        title: 'Discrepancias: nosotros frente al canal',
        none: 'Sin discrepancias: el canal confirmó cada última actualización de inventario.',
        // Шаг 158 (#26): пустое состояние — что цифры сходятся, и на какой момент канал прочитан
        agree: 'Nuestras cifras y las del canal coinciden.',
        row: (sent: number, confirmed: string, status: string, when: string) => `enviado ${sent}, el canal confirmó ${confirmed}; última actualización: ${status} (${when})`,
        cannot: 'Entre actualizaciones de inventario no se lee el canal: un descuento por un pedido del lado del canal solo se ve con la siguiente actualización. Esta pantalla muestra lo que el canal confirmó, no lo que muestra ahora mismo.',
      },
      // Шаг 59 [Р-199]: возвраты — на полку ставит человек; у источника Inbound API — только сведения [Р-6]
      returns: {
        title: 'Devoluciones',
        intro: 'Una devolución que informa el canal no se suma al inventario automáticamente: la mercancía puede volver dañada. Para el inventario interno, usted decide si vuelve al estante; para una fuente de Inbound API, su sistema lleva el inventario y enviará la nueva cifra por su cuenta.',
        none: 'Sin devoluciones.',
        pendingCount: (n: number): string => (n === 0 ? 'No hay devoluciones esperando una decisión.' : `${n} ${n === 1 ? 'devolución espera' : 'devoluciones esperan'} su decisión.`),
        status: { PENDING: 'esperando una decisión', ACCEPTED: 'devuelta al inventario', DISMISSED: 'no devuelta al inventario', INFO_ONLY: 'solo informativa' },
        awaiting: (n: number, when: string) => `${n} ${n === 1 ? 'unidad devuelta' : 'unidades devueltas'} (${when}): espera su decisión; el inventario no cambia hasta entonces.`,
        infoOnly: (n: number, when: string) => `${n} ${n === 1 ? 'unidad devuelta' : 'unidades devueltas'} (${when}): solo informativo; el inventario lo lleva su sistema, que enviará la nueva cifra.`,
        accepted: (n: number, when: string) => `${n} ${n === 1 ? 'unidad devuelta' : 'unidades devueltas'} al inventario (${when}).`,
        dismissed: (n: number, when: string) => `no se devolvió al inventario (${when}); el inventario no cambia (${n} ${n === 1 ? 'unidad devuelta' : 'unidades devueltas'}).`,
        accept: 'Devolver al inventario',
        dismiss: 'No devolver',
        note: 'Nota (opcional)',
        decided: (accepted: boolean): string => (accepted ? 'La devolución se sumó al inventario; las cantidades de los canales se están recalculando.' : 'La devolución no se sumó al inventario.'),
        notPending: 'Esta devolución ya tiene una decisión; la lista se volvió a cargar.',
        notFound: 'No se encontró esta devolución.',
      },
      noRight: 'Su rol puede ver el inventario, pero no cambiar fuentes ni la sincronización.',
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
      subject: (tenant: string) => `TMPrice: invitación como propietario de ${tenant}`,
      intro: (tenant: string) => `Su espacio de trabajo "${tenant}" se creó en TMPrice.`,
      roleLine: 'Le invitamos como PROPIETARIO: usted decide quién más tiene acceso y qué puede hacer el motor.',
      acceptLine: (url: string) => `Acepte la invitación: ${url}`,
      expiresLine: (when: string) => `La invitación es válida hasta ${when}. Después, pídanos una nueva.`,
      nextLine: 'Después de aceptarla, le guiaremos paso a paso: canal, costo unitario, límites, estrategia y activación del motor. Nada cambia los precios hasta que usted mismo active el motor.',
      signature: 'TMPrice',
    },
    /**
     * Шаг 41 [Р-169…Р-171]: теневой режим. Тексты написаны для продавца, который каналу пока не верит: они говорят, что
     * произошло БЫ, и ни слова о том, сколько бы он заработал — этого мы не знаем.
     */
    connections: {
      /** Шаг 103 [Р-228]: стратегия по умолчанию для новых предложений аккаунта */
      defaultStrategy: {
        title: 'Estrategia predeterminada para ofertas nuevas',
        line: (name: string) => `Estrategia predeterminada para ofertas nuevas: ${name}`,
        none: 'Ninguna — asignar manualmente', unnamed: 'una estrategia sin nombre', someone: 'un miembro de este espacio de trabajo',
        setBy: (who: string, when: string) => `definida por ${who}, ${when}`,
        hint: 'Las ofertas nuevas que se encuentren en esta cuenta del canal reciben esta estrategia, como si usted pulsara Asignar. Los precios no cambian solos: el repricing de una oferta nueva sigue apagado hasta que usted lo active, y necesita un costo unitario y límites. Un cambio afecta solo a las ofertas que se encuentren después.',
        save: 'Guardar predeterminada',
        choose: 'Elegir la predeterminada',
        unavailable: (needs: string) => `no disponible en este canal: necesita ${needs}`,
        assigned: (n: number) => (n === 1 ? 'Asignada a 1 oferta nueva hasta ahora' : `Asignada a ${n} ofertas nuevas hasta ahora`),
        notAssigned: (n: number, reason: string) => `sin asignar a ${n}: ${reason}`,
        reasons: {
          CHANNEL_PRICING: 'el canal fija el precio de la oferta por sí mismo', NOT_WRITABLE: 'no podemos enviar precios al anuncio de eBay (subasta o no migrado)',
          STRATEGY_UNAVAILABLE: 'la estrategia ya no está disponible en este canal',
        },
        saved: (name: string) => `Guardado. Las ofertas nuevas de esta cuenta del canal recibirán: ${name}.`,
        errors: {
          unavailable: (needs: string) => `Esta estrategia no puede ser la predeterminada en este canal: necesita ${needs}.`,
          versionNotActive: 'Esta estrategia no tiene una versión activa.', disconnected: 'Esta cuenta del canal está desconectada.',
          notFound: 'No se encontró la estrategia o la cuenta del canal.', noRight: 'Solo el propietario o un gerente puede cambiar la estrategia predeterminada.',
        },
      },
      noChannels: 'Todavía no hay cuentas de canal, y la conexión de canales aún no está configurada en este servidor; la activa el equipo de la plataforma.',
      title: 'Cuentas de canal',
      intro: 'Usted mismo conecta un canal: el botón abre la página de consentimiento del canal, usted permite el acceso allí y el canal lo devuelve aquí. Una conexión nueva empieza en modo sombra: el motor funciona por completo y no envía nada a su tienda.',
      noRight: 'Solo el propietario o un gerente del espacio de trabajo pueden conectar cuentas de canal.',
      tokenNote: 'Guardamos cifrado el acceso al canal y nunca lo mostramos: ni aquí, ni en correos, ni en registros. Puede retirarlo en cualquier momento en el propio canal; lo detectaremos y se lo diremos.',
      /** Шаг 49 [Р-190, E-21]: что мы на eBay в бою пока не видим — у каждого аккаунта eBay, словами */
      /** Шаг 60 [Р-202]: внешние писатели канала — вопрос при подключении, запись количества по подтверждению владельца, внешние правки */
      otherTools: {
        // Шаг 96 (Б15): неотвеченный вопрос держит путь подключения
        answerToFinish: 'Responda esto para terminar la configuración',
        question: '¿Otra herramienta actualiza el inventario o los precios en este canal?',
        unanswered: 'Sin responder todavía.',
        current: (answer: string) => `Su respuesta: ${answer}.`,
        answers: { NONE: 'ninguna otra herramienta', STOCK: 'otra herramienta actualiza el inventario', PRICES: 'otra herramienta actualiza los precios', STOCK_AND_PRICES: 'otra herramienta actualiza el inventario y los precios' } as Record<'NONE' | 'STOCK' | 'PRICES' | 'STOCK_AND_PRICES', string>,
        options: { NONE: 'Ninguna otra herramienta', STOCK: 'Sí: inventario', PRICES: 'Sí: precios', STOCK_AND_PRICES: 'Sí: inventario y precios' } as Record<'NONE' | 'STOCK' | 'PRICES' | 'STOCK_AND_PRICES', string>,
        twoRepricers: 'No se permiten dos herramientas de precios automáticos en un mismo canal: cada una reaccionaría a los precios de la otra. Desactive la otra herramienta para este canal, o deje fuera a nuestro motor (mantenga la cuenta en modo sombra y no active los precios automáticos).',
        answered: 'Respuesta guardada.',
      },
      quantityWrites: {
        off: 'Actualizaciones de inventario a este canal: desactivadas; el propietario o un gerente debe confirmar que ninguna otra herramienta gestiona el inventario aquí.',
        on: 'Actualizaciones de inventario a este canal: activadas, confirmadas por el propietario o un gerente.',
        answerFirst: 'Primero responda la pregunta de arriba.',
        otherToolManagesStock: 'Otra herramienta actualiza el inventario en este canal: si nosotros también enviáramos inventario, se sobrescribirían entre sí. Las actualizaciones de inventario siguen desactivadas hasta que se desactive esa herramienta y se cambie la respuesta.',
        ownerOnly: 'Solo el propietario o un gerente pueden confirmar las actualizaciones de inventario.',
        hint: (id: string) => `Para confirmar que ninguna otra herramienta gestiona el inventario en este canal, escriba el ID de la cuenta del canal: ${id}`,
        submit: 'Confirmar y permitir actualizaciones de inventario',
        confirmed: 'Confirmado: se permiten las actualizaciones de inventario a este canal. Active la sincronización en la pantalla Inventario.',
        revokeHint: (id: string) => `Para revocar, escriba el ID de la cuenta del canal: ${id}`,
        // Шаг 94: пояснение под полем отзыва — что будет, а не подпись в три предложения
        revokeCaption: '¿Otra herramienta empieza a gestionar el inventario aquí? Las actualizaciones de inventario se detienen de inmediato, las no enviadas se descartan y, para volver a activarlas, hace falta una nueva confirmación.',
        revoke: 'Revocar actualizaciones de inventario',
        revoked: (scopes: number, writes: number, inFlight: number) => `Revocado: las actualizaciones de inventario a este canal están desactivadas. Sincronización desactivada para ${scopes} ${scopes === 1 ? 'oferta' : 'ofertas'}; ${writes} ${writes === 1 ? 'actualización de inventario no enviada descartada' : 'actualizaciones de inventario no enviadas descartadas'}.${inFlight > 0 ? ` ${inFlight} ${inFlight === 1 ? 'actualización ya se había enviado al canal antes de la revocación y no se puede recuperar; no se reintenta' : 'actualizaciones ya se habían enviado al canal antes de la revocación y no se pueden recuperar; no se reintentan'}.` : ''}`,
      },
      /** Шаг 114: откуда данные аккаунта Amazon — уведомления за сутки или только опрос */
      dataSource: {
        notifications: (when: string, parts: string) => `Origen de los datos: avisos de Amazon, el último ${when}; en 24 horas: ${parts}. La comprobación tras cada actualización de precio y la revisión del catálogo siguen funcionando.`,
        polling: 'Origen de los datos: solo consultas — no nos llegó ningún aviso de Amazon en 24 horas y todavía no se ha leído el resumen competitivo. El estado de las ofertas viene de la comprobación tras cada actualización de precio y de la revisión del catálogo.',
        // Шаг 115 [Р-240]: опрос сводки — источник конкурентов; сколько лет самому давнему чтению
        polled: (minutes: number) => `Origen de los datos: solo consultas — no nos llegó ningún aviso de Amazon en 24 horas. Las ofertas de la competencia para el precio vienen del resumen competitivo de Amazon, leído por turnos: la lectura más antigua tiene ${minutes} min. El estado de las ofertas viene de la comprobación tras cada actualización de precio y de la revisión del catálogo.`,
        polledAlongside: (minutes: number) => ` El resumen competitivo también se lee por turnos: la lectura más antigua tiene ${minutes} min.`,
        parts: {
          offers: (n: number) => `${n} ${n === 1 ? 'cambio' : 'cambios'} de la competencia`,
          status: (n: number) => `${n} ${n === 1 ? 'cambio' : 'cambios'} de estado de ofertas`,
          pricing: (n: number) => `${n} ${n === 1 ? 'aviso' : 'avisos'} de precio`,
        },
      },
      externalEdits: {
        count: (n: number) => `Ediciones externas en las últimas 24 horas: ${n}`,
        note: 'Una edición externa es un precio o una cantidad de inventario en el canal que no enviamos nosotros y que difiere de nuestro objetivo: alguien más (otra herramienta o una edición manual) está cambiando este canal.',
      },
      ebayLiveLimits: 'Con el envío de precios activado, todavía no vemos en eBay el precio que ven los compradores ni las ediciones de otros programas: nuestras actualizaciones se confirman con el registro de la oferta, y la revisión de la base de precio es limitada.',
      connect: (channel: string) => `Conectar ${channel}`,
      connectAnother: (channel: string) => `Conectar otra cuenta de ${channel}`,
      reconnect: 'Renovar el acceso',
      reconnectRevoked: 'Volver a conectar',
      cancel: 'Cancelar este intento de conexión',
      pending: (until: string) => `Esperando su consentimiento en la página del canal, hasta ${until}.`,
      failed: (why: string) => `El último intento no se conectó: ${why}`,
      platformMissing: (what: string) => `Aún no disponible: ${what}. Usted no tiene que hacer nada: el botón aparecerá en cuanto esté listo.`,
      // Шаг 156 (#25): состояние настройки аккаунта — пилюлей в строке аккаунта
      setup: { complete: 'Configuración completa', incomplete: (what: string) => `Configuración incompleta: ${what}`, missing: { RECONNECT: 'conectar de nuevo', ACCESS: 'esperando acceso', OTHER_TOOLS: 'responda la pregunta sobre otras herramientas' } },
      states: {
        NOT_CONNECTED: 'no conectada',
        AWAITING_CONSENT: 'esperando su consentimiento',
        AWAITING_PLATFORM: 'esperando el acceso de la plataforma',
        AWAITING_ACCESS: 'esperando acceso',
        SHADOW: 'sombra: conectada, no se envía nada a su tienda',
        LIVE: 'en vivo: los precios se envían a su tienda',
        REVOKED: 'acceso retirado en el canal',
      } as Record<string, string>,
      progress: {
        discovering: 'Buscando sus ofertas en el canal; las primeras aparecerán aquí en unos minutos.',
        shadow: (offers: number, decisions: number) => `Encontramos ${offers} ofertas; el modo sombra tomó ${decisions} decisiones en las últimas 24 horas.`,
        shadowWaiting: (offers: number) => `Encontramos ${offers} ofertas. El modo sombra empieza a contar cuando las ofertas tienen costos, límites y una estrategia; continúe en Configuración inicial: sin un costo declarado el motor no arranca, ni siquiera en modo sombra.`,
        live: (offers: number) => `${offers} ofertas encontradas en el canal.`,
        unmanaged: (unmanaged: number, writable: number) => `De ellas podemos actualizar ${writable}; ${unmanaged === 1 ? '1 no está abierta' : `${unmanaged} no están abiertas`} a nuestras actualizaciones (en eBay: anuncios que no están en la Inventory API, que solo el propietario o un gerente pueden migrar, o subastas, que nunca se gestionan).`,
        awaitingAccess: (what: string) => `Falta: ${what}.`,
      },
      discovery: {
        // Шаг 57 (ревью шага 56, находка 5): честная граница — остаток текущего круга, пауза до нового (сутки после закрытия, плюс час
        // захода) и ещё один круг: листинг, появившийся позади курсора, текущий круг уже не увидит
        // Шаг 58 (ревью шага 56, находка 9): пояснение о старых листингах eBay — только у аккаунта eBay
        running: (h: number, hadCircle: boolean, ebay: boolean) => `Descubrimiento del catálogo: el ciclo actual lleva ${h < 1 ? 'menos de una hora' : `${h} h`}${hadCircle ? '' : ' (es el primero)'}; una oferta que solo ve un ciclo completo${ebay ? ' (anuncios de eBay antiguos)' : ''} aparece en unos dos ciclos y un día; las horas se indican cuando se cierra un ciclo.`,
        completed: (h: number, at: string, boundH: number, ebay: boolean) => `Descubrimiento del catálogo: el último ciclo completo tardó ${h < 1 ? 'menos de una hora' : `${h} h`} y terminó ${at}; una oferta que solo ve un ciclo completo${ebay ? ' (anuncios de eBay antiguos)' : ''} aparece en unas ${boundH} h (dos ciclos y un día), si el próximo ciclo no dura más que el último.`,
      },
      // Шаг 117 (P0-16): источник каталога витрины — отчёт Amazon или поиск; поиск, упёршийся в предел, говорит это словами
      catalog: {
        incompletePill: 'puede estar incompleto',
        report: (store: string, n: number, when: string) => `${store}: el catálogo viene del informe de catálogo de Amazon — ${n} ofertas, leído ${when}.`,
        notFound: (n: number, skus: readonly string[], more: number) => ` No encontrados al pedir los detalles a Amazon, así que no están en el catálogo en esta vuelta: ${n} — ${skus.join(', ')}${more > 0 ? ` y ${more} más` : ''}.`,
        search: (store: string, n: number | null, when: string, incomplete: boolean) => `${store}: Amazon no nos dio su informe de catálogo, así que el catálogo se leyó por búsqueda, ${when}${n === null ? '' : `; Amazon cuenta ${n} ofertas`}${incomplete ? ' — la búsqueda se detiene en 1,000 ofertas, así que el catálogo puede verse solo en parte' : ''}.`,
      },
      authorization: {
        revoked: 'El acceso se retiró en el canal: vuelva a conectar para continuar.',
        external: 'El acceso lo configura la plataforma, no esta pantalla.',
        obtained: (when: string) => `Acceso concedido ${when}; aún sin verificar.`,
        verified: (when: string, failures: number) => `El canal confirmó el acceso por última vez ${when}${failures > 0 ? ` (${failures} verificaciones fallidas desde entonces)` : ''}.`,
      },
      marketplaces: {
        A1PA6795UKMFR9: 'amazon.de',
        ATVPDKIKX0DER: 'amazon.com',
        EBAY_DE: 'ebay.de',
        EBAY_US: 'ebay.com',
        WALMART_US: 'walmart.com',
      } as Record<string, string | undefined>,
      missing: {
        AMAZON_APPLICATION: 'nuestra aplicación de Amazon (SP-API) aún no está registrada',
        EBAY_DEVELOPER_KEYS: 'nuestras claves de desarrollador de eBay aún no se han emitido',
        WALMART_API_KEYS: 'nuestras claves de API de Walmart aún no se han emitido; hasta entonces, Walmart funciona en el simulador',
        EBAY_ACCOUNT_DELETION_ENDPOINT: 'las notificaciones de eliminación de cuentas de eBay no se reciben en esta región; no se puede conectar eBay hasta que nuestra dirección esté registrada en el portal de desarrolladores de eBay',
      } as Record<string, string | undefined>,
      failures: {
        DENIED: 'lo rechazó en la página del canal',
        EXPIRED: 'el consentimiento llegó demasiado tarde; empiece de nuevo',
        EXCHANGE_REVOKED: 'el canal no aceptó el código de consentimiento; empiece de nuevo',
        EXCHANGE_PLATFORM: 'el canal rechazó nuestra aplicación; el problema es nuestro, inténtelo más tarde',
        EXCHANGE_TRANSIENT: 'el canal no respondió; empiece de nuevo en unos minutos',
        SELLER_TAKEN: 'esta cuenta del canal ya está conectada en otro lugar',
        MFA_REQUIRED: 'renovar una conexión existente requiere la autenticación de dos factores (2FA)',
        BAD_CALLBACK: 'el regreso desde el canal no correspondía a esta conexión; empiece de nuevo',
      } as Record<string, string | undefined>,
      errors: {
        badMarketplaces: 'Elija sitios de una sola región.',
        unavailable: 'Este canal todavía no se puede conectar.',
        unknownState: 'Este regreso no corresponde a una conexión iniciada en esta cuenta. Empiece de nuevo desde esta pantalla.',
        loginWithoutConnect: 'Esta pestaña del navegador no inició una conexión con Amazon. Abra Canales, elija «Conectar Amazon» y conceda el acceso en Seller Central desde allí.',
        loginRefused: 'Amazon envió una dirección a la que no continuamos, así que no se conectó nada. Empiece de nuevo desde Canales; si vuelve a ocurrir, avise al equipo de la plataforma.',
        expired: 'El consentimiento llegó demasiado tarde. Empiece de nuevo desde esta pantalla.',
        alreadyDone: 'Esta conexión ya está terminada.',
        denied: 'Lo rechazó en la página del canal. No se conectó nada.',
        exchange: 'El canal no confirmó el consentimiento. No se conectó nada; empiece de nuevo.',
        identityUnknown: 'eBay no nos dice qué vendedor inició sesión, así que una segunda conexión de eBay podría ser el mismo vendedor dos veces. Podrá volver a conectar eBay cuando podamos identificar al vendedor.',
        sellerTaken: 'Esta cuenta del canal ya está conectada, en otro espacio de trabajo de TMPrice o como otra cuenta del canal. No se conectó nada; si no lo esperaba, contacte a soporte.',
        mfa: 'Para renovar el acceso de una conexión existente hace falta la autenticación de dos factores (2FA). Vuelva a iniciar sesión con ella y repita.',
        connected: (reconnected: boolean): string => reconnected ? 'Acceso renovado. La cuenta funciona como antes.' : 'Conectada. La cuenta empieza en modo sombra; sus ofertas aparecerán en unos minutos.',
        // Шаг 60 [Р-202]: ответ о других инструментах и подтверждение записи количества — каждый исход своим текстом
        badAnswer: 'Elija una de las respuestas.',
        accountNotFound: 'Esta cuenta del canal no está conectada en este espacio de trabajo de TMPrice.',
        answerConflictConfirmed: 'Las actualizaciones de inventario a este canal ya están confirmadas: si otra herramienta también actualizara el inventario aquí, se sobrescribirían entre sí. Esta respuesta no se acepta.',
        notOwner: 'Solo el propietario o un gerente pueden confirmar o revocar las actualizaciones de inventario a un canal.',
        alreadyConfirmed: 'Las actualizaciones de inventario a este canal ya están confirmadas.',
        notConfirmedToRevoke: 'Las actualizaciones de inventario a este canal no están confirmadas: no hay nada que revocar.',
        confirmationMismatch: 'El texto escrito no coincide con el ID de la cuenta del canal. Escríbalo exactamente como se muestra.',
        answerFirst: 'Primero responda si otra herramienta actualiza el inventario o los precios en este canal.',
        otherToolManagesStock: 'Nos indicó que otra herramienta actualiza el inventario en este canal: nuestras actualizaciones de inventario la sobrescribirían y ella sobrescribiría las nuestras. Las actualizaciones de inventario siguen desactivadas; primero desactive esa herramienta y cambie su respuesta.',
      },
    },
    shadow: {
      /** Шаг 82: подпись графика в hero тени */
      chartToday: 'Hoy', chartPartialDay: 'día incompleto',
      /** Шаг 84: сводка экрана — списком «показатель — значение», оговорки — сноской под ним (смысл тот же, что у строк summary) */
      list: {
        period: 'Período', floorHeld: 'El precio quedó justo en el piso', floorHeldHint: 'lo decidió el piso; sin el piso habría bajado más',
        ceilingHeld: 'El precio quedó justo en el techo', times: (n: number) => `${n} veces`, held: 'Actualizaciones retenidas por el modo sombra',
        heldSplit: (all: number, prices: number, stock: number) => `${all}: precios ${prices}, inventario ${stock}`,
        budget: 'Habría usado el presupuesto externo de ediciones del canal', about: (n: number) => `aprox. ${n}`,
        budgetNote: 'Aproximado: el límite del día del sitio no está confirmado, así que el presupuesto no se puede repartir por día.',
        savings: 'Diferencias de precios propuestos que retuvo su piso', savingsHolds: (events: number, offers: number) => `${events} ${events === 1 ? 'rebaja bloqueada' : 'rebajas bloqueadas'}, ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}; cada rebaja bloqueada cuenta una vez, aunque haya durado varias revisiones`,
      },
      // Шаг 96 (аудит А1–А3): у каждой плитки — подпись, что значит число; «удержано» — цены, которые мы НЕ отправили в магазин
      stats: { changes: 'El precio cambiaría', changesSub: 'veces que el precio se habría movido', held: 'Retenido', heldOne: 'Cambiaría — retenido', heldOneSub: 'cambios de precio que el modo sombra no envió a su tienda', heldOneDiffers: (n: number) => `${n} ${n === 1 ? 'decisión de precio aprobada' : 'decisiones de precio aprobadas'} en el mismo periodo`, heldSub: 'cambios de precio que NO enviamos a su tienda', savings: 'Bajadas de precio que evitó su piso', notForecast: 'no es ganancia realizada',
        caption: (phrase: string) => `Cifras ${phrase}. Haga clic en una cifra para abrir la lista de la que se contó.`,
        savingsSub: (events: number, offers: number) => `en diferencias de precios propuestos · ${events} ${events === 1 ? 'rebaja bloqueada' : 'rebajas bloqueadas'} en ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}; no es ganancia realizada` },
      // Шаг 96 (Б13, Б16, В21): копирование имени аккаунта, вид удержанного, сворачиваемые блоки
      kinds: { PRICE: 'precio', QUANTITY: 'inventario' } as Record<string, string | undefined>,
      heldTableTitle: (n: number) => `Cada cambio retenido, uno por uno (${n})`,
      moreTitle: 'Información útil',
      title: 'Modo sombra',
      intro: 'No se envía nada a su tienda: el motor funciona por completo y cada cambio de abajo quedó retenido. Datos de la competencia, revisiones, estrategia, límites y explicación funcionan igual que cuando se envían los precios.',
      modes: { SHADOW: 'sombra (no se envía nada a su tienda)', LIVE: 'en vivo (los precios se envían a su tienda)' },
      changed: (from: string, when: string) => `cambió desde ${from} (${when})`,
      confirmationHint: (account: string) => `Para empezar a enviar precios a su tienda, escriba exactamente el nombre de la cuenta: ${account}`,
      period: (days: number) => `Últimos ${days} días`,
      liveButton: 'Empezar a enviar precios',
      shadowButton: 'Volver al modo sombra',
      mfaHint: 'Una vez activado, los precios se envían de verdad a su tienda. Solo el propietario o un gerente pueden activarlo, y requiere la autenticación de dos factores (2FA); volver al modo sombra no requiere ninguna de las dos cosas.',
      none: 'No se retuvo nada en este período: o el motor no encontró motivos para cambiar un precio, o las ofertas aún no están activadas.',
      quantity: (n: number) => `${n} unidades`,
      columns: { offer: 'Oferta', value: 'Se habría enviado', when: 'Retenido', why: 'Por qué este precio', account: 'Cuenta del canal', mode: 'Modo', action: 'Envío de precios' },
      errors: {
        live: 'El envío de precios está activado: las próximas decisiones de precio se envían a su tienda.',
        shadow: 'De vuelta en modo sombra: ya no se envía nada a su tienda.',
        mfa: 'Para empezar a enviar precios hace falta la autenticación de dos factores (2FA). Vuelva a iniciar sesión con ella y repita.',
        notOwner: 'Solo el propietario o un gerente pueden empezar a enviar precios.',
        /** Шаг 89: обратно в тень — право владельца и менеджера */
        noShadowRight: 'Solo el propietario o un gerente pueden volver a poner una cuenta en modo sombra.',
        confirmation: 'El texto escrito no coincide con el nombre de la cuenta. Escríbalo exactamente como se muestra.',
        marketplacesInvisible: (list: string) => `No se puede activar el envío de precios: esta cuenta no indica ningún sitio que conozcamos (${list || 'ninguno indicado'}). Conecte sus sitios; si no, la cuenta seguirá en modo sombra.`,
        /** Шаг 68 (K2): отказ перевода в бой — витрина словами, что не подтверждено и кто подтверждает */
        liveClosed: (storefront: string, property: string, where: string) => `No se puede activar el envío de precios a ${storefront}: falta confirmar un dato de este sitio: ${property.toLowerCase()}. ${where} Mientras tanto, el modo sombra sigue funcionando: verá lo que haría el motor y no se enviará nada a su tienda.`,
        liveClosedUnknown: 'No se puede activar el envío de precios: no podemos confirmar lo que necesitamos saber sobre los sitios de esta cuenta; puede que uno de ellos aún no sea un sitio compatible. Mientras tanto, el modo sombra sigue funcionando.',
        modeMismatch: 'La cuenta ya está en ese modo: alguien la cambió mientras esta pantalla estaba abierta.',
        /** Шаг 119 (P0-09): эта среда не пишет в каналы ничего — база закрыта для боевых записей */
        liveWritesForbidden: 'Aquí no se puede activar el envío de precios: este entorno nunca envía nada a un canal; los envíos reales están desactivados en su base de datos. Los espacios de trabajo de demostración son la excepción. El modo sombra sigue funcionando.',
        boundsUnread: (count: number, offers: string, more: number) => `El envío de precios sigue desactivado: ${count === 1 ? '1 oferta activa tiene' : `${count} ofertas activas tienen`} límites de precio mínimo/máximo de Amazon cuyos valores no podemos leer: ${offers}${more > 0 ? ` y ${more} más` : ''}. En cada una, quite los límites en Seller Central o desactive los precios automáticos (Ofertas → Desactivar) y vuelva a intentarlo. No se cambió nada; el modo sombra sigue funcionando.`,
      },
      noAccounts: 'Todavía no hay ninguna cuenta del canal conectada. Cada cuenta nueva empieza aquí, en modo sombra: verá lo que haría el motor antes de enviar nada a su tienda.',
      noAccess: {
        AWAITING_ACCESS: 'Todavía no hay nada que activar: esta cuenta sigue esperando acceso. Lo que falta aparece en Cuentas de canal.',
        REVOKED: 'El acceso se retiró en el canal. Vuelva a conectar la cuenta en Cuentas de canal antes de empezar a enviar precios.',
      },
      volume: (offers: number, scopes: number) => `${offers} ofertas, ${scopes} de ellas con el motor activado`,
      properties: {
        title: 'Lo que todavía estamos comprobando sobre sus tiendas',
        // Шаг 96 (А4): каждая строка — людскими словами; первой строкой — что от продавца ничего не нужно, если это так
        nothingNeeded: 'No necesita hacer nada.',
        human: {
          DAY_BOUNDARY: 'Cuándo empieza el día de la tienda: decide a qué día pertenece un precio y cuándo se reinicia el límite diario de ediciones.',
          PRICE_TAX_BASIS: 'Si el precio de la tienda incluye impuestos.',
          QUANTITY_SCOPE: 'Si una cifra de inventario abarca una sola tienda o toda una región.',
        } as Record<string, string | undefined>,
        humanStatus: {
          CONFIRMED: 'Confirmado.',
          CONSERVATIVE: 'Aún no confirmado: mientras tanto usamos la suposición segura.',
          UNKNOWN: 'Aún no se sabe: no se envían precios a esta tienda hasta saberlo.',
        } as Record<string, string | undefined>,
        humanCloses: {
          SHADOW_READ: 'Nuestro equipo lo confirma a partir de la semana de prueba.',
          FIRST_LIVE_WRITE: 'Lo confirma el primer precio enviado de verdad a la tienda.',
          CHANNEL_SUPPORT: 'Solo el canal puede confirmarlo; la pregunta está en sus manos.',
        } as Record<string, string | undefined>,
        unknownValue: 'desconocido',
        someProperty: 'una propiedad',
        /** Шаг 68 (K2): значения ревизии витрин словами */
        valueWords: {
          'GROSS / VAT_INCLUDED': 'bruto, IVA incluido',
          'NET / SALES_TAX_EXCLUDED': 'neto, impuesto sobre las ventas al pagar',
          ACCOUNT_REGION_SKU: 'un valor por SKU para toda la región',
          ACCOUNT_MARKETPLACE_SKU: 'un valor por SKU por sitio',
          ACCOUNT_OFFER: 'un valor por oferta, compartido por todos los sitios de la oferta',
        } as Record<string, string | undefined>,
        /** Кто подтверждает свойство — по способу закрытия из ревизии витрин */
        confirmWhere: {
          // Ревью шага 68, находка 2: ни автоматики, ни срока — подтверждение ставит команда платформы руками, и текст это говорит
          SHADOW_READ: 'Se puede confirmar con lo que el canal muestra mientras está en modo sombra; nuestro equipo lo hace a mano y todavía no hay fecha. No necesita hacer nada: la pantalla Modo sombra lo mostrará cuando esté confirmado.',
          FIRST_LIVE_WRITE: 'Solo se puede confirmar con precios enviados de verdad a su tienda, así que el modo sombra no puede resolverlo; todavía no hay fecha.',
          CHANNEL_SUPPORT: 'Solo el canal puede confirmarlo, a través de su soporte o su documentación; la pregunta está abierta y no hay fecha de respuesta. No necesita hacer nada: la pantalla Modo sombra lo mostrará cuando esté confirmado.',
        } as Record<string, string | undefined>,
        confirmWhereUnknown: 'La pantalla Modo sombra indica cómo se confirma.',
        /** Шаг 69 [Р-204]: граница суток — процесс недели тени, а не ожидание ответа канала */
        dayBoundaryProcess: 'Normalmente se resuelve en una semana de modo sombra: tras siete días de decisiones en modo sombra, nuestro equipo revisa sus datos (en un canal con presupuesto diario de ediciones, que el presupuesto alcance en cualquier periodo de 24 horas, sea cual sea el límite del día del canal) y luego se puede activar el envío de precios a su tienda. No necesita hacer nada.',
        names: {
          DAY_BOUNDARY: 'Límite del día del historial de precios',
          PRICE_TAX_BASIS: 'Base impositiva del precio',
          QUANTITY_SCOPE: 'Alcance de una actualización de inventario',
        } as Record<string, string | undefined>,
        statuses: {
          CONFIRMED: 'confirmado',
          CONSERVATIVE: 'valor conservador, pregunta abierta',
          UNKNOWN: 'desconocido; no se envían precios a esta tienda hasta saberlo',
        } as Record<string, string | undefined>,
        closesBy: {
          SHADOW_READ: 'lo resuelve el modo sombra: leemos el canal de verdad y no enviamos nada',
          FIRST_LIVE_WRITE: 'solo lo resuelve el primer precio enviado de verdad a la tienda: en modo sombra no hay ningún precio enviado con el cual comparar',
          CHANNEL_SUPPORT: 'solo puede responderlo el canal: su soporte o su documentación',
        } as Record<string, string | undefined>,
        blocksLive: (list: string) => `Todavía no se puede activar el envío de precios: nos falta saber ${list}. El modo sombra sigue funcionando y usted sigue viendo lo que haría el motor.`,
      },
      digest: {
        subject: (tenant: string) => `TMPrice: lo que habría hecho el motor esta semana (${tenant})`,
        intro: (tenant: string, accounts: number, zone: string) => `Su espacio de trabajo "${tenant}" tiene ${accounts} ${accounts === 1 ? 'cuenta de canal' : 'cuentas de canal'} en modo sombra: el motor funciona por completo y no envía nada a su tienda. Esto es lo que habría hecho la semana pasada (de lunes a domingo, ${zone}). La pantalla Modo sombra cuenta los últimos siete días hasta ahora, así que sus cifras difieren de las de este correo.`,
        cta: 'Si estas cifras le parecen correctas, empiece a enviar precios a su tienda en la consola, en la pantalla Modo sombra. Puede hacerlo el propietario o un gerente, con autenticación de dos factores (2FA).',
        previewIntro: (tenant: string, accounts: number) => `Su espacio de trabajo "${tenant}" tiene ${accounts} ${accounts === 1 ? 'cuenta de canal' : 'cuentas de canal'} en modo sombra: el motor funciona por completo y no envía nada a su tienda. Esto es lo que habría hecho en los últimos siete días.`,
        previewTitle: 'Correo semanal: vista previa',
        previewSynthetic: 'Demo: datos sintéticos. Este es el correo que recibe cada lunes un vendedor en modo sombra; el real cubre la semana anterior, de lunes a domingo, en su zona horaria.',
        historyTitle: 'Informes semanales que le enviamos',
        notDelivered: 'aún no entregado',
        delivered: (when: string, kind: string) => `entregado ${when}${kind === 'DRY_RUN' ? ' (simulación: el correo se generó y no se envió a ninguna parte)' : ''}`,
      },
      wouldSpend: 'habría usado el presupuesto de ediciones del canal',
      cannot: 'La pantalla no promete ganancias: no sabemos si un comprador habría comprado a ese precio.',
      summary: {
        period: (from: string, to: string) => `Período: ${from} — ${to}`,
        decisions: (all: number, changes: number) => `Decisiones tomadas: ${all}; en ${changes} de ellas el precio habría cambiado`,
        floorHeld: (n: number) => `El precio quedó justo en el piso ${n} veces: lo decidió el piso, y sin él habría bajado más`,
        ceilingHeld: (n: number) => `El precio quedó justo en el techo ${n} veces`,
        held: (all: number, prices: number, quantities: number) => `Actualizaciones retenidas por el modo sombra: ${all} (precios ${prices}, inventario ${quantities})`,
        budget: (n: number, approximate = false) => approximate
          ? `De ellas, aprox. ${n} habrían usado el presupuesto externo de ediciones del canal; es aproximado: el límite del día del sitio no está confirmado, así que el presupuesto no se puede repartir por día`
          : `De ellas, ${n} habrían usado el presupuesto externo de ediciones del canal`,
        savings: (money: string, events: number) => `Su piso evitó ${events} ${events === 1 ? 'bajada' : 'bajadas'} de precio: ${money} en diferencias de precios propuestos en total`,
        savingsNote: 'No es ganancia realizada: no sabemos si un comprador habría comprado al precio más bajo. Un evento es una retención, sin importar cuántas veces se revisó el precio mientras duró; varios eventos pueden ser el mismo SKU.',
      },
    },
    alerts: {
      subject: (severity: string, what: string, tenant: string) => `TMPrice ${severity}: ${what} (${tenant})`,
      severity: { CRITICAL: 'urgente', WARNING: 'atención' },
      tenantLine: (tenant: string) => `Espacio de trabajo: ${tenant}`,
      channelLine: (channel: string, marketplaces: string) => `Canal: ${channel} (${marketplaces})`,
      whenLine: (when: string) => `Ocurrió: ${when}`,
      codeLine: (code: string) => `Código del evento: ${code} (menciónelo cuando nos consulte sobre el evento)`,
      firstStepLine: (step: string) => `Primer paso: ${step}`,
      digestSubject: (count: number, tenant: string) => `TMPrice: ${count} eventos de la última hora (${tenant})`,
      digestIntro: (count: number) => `En la última hora ocurrieron ${count} eventos que no requieren una reacción inmediata:`,
      digestRow: (code: string, what: string, count: number, when: string) => `- ${what} (${code}) — ${count} veces, la última: ${when}`,
      digestFirstStep: 'Primer paso: abra la consola y revise las ofertas de los canales mencionados arriba.',
      repeated: (count: number, last: string) => `Esto ocurrió ${count} veces; la última: ${last}. Un solo correo para todas.`,
      unknown: (code: string) => `evento ${code}`,
      unknownStep: 'Abra la consola: el evento está registrado allí con sus detalles.',
      digestDetailsMore: (count: number) => `…y ${count} más como estos.`,
      codes: {
        // --- События ПРОДАВЦА: письмо уходит владельцу тенанта, и «первый шаг» — то, что делает он сам ---
        PRICING_STOPPED_BY_PERSON: { what: 'una persona detuvo los precios', step: 'Si no fue usted, quite la detención en la consola y revise quién lo hizo: el autor aparece en el registro de auditoría.' },
        PRICING_RESUMED_BY_PERSON: { what: 'una persona reanudó los precios', step: 'Si no fue usted, revise en el registro de auditoría quién los reanudó y vuelva a detener los precios si el motivo de la detención sigue vigente.' },
        PRICING_CHANNEL_HALTED: { what: 'un sitio está suspendido: los precios de la competencia cambiaron todos a la vez', step: 'Abra la consola: en este sitio, los precios basados en datos de la competencia están quietos, mientras que los precios fijos y los basados en margen siguen funcionando. Revise algunas ofertas en el panel de vendedor del canal antes de levantar la suspensión.' },
        PRICING_CHANNEL_RESUMED: { what: 'se levantó la suspensión de un sitio; los precios basados en la competencia vuelven a funcionar', step: 'Revise en la consola los primeros cambios de precio después de levantarla: muestran si los datos de la competencia vuelven a ser fiables.' },
        PRICING_CHANNEL_DISTRUSTED: { what: 'el canal muestra un precio distinto del que enviamos', step: 'Abra la consola: los precios de este canal están detenidos hasta que una persona levante la desconfianza. Compare nuestro precio con el del panel de vendedor del canal.' },
        PRICING_CHANNEL_TRUST_RESTORED: { what: 'se levantó la desconfianza en el canal y los precios vuelven a funcionar', step: 'Revise en la consola si el canal muestra los siguientes precios exactamente como los enviamos.' },
        PRICING_BOUND_UNRESOLVABLE: { what: 'no se pueden calcular los límites de precio de una oferta', step: 'Abra la oferta en la consola: falta el precio mínimo, el precio máximo o el dato con el que se calcula el margen mínimo. Sin ambos límites, el precio no cambia.',
          // Шаг 102: пол выше потолка — суть словами: цены заморожены, что сделать
          detail: (d: Readonly<Record<string, unknown>>) => (d.cause === 'MARGIN_FLOOR_ABOVE_MAX_PRICE' ? `${d.offer ? `${String(d.offer)}: ` : ''}piso por encima del techo: precios congelados. Suba el precio máximo o active la liquidación.` : ''),
        },
        PRICE_REJECTED_BY_BOUND: { what: 'un límite rechazó un precio calculado', step: 'Abra “Por qué este precio” en la consola: indica qué límite actuó. Amplíe el límite si es demasiado estrecho; si no, no hay nada que hacer.' },
        PRICE_GATE_INTERNAL_VIOLATION: { what: 'una revisión interna detuvo un precio justo antes del envío', step: 'El precio NO se envió y usted no tiene que hacer nada. Contáctenos con el código del evento: nosotros también vemos el evento.' },
        CURRENT_PRICE_OUTSIDE_BOUNDS: { what: 'el precio actual de una oferta está fuera de sus límites', step: 'Abra la oferta en la consola: o el precio se cambió a mano en el panel de vendedor del canal, o los límites ya no corresponden al costo unitario.' },
        PRICE_WRITE_SCOPE_BLOCKED: { what: 'una oferta está bloqueada: su cambio de precio no se aplicó', step: 'Abra la oferta en la consola: allí se muestra el motivo del rechazo. La mayoría de los rechazos requieren una acción en el panel de vendedor del canal.' },
        // Р-212 (шаг 74): старт лестницы к полу — один раз на лестницу; суммы и число ступеней — из события
        PRICE_LADDER_STARTED: {
          what: 'un precio por debajo de su piso se está subiendo hasta él paso a paso',
          step: 'No hay nada que hacer: cada paso respeta su límite de paso. Para llegar antes al piso, aumente el límite de paso; si el piso parece demasiado alto, revise el costo unitario y el margen mínimo en la consola.',
          detail: (d: Readonly<Record<string, unknown>>, n: AlertNumbers) => `${String(d.offer)}: ${n.money(Number(d.currentMinor), String(d.currency))} → ${n.money(Number(d.floorMinor), String(d.currency))}, unos ${Number(d.steps)} pasos de como máximo ${n.percentBp(Number(d.stepLimitBp))} cada uno, como máximo un paso cada ${Number(d.paceMinutes)} minutos.`,
        },
        // Шаг 102 [Р-227]: распродажа закончилась по дате — пол снова расчётный, цена вернётся к нему лестницей
        CLEARANCE_ENDED: {
          what: 'la liquidación de una oferta terminó en su fecha — el piso vuelve a ser el calculado',
          step: 'No hace falta nada: el precio vuelve al piso dentro de su límite de paso. Si la venta debe seguir, active la liquidación de nuevo en la página del piso de la oferta.',
          detail: (d: Readonly<Record<string, unknown>>, n: AlertNumbers) => `${String(d.offer)}: ${Number(d.steps) > 0 ? `el precio vuelve al piso de ${n.money(Number(d.floorMinor), String(d.currency))} en unos ${Number(d.steps)} ${Number(d.steps) === 1 ? 'paso' : 'pasos'} (~${Number(d.minutes)} minutos).` : 'el precio ya está en el piso o por encima.'}`,
        },
        // Шаг 120 (P1-04): оценка комиссии кончается — за 14 суток предупреждение, в момент истечения — цены замерзают
        FEE_ESTIMATE_EXPIRING: {
          what: 'la estimación de comisiones de algunas ofertas termina pronto — después sus precios dejan de cambiar',
          step: 'Antes de la fecha, vuelva a importar su archivo de costos unitarios con las columnas fee_percent y fixed_fee (Costos y pisos): una nueva estimación dura 90 días.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'oferta' : 'ofertas'}; la primera termina en ${Number(d.days)} ${Number(d.days) === 1 ? 'día' : 'días'}: ${String(d.offer)}.`,
        },
        // Шаг 142: в распродаже цена не замерзает — продажа идёт на пол распродажи, убыток мог устареть
        FEE_ESTIMATE_CLEARANCE: {
          what: 'la estimación de comisiones de algunas ofertas en liquidación termina pronto o ya terminó — se siguen vendiendo a su piso de liquidación, pero la pérdida por unidad que confirmó puede ya no ser exacta',
          step: 'Para ver la pérdida por unidad actual, vuelva a importar su archivo de costos unitarios con las columnas fee_percent y fixed_fee (Costos y pisos). Si la liquidación termina mientras la estimación está vencida, estos precios dejan de cambiar.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'oferta' : 'ofertas'} en liquidación; ${Number(d.days) === 0 ? 'la primera ya terminó' : `la primera termina en ${Number(d.days)} ${Number(d.days) === 1 ? 'día' : 'días'}`}: ${String(d.offer)}.`,
        },
        FEE_ESTIMATE_EXPIRED: {
          what: 'la estimación de comisiones de algunas ofertas terminó — sus precios ya no cambian',
          step: 'Vuelva a importar su archivo de costos unitarios con las columnas fee_percent y fixed_fee (Costos y pisos). Hasta entonces cada precio se queda donde está.',
          detail: (d: Readonly<Record<string, unknown>>) => `${Number(d.offers)} ${Number(d.offers) === 1 ? 'oferta' : 'ofertas'}, por ejemplo ${String(d.offer)}.`,
        },
        PRICE_WRITE_NOT_SENT: { what: 'un cambio de precio no se envió al canal', step: 'Abra Cambios de precio en la consola y revise las ofertas de este canal.' },
        QUANTITY_WRITE_SCOPE_BLOCKED: { what: 'las actualizaciones de inventario de una oferta están bloqueadas: el canal rechazó una actualización de inventario y la oferta espera a una persona', step: 'Abra la pantalla Inventario en la consola, revise la oferta y la respuesta del canal y luego quite el bloqueo.' },
        QUANTITY_WRITE_NOT_SENT: { what: 'una actualización de inventario no se envió al canal, así que el canal podría mostrar un inventario que no queríamos', step: 'Abra la pantalla Inventario en la consola y revise esta oferta: el motivo aparece junto a la actualización. Si las actualizaciones de inventario se revocaron a propósito, no hace falta nada más.' },
        DISCOVERY_PAGE_LIMIT_REACHED: { what: 'el descubrimiento de ofertas llegó a su límite de páginas antes de que el canal devolviera todas las ofertas', step: 'Las ofertas que superan el límite aún no están en el catálogo. Contáctenos con el código del evento: ajustaremos el límite para su catálogo.' },
        INBOUND_SOURCE_SILENT: { what: 'su sistema de inventario no envió ninguna cifra de inventario durante un día después de confirmar un pedido enviado; seguimos descontando las unidades enviadas para que los canales no muestren lo que ya salió', step: 'Compruebe que su sistema siga enviando el inventario mediante la Inbound API. Cuando envíe una cifra más reciente que la confirmación del pedido, el descuento termina solo.' },
        ORDER_LINES_FIRST_WINDOW_CAPPED: { what: 'la primera lectura de pedidos de una cuenta recién conectada no llegó hasta el momento de la conexión: solo se leyó el último día', step: 'Se espera que los pedidos anteriores ya estén reflejados en su fuente de inventario. Si un pedido más antiguo cambió su inventario, corríjalo en la fuente; contáctenos con el código del evento si esto se repite.' },
        ORDER_LINES_PAGE_LIMIT_REACHED: { what: 'la lectura de pedidos llegó al límite de páginas de una ejecución', step: 'No se pierde nada: lo leído queda registrado y la siguiente ejecución continúa desde el mismo punto. Si la alerta se repite durante horas, contáctenos con el código del evento.' },
        DISCOVERY_CIRCLE_RESET: { what: 'el descubrimiento de ofertas volvió a fallar en el mismo punto y empieza su ciclo de nuevo', step: 'Normalmente no hay nada que hacer: el siguiente ciclo vuelve a leer el catálogo. Si la alerta se repite, contáctenos con el código del evento.' },
        CHANNEL_PAGE_CURSOR_REPEATED: { what: 'el canal devolvió una página que ya había entregado, así que la lectura se detuvo antes de tiempo', step: 'No se pierde nada: lo leído se conserva y la siguiente ejecución vuelve a leer el mismo intervalo. Si la alerta se repite, contáctenos con el código del evento.' },
        PRICE_WRITE_BLOCKED_BY_RECHECK: { what: 'un cambio de precio se retuvo justo antes del envío: el piso había cambiado mientras tanto', step: 'Normalmente no hay nada que hacer: el precio se recalcula con el nuevo costo. Si el mensaje se repite para la misma oferta, revise su costo unitario.' },
        PRICE_WRITE_DISPATCH_ERROR: { what: 'no se pudo enviar un cambio de precio en espera', step: 'Revise el estado de la cuenta del canal en la consola: las credenciales vencidas son la causa más común.' },
        PRICING_COMMIT_CONFLICT: { what: 'se descartó una decisión de precio porque los límites cambiaron mientras se tomaba', step: 'No hay nada que hacer: la decisión se repite con los nuevos límites. Si el mensaje se sigue repitiendo, revise quién está cambiando los límites en este momento.' },
        PRICING_COMMIT_FAILED: { what: 'no se pudo guardar una decisión de precio', step: 'No se envió nada. Si los precios no cambian durante más de una hora, contáctenos con el código del evento.' },
        COMPETITOR_SNAPSHOT_REJECTED: { what: 'se descartaron datos de la competencia por no ser creíbles', step: 'El precio no cambia hasta que lleguen datos creíbles. Compruebe en el panel de vendedor del canal si la oferta sigue publicada correctamente.' },
        COMPETITOR_UNIT_SCALE_SUSPECT: { what: 'llegó un precio de la competencia desplazado exactamente por un factor de 100', step: 'Abra la oferta afectada en la consola: el precio no se usó. Nosotros también estamos revisando la fuente.' },
        NOTIFICATION_LOSS_SUSPECTED: { what: 'probablemente el canal no informó algunos cambios de precio de la competencia', step: 'Las ofertas afectadas se consultan activamente en lugar de esperar avisos. Si el mensaje se repite a diario, contáctenos.' },
        NOTIFICATION_LATE: { what: 'las notificaciones del canal llegan con retraso', step: 'Los precios se siguen calculando, solo que con datos un poco más antiguos. Revise en la consola cuándo llegó la última observación.' },
        OFFER_PRICING_HEALTH: { what: 'el canal informa un problema con el precio de una oferta', step: 'Abra la oferta en el panel de vendedor del canal: estos avisos suelen referirse a un precio que el canal considera poco creíble.' },
        OFFERS_WITH_CHANNEL_PRICING: { what: 'los precios automáticos del canal están activados para algunas ofertas', step: 'Abra la lista de ofertas en la consola: nuestro motor no funciona para esas ofertas. Desactive la regla de precios en el panel de vendedor del canal si quiere que nosotros gestionemos los precios.' },
        KAUFLAND_SMART_PRICING_ACTIVE: { what: 'Smart Pricing está activo para una oferta en Kaufland', step: 'Mientras Smart Pricing funcione, el precio lo fija Kaufland, no nosotros. Desactívelo en el panel de vendedor de Kaufland si quiere que nosotros gestionemos los precios.' },
        KAUFLAND_SUBSCRIPTION_EVENT_REJECTED: { what: 'Kaufland rechazó una notificación de eventos', step: 'Los datos de la competencia se consultan activamente hasta que vuelvan a llegar notificaciones. Si el mensaje se repite a diario, contáctenos.' },
        KAUFLAND_WEBHOOK_SIGNATURE_INVALID: { what: 'un mensaje con una firma incorrecta se hizo pasar por Kaufland', step: 'El mensaje se descartó. Avísenos si acaba de reconfigurar el webhook usted mismo.' },
        KAUFLAND_TENANT_MISMATCH: { what: 'una cuenta de Kaufland no pertenece al espacio de trabajo en el que se usó', step: 'Abra Cuentas de canal en la consola: no se envía nada para esta cuenta hasta que la asignación sea correcta.' },
        KAUFLAND_ACCOUNT_UNAVAILABLE: { what: 'la cuenta de Kaufland no se puede usar en este momento', step: 'Revise las credenciales de la cuenta en la consola: las claves vencidas son la causa más común.' },
        AMAZON_RESPONSE_MISMATCH: { what: 'Amazon respondió a una actualización de precio o de inventario hablando de una oferta distinta de la que enviamos: la respuesta no se usó, y la actualización se está verificando con una nueva lectura de la oferta', step: 'No hace falta hacer nada de inmediato. Si la oferta resulta sin cambios, la actualización se envía de nuevo; si Amazon sigue respondiendo sobre otra oferta, las actualizaciones de esta oferta se detienen y aparece como bloqueada: entonces avísenos, la causa está del lado de Amazon o en nuestra verificación.' },
        AMAZON_TENANT_MISMATCH: { what: 'una cuenta de Amazon no pertenece al espacio de trabajo en el que se usó', step: 'Abra Cuentas de canal en la consola: no se envía nada para esta cuenta hasta que la asignación sea correcta.' },
        WALMART_TENANT_MISMATCH: { what: 'una cuenta de Walmart no pertenece al espacio de trabajo en el que se usó', step: 'Abra Cuentas de canal en la consola: no se envía nada para esta cuenta hasta que la asignación sea correcta.' },
        EBAY_TENANT_MISMATCH: { what: 'una cuenta de eBay no pertenece al espacio de trabajo en el que se usó', step: 'Abra Cuentas de canal en la consola: no se envía nada para esta cuenta hasta que la asignación sea correcta.' },
        EBAY_ACCOUNT_UNAVAILABLE: { what: 'la cuenta de eBay no puede recibir nuestras actualizaciones (desconectada o no encontrada)', step: 'Abra Cuentas de canal en la consola y vuelva a conectar eBay si la cuenta debe seguir activa.' },
        SCHEDULED_RECOMPUTE_FAILURES: { what: 'el recálculo diario de precios fijos y basados en margen falló para algunas ofertas', step: 'Las demás ofertas se calcularon; las que fallaron se reintentan en la siguiente ejecución. Contáctenos si esto se sigue repitiendo.' },
        EBAY_BUYER_PRICE_VAT_ON_TOP: { what: 'eBay muestra a los compradores su precio más IVA: los compradores pagan la tasa de impuesto por encima del precio que enviamos (también se informa en modo sombra)', step: 'Revise en su cuenta de eBay si sus precios cuentan como precios brutos (cuenta de empresa, IVA). Hasta aclararlo, este sitio no se trata como una base de precio incorrecta; revise sus precios antes de empezar a enviarlos.' },
        EBAY_OFFER_LISTING_DIVERGENCE: { what: 'el precio del anuncio de eBay publicado difiere del precio que registramos para la oferta: otro programa edita este anuncio', step: 'Revise qué herramientas siguen editando este anuncio de eBay mediante la Trading API; sus cambios reemplazan los nuestros y los precios automáticos no los ven.' },
        // Шаг 49 [Р-189, E-22]: режим пакетов eBay; [Р-192]: удаление данных пользователем eBay — оба поднимает функция базы (0142)
        EBAY_MULTI_SKU_REFUSED: { what: 'eBay rechazó actualizar varios productos en una sola llamada para esta cuenta: a partir de ahora enviamos sus cambios de precio e inventario de eBay con un producto por llamada', step: 'Usted no tiene que hacer nada: los cambios siguen llegando, solo que con más llamadas. Preguntamos a eBay si se permiten varios productos por llamada y solo volveremos al modo anterior cuando responda.' },
        EBAY_BATCH_OUTCOME_NOT_RECORDED: { what: 'no pudimos guardar si eBay acepta varios productos en una sola llamada para esta cuenta', step: 'Sus cambios se enviaron y sus resultados quedaron registrados; solo el modo por lotes sigue como estaba y se vuelve a comprobar con el siguiente lote. Contáctenos si esto se repite.' },
        LISTING_NOT_BUYABLE: { what: 'el canal dejó de vender una oferta cuyo precio calcula TMPrice', step: 'Abra la oferta en el panel de vendedor del canal y revise sus problemas: una causa habitual es un precio fuera de los límites de precio fijados en el canal. TMPrice sigue calculando y enviando su precio.' },
        LISTING_STATUS_NOT_RECORDED: { what: 'no pudimos guardar el estado de la oferta leído tras una actualización de precio', step: 'La actualización de precio y su resultado quedaron registrados; solo el estado de la oferta espera la próxima lectura o el próximo aviso. Contáctenos si esto se repite.' },
        EBAY_ACCOUNT_DELETED_BY_USER: { what: 'el usuario de eBay de esta cuenta pidió a eBay que eliminara sus datos: eliminamos los tokens de acceso y desconectamos la cuenta', step: 'Ya no se envía nada a esta cuenta de eBay. Solo se puede volver a conectar con un nuevo consentimiento en eBay; abra Cuentas de canal en la consola si esta cuenta debe seguir funcionando.' },
        C10_OTHER_TOOLS: { what: 'antes de migrar un anuncio de eBay: hay que indicar los otros programas que lo editan mediante la Trading API', step: 'Declare cada herramienta que edita este anuncio de eBay; después de la migración, sus ediciones y las nuestras divergen.' },
        C11_OUT_OF_STOCK_CONTROL: { what: 'antes de migrar un anuncio de eBay: el control de falta de existencias está desactivado', step: 'Active el control de falta de existencias (out-of-stock control) en su configuración de eBay para que la cantidad 0 no finalice el anuncio.' },
        C13_SITE_UNCONFIRMED: { what: 'antes de migrar un anuncio de eBay: su sitio de eBay no se pudo relacionar con un sitio de esta cuenta; el anuncio se ubicó por su moneda', step: 'Compruebe en eBay en qué sitio está el anuncio; mígrelo solo si pertenece al sitio que se muestra aquí.' },
        C12_VARIATIONS: { what: 'antes de migrar un anuncio de eBay: tiene variaciones; las 250 ediciones diarias se comparten entre todas, y el precio de una variación no se puede confirmar en el anuncio publicado', step: 'Decida si este anuncio debe tener precios automáticos; los precios de sus variaciones seguirán sin confirmar hasta que eBay confirme cómo leerlos.' },
        AMAZON_ACCOUNT_UNAVAILABLE: { what: 'la cuenta de Amazon no se puede usar en este momento', step: 'Revise las credenciales de la cuenta en la consola: un acceso de aplicación vencido es la causa más común.' },
        AMAZON_NOTIFICATION_SELLER_MISMATCH: { what: 'una notificación de Amazon indica un vendedor distinto de la cuenta por la que llegó', step: 'Abra Cuentas de canal en la consola: la notificación no se usó.' },
        // Шаг 43 [Р-177]: отзыв авторизации продавцом на стороне канала — не тихая ошибка, а письмо владельцу
        CHANNEL_AUTHORIZATION_REVOKED: { what: 'el canal ya no acepta nuestro acceso a esta cuenta: lo más probable es que la autorización se haya retirado en el canal', step: 'Abra Cuentas de canal en la consola y vuelva a conectar la cuenta: hasta entonces no se envía nada a este canal y el modo sombra deja de contar.' },
        CHANNEL_AUTHORIZATION_CHECK_FAILING: { what: 'no se pudo verificar varias veces seguidas el acceso a una cuenta del canal', step: 'Abra Cuentas de canal en la consola: si el canal está accesible y esto se repite, vuelva a conectar la cuenta.' },
        /**
         * --- События ПЛАТФОРМЫ: получатель — ОПЕРАТОР, а не продавец [находка 3 ревью шага 36].
         *
         * Первая редакция писала их голосом продавца («от вас пока ничего не требуется, мы тоже это видим»), а уходили
         * они человеку, который как раз и есть «мы». Такое письмо не говорит оператору НИЧЕГО: ни что случилось в
         * системе, ни куда смотреть. Теперь «что» называет механизм, а «первый шаг» — первое действие оператора.
         */
        CHANNEL_APP_CREDENTIALS_REJECTED: { what: 'el endpoint de tokens de un canal rechazó las claves de nuestra aplicación', step: 'Revise el client id y el secret del canal indicado en los archivos de secretos del despliegue: los vendedores no se ven afectados por nada que hayan hecho, y sus cuentas siguen conectadas.' },
        CHANNEL_REVOCATIONS_SUSPICIOUS: { what: 'la mayoría de las cuentas de canal revisadas fueron rechazadas con invalid_grant en una sola pasada; es más probable un fallo nuestro que vendedores retirando el acceso', step: 'Revise las claves de la aplicación, el archivo del llavero y los cambios recientes de la aplicación del canal antes de decir nada a los vendedores: sus cuentas se dejaron conectadas.' },
        CHANNEL_KEYRING_UNREADABLE: { what: 'los tokens de canal guardados no se pueden abrir con el llavero del proceso', step: 'Compruebe que el archivo del llavero del planificador contiene la clave indicada en los tokens guardados: una clave eliminada o reemplazada hace ilegibles los tokens, mientras los vendedores siguen figurando como conectados.' },
        ALERT_NOT_STORED: { what: 'no se pudo guardar un evento en la base de datos', step: 'Compruebe que la base de datos es accesible desde el proceso del que vino: el evento solo existe en el registro del proceso y no se envía ningún correo sobre él.' },
        ANALYTICS_EXPORT_BACKLOG: { what: 'la exportación del historial de la competencia a ClickHouse va atrasada', step: 'Revise en el registro de ejecuciones del planificador desde cuándo va atrasada la tarea `analytics-export` y compruebe que ClickHouse es accesible. A partir de 14 días de atraso se pierden los días más antiguos del historial.' },
        ANALYTICS_EXPORT_FAILED: { what: 'falló la exportación de un día a ClickHouse', step: 'Compruebe primero que ClickHouse es accesible y lea la línea de error en el registro del proceso; el día se repite desde el atraso.' },
        ANALYTICS_EXPORT_UNVERIFIED: { what: 'una partición exportada no pasó la verificación cruzada en ClickHouse', step: 'Compare el número de filas de la partición indicada en PostgreSQL y en ClickHouse antes de que la retención la elimine de PostgreSQL.' },
        ANALYTICS_EXPORT_PARTITION_MISSING: { what: 'falta una partición esperada en ClickHouse', step: 'Repita la exportación de los días indicados antes de que la retención los elimine de PostgreSQL.' },
        ANALYTICS_PARTITION_FORCE_DROPPED: { what: 'se eliminó a la fuerza una partición que nunca se exportó: ese historial se perdió', step: 'Anote las particiones indicadas y busque la causa de la exportación fallida: esos días no se pueden restaurar.' },
        COMPETITOR_POLL_BUDGET_EXCEEDED: { what: 'la consulta de la competencia ya no cabe en el presupuesto de solicitudes del canal', step: 'Revise en el evento cuántas ofertas se pasaron al nivel frío y decida sobre el presupuesto o la frecuencia.' },
        COMPETITOR_POLL_FAILURES: { what: 'falla una parte importante de las consultas de la competencia de una cuenta', step: 'Revise el primer código de error del evento: credenciales de la cuenta, accesibilidad del canal o su límite de solicitudes.' },
        AMAZON_SUMMARY_ROUND_SLOW: { what: 'la ronda de ofertas de Amazon con precio según la competencia tarda más de una hora', step: 'Las ofertas con precio según la competencia siguen al mercado más despacio en esta cuenta: son más de las que cubre una solicitud cada 31 segundos en una hora (las ofertas sin ese precio se leen menos a menudo a propósito). Compare las ofertas del evento con el límite de solicitudes; un límite mayor lo concede el soporte de Amazon.' },
        AMAZON_CATALOG_MAY_BE_INCOMPLETE: { what: 'el catálogo de Amazon de este sitio puede verse solo en parte', step: 'Amazon no nos dio su informe de catálogo, así que leemos el catálogo por búsqueda, y la búsqueda se detiene en 1,000 ofertas: las ofertas más allá aún no están en su catálogo. Pedimos el informe de nuevo en cada ronda de catálogo; no necesita hacer nada.' },
        SCHEDULER_JOB_FAILING: { what: 'una tarea periódica del planificador falla varias veces seguidas', step: 'Tome el nombre de la tarea y el código de error del evento y revise el registro del proceso del planificador.' },
        SCHEDULER_JOB_LAGGING: { what: 'una tarea periódica va atrasada respecto a su calendario', step: 'Compruebe que el proceso del planificador está en marcha y si alguna tarea retiene su concesión (lease); en la exportación, el atraso significa historial perdido.' },
        SCHEDULER_LEASE_LOST: { what: 'el planificador perdió la concesión (lease) de una tarea mientras se ejecutaba', step: 'Compruebe si hay más de un proceso de planificador en marcha: debe haber exactamente uno.' },
        BROKER_MESSAGE_POISONED: { what: 'no se pudo procesar un mensaje del broker y no se reintenta', step: 'Tome el topic, la partición y el offset del evento: el write scope queda a cargo del barrido del despachador de escrituras; el mensaje en sí no se procesa.' },
        OUTBOX_SCOPE_SEQ_GAP_RELEASED: { what: 'el relay del outbox liberó un hueco en el orden de un write scope', step: 'Revise el write scope indicado: un hueco recurrente apunta a un fallo del relay.' },
        WRITE_DISPATCH_SWEEP_FAILED: { what: 'falló el barrido del despachador de escrituras', step: 'Compruebe primero que la base de datos es accesible desde el proceso worker: sin el barrido, las escrituras en espera se quedan donde están.' },
        NOTIFICATION_QUEUE_SILENT: { what: 'no llegó nada de la cola de notificaciones durante mucho tiempo', step: 'Revise la cola y las suscripciones: el silencio se ve exactamente igual que un fallo de entrega.' },
        NOTIFICATION_UNPARSEABLE: { what: 'no se pudo leer un mensaje de la cola', step: 'Tome el id del mensaje del evento: el mensaje no se elimina y acaba en la cola de mensajes fallidos (dead-letter) tras varios intentos.' },
        NOTIFICATION_UNKNOWN_SELLER: { what: 'una notificación indica un vendedor que no tiene cuenta del canal aquí', step: 'Compruebe si la cuenta se eliminó o aún no se creó: la notificación se descarta.' },
        NOTIFICATION_FOREIGN_APPLICATION: { what: 'la cola contenía una notificación de una aplicación ajena', step: 'Revise qué aplicaciones escriben en esta cola: el mensaje no se procesó.' },
        NOTIFICATION_GIVING_UP: { what: 'se abandona una notificación tras varios intentos de entrega', step: 'Tome el id del mensaje del evento y revise la cola de mensajes fallidos (dead-letter): esta notificación se pierde si nadie la revisa.' },
      },
    },
    products: {
      title: 'Ofertas',
      /** Шаг R3a (трек R): «More filters» — остальные поля фильтра; число заданных там — в подписи, они не прячутся */
      moreFilters: (n: number) => (n === 0 ? 'Más filtros' : `Más filtros · ${n}`),
      /** Шаг 95 [Р-217]: массовые операции — кнопкой с Offers, пункта меню у них нет */
      bulkEdit: 'Operaciones masivas',
      noMatch: 'Ninguna oferta coincide con estos filtros.', resetFilters: 'Restablecer filtros',
      totals: (t: { total: number; enabled: number; applying: number; stopped: number; off: number }) => `Total ${t.total}: activadas ${t.enabled}, en curso ${t.applying}, detenidas ${t.stopped}, desactivadas ${t.off}.`,
      // Шаг 191 (E1): счётчики статусов — отдельными пунктами; при фильтре рядом — итог всего пространства
      counters: { label: 'Ofertas por estado', total: 'Total', on: 'Activadas', applying: 'En curso', stopped: 'Detenidas', off: 'Desactivadas', ofWorkspace: (n: number) => `de ${n} en el espacio de trabajo` },
      clock: (now: string) => `Hora simulada: ${now}.`,
      columns: { margin: 'Margen', health: 'Estado', number: 'Número de fila (#)', unit: 'Oferta', current: 'Precio', floor: 'Piso', ceiling: 'Precio máximo', strategy: 'Estrategia', enabled: 'Activado', applying: 'En curso', lastChange: 'Último cambio', nextCheck: 'Próxima revisión', channel: 'Problemas del canal', status: 'Estado', bbHolder: 'Titular de la Buy Box', bbPrice: 'Precio de la Buy Box', bbGap: 'Diferencia', bbShare: 'Cuota de Buy Box (7 días)', actions: 'Acciones' },
      // Шаг 96 (А6): у пилюли «снят с публикации» — короткое «что делать»
      whatToDo: 'Qué hacer',
      /** Шаг 174: что делать у причин внимания без заметки канала — пункт Health */
      healthNoUnitCost: 'Escriba el costo unitario y las comisiones de esta oferta en su página, o impórtelos para muchas ofertas en Costos y pisos.', healthNoUnitCostLink: 'Ingresar costo unitario y comisiones',
      healthTurnedOff: 'Una persona desactivó la fijación automática de precios de esta oferta. Para que TMPrice vuelva a fijar su precio, elija «Activar» en la columna Estado.',
      // Шаг 216: цена ниже безубыточности — причина строки состояния и пункт Health; ссылка — на страницу пола предложения
      healthBelowBreakEven: 'Cada venta a este precio pierde dinero, porque está por debajo de su costo unitario y comisiones. TMPrice no fija precios por debajo del punto de equilibrio. Revise el costo unitario y el precio en la página de la oferta.', healthBelowBreakEvenLink: 'Ver el piso',
      unpublishedWhatToDo: (elsewhere: string | null) => `Walmart oculta esta oferta porque el mismo producto está más barato en otro lugar${elsewhere ? ` (${elsewhere})` : ''}. Para que vuelva a mostrarse, acerque el precio en walmart.com a ese precio, solo si su piso lo permite. TMPrice nunca cambia el precio por esto por su cuenta.`,
      conditions: { used: 'usado', refurbished: 'reacondicionado', collectible: 'de colección' }, viewOptions: { columns: 'Columnas' },
      healthDetails: 'Detalles', healthMore: (n: number) => `+${n} más`, rowNumberHead: '#',
      density: { label: 'Densidad de filas', COMPACT: 'Compacta', STANDARD: 'Estándar', COMFORTABLE: 'Amplia' },
      productRef: (ref: string, condition: string, gtin: string | null) => `producto ${ref} · ${condition}${gtin ? ` · EAN ${gtin}` : ''}`,
      // Шаг 112 [Р-238]: идентификатор товара в канале — именем канала (у Amazon — ASIN), а не словом «product»; пустой — не показывается.
      // «Item ID» Walmart и eBay — нет: «item» в глоссарии K9 — запрещённый синоним товара и предложения
      productId: (channel: string, ref: string, gtin: string | null) => [ref ? `${({ AMAZON: 'ASIN', WALMART: 'ID de Walmart', EBAY: 'ID de eBay', KAUFLAND: 'ID de Kaufland' } as Record<string, string>)[channel] ?? 'ID de producto'} ${ref}` : '', gtin ? `EAN ${gtin}` : ''].filter(Boolean).join(' · '),
      competitorBadge: 'datos de la competencia',
      floorHint: 'el mayor entre su precio mínimo, su piso de margen y su punto de equilibrio',
      why: 'Por qué este precio', bounds: 'Límites y piso', noDecisions: 'Aún sin decisiones', moreActions: 'Más acciones para esta oferta', enable: 'Activar',
      /** Шаг R3c (трек R): главное действие строки без себестоимости — ввод на странице пола (шаг 187) */
      addCost: 'Agregar costo',
      // Шаг 148 (#27, UX-04, UX-05): пустое — словами; что добавить для включения; распродажа с истёкшей комиссией
      // Шаг 162 (#27): маржа без себестоимости — словами
      noUnitCost: 'Sin costo unitario',
      noPriceYet: 'Aún sin precio', notSet: 'Sin definir', feeExpired: 'La estimación de comisiones venció: la pérdida firmada puede estar desactualizada',
      missingTitle: 'Para activarlo, agregue:', missingItems: { UNIT_COST: 'Costo unitario y comisiones', MIN_PRICE: 'Precio mínimo', MAX_PRICE: 'Precio máximo' },
      floorNoMin: 'El precio mínimo no está definido',
      floorFromMin: (_min: string) => 'de su precio mínimo',
      floorFromMargin: (pct: string, _margin: string, min: string) => `del margen mínimo de ${pct} (su precio mínimo: ${min})`,
      floorMarginUnavailable: (min: string, cause: string) => `Su precio mínimo: ${min}; piso de margen no disponible: ${cause}`,
      // Шаг 102 [Р-227]: безубыточность — третий источник пола; распродажа заменяет пол
      floorFromBreakEven: (min: string) => `del punto de equilibrio (su precio mínimo: ${min})`, floorFromClearance: 'del piso de liquidación — por debajo del punto de equilibrio a propósito', clearancePill: 'Liquidación',
      notAssigned: (reason: string) => `Sin asignar: ${reason}`,
      // Шаг 102: безубыточность выше потолка — пометка строки, а не молча замороженный товар
      floorAboveCeiling: 'Piso por encima del techo', frozenDetail: 'precios congelados: suba el precio máximo o active la liquidación',
      // Шаг 213 (D-06, #19): короткая строка источника пола на Offers; полный текст — в раскрытии ячейки
      floorShort: { min: 'de su precio mínimo', margin: 'del margen mínimo', breakEven: 'del punto de equilibrio', clearance: 'de la liquidación', marginUnavailable: 'piso de margen no disponible', frozen: 'precios congelados' },
      belowChannelMin: 'Por debajo del mínimo del canal', aboveChannelMax: 'Por encima del máximo del canal',
      // Шаг 105 [Р-230]: сводка Buy Box — колонки за выбором Columns, фильтры строки и сортировка по колонкам
      buybox: {
        you: 'Usted', unknown: 'Desconocido', none: 'Nadie', noShipping: 'envío sin indicar',
        asOf: (when: string, age: string) => `Últimos datos de la competencia: ${when} — ${age}`,
        age: (minutes: number) => (minutes < 1 ? 'ahora mismo' : minutes < 60 ? `hace ${minutes} min` : minutes < 2880 ? `hace ${Math.floor(minutes / 60)} h` : `hace ${Math.floor(minutes / 1440)} días`),
        noSnapshot: 'Aún no hay datos de la competencia', noData: (channel: string) => `${channel} no da datos de la competencia`,
        shareUnknown: (channel: string) => `${channel} no indica quién tiene la Buy Box: no hay cuota`,
        sortBy: (label: string) => `Ordenar por ${label}`,
      },
      filters: {
        storefront: 'Sitio', allStorefronts: 'Todos los sitios', holder: 'Buy Box', anyHolder: 'Cualquiera',
        pricing: 'Precios automáticos', anyPricing: 'Cualquiera', pricingValues: { ON: 'Activados', OFF: 'Desactivados' },
        holders: { SELF: 'Usted', OTHER: 'Otro vendedor', NONE: 'Nadie', UNKNOWN: 'Titular desconocido', NO_DATA: 'Sin datos de la competencia' },
        search: 'Buscar', searchPlaceholder: 'SKU, EAN o nombre',
        matched: (n: number, total: number) => `Se muestran ${n} de ${total} ofertas`,
        attention: 'Requiere atención', anyAttention: 'Todas las ofertas',
        attentionValues: { ANY: 'Todos los problemas', NO_UNIT_COST: 'Sin costo unitario o comisiones', AUTOMATED_PRICING: 'Amazon Automate Pricing activado', CHANNEL_BOUNDS: 'Límites de precio de Amazon desconocidos', NOT_BUYABLE: 'No disponible para la compra', TURNED_OFF: 'Desactivada', BELOW_BREAK_EVEN: 'Por debajo del punto de equilibrio' },
        // Шаг 171 (#34): финансовые исключения
        money: 'Dinero', anyMoney: 'Todas', moneyValues: { CLEARANCE: 'Liquidación activa', BELOW_BREAK_EVEN: 'Por debajo del punto de equilibrio' },
        // Шаг 170 (#35): чего не хватает для включения
        setup: 'Configuración', anySetup: 'Todas', setupValues: { NO_STRATEGY: 'Sin estrategia', NO_BOUNDS: 'Sin precio mínimo o máximo' },
      },
    },
    outcomes: { APPROVED: 'Aprobado', NO_CHANGE: 'Sin cambio', REJECTED: 'Rechazado', HELD: 'Retenido' },
    // Шаг 137 (BUG-03): один словарь статусов цены у Protections, журнала решений и квитанции
    statuses: { APPROVED_LIVE: 'Aprobado para enviar', HELD_IN_SHADOW: 'Retenido en modo sombra', NO_CHANGE: 'Sin cambio', ADJUSTED_TO_LIMIT: 'Ajustado al límite', REJECTED: 'Rechazado', BLOCKED: 'Bloqueado' },
    // Шаг 146 (#34, ярус 1): строка состояния продавца — каждое число ведёт в свою выборку
    statusLine: {
      label: 'Estado del espacio de trabajo',
      unavailable: 'El estado no está disponible en este momento',
      mode: {
        stopped: (who: string, since: string) => `Precios detenidos por ${who} desde ${since}`,
        shadow: 'Modo sombra: los precios no se envían',
        sending: 'Enviando precios',
        mixed: (live: number, total: number, shadow: number) => `Enviando en ${live} de ${total} cuentas del canal; ${shadow} en modo sombra`,
        none: 'Ninguna cuenta del canal conectada',
      },
      noStops: 'Sin detenciones activas',
      stops: (n: number) => (n === 1 ? '1 detención activa' : `${n} detenciones activas`),
      oldest: (account: string, age: string) => `${account} · lectura más antigua: ${age}`,
      unread: (account: string, n: number) => `${account} · ${n} ${n === 1 ? 'oferta' : 'ofertas'} sin leer todavía`,
      minutes: (n: number) => `${n} min`,
      hours: (h: number, min: number) => (min === 0 ? `${h} h` : `${h} h ${min} min`),
      levels: { FRESH: 'Datos recientes', AGEING: 'Datos envejeciendo', STALE: 'Datos desactualizados' },
      effect: { AGEING: 'los precios que siguen a la competencia esperan · no hace falta hacer nada', STALE: 'los precios que siguen a la competencia esperan · revise el canal si continúa' },
      detail: {
        ageing: (account: string, age: string) => `La lectura más antigua de la competencia para ${account} tiene ${age}. Los precios que siguen a la competencia esperan una lectura más reciente; los precios fijos y por margen no se ven afectados. No hace falta hacer nada: la próxima ronda de consulta suele leerla de nuevo en menos de una hora.`,
        stale: (account: string, age: string) => `La lectura más antigua de la competencia para ${account} tiene ${age}, más de una hora. Los precios que siguen a la competencia esperan datos más recientes; los precios fijos y por margen no se ven afectados. Si continúa, revise la cuenta del canal en Channels.`,
        unread: (account: string, n: number) => `${n} ${n === 1 ? 'oferta' : 'ofertas'} en ${account} aún no tienen lectura de la competencia. Los precios que siguen a la competencia empiezan tras la primera lectura; los precios fijos y por margen no se ven afectados. Si tarda más de una hora, revise la cuenta del canal en Channels.`,
      },
      channelsLine: (text: string, level: string) => `Datos de la competencia: ${text} — ${level}`,
      nothing: 'Ninguna oferta le espera',
      attention: (n: number) => (n === 1 ? '1 oferta le espera' : `${n} ofertas le esperan`),
      accountShadow: 'Modo sombra · no se envía nada',
      dataAge: (age: string) => `datos · hace ${age}`,
      unreadShort: (n: number) => `${n} ${n === 1 ? 'oferta' : 'ofertas'} aún sin leer`,
      showAll: 'Mostrar el estado del espacio de trabajo', hideAll: 'Ocultar el estado del espacio de trabajo',
      reasonNames: { NO_UNIT_COST: 'sin costo unitario o comisiones', AUTOMATED_PRICING: 'Amazon Automate Pricing activado', CHANNEL_BOUNDS: 'límites de precio de Amazon desconocidos', NOT_BUYABLE: 'no disponible para la compra', TURNED_OFF: 'desactivada', BELOW_BREAK_EVEN: 'por debajo del punto de equilibrio' },
    },
    rules: {
      CHANNEL_HALTED: 'Sitio no suspendido', STRUCTURE: 'Estructura de los datos de la competencia: importes, moneda, base de precio', FRESHNESS: 'Actualidad y orden',
      CHANNEL_MASS_SHIFT: 'Cambio masivo de precios en el sitio', UNIT_SCALE: 'Error en el punto decimal (exactamente ×100 o ×0.01)',
      COST_ANCHOR: 'Referencia 1: costo unitario', INTERNAL_ANCHOR: 'Referencia 2: coherencia de los datos de la competencia', CROSS_CHANNEL_ANCHOR: 'Referencia 3: mismo EAN en otro canal', HISTORY_ANCHOR: 'Referencia 4: historial de precios',
    },
    gateChecks: {
      PRICE_STOP: 'Precios no detenidos por una persona', SCOPE: 'Oferta activa y con precios automáticos', CHANNEL_DISTRUST: 'El canal aplica nuestros precios tal como se envían', CHANNEL_HALT: 'Sitio no suspendido para precios basados en la competencia',
      INTENT: 'Propuesta válida y vigente', BOUNDS_RESOLVED: 'Precio mínimo y máximo definidos', MARGIN_FLOOR: 'Piso de margen calculado',
      CURRENT_WITHIN_BOUNDS: 'Precio actual dentro de los límites', LOWER_BOUND: 'No por debajo del piso', UPPER_BOUND: 'No por encima del techo', STEP: 'Paso dentro del límite',
      RATE: 'Frecuencia de cambios dentro del límite', FINAL_RECHECK: 'Revisión final de límites',
    },
    triggers: {
      COMPETITOR_CHANGE: 'cambiaron los datos de la competencia', COST_CHANGE: 'cambió el costo', STOCK_CHANGE: 'cambió el inventario', SCHEDULE: 'revisión programada', MANUAL: 'iniciado manualmente',
      DIVERGENCE_REASSERT: 'restablecer el precio tras una discrepancia',
    },
    sources: {
      KAUFLAND_BUYBOX: 'Kaufland, Buy Box', KAUFLAND_BUY_BOX_CHANGED: 'Kaufland, cambio de la Buy Box', KAUFLAND_COMPETITORS_COMPARER: 'Kaufland, comparador de competidores (conciliación)',
      AMAZON_ANY_OFFER_CHANGED: 'Amazon, cambio de precio de la competencia', AMAZON_COMPETITIVE_SUMMARY: 'Amazon, resumen competitivo',
      // шаг 93: опрос Buy Box Walmart (Р-215) — словами, как у Kaufland; код источника на экран не выходит
      WALMART_BUY_BOX: 'Walmart, Buy Box',
    },
    sourceDelivery: {
      NOTIFICATION: 'aviso del canal', POLLING: 'sondeo (nuestra consulta al canal)', REPORT: 'informe del canal',
      SIMULATOR: 'simulador (datos de demostración, no leídos del canal)',
      line: (what: string, how: string) => `${what} · ${how}`,
    },
    /** Шаг 97 [Р-218…Р-221]: страница Competition предложения — не пункт меню, ссылка из Offers */
    // Шаг 171 (#34, ярус 2): Daily Overview — четыре вопроса из сохранённого, без генерации текста
    overview: {
      // Шаг R2 (трек R, эталон Overview): заголовок с периодом и визитом, четыре карточки-KPI, «Needs you», «Worth knowing», «What changed and why»
      periods: { today: 'Hoy', '24h': '24 horas', '7d': '7 días' }, periodLabel: 'Período',
      windowFrom: (label: string, when: string) => `${label} · desde ${when}`,
      visit: (n: number) => `desde su última visita: ${n} ${n === 1 ? 'decisión nueva' : 'decisiones nuevas'}`,
      kpi: {
        checks: 'Revisiones de precio', checksNote: 'cada revisión que hizo el sistema, repeticiones incluidas',
        held: 'Habría cambiado', heldNote: 'precios · no enviados, modo sombra',
        sent: 'Precios enviados', sentNote: 'aplicados en su tienda',
        floor: 'Su precio mínimo bloqueó', floorValue: (n: number, value: string) => `${value} ${n === 1 ? 'rebaja' : 'rebajas'}`,
        floorNote: (offers: number, amounts: string) => `en ${offers} ${offers === 1 ? 'oferta' : 'ofertas'} · ${amounts} de diferencia total, no es ganancia`, floorNone: 'ninguna rebaja llegó a su precio mínimo',
        stops: 'Paradas activas', stopsNone: 'los precios funcionan con normalidad', stopsSome: 'ver qué está detenido',
      },
      needsTitle: 'Requiere su atención', needsEmpty: 'Ahora mismo nada requiere su atención.', worthTitle: 'Conviene saber',
      buttons: { addCost: 'Agregar costo', review: 'Revisar', reviewPrices: 'Revisar precios', answer: 'Responder', connect: 'Conectar', view: 'Ver' },
      goLive: (n: number) => `Pasar a en vivo: ${n === 1 ? 'queda 1 paso' : `quedan ${n} pasos`}, de nuestra parte`,
      changedTitle: 'Qué cambió y por qué',
      chartTitle: 'Revisiones de precio por día',
      chartNote: 'Las barras cuentan las revisiones por el día de su decisión. La tarjeta «Revisiones de precio» también cuenta las repeticiones aún en curso, así que puede ser mayor.',
      riskTitle: 'Propuestas riesgosas o datos desactualizados', riskNone: 'ninguno',
      changedShadow: (period: string) => `Decisiones ${period}, por causa: calculadas en modo sombra; no se envió nada a su tienda.`,
      changedLive: (period: string) => `Decisiones ${period}, por causa.`,
      counted: (decisions: number, offers: number) => `${decisions} ${decisions === 1 ? 'decisión' : 'decisiones'} en ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}`,
      floorHoldsNote: 'Revisiones de precio en las que su piso fijó o mantuvo el precio, subidas al piso incluidas; «Su precio mínimo bloqueó» cuenta cada rebaja bloqueada una vez, aunque haya durado varias revisiones.',
      causes: { STOPS: 'Paradas y pausas', DATA_QUALITY: 'Calidad de los datos', FLOOR_HOLDS: 'Decidido por su piso', STRATEGY_CHANGE: 'Cambio de estrategia', COST_CHANGE: 'Costo unitario y comisiones', COMPETITORS: 'Competencia', OTHER: 'Revisiones programadas y otras' },
      noChanges: (period: string) => `No se registró ninguna decisión ${period}.`,
      risk: {
        dangerous: (n: number) => `${n === 1 ? '1 propuesta peligrosa fue detenida' : `${n} propuestas peligrosas fueron detenidas`} por sus límites (más del 10 % más allá de un límite)`,
        stale: (text: string) => `Los datos de la competencia están desactualizados: ${text}`,
      },
      money: {
        CLEARANCE: (n: number) => `${n === 1 ? '1 oferta está' : `${n} ofertas están`} en liquidación: venta por debajo del punto de equilibrio a propósito`,
        BELOW_BREAK_EVEN: (n: number) => `${n === 1 ? '1 oferta tiene' : `${n} ofertas tienen`} un precio por debajo del punto de equilibrio`,
      },
    },
    // Шаг 170 (#35): чеклист готовности к бою — «нельзя» (перевод откажет) и «не стоит» (советуем), у каждого пункта — своя выборка
    readiness: {
      title: '¿Listo para enviar precios?',
      headline: {
        blocks: (n: number) => (n === 1 ? 'Una cosa impide enviar precios en esta cuenta.' : `${n} cosas impiden enviar precios en esta cuenta.`),
        advice: (n: number) => (n === 1 ? 'Nada impide enviar precios; conviene corregir una cosa antes.' : `Nada impide enviar precios; conviene corregir ${n} cosas antes.`),
        ready: 'Nada impide enviar precios y no hay nada que corregir antes.',
      },
      badge: { blocks: 'Todavía no', advice: 'Listo, con consejos', ready: 'Listo' },
      switchBlocked: 'No disponible: el cambio se rechazaría; vea «Impide el cambio» arriba.',
      blocksTitle: 'Impide el cambio', adviceTitle: 'Conviene corregir antes: el cambio no lo espera',
      fine: (list: string) => `Revisado y correcto: ${list}.`,
      storefrontCount: (storefront: string, n: number) => `${storefront}: ${n}`,
      checks: { NO_ACCESS: 'acceso al canal', PROPERTY_UNKNOWN: 'lo que sabemos de la tienda', BOUNDS_UNREAD: 'límites de precio de Amazon de las ofertas activadas', OFFERS_OFF: 'todas las ofertas están activadas',
        NO_UNIT_COST: 'costo unitario y comisiones', NO_STRATEGY: 'estrategias', NO_BOUNDS: 'precios mínimos y máximos', AUTOMATED_PRICING: 'sin Amazon Automate Pricing', OTHER_TOOL: 'ninguna otra herramienta cambia precios', STALE_DATA: 'los datos de la competencia están al día' },
      items: {
        liveWritesForbidden: 'Este entorno nunca envía precios a un canal; el modo sombra sigue funcionando aquí.',
        revoked: 'Se revocó el acceso al canal: vuelva a conectarlo.',
        noAccess: 'Aún no tenemos acceso al canal: termine de conectarlo.',
        unknownProperty: {
          DAY_BOUNDARY: (storefront: string) => `Estamos confirmando cómo ${storefront} asigna días a su historial de precios, normalmente justo después de su primera semana en modo sombra; no tiene que hacer nada.`,
          PRICE_TAX_BASIS: (storefront: string) => `Estamos confirmando si los precios de ${storefront} incluyen impuestos; no tiene que hacer nada.`,
          QUANTITY_SCOPE: (storefront: string) => `Estamos confirmando si una cifra de stock en ${storefront} cubre una tienda o toda la región; no tiene que hacer nada.`,
          other: (storefront: string) => `Estamos confirmando un detalle de ${storefront}; no tiene que hacer nada.`,
        },
        boundsUnread: (n: number) => `${n === 1 ? '1 oferta activada tiene' : `${n} ofertas activadas tienen`} límites de precio mín./máx. de Amazon que no podemos leer: desactive su precio automático o quite los límites en Seller Central.`,
        offersOff: (n: number, total: number) => `${n} de ${total} ofertas están desactivadas: la prueba no les calcula precio.`,
        noUnitCost: (n: number) => `${n === 1 ? '1 oferta no tiene' : `${n} ofertas no tienen`} costo unitario o comisiones: no se pueden activar.`,
        noStrategy: (n: number) => `${n === 1 ? '1 oferta no tiene' : `${n} ofertas no tienen`} estrategia.`,
        noBounds: (n: number) => `${n === 1 ? '1 oferta no tiene' : `${n} ofertas no tienen`} precio mínimo o máximo.`,
        automatedPricing: (n: number) => `${n === 1 ? '1 oferta tiene' : `${n} ofertas tienen`} Amazon Automate Pricing activado: no les calculamos precio.`,
        otherTool: 'Nos indicó que otra herramienta también cambia precios en este canal: dos herramientas de precios en un canal trabajan una contra otra.',
        otherToolUnanswered: 'Indíquenos si otra herramienta actualiza existencias o precios en este canal.',
        staleData: (text: string) => `Los datos de la competencia están desactualizados: ${text}.`,
      },
    },
    // Шаг 169 (#36): «Why didn't my price change?» — только из сохранённых причин решений
    unchanged: {
      title: '¿Por qué no cambió mi precio?', link: '¿Por qué no cambió mi precio?',
      subtitle: 'A partir de las decisiones guardadas para esta oferta: no se adivina nada a posteriori.',
      lead: {
        UNCHANGED: (period: string) => `El precio no cambió; la última decisión ${period}:`,
        CHANGED: (period: string) => `La última decisión ${period} fijó un precio nuevo:`,
      },
      none: (period: string) => `Ninguna revisión de precio ${period}.`,
      noneWhen: 'Omitimos una oferta mientras su precio automático está desactivado, los precios están detenidos o sus límites no se pueden calcular.',
      noneDetails: 'Una revisión se ejecuta cuando llegan nuevos datos de la competencia, en el recálculo programado (al menos una vez al día) o cuando cambian el costo unitario, las comisiones o los límites de la oferta.', noneDetailsTitle: 'Qué inicia una revisión de precio',
      since: (when: string) => `Desde ${when}`,
      sinceAtLeast: (when: string) => `Al menos desde ${when}: aquí no se muestra ninguna decisión anterior`,
      lastChange: (price: string, when: string) => `Último cambio de precio en este periodo: ${price}, ${when}`,
      evidence: 'Ver «Por qué este precio»', history: 'Decisiones de esta oferta en este periodo', openReceipt: 'Abrir «Por qué este precio»',
      pickOffer: 'Para preguntar por qué no cambió el precio de una oferta, elija la oferta en el filtro de arriba.',
    },
    competition: {
      pageTitle: 'Competencia', back: '← Ofertas', link: 'Competencia →', subtitle: 'Quién tiene la Buy Box, dónde está su oferta y por qué.',
      missingTitle: 'Oferta no encontrada', missingText: 'Este enlace no lleva a una oferta de este espacio de trabajo.',
      noCompetitorData: (channel: string) => `${channel} no nos da ofertas de la competencia, así que aquí no hay nada que comparar; lo mismo ocurre en la vista previa de estrategias.`,
      noSnapshot: 'Todavía no se han leído datos de la competencia para esta oferta. Aparecerán con la primera lectura.',
      nowTitle: 'Ahora mismo', observed: 'Visto', offersTitle: 'Ofertas de la competencia',
      holderSelf: 'Usted tiene la Buy Box', holderOther: (seller: string) => `${seller} tiene la Buy Box`, holderNone: 'Nadie tiene la Buy Box en este momento',
      holderUnknown: (channel: string) => `Titular de la Buy Box desconocido en ${channel} (por ahora)`, holderUnknownWhy: 'El canal da el precio de la Buy Box, pero no quién la tiene.',
      buyBoxPrice: (amount: string) => `Precio de la Buy Box con envío: ${amount}`,
      buyBoxPriceNoShipping: (amount: string) => `Precio de la Buy Box: ${amount} (envío sin indicar)`,
      columns: { seller: 'Vendedor', landed: 'Precio con envío', shipping: 'Envío', fulfilment: 'Enviado por', rating: 'Calificación', buyBox: 'Buy Box', price: 'Precio' },
      // Шаг 96.2 [Р-146]: колонка из одного значения — фразой подписи, а не колонкой
      uniform: (column: string, value: string) => `${column}: ${value}, en todas las ofertas de la lista.`,
      noShipping: 'El canal no indicó el envío de algunas de estas ofertas: sus precios no incluyen envío.',
      you: 'Usted', unnamedSeller: 'vendedor sin nombre', buyBoxBadge: 'Buy Box', sellerPage: (seller: string) => `${seller} — abrir la página del vendedor en una pestaña nueva`, notNamed: 'sin nombre',
      fulfilment: { channel: (channel: string) => channel === 'Amazon' ? 'Amazon (FBA)' : channel, merchant: 'Vendedor' },
      rating: (pct: string, count: number) => `${pct} de ${count}`,
      position: (rank: number, total: number) => `Su oferta está en el puesto ${rank} de ${total} por precio con envío`,
      notListed: 'Su oferta no está entre las ofertas que mostró el canal',
      gapAbove: (amount: string) => `${amount} por encima del ganador de la Buy Box, con envío`, gapNone: 'Igual o por debajo del precio con envío del ganador',
      // Шаг 109 [Р-234]: купон — рядом с базовой ценой; стратегии считают по базовой
      withCoupon: (price: string) => `(${price} con cupón)`,
      // Шаг 109 [Р-234, Р-235]: последняя сводка конкурентов канала — Buy Box по группам покупателей и купоны, со своим моментом
      summary: {
        title: (channel: string) => `Resumen de la competencia de ${channel}`, observed: 'A fecha de',
        segmentsTitle: 'Buy Box según las visitas de clientes', viewsOf: (pct: string) => `${pct} de las visitas`,
        group: { PRIME: 'clientes Prime', NON_PRIME: 'clientes sin Prime', DEFAULT: 'estado Prime desconocido', OTHER: 'otros clientes' },
        majority: (seller: string, pct: string) => `${seller} tiene la mayoría de las visitas (${pct}) y cuenta como titular de la Buy Box en su participación.`,
        majoritySelf: (pct: string) => `Usted tiene la mayoría de las visitas (${pct}), y eso cuenta como suyo en su participación.`,
        noMajority: 'Ningún vendedor tiene más de la mitad de las visitas, así que esta lectura no cuenta en su participación.',
        couponsTitle: 'Cupones',
        couponNote: 'Los precios se deciden sobre el precio base: el cupón se aplica al pagar y no todos los clientes lo ven.',
        // Шаг 109.1 [Р-71]: суммы предложений не в валюте витрины не печатаются — строка называет валюту, если она одна
        hiddenOffers: (n: number, currency: string | null) => `${n} ${n === 1 ? 'oferta' : 'ofertas'} en ${currency ?? 'otras monedas'} no se ${n === 1 ? 'muestra' : 'muestran'}`,
        note: (channel: string) => `${channel} indica en este resumen la oferta de la Buy Box para cada grupo de clientes. El vendedor con más de la mitad de las visitas cuenta como titular de la Buy Box, y los precios se deciden con este resumen.`,
      },
      share: {
        title: 'Participación en la Buy Box', caption: 'Por lecturas de datos de la competencia, no por ventas: cada lectura cuenta hasta la siguiente, como máximo 24 horas.',
        of: 'del tiempo en que se conocía el titular de la Buy Box: suyo ÷ (suyo + otro vendedor + nadie).', coverage: (pct: string) => `Las lecturas cubren el ${pct} del período.`,
        noData: 'No hay lecturas con titular conocido en este período.',
        unknown: (channel: string) => `No se cuenta: ${channel} no indica el titular de la Buy Box.`,
        limit: 'La participación en la Buy Box se conserva durante los últimos 45 días.',
      },
      why: {
        title: 'Por qué no tiene la Buy Box',
        priceGap: (amount: string) => `Su precio con envío es ${amount} más alto que el del ganador.`,
        priceNotTheReason: 'El precio no es el motivo: usted está igual o por debajo del precio con envío del ganador.',
        fulfilment: (channel: string) => `El envío del ganador lo gestiona ${channel === 'Amazon' ? 'Amazon (FBA)' : channel}; el suyo, no.`,
        rating: (winner: string, own: string) => `La calificación de vendedor del ganador es ${winner}; la suya es ${own}.`,
        floor: (floor: string) => `Lo que impide bajar más es su piso de ${floor}, no el motor.`,
        footnote: 'La Buy Box no se decide solo por el precio; la parte del precio ya la ajusta el motor dentro de sus límites.',
      },
    },
    trace: {
      // Шаг 102 [Р-227]: квитанция в режиме распродажи называет, кто включил, когда и зачем
      clearanceBy: (who: string, when: string, note: string) => `Activado por ${who}, ${when}, nota: “${note}”`, clearancePill: 'Liquidación',
      // Шаг 97 [Р-218]: таблица конкурентов в шаге снимка и «кто подвинул цену»
      competitors: {
        title: 'Competidores en ese momento', you: 'Usted', unnamedSeller: 'vendedor sin nombre',
        filterHead: (competeWith: string, considered: number, total: number) => `Competir con: ${competeWith} — ${considered === 1 ? 'se consideró' : 'se consideraron'} ${considered} de ${total} ${total === 1 ? 'oferta' : 'ofertas'}`,
        filterUnknown: (n: number) => `${n} ${n === 1 ? 'excluida' : 'excluidas'}: logística desconocida`,
        excluded: { FILTER: 'excluida por su filtro', UNKNOWN: 'logística desconocida — excluida' },
        trigger: (seller: string, from: string, to: string) => `Lo provocó ${seller}: ${from} → ${to}`,
        triggerAppeared: (seller: string, price: string) => `Lo provocó ${seller}: apareció con ${price}`,
        triggerGone: (seller: string, price: string) => `Lo provocó ${seller}: salió de la lista (estaba en ${price})`,
        noTrigger: 'Ningún competidor se movió desde la lectura anterior, o esta fue la primera.',
        chip: {
          DOWN: (seller: string, price: string) => `${seller} ↓ ${price}`, UP: (seller: string, price: string) => `${seller} ↑ ${price}`,
          APPEARED: (seller: string, price: string) => `${seller} nuevo ${price}`, GONE: (seller: string, price: string) => `${seller} salió ${price}`,
        },
        moved: { UP: 'subió', DOWN: 'bajó', APPEARED: 'nuevo', GONE: 'salió' },
        was: (from: string, to: string) => `${from} → ${to}`,
        kept: (until: string | null) => `Los detalles de la competencia se conservan 30 días con esta decisión; los datos completos de la competencia se guardan 18 meses${until ? `, hasta ${until}` : ''}, el máximo que podemos guardar datos del canal.`,
        expired: (until: string | null) => `Los detalles de la competencia ya no se conservan: se guardan 30 días con cada decisión. Los datos completos de la competencia se guardan 18 meses${until ? `, hasta ${until}` : ''}.`,
      },
      missingTitle: 'Decisión no encontrada', missingText: 'Este enlace no lleva a una decisión de precio de este espacio de trabajo. La lista muestra cada decisión con su explicación.', pageTitle: 'Por qué este precio', back: '← Cambios de precio', noDecisions: 'Todavía no hay decisiones de precio. Aparecen cuando los precios automáticos o el modo sombra funcionan para una oferta.',
      columns: { when: 'Cuándo', unit: 'Oferta', outcome: 'Resultado', price: 'Precio', reason: 'Motivo' }, why: 'Por qué este precio',
      // Шаг 139 (BUG-02): «назад» квитанции называет экран, с которого её открыли
      backTo: (screen: string) => `← ${screen}`,
      meta: (unit: string, _id: string, when: string) => `${unit} · ${when}`,
      dangerousBadge: 'cambio peligroso', limitNote: (text: string) => `No se puede explicar más: ${text}`,
      status: { OK: 'superado', STOP: 'detenido', WARN: 'con observaciones', SKIPPED: 'no necesario', UNKNOWN: 'sin datos', SHADOW: 'retenido · sombra' },
      marks: { PASS: '✓ superado', FAIL: '✗ fallido', SKIPPED: '– omitido', NOT_RUN: '· no revisado', INFO: '•' },
      titles: { SNAPSHOT: 'Datos de la competencia', SANITY: 'Revisión de datos', ANCHORS: 'Comprobaciones de coherencia', STRATEGY: 'Estrategia', GATE: 'Controles de seguridad', WRITE_SHADOW: 'No enviado (modo sombra)', WRITE: 'Envío a su tienda', CHANNEL: 'Confirmación del canal' },
      // Шаг 116 [Р-241]: повторы не пишутся строками журнала: строка называет их число
      checkedSince: (n: number, when: string) => `Mismo estado en ${n} ${n === 1 ? 'comprobación más' : 'comprobaciones más'}, la última: ${when}`,
      checkedBefore: (n: number) => `Tras ${n} ${n === 1 ? 'comprobación' : 'comprobaciones'} sin cambio de estado`,
      noOpNotExplained: 'No se conserva para decisiones que no cambiaron el precio',
      // Шаг 153 (#29): следующие станции того же решения — коротко, полная фраза — у первой
      notKept: 'No se conserva',
      noExplanation: 'No hay explicación guardada para esta decisión',
      snapshotNotUsed: 'La estrategia no usa datos de la competencia',
      snapshotSummary: (source: string, observed: string) => `${source}, observado ${observed}`,
      // шаг 93: источник без слов в словаре — общими словами, а не кодом
      sourceUnnamed: 'Datos de la competencia del canal',
      source: 'Fuente', observed: 'Observado', readingAge: 'Antigüedad al decidir', ageValue: (min: number) => (min < 1 ? 'menos de un minuto' : `${min} min`),
      ageQuiet: (min: number) => `${min} min: más de 15 minutos; una lectura así solo sirve para un paso de subida mientras la Buy Box es suya`,
      refExpired: 'referencia vencida',
      sanityMissing: 'El resultado de la revisión de datos no se guardó con los datos de la competencia',
      warning: 'Advertencia',
      sanityTitle: (_ruleset: string) => 'Revisión de datos',
      sanityAccepted: (checks: number, warnings: number) => `Datos de la competencia aceptados: ${checks} reglas revisadas${warnings ? `, ${warnings} advertencias` : ''}`,
      anchorNotRun: 'no revisado: la revisión se detuvo antes', anchorPassed: 'superado',
      assignedHow: 'Cómo se asignó', assignedByDefault: (account: string, who: string, when: string) => `Por la regla predeterminada de ${account}, definida por ${who}, ${when}`,
      someone: 'un miembro de este espacio de trabajo', someAccount: 'una cuenta del canal',
      anchorsUsed: (list: string) => `Usadas: ${list}`, noAnchor: 'No se usó ninguna referencia',
      proposed: (price: string, change: string | null, text: string) => `Propuesto ${price}${change ? ` (${change})` : ''}: ${text}`,
      keep: (text: string) => `Mantener el precio: ${text}`,
      strategy: 'Estrategia', trigger: 'Desencadenante', before: 'Precio anterior', boundsAtStrategy: 'Límites al calcular', step: 'Paso del cálculo', notRun: 'no revisado: se decidió antes',
      gateOrderUnknown: 'No se conoce el orden de las revisiones finales del precio de esta decisión',
      floor: 'Piso', ceiling: 'Techo', minMargin: 'Margen mínimo', fx: 'Tipo de cambio del costo', deviation: 'Distancia al límite',
      deviationValue: (pct: string, dangerous: boolean) => `${pct} más allá del límite — ${dangerous ? 'rechazado, un cambio peligroso (más de un 10%)' : 'rechazado; el precio no cambió'}`,
      // Шаг 137 (INV-03): в распродаже нижнюю границу заменяет пол распродажи
      boundsInClearance: (range: string, floor: string) => `${range}; en modo liquidación el piso de liquidación ${floor} sustituye al límite inferior`,
      priceStop: 'Detención de precios', priceStopValue: (scope: string, when: string) => `${scope} desde ${when}`,
      channelHalt: 'Suspensión del sitio', channelHaltValue: (when: string) => `desde ${when}`,
      headlineApplied: (price: string) => `Se fijó el precio ${price} y el canal lo aplicó`,
      headlineApproved: (price: string, status: string) => `Se aprobó el precio ${price}; envío a su tienda: ${status}`,
      headlineNoWrite: (price: string) => `Se aprobó el precio ${price}, pero no se creó ninguna actualización para su tienda`,
      // Шаг 147 (#24): краткий вид квитанции и блок доказательств
      // Шаг R4 (трек R): «What decided it», заголовок станций, пометка решающей станции и счёт проверок
      decidedTitle: 'Qué lo decidió', decidingStep: 'paso decisivo', stepsTitle: (n: number) => `Cómo se decidió el precio · ${n} pasos`,
      tally: (passed: number, total: number, skipped: number, failed: number) => `${passed} de ${total} superados${failed ? `, ${failed} fallidos` : ''}${skipped ? `, ${skipped} omitidos` : ''}`,
      headlineNoChange: (text: string) => `El precio se mantuvo: ${text}`,
      // Шаг 214 (D-10): у цены, удержанной тенью, шапка квитанции — «было → стало (изменение) · Not sent (shadow mode)»
      verdictShadow: 'No enviado · modo sombra',
      headlineShadowProposed: (held: string | null, store: string | null) => `Ya propuesto ${held ?? 'antes'}, retenido en modo sombra; ${store ? `el precio de su tienda sigue en ${store}` : 'el precio de su tienda no cambió'}`,
      shadowStore: (price: string) => `El precio de su tienda sigue en ${price}.`, shadowStoreUnknown: 'El precio de su tienda no cambió.',
      nothingSent: 'No se envió nada al canal', noReply: 'No se espera respuesta', replyNotShown: 'La respuesta ya no se muestra aquí', writeMissing: 'El precio se aprobó; su actualización ya no se muestra aquí: las actualizaciones terminadas permanecen en esta pantalla alrededor de un día',
      writeDetail: (status: string, sent: string | null) => `${status}${sent ? `; enviado ${sent}` : ''}`,
      writeMeta: (version: number, attempts: number) => `versión ${version} · ${attempts} ${attempts === 1 ? 'intento' : 'intentos'}`,
      endReason: 'Terminó porque', divergence: 'Discrepancia',
      channelBoundsHeld: { label: 'Límites de precio de Amazon', text: (when: string) => `Esta oferta tiene en Amazon un precio mínimo y uno máximo (visto ${when}) cuyos valores no pudimos leer: este precio se retiene y no se envía, también en vivo, no solo en sombra.` },
      channelApplied: (price: string, when: string) => `El canal aplicó ${price} (aceptado ${when})`,
      channelAccepted: (price: string, when: string) => `El canal aceptó ${price} ${when}; aplicación aún no confirmada`,
      channelWaiting: (when: string) => `Sin respuesta del canal desde ${when}`,
      channelNotApplied: 'El canal aceptó la actualización, pero el precio no se aplicó',
      channelNotConfirmed: (status: string) => `Sin confirmación del canal: ${status}`,
    },
    rejected: {
      pageTitle: 'Cambios detenidos',
      headline: (adjusted: number, rejected: number, dangerous: number) => `Sus límites ajustaron ${adjusted} ${adjusted === 1 ? 'precio' : 'precios'} al límite y rechazaron ${rejected} ${rejected === 1 ? 'propuesta' : 'propuestas'}${dangerous > 0 ? `, ${dangerous} de ellas peligrosas` : ''}`,
      summary: (s: { dangerous: number; adjusted: number; rejected: number; unresolvable: number; limiterHolds: number; stops: number; inputRejects: number; halts: number }) =>
        `Ajustados al límite: ${s.adjusted} · rechazados: ${s.rejected} (peligrosos, más de un 10% más allá de un límite: ${s.dangerous}) · límite no calculable: ${s.unresolvable} · límites de paso y frecuencia: ${s.limiterHolds} · detenidos por una persona: ${s.stops} · datos de la competencia rechazados: ${s.inputRejects} · suspensiones de sitios: ${s.halts}`,
      // Шаг 68 (K10): пустой экран объясняет, что значит пустота и когда здесь что-то появится
      none: 'En los últimos 7 días no se ajustó, rechazó ni bloqueó nada. Cada vez que un límite, una persona o la comprobación de datos ajusta, rechaza o bloquea un precio, aparece aquí con el motivo.',
      kinds: { GATE: 'Controles de seguridad', STRATEGY_CAP: 'Estrategia ajustada a un límite', WRITE_RECHECK: 'Revisión al enviar', STOP: 'Detenido por una persona', INPUT: 'Revisión de datos', HALT: 'Suspensión del sitio' },
      dangerousMark: 'peligroso',
      // Шаг 96.2: одна пилюля состояния, одна история цены, короткая причина с чипом «×N · период», счётчики чипами, фильтр по причине
      stateColumn: 'Estado', historyColumn: 'Precio', historyLegend: 'antes → deseado → fijado',
      stats: { dangerous: 'Peligrosos', adjusted: 'Ajustados al límite', rejected: 'Rechazados', unresolvable: 'Límite no calculable', floorAboveCeiling: 'Piso por encima del techo', limiterHolds: 'Límites de paso y frecuencia', stops: 'Detenidos por una persona', inputRejects: 'Datos de la competencia rechazados', halts: 'Suspensiones de sitios' },
      statsLabel: 'Decisiones de este período, por categoría',
      filters: { label: 'Mostrar solo un motivo', clear: 'Mostrar todos los motivos' },
      repeat: (n: number, period: string) => `×${n} · ${period}`,
      // решение владельца по G2: одно значение у всех строк страницы — фразой в подписи таблицы, а не колонкой
      uniformState: 'Todas las filas de abajo:', uniformReason: (category: string) => `Motivo de todas las filas de abajo: ${category}`, eachRepeat: (chip: string) => `${chip} cada una`,
      columns: { when: 'Cuándo', where: 'Dónde', kind: 'Detenido por', proposed: 'Propuesto', before: 'Antes', change: 'Cambio', limit: 'Límite', deviation: 'Más allá del límite', reason: 'Motivo' },
      path: 'Por qué este precio',
      limitMin: (amount: string) => `su precio mínimo ${amount}`, limitFloor: (amount: string) => `piso de margen ${amount}`, limitClearance: (amount: string) => `piso de liquidación ${amount}`, limitMax: (amount: string) => `su precio máximo ${amount}`,
      productRef: (marketplace: string, ref: string) => `${marketplace} · producto ${ref}`,
    },
    // Шаг 94: почему кнопка формы недоступна — подсказкой при наведении и строкой под рядом кнопок
    forms: {
      why: {
        name: 'Primero ingrese un nombre.',
        source: 'Primero elija una fuente.',
        file: 'Primero elija un archivo.',
        jobRunning: 'Espere a que termine la operación en curso.',
        confirmSideEffect: 'Primero confirme el efecto secundario de este canal.',
        selectOffers: 'Primero seleccione al menos una oferta.',
        previewFirst: 'Primero muestre la vista previa: al guardar se aplica exactamente lo que mostró la vista previa.',
        storefront: 'Primero elija al menos un sitio.',
        typeName: 'Primero escriba exactamente el identificador que se muestra arriba.',
        chooseOther: 'Primero elija otra estrategia.',
        period: 'Primero ingrese ambas fechas.',
        note: (min: number) => `Primero ingrese una nota de al menos ${min} caracteres.`,
      },
    },
    offerPicker: {
      search: 'Buscar una oferta (SKU, EAN, nombre)', choose: 'Oferta',
      found: (n: number) => `${n} ${n === 1 ? 'oferta encontrada' : 'ofertas encontradas'}`,
      /** Шаг 84.1: счётчик — о предложениях в выпадающем списке, а не о записях ленты рядом: слово «offers» говорит это прямо */
      narrow: (shown: number, total: number) => `${shown} de ${total} ofertas en la lista: afine la búsqueda`,
    },
    bounds: {
      /** Шаг 96 (В20): со страницы предложения — в правку границ с этим предложением */
      changeFloor: 'Cambiar este piso',
      feeUsed: 'el piso se calcula con esta (la estimación más alta)',
      feeEstimate: (source: string, rate: string, fixed: string, scheduleVersion: string | null) => `${source}: ${rate} + ${fixed}${scheduleVersion ? ` (${scheduleVersion})` : ''}`,
      indexColumns: { offer: 'Oferta', min: 'Precio mínimo', max: 'Precio máximo', floor: 'Piso' }, missingTitle: 'Oferta no encontrada', missingText: 'Este enlace no lleva a una oferta de este espacio de trabajo. La lista muestra los límites de cada oferta.', pageTitle: 'Límites y piso de precio', back: '← Costos y pisos',
      minPrice: 'Precio mínimo', maxPrice: 'Precio máximo', minMargin: 'Margen mínimo', marginNotSet: 'sin definir: el piso es al menos el punto de equilibrio en cuanto declare el costo unitario',
      marginAtLeast: (pct: string) => `margen de al menos ${pct}`, marginSuspended: 'no se aplica mientras la liquidación está activa', effectiveFloor: 'Piso vigente', costAndFees: 'Costo y comisiones',
      columns: { part: 'Componente', amount: (currency: string) => `Importe, ${currency}`, formula: 'Cómo se calcula' },
      exactMargin: (text: string) => `Margen exacto: ${text}.`, balance: (ok: boolean): string => (ok ? 'Impuesto, comisiones, costo y margen suman el precio al centavo.' : 'Impuesto, comisiones, costo y margen NO suman el precio: error de cálculo.'),
      // Шаг 149 (#27): сверху — главное; расчёт пола — панелью
      glance: 'De un vistazo', calculation: 'Cómo se calcula el piso',
      calculator: 'Compárelo con la calculadora de comisiones del canal',
      fxText: (rate: string, quote: string, date: string, from: string, to: string, up: boolean) => `1 EUR = ${rate} ${quote} (tipo de cambio del BCE, ${date}): ${from} → ${to}, redondeado ${up ? 'hacia arriba' : 'al centavo más cercano'}`,
      noPrice: 'sin precio', price: 'Precio en el sitio', priceGross: 'bruto, IVA incluido', priceNet: 'neto, impuesto sobre las ventas al pagar',
      vat: (pct: string) => `IVA ${pct}`, vatFormula: (price: string, factor: string) => `${price} − ${price} ÷ ${factor}`,
      salesTax: 'Impuesto sobre las ventas', salesTaxFormula: 'no forma parte del precio del sitio ni de los ingresos', net: 'Ingreso neto', netFormula: 'base del margen',
      fee: (pct: string) => `Comisión del canal ${pct}`, feeFormula: (price: string, pct: string, gross: boolean) => `${price} × ${pct} — del precio del sitio${gross ? ' con IVA incluido' : ''} (por verificar con la tarifa del canal)`,
      fixedFee: 'Comisión fija', fixedFeeFormula: 'por venta, según la tarifa del canal', cost: 'Costo unitario', costFormula: 'un solo importe por unidad',
      margin: 'Margen', marginFormula: (net: string, fee: string, fixed: string, cost: string) => `${net} − ${fee} − ${fixed} − ${cost}`,
      marginNotComputed: 'no calculable', marginOfNet: (pct: string) => `${pct} del ingreso neto`,
      roundingNote: 'Los importes se redondean al centavo (la mitad hacia arriba); el porcentaje de margen se calcula exactamente como en la revisión final del precio y se redondea hacia abajo',
      boundSource: (_ids: string) => 'su configuración', boundUnresolved: 'sin definir',
      marginUnavailable: (cause: string) => `no calculable: ${cause}; hasta entonces se rechaza cada precio`,
      floorNoMin: 'El precio mínimo no está definido: no se pueden activar los precios automáticos',
      floorFromMargin: (pct: string, min: string) => `margen mínimo de ${pct}: por encima de su precio mínimo de ${min}`, floorFromMin: 'de su precio mínimo',
      floorFromBreakEven: (min: string) => `punto de equilibrio: por encima de su precio mínimo de ${min}`,
      floorFromClearance: (min: string) => `piso de liquidación: reemplaza su precio mínimo de ${min} y el piso de margen mientras dure la liquidación`,
      frozen: (floor: string, max: string) => `Piso por encima del techo: precios congelados. Su piso de ${floor} está por encima de su precio máximo de ${max}: ningún precio cabe y no se envía ningún cambio de precio. Suba el precio máximo o active la liquidación.`,
      // Шаг 107 [Р-233]: рамки цены, заданные продавцом в самом канале (Amazon Min/Max на SKU), рядом с нашими
      channelBounds: {
        title: 'Límites de precio del canal',
        lead: 'El mínimo y el máximo definidos para esta oferta en el propio canal. Con un precio fuera de ellos, el canal desactiva la oferta.',
        min: 'Mínimo del canal', max: 'Máximo del canal', notSetSide: 'sin definir',
        notProvided: 'El canal no los proporciona.',
        notSet: (when: string) => `Ninguno definido en el canal (visto ${when}). El canal aún puede aplicar límites propios que no muestra.`,
        notRead: (when: string) => `Definidos en el canal (visto ${when}), pero sus valores no se leyeron. Las decisiones se calculan; los precios nuevos de esta oferta se retienen y no se envían hasta que se quiten los límites en Seller Central o se puedan leer sus valores.`,
        notReadLive: (when: string) => `Definidos en el canal (visto ${when}), pero sus valores no se leyeron. En una cuenta en vivo los precios automáticos de esta oferta no se pueden activar hasta que se quiten los límites en Seller Central o se puedan leer sus valores.`,
        seen: (when: string) => `Visto ${when}.`,
        withoutShipping: 'Sin envío: se comparan con su piso y su precio máximo, que tampoco incluyen el envío.',
        inside: 'Su piso y su precio máximo están dentro de los límites del canal.',
        belowMin: (floor: string, min: string) => `Por debajo del mínimo del propio canal: el canal desactivará esta oferta. Su piso de ${floor} está por debajo del mínimo del canal de ${min}; los precios inferiores a ${min} no se envían.`,
        belowMinClearance: (floor: string, min: string) => `Por debajo del mínimo del propio canal: el canal desactivará esta oferta. Su piso de liquidación de ${floor} está por debajo del mínimo del canal de ${min}; los precios inferiores a ${min} se envían, como usted confirmó al activar la liquidación.`,
        aboveMax: (max: string, channelMax: string) => `Por encima del máximo del propio canal: el canal desactivará esta oferta. Su precio máximo de ${max} está por encima del máximo del canal de ${channelMax}; los precios superiores a ${channelMax} no se envían.`,
      },
      // Шаг 187 (письмо Мердана 28.11, §5)
      costEntry: {
        title: 'Costo unitario y comisiones',
        intro: 'Escríbalos para esta oferta, sin hoja de cálculo. Cada guardado es una nueva versión del costo unitario y el piso se vuelve a calcular. Para muchas ofertas a la vez, use la importación en Costos y pisos.',
        unitCost: (currency: string) => `Costo unitario (${currency})`,
        feePercent: 'Comisión del canal (% del precio)',
        fixedFee: (currency: string) => `Comisión fija por venta (${currency})`,
        keepHint: 'Un campo vacío conserva su valor actual.',
        save: 'Guardar',
        saved: 'Guardado. El piso se calcula con los nuevos valores.',
        readOnly: 'Solo el propietario o un gerente pueden cambiar el costo unitario y las comisiones.',
        otherCurrency: (amount: string) => `El costo unitario actual es ${amount}. Escríbalo en la moneda de la oferta para reemplazarlo.`,
        why: { nothing: 'Escriba al menos un valor', invalid: 'Revise los importes: números con hasta dos decimales, la comisión por debajo del 100 %' },
        causes: {
          NOTHING_TO_SAVE: 'Nada que guardar: escriba al menos un valor.',
          AMOUNT_INVALID: 'Un importe no es válido: números con hasta dos decimales, la comisión por debajo del 100 %.',
          SCOPE_NOT_FOUND: 'No se encontró esta oferta.',
          CURRENCY_MISMATCH: 'Los importes van solo en la moneda de la oferta.',
          COST_REQUIRED: 'Escriba primero el costo unitario: una comisión sola no tiene a qué asociarse.',
          MFA_REQUIRED_WINDOW: 'Se cambiaron más de cinco ofertas en los últimos diez minutos: inicie sesión con autenticación de dos factores (2FA) para continuar.',
          FORBIDDEN: 'Su rol no puede cambiar el costo unitario ni las comisiones.',
        },
      },
      // Шаг 102 [Р-227]: режим распродажи на странице пола
      clearance: {
        title: 'Piso de liquidación — permitir vender por debajo del punto de equilibrio',
        intro: 'Para el inventario que quiere sacar. Mientras dure la liquidación, este piso reemplaza su precio mínimo y el piso de margen; el precio máximo, el límite de paso, la frecuencia de cambios y todas las verificaciones se mantienen.',
        breakEven: 'Punto de equilibrio', breakEvenUnknown: 'no se puede calcular: falta el costo unitario, la comisión o la tasa de IVA',
        floor: 'Piso de liquidación', floorHint: 'Un piso absoluto: el precio nunca baja de él mientras dure la liquidación.',
        lossPerUnit: 'Pérdida por unidad', noLoss: 'ninguna — en este piso cada venta aún cubre sus costos',
        maxLoss: 'Pérdida total máxima', stock: (pieces: number) => `con el inventario actual de ${pieces} ${pieces === 1 ? 'unidad' : 'unidades'}`, stockUnknown: 'inventario desconocido — solo se muestra la pérdida por unidad',
        ack: (breakEven: string) => `Entiendo: cada venta por debajo de ${breakEven} pierde dinero`,
        // Шаг 107 [Р-233]: пол распродажи ниже Min канала — предупреждение до галочки; цена всё равно уходит (решение владельца)
        channelMinWarning: (floor: string, min: string) => `El mínimo del propio canal para esta oferta es ${min}. Con un piso de liquidación de ${floor}, los precios inferiores a ${min} se envían igualmente, y con ellos el canal desactivará esta oferta.`,
        ackWithChannel: (breakEven: string, min: string) => `Entiendo: cada venta por debajo de ${breakEven} pierde dinero, y por debajo de ${min} el canal desactiva esta oferta`,
        note: 'Por qué', noteHint: 'Obligatorio — queda en el registro de auditoría con su nombre.', notePlaceholder: 'Liquidar el inventario de verano',
        endsAt: 'Terminar automáticamente', endsAtHint: 'Opcional — después de esta fecha el piso vuelve a ser el calculado.',
        enable: 'Activar la liquidación', addCosts: 'Agregar costo unitario y comisiones', mfaHint: 'Mueve el piso: requiere la autenticación de dos factores (2FA).', readOnly: 'Solo el propietario o un gerente puede activar la liquidación.',
        on: 'La liquidación está activa', onBy: (who: string, when: string) => `Activada por ${who}, ${when}`, onNote: (note: string) => `Nota: “${note}”`, onEnds: (when: string) => `Termina automáticamente ${when}`,
        disable: 'Desactivar la liquidación',
        returns: (floor: string, steps: number, minutes: number) => (steps === 0
          ? `El piso vuelve a ${floor} de inmediato; el precio ya está en él o por encima.`
          : `El piso vuelve a ${floor} de inmediato; el precio vuelve a él en unos ${steps} ${steps === 1 ? 'paso' : 'pasos'} (~${minutes} minutos).`),
        enabled: 'La liquidación está activa.', disabled: 'La liquidación está desactivada.',
        history: 'Registro de liquidación', columns: { when: 'Cuándo', what: 'Qué', who: 'Quién', note: 'Nota' }, system: 'automáticamente',
        actions: { ENABLE: (floor: string) => `Activada, piso de ${floor}`, DISABLE: 'Desactivada', EXPIRE: 'Terminó en su fecha' },
        causes: {
          ACK_REQUIRED: 'Marque la casilla: cada venta por debajo del punto de equilibrio pierde dinero.', NOTE_REQUIRED: 'Escriba por qué se liquida la oferta.',
          FLOOR_INVALID: 'El piso de liquidación debe ser mayor que cero y no superar su precio máximo.', CURRENCY_MISMATCH: 'El piso de liquidación debe estar en la moneda de la oferta.',
          ENDS_IN_PAST: 'La fecha de fin debe ser futura.', BREAK_EVEN_UNKNOWN: 'No se puede calcular la pérdida: agregue primero el costo unitario y las comisiones.', MFA_REQUIRED: 'La liquidación mueve el piso: inicie sesión con autenticación de dos factores (2FA) e inténtelo de nuevo.',
          NOT_ACTIVE: 'La liquidación no está activa para esta oferta.',
        },
      },
      unitCost: 'Costo unitario', costProfile: (_id: string) => 'tal como lo declaró', feeRate: 'Comisión del canal', feeOfPrice: 'del precio del sitio', perSale: 'por venta',
      floorBreakdown: 'Desglose del piso vigente', currentBreakdown: 'Desglose del precio actual',
      calculatorSteps: (vat: boolean) => [
        'Ingrese en la calculadora de comisiones del canal el precio del sitio que figura en el desglose del piso',
        'Compare el porcentaje de comisión y la comisión fija',
        vat ? 'Compare el IVA: la calculadora lo toma del precio con IVA incluido' : 'El impuesto sobre las ventas no interviene en la calculadora',
        'El margen debe coincidir al centavo; una diferencia indica que hay que revisar la tarifa de comisiones',
      ],
    },
    strategies: {
      importAction: 'Importar asignaciones de estrategia ↓',
      // Шаг 94: пояснения под полями черновика — что параметр делает, а не скобки в подписи
      captions: {
        name: 'Su nombre para la estrategia; aparece en las listas y en Por qué este precio.',
        priceMinor: 'El precio que mantiene la oferta, siempre dentro de sus límites.',
        targetMarginBp: 'El margen al que apunta el precio, después del costo unitario y las comisiones.',
        undercutMinor: 'Cuánto por debajo del precio de la competencia ponerse.',
        atBound: 'Qué pasa cuando el objetivo queda fuera de sus límites.',
        scope: 'Qué ofertas de la competencia cuentan.',
        deadbandMinor: 'Los cambios menores que esto no se hacen: así el precio no oscila.',
        holdWhenWinning: 'Mientras la Buy Box sea suya, el precio no baja.',
        compareLanded: 'Comparar precios con el envío incluido.',
        fulfillmentHandicapMinor: 'Bajar esta cantidad adicional cuando el canal gestiona los envíos del ganador y no los suyos (por ejemplo, FBA). 0: sin paso adicional.',
        creepUp: 'Desactivado de forma predeterminada. Mientras tenga la Buy Box, el precio sube un paso por cada recálculo programado; si la pierde, vuelve atrás y se pausa.',
        creepStepBp: 'Cada subida, como porcentaje del precio; nunca más que su límite de paso.',
        anchor: 'De qué precio de la competencia parte el objetivo. «El menor de los dos» toma el más bajo entre el precio de la Buy Box y el precio más bajo.',
        competeWith: 'Qué ofertas de la competencia cuentan, según quién gestiona su envío. Una oferta cuya logística el canal no indica queda fuera y se cuenta.',
        // Шаг 176 [Р-256]: про Walmart — только пространству с аккаунтом Walmart; клиентский тенант при «только Amazon US» его не видит
        competeWithWalmart: 'Walmart no indica quién gestiona el envío: allí el filtro no está disponible.',
      },
      /** Шаг 178 (#39): колонка таблицы выбора назначения — стратегия предложения и его режим */
      pickColumns: { strategy: 'Estrategia y modo' },
      pageTitle: 'Estrategias', inUse: 'Estrategias en uso', offers: 'Ofertas', draftTitle: 'Borrador', name: 'Nombre', type: 'Tipo',
      types: { FIXED: 'Precio fijo', TARGET_MARGIN: 'Margen objetivo', MATCH_BUYBOX: 'Igualar la Buy Box', BEAT_LOWEST: 'Superar el precio más bajo', WIN_BUYBOX: 'Ganar la Buy Box' },
      fields: { priceMinor: 'Precio', targetMarginBp: 'Margen, %', undercutMinor: 'Rebaja', deadbandMinor: 'Umbral', holdWhenWinning: 'Mantener al ganar', atBound: 'Fuera de límites', scope: 'Comparar con', compareLanded: 'Con envío incluido',
        fulfillmentHandicapMinor: 'Desventaja logística', creepUp: 'Subir mientras gana', creepStepBp: 'Paso de subida, %', anchor: 'Referencia', competeWith: 'Competir con' },
      // Шаг 97 [Р-219]: что делает «Win the Buy Box» — карточка типа
      winBuyboxAbout: 'Si no tiene la Buy Box, el precio baja por debajo del precio con envío del ganador. Si la tiene, el precio se mantiene o, si lo activa, sube un paso por período hasta perder la Buy Box y luego vuelve atrás. Sus límites, su límite de paso y las revisiones siguen aplicándose; ganar no está garantizado.',
      atBound: { CAP: 'usar el límite', HOLD: 'mantener el precio' }, scopes: { VISIBLE_TOP_N: 'ofertas visibles', MARKET: 'todo el mercado' },
      anchors: { BUYBOX: 'Precio de la Buy Box', LOWEST: 'Precio más bajo', LOWER_OF_TWO: 'El menor de los dos' }, competeWithOptions: { ALL: 'Todas', CHANNEL: 'Solo FBA', MERCHANT: 'Solo FBM' },
      anchorsInline: { BUYBOX: 'precio de la Buy Box', LOWEST: 'precio más bajo', LOWER_OF_TWO: 'el menor de los dos' }, competeWithInline: { ALL: 'todas', CHANNEL: 'solo FBA', MERCHANT: 'solo FBM' },
      problems: { REQUIRED: 'obligatorio', NOT_A_WHOLE_AMOUNT: 'un importe como 19.99 o un porcentaje como 12.5', OUT_OF_RANGE: 'fuera de rango', UNKNOWN_TYPE: 'tipo desconocido', UNSUPPORTED_TYPE: 'el motor no lo calcula' },
      pick: 'Ofertas para la vista previa', preview: 'Vista previa con estas ofertas', save: 'Guardar y asignar', saveHint: 'Solo se puede guardar la vista previa mostrada: el servidor la vuelve a calcular y la rechaza si algo cambió.',
      columns: { offer: 'Oferta', asOf: 'Con fecha', current: 'Actual', proposed: 'Propuesto', final: 'Precio final', change: 'Cambio', outcome: 'Resultado', reason: 'Por qué' },
      headline: (s: { changes: number; unchanged: number; rejected: number; dangerous: number; notEvaluated: number }) =>
        `Cambiaría ${s.changes} · mantendría ${s.unchanged} · rechazados en sus límites ${s.rejected}${s.dangerous ? ` (peligrosos ${s.dangerous})` : ''} · no calculados ${s.notEvaluated}`,
      asOfSnapshot: (when: string) => `datos de la competencia (${when})`, asOfNow: (when: string) => `sin datos de la competencia, ${when}`, notEvaluated: 'No calculado',
      unavailable: (text: string) => `El canal no entrega lo que necesita esta estrategia: ${text}`,
      dangerous: 'peligroso', saved: (version: number, offers: number) => `Guardada como versión ${version} y asignada a ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}.`,
      noRight: 'Su rol puede ver vistas previas de estrategias, pero no guardarlas.',
      usedBy: (n: number) => `— ${n} ofertas en total`,
      offersOn: (n: number, where: string) => `${n} ${n === 1 ? 'oferta' : 'ofertas'} · ${where}`, showOffers: 'Mostrar ofertas', hideOffers: 'Ocultar ofertas',
      moreOffers: (n: number) => `y ${n} más`, you: 'usted',
      unnamed: 'sin nombre', versionShort: (n: number) => `v${n}`, notUsed: 'sin asignar',
      newStrategy: 'Nueva estrategia', newVersion: 'Nueva versión', editing: (name: string, version: number) => `Nueva versión de “${name}” (después de la versión ${version})`,
      selectAllCatalog: (n: number) => `Las ${n} ofertas del catálogo, incluidas las de otras páginas`,
      selectPage: (n: number) => `Seleccionar las ${n} de esta página`,
      selectNone: 'No seleccionar ninguna', notAssignable: 'no se puede asignar',
      selectionCount: (n: number, total: number) => `Seleccionadas: ${n} de ${total} ofertas`,
      selectionWhole: (total: number) => `Seleccionadas: las ${total} ofertas del catálogo`,
      selectionNone: 'Nada seleccionado',
      selectionReset: 'Al cambiar de página o de filtro se borra la selección de filas individuales.',
      channelPricingTitle: 'Ofertas a las que el propio canal fija el precio',
      channelPricingIntro: 'Detectadas al leer las ofertas de la cuenta, antes de asignar ninguna estrategia. Primero desactive los precios automáticos o los límites del canal; mientras tanto, la base de datos rechaza una estrategia.',
      noOffers: 'Todavía no hay ofertas: una estrategia se asigna a ofertas cuando hay una cuenta del canal conectada y se encuentran sus ofertas.', channelPricingNone: 'El canal no fija por su cuenta el precio de ninguna oferta: todas pueden recibir una estrategia.',
      channelPricingMore: (n: number) => `…y ${n} más.`,
      blockedUnavailable: 'No se puede guardar: el canal no entrega los datos de la competencia que esta estrategia necesita para al menos una oferta.',
      blockedChannelPricing: (offers: string) => `No se puede guardar: el canal fija por su cuenta el precio de estas ofertas: ${offers}.`,
      confirmTitle: (offers: number) => `¿Guardar y asignar a ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}?`,
      confirmText: 'La vista previa mostrada se guarda como una versión nueva; los precios de estas ofertas se calculan con ella a partir de la próxima evaluación.',
      confirmSave: 'Sí, guardar y asignar', cancel: 'Cancelar',
      rePreviewed: 'Las ofertas cambiaron desde la vista previa. La vista previa se generó de nuevo: revísela y vuelva a guardar.',
      sample: (shown: number, total: number) => `Vista previa de ${shown} de ${total} ofertas: la estrategia se aplica a las ${total}. La base de datos revisa cada oferta por separado.`,
      // Шаг 150 (#27): таблица стратегий — колонки, цель по типу с пояснением, раскрытие параметров и версий
      table: { strategy: 'Estrategia', goal: 'Objetivo', offers: 'Ofertas', lastChange: 'Último cambio', actions: 'Acciones' }, details: 'Detalles',
      goals: { FOLLOW_MARKET: 'Seguir el mercado', PROTECT_MARGIN: 'Proteger el margen', FIXED_PRICE: 'Precio fijo' },
      goalHints: {
        FOLLOW_MARKET: 'Sigue los precios de la competencia, nunca por debajo de su piso ni por encima de su precio máximo.',
        PROTECT_MARGIN: 'Busca un margen sobre su costo unitario y comisiones, dentro de su piso y su precio máximo.',
        FIXED_PRICE: 'Mantiene el precio que usted fija, dentro de su piso y su precio máximo.',
      },
      versionsTitle: 'Versiones', statuses: { DRAFT: 'borrador', ACTIVE: 'activa', ARCHIVED: 'archivada' }, statusUnknown: 'estado no registrado', authorUnknown: 'autor no registrado',
      defaultFor: (accounts: string) => `Predeterminada para ofertas nuevas en: ${accounts}`, byDefaultRule: 'por regla predeterminada',
      versionBy: (author: string, when: string) => `${author} · ${when}`,
      assignVersion: 'Asignar', assigning: (name: string, version: number) => `Asignar “${name}” versión ${version} sin crear una versión nueva`,
      assignConfirmText: 'La versión mostrada se asigna tal cual; no se crea ninguna versión nueva.',
      assigned: (version: number, offers: number) => `Versión ${version} asignada a ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}.`,
      assignedDone: (name: string, n: number, storefronts: readonly string[]) => `“${name}” asignada a ${n} ${n === 1 ? 'oferta' : 'ofertas'}${storefronts.length > 0 ? ` en ${storefronts.join(', ')}` : ''}.`,
      unassign: 'Quitar estrategia', unassignTitle: (offer: string) => `¿Quitar la estrategia de ${offer}?`,
      unassignText: 'La oferta conserva su precio actual; con los precios automáticos desactivados no se calcula nada. La versión en sí se conserva.',
      unassigned: 'Estrategia quitada.',
    },
    /** Шаг 104 [Р-229]: выгрузка экрана в файл */
    export: {
      competitors: 'Exportar competidores', button: 'Exportar', csv: 'CSV', xlsx: 'XLSX', label: 'Exportar lo que muestra esta pantalla',
      choose: 'Elegir formato',
      headerNote: 'Los encabezados de columna del archivo siempre están en inglés.',
      guest: 'La exportación no está disponible en la demo pública',
      created: 'El archivo se está preparando en segundo plano. Puede salir de esta página.',
      tooMany: (rows: number, limit: number) => `Esta exportación tendría ${rows} filas, más que el límite de ${limit}. Acote el periodo.`,
      tooManyFilter: (rows: number, limit: number) => `Esta exportación tendría ${rows} filas, más que el límite de ${limit}. Acote el filtro.`,
      empty: 'Nada que exportar: la pantalla no muestra filas.',
    },
    jobs: {
      // Шаг 96 (решение по варианту шага 95): на странице — три ссылки на массовые правки
      /** Шаг 179 (#39): импорт описания товара (цвет) — свёрнутым разделом: он не весит столько же, сколько себестоимость и границы */
      moreImports: 'Más importaciones',
      links: { title: 'Iniciar un cambio masivo', bounds: 'Definir precio mínimo y máximo de muchas ofertas', strategies: 'Asignar una estrategia a muchas ofertas', costs: 'Importar costos unitarios', products: 'Importar detalles de productos (color)' },
      pageTitle: 'Operaciones masivas', back: '← Ofertas', historyTitle: 'Operaciones anteriores', none: 'Todavía no hay operaciones masivas. Aparecen aquí cuando importa costos unitarios, cambia los límites de muchas ofertas o asigna una estrategia a muchas ofertas.',
      kinds: {
        COST_IMPORT: 'Importar costos unitarios', REPRICING_ENABLE: 'Activar precios automáticos', STOCK_IMPORT: 'Importar inventario', STOCK_SYNC_ENABLE: 'Activar sincronización de inventario', BOUNDS_EDIT: 'Cambiar límites', BOUNDS_PLAN: 'Calcular las diferencias de límites',
        STRATEGY_ASSIGN: 'Asignar estrategia', STRATEGY_PREVIEW: 'Vista previa de estrategia', PRICE_EVIDENCE: 'Exportar prueba de precios',
        PRICE_FEED_EXPORT: 'Exportar los cambios de precio',
        SCREEN_EXPORT: 'Exportar una pantalla',
        IMPORT_TEMPLATE: 'Preparar una plantilla de importación', IMPORT_CHECK: 'Revisar un archivo de importación', PRODUCT_IMPORT: 'Importar detalles de productos',
      },
      queued: 'En cola: la operación empieza en breve.',
      preparing: (done: number, total: number | null) => (total === null ? 'Preparando…' : `Preparando: ${done} de ${total}`),
      applying: (done: number, total: number | null) => (total === null ? 'Aplicando…' : `Aplicando: ${done} de ${total}`),
      applyingInOneGo: (total: number) => `Aplicando ${total === 1 ? '1 fila' : `${total} filas`} de una sola vez: nada cambia hasta que todas estén escritas…`,
      elapsed: (seconds: number) => `En curso desde hace ${seconds} s`,
      producing: (done: number, total: number | null) => (total === null ? 'Generando el archivo…' : `Generando el archivo: ${done} de ${total}`),
      interrupted: 'La operación se interrumpió y vuelve a empezar.',
      failed: (reason: string) => `No se realizó: ${reason}`,
      // Шаг 174 (BUG-02): продавцу — слова без кода; код остаётся в журнале задания для поддержки
      errorUnknown: (_code: string) => 'un error inesperado; no se cambió nada. Si vuelve a ocurrir, indique a soporte cuándo ejecutó la operación',
      doneCostImport: (rows: number, offers: number, skipped: number) =>
        `Hecho: costos unitarios importados para ${offers} ${offers === 1 ? 'oferta' : 'ofertas'} (${rows} filas, ${skipped} sin emparejar).`,
      donePlan: (offers: number) => `Hecho: diferencias calculadas para ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}.`,
      createdPlan: 'Las diferencias se están calculando en segundo plano. El resultado aparecerá aquí.',
      doneBounds: (offers: number, changed: number) => (changed === 0 ? `Ninguna oferta cambió: ${offers === 1 ? 'la oferta ya tenía' : `las ${offers} ofertas ya tenían`} estos límites.`
        : changed === offers ? `${changed === 1 ? 'Se actualizó' : 'Se actualizaron'} correctamente ${changed} ${changed === 1 ? 'oferta' : 'ofertas'}.`
        : `Se actualizaron correctamente ${changed} de ${offers} ofertas — las demás ya tenían estos límites.`),
      doneStrategy: (offers: number, version: number) => `Hecho: versión ${version} asignada a ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}.`,
      doneFeedExport: (rows: number, bytes: number) => `Hecho: ${rows} entradas, ${Math.round(bytes / 1024)} KB; el archivo está listo para descargar.`,
      doneScreenExport: (rows: number, bytes: number) => `Hecho: ${rows} ${rows === 1 ? 'fila' : 'filas'}, ${Math.round(bytes / 1024)} KB; el archivo está listo para descargar.`,
      reportReady: (rows: number) => `Filas no aplicadas: ${rows}; la lista completa está lista como archivo.`,
      donePreview: (offers: number) => `Hecho: calculado para ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}.`,
      doneEnable: (enabled: number, already: number, skipped: number) => `Hecho: precios automáticos activados para ${enabled} ofertas${already > 0 ? `, ${already} ya estaban en marcha` : ''}${skipped > 0 ? `, ${skipped} no se pudieron activar (vea la lista)` : ''}.`,
      doneEvidence: (rows: number, bytes: number) => `Hecho: ${rows} filas, ${Math.round(bytes / 1024)} KB; el archivo está listo para descargar.`,
      doneTemplate: (rows: number) => `Hecho: una plantilla con ${rows} ${rows === 1 ? 'fila' : 'filas'}, lista para descargar.`,
      doneCheck: (c: { total: number; changed: number; rejected: number }) => `Hecho: ${c.total} ${c.total === 1 ? 'fila revisada' : 'filas revisadas'}; ${c.changed} cambiarán, ${c.rejected} con errores.`,
      doneImport: (applied: number, seconds: number) => `Hecho: ${applied} ${applied === 1 ? 'fila aplicada' : 'filas aplicadas'} en ${seconds} s.`,
      createdTemplate: 'La plantilla se está preparando con sus datos actuales.',
      createdCheck: 'El archivo se está comparando con sus datos actuales.',
      createdImport: 'La importación se aplica en segundo plano. Puede salir de esta página.',
      statusLabels: { PENDING: 'En cola', RUNNING: 'En curso', SUCCEEDED: 'Hecho', FAILED: 'Fallido', INTERRUPTED: 'Interrumpido', CANCELLED: 'Cancelado' },
      donePrefix: 'Hecho: ',
      effectReadOnly: 'Esta operación solo lee: no cambia nada en la base de datos.',
      effectPending: 'Todavía no cambió nada en la base de datos: la operación se aplica completa o no se aplica.',
      effectApplied: 'Los cambios están completos en la base de datos.',
      effectNothing: 'No cambió nada en la base de datos.',
      effectInterrupted: 'El proceso se detuvo a mitad de la aplicación. No cambió nada en la base de datos: la operación vuelve a empezar.',
      createdCostImport: 'La importación se ejecuta en segundo plano. Puede salir de esta página.',
      createdBounds: 'Los límites se están cambiando en segundo plano. Puede salir de esta página.',
      createdStrategy: 'La estrategia se está asignando en segundo plano. Puede salir de esta página.',
      createdPreview: 'La estrategia se está calculando para cada oferta seleccionada. El resultado aparecerá aquí.',
      createdEvidence: 'La prueba de precios se está generando en segundo plano. Puede salir de esta página.',
      download: 'Descargar el archivo', checksum: (sha: string) => `Suma de verificación SHA-256: ${sha}`,
      notFound: 'No existe esa operación.',
      cancel: 'Cancelar', cancelled: 'Cancelada antes de empezar.',
      notWaiting: 'La operación ya está en curso o terminó: se aplica completa o no se aplica, y no se cancela a mitad.',
      queueFull: 'Hay demasiadas operaciones masivas en espera. Espere a que terminen o cancele una.', noFile: 'Esta operación no tiene archivo.',
      attempts: (n: number) => (n > 1 ? `Intentos: ${n}` : ''),
      errors: {
        NO_SOURCE: 'el espacio de trabajo no tiene una fuente de inventario activa',
        PLAN_CHANGED: 'los datos cambiaron después de la vista previa', COLUMNS_MISSING: 'faltan columnas en el archivo',
        NO_ROWS: 'no hay filas que aplicar', BAD_REQUEST: 'la solicitud está incompleta', BAD_DRAFT: 'el borrador de la estrategia está incompleto',
        BAD_SCOPES: 'no hay ofertas seleccionadas', CONFLICT: 'los límites cambiaron mientras tanto',
        MFA_REQUIRED: 'falta la autenticación de dos factores (2FA)', MFA_REQUIRED_WINDOW: 'se cambiaron más de cinco ofertas en los últimos diez minutos: inicie sesión con autenticación de dos factores (2FA) para continuar', FORBIDDEN: 'el rol no permite hacer esto', JOB_FAILED: 'error inesperado',
        TOO_MANY_ROWS: 'más de 50 000 filas: acote el periodo',
        TOO_MANY_ROWS_FILTER: 'más de 50 000 filas: acote el filtro',
        UNKNOWN_JOB_KIND: 'el proceso en segundo plano no conoce esta operación',
        TOO_MANY_ATTEMPTS: 'la operación falló varias veces y ya no se reintenta',
        DATA_CHANGED: 'sus datos cambiaron después de la revisión; revise el archivo de nuevo', HAS_ERRORS: 'el archivo tiene filas con errores; no se aplicó nada',
        NOTHING_TO_APPLY: 'nada que cambiar', CHECK_MISSING: 'falta la revisión de este archivo; revíselo de nuevo', NOT_INTERNAL_POOL: 'la fuente de inventario no acepta archivos',
        INVALID: 'los datos no pasaron las comprobaciones de la base de datos', BAD_FILE: 'no se pudo leer el archivo',
        // Шаг 174 (BUG-02): причины правки границ, которые прежде доходили до продавца кодом
        MIN_ABOVE_MAX: 'el precio mínimo quedaría por encima del precio máximo en al menos una oferta (decide un límite del producto); no se cambió nada',
        SCOPE_NOT_FOUND: 'una oferta ya no está en su catálogo: vuelva a cargar la página y elija de nuevo', BAD_EDIT: 'el cambio está incompleto: vuelva a ver la vista previa',
      },
    },
    /** Шаг 95 [Р-217]: Costs & floors — границы сверху, импорт себестоимости — разделом того же экрана */
    costs: { bulkEditAction: 'Editar en bloque precios mínimos y máximos ↓', importAction: 'Importar costos unitarios ↓', importBoundsAction: 'Importar precios mínimos y máximos ↓' },
    /** Шаг 95 [Р-217]: Protections — два вида защиты одной страницей */
    protections: {
      people: 'Detenido por personas', rules: 'Evitado por reglas',
      peopleHeadline: (n: number, phrase: string) => n === 0 ? `Ninguna persona detuvo un cambio de precio ${phrase}` : `Las personas detuvieron ${n} ${n === 1 ? 'cambio de precio' : 'cambios de precio'} ${phrase}`,
      peopleNone: 'Aquí no hay nada: un cambio aparece cuando alguien detiene los precios en Detener precios mientras un precio iba en camino.',
      whoStopped: 'Quién detuvo qué: Detener precios',
      otherTitle: (phrase: string) => `También rechazado, bloqueado o ajustado a un límite ${phrase}`,
      pageOf: (from: number, to: number, total: number) => `${from}–${to} de ${total}`,
      rulesNone: (phrase: string) => `No se rechazó, bloqueó ni ajustó a un límite nada más ${phrase}. Cada vez que un límite, la revisión de datos o una suspensión del sitio rechaza, bloquea o ajusta un precio, aparece aquí con el motivo.`,
    },
    /** Шаг 96: период экранов — 24 часа, 7 и 30 дней или свой диапазон дат в поясе пространства */
    period: {
      label: 'Período',
      // Шаг 96.1: один контрол диапазона — кнопка с датами, календарь, пресеты слева, Apply / Cancel внизу
      presetsLong: { today: 'Hoy', '24h': 'Últimas 24 horas', '7d': 'Últimos 7 días', '30d': 'Últimos 30 días' },
      // Шаг 96.2: короткая подпись периода — в чипе повторов «×11 · 7d»
      short: { today: 'hoy', '24h': '24 h', '7d': '7 d', '30d': '30 d' },
      dialog: 'Elegir un período', prevMonth: 'Mes anterior', nextMonth: 'Mes siguiente', cancel: 'Cancelar', applyRange: 'Aplicar',
      pickEnd: (start: string) => `Ahora elija el último día: ${start} o posterior.`,
      endBeforeStart: (start: string) => `El final no puede ser anterior al inicio: elija ${start} o un día posterior.`,
      chosen: (range: string) => `Seleccionado: ${range}.`,
      limit: (days: number) => `Solo se pueden elegir los últimos ${days} días.`,
      phrase: { today: 'hoy', '24h': 'en las últimas 24 horas', '7d': 'en los últimos 7 días', '30d': 'en los últimos 30 días' },
      between: (from: string, to: string) => `entre ${from} y ${to}`,
      clipped: (days: number) => `Aquí solo se conservan los últimos ${days} días: los días anteriores no se muestran.`,
      // Шаг 172 (#34): «с момента» — окно Daily Overview от прошлого визита
      since: (when: string) => `desde ${when}`,
      exact: (from: string, to: string) => `Desde ${from} hasta ${to}`, now: 'ahora',
    },
    /** Шаг 99 [Р-224, Р-225]: импорты продавца — заголовки колонок файла английские во всех языках; пояснение — на языке пространства */
    imports: {
      titles: { COSTS: 'Importar costos unitarios', STOCK: 'Importar inventario', BOUNDS: 'Importar precios mínimos y máximos', STRATEGY: 'Importar asignaciones de estrategia', PRODUCTS: 'Importar detalles de productos' },
      intros: {
        COSTS: 'Descargue la plantilla con sus costos unitarios actuales, cambie lo necesario y súbala. Verá cada cambio antes de que se aplique nada.',
        STOCK: 'Descargue la plantilla con las cantidades de esta fuente de inventario, cambie lo necesario y súbala. Verá cada cambio antes de que se aplique nada.',
        BOUNDS: 'Descargue la plantilla con sus precios mínimos y máximos y sus márgenes mínimos actuales, cambie lo necesario y súbala.',
        STRATEGY: 'Descargue la plantilla con la estrategia de cada oferta, escriba la estrategia que quiere y súbala. Verá cada cambio antes de que se aplique nada.',
        PRODUCTS: 'Descargue la plantilla con el color de cada producto, escriba el color que quiere y súbala. Verá cada cambio antes de que se aplique nada.',
      },
      templateCsv: 'Descargar plantilla (CSV)', templateXlsx: 'Descargar plantilla (XLSX)',
      templateCaption: 'La plantilla ya trae sus valores actuales: edite solo las celdas que quiera cambiar.',
      templateReady: 'La plantilla está lista.',
      fileLabel: 'Archivo para importar', fileCaption: 'CSV o XLSX. Nada cambia hasta que aplique la revisión.', file: 'Elija un archivo (CSV o XLSX)',
      check: 'Revisar el archivo', apply: 'Aplicar', back: 'Elegir otro archivo',
      checking: 'El archivo se está comparando con sus datos actuales…',
      stats: { total: 'Filas', changed: 'Cambiarán', unchanged: 'Sin cambios', rejected: 'Con errores' },
      statsLabel: 'Resumen de la revisión',
      sourceRead: (format: string, delimiter: string | null) => `Leído como ${format}${delimiter ? ` con el separador “${delimiter === '\t' ? 'tabulación' : delimiter}”` : ''}`,
      encodingLabel: 'Codificación de caracteres', encodingRead: (encoding: string, confident: boolean) => confident ? `Codificación: ${encoding}` : `La codificación probablemente es ${encoding}; revísela y cámbiela si hace falta`,
      columnsTitle: 'Columnas del archivo', columnsCaption: 'Emparejamos las columnas por sus encabezados. Corrija una columna si nos equivocamos.',
      columnOption: (name: string, header: string, sample: string) => `${name}${header ? ` — ${header}` : ''}${sample ? ` (p. ej., ${sample})` : ''}`,
      errorsTitle: (shown: number, total: number) => (shown < total ? `Filas con errores: primeras ${shown} de ${total}` : `Filas con errores: ${total}`),
      errorsReport: 'Todas las filas con errores en un archivo',
      errorColumns: { line: 'Fila', key: 'SKU', column: 'Columna', problem: 'Qué está mal' },
      changesTitle: (shown: number, total: number) => (shown < total ? `Cambios: primeras ${shown} de ${total} filas` : `Cambios: ${total} ${total === 1 ? 'fila' : 'filas'}`),
      changeColumns: { line: 'Fila', offer: 'Oferta', field: 'Campo', from: 'Ahora', to: 'Después' },
      applyBlocked: {
        errors: (n: number) => `Corrija ${n === 1 ? 'la fila' : `las ${n} filas`} con errores y revise el archivo de nuevo: un archivo con errores no se aplica en absoluto.`,
        nothing: 'Nada que cambiar: cada fila coincide con sus valores actuales.',
      },
      blocked: (missing: readonly string[]) => `El archivo no tiene columna para: ${missing.join(', ')}. Elija las columnas o descargue la plantilla.`,
      allOrNothing: 'Aplicar cambia exactamente las filas revisadas aquí: todas o ninguna. Si sus datos cambian después de la revisión, la aplicación se detiene y le pide revisar de nuevo.',
      mfa: 'Para aplicar hay que iniciar sesión con autenticación de dos factores (2FA).',
      applied: (n: number, seconds: number) => `${n} ${n === 1 ? 'fila aplicada' : 'filas aplicadas'} en ${seconds} s`,
      noRight: 'Su rol puede ver estos valores, pero no importarlos.',
      stockSource: 'Fuente de inventario', stockSourceCaption: 'Las cantidades van a esta fuente. Solo una fuente llevada en TMPrice acepta un archivo.',
      noStockSource: 'Primero agregue una fuente de inventario llevada en TMPrice: el archivo va a ella.',
      fields: {
        sku: 'SKU', storefront: 'Sitio', title: 'Título', unit_cost: 'Costo unitario', currency: 'Moneda', fee_percent: 'Comisión del canal, %', fixed_fee: 'Tarifa fija',
        quantity: 'Cantidad', min_price: 'Precio mínimo', max_price: 'Precio máximo', min_margin_percent: 'Margen mínimo, %', strategy: 'Estrategia', color: 'Color',
      },
      problems: {
        KEY_EMPTY: 'no hay SKU en la fila',
        NOT_FOUND: 'nada en su catálogo tiene este SKU',
        AMBIGUOUS: 'este SKU está en más de un sitio o producto: complete la columna storefront',
        STOREFRONT_NOT_FOUND: 'este SKU no se vende en ese sitio',
        DUPLICATE: 'la misma oferta está en más de una fila: conserve una',
        NOT_A_NUMBER: 'no es un número',
        AMBIGUOUS_SEPARATOR: 'el número es ambiguo: “10.505” es 10 505 o 10,505; la importación no adivina',
        NEGATIVE: 'el importe es negativo',
        TOO_LARGE: 'el importe es inverosímilmente alto',
        NOT_POSITIVE: 'el precio debe ser mayor que cero',
        CURRENCY_UNSUPPORTED: 'la moneda no es EUR ni USD',
        CURRENCY_NOT_OF_OFFER: 'no es la moneda de la oferta; la importación no convierte monedas',
        PERCENT_OUT_OF_RANGE: 'el porcentaje es 100 o más',
        PERCENT_AMBIGUOUS: 'menos de un uno por ciento sin el signo %: “0.15” es 15 % o 0,15 %',
        QUANTITY_INVALID: 'la cantidad debe ser un número entero de unidades, 0 o más',
        COST_MISSING: 'una comisión sin costo unitario: agregue el costo unitario',
        MIN_ABOVE_MAX: (min: string, max: string) => `el precio mínimo ${min} quedaría por encima del precio máximo ${max}`,
        MARGIN_HELD_WIDER: (wider: string) => `para todo el espacio de trabajo, la cuenta del canal o el producto rige un margen mínimo de ${wider}: uno más bajo para esta oferta no cambia nada`,
        MARGIN_FLOOR_ABOVE_MAX: (floor: string, max: string) => `con este margen mínimo el piso de precio sería ${floor}, por encima del precio máximo ${max}: ningún precio pasaría`,
        BOUND_HELD_ELSEWHERE: 'decide un límite fijado para todo el producto: este valor de la oferta no cambia nada',
        STRATEGY_NOT_FOUND: 'no hay ninguna estrategia con este nombre',
        STRATEGY_AMBIGUOUS: 'más de una estrategia tiene este nombre: cambie el nombre de una en la página Estrategias',
        STRATEGY_NOT_ACTIVE: 'la estrategia no tiene una versión activa',
        STRATEGY_UNAVAILABLE: (why: string) => `el canal no da los datos que necesita esta estrategia: ${why}`,
        CHANNEL_PRICING: 'el canal fija el precio de esta oferta por sí mismo: TMPrice no asigna una estrategia',
        COLOR_INVALID: 'el color debe ser una palabra de 40 caracteres como máximo, sin saltos de línea',
      },
      notes: {
        COSTS: [
          'Cómo completarla: una fila por oferta. Cambie las celdas que quiera; una celda vacía conserva el valor actual.',
          'unit_cost: lo que le cuesta una unidad, en la moneda de la oferta (p. ej., 7.50). currency: EUR o USD; la importación no convierte monedas.',
          'fee_percent: la comisión del canal como porcentaje del precio (p. ej., 15%). fixed_fee: una tarifa fija por venta (p. ej., 0.30). Vacío: la comisión queda como está.',
          'Las filas que empiezan con # se ignoran. Suba el archivo, revíselo y luego aplíquelo: una sola fila con error detiene toda la importación.',
        ],
        STOCK: [
          'Cómo completarla: una fila por producto. En quantity escriba las unidades que tiene; vacío conserva el valor actual.',
          'quantity: unidades enteras en esta fuente de inventario. Cada canal las recibe menos su colchón.',
          'Las filas que empiezan con # se ignoran. Suba el archivo, revíselo y luego aplíquelo: una sola fila con error detiene toda la importación.',
        ],
        BOUNDS: [
          'Cómo completarla: una fila por oferta. Cambie las celdas que quiera; una celda vacía conserva el valor actual.',
          'min_price y max_price: su precio mínimo y máximo en la moneda de la oferta (p. ej., 14.00). min_margin_percent: el margen más bajo que acepta (p. ej., 12%).',
          'TMPrice nunca envía un precio por debajo del precio mínimo o del piso de margen, ni por encima del precio máximo.',
          'Las filas que empiezan con # se ignoran. Suba el archivo, revíselo y luego aplíquelo: una sola fila con error detiene toda la importación.',
        ],
        STRATEGY: [
          'Cómo completarla: una fila por oferta. Escriba el nombre de una estrategia tal como aparece en la página Estrategias; vacío conserva la estrategia actual.',
          'Si los precios automáticos están activos para una oferta, su próxima decisión de precio usa la nueva estrategia.',
          'Las filas que empiezan con # se ignoran. Suba el archivo, revíselo y luego aplíquelo: una sola fila con error detiene toda la importación.',
        ],
        PRODUCTS: [
          'Cómo completarla: una fila por producto. Escriba el color del producto con una palabra (p. ej., gris); vacío conserva el color actual y - lo quita.',
          'El color aparece bajo el nombre del producto. Las palabras de color habituales (negro, blanco, gris, rojo, verde, azul…) llevan además un círculo de muestra; cualquier otra palabra se muestra como texto.',
          'Las filas que empiezan con # se ignoran. Suba el archivo, revíselo y luego aplíquelo: una sola fila con error detiene toda la importación.',
        ],
      },
      exampleKey: 'ejemplo: ABC-123', exampleTitle: 'Manguera de jardín, 15 m', exampleStrategy: 'Superar el precio más bajo', exampleColor: 'gris',
      sheets: { data: 'Datos', help: 'Ayuda' },
      historyTitle: 'Historial de importaciones', historyEmpty: 'Todavía no hay importaciones.',
      historyColumns: { when: 'Cuándo', who: 'Quién', outcome: 'Resultado', file: 'Archivo', rows: 'Filas', time: 'Tiempo' },
      historyRows: (c: { total: number; changed: number; unchanged: number; rejected: number }) => `${c.total} ${c.total === 1 ? 'fila' : 'filas'} · ${c.changed} por cambiar · ${c.rejected} con errores`,
      historyApplied: (changed: number, total: number) => `${changed} de ${total} ${total === 1 ? 'fila aplicada' : 'filas aplicadas'}`,
      seconds: (s: number) => `${s} s`,
      checksum: (sha: string) => `Suma de comprobación SHA-256: ${sha}`,
      you: 'usted',
      outcomes: { CHECKED: 'Revisado', APPLIED: 'Aplicado', REFUSED: 'No aplicado' },
      reasons: {
        DATA_CHANGED: 'sus datos cambiaron después de la revisión', HAS_ERRORS: 'el archivo tiene filas con errores', NOTHING_TO_APPLY: 'nada que cambiar',
        MFA_REQUIRED: 'hace falta la autenticación de dos factores (2FA)', MFA_REQUIRED_WINDOW: 'más de cinco ofertas cambiaron en diez minutos sin autenticación de dos factores (2FA)', FORBIDDEN: 'el rol no puede hacerlo',
        NOT_INTERNAL_POOL: 'la fuente de inventario no acepta archivos', INVALID: 'los datos no pasaron las comprobaciones de la base de datos',
      },
    },
    /** Шаг 177 (#39, уточнение Р-140): выбор для массовых операций — виден всегда, переживает страницы и фильтры */
    selection: {
      toBounds: 'Cambiar los límites de la selección', toStrategy: 'Asignar una estrategia a la selección',
      /** Шаг R3a (трек R): ничего не выбрано — на месте строки выбора подсказка и «Select all N» */
      hint: 'Selecciona ofertas para cambiar límites o estrategia en bloque',
      counter: (n: number, outside: number) => (n === 0 ? 'Nada seleccionado' : `${n} seleccionadas · ${outside} fuera de la vista actual`),
      review: 'Revisar selección', reviewBack: 'Mostrar todas las ofertas', reviewTitle: 'Solo las ofertas seleccionadas', clear: 'Borrar selección',
      selectAllMatching: (n: number) => (n === 1 ? 'Seleccionar la 1 oferta que coincide' : `Seleccionar las ${n} que coinciden`), selectAll: (n: number) => (n === 1 ? 'Seleccionar la 1 oferta' : `Seleccionar las ${n} ofertas`),
      badge: (filter: string) => `Todas las que coinciden: ${filter}`, wholeCatalog: 'todo el catálogo', remove: 'Quitar',
      column: 'Seleccionar', pick: (label: string) => `Seleccionar ${label}`,
      // Шаг 210: галочка строки, которую решает ответ сервера о выборе, пока ответа нет
      waiting: 'Comprobando si esta oferta está seleccionada…',
      limit: (max: number) => `Puede marcar a mano hasta ${max} ofertas. Para más, filtre la lista y use «Seleccionar las que coinciden».`,
      bad: (max: number) => `No se pudo leer la selección: marque a mano hasta ${max} ofertas, o filtre la lista y use «Seleccionar las que coinciden». No se cambió nada.`,
      planAll: (n: number) => `Todas las ofertas de este cambio (${n})`,
    },
    boundsEdit: {
      amountLabel: 'Nuevo importe', percentLabel: 'Cambio, %',
      pageTitle: 'Definir precio mínimo y máximo', select: 'Ofertas', minPrice: 'Precio mínimo', maxPrice: 'Precio máximo', keep: 'sin cambios', set: 'fijar en (importe)', percent: 'cambiar en (%)',
      shownRows: (shown: number, of: number) => `Se muestran ${shown} de ${of} filas, primero las marcadas`,
      selectPage: (n: number) => `Seleccionar las ${n} de esta página`,
      selectAllCatalog: (n: number) => `Las ${n} ofertas del catálogo, incluidas las de otras páginas`,
      selectionCount: (n: number, total: number) => `Seleccionadas: ${n} de ${total} ofertas`,
      selectionWhole: (total: number) => `Seleccionadas: las ${total} ofertas del catálogo`,
      selectionNone: 'Nada seleccionado',
      selectionReset: 'Al cambiar de página o de filtro se borra la selección de filas individuales.',
      selectNone: 'No seleccionar ninguna', badInput: (text: string) => `“${text}” no es un importe ni un porcentaje`,
      plan: 'Ver los cambios', apply: 'Aplicar', back: 'Cambiar la solicitud',
      /** Шаг 175: применять нечего — кнопка неактивна и говорит почему */
      nothingWouldChange: 'No cambiaría nada: todas las ofertas elegidas ya tienen estos límites.',
      columns: { offer: 'Oferta', minBefore: 'mín. antes', minAfter: 'mín. después', maxBefore: 'máx. antes', maxAfter: 'máx. después', price: 'Precio actual', notes: 'Atención' },
      stats: { offers: 'Ofertas', changed: 'Cambiarán', unchanged: 'Sin cambios', flagged: 'Requieren atención', pricesOutside: 'Precio fuera de los nuevos límites' },
      statsLabel: 'Resumen de los cambios',
      mfa: 'Más de una oferta: para aplicar hay que iniciar sesión con autenticación de dos factores (2FA).',
      flags: {
        PRICE_BELOW_NEW_FLOOR: (price: string, floor: string) => `el precio actual ${price} está por debajo del nuevo precio mínimo ${floor}`,
        PRICE_ABOVE_NEW_CEILING: (price: string, ceiling: string) => `el precio actual ${price} está por encima del nuevo precio máximo ${ceiling}`,
        /** Шаг 175: в тени новые цены только считаются — пометка не обещает, что цену поправит следующее решение */
        shadowNote: 'modo sombra: los precios nuevos solo se calculan; no se envía nada a su tienda',
        BIG_CHANGE: (pct: string) => `un límite se mueve más de ${pct}`,
        MARGIN_FLOOR_ABOVE_MIN: (floor: string) => `el piso de margen ${floor} sigue por encima de su precio mínimo: los precios nunca bajan de ${floor}`,
        NO_EFFECT: 'sin efecto: el límite del producto sigue siendo el que decide',
      },
      /** Шаг 174 (BUG-02): отказ правки — один текст словами: предложения подписью, суммы — с валютой, «ничего не изменено» */
      problems: {
        NO_SCOPES: 'Elija al menos una oferta.',
        NOTHING_TO_CHANGE: 'Elija qué cambiar: el precio mínimo, el precio máximo o ambos.',
        UNKNOWN_SCOPE: (n: number) => `${n === 1 ? 'Una oferta elegida ya no está' : `${n} ofertas elegidas ya no están`} en su catálogo: vuelva a cargar la página y elija de nuevo.`,
        MIN_ABOVE_MAX: (n: number, list: string) => `El precio mínimo quedaría por encima del precio máximo en ${n === 1 ? '1 oferta' : `${n} ofertas`}: ${list}. Corrija los valores y vuelva a ver la vista previa.`,
        crossedOffer: (offer: string, min: string, max: string) => `${offer} (mínimo ${min}, máximo ${max})`,
        BAD_AMOUNT: (bound: string, n: number, list: string) => `El nuevo ${bound} sería cero o menos en ${n === 1 ? '1 oferta' : `${n} ofertas`}: ${list}.`,
        BOUND_NOT_SET: (bound: string, n: number, list: string) => `Un cambio en porcentaje necesita un ${bound} existente; no está definido en ${n === 1 ? '1 oferta' : `${n} ofertas`}: ${list}.`,
        list: (shown: readonly string[], more: number) => `${shown.join('; ')}${more > 0 ? ` y ${more} más` : ''}`,
        minPrice: 'precio mínimo', maxPrice: 'precio máximo', unknownOffer: 'una oferta que ya no está en su catálogo',
        nothingChanged: 'No se cambió nada.',
      },
      applied: (n: number) => `Se cambiaron los límites de ${n} ${n === 1 ? 'oferta' : 'ofertas'}.`,
      noRight: 'Su rol puede ver los límites, pero no cambiarlos.',
    },
    feed: {
      /** Шаг 95 [Р-217]: единственный журнал цен — записи в канал или все решения (с записью и без) */
      // Шаг 171 (#34): причина решения — выборка группы карточки «What changed» Daily Overview
      cause: { label: 'Causa', all: 'Cualquier causa' },
      kind: { label: 'Tipo', writes: 'Cambios propuestos', decisions: 'Decisiones de precio', writesCaption: 'Cambios de precio que propuso el motor: enviados a una tienda, retenidos en modo sombra o detenidos.', decisionsCaption: 'Todas las decisiones de precio, con o sin cambio propuesto. El estado solo corresponde a los cambios.' },
      countsLead: (phrase: string) => `Cambios ${phrase}, por estado:`,
      // Шаг 96: решения — с периодом и исходом (вариант шага 95 принят)
      outcome: { label: 'Resultado', all: 'todos', CHANGED: 'aprobado (enviado o retenido en modo sombra)', NO_CHANGE: 'sin cambio', REJECTED: 'rechazado o bloqueado' },
      // Шаг 96 (А5): в тени нули сводки объясняет фраза над ней
      // Шаг 96 (Б11): поиск фильтрует таблицу по первым найденным предложениям — если нашлось больше, экран это говорит
      searchLimited: (shown: number, total: number) => `${total} ofertas coinciden; la lista muestra las primeras ${shown}.`,
      pageTitle: 'Cambios de precio', empty: 'Todavía no hay cambios de precio. Aparecen cuando los precios automáticos están activados y se envía un precio a un canal.',
      columns: { when: 'Cuándo', offer: 'Oferta', from: 'De', to: 'A', change: 'Cambio', status: 'Estado', source: 'Fuente', reason: 'Motivo' },
      counts: (c: { applied: number; inFlight: number; notSent: number; superseded: number; shadowHeld: number }) => `${c.shadowHeld > 0 ? `Retenidos por el modo sombra ${c.shadowHeld} · aplicados` : 'Aplicados'} ${c.applied} · en curso ${c.inFlight} · no enviados ${c.notSent} · reemplazados ${c.superseded}`,
      statuses: { PENDING: 'En cola', DISPATCHED: 'Enviado', ACCEPTED: 'Aceptado, sin confirmar', APPLIED: 'Aplicado', NOT_APPLIED: 'No aplicado', FAILED: 'Fallido', BLOCKED: 'Bloqueado', SUPERSEDED: 'Reemplazado por un precio más reciente', DISCARDED_STALE: 'No enviado', BUDGET_EXHAUSTED: 'Presupuesto de ediciones agotado', SHADOW_HELD: 'Retenido por el modo sombra' },
      sourceManual: 'Precio manual', sourceUnknown: 'decisión desconocida', sourceRule: (code: string) => `regla ${code}`,
      filters: { status: 'Estado', offer: 'Oferta', period: 'Período', all: 'todos', apply: 'Mostrar' },
      statusGroups: { APPLIED: 'aplicados', IN_FLIGHT: 'en curso', NOT_SENT: 'no enviados', SUPERSEDED: 'reemplazados por un precio más reciente', SHADOW_HELD: 'retenidos por el modo sombra' },
      periodDays: (days: number) => (days === 1 ? 'último día' : `últimos ${days} días`),
      page: (from: number, to: number, total: number) => (total === 0 ? 'Sin entradas' : `${from}–${to} de ${total}`),
      previous: '← Más recientes', next: 'Más antiguas →',
    },
    dangerous: {
      floorHeadline: (n: number, phrase: string, amounts: string[], offers = n) => n === 0
        ? `El piso no tuvo que contener ningún precio ${phrase}`
        : `Su piso bloqueó ${n} ${n === 1 ? 'bajada' : 'bajadas'} de precio en ${offers} ${offers === 1 ? 'oferta' : 'ofertas'}${amounts.length ? `: ${amounts.join(' + ')} de diferencia total, no ganancia` : ''}`,
      floorNote: 'Cada rebaja bloqueada cuenta una vez, sin importar cuántas veces se revisó el precio mientras duró.',
      floorShadowOnly: 'Solo retenciones en cuentas del canal en modo sombra, como en la pantalla Modo sombra.', floorShowAll: 'Mostrar todas las cuentas del canal',
      floorDetailsGone: 'Los detalles de esta retención ya no se conservan.',
      // Шаг 96 (Б12): одинаковые удержания одного предложения — одной строкой «×N»
      repeated: (n: number, phrase: string) => `×${n} ${phrase}`,
      // Шаг 102 [Р-227]: удержания пола распродажи — отдельной строкой, в «пол удержал» не входят
      clearanceHeld: (n: number, phrase: string) => `El piso de liquidación contuvo el precio ${n} ${n === 1 ? 'vez' : 'veces'} ${phrase} — una pérdida intencional, no se cuenta arriba`, clearanceKind: 'piso de liquidación',
      floorTitle: 'El piso contuvo el precio', floorKinds: { CAPPED: 'fijado en el piso', HELD: 'se mantuvo sin cambio' },
      // Шаг 96.2: «как удержано» — свойство секции, одной фразой; строка отмечает только вид, который отличается от остальных
      floorCaption: { CAPPED: 'En cada caso, el precio se fijó en su piso.', HELD: 'En cada caso, el precio se mantuvo sin cambio en su piso.', MIXED: 'En cada caso, el precio se fijó en su piso; en las filas marcadas con “se mantuvo sin cambio”, el precio ya estaba ahí y no se movió.' },
      floorColumns: { when: 'Cuándo', offer: 'Oferta', kind: 'Cómo se contuvo', target: 'Quería la estrategia', floor: 'Piso', below: 'Más barato en', reason: 'Motivo' },
      gateTitle: 'Rechazados por los controles de seguridad (normalmente ninguno)',
      headline: (n: number, phrase: string) => `Sus límites detuvieron ${n} ${n === 1 ? 'cambio peligroso' : 'cambios peligrosos'} ${phrase}`,
      period: (days: number) => `${days} ${days === 1 ? 'día' : 'días'}`,
      prevented: 'Distancia total al límite', worst: 'Lo más lejos de un límite', byUnit: 'Por oferta', byBound: 'Por límite', none: 'Ninguno en este período.',
      truncated: 'El período supera los 30 días que se conservan las decisiones: el informe está incompleto.',
      columns: { when: 'Cuándo', offer: 'Oferta', proposed: 'Propuesto', bound: 'Límite', deviation: 'Más allá del límite', reason: 'Motivo' },
    },
    /** Шаг 69 (K1, K4): язык и пояс показа тенанта */
    settings: {
      title: 'Idioma y zona horaria de este espacio de trabajo',
      intro: 'Las pantallas y los correos de este espacio de trabajo usan este idioma, y las horas se muestran en esta zona horaria. Dentro del sistema, todas las horas se guardan en UTC.',
      language: 'Idioma', timeZone: 'Zona horaria',
      timeZoneHint: 'Las horas de cada pantalla y de cada correo de este espacio de trabajo se muestran en esta zona horaria.', timeZoneFromStorefront: (zone: string) => `De su primer sitio: ${zone}`,
      save: 'Guardar', saved: 'Guardado.', readOnly: 'Solo el propietario o un gerente de este espacio de trabajo pueden cambiar esta configuración.',
      timeZoneDefault: (zone: string) => `Ahora ${zone}: la predeterminada de su primer sitio; elija una zona horaria para definir la suya.`,
      invalid: 'No se puede guardar esta configuración: elija un idioma y una zona horaria de la lista.',
      timeZoneUnknown: 'Esta zona horaria no es conocida. Elija una de la lista.',
    },
    compliance: {
      /** Шаг 68 (K3): прямой адрес вкладки у тенанта без витрин ЕС */
      notApplicable: 'La regla Omnibus sobre precios con descuento es una ley de la UE. Ninguno de sus sitios conectados está en la UE, así que aquí no hay nada que revisar.',
      intro: 'El precio anterior de un descuento puede ser, como máximo, el precio más bajo de los 30 días antes de que empiece. La regla se aplica por canal y sitio, con los días según la zona horaria del sitio; la base de datos rechaza un anuncio que la infrinja.',
      checkTitle: 'Revisar un descuento antes de anunciarlo',
      fields: { offer: 'Oferta', reference: 'Precio anterior indicado', sale: 'Precio con descuento', startsAt: 'Inicio del descuento', endsAt: 'Fin del descuento (opcional)' },
      check: 'Revisar', checking: 'Revisando…', announce: 'Anunciar descuento', announcing: 'Anunciando…',
      verdicts: { COMPLIANT: 'Revisión superada', VIOLATION: 'Revisión no superada', UNVERIFIED: 'No verificable' }, announceTitle: '¿Anunciar este descuento?', announceConfirm: 'El descuento y su revisión se guardan como prueba y no se pueden eliminar.',
      announced: 'Descuento anunciado y guardado con su revisión.',
      violation: (reference: string, lowest: string, days: number) => `Este descuento infringe la regla: el precio anterior indicado (${reference}) supera el precio más bajo (${lowest}) de los últimos ${days} días.`,
      compliant: (reference: string, lowest: string) => `El precio anterior indicado (${reference}) no supera el precio más bajo (${lowest}) de la ventana.`,
      unverified: 'No se puede verificar: el historial de precios no cubre toda la ventana.',
      statuses: {
        OK: (_since: string) => 'El historial de precios cubre toda la ventana de 30 días.',
        INCOMPLETE_HISTORY: (since: string) => `El historial de precios solo empieza a partir de ${since}; el precio más bajo antes de esa fecha es desconocido.`,
        NO_PRICE_HISTORY: (_since: string) => 'No tenemos ningún precio de esta oferta antes del inicio del descuento.',
        TIME_ZONE_UNKNOWN: (_since: string) => 'La zona horaria del sitio no está definida: no se pueden contar los días del sitio.',
        WINDOW_OPEN: (_since: string) => 'El descuento empieza más adelante: los precios hasta su inicio aún no se conocen; vuelva a revisarlo cuando empiece.',
        EXTERNAL_CHANGES: (_since: string) => 'Se detectaron en la ventana precios definidos fuera de TMPrice: están incluidos, pero la revisión no es fiable.',
      },
      window: (from: string, to: string, tz: string) => `Ventana ${from} – ${to} (${tz})`,
      windowUnknown: 'Ventana desconocida',
      lowest: 'Precio más bajo en la ventana',
      period: (from: string, to: string | null) => (to ? `${from} – ${to}` : `desde ${from}`),
      reportTitle: 'Descuentos anunciados',
      headline: (c: { COMPLIANT: number; VIOLATION: number; UNVERIFIED: number }) => `Correctos ${c.COMPLIANT} · incorrectos ${c.VIOLATION} · no verificables ${c.UNVERIFIED}`,
      columns: { offer: 'Oferta', reference: 'Precio anterior', sale: 'Precio con descuento', period: 'Período', atAnnouncement: 'Al anunciar', now: 'Revisado de nuevo ahora' },
      empty: 'Todavía no hay descuentos anunciados. Antes de anunciar un descuento con un precio "antes", revíselo arriba: el precio anterior puede ser como máximo el precio más bajo de la oferta en los 30 días anteriores al inicio del descuento. Los descuentos anunciados y su revisión aparecen aquí.',
      evidenceByOffer: (n: number) => `La prueba se exporta por oferta (${n} en el catálogo): un reclamo siempre se refiere a una sola oferta.`,
      evidenceTitle: 'Prueba: historial de precios de un período',
      evidenceHint: 'Días del sitio con el precio más bajo, el más alto, el primero y el último; las correcciones están marcadas. El archivo lleva una suma de verificación SHA-256.',
      evidenceFrom: 'Desde', evidenceTo: 'Hasta', evidenceAll: 'todas las ofertas', download: 'Descargar CSV',
      depth: {
        title: 'Cuánto historial de precios vemos',
        notAGuarantee: 'Este módulo no garantiza el cumplimiento. Revisa con el historial de precios que conocemos y muestra cuánto abarca.',
        seen: (days: number, since: string) => `Vemos ${days} ${days === 1 ? 'día' : 'días'} de historial de precios de esta oferta (desde ${since}).`,
        none: 'No vemos historial de precios de esta oferta.',
        reliableShort: 'Fiable', incompleteShort: 'Incompleta', reliable: 'La revisión es fiable para el historial que conocemos.',
        incomplete: {
          INCOMPLETE_HISTORY: (days: number, needed: number) => `La revisión está incompleta: la ventana necesita ${needed} días y vemos ${days}.`,
          NO_PRICE_HISTORY: (_days: number, _needed: number) => 'La revisión está incompleta: no conocemos ningún precio de esta oferta.',
          EXTERNAL_CHANGES: (_days: number, _needed: number) => 'La revisión está incompleta: en la ventana se definieron precios fuera de TMPrice.',
          WINDOW_OPEN: (_days: number, _needed: number) => 'La revisión está incompleta: el descuento empieza más adelante y los precios hasta entonces aún no se conocen.',
          TIME_ZONE_UNKNOWN: (_days: number, _needed: number) => 'La revisión está incompleta: el límite del día del sitio no está definido.',
        },
        external: (n: number) => `Se detectaron en la ventana ${n} ${n === 1 ? 'cambio de precio hecho' : 'cambios de precio hechos'} fuera de TMPrice; se incluyen en el precio más bajo.`,
        limit: 'No se ven los precios definidos en el panel de vendedor del canal o con otra herramienta que nuestra conciliación no detectó.',
        columns: { offer: 'Oferta', seen: 'Historial que vemos', reliability: 'Revisión' },
      },
      cannotCheckTitle: 'Lo que este módulo no puede revisar',
      cannotCheck: [
        'Precios definidos fuera de TMPrice (en el panel de vendedor del canal o con otra herramienta) antes de conectar la oferta: el historial empieza con nuestro primer precio.',
        'Descuentos que muestra el propio canal (precios tachados, cupones, ofertas relámpago) y que no se anunciaron aquí.',
        'Sitios sin zona horaria confirmada (amazon.com, eBay US): no se pueden contar los días del sitio.',
        'Si el canal mostró de verdad el precio anterior indicado: el canal no devuelve el precio de referencia mostrado.',
        'Rebajas de precio sin precio anterior indicado y excepciones para productos perecederos o rebajas graduales: es una valoración jurídica, no una regla de precios.',
      ],
    },
    stop: {
      pageTitle: 'Detener precios',
      // Шаг 96 (А10): первой строкой — что пауза безопасна
      pauseSafe: 'Pausar es seguro: los precios actuales se quedan como están y puede reanudar en cualquier momento con una nota.',
      humanTitle: 'Detención por una persona',
      humanIntro: 'Detiene TODOS los cambios de precio, sin excepciones, incluidos los precios fijos y los basados en margen. Una detención de todo el espacio de trabajo también abarca las cuentas de canal que se conecten después. Solo una persona, con una nota, puede reanudarla.',
      systemTitle: 'Suspensiones de sitios por el sistema',
      systemIntro: 'La revisión de datos suspende solo los precios basados en la competencia cuando un sitio entrega datos defectuosos. Una muestra nueva la levanta automáticamente donde el canal permite consultar; en Amazon no se consulta a la competencia, así que solo una persona puede levantarla.',
      distrustTitle: 'Canales marcados como no confiables por el sistema',
      distrustIntro: 'El canal no aplica nuestras cifras tal como las enviamos; por ejemplo, sumó impuestos a un precio que ya los incluía. Un precio fijo seguiría el mismo camino defectuoso, así que se retienen TODOS los precios y el umbral de precio del canal. Solo puede levantarla una persona con permiso, autenticación de dos factores (2FA) y una nota.',
      activeDistrusts: 'Desconfianzas activas', distrustHistory: 'Desconfianzas levantadas', releaseDistrust: 'Volver a confiar',
      distrustHolds: 'Retiene todos los precios, incluidos los fijos y los basados en margen, y el umbral de precio del canal',
      haltManualOnly: (channel: string) => `${channel} no ofrece muestras de la competencia: solo una persona puede levantar esta suspensión`,
      // Шаг 157 (#28): строка состояния Stop pricing и одна строка, пока системных остановок нет
      headline: { running: 'Los precios están funcionando', runningShadow: 'Los precios están funcionando (modo sombra: no se envía nada)', runningSomeShadow: (n: number, total: number) => `Los precios están funcionando (${n} de ${total} cuentas de canal en modo sombra: desde ${n === 1 ? 'ella' : 'ellas'} no se envía nada)`, stopped: (scope: string, by: string, when: string, note: string) => `Detenido: ${scope} — por ${by}, ${when}. Nota: ${note}`, more: (n: number) => `${n} ${n === 1 ? 'detención más' : 'detenciones más'}`, halts: (n: number) => `${n} ${n === 1 ? 'sitio suspendido' : 'sitios suspendidos'} por el sistema`, distrusts: (n: number) => `${n} ${n === 1 ? 'canal no confiable' : 'canales no confiables'} según el sistema` },
      systemNone: 'El sistema no ha detenido ningún precio.', systemHow: 'Cómo detiene el sistema los precios',
      kindsTitle: 'Tres tipos de detención',
      kindsColumns: { kind: 'Tipo', holds: 'Qué retiene', setBy: 'Quién la activa', release: 'Cómo termina', active: 'Activas' },
      kinds: {
        HUMAN: { title: 'Detención por una persona', holds: 'Todos los precios', setBy: 'Propietario o gerente, con una nota', release: 'Propietario o gerente, con una nota y autenticación de dos factores (2FA)' },
        SYSTEM_HALT: { title: 'Suspensión del sitio', holds: 'Solo los precios basados en la competencia', setBy: 'Sistema: datos de entrada defectuosos', release: 'Muestra nueva donde el canal lo permite; si no, una persona' },
        CHANNEL_DISTRUST: { title: 'Desconfianza en el canal', holds: 'Todos los precios y el umbral de precio del canal', setBy: 'Sistema: el canal cambia nuestras cifras', release: 'Solo una persona: el propietario o un gerente, con autenticación de dos factores (2FA) y nota' },
      },
      running: 'Funcionando', stopped: 'Detenido', stoppedAt: (when: string) => `detenido ${when}`, coveredBy: (label: string, since: string) => `Detenido por: ${label} desde ${since}`,
      stillStoppedBy: (label: string) => `También detenido por: ${label}. Reanudar esta detención deja aquella en su lugar.`,
      stopTenant: 'Detener todo el espacio de trabajo', stopTarget: 'Detener', resume: 'Reanudar', release: 'Levantar',
      activeStops: 'Detenciones activas', stopHistory: 'Reanudadas', activeHalts: 'Suspensiones activas', haltHistory: 'Suspensiones levantadas', none: 'Ninguna.', noAccounts: 'Todavía no hay cuentas de canal.', noneStops: 'No hay detenciones activas: los precios cambian con normalidad.', noneHalts: 'Ningún sitio está suspendido: los precios basados en la competencia cambian con normalidad.', noneDistrusts: 'Se confía en todos los canales: no hay precios retenidos.',
      by: (who: string) => `Por: ${who}`, noteLabel: (note: string) => `Nota: “${note}”`, notStoppedTitle: 'No se detiene:',
      noRight: 'Su rol puede ver esta pantalla, pero no detener ni reanudar los precios.',
      tenantTitle: 'Todo el espacio de trabajo', sameCover: (n: number, labels: readonly string[]) => `Cubren ${n === 1 ? 'la misma oferta' : `las mismas ${n} ofertas`}: ${labels.join(', ')}.`, narrowerTitle: 'Detener solo una cuenta de canal o un sitio', accountsTitle: 'Cuentas de canal', storefrontsTitle: 'Sitios',
      impact: (prices: number, pending: number) => `Todos los precios de ${prices} ${prices === 1 ? 'oferta' : 'ofertas'} dejan de cambiar${pending ? `; ${pending} ${pending === 1 ? 'actualización de precio en cola no se envía' : 'actualizaciones de precio en cola no se envían'}` : ''}`,
      done: {
        where: { TENANT: (_label: string) => 'en todo el espacio de trabajo', CHANNEL_ACCOUNT: (label: string) => `en la ${label}`, STOREFRONT: (label: string) => `en ${label}` },
        stopped: (n: number, where: string) => `${n === 1 ? '1 oferta detenida' : `${n} ofertas detenidas`} ${where}. Los precios se mantienen.`,
        stoppedNone: (where: string) => `La detención ${where} está activa. Ninguna oferta tenía allí precios automáticos.`,
        queued: (n: number) => ` ${n} ${n === 1 ? 'actualización de precio en cola no se envía' : 'actualizaciones de precio en cola no se envían'}.`,
        resumed: (n: number, where: string) => `Los precios automáticos funcionan de nuevo para ${n} ${n === 1 ? 'oferta' : 'ofertas'} ${where}.`,
        resumedScope: (where: string) => `Los precios automáticos funcionan de nuevo ${where}.`,
        resumedNone: (where: string) => `La detención ${where} se levantó. Ninguna oferta tiene allí precios automáticos.`,
        lifted: (where: string) => `La detención ${where} se levantó, pero los precios se mantienen.`,
        stillStopped: (labels: readonly string[]) => ` Sigue detenido: ${labels.join(', ')}.`,
        halted: (labels: readonly string[]) => ` Los precios que siguen a la competencia aún esperan: el sistema suspendió ${labels.join(', ')}.`,
      },
      wholeTenant: 'todo el espacio de trabajo', account: (channel: string) => `cuenta de ${channel}`, storefront: (_channel: string, storefront: string) => storefront,
      unknownMember: 'miembro desconocido', you: (role: string) => `${role} (usted)`,
      releasedBy: (when: string, who: string, note: string) => `${when} por ${who}${note ? `: “${note}”` : ''}`,
      haltReview: (when: string) => `Revisión con una muestra nueva después de ${when}`, haltReleasedAuto: (when: string) => `automáticamente por una muestra nueva ${when}`,
      notStopped: ['Sincronización de inventario', 'Una actualización ya enviada al canal: se acepta su resultado'],
      auditTitle: 'Registro de auditoría: detenciones, roles y eventos del canal',
      auditColumns: { when: 'Cuándo', action: 'Acción', who: 'Iniciado por', subject: 'Sobre', note: 'Nota' },
      // Шаг 191 (B): пустой журнал — за выбранный период; что журнал содержит, говорит его заголовок
      auditEmpty: 'No se encontraron eventos en el rango de fechas seleccionado.',
      auditActions: { 'pricing.stop_created': 'Precios detenidos', 'pricing.stop_released': 'Precios reanudados', 'pricing.halt_created': 'Sitio suspendido por el sistema', 'pricing.halt_released': 'Suspensión del sitio levantada', 'pricing.distrust_created': 'Canal marcado como no confiable por el sistema: todos los precios retenidos', 'pricing.distrust_released': 'Desconfianza en el canal levantada', 'membership.role_changed': 'Rol cambiado', 'channel.offer_unpublished': 'Oferta despublicada: precio no competitivo' },
      /** Шаг 89: почему канал снял предложение — словами и с ценой «в другом месте», если канал её назвал */
      offerUnpublishedDetail: (elsewhere: string | null) => `El mismo producto está más barato en otro lugar${elsewhere ? ` (${elsewhere})` : ''}: en otro canal o vendido por el propio Walmart. TMPrice no cambia el precio por usted aquí.`,
      /** Шаг 88 [Р-213]: чья роль и как сменилась — прежняя и новая роль; в памяти стенда адреса участника нет */
      roleChanged: (member: string | null, from: string, to: string) => (member ? `${member}: ${from} → ${to}` : `${from} → ${to}`),
      system: 'Sistema',
      confirmTitle: (label: string) => `¿Detener todos los cambios de precio: ${label}?`,
      confirmTenant: (impact: string) => `${impact}. La detención también abarca las cuentas de canal que se conecten después. El propietario o un gerente pueden reanudarla con autenticación de dos factores (2FA).`,
      confirmChannel: (impact: string) => `${impact}. El propietario o un gerente pueden reanudarla con una nota.`,
    },
  },
};
