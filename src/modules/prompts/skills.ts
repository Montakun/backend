import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { schema as s, type Db } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { foldDiacritics } from "../../shared/core";
import { slugify } from "../../db/seed-data";
import { author, type Author } from "./cards";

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
export interface Skill extends SkillChip {
  description: string;
  promptCount: number;
  createdBy: Author | null;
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

const promptCount =
  sql<number>`(select count(*) from prompt_skills ps join prompts p on p.id = ps.prompt_id
  where ps.skill_id = ${s.skills.id} and p.status = 'published' and p.deleted_at is null)`.mapWith(
    Number,
  );

const skillColumns = {
  id: s.skills.id,
  slug: s.skills.slug,
  name: s.skills.name,
  kind: s.skills.kind,
  description: s.skills.description,
  url: s.skills.url,
  fileKey: s.skills.fileKey,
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
  url: string | null;
  fileKey: string | null;
  promptCount: number;
  cTs: string;
  authorId: string | null;
  authorHandle: string | null;
  authorName: string | null;
  authorAvatar: string | null;
};

function toSkill(deps: AppDeps, r: SkillRow, full = false): Skill {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    type: skillTypeOut(r.kind),
    description: r.description ?? "",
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
    ...(full && r.url ? { url: r.url } : {}),
    ...(full && r.fileKey ? { fileUrl: deps.storage.publicUrl(r.fileKey) } : {}),
  };
}

export const skillsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(SKILL_TYPES).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});

export async function listSkills(deps: AppDeps, q: z.infer<typeof skillsQuery>, extra?: SQL) {
  const conds: (SQL | undefined)[] = [extra];
  if (q.type) conds.push(eq(s.skills.kind, skillTypeIn(q.type)));
  if (q.q)
    conds.push(
      sql`extensions.unaccent(lower(${s.skills.name})) like ${`%${foldDiacritics(q.q)
        .toLowerCase()
        .replace(/[%_\\]/g, "")}%`}`,
    );
  const c = decodeCursor(q.cursor, 2);
  if (c)
    conds.push(
      sql`(${s.skills.createdAt}, ${s.skills.id}) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`,
    );
  const rows = (await deps.db
    .select(skillColumns)
    .from(s.skills)
    .leftJoin(s.profiles, eq(s.profiles.id, s.skills.createdBy))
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

export async function skillBySlug(deps: AppDeps, slug: string) {
  const [r] = (await deps.db
    .select(skillColumns)
    .from(s.skills)
    .leftJoin(s.profiles, eq(s.profiles.id, s.skills.createdBy))
    .where(eq(s.skills.slug, slug))) as SkillRow[];
  return r ? toSkill(deps, r, true) : null;
}

export async function skillById(deps: AppDeps, id: string) {
  const [r] = (await deps.db
    .select(skillColumns)
    .from(s.skills)
    .leftJoin(s.profiles, eq(s.profiles.id, s.skills.createdBy))
    .where(eq(s.skills.id, id))) as SkillRow[];
  return toSkill(deps, r!, true);
}

export const skillPromptsWhere = (skillId: string) =>
  sql`${s.prompts.id} in (select prompt_id from prompt_skills where skill_id = ${skillId})
    and ${s.prompts.status} = 'published' and ${s.prompts.deletedAt} is null`;
