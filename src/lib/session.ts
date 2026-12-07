import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { newSession, type SessionState } from "@/agent/types";

/**
 * Session state (verified booking, failed auth count, handoff flag, issued remedies)
 * travels as an HMAC-signed token, so serverless instances stay stateless and the
 * client cannot edit it.
 */
let devSecret: string | null = null;

function secret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured && configured.length >= 32) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET must be set (32+ characters) in production");
  }
  devSecret ??= randomBytes(32).toString("hex");
  return devSecret;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function encodeSession(state: SessionState): string {
  const payload = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function decodeSession(token: string | null | undefined): SessionState {
  if (!token) return newSession();
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return newSession();
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return newSession();
  try {
    const state = JSON.parse(Buffer.from(payload, "base64url").toString()) as SessionState;
    return state.v === 1 ? state : newSession();
  } catch {
    return newSession();
  }
}
