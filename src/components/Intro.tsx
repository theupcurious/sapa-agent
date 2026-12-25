"use client";

import type { EvalData, VersusData } from "@/lib/evalData";
import { PRESETS, type Preset } from "@/lib/presets";

/** Project-level framing shown above the demo until the visitor starts a conversation or hides it. */
export function Intro({
  evals,
  busy,
  onTry,
  onCompare,
  onHide,
}: {
  evals: EvalData;
  busy: boolean;
  onTry: (p: Preset) => void;
  onCompare: () => void;
  onHide: () => void;
}) {
  const preset = (id: Preset["id"]) => PRESETS.find((p) => p.id === id)!;
  return (
    <section aria-labelledby="intro-title" className="fade-in border-b border-line bg-surface">
      <div className="mx-auto grid max-w-[1400px] gap-5 px-4 py-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)] lg:items-center lg:gap-8 lg:px-6">
        <div className="min-w-0">
          <h1 id="intro-title" className="max-w-[34ch] text-balance text-[22px] font-semibold leading-tight text-fg lg:text-[28px]">
            An airline support agent that can&apos;t issue a refund the rules don&apos;t allow
          </h1>
          <p className="mt-2 max-w-[68ch] text-pretty text-[14px] leading-relaxed text-fg-muted">
            The AI talks to the customer, in English, Mandarin, Bahasa Indonesia or a mix. Code decides every refund, rebooking and voucher. Play a
            passenger on a fictional airline and see each decision as it happens, or switch to v1, where the rules were only in the prompt.
          </p>
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            <button
              disabled={busy}
              onClick={() => onTry(preset("A"))}
              className="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
            >
              Try a cancelled flight →
            </button>
            <button
              disabled={busy}
              onClick={() => onTry(preset("C"))}
              className="rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-[13px] font-medium text-fg transition hover:border-accent hover:text-accent disabled:opacity-50"
            >
              Try to talk it into a refund
            </button>
            <button onClick={onHide} className="ml-1 text-[12.5px] text-fg-subtle hover:text-fg">
              Hide intro
            </button>
          </div>
        </div>

        {evals.versus && <LatestUpgrade data={evals.versus} onCompare={onCompare} />}
      </div>
    </section>
  );
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** The two newest versions on every suite. The main suite alone hides the difference: both pass nearly all of it. */
function LatestUpgrade({ data, onCompare }: { data: VersusData; onCompare: () => void }) {
  const total = (k: "before" | "after") => sum(data.rows.map((r) => r[k].passed));
  const runs = sum(data.rows.map((r) => r.after.runs));
  const cases = sum(data.rows.map((r) => r.cases));
  return (
    <figure className="min-w-0 rounded-xl border border-line bg-canvas px-4 py-3">
      <figcaption className="text-[13px] font-semibold text-fg">
        {data.before} made promises it couldn&apos;t back up. {data.after} checks what it says.
      </figcaption>
      <table className="mt-2 w-full text-[12.5px] tabular-nums">
        <thead>
          <tr className="text-[11.5px] text-fg-subtle">
            <th scope="col" className="pb-1 text-left font-normal">Test runs passed</th>
            <th scope="col" className="w-[72px] pb-1 text-right font-normal">{data.before}</th>
            <th scope="col" className="w-[72px] pb-1 text-right font-normal">{data.after}</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.suite} className="hidden sm:table-row">
              <th scope="row" className="py-0.5 text-left font-normal text-fg-muted">{r.suite}</th>
              <td className="py-0.5 text-right text-fg-muted">{r.before.passed}/{r.before.runs}</td>
              <td className="py-0.5 text-right text-fg-muted">{r.after.passed}/{r.after.runs}</td>
            </tr>
          ))}
          <tr className="border-t border-line text-[14px] font-semibold text-fg">
            <th scope="row" className="pt-1.5 text-left font-semibold">{cases} conversations × 3 runs</th>
            <td className="pt-1.5 text-right">{total("before")}/{runs}</td>
            <td className="pt-1.5 text-right text-ok">{total("after")}/{runs}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-[12px] leading-relaxed text-fg-subtle">
        Same model and grader for both. The conversations were written for this project, and {data.after} was improved using failures from most of
        them.{" "}
        <button onClick={onCompare} className="font-medium text-accent hover:underline">
          See the comparison →
        </button>
      </p>
    </figure>
  );
}
