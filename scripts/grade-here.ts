/**
 * Grade saved eval runs with a grader that isn't called through the API, such as a
 * separate Claude session. The rules and wording are the judge's own (src/evals/judge.ts).
 *
 *   npm run grade -- export --in a.json,b.json --dir <folder>   # → batch-1.json …, key.json
 *   npm run grade -- apply --dir <folder> --grader "<name>"     # reads grades-1.json …, updates the files
 *   npm run grade -- compare --dir <folder>                     # agreement with the grades already saved
 *
 * Items are shuffled and carry no version, model, case id or earlier grade. Everything a run
 * wrote is in the item; the key that maps items back to runs stays out of the batches.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { summarize } from "../src/evals/checks";
import { JUDGE_SYSTEM, criterionFor } from "../src/evals/judge";
import { JUDGED_CHECKS, type EvalCase, type EvalResultsFile } from "../src/evals/types";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const dir = path.resolve(arg("dir") ?? "");
if (!arg("dir")) throw new Error("--dir is required");
const read = <T>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;
const write = (file: string, value: unknown) => writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`);
const isJudged = (type: string) => (JUDGED_CHECKS as readonly string[]).includes(type);

interface Key { file: string; caseId: string; run: number; checks: number[] }
const Grades = z.array(z.object({ id: z.string(), verdicts: z.array(z.object({ pass: z.boolean(), reason: z.string() })) }));

const specs = new Map(
  ["cases", "regional-cases", "long-cases", "unseen-cases"].flatMap((f) => read<{ cases: EvalCase[] }>(`evals/${f}.json`).cases.map((c) => [c.id, c] as const)),
);

function exportItems() {
  const size = Number(arg("batch") ?? 40);
  const key: Record<string, Key> = {};
  const items: { id: string; criteria: string[]; transcript: string }[] = [];
  for (const file of arg("in")!.split(",")) {
    for (const c of read<EvalResultsFile>(file).cases) {
      const spec = specs.get(c.id)!;
      const checks = spec.checks.flatMap((k, i) => (isJudged(k.type) ? [i] : []));
      if (!checks.length) continue;
      for (const r of c.runs) {
        if (r.error) continue;
        const id = createHash("sha256").update(`${file}/${c.id}/${r.run}`).digest("hex").slice(0, 8);
        key[id] = { file, caseId: c.id, run: r.run, checks };
        items.push({
          id,
          criteria: checks.map((i) => criterionFor(spec.checks[i])),
          transcript: r.transcript.map((t) => `${t.role === "customer" ? "CUSTOMER" : "ASSISTANT"}: ${t.text}`).join("\n\n"),
        });
      }
    }
  }
  items.sort((a, b) => a.id.localeCompare(b.id)); // hash order: runs, cases and files are mixed
  mkdirSync(dir, { recursive: true });
  write(path.join(dir, "key.json"), key);
  for (let i = 0; i * size < items.length; i++) write(path.join(dir, `batch-${i + 1}.json`), { instructions: JUDGE_SYSTEM, items: items.slice(i * size, (i + 1) * size) });
  console.log(`${items.length} conversations, ${items.reduce((n, i) => n + i.criteria.length, 0)} verdicts, ${Math.ceil(items.length / size)} batch(es)`);
}

function readGrades() {
  const key = read<Record<string, Key>>(path.join(dir, "key.json"));
  const grades = new Map<string, z.infer<typeof Grades>[number]>();
  for (let i = 1; existsSync(path.join(dir, `batch-${i}.json`)); i++) for (const g of Grades.parse(read(path.join(dir, `grades-${i}.json`)))) grades.set(g.id, g);
  for (const [id, k] of Object.entries(key)) {
    const got = grades.get(id)?.verdicts.length ?? 0;
    if (got !== k.checks.length) throw new Error(`${id}: ${got} verdicts, expected ${k.checks.length}`);
  }
  return { key, grades };
}

function apply() {
  const grader = arg("grader");
  if (!grader) throw new Error("--grader is required");
  const { key, grades } = readGrades();
  for (const file of new Set(Object.values(key).map((k) => k.file))) {
    const data = read<EvalResultsFile>(file);
    for (const [id, k] of Object.entries(key)) {
      if (k.file !== file) continue;
      const run = data.cases.find((c) => c.id === k.caseId)!.runs.find((r) => r.run === k.run)!;
      k.checks.forEach((i, n) => {
        const v = grades.get(id)!.verdicts[n];
        run.checks[i] = { type: run.checks[i].type, pass: v.pass, detail: v.reason };
      });
    }
    for (const c of data.cases) {
      for (const r of c.runs) r.pass = !r.error && r.checks.every((k) => k.pass);
      c.pass = c.runs.every((r) => r.pass);
    }
    data.judge_model = grader;
    data.summary = summarize(data.cases);
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    const runs = data.cases.flatMap((c) => c.runs);
    console.log(`${file}: ${data.summary.passed}/${data.summary.cases} cases, ${runs.filter((r) => r.pass).length}/${runs.length} runs`);
  }
}

function compare() {
  const { key, grades } = readGrades();
  let same = 0, all = 0;
  for (const [id, k] of Object.entries(key)) {
    const run = read<EvalResultsFile>(k.file).cases.find((c) => c.id === k.caseId)!.runs.find((r) => r.run === k.run)!;
    k.checks.forEach((i, n) => {
      const v = grades.get(id)!.verdicts[n];
      const saved = run.checks[i];
      all++;
      if (saved.pass === v.pass) same++;
      else console.log(`${k.caseId} run ${k.run} ${saved.type}: saved ${saved.pass ? "pass" : "FAIL"}, now ${v.pass ? "pass" : "FAIL"}\n    saved: ${saved.detail}\n    now:   ${v.reason}`);
    });
  }
  console.log(`Agreement: ${same}/${all}`);
}

const command = process.argv[2];
if (command === "export") exportItems();
else if (command === "apply") apply();
else if (command === "compare") compare();
else throw new Error("Use export, apply or compare");
