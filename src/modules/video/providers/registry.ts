import { createMockProvider } from "./mock";
import { PROVIDER_NAMES, type ProviderName, type VideoProvider } from "./types";

/**
 * Picks the provider from VIDEO_PROVIDER (default "mock").
 * Paid providers are added as one file each (fal.ts, veo.ts, …) in Sprint 7+.
 */
export function getVideoProvider(
  name: string | undefined = process.env.VIDEO_PROVIDER,
): VideoProvider {
  const chosen = (name ?? "mock") as ProviderName;
  if (!PROVIDER_NAMES.includes(chosen)) throw new Error(`Unknown VIDEO_PROVIDER "${name}"`);
  switch (chosen) {
    case "mock":
      return createMockProvider();
    default:
      throw new Error(
        `Provider "${chosen}" is not implemented yet. Use VIDEO_PROVIDER=mock until Montakun Video Sprint 7.`,
      );
  }
}
