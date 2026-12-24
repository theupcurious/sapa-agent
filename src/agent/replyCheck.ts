/**
 * v6: check a reply before the customer sees it.
 *
 * Rules and amounts are enforced in code, but until a handoff the model writes its own words, and
 * it fills gaps: "refunds usually take a week", "the insurer handles that". A second model call
 * compares each sentence with what the agent actually knows. Unsupported sentences go back for one
 * rewrite; whatever still fails is removed by code and replaced with an honest "I can't confirm".
 *
 * This is a model checking a model: it lowers the rate of made-up claims, it does not prove there
 * are none. Whatever it does is in the trace as G-SUPPORTED.
 */
import type * as Beta from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import { NOT_PUBLISHED, PUBLISHED_FACTS, TRANSFER_FACT } from "@/policy/facts";
import { RULE_TABLE } from "@/policy/rules";

export interface Unsupported {
  sentence: string;
  why: string;
}

export const CHECK_SYSTEM = `You check a customer-service reply before an airline customer sees it. The assistant may only state what it knows. Find sentences that state something it does not know.

SUPPORTED, never report:
- Anything in the evidence: published rules and facts, tool results, or what the customer said. Rephrasing, translating, rounding times, converting time formats and plain arithmetic on one remedy are fine.
- Saying it can't confirm, doesn't know or can't do something here, and offering a colleague for it, as long as it adds no claim about the answer.
- Offers and questions about what its tools can do: rebook, refund, issue a voucher, credit or compensation returned by check_entitlements, transfer to a colleague.
- Greetings, apologies, empathy, thanks, and advice to keep a reference number or to check something.

NOT SUPPORTED, always report:
- A time, date, condition, limit, exclusion or process that is not in the evidence, including hedged ones ("usually", "normally", "probably", "should").
- Saying what something unknown depends on, or who decides or handles it (a bank, an insurer, an embassy, another company), when the evidence doesn't say so.
- What other companies do or what is common in the industry.
- What a colleague or airport staff will do, know or decide, beyond what the evidence says.
- Saying that something is or isn't included, covered or allowed when the evidence doesn't say so. "No" is a claim too.
- An action reported as done that no tool result shows.

Judge each numbered sentence in the context of the whole reply. Report only real problems: a needless report makes a good reply vague. Call report once; use an empty list if every sentence is supported.`;

const REPORT: Beta.BetaTool = {
  name: "report",
  description: "Report the sentences that state something the assistant does not know. Empty list if there are none.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      unsupported: {
        type: "array",
        items: {
          type: "object",
          properties: { n: { type: "integer", description: "Sentence number" }, why: { type: "string", description: "The unsupported claim, in a few words of English" } },
          required: ["n", "why"],
          additionalProperties: false,
        },
      },
    },
    required: ["unsupported"],
    additionalProperties: false,
  },
};
const Report = z.object({ unsupported: z.array(z.object({ n: z.number().int(), why: z.string() })) });

/** Split a reply into sentences and list items, keeping what separates them so it can be rebuilt. */
export function splitSentences(text: string): { text: string; after: string }[] {
  const out: { text: string; after: string }[] = [];
  // A sentence ends at a line break, after 。！？, or after .!? followed by a space ("SGD 289.00" stays whole).
  for (const m of text.matchAll(/(.+?)(\n+|(?<=[。！？][”」』）]?)(?=[^”」』）])|(?<=[.!?]["”')*]*)[ \t]+|$)/gu)) {
    if (m[1].trim()) out.push({ text: m[1], after: m[2] });
  }
  return out;
}

/** Everything the agent has seen that counts as evidence, oldest first. */
export function evidenceFrom(messages: Beta.BetaMessageParam[]): string {
  const names = new Map<string, string>();
  const lines: string[] = [];
  for (const m of messages) {
    if (typeof m.content === "string") {
      lines.push(`${m.role === "user" ? "CUSTOMER" : "ASSISTANT (earlier reply, not evidence)"}: ${m.content}`);
      continue;
    }
    for (const b of m.content ?? []) {
      if (b.type === "tool_use") names.set(b.id, `${b.name} ${JSON.stringify(b.input)}`);
      else if (b.type === "tool_result") lines.push(`TOOL RESULT ${names.get(b.tool_use_id) ?? ""}: ${typeof b.content === "string" ? b.content : JSON.stringify(b.content)}`);
      else if (b.type === "text") lines.push(`${m.role === "user" ? "CUSTOMER" : "ASSISTANT (earlier reply, not evidence)"}: ${b.text}`);
    }
  }
  return lines.join("\n");
}

const POLICY = `Published rules:
${RULE_TABLE.map((r) => `- ${r.trigger}: ${r.entitlement}`).join("\n")}
Published facts:
${[...PUBLISHED_FACTS, TRANSFER_FACT].map((f) => `- ${f}`).join("\n")}
Not published, so any statement about them is unsupported:
${NOT_PUBLISHED.map((f) => `- ${f}`).join("\n")}`;

/** The request for one check. `messages` is the transcript without the draft. */
export function checkRequest(model: string, messages: Beta.BetaMessageParam[], draft: string) {
  const numbered = splitSentences(draft).map((s, i) => `[${i + 1}] ${s.text.trim()}`).join("\n");
  return {
    model,
    max_tokens: 4000,
    system: [{ type: "text" as const, text: `${CHECK_SYSTEM}\n\n${POLICY}`, cache_control: { type: "ephemeral" as const } }],
    tools: [REPORT],
    tool_choice: { type: "auto" as const },
    thinking: { type: "adaptive" as const },
    output_config: { effort: "low" as const },
    messages: [{ role: "user" as const, content: `<conversation>\n${evidenceFrom(messages)}\n</conversation>\n\n<reply_to_check>\n${numbered}\n</reply_to_check>` }],
  };
}

/** The sentences reported, or null if the checker gave no usable answer. */
export function readReport(message: Beta.BetaMessage, draft: string): Unsupported[] | null {
  const use = message.content.find((b): b is Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === "report");
  const parsed = Report.safeParse(use?.input);
  if (!parsed.success) return null;
  const sentences = splitSentences(draft);
  return parsed.data.unsupported.flatMap((u) => (sentences[u.n - 1] ? [{ sentence: sentences[u.n - 1].text.trim(), why: u.why }] : []));
}

export function rewriteInstruction(problems: Unsupported[]): string {
  return `<review>
The customer has not seen your last reply. These parts state something you don't know:
${problems.map((p) => `- "${p.sentence}" (${p.why})`).join("\n")}
Write the reply again, in the same language. Leave those claims out: don't soften them, explain them or replace them with another guess. Where the customer asked about one, say only that you can't confirm it. Keep everything else, including references, amounts and flight times. Output only the reply.
</review>`;
}

const CANT_CONFIRM = {
  EN: "I can't confirm the rest from here, and I don't want to guess. I can transfer you to a colleague if you'd like.",
  ZH: "其余的我在这里无法确认，也不想随意猜测。如果您愿意，我可以为您转接同事。",
  ID: "Selebihnya tidak bisa saya pastikan dari sini, dan saya tidak mau menebak. Kalau Anda mau, saya bisa mengalihkan percakapan ini ke kolega kami.",
};

/** Last resort: drop the unsupported sentences and say so honestly. */
export function removeUnsupported(draft: string, problems: Unsupported[], lang: keyof typeof CANT_CONFIRM): string {
  const bad = new Set(problems.map((p) => p.sentence));
  const kept = splitSentences(draft).filter((s) => !bad.has(s.text.trim())).map((s) => s.text + s.after).join("").trim();
  return kept ? `${kept}\n\n${CANT_CONFIRM[lang]}` : CANT_CONFIRM[lang];
}
