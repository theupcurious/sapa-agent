"use client";

import { useState } from "react";
import type { SessionState, TraceEvent } from "@/agent/types";
import { Card, OUTCOME_TONE, Pill } from "./ui";
import type { TurnTrace } from "./useAgent";

type Call = Extract<TraceEvent, { type: "tool_call" }>;
type Result = Extract<TraceEvent, { type: "tool_result" }>;
type Guard = Extract<TraceEvent, { type: "guardrail" }>;

function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-medium text-fg-subtle">{label}</div>
      <pre className="max-h-64 overflow-auto rounded-md border border-line bg-canvas p-2.5 font-mono text-[11.5px] leading-relaxed text-fg-muted">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

function ToolRow({ step, call, result, guardrails }: { step: number; call: Call; result?: Result; guardrails: Guard[] }) {
  const error = result?.is_error ? (result.output as { error?: string }).error : null;
  return (
    <li className="group">
      <details>
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-2.5 hover:bg-canvas">
          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-subtle text-[10.5px] font-semibold text-fg-subtle">{step}</span>
          <span className="font-mono text-[12.5px] font-medium text-fg">{call.name}</span>
          <span className="ml-auto flex items-center gap-2">
            {!result ? (
              <Pill tone="accent">running</Pill>
            ) : error ? (
              <Pill tone="bad">{error}</Pill>
            ) : (
              <span className="text-[12px] text-fg-subtle">{result.ms} ms</span>
            )}
            <svg aria-hidden viewBox="0 0 12 12" className="h-3 w-3 text-fg-subtle transition group-open:rotate-90">
              <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </span>
        </summary>
        <div className="grid gap-3 px-4 pb-3 pl-12 md:grid-cols-2">
          <Json label="Input" value={call.input} />
          {result && <Json label="Output" value={result.output} />}
        </div>
      </details>
      {guardrails.length > 0 && (
        <div className="space-y-1.5 px-4 pb-2.5 pl-12">
          {guardrails.map((g, i) => (
            <div key={i} className="flex items-start gap-2 text-[12.5px] leading-snug text-fg-muted">
              <Pill tone={OUTCOME_TONE[g.outcome]} mono>
                {g.id} · {g.outcome}
              </Pill>
              <span className="pt-px">{g.detail}</span>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

/** Scroll target for "Open in trace" under a chat reply. */
export const traceTurnId = (turn: number) => `trace-turn-${turn}`;

function Turn({ t }: { t: TurnTrace }) {
  const calls = t.events.filter((e): e is Call => e.type === "tool_call");
  const results = new Map(t.events.filter((e): e is Result => e.type === "tool_result").map((e) => [e.id, e]));
  // Guardrail events are emitted right before their tool_result; attach them to the preceding call.
  const byCall = new Map<string, Guard[]>();
  let current: string | null = null;
  for (const e of t.events) {
    if (e.type === "tool_call") current = e.id;
    if (e.type === "guardrail" && current) byCall.set(current, [...(byCall.get(current) ?? []), e]);
  }
  const final = t.events.find((e) => e.type === "final") as Extract<TraceEvent, { type: "final" }> | undefined;
  const handoff = t.events.find((e) => e.type === "handoff") as Extract<TraceEvent, { type: "handoff" }> | undefined;
  const error = t.events.find((e) => e.type === "error") as Extract<TraceEvent, { type: "error" }> | undefined;

  return (
    <Card className="fade-in overflow-hidden">
      <div className="border-b border-line px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <h4 className="text-[14px] font-semibold text-fg">Turn {t.turn}</h4>
          {final ? (
            <span className="truncate text-[12px] text-fg-subtle">
              {final.rounds} round{final.rounds === 1 ? "" : "s"} · {(final.ms / 1000).toFixed(1)} s ·{" "}
              {(final.usage.input_tokens + final.usage.cache_read_input_tokens + final.usage.cache_creation_input_tokens).toLocaleString()} in /{" "}
              {final.usage.output_tokens.toLocaleString()} out · <span className="font-mono">{final.model}</span>
            </span>
          ) : (
            !error && <Pill tone="accent">in progress</Pill>
          )}
        </div>
        <p className="mt-1 truncate text-[13px] text-fg-muted">
          <span className="text-fg-subtle">Customer:</span> {t.userText}
        </p>
      </div>
      {calls.length === 0 && final && <p className="px-4 py-2.5 text-[13px] text-fg-subtle">Answered without tools.</p>}
      {calls.length > 0 && (
        <ol className="divide-y divide-line">
          {calls.map((c, i) => (
            <ToolRow key={c.id} step={i + 1} call={c} result={results.get(c.id)} guardrails={byCall.get(c.id) ?? []} />
          ))}
        </ol>
      )}
      {handoff && (
        <div className="border-t border-line bg-accent-soft/60 px-4 py-3 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone="accent">Handoff</Pill>
            <span className="font-mono text-[12px] text-fg">{handoff.ticket}</span>
            <span className="text-fg-subtle">{handoff.reason}</span>
          </div>
          <p className="mt-1.5 text-fg-muted">{handoff.summary}</p>
        </div>
      )}
      {error && <div className="border-t border-line bg-bad-soft px-4 py-2.5 text-[13px] text-bad">{error.message}</div>}
    </Card>
  );
}

function Fact({ label, value, attention }: { label: string; value: string; attention?: boolean }) {
  return (
    <div className="min-w-0 px-3 py-2">
      <div className="text-[11px] text-fg-subtle">{label}</div>
      <div className={`truncate text-[13px] font-medium ${attention ? "text-warn" : "text-fg"}`}>{value}</div>
    </div>
  );
}

export function TraceView({ turns, session }: { turns: TurnTrace[]; session: SessionState | null }) {
  const [hintSeen, setHintSeen] = useState(false);
  if (turns.length === 0) {
    return (
      <div className="mx-auto max-w-lg px-6 py-16 text-center">
        <div className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-accent-soft text-accent">
          <svg aria-hidden viewBox="0 0 20 20" className="h-5 w-5 fill-none stroke-current" strokeWidth="1.6">
            <path d="M3 5h14M3 10h9M3 15h11" strokeLinecap="round" />
          </svg>
        </div>
        <h3 className="mt-4 text-[15px] font-semibold text-fg">No turns yet</h3>
        <p className="mt-1.5 text-[13px] leading-relaxed text-fg-subtle">
          Start a conversation in the chat. Each turn appears here with its tool calls, their inputs and outputs, the guardrails that fired and any
          handoff. Amounts come from the policy engine, so every number in a reply traces back to a tool result.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-4 p-4">
      {turns.length === 1 && !hintSeen && (
        <div className="fade-in flex items-start gap-3 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-[12.5px] leading-relaxed text-fg-muted">
          <p className="flex-1">
            <span className="font-medium text-fg">This is the Inspector.</span> Each step the agent takes is listed below: click a tool call to see its
            input and output. Guardrail pills show code stepping in: red blocked an action, amber trimmed it, green enforced a rule.
          </p>
          <button onClick={() => setHintSeen(true)} aria-label="Dismiss hint" className="shrink-0 text-fg-subtle hover:text-fg">
            ×
          </button>
        </div>
      )}
      {session && (
        <Card className="grid grid-cols-2 divide-line sm:grid-cols-3 sm:divide-x xl:grid-cols-6">
          <Fact label="Verified" value={session.verified_ref ?? "No"} attention={!session.verified_ref} />
          <Fact label="Failed auth" value={String(session.failed_auth)} attention={session.failed_auth > 0} />
          <Fact label="Human requests" value={String(session.human_requests)} attention={session.human_requests >= 2} />
          <Fact label="Issued" value={session.issued.length ? session.issued.map((x) => x.split(":").pop()).join(", ") : "None"} />
          <Fact label="Rebooked" value={session.rebooked ? `${session.rebooked.flight_no} ${session.rebooked.cabin}` : "No"} />
          <Fact label="Handed off" value={session.handed_off ? session.handoff_ticket ?? "Yes" : "No"} attention={session.handed_off} />
        </Card>
      )}
      {turns.map((t) => (
        <div key={t.turn} id={traceTurnId(t.turn)} className="scroll-mt-4">
          <Turn t={t} />
        </div>
      ))}
    </div>
  );
}
