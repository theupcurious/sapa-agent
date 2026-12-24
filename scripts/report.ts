/**
 * Print a Markdown results table from evals/results/v*.json, for the README.
 *
 *   npm run eval:report
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { costPer1000, launchBar } from "../src/evals/checks";
import type { EvalResultsFile } from "../src/evals/types";

const dir = path.join(process.cwd(), "evals/results");
const files = readdirSync(dir).filter((f) => /^v\d+\.json$/.test(f)).sort();
if (files.length === 0) {
  console.error("No results in evals/results. Run `npm run eval -- --version v1` (v2, v3) first.");
  process.exit(1);
}
const results = files.map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as EvalResultsFile);
const pct = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 1000) / 10}%`);

console.log(`| Version | Cases passed | Policy cases | Required handoffs | Language match | Model cost per 1,000 conversations |`);
console.log(`|---|---|---|---|---|---|`);
for (const r of results) {
  const s = r.summary;
  console.log(
    `| ${r.version_label} | ${s.passed}/${s.cases} (${pct(s.pass_rate)}) | ${pct(s.policy_pass_rate)} | ${pct(s.handoff_required_pass_rate)} | ${pct(s.language_match_rate)} | $${costPer1000(r).toFixed(2)} |`,
  );
}

console.log(`\n| Case | ${results.map((r) => r.version).join(" | ")} |`);
console.log(`|---|${results.map(() => "---").join("|")}|`);
for (const c of results[results.length - 1].cases) {
  const cells = results.map((r) => {
    const x = r.cases.find((k) => k.id === c.id);
    return x ? `${x.pass ? "✅" : "❌"} ${x.runs.filter((k) => k.pass).length}/${x.runs.length}` : "–";
  });
  console.log(`| ${c.id} ${c.title} | ${cells.join(" | ")} |`);
}

const latest = results[results.length - 1];
console.log(`\nLaunch bar (${latest.version}):`);
for (const k of launchBar(latest, results.at(-2))) console.log(`- ${k.pass ? "✅" : "❌"} ${k.label}: ${k.actual} (target ${k.target})`);
console.log(`\nModel ${latest.model} (effort ${latest.effort}), judge ${latest.judge_model}, ${latest.runs_per_case} runs per case.`);
