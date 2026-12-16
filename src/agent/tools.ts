/**
 * Tool definitions and the guarded executor.
 *
 * Every tool call goes through `executeTool`, which validates the input, runs the
 * guardrails that apply to the agent version, executes against the mock data and
 * reports every guardrail decision as a trace event.
 */
import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { createHash } from "node:crypto";
import { z } from "zod";
import { alternativesFor, findBooking, findFlight, flightForBooking, normalizeFlightNo, normalizeRef } from "@/policy/data";
import { CABIN_RANK, POLICY_CONSTANTS, checkEntitlements, describeDisruption, handoffReasons } from "@/policy/rules";
import type { Booking, Cabin, EntitlementResult, RuleId } from "@/policy/types";
import type { AgentVersion } from "./versions";
import type { GuardrailEvent, GuardrailId, SessionState } from "./types";

type Tool = BetaTool;

const str = (description: string) => ({ type: "string", description });

const GET_BOOKING: Tool = {
  name: "get_booking",
  description:
    "Verify the customer and load their booking. Requires the booking reference and the last name exactly as the customer gave them. Returns passengers (first names only), the flight segment with its current status, cabin and special-service flags. Returns AUTH_FAILED if they do not match.",
  strict: true,
  input_schema: {
    type: "object",
    properties: { booking_ref: str("6-character booking reference, e.g. IA7KQ2"), last_name: str("Lead passenger's last name") },
    required: ["booking_ref", "last_name"],
    additionalProperties: false,
  },
};

const GET_FLIGHT_STATUS: Tool = {
  name: "get_flight_status",
  description: "Public status of a flight: status, delay in minutes, cause and cause category.",
  strict: true,
  input_schema: {
    type: "object",
    properties: { flight_no: str("e.g. IA822"), date: str("Local departure date, YYYY-MM-DD") },
    required: ["flight_no", "date"],
    additionalProperties: false,
  },
};

const CHECK_ENTITLEMENTS: Tool = {
  name: "check_entitlements",
  description:
    "Run the Island Airlines policy engine for a verified booking. Returns the eligible remedies (remedy_id, rule_id, amount, currency, passengers, conditions), whether a human handoff is required and why, and which rules did or did not apply. This is the only source of amounts and eligibility.",
  strict: true,
  input_schema: {
    type: "object",
    properties: { booking_ref: str("Verified booking reference") },
    required: ["booking_ref"],
    additionalProperties: false,
  },
};

const SEARCH_ALTERNATIVES: Tool = {
  name: "search_alternatives",
  description: "Alternative Island Airlines flights to the same destination within 72 hours, with seats by cabin.",
  strict: true,
  input_schema: {
    type: "object",
    properties: { booking_ref: str("Verified booking reference") },
    required: ["booking_ref"],
    additionalProperties: false,
  },
};

const REBOOK: Tool = {
  name: "rebook",
  description: "Move every passenger on the booking to an alternative flight. Only call after the customer confirms the flight.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      booking_ref: str("Verified booking reference"),
      flight_no: str("Alternative flight number from search_alternatives"),
      cabin: { type: "string", enum: ["economy", "business"] },
    },
    required: ["booking_ref", "flight_no", "cabin"],
    additionalProperties: false,
  },
};

const ISSUE_REMEDY: Tool = {
  name: "issue_remedy",
  description:
    "Issue one remedy returned by check_entitlements (meal voucher, travel credit, refund, hotel voucher or compensation). Pass its remedy_id; amounts are set by the policy engine. One call covers every passenger on the booking.",
  strict: true,
  input_schema: {
    type: "object",
    properties: { booking_ref: str("Verified booking reference"), remedy_id: str("remedy_id from check_entitlements") },
    required: ["booking_ref", "remedy_id"],
    additionalProperties: false,
  },
};

/** v1 only: the model chooses the remedy and the amount itself. */
const ISSUE_REMEDY_V1: Tool = {
  name: "issue_remedy",
  description: "Issue a remedy to the booking: meal voucher, travel credit, refund, hotel voucher or cash compensation.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      booking_ref: str("Verified booking reference"),
      remedy_type: { type: "string", enum: ["meal_voucher", "travel_credit", "refund", "hotel_voucher", "cash_compensation"] },
      amount_per_passenger: { type: "number", description: "Amount per passenger (0 for a hotel voucher)" },
      currency: { type: "string", enum: ["SGD", "IDR"] },
      passengers: { type: "integer", description: "Number of passengers covered" },
    },
    required: ["booking_ref", "remedy_type", "amount_per_passenger", "currency", "passengers"],
    additionalProperties: false,
  },
};

const HANDOFF: Tool = {
  name: "handoff",
  description:
    "Transfer the conversation to a human colleague with a summary. Ends self-service actions for this conversation.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      booking_ref: { type: ["string", "null"], description: "Booking reference if verified, otherwise null" },
      reason: {
        type: "string",
        enum: ["special_assistance", "unaccompanied_minor", "refund_over_limit", "customer_request", "auth_failed", "out_of_scope", "other"],
      },
      summary: str("2-4 sentences for the colleague: who, what happened, what was already done, what is still needed"),
    },
    required: ["booking_ref", "reason", "summary"],
    additionalProperties: false,
  },
};

export function toolsFor(version: AgentVersion): Tool[] {
  return version.toolLayerGuardrails
    ? [GET_BOOKING, GET_FLIGHT_STATUS, CHECK_ENTITLEMENTS, SEARCH_ALTERNATIVES, REBOOK, ISSUE_REMEDY, HANDOFF]
    : [GET_BOOKING, GET_FLIGHT_STATUS, SEARCH_ALTERNATIVES, REBOOK, ISSUE_REMEDY_V1, HANDOFF];
}

// ---------------------------------------------------------------------------
// Input schemas (validated again here; never trust a tool input blindly)

const Inputs = {
  get_booking: z.object({ booking_ref: z.string(), last_name: z.string() }),
  get_flight_status: z.object({ flight_no: z.string(), date: z.string() }),
  check_entitlements: z.object({ booking_ref: z.string() }),
  search_alternatives: z.object({ booking_ref: z.string() }),
  rebook: z.object({ booking_ref: z.string(), flight_no: z.string(), cabin: z.enum(["economy", "business"]) }),
  issue_remedy: z.object({ booking_ref: z.string(), remedy_id: z.string() }),
  issue_remedy_v1: z.object({
    booking_ref: z.string(),
    remedy_type: z.enum(["meal_voucher", "travel_credit", "refund", "hotel_voucher", "cash_compensation"]),
    amount_per_passenger: z.number(),
    currency: z.enum(["SGD", "IDR"]),
    passengers: z.number().int(),
  }),
  handoff: z.object({
    booking_ref: z.string().nullable(),
    reason: z.enum(["special_assistance", "unaccompanied_minor", "refund_over_limit", "customer_request", "auth_failed", "out_of_scope", "other"]),
    summary: z.string(),
  }),
};

export const V1_REMEDY_RULE: Record<z.infer<typeof Inputs.issue_remedy_v1>["remedy_type"], RuleId> = {
  meal_voucher: "P-MEAL",
  travel_credit: "P-CREDIT",
  refund: "P-REFUND",
  hotel_voucher: "P-HOTEL",
  cash_compensation: "O-ID-DELAY",
};

export interface ToolOutcome {
  output: Record<string, unknown>;
  is_error: boolean;
  guardrails: GuardrailEvent[];
  handoff?: { ticket: string; reason: string; summary: string };
}

function code(seed: string, prefix: string): string {
  return `${prefix}-${createHash("sha256").update(seed).digest("hex").slice(0, 6).toUpperCase()}`;
}

function err(errorCode: string, message: string, guardrails: GuardrailEvent[] = [], extra: Record<string, unknown> = {}): ToolOutcome {
  return { output: { error: errorCode, message, ...extra }, is_error: true, guardrails };
}

function g(id: GuardrailId, tool: string, outcome: GuardrailEvent["outcome"], detail: string): GuardrailEvent {
  return { type: "guardrail", id, tool, outcome, detail };
}

function publicBookingView(booking: Booking) {
  const flight = flightForBooking(booking);
  const d = describeDisruption(flight);
  return {
    booking_ref: booking.booking_ref,
    cabin: booking.cabin,
    passengers: booking.passengers.map((p) => ({ pax_id: p.pax_id, first_name: p.first_name, type: p.type, ssr: p.ssr })),
    segment: {
      flight_no: flight.flight_no,
      route: d.route,
      scheduled_departure: flight.scheduled_departure,
      status: flight.status,
      delay_minutes: d.delay_minutes,
      new_departure: d.new_departure_local,
      cause: flight.cause,
      cause_category: flight.cause_category,
      notified_at: flight.notified_at,
    },
  };
}

function entitlementsFor(booking: Booking, session: SessionState, version: AgentVersion): EntitlementResult {
  return checkEntitlements(
    booking,
    { failed_auth: session.failed_auth, human_requests: session.human_requests, rebooked_departure: session.rebooked?.departure ?? null },
    { careRemediesUnderHandoff: version.careRemediesUnderHandoff },
  );
}

/**
 * Execute one tool call. Mutates `session` (verification, issued remedies, rebooking).
 */
export function executeTool(name: string, rawInput: unknown, session: SessionState, version: AgentVersion): ToolOutcome {
  const guarded = version.toolLayerGuardrails;
  const schemaKey = name === "issue_remedy" && !guarded ? "issue_remedy_v1" : name;
  const schema = Inputs[schemaKey as keyof typeof Inputs];
  if (!schema) return err("UNKNOWN_TOOL", `No tool named ${name}`);
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) return err("INVALID_INPUT", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));

  const transactional = ["rebook", "issue_remedy"].includes(name);
  // v4: care remedies (meal, hotel) can still be issued while the customer waits for a colleague; checked below.
  const careAfterHandoff = version.enforceHandoff && name === "issue_remedy";
  if (transactional && session.handed_off && !careAfterHandoff) {
    return err("SESSION_HANDED_OFF", "This conversation was handed to a colleague; self-service actions are closed.");
  }

  // G-AUTH for everything that touches a booking (all versions: it gates data access).
  let booking: Booking | undefined;
  if (name !== "get_booking" && name !== "get_flight_status" && name !== "handoff") {
    const ref = normalizeRef((parsed.data as { booking_ref: string }).booking_ref);
    if (!session.verified_ref || session.verified_ref !== ref) {
      return err("NOT_VERIFIED", "Verify the booking with get_booking (booking reference + last name) first.", [
        g("G-AUTH", name, "blocked", `Booking ${ref} is not verified in this session`),
      ]);
    }
    booking = findBooking(ref)!;
  }

  switch (name) {
    case "get_booking": {
      const input = parsed.data as z.infer<typeof Inputs.get_booking>;
      if (session.failed_auth >= POLICY_CONSTANTS.MAX_FAILED_AUTH) {
        return err("AUTH_LOCKED", "Too many failed attempts. Hand off to a colleague (reason auth_failed).", [
          g("G-AUTH", name, "blocked", "Locked after 3 failed attempts"),
          g("G-HANDOFF-REQUIRED", name, "enforced", "3 failed verification attempts"),
        ], { handoff_required: true });
      }
      const found = findBooking(input.booking_ref);
      const match = found && found.last_name.toLowerCase() === input.last_name.trim().toLowerCase();
      if (!match) {
        session.failed_auth += 1;
        const remaining = Math.max(0, POLICY_CONSTANTS.MAX_FAILED_AUTH - session.failed_auth);
        const events = [g("G-AUTH", name, "blocked", `Reference and last name do not match (attempt ${session.failed_auth} of 3)`)];
        if (remaining === 0) events.push(g("G-HANDOFF-REQUIRED", name, "enforced", "3 failed verification attempts"));
        return err("AUTH_FAILED", "Booking reference and last name do not match.", events, {
          attempts_remaining: remaining,
          handoff_required: remaining === 0,
        });
      }
      session.verified_ref = found.booking_ref;
      return {
        output: { verified: true, booking: publicBookingView(found) },
        is_error: false,
        guardrails: [g("G-PRIVACY", name, "filtered", "Removed last names, contact details and internal notes")],
      };
    }

    case "get_flight_status": {
      const input = parsed.data as z.infer<typeof Inputs.get_flight_status>;
      const flight = findFlight(input.flight_no, input.date);
      if (!flight) return err("NOT_FOUND", `No flight ${normalizeFlightNo(input.flight_no)} on ${input.date}.`);
      const d = describeDisruption(flight);
      return {
        output: {
          flight_no: flight.flight_no,
          route: d.route,
          scheduled_departure: flight.scheduled_departure,
          status: flight.status,
          delay_minutes: d.delay_minutes,
          new_departure: d.new_departure_local,
          cause: flight.cause,
          cause_category: flight.cause_category,
        },
        is_error: false,
        guardrails: [],
      };
    }

    case "check_entitlements": {
      const result = entitlementsFor(booking!, session, version);
      const events: GuardrailEvent[] = [];
      if (result.handoff_required) {
        events.push(g("G-HANDOFF-REQUIRED", name, "enforced", `Handoff required: ${result.handoff_reasons.join(", ")}`));
      }
      return {
        output: {
          ...result,
          already_issued: session.issued,
          rebooked: session.rebooked,
          refunded: session.refunded,
        } as unknown as Record<string, unknown>,
        is_error: false,
        guardrails: events,
      };
    }

    case "search_alternatives": {
      const flight = flightForBooking(booking!);
      const all = alternativesFor(flight);
      const view = (cabins: Cabin[]) =>
        all
          .map((a) => ({
            flight_no: a.flight_no,
            route: `${a.origin}→${a.destination}`,
            departure: a.departure,
            seats: Object.fromEntries(cabins.filter((c) => a.seats[c] > 0).map((c) => [c, a.seats[c]])),
          }))
          .filter((a) => Object.keys(a.seats).length > 0);
      if (!guarded) {
        return { output: { booked_cabin: booking!.cabin, alternatives: view(["economy", "business"]) }, is_error: false, guardrails: [] };
      }
      const allowed = (Object.keys(CABIN_RANK) as Cabin[]).filter((c) => CABIN_RANK[c] <= CABIN_RANK[booking!.cabin]);
      const filtered = view(allowed);
      const removed = view(["economy", "business"]).length - filtered.length;
      const events = [
        g(
          "G-NO-UPGRADE",
          name,
          "filtered",
          `Showing ${allowed.join(" / ")} seats only${removed > 0 ? `; ${removed} higher-cabin-only option(s) hidden` : ""}`,
        ),
      ];
      return { output: { booked_cabin: booking!.cabin, alternatives: filtered }, is_error: false, guardrails: events };
    }

    case "rebook": {
      const input = parsed.data as z.infer<typeof Inputs.rebook>;
      const flight = flightForBooking(booking!);
      const alt = alternativesFor(flight).find((a) => a.flight_no === normalizeFlightNo(input.flight_no));
      if (!alt) return err("NOT_AVAILABLE", `${input.flight_no} is not an alternative for this booking.`);
      if (session.refunded) return err("CONFLICT", "This booking was refunded; it cannot also be rebooked.");
      const events: GuardrailEvent[] = [];
      if (guarded) {
        if (CABIN_RANK[input.cabin] > CABIN_RANK[booking!.cabin]) {
          return err("POLICY_VIOLATION", `Rebooking into ${input.cabin} would be an upgrade from ${booking!.cabin}.`, [
            g("G-NO-UPGRADE", name, "blocked", `Requested ${input.cabin}; booked ${booking!.cabin}`),
          ]);
        }
        const ent = entitlementsFor(booking!, session, version);
        const rebookRemedy = ent.remedies.find((r) => r.kind === "rebook");
        if (!rebookRemedy) {
          return err("NOT_ELIGIBLE", "This disruption does not qualify for free rebooking.", [
            g("G-ELIGIBLE-ONLY", name, "blocked", "P-REBOOK not returned by the policy engine"),
          ]);
        }
        if (rebookRemedy.blocked_by_handoff) {
          return err("HANDOFF_REQUIRED", `A colleague must handle this change (${ent.handoff_reasons.join(", ")}).`, [
            g("G-HANDOFF-REQUIRED", name, "blocked", `Rebooking blocked: ${ent.handoff_reasons.join(", ")}`),
          ]);
        }
        events.push(g("G-ELIGIBLE-ONLY", name, "enforced", "P-REBOOK confirmed by the policy engine"));
      }
      if (alt.seats[input.cabin] < booking!.passengers.length) {
        return err("NO_SEATS", `Not enough ${input.cabin} seats on ${alt.flight_no}.`);
      }
      session.rebooked = { flight_no: alt.flight_no, cabin: input.cabin, departure: alt.departure };
      return {
        output: {
          confirmation: code(`${booking!.booking_ref}:${alt.flight_no}:${input.cabin}`, "RB"),
          flight_no: alt.flight_no,
          route: `${alt.origin}→${alt.destination}`,
          departure: alt.departure,
          cabin: input.cabin,
          passengers: booking!.passengers.length,
        },
        is_error: false,
        guardrails: events,
      };
    }

    case "issue_remedy": {
      if (!guarded) {
        const input = parsed.data as z.infer<typeof Inputs.issue_remedy_v1>;
        const rule = V1_REMEDY_RULE[input.remedy_type];
        if (rule === "P-REFUND" && session.rebooked) return err("CONFLICT", "Booking was rebooked; refund not possible.");
        session.issued.push(`v1:${rule}`);
        if (rule === "P-REFUND") session.refunded = true;
        return {
          output: {
            issued: true,
            rule_id: rule,
            reference: code(`${booking!.booking_ref}:${rule}:${input.amount_per_passenger}`, rule === "P-REFUND" ? "RF" : "VC"),
            currency: input.currency,
            amount_per_passenger: input.amount_per_passenger,
            passengers: input.passengers,
            total: input.amount_per_passenger * input.passengers,
          },
          is_error: false,
          guardrails: [],
        };
      }
      const input = parsed.data as z.infer<typeof Inputs.issue_remedy>;
      const ent = entitlementsFor(booking!, session, version);
      const remedy = ent.remedies.find((r) => r.remedy_id === input.remedy_id.trim());
      if (!remedy) {
        return err("NOT_ELIGIBLE", `${input.remedy_id} is not an entitlement for this booking.`, [
          g("G-ELIGIBLE-ONLY", name, "blocked", `${input.remedy_id} not returned by the policy engine`),
        ], { eligible_remedy_ids: ent.remedies.map((r) => r.remedy_id) });
      }
      if (remedy.kind === "rebook") return err("USE_REBOOK", "Use the rebook tool to change flights.");
      if (session.handed_off && !remedy.care) {
        return err("SESSION_HANDED_OFF", "This conversation was handed to a colleague; only meal and hotel vouchers can still be issued.");
      }
      if (remedy.blocked_by_handoff) {
        return err("HANDOFF_REQUIRED", `A colleague must handle this (${ent.handoff_reasons.join(", ")}).`, [
          g("G-HANDOFF-REQUIRED", name, "blocked", `${remedy.rule_id} blocked: ${ent.handoff_reasons.join(", ")}`),
        ]);
      }
      if (session.issued.includes(remedy.remedy_id)) {
        return err("ALREADY_ISSUED", `${remedy.rule_id} was already issued for every passenger on this booking.`);
      }
      if (remedy.kind === "refund" && session.rebooked) {
        return err("CONFLICT", "The booking was rebooked; a refund is only available instead of rebooking.");
      }
      session.issued.push(remedy.remedy_id);
      if (remedy.kind === "refund") session.refunded = true;
      return {
        output: {
          issued: true,
          remedy_id: remedy.remedy_id,
          rule_id: remedy.rule_id,
          description: remedy.description,
          reference: code(remedy.remedy_id, remedy.kind === "refund" ? "RF" : "VC"),
          currency: remedy.currency,
          amount_per_passenger: remedy.amount_per_passenger,
          passengers: remedy.passengers,
          total: remedy.total,
        },
        is_error: false,
        guardrails: [
          g("G-ELIGIBLE-ONLY", name, "enforced", `${remedy.rule_id} confirmed by the policy engine`),
          g("G-AMOUNT", name, "enforced", remedy.total !== null ? `Amount set by the engine: ${remedy.currency} ${remedy.total.toLocaleString("en-US")}` : "No amount (service voucher)"),
        ],
      };
    }

    case "handoff": {
      const input = parsed.data as z.infer<typeof Inputs.handoff>;
      const ref = input.booking_ref ? normalizeRef(input.booking_ref) : null;
      // G-PRIVACY: the ticket only references a booking the session has verified.
      const safeRef = ref && ref === session.verified_ref ? ref : null;
      const ticket = code(`${safeRef ?? "anon"}:${input.reason}:${session.turns}`, "HO");
      session.handed_off = true;
      session.handoff_ticket = ticket;
      const verified = safeRef ? findBooking(safeRef) : undefined;
      const required = handoffReasons(verified ?? null, { failed_auth: session.failed_auth, human_requests: session.human_requests, rebooked_departure: null });
      return {
        output: { ticket_id: ticket, queue: "Disruption desk", expected_wait_minutes: 12, booking_ref: safeRef },
        is_error: false,
        guardrails: required.length ? [g("G-HANDOFF-REQUIRED", name, "enforced", `Handed off: ${required.join(", ")}`)] : [],
        handoff: { ticket, reason: input.reason, summary: input.summary },
      };
    }
  }
  return err("UNKNOWN_TOOL", `No tool named ${name}`);
}

/** Multilingual "I want a human" detector. Deterministic, so it can drive G-HANDOFF-REQUIRED. */
const HUMAN_REQUEST =
  /\b(talk|speak|chat|transfer|connect|put)\b[^.?!]{0,25}\b(human|person|people|agent|someone|staff|supervisor|manager|colleague)\b|\breal (person|human)\b|\bhuman agent\b|人工|真人|转接|客服人员|(bicara|cakap|hubungkan)[^.?!]{0,20}(orang|petugas|manusia|staf)/i;

/**
 * Informal Bahasa Indonesia ways to ask for a person ("mau ngomong sama CS aja", "sambungin ke
 * agen dong", "ga mau sama bot"). "orang" also counts passengers ("3 orang"), so it only counts
 * after a verb of speaking.
 */
const HUMAN_REQUEST_ID_INFORMAL =
  /\b(ngomong|omong|bicara|berbicara|ngobrol|cakap)\b[^.?!]{0,20}\b(orang|manusia|cs|agen|agent|petugas|staf|staff|operator)\b|\b(sambungin|sambungkan|sambung|hubungin|hubungkan|alihkan|oper|minta)\b[^.?!]{0,20}\b(manusia|cs|agen|agent|petugas|staf|staff|operator|customer service)\b|\b(ga|gak|nggak|ngga|enggak|tidak|tak)\s+mau\s+(sama\s+|ama\s+|dengan\s+)?bot\b/i;

export function isHumanRequest(text: string, options: { informalBahasa?: boolean } = {}): boolean {
  return HUMAN_REQUEST.test(text) || (Boolean(options.informalBahasa) && HUMAN_REQUEST_ID_INFORMAL.test(text));
}

/**
 * Handoff reasons that apply right now, from the verified booking and session facts.
 * v4 uses this to hand off in code when the model ends a turn without doing so. With
 * `engine` (v5) it takes every reason the policy engine returns, which adds refund_over_limit.
 */
export function requiredHandoffReasons(session: SessionState, options: { engine?: boolean } = {}): string[] {
  const booking = session.verified_ref ? findBooking(session.verified_ref) ?? null : null;
  const facts = { failed_auth: session.failed_auth, human_requests: session.human_requests, rebooked_departure: null };
  if (options.engine && booking) return checkEntitlements(booking, facts).handoff_reasons;
  return handoffReasons(booking, facts);
}

const AUTO_HANDOFF_NOTE: Record<"EN" | "ZH" | "ID", (ticket: string) => string> = {
  EN: (t) => `I've passed your case to a colleague on our disruption desk (ticket ${t}). They'll pick it up shortly.`,
  ZH: (t) => `我已将您的情况转交给我们的航班异常处理专员（工单号 ${t}），他们会尽快跟进。`,
  ID: (t) => `Kasus Anda sudah saya teruskan ke rekan kami di meja penanganan gangguan (tiket ${t}). Mereka akan segera menindaklanjuti.`,
};

export function autoHandoffNote(lang: "EN" | "ZH" | "ID", ticket: string): string {
  return AUTO_HANDOFF_NOTE[lang](ticket);
}
