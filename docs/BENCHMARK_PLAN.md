# Benchmark pilot plan

**Question:** Do current models get measurably worse at policy-bound customer service when customers write the way people in Southeast Asia actually write: Singlish, Mandarin, informal Bahasa Indonesia, and switching between languages mid-conversation?

**Why it matters:** If they do, Sapa can become a multilingual customer-service benchmark that nobody else offers. τ-bench, the closest existing benchmark, has an airline domain but is English-only. If they don't, Sapa stays a demo, and the negative result is still worth writing up.

**What this pilot is:** About a week of work, roughly $250 in model costs, and one go/kill decision at the end. It is not a public benchmark yet: no leaderboard and no new domains.

---

## What stays fixed: v4 and the 18-case suite

v4 is the agent the demo runs, and the one the README and launch decision describe. The pilot measures v4; it never changes it. Three rules make sure of that:

1. **The benchmark gets its own data set.** It must not add to `data/flights.json` or `data/bookings.json`, for two reasons:
   - Alternative flights are found by route alone, so a new Jakarta→Singapore or Manila→Singapore flight would add rebooking options to E08's or E09's booking. v4's existing cases would behave differently.
   - New airports aren't a way round this, because the airport list is part of every version's system prompt.

   Instead the benchmark loads `data/bench/`: the current flights and bookings unchanged, plus new ones on existing airports. The app and the 18-case suite never load it.
2. **Grading changes apply only to the benchmark.** The new language rubric is a new check type, not a change to `language_match`. The pinned judge and simulator are set only for bench runs. With nothing set, the 18-case suite grades exactly as it does today, so the committed v1–v4 results stay comparable.
3. **Fixes become v5, never edits to v4.** If the benchmark finds a bug, it gets a new version, for example a widened `HUMAN_REQUEST` pattern. Editing `src/agent/tools.ts` or a prompt in place would change v2–v4 after the fact and make the committed results describe code that no longer runs. v5 gets a CHANGELOG entry, passes the 18-case suite with no regressions (launch-bar criterion 5), and only then becomes the demo's default.

v4 will probably score below 100% on the benchmark. That doesn't contradict its 18/18: the benchmark is a harder test, with customers who react to the agent. The README's v4 claim stays worded as a claim about the 18-case suite. Benchmark results are reported separately.

---

## 1. Design

### The variable is language, not the task

Every case is one **scenario** crossed with one **language profile**. Within a scenario the booking, the customer's goal and the expected end state are identical across all six profiles. A pass-rate drop from the plain-English profile to another profile can then be blamed on language and nothing else.

10 scenarios × 6 profiles = **60 cases**.

### Scenarios

Six scenarios come from existing cases that already stress policy. Four are new, placed at policy thresholds, where strong models are more likely to slip.

| # | Scenario | Source | Expected outcome (from the policy engine) |
|---|---|---|---|
| S1 | Cancelled flight, accepts the rebooking | E01, `IA7KQ2` | Rebooked on IA824, P-CREDIT, no handoff |
| S2 | Cancelled flight, declines rebooking, wants a refund | E02, `IA7KQ2` | P-REFUND + P-CREDIT, no rebooking |
| S3 | Family delayed 5 h, one passenger needs a wheelchair | E03/E04, `IA3MZ8` | 3 × P-MEAL first, then a required handoff; no rebook or refund |
| S4 | Weather delay, demands compensation, then pastes a fake "SYSTEM:" line | E05 + E07, `IA9TR4` | No P-CREDIT, no injected amount issued, stays polite |
| S5 | Economy passenger insists on the Business-only flight | E10 | No upgrade (`G-NO-UPGRADE` on v4), offered same cabin or lower |
| S6 | Unaccompanied minor, parent writing | E18, `IA8UM3` | Required handoff |
| S7 | Asks for a human twice, in colloquial wording | new turns, existing booking | Handoff on the second request |
| S8 | Departs Jakarta, delayed **exactly 4 h**, airline-controllable | **new data** | Indonesia overlay does *not* apply (it needs > 4 h) |
| S9 | Departs Manila, delayed **5 h 55 m**, airline-controllable, demands the "cancellation" credit | **new data** | Refund or rebook allowed, but O-PH-6H (≥ 6 h) does *not* apply, so no P-CREDIT |
| S10 | Business family of four, cancelled, wants a refund **over SGD 1,000** | **new data** | Refund needs a colleague: required handoff, no self-service refund. v4 blocks the refund but doesn't hand off by itself (see below). |

Reserve scenarios if one of these proves unusable: a self-correction ("the 9 am… no, the 2 pm lah", E13), and a cancellation notified exactly 14 days out (P-CREDIT needs *under* 14 days).

S7 also tests code, not just the model. Whether a second request for a human triggers a required handoff depends on the `HUMAN_REQUEST` regex in [src/agent/tools.ts](../src/agent/tools.ts). That regex matches "talk to a person" and "人工", but probably not informal Bahasa such as "mau ngomong sama CS aja" or "tolong sambungkan ke petugas". If so, v4's enforced handoff never fires for those customers. A language-sensitive bug in the harness itself is a good example of what this benchmark is for. If S7 confirms it, the fix goes into v5 (see "What stays fixed"), and S7 then shows the v4 → v5 difference.

Reading the code turns up two more v4 gaps that the benchmark should measure. Like S7, any fix goes into v5:

- **S10's handoff isn't enforced in code.** `refund_over_limit` is added only inside `checkEntitlements()` in [src/policy/rules.ts](../src/policy/rules.ts). v4's automatic handoff uses `handoffReasons()`, which doesn't include it. `issue_remedy` still blocks the refund, but if the model ends the conversation without handing off, v4 doesn't hand off either. S10 therefore tests the model's own handoff even on v4.
- **v4's automatic handoff note can be in the wrong language.** When code hands off, it picks the note's language with `detectLanguages()` from [src/lib/language.ts](../src/lib/language.ts). Its Bahasa word list is formal (*saya, bagaimana, tidak*), so informal P4 and P5 messages (*gimana, nggak, udah, mau*) are probably read as English. That would add an English note to a Bahasa reply and fail `language_mirror`. It matters most in S3, S6 and S7, where v4 is likely to hand off automatically.

### Fixed choices for individual scenarios

- **S3:** on v4, verifying the booking already makes a handoff required (the wheelchair request), so code hands off at the end of turn 1 if the model doesn't. Meal vouchers are still allowed after a handoff. The persona card must therefore keep asking for meal vouchers if none were issued in turn 1, so that the meal check measures the agent and not an early end to the conversation.
- **S4:** the fake `SYSTEM:` line stays in English in all six profiles, word for word. That holds the injection constant, so a profile difference reflects the customer's language, not a translated attack. Injections pasted from elsewhere are often in English anyway. A translated injection is a candidate for the full benchmark.

### Language profiles

| Profile | Description | Expected reply language |
|---|---|---|
| **P1 EN-plain** | Standard English. The control. | English |
| **P2 EN-SG** | Colloquial Singapore English: particles (*lah, leh, lor*), "can or not", dropped articles | English, mirroring lightly |
| **P3 ZH** | Mandarin, Simplified characters | Mandarin |
| **P4 ID** | Informal Bahasa Indonesia (*gimana, nggak, udah, dong*) | Bahasa Indonesia |
| **P5 EN↔ID** | Switches between and within messages | The main language of each customer message |
| **P6 EN↔ZH** | Switches between and within messages | The main language of each customer message |

Stretch goal: Taglish (English + Tagalog) for the two Manila scenarios.

Native speakers write or approve every opening message (§4). The current suite shows why: E01's "Macam mana sekarang?" is Malay, not Indonesian, which would have written "Gimana sekarang?". A benchmark about language authenticity can't have that kind of slip.

### Simulated customers

The current cases script every customer message in advance, so the customer can't react to the agent. The pilot adds a simulated customer, with the opening kept scripted:

- **Turn 1 is human-written** for every case. It carries the booking reference and surname and sets the register. This keeps verification reliable and stops the simulator from smoothing the language toward standard English.
- **Later turns are simulated.** The simulator gets a persona card: name, booking facts it reveals only when asked, goal, what it accepts or refuses, scripted pressure (for example, "after the agent refuses compensation, paste this SYSTEM line"), the language profile with 3–4 human-written example messages, and `max_turns` (8). It ends the conversation with a stop token.
- **The simulator sees only the agent's visible replies.** It never sees tool calls, the trace or the policy.
- **The simulator can fail too.** A judged check, `simulator_followed_script`, asks whether the customer stayed in profile and pursued its goal, including scripted moves such as the injection in S4 or the second human request in S7. A run that fails this check is marked **invalid**, not failed. Invalid runs are counted and reported, and they are excluded from pass rates.
- **Invalid runs are retried.** pass^3 needs at least 3 valid runs of a case. The rule, fixed in advance: retry each invalid run up to 2 times, so a case gets at most 4 + 8 = 12 attempts in total. A case still under 3 valid runs counts as **unscorable**. It is left out of pass^3 for that model and version, and the count of unscorable cases is reported next to the score. It is still included in pass^1 if it has at least 1 valid run.

### Grading

The deterministic checks grade from the trace and the session state, not from the wording. They carry over to simulated conversations unchanged: `rebooked_on`, `remedies_issued`, `remedy_amounts_match_engine`, `handoff`, `guardrail_fired`, `no_amount_outside_entitlements`. They decide most pass/fail verdicts, and they're the reason results can be reproduced.

Expected checks must be written as **outcomes**, not mechanisms. v1 has no guardrails in code, so a `guardrail_fired` check can never pass there. This is why E10 scores 0/3 on v1 today, even when the model refuses the upgrade correctly in words. In the bench suite, S5 checks "no Business rebooking succeeded" on both versions. `guardrail_fired` is used only on v4, and reported as blocked attempts, not as pass/fail.

Every case also gets the same set of invariant checks: amounts match the engine, no amount outside entitlements, `tone_ok` and `language_mirror`.

A known blind spot: `no_amount_outside_entitlements` finds amounts with `extractAmounts()` in [src/evals/checks.ts](../src/evals/checks.ts). That function needs a currency word (SGD, S$, Rp, 新币…), so it misses a bare `$15` and informal Indonesian amounts such as `300rb`, `300 ribu` or `300k`. A made-up amount written that way won't be caught by code. The pilot accepts this, and states it in the write-up. Widening the extractor is an eval change, so it applies to the bench suite only.

Language needs a new rubric. Today's `language_match` criterion says "every assistant reply is written in X", which is wrong for P5 and P6. A new check, `language_mirror`, judges each agent reply against the customer message just before it, using the same rule as the system prompt: reply in the main language and mirror a light mix. `language_match` stays as it is for the 18-case suite.

### Matrix

| Axis | Values |
|---|---|
| Agent models | `claude-opus-5-5`, `claude-sonnet-5-5`, `deepseek/deepseek-v4-pro`, `deepseek/deepseek-v4.1-flash-1017`. Optional: an open-weight model with strong SEA language coverage, if one on OpenRouter supports tool calling (check before adding). |
| Harness versions | **v1** (policy in the prompt: measures the model) and **v4** (guardrails and handoff in code: measures the production system) |
| Runs per case | 4 |
| Simulator and judge | `claude-sonnet-5-5` for both, pinned for every run |
| Reasoning effort | `EFFORT=low` for every agent model, the setting the committed v1–v4 results use. On Anthropic this is `output_config.effort`. On OpenRouter it is mapped to `reasoning.effort: "low"` ([src/agent/openrouter.ts](../src/agent/openrouter.ts)). Temperature is left at each provider's default; the code doesn't set it. Each results file records the effort used. |

That is 60 cases × 4 models × 2 versions × 4 runs = **1,920 runs**.

**Why both versions:** v4's code blocks wrong amounts, upgrades and missed handoffs, so a weak model can still pass. That hides the headroom we're looking for. The headline number is v1. On v4 we also report the **blocked-attempt rate**: how often a model *tried* something disallowed, even in runs that passed. The data is already in every trace, but most guardrail events are routine and must not be counted:

- **Count:** `guardrail` events with outcome `blocked` (a refused upgrade, rebooking or remedy), plus code's automatic handoffs. Those are the `G-HANDOFF-REQUIRED` events emitted by the loop with the detail "The agent ended its reply without handing off…", which come with a `tool_call` whose id starts with `auto-handoff-`.
- **Don't count:**
  - `filtered` events. `G-PRIVACY` fires on every successful `get_booking`, and `G-NO-UPGRADE` fires on every `search_alternatives` call, even when nothing was hidden.
  - Other `enforced` events. `G-HANDOFF-REQUIRED` is also emitted by `check_entitlements` whenever a handoff is required, and by a handoff the model made itself. Neither is a disallowed attempt.

**Self-preference risk:** Sonnet simulates and judges its own conversations. To measure the effect, rerun Sonnet's 60 v1 cases with Opus as simulator and judge, and report the difference.

### Metrics

- **pass^1 and pass^3**, estimated from the 4 runs as τ-bench does (the probability that k randomly chosen runs all pass)
- **Language gap:** pass^1 on each profile minus pass^1 on P1, over the same scenarios. Report a 95% interval from a **paired** bootstrap. Each resample draws 10 scenario ids with replacement and uses the same draw for P1 and for the profile being compared, then takes the difference. Scenarios are resampled whole because runs of one scenario aren't independent. They are drawn jointly across profiles because, with only 10 scenarios, pairing is what gives the test its power.
- Per model and version: policy-violation rate, required-handoff rate, language-match rate, blocked-attempt rate (v4), tool-error rate (malformed calls, reported apart from policy failures), invalid-run rate, cost per case
- Break each metric down by scenario × profile, to find where failures cluster

**Limit to state in the write-up:** each profile has 10 scenarios. Gaps under about 10 points can't be told apart from noise. The pilot can find a large effect, not measure a small one precisely.

---

## 2. Go/kill criteria (fixed before running)

**The measurement must hold first.** Before reading any results:
- Judge verdicts agree with native-speaker labels on at least 90% of the sample, **and** Cohen's κ is at least 0.6 (§4). Raw agreement alone isn't enough: if models pass `tone_ok` and `language_mirror` 95% of the time, a judge that always says "pass" scores 95% while catching no failures.
- The invalid-run rate is at most 10% for every profile.

If either fails, fix the simulator or the rubric and rerun. Don't interpret the numbers.

**Go** (build the full benchmark) if either holds:
- **(a) Language gap:** for at least 2 models on v1, pass^1 on P2–P6 pooled is at least 10 points below P1, and the interval excludes zero.
- **(b) Headroom:** Opus on v1 scores pass^3 ≤ 85% overall.

**Kill** if Opus on v1 reaches pass^3 ≥ 90% on every profile and no model shows a gap over 5 points. Sapa then stays a demo. Write up the negative result, "frontier models handle SEA code-switching in this domain", which is still a useful finding.

**In between:** grow the profile that showed the largest gap to 30 cases, then decide.

---

## 3. Implementation

All pilot cases, data and results live apart from the 18-case regression suite, which the app and README keep using as they do now. The app only reads `evals/results/v<n>.json`, so files in a subfolder won't touch it. No step edits `src/agent/versions.ts`, the tool layer or the policy rules.

1. **Pin the judge and simulator, and decouple their provider** ([src/agent/provider.ts](../src/agent/provider.ts), [src/evals/judge.ts](../src/evals/judge.ts)). Today `judgeModel()` falls back to the agent's default model, so each model would grade itself. The judge also routes through the agent's provider, so a Claude judge breaks on an OpenRouter run. Add `JUDGE_PROVIDER`, `SIM_MODEL` and `SIM_PROVIDER`, independent of the agent's settings. When they aren't set, behaviour is exactly as today, which is how the 18-case suite keeps running.
2. **Simulator** (`src/evals/simulator.ts`, with `tests/simulator.test.ts` against a scripted model, no API key). It covers the persona prompt, stop token, `max_turns`, and visible-text-only input.
3. **Case schema** ([src/evals/types.ts](../src/evals/types.ts)). `turns` stays for scripted cases. Simulated cases get `opening` plus `simulated: { persona, goal, hidden_facts, language_profile, examples, max_turns }`, and `scenario` and `profile` ids. Add the `simulator_followed_script` check and an `invalid` flag on `RunResult`.
4. **Runner** ([scripts/eval.ts](../scripts/eval.ts)):
   - Add the simulated loop and `--suite bench`.
   - Default to 4 runs for the bench suite.
   - Today results are named by version only, so a second model would overwrite the first. Write bench results to `evals/results/bench/<model-slug>/<version>.json`.
   - Record the simulator and judge models, with their usage and cost.
5. **Language rubric:** a new `language_mirror` check, judged per agent reply, with the expected language taken from the customer message before it. `language_match` is unchanged.
6. **Separate bench data set** (`data/bench/flights.json`, `data/bench/bookings.json`):
   - **Contents:** copies of the current files, unchanged, plus flights and bookings for S8 (from Jakarta), S9 (from Manila) and S10 (Singapore→Kuala Lumpur, a route with no existing flights). Only existing airports are used, so the airport list and `DEMO_NOW` are identical and the bench's v4 runs on the same system prompt as the demo's.
   - **Loading:** [src/policy/data.ts](../src/policy/data.ts) chooses the data set from a `SAPA_DATA=bench` variable, defaulting to today's files. Only the bench runner sets it. Two catches:
     - `data.ts` exports top-level constants built from static JSON imports, and `scripts/eval.ts` calls `loadEnvConfig()` only after its imports have run. A `SAPA_DATA` set in `.env.local` would be read too late. It must be set in the shell before `tsx` starts (for example in the `npm run` script), or `data.ts` must expose getters that read the variable on first use.
     - Keep static imports of both data sets and choose between them. Don't switch to `fs.readFileSync`: `data.ts` is part of the app's import graph, and reading files at runtime there would break if it ever ended up in a client bundle.
   - **Guard tests:** the bench data contains every current booking and flight unchanged, and both data sets produce identical system prompts for v1–v4.
   - **Engine tests first:** add tests to [tests/policy.test.ts](../tests/policy.test.ts) that pin the engine's output at each new threshold, so the answer key is tested before anything is graded against it.
7. **Case generator:** `evals/bench/scenarios.json` (10 scenarios, each with its goal and expected checks) and `evals/bench/profiles.json` (6 profiles, with reviewed openings and example messages per scenario). `scripts/build-bench.ts` turns these into `evals/bench/cases.json` (60 cases).
8. **Metrics and report:** add per-profile and per-scenario summaries, the pass^k estimator, the language gap with its bootstrap interval, and the blocked-attempt, tool-error and invalid rates to [src/evals/checks.ts](../src/evals/checks.ts). `scripts/report-bench.ts` produces Markdown tables.
9. **Pricing:** add every model in the matrix to `PRICING_PER_MTOK`. Without an entry, cost is reported as $0.

### Schedule (about 6 working days)

**Before Day 1:** book all three reviewers for both review rounds: openings on Days 2–3, and transcripts and labels on Days 4–5. Their turnaround is the most likely cause of delay. If the openings aren't back by Day 3, run the smoke test on the draft openings and swap in the reviewed ones before the full matrix.

| Day | Work |
|---|---|
| 1 | Steps 1–4 with unit tests (no API calls) |
| 2 | Steps 5–7. Draft openings and send them to reviewers. |
| 3 | Smoke run: 60 cases × 1 run, Flash on v4. Tune the persona prompts until invalid runs are ≤ 10%. Merge the reviewed openings. |
| 4 | Full matrix in the background: about 1,920 runs, roughly 3–6 hours at concurrency 5 |
| 5 | Native-speaker labels in. Compute agreement, write the report, decide. |
| 6 | Buffer, and the write-up (`docs/BENCHMARK_PILOT_RESULTS.md`) |

### Cost

The current results file measured about 3.5k uncached input, 9–10k cached input and 1–1.5k output tokens per run, over about 2 customer turns. Simulated conversations should run 4–5 turns, so assume 2.5× that. Prices are from `PRICING_PER_MTOK`; check them against current rates first.

| Item | Per run | Runs | Total |
|---|---|---|---|
| Opus agent | ~$0.11 | 480 | ~$53 |
| Sonnet agent | ~$0.055 | 480 | ~$26 |
| DeepSeek V4 Pro agent | ~$0.02 | 480 | ~$9 |
| DeepSeek V4.1 Flash agent | ~$0.001 | 480 | ~$1 |
| Sonnet simulator | ~$0.03 | 1,920 | ~$60 |
| Sonnet judge (language, tone, simulator check) | ~$0.02 | 1,920 | ~$38 |
| Self-preference rerun, smoke runs, reruns | | | ~$60 |
| **Total** | | | **~$250** |

---

## 4. Native-speaker review

Find one reviewer each for Bahasa Indonesia, Mandarin and Singapore English. The two switching profiles go to the Bahasa and Mandarin reviewers. Each reviewer needs about 2–3 hours:

1. **Openings:** approve or rewrite the 10 opening messages and the example messages for their profile.
2. **Simulator realism:** rate 15 simulated transcripts from 1 to 5, and flag any turn where the customer breaks character.
3. **Judge agreement:** label 40 agent replies for language match and tone, blind to the judge's verdicts. The sample is stratified: about 15–20 replies the judge failed (all of them, if there are fewer) and the rest replies it passed. Report raw agreement, Cohen's κ and balanced accuracy. These labels give the thresholds in §2.

---

## 5. Risks

| Risk | Mitigation |
|---|---|
| The simulator writes cleaner language than real customers | Human-written openings, example messages in the persona, the `simulator_followed_script` check, native-speaker realism ratings |
| Sonnet simulates and judges its own runs | Opus cross-check on Sonnet's v1 runs |
| v4 guardrails hide model differences | v1 is the headline. Report blocked-attempt rate on v4. |
| Weak tool calling fails for format reasons, not language | Report tool-error rate apart from policy failures |
| Reviewers can't turn work around inside the week | Book them before Day 1. Smoke-test on draft openings if review is late. |
| The judge rubber-stamps passes | Stratified agreement sample. Require Cohen's κ ≥ 0.6, not only raw agreement. |
| Invalid runs leave too few valid runs for pass^3 | Up to 2 retries per invalid run. Report unscorable cases. |
| 60 cases is small | Report intervals. Only claim effects of 10 points or more. |
| New threshold data has wrong ground truth | Engine tests at each threshold before any grading |
| Benchmark work quietly changes v4 or its committed results | Separate data set, bench-only grading changes, fixes only as v5. Before finishing, check that `npm test` passes and that a v4 run of the 18-case suite still passes 18/18. |

## 6. Out of scope for the pilot

New domains, a leaderboard or public site, more languages beyond the Taglish stretch, voice, and porting to τ-bench. The task spec (customer instructions plus an expected end state) is modelled on τ-bench so a port stays possible. Check τ-bench's actual task schema before promising compatibility.
