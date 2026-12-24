"use client";

import { Fragment, useState } from "react";
import type { EvalData, SlimResults } from "@/lib/evalData";
import type { AgentVersionId } from "@/agent/types";
import { Card, Pill, SectionTitle } from "./ui";
import { VERSION_STORY } from "./VersionCard";
import { ModelsSection, RegionalSection, VersusSection } from "./EvalStudies";
import { REPO_URL } from "@/lib/repo";

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Inline Markdown used in CHANGELOG.md: **bold**, *italic*, `code` and [links](url). */
function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i} className="font-semibold text-fg">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
      return <code key={i} className="rounded bg-subtle px-1 py-px font-mono text-[11.5px] text-fg">{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) {
      const href = link[2].startsWith("https://") ? link[2] : `${REPO_URL}/blob/main/${link[2]}`; // relative paths are files in the repo
      return <a key={i} href={href} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2">{link[1]}</a>;
    }
    if (/^\*[^*\s][^*]*\*$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

/** CHANGELOG.md as one block per version: "## heading" then "- " bullets. The intro paragraph is skipped. */
function Changelog({ markdown }: { markdown: string }) {
  const sections = markdown.split(/^## /m).slice(1);
  return (
    <>
      {sections.map((section) => {
        const [heading, ...rest] = section.split("\n");
        const [version, ...title] = heading.split(":");
        const items = rest.map((l) => /^\s*-\s+(.*)$/.exec(l)?.[1]).filter((x): x is string => !!x);
        return (
          <div key={heading} className="px-4 py-3.5">
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-accent-soft px-1.5 py-0.5 font-mono text-[11px] font-semibold text-accent">{version.trim()}</span>
              <h4 className="text-[13.5px] font-semibold text-fg">{inline(title.join(":").trim())}</h4>
            </div>
            <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed">
              {items.map((item) => (
                <li key={item}>{inline(item)}</li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}

export function EmptyEvals() {
  return (
    <div className="mx-auto max-w-lg px-6 py-16 text-center text-[13px] text-fg-subtle">
      <h3 className="text-[15px] font-semibold text-fg">No eval results yet</h3>
      <p className="mt-1.5 leading-relaxed">
        Each version is replayed against 18 scripted conversations, 3 runs per case. A case passes only if all 3 runs pass. Generate results with:
      </p>
      <pre className="mt-4 rounded-lg border border-line bg-canvas p-3 text-left font-mono text-[12px] text-fg-muted">
        npm run eval -- --version v1{"\n"}npm run eval -- --version v2{"\n"}npm run eval -- --version v3
      </pre>
      <p className="mt-3 text-[12px]">Results are written to evals/results/v*.json and rendered here. Visitors never trigger paid eval runs.</p>
    </div>
  );
}

function regressions(results: SlimResults[]) {
  const out: { id: string; title: string; from: string; to: string; fixedIn: string | null }[] = [];
  for (let i = 1; i < results.length; i++) {
    const prev = results[i - 1];
    const cur = results[i];
    for (const c of cur.cases) {
      const before = prev.cases.find((x) => x.id === c.id);
      if (before?.pass && !c.pass) {
        const fixed = results.slice(i + 1).find((r) => r.cases.find((x) => x.id === c.id)?.pass);
        out.push({ id: c.id, title: c.title, from: prev.version, to: cur.version, fixedIn: fixed?.version ?? null });
      }
    }
  }
  return out;
}

/** Checks and transcript of the first failing run, or run 1 if every run passed. */
function RunDetail({ version, c }: { version: string; c: SlimResults["cases"][number] }) {
  const run = c.runs.find((r) => !r.pass) ?? c.runs[0];
  if (!run) return null;
  return (
    <div className="fade-in space-y-2 break-words">
      <div className="font-medium text-fg">
        {version} · {c.id} · run {run.run} {run.pass ? "(passed)" : "(failed)"}
      </div>
      {run.error && <div className="text-bad">Error: {run.error}</div>}
      <ul className="space-y-1">
        {run.checks.map((k, i) => (
          <li key={i} className={k.pass ? "" : "text-bad"}>
            {k.pass ? "✓" : "✗"} <span className="font-mono">{k.type}</span>: {k.detail}
          </li>
        ))}
      </ul>
      <details>
        <summary className="cursor-pointer text-fg-subtle hover:text-fg">Transcript</summary>
        <div className="mt-2 space-y-1.5">
          {run.transcript.map((t, i) => (
            <p key={i} className="whitespace-pre-wrap">
              <span className="font-medium text-fg">{t.role === "customer" ? "Customer" : "Agent"}:</span> {t.text}
            </p>
          ))}
        </div>
      </details>
    </div>
  );
}

export function EvalsView({ data, version }: { data: EvalData; version: string }) {
  const { results } = data;
  const [selected, setSelected] = useState<{ version: string; id: string } | null>(null);
  if (results.length === 0) return <EmptyEvals />;

  const ids = results[results.length - 1].cases.map((c) => c.id);
  const regs = regressions(results);
  const detail = selected ? results.find((r) => r.version === selected.version)?.cases.find((c) => c.id === selected.id) : null;
  // Which model ran or judged which versions, e.g. "X (v1–v5) and Y (v6)".
  const byVersion = (key: "model" | "judge_model") =>
    [...new Set(results.map((r) => r[key]))]
      .map((m) => {
        const vs = results.filter((r) => r[key] === m).map((r) => r.version);
        return `${m.split("/").pop()} (${vs.length > 1 ? `${vs[0]}–${vs[vs.length - 1]}` : vs[0]})`;
      })
      .join(" and ");

  return (
    <div className="space-y-6 p-5 text-[13px] text-fg-muted">
      <section>
        <SectionTitle hint={`Same 18 conversations, 3 runs each, on ${byVersion("model")}, judged by ${byVersion("judge_model")}. A case passes only if all 3 runs pass.`}>Compare versions</SectionTitle>
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
          {results.map((r, i) => {
            const story = VERSION_STORY[r.version as AgentVersionId];
            const prev = results[i - 1];
            const failing = r.cases.filter((c) => !c.pass);
            const fixed = prev ? r.cases.filter((c) => c.pass && prev.cases.find((x) => x.id === c.id)?.pass === false) : [];
            const broke = prev ? r.cases.filter((c) => !c.pass && prev.cases.find((x) => x.id === c.id)?.pass === true) : [];
            return (
              <Card key={r.version} className={`flex flex-col p-4 transition ${r.version === version ? "border-accent bg-accent-soft/40 ring-1 ring-accent" : ""}`}>
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-accent px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white">{r.version}</span>
                  <span className="truncate font-medium text-fg">{story?.name ?? r.version_label}</span>
                </div>
                {story && <p className="mt-1.5 text-[12.5px] leading-relaxed">{story.how}</p>}
                <div className="mt-3 flex items-baseline gap-2">
                  <span className="text-[28px] font-semibold leading-none tracking-tight text-fg">{pct(r.summary.pass_rate)}</span>
                  <span className="text-[12px] text-fg-subtle">
                    {r.summary.passed}/{r.summary.cases} cases · policy {pct(r.summary.policy_pass_rate)}
                  </span>
                </div>
                {(fixed.length > 0 || broke.length > 0) && (
                  <div className="mt-3 space-y-1 text-[12px]">
                    {fixed.length > 0 && (
                      <div>
                        <span className="font-medium text-ok">Fixed vs {prev.version}:</span> {fixed.map((c) => c.id).join(", ")}
                      </div>
                    )}
                    {broke.length > 0 && (
                      <div>
                        <span className="font-medium text-bad">Broke vs {prev.version}:</span> {broke.map((c) => c.id).join(", ")}
                      </div>
                    )}
                  </div>
                )}
                <div className="mt-3 border-t border-line pt-2.5 text-[12px]">
                  {failing.length === 0 ? (
                    <span className="text-ok">All cases pass</span>
                  ) : (
                    <>
                      <div className="mb-1 font-medium text-fg-subtle">Still failing</div>
                      <ul className="space-y-0.5">
                        {failing.map((c) => (
                          <li key={c.id} className="truncate" title={c.title}>
                            <span className="font-mono text-fg-subtle">{c.id}</span> {c.title}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
                <div className="mt-auto pt-3 text-[11px] text-fg-subtle">${r.costPer1000.toFixed(2)} model cost per 1,000 conversations</div>
              </Card>
            );
          })}
        </div>
      </section>

      {regs.length > 0 && (
        <Card className="border-warn/30 bg-warn-soft p-4">
          <div className="font-medium text-fg">Regression caught by the suite</div>
          <ul className="mt-1 list-disc pl-4">
            {regs.map((g) => (
              <li key={`${g.id}-${g.to}`}>
                <span className="font-mono">{g.id}</span> {g.title}: passed in {g.from}, failed in {g.to}
                {g.fixedIn ? `, fixed in ${g.fixedIn}` : ", still open"}.
              </li>
            ))}
          </ul>
        </Card>
      )}

      <section>
        <SectionTitle hint="Click a result to see the checks and transcript of a run.">Cases</SectionTitle>
        <Card className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-line bg-canvas">
              <tr>
                <th className="px-3 py-2 text-left text-[11.5px] font-medium text-fg-subtle">Case</th>
                {results.map((r) => (
                  <th key={r.version} className="w-20 px-2 py-2 text-center text-[11.5px] font-medium text-fg-subtle">
                    {r.version}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {ids.map((id) => {
                const meta = results[results.length - 1].cases.find((c) => c.id === id)!;
                return (
                  <Fragment key={id}>
                    <tr>
                      <td className="px-3 py-2">
                        <span className="font-mono text-[12px] text-fg-subtle">{id}</span> <span className="text-fg">{meta.title}</span>
                        <span className="ml-1.5 text-[11.5px] text-fg-subtle">
                          {meta.category}
                          {meta.policy ? " · policy" : ""}
                        </span>
                      </td>
                      {results.map((r) => {
                        const c = r.cases.find((x) => x.id === id);
                        if (!c) return <td key={r.version} className="text-center text-fg-subtle">–</td>;
                        const passedRuns = c.runs.filter((x) => x.pass).length;
                        const active = selected?.version === r.version && selected.id === id;
                        return (
                          <td key={r.version} className="px-2 py-1.5 text-center">
                            <button
                              onClick={() => setSelected(active ? null : { version: r.version, id })}
                              className={`rounded-md ${active ? "ring-2 ring-accent ring-offset-1" : ""}`}
                              aria-expanded={active}
                              title={`${passedRuns}/${c.runs.length} runs passed`}
                            >
                              <Pill tone={c.pass ? "ok" : "bad"}>
                                {passedRuns}/{c.runs.length}
                              </Pill>
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                    {selected?.id === id && detail && (
                      <tr>
                        <td colSpan={results.length + 1} className="bg-canvas px-3 py-3">
                          <RunDetail version={selected.version} c={detail} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </Card>
      </section>

      {data.versus && <VersusSection data={data.versus} />}

      {data.regional && <RegionalSection data={data.regional} />}

      {data.models && <ModelsSection data={data.models} />}

      {data.changelog && (
        <section>
          <SectionTitle>Changelog</SectionTitle>
          <Card className="divide-y divide-line">
            <Changelog markdown={data.changelog} />
          </Card>
        </section>
      )}
    </div>
  );
}
