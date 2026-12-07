import { z } from "zod";
import { LIMITS, runTurn, type MessageParam } from "@/agent/loop";
import { createCaller, describeModelError, modelConfig } from "@/agent/provider";
import type { TraceEvent } from "@/agent/types";
import { VERSIONS, isVersionId } from "@/agent/versions";
import { checkRateLimit } from "@/lib/ratelimit";
import { decodeSession, encodeSession } from "@/lib/session";

export const maxDuration = 150;

const Body = z.object({
  message: z.string().trim().min(1).max(2000),
  // Opaque, append-only API transcript from earlier turns. Only user/assistant roles are accepted;
  // anything a client tampers with here still has to pass the guardrails, which re-check from data.
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.unknown() })).max(200),
  session: z.string().max(8000).nullable(),
  version: z.string().optional(),
});

function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (raw.length > 400_000) return Response.json({ error: "Conversation too long. Start a new one." }, { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(raw || "{}");
  } catch {
    return Response.json({ error: "Bad request" }, { status: 400 });
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) return Response.json({ error: "Bad request" }, { status: 400 });

  const limit = await checkRateLimit(clientIp(req));
  if (!limit.ok) return Response.json({ error: "Rate limit reached (30 messages per hour). Try again later." }, { status: 429 });

  const session = decodeSession(parsed.data.session);
  if (session.turns >= LIMITS.MAX_TURNS) {
    return Response.json({ error: `This demo conversation reached ${LIMITS.MAX_TURNS} turns. Start a new one.` }, { status: 429 });
  }
  const versionId = parsed.data.version && isVersionId(parsed.data.version) ? parsed.data.version : "v4";
  const version = VERSIONS[versionId];

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: TraceEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const result = await runTurn({
          call: createCaller(),
          version,
          config: modelConfig(),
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
