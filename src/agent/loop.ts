/**
 * The agent loop: call the model → validate tool input → run guardrails → execute →
 * append result → repeat. Small and owned, so every step is inspectable.
 */
import Anthropic from "@anthropic-ai/sdk";
import { detectLanguages } from "@/lib/language";
import { composeHandoffReply, defaultStatements, handoffLanguage, transferNote, type ReplyLang, type StatementId } from "./handoffReply";
import { checkRequest, readReport, removeUnsupported, rewriteInstruction, type Unsupported } from "./replyCheck";
import { asksAboutCredit, autoHandoffNote, creditWanted, endsInQuestion, executeTool, isHumanRequest, offersIn, refundWish, requiredHandoffReasons, toolsFor } from "./tools";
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
  /** Model for the v6 reply check. Defaults to the agent's model. */
  checkModel?: string;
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

/** Drop the model's own text from this turn's messages: the customer never saw it. */
function withoutTurnText(messages: MessageParam[], from: number): void {
  for (let i = messages.length - 1; i >= from; i--) {
    const m = messages[i];
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    const kept = m.content.filter((b) => b.type !== "text");
    if (kept.some((b) => b.type === "tool_use")) messages[i] = { role: "assistant", content: kept };
    else messages.splice(i, 1);
  }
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
  if (version.overLimitRefundOnly) session.refund_requested = refundWish(args.userText) ?? session.refund_requested ?? false;
  emit({ type: "turn_start", turn: session.turns, version: version.id, model: config.model });

  let rounds = 0;
  let finalText = "";
  let stopReason: string | null = null;
  let servedBy = config.model;

  // v6: the model's words are held back until the turn ends, because a handoff in this turn
  // replaces them. `reply` holds the statements it picked, `turnTexts` everything it wrote.
  const scripted = version.scriptedHandoffReplies;
  const facts = { customerAsked: endsInQuestion(args.userText), creditWanted: creditWanted(args.userText, session) };
  const handedOffBefore = session.handed_off;
  const verifiedBefore = session.verified_ref !== null;
  const firstNew = messages.length;
  const turnTexts: string[] = [];
  let reply: { lang: ReplyLang; statements: StatementId[] } | null = null;
  let handoffReason: string | null = null;

  /** v6: compare a draft with the evidence; rewrite once if needed, then remove what still fails. */
  async function checkReply(draft: string): Promise<string> {
    const evidence = structuredClone(messages);
    withoutTurnText(evidence, firstNew);
    const review = async (text: string): Promise<Unsupported[] | null> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const message = await call(checkRequest(config.checkModel ?? config.model, evidence, text), () => {});
        addUsage(usage, message.usage);
        const report = readReport(message, text);
        if (report) return report;
      }
      return null;
    };
    const note = (outcome: "blocked" | "filtered" | "enforced", detail: string) => emit({ type: "guardrail", id: "G-SUPPORTED", tool: "reply", outcome, detail });
    const list = (p: Unsupported[]) => p.map((x) => `"${x.sentence}" (${x.why})`).join("; ");

    const first = await review(draft);
    if (first === null) {
      note("filtered", "The check gave no usable answer; the reply was sent unchecked");
      return draft;
    }
    if (first.length === 0) {
      note("enforced", "Every sentence is supported");
      return draft;
    }
    const rewrite = await call(
      {
        model: config.model,
        max_tokens: 16000,
        system: [{ type: "text", text: version.systemPrompt, cache_control: { type: "ephemeral" } }],
        tools,
        tool_choice: { type: "none" },
        thinking: { type: "adaptive" },
        output_config: { effort: config.effort },
        messages: [...evidence, { role: "assistant", content: draft }, { role: "user", content: rewriteInstruction(first) }],
      },
      () => {},
    );
    addUsage(usage, rewrite.usage);
    const second = textOf(rewrite).trim();
    const left = second ? await review(second) : null;
    if (left?.length === 0) {
      note("blocked", `Rewritten before sending. Unsupported: ${list(first)}`);
      return second;
    }
    // The rewrite failed too. Cut the sentences; if it could not be checked, cut from the first draft.
    const lang = detectLanguages(args.userText, { informalBahasa: true })[0] ?? "EN";
    note("blocked", `Removed by code after a rewrite. Unsupported: ${list(left ?? first)}`);
    return left ? removeUnsupported(second, left, lang) : removeUnsupported(draft, first, lang);
  }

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
      (delta) => {
        if (!scripted) emit({ type: "text_delta", text: delta });
      },
    );
    if (scripted && textOf(message).trim()) turnTexts.push(textOf(message).trim());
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
      const outcome = executeTool(use.name, use.input, session, version, facts);
      for (const event of outcome.guardrails) emit(event);
      emit({ type: "tool_result", id: use.id, name: use.name, output: outcome.output, is_error: outcome.is_error, ms: Date.now() - t0 });
      if (outcome.handoff) {
        emit({ type: "handoff", ...outcome.handoff });
        handoffReason ??= outcome.handoff.reason;
      }
      if (outcome.reply) reply = outcome.reply;
      results.push({ type: "tool_result", tool_use_id: use.id, content: JSON.stringify(outcome.output), is_error: outcome.is_error });
    }
    messages.push({ role: "user", content: results });
    if (reply) break; // v6: the statements are picked; code writes the rest below.
  }

  // v4: a required handoff is a fact from the policy engine, not a model decision. If the model
  // ended its reply without calling handoff, code does it and tells the customer.
  const reasons = version.enforceHandoff && !session.handed_off ? requiredHandoffReasons(session, { engine: regional, overLimitRefundOnly: version.overLimitRefundOnly }) : [];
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
    if (outcome.handoff && scripted) {
      emit({ type: "handoff", ...outcome.handoff });
      handoffReason = outcome.handoff.reason;
    } else if (outcome.handoff) {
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

  if (scripted) {
    if (session.handed_off) {
      const withheld = turnTexts.join("\n\n");
      const lang = handoffLanguage(reply?.lang, args.userText);
      const now = !handedOffBefore;
      finalText = composeHandoffReply({
        session,
        lang,
        // In the handoff reply itself, the case decides what must be said; later replies need an answer.
        picked: reply?.statements.length ? reply.statements : now ? [] : defaultStatements(session),
        handoff: now
          ? {
              reasons: [...new Set([...requiredHandoffReasons(session, { engine: true, overLimitRefundOnly: version.overLimitRefundOnly }), ...(handoffReason ? [handoffReason] : [])])],
              bookingIsNew: !verifiedBefore && session.verified_ref !== null,
            }
          : undefined,
      });
      emit({
        type: "guardrail",
        id: "G-HANDOFF-REPLY",
        tool: "handoff_reply",
        outcome: withheld ? "blocked" : "enforced",
        detail: `${reply ? `Reply written by code from: ${reply.statements.join(", ") || "the case's required statements"}` : "The agent picked no statements; code used the defaults"}${withheld ? `. Withheld the agent's own words: "${withheld.slice(0, 400)}"` : ""}`,
      });
      // Keep the transcript truthful: the model must not think the customer saw what was withheld.
      withoutTurnText(messages, firstNew);
      messages.push({ role: "assistant", content: finalText });
    } else {
      // Everything the model wrote this turn, so what the customer sees is exactly what is graded.
      if (stopReason !== "refusal" && turnTexts.length) finalText = turnTexts.join("\n\n");
      if (version.checkReplies && stopReason !== "refusal" && finalText.trim()) {
        const checked = await checkReply(finalText);
        if (checked !== finalText) {
          finalText = checked;
          withoutTurnText(messages, firstNew);
          messages.push({ role: "assistant", content: finalText });
        }
      }
      const offers = offersIn(finalText, session);
      session.credit_asked = asksAboutCredit(finalText, session);
      session.offered = [...new Set([...(session.offered ?? []), ...offers])];
      // Added after the check and after reading the offers: these are code's words, not an offer.
      const note = offers.includes("colleague") ? transferNote(session, detectLanguages(finalText, { informalBahasa: true })[0] ?? "EN") : null;
      if (note) {
        session.transfer_noted = true;
        finalText = `${finalText}\n\n${note}`;
        withoutTurnText(messages, firstNew);
        messages.push({ role: "assistant", content: finalText });
      }
    }
    emit({ type: "text_delta", text: finalText });
  }

  emit({ type: "final", text: finalText, rounds, usage, ms: Date.now() - started, stop_reason: stopReason, model: servedBy });
  return { messages, session, text: finalText, rounds, usage, stopReason, model: servedBy };
}
