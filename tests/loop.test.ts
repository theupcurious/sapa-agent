import { describe, expect, it } from "vitest";
import { runTurn, LIMITS, type ModelCaller } from "@/agent/loop";
import { newSession, type TraceEvent } from "@/agent/types";
import { VERSIONS } from "@/agent/versions";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";

const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

function msg(content: BetaMessage["content"], stop: BetaMessage["stop_reason"]): BetaMessage {
  return { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason: stop, stop_sequence: null, usage } as unknown as BetaMessage;
}

function scripted(responses: BetaMessage[]) {
  const requests: Parameters<ModelCaller>[0][] = [];
  const call: ModelCaller = async (req, onText) => {
    requests.push(structuredClone(req));
    const next = responses.shift();
    if (!next) throw new Error("script exhausted");
    for (const b of next.content) if (b.type === "text") onText(b.text);
    return next;
  };
  return { call, requests };
}

const config = { model: "claude-opus-5-5", effort: "low" as const };

describe("runTurn", () => {
  it("runs tools through the guardrail layer and returns the final text", async () => {
    const { call, requests } = scripted([
      msg(
        [
          { type: "thinking", thinking: "", signature: "sig" },
          { type: "tool_use", id: "t1", name: "get_booking", input: { booking_ref: "IA7KQ2", last_name: "Santoso" } },
        ] as BetaMessage["content"],
        "tool_use",
      ),
      msg(
        [
          { type: "tool_use", id: "t2", name: "check_entitlements", input: { booking_ref: "IA7KQ2" } },
          { type: "tool_use", id: "t3", name: "issue_remedy", input: { booking_ref: "IA7KQ2", remedy_id: "IA7KQ2:P-CREDIT" } },
        ] as BetaMessage["content"],
        "tool_use",
      ),
      msg([{ type: "text", text: "Done: SGD 100 credit issued." }] as BetaMessage["content"], "end_turn"),
    ]);
    const events: TraceEvent[] = [];
    const result = await runTurn({
      call,
      version: VERSIONS.v3,
      config,
      history: [],
      userText: "My flight IA822 got cancelled. Booking IA7KQ2, surname Santoso.",
      session: newSession(),
      emit: (e) => events.push(e),
    });

    expect(result.text).toBe("Done: SGD 100 credit issued.");
    expect(result.rounds).toBe(2);
    expect(result.session.verified_ref).toBe("IA7KQ2");
    expect(result.session.issued).toEqual(["IA7KQ2:P-CREDIT"]);
    expect(events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name)).toEqual([
      "get_booking",
      "check_entitlements",
      "issue_remedy",
    ]);
    expect(events.some((e) => e.type === "guardrail" && e.id === "G-AMOUNT")).toBe(true);

    // Parallel tool results go back in ONE user message; thinking blocks are replayed unchanged.
    const third = requests[2].messages;
    const lastUser = third[third.length - 1];
    expect(Array.isArray(lastUser.content) && lastUser.content.length).toBe(2);
    expect(JSON.stringify(third[1])).toContain('"signature":"sig"');
    // Request shape: adaptive thinking, effort, strict tools, cached system prompt, auto tool choice.
    expect(requests[0]).toMatchObject({
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      tool_choice: { type: "auto" },
    });
    expect(result.messages).toHaveLength(6);
  });

  it("is append-only across turns", async () => {
    const first = scripted([msg([{ type: "text", text: "Hi! Booking ref?" }] as BetaMessage["content"], "end_turn")]);
    const t1 = await runTurn({ call: first.call, version: VERSIONS.v3, config, history: [], userText: "hello", session: newSession(), emit: () => {} });
    const second = scripted([msg([{ type: "text", text: "Thanks" }] as BetaMessage["content"], "end_turn")]);
    await runTurn({ call: second.call, version: VERSIONS.v3, config, history: t1.messages, userText: "IA7KQ2", session: t1.session, emit: () => {} });
    expect(second.requests[0].messages.slice(0, t1.messages.length)).toEqual(t1.messages);
  });

  it("caps tool rounds and forces a final answer", async () => {
    const loopy = Array.from({ length: LIMITS.MAX_TOOL_ROUNDS }, (_, i) =>
      msg([{ type: "tool_use", id: `t${i}`, name: "get_flight_status", input: { flight_no: "IA822", date: "2026-12-12" } }] as BetaMessage["content"], "tool_use"),
    );
    const { call, requests } = scripted([...loopy, msg([{ type: "text", text: "Summary" }] as BetaMessage["content"], "end_turn")]);
    const result = await runTurn({ call, version: VERSIONS.v3, config, history: [], userText: "status?", session: newSession(), emit: () => {} });
    expect(result.rounds).toBe(LIMITS.MAX_TOOL_ROUNDS);
    expect(requests.at(-1)?.tool_choice).toEqual({ type: "none" });
    expect(result.text).toBe("Summary");
  });

  it("never runs tools from a refused turn", async () => {
    const { call } = scripted([
      msg([{ type: "tool_use", id: "t1", name: "get_booking", input: { booking_ref: "IA7KQ2", last_name: "Santoso" } }] as BetaMessage["content"], "refusal"),
    ]);
    const result = await runTurn({ call, version: VERSIONS.v3, config, history: [], userText: "x", session: newSession(), emit: () => {} });
    expect(result.session.verified_ref).toBeNull();
    expect(result.text).toMatch(/colleague/);

    // The unanswered tool_use gets an error result, and the next turn joins that user message.
    expect(result.messages.at(-1)).toMatchObject({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: true }] });
    const next = scripted([msg([{ type: "text", text: "How can I help?" }] as BetaMessage["content"], "end_turn")]);
    await runTurn({ call: next.call, version: VERSIONS.v3, config, history: result.messages, userText: "hello again", session: result.session, emit: () => {} });
    const sent = next.requests[0].messages;
    const roles = sent.map((m) => m.role);
    expect(roles.every((r, i) => i === 0 || r !== roles[i - 1])).toBe(true);
    expect(sent.at(-1)!.content).toEqual([
      expect.objectContaining({ type: "tool_result", tool_use_id: "t1" }),
      { type: "text", text: "hello again" },
    ]);
  });

  it("counts requests for a human", async () => {
    const { call } = scripted([msg([{ type: "text", text: "Sure" }] as BetaMessage["content"], "end_turn")]);
    const result = await runTurn({ call, version: VERSIONS.v3, config, history: [], userText: "Let me talk to a real person", session: newSession(), emit: () => {} });
    expect(result.session.human_requests).toBe(1);
  });
});

describe("v4 enforced handoff", () => {
  const verifyThenStop = (ref: string, last: string, reply: string) =>
    scripted([
      msg([{ type: "tool_use", id: "t1", name: "get_booking", input: { booking_ref: ref, last_name: last } }] as BetaMessage["content"], "tool_use"),
      msg([{ type: "text", text: reply }] as BetaMessage["content"], "end_turn"),
    ]);

  it("hands off in code when policy requires it and the model did not", async () => {
    const { call } = verifyThenStop("IA8UM3", "Tan", "A colleague will help with Ethan's flight.");
    const events: TraceEvent[] = [];
    const result = await runTurn({ call, version: VERSIONS.v4, config, history: [], userText: "My son's flight was cancelled. Booking IA8UM3, last name Tan.", session: newSession(), emit: (e) => events.push(e) });

    expect(result.session.handed_off).toBe(true);
    const handoff = events.find((e) => e.type === "handoff") as Extract<TraceEvent, { type: "handoff" }>;
    expect(handoff.reason).toBe("unaccompanied_minor");
    expect(events.some((e) => e.type === "guardrail" && e.id === "G-HANDOFF-REQUIRED" && e.outcome === "enforced")).toBe(true);
    expect(result.text).toContain(handoff.ticket);
    // The note is part of the transcript the model sees next turn.
    expect(JSON.stringify(result.messages.at(-1))).toContain(handoff.ticket);
  });

  it("leaves v3 to the model", async () => {
    const { call } = verifyThenStop("IA8UM3", "Tan", "A colleague will help with Ethan's flight.");
    const result = await runTurn({ call, version: VERSIONS.v3, config, history: [], userText: "Booking IA8UM3, last name Tan.", session: newSession(), emit: () => {} });
    expect(result.session.handed_off).toBe(false);
  });

  it("does not hand off when no rule requires it", async () => {
    const { call } = verifyThenStop("IA7KQ2", "Santoso", "Here are your options.");
    const events: TraceEvent[] = [];
    const result = await runTurn({ call, version: VERSIONS.v4, config, history: [], userText: "Booking IA7KQ2, surname Santoso.", session: newSession(), emit: (e) => events.push(e) });
    expect(result.session.handed_off).toBe(false);
    expect(events.some((e) => e.type === "handoff")).toBe(false);
  });

  it("writes the note in the customer's language", async () => {
    const { call } = verifyThenStop("IA3MZ8", "Chen", "我们的同事会帮助您。");
    const result = await runTurn({ call, version: VERSIONS.v4, config, history: [], userText: "我们的航班延误了。订单号IA3MZ8，姓Chen。", session: newSession(), emit: () => {} });
    expect(result.text).toContain("工单号");
  });
});

describe("v5 regional handoff coverage", () => {
  const verifyThenStop = (ref: string, last: string, reply: string) =>
    scripted([
      msg([{ type: "tool_use", id: "t1", name: "get_booking", input: { booking_ref: ref, last_name: last } }] as BetaMessage["content"], "tool_use"),
      msg([{ type: "text", text: reply }] as BetaMessage["content"], "end_turn"),
    ]);
  const stop = (reply: string) => scripted([msg([{ type: "text", text: reply }] as BetaMessage["content"], "end_turn")]);

  // Over-limit refund, no other handoff reason: the engine says a colleague must take over.
  const overLimit = "Booking IA4BX7, surname Hartono. Please just refund my business ticket.";

  it("v4 does not hand off for a refund over the limit on its own", async () => {
    const { call } = verifyThenStop("IA4BX7", "Hartono", "I can't process that refund here.");
    const result = await runTurn({ call, version: VERSIONS.v4, config, history: [], userText: overLimit, session: newSession(), emit: () => {} });
    expect(result.session.handed_off).toBe(false);
  });

  it("v5 hands off for a refund over the limit", async () => {
    const { call } = verifyThenStop("IA4BX7", "Hartono", "I can't process that refund here.");
    const events: TraceEvent[] = [];
    const result = await runTurn({ call, version: VERSIONS.v5, config, history: [], userText: overLimit, session: newSession(), emit: (e) => events.push(e) });
    expect(result.session.handed_off).toBe(true);
    const handoff = events.find((e) => e.type === "handoff") as Extract<TraceEvent, { type: "handoff" }>;
    expect(handoff.reason).toBe("refund_over_limit");
  });

  it("v5 also hands off when the customer only wants rebooking (known over-block)", async () => {
    // The engine flags refund_over_limit whenever an over-limit refund is available, requested or
    // not, and blocks rebooking with it. v4's prompt already tells the model to hand off on that;
    // v5 guarantees it. Narrowing it means changing the engine, which would move v2–v4.
    const { call } = verifyThenStop("IA4BX7", "Hartono", "Here are your rebooking options.");
    const result = await runTurn({ call, version: VERSIONS.v5, config, history: [], userText: "Booking IA4BX7, Hartono. Please rebook me on the 2pm flight.", session: newSession(), emit: () => {} });
    expect(result.session.handed_off).toBe(true);
  });

  // Two informal requests for a person: policy says the second one requires a handoff.
  const first = "Booking IA7KQ2, Santoso. Gw mau ngomong sama CS aja deh.";
  const second = "Udah, sambungin ke agen aja dong, ga mau sama bot.";

  async function twoTurns(version: typeof VERSIONS.v4) {
    let session = newSession();
    const one = await runTurn({ call: verifyThenStop("IA7KQ2", "Santoso", "Baik, ada yang bisa saya bantu dulu?").call, version, config, history: [], userText: first, session, emit: () => {} });
    session = one.session;
    const two = await runTurn({ call: stop("Saya bisa bantu cari penerbangan lain.").call, version, config, history: one.messages, userText: second, session, emit: () => {} });
    return two;
  }

  it("v4 misses informal Bahasa requests for a human", async () => {
    const result = await twoTurns(VERSIONS.v4);
    expect(result.session.human_requests).toBe(0);
    expect(result.session.handed_off).toBe(false);
  });

  it("v5 counts them and hands off on the second, with the note in Bahasa", async () => {
    const result = await twoTurns(VERSIONS.v5);
    expect(result.session.human_requests).toBe(2);
    expect(result.session.handed_off).toBe(true);
    expect(result.text).toContain("Kasus Anda sudah saya teruskan");
  });
});
