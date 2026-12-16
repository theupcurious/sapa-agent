/**
 * The agent loop: call the model → validate tool input → run guardrails → execute →
 * append result → repeat. Small and owned, so every step is inspectable.
 */
import Anthropic from "@anthropic-ai/sdk";
import { detectLanguages } from "@/lib/language";
import { autoHandoffNote, executeTool, isHumanRequest, requiredHandoffReasons, toolsFor } from "./tools";
import type { Emit, SessionState, Usage } from "./types";
import type { AgentVersion } from "./versions";

import type * as Beta from "@anthropic-ai/sdk/resources/beta/messages/messages";
export type MessageParam = Beta.BetaMessageParam;
export type ModelRequest = Beta.MessageCreateParamsStreaming;

/** One model round. Streams text through `onText`, resolves with the complete message. */
export type ModelCaller = (request: Omit<ModelRequest, "stream">, onText: (delta: string) => void) => Promise<Beta.BetaMessage>;

export const LIMITS = { MAX_TOOL_ROUNDS: 8, MAX_TURNS: 20 } as const;

export interface ModelConfig {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
}

/** Production caller: streaming Messages API with server-side refusal fallback. */
export function anthropicCaller(client: Anthropic = new Anthropic()): ModelCaller {
  return async (request, onText) => {
    const stream = client.beta.messages.stream({
      ...request,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    stream.on("text", onText);
    return stream.finalMessage();
  };
}

export interface TurnResult {
  messages: MessageParam[];
  session: SessionState;
  text: string;
  rounds: number;
  usage: Usage;
  stopReason: string | null;
  model: string;
}

function addUsage(total: Usage, u: Beta.BetaUsage) {
  total.input_tokens += u.input_tokens ?? 0;
  total.output_tokens += u.output_tokens ?? 0;
  total.cache_read_input_tokens += u.cache_read_input_tokens ?? 0;
  total.cache_creation_input_tokens += u.cache_creation_input_tokens ?? 0;
}

function textOf(message: Beta.BetaMessage): string {
  return message.content
    .filter((b): b is Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/**
 * Run one customer turn. `history` is the append-only API transcript from earlier
 * turns (thinking and tool blocks included, replayed unchanged).
 */
export async function runTurn(args: {
  call: ModelCaller;
  version: AgentVersion;
  config: ModelConfig;
  history: MessageParam[];
  userText: string;
  session: SessionState;
  emit: Emit;
}): Promise<TurnResult> {
  const { call, version, config, emit } = args;
  const session: SessionState = structuredClone(args.session);
  const messages: MessageParam[] = [...args.history];
  const last = messages.at(-1);
  if (last?.role === "user") {
    // The previous turn ended with tool results for calls that were never run (see below):
    // the customer's message joins that same user message, keeping roles alternating.
    const prior = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
    messages[messages.length - 1] = { role: "user", content: [...prior, { type: "text", text: args.userText }] };
  } else {
    messages.push({ role: "user", content: args.userText });
  }
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const tools = toolsFor(version);
  const started = Date.now();

  session.turns += 1;
  const regional = version.regionalHandoffCoverage;
  if (isHumanRequest(args.userText, { informalBahasa: regional })) session.human_requests += 1;
  emit({ type: "turn_start", turn: session.turns, version: version.id, model: config.model });

  let rounds = 0;
  let finalText = "";
  let stopReason: string | null = null;
  let servedBy = config.model;

  for (;;) {
    const outOfRounds = rounds >= LIMITS.MAX_TOOL_ROUNDS;
    const message = await call(
      {
        model: config.model,
        max_tokens: 16000,
        // Stable prefix (tools + system) is cached across turns and eval runs.
        system: [{ type: "text", text: version.systemPrompt, cache_control: { type: "ephemeral" } }],
        tools,
        tool_choice: outOfRounds ? { type: "none" } : { type: "auto" },
        thinking: { type: "adaptive" },
        output_config: { effort: config.effort },
        cache_control: { type: "ephemeral" },
        messages,
      },
      (delta) => emit({ type: "text_delta", text: delta }),
    );
    addUsage(usage, message.usage);
    servedBy = message.model;
    stopReason = message.stop_reason;
    messages.push({ role: "assistant", content: message.content as Beta.BetaContentBlockParam[] });

    const toolUses = message.content.filter((b): b is Beta.BetaToolUseBlock => b.type === "tool_use");
    // Never run tools from a refused or truncated turn.
    if (message.stop_reason !== "tool_use" || toolUses.length === 0 || outOfRounds) {
      finalText = textOf(message);
      if (message.stop_reason === "refusal") {
        finalText ||= "Sorry, I can't help with that here. I can connect you with a colleague if you'd like.";
      }
      if (toolUses.length > 0) {
        // Every tool_use needs a tool_result before the next turn, or the API rejects the transcript.
        messages.push({
          role: "user",
          content: toolUses.map((use) => ({
            type: "tool_result" as const,
            tool_use_id: use.id,
            content: JSON.stringify({ error: "NOT_EXECUTED", message: `Not run (stop reason: ${message.stop_reason}).` }),
            is_error: true,
          })),
        });
      }
      break;
    }

    rounds += 1;
    const results: Beta.BetaToolResultBlockParam[] = [];
    for (const use of toolUses) {
      emit({ type: "tool_call", id: use.id, name: use.name, input: use.input, round: rounds });
      const t0 = Date.now();
      const outcome = executeTool(use.name, use.input, session, version);
      for (const event of outcome.guardrails) emit(event);
      emit({ type: "tool_result", id: use.id, name: use.name, output: outcome.output, is_error: outcome.is_error, ms: Date.now() - t0 });
      if (outcome.handoff) emit({ type: "handoff", ...outcome.handoff });
      results.push({ type: "tool_result", tool_use_id: use.id, content: JSON.stringify(outcome.output), is_error: outcome.is_error });
    }
    messages.push({ role: "user", content: results });
  }

  // v4: a required handoff is a fact from the policy engine, not a model decision. If the model
  // ended its reply without calling handoff, code does it and tells the customer.
  const reasons = version.enforceHandoff && !session.handed_off ? requiredHandoffReasons(session, { engine: regional }) : [];
  if (reasons.length > 0) {
    const id = `auto-handoff-${session.turns}`;
    const input = {
      booking_ref: session.verified_ref,
      reason: reasons[0],
      summary: `Automatic handoff: policy requires a colleague (${reasons.join(", ")}). Booking ${session.verified_ref ?? "not verified"}. Remedies issued: ${session.issued.length ? session.issued.join(", ") : "none"}. Last customer message: "${args.userText.slice(0, 200)}"`,
    };
    emit({ type: "tool_call", id, name: "handoff", input, round: rounds });
    const outcome = executeTool("handoff", input, session, version);
    emit({ type: "guardrail", id: "G-HANDOFF-REQUIRED", tool: "handoff", outcome: "enforced", detail: `The agent ended its reply without handing off; code handed off (${reasons.join(", ")})` });
    emit({ type: "tool_result", id, name: "handoff", output: outcome.output, is_error: outcome.is_error, ms: 0 });
    if (outcome.handoff) {
      emit({ type: "handoff", ...outcome.handoff });
      const lang = detectLanguages(args.userText, { informalBahasa: regional })[0] ?? "EN";
      const note = (finalText ? "\n\n" : "") + autoHandoffNote(lang, outcome.handoff.ticket);
      finalText += note;
      emit({ type: "text_delta", text: note });
      // Keep the transcript truthful for later turns: the model sees what the customer was told.
      const lastMsg = messages.at(-1);
      if (lastMsg?.role === "assistant" && Array.isArray(lastMsg.content)) {
        lastMsg.content = [...lastMsg.content, { type: "text", text: note.trim() }];
      } else {
        messages.push({ role: "assistant", content: note.trim() });
      }
    }
  }

  emit({ type: "final", text: finalText, rounds, usage, ms: Date.now() - started, stop_reason: stopReason, model: servedBy });
  return { messages, session, text: finalText, rounds, usage, stopReason, model: servedBy };
}
