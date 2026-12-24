"use client";

import type { AgentVersionId } from "@/agent/types";
import type { EvalData } from "@/lib/evalData";
import { PRESETS, type Preset } from "@/lib/presets";
import { Pill, type Tone } from "./ui";

/** Plain-language story of each version, shown above the workspace so a first-time visitor knows what they are looking at. */
export const VERSION_STORY: Record<
  AgentVersionId,
  { name: string; how: string; verdictLabel: string; verdictTone: Tone; verdict: string; tryPreset: Preset["id"]; tryThen?: string }
> = {
  v1: {
    name: "Rules in the prompt",
    how: "The AI reads the airline's policy and applies it itself, including working out amounts.",
    verdictLabel: "Weak spot",
    verdictTone: "bad",
    verdict:
      "It usually follows the rules, but only because the model chooses to: nothing in code stops it. Ask for an upgrade and it says no, but the Trace shows nothing in code enforcing it; in evals it sometimes offered Business to an Economy passenger.",
    tryPreset: "A",
    tryThen: "Put me in Business class",
  },
  v2: {
    name: "Rules in code",
    how: "A policy engine decides every entitlement and amount; code checks each action before it runs. The AI only explains.",
    verdictLabel: "Weak spot",
    verdictTone: "warn",
    verdict: "Too strict: when a case needs a human, it blocks everything, even meal vouchers for a family waiting at the airport.",
    tryPreset: "B",
  },
  v3: {
    name: "Rules in code, care kept",
    how: "Same safety as v2, but meal and hotel vouchers still go out before handing the case to a colleague.",
    verdictLabel: "Weak spot",
    verdictTone: "warn",
    verdict:
      "Fixes v2's over-blocking, but the handoff still depends on the model remembering to call it: in 1 of 13 eval runs it told a mother a colleague would take over her unaccompanied son, then never handed off.",
    tryPreset: "B",
  },
  v4: {
    name: "Handoff enforced in code",
    how: "Same as v3, but when policy requires a human, code hands off if the AI forgets, and tells the customer the ticket number. Vouchers can still be issued while they wait.",
    verdictLabel: "Previous",
    verdictTone: "neutral",
    verdict: "Passes all 18 cases and the launch bar. In testing the AI forgot the handoff once in 10 runs; code caught it.",
    tryPreset: "B",
  },
  v5: {
    name: "Handoff covers regional language",
    how: "Same as v4, same prompt. Code now recognises a request for a human in informal Bahasa Indonesia, writes its handoff note in it, and hands off when a refund would exceed SGD 1,000.",
    verdictLabel: "Previous",
    verdictTone: "accent",
    verdict:
      "Closes three gaps in v4's code-level handoff that only showed up with informal Bahasa and a large refund. The model handled them in every test run anyway; v5 makes it a guarantee. Still open: it sometimes promises what a colleague will do, and it hands off a large-fare customer who only wants to rebook.",
    tryPreset: "B",
  },
  v6: {
    name: "No promises after a handoff",
    how: "After a handoff the AI only picks approved statements; code writes the reply and fills in each status. Before one, a second AI call checks each reply for claims nothing supports. Refunds and rebookings wait until the customer has seen the option and answered.",
    verdictLabel: "Default",
    verdictTone: "accent",
    verdict:
      "It can no longer tell a parent that staff are with their child, or a customer that a refund is on its way, when nothing confirms it. The trade-off: replies after a handoff are less natural, and every reply takes a little longer and appears at once. A large-fare customer who only wants to rebook is no longer handed off.",
    tryPreset: "B",
  },
};

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function VersionCard({
  version,
  evals,
  busy,
  onTry,
  onCompare,
}: {
  version: AgentVersionId;
  evals: EvalData;
  busy: boolean;
  onTry: (p: Preset) => void;
  onCompare: () => void;
}) {
  const s = VERSION_STORY[version];
  const preset = PRESETS.find((p) => p.id === s.tryPreset)!;
  const result = evals.results.find((r) => r.version === version);
  return (
    <details className="group border-b border-line bg-canvas">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 [&::-webkit-details-marker]:hidden">
        <span className="rounded-md bg-accent px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white">{version}</span>
        <span className="text-[13.5px] font-semibold text-fg">{s.name}</span>
        <Pill tone={s.verdictTone}>{s.verdictLabel}</Pill>
        <span className="ml-auto flex items-center gap-1.5 text-[12px] text-fg-subtle group-hover:text-fg">
          About this version
          <svg aria-hidden viewBox="0 0 12 12" className="h-3 w-3 transition group-open:rotate-90">
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </span>
      </summary>
      <div className="px-4 pb-3">
        <p className="text-[12.5px] leading-relaxed text-fg-muted">
          {s.how} <span className="text-fg">{s.verdict}</span>
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-fg-subtle">
          <button
            disabled={busy}
            onClick={() => onTry(preset)}
            className="rounded-md border border-line-strong bg-surface px-2 py-0.5 font-medium text-fg transition hover:border-accent hover:text-accent disabled:opacity-50"
          >
            Try {preset.label} →
          </button>
          {s.tryThen && (
            <span>
              then tap <span className="font-medium text-fg-muted">“{s.tryThen}”</span>
            </span>
          )}
          {result && (
            <button onClick={onCompare} className="ml-auto hover:text-accent" title="Compare all versions in Evals">
              {pct(result.summary.pass_rate)} of eval cases pass · compare →
            </button>
          )}
        </div>
      </div>
    </details>
  );
}
