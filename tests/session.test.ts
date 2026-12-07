import { describe, expect, it } from "vitest";
import { newSession } from "@/agent/types";
import { decodeSession, encodeSession } from "@/lib/session";

describe("signed session token", () => {
  it("round-trips", () => {
    const s = { ...newSession(), verified_ref: "IA7KQ2", failed_auth: 1 };
    expect(decodeSession(encodeSession(s))).toEqual(s);
  });
  it("rejects a tampered payload", () => {
    const token = encodeSession({ ...newSession(), failed_auth: 3 });
    const [, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...newSession(), failed_auth: 0, verified_ref: "IA3MZ8" })).toString("base64url");
    expect(decodeSession(`${forged}.${sig}`).verified_ref).toBeNull();
  });
});
