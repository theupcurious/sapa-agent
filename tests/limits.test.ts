import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customerTurns } from "@/lib/limits";

describe("customerTurns", () => {
  it("counts customer messages, not tool results", () => {
    expect(
      customerTurns([
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "text", text: "hello" }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "{}" }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "{}" }, { type: "text", text: "next" }] },
        { role: "user", content: [null] },
        { role: "user" },
      ]),
    ).toBe(2);
  });
});

describe("checkRateLimit (in-memory)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("KV_REST_API_URL", "");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-01T01:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("blocks one IP without using up the daily budget", async () => {
    const { checkRateLimit, IP_LIMIT, DAILY_LIMIT } = await import("@/lib/ratelimit");
    for (let i = 0; i < IP_LIMIT; i++) expect((await checkRateLimit("a")).ok).toBe(true);
    for (let i = 0; i < DAILY_LIMIT; i++) expect(await checkRateLimit("a")).toEqual({ ok: false, scope: "ip" });
    expect((await checkRateLimit("b")).ok).toBe(true);
  });

  it("caps all visitors together and resets the next UTC day", async () => {
    const { checkRateLimit, DAILY_LIMIT } = await import("@/lib/ratelimit");
    for (let i = 0; i < DAILY_LIMIT; i++) expect((await checkRateLimit(`ip-${i}`)).ok).toBe(true);
    expect(await checkRateLimit("new")).toEqual({ ok: false, scope: "daily" });
    vi.setSystemTime(new Date("2026-03-02T00:00:00Z"));
    expect((await checkRateLimit("new")).ok).toBe(true);
  });
});
