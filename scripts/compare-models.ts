/**
 * Print a Markdown table comparing models from evals/results/models/<suite>/*.json, for the README.
 * Each file is one model on one suite, written by `npm run eval -- --out ...`.
 *
 *   npm run eval:models
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { costUsd } from "../src/evals/checks";
import type { EvalResultsFile } from "../src/evals/types";

const root = path.join(process.cwd(), "evals/results/models");
const load = (suite: string) => {
  const dir = path.join(root, suite);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as EvalResultsFile);
};
const main = load("main");
const regional = load("regional");
if (main.length === 0) {
  console.error("No results in evals/results/models/main. See the README for the commands.");
  process.exit(1);
}

const runs = (f: EvalResultsFile) => f.cases.flatMap((c) => c.runs);
const passedRuns = (f: EvalResultsFile) => `${runs(f).filter((r) => r.pass).length}/${runs(f).length}`;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const pct = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);

const settings = new Set(main.concat(regional).map((f) => `agent ${f.version}, effort ${f.effort}, judge ${f.judge_model}, ${f.runs_per_case} runs per case`));
console.log(`Settings: ${[...settings].join("; ")}\n`);

console.log(`| Model | 18 main cases | Runs | Policy cases | Language match | Regional cases | Runs | Median latency per conversation | Agent cost per conversation | API errors |`);
console.log(`|---|---|---|---|---|---|---|---|---|---|`);
for (const m of main) {
  const r = regional.find((x) => x.model === m.model);
  const lat = median(runs(m).map((x) => x.latency_ms)) / 1000;
  console.log(
    `| ${m.model} | ${m.summary.passed}/${m.summary.cases} | ${passedRuns(m)} | ${pct(m.summary.policy_pass_rate)} | ${pct(m.summary.language_match_rate)} | ${r ? `${r.summary.passed}/${r.summary.cases}` : "—"} | ${r ? passedRuns(r) : "—"} | ${lat.toFixed(1)} s | $${(runs(m).reduce((a, x) => a + costUsd(m.model, x.usage), 0) / runs(m).length).toFixed(4)} | ${[m, r].flatMap((f) => (f ? runs(f) : [])).filter((x) => x.error).length} |`,
  );
}

console.log(`\nFailing runs, by case and check:\n`);
for (const f of main.concat(regional)) {
  const fails = f.cases.flatMap((c) =>
    c.runs.filter((r) => !r.pass).map((r) => `${c.id} (${r.error ? "error" : r.checks.filter((k) => !k.pass).map((k) => k.type).join(", ")})`),
  );
  console.log(`- ${f.model}, ${f.cases.length === 18 ? "main" : "regional"}: ${fails.length ? fails.join("; ") : "none"}`);
}
