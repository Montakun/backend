import { and, asc, desc, eq, inArray, isNull, sql, ne, or } from "drizzle-orm";
import { rowsOf, schema as s, type Db } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { vnMonth, vnWeekStart } from "../../shared/core";
import {
  addValidLikeScore,
  author,
  bumpCounter,
  canSee,
  findPrompt,
  findPublicPrompt,
  type Author,
} from "../prompts";
import { notify, type NotificationType } from "./notify";

const tx =
  (deps: AppDeps) =>
  <T>(fn: (db: Db) => Promise<T>) =>
    deps.db.transaction((t) => fn(t as unknown as Db));

// ---------- likes and saves ----------
/** Toggle. The weight stays null until the score-likes job; unliking a scored like takes it back. */
export async function toggleLike(
  deps: AppDeps,
  viewer: SessionUser,
  promptId: string,
  dwellMs: number,
) {
  const p = await findPublicPrompt(deps.db, promptId);
  if (!p) throw new ApiError(404, "NOT_FOUND", "No such ticket");
  return tx(deps)(async (db) => {
    const removed = await db
      .delete(s.likes)
      .where(and(eq(s.likes.userId, viewer.id), eq(s.likes.promptId, promptId)))
      .returning({ weight: s.likes.weight });
    if (removed.length) {
      if (removed[0]!.weight) await addValidLikeScore(db, promptId, -removed[0]!.weight);
      return { liked: false, likeCount: await bumpCounter(db, promptId, "likeCount", -1) };
    }
    const added = await db
      .insert(s.likes)
      .values({
        userId: viewer.id,
        promptId,
        dwellMs: Math.round(dwellMs),
        createdAt: deps.now(),
      })
      .onConflictDoNothing()
      .returning({ id: s.likes.promptId });
    return {
      liked: true,
      // 0: a double click, and its twin has counted it already.
      likeCount: await bumpCounter(db, promptId, "likeCount", added.length),
    };
  });
}

export async function toggleSave(deps: AppDeps, viewer: SessionUser, promptId: string) {
  const p = await findPublicPrompt(deps.db, promptId);
  if (!p) throw new ApiError(404, "NOT_FOUND", "No such ticket");
  return tx(deps)(async (db) => {
    const removed = await db
      .delete(s.saves)
      .where(and(eq(s.saves.userId, viewer.id), eq(s.saves.promptId, promptId)))
      .returning({ id: s.saves.promptId });
    if (removed.length) {
      await bumpCounter(db, promptId, "saveCount", -1);
      return { saved: false };
    }
    const added = await db
      .insert(s.saves)
      .values({ userId: viewer.id, promptId, createdAt: deps.now() })
      .onConflictDoNothing()
      .returning({ id: s.saves.promptId });
    if (added.length) await bumpCounter(db, promptId, "saveCount", 1);
    return { saved: true };
  });
}

// ---------- comments (flat, gap decision 3) ----------
export interface CommentView {
  id: string;
  author: Author;
  body: string;
  createdAt: string;
  mine: boolean;
}

export async function listComments(
  deps: AppDeps,
  viewer: SessionUser | null,
  promptId: string,
  page: { cursor?: string; limit: number },
) {
  const p = await findPrompt(deps.db, promptId);
  if (!p || !canSee(p, viewer)) throw new ApiError(404, "NOT_FOUND", "No such ticket");
  const c = decodeCursor(page.cursor, 2);
  const rows = await deps.db
    .select({
      id: s.comments.id,
      body: s.comments.body,
      createdAt: s.comments.createdAt,
      cTs: sql<string>`${s.comments.createdAt}::text`,
      authorId: s.profiles.id,
      handle: s.profiles.handle,
      displayName: s.profiles.displayName,
      avatarUrl: s.profiles.avatarUrl,
    })
    .from(s.comments)
    .innerJoin(s.profiles, eq(s.profiles.id, s.comments.authorId))
    .where(
      and(
        eq(s.comments.promptId, promptId),
        // Accounts deleted before their comments went with them.
        ne(s.profiles.status, "deleted"),
        eq(s.comments.hidden, false),
        isNull(s.comments.deletedAt),
        c
          ? sql`(${s.comments.createdAt}, ${s.comments.id}) > (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`
          : undefined,
      ),
    )
    .orderBy(asc(s.comments.createdAt), asc(s.comments.id))
    .limit(page.limit + 1);
  const more = rows.length > page.limit;
  const slice = rows.slice(0, page.limit);
  const last = slice[slice.length - 1];
  return {
    items: slice.map((r): CommentView => ({
      id: r.id,
      author: author({
        id: r.authorId,
        handle: r.handle,
        displayName: r.displayName,
        avatarUrl: r.avatarUrl,
      }),
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      mine: viewer?.id === r.authorId,
    })),
    nextCursor: more && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

export async function addComment(
  deps: AppDeps,
  viewer: SessionUser,
  promptId: string,
  text: string,
) {
  const p = await findPublicPrompt(deps.db, promptId);
  if (!p) throw new ApiError(404, "NOT_FOUND", "No such ticket");
  const now = deps.now();
  const row = await tx(deps)(async (db) => {
    const [c] = await db
      .insert(s.comments)
      .values({ promptId, authorId: viewer.id, body: text, createdAt: now })
      .returning();
    await bumpCounter(db, promptId, "commentCount", 1);
    await notify(db, {
      userId: p.authorId,
      type: "comment",
      actorId: viewer.id,
      promptId,
      data: { commentId: c!.id, excerpt: text.slice(0, 80) },
      at: now,
    });
    return c!;
  });
  return {
    id: row.id,
    author: author(viewer),
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    mine: true,
  } satisfies CommentView;
}

export async function deleteComment(deps: AppDeps, viewer: SessionUser, id: string) {
  const [c] = await deps.db.select().from(s.comments).where(eq(s.comments.id, id));
  if (!c || c.deletedAt) throw new ApiError(404, "NOT_FOUND", "No such comment");
  if (c.authorId !== viewer.id && viewer.role !== "admin")
    throw new ApiError(403, "FORBIDDEN", "Only the author or an admin can delete this comment");
  await tx(deps)(async (db) => {
    await db.update(s.comments).set({ deletedAt: deps.now() }).where(eq(s.comments.id, id));
    // A hidden comment is not counted any more.
    if (!c.hidden) await bumpCounter(db, c.promptId, "commentCount", -1);
  });
}

/**
 * Part of deleting an account: nothing of this person is left where others see it. Comments go, and
 * so do follows both ways and the notifications they caused in other people's lists. Likes stay:
 * they are only a number.
 */
export async function removeTraces(db: Db, userId: string, now: Date) {
  const gone = await db
    .update(s.comments)
    .set({ deletedAt: now })
    .where(and(eq(s.comments.authorId, userId), isNull(s.comments.deletedAt)))
    .returning({ promptId: s.comments.promptId, hidden: s.comments.hidden });
  const perPrompt = new Map<string, number>();
  // Hidden ones are not in the count any more.
  for (const c of gone)
    if (!c.hidden) perPrompt.set(c.promptId, (perPrompt.get(c.promptId) ?? 0) + 1);
  for (const [promptId, n] of perPrompt) await bumpCounter(db, promptId, "commentCount", -n);
  await db
    .delete(s.follows)
    .where(or(eq(s.follows.followerId, userId), eq(s.follows.followeeId, userId)));
  await db.delete(s.notifications).where(eq(s.notifications.actorId, userId));
}

// ---------- follows ----------
async function profileByHandle(db: Db, handle: string) {
  const [p] = await db
    .select()
    .from(s.profiles)
    .where(sql`lower(${s.profiles.handle}) = lower(${handle})`);
  return p && p.status !== "deleted" && p.status !== "banned" ? p : null;
}

async function followerCount(db: Db, id: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(s.follows)
    .where(eq(s.follows.followeeId, id));
  return r?.n ?? 0;
}

export async function toggleFollow(deps: AppDeps, viewer: SessionUser, handle: string) {
  const target = await profileByHandle(deps.db, handle);
  if (!target) throw new ApiError(404, "NOT_FOUND", "No such user");
  if (target.id === viewer.id) throw new ApiError(400, "BAD_REQUEST", "You cannot follow yourself");
  const following = await tx(deps)(async (db) => {
    const removed = await db
      .delete(s.follows)
      .where(and(eq(s.follows.followerId, viewer.id), eq(s.follows.followeeId, target.id)))
      .returning({ id: s.follows.followeeId });
    if (removed.length) return false;
    const added = await db
      .insert(s.follows)
      .values({ followerId: viewer.id, followeeId: target.id, createdAt: deps.now() })
      .onConflictDoNothing()
      .returning({ id: s.follows.followeeId });
    if (!added.length) return true;
    await notify(db, { userId: target.id, type: "follow", actorId: viewer.id, at: deps.now() });
    return true;
  });
  return { following, followers: await followerCount(deps.db, target.id) };
}

// ---------- profiles ----------
export interface Profile {
  id: string;
  handle: string;
  displayName: string;
  avatarUrl?: string;
  coverUrl?: string;
  bio?: string;
  links: { label: string; url: string }[];
  badges: string[];
  trustScore: number;
  followers: number;
  following: number;
  validLikes: number;
  promptCount: number;
  followedByViewer: boolean;
  joinedAt: string;
}

export const round1 = (n: number) => Math.round(n * 10) / 10;

/** Public profile: never any Credit number (NFR-UI-08). */
export async function profile(
  deps: AppDeps,
  viewer: SessionUser | null,
  handle: string,
): Promise<Profile> {
  const p = await profileByHandle(deps.db, handle);
  if (!p) throw new ApiError(404, "NOT_FOUND", "No such user");
  const [counts] = await rowsOf<{
    followers: string | number;
    following: string | number;
    valid_likes: string | number;
    prompt_count: string | number;
    followed: boolean;
  }>(
    deps.db,
    sql`select
      (select count(*) from follows where followee_id = ${p.id}) as followers,
      (select count(*) from follows where follower_id = ${p.id}) as following,
      (select coalesce(sum(valid_like_score), 0) from prompts
        where author_id = ${p.id} and status = 'published' and deleted_at is null) as valid_likes,
      (select count(*) from prompts
        where author_id = ${p.id} and status = 'published' and deleted_at is null) as prompt_count,
      exists (select 1 from follows where follower_id = ${viewer?.id ?? null}::uuid
        and followee_id = ${p.id}) as followed`,
  );
  return {
    id: p.id,
    handle: p.handle,
    displayName: p.displayName,
    ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}),
    ...(p.coverUrl ? { coverUrl: p.coverUrl } : {}),
    ...(p.bio ? { bio: p.bio } : {}),
    links: p.links ?? [],
    badges: p.badges ?? [],
    trustScore: p.trustScore,
    followers: Number(counts!.followers),
    following: Number(counts!.following),
    validLikes: round1(Number(counts!.valid_likes)),
    promptCount: Number(counts!.prompt_count),
    followedByViewer: Boolean(counts!.followed),
    joinedAt: p.createdAt.toISOString(),
  };
}

export { profileByHandle };

// ---------- leaderboard ----------
export async function leaderboard(deps: AppDeps, period: "week" | "month") {
  const now = deps.now();
  const since =
    period === "week"
      ? vnWeekStart(now)
      : new Date(Date.parse(`${vnMonth(now)}-01T00:00:00Z`) - 7 * 3_600_000);
  const rows = await deps.db
    .select({
      id: s.profiles.id,
      handle: s.profiles.handle,
      displayName: s.profiles.displayName,
      avatarUrl: s.profiles.avatarUrl,
      validLikes: sql<number>`sum(${s.likes.weight})`.mapWith(Number),
      prompts: sql<number>`(select count(*) from prompts p2 where p2.author_id = ${s.profiles.id}
        and p2.status = 'published' and p2.deleted_at is null)`.mapWith(Number),
    })
    .from(s.likes)
    .innerJoin(s.prompts, eq(s.prompts.id, s.likes.promptId))
    .innerJoin(s.profiles, eq(s.profiles.id, s.prompts.authorId))
    .where(
      and(
        sql`${s.likes.weight} > 0`,
        sql`${s.likes.createdAt} >= ${since.toISOString()}::timestamptz`,
        eq(s.prompts.status, "published"),
        isNull(s.prompts.deletedAt),
        eq(s.profiles.status, "active"),
      ),
    )
    .groupBy(s.profiles.id)
    .orderBy(desc(sql`sum(${s.likes.weight})`), asc(s.profiles.handle))
    .limit(50);
  return {
    items: rows.map((r, i) => ({
      rank: i + 1,
      author: author(r),
      validLikes: round1(r.validLikes),
      prompts: r.prompts,
    })),
  };
}

// ---------- notifications ----------
export async function listNotifications(
  deps: AppDeps,
  viewer: SessionUser,
  page: { cursor?: string; limit: number },
) {
  const c = decodeCursor(page.cursor, 2);
  const rows = await deps.db
    .select({
      id: s.notifications.id,
      kind: s.notifications.kind,
      payload: s.notifications.payload,
      readAt: s.notifications.readAt,
      createdAt: s.notifications.createdAt,
      cTs: sql<string>`${s.notifications.createdAt}::text`,
      actorId: s.notifications.actorId,
      promptId: s.notifications.promptId,
    })
    .from(s.notifications)
    .where(
      and(
        eq(s.notifications.userId, viewer.id),
        c
          ? sql`(${s.notifications.createdAt}, ${s.notifications.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(s.notifications.createdAt), desc(s.notifications.id))
    .limit(page.limit + 1);
  const more = rows.length > page.limit;
  const slice = rows.slice(0, page.limit);
  const actorIds = [...new Set(slice.map((r) => r.actorId).filter((x): x is string => !!x))];
  const promptIds = [...new Set(slice.map((r) => r.promptId).filter((x): x is string => !!x))];
  const [actors, prompts] = await Promise.all([
    actorIds.length
      ? deps.db
          .select()
          .from(s.profiles)
          .where(and(inArray(s.profiles.id, actorIds), ne(s.profiles.status, "deleted")))
      : Promise.resolve([]),
    promptIds.length
      ? deps.db
          .select({ id: s.prompts.id, slug: s.prompts.slug, title: s.prompts.title })
          .from(s.prompts)
          .where(inArray(s.prompts.id, promptIds))
      : Promise.resolve([]),
  ]);
  const actorMap = new Map(actors.map((a) => [a.id, a]));
  const promptMap = new Map(prompts.map((p) => [p.id, p]));
  const last = slice[slice.length - 1];
  return {
    items: slice.map((r) => {
      const a = r.actorId ? actorMap.get(r.actorId) : undefined;
      const p = r.promptId ? promptMap.get(r.promptId) : undefined;
      return {
        id: r.id,
        type: r.kind as NotificationType,
        ...(a ? { actor: author(a) } : {}),
        ...(p ? { prompt: { slug: p.slug, title: p.title } } : {}),
        data: r.payload,
        ...(r.readAt ? { readAt: r.readAt.toISOString() } : {}),
        createdAt: r.createdAt.toISOString(),
      };
    }),
    nextCursor: more && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

export async function unreadCount(db: Db, userId: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(s.notifications)
    .where(and(eq(s.notifications.userId, userId), isNull(s.notifications.readAt)));
  return r?.n ?? 0;
}

export async function markRead(deps: AppDeps, viewer: SessionUser, ids?: string[]) {
  await deps.db
    .update(s.notifications)
    .set({ readAt: deps.now() })
    .where(
      and(
        eq(s.notifications.userId, viewer.id),
        isNull(s.notifications.readAt),
        ids
          ? inArray(s.notifications.id, ids.length ? ids : ["00000000-0000-0000-0000-000000000000"])
          : undefined,
      ),
    );
  return { unread: await unreadCount(deps.db, viewer.id) };
}
