import type { Messages } from './i18n/index.ts';
import type { FreshnessItem, FreshnessLevel, StatusLineView } from './status-line.ts';
import type { Tone } from './world.ts';

/**
 * Шаг R6f (трек R, спецификация R6): строка списка «All workspaces» — режим цен, действующие остановки, предложения, которые ждут
 * продавца, и самые старые данные конкурентов. Части — из строки состояния ЭТОГО пространства (`statusLineView`, тот же маршрут
 * `status`): список не считает их по-своему, числа и слова совпадают по построению, ссылки ведут туда же
 */
export interface WorkspaceStatusRow {
  mode: { text: string; tone: Tone; target: string[] };
  stops: { count: number; text: string; tone: Tone; target: string[] };
  attention: { count: number; text: string; tone: Tone; target: string[] };
  /** Самые старые данные конкурентов среди аккаунтов; null — у пространства нет предложений, цена которых следует за конкурентами */
  data: { levelText: string; text: string; tone: Tone; target: string[] } | null;
}

const LEVEL_RANK: Readonly<Record<FreshnessLevel, number>> = { FRESH: 0, AGEING: 1, STALE: 2 };

export function workspaceStatusRow(view: StatusLineView, m: Messages): WorkspaceStatusRow {
  // Худший уровень; при равных — первый аккаунт строки состояния (её порядок)
  const worst = view.freshness.reduce<FreshnessItem | null>((w, x) => (w === null || LEVEL_RANK[x.level] > LEVEL_RANK[w.level] ? x : w), null);
  return {
    // Тень — словами записи аккаунта строки состояния, как её сводка на телефоне: «Shadow mode · nothing is sent»
    mode: { text: view.mode.kind === 'SHADOW' ? m.ui.statusLine.accountShadow : view.mode.text, tone: view.mode.tone, target: view.mode.target },
    stops: { count: view.stops.count, text: view.stops.text, tone: view.stops.tone, target: view.stops.target },
    attention: { count: view.attention.count, text: view.attention.text, tone: view.attention.tone, target: view.attention.target },
    data: worst ? { levelText: worst.levelText, text: worst.text, tone: worst.tone, target: worst.target } : null,
  };
}
