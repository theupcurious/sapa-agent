import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Messages per hour from one IP. */
export const IP_LIMIT = 30;
/** Messages per day across all visitors. Resets at 00:00 UTC (8 am Singapore). */
export const DAILY_LIMIT = 500;

interface Limiters {
  ip: Ratelimit;
  daily: Ratelimit;
}

let upstash: Limiters | null | undefined;

function upstashLimiters(): Limiters | null {
  if (upstash !== undefined) return upstash;
  // The KV_ names are what the Upstash integration in Vercel's Marketplace creates.
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return (upstash = null);
  const redis = new Redis({ url, token });
  upstash = {
    ip: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(IP_LIMIT, "1 h"), prefix: "sapa" }),
    // Fixed windows are aligned to the epoch, so a 1 day window starts at 00:00 UTC.
    daily: new Ratelimit({ redis, limiter: Ratelimit.fixedWindow(DAILY_LIMIT, "1 d"), prefix: "sapa:daily" }),
  };
  return upstash;
}

// Local fallback. Per-instance only, so production should configure Upstash.
const memory = new Map<string, number[]>();
let day = { index: 0, used: 0 };

export type LimitResult = { ok: true; remaining: number } | { ok: false; scope: "ip" | "daily" };

export async function checkRateLimit(key: string): Promise<LimitResult> {
  const limiters = upstashLimiters();
  // The per-IP check runs first, so a blocked IP doesn't use up the daily budget.
  if (limiters) {
    const perIp = await limiters.ip.limit(key);
    if (!perIp.success) return { ok: false, scope: "ip" };
    const daily = await limiters.daily.limit("all");
    return daily.success ? { ok: true, remaining: perIp.remaining } : { ok: false, scope: "daily" };
  }
  const now = Date.now();
  const hits = (memory.get(key) ?? []).filter((t) => now - t < HOUR_MS);
  if (hits.length >= IP_LIMIT) return { ok: false, scope: "ip" };
  const today = Math.floor(now / DAY_MS);
  if (day.index !== today) day = { index: today, used: 0 };
  if (day.used >= DAILY_LIMIT) return { ok: false, scope: "daily" };
  day.used += 1;
  hits.push(now);
  memory.set(key, hits);
  return { ok: true, remaining: IP_LIMIT - hits.length };
}
