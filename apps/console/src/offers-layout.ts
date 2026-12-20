/**
 * Шаг R6e (трек R, решение владельца 2026-12-20): раскладка таблицы Offers по плотности — без React, чтобы правило читали и экран, и смоук.
 *
 * Держатель Buy Box в таблице по умолчанию — от своего порога ширины окна (CSS-пиксели, меню раскрыто); уже — за «Columns», выбор зрителя
 * помнит браузер. Порог — ширина окна, с которой таблица вместе с держателем на худших строках настоящего «QA scenarios» (длинное
 * название, «On, but blocked», «No decisions yet» рядом с «⋯», длинный держатель) помещается в рамку целиком: рамка — окно минус 306 px
 * (боковина, поля страницы, рамка) и минус классическая полоса прокрутки (до 17 px). Ширины таблиц — замер смоука «step R6e»
 * (доказательство `docs/evidence/stepR6-pages.md`, раздел R6e). Наименьшая рамка с держателем (правила Standard во всех плотностях):
 * Compact — 1211 px (строки в одну линию), Standard и Comfortable — 1207 px; окно — 1534 и 1530 px, вверх до 10 px — 1540, как у Standard в R5.2.
 * Пороги свои у каждой плотности и пересчитываются отдельно: совпали значения, а не правило
 */
export const OFFERS_DENSITIES = ['COMPACT', 'STANDARD', 'COMFORTABLE'] as const;
export type OffersDensity = (typeof OFFERS_DENSITIES)[number];

export const HOLDER_FROM_PX: Readonly<Record<OffersDensity, number>> = { COMPACT: 1540, STANDARD: 1540, COMFORTABLE: 1540 };
