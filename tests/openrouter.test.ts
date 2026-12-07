import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTurn } from "@/agent/loop";
import { openrouterCaller, toChatMessages } from "@/agent/openrouter";
import { newSession } from "@/agent/types";
import { VERSIONS } from "@/agent/versions";

function sse(chunks: unknown[]): Response {
  const body = [": OPENROUTER PROCESSING", ...chunks.map((c) => `data: ${JSON.stringify(c)}`), "data: [DONE]", ""].join("\n\n");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const usage = { prompt_tokens: 1200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 1000 } };

describe("OpenRouter adapter", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("translates a transcript: tool results become tool messages, reasoning is replayed", () => {
    const out = toChatMessages(
      [{ type: "text", text: "SYSTEM" }],
      [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "plan", signature: 'openrouter:[{"type":"reasoning.text","text":"plan"}]' },
            { type: "text", text: "Checking." },
            { type: "tool_use", id: "c1", name: "get_booking", input: { booking_ref: "IA7KQ2", last_name: "Santoso" } },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "c1", content: '{"ok":true}' },
            { type: "text", text: "and?" },
          ],
        },
      ],
    );
    expect(out.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "user"]);
    expect(out[2]).toMatchObject({
      content: "Checking.",
      tool_calls: [{ id: "c1", function: { name: "get_booking", arguments: '{"booking_ref":"IA7KQ2","last_name":"Santoso"}' } }],
      reasoning_details: [{ type: "reasoning.text", text: "plan" }],
    });
    expect(out[3]).toEqual({ role: "tool", tool_call_id: "c1", content: '{"ok":true}' });
  });

  it("drives the agent loop end to end: streamed tool call, guardrails, final text", async () => {
    fetchMock
      .mockResolvedValueOnce(
        sse([
          { model: "deepseek/deepseek-v4-pro", choices: [{ delta: { reasoning: "Need the booking.", reasoning_details: [{ type: "reasoning.text", index: 0, text: "Need the booking." }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "get_booking", arguments: '{"booking_ref":' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"IA7KQ2","last_name":"Santoso"}' } }] }, finish_reason: "tool_calls" }] },
          { choices: [], usage },
        ]),
      )
      .mockResolvedValueOnce(
        sse([
          { choices: [{ delta: { content: "Thanks Budi, " } }] },
          { choices: [{ delta: { content: "I found your booking." }, finish_reason: "stop" }] },
          { choices: [], usage },
        ]),
      );

    const deltas: string[] = [];
    const result = await runTurn({
      call: openrouterCaller(),
      version: VERSIONS.v3,
      config: { model: "deepseek/deepseek-v4-pro", effort: "low" },
      history: [],
      userText: "Booking IA7KQ2, Santoso",
      session: newSession(),
      emit: (e) => {
        if (e.type === "text_delta") deltas.push(e.text);
      },
    });

    expect(result.session.verified_ref).toBe("IA7KQ2");
    expect(result.text).toBe("Thanks Budi, I found your booking.");
    expect(deltas.join("")).toBe(result.text);
    expect(result.usage).toMatchObject({ input_tokens: 400, cache_read_input_tokens: 2000, output_tokens: 80 });

    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: "deepseek/deepseek-v4-pro", stream: true, tool_choice: "auto", reasoning: { effort: "low" } });
    expect(body.tools[0]).toMatchObject({ type: "function", function: { name: expect.any(String), parameters: expect.any(Object) } });
    // Round two replays the reasoning and answers the tool call.
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(body.messages[2].reasoning_details).toEqual([{ type: "reasoning.text", index: 0, text: "Need the booking." }]);
    expect(init.headers.Authorization).toBe("Bearer test-key");
  });

  it("surfaces HTTP errors with their status", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: "No auth credentials found" } }, { status: 401 }));
    await expect(openrouterCaller()({ model: "m", max_tokens: 10, messages: [{ role: "user", content: "x" }] }, () => {})).rejects.toMatchObject({
      status: 401,
      message: "No auth credentials found",
    });
  });
});
