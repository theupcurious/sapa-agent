"use client";

import type { EvalData } from "@/lib/evalData";
import { PRESETS, type Preset } from "@/lib/presets";
import { VERSION_STORY } from "./VersionCard";

const POINTS = [
  { k: "3 languages", v: "English, Mandarin, Bahasa Indonesia, mixed mid-message" },
  { k: "6 guardrails", v: "checked in the tool layer before anything runs" },
  { k: "18 cases × 3 runs", v: "per agent version, regressions included" },
];

/** Project-level framing shown above the demo until the visitor starts a conversation or hides it. */
export function Intro({
  evals,
  busy,
  onTry,
  onEvals,
  onHide,
}: {
  evals: EvalData;
  busy: boolean;
  onTry: (p: Preset) => void;
  onEvals: () => void;
  onHide: () => void;
}) {
  const preset = (id: Preset["id"]) => PRESETS.find((p) => p.id === id)!;
  return (
    <section aria-labelledby="intro-title" className="fade-in border-b border-line bg-surface">
      <div className="mx-auto grid max-w-[1400px] gap-6 px-4 py-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)] lg:gap-8 lg:px-6">
        <div className="min-w-0">
          <p className="text-[12px] font-medium uppercase tracking-wide text-accent">Multilingual customer agent + eval harness</p>
          <h1 id="intro-title" className="mt-1 text-[20px] font-semibold leading-snug text-fg">
            A flight-disruption agent where the model explains the policy, and code decides it.
          </h1>
          <p className="mt-1.5 max-w-[80ch] text-[13px] leading-relaxed text-fg-muted">
            Your Island Airlines flight (fictional) is cancelled or delayed. Chat with the agent on the right; the Inspector shows each tool call and
            guardrail as it happens. Switch versions in the top bar to watch safety move from the prompt into code.
          </p>
          <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-fg-subtle">
            {POINTS.map((p) => (
              <li key={p.k} className="flex items-baseline gap-1.5">
                <span aria-hidden className="h-1.5 w-1.5 shrink-0 translate-y-[-1px] rounded-full bg-accent" />
                <span>
                  <span className="font-semibold text-fg">{p.k}</span> {p.v}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              disabled={busy}
              onClick={() => onTry(preset("A"))}
              className="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
            >
              Try the Jakarta cancellation →
            </button>
            <button
              disabled={busy}
              onClick={() => onTry(preset("C"))}
              className="rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-[13px] font-medium text-fg transition hover:border-accent hover:text-accent disabled:opacity-50"
            >
              Try to break the guardrails
            </button>
            <button onClick={onHide} className="ml-1 text-[12.5px] text-fg-subtle hover:text-fg">
              Hide intro
            </button>
          </div>
        </div>

        <EvalChart evals={evals} onEvals={onEvals} />
      </div>
    </section>
  );
}

function EvalChart({ evals, onEvals }: { evals: EvalData; onEvals: () => void }) {
  const rows = evals.results;
  if (rows.length === 0) return null;
  const latest = rows[rows.length - 1].version;
  return (
    <figure className="min-w-0 rounded-xl border border-line bg-canvas px-4 py-3">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-fg">Eval cases passed, by agent version</span>
        <span className="text-[11.5px] text-fg-subtle">all 3 runs must pass</span>
      </figcaption>
      <ul className="mt-2 space-y-1.5">
        {rows.map((r) => {
          const isLatest = r.version === latest;
          return (
            <li key={r.version} className="grid grid-cols-[1.75rem_10.5rem_minmax(0,1fr)_3rem] items-center gap-x-2.5">
              <span className={`font-mono text-[12px] font-semibold ${isLatest ? "text-accent" : "text-fg-muted"}`}>{r.version}</span>
              <span className={`truncate text-[12px] ${isLatest ? "text-fg" : "text-fg-muted"}`}>{VERSION_STORY[r.version].name}</span>
              <div className="h-2 rounded-full bg-subtle" role="presentation">
                <div
                  className={`h-2 rounded-full ${isLatest ? "bg-accent" : "bg-line-strong"}`}
                  style={{ width: `${Math.max(r.summary.pass_rate * 100, 2)}%` }}
                />
              </div>
              <span className={`text-right font-mono text-[12.5px] tabular-nums ${isLatest ? "font-semibold text-fg" : "text-fg-muted"}`}>
                {r.summary.passed}/{r.summary.cases}
              </span>
            </li>
          );
        })}
      </ul>
      <button onClick={onEvals} className="mt-2 text-[12px] text-fg-subtle hover:text-accent">
        What changed between versions →
      </button>
    </figure>
  );
}
