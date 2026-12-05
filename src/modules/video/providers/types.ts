/** Shared contract for every video provider (CLAUDE.md, SRS "13. API & Tích hợp"). */
export type Aspect = "16:9" | "9:16";
export type Quality = "draft" | "final";

export interface SubmitInput {
  prompt: string;
  negativePrompt?: string;
  imageUrl?: string;
  seconds: number;
  aspect: Aspect;
  quality?: Quality;
  seed?: number;
}

export type CheckResult =
  | { status: "running"; progress?: number }
  | { status: "done"; videoUrl: string }
  | { status: "failed"; error: string };

export interface VideoProvider {
  readonly name: ProviderName;
  submit(input: SubmitInput): Promise<{ providerJobId: string }>;
  check(providerJobId: string): Promise<CheckResult>;
}

export const PROVIDER_NAMES = ["mock", "fal", "veo", "grok", "colabWan"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];
