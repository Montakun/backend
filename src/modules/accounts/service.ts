import { and, asc, eq, ne, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import type { AuthIdentity } from "../../auth";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import type { PromptLang } from "../../shared/core";
import { creditBalances, revokePendingForUser } from "../credit";
import { hideArticlesByAuthor } from "../articles";
import { author, hideAllByAuthor } from "../prompts";
import { removeTraces, unreadCount } from "../social";
import { loadSettings } from "../settings";

type ProfileRow = typeof s.profiles.$inferSelect;

const toSession = (p: ProfileRow): SessionUser => ({
  id: p.id,
  handle: p.handle,
  displayName: p.displayName,
  avatarUrl: p.avatarUrl,
  role: p.role,
  status: p.status,
  locale: p.locale,
  videoNews: p.videoNewsAt !== null,
});

/**
 * Public handle from the display name, never from the email (it would show a Gmail address in
 * every profile URL): "Phúc Trần" → "phuctran", no usable name → "user". Mirrors the
 * handle_new_user() trigger (supabase/migrations/20261211070000_handle_from_name.sql).
 */
export function handleFrom(displayName: string | undefined) {
  const base = (displayName ?? "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "");
  return (base.length < 3 ? "user" : base).slice(0, 20);
}

const randomSuffix = () => String(1000 + Math.floor(Math.random() * 9000));

/**
 * The profile behind a verified identity. On Supabase the auth trigger made it already; if it is
 * missing (user created before the trigger, or a plain Postgres), it is created here.
 * Deleted accounts get no session.
 */
export async function loadSessionUser(
  deps: AppDeps,
  identity: AuthIdentity,
): Promise<SessionUser | null> {
  const { db } = deps;
  let [p] = await db.select().from(s.profiles).where(eq(s.profiles.id, identity.userId));
  if (!p && deps.auth.mode === "supabase") p = await ensureProfile(db, identity);
  if (!p || p.status === "deleted") return null;
  if (identity.verified && !p.verifiedAt && deps.auth.mode === "supabase")
    await db.update(s.profiles).set({ verifiedAt: deps.now() }).where(eq(s.profiles.id, p.id));
  return toSession(p);
}

async function ensureProfile(db: Db, identity: AuthIdentity): Promise<ProfileRow | undefined> {
  const meta = JSON.stringify({
    full_name: identity.displayName ?? null,
    avatar_url: identity.avatarUrl ?? null,
  });
  // A plain Postgres has no Supabase Auth: record the user so the trigger creates the profile.
  await db
    .execute(
      sql`insert into auth.users (id, email, raw_user_meta_data) values
        (${identity.userId}, ${identity.email ?? ""}, ${meta}::jsonb) on conflict (id) do nothing`,
    )
    .catch(() => undefined);
  let [p] = await db.select().from(s.profiles).where(eq(s.profiles.id, identity.userId));
  if (p) return p;
  const base = handleFrom(identity.displayName);
  for (let n = 0; n < 50 && !p; n++) {
    const handle = n ? `${base}${randomSuffix()}` : base;
    [p] = await db
      .insert(s.profiles)
      .values({
        id: identity.userId,
        email: identity.email ?? "",
        handle,
        displayName: identity.displayName ?? handle,
        avatarUrl: identity.avatarUrl ?? null,
      })
      .onConflictDoNothing()
      .returning();
  }
  return p;
}

export interface Viewer {
  id: string;
  handle: string;
  displayName: string;
  avatarUrl?: string;
  role: "user" | "admin";
  locale: PromptLang;
  /** tryRunCost: Credit one try-run takes, so the UI can show runs left = floor(available / cost). */
  credit: { available: number; pending: number; tryRunCost: number };
  /** Asked to be told when Montakun Video opens. */
  videoNews: boolean;
  unreadNotifications: number;
}

/** GET /me: the only payload besides /credit/* that carries Credit numbers. */
export async function viewerOf(deps: AppDeps, user: SessionUser): Promise<Viewer> {
  const [balances, unread, settings] = await Promise.all([
    creditBalances(deps.db, user.id),
    unreadCount(deps.db, user.id),
    loadSettings(deps.db),
  ]);
  const credit = { ...balances, tryRunCost: settings.try_run_cost };
  return {
    ...author(user),
    role: user.role,
    locale: user.locale === "vi" ? "vi" : "en",
    credit,
    videoNews: user.videoNews,
    unreadNotifications: unread,
  };
}

export async function updateMe(
  deps: AppDeps,
  user: SessionUser,
  patch: {
    handle?: string;
    displayName?: string;
    bio?: string;
    links?: { label: string; url: string }[];
    avatarUrl?: string | null;
    coverUrl?: string | null;
    locale?: PromptLang;
    videoNews?: boolean;
  },
) {
  if (patch.handle && patch.handle.toLowerCase() !== user.handle.toLowerCase()) {
    const [taken] = await deps.db
      .select({ id: s.profiles.id })
      .from(s.profiles)
      .where(
        and(
          sql`lower(${s.profiles.handle}) = ${patch.handle.toLowerCase()}`,
          ne(s.profiles.id, user.id),
        ),
      );
    if (taken) throw new ApiError(409, "CONFLICT", "That handle is taken");
  }
  try {
    const [p] = await deps.db
      .update(s.profiles)
      .set({
        ...(patch.handle ? { handle: patch.handle.toLowerCase() } : {}),
        ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
        ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
        ...(patch.links !== undefined ? { links: patch.links } : {}),
        ...(patch.avatarUrl !== undefined ? { avatarUrl: patch.avatarUrl } : {}),
        ...(patch.coverUrl !== undefined ? { coverUrl: patch.coverUrl } : {}),
        ...(patch.locale ? { locale: patch.locale } : {}),
        // Asking twice keeps the first date: who asked first can be told first.
        ...(patch.videoNews !== undefined && patch.videoNews !== user.videoNews
          ? { videoNewsAt: patch.videoNews ? deps.now() : null }
          : {}),
      })
      .where(eq(s.profiles.id, user.id))
      .returning();
    return viewerOf(deps, toSession(p!));
  } catch (e) {
    if (/profiles_handle_key|duplicate key/.test(String((e as Error).message)))
      throw new ApiError(409, "CONFLICT", "That handle is taken");
    throw e;
  }
}

/**
 * Gap decision 9: soft delete, tickets hidden, pending Credit revoked, ledger kept. Skills stay,
 * because other prompts use them, but without the name.
 */
export async function deleteMe(deps: AppDeps, user: SessionUser, confirmHandle: string) {
  if (confirmHandle.toLowerCase() !== user.handle.toLowerCase())
    throw new ApiError(400, "BAD_REQUEST", "Type your handle to confirm");
  await deps.db.transaction(async (t) => {
    const db = t as unknown as Db;
    await db
      .update(s.profiles)
      .set({ status: "deleted", videoNewsAt: null })
      .where(eq(s.profiles.id, user.id));
    await hideAllByAuthor(db, user.id);
    await hideArticlesByAuthor(db, user.id);
    await revokePendingForUser(db, user.id);
    await removeTraces(db, user.id, deps.now());
  });
}

export async function findByHandle(db: Db, handle: string) {
  const [p] = await db
    .select()
    .from(s.profiles)
    .where(sql`lower(${s.profiles.handle}) = lower(${handle})`);
  return p ?? null;
}

export async function devUsers(db: Db) {
  const rows = await db
    .select()
    .from(s.profiles)
    .where(eq(s.profiles.status, "active"))
    .orderBy(asc(s.profiles.handle));
  return { items: rows.map(author) };
}
