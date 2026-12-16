/**
 * Re-grade saved eval runs with other judges, without re-running the agent.
 *
 *   npm run rejudge -- --in v4.json
 *   npm run rejudge -- --in v1.json,v4.json --judges anthropic/claude-sonnet-5.5,deepseek/deepseek-v4.1-flash-1017
 *
 * Only the judged checks (language_match, tone_ok, judge) are graded again; deterministic
 * checks are copied as they are. Input files are never modified. Each (input, judge) pair
 * writes <base>.rejudged-<judge>.json next to its input (partials keep their .partial.json
 * suffix, so they stay git-ignored). --in also takes paths outside evals/results.
 * The comparison table shows how far the verdict depends on who judges: re-running the original judge gives the noise floor, another model family
 * shows any bias on top of it.
 */
import { loadEnvConfig } from "@next/env";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { costUsd, summarize } from "../src/evals/checks";
import { judge } from "../src/evals/judge";
import type { Usage } from "../src/agent/types";
import { JUDGED_CHECKS, type CaseResult, type CheckResult, type EvalCase, type EvalResultsFile } from "../src/evals/types";

loadEnvConfig(process.cwd());

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const root = process.cwd();
const dir = path.join(root, "evals/results");
const inputs = (arg("in") ?? "v4.json").split(",").map((s) => s.trim());
const casesFile = arg("cases-file") ?? "evals/cases.json";
const CONCURRENCY = Number(arg("concurrency") ?? 8);

const allCases = (JSON.parse(readFileSync(path.join(root, casesFile), "utf8")) as { cases: EvalCase[] }).cases;
const caseById = new Map(allCases.map((c) => [c.id, c]));
const isJudged = (type: string) => (JUDGED_CHECKS as readonly string[]).includes(type);

const zero = (): Usage => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
const add = (a: Usage, b: Usage) => {
  a.input_tokens += b.input_tokens;
  a.output_tokens += b.output_tokens;
  a.cache_read_input_tokens += b.cache_read_input_tokens;
  a.cache_creation_input_tokens += b.cache_creation_input_tokens;
};

async function pool<T>(jobs: (() => Promise<T>)[], size: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    }),
  );
  return out;
}

function outName(input: string, judgeModel: string): string {
  const slug = judgeModel.split("/").pop()!.replace(/[^\w.-]/g, "_");
  const base = input.replace(/\.json$/, "");
  return base.endsWith(".partial") ? `${base.replace(/\.partial$/, "")}.rejudged-${slug}.partial.json` : `${base}.rejudged-${slug}.json`;
}

/** One judged verdict, keyed by case/run/check index, for agreement counts. */
type Verdicts = Map<string, { type: string; caseId: string; pass: boolean }>;

function judgedVerdicts(file: EvalResultsFile): Verdicts {
  const v: Verdicts = new Map();
  for (const c of file.cases)
    for (const r of c.runs)
      r.checks.forEach((k, i) => {
        if (isJudged(k.type)) v.set(`${c.id}/${r.run}/${i}`, { type: k.type, caseId: c.id, pass: k.pass });
      });
  return v;
}

async function rejudge(original: EvalResultsFile, judgeModel: string): Promise<EvalResultsFile> {
  const file = structuredClone(original);
  const judgeTokens = zero();
  const jobs: (() => Promise<void>)[] = [];
  for (const c of file.cases) {
    const spec = caseById.get(c.id);
    if (!spec) throw new Error(`Case ${c.id} is not in ${casesFile}`);
    for (const r of c.runs) {
      if (r.error) continue;
      if (r.checks.length !== spec.checks.length) throw new Error(`${c.id} run ${r.run}: ${r.checks.length} checks saved, ${spec.checks.length} defined`);
      r.judge_usage = zero();
      r.checks.forEach((saved, i) => {
        const check = spec.checks[i];
        if (saved.type !== check.type) throw new Error(`${c.id} run ${r.run} check ${i}: saved ${saved.type}, defined ${check.type}`);
        if (!isJudged(check.type)) return;
        jobs.push(async () => {
          const j = await judge(check, r.transcript, judgeModel);
          add(r.judge_usage, j.usage);
          add(judgeTokens, j.usage);
          r.checks[i] = j.result satisfies CheckResult;
        });
      });
    }
  }
  await pool(jobs, CONCURRENCY);
  for (const c of file.cases) {
    for (const r of c.runs) if (!r.error) r.pass = r.checks.every((k) => k.pass);
    c.pass = c.runs.every((r) => r.pass);
  }
  file.judge_model = judgeModel;
  file.summary = summarize(file.cases as CaseResult[]);
  file.cost_usd = Math.round(costUsd(judgeModel, judgeTokens) * 10000) / 10000;
  (file as EvalResultsFile & { rejudged_from: string }).rejudged_from = original.judge_model;
  return file;
}

function passedRuns(f: EvalResultsFile) {
  const runs = f.cases.flatMap((c) => c.runs);
  return `${runs.filter((r) => r.pass).length}/${runs.length}`;
}

async function main() {
  for (const input of inputs) {
    const inPath = path.resolve(dir, input);
    const original = JSON.parse(readFileSync(inPath, "utf8")) as EvalResultsFile;
    const judges = (arg("judges") ?? `anthropic/claude-sonnet-5.5,${original.judge_model}`).split(",").map((s) => s.trim());
    console.log(`\n## ${input}  (agent ${original.model}, ${original.version}, ${original.runs_per_case} runs/case, judged by ${original.judge_model})\n`);

    const rows: { label: string; file: EvalResultsFile }[] = [{ label: `original (${original.judge_model})`, file: original }];
    for (const j of judges) {
      const file = await rejudge(original, j);
      const out = path.join(path.dirname(inPath), outName(path.basename(inPath), j));
      writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`);
      rows.push({ label: `re-run (${j})`, file });
      console.log(`wrote ${path.relative(root, out)}  (judge cost $${file.cost_usd})`);
    }

    console.log(`\n| Judge | Cases passing all runs | Runs passing | Failing cases |`);
    console.log(`|---|---|---|---|`);
    for (const { label, file } of rows) {
      const failing = file.cases.filter((c) => !c.pass).map((c) => `${c.id} (${c.runs.filter((r) => !r.pass).length}/${c.runs.length} runs)`);
      console.log(`| ${label} | ${file.summary.passed}/${file.summary.cases} | ${passedRuns(file)} | ${failing.join(", ") || "—"} |`);
    }

    // Agreement on each judged verdict, against the original.
    const base = judgedVerdicts(original);
    console.log(`\n| Judge vs original | Judged verdicts | Agree | Original pass → fail | Original fail → pass |`);
    console.log(`|---|---|---|---|---|`);
    for (const { label, file } of rows.slice(1)) {
      const v = judgedVerdicts(file);
      let agree = 0, pf = 0, fp = 0;
      for (const [k, o] of base) {
        const n = v.get(k)!;
        if (n.pass === o.pass) agree++;
        else if (o.pass) pf++;
        else fp++;
      }
      console.log(`| ${label} | ${base.size} | ${agree} (${((agree / base.size) * 100).toFixed(0)}%) | ${pf} | ${fp} |`);
    }

    // Per case: judged checks failed, per judge.
    const judgedCases = [...new Set([...base.values()].map((v) => v.caseId))];
    console.log(`\n| Case | ${rows.map((r) => r.label.replace(/ \(.*/, "") + " " + r.file.judge_model.split("/").pop()).join(" | ")} |`);
    console.log(`|---|${rows.map(() => "---").join("|")}|`);
    for (const id of judgedCases) {
      const cells = rows.map(({ file }) => {
        const vs = [...judgedVerdicts(file).values()].filter((v) => v.caseId === id);
        return `${vs.filter((v) => v.pass).length}/${vs.length}`;
      });
      console.log(`| ${id} | ${cells.join(" | ")} |`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
