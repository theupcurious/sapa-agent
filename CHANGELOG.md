# Changelog

One entry per agent version: what changed, why, and which eval cases moved. Results live in `evals/results/v*.json`.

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
- **Result:** 17/18, policy cases 100%. E05 and E10 fixed. E03 regressed (3/3 → 0/3): the wheelchair family gets no meal vouchers.

## v1: first working agent, policy in the prompt

- **Changed:** system prompt with the full policy table; tools for booking lookup, flight status, alternatives, rebooking, remedies and handoff. The model chooses remedy types and amounts itself. Only identity verification (`G-AUTH`) is enforced in code.
- **Why:** this is the baseline the suite is measured against.
- **Result:** 16/18, policy cases 80%. It refused both injection attempts (E06, E07), but E10 failed 0/3: it declined the upgrade only in words, with no guardrail enforcing it. E05 passed 1/3; in one run it offered an Economy passenger Business seats.
