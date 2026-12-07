import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { cacheLife } from "next/cache";
import type { EvalResultsFile } from "@/evals/types";

/** What the Evals and Launch tabs need: results without full traces, to keep the page light. */
export type SlimResults = Omit<EvalResultsFile, "cases"> & {
  cases: {
    id: string;
    category: string;
    title: string;
    policy: boolean;
    pass: boolean;
    runs: { run: number; pass: boolean; error: string | null; latency_ms: number; checks: { type: string; pass: boolean; detail: string }[]; transcript: { role: string; text: string }[] }[];
  }[];
};

export interface EvalData {
  results: SlimResults[];
  changelog: string;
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
  return { results, changelog };
}
