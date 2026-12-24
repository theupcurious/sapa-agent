import { z } from "zod";
import { LIMITS, runTurn, type MessageParam } from "@/agent/loop";
import { createCaller, describeModelError, modelConfig } from "@/agent/provider";
import { DEFAULT_VERSION, type TraceEvent } from "@/agent/types";
import { VERSIONS, isVersionId } from "@/agent/versions";
import { MAX_BODY_CHARS, MAX_HISTORY_MESSAGES, customerTurns } from "@/lib/limits";
import { DAILY_LIMIT, IP_LIMIT, checkRateLimit } from "@/lib/ratelimit";
import { decodeSession, encodeSession } from "@/lib/session";

export const maxDuration = 150;

const Body = z.object({
  message: z.string().trim().min(1).max(2000),
  // Opaque, append-only API transcript from earlier turns. Only user/assistant roles are accepted;
  // anything a client tampers with here still has to pass the guardrails, which re-check from data.
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.unknown() })).max(MAX_HISTORY_MESSAGES),
  session: z.string().max(8000).nullable(),
  version: z.string().optional(),
});

function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return Response.json({ error: "Conversation too long. Start a new one." }, { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(raw || "{}");
  } catch {
    return Response.json({ error: "Bad request" }, { status: 400 });
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) return Response.json({ error: "Bad request" }, { status: 400 });

  const session = decodeSession(parsed.data.session);
  session.turns = Math.max(session.turns, customerTurns(parsed.data.history));
  if (session.turns >= LIMITS.MAX_TURNS) {
    return Response.json({ error: `This demo conversation reached ${LIMITS.MAX_TURNS} turns. Start a new one.` }, { status: 429 });
  }

  // Checked last, so a rejected request doesn't count against either limit.
  const limit = await checkRateLimit(clientIp(req));
  if (!limit.ok) {
    const error = limit.scope === "ip"
      ? `Rate limit reached (${IP_LIMIT} messages per hour). Try again later.`
      : `The demo has reached its limit of ${DAILY_LIMIT} messages for today. It resets at 8 am Singapore time. The Evals tab still works.`;
    return Response.json({ error }, { status: 429 });
  }
  const versionId = parsed.data.version && isVersionId(parsed.data.version) ? parsed.data.version : DEFAULT_VERSION;
  const version = VERSIONS[versionId];

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: TraceEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const result = await runTurn({
          call: createCaller(),
          version,
          config: modelConfig(versionId),
          history: parsed.data.history as MessageParam[],
          userText: parsed.data.message,
          session,
          emit,
        });
        emit({ type: "history", messages: result.messages });
        emit({ type: "session", token: encodeSession(result.session), state: result.session });
      } catch (error) {
        const message = describeModelError(error);
        console.error(error);
        emit({ type: "error", message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-RateLimit-Remaining": String(limit.remaining) },
  });
}
