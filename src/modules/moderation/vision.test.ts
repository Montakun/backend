import { describe, expect, it, vi } from "vitest";
import { keywordModerator } from "./checker";
import { parseVisionAnswer, visionScanner, type VisionScannerOptions } from "./vision";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function scanner(answer: string | Error, over: Partial<VisionScannerOptions> = {}) {
  const ask = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const s = visionScanner({
    ask,
    read: async (key) => (key.endsWith(".jpg") ? JPG : key === "missing" ? null : PNG),
    threshold: 0.6,
    videoWithoutPoster: "review",
    ...over,
  });
  return { s, ask };
}

describe("parseVisionAnswer", () => {
  it("reads the JSON object, with or without fences and prose", () => {
    expect(parseVisionAnswer('{"category":"safe","confidence":0.98}')).toEqual({
      category: "safe",
      confidence: 0.98,
    });
    expect(
      parseVisionAnswer('```json\n{"category": "Nudity", "confidence": 91}\n```\nDone.'),
    ).toEqual({ category: "nudity", confidence: 0.91 });
  });
  it("refuses answers it cannot trust", () => {
    expect(parseVisionAnswer("I cannot help with that.")).toBeNull();
    expect(parseVisionAnswer('{"category":"weird","confidence":1}')).toBeNull();
  });
});

describe("vision scanner", () => {
  it("passes safe images and sends the file as a data URL", async () => {
    const { s, ask } = scanner('{"category":"safe","confidence":0.99}');
    expect(await s.scan({ key: "a.png", mime: "image/png" })).toEqual([]);
    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining("image safety classifier"),
      expect.stringMatching(/^data:image\/png;base64,/),
    );
  });
  it("flags unsafe images above the threshold only", async () => {
    expect(
      await scanner('{"category":"sexual","confidence":0.9}').s.scan({
        key: "a.png",
        mime: "image/png",
      }),
    ).toEqual(["nsfw_model:sexual:0.90"]);
    expect(
      await scanner('{"category":"gore","confidence":0.4}').s.scan({
        key: "a.png",
        mime: "image/png",
      }),
    ).toEqual([]);
    // a sexualised minor is flagged even at low confidence
    expect(
      await scanner('{"category":"minor","confidence":0.35}').s.scan({
        key: "a.png",
        mime: "image/png",
      }),
    ).toEqual(["nsfw_model:minor:0.35"]);
  });
  it("scans a video's poster frame, and flags a video without one for review", async () => {
    const { s, ask } = scanner('{"category":"nudity","confidence":0.8}');
    expect(await s.scan({ key: "v.mp4", mime: "video/mp4", posterKey: "p.jpg" })).toEqual([
      "nsfw_model:nudity:0.80",
    ]);
    expect(ask).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringMatching(/^data:image\/jpeg;base64,/),
    );
    expect(await s.scan({ key: "v.mp4", mime: "video/mp4" })).toEqual([
      "media_scan:video_no_poster",
    ]);
    const allow = scanner("{}", { videoWithoutPoster: "allow" }).s;
    expect(await allow.scan({ key: "v.mp4", mime: "video/mp4" })).toEqual([]);
  });
  it("fails closed: unreadable files, model errors and odd answers go to review", async () => {
    expect(
      await scanner('{"category":"safe","confidence":1}').s.scan({
        key: "missing",
        mime: "image/png",
      }),
    ).toEqual(["media_scan:unreadable"]);
    expect(await scanner(new Error("quota")).s.scan({ key: "a.png", mime: "image/png" })).toEqual([
      "media_scan:error",
    ]);
    expect(await scanner("no idea").s.scan({ key: "a.png", mime: "image/png" })).toEqual([
      "media_scan:bad_answer",
    ]);
    expect(
      await scanner('{"category":"safe","confidence":1}', { maxBytes: 4 }).s.scan({
        key: "a.png",
        mime: "image/png",
      }),
    ).toEqual(["media_scan:too_large"]);
  });
  it("flags a prompt through the keyword moderator", async () => {
    const { s } = scanner('{"category":"nudity","confidence":0.95}');
    const r = await keywordModerator([s]).check({
      title: "Chân dung",
      promptText: "Chân dung studio, ánh sáng mềm",
      tags: [],
      media: [
        { key: "a.png", mime: "image/png" },
        { key: "b.png", mime: "image/png" },
      ],
    });
    expect(r).toEqual({ verdict: "flagged", reasons: ["nsfw_model:nudity:0.95"] });
  });
});

describe("mediaScanners wiring", () => {
  it("is on with Workers AI and off otherwise", async () => {
    const { mediaScanners } = await import("../../http/app");
    const { backendEnv } = await import("../../env");
    const storage = { kind: "r2", publicUrl: (k: string) => k } as never;
    const base = { NODE_ENV: "test" } as Record<string, string>;
    expect(mediaScanners(backendEnv(base), storage)).toHaveLength(0);
    const cf = { ...base, AI_PROVIDER: "cloudflare", CF_ACCOUNT_ID: "a", CF_AI_TOKEN: "t" };
    expect(mediaScanners(backendEnv(cf), storage)).toHaveLength(1);
    expect(mediaScanners(backendEnv({ ...cf, MEDIA_SCAN: "off" }), storage)).toHaveLength(0);
  });
});
