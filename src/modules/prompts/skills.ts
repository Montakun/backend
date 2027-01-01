import { and, desc, eq, inArray, or, sql, type SQL, ne } from "drizzle-orm";
import { z } from "zod";
import { schema as s, type Db } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { foldDiacritics } from "../../shared/core";
import { slugify } from "../../db/seed-data";
import { author, type Author } from "./cards";
import { publicNeeds, type Needs, type StoredNeeds } from "../../shared/needs";
import type { Purpose } from "../../shared/purpose";

/** API skill types; the database calls a ComfyUI workflow just "workflow". */
export const SKILL_TYPES = ["comfyui_workflow", "skill_md", "lora", "tool", "other"] as const;
export type SkillType = (typeof SKILL_TYPES)[number];
type DbKind = (typeof s.skillKind.enumValues)[number];
export const skillTypeOut = (k: DbKind): SkillType => (k === "workflow" ? "comfyui_workflow" : k);
export const skillTypeIn = (t: SkillType): DbKind => (t === "comfyui_workflow" ? "workflow" : t);

export interface SkillChip {
  id: string;
  slug: string;
  name: string;
  type: SkillType;
}
/** Who wrote the skill: the GitHub owner for crawled skills, else the person who added it. */
export interface SkillAuthor {
  name: string;
  url?: string;
  handle?: string;
  avatarUrl?: string | null;
}
/** Where the skill lives: a GitHub repo (with stars and licence when known) or another host. */
export interface SkillSource {
  host: string;
  repo?: string;
  url: string;
  stars?: number;
  license?: string;
}
export interface Skill extends SkillChip {
  description: string;
  /** What it does, one short line per language, when known. */
  purpose?: Purpose;
  /** What it takes to use it, from the same post as `purpose`. */
  needs?: Needs;
  promptCount: number;
  createdBy: Author | null;
  author: SkillAuthor | null;
  source: SkillSource | null;
  url?: string;
  fileUrl?: string;
}

export const newSkillSchema = z.object({
  name: z.string().trim().min(2).max(80),
  type: z.enum(SKILL_TYPES),
  description: z.string().trim().max(2000).default(""),
  url: z
    .url()
    .max(500)
    .refine((u) => /^https?:\/\//.test(u), "http(s) only")
    .optional(),
  fileKey: z.string().max(300).optional(),
});
export type NewSkill = z.infer<typeof newSkillSchema>;

export async function createSkill(deps: AppDeps, db: Db, viewer: SessionUser, input: NewSkill) {
  if (input.fileKey) {
    const [u] = await db.select().from(s.uploads).where(eq(s.uploads.key, input.fileKey));
    if (!u || u.ownerId !== viewer.id || u.purpose !== "skill-file")
      throw new ApiError(400, "BAD_REQUEST", "Unknown skill file");
  }
  const base = slugify(input.name) || "skill";
  let slug = base;
  for (let n = 2; ; n++) {
    const [taken] = await db
      .select({ id: s.skills.id })
      .from(s.skills)
      .where(eq(s.skills.slug, slug));
    if (!taken) break;
    slug = `${base}-${n}`;
  }
  const [row] = await db
    .insert(s.skills)
    .values({
      slug,
      name: input.name,
      kind: skillTypeIn(input.type),
      description: input.description,
      url: input.url ?? null,
      fileKey: input.fileKey ?? null,
      createdBy: viewer.id,
      createdAt: deps.now(),
    })
    .returning();
  return row!;
}

/** Largest workflow or skill file people can attach: exported workflows are far smaller. */
const SKILL_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** Keys and tokens that exported workflows (n8n, Make) and pasted skills tend to carry along. */
const SECRETS =
  /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{40,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|xox[abprs]-[\w-]{20,}|hf_[A-Za-z0-9]{30,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

async function readSkillFile(deps: AppDeps, key: string): Promise<string | null> {
  try {
    if (deps.storage.local) {
      const bytes = await deps.storage.local.read(key);
      return bytes && new TextDecoder().decode(bytes);
    }
    const res = await fetch(deps.storage.publicUrl(key), { signal: AbortSignal.timeout(20_000) });
    return res.ok ? await res.text() : null;
  } catch (err) {
    console.error("skill file unreadable", key, err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * A skill or workflow someone shares goes straight into other people's tools, so its file must be
 * one we can read (Markdown or JSON, not an archive) and carry no secret keys of its author.
 * Returns the file's text for the LLM check.
 */
export async function checkSkillFile(
  deps: AppDeps,
  viewer: SessionUser,
  input: NewSkill,
  text: string,
): Promise<string | undefined> {
  const refuse = (reason: string, message: string): never => {
    throw new ApiError(400, "BAD_REQUEST", message, { reason });
  };
  let file: string | undefined;
  if (input.fileKey) {
    const [u] = await deps.db.select().from(s.uploads).where(eq(s.uploads.key, input.fileKey));
    if (!u || u.ownerId !== viewer.id || u.purpose !== "skill-file")
      return refuse("file_unknown", "Unknown skill file");
    if (u.mime !== "text/markdown" && u.mime !== "application/json")
      return refuse("file_type", "Attach a .md or .json file");
    if (u.size > SKILL_FILE_MAX_BYTES) return refuse("file_size", "The file is over 2 MB");
    file = (await readSkillFile(deps, u.key)) ?? refuse("file_unknown", "The file did not arrive");
    if (u.mime === "application/json")
      try {
        JSON.parse(file);
      } catch {
        refuse("file_json", "The file is not valid JSON");
      }
  }
  if (SECRETS.test(text) || SECRETS.test(input.description) || (file && SECRETS.test(file)))
    refuse("secret", "This contains a secret key. Remove it, then share again");
  return file;
}

/** What the LLM should know about the workflow or file a prompt was shared with, if any. */
export async function sharedSkill(deps: AppDeps, promptId: string, authorId: string) {
  const [k] = await deps.db
    .select()
    .from(s.promptSkills)
    .innerJoin(s.skills, eq(s.skills.id, s.promptSkills.skillId))
    .where(
      and(
        eq(s.promptSkills.promptId, promptId),
        eq(s.skills.createdBy, authorId),
        sql`(${s.skills.kind} = 'workflow' or ${s.skills.fileKey} is not null)`,
      ),
    )
    .orderBy(desc(s.skills.createdAt))
    .limit(1);
  if (!k) return undefined;
  const file = k.skills.fileKey ? await readSkillFile(deps, k.skills.fileKey) : null;
  return skillForCheck(k.skills.kind, k.skills.description, file ?? undefined);
}

export const skillForCheck = (kind: DbKind, description: string | null, file?: string) => ({
  type: kind,
  description: description ?? "",
  ...(file ? { file } : {}),
});

export type SharedSkill = ReturnType<typeof skillForCheck>;

/** Owner of a github.com URL, e.g. https://github.com/openclaw/x/blob/… → openclaw. */
export function githubOwner(url: string | null | undefined) {
  const m = url?.match(/^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([\w.-]{1,100})(?:[/?#]|$)/);
  return m ? { name: m[1]!, url: `https://github.com/${m[1]}`, repo: `${m[1]}/${m[2]}` } : null;
}

function sourceOf(r: SkillRow): SkillSource | null {
  if (!r.url) return null;
  let host: string;
  try {
    host = new URL(r.url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
  const gh = githubOwner(r.url);
  return {
    host,
    url: r.url,
    ...(gh ? { repo: gh.repo } : {}),
    ...(r.sourceStars !== null ? { stars: r.sourceStars } : {}),
    ...(r.sourceLicense ? { license: r.sourceLicense } : {}),
  };
}

/**
 * A skill is public once a published prompt uses it. One that came with a draft, or with a prompt
 * still waiting for review, stays out of the lists: nobody has checked it yet.
 */
export const isPublicSkill = sql`exists (select 1 from prompt_skills ps join prompts p on p.id = ps.prompt_id
  where ps.skill_id = ${s.skills.id} and p.status = 'published' and p.deleted_at is null)`;

const promptCount =
  sql<number>`(select count(*) from prompt_skills ps join prompts p on p.id = ps.prompt_id
  where ps.skill_id = ${s.skills.id} and p.status = 'published' and p.deleted_at is null)`.mapWith(
    Number,
  );

/** The purpose lines of the post made from this very file (same source URL), when there is one. */
const skillPurpose = sql<Purpose | null>`(select p.purpose from prompt_skills ps join prompts p on p.id = ps.prompt_id
  where ps.skill_id = ${s.skills.id} and p.source_url = ${s.skills.url}
    and p.status = 'published' and p.deleted_at is null limit 1)`;

const skillNeeds = sql<StoredNeeds | null>`(select p.needs from prompt_skills ps join prompts p on p.id = ps.prompt_id
  where ps.skill_id = ${s.skills.id} and p.source_url = ${s.skills.url}
    and p.status = 'published' and p.deleted_at is null limit 1)`;

const skillColumns = {
  id: s.skills.id,
  slug: s.skills.slug,
  name: s.skills.name,
  kind: s.skills.kind,
  description: s.skills.description,
  purpose: skillPurpose,
  needs: skillNeeds,
  url: s.skills.url,
  fileKey: s.skills.fileKey,
  skillAuthorName: s.skills.authorName,
  skillAuthorUrl: s.skills.authorUrl,
  sourceStars: s.skills.sourceStars,
  sourceLicense: s.skills.sourceLicense,
  promptCount,
  cTs: sql<string>`${s.skills.createdAt}::text`,
  authorId: s.profiles.id,
  authorHandle: s.profiles.handle,
  authorName: s.profiles.displayName,
  authorAvatar: s.profiles.avatarUrl,
};
type SkillRow = {
  id: string;
  slug: string;
  name: string;
  kind: DbKind;
  description: string | null;
  purpose: Purpose | null;
  needs: StoredNeeds | null;
  url: string | null;
  fileKey: string | null;
  skillAuthorName: string | null;
  skillAuthorUrl: string | null;
  sourceStars: number | null;
  sourceLicense: string | null;
  promptCount: number;
  cTs: string;
  authorId: string | null;
  authorHandle: string | null;
  authorName: string | null;
  authorAvatar: string | null;
};

function authorOf(r: SkillRow): SkillAuthor | null {
  if (r.skillAuthorName)
    return { name: r.skillAuthorName, ...(r.skillAuthorUrl ? { url: r.skillAuthorUrl } : {}) };
  const gh = githubOwner(r.url);
  if (gh) return { name: gh.name, url: gh.url };
  if (r.authorHandle)
    return {
      name: r.authorName || r.authorHandle,
      handle: r.authorHandle,
      avatarUrl: r.authorAvatar,
    };
  return null;
}

function toSkill(deps: AppDeps, r: SkillRow, full = false): Skill {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    type: skillTypeOut(r.kind),
    description: r.description ?? "",
    ...(r.purpose?.en || r.purpose?.vi ? { purpose: r.purpose } : {}),
    ...publicNeeds(r.needs),
    promptCount: r.promptCount,
    createdBy:
      r.authorId && r.authorHandle
        ? author({
            id: r.authorId,
            handle: r.authorHandle,
            displayName: r.authorName ?? "",
            avatarUrl: r.authorAvatar,
          })
        : null,
    author: authorOf(r),
    source: sourceOf(r),
    ...(full && r.url ? { url: r.url } : {}),
    ...(full && r.fileKey ? { fileUrl: deps.storage.publicUrl(r.fileKey) } : {}),
  };
}

/** Who shared it; nobody once that account is deleted. */
const creator = and(eq(s.profiles.id, s.skills.createdBy), ne(s.profiles.status, "deleted"));

export const skillsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(SKILL_TYPES).optional(),
  /** new (default): newest first; popular: most published prompts; stars: GitHub stars. */
  sort: z.enum(["new", "popular", "stars"]).default("new"),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});

export async function listSkills(deps: AppDeps, q: z.infer<typeof skillsQuery>, extra?: SQL) {
  const conds: (SQL | undefined)[] = [isPublicSkill, extra];
  if (q.type) conds.push(eq(s.skills.kind, skillTypeIn(q.type)));
  if (q.q) {
    const like = `%${foldDiacritics(q.q)
      .toLowerCase()
      .replace(/[%_\\]/g, "")}%`;
    conds.push(
      sql`(extensions.unaccent(lower(${s.skills.name})) like ${like}
        or extensions.unaccent(lower(coalesce(${s.skills.authorName}, ''))) like ${like}
        or lower(coalesce(${s.skills.url}, '')) like ${like})`,
    );
  }
  if (q.sort !== "new") {
    // Ranked lists page by offset: counts change too often for a stable keyset.
    const c = decodeCursor(q.cursor, 1);
    const offset = c && typeof c[0] === "number" ? c[0] : 0;
    const rank =
      q.sort === "popular"
        ? [desc(promptCount), desc(s.skills.createdAt), desc(s.skills.id)]
        : [sql`${s.skills.sourceStars} desc nulls last`, desc(promptCount), desc(s.skills.id)];
    const rows = (await deps.db
      .select(skillColumns)
      .from(s.skills)
      .leftJoin(s.profiles, creator)
      .where(and(...conds))
      .orderBy(...rank)
      .limit(q.limit + 1)
      .offset(offset)) as SkillRow[];
    const more = rows.length > q.limit;
    return {
      items: rows.slice(0, q.limit).map((r) => toSkill(deps, r)),
      nextCursor: more ? encodeCursor([offset + q.limit]) : null,
    };
  }
  const c = decodeCursor(q.cursor, 2);
  if (c)
    conds.push(
      sql`(${s.skills.createdAt}, ${s.skills.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`,
    );
  const rows = (await deps.db
    .select(skillColumns)
    .from(s.skills)
    .leftJoin(s.profiles, creator)
    .where(and(...conds))
    .orderBy(desc(s.skills.createdAt), desc(s.skills.id))
    .limit(q.limit + 1)) as SkillRow[];
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => toSkill(deps, r)),
    nextCursor: more && last ? encodeCursor([last.cTs, last.id]) : null,
  };
}

export async function skillBySlug(deps: AppDeps, viewer: SessionUser | null, slug: string) {
  const [r] = (await deps.db
    .select(skillColumns)
    .from(s.skills)
    .leftJoin(s.profiles, creator)
    .where(
      and(
        eq(s.skills.slug, slug),
        viewer?.role === "admin"
          ? undefined
          : viewer
            ? or(isPublicSkill, eq(s.skills.createdBy, viewer.id))
            : isPublicSkill,
      ),
    )) as SkillRow[];
  return r ? toSkill(deps, r, true) : null;
}

export async function skillById(deps: AppDeps, id: string) {
  const [r] = (await deps.db
    .select(skillColumns)
    .from(s.skills)
    .leftJoin(s.profiles, creator)
    .where(eq(s.skills.id, id))) as SkillRow[];
  return toSkill(deps, r!, true);
}

export const skillPromptsWhere = (skillId: string) =>
  sql`${s.prompts.id} in (select prompt_id from prompt_skills where skill_id = ${skillId})
    and ${s.prompts.status} = 'published' and ${s.prompts.deletedAt} is null`;

/** Skills for the given ids, in that order (assistant results). Unknown ids are left out. */
export async function skillsByIds(deps: AppDeps, ids: string[]): Promise<Skill[]> {
  if (!ids.length) return [];
  const rows = (await deps.db
    .select(skillColumns)
    .from(s.skills)
    .leftJoin(s.profiles, creator)
    .where(and(inArray(s.skills.id, ids), isPublicSkill))) as SkillRow[];
  const byId = new Map(rows.map((r) => [r.id, toSkill(deps, r, true)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
