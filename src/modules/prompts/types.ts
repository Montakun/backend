import type { PromptKind, PromptLang } from "../../shared/core";

export interface PromptMediaView {
  kind: "image" | "video" | "screenshot";
  src: string;
  width: number;
  height: number;
  /** Video length as m:ss, shown on the ticket. */
  duration?: string;
}

export interface PromptAuthor {
  id: string;
  handle: string;
  displayName: string;
}

/** What a feed ticket needs. Never carries Credit numbers (NFR-UI-08). */
export interface PromptCard {
  id: string;
  serial: number;
  slug: string;
  kind: PromptKind;
  title: string;
  /** Title rewritten for the other locale, if the author or a translator gave one. */
  titleTranslations: Partial<Record<PromptLang, string>>;
  lang: PromptLang;
  model: string;
  /** Short spec for the ticket meta line: aspect, seconds or a tech label. */
  spec: { aspect?: string; seconds?: number; label?: string };
  author: PromptAuthor;
  likeCount: number;
  likedByViewer: boolean;
  /** Wide tickets take 6 of 12 columns on the feed. */
  wide: boolean;
  media: PromptMediaView;
  publishedAt: string;
}

export interface PromptDetail extends PromptCard {
  promptText: string;
  negativePrompt?: string;
  /** Machine translation of the prompt into the other language, if available. */
  translation?: { lang: PromptLang; text: string };
  params: Record<string, string | number>;
  seed?: number;
  copyCount: number;
  remixCount: number;
  license: string;
  remixChain: PromptCard[];
}

export interface FeedQuery {
  kind?: PromptKind;
  q?: string;
  cursor?: string;
  limit?: number;
  viewerId?: string;
}

export interface FeedPage {
  items: PromptCard[];
  nextCursor: string | null;
}

export interface PromptRepository {
  feed(q: FeedQuery): Promise<FeedPage>;
  bySlug(slug: string, viewerId?: string): Promise<PromptDetail | null>;
  latestSerial(): Promise<number>;
  toggleLike(
    promptId: string,
    viewerId: string,
    dwellMs: number,
  ): Promise<{ liked: boolean; likeCount: number }>;
  recordCopy(promptId: string): Promise<void>;
  /** Only for the owner: Credit earned by this prompt. */
  creditEarnedBy(promptId: string, ownerId: string): Promise<number>;
}

export const FEED_PAGE_SIZE = 30;

/** Opaque cursor over (publishedAt desc, id). */
export const encodeCursor = (c: Pick<PromptCard, "publishedAt" | "id">) =>
  Buffer.from(`${c.publishedAt}|${c.id}`).toString("base64url");
export function decodeCursor(s: string): { publishedAt: string; id: string } | null {
  const [publishedAt, id] = Buffer.from(s, "base64url").toString().split("|");
  return publishedAt && id && !Number.isNaN(Date.parse(publishedAt)) ? { publishedAt, id } : null;
}
