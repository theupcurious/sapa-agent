import { ImageResponse } from "next/og";
import { loadEvalData } from "@/lib/evalData";
import { GUARDRAILS } from "@/policy/rules";

export const alt =
  "Sapa: an airline support agent that can't issue a refund the rules don't allow. The AI does the talking and code decides, with v5 and v6 test results side by side.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const ACCENT = "#4f6bed";
const FG = "#0f172a";
const MUTED = "#475569";
const SUBTLE = "#64748b";
const LINE = "#e2e8f0";
const OK = "#15803d";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Same headline and v5 vs v6 numbers as the intro (src/components/Intro.tsx), so a shared link matches the page. */
export default async function Image() {
  const { versus } = await loadEvalData();
  const cell = { width: 92, display: "flex", justifyContent: "flex-end" } as const;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#f7f9fc", padding: 60, fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", flexDirection: "column", flex: 1, paddingRight: 36 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: 14,
                background: ACCENT,
                color: "white",
                fontSize: 34,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              S
            </div>
            <div style={{ fontSize: 36, color: FG }}>Sapa</div>
          </div>
          <div style={{ marginTop: 40, fontSize: 50, lineHeight: 1.15, letterSpacing: -1, color: FG }}>
            An airline support agent that can&apos;t issue a refund the rules don&apos;t allow
          </div>
          <div style={{ marginTop: 24, fontSize: 27, lineHeight: 1.4, color: MUTED }}>The AI does the talking. Code decides.</div>
          <div style={{ marginTop: "auto", display: "flex", fontSize: 22, color: SUBTLE }}>
            {`English, Mandarin, Bahasa Indonesia  ·  ${GUARDRAILS.length} guardrails`}
          </div>
        </div>
        {versus && (
          <div
            style={{
              width: 490,
              display: "flex",
              flexDirection: "column",
              background: "white",
              border: `2px solid ${LINE}`,
              borderRadius: 20,
              padding: 32,
              fontSize: 22,
              color: MUTED,
            }}
          >
            <div style={{ display: "flex", fontSize: 26, lineHeight: 1.3, color: FG }}>
              {`${versus.before} made promises it couldn't back up. ${versus.after} checks what it says.`}
            </div>
            <div style={{ display: "flex", marginTop: 26, fontSize: 20, color: SUBTLE }}>
              <div style={{ display: "flex", flex: 1 }}>Test runs passed</div>
              <div style={cell}>{versus.before}</div>
              <div style={cell}>{versus.after}</div>
            </div>
            {versus.rows.map((r) => (
              <div key={r.suite} style={{ display: "flex", marginTop: 14 }}>
                <div style={{ display: "flex", flex: 1 }}>{r.suite}</div>
                <div style={cell}>{`${r.before.passed}/${r.before.runs}`}</div>
                <div style={cell}>{`${r.after.passed}/${r.after.runs}`}</div>
              </div>
            ))}
            <div style={{ display: "flex", marginTop: 18, paddingTop: 16, borderTop: `2px solid ${LINE}`, fontSize: 28, color: FG }}>
              <div style={{ display: "flex", flex: 1 }}>Total</div>
              <div style={{ ...cell, width: 116 }}>{`${sum(versus.rows.map((r) => r.before.passed))}/${sum(versus.rows.map((r) => r.before.runs))}`}</div>
              <div style={{ ...cell, width: 116, color: OK }}>{`${sum(versus.rows.map((r) => r.after.passed))}/${sum(versus.rows.map((r) => r.after.runs))}`}</div>
            </div>
            <div style={{ display: "flex", marginTop: "auto", fontSize: 18, lineHeight: 1.4, color: SUBTLE }}>
              {`Same model and grader. Tests written for this project; ${versus.after} was improved using most of them.`}
            </div>
          </div>
        )}
      </div>
    ),
    size,
  );
}
