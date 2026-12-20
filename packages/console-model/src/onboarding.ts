import type { ChannelAccountRow, OnboardingPath, OnboardingProgressRow, OnboardingStep, OnboardingStepStatus } from '@repracer/pricing-pipeline';
// Шаг 76: функция шагов — из модуля типов хранилища, а не из входа пакета: вход тянет путь решения с `node:crypto`, и интерфейс консоли
// в браузере падал при загрузке (правило — scripts/browser-imports.mjs)
import { onboardingStepsOf } from '@repracer/pricing-pipeline/store';
import { can } from '@repracer/pricing-model';
import type { Messages } from './i18n/index.ts';
import { storefrontName, type StandWorld } from './world.ts';

/**
 * Р-149 (шаг 34): онбординг — направляемый путь, а не набор экранов. Экран показывает шаги в порядке, состояние каждого,
 * ВЫВЕДЕННОЕ из данных (а не из галочек), и место, с которого путь продолжается. Пропустить себестоимость нельзя [Р-131] —
 * можно только сузить набор предложений: и это единственное, что экран пишет сам.
 */

export interface OnboardingStepView {
  step: OnboardingStep;
  title: string;
  hint: string;
  done: boolean;
  current: boolean;
  /** «7 из 200» — сколько предложений набора прошло шаг */
  progress: string;
  doneCount: number;
  totalCount: number;
  /** Только у шага канала: хотя бы один аккаунт ждёт доступа [Р-150] */
  awaiting: boolean;
  /** Куда идти, чтобы сделать шаг — экран консоли; `param` — раздел экрана (шаг 95: импорт себестоимости — раздел Costs & floors) */
  goTo: { screen: string; param: string | null; label: string } | null;
}

/**
 * Итог задания включения, как его видит экран [Р-147: наружу идёт только `view`]. Отказанные предложения названы
 * ПОИМЁННО и с причиной словами — «не включено 50, смотрите список» без списка продавцу ничего не говорит.
 */
export interface EnableResultView {
  enabled: number;
  already: number;
  skipped: number;
  byCode: Array<{ code: string; title: string; count: number }>;
  /** Первые пятьдесят отказанных: название предложения и причины словами словаря */
  examples: Array<{ writeScopeId: string; label: string; reasons: string[] }>;
}

export interface ChannelAccountView {
  channelAccountId: string;
  channel: string;
  label: string;
  status: ChannelAccountRow['authStatus'];
  statusText: string;
  /** Р-150: чего не хватает, чтобы канал заработал, — перечнем, а не ошибкой и не пустотой. Код — для проверки, текст — продавцу */
  blockers: Array<{ code: ChannelAccountRow['accessBlockers'][number]; text: string }>;
  awaitingHint: string | null;
}

export interface OnboardingPathChoice {
  path: OnboardingPath;
  title: string;
  detail: string;
  /** Шаг 79: выбранный путь — отмечен на своей карточке */
  selected: boolean;
}

export interface OnboardingView {
  worldId: string;
  demo: boolean;
  intro: string;
  /** Р-152: выбранный путь; null — экран предлагает выбор из двух */
  path: OnboardingPath | null;
  pathText: string | null;
  choices: OnboardingPathChoice[];
  /** Пути «остатки» предлагается добавить репрайсинг вторым шагом — когда продавец уже внутри */
  canAddPricing: boolean;
  steps: OnboardingStepView[];
  /** Шаг, с которого путь продолжается: первый незавершённый */
  resumeAt: OnboardingStep | 'DONE';
  resumeText: string;
  channels: ChannelAccountView[];
  /** Сужение набора [Р-131]: предложено, когда себестоимость есть не у всех */
  narrowing: { offered: boolean; withCost: number; total: number; narrowedTo: number | null; hint: string } | null;
  /** Сужать набор вправе тот, кто правит цены */
  canLead: boolean;
  /** Включать движок — своё право [Р-143]: оператор включает, хотя цен не правит */
  canEnable: boolean;
  /** Сколько предложений набора включит последний шаг */
  enableCount: number;
  /** Шаг 96: путь ждёт только решения владельца (запись количества на Channels) — экран сворачивает его в строку */
  waitsForOwner: boolean;
  collapsedText: string | null;
  /**
   * Шаг 96 (В22): следующий шаг — карточкой. Шаг R5.2 (разбор владельца, п. 10): у пути два хозяина — Shadow mode ведёт путь цен
   * (`pricing`), Inventory — путь остатков (`stock`); источник остатков для пилота не нужен и «Next step» на Shadow mode не бывает.
   * null — на этой ветке пути делать нечего
   */
  next: {
    pricing: NextStep | null; stock: NextStep | null;
    /**
     * Шаг R7 (решение владельца 2026-12-21): запись количества не подтверждена ни у одного аккаунта [Р-202] — запись остатков
     * выключена, и путь цен меняет только цены (пилот). Тогда на Inventory не карточка «Waiting for your decision», а эта строка; `stock` — null
     */
    stockOff: string | null;
  };
}

export interface NextStep { title: string; hint: string; progress: string | null; goTo: OnboardingStepView['goTo']; waitsForOwner: boolean }

/** Шаг R5.2: шаги пути остатков; остальные (кроме тенанта) — путь цен. Канал — общий первый шаг обеим веткам */
const STOCK_STEPS: ReadonlySet<OnboardingStep> = new Set(['STOCK_SOURCE', 'STOCK_SYNC']);

/** Шаг 95 [Р-217]: экраны меню из 9 пунктов — канал на Channels, себестоимость разделом и границы на Costs & floors */
const GO_TO: Record<Exclude<OnboardingStep, 'TENANT'>, readonly [string, string | null]> = {
  CHANNEL: ['channels', 'accounts'], STOCK_SOURCE: ['inventory', null], STOCK_SYNC: ['inventory', null], COSTS: ['costs', 'import'], BOUNDS: ['costs', null], STRATEGY: ['strategies', null], ENABLE: ['products', null],
};

/** От мира экрану пути нужны три поля — не состояние консоли целиком: оно читает все решения тенанта (OQ-214) */
export function onboardingView(world: Pick<StandWorld, 'id' | 'demo' | 'viewer'>, progress: OnboardingProgressRow | null, status: OnboardingStepStatus[],
  accounts: ChannelAccountRow[], m: Messages, ownerPending = 0, writesOn: number | null = null): OnboardingView {
  const t = m.ui.onboarding;
  const byStep = new Map(status.map((s) => [s.step, s]));
  // Р-152: шаги — по выбранному пути; без выбора путь стоит на выборе после тенанта и канала
  const path = progress?.path ?? null;
  const pathSteps = onboardingStepsOf(path);
  const firstOpen = pathSteps.find((s) => !(byStep.get(s)?.done ?? false)) ?? null;
  const resumeAt: OnboardingStep | 'DONE' = firstOpen ?? 'DONE';
  const steps: OnboardingStepView[] = pathSteps.map((step) => {
    const s = byStep.get(step) ?? { step, doneCount: 0, totalCount: 0, done: false, awaiting: false };
    return {
      step, title: t.steps[step], hint: t.stepHints[step], done: s.done, current: step === resumeAt,
      progress: t.progress(s.doneCount, s.totalCount), doneCount: s.doneCount, totalCount: s.totalCount, awaiting: s.awaiting,
      goTo: step === 'TENANT' ? null : { screen: GO_TO[step][0], param: GO_TO[step][1], label: t.goTo[step] },
    };
  });
  // Сужение набора — шаг себестоимости; на пути остатков его нет, и предлагать сузить нечего [Р-152]
  const costs = pathSteps.includes('COSTS') ? byStep.get('COSTS') : undefined;
  const narrowing = costs && costs.totalCount > 0 && costs.doneCount < costs.totalCount
    ? { offered: costs.doneCount > 0, withCost: costs.doneCount, total: costs.totalCount, narrowedTo: progress?.scopeWriteScopeIds?.length ?? null, hint: t.narrowHint(costs.doneCount, costs.totalCount) }
    : progress?.scopeWriteScopeIds ? { offered: false, withCost: costs?.doneCount ?? 0, total: costs?.totalCount ?? 0, narrowedTo: progress.scopeWriteScopeIds.length, hint: t.narrowed(progress.scopeWriteScopeIds.length) }
      : null;
  const channels: ChannelAccountView[] = accounts.map((a) => ({
    // Шаг 68 (K10): аккаунт словами — «Amazon · amazon.com», а не «AMAZON · ATVPDKIKX0DER»
    channelAccountId: a.channelAccountId, channel: a.channel,
    label: a.displayName ?? `${m.values[a.channel as keyof typeof m.values] ?? a.channel} · ${a.marketplaces.map((mk) => storefrontName(a.channel, mk, m)).join(', ')}`,
    status: a.authStatus, statusText: t.channels.status[a.authStatus],
    blockers: a.accessBlockers.map((code) => ({ code, text: t.channels.blockers[code] })),
    awaitingHint: a.authStatus === 'AWAITING_ACCESS' ? t.channels.awaitingHint : null,
  }));
  const enable = byStep.get('ENABLE');
  // Шаг 79: выбранный путь виден карточкой с отметкой (раньше после выбора карточки исчезали). На пути остатков — только его карточка
  // и без описания: экран этого пути не говорит о ценах ни словом [Р-152], даже «цены не нужны»
  const choices: OnboardingPathChoice[] = path === 'STOCK'
    ? [{ path: 'STOCK', title: t.paths.STOCK.title, detail: '', selected: true }]
    : (['STOCK', 'STOCK_AND_PRICING'] as const).map((p) => ({ path: p, title: t.paths[p].title, detail: t.paths[p].detail, selected: p === path }));
  return {
    worldId: world.id, demo: world.demo === true, intro: `${world.demo === true ? `${t.demoIntro} ` : ''}${path === 'STOCK' ? t.introStock : t.intro}`, steps,
    path, pathText: path ? t.paths.chosen(t.paths[path].title) : null, choices, canAddPricing: path === 'STOCK',
    // Без выбранного пути «готово» не бывает: путь не пройден, пока не выбран
    resumeAt: path === null && resumeAt === 'DONE' ? 'CHANNEL' : resumeAt,
    resumeText: path === null ? t.paths.title : resumeAt === 'DONE' ? t.completed : t.resumeAt(t.steps[resumeAt]),
    channels, narrowing,
    // Р-152: путь ведёт тот, кому он принадлежит: остатки — тот, кто ведёт каталог; с репрайсингом — тот, кто правит цены
    canLead: path === 'STOCK' ? can(world.viewer.role, 'MANAGE_CATALOG') : can(world.viewer.role, 'MANAGE_PRICING'),
    canEnable: can(world.viewer.role, 'ENABLE_REPRICING'),
    enableCount: enable ? enable.totalCount - enable.doneCount : 0,
    ...ownerDecision(steps, path, ownerPending, writesOn, m),
  };
}

/**
 * Шаг 96 (решение по варианту шага 95, В22): путь, который ждёт только решения владельца, — одной строкой; следующий шаг — одним
 * источником для Channels и карточки «Next step» на Shadow mode. «Только решение владельца» — открыт один шаг синхронизации
 * остатков, и у аккаунта есть неподтверждённая запись количества [Р-202]: её подтверждает владелец на Channels, больше ничего не нужно
 */
function ownerDecision(steps: readonly OnboardingStepView[], path: OnboardingPath | null, ownerPending: number, writesOn: number | null, m: Messages): Pick<OnboardingView, 'waitsForOwner' | 'collapsedText' | 'next'> {
  const t = m.ui.onboarding;
  const open = steps.filter((s) => !s.done);
  const waitsForOwner = ownerPending > 0 && open.length > 0 && open.every((s) => s.step === 'STOCK_SYNC');
  const firstOpen = open[0] ?? null;
  const card = (current: OnboardingStepView | undefined, owner: boolean): NextStep | null => current === undefined ? null : {
    // Шаг R1c (спека 1.4, п. 2): «Next step» говорит, что сделать, а не состояние «сделано»; «(0 of 1)» — шум, ход — только когда он есть
    title: t.next.todo[current.step as keyof typeof t.next.todo] ?? current.title, hint: owner ? t.next.yourDecision : current.hint,
    progress: current.totalCount > 0 && current.doneCount > 0 ? current.progress : null,
    goTo: owner ? { screen: 'channels', param: 'accounts', label: t.next.open } : current.goTo, waitsForOwner: owner,
  };
  // Без выбранного пути он стоит на выборе после канала — Shadow mode ведёт туда, как прежде
  const pricing = path === 'STOCK' ? undefined : path === null ? steps.find((s) => s.step === 'CHANNEL') : open.find((s) => !STOCK_STEPS.has(s.step));
  const stock = path === null ? undefined : open.find((s) => STOCK_STEPS.has(s.step) || s.step === 'CHANNEL');
  const off = path === 'STOCK_AND_PRICING' && stock?.step === 'STOCK_SYNC' && ownerPending > 0 && writesOn === 0;
  return {
    waitsForOwner,
    collapsedText: waitsForOwner && firstOpen ? t.collapsed(steps.indexOf(firstOpen) + 1, steps.length, firstOpen.title, firstOpen.progress) : null,
    // Шаг R7 (решение владельца 2026-12-21): записи количества нет ни у одного аккаунта, а путь — с ценами: синхронизация выключена, решение
    // не ждёт. Путь только остатков — продавец выбрал остатки, там карточка ждёт его, как прежде; число подтверждённых не передано — прежнее
    next: off
      ? { pricing: card(pricing, false), stock: null, stockOff: t.next.stockOff }
      : { pricing: card(pricing, false), stock: card(stock, ownerPending > 0 && stock?.step === 'STOCK_SYNC'), stockOff: null },
  };
}
