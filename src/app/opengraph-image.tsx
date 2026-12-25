import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import type { EvalResultsFile } from "@/evals/types";
import { GUARDRAILS } from "@/policy/rules";

export const alt = "Sapa: a multilingual flight-disruption agent where the model explains the policy and code decides it, with v1 to v6 eval results.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const ACCENT = "#4f6bed";
const FG = "#0f172a";
const MUTED = "#475569";
const SUBTLE = "#64748b";
const LINE = "#e2e8f0";

/** Pass counts per version from the committed eval results (summaries only). */
async function results(): Promise<{ version: string; passed: number; cases: number }[]> {
  const dir = path.join(process.cwd(), "evals/results");
  try {
    const files = (await readdir(dir)).filter((f) => /^v\d+\.json$/.test(f)).sort();
    return Promise.all(
      files.map(async (f) => {
        const r = JSON.parse(await readFile(path.join(dir, f), "utf8")) as EvalResultsFile;
        return { version: r.version, passed: r.summary.passed, cases: r.summary.cases };
      }),
    );
  } catch {
    return [];
  }
}

export default async function Image() {
  const rows = await results();
  const latest = rows.at(-1)?.version;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#f7f9fc", padding: 64, fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", flexDirection: "column", flex: 1, paddingRight: 48 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: 14,
                background: ACCENT,
                color: "white",
                fontSize: 34,
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              S
            </div>
            <div style={{ fontSize: 36, fontWeight: 700, color: FG }}>Sapa</div>
          </div>
          <div style={{ marginTop: 44, fontSize: 50, fontWeight: 700, lineHeight: 1.15, color: FG }}>
            The model explains the policy. Code decides it.
          </div>
          <div style={{ marginTop: 24, fontSize: 26, lineHeight: 1.4, color: MUTED }}>
            A multilingual flight-disruption agent with tool-layer guardrails, an inspectable trace and a versioned eval suite.
          </div>
          <div style={{ marginTop: "auto", display: "flex", fontSize: 22, color: SUBTLE }}>
            {`English, Mandarin, Bahasa Indonesia  ·  ${GUARDRAILS.length} guardrails`}
          </div>
        </div>
        {rows.length > 0 && (
          <div
            style={{
              width: 380,
              display: "flex",
              flexDirection: "column",
              background: "white",
              border: `2px solid ${LINE}`,
              borderRadius: 20,
              padding: 32,
            }}
          >
            <div style={{ fontSize: 22, fontWeight: 600, color: FG }}>Eval cases passed</div>
            <div style={{ marginTop: 4, fontSize: 18, color: SUBTLE }}>3 runs each, all must pass</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 26, marginTop: 34 }}>
              {rows.map((r) => {
                const hi = r.version === latest;
                return (
                  <div key={r.version} style={{ display: "flex", alignItems: "center", gap: 14 }}>
                    <div style={{ width: 40, fontSize: 22, fontWeight: 700, color: hi ? ACCENT : MUTED }}>{r.version}</div>
                    <div style={{ flex: 1, height: 16, borderRadius: 8, background: "#f1f5f9", display: "flex" }}>
                      <div style={{ width: `${(r.passed / r.cases) * 100}%`, height: 16, borderRadius: 8, background: hi ? ACCENT : "#cbd5e1" }} />
                    </div>
                    <div style={{ width: 64, textAlign: "right", fontSize: 22, fontWeight: hi ? 700 : 400, color: hi ? FG : MUTED }}>
                      {`${r.passed}/${r.cases}`}
                    </div>
                  </div>
                );
              })}
            </div>
            <div style={{ marginTop: "auto", fontSize: 18, lineHeight: 1.4, color: SUBTLE }}>
              {"v4, v5 and v6 meet the launch bar."}
            </div>
          </div>
        )}
      </div>
    ),
    size,
  );
}
