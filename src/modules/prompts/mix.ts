import { randomInt } from "node:crypto";
import { and, eq, lte, sql, type SQL } from "drizzle-orm";
import { schema as s } from "../../db";
import { decodeCursor, encodeCursor } from "../../http/helpers";
import type { AppDeps, SessionUser } from "../../http/types";
import { PROMPT_KINDS, type PromptKind } from "../../shared/core";
import { buildCards, cardColumns, publicCard, type CardRow } from "./cards";
import { filterConds, type FeedQuery } from "./service";

/**
 * Home feed order ("mix"): prompts people like come up more often, chance decides the rest, and
 * the kinds alternate, so a large import of one kind never fills the page.
 *
 * 1. Weight: likes, saves, comments and copies (log scale) plus a bonus for new prompts.
 * 2. Weighted shuffle: each prompt draws a random number u from hash(id, seed) and is ordered by
 *    -ln(u) / weight inside its kind. A heavier prompt tends to come first, but not always.
 * 3. Interleave: the n-th prompt of a kind goes to position (n - v) / SHARE[kind], so every
 *    stretch of 12 cards has about SHARE cards of each kind while that kind lasts.
 *
 * The seed and the moment of the first page travel in the cursor: later pages continue the same
 * order, and a new visit gets a new one.
 */
export const SHARE: Record<PromptKind, number> = { image: 5, video: 3, app: 2, agent: 2 };

const FRESH_DAYS = 14;

/** Uniform in (0, 1) from the prompt id, the seed and a label; the same on every page. */
const uniform = (seed: number, label: string): SQL =>
  sql`((('x' || substr(md5(${s.prompts.id}::text || ${`:${seed}:${label}`}::text), 1, 8))::bit(32)::bigint + 0.5) / 4294967296.0)::double precision`;

export async function mixFeed(deps: AppDeps, viewer: SessionUser | null, q: FeedQuery) {
  const { db } = deps;
  const c = decodeCursor(q.cursor, 4);
  const seed = c ? Number(c[0]) : randomInt(1, 2 ** 31);
  const asOf = c ? String(c[1]) : deps.now().toISOString();

  const engagement = sql`ln(1 + 3 * ${s.prompts.likeCount} + 3 * ${s.prompts.saveCount} + 2 * ${s.prompts.commentCount} + ${s.prompts.copyCount})`;
  const ageDays = sql`(extract(epoch from (${asOf}::timestamptz - ${s.prompts.publishedAt})) / 86400.0)`;
  const weight = sql`(1 + 6 * ${engagement} + exp(-least(${ageDays} / ${FRESH_DAYS}::float8, 50)))`;
  const share = sql.join(
    [
      sql`case ${s.prompts.kind}::text`,
      ...PROMPT_KINDS.map((k) => sql`when ${k} then ${SHARE[k]}::float8`),
      sql`end`,
    ],
    sql` `,
  );
  const rank = sql`row_number() over (partition by ${s.prompts.kind} order by -ln(${uniform(seed, "u")}) / ${weight}, ${s.prompts.id})`;

  const ranked = db
    .select({
      rankedId: sql<string>`${s.prompts.id}`.as("ranked_id"),
      pos: sql<string>`round(((${rank} - ${uniform(seed, "v")}) / ${share})::numeric, 6)`.as("pos"),
    })
    .from(s.prompts)
    .where(and(...filterConds(q), lte(s.prompts.publishedAt, sql`${asOf}::timestamptz`)))
    .as("ranked");

  const rows = await db
    // Without the alias Postgres names this output "pos" and ORDER BY sorts the text, not the number.
    .select({ ...cardColumns, pos: sql<string>`${ranked.pos}::text`.as("pos_text") })
    .from(ranked)
    .innerJoin(s.prompts, eq(s.prompts.id, ranked.rankedId))
    .innerJoin(s.profiles, eq(s.profiles.id, s.prompts.authorId))
    .where(
      c
        ? sql`(${ranked.pos}, ${s.prompts.id}) > (${String(c[2])}::numeric, ${String(c[3])}::uuid)`
        : undefined,
    )
    .orderBy(ranked.pos, s.prompts.id)
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: (await buildCards(db, deps.storage, page as CardRow[], viewer?.id)).map(publicCard),
    nextCursor:
      rows.length > q.limit && last ? encodeCursor([seed, asOf, last.pos, last.id]) : null,
  };
}
