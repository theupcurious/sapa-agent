"use client";

import { useCallback, useRef, useState } from "react";
import { DEFAULT_VERSION, type AgentVersionId, type SessionState, type TraceEvent } from "@/agent/types";

export interface ChatMessage {
  id: number;
  role: "customer" | "agent" | "system";
  text: string;
  pending?: boolean;
}

export interface TurnTrace {
  turn: number;
  userText: string;
  events: TraceEvent[];
}

export function useAgent() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [turns, setTurns] = useState<TurnTrace[]>([]);
  const [session, setSession] = useState<SessionState | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersionState] = useState<AgentVersionId>(DEFAULT_VERSION);
  const history = useRef<unknown[]>([]);
  const token = useRef<string | null>(null);
  const nextId = useRef(1);
  const turnCount = useRef(0);

  const reset = useCallback(() => {
    setMessages([]);
    setTurns([]);
    setSession(null);
    history.current = [];
    token.current = null;
    turnCount.current = 0;
  }, []);

  /** Changing version changes the system prompt, so it starts a fresh conversation. */
  const setVersion = useCallback(
    (v: AgentVersionId) => {
      setVersionState(v);
      reset();
    },
    [reset],
  );

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;
      setBusy(true);
      const userId = nextId.current++;
      const agentId = nextId.current++;
      setMessages((m) => [...m, { id: userId, role: "customer", text: trimmed }, { id: agentId, role: "agent", text: "", pending: true }]);
      const turnIndex = turnCount.current++;
      setTurns((t) => [...t, { turn: turnIndex + 1, userText: trimmed, events: [] }]);

      const pushEvent = (e: TraceEvent) =>
        setTurns((t) => t.map((x, i) => (i === turnIndex ? { ...x, events: [...x.events, e] } : x)));
      const setAgent = (fn: (m: ChatMessage) => ChatMessage) =>
        setMessages((all) => all.map((m) => (m.id === agentId ? fn(m) : m)));

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: trimmed, history: history.current, session: token.current, version }),
        });
        if (!res.ok || !res.body) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Request failed (${res.status})`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let gotFinal = false;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line) as TraceEvent;
            switch (event.type) {
              case "text_delta":
                setAgent((m) => ({ ...m, text: m.text + event.text }));
                break;
              case "tool_call":
                // Text before a tool call is a progress note; keep it, separated from what follows.
                setAgent((m) => (m.text && !m.text.endsWith("\n\n") ? { ...m, text: `${m.text}\n\n` } : m));
                pushEvent(event);
                break;
              case "final":
                gotFinal = true;
                setAgent((m) => ({ ...m, text: m.text.trim() || event.text, pending: false }));
                pushEvent(event);
                break;
              case "history":
                history.current = event.messages;
                break;
              case "session":
                token.current = event.token;
                setSession(event.state);
                break;
              case "error":
                throw new Error(event.message);
              default:
                pushEvent(event);
            }
          }
        }
        if (!gotFinal) throw new Error("The response ended early. Please try again.");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Something went wrong.";
        setAgent((m) => ({ ...m, role: "system", text: message, pending: false }));
        pushEvent({ type: "error", message });
      } finally {
        setBusy(false);
      }
    },
    [busy, version],
  );

  return { messages, turns, session, busy, version, setVersion, send, reset };
}
