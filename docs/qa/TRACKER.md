# TMPrice — consolidated QA tracker

One tracker for QA-A sign-off, the first-customer target (December 19, 2026) and the pilot. It replaces the scattered lists in
Testing 1.0, Bug Report 1.0, Testing 2.0, the #27 retest table, the December 2–4 reports and the December 12 handover. Nothing from
those lists is dropped: each item is a row here with its status.

Opened 2026-12-13 (step 195). Updated with every QA batch; the update log is at the end.

## How to read this tracker

**Status** (of the scenario, not of the code):

| Status | Meaning |
|---|---|
| Pass | Executed, expected = actual, evidence named in the row. |
| Fail | Executed, expected ≠ actual. A defect row exists. |
| Blocked | Cannot be executed yet; the blocker is named. |
| Not tested | Not executed on the build named in the row. |

No row is Pass without evidence. A screenshot is evidence of what the page shows, never of a financial-safety property: those rows
need a database, API or worker test.

**Environment:**

- *simulated* — QA-A or CI: synthetic workspaces, simulated marketplaces (Amazon, Walmart and eBay models). No real seller account, no
  real marketplace write.
- *real seller account* — a real Amazon seller account. **No row is verified on a real seller account yet:** none has been connected.
  Rows that can only be proven there are Blocked until the first pilot account (QA-B or pilot, with the seller's consent).

**Builds:**

- QA-A runs build `c3c2c14` (deployed with a reset 2026-12-13). The QA lead's rounds of December 5–12 ran on `dce7ca3`.
- `main` is `dad2c45`. The product code is identical: between the two builds only one browser smoke test and the pilot README changed.
  CI evidence on `dad2c45` therefore applies to the QA-A build. The last full green run on it is the night of 2026-12-07
  ([47810880480](https://github.com/mehmetkerim00/repracer/actions/runs/47810880480)).

**Evidence** is named as `file › test name` (an automated test in this repository) plus a CI run, or as a manual check with the build,
workspace and date. Automated tests run on every push (fast lane: types, unit tests, PostgreSQL) or in the full run (mutation
catalog, broker, ClickHouse, deployments, day-long runs).

**End-to-end tests** run on our own browser smoke harness (`apps/console/test/browser-smoke.test.ts`): a real console server and a
headless Chrome driving the pages like a user — clicks, typing, navigation, layout rules (no overflow, header = menu item, aligned
numbers, touch sizes at 375/768/1012/1440 px, both themes), with zero page errors allowed. It runs on every push. Playwright is not
used (owner's decision 2026-12-13): the harness covers the same ground without a new dependency.

**Severity:** S1 — money or data at risk; S2 — a function does not work or misleads; S3 — usability; S4 — cosmetic.

## Summary

| Area | Rows | Pass | Fail | Blocked | Not tested |
|---|---:|---:|---:|---:|---:|
| P0 financial safety | 20 | 18 | 2 (fixed, in main `915f25a`) | 0 | 0 |
| Offers scenarios E1 | 37 | 35 | 1 (E1.26 — D-01, fixed in step 196.3, on QA-A `0547cfdf`) | 0 | 0 + 1 not testable on QA-A (E1.29b) |
| Observations #01–#22 | 22 | 15 (#05, #06, #08 neutral look, #09, #10, #12, #13, #14, #16, #17, #18, #19, #20, #21, #22 automated) | 2 (#15 — D-01, fixed in step 196.3; #19 — D-06, fixed in step 213) | 0 | 6 |
| Earlier reports (Testing 1.0, Bug Report 1.0, Testing 2.0, #27, December 2–4) | see section 4 | | | | |
| Regression of other screens | 12 | 12 | 0 | 0 | 0 |
| QA-B and pilot readiness | 21 | 6 | 0 | 14 | 1 |

The summary is recounted with every update.

---

## 1. P0 — Financial safety and security

The thirteen checks of the handover (section 5), plus three the owner named explicitly: direct API requests, the audit journal at the
database level, and the exact period boundaries.

Each row names the automated test that proves the property at the database, API or worker level and the mutation-catalog row that
keeps the test honest: the protection is removed in a copy of the database and the named test must fail with its own reason. All rows
are *simulated* (CI and local PostgreSQL 16, synthetic workspaces); none can be proven on a real seller account yet. «Step 195 CI»
means the step's push and full runs, not yet finished when this was written.

| ID | Check (handover, section 5) | Expected | Actual | Status | Evidence | Mutation row | Severity if broken |
|---|---|---|---|---|---|---|---|
| P0-01 | A stopped offer receives no price write (workspace, account, storefront stop) | The write is held at the database before every send | Held | Pass | `stop-paths-step191.pg.test.ts`; database smoke `smoke_admin.sql`; night 2026-12-07 | «44», «шаг 192 (Р-51…)» (critical) | S1 |
| P0-02a | Overlapping stops of the same kind (account + storefront) | Releasing one keeps the other; the offer stays held | Held | Pass | `stop-paths-step191.pg.test.ts` › «step 191 (C2): overlapping stops — …» | step 191 rows | S1 |
| P0-02b | Overlapping stops of different kinds (person stop + channel distrust or system halt) | Each kind holds on its own; releasing one keeps the other | Held, both ways | Pass | `stop-overlap-step195.pg.test.ts` (person stop + distrust both ways, person stop + system halt; queued write and new decision). No defect: red-first replaced by mutations | «шаг 195 (P0-02b, P0-04b, P0-05b …)» (critical), 6 of 6 | S1 |
| P0-03 | Resuming any stop needs the second factor and the right role | Refused without either; the stop stays active | Refused | Pass | `direct-api-step195.pg.test.ts` (HTTP on PostgreSQL: 403 for each kind, database unchanged); `console.test.ts`; database guard 0240 | «44», step 191 rows, «Р-170» | S1 |
| P0-04 | A write queued before a stop is not sent after the resume | The database refuses it (`WRITE_SUPERSEDED_BY_STOP`) | Refused | Pass | `stop-superseded-step192.pg.test.ts`; also behind the broker (full run) | «шаг 192 (запись старше снятой остановки не уходит)» (critical) | S1 |
| P0-04b | Same, for the channel minimum-price write and for a write created in the same transaction as the release | Refused / allowed as designed | As designed | Pass | database smoke «dispatch of a channel price floor write queued before a released stop»; `stop-overlap-step195.pg.test.ts` (a decision whose transaction began before the resume sends its own write) | same row | S2 |
| P0-05 | After a resume the price is decided again from fresh data | A re-pricing request is queued | Queued | Pass | `stop-superseded-step192.pg.test.ts` («the database asks to decide the price again») | «шаг 192 (цена после остановки решается заново)» (critical) | S2 |
| P0-05b | Same after a channel distrust is released; a system halt alone queues nothing | As designed | As designed | Pass | `stop-overlap-step195.pg.test.ts` (a write ended by an active distrust queues a re-pricing request, taken after the release; an active system halt queues none); `stop-superseded-step192.pg.test.ts` (released distrust) | same row | S2 |
| P0-06 | Workspace isolation | No read or write across workspaces — by address or by another workspace's identifiers | Isolated | Pass | `direct-api-step195.pg.test.ts` (404 / refusal, other workspace unchanged); `tenant-routing.pg.test.ts` (writes never leave through another workspace's account); row-level security tests | «шаг 192.3» (critical); manual code mutation in step 195.1 | S1 |
| P0-07 | No repricing without unit cost and fees | Enabling is refused by the database with the missing item named | Refused | Pass | database smoke «ENGINE without the declared unit cost (Р-131)»; `clearance-step102.pg.test.ts` and step 140 break-even checks; `console.test.ts` («Р-131, G») | «Р-131», «шаг 140» | S1 |
| P0-08 | Maximum price and floors are recomputed before every send (cost, fee, exchange rate, tax) | A write outside the bounds does not leave | Blocked at send | Pass | `write-recheck` tests in the PostgreSQL store (rate changed, min price rose, retry, cost rose, floor arithmetic = code on 3 000 random inputs) | «Р-83» rows | S1 |
| P0-08b | Ceiling checked by the dispatcher itself; fee expiry and exchange-rate / tax branches each have their own mutation | As above | Blocked at send | Pass | `write-recheck.pg.test.ts`: max price lowered before dispatch → ended by the bound recheck (ceiling); fee estimate expired before dispatch → floor cannot be computed, nothing sent; exchange-rate and VAT tests now each own a mutation; exchange rate went stale before dispatch (newest rate older than 6 days) → floor cannot be computed, nothing sent (step 195.3) | «шаг 195 (P0-08b …)» (critical), 5 of 5 | S1 |
| P0-09 | Clearance and the below-floor ladder are the only ways below the floor | Clearance needs acknowledgement, note and second factor; a ladder step is allowed only above the current price | As designed | Pass | `clearance-step102.pg.test.ts` (steps 102, 140), `floor-raise.pg.test.ts` | step 102 and step 73 rows | S1 |
| P0-09b | Ladder pace (one step per 15 minutes) | Held | Held in code, not by the database — by decision of the owner (the ladder only raises the price toward the floor; the database enforces «each step above the current price») | Pass (code) | `engine.test.ts` «six hours of evaluations every 30 seconds»: steps 10.00 → 11.00 → 12.10 → 13.31 → 14.64 → 15.24, every step above the current price; at least 15 minutes after a competitor-triggered step, at least 14 minutes for a scheduled recompute (60-second tolerance for the scheduler's own timing); `floor-raise.pg.test.ts` («LADDER_PACED») | three manual code mutations caught (step 195.2): no pause, half pause, tolerance for competitor triggers | S2 |
| P0-10 | A blocked offer is not written | The database refuses the send | Refused | Pass | `write-recheck.pg.test.ts` (the real dispatcher sends nothing of a blocked scope; a direct retry or release from BLOCKED is refused). «Not buyable» and «Unpublished» offers are not blocked by design — explanation for the QA lead in the decision pack | «шаг 195 (P0-10 …)» (critical), 1 of 1 | S1 |
| P0-11 | Shadow mode cannot write to the marketplace | Every write ends `SHADOW_HELD`; nothing leaves on any of the four paths | Held | Pass | `shadow-live.pg.test.ts` (12 000 decisions, 0 non-read requests to the simulator); live-writes guard tests (step 119) | «Р-169», «Р-170», «шаг 119» (critical) | S1 |
| P0-12 | A direct API call cannot bypass security | 401 without sign-in, 403 without second factor or role, 404 for another workspace | As expected | Pass | `direct-api-step195.pg.test.ts`; `guest-demo-live.pg.test.ts` (guest: 403 on stop, bounds, jobs) | «Р-170» (new own check) | S1 |
| P0-13 | The audit journal cannot be modified or deleted | UPDATE and DELETE from every process login are refused by the database | **Was not:** the scheduler login could delete fresh audit rows, price-bound versions and active stops through the cleanup role | Fail → fixed (D-02) | `audit-immutability-step195.pg.test.ts` — red on `a7639fa`, green after step 195 (local; step 195 CI) | «шаг 195» (critical), 10 of 10 | S1 |
| P0-14 | «Today» and «Last 24 hours» boundaries in the workspace zone | Local midnight and exactly 24 hours ago are in, a millisecond earlier is out; 23- and 25-hour days; no silent fall-back to UTC | As expected | Pass | `period.test.ts`; `period-boundaries-step195.pg.test.ts` (rows exactly on the boundaries, read back from the database) | manual mutations, step 195.1 | S2 |
| P0-15 | A marketplace notification is not trusted as price data (owner's question, December 12) | The content of an unsigned notification never moves a price; it only asks to read the offer again through the API, and that read decides | **Was not:** the content of an Amazon offer-change notification went straight into the price decision — a forged message named a competitor at $15.00 and our price moved to $14.99 while the real market said $19.99 | Fail → fixed (step 195.3), in main `915f25a` | `amazon-notification-trust-step195.test.ts` (red on `a7639fa`: «moved to 1499»; green: forged price ignored, the requested read decides, 300 forged messages add no API calls); `read-request-step195.pg.test.ts`; stand scenarios «notification loss» and «notification receiver» | manual mutations, step 195.3 (6 of 6) | S1 |

**Not part of P0 but found on the way:** nothing else so far.

---

## 2. Offers — scenarios E1

### 2.1 E1.1–E1.10 — executed by the QA lead on QA-A (`dce7ca3`, simulated, December 2026)

The scenario list E1.1–E1.10 itself is not in the repository; the requested file will replace this paragraph. The results below are
the counts recorded in the handover, section 2. Counters, pagination and «matching selection» counts were consistent.

| ID | Scenario (filter) | Expected | Actual | Status | Evidence | Note |
|---|---|---:|---:|---|---|---|
| E1-r01 | All storefronts | 38 | 38 | Pass | Manual, QA lead, `dce7ca3` | |
| E1-r02 | Repricing On | 36 | 36 | Pass | Manual | |
| E1-r03 | Repricing Off | 2 | 2 | Pass | Manual | |
| E1-r04 | Amazon storefront | 14 | 14 | Pass | Manual | |
| E1-r05 | Amazon + On | 12 | 12 | Pass | Manual | |
| E1-r06 | Amazon + Off | 2 | 2 | Pass | Manual | |
| E1-r07 | Amazon + All issues | 2 | 2 | Pass | Manual | |
| E1-r08 | Amazon + Missing cost or fees | 2 | 2 | Pass | Manual | |
| E1-r09 | All storefronts + Not buyable | 2 | 2 | Pass | Manual | |
| E1-r10 | All storefronts + All issues | 4 | 4 | Pass | Manual | |
| E1-r11 | Amazon + Automate Pricing on | — | 0 | Pass (automated) | `qa-scenarios-live.pg.test.ts`: exactly the Automate Pricing offer of «QA scenarios — Amazon US»; since step 196.1 it is stopped, has no price decisions, says «Amazon Automate Pricing is on for this offer. TMPrice does not change its price. Turn it off in Seller Central, then click Resume.» on the row, in Health and in «Why didn't my price change?», and Resume by a person lifts the block | Existing workspaces: empty state only. Verified on QA-A `915f25a` (API, 2026-12-13): exactly one offer. D-04 fixed |
| E1-r12 | Amazon + price limits unknown | — | 0 | Pass (automated) | Same test: exactly the offer with channel limits but no values; the offer with known limits (below channel minimum) is not in it | Verified on QA-A `915f25a` (API, 2026-12-13): exactly one offer |
| E1-r13 | Amazon + Not buyable | — | 0 | Pass (automated) | Same test: exactly the suppressed listing | Verified on QA-A `915f25a` (API, 2026-12-13): exactly one offer |
| E1-r14 | Amazon + Turned off | — | 0 | Pass (automated) | Same test: exactly the offer turned off by a person; «Repricing Off» also has the never-enabled offer without a unit cost | Verified on QA-A `915f25a` (API, 2026-12-13): exactly one offer; see observation #18 |

These counts are a regression baseline: after every QA-A reset the four existing demo workspaces must give the same numbers (E1.31).

### 2.2 E1.11 onward — remaining Offers coverage (handover, section 4)

Positive filter cases need offers in every state. They come from a separate demo workspace, «QA scenarios — Amazon US» (E1.30); the
four existing demo workspaces stay unchanged.

| ID | Scenario and purpose | Expected (source) | Status | Planned evidence |
|---|---|---|---|---|
| E1.11 | Setup filter: No strategy / No minimum or maximum price | Exactly the offers without a strategy, or without a bound; the count equals the status-line link (step 170) | Pass (automated) | `qa-scenarios-live.pg.test.ts` (step 196.4), «QA scenarios — Amazon US»: «No strategy» and «No minimum or maximum price» each find exactly their offer (red on the earlier seeding: both empty). QA-A `c3c2c14` probe: the readiness link «No minimum or maximum price» opens 2 = its number, exactly the offers without a bound. QA-A `0547cfdf` probe (2026-12-13): in QA scenarios the readiness links «No strategy» and «No minimum or maximum price» each open 1 = their number; `setup=NO_BOUNDS` — 1 row, none outside |
| E1.12 | Money filter: clearance / below break-even | Exactly the offers in clearance or priced below break-even (step 171) | Pass (automated) | `qa-scenarios-live.pg.test.ts` (step 196.4), «QA scenarios — Amazon US»: «Clearance» — exactly the clearance offer, «Price below break-even» — exactly the offer whose unit cost the seller raised above its price (red on the earlier seeding). QA-A `c3c2c14` probe: the Overview link «in clearance» opens 1 = its number in every workspace |
| E1.13 | Buy Box holder filter: us / other seller / unknown | Holder named only when the channel named it; «Unknown» is never «other seller» (R-230) | Pass | QA-A `c3c2c14`, probe `deploy/qa/probes/offers-filters.mjs` (API, 2026-12-13, [log](../evidence/step196.3-qa-a-offers-filters.log)): in all five workspaces the holder filters split the catalog without a rest (38, 12, 10, 12, 14); «Other seller» rows always name the seller; «Unknown» rows say «Unknown» only. «No Buy Box» and «You» on Amazon US: step 196.4 adds an offer for each to QA scenarios — exactly that offer in each filter (automated) |
| E1.14 | Storefront × repricing × attention, combined | The intersection; counters follow the filter (step 191 E1) | Pass | QA-A `c3c2c14`, probe `deploy/qa/probes/offers-filters.mjs` (API, 2026-12-13, [log](../evidence/step196.3-qa-a-offers-filters.log)): storefront × repricing On / Off / All issues is exactly the intersection of the single filters, all workspaces |
| E1.15 | Reset filters | One action returns «All offers» with all counters | Pass (automated) | Browser smoke «step 193 (item 4)» (reset brings every offer back and clears the search) and «step 196.3 (D-01)» (reset in the maximized view) |
| E1.16 | Positive and negative filter pairs | Every filter has at least one matching and one non-matching offer | Pass (automated) | `qa-scenarios-live.pg.test.ts` (step 196.4), «QA scenarios — Amazon US»: each of 17 filter values (repricing, attention, Setup, Money, holder) has a matching and a non-matching offer — red on the earlier seeding. QA-A `0547cfdf` probe: Offers filters — 154 checks, failures 0, including clearance, below break-even, «You» and the holder partition 16 = 16 in QA scenarios |
| E1.17 | Search by name, SKU and channel identifier | Catalog-wide, not page-only (R-230) | Pass | QA-A `c3c2c14`, probe `deploy/qa/probes/offers-filters.mjs` (API, 2026-12-13, [log](../evidence/step196.3-qa-a-offers-filters.log)): search by SKU, by name and by the channel identifier finds the LAST offer of the catalog (not only the first page), all workspaces; browser smoke «step 193 (item 4)» — a search with no match |
| E1.18 | Sorting by each sortable column | Catalog-wide; empty values last (step 105) | Pass | QA-A `c3c2c14`, probe `deploy/qa/probes/offers-filters.mjs` (API, 2026-12-13, [log](../evidence/step196.3-qa-a-offers-filters.log)): price, gap, share and holder × ascending / descending — the whole catalog, empty values last. One transient miss (gap, descending, «Demo store») did not repeat in 90 reruns; the demo runs on real clocks and the order and the cells are two reads |
| E1.19 | Pagination | Page totals equal the filter total; last page correct; no «10001–10000» | Pass | QA-A `c3c2c14`, probe `deploy/qa/probes/offers-filters.mjs` (API, 2026-12-13, [log](../evidence/step196.3-qa-a-offers-filters.log)): pages of 10 give every offer exactly once; the last page holds the rest; a page beyond the end returns the last page, never «10001–10000» |
| E1.20 | Individual selection | Tick, untick, counter | Pass (automated) | Step 201 browser smoke on Offers: tick two — «2 selected · 0 outside current view», untick — 1, then «Nothing selected»; the bounds and strategy buttons wait for a selection. No defect — red-first replaced by a manual mutation (untick ignored — caught) |
| E1.21 | Select all matching across pages | Whole filtered catalog; «N selected · M outside current view»; review list (R-140) | Pass (automated) | Step 201 browser smoke on Offers with 5 offers a page (4 pages): «Select all 16 offers» — every row ticked on page 2 too, untick there — 15; a search leaves 3 offers and the counter names the selection outside it; «Review selection» lists exactly the 15. Server expansion of «all matching» over the whole catalog — `console.test.ts` step 177; the same on Costs & floors — smoke step 177. Mutation (rows show only explicit ticks) — caught |
| E1.22 | Bulk price bounds from Offers | Preview lists every affected offer; all or nothing; min > max refused before the job | Pass (automated) | Smoke step 179 (Offers hands its selection to the bounds edit), smoke step 177 (the preview lists every affected offer, the one outside the filter too), smoke step 174 (min above max — one refusal in words before any job), PostgreSQL step 99 (an apply refuses and applies nothing when the data changed after the check) |
| E1.23 | Bulk strategy assignment from Offers | Only assignable offers; unavailable strategy refused with reason | Pass (automated) | Smoke step 179 (Offers hands its selection to the assignment), smoke and `console.test.ts` step 178 (the assignment list and the preview cover every selected offer; another selection — 409), `console.test.ts` step 21 finding 3 (a strategy the channel cannot serve: the preview marks it unavailable, saving — 400 `STRATEGY_UNAVAILABLE`) |
| E1.24 | Column visibility | Chosen columns persist per browser; export follows visible columns | Pass (automated) | Step 201 browser smoke: «Maximum price» turned on survives leaving Offers and coming back, the browser keeps it (mutation — stored choice ignored — caught). Export: the Buy Box columns follow the screen (`console.test.ts` step 105 B); the other Offers columns are always in the file (R-229/R-230 as built) — named in the December 18 report |
| E1.25 | Column resizing | Handle, keyboard, reset; never narrower than content (step 183) | Pass (automated) | Smoke step 183 (mouse, arrows, End, double-click to the default, reset, memory); step 199 fixed the double-click default (an empty `style` kept the width rule). Step 201: Home sets 64 px, the Status column stays as wide as its pills and the handle reports the width on screen (mutation — the column clips its content — caught) |
| E1.26 | Expanded («Maximize the table») layout persistence | Survives filtering, search, sorting, empty results and navigation (observation #15) | Fail → fixed (step 196.3) | Defect D-01. Step 196.3: the maximized view belongs to the screen; it stays while offers load, on an empty result (with «Restore the table») and on return. Browser smoke «step 196.3 (D-01)» — red on `c3c2c14`, green with the fix; CI green (`bc54ff36`); on QA-A `0547cfdf` |
| E1.27 | CSV/XLSX export of Offers | Rows = the filtered catalog; visible columns; English headers; audit event (R-229) | Pass (automated) | `console.test.ts` step 104 (E1: every screen's file is the screen row for row with its filters), step 105 (B: Buy Box columns when on), step 104 (E4: English headers; XLSX readable since step 200), step 200 (file name with the filters); `screen-export-step104.pg.test.ts` (the database writes `data_export.file_produced` with screen, format, rows, filters and file name) |
| E1.28 | Competitor export | First 10 competitors per offer plus our row; refusal above 50 000 rows (R-230) | Pass (automated) | `console.test.ts` step 105 (E3: the last snapshot row for row — top 10 by landed price and our row for every shown offer; C: above 50 000 rows refused with «narrow the filter», before the job and by the job) |
| E1.29 | Stopped counter | A stopped offer counts as Stopped | Pass (automated) | `qa-scenarios-live.pg.test.ts` — the counter equals the stopped rows: both offers of the account stopped by a person and the offer blocked by Amazon Automate Pricing (D-04, step 196.1) |
| E1.29b | In progress counter on Amazon US | A write in flight counts as In progress | Not testable on QA-A (shadow cannot produce it) — covered by step 191 tests on live stand worlds | A write in flight never exists in shadow mode (it is held at birth), and every Amazon US account on QA-A is in shadow. Step 191 tests (`console-catalog-page.pg.test.ts`, `console.test.ts`) check the counter against the rows on stand worlds with live writes. Not Pass |
| E1.30 | QA scenarios workspace exists | Offers in every state: stopped, in progress, Automate Pricing on, price limits unknown, unavailable for purchase, turned off, missing cost, below channel minimum | Pass (automated) | Step 196: «QA scenarios — Amazon US», 14 offers on two amazon.com seller accounts — seven states; «in progress» cannot exist in shadow (E1.29). Step 196.4: 16 offers — also without a strategy, without bounds, below break-even, with no Buy Box, with our Buy Box. The four existing workspaces are seeded exactly as before. On QA-A since `915f25a` (seven states); the 196.4 states after its deploy |
| E1.31 | Baseline after reset | E1-r01…r10 numbers unchanged in the existing demo | Pass | QA-A `915f25a` after the reset of 2026-12-13, through the API: E1-r01…r10 all equal — 38 / 36 / 2 / 14 / 12 / 2 / 2 / 2 / 2 / 4; the other three earlier demo workspaces still have 12, 10 and 12 offers |
| E1.32 | Empty states | Every filter with no match: neutral note, reset link, counters (observations #14, #16) | Pass (automated) | Smoke step 193 item 4 (an empty filtered Offers view says so, keeps the counters with «of N in the workspace», resets every filter and the search; not the empty-workspace text) and smoke step 198 (#14 neutral note, #16 12 px under the counters, both themes, 1440 and 375). The empty view is one component for every filter |

### 2.3 Regression of other screens (handover, section 4)

On main `0547cfdf` (CI green, both runs of the stack 197–203), deployed to QA-A with a reset on 2026-12-13: «SMOKE GREEN», no errors in the stand log, and the read-only probe `deploy/qa/probes/screens.mjs` — every screen of the menu in all five workspaces, then the receipt, the floor page, Competition and «Why didn't my price change?» for one offer each: 110 of 110 answered, the slowest in 345 ms. A browser walk on QA-A needs the Access one-time PIN and stays with the QA lead.

Redeployed with a reset on 2026-12-15 on main `6f915dde` (steps 204–213, including D-06): «SMOKE GREEN», no errors in the stand log; baseline probe 10 of 10 with D-04 and D-05 ([log](../evidence/step213-qa-a-baseline.log)), Offers filters 154 checks, failures 0 ([log](../evidence/step213-qa-a-offers-filters.log)), screens 110 of 110, the slowest in 413 ms ([log](../evidence/step213-qa-a-screens.log)). Redeployed again with a reset on 2026-12-15 on main `83f5c0a3` (step 213.2): «SMOKE GREEN», stand log clean; baseline 10 of 10, Offers filters 154 checks, failures 0, screens 110 of 110, the slowest in 359 ms (the logs above are of this build). The full regression R.01–R.12 is repeated on December 18 on the final build.

| ID | Area | Status | Evidence |
|---|---|---|---|
| R.01 | Channels | Pass (automated + QA-A) | Smoke: step 156 (one row per channel account with its mode and setup state), step 103 (the default strategy for new offers in one line), step 176 (a client workspace shows and connects Amazon US only), step 125 (the Amazon log-in page). API: `connect-live.pg.test.ts` (Connect → consent → shadow, «we found N offers»), `qa-scenarios-live.pg.test.ts` (two accounts of one channel named apart, D-05). QA-A `0547cfdf`: `probes/screens.mjs` — Channels and workspace settings answer in every workspace |
| R.02 | Inventory | Pass (automated + QA-A) | Smoke: steps 158 (stock, then divergences, then synchronization), 159 (filters across the catalog), 160 (preview before enabling), 166 («To publish» sorts within a channel), 168 (yellow rows only for a real reason). API: `stock-only-live.pg.test.ts` (the stock-only path from an empty workspace to a write confirmed by the channel), `stock.pg.test.ts`. QA-A `0547cfdf`: probe — the screen answers in all five workspaces |
| R.03 | Strategies | Pass (automated + QA-A) | Smoke: steps 150 (strategies as a table), 178 (assignment by selection with a preview of every offer), 101 C (Anchor and Compete with). API: `console.test.ts` (preview and save), `console-live.pg.test.ts` (preview over 10 000 offers), `default-strategy-step103.pg.test.ts`. QA-A `0547cfdf`: probe — the screen answers in all five workspaces |
| R.04 | Protections | Pass (automated + QA-A) | Smoke: steps 96 (Prevented by rules pages by 50 and collapses repeats), 96.2 (one state pill, one price history, no constant column). API: `floor-hold-episodes-step144.pg.test.ts` (one definition of a floor hold for shadow, email and Protections), `held-time-step145.pg.test.ts`, the status vocabulary on a real Gate rejection (step 137). QA-A `0547cfdf`: probe — the screen answers in all five workspaces |
| R.05 | Receipts («Why this price») | Pass (automated + QA-A) | Smoke: steps 147 (summary card, evidence folded but in the page), 100 E (the competitor move in the Reason column), 101 C (excluded offers dimmed), 139 (back leads where you came from). API: `tests/contract/src/console.pg.test.ts` (the receipt on PostgreSQL equals the in-memory one on every stand world). QA-A `0547cfdf`: probe — one receipt per workspace |
| R.06 | Shadow mode | Pass (automated + QA-A) | Smoke: steps 139 (blocks stay open over «Older»), 170 (the readiness checklist; the switch is off with its reason). API: `shadow-live.pg.test.ts` (two virtual hours in shadow: every decision marked, nothing sent), `us-shadow-live.pg.test.ts`. QA-A `0547cfdf`: probe — Shadow mode and readiness |
| R.07 | Authentication and session — QA-A stand sign-in | Pass (automated + QA-A) | Smoke: steps 76 (sign-in and every screen without page errors), 88/98 (two roles at sign-in), 100 A (one workspace — straight into it). API: `direct-api-step195.pg.test.ts` (401 without sign-in on every write; 403 MFA_REQUIRED with a password only), `roles-live.pg.test.ts`. Real identity provider — QA-B (B.04b) |
| R.08 | Density options (#22) | Pass (automated) | Smoke step 199: Compact · Standard · Comfortable, kept by the browser, Standard by default — 41 / 77 / 108 px. Standard above the 56–64 px target — decision for the QA lead (DECISIONS.md #22) |
| R.09 | Themes (light, dark) | Pass (automated) | Smoke: steps 93/96.1 (the theme toggle, kept over a reload, the system rules without a choice), 167 (Spruce Hybrid), and both themes in steps 146, 191, 197–201. `design-tokens.test.ts`: every text–background pair at least 4.5:1 in both themes |
| R.10 | Stop pricing and audit journal | Pass (automated + QA-A) | Smoke: steps 157 (status line first, then stop controls; kinds table and audit log folded), 161 (one card header), 191 (status line follows stop and resume; stale data never wears the stop colour). API: `stop-paths-step191.pg.test.ts`, `stop-overlap-step195.pg.test.ts`, `stop-superseded-step192.pg.test.ts`, `direct-api-step195.pg.test.ts` (resume only with 2FA), `audit-immutability-step195.pg.test.ts`. QA-A `0547cfdf`: probe — the screen answers in all five workspaces |
| R.11 | Price changes journals and exports | Pass (automated + QA-A) | Smoke: steps 96 (search filters as you type), 100 E, 104 (Export CSV and XLSX on every screen with data), 181 (filters survive navigation), 200 (exact interval under Period). API: `console.test.ts` steps 104 and 200 (what you see is what you export; file names; readable XLSX headers; 50 000-row ceiling), `screen-export-step104.pg.test.ts`. QA-A `0547cfdf`: probe — both journals |
| R.12 | Costs & floors, imports | Pass (automated + QA-A) | Smoke: steps 99 (template, check with errors by row, Apply of the check), 152, 163, 174 (min above max refused before any job; the table re-reads after Done), 175, 187 (unit cost typed on the offer page), 188, 189. API: `imports-step99.pg.test.ts`, `cost-import.pg.test.ts`, `console-live.pg.test.ts` (imports over 10 000 offers), `offer-cost-step187.pg.test.ts`. QA-A `0547cfdf`: probe — Costs & floors, floor page, import history |

---

## 3. Observations #01–#22 (QA lead, QA-A `dce7ca3`)

Observations #01–#04 are not in the handover text; their rows wait for the file. Rows marked **Decision** are not changed until the
Product Owner decides; an explanation in the six-point format goes into the December 18 report.

| # | Observation | Category | Plan | Status |
|---|---|---|---|---|
| 01–04 | Not in the handover text | — | Waiting for the file | Not tested |
| 05 | Date filtering: keep Today and Last 24 hours; exact interval; time zone | Function + UX | Both kept. Boundaries tested in step 195.1 (local midnight, exactly 24 hours, 23- and 25-hour days). Step 200: under «Period» the exact interval in the workspace zone — «From Dec 13, 2026, 00:00 UTC−5 to now» (Today), «From Dec 12, 2026, 10:42 UTC−5 to now» (Last 24 hours), a custom range to the last minute of its last day; on every screen with a period. In the calendar every choice — a preset or a custom range — takes effect with Apply; Cancel keeps the period (owner confirmed, 2026-12-14) | Pass (automated, step 200; red on the earlier code) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 06 | Export file names and columns: report, filters, one DEMO mark | UX | Done (step 200): one rule for every file — `TMPrice_[DEMO_]<workspace>_<report>_<period>[_<filters>]`, e.g. `TMPrice_DEMO_AuditLog_Today_2026-12-08.csv`, `…_AuditLog_Last24Hours_2026-12-08_174000Z.xlsx`, `…_AuditLog_Last30Days_2026-11-08_to_2026-12-08.csv`; screen exports, import templates, import error reports and price evidence. One DEMO mark. CSV keeps the technical headers; XLSX shows readable headings («Decision ID»). Times, currencies, Event and Correlation IDs unchanged. Two choices for Merdan in DECISIONS (#06): the workspace name in the file name, and the spelling «TMPrice» | Pass (automated, step 200; red on the earlier code) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 07 | Audit «Initiated by»: user / TMPrice / marketplace; why Walmart appears | UX question | **Decision** — explanation first | Not tested |
| 08 | Marketplace issue messages: plain wording, «View original message», neutral look | UX | Neutral look done (step 199): the explanation is neutral text behind «Details», colour only on the status pill. The sentence «provided directly by Amazon, without modification» waits for the «View original message» **Decision** — we do not store Amazon's text today, so the sentence would be untrue | Pass (automated, step 199; red on the earlier code) — deployed on QA-A `0547cfdf` (visual check — the QA lead) (neutral look) |
| 09 | Offers status counters: larger, approved colors, follow filters | UX | Approved — change: 14 px, field height; Total neutral, On green, In progress amber, Stopped red, Off grey (the dot stays); counts follow filters since step 191 | Pass (automated, step 198; red on the earlier layout) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 10 | Row height and density | UX | Approved — change: default (Standard) rows ~77 px instead of ~96 px; price, floor, status and Health always visible | Pass (automated, step 199; red on the earlier code) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 11 | Product color circles: purpose and source | UX question | **Decision** — explanation first | Not tested |
| 12 | Optional row number column (#) | UX | Approved — add: «Row number (#)» in Columns, off by default; follows filter, sort and page; pinned with the selection and offer columns | Pass (automated, step 199; red on the earlier code) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 13 | Filter labels ~14 px, semibold, high contrast | UX | Approved — change: every form label in the console — 14 px, semibold, text colour, as written (no capitals) | Pass (automated, step 198; red on the earlier layout) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 14 | Empty state: neutral instead of green | UX | Approved — change: status notices (empty result, «N selected», «job created») neutral; success and live stay green | Pass (automated, step 198; red on the earlier layout) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 15 | Expanded view resets when a filter returns zero offers | **Defect** S3 | Fix with a red test first | **Fail → fixed** (step 196.3, D-01; also during loading and on return to the screen) |
| 16 | Empty-state spacing from the counters (8–12 px) | UX | Approved — change: 12 px between the counters, the notice and «Reset filters» | Pass (automated, step 198; red on the earlier layout) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 17 | Truncated dropdown values | UX | Approved — change: a filter dropdown is as wide as its longest value (10–20 rem); before, «Unavailable for purchase» was cut at 1440 | Pass (automated, step 197; red on the earlier width) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 18 | Filter terminology table | UX | Approved renames done (step 197): All issues, Missing cost or fees, Amazon Automate Pricing on, Amazon price limits unknown, Unavailable for purchase — the same words in the status line, Overview, the offer pill and the readiness checklist; ES/FR/DE their own words. «Turned off» — **Decision** (#18a); «Below channel minimum» under «All issues» — **Decision** (#18b) | Pass (automated, step 197; red on the earlier dictionary) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 19 | Health column: short primary warning, details on expand | UX | Approved — change: the primary warning pill is always visible; explanation, what to do and other items behind «Details» («+N more») | Pass (automated, step 199; red on the earlier code) — deployed on QA-A `0547cfdf` (visual check — the QA lead). Fail found by the owner on 2026-12-15 — D-06: a long floor explanation pushed Health under the pinned Actions; fixed in step 213 |
| 20 | Checkbox column alignment | UX | Approved — change: on Offers the checkbox is its own narrow first column; the selection and offer columns stay pinned | Pass (automated, step 198; red on the earlier layout) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 21 | Column headers: 13–14 px, semibold, sticky, numeric alignment | UX | Approved — change: every table header — 14 px, semibold, text colour, as written; numeric headers wrap so Offers still fits at 1440; the actions header stays sticky on phones too | Pass (automated, step 198; red on the earlier layout) — deployed on QA-A `0547cfdf` (visual check — the QA lead) |
| 22 | Density options: Compact / Standard / Comfortable | UX | Added (step 199), remembered by the browser. Measured: Compact 41 px (target met), Standard 77 px (target 56–64 — not met), Comfortable 108 px. Step 209: what holds Standard at 77 px is content, not padding — the actions cell (60 px) and the effective-floor cell (57 px). Enable / Turn off stays visible (the safety lever for one offer, owner). Measured alternatives: a compact switch next to «⋯» — 74 px, table 24 px wider than the 1440 frame; the switch plus the floor source in a tooltip — 61 px, fits. Recommendation: keep 77 px for the pilot; the 61 px layout is the QA lead's choice (DECISIONS.md #22, **Decision**) | Pass (automated, step 199; red on the earlier code) — deployed on QA-A `0547cfdf` (visual check — the QA lead) (Standard height — Decision) |

---

## 4. Earlier reports — every item, reconciled

### 4.1 QA-A Testing 1.0 (build `b249573`, November 15–16)

| ID | Item | Status | Evidence / where it went |
|---|---|---|---|
| UX-01 | Excessive technical text | Fixed in steps 146–175 (#24, #27, #29); manual retest pending | Issues #24, #27, #29 |
| UX-02 | Channels scrolling | Fixed — step 156 (#25); manual retest pending | #25 |
| UX-03 | Actions compete with descriptions | Fixed — step 161 (card header) (#29); manual retest pending | #29 |
| UX-04 | Gaps and unused space | Fixed — steps 148–152, 175 (#27); manual retest pending | #27 |
| UX-05 | Stop pricing order | Fixed — step 157 (#28); manual retest pending | #28 |
| UX-06 | Repetitive copy | Fixed — steps 153–154 (rules in the smoke) (#29) | #29 |
| QA-01 | Floor, shadow-write and clearance invariants | P0 rows 7–11 (section 1) | Section 1 |
| QA-02 | Tenant isolation, import atomicity, QA live guard | P0 rows 6, 11 and H10 below | Section 1 |
| QA-03 | Stop/resume, audit journal, strategy versioning, export consistency | P0 rows 1–5, 13; E1.27–E1.28 | Section 1, section 2 |
| H1 | Price floor holds against strategy | P0 row 8 | Section 1 |
| H2 | Missing fee estimate — offer cannot price | P0 row 7 | Section 1 |
| H3 | Shadow guard | P0 row 11 | Section 1 |
| H6 | Tenant isolation by URL, search, decision ID, export | P0 row 6 | Section 1 |
| H10 | Import atomicity: one bad row blocks the file; stale check refused | Not tested in this round | To add to section 1 evidence (R-224) |
| H12 | Below-cost clearance | P0 row 9 | Section 1 |
| H14 | QA live refusal | P0 row 11 | Section 1 |
| Checklist | Offer switch, strategy versions, filters/exports, inventory, cost/bounds edge cases, roles, localization | Not tested in this round | E1.20–E1.28, R.01–R.12 |

### 4.2 QA-A Bug & Findings Report 1.0 (November 15–16)

| ID | Item | Fix | Status |
|---|---|---|---|
| BUG-01 | «Older» collapses expanded groups (Shadow mode) | Step 139 (#31) | Fixed, automated (browser smoke «step 139»); manual retest pending |
| BUG-02 | «Why this price» shrinks to «Why» after back | Step 139 (#32) | Fixed, automated; manual retest pending |
| BUG-03 | Rejected proposal shown as «corrected» | Step 137, one status vocabulary R-252 (#30) | Fixed, automated (contract test on a real Gate refusal); manual retest pending |
| INV-01 | Publish quantity 57 vs available 59 with «Buffer 0» | Step 138 — arithmetic correct, the row now names buffer 2 (#33) | Fixed, automated; manual retest pending |
| INV-02 | Outcome filter vs row status vocabulary | Step 137 | Fixed, automated; manual retest pending |
| INV-03 | Clearance bounds vs approved bounds | Step 137 (strategy row names the clearance bound) | Fixed, automated; manual retest pending |
| INV-04 | Retention «available until» wording | Steps 137, 145 | Fixed, automated; manual retest pending |
| UX-01…UX-16 | Grouped into #24–#29 | Steps 146–189 | See #24–#29 |

### 4.3 QA-A Testing 2.0 (build `ca02d4f`)

| ID | Item | Fix | Status |
|---|---|---|---|
| BUG-01 | Table not refreshed after bulk Apply | Step 174 | Fixed, automated (browser smoke «step 174»); manual retest pending |
| BUG-02 | Three identical MIN_ABOVE_MAX messages; codes shown | Step 174 | Fixed, automated |
| BUG-03 | Clearance without break-even showed values | Step 174 | Fixed, automated |
| BUG-04 | Unset floor wording | Step 174 | Fixed, automated |
| BUG-05 | «In the background» message after Done | Step 174 | Fixed, automated |
| Health | Each yellow row names its reason | Step 174 | Fixed, automated |
| Stage 3 | Client interface — Amazon US only | Step 176 (R-256) | Fixed, automated |
| Stage 4 | Quick UX fixes | Step 175 | Fixed, automated |
| #38 | Collapsible navigation, maximized and resizable tables, filter memory | Steps 180–183 | Fixed, automated; observation #15 reopens one part |
| #39 | Bulk selection: search, filters, «Select all matching»; bulk from Offers | Steps 177–179 | Fixed, automated; E1.20–E1.23 retest |

### 4.4 #27 retest table (QA lead, November 28, build `8d0cce0`)

| # | Item | Status |
|---|---|---|
| 1, 2, 4, 5, 7, 8, 12–15 | Refresh after bulk, Apply overlap, duplicate errors, invalid offers named, zero adjustments, background note, selection persistence, preview invalidation, minimum vs effective floor, shadow wording | Fixed (steps 174–179, 188); manual retest pending |
| 3 | Numeric header alignment in bulk previews | Fixed — step 189 (rule `NUM_ALIGN` on all screens) |
| 6 | Negative, zero and decimal input validation | **Partly** — one rule for bulk edit, strategy fields and unit cost; the QA lead to name any field that differs |
| 9 | Session persistence after refresh | **Decision** — question open since November 28 (filters per tab, or staying signed in?) |
| 10 | Second factor for bulk edits in shadow mode | **Decision** — question open since November 28 |
| 11 | Owner permissions for product details import | **Decision** — question open since November 28 |
| 16 | Consistent warning colors | **Partly** — fixed where found; the QA lead to name screens; observations #08, #14 continue it |
| 17 | Sticky selection summary | Fixed — step 189 |

### 4.5 QA-A reports of December 2–3 (step 191)

| ID | Item | Status |
|---|---|---|
| A1 | Status line refreshes after any change | Fixed, automated |
| A2 | Resume of any stop requires a second factor (R-257) | Fixed, database refuses; P0 row 3 |
| A3 | Reload signs out | By design (R-78: the session token lives in page memory) |
| A4 | Event ID and correlation ID | Fixed, no migration |
| A5 | Export file name: days in the workspace zone | Fixed; observation #06 continues |
| B | Wording: «Two-factor authentication (2FA)», «Today» preset, journal order, «Initiated by» | Fixed; observation #07 continues |
| E1 | Status counters follow the current filter | Fixed; observation #09 continues |
| E2 | Resume from the stopped target's card | Fixed, automated |
| E3 | Stale data tone | Fixed, automated |
| Matrix C | Queued writes before an account/storefront stop never go; overlapping stops | P0 rows 1, 2, 4 |

### 4.6 QA-A check of December 4 (step 193)

| # | Item | Status |
|---|---|---|
| 1 | Shadow receipt «Already proposed $X, held in shadow mode» | Fixed, automated |
| 2 | Workspace card «Price checks 24h» | Fixed, automated |
| 3 | Demo competitive summary every 10 minutes | Fixed (demo constant) |
| 4 | Empty Offers selection: message, counters, reset | Fixed; observations #14, #16 continue |
| 5 | «Demo store — Amazon US» description | Fixed |
| 6 | Loading line names the 8 s limit | Fixed |
| 7 | «Client already executing a query» warning | Fixed — rule in every test process (R-146) |

### 4.7 Open GitHub tickets

| Ticket | State | Next |
|---|---|---|
| #24–#29 (UX by screen) | Built; open until the QA lead's retest | Retest on the next QA-A build |
| #30–#33 (BUG-01…03, INV-01) | Fixed; open until retest | Same |
| #34–#36 (proposals) | Built (steps 146, 169–172) | Same |
| #38, #39 | Built (steps 177–183) | Same; observation #15 |
| #48 (red nights December 8–12) | Fix — step 194.3 (`tar` advisories), merging in repair mode | Closes on a green full run of `main` |

---

## 5. Defects found in this round

| ID | Defect | Severity | Found | Red test | Fix | Retest |
|---|---|---|---|---|---|---|
| D-01 | Expanded table view exits when a filter returns zero offers (observation #15). Wider than reported: it also dropped for the time of every load after a filter, search or sort, and on return to the screen, on Offers, Costs & floors and both Price changes journals | S3 | QA lead, `dce7ca3` | Browser smoke «step 196.3 (D-01)» — red on `c3c2c14`: 50 frames of the normal layout while a search loaded, normal layout and no «Restore the table» on the empty result | Step 196.3: the choice is one store per tab read by the table, a screen marker that stays during loading, and the empty result, which sits in the table frame while maximized | CI green (`bc54ff36`); on QA-A `0547cfdf` |
| D-02 | The scheduler's database login could switch to the data-cleanup role and delete fresh audit rows, minimum and maximum price versions, unit costs and strategy assignments of any workspace, and could delete an active price stop or system halt directly. No product code did this; it needed the scheduler's credentials (the console holds them too). | S1 (if a process credential leaks) | Step 195, P0 test of items 1 and 13 | `audit-immutability-step195.pg.test.ts` — red on `main` `a7639fa` (7 deletions listed in the step evidence) | Step 195: the cleanup role only reads; writes belong to a separate role no login can enter; schema rule 14и; mutation row «шаг 195», 10 of 10 caught | CI green; in main |
| D-03 | The content of an Amazon offer-change notification was used as competitor data for the price. The notification arrives in the message queue without a signature; whoever can put a message into the queue could name any competitor price and pull our price down to the floor. The floor, the maximum, the step limit, the input checks and shadow mode limited the damage; they did not stop it. Today no notification reaches the system (subscriptions are not created), so the pilot was not exposed. | S1 (if anyone other than Amazon can write to the queue) | Step 195.3, owner's P0 question | `amazon-notification-trust-step195.test.ts` — red on `main` `a7639fa` (price moved to $14.99 instead of $19.99) | Step 195.3: a notification only asks to read the offer again; the next read through the API (first in the window, at most half of it) decides. Decision Р-259 | CI green; in main `915f25a` |
| D-04 | An offer already repriced in shadow mode keeps getting price decisions after the seller turns on Amazon «Automate Pricing» for it. The requirement (R-115, ADR-0077) says our engine does not work for such an offer. In live mode the write path blocks the offer before anything is sent, so no price can reach Amazon; in shadow mode the decisions shown are ones live mode would never send. | S3 (shadow shows decisions that live would not make) | Step 196, building the QA scenarios workspace | `automate-pricing-block-step196.pg.test.ts` — red on `b3ad594` (the offer stayed active); `qa-scenarios-live.pg.test.ts` test 5 — red on `b3ad594` (12 decisions, «Calculated, not sent to your store») | Step 196.1, owner's variant (b): seeing Automate Pricing blocks the enabled offer in the database (migration 0245), in shadow and live alike; the engine does not evaluate a blocked offer under Automate Pricing — no decisions and no Gate holds; the seller sees one plain sentence on the offer, in Health and in «Why didn't my price change?»; Resume by an owner or manager lifts the block — only with two-factor authentication (2FA) and only for a cause the seller fixes in Amazon (the database keeps the list: today only Automate Pricing; any other block — no button, a refusal that names the cause). Mutation row «шаг 196.1», 6 of 6 caught | CI green; in main `915f25a`. Retested on QA-A `915f25a` through the API: no decisions, the sentence on the row, in Health and in «Why didn't my price change?», Resume offered on that offer only (not pressed on QA-A, so the scenario stays for the QA lead) |
| D-05 | A workspace with two accounts of one channel on one storefront (an agency, a second Amazon account) shows them alike: the storefront filter of Offers, Costs & floors and Strategies lists «amazon.com · Amazon» twice, and the Stop pricing cards say «Amazon account» twice — the seller cannot tell which account is stopped. | S4 (wrong account picked in a filter or a stop) | Step 196 retest on QA-A `915f25a`, «QA scenarios — Amazon US» | `account-names.test.ts` — red on `915f25a` (one label for both); `qa-scenarios-live.pg.test.ts` test 7 — red without the server change («amazon.com · Amazon \| amazon.com · Amazon») | Step 196.2: where a workspace has two accounts of one channel, the label names the account as Channels does — its name, or its identifier in the channel; with one account per channel nothing changes. A code mutation («always add the name») is caught by its own check | CI green, in main `c3c2c14`; verified on QA-A `c3c2c14` (API, 2026-12-13): both accounts named in the storefront filter and on Stop pricing, the stopped card is the second account; «Demo store» labels unchanged |
| D-06 | Offers, «QA scenarios — Amazon US», 1440: the long explanation of the effective floor widens the row, the table grows wider than its frame, and the pinned Actions column covers Health — the warnings are cut. At 1280–1366 Health is under Actions in every row. This breaks observation #19 (the primary warning is always visible). | S3 | Owner, screenshot review of `1d0da434`, 2026-12-15 | Browser smoke «step 213 (D-06, #19)» — red on `db2ebbbf`: the full floor text in the row with no disclosure; at 1280 the Health pill at 1055–1189 px under Actions from 1044 px, all 16 rows, the same at 1366; model test `floor-short.test.ts` — red (no short line) | Step 213: the floor cell shows a short source line («from minimum margin», «margin floor unavailable», …) with the full text behind a disclosure, as «Details» in Health (EN/DE/ES/FR); Health is pinned on the right next to Actions from 768 px, so a wide table scrolls under it. Owner's decision on the cost of pinning (2026-12-15): money stays in view — the floor comes right after the current price, and the Buy Box and Strategy columns sit before Health, so they are the ones that go under the pinned columns at 1280–1440; the Offers export is unchanged — Step 213.2 (owner: a cut number is not accepted): the margin sits right after the floor; the pinned group has an opaque background, a visible edge and a fade that covers the whole visible part of any column its edge cuts, on the right and, when the table is scrolled sideways, on the left | Smoke green at 1280, 1366, 1440 and 1920, including «price and floor in view on open» (red at 1280 on the first version of the fix); smoke «step 213.2» — no price, floor, margin or Buy Box amount seen partly cut without a fade at 1280–1920, on open and scrolled sideways (red on `e4783b75`: «57.97%» seen clean up to the pinned edge at 1280); before/after screenshots in `docs/evidence/step213-ux/`; in main `83f5c0a3` with step 213.2, deployed to QA-A (visual check — the QA lead) |
| D-07 | The status line says «Nothing needs attention» while Overview, under «What needs action?», says «1 offer is in clearance». Two answers to one question on one page. Clearance is a loss chosen on purpose (Р-227): it needs no action, so the status line is right and the card is wrong | S4 (mixed message) | Owner, screenshot review of QA-A, 2026-12-15 | Model `step214-honesty.test.ts` — red on `e82951de` (clearance listed as an action); console render — red (no «Worth knowing») | Step 214: «What needs action?» lists only actions — the status-line reasons and prices below break-even; empty, it says «Nothing needs your action.»; clearance moves below, under «Worth knowing», with the same count and link, still amber (owner: a deliberate loss must stay visible). Same words as the track R reference (EN/DE/ES/FR). Open question to the owner: a price below break-even is listed as an action but is not counted by the status line | Merged `0d08a8e9` (both CI runs green); QA-A `0d08a8e9`: Pass — API probe: no clearance under «What needs action?» in «Demo store» and «QA scenarios», the clearance offer under «Worth knowing» |
| D-08 | «QA scenarios — Amazon US»: the status line shows «amazon.com — Stale data» and «amazon.com — Fresh data» at once — the freshness of two Amazon accounts under one label | S4 (wrong account read) | Owner, screenshot review of QA-A, 2026-12-15 | Model — red on `e82951de`; HTTP on PostgreSQL, `qa-scenarios-live.pg.test.ts` — red: «amazon.com · 2 offers not read yet \| amazon.com · oldest reading 0 min» | Step 214: each freshness entry names its account as Channels does (rule D-05) — on the status line, the Channels account card and the readiness checklist alike; one account per channel keeps the plain storefront | Merged `0d08a8e9` (both CI runs green); QA-A `0d08a8e9`: Pass — API probe: each amazon.com freshness entry of «QA scenarios» names its account |
| D-09 | Inventory without a stock source shows a table of zeros (on hand 0, reserved 0, available 0) | S4 | Owner, screenshot review of QA-A, 2026-12-15 | Model `step215-inventory.test.ts` — red on `e3ba111b` (3 of 3); render and export, `console.test.ts` «step 215» — red (no figures field) | Owner's decision, option A: a workspace without a stock source shows «—» in On hand, Reserved and Available and the empty state «No stock yet. Connect a source…»; the Inventory export leaves those cells empty, as the screen. The API is unchanged. Option B (per product: «no record» vs «counted zero» when a source exists) — after December 18, in the deferred list as «data truth». Option B — step 223: per product, «—» for no record and 0 for a counted zero, on the screen, in the export and in the preview | Merged `7c94e188` (both CI runs green); deployed on QA-A `df3ecaaa` with a reset — «SMOKE GREEN» (reset 679 s, guard P0-09 in place, 5 demo workspaces), stand log clean, baseline 10 of 10, Offers filters 154 checks / 0 failures, screens 110 of 110; «QA scenarios» needs attention: 6 offers (D-12); browser check on QA-A — QA lead (PIN Access) |
| D-10 | The receipt of a price held by shadow mode shows one big «$14.00» — it reads as the price in the store, which did not change | S3 (misread money) | Owner, screenshot review of QA-A, 2026-12-15 | Model — red on `e82951de` (`$14.00`); console render — red (no note) | Step 214: the header reads «$18.50 → $14.00 (−24.3%) · Not sent (shadow mode)»; «was» is the store price the decision started from — unknown (older than 3 days, no snapshot), only the price and the note; EN/DE/ES/FR | Merged `0d08a8e9` (both CI runs green); deployed on QA-A — Pass (automated); browser check on QA-A (build `0d08a8e`, Chrome) — **Pass, visual check by owner** (2026-12-16): the header reads «$18.50 → $14.00 (−24.3%) · Not sent (shadow mode)» |
| D-11 | Money KPIs (e.g. «Without the floor … $175.60» on Shadow mode) are green, the colour of success — they read as profit | S4 | Owner, screenshot review of QA-A, 2026-12-15 | Browser smoke «step 214 (D-11)» — red on `e82951de`: the money figure in green in both themes | Step 214: a money KPI is the main text colour (rule of track R, R1a, moved to main alone) | Merged `0d08a8e9` (both CI runs green); deployed on QA-A — Pass (automated); browser check on QA-A (build `0d08a8e`, Chrome) — **Pass, visual check by owner** (2026-12-16): the money KPI is the dark text colour, not green |
| D-12 | «QA scenarios»: Overview lists «1 offer is priced below break-even» under «What needs action?», while the status line does not count it — it can say «Nothing needs attention». Same class as D-07: two answers to one question | S4 (mixed message) | Step 214 probe on QA-A; owner's decision 2026-12-16 | Model `step216-below-break-even.test.ts` — red on `7c94e188` (3 of 3: the status line said «Nothing needs attention» while the card said «1 offer is priced below break-even»); HTTP on PostgreSQL, `qa-scenarios-live.pg.test.ts` «step 216» — red: the status line named five reasons, not break-even | A price below break-even (outside clearance) is a reason of the status line, by the same rule as the Money filter «Below break-even»; the Offers «Needs attention» filter and Health name it with the same words; «What needs action?» on Overview lists exactly the reasons of the status line. Clearance stays under «Worth knowing» | Merged `df3ecaaa` (both CI runs green); deployed on QA-A `df3ecaaa` with a reset — «SMOKE GREEN» (reset 679 s, guard P0-09 in place, 5 demo workspaces), stand log clean, baseline 10 of 10, Offers filters 154 checks / 0 failures, screens 110 of 110; «QA scenarios» needs attention: 6 offers (D-12); browser check on QA-A — QA lead (PIN Access) |
| D-13 | Stock sync did not require a stock source, and a product without a figure from the source was not told apart from a counted zero. Harm: stock zeroed across the catalogue. Not reachable in the pilot: quantity writes are off | S1 | Our review of Inventory, 2026-12-20 | `stock-source-required.pg.test.ts` — red on `a0041fd9` (4 of 4); HTTP, `stock-only-live.pg.test.ts` — red; browser smoke «step 223» — red; the check before sending — red on the first version of the step | Step 223 (migration 0246): without an active stock source the sync is refused by the server, the store and the database, and the button says why; a product without a figure gets no quantity write; before every send the database asks again whether an active source has named a figure; a counted zero is still sent | Merged `0a325e36` (push, full and security runs green); automatic checks only, not deployed on QA-A yet (2026-12-20) |

### 5.1 Security findings (details only in the private security register)

The repository is public: a finding is listed here by its ID and state only. Details are in the private repository
`tmprice-team/tmprice-security` (owner; Merdan has read access). The state — fixed, open or accepted — is taken from the private register; as of 2026-12-17.

| ID | State | Step / details |
|---|---|---|
| SR-01 | open | details: `tmprice-team/tmprice-security` |
| SR-02 | open | details: `tmprice-team/tmprice-security` |
| SR-03 | open | details: `tmprice-team/tmprice-security` |
| SR-04 | open | details: `tmprice-team/tmprice-security` |
| SR-05 | open | details: `tmprice-team/tmprice-security` |
| SR-06 | open | details: `tmprice-team/tmprice-security` |
| SR-07 | open | details: `tmprice-team/tmprice-security` |
| SR-08 | open | details: `tmprice-team/tmprice-security` |
| SR-09 | open | details: `tmprice-team/tmprice-security` |
| SR-10 | open | details: `tmprice-team/tmprice-security` |
| SR-11 | open | details: `tmprice-team/tmprice-security` |
| SR-12 | open | details: `tmprice-team/tmprice-security` |
| SR-13 | open | details: `tmprice-team/tmprice-security` |
| SR-14 | accepted | details: `tmprice-team/tmprice-security` |
| SR-15 | open | details: `tmprice-team/tmprice-security` |
| SR-16 | open | details: `tmprice-team/tmprice-security` |
| SR-17 | open | details: `tmprice-team/tmprice-security` |
| SR-18 | fixed | step 217.1 |
| SR-19 | open | details: `tmprice-team/tmprice-security` |
| SR-20 | open | details: `tmprice-team/tmprice-security` |
| SR-21 | open | details: `tmprice-team/tmprice-security` |
| SR-22 | open | details: `tmprice-team/tmprice-security` |
| SR-23 | open | details: `tmprice-team/tmprice-security` |
| SR-24 | accepted | details: `tmprice-team/tmprice-security` |

SR-03 and SR-19 — decision for Merdan (report of December 18, decision 12; owner recommends yes).

SR-24 (caddy image) — dated check, owner's decision of 2026-12-19:
- **2027-01-05** — check whether caddy has a release built on Go ≥ 1.27.5 with the fixed Alpine packages.
- If there is none — our own caddy build by **2027-01-16**, when the SR-24 exceptions for caddy end.

---

## 6. QA-B and pilot readiness (handover, section 7)

*Reviewed 2026-12-13 (P3) on `main` `bc54ff36`, without spending: no machine bought, no seller account connected, no IAM change, nothing
published. CI evidence: fast lane [49123502424](https://github.com/mehmetkerim00/repracer/actions/runs/49123502424) and full run [49123509664](https://github.com/mehmetkerim00/repracer/actions/runs/49123509664) on `bc54ff36`, both green; a skipped test fails the build, so a green lane
means every named test ran. Locally 46 of the 56 deployment script tests pass; the other 10 need Docker Compose or gpg, which the
developer machine lacks — CI has both.*

| ID | Item | Status | Evidence, and what remains |
|---|---|---|---|
| B.01a | QA-B deployment configuration, without a machine | Pass (automated) | `pilot-deploy.test.ts` (every process of the pilot accepts its environment and the secrets files; the compose has the console, scheduler, task worker, operator panel, PostgreSQL with its daily copy, ClickHouse and the tunnel, no broker; the console is the production profile without the public demo), `pilot-db.test.ts` (the first build marks the stand `qa-b` or `pilot` and sets the live-writes guard; the QA-B reset runs only when both the configuration and the database say `qa-b`; «no traces» check), `clickhouse-reset.test.ts` (the analytics reset refuses outside `qa-b` before a single request) and `clickhouse-reset-qa-b.pg.test.ts` (full run, real ClickHouse: a row left by the rehearsal is seen, then nothing is left). QA-B differs from the pilot only by settings — one code |
| B.01b | QA-B deployment on a machine | Blocked | Machine not purchased (QA lead's approval; or variant B, B.17). Ready and inactive since 2026-12-06: Cloudflare tunnel `repracer-qa-b`, the Access policy «QA-B testers» and application; the identity project «TMPrice QA-B», separate from the pilot (tokens of one are refused by the other) |
| B.02 | Amazon SP-API integration | Blocked | Real seller account. Done without one: the sandbox (LWA token exchange; 32 calls with the models' sample parameters; the five port operations parse real sandbox responses — steps 70, 108); every SP-API response fixture checked against Amazon's models (`amazon-api-fixture-schema.test.ts`); the listings report, competitive summary polling, orders and FBA against HTTP models of SP-API (`amazon-report-discovery.pg.test.ts`, `amazon-summary-poll-live.pg.test.ts`, `amazon-fba-live.pg.test.ts`). The first real day is a written checklist of nine blocks (connection, listing form and price limits, listing status, Buy Box holder, notifications, 403 causes, rate limits, orders and FBA, write form without a write) |
| B.03 | Seller authorization and real 2FA | Blocked | QA-B machine and a seller account approved by the QA lead. On a model of the identity provider and of Amazon's consent: `pilot-live.pg.test.ts` (operator panel → invitation → sign-in with PKCE → onboarding → Connect Amazon → shadow → «Why this price», one run through HTTP like a browser), `connect-live.pg.test.ts` (consent, tokens stored encrypted, revocation → owner email), `identity.test.ts` (2FA counts only from the ID token of the same sign-in) |
| B.04a | Session behavior, model identity provider | Pass (automated) | `identity.test.ts` (forged, foreign, expired and algorithm-confused tokens refused; roles read on every request; a provider outage says «provider unavailable», not «sign in again»), `jwks.test.ts` (key cache and provider outage), `direct-api-step195.pg.test.ts` (no sign-in — 401 on every write; password only — 403 `MFA_REQUIRED` on resumes, going live and clearance). A reload signs in again: tokens live only in page memory (decision of December 2 reports, A3) |
| B.04b | Session behavior with the real provider (ZITADEL) | Blocked | QA-B machine: session lifetime, sign-out, 2FA prompts of the real provider |
| B.05 | Notification processing (live queue test) | Blocked | The QA lead for 15 minutes: two messages into the main queue (our key cannot send messages; IAM is not widened). Ready: the test scripts (dry run green), the receiver read the live queue for 75 s without errors (step 190), the dead-letter alarm cycle verified by the QA lead on 2026-12-01. Since 2026-12-12 a notification only triggers a re-read; prices come from data read through the SP-API (D-03). Subscriptions need a seller token (QA-B) |
| B.06a | Monitoring and alerting, configuration | Pass (automated) | `pilot-monitoring.test.ts` (every pilot process sends heartbeats, none can be turned off, each address is its own file; the setup script refuses a project with no notification integration and checks a recipient on every check), backup heartbeat after every copy, deploy and smoke refuse without external monitoring. Dead-letter queue alarm — verified by the QA lead (2026-12-01) |
| B.06b | Monitoring and alerting, live email | Blocked | QA-B machine: the heartbeat checks are created on deploy day; the email on a stopped process is first seen there |
| B.07 | Backup restoration and rollback | Pass (automated) | `pilot-db.test.ts`: a pilot copy restores with the owner key from standard input — region, live-writes guard, migration journal and the numbers come back (step 126); the rollback drill N → N+1 with a migration → back to N from the copy taken before the migration (step 131). `disaster-recovery.pg.test.ts` (database lost → restore script → console answers). On a machine, the first deploy ends with a red backups line until the first off-site pull and restore check — by design |
| B.08 | Live-write database guard | Pass (automated) | P0 row 11; `pilot-db.test.ts` — the first build sets `forbidden`, a deploy never sets or lifts it, a guard reset without an explicit `allowed` stops the deploy |
| B.09 | Amazon day-boundary verification | Blocked | 7+ consecutive days of shadow on a real account (R-204). The proof is computed by the database and accepted in the operator panel with 2FA: `day-boundary-live.pg.test.ts` (the panel lists storefronts with an unconfirmed boundary and the shadow proof; database refusals by cause; the accepted window goes to the journal and audit) |
| B.10 | Buy Box data accuracy | Blocked | Real account (A-29): the holder is the seller with more than half of the views; with no majority it is unknown and the price does not move. Verified on models and the sandbox only. First-day checklist, Buy Box block |
| B.11 | Amazon price-limit retrieval | Blocked | Real account (A-30): values of Amazon's Min/Max limits are not read yet. In shadow such offers are calculated with «price held»; in live mode they cannot be enabled, and the switch to live is refused while any enabled offer has them (step 136) |
| B.12 | Tax and price-basis assumptions | Blocked | The first live write (R-116): the read-back compares the applied price with the sent one; a difference equal to the tax rate stops all prices of the storefront. Shadow sends nothing, so only a live write proves it |
| B.13 | Pilot onboarding documentation | Pass (reviewed) | Draft checked against `bc54ff36`: every screen and button it names exists in the English dictionary; updated for 2026-12-12…13 (Automate Pricing — Resume with 2FA; resuming any stop needs 2FA; a price change that waited through a stop is decided again; a notification is only a signal). Not published |
| B.14 | Billing options | Blocked | Decision of the owner and the QA lead; nothing registered. Draft with fees from the providers' pages (read 2026-12-06) |
| B.15 | Terms of Service and Privacy Policy | Blocked | Legal review; not published. Checked against `bc54ff36` and updated (row density in browser storage; the Overview visit record; notifications only as a signal; Automate Pricing block and resume; a price change after a stop decided again). Placeholders in square brackets remain |
| B.16 | First pilot: 10–20 Amazon US SKUs, 7 days of shadow, inventory writes off | Not tested | Plan: the onboarding draft (B.13). Inventory writes stay off: they cannot be switched on until the owner confirms that no other tool manages stock (R-202), and for the pilot we do not confirm |
| B.17 | Variant B: QA-B rehearsal on the pilot server | Blocked | Decision by the QA lead: [DECISIONS.md](DECISIONS.md), «QA-B: its own machine (variant A) or a rehearsal on the pilot server (variant B)». Our recommendation: variant A — there is no safe switch from QA-B to the pilot, and building one a week before the first customer is an extra risk; B stays described as the alternative |
| B.18 | Stock source silent for more than N hours: a warning to the seller, and a decision on what to do with the quantities already in the channels (risk: selling an item that is not there) | Blocked | Not built. Required before quantity writes are switched on for a live account; the pilot does not need it — quantity writes are off (B.16). To decide: N, for the Inbound API and for a stock file separately. **[Merdan]** What to do with the quantities in the channels while the source is silent. Our recommendation: keep the last quantities, go on subtracting our orders, never raise them, and warn the seller by email and on Inventory; setting to 0 only by the seller's own action. Reason: an automatic 0 after a broken connection takes the whole catalogue off sale; the remaining risk is stock sold outside our channels, which we do not see. Today only a narrow case is covered: `INBOUND_SOURCE_SILENT`, a WARNING email, for the Inbound API only — a shipped order was confirmed more than 24 hours ago and the source has sent no newer figure for that product since. Nothing covers a stock file, and Inventory does not show when a source last reported — that line («Last stock figure: … ago») is ready on the redesign branch, not merged |

---

## Update log

| Date | Change |
|---|---|
| 2026-12-13 | Tracker opened: all earlier lists reconciled; P0 matrix in progress. |
| 2026-12-13 | P0 matrix: 19 checks — 13 Pass, 1 Fail fixed in step 195 (D-02, S1), 5 Not tested with red-first tests planned for step 195.2. Steps 195 and 195.1 in CI. |
| 2026-12-13 | Step 195.2: the five open P0 checks tested — 18 Pass, 1 Fail fixed (D-02); no new defects (red-first replaced by mutations: 12 database mutations and 3 code mutations, all caught by their own checks). Open: exchange-rate staleness at dispatch has no test (P0-08b). |
| 2026-12-13 | Step 195.3: owner's question on notification trust — new check P0-15 failed (D-03, S1): notification content moved prices; fixed — a notification only asks to read the offer again. QA-B reset now also wipes the analytics store and checks both databases for traces. Exchange-rate staleness at dispatch tested (P0-08b closed; no defect). 20 P0 checks: 18 Pass, 2 Fail fixed (CI pending). |
| 2026-12-13 | Step 196: «QA scenarios — Amazon US» workspace (E1.30) with offers in seven states; E1-r11…r14 and E1.29 pass automated; new defect D-04 (S3). |
| 2026-12-13 | Step 196.1: D-04 fixed (owner's variant (b)) — Automate Pricing blocks the offer in shadow as in live, no decisions, Resume by a person with 2FA and only for Automate Pricing. E1.29 split: Stopped — Pass; «In progress» on Amazon US — not testable on QA-A (shadow cannot produce it), covered by step 191 tests, not Pass. |
| 2026-12-13 | Steps 195.2–196.1 merged (`915f25a`) and deployed to QA-A with a reset: E1.31 Pass (baseline 10 of 10 equal), E1-r11…r14 and D-04 verified on QA-A. Step 196.2: new defect D-05 (S4, two accounts of one channel named alike) fixed. QA-A reset now takes about 11–12 minutes (699 s) with five demo workspaces. |
| 2026-12-13 | Step 196.2 merged (`c3c2c14`) and deployed to QA-A with a reset (696 s): baseline 10 of 10, D-04 and D-05 verified on QA-A. New probes `deploy/qa/probes` (baseline; Offers filters E1.11–E1.19 — 150 of 151 checks OK, the one miss transient). E1.13, E1.14, E1.17–E1.19 Pass, E1.15 Pass (automated); E1.11, E1.12, E1.16 partly verified — QA-A has no offer without a strategy, below break-even or without a Buy Box. Summary recounted: section 2 has 37 rows, not 39. Step 196.3: D-01 (#15) fixed — wider than reported. |
| 2026-12-13 | Step 196.4: QA scenarios gets offers without a strategy, without bounds, below break-even, with no Buy Box and with our Buy Box (16 offers). E1.11, E1.12, E1.16 Pass (automated, red on the earlier seeding); QA-A check after the deploy. |
| 2026-12-13 | Step 196.3 fast CI red: the new screen store lacked a server snapshot, and seven console tests that render on the server failed; fixed (step 196.3, second commit). Step 197: approved #18 renames (except «Turned off») and #17 (filter dropdown values no longer cut off) — Pass (automated, red first). Explanations for #07, #08, #11, #18a, #18b and «Unavailable for purchase / Unpublished do not stop writes» — DECISIONS.md. |
| 2026-12-13 | Step 198: #09, #13, #14, #16, #20, #21 — Pass (automated; every one red first on the earlier layout, light and dark, 1440 and 375). |
| 2026-12-13 | Step 199: #19, #08 (neutral look), #12, #10, #22 — Pass (automated, red first). Standard rows 77 px against the 56–64 px target — a decision for the QA lead (DECISIONS.md #22). |
| 2026-12-13 | Step 199, found by the full smoke: the Health «Details» link was an 18 px touch target on phones, and resetting a column width by double-click did not return to the default (step 183) — both fixed. Step 200: #05 (exact interval under «Period») and #06 (file names, one DEMO mark, readable XLSX headings) — Pass (automated, red first). |
| 2026-12-13 | Step 201: Offers P1 checks — E1.20–E1.25, E1.27, E1.28, E1.32 Pass (automated). New smoke on Offers itself for selection (tick, untick, select all across pages, outside the filter, review), kept columns and the narrowest column; existing tests cited for the rest. No defects — red-first replaced by four manual mutations, all caught. |
| 2026-12-13 | P3 review of QA-B and pilot readiness on `bc54ff36` (section 6): 20 rows after splitting what can be checked now from what needs a machine — 6 Pass (configuration, session on the model provider, monitoring configuration, backup restore and rollback drills, the live-write guard, the onboarding draft), 13 Blocked (machine, real seller account, the QA lead's 15 minutes on AWS, legal review, decisions), 1 Not tested (the first pilot itself). Onboarding, Terms and Privacy drafts updated for the changes of December 12–13. Variant B written for the QA lead's decision. Nothing bought, connected, published or widened. |
| 2026-12-13 | Step 200 fast CI red, two tests, product correct: the 10 000-offer run still expected the old export name of the price journal (the step 200 rule gives `TMPrice_<workspace>_PriceChanges_AllKept_to_<date>.csv`); the step 199 smoke waited for «fewer than 10 rows» after a search and could catch the loading skeleton with none (Offers keeps no previous rows while a filtered answer is on its way). Both fixed; the race red first by delaying the filtered answer. No retries, no weaker assertions. |
| 2026-12-13 | QA-B recommendation (owner, 2026-12-13): variant A; approved by the Product Owner on 2026-12-15. Variant A — QA-B on its own machine, then a clean pilot; variant B stays described as the alternative (DECISIONS.md, B.17). |
| 2026-12-13 | Stack 197–203 merged (`0547cfdf`) and deployed to QA-A with a reset: «SMOKE GREEN», stand log clean; baseline 10 of 10, D-04 and D-05; Offers filters 154 checks, failures 0 — E1.11, E1.12, E1.16 confirmed on QA-A; new probe `screens.mjs` — 110 of 110 screens in five workspaces. Regression R.01–R.12 — Pass. Observations #05–#22 (except the decisions) and D-01 are on QA-A; the visual check there is the QA lead's (Access one-time PIN). |
| 2026-12-14 | Step 205: the 10 000-offer console run measures the job limit in seconds of a reference runner (a benchmark in the same job); a slow runner no longer turns a correct build red. Step 206: CI removes the packages.microsoft.com source before installing the PostgreSQL client (a 403 from that source stopped one run before its first test). No product change. |
| 2026-12-14 | Steps 207–208: the public site tmprice.com is in the repository; untrue claims corrected (Amazon.com US only; no price cuts below break-even; audit retention as stored; inventory writes after confirmation), own font, favicon, link preview, the privacy text moved to its own page unchanged. Not part of the console; the privacy text goes to the legal review (B.15). |
| 2026-12-15 | Step 208.1: the full run of step 208 was red in one browser test (step 201, «page 2: every row ticked»). With «select all matching» the ticks of a new page come from the server's selection answer, which arrives after the rows; the test read the first frame. The test now waits for that answer, and the answer is delayed 1.5 s on every run so the race is always exercised (red first with the old checks). No retries, no weaker assertions. Product note: for the time of that one request a new page showed its rows unticked — fixed in step 210. |
| 2026-12-15 | Step 209: #22 measured — Standard is 77 px because of content (actions 60 px, effective floor 57 px), not padding. A compact switch in the row gives 74 px and overflows the 1440 frame; with the floor source in a tooltip, 61 px and fits. Enable / Turn off stays visible (owner). Recommendation: keep 77 px for the pilot; the 61 px layout is the QA lead's decision (DECISIONS.md #22). |
| 2026-12-15 | Step 210 (owner: not deferred — bulk operations on prices and limits): while the server's selection answer is on its way, a row whose tick depends on it is busy (aria-busy, cannot be clicked, a tooltip says why); after the answer it shows the exact state. Only a change of the «select all matching» filters, the page shown or the data makes rows wait, so ticking rows one after another never hits a busy row. Offers, Costs & floors and Strategies → Assign. Red first: with the answer delayed, the old code showed the five selected rows of page 2 unticked and clickable. |
| 2026-12-15 | Step 211 (owner): the `tar` audit exception is extended to 2027-03-31 with the same advisories and paths; its condition — no running process loads `tar` — is now a test. Before the first switch to live the Kafka client's installer stops running at all (deferred list). |
| 2026-12-15 | D-06 (owner, screenshot review): on Offers a long floor explanation pushed Health under the pinned Actions column, against #19. Step 213: a short floor line with the full text behind a disclosure, and Health pinned next to Actions; red browser test first at 1280–1920. |
| 2026-12-15 | Step 213 merged (`6f915dde`); owner's decision on the cost of pinning Health: money stays in view, the Buy Box and Strategy columns give way first. Deployed to QA-A with a reset: «SMOKE GREEN», stand log clean, baseline 10 of 10, Offers filters 154 / 0 failures, screens 110 of 110. |
| 2026-12-15 | Step 213.2 (owner: a cut number is not accepted): money columns price → floor → margin; the pinned Health and Actions have an opaque background, a visible edge and a fade over any column their edge cuts; the same on the left edge when the table is scrolled. Red browser test first (margin «57.97%» readable as «57.» at 1280). The column headers under the sticky selection bar stay in the deferred list until after December 18. |
| 2026-12-15 | Step 213.2 merged (`83f5c0a3`) and deployed to QA-A with a reset: «SMOKE GREEN», stand log clean, baseline 10 of 10, Offers filters 154 / 0 failures, screens 110 of 110. |
| 2026-12-15 | D-07…D-11 (owner, screenshot review of QA-A): P1 before December 18, apart from the console redesign. Step 214: D-07, D-08, D-10, D-11 fixed with red tests first (text, data and colour only, no layout change); D-09 — the API returns 0, not «unknown», for a product with no stock record: a question to the owner. |
| 2026-12-15 | Step 214 merged (`0d08a8e9`) and deployed to QA-A with a reset: «SMOKE GREEN», stand log clean, baseline 10 of 10, Offers filters 154 / 0 failures, screens 110 of 110; D-07 and D-08 confirmed by an API probe on QA-A. D-09 — still the owner's question. |
| 2026-12-16 | D-09, owner's decision: option A before December 18 — a workspace without a stock source shows «—» and the empty state, the API is not changed; option B after December 18. Step 215: red tests first (model, render, export). |
| 2026-12-16 | D-12, owner's decision: a price below break-even is a reason of the status line, the same class as D-07, a separate small step before December 18. Step 216: red tests first (model and HTTP on PostgreSQL); the reason has the Money filter's words in all four languages. |
| 2026-12-16 | Steps 215 (D-09) and 216 (D-12) merged (`7c94e188`, `df3ecaaa`; both CI runs green) and deployed on QA-A with a reset — «SMOKE GREEN» (reset 679 s, guard P0-09 in place, 5 demo workspaces), stand log clean, baseline 10 of 10, Offers filters 154 checks / 0 failures, screens 110 of 110; «QA scenarios» needs attention: 6 offers (D-12). |
| 2026-12-16 | D-10 and D-11: visual check by owner on QA-A (build `0d08a8e`, Chrome) — Pass. D-10: the receipt of a price held by shadow mode reads «$18.50 → $14.00 (−24.3%) · Not sent (shadow mode)». D-11: the money KPI tile is the dark text colour, not green. |
| 2026-12-16 | Security (Merdan's document of December 15, section 3): threat model, risk register and ASVS 5.0 Level 2 matrix — private repository. Scanners in CI (step 217). Three high findings, P0 by the owner: steps 218 and 219 (fixes with red tests), step 220 next — section 5.1. |
| 2026-12-17 | Section 5.1 brought to December 17: each finding by ID and state only, the state taken from the private register (fixed, open or accepted); details in the private repository `tmprice-team/tmprice-security`. Decisions taken by the owner are marked «owner»; «Product Owner» stays for Merdan's decisions. |
| 2026-12-19 | Section 5.1: dated check for SR-24 (caddy image) — 2027-01-05 look for a caddy release on Go ≥ 1.27.5 with the fixed Alpine packages; if none, our own caddy build by 2027-01-16 (owner's decision). State of SR-24 unchanged (accepted). |
| 2026-12-20 | D-13 found while reviewing Inventory, severity S1 (owner); D-09, option B — both in step 223. Merge approved by the owner on green push, full and security runs. |
| 2026-12-20 | Step 223 merged (`0a325e36`; push run [50668874595](https://github.com/mehmetkerim00/repracer/actions/runs/50668874595), full run [50668878906](https://github.com/mehmetkerim00/repracer/actions/runs/50668878906) and the security scan green): D-13 and D-09, option B. New row B.18: a warning for a silent stock source, required before quantity writes are switched on for a live account; what to do with the quantities in the channels — a decision for the QA lead **[Merdan]**, with our recommendation. |
