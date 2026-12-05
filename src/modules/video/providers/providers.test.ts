import { describe, expect, it } from "vitest";
import { createMockProvider, estimateUsd, getVideoProvider, promptHash } from "./index";

describe("mock provider", () => {
  it("runs, reports progress, then finishes", async () => {
    let t = 0;
    const p = createMockProvider({ durationMs: 1_000, now: () => t });
    const { providerJobId } = await p.submit({ prompt: "cat", seconds: 6, aspect: "9:16" });
    t = 500;
    expect(await p.check(providerJobId)).toEqual({ status: "running", progress: 50 });
    t = 1_000;
    expect(await p.check(providerJobId)).toMatchObject({ status: "done" });
  });
  it("fails on demand", async () => {
    let t = 0;
    const p = createMockProvider({ durationMs: 10, now: () => t });
    const { providerJobId } = await p.submit({ prompt: "x [fail]", seconds: 5, aspect: "16:9" });
    t = 20;
    expect(await p.check(providerJobId)).toEqual({ status: "failed", error: "MOCK_FAILURE" });
  });
  it("defaults to mock and rejects unknown names", () => {
    expect(getVideoProvider(undefined).name).toBe("mock");
    expect(() => getVideoProvider("sora")).toThrow();
  });
});

describe("prompt hash (Cách tính §5)", () => {
  const base = {
    provider: "fal",
    model: "wan",
    seconds: 6,
    aspect: "9:16",
    quality: "draft",
  };
  it("ignores spacing and case but keeps diacritics", () => {
    const a = promptHash({ ...base, prompt: "  Mèo phi hành gia  lướt ván " });
    const b = promptHash({ ...base, prompt: "mèo phi hành gia lướt ván" });
    const c = promptHash({ ...base, prompt: "meo phi hanh gia luot van" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(promptHash({ ...base, prompt: "x", quality: "final" })).not.toBe(
      promptHash({ ...base, prompt: "x" }),
    );
  });
  it("estimates 0.24 USD for 8 s at 0.03", () => {
    expect(estimateUsd(8, 0.03)).toBe(0.24);
  });
});
