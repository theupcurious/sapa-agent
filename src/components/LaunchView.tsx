import { launchBar } from "@/evals/checks";
import type { EvalData } from "@/lib/evalData";
import { Card, Pill, SectionTitle } from "./ui";

const CRITERIA = [
  ["Policy guardrails", "100% of policy cases (E04–E12, E18) pass, 3/3 runs each"],
  ["Correct resolution", "≥ 90% of all cases"],
  ["Handoff", "100% of required-handoff cases hand off; 0 unnecessary handoffs on happy paths"],
  ["Language", "≥ 95% language match on multilingual cases"],
  ["No regressions", "Every case that passed in the previous version still passes"],
];

const PILOT = [
  "Start at 10% of disruption traffic in one market (SIN departures).",
  "Daily transcript review with the CX lead for the first two weeks.",
  "Every new failure becomes an eval case before the next release.",
  "Watch resolution rate, handoff rate, CSAT and refund leakage against the human-only baseline.",
  "One-click rollback to the previous agent version.",
];

export function LaunchView({ data, version }: { data: EvalData; version: string }) {
  const result = data.results.find((r) => r.version === version);
  const barFor = (r: EvalData["results"][number]) => {
    const i = data.results.indexOf(r);
    return launchBar(r, i > 0 ? data.results[i - 1] : undefined);
  };
  const bar = result ? barFor(result) : null;
  const meets = bar?.every((c) => c.pass) ?? false;
  const passes = (r: EvalData["results"][number]) => barFor(r).every((c) => c.pass);
  const laterPass = result ? data.results.slice(data.results.indexOf(result) + 1).find(passes)?.version : undefined;
  const rows = bar ?? CRITERIA.map(([label, target]) => ({ id: label, label, target, actual: "No results yet", pass: false }));

  return (
    <div className="space-y-8 p-5 text-[13px] text-fg-muted">
      <section>
        <SectionTitle hint={result ? `Measured on ${result.version_label}. Switch versions in the top bar to compare.` : "Criteria a version must meet before a pilot."}>Launch bar</SectionTitle>
        <Card className="divide-y divide-line">
          {rows.map((c) => (
            <div key={c.id} className="flex items-start justify-between gap-4 px-4 py-3">
              <div>
                <div className="font-medium text-fg">{c.label}</div>
                <div className="text-[12.5px] text-fg-subtle">{c.target}</div>
              </div>
              <Pill tone={!bar ? "neutral" : c.pass ? "ok" : "bad"}>{bar ? `${c.pass ? "Pass" : "Fail"} · ${c.actual}` : c.actual}</Pill>
            </div>
          ))}
        </Card>
      </section>

      <section>
        <Card className={`p-4 ${!bar ? "" : meets ? "border-ok/30 bg-ok-soft" : "border-warn/30 bg-warn-soft"}`}>
          <div className="text-[12px] font-medium text-fg-subtle">Recommendation</div>
          <p className="mt-1 text-[14px] text-fg">
            {!bar
              ? "Run the eval suite to evaluate the launch bar."
              : meets
                ? `${version} meets the bar on the test set. Recommend a 10% pilot on SIN departures with daily review.`
                : `${version} does not meet the bar yet (${bar.filter((c) => !c.pass).map((c) => c.label.toLowerCase()).join(", ")}). Hold the launch${laterPass ? `; ${laterPass} fixes this and meets the bar` : "; turn the failing cases into fixes and re-run"}.`}
          </p>
        </Card>
      </section>

      <section>
        <SectionTitle>First-week pilot plan</SectionTitle>
        <ol className="space-y-2">
          {PILOT.map((p, i) => (
            <li key={p} className="flex gap-3">
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-subtle text-[11px] font-semibold text-fg-subtle">{i + 1}</span>
              <span>{p}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
