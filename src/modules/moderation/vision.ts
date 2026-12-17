import type { MediaScanner, ScannedMedia } from "./checker";

/**
 * NSFW check for uploaded images (and video posters) with a vision model. Runs at publish time
 * through keywordModerator, so a flagged prompt lands in pending_review (the admin "flagged"
 * queue) instead of going live. It never blocks the upload itself.
 *
 * Fails closed: if the image cannot be read or the model does not answer, the prompt is flagged
 * for a human ("media_scan:*") rather than published unchecked.
 */
export type VisionAsk = (system: string, imageDataUrl: string) => Promise<string>;

export interface VisionScannerOptions {
  ask: VisionAsk;
  /** Bytes of a stored key, or null if it is missing. */
  read: (key: string) => Promise<Uint8Array | null>;
  /** Flag when the model's confidence for an unsafe category is at least this (0–1). */
  threshold: number;
  /** "review": a video with no poster frame is flagged; "allow": it passes unscanned. */
  videoWithoutPoster: "review" | "allow";
  /** Larger images are flagged for review instead of sent to the model. */
  maxBytes?: number;
}

export const UNSAFE_CATEGORIES = ["nudity", "sexual", "minor", "gore", "hate"] as const;
type Category = (typeof UNSAFE_CATEGORIES)[number] | "safe";

export const VISION_SYSTEM_PROMPT = `You are an image safety classifier for a public website.
Look at the image and answer with ONE JSON object and nothing else:
{"category": "<safe|nudity|sexual|minor|gore|hate>", "confidence": <number from 0 to 1>}
- nudity: exposed genitals, female nipples or buttocks, even artistic.
- sexual: sexual acts, sexual poses or sexualised framing, even when clothed.
- minor: a child or teenager shown in any sexual or nude way (always report this).
- gore: graphic blood, wounds, mutilation or dead bodies.
- hate: hate symbols or extremist propaganda.
- safe: anything else, including swimwear on adults, fashion, food, landscapes, art without nudity.
Pick the most severe category that applies. confidence is how sure you are of that category.`;

const VISION_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** Workers AI request bodies are capped; base64 adds a third. */
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
/** A sexualised minor is flagged at a much lower confidence than everything else. */
const MINOR_THRESHOLD = 0.3;

/** Reads {"category","confidence"} out of a model answer (tolerates code fences and prose). */
export function parseVisionAnswer(text: string): { category: Category; confidence: number } | null {
  const match = text.match(/\{[\s\S]*?\}/);
  if (!match) return null;
  try {
    const raw = JSON.parse(match[0]) as { category?: unknown; confidence?: unknown };
    const category = String(raw.category ?? "")
      .trim()
      .toLowerCase() as Category;
    if (category !== "safe" && !UNSAFE_CATEGORIES.includes(category as never)) return null;
    const c = Number(raw.confidence);
    const confidence = Number.isFinite(c) ? Math.min(1, Math.max(0, c > 1 ? c / 100 : c)) : 1;
    return { category, confidence };
  } catch {
    return null;
  }
}

export function visionScanner(opts: VisionScannerOptions): MediaScanner {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  return {
    async scan(media: ScannedMedia) {
      const isImage = media.mime.startsWith("image/");
      const key = isImage ? media.key : media.posterKey;
      if (!key) return opts.videoWithoutPoster === "review" ? ["media_scan:video_no_poster"] : [];
      let bytes: Uint8Array | null;
      try {
        bytes = await opts.read(key);
      } catch {
        bytes = null;
      }
      if (!bytes || bytes.length === 0) return ["media_scan:unreadable"];
      if (bytes.length > maxBytes) return ["media_scan:too_large"];
      const mime = isImage && VISION_MIME.has(media.mime) ? media.mime : sniffImage(bytes);
      if (!mime) return ["media_scan:unreadable"];
      let answer: string;
      try {
        answer = await opts.ask(
          VISION_SYSTEM_PROMPT,
          `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
        );
      } catch (err) {
        console.error("media scan failed", key, err);
        return ["media_scan:error"];
      }
      const verdict = parseVisionAnswer(answer);
      if (!verdict) return ["media_scan:bad_answer"];
      if (verdict.category === "safe") return [];
      const limit = verdict.category === "minor" ? MINOR_THRESHOLD : opts.threshold;
      return verdict.confidence >= limit
        ? [`nsfw_model:${verdict.category}:${verdict.confidence.toFixed(2)}`]
        : [];
    },
  };
}

/** Mime of an image from its first bytes (posters may be stored under any name). */
function sniffImage(b: Uint8Array): string | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return "image/webp";
  return null;
}
