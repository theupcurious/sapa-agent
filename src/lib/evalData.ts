import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { cacheLife } from "next/cache";
import { costPer1000 } from "@/evals/checks";
import type { EvalResultsFile } from "@/evals/types";

/** What the Evals and Launch tabs need: results without full traces, to keep the page light. */
export type SlimResults = Omit<EvalResultsFile, "cases"> & {
  costPer1000: number;
  cases: {
    id: string;
    category: string;
    title: string;
    policy: boolean;
    pass: boolean;
    runs: { run: number; pass: boolean; error: string | null; latency_ms: number; checks: { type: string; pass: boolean; detail: string }[]; transcript: { role: string; text: string }[] }[];
  }[];
};

/** One regional case across versions: runs passing all checks, and runs passing everything but the guardrail check. */
export interface RegionalRow {
  id: string;
  title: string;
  category: string;
  byVersion: Record<string, { passed: number; outcome: number; runs: number }>;
}

export interface RegionalData {
  versions: string[];
  judge: string;
  rows: RegionalRow[];
  autoHandoffs: number;
}

/** One model in the comparison (main suite + regional cases, same agent version and judge). */
export interface ModelRow {
  model: string;
  name: string;
  main: { passed: number; cases: number; runsPassed: number; runs: number };
  regional: { passed: number; cases: number; runsPassed: number; runs: number } | null;
  /** Failing runs of R06 and R07: promising what a colleague will do after a handoff. */
  promises: { failed: number; runs: number } | null;
  medianSeconds: number;
  costPerConversation: number;
}

export interface ModelData {
  settings: string;
  rows: ModelRow[];
}

/** Two versions on the same model, graded by the same grader, suite by suite. */
export interface VersusData {
  before: string;
  after: string;
  model: string;
  judge: string;
  rows: { suite: string; what: string; cases: number; before: { passed: number; runs: number }; after: { passed: number; runs: number } }[];
  /** Main suite: median seconds per reply, and the agent's own cost per 1,000 conversations. */
  seconds: { before: number; after: number };
  costPer1000: { before: number; after: number };
}

export interface EvalData {
  results: SlimResults[];
  changelog: string;
  regional: RegionalData | null;
  models: ModelData | null;
  versus: VersusData | null;
}

const MODEL_NAMES: Record<string, string> = {
  "deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash (1017)",
  "deepseek/deepseek-v4.1-flash-1214": "DeepSeek V4.1 Flash (1214)",
  "openai/gpt-6.2-sol": "GPT-6.2 Sol",
  "moonshotai/kimi-k3.1-pro": "Kimi K3.1 Pro",
  "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5",
};
export const modelName = (id: string) => MODEL_NAMES[id] ?? id;

async function readJson(file: string): Promise<EvalResultsFile | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as EvalResultsFile;
  } catch {
    return null;
  }
}

async function readDir(dir: string): Promise<EvalResultsFile[]> {
  try {
    const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
    return (await Promise.all(files.map((f) => readJson(path.join(dir, f))))).filter((f): f is EvalResultsFile => f !== null);
  } catch {
    return [];
  }
}

const allRuns = (f: EvalResultsFile) => f.cases.flatMap((c) => c.runs);

async function loadRegional(root: string): Promise<RegionalData | null> {
  const files = (await readDir(path.join(root, "evals/results/regional"))).filter((f) => /^v\d+$/.test(f.version));
  if (files.length === 0) return null;
  files.sort((a, b) => a.version.localeCompare(b.version));
  const rows: RegionalRow[] = files[files.length - 1].cases.map((c) => ({
    id: c.id,
    title: c.title,
    category: c.category,
    byVersion: Object.fromEntries(
      files.map((f) => {
        const runs = f.cases.find((x) => x.id === c.id)?.runs ?? [];
        return [
          f.version,
          {
            passed: runs.filter((r) => r.pass).length,
            outcome: runs.filter((r) => !r.error && r.checks.filter((k) => k.type !== "guardrail_fired").every((k) => k.pass)).length,
            runs: runs.length,
          },
        ];
      }),
    ),
  }));
  // The page compares v4 with v5 on this number; later versions only add a table column.
  const autoHandoffs = files
    .filter((f) => f.version === "v4" || f.version === "v5")
    .flatMap(allRuns)
    .filter((r) => r.events.some((e) => e.type === "tool_call" && String(e.id).startsWith("auto-handoff"))).length;
  return { versions: files.map((f) => f.version), judge: modelName(files[0].judge_model), rows, autoHandoffs };
}

async function loadModels(root: string): Promise<ModelData | null> {
  const main = await readDir(path.join(root, "evals/results/models/main"));
  if (main.length === 0) return null;
  const regional = await readDir(path.join(root, "evals/results/models/regional"));
  const score = (f: EvalResultsFile) => ({
    passed: f.summary.passed,
    cases: f.summary.cases,
    runsPassed: allRuns(f).filter((r) => r.pass).length,
    runs: allRuns(f).length,
  });
  const rows = main.map((m): ModelRow => {
    const r = regional.find((x) => x.model === m.model) ?? null;
    const promiseRuns = r ? r.cases.filter((c) => c.id === "R06" || c.id === "R07").flatMap((c) => c.runs) : [];
    const latencies = allRuns(m).map((x) => x.latency_ms).sort((a, b) => a - b);
    return {
      model: m.model,
      name: modelName(m.model),
      main: score(m),
      regional: r ? score(r) : null,
      promises: promiseRuns.length ? { failed: promiseRuns.filter((x) => !x.pass).length, runs: promiseRuns.length } : null,
      medianSeconds: (latencies[Math.floor(latencies.length / 2)] ?? 0) / 1000,
      costPerConversation: costPer1000(m) / 1000,
    };
  });
  const s = main[0];
  return {
    settings: `Agent ${s.version}, reasoning effort ${s.effort}, ${s.runs_per_case} runs per case, judged by ${modelName(s.judge_model)}`,
    rows,
  };
}

const VERSUS_SUITES = [
  { suite: "Main suite", what: "18 everyday and tricky cases", before: "v5-regraded/main-1214.json", after: "v6.json" },
  { suite: "Regional cases", what: "Informal Bahasa, mixed languages, large fares", before: "v5-regraded/regional-1214.json", after: "regional/v6.json" },
  { suite: "Long conversations", what: "8 to 9 customer messages each", before: "v5-regraded/long-1214.json", after: "long/v6.json" },
  { suite: "Unseen questions", what: "Questions the agent has no answer to", before: "v5-regraded/unseen-1214.json", after: "unseen/v6.json" },
];

/** v5 against v6. Null unless every file used the same model and grader, so the table can't compare unlike runs. */
async function loadVersus(root: string): Promise<VersusData | null> {
  const dir = path.join(root, "evals/results");
  const pairs = await Promise.all(VERSUS_SUITES.map(async (s) => ({ ...s, b: await readJson(path.join(dir, s.before)), a: await readJson(path.join(dir, s.after)) })));
  const files = pairs.flatMap((p) => [p.b, p.a]).filter((f): f is EvalResultsFile => f !== null);
  if (files.length !== pairs.length * 2) return null;
  if (new Set(files.map((f) => `${f.model}|${f.effort}|${f.judge_model}`)).size !== 1) return null;
  const count = (f: EvalResultsFile) => ({ passed: allRuns(f).filter((r) => r.pass).length, runs: allRuns(f).length });
  const seconds = (f: EvalResultsFile) => {
    const perReply = allRuns(f)
      .map((r) => r.latency_ms / 1000 / Math.max(1, r.transcript.filter((t) => t.role !== "customer").length))
      .sort((x, y) => x - y);
    return perReply[Math.floor(perReply.length / 2)] ?? 0;
  };
  const [b, a] = [pairs[0].b!, pairs[0].a!];
  return {
    before: b.version,
    after: a.version,
    model: modelName(b.model),
    judge: b.judge_model,
    rows: pairs.map((p) => ({ suite: p.suite, what: p.what, cases: p.a!.cases.length, before: count(p.b!), after: count(p.a!) })),
    seconds: { before: seconds(b), after: seconds(a) },
    costPer1000: { before: costPer1000(b), after: costPer1000(a) },
  };
}

export async function loadEvalData(): Promise<EvalData> {
  "use cache";
  cacheLife("max");
  const root = process.cwd();
  const dir = path.join(root, "evals/results");
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => /^v\d+\.json$/.test(f)).sort();
  } catch {
    files = [];
  }
  const results: SlimResults[] = [];
  for (const f of files) {
    const full = JSON.parse(await readFile(path.join(dir, f), "utf8")) as EvalResultsFile;
    results.push({
      ...full,
      costPer1000: costPer1000(full),
      cases: full.cases.map((c) => ({
        id: c.id,
        category: c.category,
        title: c.title,
        policy: c.policy,
        pass: c.pass,
        runs: c.runs.map((r) => ({ run: r.run, pass: r.pass, error: r.error, latency_ms: r.latency_ms, checks: r.checks, transcript: r.transcript })),
      })),
    });
  }
  let changelog = "";
  try {
    changelog = await readFile(path.join(root, "CHANGELOG.md"), "utf8");
  } catch {
    changelog = "";
  }
  const [regional, models, versus] = await Promise.all([loadRegional(root), loadModels(root), loadVersus(root)]);
  return { results, changelog, regional, models, versus };
}
