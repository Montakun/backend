import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import type { Storage } from "../../storage";
import { resizedCopies } from "./pictures";
import type { PromptKind, PromptLang, PromptStatus } from "../../shared/core";
import { publicNeeds, type Needs, type StoredNeeds } from "../../shared/needs";
import { purposeOf, type Purpose } from "../../shared/purpose";

export interface Author {
  id: string;
  handle: string;
  displayName: string;
  avatarUrl?: string;
}
export interface Media {
  id: string;
  kind: "image" | "video" | "screenshot";
  src: string;
  poster?: string;
  /** Smaller copies of the picture (of a video: of its poster), narrowest first. */
  resized?: { width: number; src: string }[];
  width: number;
  height: number;
  durationS?: number;
  blurhash?: string;
}
/** A feed ticket. Never carries Credit numbers (NFR-UI-08). */
export interface Card {
  id: string;
  serial: number;
  slug: string;
  kind: PromptKind;
  title: string;
  titleTranslations: Partial<Record<PromptLang, string>>;
  lang: PromptLang;
  /** What it is for, one short line per language; absent when nobody has said yet. */
  purpose?: Purpose;
  /** What it takes to use it: only a chat app, a tool of its own, or an API key. Absent if unclear. */
  needs?: Needs;
  model: string;
  spec: { aspect?: string; seconds?: number; label?: string };
  author: Author;
  likeCount: number;
  likedByViewer: boolean;
  savedByViewer: boolean;
  commentCount: number;
  wide: boolean;
  /** First result. A text-only prompt (app / agent) has none: then src is "" and excerpt is set. */
  media: Media;
  /** Start of the prompt, only on cards without media, so the card can show text instead. */
  excerpt?: string;
  /**
   * Every result in order (cover first, at most GALLERY_MAX) when the prompt has more than one;
   * absent otherwise. The feed shows them as a carousel on hover.
   */
  gallery?: Media[];
  publishedAt: string;
}
export const GALLERY_MAX = 6;
export type CardWithStatus = Card & { status: PromptStatus };

export const EXCERPT_CHARS = 320;

/** Columns every card query selects; `cursorTs` keeps microseconds for keyset paging. */
export const cardColumns = {
  id: s.prompts.id,
  serial: s.prompts.serial,
  slug: s.prompts.slug,
  kind: s.prompts.kind,
  title: s.prompts.title,
  lang: s.prompts.lang,
  translations: s.prompts.translations,
  purpose: s.prompts.purpose,
  needs: s.prompts.needs,
  model: s.prompts.model,
  params: s.prompts.params,
  likeCount: s.prompts.likeCount,
  commentCount: s.prompts.commentCount,
  status: s.prompts.status,
  publishedAt: s.prompts.publishedAt,
  createdAt: s.prompts.createdAt,
  authorId: s.prompts.authorId,
  authorHandle: s.profiles.handle,
  authorName: s.profiles.displayName,
  authorAvatar: s.profiles.avatarUrl,
  excerpt: sql<string>`left(${s.prompts.promptText}, ${EXCERPT_CHARS})`,
};
export type CardRow = {
  id: string;
  serial: number;
  slug: string;
  kind: PromptKind;
  title: string;
  lang: PromptLang;
  translations: Partial<Record<PromptLang, { title?: string; prompt: string }>>;
  purpose: Purpose;
  needs: StoredNeeds | null;
  model: string;
  params: Record<string, unknown>;
  likeCount: number;
  commentCount: number;
  status: PromptStatus;
  publishedAt: Date | null;
  createdAt: Date;
  authorId: string;
  authorHandle: string;
  authorName: string;
  authorAvatar: string | null;
  excerpt: string;
};

/** Published and not deleted: what anonymous visitors may see. */
export const isPublic = (): SQL =>
  and(eq(s.prompts.status, "published"), isNull(s.prompts.deletedAt))!;

export const author = (r: {
  id: string;
  handle: string;
  displayName: string;
  avatarUrl?: string | null;
}): Author => ({
  id: r.id,
  handle: r.handle,
  displayName: r.displayName,
  ...(r.avatarUrl ? { avatarUrl: r.avatarUrl } : {}),
});

export function toMedia(storage: Storage, m: typeof s.promptMedia.$inferSelect | undefined): Media {
  if (!m) return { id: "", kind: "image", src: "", width: 4, height: 5 };
  const resized = resizedCopies(m.variants);
  return {
    id: m.id,
    kind: m.kind,
    src: storage.publicUrl(m.storageKey),
    ...(m.posterKey ? { poster: storage.publicUrl(m.posterKey) } : {}),
    ...(resized.length
      ? { resized: resized.map((r) => ({ width: r.width, src: storage.publicUrl(r.key) })) }
      : {}),
    width: m.width,
    height: m.height,
    ...(m.durationSec != null ? { durationS: m.durationSec } : {}),
    ...(m.blurhash ? { blurhash: m.blurhash } : {}),
  };
}

function spec(params: Record<string, unknown>, kind: PromptKind) {
  const aspect = typeof params.aspect === "string" ? params.aspect : undefined;
  const seconds = typeof params.seconds === "number" ? params.seconds : undefined;
  const stack = typeof params.stack === "string" ? params.stack : undefined;
  return {
    ...(aspect ? { aspect } : {}),
    ...(seconds ? { seconds } : {}),
    ...(!aspect ? { label: stack ?? kind } : {}),
  };
}

/** Turns rows into cards with their first media (and gallery) and the viewer's like/save flags (3 queries). */
export async function buildCards(
  db: Db,
  storage: Storage,
  rows: CardRow[],
  viewerId: string | null | undefined,
): Promise<CardWithStatus[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [media, liked, saved] = await Promise.all([
    db
      .select()
      .from(s.promptMedia)
      .where(inArray(s.promptMedia.promptId, ids))
      .orderBy(asc(s.promptMedia.position)),
    viewerId
      ? db
          .select({ id: s.likes.promptId })
          .from(s.likes)
          .where(and(eq(s.likes.userId, viewerId), inArray(s.likes.promptId, ids)))
      : Promise.resolve([]),
    viewerId
      ? db
          .select({ id: s.saves.promptId })
          .from(s.saves)
          .where(and(eq(s.saves.userId, viewerId), inArray(s.saves.promptId, ids)))
      : Promise.resolve([]),
  ]);
  const byPrompt = new Map<string, (typeof s.promptMedia.$inferSelect)[]>();
  for (const m of media) {
    const list = byPrompt.get(m.promptId);
    if (list) list.push(m);
    else byPrompt.set(m.promptId, [m]);
  }
  const likedSet = new Set(liked.map((l) => l.id));
  const savedSet = new Set(saved.map((l) => l.id));
  return rows.map((r) => {
    const other: PromptLang = r.lang === "vi" ? "en" : "vi";
    const sp = spec(r.params, r.kind);
    const purpose = purposeOf({ ...r, promptText: r.excerpt });
    const wide =
      r.params.wide === true || sp.aspect === "16:9" || sp.aspect === "4:3" || sp.aspect === "21:9";
    return {
      id: r.id,
      serial: r.serial,
      slug: r.slug,
      kind: r.kind,
      title: r.title,
      titleTranslations: {
        [r.lang]: r.title,
        ...(r.translations[other]?.title ? { [other]: r.translations[other]!.title } : {}),
      },
      lang: r.lang,
      ...(purpose ? { purpose } : {}),
      ...publicNeeds(r.needs),
      model: r.model,
      spec: sp,
      author: author({
        id: r.authorId,
        handle: r.authorHandle,
        displayName: r.authorName,
        avatarUrl: r.authorAvatar,
      }),
      likeCount: r.likeCount,
      likedByViewer: likedSet.has(r.id),
      savedByViewer: savedSet.has(r.id),
      commentCount: r.commentCount,
      wide,
      media: toMedia(storage, byPrompt.get(r.id)?.[0]),
      ...(byPrompt.get(r.id)?.length ? {} : { excerpt: r.excerpt }),
      ...((byPrompt.get(r.id)?.length ?? 0) > 1
        ? {
            gallery: byPrompt
              .get(r.id)!
              .slice(0, GALLERY_MAX)
              .map((m) => toMedia(storage, m)),
          }
        : {}),
      publishedAt: (r.publishedAt ?? r.createdAt).toISOString(),
      status: r.status,
    };
  });
}

/** Strips `status` for public lists. */
export const publicCard = ({ status: _status, ...card }: CardWithStatus): Card => card;

/** Cards for the given prompt ids, in that order, regardless of status (admin, notifications). */
export async function cardsByIds(
  db: Db,
  storage: Storage,
  ids: string[],
  viewerId?: string | null,
): Promise<Map<string, CardWithStatus>> {
  if (!ids.length) return new Map();
  const rows = (await db
    .select(cardColumns)
    .from(s.prompts)
    .innerJoin(s.profiles, eq(s.profiles.id, s.prompts.authorId))
    .where(inArray(s.prompts.id, ids))) as CardRow[];
  const cards = await buildCards(db, storage, rows, viewerId);
  return new Map(cards.map((c) => [c.id, c]));
}

/** Postgres text form of a timestamp, kept exactly for keyset cursors. */
export const tsText = (col: SQL | typeof s.prompts.publishedAt) => sql<string>`${col}::text`;
