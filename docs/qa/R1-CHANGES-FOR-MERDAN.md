# Console redesign (track R): changes that need your approval

**For:** Merdan (QA lead).
**Status:** built on a branch, not in main and not on QA-A. Nothing here ships until you approve it.

The owner approved a redesign specification for the seller console on 15 December 2026. Step R1 covers type, colour, the status
line and wording; step R3 covers the Offers screen. Most of it is new. The items below change things you already approved, so they wait
for your answer.

Please answer each item with **yes**, **no**, or **yes with a change**.

## 1. Renamed terms

The receipt ("Why this price") and the Protections screen used internal names for our checks. The new names say what each check does.

| # | Where you see it | Before | After (EN) | DE | ES | FR |
|---|---|---|---|---|---|---|
| 1.1 | Receipt step; Protections, "Stopped by" | Input check | **Data checks** | Datenprüfung | Revisión de datos | Contrôle des données |
| 1.2 | Receipt step | Plausibility anchors | **Sanity checks** | Plausibilitätsprüfung | Comprobaciones de coherencia | Contrôles de cohérence |
| 1.3 | Receipt step; Protections, "Stopped by" | Price Gate | **Safety checks** | Sicherheitsprüfung | Controles de seguridad | Contrôles de sécurité |
| 1.4 | Offers, column header | Effective floor | **Floor** | Untergrenze | Piso | Plancher |
| 1.5 | Protections and Price changes, row link | Decision path | **Why this price** | Warum dieser Preis | Por qué este precio | Pourquoi ce prix |
| 1.6 | Workspace cards on "All workspaces" | Interventions 7d | **removed** | — | — | — |

Notes:
- **1.3.** "Price Gate" no longer appears anywhere a seller can read it, in any language. The glossary check now fails the build if
  the word "Gate" returns.
- **1.4.** Hovering the header shows: "the highest of your minimum price, margin floor and break-even". The floor page keeps
  "Effective floor", because the specification changes only the column header.
- **1.5.** The receipt now has one name everywhere: "Why this price".
- **1.6.** The two other figures stay on the card: Offers and Price checks 24h.
- Sentences that used the old names now use the new ones. Examples: "Rejected by the safety checks", "prevented by your floor,
  your bounds and the data checks".

## 2. Field labels (your observation #13)

| | Your #13 (step 198) | Proposed |
|---|---|---|
| Size | 14 px | 14 px (unchanged) |
| Weight | Semibold (600) | Medium (500) |
| Colour | Main text colour | Muted text colour |

The specification asks for 13 px, medium and muted, so the label is quieter than the value it names. Our design system has no
13 px size: the nearest sizes are 12 px and 14 px. We kept 14 px, so the size you approved in #13 does not change. Only the weight
and the colour change.

The muted colour passes the 4.5:1 contrast check in the light and the dark theme.

## 3. Attention reasons on the status line (your observation #18)

**Before.** The status line showed up to five reason links, for example "2 missing cost or fees".

**After.** The status line shows one badge, "N offers need you →". The badge counts offers and opens Offers filtered to them.

The names of the reasons do not change. They are the names from your #18 table. They now appear:
- in the tooltip of the badge, each reason with its count;
- on each row of the filtered Offers list;
- in the Offers filter.

## 4. Status counters at zero (your observation #09)

**Before.** Each status counter above the Offers table had its status colour at all times. For example, "In progress 0" had an amber
background.

**After.** A counter with a value of 0 is muted: plain background, plain border, muted text, no coloured dot. A counter above 0 keeps
the colour you approved in #09, so "In progress" is amber only when something is in progress. "Total" does not change.

The reason: amber means "something needs your attention". An amber "In progress 0" said that while nothing was happening.

## 5. "Turn off" on Offers moves under "···" (your decision #22)

**Before.** Each Offers row showed "Turn off" as a button under "Why this price". In #22 we kept it visible on purpose: it is the safety
lever for one offer.

**After.** Each row has one main action and a "···" menu. "Turn off" is the first item in "···". The main action is the first of:
"Resume", "Add cost", "Enable", "Why this price".

**Why.** "Turn off" sat right next to "Why this price", so it was easy to click by mistake. "Turn off" is still one click after opening
"···". "Stop pricing" for everything is still one click from the menu, as before. Nothing else changes: who may turn an offer off, the
optional note, the audit entry and "Enable" to switch it back on.

## 6. Offers rows on one line (your observations #19, #10 and #22)

**Before.** An Offers row could take two or three lines: the floor showed its source under the amount, Health showed the warning pill
and a separate "Details" link, and the Status cell said "On · shadow mode". In #22 the Standard row was 77 px high; your guide was
56–64 px.

**After.** Every row is one line, in every density.

- **Health.** The warning pill itself opens the details. There is no separate "Details" link. "+1 more" stays next to the pill. The
  details are the same as before: the explanation, what to do and the other items. The names of the reasons do not change (#18).
- **Floor.** The amount stays on the row. Its source and breakdown show on hover and on keyboard focus.
- **Status.** "On · shadow" instead of "On · shadow mode". The explanation shows on hover and on keyboard focus.
- **Price column.** The header is "Price" instead of "Current price".
- **Strategy column.** It is off by default. You can turn it on under "Columns".
- **Long names.** A long offer name or Buy Box holder ends with "…". The full text, with the ASIN, shows on hover and on keyboard focus.
  If space is short, the ASIN is shortened first, so the product name stays readable.
- **Money is never cut.** Price and floor stay in view from 1280 px, and margin from 1440 px. If the table is wider than the screen, the
  other columns scroll under the pinned Health and Actions columns, as in the floor fix of 15 December. Between 1280 and 1439 px the
  margin is under the pinned columns until you scroll; this is an open decision on our side.
- **Row height.** Measured at 1440 px in both themes: 41 px (Compact), 57 px (Standard) and 73 px (Comfortable). All three are
  within your guides from #22 (40–48, 56–64 and 72–80 px).

**Why.** On a 1440 px screen the old rows pushed the table wider than its frame, and the two-line cells made the table hard to scan.

## 7. Why this price: one step for the data checks (track R, step R4)

**Before.** The receipt shows seven steps. "Data checks" and "Sanity checks" both list the same four anchors (unit cost, consistency of
the snapshot, same EAN on another channel, price history).

**After (proposed).** One step, "Input checks", with every rule and anchor once — six steps instead of seven.

Until you agree, the receipt keeps seven steps. Both are folded into one line with their count, for example "7 of 9 passed, 2 skipped".

## What we checked

- Automated checks in all four languages: the new names are present, and no old name is left in any text.
- The browser smoke test passes on every screen. It checks the field labels in light and dark mode, at 1440 px and 375 px.
- Screenshots, before and after, will be attached to the R1 package.
