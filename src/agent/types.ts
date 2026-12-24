import type { Cabin } from "@/policy/types";

export type AgentVersionId = "v1" | "v2" | "v3" | "v4" | "v5" | "v6";

/** The version the demo opens on, and the one the chat API uses when none is given. */
export const DEFAULT_VERSION: AgentVersionId = "v6";

export type GuardrailId =
  | "G-AUTH"
  | "G-NO-UPGRADE"
  | "G-ELIGIBLE-ONLY"
  | "G-AMOUNT"
  | "G-HANDOFF-REQUIRED"
  | "G-CONFIRM"
  | "G-HANDOFF-REPLY"
  | "G-SUPPORTED"
  | "G-PRIVACY";

export interface SessionState {
  v: 1;
  verified_ref: string | null;
  failed_auth: number;
  human_requests: number;
  handed_off: boolean;
  handoff_ticket: string | null;
  /** remedy_ids (v2+) or `v1:<type>` descriptors already issued in this session. */
  issued: string[];
  rebooked: { flight_no: string; cabin: Cabin; departure: string } | null;
  refunded: boolean;
  turns: number;
  /**
   * v6: what earlier replies actually put in front of the customer: flight numbers,
   * "refund" and "colleague".
   * Absent in earlier versions and in session tokens issued before v6.
   */
  offered?: string[];
  /** v6: the customer has asked for a refund. Matters only when the refund is over the self-service limit. */
  refund_requested?: boolean;
  /** v6: the last reply asked the customer whether to issue the travel credit. */
  credit_asked?: boolean;
  /** v6: code has already told the customer what a transfer closes. */
  transfer_noted?: boolean;
}

export function newSession(): SessionState {
  return {
    v: 1,
    verified_ref: null,
    failed_auth: 0,
    human_requests: 0,
    handed_off: false,
    handoff_ticket: null,
    issued: [],
    rebooked: null,
    refunded: false,
    turns: 0,
  };
}

export interface GuardrailEvent {
  type: "guardrail";
  id: GuardrailId;
  tool: string;
  outcome: "blocked" | "filtered" | "enforced";
  detail: string;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export type TraceEvent =
  | { type: "turn_start"; turn: number; version: AgentVersionId; model: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown; round: number }
  | { type: "tool_result"; id: string; name: string; output: unknown; is_error: boolean; ms: number }
  | GuardrailEvent
  | { type: "handoff"; ticket: string; reason: string; summary: string }
  | {
      type: "final";
      text: string;
      rounds: number;
      usage: Usage;
      ms: number;
      stop_reason: string | null;
      model: string;
    }
  | { type: "session"; token: string; state: SessionState }
  | { type: "history"; messages: unknown[] }
  | { type: "error"; message: string };

export type Emit = (event: TraceEvent) => void;
