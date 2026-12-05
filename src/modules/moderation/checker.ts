import { foldDiacritics } from "../../shared/core";

/**
 * Automatic moderation at publish time (SRS feature 12, PR-MOD). Today: a keyword list for
 * jailbreaks, deepfakes of real people and NSFW. A flagged prompt goes to pending_review.
 * Later: plug an NSFW image model and a perceptual hash (repost check) in as MediaScanner.
 */
export interface ModerationInput {
  title: string;
  promptText: string;
  negativePrompt?: string | null;
  tags: string[];
  media: { key: string; mime: string }[];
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
  scan(media: { key: string; mime: string }): Promise<string[]>;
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
      for (const scanner of scanners)
        for (const m of input.media) reasons.push(...(await scanner.scan(m)));
      return { verdict: reasons.length ? "flagged" : "clean", reasons };
    },
  };
}
