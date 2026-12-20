import { can, type StopScope } from '@repracer/pricing-model';
import type { PageInfo } from './page.ts';
import type { Messages } from './i18n/index.ts';
import type { ConsoleAuditRow, ConsoleDistrustRow } from '@repracer/pricing-pipeline';
import { accountNameIfAmbiguous, channelOf, gap, storefrontChip, storefrontName, type ConsoleHalt, type ConsoleScope, type ConsoleStop, type Gap, type StandWorld, type StorefrontChip, type Tone } from './world.ts';

/**
 * Экран E: три вида остановки, у каждого своя таблица, своя причина и свой путь снятия.
 *  - Остановка человеком (kill switch, price_stop) — все изменения цен без исключений; тенант — самостоятельный объект [Р-69, Р-70].
 *  - Системная остановка витрины по испорченным входным данным (pricing_halt) — только цены из данных конкурентов [Р-51]; снимается
 *    свежей выборкой, если канал её даёт, или вручную [Р-52]; у Amazon выборки нет — только вручную [Р-119].
 *  - Остановка по недоверию каналу (channel_distrust) — сломана трансляция цены в канал: все цены, включая фиксированные и маржинальные,
 *    и порог цены канала; ставит система, снимает только человек с правом, от своего имени, со вторым фактором и заметкой [Р-118].
 * Права — по роли зрителя: остановить — владелец и оператор; возобновить тенант — владелец; снять недоверие — владелец и администратор.
 */

export type StopTarget =
  | { kind: 'TENANT' }
  | { kind: 'CHANNEL_ACCOUNT'; channelAccountId: string }
  | { kind: 'STOREFRONT'; channelAccountId: string; marketplace: string };

export interface StopImpact {
  /** Предложений с автоматической ценой, все цены которых остановятся */
  prices: number;
  /** Ждущих записей, которые не будут отправлены */
  pendingWritesDropped: number;
  text: string;
}

export interface StopCard {
  stopId: string;
  scope: StopScope;
  scopeLabel: string;
  since: string;
  by: string;
  note: string;
  released: string | null;
  canResume: boolean;
}

export interface HaltCard {
  haltId: string;
  scopeLabel: string;
  reason: string;
  since: string;
  review: string;
  released: string | null;
  canRelease: boolean;
}

export interface DistrustCard {
  distrustId: string;
  scopeLabel: string;
  reason: string;
  since: string;
  /** Что держит: все цены и порог цены канала */
  holds: string;
  released: string | null;
  canRelease: boolean;
}

/** Три вида остановки рядом: что держит, кто ставит, кто и как снимает */
export interface StopKindRow {
  kind: 'HUMAN' | 'SYSTEM_HALT' | 'CHANNEL_DISTRUST';
  title: string;
  holds: string;
  setBy: string;
  release: string;
  active: number;
}

export interface TargetCard {
  target: StopTarget;
  label: string;
  /** Действующая остановка, которая покрывает цель (может быть шире — остановка тенанта) */
  coveredBy: StopCard | null;
  /**
   * Шаг 191 (E2): остановка ровно этой цели — её Resume стоит в карточке, без прокрутки до «Active stops». Права и второй фактор — у сервера
   * и базы [Р-257]; кнопка — только при праве роли (`ownStop.canResume`)
   */
  ownStop: StopCard | null;
  /** Шаг 191 (E2): у цели есть своя остановка и ещё более широкая — снятие своей её не снимает, карточка говорит это словами */
  stillStoppedBy: string | null;
  impact: StopImpact;
  canStop: boolean;
}

/** Запись журнала аудита остановок [Р-76]: кто (роль в момент действия), что, где, с какой заметкой */
/** Шаг 93: как назван участник журнала — имя из базы, иначе из справочника показа мира, иначе адрес */
function personName(a: { memberEmail?: string | null; memberName?: string | null }, world: { people?: Readonly<Record<string, string>> }): string | null {
  return a.memberName ?? (a.memberEmail ? world.people?.[a.memberEmail] ?? a.memberEmail : null);
}

export interface AuditCard {
  at: string;
  action: string;
  actor: string;
  scope: string;
  note: string | null;
  /** Шаг 89: объяснение события канала — не заметка человека, поэтому без кавычек «Note» */
  detail?: string | null;
  /** Шаг 93: адрес человека, названного в ячейке по имени, — подсказкой при наведении */
  scopeHint?: string | null;
  /** Шаг 111 [Р-237]: предмет — предложение: имя продукта и чип витрины на экране; `scope` целиком — в файле выгрузки журнала */
  scopeUnit?: { name: string; storefront: StorefrontChip } | null;
}

export interface StopView {
  worldId: string;
  permissions: { canStop: boolean; canResumeTenant: boolean; canResumeChannel: boolean; canReleaseHalt: boolean; canReleaseDistrust: boolean };
  kinds: StopKindRow[];
  tenant: TargetCard;
  accounts: TargetCard[];
  storefronts: TargetCard[];
  stops: { active: StopCard[]; history: StopCard[] };
  halts: { active: HaltCard[]; history: HaltCard[] };
  distrusts: { active: DistrustCard[]; history: DistrustCard[] };
  audit: AuditCard[];
  /** Шаг 104 [Р-229]: журнал аудита за период — страницей (прежде — последние 200 без листания) */
  auditPage?: PageInfo;
  notStopped: string[];
  gaps: Gap[];
  /** Шаг 157 (#28): строка состояния экрана — работает или что остановлено, кем, когда, с какой запиской; системные остановки — следом */
  headline: { tone: Tone; text: string };
  /** Шаг 157 (#28): системных остановок и недоверия нет и не было — разделы одной строкой, пояснения по раскрытию */
  systemQuiet: boolean;
  /**
   * Трек R, R5: аккаунты и витрины покрывают ровно те же предложения, что всё пространство (то же число предложений и ждущих записей,
   * своих остановок нет) — вместо трёх одинаковых карточек одна строка «These cover the same N offers: …»; иначе — null
   */
  sameCover: string | null;
}

export interface StopPlan {
  target: StopTarget;
  alreadyActive: boolean;
  impact: StopImpact;
  confirmTitle: string;
  confirmText: string;
}

function scopesOf(world: StandWorld, target: StopTarget): ConsoleScope[] {
  return world.state.scopes.filter((s) => target.kind === 'TENANT'
    || (s.channelAccountId === target.channelAccountId && (target.kind === 'CHANNEL_ACCOUNT' || s.marketplace === target.marketplace)));
}

function impactOf(world: StandWorld, scopes: readonly ConsoleScope[], m: Messages): StopImpact {
  const ids = new Set(scopes.filter((s) => s.pricingMode === 'ENGINE').map((s) => s.writeScopeId));
  const pending = world.state.writes.filter((w) => ids.has(w.writeScopeId) && (w.status === 'PENDING' || (w.status === 'FAILED' && w.nextAttemptAt))).length;
  return { prices: ids.size, pendingWritesDropped: pending, text: m.ui.stop.impact(ids.size, pending) };
}

/**
 * Влияние остановки на цель. Шаг 67 (OQ-248): у мира без каталога — фактами базы по аккаунту и витрине (то же правило: включённые
 * движком предложения цели и ждущие записи цены у них), а не проходом по каталогу целиком
 */
function impactFor(world: StandWorld, target: StopTarget, m: Messages): StopImpact {
  const f = world.catalogFacts?.stopImpact;
  if (!f) return impactOf(world, scopesOf(world, target), m);
  const rows = f.filter((r) => target.kind === 'TENANT'
    || (r.channelAccountId === target.channelAccountId && (target.kind === 'CHANNEL_ACCOUNT' || r.marketplace === target.marketplace)));
  const prices = rows.reduce((n, r) => n + r.enginePrices, 0);
  const pending = rows.reduce((n, r) => n + r.pendingWrites, 0);
  return { prices, pendingWritesDropped: pending, text: m.ui.stop.impact(prices, pending) };
}

function sameTarget(stop: ConsoleStop, target: StopTarget): boolean {
  if (stop.scope !== target.kind) return false;
  if (target.kind === 'TENANT') return true;
  return stop.channelAccountId === target.channelAccountId && (target.kind === 'CHANNEL_ACCOUNT' || stop.marketplace === target.marketplace);
}

function covers(stop: ConsoleStop, target: StopTarget): boolean {
  if (stop.releasedAt !== null) return false;
  if (stop.scope === 'TENANT') return true;
  if (target.kind === 'TENANT') return false;
  if (stop.channelAccountId !== target.channelAccountId) return false;
  return stop.scope === 'CHANNEL_ACCOUNT' || (target.kind === 'STOREFRONT' && stop.marketplace === target.marketplace);
}

function memberLabel(world: StandWorld, membershipId: string | null, m: Messages): string {
  if (!membershipId) return m.ui.stop.unknownMember;
  const member = world.state.members.find((x) => x.membershipId === membershipId);
  const role = member ? m.values[member.role] : m.ui.stop.unknownMember;
  return membershipId === world.viewer.membershipId ? m.ui.stop.you(role) : role;
}

function targetLabel(world: StandWorld, target: StopTarget | ConsoleStop, m: Messages): string {
  const kind = 'kind' in target ? target.kind : target.scope;
  if (kind === 'TENANT') return m.ui.stop.wholeTenant;
  const accountId = 'kind' in target ? (target as { channelAccountId: string }).channelAccountId : (target as ConsoleStop).channelAccountId!;
  const channel = m.values[channelOf(world, accountId) as keyof typeof m.values] ?? channelOf(world, accountId);
  // Шаг 196.2 (D-05): два аккаунта одного канала — карточка и строка состояния называют, какой аккаунт (как Channels)
  const named = (label: string) => { const name = accountNameIfAmbiguous(world, accountId); return name ? `${label} · ${name}` : label; };
  if (kind === 'CHANNEL_ACCOUNT') return named(m.ui.stop.account(channel));
  const marketplace = 'kind' in target ? (target as { marketplace: string }).marketplace : (target as ConsoleStop).marketplace!;
  return named(m.ui.stop.storefront(channel, storefrontName(channelOf(world, accountId), marketplace, m)));
}


function stopCard(world: StandWorld, s: ConsoleStop, m: Messages): StopCard {
  const role = world.viewer.role;
  return {
    stopId: s.stopId, scope: s.scope, scopeLabel: targetLabel(world, s, m), since: m.when(s.stoppedAt), by: memberLabel(world, s.stoppedByMembershipId, m), note: s.note,
    released: s.releasedAt ? m.ui.stop.releasedBy(m.when(s.releasedAt), memberLabel(world, s.releasedByMembershipId, m), s.releaseNote ?? '') : null,
    canResume: s.releasedAt === null && can(role, s.scope === 'TENANT' ? 'RESUME_TENANT_STOP' : 'RESUME_CHANNEL_STOP'),
  };
}

/**
 * Шаг 146 (#34): часть «остановки» строки состояния — ровно то, что Stop pricing показывает действующим (три вида), и действующая остановка
 * человеком всего пространства с тем же «кто» и «когда», что у её карточки
 */
export function statusStops(world: StandWorld, m: Messages): { active: number; tenant: { by: string; stoppedAt: string } | null } {
  const active = world.state.stops.filter((x) => x.releasedAt === null);
  const tenant = active.find((x) => x.scope === 'TENANT') ?? null;
  return {
    active: active.length + world.state.halts.filter((x) => x.releasedAt === null).length + world.state.distrusts.filter((x) => x.releasedAt === null).length,
    tenant: tenant ? { by: memberLabel(world, tenant.stoppedByMembershipId, m), stoppedAt: tenant.stoppedAt } : null,
  };
}

function haltCard(world: StandWorld, h: ConsoleHalt, m: Messages): HaltCard {
  const review = [...world.state.haltReviews].reverse().find((r) => r.haltId === h.haltId && r.outcome === 'RELEASED');
  const channel = m.values[channelOf(world, h.channelAccountId) as keyof typeof m.values] ?? channelOf(world, h.channelAccountId);
  return {
    haltId: h.haltId,
    scopeLabel: h.marketplace === null ? m.ui.stop.account(channel) : m.ui.stop.storefront(channel, storefrontName(channelOf(world, h.channelAccountId), h.marketplace, m)),
    reason: m.values[h.reasonCode], since: m.when(h.haltedAt),
    review: h.releasedAt ? ''
      : world.accounts.find((a) => a.channelAccountId === h.channelAccountId)?.haltRelease === 'MANUAL_ONLY' ? m.ui.stop.haltManualOnly(channel) : m.ui.stop.haltReview(m.when(h.nextReviewAt)),
    released: h.releasedAt
      ? h.releasedKind === 'AUTO' ? m.ui.stop.haltReleasedAuto(m.when(h.releasedAt)) : m.ui.stop.releasedBy(m.when(h.releasedAt), memberLabel(world, review?.membershipId ?? null, m), review?.note ?? '')
      : null,
    canRelease: h.releasedAt === null && can(world.viewer.role, 'RELEASE_CHANNEL_HALT'),
  };
}

function distrustCard(world: StandWorld, d: ConsoleDistrustRow, m: Messages): DistrustCard {
  const channel = m.values[channelOf(world, d.channelAccountId) as keyof typeof m.values] ?? channelOf(world, d.channelAccountId);
  return {
    distrustId: d.distrustId,
    scopeLabel: d.marketplace === null ? m.ui.stop.account(channel) : m.ui.stop.storefront(channel, storefrontName(channelOf(world, d.channelAccountId), d.marketplace, m)),
    reason: m.values[d.reasonCode as keyof typeof m.values] ?? d.reasonCode, since: m.when(d.detectedAt), holds: m.ui.stop.distrustHolds,
    released: d.releasedAt ? m.ui.stop.releasedBy(m.when(d.releasedAt), memberLabel(world, d.releasedByMembershipId, m), d.releaseNote ?? '') : null,
    canRelease: d.releasedAt === null && can(world.viewer.role, 'RELEASE_CHANNEL_DISTRUST'),
  };
}

function targetCard(world: StandWorld, target: StopTarget, m: Messages): TargetCard {
  const covering = world.state.stops.filter((s) => covers(s, target))
    .sort((a, b) => ({ TENANT: 0, CHANNEL_ACCOUNT: 1, STOREFRONT: 2 }[a.scope] - { TENANT: 0, CHANNEL_ACCOUNT: 1, STOREFRONT: 2 }[b.scope]))[0];
  const own = world.state.stops.find((s) => s.releasedAt === null && sameTarget(s, target)) ?? null;
  return {
    target, label: targetLabel(world, target, m), coveredBy: covering ? stopCard(world, covering, m) : null,
    ownStop: own ? stopCard(world, own, m) : null,
    stillStoppedBy: own && covering && covering.stopId !== own.stopId ? m.ui.stop.stillStoppedBy(targetLabel(world, covering, m)) : null,
    impact: impactFor(world, target, m), canStop: !covering && can(world.viewer.role, 'STOP_PRICING'),
  };
}

/** Р-154: аудит — последние события (свежие первыми) отдельным запросом, а не весь журнал тенанта в состоянии */
/**
 * Трек R, R5: `writeModes` — режимы записи аккаунтов, как их знает хранилище (у мира стенда и демо в списке аккаунтов режима нет —
 * тот же источник, что у Offers, шаг 148); без него — режим из списка мира
 */
export function stopView(world: StandWorld, audit: readonly ConsoleAuditRow[], m: Messages, writeModes?: ReadonlyMap<string, 'SHADOW' | 'LIVE'>): StopView {
  const role = world.viewer.role;
  const view: StopView = {
    worldId: world.id,
    permissions: {
      canStop: can(role, 'STOP_PRICING'), canResumeTenant: can(role, 'RESUME_TENANT_STOP'),
      canResumeChannel: can(role, 'RESUME_CHANNEL_STOP'), canReleaseHalt: can(role, 'RELEASE_CHANNEL_HALT'), canReleaseDistrust: can(role, 'RELEASE_CHANNEL_DISTRUST'),
    },
    kinds: (['HUMAN', 'SYSTEM_HALT', 'CHANNEL_DISTRUST'] as const).map((kind): StopKindRow => ({
      kind, ...m.ui.stop.kinds[kind],
      active: kind === 'HUMAN' ? world.state.stops.filter((x) => x.releasedAt === null).length
        : kind === 'SYSTEM_HALT' ? world.state.halts.filter((x) => x.releasedAt === null).length
          : world.state.distrusts.filter((x) => x.releasedAt === null).length,
    })),
    tenant: targetCard(world, { kind: 'TENANT' }, m),
    accounts: world.accounts.map((a) => targetCard(world, { kind: 'CHANNEL_ACCOUNT', channelAccountId: a.channelAccountId }, m)),
    storefronts: world.accounts.flatMap((a) => a.marketplaces.map((mk) => targetCard(world, { kind: 'STOREFRONT', channelAccountId: a.channelAccountId, marketplace: mk }, m))),
    stops: {
      active: world.state.stops.filter((s) => s.releasedAt === null).map((s) => stopCard(world, s, m)),
      history: world.state.stops.filter((s) => s.releasedAt !== null).map((s) => stopCard(world, s, m)),
    },
    halts: {
      active: world.state.halts.filter((h) => h.releasedAt === null).map((h) => haltCard(world, h, m)),
      history: world.state.halts.filter((h) => h.releasedAt !== null).map((h) => haltCard(world, h, m)),
    },
    distrusts: {
      active: world.state.distrusts.filter((d) => d.releasedAt === null).map((d) => distrustCard(world, d, m)),
      history: world.state.distrusts.filter((d) => d.releasedAt !== null).map((d) => distrustCard(world, d, m)),
    },
    audit: auditCards(world, audit, m),
    notStopped: m.ui.stop.notStopped,
    gaps: world.state.distrusts.length > 0 ? [gap(m, 'DISTRUST_DETAILS')] : [],
    headline: stopHeadline(world, m, writeModes),
    systemQuiet: world.state.halts.length === 0 && world.state.distrusts.length === 0,
    sameCover: null,
  };
  return { ...view, sameCover: sameCover(view, m) };
}

/**
 * Трек R, R5: покрытия совпадают, когда у каждой карточки аккаунта и витрины — то же влияние, что у всего пространства (а влияние меньшей
 * области — подмножество большей, поэтому равные числа — те же предложения), и ни у одной нет своей остановки или остановки шире, чем у
 * пространства. Ноль предложений — сказать «те же» не о чем
 */
function sameCover(view: StopView, m: Messages): string | null {
  const t = view.tenant;
  const narrower = [...view.accounts, ...view.storefronts];
  if (narrower.length === 0 || t.impact.prices === 0) return null;
  const same = narrower.every((c) => c.impact.prices === t.impact.prices && c.impact.pendingWritesDropped === t.impact.pendingWritesDropped
    && c.ownStop === null && c.stillStoppedBy === null && (c.coveredBy?.stopId ?? null) === (t.coveredBy?.stopId ?? null));
  return same ? m.ui.stop.sameCover(t.impact.prices, [t.label, ...narrower.map((c) => c.label)]) : null;
}

/**
 * Шаг 157 (#28): одна строка состояния Stop pricing. Остановка всего пространства — первой (она перекрывает остальные), её кто, когда и
 * записка — те же, что у карточки; ещё остановки — числом; системные остановки и недоверие — следом. Тон: человек остановил — stop,
 * только система — внимание, ничего — ok
 */
function stopHeadline(world: StandWorld, m: Messages, writeModes?: ReadonlyMap<string, 'SHADOW' | 'LIVE'>): { tone: Tone; text: string } {
  const h = m.ui.stop.headline;
  const active = world.state.stops.filter((x) => x.releasedAt === null).sort((a, b) => Number(b.scope === 'TENANT') - Number(a.scope === 'TENANT'));
  const halts = world.state.halts.filter((x) => x.releasedAt === null).length;
  const distrusts = world.state.distrusts.filter((x) => x.releasedAt === null).length;
  const first = active[0] ? stopCard(world, active[0], m) : null;
  // Трек R, R5: работающее пространство в тени говорит это в той же строке — «работает» без оговорки читалось как «цены уходят в магазин»
  const shadow = world.accounts.filter((a) => (writeModes?.get(a.channelAccountId) ?? a.writeMode) === 'SHADOW').length;
  const running = shadow === 0 ? h.running : shadow === world.accounts.length ? h.runningShadow : h.runningSomeShadow(shadow, world.accounts.length);
  const parts = [
    first ? h.stopped(first.scopeLabel, first.by, first.since, first.note) : running,
    ...(active.length > 1 ? [h.more(active.length - 1)] : []),
    ...(halts > 0 ? [h.halts(halts)] : []),
    ...(distrusts > 0 ? [h.distrusts(distrusts)] : []),
  ];
  return { tone: first ? 'stop' : halts + distrusts > 0 ? 'warn' : 'ok', text: parts.join(' · ') };
}

/**
 * Журнал аудита карточками — что, кто и о чём словами экрана. Шаг 104 [Р-229]: та же функция даёт слова файлу выгрузки журнала, чтобы
 * файл не расходился с экраном
 */
export function auditCards(world: StandWorld, audit: readonly ConsoleAuditRow[], m: Messages): AuditCard[] {
  return audit.map((a): AuditCard => (a.action === 'channel.offer_unpublished' ? {
      // Шаг 89: событие канала — актёр канал, предмет — предложение словами (название или SKU · витрина), объяснение — почему
      at: m.when(a.at), action: m.ui.stop.auditActions[a.action],
      actor: (m.values as Record<string, string | undefined>)[a.channel ?? ''] ?? a.channel ?? m.ui.stop.system,
      scope: m.ui.common.unitLabel(a.offerName ?? '', storefrontName(a.channel ?? '', a.marketplace ?? '', m)),
      scopeUnit: { name: a.offerName ?? '', storefront: storefrontChip(world, a.channel ?? '', a.marketplace ?? '', m) },
      note: null, detail: m.ui.stop.offerUnpublishedDetail(a.elsewhere ? m.money(a.elsewhere.amountMinor, a.elsewhere.currency) : null),
    } : {
      at: m.when(a.at),
      action: m.ui.stop.auditActions[a.action],
      actor: a.actorType === 'SYSTEM' || !a.role ? m.ui.stop.system
        : a.membershipId === world.viewer.membershipId ? m.ui.stop.you(m.values[a.role]) : m.values[a.role],
      // Шаг 88 [Р-213]: смена роли — чья и как: прежняя роль → новая (роли — словами словаря)
      scope: a.action === 'membership.role_changed'
        ? m.ui.stop.roleChanged(personName(a, world), a.roleFrom ? m.values[a.roleFrom] : m.ui.stop.unknownMember, a.roleTo ? m.values[a.roleTo] : m.ui.stop.unknownMember)
        : a.scope === null ? m.ui.stop.wholeTenant
        : targetLabel(world, { scope: a.scope, channelAccountId: a.channelAccountId, marketplace: a.marketplace } as ConsoleStop, m),
      note: a.note,
      // Шаг 93: участник назван по имени — его адрес подсказкой
      ...(a.action === 'membership.role_changed' && a.memberEmail && personName(a, world) !== a.memberEmail ? { scopeHint: a.memberEmail } : {}),
    }));
}

const targetOf = (s: ConsoleStop): StopTarget => (s.scope === 'TENANT' ? { kind: 'TENANT' }
  : s.scope === 'CHANNEL_ACCOUNT' ? { kind: 'CHANNEL_ACCOUNT', channelAccountId: s.channelAccountId! }
  : { kind: 'STOREFRONT', channelAccountId: s.channelAccountId!, marketplace: s.marketplace! });
const whereOf = (world: StandWorld, target: StopTarget, m: Messages) => m.ui.stop.done.where[target.kind](targetLabel(world, target, m));

/** Шаг R7 (трек R): подтверждение остановки — сколько предложений и где; цены стоят, ждавшие записи не уходят */
export function stopDoneText(world: StandWorld, target: StopTarget, m: Messages): string {
  const t = m.ui.stop.done;
  const impact = impactFor(world, target, m);
  const where = whereOf(world, target, m);
  return (impact.prices === 0 ? t.stoppedNone(where) : t.stopped(impact.prices, where)) + (impact.pendingWritesDropped > 0 ? t.queued(impact.pendingWritesDropped) : '');
}

/**
 * Шаг R7 (трек R): подтверждение снятия — честное и при перекрытии: более широкая остановка (или недоверие каналу) продолжает держать цены,
 * более узкая держит свою витрину, системная — цены, следующие за конкурентами. Число предложений — только когда их не держит ничто другое
 */
export function resumeDoneText(world: StandWorld, stop: ConsoleStop, m: Messages): string {
  const t = m.ui.stop.done;
  const target = targetOf(stop);
  const where = whereOf(world, target, m);
  const at = (x: { channelAccountId: string; marketplace: string | null }): StopTarget => (x.marketplace === null ? { kind: 'CHANNEL_ACCOUNT', channelAccountId: x.channelAccountId }
    : { kind: 'STOREFRONT', channelAccountId: x.channelAccountId, marketplace: x.marketplace });
  const holds = (outer: StopTarget, inner: StopTarget): boolean => outer.kind === 'TENANT' || (inner.kind !== 'TENANT' && outer.channelAccountId === inner.channelAccountId
    && (outer.kind === 'CHANNEL_ACCOUNT' || (inner.kind === 'STOREFRONT' && inner.marketplace === outer.marketplace)));
  const labels = (targets: readonly StopTarget[]) => [...new Set(targets.map((x) => targetLabel(world, x, m)))];
  const others = [...world.state.stops.filter((s) => s.releasedAt === null && s.stopId !== stop.stopId).map(targetOf), ...world.state.distrusts.filter((d) => d.releasedAt === null).map(at)];
  const wider = others.filter((x) => holds(x, target));
  if (wider.length > 0) return t.lifted(where) + t.stillStopped(labels(wider));
  const narrower = others.filter((x) => holds(target, x));
  const halts = world.state.halts.filter((h) => h.releasedAt === null).map(at).filter((x) => holds(target, x) || holds(x, target));
  const prices = impactFor(world, target, m).prices;
  const head = prices === 0 ? t.resumedNone(where) : narrower.length + halts.length > 0 ? t.resumedScope(where) : t.resumed(prices, where);
  return head + (narrower.length > 0 ? t.stillStopped(labels(narrower)) : '') + (halts.length > 0 ? t.halted(labels(halts)) : '');
}

export function planStop(world: StandWorld, target: StopTarget, m: Messages): StopPlan {
  const impact = impactFor(world, target, m);
  const label = targetLabel(world, target, m);
  return {
    target, impact,
    alreadyActive: world.state.stops.some((s) => s.releasedAt === null && sameTarget(s, target)),
    confirmTitle: m.ui.stop.confirmTitle(label),
    confirmText: target.kind === 'TENANT' ? m.ui.stop.confirmTenant(impact.text) : m.ui.stop.confirmChannel(impact.text),
  };
}
