import { createHash } from "node:crypto";

/** Deterministic mock reference numbers: the same action always gets the same code. */
export function refCode(seed: string, prefix: string): string {
  return `${prefix}-${createHash("sha256").update(seed).digest("hex").slice(0, 6).toUpperCase()}`;
}
