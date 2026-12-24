/**
 * Eval runner.
 *
 *   npm run eval -- --version v4            # all 18 cases × 3 runs, 5 in parallel
 *   npm run eval -- --version v1 --cases E06,E07 --runs 1
 *   npm run eval -- --version v5 --cases-file evals/regional-cases.json
 *
 * Writes evals/results/<version>.json (unless --cases narrows the run, which writes
 * <version>.partial.json so committed results are never overwritten by a subset).
 * Another --cases-file writes to evals/results/<file name without -cases>/ instead.
 * --out <path> writes exactly there (e.g. one file per model for a model comparison).
 * --no-judge saves the runs without grading language, tone and case criteria; grade them later
 * with scripts/grade-here.ts. Until then every judged check counts as failed.
 * --resume <file> keeps its completed runs, re-runs only the errored ones and writes back to it.
 */
import { loadEnvConfig } from "@next/env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runTurn, type MessageParam } from "../src/agent/loop";
import { createCaller, describeModelError, isAuthError, judgeModel, modelConfig, providerName } from "../src/agent/provider";
import { newSession, type TraceEvent, type Usage } from "../src/agent/types";
import { VERSIONS, isVersionId } from "../src/agent/versions";
import { costUsd, gradeDeterministic, pricingFor, summarize } from "../src/evals/checks";
import { judge } from "../src/evals/judge";
import { UNGRADED } from "../src/evals/types";
import type { CaseResult, CheckResult, EvalCase, EvalResultsFile, RunResult, TranscriptLine } from "../src/evals/types";

// Same env files as `next dev` (.env.local etc.).
loadEnvConfig(process.cwd());

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const versionId = arg("version") ?? "v4";
if (!isVersionId(versionId)) {
  console.error(`Unknown version "${versionId}". Use one of: ${Object.keys(VERSIONS).join(", ")}`);
  process.exit(1);
}
const version = VERSIONS[versionId];
const RUNS = Number(arg("runs") ?? 3);
const CONCURRENCY = Number(arg("concurrency") ?? 5);
const RETRIES = Number(arg("retries") ?? 2);
const NO_JUDGE = process.argv.includes("--no-judge");
const only = arg("cases")?.split(",").map((s) => s.trim().toUpperCase());

const root = process.cwd();
const casesFile = arg("cases-file") ?? "evals/cases.json";
const allCases = (JSON.parse(readFileSync(path.join(root, casesFile), "utf8")) as { cases: EvalCase[] }).cases;
const suite = path.basename(casesFile, ".json").replace(/-?cases$/, "");
const cases = only ? allCases.filter((c) => only.includes(c.id)) : allCases;

const call = createCaller();
const config = modelConfig(versionId);

// --resume <file>: keep every completed run in that file and re-run only the ones that errored.
// Settings must match, or the merged file would mix conditions.
const resumePath = arg("resume") ? path.resolve(root, arg("resume")!) : null;
const prior = resumePath ? (JSON.parse(readFileSync(resumePath, "utf8")) as EvalResultsFile) : null;
if (prior) {
  const want = { version: versionId, model: config.model, effort: config.effort, judge_model: judgeModel(), runs_per_case: RUNS };
  const have = { version: prior.version, model: prior.model, effort: prior.effort, judge_model: prior.judge_model, runs_per_case: prior.runs_per_case };
  if (JSON.stringify(want) !== JSON.stringify(have)) {
    console.error(`--resume settings differ.\n  file: ${JSON.stringify(have)}\n  now:  ${JSON.stringify(want)}`);
    process.exit(1);
  }
}
const priorRun = (id: string, run: number) => prior?.cases.find((c) => c.id === id)?.runs.find((r) => r.run === run && !r.error);
const JUDGE_MODEL = NO_JUDGE ? UNGRADED : judgeModel();
for (const m of new Set([config.model, JUDGE_MODEL])) {
  if (m !== UNGRADED && !pricingFor(m)) console.warn(`No pricing for ${m} in src/evals/checks.ts: its cost is reported as $0.`);
}

const zero = (): Usage => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
const add = (a: Usage, b: Usage) => {
  a.input_tokens += b.input_tokens;
  a.output_tokens += b.output_tokens;
  a.cache_read_input_tokens += b.cache_read_input_tokens;
  a.cache_creation_input_tokens += b.cache_creation_input_tokens;
};

async function runOnce(c: EvalCase, run: number): Promise<RunResult> {
  const events: TraceEvent[] = [];
  const transcript: TranscriptLine[] = [];
  const usage = zero();
  const judgeUsage = zero();
  let history: MessageParam[] = [];
  let session = newSession();
  const t0 = Date.now();
  try {
    for (const text of c.turns) {
      transcript.push({ role: "customer", text });
      const result = await runTurn({
        call,
        version,
        config,
        history,
        userText: text,
        session,
        emit: (e) => {
          if (e.type !== "text_delta") events.push(e);
        },
      });
      history = result.messages;
      session = result.session;
      add(usage, result.usage);
      transcript.push({ role: "agent", text: result.text });
    }
  } catch (error) {
    return {
      run,
      pass: false,
      checks: [],
      transcript,
      events,
      usage,
      judge_usage: judgeUsage,
      latency_ms: Date.now() - t0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const latency = Date.now() - t0;
  const record = { transcript, events, session };
  const checks: CheckResult[] = [];
  for (const check of c.checks) {
    const graded = gradeDeterministic(check, record);
    if (graded) {
      checks.push(graded);
    } else if (NO_JUDGE) {
      checks.push({ type: check.type, pass: false, detail: UNGRADED });
    } else {
      const j = await judge(check, transcript);
      add(judgeUsage, j.usage);
      checks.push(j.result);
    }
  }
  return { run, pass: checks.every((k) => k.pass), checks, transcript, events, usage, judge_usage: judgeUsage, latency_ms: latency, error: null };
}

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

async function main() {
  const started = prior?.started_at ?? new Date().toISOString();
  if (prior) console.log(`Resuming ${resumePath}: re-running only the runs that errored.`);
  console.log(`Running ${cases.length} cases × ${RUNS} runs on ${version.label} (${providerName()}: ${config.model}, effort ${config.effort}), concurrency ${CONCURRENCY}`);
  const jobs = cases.flatMap((c) =>
    Array.from({ length: RUNS }, (_, r) => async () => {
      const kept = priorRun(c.id, r + 1);
      if (kept) return { id: c.id, result: kept };
      // An API failure says nothing about the agent: retry it (up to 2 times) before it counts.
      let result = await runOnce(c, r + 1);
      for (let attempt = 1; result.error && attempt <= RETRIES; attempt++) {
        console.log(`↻ ${c.id} run ${r + 1}: ${result.error.slice(0, 80)} (retry ${attempt}/${RETRIES})`);
        await new Promise((ok) => setTimeout(ok, 5000 * attempt));
        result = await runOnce(c, r + 1);
      }
      const failed = result.checks.filter((k) => !k.pass).map((k) => `${k.type}: ${k.detail}`);
      console.log(`${result.pass ? "✓" : "✗"} ${c.id} run ${r + 1}${result.error ? `  ERROR ${result.error}` : ""}${failed.length ? `\n    ${failed.join("\n    ")}` : ""}`);
      return { id: c.id, result };
    }),
  );
  const done = await pool(jobs, CONCURRENCY);
  const errored = done.filter((d) => d.result.error).length;
  if (errored > 0 && errored < done.length) {
    console.warn(`\nWARNING: ${errored} of ${done.length} runs still failed with an API error after retries; they count as failed runs.`);
  }
  if (done.every((d) => d.result.error)) {
    console.error(`\nEvery run failed (${done[0]?.result.error}). No results written.`);
    console.error(
      providerName() === "openrouter"
        ? "Credentials: set OPENROUTER_API_KEY in .env.local."
        : "Credentials: run `ant auth login`, set ANTHROPIC_API_KEY, or set OPENROUTER_API_KEY to use OpenRouter.",
    );
    process.exit(1);
  }

  const caseResults: CaseResult[] = cases.map((c) => {
    const runs = done.filter((d) => d.id === c.id).map((d) => d.result).sort((a, b) => a.run - b.run);
    return {
      id: c.id,
      category: c.category,
      title: c.title,
      policy: c.policy,
      multilingual: c.multilingual,
      happy_path: Boolean(c.happy_path),
      handoff_required: Boolean(c.handoff_required),
      pass: runs.every((r) => r.pass),
      runs,
    };
  });

  const agentTokens = zero();
  const judgeTokens = zero();
  for (const c of caseResults) for (const r of c.runs) {
    add(agentTokens, r.usage);
    add(judgeTokens, r.judge_usage);
  }
  const tokens = zero();
  add(tokens, agentTokens);
  add(tokens, judgeTokens);

  const file: EvalResultsFile = {
    version: version.id,
    version_label: version.label,
    model: config.model,
    effort: config.effort,
    judge_model: JUDGE_MODEL,
    runs_per_case: RUNS,
    started_at: started,
    finished_at: new Date().toISOString(),
    tokens,
    cost_usd: Math.round((costUsd(config.model, agentTokens) + costUsd(JUDGE_MODEL, judgeTokens)) * 100) / 100,
    summary: summarize(caseResults),
    cases: caseResults,
  };

  const dir = path.join(root, "evals/results", suite);
  mkdirSync(dir, { recursive: true });
  const out = arg("out") ? path.resolve(root, arg("out")!) : resumePath ?? path.join(dir, `${version.id}${only ? ".partial" : ""}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`);

  const s = file.summary;
  console.log(`\n${version.label}: ${s.passed}/${s.cases} cases pass (${(s.pass_rate * 100).toFixed(1)}%), policy ${(s.policy_pass_rate * 100).toFixed(1)}%, cost $${file.cost_usd}`);
  console.log(`Wrote ${path.relative(root, out)}`);
}

main().catch((error) => {
  if (isAuthError(error)) {
    console.error(
      providerName() === "openrouter"
        ? "No valid OpenRouter credentials. Set OPENROUTER_API_KEY in .env.local."
        : "No valid Anthropic credentials. Run `ant auth login` or set ANTHROPIC_API_KEY.",
    );
  } else {
    console.error(describeModelError(error));
    console.error(error);
  }
  process.exit(1);
});
