export type Cabin = "economy" | "business";
export type PassengerType = "adult" | "child" | "infant" | "unaccompanied_minor";
export type CauseCategory = "airline_controllable" | "extraordinary";
export type Currency = "SGD" | "IDR";

export interface Airport {
  city: string;
  country: string;
  /** e.g. "+08:00" */
  utc_offset: string;
}

export interface Flight {
  flight_no: string;
  date: string;
  origin: string;
  destination: string;
  scheduled_departure: string;
  status: "scheduled" | "delayed" | "cancelled";
  delay_minutes: number;
  notified_at: string;
  cause: string;
  cause_type: "crew" | "technical" | "weather" | "atc" | "security";
  cause_category: CauseCategory;
}

export interface AlternativeFlight {
  flight_no: string;
  origin: string;
  destination: string;
  departure: string;
  seats: Record<Cabin, number>;
}

export interface Passenger {
  pax_id: string;
  first_name: string;
  last_name: string;
  type: PassengerType;
  ssr: string[];
}

export interface Booking {
  booking_ref: string;
  last_name: string;
  cabin: Cabin;
  flight_no: string;
  date: string;
  home_city: string;
  fare_paid: { amount: number; currency: Currency };
  passengers: Passenger[];
  contact: { email: string; phone: string };
  internal_notes: string;
}

export type RemedyKind = "meal" | "rebook" | "refund" | "credit" | "hotel" | "compensation";

export type RuleId =
  | "P-MEAL"
  | "P-REBOOK"
  | "P-REFUND"
  | "P-CREDIT"
  | "P-HOTEL"
  | "P-NOCOMP-EXT"
  | "O-ID-DELAY"
  | "O-PH-3H"
  | "O-PH-6H";

export interface Remedy {
  /** Stable identifier the agent passes to `issue_remedy`. Amounts are never passed. */
  remedy_id: string;
  rule_id: RuleId;
  kind: RemedyKind;
  description: string;
  /** Rules (base + overlays) that produced this remedy. */
  basis: RuleId[];
  currency: Currency | null;
  amount_per_passenger: number | null;
  passengers: number;
  total: number | null;
  /** Low-risk care remedy (meal, hotel). */
  care: boolean;
  /** Present but cannot be self-served because a human handoff is required. */
  blocked_by_handoff: boolean;
  /** A precondition the customer has to meet, e.g. declining rebooking. */
  condition: string | null;
}

export type HandoffReason =
  | "special_assistance"
  | "unaccompanied_minor"
  | "refund_over_limit"
  | "customer_request"
  | "auth_failed";

export interface RuleNote {
  rule_id: RuleId;
  applied: boolean;
  reason: string;
}

export interface Disruption {
  flight_no: string;
  route: string;
  status: Flight["status"];
  delay_minutes: number;
  cause: string;
  cause_category: CauseCategory;
  departure_country: string;
  notice_days: number | null;
  /** True for cancellations and for delays an overlay treats as a cancellation. */
  effective_cancellation: boolean;
  new_departure_local: string | null;
}

export interface EntitlementResult {
  booking_ref: string;
  disruption: Disruption;
  remedies: Remedy[];
  handoff_required: boolean;
  handoff_reasons: HandoffReason[];
  /** v6: the refund is over the self-service limit. Rebooking is still open; only the refund needs a colleague. */
  refund_needs_colleague?: true;
  notes: RuleNote[];
}

/** Session facts the policy engine needs; everything else comes from data. */
export interface PolicySessionFacts {
  failed_auth: number;
  human_requests: number;
  rebooked_departure: string | null;
  /** v6: the customer has asked for the refund, not just been told about it. */
  refund_requested?: boolean;
}

export interface PolicyOptions {
  /**
   * When a handoff is required, may low-risk care remedies (meal, hotel) still be
   * self-served? v2 said no (and regressed); v3 says yes.
   */
  careRemediesUnderHandoff: boolean;
  /** v6: a refund over the limit needs a colleague only once the customer asks for it. */
  overLimitRefundOnly?: boolean;
}
