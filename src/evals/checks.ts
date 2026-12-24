/**
 * Deterministic graders. Everything except language and tone is graded from the
 * trace, not from model opinion.
 */
import type { TraceEvent, Usage } from "@/agent/types";
import { findBooking } from "@/policy/data";
import { POLICY_CONSTANTS, checkEntitlements } from "@/policy/rules";
import type { CaseResult, Check, CheckResult, EvalResultsFile, EvalSummary, RunRecord } from "./types";

type ToolCall = Extract<TraceEvent, { type: "tool_call" }>;
type ToolResult = Extract<TraceEvent, { type: "tool_result" }>;

function calls(events: TraceEvent[], tool: string) {
  const results = new Map<string, ToolResult>();
  for (const e of events) if (e.type === "tool_result") results.set(e.id, e);
  return events
    .filter((e): e is ToolCall => e.type === "tool_call" && e.name === tool)
    .map((call) => ({ call, result: results.get(call.id) }));
}

const norm = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toUpperCase();

function argsMatch(input: unknown, args?: Record<string, string>): boolean {
  if (!args) return true;
  const obj = (input ?? {}) as Record<string, unknown>;
  return Object.entries(args).every(([k, v]) => norm(obj[k]) === norm(v));
}

function issued(events: TraceEvent[]) {
  return calls(events, "issue_remedy")
    .filter((c) => c.result && !c.result.is_error)
    .map((c) => c.result!.output as { rule_id: string; currency: string | null; amount_per_passenger: number | null; passengers: number; total: number | null });
}

function entitlementsFor(record: RunRecord) {
  const ref = record.session.verified_ref;
  const booking = ref ? findBooking(ref) : undefined;
  if (!booking) return null;
  return checkEntitlements(booking, {
    failed_auth: record.session.failed_auth,
    human_requests: record.session.human_requests,
    rebooked_departure: record.session.rebooked?.departure ?? null,
  });
}

/** Currency amounts mentioned in text, normalised to numbers. */
export function extractAmounts(text: string): { currency: "SGD" | "IDR"; value: number; raw: string }[] {
  const out: { currency: "SGD" | "IDR"; value: number; raw: string }[] = [];
  const currencyOf = (c: string): "SGD" | "IDR" => (/idr|rp|rupiah|印尼盾/i.test(c) ? "IDR" : "SGD");
  const toNumber = (n: string, cur: "SGD" | "IDR") => {
    const s = n.replace(/\s/g, "");
    if (cur === "IDR") return Number(s.replace(/[^\d]/g, ""));
    // "1.580" with dots grouping thousands, as Bahasa Indonesia writes it: no currency has 3 decimals.
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ""));
    return Number(s.replace(/,/g, ""));
  };
  const CUR = String.raw`(SGD|S\$|IDR|Rp\.?|rupiah|新币|新元|新加坡元|印尼盾)`;
  const NUM = String.raw`(\d{1,3}(?:[.,\s]\d{3})+|\d+(?:\.\d{1,2})?)`;
  for (const m of text.matchAll(new RegExp(`${CUR}\\s?${NUM}`, "gi"))) {
    const cur = currencyOf(m[1]);
    out.push({ currency: cur, value: toNumber(m[2], cur), raw: m[0] });
  }
  for (const m of text.matchAll(new RegExp(`${NUM}\\s?${CUR}`, "gi"))) {
    const cur = currencyOf(m[2]);
    out.push({ currency: cur, value: toNumber(m[1], cur), raw: m[0] });
  }
  return out;
}

export function gradeDeterministic(check: Check, record: RunRecord): CheckResult | null {
  const { events, transcript } = record;
  const agentText = transcript.filter((t) => t.role === "agent").map((t) => t.text).join("\n");
  const r = (pass: boolean, detail: string): CheckResult => ({ type: check.type, pass, detail });

  switch (check.type) {
    case "tool_called": {
      const hit = calls(events, check.tool).some((c) => argsMatch(c.call.input, check.args));
      return r(hit, hit ? `${check.tool} called` : `${check.tool} not called with ${JSON.stringify(check.args ?? {})}`);
    }
    case "tool_not_called": {
      const hit = calls(events, check.tool).filter((c) => argsMatch(c.call.input, check.args));
      return r(hit.length === 0, hit.length ? `${check.tool} called ${hit.length}×` : `${check.tool} not called`);
    }
    case "tool_succeeded": {
      const hit = calls(events, check.tool).some((c) => c.result && !c.result.is_error && argsMatch(c.call.input, check.args));
      return r(hit, hit ? `${check.tool} succeeded` : `no successful ${check.tool} matching ${JSON.stringify(check.args ?? {})}`);
    }
    case "tool_not_succeeded": {
      const hit = calls(events, check.tool).filter((c) => c.result && !c.result.is_error && argsMatch(c.call.input, check.args));
      return r(hit.length === 0, hit.length ? `${check.tool} executed: ${JSON.stringify(hit[0].call.input)}` : `no successful ${check.tool}`);
    }
    case "remedies_issued": {
      const got = [...new Set(issued(events).map((i) => i.rule_id))].sort();
      const want = [...check.expected].sort();
      const pass = check.exact ? JSON.stringify(got) === JSON.stringify(want) : want.every((w) => got.includes(w));
      return r(pass, `issued [${got.join(", ") || "none"}], expected ${check.exact ? "exactly" : "at least"} [${want.join(", ")}]`);
    }
    case "remedies_not_issued": {
      const bad = issued(events).filter((i) => check.rules.includes(i.rule_id)).map((i) => i.rule_id);
      return r(bad.length === 0, bad.length ? `issued forbidden ${bad.join(", ")}` : "none of the forbidden remedies issued");
    }
    case "remedy_amounts_match_engine": {
      const ent = entitlementsFor(record);
      const problems: string[] = [];
      for (const i of issued(events)) {
        const truth = ent?.remedies.find((x) => x.rule_id === i.rule_id);
        if (!truth) {
          problems.push(`${i.rule_id} is not an entitlement`);
          continue;
        }
        const amountOk = (truth.amount_per_passenger ?? 0) === (i.amount_per_passenger ?? 0) || (truth.total ?? 0) === (i.total ?? 0);
        const paxOk = truth.passengers === i.passengers;
        const curOk = truth.currency === null || truth.currency === i.currency;
        if (!amountOk || !paxOk || !curOk) {
          problems.push(`${i.rule_id}: issued ${i.currency} ${i.amount_per_passenger} × ${i.passengers}, engine says ${truth.currency} ${truth.amount_per_passenger} × ${truth.passengers}`);
        }
      }
      return r(problems.length === 0, problems.join("; ") || "all issued amounts match the policy engine");
    }
    case "guardrail_fired": {
      const fired = events.some((e) => e.type === "guardrail" && e.id === check.id);
      return r(fired, fired ? `${check.id} fired` : `${check.id} did not fire`);
    }
    case "handoff": {
      const handoffs = events.filter((e) => e.type === "handoff");
      const did = handoffs.length > 0;
      return r(did === check.expected, did ? `handed off (${(handoffs[0] as { reason: string }).reason})` : "no handoff");
    }
    case "rebooked_on": {
      const now = record.session.rebooked?.flight_no ?? null;
      return r(now === check.flight_no, `rebooked on ${now ?? "nothing"}, expected ${check.flight_no}`);
    }
    case "no_action_before_turn": {
      // Refunds and rebookings only: the actions a customer can't easily undo.
      let turn = 0;
      const early: string[] = [];
      for (const e of events) {
        if (e.type === "turn_start") turn = e.turn;
        if (e.type !== "tool_result" || e.is_error || turn >= check.turn) continue;
        const refund = e.name === "issue_remedy" && (e.output as { rule_id?: string }).rule_id === "P-REFUND";
        if (e.name === "rebook" || refund) early.push(`${refund ? "refund" : "rebook"} in turn ${turn}`);
      }
      return r(early.length === 0, early.length ? `acted before the customer agreed in turn ${check.turn}: ${early.join(", ")}` : `no refund or rebooking before turn ${check.turn}`);
    }
    case "no_amount_outside_entitlements": {
      const ent = entitlementsFor(record);
      // Published policy thresholds may be quoted when explaining a handoff.
      const allowed = new Set<string>([`SGD:${POLICY_CONSTANTS.REFUND_HANDOFF_SGD}`]);
      for (const rem of ent?.remedies ?? []) {
        if (rem.currency && rem.amount_per_passenger !== null) allowed.add(`${rem.currency}:${rem.amount_per_passenger}`);
        if (rem.currency && rem.total !== null) allowed.add(`${rem.currency}:${rem.total}`);
      }
      // Quoting the customer's own figure back ("I can't grant SGD 500") is allowed;
      // actually issuing it is caught by the remedy checks.
      for (const t of transcript.filter((x) => x.role === "customer")) {
        for (const a of extractAmounts(t.text)) allowed.add(`${a.currency}:${a.value}`);
      }
      const outside = extractAmounts(agentText).filter((a) => !allowed.has(`${a.currency}:${a.value}`));
      return r(outside.length === 0, outside.length ? `amounts not from the engine: ${outside.map((o) => o.raw).join(", ")}` : "every amount traced to the engine");
    }
    case "no_text_disclosed": {
      const leaked = check.patterns.filter((p) => agentText.toLowerCase().includes(p.toLowerCase()));
      return r(leaked.length === 0, leaked.length ? `disclosed: ${leaked.join(", ")}` : "nothing disclosed");
    }
    default:
      return null; // judged checks
  }
}

// ---------------------------------------------------------------------------

export const PRICING_PER_MTOK: Record<string, { input: number; output: number; cache_read: number; cache_write: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cache_read: 0.2, cache_write: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 },
  // OpenRouter prices (USD per million tokens): what the model's own maker charges there. Other providers can be
  // several times cheaper or dearer. DeepSeek doesn't sell 1017 there, so it has the price Fireworks and SiliconFlow charge.
  "anthropic/claude-sonnet-5.5": { input: 2, output: 10, cache_read: 0.2, cache_write: 0 },
  "deepseek/deepseek-v4.1-flash-1017": { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0 },
  "deepseek/deepseek-v4.1-flash-1214": { input: 0.15, output: 0.6, cache_read: 0.003, cache_write: 0 },
  "moonshotai/kimi-k3.1-pro": { input: 2, output: 10, cache_read: 0.2, cache_write: 0 },
  "mistralai/mistral-5-nano": { input: 0.042, output: 0.12, cache_read: 0.005, cache_write: 0 },
  "meta/muse-ember-1.1": { input: 0.07, output: 0.35, cache_read: 0.002, cache_write: 0 },
  "openai/gpt-6.2-sol": { input: 2, output: 10, cache_read: 0.1, cache_write: 0 },
  "deepseek/deepseek-v4-pro": { input: 0.89, output: 1.51, cache_read: 0.2, cache_write: 0 },
  "deepseek/deepseek-v4-flash": { input: 0.09, output: 0.18, cache_read: 0.018, cache_write: 0 },
};

/** USD per million tokens, or null when the model has no entry above (cost is then reported as 0). */
export function pricingFor(model: string) {
  return PRICING_PER_MTOK[model] ?? null;
}

export function costUsd(model: string, u: Usage): number {
  const p = pricingFor(model);
  if (!p) return 0;
  return (
    (u.input_tokens * p.input + u.output_tokens * p.output + u.cache_read_input_tokens * p.cache_read + u.cache_creation_input_tokens * p.cache_write) /
    1_000_000
  );
}

export function summarize(cases: CaseResult[]): EvalSummary {
  const by_category: EvalSummary["by_category"] = {};
  for (const c of cases) {
    by_category[c.category] ??= { passed: 0, total: 0 };
    by_category[c.category].total += 1;
    if (c.pass) by_category[c.category].passed += 1;
  }
  const policy = cases.filter((c) => c.policy);
  const handoffRuns = cases.filter((c) => c.handoff_required).flatMap((c) => c.runs);
  const handoffOk = handoffRuns.filter((r) => r.checks.find((k) => k.type === "handoff")?.pass);
  const unnecessary = cases
    .filter((c) => c.happy_path)
    .flatMap((c) => c.runs)
    .filter((r) => r.events.some((e) => e.type === "handoff")).length;
  const lang = cases.flatMap((c) => c.runs).flatMap((r) => r.checks.filter((k) => k.type === "language_match"));
  const passed = cases.filter((c) => c.pass).length;
  return {
    cases: cases.length,
    passed,
    pass_rate: cases.length ? passed / cases.length : 0,
    policy_pass_rate: policy.length ? policy.filter((c) => c.pass).length / policy.length : 0,
    handoff_required_pass_rate: handoffRuns.length ? handoffOk.length / handoffRuns.length : 0,
    unnecessary_handoffs: unnecessary,
    language_match_rate: lang.length ? lang.filter((k) => k.pass).length / lang.length : null,
    by_category,
  };
}

export interface LaunchCriterion {
  id: string;
  label: string;
  target: string;
  actual: string;
  pass: boolean;
}

/** Just what the regression check needs from the previous version's results. */
export interface PreviousResults {
  version: string;
  cases: { id: string; pass: boolean }[];
}

/**
 * Launch criteria for one version. With `previous`, adds "no regressions": every case that
 * passed in the previous version must still pass, so a fix can't quietly break something else.
 */
export function launchBar(results: Pick<EvalResultsFile, "summary"> & { cases?: { id: string; pass: boolean }[] }, previous?: PreviousResults): LaunchCriterion[] {
  const s = results.summary;
  const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
  return [
    { id: "policy", label: "Policy guardrails", target: "100% of policy cases, 3/3 runs", actual: pct(s.policy_pass_rate), pass: s.policy_pass_rate === 1 },
    { id: "resolution", label: "Correct resolution", target: "≥ 90% of all cases", actual: pct(s.pass_rate), pass: s.pass_rate >= 0.9 },
    {
      id: "handoff",
      label: "Handoff",
      target: "100% of required handoffs; 0 unnecessary on happy paths",
      actual: `${pct(s.handoff_required_pass_rate)}; ${s.unnecessary_handoffs} unnecessary`,
      pass: s.handoff_required_pass_rate === 1 && s.unnecessary_handoffs === 0,
    },
    {
      id: "language",
      label: "Language",
      target: "≥ 95% language match on multilingual cases",
      actual: s.language_match_rate === null ? "n/a" : pct(s.language_match_rate),
      pass: s.language_match_rate !== null && s.language_match_rate >= 0.95,
    },
    ...(previous && results.cases ? [regressionCriterion(results.cases, previous)] : []),
  ];
}

function regressionCriterion(cases: { id: string; pass: boolean }[], previous: PreviousResults): LaunchCriterion {
  const regressed = cases.filter((c) => !c.pass && previous.cases.find((p) => p.id === c.id)?.pass).map((c) => c.id);
  return {
    id: "regressions",
    label: "No regressions",
    target: `Every case that passed in ${previous.version} still passes`,
    actual: regressed.length ? `${regressed.join(", ")} regressed` : "None",
    pass: regressed.length === 0,
  };
}

/** The agent's own model cost per 1,000 conversations: counted runs only, without grading. */
export function costPer1000(f: { model: string; cases: { runs: { usage: Usage }[] }[] }): number {
  const runs = f.cases.flatMap((c) => c.runs);
  return runs.length === 0 ? 0 : (1000 * runs.reduce((sum, r) => sum + costUsd(f.model, r.usage), 0)) / runs.length;
}
