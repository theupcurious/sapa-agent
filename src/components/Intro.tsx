"use client";

import type { AgentVersionId } from "@/agent/types";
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
  version,
  busy,
  onTry,
  onEvals,
  onHide,
}: {
  evals: EvalData;
  version: AgentVersionId;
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

        <VersionFailures evals={evals} version={version} onEvals={onEvals} />
      </div>
    </section>
  );
}

/** Pass rates are nearly identical across versions; which case each one fails is the useful part. */
function VersionFailures({ evals, version, onEvals }: { evals: EvalData; version: AgentVersionId; onEvals: () => void }) {
  const rows = evals.results;
  if (rows.length === 0) return null;
  return (
    <figure className="min-w-0 rounded-xl border border-line bg-canvas px-4 py-3">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-fg">What each version got wrong</span>
        <span className="shrink-0 text-[11.5px] text-fg-subtle">cases passed</span>
      </figcaption>
      <ul className="mt-2 space-y-1.5">
        {rows.map((r) => {
          const failing = r.cases.filter((c) => !c.pass);
          const current = r.version === version;
          return (
            <li key={r.version} className="grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-baseline gap-x-2 text-[12px]" title={VERSION_STORY[r.version].name}>
              <span className={`font-mono font-semibold ${current ? "text-accent" : "text-fg-muted"}`}>{r.version}</span>
              {failing.length === 0 ? (
                <span className="text-ok">✓ Every case passes</span>
              ) : (
                <ul className="min-w-0">
                  {failing.map((c) => (
                    <li key={c.id} className="text-fg">
                      <span aria-label="Failed" className="text-bad">
                        ✗
                      </span>{" "}
                      {c.title}{" "}
                      <span className="whitespace-nowrap text-fg-subtle">
                        ({c.runs.filter((x) => !x.pass).length} of {c.runs.length} runs)
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <span className="font-mono tabular-nums text-fg-muted">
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
