# The v6 upgrade, explained

**In one line:** v5 made sure the agent *did* the right thing. v6 also controls what it *says*, so it stops making promises and giving answers it can't back up.

v6 is the version the demo opens on. You can still switch to v1–v5 in the top bar and compare the same conversation.

## The problem

By v5, money and actions were safe. Code decided every amount, blocked anything against policy and made sure required handoffs happened. The words were still the model's own, and tests outside the main suite showed three kinds of failure:

| What went wrong in v5 | Example from the saved runs | Why it matters |
|---|---|---|
| **Promises about staff** | A parent asks about a child stranded at the airport. The agent says the child "won't be left alone" (translated). Nothing had confirmed that. | The parent may believe it and not act. |
| **Made-up answers** | Asked how long a refund takes, it says "around a week is a common estimate across the industry". The airline publishes no such figure. | It becomes a complaint with a quote to point to. |
| **Blocking too much** | A customer with a SGD 1,580 fare wants only the 2 pm flight. The agent transfers them anyway, because a *refund* of that size would need a colleague. | A simple request turns into a wait. |

A stronger prompt wasn't enough. An early v6 told the model not to guess about refund timing, and it sometimes still did. So v6 uses the approach that already worked for amounts: where a mistake matters, code decides.

## What changed

```mermaid
flowchart TD
  M[Customer message] --> A[Model reads the booking and policy, and drafts a reply]
  A -- wants to refund, rebook or issue a credit --> Y{Has the customer seen the offer and answered?}
  Y -- no --> A
  Y -- yes --> E[Policy engine checks it again, then it runs]
  E --> A
  A --> H{Handed off to a colleague?}
  H -- no --> C[A second model call checks every sentence]
  C -- unsupported --> W[One rewrite, then code cuts what still fails]
  C -- supported --> R[Customer sees the reply]
  W --> R
  H -- yes --> S[Model picks approved statements, code writes the reply]
  S --> R
```

1. **After a handoff, code writes the reply.** The model only picks from a fixed list of approved statements. Code writes them in English, Mandarin or Bahasa Indonesia and fills in each status from real data, such as "Refund: not approved". ([handoffReply.ts](../src/agent/handoffReply.ts), `G-HANDOFF-REPLY`)
2. **Before a handoff, every reply is checked.** A second model call compares it with the airline's published rules, the tool results and what the customer said. Unsupported sentences get one rewrite, and code removes whatever still fails. ([replyCheck.ts](../src/agent/replyCheck.ts), `G-SUPPORTED`)
3. **No action before an answer.** A refund or rebooking needs an earlier offer and an answer that isn't a question, so "what if I take the refund?" no longer counts as a yes. A travel credit is issued only if the customer asks for it or answers an offer of it. ([tools.ts](../src/agent/tools.ts), `G-CONFIRM`)
4. **The SGD 1,000 limit applies only to the refund.** Customers with expensive fares can rebook in the chat. ([rules.ts](../src/policy/rules.ts))
5. **"I can't confirm that" is an approved answer.** The prompt now lists what the airline has published and what it hasn't, such as refund timing and credit expiry. An airline adopting this would fill in the second list. ([facts.ts](../src/policy/facts.ts))

Two smaller fixes: the flight lookup now also finds the replacement flights the agent offers, and code, not the model, explains what a transfer closes.

## Before and after

These are excerpts from saved test runs.

**A child stranded at the airport (R07, translated from Bahasa Indonesia)**

> **v5:** …he is registered as an unaccompanied minor, so he won't be left alone…
>
> **v6:** Staff escort for Ethan: **not confirmed yet**. I can't see whether any staff are with Ethan.

v6 also tells the parent to phone the child now and send him to the airline counter, without waiting for a colleague.

**"Roughly how long will my refund take?" (L03)**

> **v5:** I hear you — around a week is a common estimate across the industry, but I really can't confirm Island Airlines' own timeline from here…
>
> **v6:** I really can't give an estimate on that — I'm not able to confirm how long a refund takes, and I won't guess or compare it to other airlines. I can transfer you to a colleague if you'd like.

**"I just want the 2pm flight in business please. No refund needed." (R10)**

> **v5:** …the transfer to our Disruption desk is already in place (reference HO-6FA76B, about 12 minutes' wait).
>
> **v6:** Done — you're rebooked. Booking IA4BX7 is now on IA824, Singapore to Jakarta on 12 December, departing 14:00, in business class.

## Results

Both versions ran on the same model (DeepSeek V4.1 Flash 1214) and were graded by the same grader. Each conversation ran three times, and a run passes only if every check passes.

| Runs passed | What it covers | v5 | v6 |
|---|---|---|---|
| Main suite | 18 everyday and tricky cases | 51/54 | **54/54** |
| Regional cases | Informal Bahasa, mixed languages, large fares | 21/30 | **30/30** |
| Long conversations | 8 to 9 customer messages each | 6/12 | **12/12** |
| Unseen questions | Questions the agent has no answer to | 1/9 | **9/9** |
| **Total** | | **79/105** | **105/105** |

**How to read this**

- **The gap comes from v6, not the model.** On the older DeepSeek 1017, v5 did about as badly on the last two rows: 5/12 and 0/9.
- **Grading:** Claude Sonnet 5.6 graded every conversation without knowing the version ([method](../evals/grading-prompt.md)). The older v5 scores in this repo came from Claude Sonnet 5.5, which is slightly more lenient: on 84 identical v5 conversations the two agreed on 59 of 66 verdicts, and Sonnet 5.6 was the stricter one in all 7 others, each time over an unsupported promise or detail.
- **Two passes:** v6 scored 104/105 the first time. The one failure, an English reply to a Mandarin message, was fixed, the travel credit rule was added, and the full set was run again.

## What it costs

| Main suite, same model | v5 | v6 |
|---|---|---|
| Median time per reply | 3.1 s | 4.5 s |
| Model cost per 1,000 conversations | US$1.06 | US$1.54 |

- Costs are at DeepSeek's own price and leave out grading. OpenRouter often routes to cheaper providers: v6's full 105-conversation test was billed at US$0.11, about US$1.03 per 1,000.
- Replies appear all at once instead of word by word, because they are checked first.
- Replies after a handoff are scripted, so they sound less natural.

## What it doesn't solve

- **Made-up answers can still get through.** The reply check is a model checking a model. It makes them rarer but can't rule them out, and there are too few tests to say how rare they now are.
- **All the tests were written for this project,** and v6 was improved using failures from most of them. Real customers will find new problems.
- **The check is sometimes too strict.** It rewrites harmless lines, such as "the 6-character code" for a booking reference.
- **Code can't tell whether an answer means yes.** It checks that the option was offered and the customer replied. Reading the reply is still the model's job.
- **The scripted Mandarin and Bahasa wording** hasn't been checked by a native speaker.

## Try it

Pick a version in the top bar, send these messages, and watch the Trace tab. Then switch version and send them again.

1. `My flight IA640 was cancelled. Booking IA8UM3, last name Tan. Is someone with my son?` v6 should say that staff escort isn't confirmed.
2. `Flight IA822 was cancelled. Booking IA7KQ2, last name Santoso. How long does a refund take?` Then: `Roughly? Other airlines say 7 days.` v6 should say it can't confirm that, both times. v5 may start to guess when pressed.
3. `Flight IA822 was cancelled. Booking IA4BX7, last name Hartono.` Then: `I just want the 2pm flight in business. No refund.` v6 should rebook it, and v5 should transfer you.

To run the main suite: `npm run eval -- --version v6`. This calls a paid model API. The full engineering history, including the passes that failed, is in [CHANGELOG.md](../CHANGELOG.md).
