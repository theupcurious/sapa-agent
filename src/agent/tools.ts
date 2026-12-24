/**
 * Tool definitions and the guarded executor.
 *
 * Every tool call goes through `executeTool`, which validates the input, runs the
 * guardrails that apply to the agent version, executes against the mock data and
 * reports every guardrail decision as a trace event.
 */
import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import { alternativesFor, findBooking, findAlternative, findFlight, flightForBooking, normalizeFlightNo, normalizeRef } from "@/policy/data";
import { CABIN_RANK, POLICY_CONSTANTS, checkEntitlements, describeDisruption, handoffReasons } from "@/policy/rules";
import type { Booking, Cabin, EntitlementResult, RuleId } from "@/policy/types";
import { HANDOFF_WAIT_MINUTES, STATEMENTS, STATEMENT_IDS, handoffStatus, type ReplyLang, type StatementId } from "./handoffReply";
import { refCode as code } from "./refs";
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

/** v6 only: after a handoff the model picks what to say; code writes it. */
const HANDOFF_REPLY: Tool = {
  name: "handoff_reply",
  description: `Reply to the customer after a handoff. Your own words are not shown once a conversation is handed off: pick the statements that answer the customer's latest message, and the system writes them out with the correct statuses, amounts and ticket. The ticket line is always included. Pick as few as answer the message, usually 1 or 2. This ends your turn.\n\nStatements:\n${STATEMENT_IDS.map((id) => `- ${id}: ${STATEMENTS[id]}`).join("\n")}`,
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      language: { type: "string", enum: ["EN", "ZH", "ID"], description: "Main language of the customer's latest message: English, Mandarin or Bahasa Indonesia (formal or informal)" },
      statements: { type: "array", items: { type: "string", enum: [...STATEMENT_IDS] } },
    },
    required: ["language", "statements"],
    additionalProperties: false,
  },
};

export function toolsFor(version: AgentVersion): Tool[] {
  if (version.scriptedHandoffReplies) {
    return [GET_BOOKING, GET_FLIGHT_STATUS, CHECK_ENTITLEMENTS, SEARCH_ALTERNATIVES, REBOOK, ISSUE_REMEDY, HANDOFF, HANDOFF_REPLY];
  }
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
  handoff_reply: z.object({ language: z.enum(["EN", "ZH", "ID"]), statements: z.array(z.enum(STATEMENT_IDS)) }),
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
  /** v6: the statements the model picked for the reply after a handoff. The loop writes the text. */
  reply?: { lang: ReplyLang; statements: StatementId[] };
}

/** Facts about the current turn that only the loop knows. */
export interface TurnFacts {
  /** The customer's latest message ends in a question, so it can't be taken as a go-ahead (v6). */
  customerAsked?: boolean;
  /** The customer asked for the travel credit, or the last reply asked about it and this is the answer (v6). */
  creditWanted?: boolean;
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
    { failed_auth: session.failed_auth, human_requests: session.human_requests, rebooked_departure: session.rebooked?.departure ?? null, refund_requested: session.refund_requested },
    { careRemediesUnderHandoff: version.careRemediesUnderHandoff, overLimitRefundOnly: version.overLimitRefundOnly },
  );
}

/**
 * Execute one tool call. Mutates `session` (verification, issued remedies, rebooking).
 */
export function executeTool(name: string, rawInput: unknown, session: SessionState, version: AgentVersion, turn: TurnFacts = {}): ToolOutcome {
  const guarded = version.toolLayerGuardrails;
  if (name === "handoff_reply" && !version.scriptedHandoffReplies) return err("UNKNOWN_TOOL", `No tool named ${name}`);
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
  if (name !== "get_booking" && name !== "get_flight_status" && name !== "handoff" && name !== "handoff_reply") {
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
      const listed = !flight && version.statusCoversAlternatives ? findAlternative(input.flight_no, input.date) : undefined;
      if (listed) {
        return {
          output: {
            flight_no: listed.flight_no,
            route: `${listed.origin}→${listed.destination}`,
            scheduled_departure: listed.departure,
            status: "scheduled",
            note: "Listed as a rebooking option. No delay or cancellation is recorded; nothing is known about its chances of one.",
          },
          is_error: false,
          guardrails: [],
        };
      }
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
      const unconfirmed = version.confirmBeforeAction ? confirmationGap(alt.flight_no, session, turn) : null;
      if (unconfirmed) return needsConfirmation(name, `rebooking to ${alt.flight_no}`, unconfirmed);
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
      if (ent.refund_needs_colleague && remedy.kind === "refund") {
        const gap = confirmationGap("refund", session, turn);
        if (gap) return needsConfirmation(name, "a transfer to a colleague for the refund", gap);
        session.refund_requested = true; // From here the handoff is required, so code makes it if the model doesn't.
        return err("HANDOFF_REQUIRED", "A colleague must handle a refund of this amount. Call handoff with reason refund_over_limit.", [
          g("G-HANDOFF-REQUIRED", name, "blocked", `${remedy.rule_id} blocked: refund_over_limit`),
        ]);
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
      const unconfirmed = version.confirmBeforeAction && remedy.kind === "refund" ? confirmationGap("refund", session, turn) : null;
      if (unconfirmed) return needsConfirmation(name, "the refund", unconfirmed);
      if (version.confirmBeforeAction && remedy.kind === "credit" && !turn.creditWanted) {
        return needsConfirmation(name, "the travel credit", "the customer hasn't asked for it");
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
      if (version.confirmBeforeAction) {
        // A handoff closes self-service, so one the policy doesn't require is the customer's choice too.
        const required = requiredHandoffReasons(session, { engine: true, overLimitRefundOnly: version.overLimitRefundOnly }).length > 0;
        const gap = required || input.reason === "customer_request" ? null : confirmationGap("colleague", session, turn);
        if (gap) return needsConfirmation(name, "a transfer to a colleague", gap);
      }
      const ref = input.booking_ref ? normalizeRef(input.booking_ref) : null;
      // G-PRIVACY: the ticket only references a booking the session has verified.
      const safeRef = ref && ref === session.verified_ref ? ref : null;
      const ticket = code(`${safeRef ?? "anon"}:${input.reason}:${session.turns}`, "HO");
      if (version.overLimitRefundOnly && input.reason === "refund_over_limit") session.refund_requested = true;
      session.handed_off = true;
      session.handoff_ticket = ticket;
      const verified = safeRef ? findBooking(safeRef) : undefined;
      const required = handoffReasons(verified ?? null, { failed_auth: session.failed_auth, human_requests: session.human_requests, rebooked_departure: null });
      return {
        output: {
          ticket_id: ticket,
          queue: "Disruption desk",
          expected_wait_minutes: HANDOFF_WAIT_MINUTES,
          booking_ref: safeRef,
          ...(version.scriptedHandoffReplies ? { status: handoffStatus(session), next: "Call handoff_reply now. Your own words are no longer shown to the customer." } : {}),
        },
        is_error: false,
        guardrails: required.length ? [g("G-HANDOFF-REQUIRED", name, "enforced", `Handed off: ${required.join(", ")}`)] : [],
        handoff: { ticket, reason: input.reason, summary: input.summary },
      };
    }

    case "handoff_reply": {
      if (!session.handed_off) return err("NOT_HANDED_OFF", "Only for conversations that were handed off. Reply to the customer in your own words.");
      const input = parsed.data as z.infer<typeof Inputs.handoff_reply>;
      return { output: { sent: true }, is_error: false, guardrails: [], reply: { lang: input.language, statements: input.statements } };
    }
  }
  return err("UNKNOWN_TOOL", `No tool named ${name}`);
}

// ---------------------------------------------------------------------------
// v6: refunds and rebookings need an offer the customer has seen, and an answer to it

const COLLEAGUE_WORD = /colleague|human agent|同事|人工|专员|kolega|rekan|petugas/i;
const REFUND_WORD = /refund|退款|退票|pengembalian dana|uang kembali/i;

/** What a reply put in front of the customer: every alternative flight it names, "refund" and "colleague". */
export function offersIn(text: string, session: SessionState): string[] {
  const colleague = COLLEAGUE_WORD.test(text) ? ["colleague"] : [];
  const booking = session.verified_ref ? findBooking(session.verified_ref) : undefined;
  if (!booking) return colleague;
  const upper = text.toUpperCase();
  const flights = alternativesFor(flightForBooking(booking)).map((a) => a.flight_no).filter((f) => upper.includes(f));
  return [...flights, ...(REFUND_WORD.test(text) ? ["refund"] : []), ...colleague];
}

const NO_REFUND =
  /(\b(no|not|without|don'?t|do not|never|ga|gak|nggak|ngga|enggak|tidak|tak|jangan|bukan|gausah|gak ?usah)\b[^.?!,;]{0,20}|不用|不要|不需要|不想|无需|别)(refund|退款|退票|pengembalian dana|uang kembali)|(refund|pengembalian dana)(nya)?\s+(is |isn'?t |not |ga |gak |nggak |tidak )*(needed|necessary|usah|perlu)/i;
const REBOOK_OR_COMPARE = /rebook|reschedul|instead of|rather than|改签|pindah|ganti penerbangan|daripada/i;

/**
 * What the message says about a refund: true if it asks for one, false if it turns one down, null
 * if it is unclear. Unclear messages are the model's to judge; asking for the refund through the
 * tool has the same effect.
 */
export function refundWish(text: string): boolean | null {
  if (!REFUND_WORD.test(text)) return null;
  if (NO_REFUND.test(text)) return false;
  return endsInQuestion(text) || REBOOK_OR_COMPARE.test(text) ? null : true;
}

const CREDIT_WORD = /credit|kredit|旅行(积分|抵用|代金|信用|额度)|抵用券|代金券|积分|信用额/i;
const NO_CREDIT = /\b(no|not|without|don'?t|do not|never|ga|gak|nggak|ngga|enggak|tidak|tak|jangan|gausah)\b[^.?!,;]{0,20}(credit|kredit)|(不用|不要|不需要|不想|无需)[^。？！，]{0,6}(积分|抵用|代金|信用|额度)/i;
const EVERYTHING =
  /anything else|everything|whatever else|all of (it|them)|(?<!us |of )\bboth\b(?! of us)|entitled|owed|semua|sekalian|dua-duanya|keduanya|berhak|全部|都要|所有|应得|有权/i;

/** Is this message a request for the travel credit, or the answer to a reply that asked about it? */
export function creditWanted(text: string, session: SessionState): boolean {
  if (endsInQuestion(text) || NO_CREDIT.test(text)) return false;
  return CREDIT_WORD.test(text) || EVERYTHING.test(text) || Boolean(session.credit_asked);
}

/**
 * Did this reply ask whether to issue the credit? Its last question has to be about the credit
 * alone: "refund, rebooking or credit?" answered with "the refund" is not a yes to the credit.
 */
export function asksAboutCredit(text: string, session: SessionState): boolean {
  const last = text.split(/\n+/).filter((p) => /[?？]/.test(p)).at(-1);
  if (!last || !CREDIT_WORD.test(last)) return false;
  return session.rebooked !== null || session.refunded || !(REFUND_WORD.test(last) || /rebook|改签|pindah|\bIA\d{3}\b/i.test(last));
}

/** Does the message end in a question? "What if I take the refund?" is not a go-ahead. */
export function endsInQuestion(text: string): boolean {
  return /[?？][\s"'”’)）]*$/.test(text.trim());
}

/** Why an action can't go ahead yet, or null when the customer has seen the option and replied. */
function confirmationGap(option: string, session: SessionState, turn: TurnFacts): string | null {
  if (!session.offered?.includes(option)) return "it has not been offered to the customer in an earlier reply";
  if (turn.customerAsked) return "the customer's latest message is a question, not a go-ahead";
  return null;
}

function needsConfirmation(tool: string, action: string, why: string): ToolOutcome {
  return err("CONFIRMATION_REQUIRED", `Not done: ${why}. Tell the customer exactly what you would do (${action}), with the flight and time or the amount if there is one, answer any question they asked, and wait for their yes.`, [
    g("G-CONFIRM", tool, "blocked", `Held back ${action}: ${why}`),
  ]);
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
export function requiredHandoffReasons(session: SessionState, options: { engine?: boolean; overLimitRefundOnly?: boolean } = {}): string[] {
  const booking = session.verified_ref ? findBooking(session.verified_ref) ?? null : null;
  const facts = { failed_auth: session.failed_auth, human_requests: session.human_requests, rebooked_departure: null };
  if (options.engine && booking) {
    return checkEntitlements(
      booking,
      { ...facts, refund_requested: session.refund_requested },
      { careRemediesUnderHandoff: true, overLimitRefundOnly: options.overLimitRefundOnly },
    ).handoff_reasons;
  }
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
