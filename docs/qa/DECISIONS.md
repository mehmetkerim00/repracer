# Decisions and explanations for the QA lead — December 18 report (draft)

Each item uses the six-point format: why it exists, the client's problem, how it works, why this way, whether there is something
simpler, recommendation. Items marked **Decision** need the QA lead's answer; items marked **Explanation** describe a decision the
owner has already taken. The tracker is [TRACKER.md](TRACKER.md).

## D-04. Amazon «Automate Pricing» on an offer: block, not automatic return — Explanation

1. **Why it exists.** Amazon «Automate Pricing» is Amazon's own repricer. When it is on for an offer, Amazon changes that offer's price
   by its own rules. If TMPrice also repriced the offer, two automations would set one price.
2. **The client's problem.** Two repricers on one price fight each other: the price jumps, and the seller cannot tell who set it or why.
   In shadow mode there was a second problem (defect D-04): TMPrice kept showing price decisions for such an offer, although in live mode
   none of them could ever be sent. The trial showed something live mode would not do.
3. **How it works.** When TMPrice sees Automate Pricing on an offer that has repricing on — when it reads the catalog, or reads the offer
   before sending a price in live mode — the offer is stopped. Shadow and live behave the same. TMPrice makes no price decisions for the
   offer. The offer says one sentence on the Offers row, in Health and in «Why didn't my price change?»: «Amazon Automate Pricing is on
   for this offer. TMPrice does not change its price. Turn it off in Seller Central, then click Resume.» The seller turns Automate
   Pricing off in Seller Central and clicks **Resume** (owner or manager, signed in with two-factor authentication (2FA) — like resuming
   any stop — recorded in the audit log). If Automate Pricing is still on, the next read stops the offer again.
   **Resume lifts only this kind of stop.** The database keeps an explicit list of causes the seller can fix in Amazon; today it holds
   one — Automate Pricing. An offer stopped for any other cause (for example, Amazon answered about a different offer) shows no Resume
   button; a direct request is refused and names the cause, and our team lifts such a stop, as before.
4. **Why this way.** Three reasons:
   - *Shadow mode equals live mode.* The trial week must show exactly what live mode would do. Live mode already stops the offer before
     any price is sent; shadow mode now does the same.
   - *Explicit consent.* The seller chose Amazon's tool for this offer. Handing the price back to TMPrice is the seller's decision,
     made with one click and 2FA — not something TMPrice does on its own. Resuming prices always needs 2FA, so this one does too.
   - *Never two automations on one price.* An automatic return would mean TMPrice silently takes the price back the moment it stops
     seeing Automate Pricing — for example while the seller is only trying Amazon's tool out, or because a catalog read came hours later.
5. **Is there something simpler?**
   - *Return automatically when the next read shows Automate Pricing off.* Saves one click, but TMPrice would start pricing without the
     seller's decision, and catalog reads hours apart would make the offer switch back and forth.
   - *Only warn and keep calculating.* This is defect D-04 itself: the trial shows decisions that live mode never sends.
6. **Recommendation.** Keep the block with Resume by a person — with 2FA and only for Automate Pricing (owner's decisions,
   December 13). Retest on QA-A after the next deploy: workspace «QA scenarios — Amazon US», the Automate Pricing offer — stopped, no
   price decisions, the sentence in three places; Resume signed in with a password only is refused; with 2FA the offer is no longer
   stopped and the button is gone.

## #07. Who appears under «Initiated by» in the audit log, and why Walmart is there — Decision

1. **Why it exists.** The audit log on Stop pricing answers «who did this» for every stop, resume, role change and marketplace event. A
   seller who sees prices stopped must know whether a colleague, TMPrice itself or the marketplace caused it.
2. **The client's problem.** Without the initiator a stop looks like a malfunction. With the wrong initiator the seller asks the wrong
   person: a colleague, our support, or Seller Central.
3. **How it works today.** The column holds one of three kinds of value:
   - a person — shown by role: «You (Owner)» for the viewer, otherwise «Owner» or «Manager»; the person's name is in the Subject and in
     the headline («Stopped … by Jamie Lee»), not in this column;
   - «System» — TMPrice stopped or released something on its own (a storefront halt on suspicious market data, a release after a fresh
     sample);
   - a marketplace name — an event the marketplace caused. Today there is exactly one such event: Walmart unpublished an offer under its
     uncompetitive-price rule («the same product is cheaper elsewhere»). That is why «Walmart» appears: «Demo store» has walmart.com, and two
     of its offers are unpublished by the simulated Walmart rule. An Amazon US workspace never shows a marketplace row today — Amazon's
     «Unavailable for purchase» status is shown on Offers and in Health, not in this log.
4. **Why this way.** One column keeps the log narrow and answers the one question the seller asks. The marketplace event sits in the same
   log because it changes what shoppers see, and the seller should find it where the stops are.
5. **Is there something simpler?**
   - *A separate «Event source» column (Person / TMPrice / Marketplace).* Clearer at a glance, but the table gets wider on every screen
     size, and the column repeats what the value already says.
   - *Clearer values in the existing column.* «Jamie Lee (Owner)» instead of «Owner», «TMPrice» instead of «System», «Walmart — marketplace
     event» instead of «Walmart». Same width, the three kinds can no longer be confused.
6. **Recommendation.** Clearer values in the one column (the second option): the person's name with the role, «TMPrice», and «<marketplace>
   — marketplace event». No new column. The export keeps the same values. Needs your decision before we change it.

## #08. «View original message» for marketplace issues — Decision

1. **Why it exists.** When a marketplace restricts an offer, TMPrice shows one plain sentence and what to do. You asked to see the
   marketplace's own wording as well.
2. **The client's problem.** Our sentence is short and translated into plain words. When the seller opens a case with Amazon, they need
   Amazon's exact text and code, and they need to trust that we did not reword a restriction.
3. **How it works today.** For Amazon we store the status of the listing (buyable, discoverable, deleted), the severities of its issues and
   Amazon's enforcement actions (for example «listing suppressed»). We do **not** store Amazon's issue message text: the adapter reads it
   and drops it. So there is nothing to show behind «View original message» yet. For Walmart (demo only) the event comes from the
   simulator, and there is no original text at all.
4. **Why this way.** Until now the screen needed only the facts that drive a decision: can the offer be bought, and what does the seller
   do. Amazon's message is long, technical, English-only, and changes wording without notice.
5. **Is there something simpler?**
   - *Show nothing more.* The seller copies the SKU and looks the issue up in Seller Central — one extra step, but no new stored data.
   - *Store and show Amazon's message as is.* Keep Amazon's issue code, message and severity per offer (Amazon Information, kept at most
     18 months like other channel data), and show it unchanged behind «View original message — provided by Amazon» in the Health details
     (#19). One step of work: storage, the adapter keeps the text, the screen shows it.
6. **Recommendation.** Store and show Amazon's message unchanged (the second option), for Amazon only — the only MVP channel. Our one-line
   sentence stays the primary text; the original is one click away. On QA-A the demo can only show synthetic messages, clearly marked.
   Needs your decision; it is one step of work.

## #11. Color circles under product names — Decision

1. **Why it exists.** Sellers often sell one product in several colors: «Plant pot» green and «Plant pot» terracotta. In a long table the
   names look the same; the color tells the variants apart.
2. **The client's problem.** Without it the seller opens the wrong offer, or changes bounds of the wrong variant.
3. **How it works.** The color is the seller's own word for the product, set by the import «Product details» (Costs & floors → More
   imports). It is shown as a second line under the product name. A small circle appears only when the word is one of 12 known colors
   (in English, German, Spanish or French); an unknown word is shown as text without a circle. TMPrice never guesses a color from the
   product name. In the demo the colors are synthetic product data, seeded as a seller would import them. A real client sees colors only
   after importing them.
4. **Why this way.** Only the seller knows the variant. Guessing from the name would be wrong often enough to mislead.
5. **Is there something simpler?**
   - *Remove the circles, keep the color word.* Same information, a little less visual help.
   - *Remove colors entirely.* Variants become indistinguishable in tables.
6. **Recommendation.** Keep them — they represent real product variants and come from the seller's own data — and make them slightly more
   visible as you suggested (a slightly larger circle and the tooltip «Color from your product details»). Needs your confirmation.

## #18a. «Turned off» next to «Repricing → Off» — Decision

1. **Why it exists.** «Repricing → Off» lists every offer TMPrice does not price. «Turned off» (under issues) lists only the offers a
   person deliberately turned off, with who, when and the note.
2. **The client's problem.** An offer can be off for two very different reasons, and each needs a different action:
   - *not set up yet* — the seller adds the missing unit cost, bounds or strategy, then switches it on;
   - *excluded on purpose* — someone decided «do not touch this SKU» (a negotiated price, a product being phased out). The seller should
     review now and then whether the exclusion is still needed.
3. **How it works.** «Repricing → Off» is the pricing switch of the offer: off for any reason — never enabled because setup is missing, a
   new offer from Amazon (repricing never switches itself on), or turned off by a person. «Turned off» is only the last case: the journal
   of the switch has a person's «Turn off» as its latest entry. In your test «Demo store» returned Off = 2 (offers without unit cost, never
   enabled) and Turned off = 0 (nobody had turned anything off) — both are correct. In «QA scenarios — Amazon US» Off has four offers, and
   Turned off exactly one of them.
4. **Why this way.** A deliberate exclusion is a business decision that should stay visible; «not set up» is a to-do. Mixing them hides
   either the decisions or the to-dos.
5. **Is there something simpler?**
   - *Only «Repricing → Off».* One filter fewer, but «why is this SKU not repriced?» needs a click into each offer.
   - *Rename «Turned off» to «Repricing disabled — pending justification»* (your table). It says the difference, but «pending
     justification» promises a review step that does not exist: the note is optional today, and nothing asks for it again.
6. **Recommendation.** Keep both filters and rename «Turned off» to **«Turned off by a person»**, so the difference from Off is in the
   name. If you want a justification to be required, that is a feature change (a mandatory note on «Turn off») — your decision.

## #18b. Should «Below channel minimum» appear under «All issues»? — Decision

1. **Why it exists.** Amazon lets a seller set their own Min and Max price on a SKU in Seller Central. «Below channel minimum» means our
   floor is lower than that Amazon Min.
2. **The client's problem.** The seller might expect TMPrice to go down to its own floor, while Amazon will not accept a price below its
   Min.
3. **How it works.** TMPrice never sends a price below the channel's Min: such a decision is held («no change, outside the channel's
   limits») with both amounts shown in the receipt. The offer is still priced normally above the Min. The offer page and Health show both
   limits side by side. «All issues» today collects only what stops or blocks repricing or needs data: missing cost or fees, Amazon
   Automate Pricing, Amazon price limits unknown, unavailable for purchase, turned off (the names from your #18 table, renamed in step 197).
4. **Why this way.** «All issues» is the seller's to-do list: every entry means repricing is not working for that offer. «Below channel
   minimum» is a narrower range, not a failure — prices are protected and still move.
5. **Is there something simpler?**
   - *Add it to «All issues».* The list grows with offers that work, and the real blockers are harder to see.
   - *Keep it out, but findable.* Health already names it; a separate filter «Channel limits narrower than ours» could list such offers.
6. **Recommendation.** Keep it out of «All issues»; keep it visible in Health with a neutral (informational) look. A separate filter only
   if pilot sellers ask for it.

## #22. Row heights of the three densities — Decision

1. **Why it exists.** Offers now has three densities — Compact, Standard (default) and Comfortable — as you asked in #10 and #22. Your
   targets: Compact ~40–48 px, Standard ~56–64 px, Comfortable ~72–80 px, «suggested targets, not rigid limits».
2. **The client's problem.** Tall rows mean fewer offers per screen and more scrolling; too dense rows hide what the seller needs to act.
3. **How it works.** Measured in a 16-offer workspace with the default columns and Health, at 1440 px:
   - Compact — **41 px**: one line per offer; the color and ID line, the floor source and the strategy note are in tooltips; the actions sit
     in one row. Price, effective floor, status and Health stay visible. The table is ~50 px wider than the frame and scrolls sideways
     inside it.
   - Standard — **77 px** (was ~96 px before the change): «Why this price» (or «No decisions yet») and «⋯» on one line, the
     Enable / Turn off button under them; the Health warning on one line with «Details» under it. The table fits the 1440 frame.
   - Comfortable — **108 px**: the earlier layout with more padding.
4. **Why this way.** Two cells keep a Standard row at 77 px: the content of each, not the padding (8 px above and below).
   - *Actions*, 60 px: «Why this price» and «⋯» on one line, the Enable / Turn off button under them.
   - *Effective floor*, 57 px: the amount, and under it where the floor comes from («from your minimum price»), which wraps to two
     lines in this column.
   Enable / Turn off stays visible in the row: it is the seller's safety lever for one offer, so it does not move into «⋯» (owner's
   decision).
5. **Is there something simpler?** We measured three layouts in the same workspace at 1440 px:
   - *A compact on/off switch next to «⋯», instead of the button under it* (named for screen readers, e.g. «Repricing for Plant pot,
     green: on»). Rows become **74 px**, and the table becomes 24 px wider than the 1440 frame. The floor cell still holds the row.
   - *The switch, and the floor source in a tooltip as in Compact* (the floor amount stays visible). Rows become **61 px**, and the
     table fits the 1440 frame. The cost: to see why the floor is what it is, the seller hovers the amount or opens the floor page.
   - *Keep Standard as it is (77 px).* Every action and the floor source are visible; rows are 20 % shorter than before.
   - Separately, Comfortable could be made ~80 px by keeping the earlier layout with the standard padding instead of more.
6. **Recommendation.** Keep Standard at 77 px for the pilot (owner's decision). If you prefer your 56–64 px, the only layout
   that reaches it with the table still fitting 1440 is the switch plus the floor source in a tooltip (61 px) — your decision.

## #19, #22. Offers on one line at 1280–1439 px: where the margin goes — Explanation

1. **Why it exists.** In the console redesign (track R, step R3b) each Offers row is one line, and «Health» and «Actions» stay pinned at
   the right edge (step 213, your #19: Health is safety information and must not scroll away).
2. **The client's problem.** At 1280–1439 px the one-line row, the pinned Health and Actions, and every money column do not fit side by
   side. Something has to give: the safety columns or one money column.
3. **How it works.** Price and the effective floor are in view at every width from 1280 px. Margin is in view from 1440 px; at 1280–1439 px
   it sits under the pinned group, and the seller scrolls the table sideways to read it. The edge of the pinned group fades, as in step
   213, so a cut number is never shown as a clean, readable value. Health and Actions keep their full width and stay pinned.
4. **Why this way.** Health is safety information (#19); narrowing it to «…» or unpinning it below 1440 px would hide the reason an offer
   needs attention. Price and floor are what the seller acts on; margin is derived from them and is one sideways scroll away.
5. **Is there something simpler?** Three alternatives were measured: narrow the Health pill to «…»; narrow Actions; unpin Health below
   1440 px. Each makes room for margin at 1280 px, and each weakens a safety column.
6. **Recommendation.** Keep it as built (owner's decision 2026-12-16): Health and Actions at full width and pinned; price and floor
   always in view; margin from 1440 px or by scrolling the table.

## #06. Export file names: the workspace in the name, and the spelling «TMPrice» — Decision

1. **Why it exists.** You asked for meaningful file names that name the report and the filters, with one DEMO mark (#06). This is done:
   `TMPrice_DEMO_AuditLog_Today_2026-12-08.csv`, `TMPrice_DEMO_AuditLog_Last24Hours_2026-12-08_174000Z.xlsx`,
   `TMPrice_DEMO_AuditLog_Last30Days_2026-11-08_to_2026-12-08.csv` — for every screen export, import template, import error report and
   price evidence file. Two details differ from your examples and need your answer.
2. **The client's problem.** An agency downloads files from several workspaces into one folder; a file must say whose data it holds.
3. **How it works.**
   - *The workspace name is part of the file name* for every workspace except the main demo:
     `TMPrice_Blue-Ridge-Trading_Offers_AsOf_2026-12-13_154200Z_NeedsAttention-NoUnitCost.csv`. The main demo has none — the DEMO mark
     names it, exactly as in your examples. A demo seller with its own name keeps it after the mark, without repeating «Demo»:
     `TMPrice_DEMO_Store-Amazon-US_…` for «Demo store — Amazon US».
   - *The brand is spelled «TMPrice»*, as in the product and in your own report files («TMPrice_QA-A_Bug_Report_1.0.pdf»); your examples
     wrote «TMprice».
4. **Why this way.** Without the workspace, files of two sellers from the same day have the same name, and the browser saves the second
   as «(1)». The spelling follows the brand rule of the console.
5. **Is there something simpler?**
   - *Exactly your examples* — no workspace name and «TMprice». One line each to change; files of different workspaces then differ only
     inside the file (the «About this export» sheet of an XLSX names the workspace; a CSV does not).
6. **Recommendation.** Keep the workspace name and «TMPrice». If you prefer your examples literally, we change it in one step.

## QA-B: its own machine (variant A) or a rehearsal on the pilot server (variant B) — Decision

1. **Why it exists.** QA-B is the first run of the real setup: real sign-in with two-factor authentication, a real Amazon US seller
   authorization, the real deployment with backups, heartbeats and logs. It is also the rehearsal of the pilot deployment. The plan of
   November 16 is a separate machine (4 vCPU, 8 GB RAM, 80 GB SSD), and nothing is bought without your approval. Variant B uses the pilot
   server for the rehearsal instead of a second machine.
2. **The client's problem.** The first pilot seller must not be the first person to see the real sign-in, the real Amazon connection and
   the real deployment work together. Whatever the rehearsal finds, the seller does not meet.
3. **How variant B works.**
   - The pilot server is bought and set up as QA-B: the stand mark `qa-b`, Cloudflare Access in front, the QA-B identity project, the QA-B
     heartbeat checks, your SSH gate for logs and reset. The live-writes guard is on, as on every stand: nothing is sent to Amazon.
   - At the end of the rehearsal:
     - the QA-B reset (one command) builds an empty database;
     - the analytics database is emptied;
     - a read-only check proves that no seller, person or audit row is left (built on December 12 for this purpose).
   - Then the switch to the pilot:
     - a new database marked `pilot`, with the guard on;
     - new secrets;
     - the rehearsal backups deleted on the server and on the operator machine;
     - `app.<domain>` routed to the machine, while the QA-B address, its Access application, its heartbeat checks and your gate key are
       removed;
     - the seller account used in the rehearsal disconnected in Seller Central.
4. **What variant B needs and what we risk.**
   - *Needs:*
     - your approval to buy the pilot server now, not at the pilot start;
     - your approval of the seller account used for the rehearsal;
     - one engineering step before the rehearsal: a guarded switch command with a drill test. Today the switch would mean deleting a
       database by hand on the server, and nothing guards that.
   - *Risk 1 — rehearsal data left in the pilot.*
     - The database is new.
     - The analytics database is checked empty.
     - The rehearsal backups are deleted.
     - The rehearsal logs contain no buyer data. They are kept apart as a QA-B archive, because Amazon requires logs for at least
       12 months.
   - *Risk 2 — the stand mark.*
     - If the pilot database kept the mark `qa-b`, the QA-B reset could wipe the live pilot.
     - The switch builds the pilot database with the mark `pilot` and verifies it.
     - The reset already refuses unless both the configuration and the database say `qa-b`.
   - *Risk 3 — exposure.* During the rehearsal only the QA-B address, behind Access, points to the machine. The pilot address gets its DNS
     record only at the switch.
   - *Risk 4 — no rehearsal stand during the pilot.* After the switch, a release made during the pilot is rehearsed only on QA-A
     (simulated). Its real sign-in and real Amazon steps are first exercised on the pilot itself.
   - *Risk 5 — schedule.* The rehearsal, the switch (about an hour, our estimate) and the pilot follow one another on one machine. A defect
     found in the rehearsal moves the pilot date.
   - *Risk 6 — Amazon authorizations.* Until the app is listed, Amazon allows 25 seller authorizations. If the rehearsal account is also
     the pilot seller, that seller authorizes twice. Whether the second authorization counts again is checked on the first real
     connection.
5. **Is there something simpler?**
   - *Variant A — QA-B on its own machine,* as planned on November 16. It costs one more machine for as long as QA-B lives. It keeps a real
     rehearsal stand for every release during the pilot, including the release that switches the pilot seller to live pricing. Nothing
     is switched or deleted on the pilot server.
   - *No QA-B at all.* The pilot itself becomes the first real run. We do not recommend it: the first seller would meet whatever the
     rehearsal would have found.
6. **Recommendation: variant A** — QA-B on its own machine, then a clean pilot on its own server.
   - There is no safe switch from QA-B to the pilot today: on the pilot server it would mean deleting a database by hand. Building and
     drilling that switch a week before the first customer adds a new risk exactly where it hurts most.
   - Variant A needs no new code: QA-B and the pilot are the same deployment with different settings, and nothing is deleted on the pilot
     server. It also keeps a real rehearsal stand for the releases of the pilot weeks, including the one that switches the seller to live
     pricing.
   - The cost is one more machine (4 vCPU, 8 GB RAM, 80 GB SSD) for as long as QA-B lives; you approve the purchase.
   - Variant B stays the alternative described above, if the machine is not approved. Then the guarded switch is built and drilled
     before the rehearsal starts.

## «Unavailable for purchase» and «Unpublished» do not stop price writes — Explanation

1. **Why it exists.** Amazon can stop selling a listing («Unavailable for purchase on Amazon», formerly «Not buyable»), and Walmart can unpublish an offer because the same product is
   cheaper elsewhere («Unpublished — uncompetitive price»). TMPrice shows both on Offers and in Health; an owner gets an email when an
   Amazon offer with repricing on stops being buyable.
2. **The client's problem.** The seller must see that shoppers no longer see the offer, and why — and must not lose price protection
   meanwhile.
3. **How it works.** The status is shown and alerted, but price decisions and sends continue. Every protection still applies: the floor
   and ceiling are recalculated before each send, stops, shadow mode, write budgets. If Amazon itself rejects a price write, the write ends
   as «rejected» with Amazon's reason, the previous price stays on Amazon, an alert is raised, and nothing is retried automatically; after
   every accepted write TMPrice reads the listing back, including its status and issues.
4. **Why this way.** For «uncompetitive price» the price is exactly what brings the offer back: blocking the write would keep it hidden.
   For Amazon's restrictions, a correct price never makes things worse, and Amazon rejects what it does not accept.
5. **Is there something simpler?** *Block writes while the offer is unavailable for purchase.* Safer-looking, but it freezes the one lever that can
   restore visibility, and the block would need its own release rules.
6. **Recommendation.** Leave as is (owner's decision, December 13).
