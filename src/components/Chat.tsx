"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentVersionId, TraceEvent } from "@/agent/types";
import { detectLanguages } from "@/lib/language";
import { PRESETS, type Preset } from "@/lib/presets";
import { OUTCOME_TONE, Pill } from "./ui";
import type { ChatMessage, TurnTrace } from "./useAgent";

const GREETING =
  "Hi, I'm Sapa, Island Airlines' virtual assistant. If your flight has been delayed or cancelled, send me your booking reference and surname and I'll go through your options. You can write in English, Bahasa Indonesia or 中文, or mix them.";

/** Minimal, safe formatting for agent replies: **bold** and "- " bullets. Everything else stays plain text. */
function Formatted({ text }: { text: string }) {
  const inline = (line: string) =>
    line.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).map((part, i) =>
      part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
        <strong key={i} className="font-semibold text-fg">
          {part.slice(2, -2)}
        </strong>
      ) : /^\*[^*\s][^*]*\*$/.test(part) ? (
        <em key={i}>{part.slice(1, -1)}</em>
      ) : (
        part
      ),
    );
  return (
    <>
      {text.split("\n").map((line, i) => {
        if (/^\s*([-*_])\1{2,}\s*$/.test(line)) return <hr key={i} className="my-2 border-line" />;
        const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
        if (heading) return <div key={i} className="font-semibold text-fg">{inline(heading[1])}</div>;
        const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
        return bullet ? (
          <div key={i} className="flex gap-2">
            <span aria-hidden className="mt-[0.6em] h-1 w-1 shrink-0 rounded-full bg-fg-subtle" />
            <span>{inline(bullet[1])}</span>
          </div>
        ) : (
          <div key={i}>{line ? inline(line) : " "}</div>
        );
      })}
    </>
  );
}

type Call = Extract<TraceEvent, { type: "tool_call" }>;
type Result = Extract<TraceEvent, { type: "tool_result" }>;
type Guard = Extract<TraceEvent, { type: "guardrail" }>;

/** Collapsible summary of what the agent did to produce one reply, inline under the bubble. */
function Reasoning({ turn, onShowTrace }: { turn: TurnTrace; onShowTrace: (turn: number) => void }) {
  const calls = turn.events.filter((e): e is Call => e.type === "tool_call");
  const results = new Map(turn.events.filter((e): e is Result => e.type === "tool_result").map((e) => [e.id, e]));
  const guards = turn.events.filter((e): e is Guard => e.type === "guardrail");
  const handoff = turn.events.some((e) => e.type === "handoff");
  if (calls.length === 0) return null;
  return (
    <details className="group mt-1.5 w-full max-w-[88%] rounded-lg border border-line bg-surface text-[12px]">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-fg-subtle hover:text-fg">
        <svg aria-hidden viewBox="0 0 12 12" className="h-3 w-3 transition group-open:rotate-90">
          <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span>
          {calls.length} tool call{calls.length === 1 ? "" : "s"}
          {guards.length > 0 && ` · ${guards.length} guardrail${guards.length === 1 ? "" : "s"}`}
        </span>
        {handoff && <Pill tone="accent">handoff</Pill>}
      </summary>
      <ul className="space-y-1 border-t border-line px-3 py-2">
        {calls.map((c) => {
          const r = results.get(c.id);
          return (
            <li key={c.id} className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11.5px] text-fg">{c.name}</span>
              <span className={r?.is_error ? "text-bad" : "text-fg-subtle"}>{!r ? "running…" : r.is_error ? "error" : `${r.ms} ms`}</span>
            </li>
          );
        })}
        {guards.length > 0 && (
          <li className="flex flex-wrap gap-1 pt-1">
            {guards.map((g, i) => (
              <Pill key={i} tone={OUTCOME_TONE[g.outcome]} mono title={g.detail}>
                {g.id} {g.outcome}
              </Pill>
            ))}
          </li>
        )}
        <li className="pt-1">
          <button onClick={() => onShowTrace(turn.turn)} className="text-accent hover:underline">
            Open in trace →
          </button>
        </li>
      </ul>
    </details>
  );
}

function AgentAvatar() {
  return <span aria-hidden className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">S</span>;
}

function Bubble({ m, turn, onShowTrace }: { m: ChatMessage; turn?: TurnTrace; onShowTrace: (turn: number) => void }) {
  if (m.role === "system") {
    return <div className="fade-in mx-auto max-w-[92%] rounded-lg bg-bad-soft px-3 py-2 text-[12.5px] text-bad ring-1 ring-inset ring-bad/20">{m.text}</div>;
  }
  const mine = m.role === "customer";
  const tags = m.text ? detectLanguages(m.text) : [];
  if (mine) {
    return (
      <div className="fade-in flex flex-col items-end">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-[14px] leading-relaxed text-white">
          {m.text}
        </div>
        {tags.length > 0 && <div className="mt-1 text-[11px] text-fg-subtle">{tags.join(" · ")}</div>}
      </div>
    );
  }
  return (
    <div className="fade-in flex gap-2.5">
      <AgentAvatar />
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-tl-md bg-subtle px-3.5 py-2 text-[14px] leading-relaxed text-fg">
          {m.text ? (
            <Formatted text={m.text} />
          ) : m.pending ? (
            <span className="typing inline-flex gap-1 py-1.5" aria-label="Agent is working">
              <span className="h-1.5 w-1.5 rounded-full bg-fg-subtle" />
              <span className="h-1.5 w-1.5 rounded-full bg-fg-subtle" />
              <span className="h-1.5 w-1.5 rounded-full bg-fg-subtle" />
            </span>
          ) : null}
        </div>
        {turn && <Reasoning turn={turn} onShowTrace={onShowTrace} />}
      </div>
    </div>
  );
}

/** An earlier conversation's opening message, and the preset it came from if any. */
export interface Replay {
  preset: Preset | null;
  text: string;
}

export function Chat(props: {
  messages: ChatMessage[];
  turns: TurnTrace[];
  busy: boolean;
  version: AgentVersionId;
  onSend: (text: string) => void;
  onReset: () => void;
  onShowTrace: (turn: number) => void;
  picked: Preset | null;
  onPreset: (p: Preset) => void;
  replay: Replay | null;
  onReplay: () => void;
}) {
  const [input, setInput] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  // A preset's follow-ups only make sense inside its own conversation.
  const preset = props.messages.length ? props.picked : null;

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [props.messages]);

  const submit = () => {
    if (!input.trim()) return;
    props.onSend(input);
    setInput("");
  };

  // Each send adds one customer message, one agent (or error) message and one trace turn, in order.
  let agentIndex = 0;
  const thread = props.messages.map((m) => {
    const turn = m.role === "customer" ? undefined : props.turns[agentIndex++];
    return <Bubble key={m.id} m={m} turn={turn} onShowTrace={props.onShowTrace} />;
  });

  return (
    <section className="flex h-full flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-panel">
      <header className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <div>
          <h2 className="text-[15px] font-semibold text-fg">Chat</h2>
          <p className="text-[12px] text-fg-subtle">Island Airlines support · agent {props.version}</p>
        </div>
        {props.messages.length > 0 && (
          <button
            onClick={props.onReset}
            disabled={props.busy}
            className="fade-in rounded-lg border border-line-strong px-2.5 py-1 text-[12px] font-medium text-fg-muted transition hover:bg-subtle hover:text-fg disabled:cursor-not-allowed disabled:text-fg-subtle"
          >
            New chat
          </button>
        )}
      </header>

      <div className="border-b border-line px-4 py-2.5">
        <div className="mb-1.5 text-[11px] font-medium text-fg-subtle">Scenarios</div>
        <div className="grid gap-1.5 sm:grid-cols-3">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              disabled={props.busy}
              onClick={() => props.onPreset(p)}
              title={p.situation}
              className={`flex min-w-0 items-baseline justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left sm:block transition disabled:cursor-not-allowed disabled:opacity-50 ${
                preset?.id === p.id ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong hover:bg-canvas"
              }`}
            >
              <span className={`block truncate text-[12.5px] font-medium ${preset?.id === p.id ? "text-accent" : "text-fg"}`}>{p.label}</span>
              <span className="block truncate text-[11px] text-fg-subtle">{p.customer.split(" · ")[1]}</span>
            </button>
          ))}
        </div>
      </div>

      <div ref={scroller} className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <div className="flex gap-2.5">
          <AgentAvatar />
          <div className="max-w-[88%] rounded-2xl rounded-tl-md bg-subtle px-3.5 py-2 text-[14px] leading-relaxed text-fg">{GREETING}</div>
        </div>
        {props.messages.length === 0 && props.replay && (
          <div className="fade-in ml-[34px] rounded-lg border border-accent/30 bg-accent-soft px-3 py-2.5">
            <p className="text-[12.5px] text-fg-muted">
              You switched to <span className="font-medium text-fg">{props.version}</span>, so the chat was cleared.
            </p>
            {!props.replay.preset && <p className="mt-1 truncate text-[12.5px] text-fg">“{props.replay.text}”</p>}
            <button
              onClick={props.onReplay}
              disabled={props.busy}
              className="mt-2 rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
            >
              Run {props.replay.preset ? props.replay.preset.label : "this message"} again on {props.version} →
            </button>
          </div>
        )}
        {props.messages.length === 0 && !props.replay && (
          <p className="pl-[34px] text-[12px] text-fg-subtle">
            Pick a scenario above, or try booking <span className="font-mono text-fg-muted">IA5HB1</span> (Wijaya) or{" "}
            <span className="font-mono text-fg-muted">IA2PX6</span> (Reyes). Policies lists every mock booking.
            <span className="mt-1.5 block">
              Then switch <span className="font-medium text-fg-muted">v1–v6</span> in the top bar and run it again: same conversation, different safety design.
            </span>
          </p>
        )}
        {thread}
      </div>

      {preset && (
        <div className="flex flex-wrap gap-1.5 px-4 pt-3">
          {preset.chips.map((c) => (
            <button
              key={c.label}
              disabled={props.busy}
              onClick={() => props.onSend(c.text)}
              className="rounded-full border border-line px-2.5 py-1 text-[12px] text-fg-muted transition hover:border-accent hover:text-accent disabled:opacity-40"
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      <form
        className="p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-center gap-2 rounded-xl border border-line bg-surface p-1.5 pl-3 transition focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/15">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Write as the customer…"
            maxLength={2000}
            className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-fg-subtle"
          />
          <button
            type="submit"
            disabled={props.busy || !input.trim()}
            className="rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-white transition hover:bg-accent-hover disabled:opacity-40"
          >
            Send
          </button>
        </div>
      </form>
    </section>
  );
}
