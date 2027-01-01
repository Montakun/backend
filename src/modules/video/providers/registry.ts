import { asc } from "drizzle-orm";
import { schema as s, type Db } from "../../../db";
import { VideoProviderError, withStandardErrors } from "./errors";
import { createFalProvider, veo31Lite, wan22 } from "./fal";
import { createMockProvider } from "./mock";
import { PROVIDER_NAMES, type ProviderName, type VideoProvider } from "./types";

export type ProviderFactories = Partial<Record<ProviderName, () => VideoProvider>>;

/** A new provider is one file plus one line here; job logic does not change. */
export function providerFactories(env: {
  FAL_KEY?: string;
  WEBHOOK_BASE_URL?: string;
}): ProviderFactories {
  const fal = (model: Parameters<typeof createFalProvider>[0]) => {
    if (!env.FAL_KEY) throw new VideoProviderError("PROVIDER_UNAVAILABLE", "FAL_KEY is not set");
    return createFalProvider(model, env.FAL_KEY, { webhookBaseUrl: env.WEBHOOK_BASE_URL });
  };
  return {
    mock: () => createMockProvider(),
    fal: () => fal(wan22),
    veo: () => fal(veo31Lite),
  };
}

export interface VideoProviderRegistry {
  /**
   * The provider for a new job: the enabled default row of provider_config (the admin can change
   * it without a deploy), or DEFAULT_PROVIDER when there is none.
   */
  default(): Promise<VideoProvider>;
  /**
   * The provider a job was submitted to. Works for a disabled provider too, so jobs already
   * running there can still finish.
   */
  get(name: string): VideoProvider;
}

export function createVideoProviders(opts: {
  db: Db;
  defaultProvider: ProviderName;
  factories: ProviderFactories;
}): VideoProviderRegistry {
  // One instance per name: the mock keeps its jobs in memory.
  const instances = new Map<string, VideoProvider>();

  function get(name: string): VideoProvider {
    const existing = instances.get(name);
    if (existing) return existing;
    const known = PROVIDER_NAMES.find((n) => n === name);
    const create = known && opts.factories[known];
    if (!create)
      throw new VideoProviderError(
        "PROVIDER_UNAVAILABLE",
        known ? `Provider "${name}" is not implemented yet` : `Unknown video provider "${name}"`,
      );
    const provider = withStandardErrors(create());
    instances.set(name, provider);
    return provider;
  }

  return {
    get,
    async default() {
      const rows = await opts.db
        .select({
          name: s.providerConfig.name,
          enabled: s.providerConfig.enabled,
          isDefault: s.providerConfig.isDefault,
        })
        .from(s.providerConfig)
        .orderBy(asc(s.providerConfig.name));
      const name = rows.find((r) => r.enabled && r.isDefault)?.name ?? opts.defaultProvider;
      if (rows.some((r) => r.name === name && !r.enabled))
        throw new VideoProviderError("PROVIDER_UNAVAILABLE", `Provider "${name}" is disabled`);
      return get(name);
    },
  };
}
