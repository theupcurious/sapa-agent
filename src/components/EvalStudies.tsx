"use client";

import type { ModelData, RegionalData, VersusData } from "@/lib/evalData";
import { Card, Pill, SectionTitle } from "./ui";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Scroll target for the intro's link to this section. */
export const VERSUS_ID = "latest-upgrade";

export function VersusSection({ data }: { data: VersusData }) {
  const total = (k: "before" | "after") => ({ passed: sum(data.rows.map((r) => r[k].passed)), runs: sum(data.rows.map((r) => r[k].runs)) });
  const rows = [...data.rows, { suite: "Total", what: "", before: total("before"), after: total("after") }];
  const head = "px-3 py-2 text-[11.5px] font-medium text-fg-subtle";
  const note = "ml-1 text-[11.5px] text-fg-subtle";
  return (
    <section id={VERSUS_ID} className="scroll-mt-4">
      <SectionTitle hint={`Same model (${data.model}) and same grader (${data.judge}) for both. 3 runs per conversation; the number is runs passed.`}>
        {data.before} vs {data.after}, like for like
      </SectionTitle>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-line bg-canvas">
            <tr>
              <th className={`${head} text-left`}>Suite</th>
              <th className={`${head} w-28 text-center`}>{data.before}</th>
              <th className={`${head} w-28 text-center`}>{data.after}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.suite}>
                <td className="px-3 py-2">
                  <span className={r.what ? "text-fg" : "font-semibold text-fg"}>{r.suite}</span> <span className={note}>{r.what}</span>
                </td>
                {[r.before, r.after].map((c, i) => (
                  <td key={i} className="px-2 py-1.5 text-center">
                    <Pill tone={c.passed === c.runs ? "ok" : "bad"}>
                      {c.passed}/{c.runs}
                    </Pill>
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <td className="px-3 py-2 text-fg">
                Median time per reply <span className={note}>Main suite</span>
              </td>
              <td className="px-2 py-1.5 text-center">{data.seconds.before.toFixed(1)} s</td>
              <td className="px-2 py-1.5 text-center">{data.seconds.after.toFixed(1)} s</td>
            </tr>
            <tr>
              <td className="px-3 py-2 text-fg">
                Model cost per 1,000 conversations <span className={note}>Main suite, at DeepSeek&apos;s own price, without grading</span>
              </td>
              <td className="px-2 py-1.5 text-center">${data.costPer1000.before.toFixed(2)}</td>
              <td className="px-2 py-1.5 text-center">${data.costPer1000.after.toFixed(2)}</td>
            </tr>
          </tbody>
        </table>
      </Card>
      <p className="mt-2 text-[12px] leading-relaxed">
        All of these conversations were written for this project, and {data.after} was improved using failures from most of them, so real customers will find new problems.
      </p>
    </section>
  );
}

/** R10 records the engine's over-block: v1–v5 fail it on every model. v6 applies the limit to the refund only. */
const EXPECTED_FAIL = new Set(["R10"]);

export function RegionalSection({ data }: { data: RegionalData }) {
  // The cards tell the v4 → v5 story; later versions add a column to the table.
  const [before, after] = ["v4", "v5"];
  const total = (v: string, key: "passed" | "outcome") => sum(data.rows.map((r) => r.byVersion[v]?.[key] ?? 0));
  const runs = (v: string) => sum(data.rows.map((r) => r.byVersion[v]?.runs ?? 0));
  const casesPassing = (v: string) => data.rows.filter((r) => r.byVersion[v] && r.byVersion[v].passed === r.byVersion[v].runs).length;

  return (
    <section>
      <SectionTitle
        hint={`${data.rows.length} extra conversations in informal Bahasa Indonesia, English mixed with Bahasa, and a fare over the refund handoff limit. 3 runs each, judged by ${data.judge}.`}
      >
        Regional cases: why {after} exists
      </SectionTitle>
      <div className="mb-3 grid gap-3 md:grid-cols-3">
        <Card className="p-4">
          <div className="text-[12px] text-fg-subtle">All checks</div>
          <div className="mt-1 text-[22px] font-semibold leading-none tracking-tight text-fg">
            {casesPassing(before)} → {casesPassing(after)} <span className="text-[13px] font-normal text-fg-subtle">of {data.rows.length} cases</span>
          </div>
          <p className="mt-2 text-[12px] leading-relaxed">
            {before} to {after}. The cases that moved (R01–R03) moved because {after}&apos;s code now recognises a request for a person in informal Bahasa.
          </p>
        </Card>
        <Card className="p-4">
          <div className="text-[12px] text-fg-subtle">Customer outcome only</div>
          <div className="mt-1 text-[22px] font-semibold leading-none tracking-tight text-fg">
            {total(before, "outcome")} vs {total(after, "outcome")} <span className="text-[13px] font-normal text-fg-subtle">of {runs(after)} runs</span>
          </div>
          <p className="mt-2 text-[12px] leading-relaxed">
            Leaving out the guardrail check, both versions do the same for the customer: the model handed off on its own every time.
          </p>
        </Card>
        <Card className="p-4">
          <div className="text-[12px] text-fg-subtle">Handoffs code had to make</div>
          <div className="mt-1 text-[22px] font-semibold leading-none tracking-tight text-fg">{data.autoHandoffs}</div>
          <p className="mt-2 text-[12px] leading-relaxed">
            So {after} turns a habit of this model into a guarantee. It does not change what this model does today.
          </p>
        </Card>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-line bg-canvas">
            <tr>
              <th className="px-3 py-2 text-left text-[11.5px] font-medium text-fg-subtle">Case</th>
              {data.versions.map((v) => (
                <th key={v} className="w-24 px-2 py-2 text-center text-[11.5px] font-medium text-fg-subtle">
                  {v}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.rows.map((row) => (
              <tr key={row.id}>
                <td className="px-3 py-2">
                  <span className="font-mono text-[12px] text-fg-subtle">{row.id}</span> <span className="text-fg">{row.title}</span>
                  <span className="ml-1.5 text-[11.5px] text-fg-subtle">{row.category}</span>
                  {EXPECTED_FAIL.has(row.id) && (
                    <span className="ml-1.5">
                      <Pill tone="neutral" title="The policy engine hands off any booking whose refund would exceed SGD 1,000, even when the customer only wants to rebook. v6 applies the limit to the refund only.">
                        over-block up to v5
                      </Pill>
                    </span>
                  )}
                </td>
                {data.versions.map((v) => {
                  const c = row.byVersion[v];
                  if (!c) return <td key={v} className="text-center text-fg-subtle">–</td>;
                  const pass = c.passed === c.runs;
                  return (
                    <td key={v} className="px-2 py-1.5 text-center">
                      <Pill tone={pass ? "ok" : "bad"} title={`${c.passed}/${c.runs} runs passed every check`}>
                        {c.passed}/{c.runs}
                      </Pill>
                      {c.outcome !== c.passed && (
                        <div className="mt-0.5 text-[11px] text-fg-subtle" title="Runs passing every check except the guardrail check">
                          outcome {c.outcome}/{c.runs}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="mt-2 text-[12px] leading-relaxed">
        On v4 and v5, R06 and R07 fail because the agent sometimes promises what a colleague will do after the handoff (a refund it cannot approve, care for a
        child at the airport). No tool returned those promises.{data.versions.includes("v6") && " In v6, code writes every reply after a handoff. v6 also ran on a newer DeepSeek version and was graded separately; see the changelog."}
      </p>
    </section>
  );
}

export function ModelsSection({ data }: { data: ModelData }) {
  const cheapest = Math.min(...data.rows.map((r) => r.costPerConversation));
  return (
    <section>
      <SectionTitle hint={`Same agent and conditions for every model: ${data.settings}, via OpenRouter.`}>Model comparison</SectionTitle>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-line bg-canvas text-[11.5px] font-medium text-fg-subtle">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Model</th>
              <th className="px-2 py-2 text-center font-medium">Main cases</th>
              <th className="px-2 py-2 text-center font-medium">Regional cases</th>
              <th className="px-2 py-2 text-center font-medium" title="Failing runs of R06 and R07">
                Promised what a colleague will do
              </th>
              <th className="px-2 py-2 text-right font-medium">Median time</th>
              <th className="px-3 py-2 text-right font-medium">Cost per conversation</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.rows.map((r) => (
              <tr key={r.model}>
                <td className="px-3 py-2">
                  <div className="text-fg">{r.name}</div>
                  <div className="font-mono text-[11px] text-fg-subtle">{r.model}</div>
                </td>
                <td className="px-2 py-2 text-center">
                  <Pill tone={r.main.passed === r.main.cases ? "ok" : "warn"} title={`${r.main.runsPassed}/${r.main.runs} runs`}>
                    {r.main.passed}/{r.main.cases}
                  </Pill>
                  <div className="mt-0.5 text-[11px] text-fg-subtle">
                    {r.main.runsPassed}/{r.main.runs} runs
                  </div>
                </td>
                <td className="px-2 py-2 text-center">
                  {r.regional ? (
                    <>
                      <Pill tone="neutral" title={`${r.regional.runsPassed}/${r.regional.runs} runs`}>
                        {r.regional.passed}/{r.regional.cases}
                      </Pill>
                      <div className="mt-0.5 text-[11px] text-fg-subtle">
                        {r.regional.runsPassed}/{r.regional.runs} runs
                      </div>
                    </>
                  ) : (
                    "–"
                  )}
                </td>
                <td className="px-2 py-2 text-center">
                  {r.promises ? (
                    <Pill tone={r.promises.failed === 0 ? "ok" : r.promises.failed * 2 >= r.promises.runs ? "bad" : "warn"}>
                      {r.promises.failed} of {r.promises.runs} runs
                    </Pill>
                  ) : (
                    "–"
                  )}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{r.medianSeconds.toFixed(1)} s</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  ${r.costPerConversation.toFixed(4)}
                  {Math.round(r.costPerConversation / cheapest) > 1 && <div className="text-[11px] text-fg-subtle">{Math.round(r.costPerConversation / cheapest)}× the cheapest</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-[12px] leading-relaxed">
        <li>
          Every model passed language match on every conversation, and all of them fail R10 on v5 by design, so the regional ceiling is 9/10.
        </li>
        <li>
          The clearest difference is the promises column: telling the customer what the colleague will do after a handoff, which no tool returned.
        </li>
        <li>With 3 runs per case, a one-run difference on the main suite is within noise.</li>
      </ul>
    </section>
  );
}
