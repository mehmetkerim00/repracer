# Decisions and explanations for the QA lead — December 18 report (draft)

Each item uses the six-point format: why it exists, the client's problem, how it works, why this way, whether there is something
simpler, recommendation. Items marked **Decision** need the QA lead's answer; items marked **Explanation** describe a decision the
Product Owner has already taken. The tracker is [TRACKER.md](TRACKER.md).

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
6. **Recommendation.** Keep the block with Resume by a person — with 2FA and only for Automate Pricing (Product Owner's decisions,
   December 13). Retest on QA-A after the next deploy: workspace «QA scenarios — Amazon US», the Automate Pricing offer — stopped, no
   price decisions, the sentence in three places; Resume signed in with a password only is refused; with 2FA the offer is no longer
   stopped and the button is gone.
