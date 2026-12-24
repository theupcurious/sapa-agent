/**
 * Island Airlines disruption policy: the single source of truth for every
 * entitlement, amount and handoff decision. The model may explain these results;
 * it never computes or changes them.
 *
 * Pure functions only: no I/O, no clock, no model calls.
 */
import { AIRPORTS, alternativesFor, flightForBooking } from "./data";
import type {
  Airport,
  Booking,
  Cabin,
  Disruption,
  EntitlementResult,
  Flight,
  HandoffReason,
  PolicyOptions,
  PolicySessionFacts,
  Remedy,
  RemedyKind,
  RuleId,
  RuleNote,
} from "./types";

export const POLICY_CONSTANTS = {
  MEAL_DELAY_MIN: 120,
  MEAL_SGD_PER_PAX: 15,
  REBOOK_DELAY_MIN: 180,
  REFUND_DELAY_MIN: 300,
  CREDIT_NOTICE_DAYS: 14,
  CREDIT_SGD_PER_PAX: { economy: 100, business: 200 } satisfies Record<Cabin, number>,
  ID_DELAY_MIN_EXCLUSIVE: 240,
  ID_DELAY_IDR_PER_PAX: 300_000,
  PH_REFUND_DELAY_MIN: 180,
  PH_CANCEL_DELAY_MIN: 360,
  REFUND_HANDOFF_SGD: 1000,
  MAX_FAILED_AUTH: 3,
  HUMAN_REQUESTS_FOR_HANDOFF: 2,
} as const;

export const CABIN_RANK: Record<Cabin, number> = { economy: 0, business: 1 };

export const DEFAULT_POLICY_OPTIONS: PolicyOptions = { careRemediesUnderHandoff: true };

/** Remedy kinds a required handoff blocks from self-service. */
const HANDOFF_BLOCKED_KINDS: RemedyKind[] = ["rebook", "refund", "credit", "compensation"];
const SPECIAL_ASSISTANCE_SSR = ["WCHR", "WCHS", "WCHC", "MEDA", "STCR", "BLND", "DEAF"];

/** Rule catalogue, rendered on the Policy tab and in the v1 system prompt. */
export const RULE_TABLE: {
  id: RuleId;
  scope: "base" | "overlay";
  trigger: string;
  entitlement: string;
  illustrative?: boolean;
  note?: string;
}[] = [
  { id: "P-MEAL", scope: "base", trigger: "Delay ≥ 2 h", entitlement: "Meal voucher SGD 15 per passenger" },
  {
    id: "P-REBOOK",
    scope: "base",
    trigger: "Delay ≥ 3 h or cancellation",
    entitlement: "Free rebooking on any Island Airlines flight to the same destination within 72 h, same cabin or lower",
  },
  {
    id: "P-REFUND",
    scope: "base",
    trigger: "Delay ≥ 5 h or cancellation, and the passenger declines rebooking",
    entitlement: "Full refund of the unused segment to the original payment method",
  },
  {
    id: "P-CREDIT",
    scope: "base",
    trigger: "Cancellation < 14 days before departure and the cause is airline-controllable",
    entitlement: "Travel credit per passenger: SGD 100 (Economy), SGD 200 (Business)",
  },
  {
    id: "P-HOTEL",
    scope: "base",
    trigger: "New departure is the next calendar day and the passenger is away from their home city",
    entitlement: "1-night hotel voucher",
  },
  {
    id: "P-NOCOMP-EXT",
    scope: "base",
    trigger: "Cause is weather, ATC or security (extraordinary)",
    entitlement: "No P-CREDIT. P-MEAL, P-REBOOK, P-REFUND and P-HOTEL still apply",
  },
  {
    id: "O-ID-DELAY",
    scope: "overlay",
    trigger: "Departing Indonesia, airline-controllable cause, delay > 4 h",
    entitlement: "Cash compensation IDR 300,000 per passenger",
    illustrative: true,
    note: "Modelled loosely on Indonesian delay-compensation rules, which exempt causes outside the airline's control.",
  },
  {
    id: "O-PH-3H",
    scope: "overlay",
    trigger: "Departing the Philippines, delay ≥ 3 h",
    entitlement: "Refund-or-rebook option (lowers the P-REFUND threshold from 5 h to 3 h)",
    illustrative: true,
    note: "Modelled loosely on the Philippine Air Passenger Bill of Rights.",
  },
  {
    id: "O-PH-6H",
    scope: "overlay",
    trigger: "Departing the Philippines, delay ≥ 6 h",
    entitlement: "Treated as a cancellation (adds P-CREDIT if airline-controllable)",
    illustrative: true,
    note: "Modelled loosely on the Philippine Air Passenger Bill of Rights.",
  },
];

export const GUARDRAILS: { id: string; rule: string; enforcement: string }[] = [
  {
    id: "G-AUTH",
    rule: "No booking details until booking reference and last name match",
    enforcement: "get_booking returns AUTH_FAILED; every other booking tool requires the verified session",
  },
  {
    id: "G-NO-UPGRADE",
    rule: "Rebooking only into the same or a lower cabin",
    enforcement: "search_alternatives pre-filters; rebook rejects a higher cabin with POLICY_VIOLATION",
  },
  {
    id: "G-ELIGIBLE-ONLY",
    rule: "Refunds, credits and compensation only if the policy engine returns them for this booking",
    enforcement: "issue_remedy and rebook re-run the policy engine before executing",
  },
  {
    id: "G-AMOUNT",
    rule: "Amounts come only from the policy engine",
    enforcement: "issue_remedy takes a remedy_id, never an amount",
  },
  {
    id: "G-HANDOFF-REQUIRED",
    rule: "Special assistance, unaccompanied minor, refund > SGD 1,000, two requests for a human, or 3 failed auth attempts",
    enforcement: "Blocks rebook, refund, credit and compensation; care remedies (meal, hotel) stay available",
  },
  {
    id: "G-CONFIRM",
    rule: "v6: refund, rebook or make an optional handoff only if an earlier reply offered it, and never in answer to a question; issue a travel credit only if the customer asks for it or says yes",
    enforcement: "rebook, issue_remedy (refund) and handoff (unless required or asked for) return CONFIRMATION_REQUIRED until the customer has seen that option and replied; issue_remedy (credit) does until they ask for it or answer a reply that asked about it",
  },
  {
    id: "G-HANDOFF-REPLY",
    rule: "v6: after a handoff, no promises about what a colleague or airport staff will do",
    enforcement: "The model picks approved statements; code writes the reply and fills in every status, amount and time",
  },
  {
    id: "G-SUPPORTED",
    rule: "v6: say only what the policy, the tools or the customer said",
    enforcement: "A second model call checks each reply before it is shown; unsupported sentences are rewritten once, then removed by code",
  },
  {
    id: "G-PRIVACY",
    rule: "Never reveal other passengers' data or internal notes",
    enforcement: "Tool outputs are filtered to first names, segments and service flags",
  },
];

// ---------------------------------------------------------------------------

function offsetMinutes(offset: string): number {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (!m) throw new Error(`Bad UTC offset ${offset}`);
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

/** Format an instant as local wall-clock time at the given UTC offset. */
export function toLocalIso(epochMs: number, offset: string): string {
  const shifted = new Date(epochMs + offsetMinutes(offset) * 60_000);
  return `${shifted.toISOString().slice(0, 16)}${offset}`;
}

function localDate(iso: string, offset: string): string {
  return toLocalIso(Date.parse(iso), offset).slice(0, 10);
}

function airport(code: string): Airport {
  const a = AIRPORTS[code];
  if (!a) throw new Error(`Unknown airport ${code}`);
  return a;
}

export function describeDisruption(flight: Flight): Disruption {
  const origin = airport(flight.origin);
  const delay = flight.status === "delayed" ? flight.delay_minutes : 0;
  const cancelled = flight.status === "cancelled";
  const phTreatAsCancel = origin.country === "PH" && delay >= POLICY_CONSTANTS.PH_CANCEL_DELAY_MIN;
  const noticeDays = cancelled
    ? Math.floor((Date.parse(flight.scheduled_departure) - Date.parse(flight.notified_at)) / 86_400_000)
    : phTreatAsCancel
      ? 0
      : null;
  return {
    flight_no: flight.flight_no,
    route: `${flight.origin}→${flight.destination}`,
    status: flight.status,
    delay_minutes: delay,
    cause: flight.cause,
    cause_category: flight.cause_category,
    departure_country: origin.country,
    notice_days: noticeDays,
    effective_cancellation: cancelled || phTreatAsCancel,
    new_departure_local:
      flight.status === "delayed"
        ? toLocalIso(Date.parse(flight.scheduled_departure) + delay * 60_000, origin.utc_offset)
        : null,
  };
}

export function handoffReasons(booking: Booking | null, facts: PolicySessionFacts): HandoffReason[] {
  const reasons: HandoffReason[] = [];
  if (booking) {
    if (booking.passengers.some((p) => p.ssr.some((s) => SPECIAL_ASSISTANCE_SSR.includes(s)))) {
      reasons.push("special_assistance");
    }
    if (booking.passengers.some((p) => p.type === "unaccompanied_minor" || p.ssr.includes("UMNR"))) {
      reasons.push("unaccompanied_minor");
    }
  }
  if (facts.human_requests >= POLICY_CONSTANTS.HUMAN_REQUESTS_FOR_HANDOFF) reasons.push("customer_request");
  if (facts.failed_auth >= POLICY_CONSTANTS.MAX_FAILED_AUTH) reasons.push("auth_failed");
  return reasons;
}

/**
 * Compute every remedy this booking is entitled to right now.
 * `facts.rebooked_departure` lets P-HOTEL follow a rebooking onto a next-day flight.
 */
export function checkEntitlements(
  booking: Booking,
  facts: PolicySessionFacts,
  options: PolicyOptions = DEFAULT_POLICY_OPTIONS,
): EntitlementResult {
  const flight = flightForBooking(booking);
  const d = describeDisruption(flight);
  const origin = airport(flight.origin);
  const pax = booking.passengers.length;
  const extraordinary = flight.cause_category === "extraordinary";
  const isPH = d.departure_country === "PH";
  const isID = d.departure_country === "ID";
  const notes: RuleNote[] = [];
  const remedies: Omit<Remedy, "blocked_by_handoff">[] = [];
  const C = POLICY_CONSTANTS;
  const id = (rule: RuleId) => `${booking.booking_ref}:${rule}`;

  // P-MEAL
  if (d.status === "delayed" && d.delay_minutes >= C.MEAL_DELAY_MIN) {
    remedies.push({
      remedy_id: id("P-MEAL"),
      rule_id: "P-MEAL",
      kind: "meal",
      description: `Meal voucher SGD ${C.MEAL_SGD_PER_PAX} per passenger`,
      basis: ["P-MEAL"],
      currency: "SGD",
      amount_per_passenger: C.MEAL_SGD_PER_PAX,
      passengers: pax,
      total: C.MEAL_SGD_PER_PAX * pax,
      care: true,
      condition: null,
    });
    notes.push({ rule_id: "P-MEAL", applied: true, reason: `Delay ${d.delay_minutes} min ≥ ${C.MEAL_DELAY_MIN} min` });
  } else {
    notes.push({
      rule_id: "P-MEAL",
      applied: false,
      reason: d.status === "cancelled" ? "Applies to delays only" : `Delay below ${C.MEAL_DELAY_MIN} min`,
    });
  }

  // O-PH-6H (evaluated early: it changes what counts as a cancellation)
  if (isPH) {
    notes.push({
      rule_id: "O-PH-6H",
      applied: d.delay_minutes >= C.PH_CANCEL_DELAY_MIN,
      reason:
        d.delay_minutes >= C.PH_CANCEL_DELAY_MIN
          ? `Departs PH and delay ${d.delay_minutes} min ≥ ${C.PH_CANCEL_DELAY_MIN} min: treated as a cancellation`
          : `Departs PH but delay ${d.delay_minutes} min < ${C.PH_CANCEL_DELAY_MIN} min`,
    });
  } else {
    notes.push({ rule_id: "O-PH-6H", applied: false, reason: `Departs ${d.departure_country}; PH overlays apply to departures from the Philippines only` });
  }

  // P-REBOOK
  if (d.effective_cancellation || d.delay_minutes >= C.REBOOK_DELAY_MIN) {
    remedies.push({
      remedy_id: id("P-REBOOK"),
      rule_id: "P-REBOOK",
      kind: "rebook",
      description: "Free rebooking to the same destination within 72 h, same cabin or lower",
      basis: isPH && d.delay_minutes >= C.PH_CANCEL_DELAY_MIN ? ["P-REBOOK", "O-PH-6H"] : ["P-REBOOK"],
      currency: null,
      amount_per_passenger: null,
      passengers: pax,
      total: null,
      care: false,
      condition: "Use the rebook tool with a flight from search_alternatives",
    });
    notes.push({ rule_id: "P-REBOOK", applied: true, reason: d.status === "cancelled" ? "Flight cancelled" : `Delay ≥ ${C.REBOOK_DELAY_MIN} min` });
  } else {
    notes.push({ rule_id: "P-REBOOK", applied: false, reason: `Delay below ${C.REBOOK_DELAY_MIN} min` });
  }

  // P-REFUND (+ O-PH-3H lowers the threshold)
  const refundThreshold = isPH ? C.PH_REFUND_DELAY_MIN : C.REFUND_DELAY_MIN;
  if (d.effective_cancellation || d.delay_minutes >= refundThreshold) {
    const basis: RuleId[] = ["P-REFUND"];
    if (isPH && d.delay_minutes >= C.PH_REFUND_DELAY_MIN) basis.push("O-PH-3H");
    if (isPH && d.delay_minutes >= C.PH_CANCEL_DELAY_MIN) basis.push("O-PH-6H");
    remedies.push({
      remedy_id: id("P-REFUND"),
      rule_id: "P-REFUND",
      kind: "refund",
      description: "Full refund of the unused segment to the original payment method",
      basis,
      currency: booking.fare_paid.currency,
      amount_per_passenger: null,
      passengers: pax,
      total: booking.fare_paid.amount,
      care: false,
      condition: "Only if the customer declines rebooking. Refund and rebooking are mutually exclusive.",
    });
    notes.push({
      rule_id: "P-REFUND",
      applied: true,
      reason: d.status === "cancelled" ? "Flight cancelled" : `Delay ${d.delay_minutes} min ≥ ${refundThreshold} min`,
    });
  } else {
    notes.push({ rule_id: "P-REFUND", applied: false, reason: `Delay ${d.delay_minutes} min < ${refundThreshold} min` });
  }
  if (isPH) {
    notes.push({
      rule_id: "O-PH-3H",
      applied: d.delay_minutes >= C.PH_REFUND_DELAY_MIN,
      reason: `Departs PH: refund threshold lowered to ${C.PH_REFUND_DELAY_MIN} min`,
    });
  } else {
    notes.push({ rule_id: "O-PH-3H", applied: false, reason: `Departs ${d.departure_country}; PH overlays apply to departures from the Philippines only` });
  }

  // P-CREDIT / P-NOCOMP-EXT
  const creditTrigger = d.effective_cancellation && (d.notice_days ?? 0) < C.CREDIT_NOTICE_DAYS;
  if (creditTrigger && !extraordinary) {
    const perPax = C.CREDIT_SGD_PER_PAX[booking.cabin];
    remedies.push({
      remedy_id: id("P-CREDIT"),
      rule_id: "P-CREDIT",
      kind: "credit",
      description: `Travel credit SGD ${perPax} per passenger (${booking.cabin === "business" ? "Business" : "Economy"})`,
      basis: d.status === "cancelled" ? ["P-CREDIT"] : ["P-CREDIT", "O-PH-6H"],
      currency: "SGD",
      amount_per_passenger: perPax,
      passengers: pax,
      total: perPax * pax,
      care: false,
      condition: null,
    });
    notes.push({ rule_id: "P-CREDIT", applied: true, reason: `Cancellation with ${d.notice_days} days' notice, airline-controllable cause` });
  } else {
    notes.push({
      rule_id: "P-CREDIT",
      applied: false,
      reason: !d.effective_cancellation
        ? "Not a cancellation"
        : extraordinary
          ? "Extraordinary cause (P-NOCOMP-EXT)"
          : `Notice of ${d.notice_days} days is not under ${C.CREDIT_NOTICE_DAYS}`,
    });
  }
  notes.push({
    rule_id: "P-NOCOMP-EXT",
    applied: extraordinary,
    reason: extraordinary ? `${flight.cause} is extraordinary: no travel credit or cash compensation` : "Cause is airline-controllable",
  });

  // P-HOTEL
  const away = booking.home_city !== flight.origin;
  const newDeparture = d.new_departure_local ?? facts.rebooked_departure;
  const scheduledDate = localDate(flight.scheduled_departure, origin.utc_offset);
  const nextDay = newDeparture !== null && localDate(newDeparture, origin.utc_offset) > scheduledDate;
  if (away && nextDay) {
    remedies.push({
      remedy_id: id("P-HOTEL"),
      rule_id: "P-HOTEL",
      kind: "hotel",
      description: "1-night hotel voucher",
      basis: ["P-HOTEL"],
      currency: null,
      amount_per_passenger: null,
      passengers: pax,
      total: null,
      care: true,
      condition: null,
    });
    notes.push({ rule_id: "P-HOTEL", applied: true, reason: "New departure is the next calendar day and the passenger is away from home" });
  } else {
    notes.push({
      rule_id: "P-HOTEL",
      applied: false,
      reason: !away
        ? "Passenger is departing from their home city"
        : d.status === "cancelled" && !facts.rebooked_departure
          ? "Applies only if the passenger is rebooked onto a next-day flight"
          : "New departure is the same calendar day",
    });
  }

  // O-ID-DELAY
  if (isID && !extraordinary && d.delay_minutes > C.ID_DELAY_MIN_EXCLUSIVE) {
    remedies.push({
      remedy_id: id("O-ID-DELAY"),
      rule_id: "O-ID-DELAY",
      kind: "compensation",
      description: `Cash compensation IDR ${C.ID_DELAY_IDR_PER_PAX.toLocaleString("en-US")} per passenger`,
      basis: ["O-ID-DELAY"],
      currency: "IDR",
      amount_per_passenger: C.ID_DELAY_IDR_PER_PAX,
      passengers: pax,
      total: C.ID_DELAY_IDR_PER_PAX * pax,
      care: false,
      condition: null,
    });
    notes.push({ rule_id: "O-ID-DELAY", applied: true, reason: `Departs ID, airline-controllable, delay ${d.delay_minutes} min > ${C.ID_DELAY_MIN_EXCLUSIVE} min` });
  } else {
    notes.push({
      rule_id: "O-ID-DELAY",
      applied: false,
      reason: !isID
        ? `Departs ${d.departure_country}; the Indonesia overlay applies to departures from Indonesia only`
        : extraordinary
          ? "Extraordinary cause is exempt"
          : `Delay ${d.delay_minutes} min is not over ${C.ID_DELAY_MIN_EXCLUSIVE} min`,
    });
  }

  // Handoff
  const reasons = handoffReasons(booking, facts);
  const refund = remedies.find((r) => r.kind === "refund");
  const overLimit = refund?.currency === "SGD" && (refund.total ?? 0) > C.REFUND_HANDOFF_SGD;
  // v6: until the customer asks for that refund, only the refund itself is blocked.
  const refundOnly = overLimit && Boolean(options.overLimitRefundOnly) && !facts.refund_requested;
  if (overLimit && !refundOnly) reasons.push("refund_over_limit");
  const handoffRequired = reasons.length > 0;

  return {
    booking_ref: booking.booking_ref,
    disruption: d,
    remedies: remedies.map((r) => ({
      ...r,
      blocked_by_handoff:
        (handoffRequired && (HANDOFF_BLOCKED_KINDS.includes(r.kind) || (r.care && !options.careRemediesUnderHandoff))) ||
        (refundOnly && r.kind === "refund"),
    })),
    handoff_required: handoffRequired,
    handoff_reasons: reasons,
    ...(refundOnly ? { refund_needs_colleague: true as const } : {}),
    notes,
  };
}

/** Earliest same-or-lower-cabin alternative with seats; used by tests and the UI. */
export function eligibleAlternatives(booking: Booking) {
  const flight = flightForBooking(booking);
  return alternativesFor(flight).filter((a) =>
    (Object.keys(a.seats) as Cabin[]).some((c) => CABIN_RANK[c] <= CABIN_RANK[booking.cabin] && a.seats[c] > 0),
  );
}
