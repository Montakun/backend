import { describe, expect, it } from "vitest";
import {
  emptyTimeline,
  fitScale,
  gainAt,
  projectDuration,
  sourceTime,
  splitClip,
  timelineSchema,
  trimLeft,
  type VideoClip,
} from "./index";

const clip = (over: Partial<VideoClip> = {}): VideoClip => ({
  id: "c_1",
  type: "video",
  assetId: "as_a1",
  start: 2,
  duration: 8,
  trimStart: 0,
  speed: 1,
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  fit: "cover",
  opacity: 1,
  volume: 1,
  ...over,
});

describe("split and trim (Cách tính §1 example)", () => {
  it("splits an 8 s clip at 5 s", () => {
    const [a, b] = splitClip(clip(), 5, "c_2");
    expect([a.start, a.trimStart, a.duration]).toEqual([2, 0, 3]);
    expect([b.start, b.trimStart, b.duration]).toEqual([5, 3, 5]);
  });
  it("trims B left by 1 s and maps t = 7 to source 5 s", () => {
    const [, b] = splitClip(clip(), 5, "c_2");
    const t = trimLeft(b, 1, 8);
    expect([t.start, t.trimStart, t.duration]).toEqual([6, 4, 4]);
    expect(sourceTime(t, 7)).toBe(5);
  });
  it("refuses to run past the source at speed 2", () => {
    const b = clip({ start: 6, trimStart: 4, duration: 4, speed: 2 });
    expect(() => trimLeft(b, 0, 8)).toThrow(/past the end/);
    expect(() => trimLeft({ ...b, duration: 2 }, 0, 8)).not.toThrow();
  });
});

describe("audio and fit", () => {
  it("halves the gain one second before a 2 s fade-out ends (§2)", () => {
    const music = {
      id: "c_9",
      type: "audio" as const,
      assetId: "as_m1",
      start: 0,
      duration: 30,
      trimStart: 0,
      volume: 0.6,
      fadeIn: 0,
      fadeOut: 2,
    };
    expect(gainAt(music, 29)).toBeCloseTo(0.3);
  });
  it("fits 480×854 into 1280×720 (§7)", () => {
    expect(fitScale("contain", 480, 854, 1280, 720)).toBeCloseTo(0.843, 3);
    expect(fitScale("cover", 480, 854, 1280, 720)).toBeCloseTo(2.667, 3);
  });
});

describe("schema", () => {
  it("accepts an empty project and rejects overlapping clips", () => {
    const tl = emptyTimeline();
    expect(timelineSchema.safeParse(tl).success).toBe(true);
    tl.tracks[1]!.clips = [clip({ id: "a", start: 0 }), clip({ id: "b", start: 4 })];
    expect(timelineSchema.safeParse(tl).success).toBe(false);
    tl.tracks[1]!.clips = [clip({ id: "a", start: 0 }), clip({ id: "b", start: 8 })];
    expect(timelineSchema.safeParse(tl).success).toBe(true);
    expect(projectDuration(tl)).toBe(16);
  });
});
