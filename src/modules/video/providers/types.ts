import type { ProviderErrorCode } from "./errors";

/** Shared contract for every video provider (SRS "13. API & Tích hợp", MON-17). */
export type Aspect = "16:9" | "9:16";
export type Quality = "draft" | "final";

export interface SubmitInput {
  prompt: string;
  negativePrompt?: string;
  /** First frame. Only for providers with an `imageModel`. */
  image?: { url: string; mime: string; bytes: Uint8Array };
  seconds: number;
  aspect: Aspect;
  quality?: Quality;
  seed?: number;
}

export type CheckResult =
  | { status: "running"; progress?: number }
  | { status: "done"; url: string }
  | { status: "failed"; error: ProviderErrorCode };

export interface VideoProvider {
  readonly name: ProviderName;
  /** The exact model, kept with every job. */
  readonly model: string;
  /** The model that starts from a picture, for providers that have one. */
  readonly imageModel?: string;
  /** Costs money: needs a price in provider_config, and is never offered outside the budget. */
  readonly paid: boolean;
  /** Length of the clip that is really made (and billed) for a requested length. */
  clipSeconds(seconds: number): number;
  submit(input: SubmitInput): Promise<{ externalId: string }>;
  check(externalId: string): Promise<CheckResult>;
  /**
   * Only for providers that can stop a job. `charged`: it may cost money all the same, because the
   * model had already started.
   */
  cancel?(externalId: string): Promise<{ charged: boolean }>;
  /**
   * Only for providers that call us when a job ends: the job's external id, or null when the
   * message is not really from the provider.
   */
  verifyWebhook?(headers: Headers, rawBody: Uint8Array): Promise<string | null>;
}

export const PROVIDER_NAMES = ["mock", "fal", "veo", "grok", "colabWan"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];
