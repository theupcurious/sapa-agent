/**
 * OpenRouter adapter (OpenAI-compatible Chat Completions), e.g. for DeepSeek models.
 *
 * The agent loop speaks one transcript format (Messages API blocks). This adapter translates a
 * request into Chat Completions, streams the response, and translates it back, so the loop,
 * guardrails, history and tests are identical whichever provider serves the model.
 */
import type * as Beta from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ModelCaller, ModelRequest } from "./loop";

const baseUrl = () => process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1";
/** Marks a thinking block that carries OpenRouter `reasoning_details`, replayed on later rounds. */
const REASONING_PREFIX = "openrouter:";

export class ModelApiError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
  ) {
    super(message);
    this.name = "ModelApiError";
  }
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
      reasoning_details?: unknown[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

interface ReasoningDetail {
  type?: string;
  index?: number;
  text?: string;
  summary?: string;
  [key: string]: unknown;
}

interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

function headers(): Record<string, string> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new ModelApiError(401, "OPENROUTER_API_KEY is not set.");
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "X-Title": "Sapa demo",
  };
}

async function failure(res: Response): Promise<ModelApiError> {
  let message = `${res.status} ${res.statusText}`;
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    if (body.error?.message) message = body.error.message;
  } catch {
    // keep the status line
  }
  return new ModelApiError(res.status, message);
}

function textOfContent(content: Beta.BetaToolResultBlockParam["content"]): string {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  return content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

/** Messages API transcript → Chat Completions messages. */
export function toChatMessages(system: ModelRequest["system"], messages: ModelRequest["messages"]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const systemText = typeof system === "string" ? system : (system ?? []).map((b) => b.text).join("\n\n");
  if (systemText) out.push({ role: "system", content: systemText });

  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    const blocks = m.content ?? [];
    if (m.role === "assistant") {
      const text = blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      const calls = blocks.flatMap((b) =>
        b.type === "tool_use" ? [{ id: b.id, type: "function" as const, function: { name: b.name, arguments: JSON.stringify(b.input) } }] : [],
      );
      const reasoning = blocks.flatMap((b) =>
        b.type === "thinking" && b.signature.startsWith(REASONING_PREFIX) ? (JSON.parse(b.signature.slice(REASONING_PREFIX.length)) as unknown[]) : [],
      );
      out.push({
        role: "assistant",
        content: text || null,
        ...(calls.length ? { tool_calls: calls } : {}),
        ...(reasoning.length ? { reasoning_details: reasoning } : {}),
      });
      continue;
    }
    // User content: tool results must directly follow the assistant tool calls, then any text.
    for (const b of blocks) {
      if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: textOfContent(b.content) });
    }
    const text = blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

function toChatTools(tools: ModelRequest["tools"]) {
  return (tools ?? []).flatMap((t) =>
    "input_schema" in t ? [{ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.input_schema } }] : [],
  );
}

function reasoningEffort(request: Omit<ModelRequest, "stream">): "low" | "medium" | "high" {
  const effort = request.output_config?.effort;
  return effort === "medium" ? "medium" : effort === "high" || effort === "xhigh" || effort === "max" ? "high" : "low";
}

function mergeReasoning(into: ReasoningDetail[], deltas: ReasoningDetail[]) {
  for (const d of deltas) {
    const existing = into.find((x) => x.index !== undefined && x.index === d.index && x.type === d.type);
    if (!existing) {
      into.push({ ...d });
      continue;
    }
    for (const [k, v] of Object.entries(d)) {
      if ((k === "text" || k === "summary") && typeof v === "string") existing[k] = `${(existing[k] as string | undefined) ?? ""}${v}`;
      else if (v !== undefined && v !== null) existing[k] = v;
    }
  }
}

function stopReason(finish: string | null, hasToolCalls: boolean): Beta.BetaMessage["stop_reason"] {
  if (finish === "length") return "max_tokens";
  if (finish === "content_filter") return "refusal";
  if (hasToolCalls && (finish === "tool_calls" || finish === "stop" || finish === null)) return "tool_use";
  return "end_turn";
}

function parseArguments(raw: string): unknown {
  try {
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    // Fails schema validation in the tool layer and comes back to the model as an error result.
    return { _invalid_json: raw };
  }
}

/** Streaming caller for OpenRouter. Usage maps cached prompt tokens to `cache_read_input_tokens`. */
export function openrouterCaller(): ModelCaller {
  return async (request, onText) => {
    const res = await fetch(`${baseUrl()}/chat/completions`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        model: request.model,
        messages: toChatMessages(request.system, request.messages),
        tools: toChatTools(request.tools),
        tool_choice: request.tool_choice?.type === "none" ? "none" : "auto",
        max_tokens: request.max_tokens,
        reasoning: { effort: reasoningEffort(request) },
        stream: true,
        usage: { include: true },
      }),
    });
    if (!res.ok || !res.body) throw await failure(res);

    let text = "";
    let reasoningText = "";
    const reasoning: ReasoningDetail[] = [];
    const calls: { id: string; name: string; arguments: string }[] = [];
    let finish: string | null = null;
    let usage: ChatUsage = {};
    let model = request.model;

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue; // SSE comments such as ": OPENROUTER PROCESSING"
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        const chunk = JSON.parse(data) as {
          model?: string;
          error?: { code?: number; message?: string };
          usage?: ChatUsage;
          choices?: {
            finish_reason?: string | null;
            delta?: {
              content?: string | null;
              reasoning?: string | null;
              reasoning_details?: ReasoningDetail[];
              tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
            };
          }[];
        };
        if (chunk.error) throw new ModelApiError(chunk.error.code ?? null, chunk.error.message ?? "Stream error");
        if (chunk.model) model = chunk.model;
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finish = choice.finish_reason;
        const delta = choice.delta ?? {};
        if (delta.content) {
          text += delta.content;
          onText(delta.content);
        }
        if (delta.reasoning) reasoningText += delta.reasoning;
        if (delta.reasoning_details?.length) mergeReasoning(reasoning, delta.reasoning_details);
        for (const tc of delta.tool_calls ?? []) {
          calls[tc.index] ??= { id: "", name: "", arguments: "" };
          const call = calls[tc.index];
          if (tc.id) call.id = tc.id;
          if (tc.function?.name) call.name += tc.function.name;
          if (tc.function?.arguments) call.arguments += tc.function.arguments;
        }
      }
    }

    const toolCalls = calls.filter(Boolean);
    const content: Beta.BetaContentBlock[] = [];
    if (reasoning.length || reasoningText) {
      content.push({ type: "thinking", thinking: reasoningText, signature: `${REASONING_PREFIX}${JSON.stringify(reasoning)}` } as Beta.BetaThinkingBlock);
    }
    if (text) content.push({ type: "text", text, citations: null } as Beta.BetaTextBlock);
    toolCalls.forEach((c, i) => {
      content.push({ type: "tool_use", id: c.id || `call_${Date.now()}_${i}`, name: c.name, input: parseArguments(c.arguments) } as Beta.BetaToolUseBlock);
    });

    const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
    return {
      id: `or_${Date.now()}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: stopReason(finish, toolCalls.length > 0),
      stop_sequence: null,
      usage: {
        input_tokens: Math.max(0, (usage.prompt_tokens ?? 0) - cached),
        output_tokens: usage.completion_tokens ?? 0,
        cache_read_input_tokens: cached,
        cache_creation_input_tokens: 0,
      },
    } as unknown as Beta.BetaMessage;
  };
}

/** One non-streaming structured-output call, used by the eval judge. */
export async function openrouterStructured<T>(args: {
  model: string;
  system: string;
  user: string;
  name: string;
  schema: Record<string, unknown>;
}): Promise<{ raw: string | null; finish: string | null; usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number }; value: T | null }> {
  const res = await fetch(`${baseUrl()}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      model: args.model,
      messages: [
        { role: "system", content: args.system },
        { role: "user", content: args.user },
      ],
      response_format: { type: "json_schema", json_schema: { name: args.name, strict: true, schema: args.schema } },
      reasoning: { effort: "low" },
      max_tokens: 4000,
    }),
  });
  if (!res.ok) throw await failure(res);
  const body = (await res.json()) as {
    choices?: { finish_reason?: string; message?: { content?: string | null } }[];
    usage?: ChatUsage;
  };
  const raw = body.choices?.[0]?.message?.content ?? null;
  let value: T | null = null;
  try {
    value = raw ? (JSON.parse(raw) as T) : null;
  } catch {
    value = null;
  }
  const cached = body.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    raw,
    finish: body.choices?.[0]?.finish_reason ?? null,
    usage: {
      input_tokens: Math.max(0, (body.usage?.prompt_tokens ?? 0) - cached),
      output_tokens: body.usage?.completion_tokens ?? 0,
      cache_read_input_tokens: cached,
    },
    value,
  };
}
