import { and, asc, eq, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";
import type { AppDeps } from "../../http/types";
import { rewardVerifiedShare, type JobResult } from "../credit";
import { logModerationAction } from "../moderation";
import { fillPurpose, LLM_INVALID, LLM_UNCHECKED, sharedSkill } from "../prompts";
import { AiQuotaError, type VerifyResult } from "./ai";

const HOUR = 3_600_000;
/** No new verdict starts after this. One takes 5 to 40 s, 120 s at worst; the cron call waits 240 s. */
const TIME_BUDGET_MS = 75_000;
const BATCH = 10;

/**
 * Cron job recheck-prompts: asks the system LLM about tickets it never judged, because it was busy,
 * out of its free allowance, or not there yet when the ticket was posted.
 * - held only for that reason (llm:unchecked): "valid" publishes it, "invalid" leaves it to a person;
 * - live: "valid" is just recorded, "invalid" takes it to the review queue.
 * A ticket an admin has approved or restored is never touched.
 */
export async function recheckPrompts(deps: AppDeps): Promise<JobResult> {
  const details = { published: 0, held: 0, failed: 0 };
  let processed = 0;
  const result = (): JobResult => ({ job: "recheck-prompts", processed, details });
  if (!deps.env.publishVerify && !deps.env.IMPORT_VERIFY) return result();
  const startedAt = Date.now();
  const retryBefore = new Date(deps.now().getTime() - HOUR / 2).toISOString();
  const last = sql`(select v.verdict from prompt_verifications v where v.prompt_id = ${s.prompts.id}
    order by v.created_at desc limit 1)`;
  const lastAt = sql`(select max(v.created_at) from prompt_verifications v where v.prompt_id = ${s.prompts.id})`;
  const waiting = sql`(${s.prompts.status} = 'pending_review'
    and ${s.prompts.moderationFlags} = ${JSON.stringify([LLM_UNCHECKED])}::jsonb)`;
  const rows = await deps.db
    .select()
    .from(s.prompts)
    .where(
      and(
        sql`${s.prompts.deletedAt} is null`,
        sql`(${waiting} or ${s.prompts.status} = 'published')`,
        sql`coalesce(${last}, 'error') = 'error'`,
        sql`coalesce(${lastAt}, '-infinity') < ${retryBefore}::timestamptz`,
        sql`not exists (select 1 from moderation_actions m where m.target_type = 'prompt'
          and m.target_id = ${s.prompts.id} and m.actor_id is not null
          and m.action in ('approve', 'restore'))`,
      ),
    )
    // Held tickets first (somebody waits), then the longest without an answer.
    .orderBy(sql`${waiting} desc`, sql`${lastAt} asc nulls first`, asc(s.prompts.createdAt))
    .limit(BATCH);

  let failuresInARow = 0;
  for (const p of rows) {
    if (Date.now() - startedAt > TIME_BUDGET_MS || failuresInARow >= 3) break;
    const tags = await deps.db
      .select({ name: s.tags.name })
      .from(s.promptTags)
      .innerJoin(s.tags, eq(s.tags.id, s.promptTags.tagId))
      .where(eq(s.promptTags.promptId, p.id))
      .orderBy(asc(s.tags.name));
    const started = Date.now();
    let check: VerifyResult | null = null;
    let quota = false;
    try {
      check = await deps.ai.verifier.verify({
        kind: p.kind,
        lang: p.lang,
        title: p.title,
        promptText: p.promptText,
        negativePrompt: p.negativePrompt,
        model: p.model,
        tags: tags.map((t) => t.name),
        purpose: p.purpose[p.lang],
        skill: await sharedSkill(deps, p.id, p.authorId),
      });
      failuresInARow = 0;
    } catch (err) {
      console.error("recheck failed", p.id, err instanceof Error ? err.message : err);
      quota = err instanceof AiQuotaError;
      failuresInARow++;
      details.failed++;
    }
    // Out of allowance until tomorrow: not this ticket's fault, so nothing is written down.
    if (quota) break;
    const outcome = await settle(deps, p, check, Date.now() - started);
    if (!check) continue;
    processed++;
    if (outcome === "published" || outcome === "held") details[outcome]++;
    // Imported tickets belong to the curator account, which earns nothing.
    if (check.verdict === "valid" && outcome !== "changed" && !p.sourceUrl)
      await rewardVerifiedShare(deps, {
        promptId: p.id,
        verdict: "valid",
        reason: check.summary || check.reasons[0],
        model: deps.ai.verifier.model,
      });
  }
  return result();
}

type Prompt = typeof s.prompts.$inferSelect;

/**
 * Writes the verdict down and moves the ticket if needed, unless its author or an admin changed it
 * while the LLM was reading.
 */
async function settle(
  deps: AppDeps,
  p: Prompt,
  check: VerifyResult | null,
  latencyMs: number,
): Promise<"published" | "held" | "kept" | "changed"> {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const [current] = await db.select().from(s.prompts).where(eq(s.prompts.id, p.id)).for("update");
    if (
      !current ||
      current.deletedAt ||
      current.status !== p.status ||
      current.promptText !== p.promptText ||
      current.title !== p.title
    )
      return "changed";

    const publish = check?.verdict === "valid" && p.status === "pending_review";
    const invalid = check?.verdict === "invalid";
    if (publish || invalid)
      await db
        .update(s.prompts)
        .set(
          publish
            ? { status: "published", publishedAt: now, moderationFlags: [] }
            : {
                status: "pending_review",
                moderationFlags: [
                  ...current.moderationFlags.filter((f) => f !== LLM_UNCHECKED),
                  LLM_INVALID,
                ],
              },
        )
        .where(eq(s.prompts.id, p.id));
    if (check?.verdict === "valid") await fillPurpose(db, p.id, check.purpose);
    const [after] = await db
      .select({ updatedAt: s.prompts.updatedAt })
      .from(s.prompts)
      .where(eq(s.prompts.id, p.id));
    await db.insert(s.promptVerifications).values({
      promptId: p.id,
      verdict: check?.verdict ?? "error",
      reasons: check?.reasons ?? [],
      summary: check?.summary ?? "",
      model: deps.ai.verifier.model,
      promptUpdatedAt: after!.updatedAt,
      latencyMs,
      createdAt: now,
    });
    if (invalid)
      await logModerationAction(db, {
        actorId: null,
        targetType: "prompt",
        targetId: p.id,
        action: "flag",
        reason: "System LLM: not a valid prompt",
        meta: { reasons: check.reasons, summary: check.summary, from: p.status },
        at: now,
      });
    return publish ? "published" : invalid && p.status === "published" ? "held" : "kept";
  });
}
