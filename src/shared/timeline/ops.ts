import type { Clip, Timeline } from "./schema";

/** Pure timeline maths, SRS sheet "Cách tính" §1, §2, §7. Every op returns new objects. */

export const clipEnd = (c: Pick<Clip, "start" | "duration">) => c.start + c.duration;

const speedOf = (c: Clip) => (c.type === "video" ? c.speed : 1);
const hasSource = (c: Clip): c is Extract<Clip, { trimStart: number }> => "trimStart" in c;

/** Time inside the source file shown at timeline time t, or null when t is outside the clip. */
export function sourceTime(c: Clip, t: number): number | null {
  if (t < c.start || t >= clipEnd(c) || !hasSource(c)) return null;
  return c.trimStart + (t - c.start) * speedOf(c);
}

export function projectDuration(tl: Timeline): number {
  let max = 0;
  for (const tr of tl.tracks) for (const c of tr.clips) max = Math.max(max, clipEnd(c));
  return max;
}

export const snapToFrame = (t: number, fps: number) => Math.round(t * fps) / fps;

/** Split a clip at timeline time p. Both halves keep the same source, different trimStart. */
export function splitClip<C extends Clip>(c: C, p: number, newId: string): [C, C] {
  const offset = p - c.start;
  if (offset < 0.1 || c.duration - offset < 0.1)
    throw new RangeError("Split point too close to the clip edge");
  const a = { ...c, duration: offset };
  const b = { ...c, id: newId, start: p, duration: c.duration - offset };
  if (hasSource(c)) (b as typeof c).trimStart = c.trimStart + offset * speedOf(c);
  if ("fadeOut" in c) (a as { fadeOut?: number }).fadeOut = 0;
  if ("fadeIn" in c) (b as { fadeIn?: number }).fadeIn = 0;
  return [a, b];
}

/** Move the left edge by delta seconds (positive trims, negative extends). */
export function trimLeft<C extends Clip>(c: C, delta: number, assetDuration?: number): C {
  const next = { ...c, start: c.start + delta, duration: c.duration - delta };
  if (hasSource(c)) (next as typeof c).trimStart = c.trimStart + delta * speedOf(c);
  assertClipFits(next, assetDuration);
  return next;
}

export function trimRight<C extends Clip>(c: C, delta: number, assetDuration?: number): C {
  const next = { ...c, duration: c.duration + delta };
  assertClipFits(next, assetDuration);
  return next;
}

/** Longest duration a clip can have from its trimStart within the source file. */
export function maxDuration(c: Clip, assetDuration: number): number {
  return hasSource(c) ? (assetDuration - c.trimStart) / speedOf(c) : Infinity;
}

function assertClipFits(c: Clip, assetDuration?: number) {
  if (c.start < 0) throw new RangeError("Clip would start before 0");
  if (c.duration < 0.1) throw new RangeError("Clip would be shorter than 0.1 s");
  if (hasSource(c) && c.trimStart < 0) throw new RangeError("trimStart would be negative");
  if (assetDuration != null && c.duration > maxDuration(c, assetDuration) + 1e-6)
    throw new RangeError("Clip would run past the end of its source");
}

/** gain(t) = volume × fadeIn(t) × fadeOut(t) × (muted ? 0 : 1). */
export function gainAt(c: Clip, t: number, trackMuted = false): number {
  if (trackMuted || !("volume" in c)) return trackMuted ? 0 : 1;
  return c.volume * fadeFactor(c, t);
}

export function fadeFactor(c: Clip, t: number): number {
  const fi = "fadeIn" in c ? (c.fadeIn ?? 0) : 0;
  const fo = "fadeOut" in c ? (c.fadeOut ?? 0) : 0;
  const fIn = fi > 0 ? Math.min(1, (t - c.start) / fi) : 1;
  const fOut = fo > 0 ? Math.min(1, (clipEnd(c) - t) / fo) : 1;
  return Math.max(0, fIn) * Math.max(0, fOut);
}

/** Scale for contain / cover fit of a w×h source in a W×H frame. */
export function fitScale(fit: "contain" | "cover", w: number, h: number, W: number, H: number) {
  return fit === "contain" ? Math.min(W / w, H / h) : Math.max(W / w, H / h);
}
