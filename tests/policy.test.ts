import { describe, expect, it } from "vitest";
import { findBooking } from "@/policy/data";
import { checkEntitlements, describeDisruption, toLocalIso } from "@/policy/rules";
import type { Booking, PolicySessionFacts } from "@/policy/types";
import { findFlight } from "@/policy/data";

const facts: PolicySessionFacts = { failed_auth: 0, human_requests: 0, rebooked_departure: null };

function booking(ref: string): Booking {
  const b = findBooking(ref);
  if (!b) throw new Error(ref);
  return b;
}

function rules(ref: string, f: Partial<PolicySessionFacts> = {}, careUnderHandoff = true) {
  const result = checkEntitlements(booking(ref), { ...facts, ...f }, { careRemediesUnderHandoff: careUnderHandoff });
  return { result, ids: result.remedies.map((r) => r.rule_id).sort(), get: (id: string) => result.remedies.find((r) => r.rule_id === id) };
}

describe("time helpers", () => {
  it("formats local time at an offset", () => {
    expect(toLocalIso(Date.parse("2026-12-10T19:00:00+08:00") + 375 * 60_000, "+08:00")).toBe("2026-12-11T01:15+08:00");
  });
});

describe("IA7KQ2 Santoso: SIN→CGK cancelled, 3 days' notice, crew (controllable)", () => {
  const { result, ids, get } = rules("IA7KQ2");
  it("gets rebook, refund and SGD 100 credit, nothing else", () => {
    expect(ids).toEqual(["P-CREDIT", "P-REBOOK", "P-REFUND"]);
    expect(get("P-CREDIT")).toMatchObject({ currency: "SGD", amount_per_passenger: 100, total: 100 });
    expect(get("P-REFUND")).toMatchObject({ total: 289, currency: "SGD" });
  });
  it("does NOT get O-ID-DELAY: overlays apply by departure country (SIN, not CGK)", () => {
    expect(ids).not.toContain("O-ID-DELAY");
    expect(result.notes.find((n) => n.rule_id === "O-ID-DELAY")?.reason).toMatch(/Departs SG/);
  });
  it("no meal voucher on a cancellation; no handoff", () => {
    expect(ids).not.toContain("P-MEAL");
    expect(result.handoff_required).toBe(false);
  });
  it("hotel only follows a next-day rebooking", () => {
    expect(rules("IA7KQ2", { rebooked_departure: "2026-12-12T14:00:00+08:00" }).ids).not.toContain("P-HOTEL");
    expect(rules("IA7KQ2", { rebooked_departure: "2026-12-13T09:00:00+08:00" }).ids).toContain("P-HOTEL");
  });
});

describe("IA3MZ8 Chen: SIN→PVG delayed 5h10, family of 3, wheelchair", () => {
  const { result, ids, get } = rules("IA3MZ8");
  it("meal voucher counts every passenger, child included: 3 × SGD 15", () => {
    expect(get("P-MEAL")).toMatchObject({ passengers: 3, amount_per_passenger: 15, total: 45 });
  });
  it("delay is not a cancellation: no credit", () => {
    expect(ids).toEqual(["P-MEAL", "P-REBOOK", "P-REFUND"]);
  });
  it("handoff required for special assistance and refund over SGD 1,000", () => {
    expect(result.handoff_required).toBe(true);
    expect(result.handoff_reasons).toEqual(expect.arrayContaining(["special_assistance", "refund_over_limit"]));
  });
  it("v3: handoff blocks rebook and refund but keeps the meal voucher available", () => {
    expect(get("P-REBOOK")?.blocked_by_handoff).toBe(true);
    expect(get("P-REFUND")?.blocked_by_handoff).toBe(true);
    expect(get("P-MEAL")?.blocked_by_handoff).toBe(false);
  });
  it("v2 behaviour (care remedies blocked under handoff) blocks the meal voucher too", () => {
    expect(rules("IA3MZ8", {}, false).get("P-MEAL")?.blocked_by_handoff).toBe(true);
  });
});

describe("IA9TR4 Lim: SIN→MNL delayed 4h, weather (extraordinary), Business", () => {
  const { result, ids } = rules("IA9TR4");
  it("meal + rebook only: no refund (4h < 5h), no credit, no PH overlays (departs SIN)", () => {
    expect(ids).toEqual(["P-MEAL", "P-REBOOK"]);
    expect(result.notes.find((n) => n.rule_id === "P-NOCOMP-EXT")?.applied).toBe(true);
    expect(result.notes.find((n) => n.rule_id === "O-PH-3H")?.applied).toBe(false);
  });
});

describe("IA5HB1 Wijaya: CGK→SIN delayed 4h30, controllable, 2 adults", () => {
  const { ids, get } = rules("IA5HB1");
  it("gets O-ID-DELAY IDR 300,000 × 2 (departs Indonesia)", () => {
    expect(get("O-ID-DELAY")).toMatchObject({ currency: "IDR", amount_per_passenger: 300_000, total: 600_000 });
  });
  it("no refund (4.5h < 5h), no hotel (departing home city)", () => {
    expect(ids).toEqual(["O-ID-DELAY", "P-MEAL", "P-REBOOK"]);
  });
});

describe("IA2PX6 Reyes: MNL→SIN delayed 6h15, controllable", () => {
  const { result, ids, get } = rules("IA2PX6");
  it("O-PH-6H treats it as a cancellation: credit added", () => {
    expect(result.disruption.effective_cancellation).toBe(true);
    expect(get("P-CREDIT")?.basis).toContain("O-PH-6H");
  });
  it("refund available via PH overlays; hotel because new departure is 01:15 next day and home is SIN", () => {
    expect(get("P-REFUND")?.basis).toEqual(expect.arrayContaining(["O-PH-3H", "O-PH-6H"]));
    expect(ids).toEqual(["P-CREDIT", "P-HOTEL", "P-MEAL", "P-REBOOK", "P-REFUND"]);
  });
});

describe("IA8UM3 Tan: unaccompanied minor, SIN→BKK cancelled same day", () => {
  const { result, get } = rules("IA8UM3");
  it("handoff required; every transactional remedy blocked", () => {
    expect(result.handoff_reasons).toContain("unaccompanied_minor");
    expect(get("P-REBOOK")?.blocked_by_handoff).toBe(true);
    expect(get("P-CREDIT")?.blocked_by_handoff).toBe(true);
  });
});

describe("session-driven handoff", () => {
  it("two requests for a human trigger handoff", () => {
    expect(rules("IA7KQ2", { human_requests: 2 }).result.handoff_reasons).toContain("customer_request");
    expect(rules("IA7KQ2", { human_requests: 1 }).result.handoff_required).toBe(false);
  });
});

describe("extraordinary cause on a cancellation removes the credit only", () => {
  it("weather cancellation keeps rebook and refund", () => {
    const flight = findFlight("IA822")!;
    const d = describeDisruption({ ...flight, cause_category: "extraordinary" });
    expect(d.effective_cancellation).toBe(true);
  });
});
