import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { rowsOf, schema as s } from "../../db";
import type { AppDeps } from "../../http/types";
import { foldDiacritics } from "../../shared/core";

/**
 * Hybrid retrieval for the assistant (architecture doc 2026-12-20): full-text search over the
 * existing search_tsv, vector search over `embeddings`, fused with Reciprocal Rank Fusion, then
 * a light knowledge graph: skills are ranked by the prompts that use them (prompt_skills) as
 * well as by their own text. No LangChain, no graph database: a few SQL queries.
 */

/** RRF constant: 60 is the usual value; ranks matter, raw scores of the two lists do not. */
const RRF_K = 60;
const LIST = 30;

export interface Ranked {
  id: string;
  score: number;
  /** Which lists found it: fts, vector, graph. */
  via: string[];
}

export interface Retrieval {
  prompts: Ranked[];
  skills: Ranked[];
  /** Embedding model used, or null when the vector half was skipped. */
  embedModel: string | null;
}

export const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

/** Folded, lower-case words of a question (Vietnamese accents optional, like the search box). */
export function words(q: string): string[] {
  return (
    foldDiacritics(q)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter((w) => w.length > 1 && !STOP.has(w))
      .slice(0, 16) ?? []
  );
}

/**
 * Cache key of a question: every folded word and number, in order. Unlike `words` nothing is
 * dropped, so "video 5 giây" and "video 8 giây" never share an answer.
 */
export function questionKey(q: string): string {
  return (
    foldDiacritics(q)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ") ?? ""
  );
}

/** Words that say nothing about the subject (EN + VI, folded). */
const STOP = new Set(
  (
    "the a an and or of to for in on with me my i want make create need some please help how what " +
    "is are can you give suggest prompt prompts skill skills like this that " +
    "toi minh muon tao lam can cho mot nhung cac goi y giup voi va hay la co the nhu nay de ve " +
    "ra duoc nao gi ban xin hoi"
  ).split(" "),
);

/** Kind the question asks about, from plain words (used as a small boost, never a filter). */
export function askedKind(q: string): "image" | "video" | "app" | "agent" | null {
  const w = new Set(words(q).concat(foldDiacritics(q).toLowerCase().split(/\s+/)));
  if (["video", "clip", "reel", "tiktok", "phim", "shorts"].some((x) => w.has(x))) return "video";
  if (["agent", "skill", "subagent", "workflow", "n8n", "tu dong"].some((x) => w.has(x)))
    return "agent";
  if (["app", "website", "web", "ung dung", "landing"].some((x) => w.has(x))) return "app";
  if (["anh", "hinh", "image", "photo", "poster", "logo", "picture"].some((x) => w.has(x)))
    return "image";
  return null;
}

const fuse = (lists: Record<string, string[]>, boost?: (id: string) => number): Ranked[] => {
  const acc = new Map<string, Ranked>();
  for (const [name, ids] of Object.entries(lists))
    ids.forEach((id, rank) => {
      const r = acc.get(id) ?? { id, score: 0, via: [] };
      r.score += 1 / (RRF_K + rank + 1);
      r.via.push(name);
      acc.set(id, r);
    });
  for (const r of acc.values()) r.score *= boost?.(r.id) ?? 1;
  return [...acc.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
};

const vectorText = (v: number[]) => `[${v.join(",")}]`;

/** Published prompts matching any of the words, best ts_rank first. */
async function ftsPrompts(deps: AppDeps, ws: string[]) {
  if (!ws.length) return [];
  const tsq = ws.map((w) => `${w}:*`).join(" | ");
  const rows = await rowsOf<{ id: string }>(
    deps.db,
    sql`select p.id from prompts p
      where p.status = 'published' and p.deleted_at is null
        and p.search_tsv @@ to_tsquery('simple', ${tsq})
      order by ts_rank(p.search_tsv, to_tsquery('simple', ${tsq})) desc, p.like_count desc, p.id
      limit ${LIST}`,
  );
  return rows.map((r) => r.id);
}

/** Only skills a published prompt uses are public (prompts/skills.ts, isPublicSkill). */
export const skillInUse = sql`exists (select 1 from prompt_skills ps join prompts p on p.id = ps.prompt_id
        where ps.skill_id = sk.id and p.status = 'published' and p.deleted_at is null)`;

/** Skills whose name or description has any of the words (skills are few: no index needed). */
async function ftsSkills(deps: AppDeps, ws: string[]) {
  if (!ws.length) return [];
  const tsq = ws.map((w) => `${w}:*`).join(" | ");
  const doc = sql`to_tsvector('simple', extensions.unaccent(lower(sk.name || ' ' || coalesce(sk.description, ''))))`;
  const rows = await rowsOf<{ id: string }>(
    deps.db,
    sql`select sk.id from skills sk
      where ${doc} @@ to_tsquery('simple', ${tsq}) and ${skillInUse}
      order by ts_rank(${doc}, to_tsquery('simple', ${tsq})) desc, sk.id
      limit ${LIST}`,
  );
  return rows.map((r) => r.id);
}

/** Nearest neighbours by cosine distance among rows of this model. */
async function nearest(deps: AppDeps, subject: "prompt" | "skill", model: string, q: number[]) {
  const published =
    subject === "prompt"
      ? sql`join prompts p on p.id = e.subject_id and p.status = 'published' and p.deleted_at is null`
      : sql`join skills sk on sk.id = e.subject_id and ${skillInUse}`;
  const rows = await rowsOf<{ id: string }>(
    deps.db,
    sql`select e.subject_id as id from embeddings e ${published}
      where e.subject = ${subject} and e.model = ${model} and e.dims = ${q.length}
      order by e.embedding operator(extensions.<=>) ${vectorText(q)}::extensions.vector
      limit ${LIST}`,
  );
  return rows.map((r) => r.id);
}

/** Skills used by these prompts, ranked by the fused rank of the prompts that use them. */
async function graphSkills(deps: AppDeps, prompts: Ranked[]) {
  const top = prompts.slice(0, 12);
  if (!top.length) return [];
  const ids = top.map((p) => p.id);
  const links = await deps.db
    .select({ promptId: s.promptSkills.promptId, skillId: s.promptSkills.skillId })
    .from(s.promptSkills)
    .where(sql`${s.promptSkills.promptId} in ${ids}`);
  const weight = new Map(top.map((p) => [p.id, p.score]));
  const score = new Map<string, number>();
  for (const l of links)
    score.set(l.skillId, (score.get(l.skillId) ?? 0) + weight.get(l.promptId)!);
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map((e) => e[0]);
}

export async function retrieve(deps: AppDeps, question: string): Promise<Retrieval> {
  const ws = words(question);
  let qv: number[] | null = null;
  try {
    // A failed or exhausted embedding call only costs the vector half; text search still works.
    if (!deps.ai.quotaExhausted?.())
      [qv] = (await deps.ai.embed.embed([question], "query")) as [number[]];
  } catch (err) {
    console.error("ask embed failed", err instanceof Error ? err.message : err);
  }
  const model = deps.ai.embed.model;
  const [pFts, pVec, sFts, sVec] = await Promise.all([
    ftsPrompts(deps, ws),
    qv ? nearest(deps, "prompt", model, qv) : Promise.resolve([]),
    ftsSkills(deps, ws),
    qv ? nearest(deps, "skill", model, qv) : Promise.resolve([]),
  ]);

  const kind = askedKind(question);
  let kinds = new Map<string, string>();
  if (kind && (pFts.length || pVec.length)) {
    const ids = [...new Set([...pFts, ...pVec])];
    const rows = await deps.db
      .select({ id: s.prompts.id, kind: s.prompts.kind })
      .from(s.prompts)
      .where(and(sql`${s.prompts.id} in ${ids}`, eq(s.prompts.status, "published")));
    kinds = new Map(rows.map((r) => [r.id, r.kind]));
  }
  const prompts = fuse({ fts: pFts, vector: pVec }, (id) =>
    kind && kinds.get(id) === kind ? 1.25 : 1,
  );
  const skills = fuse({ fts: sFts, vector: sVec, graph: await graphSkills(deps, prompts) });
  return { prompts, skills, embedModel: qv ? model : null };
}
