import type { ReactNode } from "react";

export type Tone = "neutral" | "accent" | "ok" | "warn" | "bad";

const TONES: Record<Tone, string> = {
  neutral: "bg-subtle text-fg-muted ring-line",
  accent: "bg-accent-soft text-accent ring-accent/20",
  ok: "bg-ok-soft text-ok ring-ok/20",
  warn: "bg-warn-soft text-warn ring-warn/20",
  bad: "bg-bad-soft text-bad ring-bad/20",
};

export function Pill({ tone = "neutral", mono, children, title }: { tone?: Tone; mono?: boolean; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-px text-[11px] font-medium ring-1 ring-inset ${mono ? "font-mono" : ""} ${TONES[tone]}`}>
      {children}
    </span>
  );
}

/** Guardrail outcome to pill tone: a block is the serious one; filtered and enforced are the system doing its job. */
export const OUTCOME_TONE: Record<string, Tone> = { blocked: "bad", filtered: "warn", enforced: "ok" };

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-3">
      <h3 className="text-[15px] font-semibold text-fg">{children}</h3>
      {hint && <p className="mt-0.5 text-[13px] text-fg-subtle">{hint}</p>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-line bg-surface ${className}`}>{children}</div>;
}
