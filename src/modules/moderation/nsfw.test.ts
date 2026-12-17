import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { keywordModerator } from "./checker";
import {
  nsfwScanner,
  onnxClassifier,
  softmax,
  type NsfwModelMeta,
  type NsfwScannerOptions,
} from "./nsfw";

const CLASSES = ["safe", "suggestive", "explicit", "violence"];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function scanner(probs: number[] | Error, over: Partial<NsfwScannerOptions> = {}) {
  const classify = vi.fn(async () => {
    if (probs instanceof Error) throw probs;
    return probs;
  });
  const s = nsfwScanner({
    classify,
    classes: CLASSES,
    read: async (key) => (key === "missing" ? null : PNG),
    threshold: 0.5,
    videoWithoutPoster: "review",
    ...over,
  });
  return { s, classify };
}
const img = { key: "a.png", mime: "image/png" };

describe("nsfw scanner", () => {
  it("passes safe images", async () => {
    const { s, classify } = scanner([0.9, 0.04, 0.03, 0.03]);
    expect(await s.scan(img)).toEqual([]);
    expect(classify).toHaveBeenCalledWith(PNG);
  });
  it("flags when the sensitive classes together pass the threshold", async () => {
    expect(await scanner([0.1, 0.05, 0.8, 0.05]).s.scan(img)).toEqual(["nsfw_model:explicit:0.90"]);
    // no single class wins, but together they are over 0.5
    expect(await scanner([0.4, 0.25, 0.2, 0.15]).s.scan(img)).toEqual([
      "nsfw_model:suggestive:0.60",
    ]);
    expect(await scanner([0.1, 0.02, 0.03, 0.85]).s.scan(img)).toEqual([
      "nsfw_model:violence:0.90",
    ]);
  });
  it("scans a video's poster frame, and flags a video without one for review", async () => {
    const { s, classify } = scanner([0.2, 0.7, 0.05, 0.05]);
    expect(await s.scan({ key: "v.mp4", mime: "video/mp4", posterKey: "p.jpg" })).toEqual([
      "nsfw_model:suggestive:0.80",
    ]);
    expect(classify).toHaveBeenCalledTimes(1);
    expect(await s.scan({ key: "v.mp4", mime: "video/mp4" })).toEqual([
      "media_scan:video_no_poster",
    ]);
    const allow = scanner([1, 0, 0, 0], { videoWithoutPoster: "allow" }).s;
    expect(await allow.scan({ key: "v.mp4", mime: "video/mp4" })).toEqual([]);
  });
  it("fails closed: unreadable files, model errors and huge files go to review", async () => {
    expect(await scanner([1, 0, 0, 0]).s.scan({ key: "missing", mime: "image/png" })).toEqual([
      "media_scan:unreadable",
    ]);
    expect(await scanner(new Error("bad image")).s.scan(img)).toEqual(["media_scan:error"]);
    expect(await scanner([1, 0, 0, 0], { maxBytes: 4 }).s.scan(img)).toEqual([
      "media_scan:too_large",
    ]);
  });
  it("flags a prompt through the keyword moderator", async () => {
    const { s } = scanner([0.05, 0.05, 0.85, 0.05]);
    const r = await keywordModerator([s]).check({
      title: "Chân dung",
      promptText: "Chân dung studio, ánh sáng mềm",
      tags: [],
      media: [img, { key: "b.png", mime: "image/png" }],
    });
    expect(r).toEqual({ verdict: "flagged", reasons: ["nsfw_model:explicit:0.95"] });
  });
  it("softmax sums to 1", () => {
    const p = softmax([2, 1, 0, -1]);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(p[0]).toBeGreaterThan(p[1]!);
  });
});

describe("ONNX classifier (the real model in models/)", () => {
  const meta = JSON.parse(readFileSync("models/moderation.meta.json", "utf8")) as NsfwModelMeta;
  const classify = onnxClassifier("models/moderation.int8.onnx", meta);

  it("finds a plain landscape safe", { timeout: 30_000 }, async () => {
    // a sky-over-grass picture, drawn here so the test needs no image file
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="300" fill="#7fb3e6"/><rect y="300" width="640" height="180" fill="#4f8a3a"/><circle cx="520" cy="90" r="45" fill="#ffe27a"/></svg>`;
    const jpg = new Uint8Array(await sharp(Buffer.from(svg)).jpeg().toBuffer());
    const probs = await classify(jpg);
    expect(probs).toHaveLength(meta.classes.length);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(1 - probs[meta.classes.indexOf("safe")]!).toBeLessThan(meta.sensitive_threshold);
  });
  it("rejects bytes that are not an image", async () => {
    await expect(classify(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow();
  });
});

describe("mediaScanners wiring", () => {
  it("is on when deployed (or MEDIA_SCAN=onnx) and off in development", async () => {
    const { mediaScanners } = await import("../../http/app");
    const { backendEnv } = await import("../../env");
    const storage = { kind: "r2", publicUrl: (k: string) => k } as never;
    expect(mediaScanners(backendEnv({ NODE_ENV: "test" }), storage)).toHaveLength(0);
    expect(
      mediaScanners(backendEnv({ NODE_ENV: "test", MEDIA_SCAN: "onnx" }), storage),
    ).toHaveLength(1);
    expect(() =>
      mediaScanners(
        backendEnv({ NODE_ENV: "test", MEDIA_SCAN: "onnx", MEDIA_SCAN_MODEL_DIR: "nope" }),
        storage,
      ),
    ).toThrow(/no model/);
  });
});
