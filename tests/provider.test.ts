import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { modelConfig } from "@/agent/provider";
import { DEFAULT_VERSION } from "@/agent/types";
import { VERSION_IDS } from "@/agent/versions";

describe("default version and model", () => {
  beforeEach(() => {
    for (const k of ["MODEL", "CHECK_MODEL", "EFFORT"]) vi.stubEnv(k, "");
    vi.stubEnv("PROVIDER", "openrouter");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("opens on v6 and runs each version on the model behind its results", () => {
    expect(DEFAULT_VERSION).toBe("v6");
    for (const v of VERSION_IDS) {
      expect(modelConfig(v).model, v).toBe(`deepseek/deepseek-v4.1-flash-${v === "v6" ? "1214" : "1017"}`);
    }
  });

  it("lets MODEL override every version", () => {
    vi.stubEnv("MODEL", "some/model");
    for (const v of VERSION_IDS) expect(modelConfig(v).model).toBe("some/model");
  });
});
