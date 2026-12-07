/**
 * Eval runner.
 *
 *   npm run eval -- --version v4            # all 18 cases × 3 runs, 5 in parallel
 *   npm run eval -- --version v1 --cases E06,E07 --runs 1
 *
 * Writes evals/results/<version>.json (unless --cases narrows the run, which writes
 * <version>.partial.json so committed results are never overwritten by a subset).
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
const only = arg("cases")?.split(",").map((s) => s.trim().toUpperCase());

const root = process.cwd();
const allCases = (JSON.parse(readFileSync(path.join(root, "evals/cases.json"), "utf8")) as { cases: EvalCase[] }).cases;
const cases = only ? allCases.filter((c) => only.includes(c.id)) : allCases;

const call = createCaller();
const config = modelConfig();
const JUDGE_MODEL = judgeModel();
for (const m of new Set([config.model, JUDGE_MODEL])) {
  if (!pricingFor(m)) console.warn(`No pricing for ${m} in src/evals/checks.ts: its cost is reported as $0.`);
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
  const started = new Date().toISOString();
  console.log(`Running ${cases.length} cases × ${RUNS} runs on ${version.label} (${providerName()}: ${config.model}, effort ${config.effort}), concurrency ${CONCURRENCY}`);
  const jobs = cases.flatMap((c) =>
    Array.from({ length: RUNS }, (_, r) => async () => {
      const result = await runOnce(c, r + 1);
      const failed = result.checks.filter((k) => !k.pass).map((k) => `${k.type}: ${k.detail}`);
      console.log(`${result.pass ? "✓" : "✗"} ${c.id} run ${r + 1}${result.error ? `  ERROR ${result.error}` : ""}${failed.length ? `\n    ${failed.join("\n    ")}` : ""}`);
      return { id: c.id, result };
    }),
  );
  const done = await pool(jobs, CONCURRENCY);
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

  const dir = path.join(root, "evals/results");
  mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${version.id}${only ? ".partial" : ""}.json`);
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
