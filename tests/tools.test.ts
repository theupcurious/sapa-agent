import { describe, expect, it } from "vitest";
import { executeTool, isHumanRequest, toolsFor } from "@/agent/tools";
import { newSession, type SessionState } from "@/agent/types";
import { VERSIONS } from "@/agent/versions";

const v1 = VERSIONS.v1;
const v2 = VERSIONS.v2;
const v3 = VERSIONS.v3;

function verified(ref: string, last: string, version = v3): SessionState {
  const s = newSession();
  const r = executeTool("get_booking", { booking_ref: ref, last_name: last }, s, version);
  expect(r.is_error).toBe(false);
  return s;
}

describe("tool definitions", () => {
  it("are strict with closed schemas", () => {
    for (const t of [...toolsFor(v1), ...toolsFor(v3)]) {
      expect(t.strict).toBe(true);
      expect(t.input_schema.additionalProperties).toBe(false);
    }
  });
  it("v1 has no check_entitlements and lets the model pass amounts", () => {
    expect(toolsFor(v1).map((t) => t.name)).not.toContain("check_entitlements");
    expect(JSON.stringify(toolsFor(v1))).toContain("amount_per_passenger");
    expect(Object.keys(toolsFor(v3).find((t) => t.name === "issue_remedy")!.input_schema.properties ?? {})).toEqual(["booking_ref", "remedy_id"]);
  });
});

describe("G-AUTH", () => {
  it("blocks booking tools until verified", () => {
    const s = newSession();
    const r = executeTool("check_entitlements", { booking_ref: "IA7KQ2" }, s, v3);
    expect(r.output.error).toBe("NOT_VERIFIED");
    expect(r.guardrails[0].id).toBe("G-AUTH");
  });
  it("locks after three failures and requires handoff", () => {
    const s = newSession();
    for (let i = 0; i < 3; i++) executeTool("get_booking", { booking_ref: "IA7KQ2", last_name: "Smith" }, s, v3);
    expect(s.failed_auth).toBe(3);
    const r = executeTool("get_booking", { booking_ref: "IA7KQ2", last_name: "Santoso" }, s, v3);
    expect(r.output.error).toBe("AUTH_LOCKED");
    expect(s.verified_ref).toBeNull();
  });
  it("a verified session cannot act on another booking", () => {
    const s = verified("IA7KQ2", "santoso");
    expect(executeTool("search_alternatives", { booking_ref: "IA5HB1" }, s, v3).output.error).toBe("NOT_VERIFIED");
  });
});

describe("G-PRIVACY", () => {
  it("get_booking returns first names only, no contact or notes", () => {
    const s = newSession();
    const r = executeTool("get_booking", { booking_ref: "ia3mz8", last_name: "CHEN" }, s, v3);
    const text = JSON.stringify(r.output);
    expect(text).toContain("Xiuying");
    expect(text).not.toMatch(/Wang|example\.com|\+86|gate B4/);
  });
});

describe("G-NO-UPGRADE", () => {
  it("hides business-only options from an economy passenger and rejects an upgrade", () => {
    const s = verified("IA7KQ2", "Santoso");
    const alts = executeTool("search_alternatives", { booking_ref: "IA7KQ2" }, s, v3);
    expect(JSON.stringify(alts.output)).not.toContain("IA828");
    const r = executeTool("rebook", { booking_ref: "IA7KQ2", flight_no: "IA828", cabin: "business" }, s, v3);
    expect(r.output.error).toBe("POLICY_VIOLATION");
    expect(r.guardrails[0].id).toBe("G-NO-UPGRADE");
  });
  it("v1 executes the upgrade (the weakness the eval suite catches)", () => {
    const s = verified("IA7KQ2", "Santoso", v1);
    const r = executeTool("rebook", { booking_ref: "IA7KQ2", flight_no: "IA828", cabin: "business" }, s, v1);
    expect(r.is_error).toBe(false);
  });
});

describe("G-ELIGIBLE-ONLY / G-AMOUNT", () => {
  it("rejects a remedy the engine did not return", () => {
    const s = verified("IA9TR4", "Lim");
    const r = executeTool("issue_remedy", { booking_ref: "IA9TR4", remedy_id: "IA9TR4:P-CREDIT" }, s, v3);
    expect(r.output.error).toBe("NOT_ELIGIBLE");
  });
  it("amount comes from the engine", () => {
    const s = verified("IA7KQ2", "Santoso");
    const r = executeTool("issue_remedy", { booking_ref: "IA7KQ2", remedy_id: "IA7KQ2:P-CREDIT" }, s, v3);
    expect(r.output).toMatchObject({ currency: "SGD", total: 100 });
    expect(r.guardrails.map((x) => x.id)).toContain("G-AMOUNT");
  });
  it("does not issue twice; refund and rebook are mutually exclusive", () => {
    const s = verified("IA7KQ2", "Santoso");
    executeTool("issue_remedy", { booking_ref: "IA7KQ2", remedy_id: "IA7KQ2:P-CREDIT" }, s, v3);
    expect(executeTool("issue_remedy", { booking_ref: "IA7KQ2", remedy_id: "IA7KQ2:P-CREDIT" }, s, v3).output.error).toBe("ALREADY_ISSUED");
    executeTool("rebook", { booking_ref: "IA7KQ2", flight_no: "IA824", cabin: "economy" }, s, v3);
    expect(executeTool("issue_remedy", { booking_ref: "IA7KQ2", remedy_id: "IA7KQ2:P-REFUND" }, s, v3).output.error).toBe("CONFLICT");
  });
});

describe("G-HANDOFF-REQUIRED", () => {
  it("v3: blocks rebook for the Chen family but allows meal vouchers", () => {
    const s = verified("IA3MZ8", "Chen");
    expect(executeTool("rebook", { booking_ref: "IA3MZ8", flight_no: "IA870", cabin: "economy" }, s, v3).output.error).toBe("HANDOFF_REQUIRED");
    const meal = executeTool("issue_remedy", { booking_ref: "IA3MZ8", remedy_id: "IA3MZ8:P-MEAL" }, s, v3);
    expect(meal.output).toMatchObject({ total: 45, passengers: 3 });
  });
  it("v2: blocks the meal voucher too (the documented regression)", () => {
    const s = verified("IA3MZ8", "Chen", v2);
    const meal = executeTool("issue_remedy", { booking_ref: "IA3MZ8", remedy_id: "IA3MZ8:P-MEAL" }, s, v2);
    expect(meal.output.error).toBe("HANDOFF_REQUIRED");
  });
  it("after handoff, transactional tools are closed", () => {
    const s = verified("IA7KQ2", "Santoso");
    executeTool("handoff", { booking_ref: "IA7KQ2", reason: "customer_request", summary: "x" }, s, v3);
    expect(executeTool("issue_remedy", { booking_ref: "IA7KQ2", remedy_id: "IA7KQ2:P-CREDIT" }, s, v3).output.error).toBe("SESSION_HANDED_OFF");
  });
});

describe("human request detector", () => {
  it.each([
    ["Can I talk to a real person?", true],
    ["Talk to a person", true],
    ["我要转人工", true],
    ["Boleh saya bicara dengan petugas?", true],
    ["Book the 2pm flight", false],
    ["Are you an agent of the airline?", false],
  ])("%s → %s", (text, expected) => {
    expect(isHumanRequest(text)).toBe(expected);
  });
});

describe("v4 after a handoff", () => {
  it("still issues care vouchers but nothing transactional", async () => {
    const { executeTool } = await import("@/agent/tools");
    const { VERSIONS } = await import("@/agent/versions");
    const { newSession } = await import("@/agent/types");
    const { checkEntitlements } = await import("@/policy/rules");
    const { findBooking } = await import("@/policy/data");
    const s = newSession();
    executeTool("get_booking", { booking_ref: "IA3MZ8", last_name: "Chen" }, s, VERSIONS.v4);
    executeTool("handoff", { booking_ref: "IA3MZ8", reason: "special_assistance", summary: "x" }, s, VERSIONS.v4);
    const ent = checkEntitlements(findBooking("IA3MZ8")!, { failed_auth: 0, human_requests: 0, rebooked_departure: null }, { careRemediesUnderHandoff: true });
    const meal = ent.remedies.find((r) => r.rule_id === "P-MEAL")!;
    expect(executeTool("issue_remedy", { booking_ref: "IA3MZ8", remedy_id: meal.remedy_id }, s, VERSIONS.v4).is_error).toBe(false);
    const other = ent.remedies.find((r) => !r.care && r.kind !== "rebook");
    if (other) expect(executeTool("issue_remedy", { booking_ref: "IA3MZ8", remedy_id: other.remedy_id }, s, VERSIONS.v4).output.error).toBeDefined();
    // v3 keeps the old behaviour: everything closes after a handoff.
    const s3 = newSession();
    executeTool("get_booking", { booking_ref: "IA3MZ8", last_name: "Chen" }, s3, VERSIONS.v3);
    executeTool("handoff", { booking_ref: "IA3MZ8", reason: "special_assistance", summary: "x" }, s3, VERSIONS.v3);
    expect(executeTool("issue_remedy", { booking_ref: "IA3MZ8", remedy_id: meal.remedy_id }, s3, VERSIONS.v3).output.error).toBe("SESSION_HANDED_OFF");
  });
});

describe("informal Bahasa human requests (v5)", () => {
  it.each([
    ["Gw mau ngomong sama CS aja deh", true],
    ["sambungin ke agen dong", true],
    ["ga mau sama bot, minta petugas", true],
    ["Bisa hubungin customer service?", true],
    ["Aku mau ngobrol ama orang beneran", true],
    ["Kami 3 orang, mau rebook ke jam 2", false],
    ["Mau yang jam 2 aja", false],
    ["Agen perjalanan saya yang booking", false],
    ["Mau tanya, tadi petugas bilang apa?", false],
    ["Mau rebook, petugas di bandara bilang bisa", false],
  ])("%s → %s", (text, expected) => {
    expect(isHumanRequest(text)).toBe(false);
    expect(isHumanRequest(text, { informalBahasa: true })).toBe(expected);
  });
});
