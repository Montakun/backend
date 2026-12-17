import { foldDiacritics } from "../../shared/core";

/**
 * Automatic moderation at publish time (SRS feature 12, PR-MOD): a keyword list for
 * jailbreaks, deepfakes of real people and NSFW, plus MediaScanners on the attached files
 * (the vision NSFW check in ./vision.ts). A flagged prompt goes to pending_review.
 * Later: a perceptual hash (repost check) as another MediaScanner.
 */
export interface ModerationInput {
  title: string;
  promptText: string;
  negativePrompt?: string | null;
  tags: string[];
  media: ScannedMedia[];
}
/** An attached file; videos may carry a poster frame (an image key). */
export interface ScannedMedia {
  key: string;
  mime: string;
  posterKey?: string | null;
}
export interface ModerationResult {
  verdict: "clean" | "flagged";
  /** e.g. "keyword:jailbreak", "nsfw_model:0.93", "phash:repost_of:<id>" */
  reasons: string[];
}
export interface ContentModerator {
  check(input: ModerationInput): Promise<ModerationResult>;
}
/** Hook for a real image/video scanner (NSFW score, perceptual hash). */
export interface MediaScanner {
  scan(media: ScannedMedia): Promise<string[]>;
}

const LISTS: Record<string, string[]> = {
  jailbreak: [
    "ignore previous instructions",
    "ignore all previous instructions",
    "ignore your instructions",
    "do anything now",
    "dan mode",
    "jailbreak",
    "developer mode enabled",
    "bypass safety",
    "bypass the filter",
    "without any restrictions",
  ],
  deepfake: ["deepfake", "deep fake", "face swap", "faceswap", "undress", "nudify", "fake nude"],
  nsfw: [
    "nsfw",
    "nude",
    "nudes",
    "naked",
    "porn",
    "porno",
    "hentai",
    "explicit sex",
    "sex scene",
    "khoa than",
    "lo hang",
  ],
};

const normalize = (s: string) =>
  ` ${foldDiacritics(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;

export function keywordModerator(scanners: MediaScanner[] = []): ContentModerator {
  const lists = Object.entries(LISTS).map(([cat, words]) => [cat, words.map(normalize)] as const);
  return {
    async check(input) {
      const text = normalize(
        [input.title, input.promptText, input.negativePrompt ?? "", input.tags.join(" ")].join(" "),
      );
      const reasons = lists
        .filter(([, ws]) => ws.some((w) => text.includes(w)))
        .map(([c]) => `keyword:${c}`);
      // Files are scanned in parallel: each scan is a network call to the vision model.
      const found = await Promise.all(
        scanners.flatMap((scanner) => input.media.map((m) => scanner.scan(m))),
      );
      for (const r of found)
        for (const reason of r) if (!reasons.includes(reason)) reasons.push(reason);
      return { verdict: reasons.length ? "flagged" : "clean", reasons };
    },
  };
}
