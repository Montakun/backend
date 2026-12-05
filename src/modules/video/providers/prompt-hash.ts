import { createHash } from "node:crypto";

/** Cache key for a generation, SRS "Cách tính" §5. Vietnamese diacritics are kept on purpose. */
export const normalizePrompt = (s: string) =>
  s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

export interface HashInput {
  prompt: string;
  negativePrompt?: string;
  provider: string;
  model: string;
  seconds: number;
  aspect: string;
  quality: string;
  imageSha256?: string | null;
  seed?: number | null;
}

export function promptHash(i: HashInput): string {
  const payload = JSON.stringify({
    p: normalizePrompt(i.prompt),
    n: normalizePrompt(i.negativePrompt ?? ""),
    provider: i.provider,
    model: i.model,
    seconds: i.seconds,
    aspect: i.aspect,
    quality: i.quality,
    img: i.imageSha256 ?? null,
    seed: i.seed ?? null,
  });
  return createHash("sha256").update(payload).digest("hex");
}

/** estimateUsd = seconds × unit price; mock and colabWan cost nothing (§3). */
export function estimateUsd(seconds: number, unitPriceUsdPerSec: number): number {
  return Math.round(seconds * unitPriceUsdPerSec * 10_000) / 10_000;
}
