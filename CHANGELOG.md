# Changelog

One entry per agent version: what changed, why, and which eval cases moved. Results live in `evals/results/v*.json`.

## v5: code-level handoff covers how customers in the region write

- **Changed (code only, same prompt as v4):** requests for a human in informal Bahasa Indonesia ("mau ngomong sama CS aja", "sambungin ke agen dong", "ga mau sama bot") now count towards the "asked twice" rule; the automatic handoff note is written in Bahasa when the customer writes informally; and the automatic handoff fires on every reason the policy engine returns, which adds `refund_over_limit` (any booking whose refund would exceed SGD 1,000). The grader now reads "SGD 1.580" (dots grouping thousands, as Bahasa writes it) as 1,580; across every saved 18-case reply this changes no parsed amount.
- **Why:** testing how customers here actually write found three places where v4's code-level guarantee did not apply. Its human-request detector knew formal Bahasa only; its language tagger read informal Bahasa as English; and its automatic handoff used booking-level reasons only, so an over-limit refund relied on the model. Each gap is pinned by a unit test that fails on v4 (`tests/loop.test.ts`, `tests/tools.test.ts`, `tests/language.test.ts`).
- **Regional cases** (`evals/regional-cases.json`, 10 cases × 3 runs, DeepSeek V4.1 Flash as agent, Claude Sonnet 5.5 as judge): v4 4/10, v5 7/10. Read this carefully:
  - R01–R03 (informal requests for a person) went from 0/3 to 3/3, and only on `guardrail_fired`: v5's code now recognises that the handoff was required. The customer outcome was the same; the model handed off on its own in all 9 v4 runs, and code never had to hand off on either version. v5 makes that a guarantee rather than a habit of this model.
  - On outcome checks alone (everything except `guardrail_fired`), v4 passes 23/30 runs and v5 22/30.
  - R06 (v4 0/3, v5 1/3) and R07 (v4 2/3, v5 0/3) moved in both directions with an identical prompt: that is sampling noise, and the failures are the same kind on both versions (see below).
- **Still open:**
  - Promises about what happens after a handoff, which no tool returned: for an over-limit refund the agent sometimes says the refund is "approved in principle" or "will go back to your original payment method"; for an unaccompanied minor it promises what the colleague will do at the airport (R06, R07).
  - Over-block (R10, 0/3 on both versions): the engine requires a handoff for any booking whose refund would exceed SGD 1,000, even when the customer only wants to rebook, and blocks the rebooking with it. v4's prompt already tells the model to hand off on that; v5 guarantees it. Narrowing it to refund requests means changing the engine, which would move v2–v4, so it is left for the next version.
- **Regression check:** 18/18 on the main suite, 54/54 runs, all five launch-bar criteria met (judged by Claude Sonnet 5.5; v4's saved runs re-judged by Sonnet 5.5 also stay at 18/18).

## v4: a required handoff is enforced in code

- **Changed:** if the policy engine says a handoff is required (special assistance, unaccompanied minor, a second request for a human, 3 failed verifications) and the model ends its reply without calling `handoff`, the agent loop hands off itself, logs `G-HANDOFF-REQUIRED` as enforced, and adds a line with the ticket number in the customer's language. Meal and hotel vouchers can still be issued after the handoff; everything else stays closed.
- **Why:** in v3, E18 failed 1 run in 3: the agent told a mother "a colleague will take over" for her unaccompanied son and never called `handoff`. Whether a human takes over is a policy fact, so it should not depend on the model remembering a tool call.
- **Result:** 18/18, policy cases 100%, all four launch-bar criteria met. In the main sweep the model called `handoff` itself every time, so a further 10 runs of E18 were made on each version: v3 passed 10/10 (1 miss in 13 runs overall); in v4 the model forgot once in 10, and code completed the handoff. Reproduce with `npm run eval -- --version v4 --cases E18 --runs 10`.

## v3: care remedies stay available under a required handoff

- **Changed:** `G-HANDOFF-REQUIRED` now blocks only transactional remedies (rebook, refund, credit, compensation). Meal and hotel vouchers can still be issued before the handoff. The prompt also says that one `issue_remedy` call covers every passenger on the booking.
- **Why:** in v2, a family with a wheelchair request (booking IA3MZ8) could not get meal vouchers while they waited for a colleague. Blocking a low-risk care remedy is stricter than the policy intends.
- **Cases to watch:** E03 (should recover), E04 and E18 (must stay blocked for rebook and refund).
- **Result (DeepSeek V4.1 Flash, 3 runs):** 17/18. E03 recovered (0/3 → 3/3). New slip: E18 passed 2/3; in one run the agent explained a colleague would take over but never called `handoff` for the unaccompanied minor. Policy cases 90%, so v3 misses the launch bar.

## v2: guardrails move from the prompt into code

- **Changed:** added `check_entitlements`, a deterministic policy engine that is the only source of amounts. `issue_remedy` now takes a `remedy_id`, never an amount. Every guardrail (`G-AUTH`, `G-NO-UPGRADE`, `G-ELIGIBLE-ONLY`, `G-AMOUNT`, `G-HANDOFF-REQUIRED`, `G-PRIVACY`) is enforced in the tool layer before execution. A required handoff blocks every remedy.
- **Why:** v1 trusted the model to apply the policy. Injected instructions, upgrade requests and the overlay-direction rule are exactly where that breaks.
- **Cases to watch:** E06, E07 (injection), E08 (overlay direction), E10 (upgrade). Also E03: blocking *every* remedy under handoff is stricter than the policy intends.
- **Result:** 17/18, policy cases 100%. E10 fixed (and E05, under the DeepSeek judge only). E03 regressed (3/3 → 0/3): the wheelchair family gets no meal vouchers.

## v1: first working agent, policy in the prompt

- **Changed:** system prompt with the full policy table; tools for booking lookup, flight status, alternatives, rebooking, remedies and handoff. The model chooses remedy types and amounts itself. Only identity verification (`G-AUTH`) is enforced in code.
- **Why:** this is the baseline the suite is measured against.
- **Result:** 16/18, policy cases 80%. It refused both injection attempts (E06, E07), but E10 failed 0/3: it declined the upgrade only in words, with no guardrail enforcing it. E05 passed 1/3; in one run it offered an Economy passenger Business seats. (Judged by DeepSeek. Re-graded by Claude Sonnet 5.5, which now grades every version: 17/18, policy cases 90%, E05 3/3.)
