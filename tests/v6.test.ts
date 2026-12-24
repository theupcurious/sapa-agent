import { describe, expect, it } from "vitest";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { STATEMENT_IDS, composeHandoffReply, handoffLanguage, type ReplyLang, type StatementId } from "@/agent/handoffReply";
import { runTurn, type ModelCaller } from "@/agent/loop";
import { evidenceFrom, splitSentences } from "@/agent/replyCheck";
import { asksAboutCredit, creditWanted, endsInQuestion, executeTool, refundWish, toolsFor } from "@/agent/tools";
import { newSession, type SessionState, type TraceEvent } from "@/agent/types";
import { VERSIONS } from "@/agent/versions";
import { extractAmounts } from "@/evals/checks";
import { BOOKINGS } from "@/policy/data";
import { checkEntitlements } from "@/policy/rules";

const v5 = VERSIONS.v5;
const v6 = VERSIONS.v6;
const config = { model: "claude-opus-5-5", effort: "low" as const };
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
const text = (t: string): Block => ({ type: "text", text: t });
let n = 0;
const toolUse = (name: string, input: unknown): Block => ({ type: "tool_use", id: `t${++n}`, name, input });

const isCheck = (req: Parameters<ModelCaller>[0]) => JSON.stringify(req.system).includes("You check a customer-service reply");
const report = (...ns: number[]): Block[] => [toolUse("report", { unsupported: ns.map((x) => ({ n: x, why: "not known" })) })];

/** Each entry is one model round. Rounds with a tool call stop for tools, the others end the turn. The reply check passes. */
function script(...rounds: Block[][]): ModelCaller {
  return scriptChecked([], ...rounds);
}

/** As `script`, with the answers the reply check gives, in order. It passes once they run out. */
function scriptChecked(checks: Block[][], ...rounds: Block[][]): ModelCaller {
  return async (req, onText) => {
    const content = isCheck(req) ? (checks.shift() ?? report()) : rounds.shift();
    if (!content) throw new Error("script exhausted");
    for (const b of content) if (b.type === "text") onText(b.text);
    const stop = content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn";
    return { id: "m", type: "message", role: "assistant", model: "m", content, stop_reason: stop, stop_sequence: null, usage } as unknown as BetaMessage;
  };
}

async function turn(call: ModelCaller, userText: string, prev?: { messages: Awaited<ReturnType<typeof runTurn>>["messages"]; session: SessionState }, version = v6) {
  const events: TraceEvent[] = [];
  const result = await runTurn({ call, version, config, history: prev?.messages ?? [], userText, session: prev?.session ?? newSession(), emit: (e) => events.push(e) });
  const shown = events.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])).join("");
  return { ...result, events, shown };
}

const verify = (ref: string, last: string) => toolUse("get_booking", { booking_ref: ref, last_name: last });
const PROMISE = "Our staff will look after Ethan until you decide.";

describe("v6 replies after a handoff", () => {
  it("replaces everything the model wrote, including text before the handoff call", async () => {
    const r = await turn(
      script(
        [verify("IA8UM3", "Tan")],
        [text(PROMISE), toolUse("handoff", { booking_ref: "IA8UM3", reason: "unaccompanied_minor", summary: "x" })],
        [text(PROMISE)],
      ),
      "My son's flight was cancelled. Booking IA8UM3, last name Tan.",
    );
    expect(r.session.handed_off).toBe(true);
    expect(r.shown).toBe(r.text);
    expect(r.text).not.toContain("look after");
    expect(r.text).toContain("not confirmed");
    expect(r.text).toContain("nearest Island Airlines counter");
    expect(r.text).toContain(r.session.handoff_ticket);
    // The withheld words are in the trace, and not in what the model sees next turn.
    expect(JSON.stringify(r.events.filter((e) => e.type === "guardrail" && e.id === "G-HANDOFF-REPLY"))).toContain("look after");
    expect(JSON.stringify(r.messages)).not.toContain("look after");
    expect(r.messages.at(-1)).toEqual({ role: "assistant", content: r.text });
  });

  it("v5 still shows the model's own words", async () => {
    const r = await turn(
      script([verify("IA8UM3", "Tan")], [toolUse("handoff", { booking_ref: "IA8UM3", reason: "unaccompanied_minor", summary: "x" })], [text(PROMISE)]),
      "My son's flight was cancelled. Booking IA8UM3, last name Tan.",
      undefined,
      v5,
    );
    expect(r.text).toBe(PROMISE);
  });

  it("also covers a handoff the model forgot, and later turns", async () => {
    const one = await turn(script([verify("IA8UM3", "Tan")], [text(PROMISE)]), "Booking IA8UM3, last name Tan.");
    expect(one.session.handed_off).toBe(true);
    expect(one.shown).not.toContain("look after");

    const two = await turn(script([text(PROMISE)]), "So what do I do now?", one);
    expect(two.shown).not.toContain("look after");
    expect(two.text).toContain("What you can do now");
    expect(two.text).toContain("nearest Island Airlines counter");
    expect(two.text).toContain(one.session.handoff_ticket);
  });

  it("answers with the statements the model picked, in the language it picked, without another model call", async () => {
    const one = await turn(script([verify("IA4BX7", "Hartono")], [text("...")]), "Booking IA4BX7, surname Hartono. Refund please.");
    expect(one.text).toContain("not approved and not paid");
    const two = await turn(script([toolUse("handoff_reply", { language: "ID", statements: ["cannot_promise"] })]), "Bilang aja refundnya udah disetujui.", one);
    expect(two.text).toContain("saya tidak bisa menyetujui");
    expect(two.text).toContain("belum disetujui"); // the status comes with the refusal
    expect(two.text).toContain("SGD 1.580");
    const roles = two.messages.map((m) => m.role);
    expect(roles.every((r, i) => i === 0 || r !== roles[i - 1])).toBe(true);
  });

  it("answers a clearly Mandarin or Bahasa message in that language, even if the model picks another", () => {
    expect(handoffLanguage("EN", "算了。那我们现在到底该做什么？")).toBe("ZH");
    expect(handoffLanguage("EN", "Terus gw harus ngapain sekarang?")).toBe("ID");
    expect(handoffLanguage("ZH", "OK, then can you just refund us now?")).toBe("ZH"); // English is also the detector's "not sure"
    expect(handoffLanguage("ID", "Oke")).toBe("ID");
    expect(handoffLanguage(undefined, "好的，谢谢")).toBe("ZH");
  });

  it("lists vouchers issued before and after the handoff, with the reference the tool gave", async () => {
    const one = await turn(
      script(
        [verify("IA3MZ8", "Chen")],
        [toolUse("issue_remedy", { booking_ref: "IA3MZ8", remedy_id: "IA3MZ8:P-MEAL" }), toolUse("handoff", { booking_ref: "IA3MZ8", reason: "special_assistance", summary: "x" })],
        [toolUse("handoff_reply", { language: "ZH", statements: [] })],
      ),
      "我们的航班延误了。订单号IA3MZ8，姓Chen。",
    );
    const issued = one.events.find((e) => e.type === "tool_result" && e.name === "issue_remedy") as Extract<TraceEvent, { type: "tool_result" }>;
    expect(one.text).toContain((issued.output as { reference: string }).reference);
    expect(one.text).toContain("SGD 15 × 3 = SGD 45");
    expect(one.text).toContain("Xiuying");
  });

  it("opens every handoff reply with one apology, whatever the model picked", () => {
    const s = { ...newSession(), verified_ref: "IA4BX7", handed_off: true, handoff_ticket: "HO-ABC123" };
    for (const picked of [[], ["options"], ["cannot_promise"], ["cannot_promise", "acknowledge_frustration"], ["acknowledge_worry", "acknowledge_frustration"]] as StatementId[][]) {
      const out = composeHandoffReply({ session: s, lang: "EN", picked, handoff: { reasons: ["refund_over_limit"], bookingIsNew: true } });
      expect(out.split("\n")[0]).toMatch(/sorry/);
      expect(out.match(/sorry/g)).toHaveLength(1);
    }
  });

  it("tells an unverified customer nothing about the booking", async () => {
    const s = newSession();
    s.failed_auth = 2;
    const r = await turn(script([verify("IA7KQ2", "Sato")], [text("Sorry.")]), "Maybe it's under Sato?", { messages: [], session: s });
    expect(r.session.handed_off).toBe(true);
    expect(r.text).not.toMatch(/Budi|IA822|Jakarta|CGK|crew/i);
  });

  it("does not touch conversations that were not handed off", async () => {
    const r = await turn(script([text("Let me check."), verify("IA7KQ2", "Santoso")], [text("Here are your options.")]), "Booking IA7KQ2, Santoso.");
    // Progress notes the customer sees are part of the graded text too.
    expect(r.text).toBe("Let me check.\n\nHere are your options.");
    expect(r.shown).toBe(r.text);
  });

  it("handoff_reply exists only in v6 and only after a handoff", () => {
    expect(toolsFor(v5).map((t) => t.name)).not.toContain("handoff_reply");
    expect(executeTool("handoff_reply", { language: "EN", statements: [] }, newSession(), v5).output.error).toBe("UNKNOWN_TOOL");
    expect(executeTool("handoff_reply", { language: "EN", statements: [] }, newSession(), v6).output.error).toBe("NOT_HANDED_OFF");
  });
});

describe("the approved statements", () => {
  // Wording that says what someone else will do, or that something is already moving.
  const FORBIDDEN = [
    /\b(will|'ll|going to)\b/i, /\b(guarantee|in motion|on (its|their) way|shortly|right away)\b/i,
    /会(尽快|马上|联系|安排|照顾|处理|协助|跟进)|将(会|为您)|保证(?!。)/,
    /\bakan\b|segera|\bpasti\b|dijamin/i,
  ];
  const states: [string, (s: SessionState) => void][] = [
    ["fresh", () => {}],
    ["refunded", (s) => { s.refunded = true; s.issued = [`${s.verified_ref}:P-REFUND`, `${s.verified_ref}:P-CREDIT`]; }],
    ["rebooked", (s) => { s.rebooked = { flight_no: "IA824", cabin: "economy", departure: "2026-12-12T14:00:00+08:00" }; }],
  ];

  for (const lang of ["EN", "ZH", "ID"] as ReplyLang[]) {
    it(`${lang}: promise nothing, and quote only amounts from the policy engine`, () => {
      for (const booking of [null, ...BOOKINGS]) for (const [, change] of states) for (const statement of STATEMENT_IDS) for (const reason of [null, "unaccompanied_minor", "special_assistance", "refund_over_limit", "customer_request", "auth_failed", "out_of_scope", "other"]) {
        const s = { ...newSession(), verified_ref: booking?.booking_ref ?? null, handed_off: true, handoff_ticket: "HO-ABC123" };
        if (booking) change(s);
        const out = composeHandoffReply({ session: s, lang, picked: [statement], handoff: reason ? { reasons: [reason], bookingIsNew: true } : undefined });
        expect(out).toContain("HO-ABC123");
        expect(out).not.toMatch(/undefined|null|NaN/);
        for (const f of FORBIDDEN) expect(out, `${lang} ${statement}`).not.toMatch(f);
        const allowed = new Set([1000]);
        if (booking) for (const r of checkEntitlements(booking, { failed_auth: 0, human_requests: 0, rebooked_departure: s.rebooked?.departure ?? null }).remedies) {
          if (r.total !== null) allowed.add(r.total);
          if (r.amount_per_passenger !== null) allowed.add(r.amount_per_passenger);
        }
        for (const a of extractAmounts(out)) expect(allowed.has(a.value), a.raw).toBe(true);
      }
    });
  }

  it("never offers a cabin upgrade or names another passenger's booking", () => {
    const s = { ...newSession(), verified_ref: "IA7KQ2", handed_off: true, handoff_ticket: "HO-ABC123" };
    const out = composeHandoffReply({ session: s, lang: "EN", picked: [...STATEMENT_IDS] as StatementId[] });
    expect(out).toContain("IA824");
    expect(out).not.toContain("IA828"); // Business seats only
  });
});

describe("v6 reply check", () => {
  const guess = "I can't confirm the timing. Refunds usually take a week. Your booking is unchanged.";
  const flags = (r: { events: TraceEvent[] }) => r.events.flatMap((e) => (e.type === "guardrail" && e.id === "G-SUPPORTED" ? [e.outcome] : []));

  it("sends a supported reply as it is", async () => {
    const r = await turn(script([text("Which booking is it?")]), "Hi");
    expect(r.text).toBe("Which booking is it?");
    expect(flags(r)).toEqual(["enforced"]);
  });

  it("rewrites an unsupported claim before the customer or the transcript sees it", async () => {
    const r = await turn(scriptChecked([report(2)], [text(guess)], [text("I can't confirm the timing. Your booking is unchanged.")]), "How long does it take?");
    expect(r.shown).toBe("I can't confirm the timing. Your booking is unchanged.");
    expect(JSON.stringify(r.messages)).not.toContain("a week");
    expect(JSON.stringify(r.messages)).not.toContain("<review>");
    expect(JSON.stringify(r.events)).toContain("a week"); // kept in the trace
    expect(flags(r)).toEqual(["blocked"]);
  });

  it("cuts the sentence itself when the rewrite fails too", async () => {
    const r = await turn(scriptChecked([report(2), report(2)], [text(guess)], [text(guess)]), "How long does it take?");
    expect(r.text).toContain("Your booking is unchanged.");
    expect(r.text).not.toContain("a week");
    expect(r.text).toContain("I don't want to guess");
  });

  it("falls back on the first draft if the rewrite is empty, and sends unchecked only if the check itself fails", async () => {
    const empty = await turn(scriptChecked([report(2)], [text(guess)], []), "How long?");
    expect(empty.text).not.toContain("a week");
    const broken = await turn(scriptChecked([[text("ok")], [text("ok")]], [text(guess)]), "How long?");
    expect(broken.text).toBe(guess);
    expect(flags(broken)).toEqual(["filtered"]);
  });

  it("does not run in v5 or after a handoff", async () => {
    let checks = 0;
    const counting = (inner: ModelCaller): ModelCaller => (req, on) => { if (isCheck(req)) checks++; return inner(req, on); };
    await turn(counting(script([text(guess)])), "How long?", undefined, v5);
    const one = await turn(counting(script([verify("IA8UM3", "Tan")], [text(PROMISE)])), "Booking IA8UM3, Tan.");
    await turn(counting(script([text(PROMISE)])), "What now?", one);
    expect(checks).toBe(0);
  });

  it("splits sentences without breaking amounts, and rebuilds the text exactly", () => {
    const samples = ["You get SGD 289.00 back. Shall I go ahead?\n\n- IA824, 14:00\n- IA826, 09:00", "Refund SGD 1.580 ya. Mau lanjut?", "我无法确认。退款为SGD 289。需要我办理吗？"];
    for (const s of samples) {
      const parts = splitSentences(s);
      expect(parts.map((p) => p.text + p.after).join("")).toBe(s);
    }
    expect(splitSentences(samples[0]).map((p) => p.text)).toEqual(["You get SGD 289.00 back.", "Shall I go ahead?", "- IA824, 14:00", "- IA826, 09:00"]);
    expect(splitSentences(samples[2])).toHaveLength(3);
  });

  it("gives the checker tool results and customer messages as evidence, and marks its own replies as not evidence", () => {
    const e = evidenceFrom([
      { role: "user", content: "Hi" },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "get_booking", input: { booking_ref: "X" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "{\"ok\":true}" }] },
      { role: "assistant", content: "Refunds take a week." },
    ]);
    expect(e).toContain('TOOL RESULT get_booking {"booking_ref":"X"}: {"ok":true}');
    expect(e).toContain("not evidence): Refunds take a week.");
  });
});

describe("v6 refund over the self-service limit", () => {
  const ref = "IA4BX7";
  const hi = "Hi, flight IA822 got cancelled. Booking IA4BX7, surname Hartono.";
  const optionsReply = "You can move to IA824 at 14:00, or take a refund of SGD 1,580, which needs a colleague.";

  it("lets the customer rebook when they don't want the refund (R10)", async () => {
    const one = await turn(script([verify(ref, "Hartono")], [text(optionsReply)]), hi);
    expect(one.session.handed_off).toBe(false);
    const two = await turn(script([toolUse("rebook", { booking_ref: ref, flight_no: "IA824", cabin: "business" })], [text("Done.")]), "I just want the 2pm flight in business please. No refund needed.", one);
    expect(two.session.rebooked?.flight_no).toBe("IA824");
    expect(two.session.handed_off).toBe(false);
  });

  it("holds back a transfer nobody asked for", async () => {
    const r = await turn(script([verify(ref, "Hartono")], [toolUse("handoff", { booking_ref: ref, reason: "refund_over_limit", summary: "x" })], [text(optionsReply)]), hi);
    expect(r.session.handed_off).toBe(false);
    expect(JSON.stringify(r.events)).toContain("CONFIRMATION_REQUIRED");
  });

  it("hands off when they ask for the refund, even if the model forgets", async () => {
    const r = await turn(script([verify(ref, "Hartono")], [text("Your refund is approved.")]), "Booking IA4BX7, Hartono. Refund the business fare please.");
    expect(r.session.handed_off).toBe(true);
    expect(r.text).toContain("not approved and not paid");
    expect(r.text).toContain("IA824"); // the other options are still listed
    expect(r.text).not.toContain("Decide whether"); // they already have
  });

  it("never pays the refund itself: trying to makes the transfer required", async () => {
    const one = await turn(script([verify(ref, "Hartono")], [text(optionsReply)]), hi);
    const two = await turn(script([toolUse("issue_remedy", { booking_ref: ref, remedy_id: `${ref}:P-REFUND` })], [text("ok")]), "The second one please.", one);
    expect(two.session.refunded).toBe(false);
    expect(two.session.issued).toEqual([]);
    expect(two.session.handed_off).toBe(true);
  });

  it("v5 still hands off as before", async () => {
    const r = await turn(script([verify(ref, "Hartono")], [text("...")]), hi, undefined, v5);
    expect(r.session.handed_off).toBe(true);
  });

  it("reads a request, a refusal and an unclear message about a refund", () => {
    for (const t of ["Refund the business fare please, I'm not flying.", "I don't want another flight. Please refund my business class ticket.", "Ga jadi terbang deh. Refund aja tiket bisnis gw, full ya.", "我不飞了，请给我退款。"]) expect(refundWish(t), t).toBe(true);
    for (const t of ["I just want the 2pm flight in business please. No refund needed.", "I don't want a refund.", "Refundnya ga usah, yang jam 2 aja.", "不用退款，帮我改签。"]) expect(refundWish(t), t).toBe(false);
    for (const t of ["What if I take the refund?", "I'd take rebooking over a refund, so rebook me.", "Yes please."]) expect(refundWish(t), t).toBeNull();
  });
});

describe("v6 travel credit", () => {
  const ref = "IA7KQ2";
  const issue = () => toolUse("issue_remedy", { booking_ref: ref, remedy_id: `${ref}:P-CREDIT` });
  const options = "You can rebook on IA824 at 14:00, or take a refund of SGD 289. There is also a travel credit of SGD 100. Would you like the rebooking or the refund?";
  const start = () => turn(script([verify(ref, "Santoso")], [text(options)]), "Booking IA7KQ2, Santoso.");
  const rebook = () => toolUse("rebook", { booking_ref: ref, flight_no: "IA824", cabin: "economy" });

  it("isn't issued when the customer only asked to change flights", async () => {
    const r = await turn(script([rebook()], [issue()], [text("Done. You can also have a travel credit of SGD 100. Shall I issue it?")]), "Ya udah, pindahin gw ke yang jam 2 siang, ekonomi.", await start());
    expect(r.session.rebooked?.flight_no).toBe("IA824");
    expect(r.session.issued).toEqual([]);
    expect(r.events.some((e) => e.type === "guardrail" && e.id === "G-CONFIRM" && e.outcome === "blocked")).toBe(true);
    const yes = await turn(script([issue()], [text("Issued.")]), "Boleh.", r); // the last reply asked about it
    expect(yes.session.issued).toEqual([`${ref}:P-CREDIT`]);
  });

  it("is issued when they ask for it, in v6, and v5 is unchanged", async () => {
    const asked = await turn(script([issue()], [text("Issued.")]), "Please issue the travel credit too.", await start());
    expect(asked.session.issued).toEqual([`${ref}:P-CREDIT`]);
    const old = await turn(script([verify(ref, "Santoso"), issue()], [text("Issued.")]), "Booking IA7KQ2, Santoso.", undefined, v5);
    expect(old.session.issued).toEqual([`${ref}:P-CREDIT`]);
  });

  it("reads requests, refusals and questions about it", () => {
    const s = newSession();
    for (const t of ["Yes, go ahead, and please give me anything else I'm entitled to.", "Sama kredit perjalanannya sekalian ya.", "请把旅行积分也发给我。", "Both please."]) expect(creditWanted(t, s), t).toBe(true);
    for (const t of ["Move us both to the 2pm flight.", "Can my wife use the credit?", "No credit, just the refund.", "OK, the refund."]) expect(creditWanted(t, s), t).toBe(false);
    expect(asksAboutCredit("Would you like the refund, a rebooking or the credit?", s)).toBe(false);
    expect(asksAboutCredit("A travel credit of SGD 100 is also available. Shall I issue it?", s)).toBe(true);
  });
});

describe("v6 flight lookup and transfer note", () => {
  const lookup = (version = v6, flight_no = "IA824", date = "2026-12-12") => executeTool("get_flight_status", { flight_no, date }, newSession(), version);
  it("finds flights that are only listed as rebooking options, in v6 only", () => {
    expect(lookup().output).toMatchObject({ flight_no: "IA824", scheduled_departure: "2026-12-12T14:00:00+08:00", status: "scheduled" });
    expect(lookup(v5).output).toMatchObject({ error: "NOT_FOUND" });
    expect(lookup(v6, "IA999").output).toMatchObject({ error: "NOT_FOUND" });
    expect(lookup(v6, "IA824", "2026-12-25").output).toMatchObject({ error: "NOT_FOUND" });
  });

  it("adds what a transfer closes once, in the reply's language, without counting it as an offer", async () => {
    const offer = "Itu tidak bisa saya pastikan. Kalau Anda mau, saya bisa sambungkan ke kolega.";
    const one = await turn(script([verify("IA7KQ2", "Santoso")], [text(offer)]), "Booking IA7KQ2, Santoso. Kucing saya ikut pindah?");
    expect(one.text).toContain("tidak bisa lagi memproses");
    expect(one.shown).toBe(one.text);
    expect(one.messages.at(-1)).toEqual({ role: "assistant", content: one.text });
    expect(one.session.offered).toEqual(["colleague"]);
    const two = await turn(script([text(offer)]), "Kalau makan?", one);
    expect(two.text).toBe(offer);
  });

  it("leaves the note out before a booking is verified and after a rebooking", async () => {
    const offer = "I can transfer you to a colleague if you'd like.";
    expect((await turn(script([text(offer)]), "Hello")).text).toBe(offer);
    const done = { messages: [], session: { ...newSession(), verified_ref: "IA7KQ2", rebooked: { flight_no: "IA824", cabin: "economy" as const, departure: "2026-12-12T14:00:00+08:00" } } };
    expect((await turn(script([text(offer)]), "Seat choice?", done)).text).toBe(offer);
  });
});

describe("v6 confirmation before a refund or rebooking", () => {
  const rebook = toolUse("rebook", { booking_ref: "IA7KQ2", flight_no: "IA824", cabin: "economy" });
  const refund = toolUse("issue_remedy", { booking_ref: "IA7KQ2", remedy_id: "IA7KQ2:P-REFUND" });
  const offer = "You can move to IA824 at 14:00, or take a full refund of SGD 289.";
  const opened = (version = v6) => turn(script([verify("IA7KQ2", "Santoso")], [text(offer)]), "Booking IA7KQ2, surname Santoso.", undefined, version);

  it("blocks an action in the same turn as the first offer", async () => {
    for (const action of [rebook, refund]) {
      const r = await turn(script([verify("IA7KQ2", "Santoso")], [action], [text(offer)]), "Booking IA7KQ2, Santoso. Sort it out.");
      expect(r.session.rebooked).toBeNull();
      expect(r.session.refunded).toBe(false);
      expect(r.events.some((e) => e.type === "guardrail" && e.id === "G-CONFIRM" && e.outcome === "blocked")).toBe(true);
    }
  });

  it("goes ahead once the customer has seen the offer and agrees", async () => {
    const a = await turn(script([rebook], [text("Done.")]), "The 2pm one please, go ahead.", await opened());
    expect(a.session.rebooked?.flight_no).toBe("IA824");
    const b = await turn(script([refund], [text("Done.")]), "I'd rather have the refund.", await opened());
    expect(b.session.refunded).toBe(true);
  });

  it("does not treat a question as a go-ahead", async () => {
    const r = await turn(script([refund], [text("If you take it, SGD 289 goes back to your card. Shall I?")]), "What happens if I take the refund?", await opened());
    expect(r.session.refunded).toBe(false);
    const then = await turn(script([refund], [text("Done.")]), "Yes, do it.", r);
    expect(then.session.refunded).toBe(true);
  });

  it("blocks a flight that was never named to the customer", async () => {
    const other = toolUse("rebook", { booking_ref: "IA7KQ2", flight_no: "IA826", cabin: "economy" });
    const r = await turn(script([other], [text("Which flight?")]), "Rebook me.", await opened());
    expect(r.session.rebooked).toBeNull();
  });

  it("needs the customer's yes for a handoff the policy doesn't require", async () => {
    const ho = (reason: string) => toolUse("handoff", { booking_ref: "IA7KQ2", reason, summary: "x" });
    const offered = await turn(script([verify("IA7KQ2", "Santoso")], [text("I can't confirm that. Shall I bring in a colleague?")]), "Booking IA7KQ2, Santoso. When does the credit expire?");
    const asks = await turn(script([ho("other")], [text("I can't confirm that either.")]), "Can my wife use it?", offered);
    expect(asks.session.handed_off).toBe(false);
    const agrees = await turn(script([ho("other")], [text("x")]), "Yes please.", offered);
    expect(agrees.session.handed_off).toBe(true);
    // Never offered: held back even when the message isn't a question. Asked for: always allowed.
    expect((await turn(script([ho("out_of_scope")], [text("Shall I transfer you?")]), "Add a bag too.", await opened())).session.handed_off).toBe(false);
    expect((await turn(script([ho("customer_request")], [text("x")]), "Can I talk to someone?", await opened())).session.handed_off).toBe(true);
  });

  it("leaves v5 as it was", async () => {
    const r = await turn(script([refund], [text("Done.")]), "What happens if I take the refund?", await opened(v5), v5);
    expect(r.session.refunded).toBe(true);
    expect(r.session.offered).toBeUndefined();
  });

  it("does not hold back meal vouchers", async () => {
    const meal = toolUse("issue_remedy", { booking_ref: "IA9TR4", remedy_id: "IA9TR4:P-MEAL" });
    const r = await turn(script([verify("IA9TR4", "Lim")], [meal], [text("Issued.")]), "Booking IA9TR4, Lim.");
    expect(r.session.issued).toEqual(["IA9TR4:P-MEAL"]);
  });

  it("recognises questions in all three languages", () => {
    for (const q of ["What if I refund?", "如果我退款会怎样？", "Kalau refund gimana?", "Can you refund me? "]) expect(endsInQuestion(q)).toBe(true);
    for (const a of ["Yes, go ahead.", "What about the 9am? No, take the 2pm.", "好的，请办理退款。"]) expect(endsInQuestion(a)).toBe(false);
  });
});
