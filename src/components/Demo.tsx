"use client";

import { useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { AgentVersionId } from "@/agent/types";
import type { EvalData } from "@/lib/evalData";
import type { Preset } from "@/lib/presets";
import { GUARDRAILS } from "@/policy/rules";
import { Chat, type Replay } from "./Chat";
import { VERSUS_ID } from "./EvalStudies";
import { EvalsView } from "./EvalsView";
import { Intro } from "./Intro";
import { LaunchView } from "./LaunchView";
import { PolicyView } from "./PolicyView";
import { traceTurnId, TraceView } from "./TraceView";
import { useAgent } from "./useAgent";
import { VERSION_STORY, VersionCard } from "./VersionCard";

const TABS = ["Trace", "Policies", "Evals", "Launch"] as const;
type Tab = (typeof TABS)[number];

const INTRO_KEY = "sapa:intro-hidden";
const INTRO_EVENT = "sapa:intro";
const subscribeIntro = (cb: () => void) => {
  window.addEventListener("storage", cb);
  window.addEventListener(INTRO_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(INTRO_EVENT, cb);
  };
};
const readIntroHidden = () => {
  try {
    return localStorage.getItem(INTRO_KEY) === "1";
  } catch {
    return false;
  }
};
const setIntroHidden = (hidden: boolean) => {
  try {
    if (hidden) localStorage.setItem(INTRO_KEY, "1");
    else localStorage.removeItem(INTRO_KEY);
  } catch {}
  window.dispatchEvent(new Event(INTRO_EVENT));
};

const VERSIONS = (["v1", "v2", "v3", "v4", "v5", "v6"] as const).map((id) => ({ id, hint: `${id} · ${VERSION_STORY[id].name}` }));

function AppBar({
  version,
  busy,
  conversations,
  onVersion,
  repoUrl,
  videoUrl,
  onAbout,
}: {
  version: AgentVersionId;
  busy: boolean;
  conversations: number;
  onVersion: (v: AgentVersionId) => void;
  repoUrl: string;
  videoUrl?: string;
  onAbout?: () => void;
}) {
  return (
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent text-[12px] font-bold text-white">S</span>
        <span className="text-[14px] font-semibold text-fg">Sapa</span>
        <span className="hidden text-line-strong sm:inline">/</span>
        <span className="hidden truncate text-[14px] text-fg-muted sm:inline">Island Airlines IROPS</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="hidden items-center gap-1.5 text-[12px] text-fg-subtle lg:flex">
          3 languages <span className="text-line-strong">·</span> {GUARDRAILS.length} guardrails <span className="text-line-strong">·</span> {conversations} test conversations
        </span>
        <div role="radiogroup" aria-label="Agent version" className="flex rounded-lg bg-subtle p-0.5 ring-1 ring-inset ring-line">
          {VERSIONS.map((v) => (
            <button
              key={v.id}
              role="radio"
              aria-checked={version === v.id}
              title={v.hint}
              disabled={busy}
              onClick={() => onVersion(v.id)}
              className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition disabled:cursor-not-allowed ${
                version === v.id ? "bg-surface text-fg shadow-panel ring-1 ring-line" : "text-fg-subtle hover:text-fg"
              }`}
            >
              {v.id}
            </button>
          ))}
        </div>
        {onAbout && (
          <button onClick={onAbout} className="text-[13px] text-fg-muted hover:text-fg">
            About
          </button>
        )}
        {videoUrl && (
          <a href={videoUrl} target="_blank" rel="noreferrer" className="hidden text-[13px] text-fg-muted hover:text-fg md:inline">
            Walkthrough
          </a>
        )}
        <a href={repoUrl} className="flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg" title="Source on GitHub">
          <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4 fill-current">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
          </svg>
          <span className="hidden sm:inline">GitHub</span>
        </a>
      </div>
    </header>
  );
}

export function Demo({ evals, repoUrl, videoUrl }: { evals: EvalData; repoUrl: string; videoUrl?: string }) {
  const agent = useAgent();
  const [tab, setTab] = useState<Tab>("Policies");
  const [picked, setPicked] = useState<Preset | null>(null);
  // The conversation a version switch just cleared, offered again on the new version.
  const [replay, setReplay] = useState<Replay | null>(null);
  const introHidden = useSyncExternalStore(subscribeIntro, readIntroHidden, () => false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const showIntro = aboutOpen || (!introHidden && agent.turns.length === 0 && !replay);
  const send = (text: string) => {
    setAboutOpen(false);
    setReplay(null);
    setTab("Trace");
    void agent.send(text);
  };
  const runPreset = (p: Preset) => {
    agent.reset();
    setPicked(p);
    send(p.opening);
  };
  const switchVersion = (v: AgentVersionId) => {
    if (v === agent.version) return;
    if (agent.turns.length > 0) setReplay({ preset: picked, text: agent.turns[0].userText });
    setPicked(null);
    agent.setVersion(v);
  };
  const runReplay = () => {
    if (!replay) return;
    agent.reset();
    setPicked(replay.preset);
    send(replay.text);
  };
  const newChat = () => {
    agent.reset();
    setPicked(null);
  };
  // On a phone the Inspector sits below the chat, so opening the tab isn't enough: scroll to the section too.
  const openAt = (t: Tab, id: string) => {
    flushSync(() => setTab(t)); // the target exists only once its tab has rendered
    document.getElementById(id)?.scrollIntoView({ block: "start" });
  };
  const conversations = evals.versus?.rows.reduce((n, r) => n + r.cases, 0) ?? evals.results.at(-1)?.cases.length ?? 0;
  const guardrailCount = agent.turns.flatMap((t) => t.events).filter((e) => e.type === "guardrail").length;

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <AppBar
        version={agent.version}
        busy={agent.busy}
        conversations={conversations}
        onVersion={switchVersion}
        repoUrl={repoUrl}
        videoUrl={videoUrl}
        onAbout={showIntro ? undefined : () => setAboutOpen(true)}
      />
      {showIntro && (
        <Intro
          evals={evals}
          busy={agent.busy}
          onTry={runPreset}
          onCompare={() => openAt("Evals", VERSUS_ID)}
          onHide={() => {
            setAboutOpen(false);
            setIntroHidden(true);
          }}
        />
      )}

      <main className="grid flex-1 gap-4 p-4 lg:min-h-0 lg:grid-cols-[minmax(0,3fr)_minmax(380px,2fr)]">
        <section className="order-2 flex min-h-[480px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-panel lg:order-1 lg:min-h-0">
          {!showIntro && <VersionCard version={agent.version} evals={evals} busy={agent.busy} onTry={runPreset} onCompare={() => setTab("Evals")} />}
          <div className="flex items-center justify-between border-b border-line px-4">
            <nav className="-mb-px flex gap-5" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={`flex items-center gap-1.5 border-b-2 py-3 text-[13px] font-medium transition ${
                    tab === t ? "border-accent text-fg" : "border-transparent text-fg-subtle hover:text-fg"
                  }`}
                >
                  {t}
                  {t === "Trace" && guardrailCount > 0 && (
                    <span className="rounded-full bg-accent-soft px-1.5 text-[11px] font-semibold text-accent">{guardrailCount}</span>
                  )}
                </button>
              ))}
            </nav>
            <span className="hidden items-center gap-1.5 text-[12px] text-fg-subtle sm:flex">
              <span className={`h-1.5 w-1.5 rounded-full ${agent.busy ? "animate-pulse bg-accent" : "bg-ok"}`} />
              {agent.busy ? "Agent working" : "Idle"}
            </span>
          </div>
          <div className="flex-1 overflow-y-auto">
            {tab === "Trace" && <TraceView turns={agent.turns} session={agent.session} />}
            {tab === "Policies" && <PolicyView />}
            {tab === "Evals" && <EvalsView data={evals} version={agent.version} />}
            {tab === "Launch" && <LaunchView data={evals} version={agent.version} />}
          </div>
        </section>

        <div className="order-1 h-[78dvh] min-h-[520px] lg:order-2 lg:h-auto lg:min-h-0">
          <Chat
            messages={agent.messages}
            turns={agent.turns}
            busy={agent.busy}
            version={agent.version}
            onSend={send}
            picked={picked}
            onPreset={runPreset}
            replay={replay}
            onReplay={runReplay}
            onReset={newChat}
            onShowTrace={(turn) => openAt("Trace", traceTurnId(turn))}
          />
        </div>
      </main>

      <footer className="shrink-0 px-4 pb-3 text-[11px] leading-relaxed text-fg-subtle">
        Concept demo. Island Airlines is fictional. Policies are illustrative and modelled loosely on typical SEA carrier terms and regional
        passenger-rights rules; not legal advice and not affiliated with any airline.
      </footer>
    </div>
  );
}
