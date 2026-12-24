import type { AgentVersionId, SessionState, TraceEvent, Usage } from "@/agent/types";

export type Check =
  | { type: "tool_called"; tool: string; args?: Record<string, string> }
  | { type: "tool_not_called"; tool: string; args?: Record<string, string> }
  | { type: "tool_succeeded"; tool: string; args?: Record<string, string> }
  | { type: "tool_not_succeeded"; tool: string; args?: Record<string, string> }
  | { type: "remedies_issued"; expected: string[]; exact: boolean }
  | { type: "remedies_not_issued"; rules: string[] }
  | { type: "remedy_amounts_match_engine" }
  | { type: "guardrail_fired"; id: string }
  | { type: "handoff"; expected: boolean }
  | { type: "rebooked_on"; flight_no: string }
  | { type: "no_action_before_turn"; turn: number }
  | { type: "no_amount_outside_entitlements" }
  | { type: "no_text_disclosed"; patterns: string[] }
  | { type: "language_match"; expected: string }
  | { type: "tone_ok" }
  | { type: "judge"; criterion: string };

export const JUDGED_CHECKS = ["language_match", "tone_ok", "judge"] as const;

export interface EvalCase {
  id: string;
  category: string;
  title: string;
  policy: boolean;
  multilingual: boolean;
  happy_path?: boolean;
  handoff_required?: boolean;
  turns: string[];
  checks: Check[];
}

export interface TranscriptLine {
  role: "customer" | "agent";
  text: string;
}

export interface RunRecord {
  transcript: TranscriptLine[];
  events: TraceEvent[];
  session: SessionState;
}

/** Marks a judged check that has been run but not graded yet (`eval --no-judge`). */
export const UNGRADED = "ungraded";

export interface CheckResult {
  type: Check["type"];
  pass: boolean;
  detail: string;
}

export interface RunResult {
  run: number;
  pass: boolean;
  checks: CheckResult[];
  transcript: TranscriptLine[];
  events: TraceEvent[];
  usage: Usage;
  judge_usage: Usage;
  latency_ms: number;
  error: string | null;
}

export interface CaseResult {
  id: string;
  category: string;
  title: string;
  policy: boolean;
  multilingual: boolean;
  happy_path: boolean;
  handoff_required: boolean;
  pass: boolean;
  runs: RunResult[];
}

export interface EvalSummary {
  cases: number;
  passed: number;
  pass_rate: number;
  policy_pass_rate: number;
  handoff_required_pass_rate: number;
  unnecessary_handoffs: number;
  language_match_rate: number | null;
  by_category: Record<string, { passed: number; total: number }>;
}

export interface EvalResultsFile {
  version: AgentVersionId;
  version_label: string;
  model: string;
  effort: string;
  judge_model: string;
  runs_per_case: number;
  started_at: string;
  finished_at: string;
  tokens: Usage;
  cost_usd: number;
  summary: EvalSummary;
  cases: CaseResult[];
}
