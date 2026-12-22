import { z } from "zod";

/** Prompt kinds (SRS sheet CSDL §12: prompts.type). UI label "Agent & Skill" maps to `agent`. */
export const PROMPT_KINDS = ["image", "video", "app", "agent"] as const;
export const promptKindSchema = z.enum(PROMPT_KINDS);
export type PromptKind = z.infer<typeof promptKindSchema>;

/**
 * Image and video prompts must show at least one result. App and agent prompts may be text only
 * (an LLM prompt has no picture to show; the card shows the start of the prompt instead).
 */
export const mediaRequired = (kind: PromptKind): boolean => kind === "image" || kind === "video";

export const PROMPT_LANGS = ["en", "vi"] as const;
export const promptLangSchema = z.enum(PROMPT_LANGS);
export type PromptLang = z.infer<typeof promptLangSchema>;

export const PROMPT_STATUSES = [
  "draft",
  "pending_review",
  "published",
  "hidden",
  "removed",
] as const;
export type PromptStatus = (typeof PROMPT_STATUSES)[number];

export const PROMPT_LICENSES = ["cc-by-4.0", "cc0", "custom"] as const;
export type PromptLicense = (typeof PROMPT_LICENSES)[number];

/** Limits from SRS "14. Montakun Prompts" §2. */
export const LIMITS = {
  promptMaxChars: 20_000,
  imageMaxBytes: 20 * 1024 * 1024,
  videoMaxBytes: 100 * 1024 * 1024,
  videoMaxSeconds: 60,
  skillFileMaxBytes: 10 * 1024 * 1024,
  avatarMaxBytes: 2 * 1024 * 1024,
  coverMaxBytes: 5 * 1024 * 1024,
  mediaPerPrompt: 10,
  postsPerDay: 20,
  commentMaxChars: 2_000,
} as const;
