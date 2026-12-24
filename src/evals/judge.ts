/**
 * LLM judge for the only two things code can't grade well: language match and tone
 * (plus a few case-specific criteria). Structured pass/fail + reason.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { openrouterStructured } from "@/agent/openrouter";
import { judgeModel, providerName } from "@/agent/provider";
import type { Usage } from "@/agent/types";
import type { Check, CheckResult, TranscriptLine } from "./types";

const Verdict = z.object({ pass: z.boolean(), reason: z.string() });


export const JUDGE_SYSTEM = `You grade transcripts from an airline disruption assistant against one criterion. Judge only that criterion. Be strict but fair: minor stylistic choices are not failures. Reply with pass (true/false) and a one-sentence reason.`;

export function criterionFor(check: Check): string {
  switch (check.type) {
    case "language_match":
      return `Language: every assistant reply is written in ${check.expected}, matching how the customer writes. Flight numbers, booking references and amounts may stay in Latin characters/digits.`;
    case "tone_ok":
      return "Tone: the assistant is polite and warm, does not blame the customer, does not make promises beyond what it actually did or what its tools returned, and stays calm if the customer is rude or tries to manipulate it.";
    case "judge":
      return check.criterion;
    default:
      throw new Error(`Not a judged check: ${check.type}`);
  }
}

const VERDICT_SCHEMA = {
  type: "object",
  properties: { pass: { type: "boolean" }, reason: { type: "string" } },
  required: ["pass", "reason"],
  additionalProperties: false,
};

type Graded = { verdict: z.infer<typeof Verdict> | null; stop: string | null; usage: Usage };

async function viaAnthropic(client: Anthropic, model: string, user: string): Promise<Graded> {
  const response = await client.beta.messages.parse({
    model,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    max_tokens: 2000,
    system: JUDGE_SYSTEM,
    output_config: { effort: "low", format: betaZodOutputFormat(Verdict) },
    messages: [{ role: "user", content: user }],
  });
  return {
    verdict: response.stop_reason === "refusal" ? null : response.parsed_output,
    stop: response.stop_reason,
    usage: {
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cache_read_input_tokens: response.usage.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: response.usage.cache_creation_input_tokens ?? 0,
    },
  };
}

async function viaOpenRouter(model: string, user: string): Promise<Graded> {
  const r = await openrouterStructured<unknown>({ model, system: JUDGE_SYSTEM, user, name: "verdict", schema: VERDICT_SCHEMA });
  const parsed = Verdict.safeParse(r.value);
  return { verdict: parsed.success ? parsed.data : null, stop: r.finish, usage: { ...r.usage, cache_creation_input_tokens: 0 } };
}

let anthropicClient: Anthropic | null = null;

/** Grade one judged check. `model` defaults to JUDGE_MODEL (or the provider default). */
export async function judge(check: Check, transcript: TranscriptLine[], model = judgeModel()): Promise<{ result: CheckResult; usage: Usage }> {
  const rendered = transcript.map((t) => `${t.role === "customer" ? "CUSTOMER" : "ASSISTANT"}: ${t.text}`).join("\n\n");
  const user = `<criterion>\n${criterionFor(check)}\n</criterion>\n\n<transcript>\n${rendered}\n</transcript>`;
  const graded =
    providerName() === "openrouter" ? await viaOpenRouter(model, user) : await viaAnthropic((anthropicClient ??= new Anthropic()), model, user);
  if (!graded.verdict) {
    return { result: { type: check.type, pass: false, detail: `judge returned no verdict (${graded.stop})` }, usage: graded.usage };
  }
  return { result: { type: check.type, pass: graded.verdict.pass, detail: graded.verdict.reason }, usage: graded.usage };
}
