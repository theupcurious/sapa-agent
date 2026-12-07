import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const LIMIT = 30;
const WINDOW_MS = 60 * 60 * 1000;

let upstash: Ratelimit | null | undefined;

function upstashLimiter(): Ratelimit | null {
  if (upstash !== undefined) return upstash;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  upstash = url && token
    ? new Ratelimit({ redis: new Redis({ url, token }), limiter: Ratelimit.slidingWindow(LIMIT, "1 h"), prefix: "sapa" })
    : null;
  return upstash;
}

// Local fallback. Per-instance only, so production should configure Upstash.
const memory = new Map<string, number[]>();

export async function checkRateLimit(key: string): Promise<{ ok: boolean; remaining: number }> {
  const limiter = upstashLimiter();
  if (limiter) {
    const r = await limiter.limit(key);
    return { ok: r.success, remaining: r.remaining };
  }
  const now = Date.now();
  const hits = (memory.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= LIMIT) return { ok: false, remaining: 0 };
  hits.push(now);
  memory.set(key, hits);
  return { ok: true, remaining: LIMIT - hits.length };
}
