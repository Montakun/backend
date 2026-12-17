import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { schema as s } from "../../db";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { refundCredit, rewardVerifiedShare, spendCredit } from "../credit";
import { canSee } from "../prompts";
import type { Aspect } from "../video";

const DAY = 86_400_000;

type Prompt = typeof s.prompts.$inferSelect;
type Run = typeof s.tryRuns.$inferSelect;

async function loadPrompt(deps: AppDeps, viewer: SessionUser | null, id: string) {
  const [p] = await deps.db.select().from(s.prompts).where(eq(s.prompts.id, id)).limit(1);
  if (!p || !canSee(p, viewer)) throw new ApiError(404, "NOT_FOUND", "No such prompt");
  return p;
}

const aspectOf = (p: Prompt): Aspect => (p.params.aspect === "16:9" ? "16:9" : "9:16");

export function publicRun(run: Run, image?: { mime: string; base64: string }) {
  return {
    id: run.id,
    promptId: run.promptId,
    kind: run.kind,
    status: run.status,
    model: run.model,
    ...(image ? { resultUrl: `data:${image.mime};base64,${image.base64}` } : {}),
    ...(run.resultUrl ? { resultUrl: run.resultUrl } : {}),
    ...(run.errorMessage ? { error: run.errorMessage } : {}),
    createdAt: run.createdAt.toISOString(),
  };
}

/**
 * POST /api/prompts/:id/try-run. Image prompts run synchronously (FLUX.1 schnell, ~2 s);
 * video prompts start a job that the client polls with GET /api/try-runs/:id.
 * Each run costs try_run_cost Credit; a failed run is refunded.
 */
export async function startTryRun(deps: AppDeps, user: SessionUser, promptId: string) {
  const p = await loadPrompt(deps, user, promptId);
  if (p.kind !== "image" && p.kind !== "video")
    throw new ApiError(400, "BAD_REQUEST", "Only image and video prompts can be tried");
  if (p.status !== "published" && p.authorId !== user.id)
    throw new ApiError(400, "BAD_REQUEST", "Only published prompts can be tried");

  // Protect the free daily allowance of the system model (all users together).
  const since = new Date(deps.now().getTime() - DAY);
  const [used] = await deps.db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(s.tryRuns)
    .where(gte(s.tryRuns.createdAt, since));
  if ((used?.n ?? 0) >= deps.env.TRY_RUN_DAILY_LIMIT)
    throw new ApiError(429, "RATE_LIMITED", "Try-it is busy today, please come back tomorrow");

  const image = p.kind === "image" ? deps.ai.image : null;
  const [run] = await deps.db
    .insert(s.tryRuns)
    .values({
      userId: user.id,
      promptId: p.id,
      kind: p.kind,
      provider: image ? image.provider : deps.video.name,
      model: image ? image.model : deps.video.name,
      createdAt: deps.now(),
    })
    .returning();
  const key = `tryrun:${run!.id}`;
  try {
    await spendCredit(deps, {
      userId: user.id,
      key,
      reason: "try_run",
      source: { promptId: p.id },
    });
  } catch (err) {
    await deps.db
      .update(s.tryRuns)
      .set({ status: "failed", errorMessage: "INSUFFICIENT_CREDIT", finishedAt: deps.now() })
      .where(eq(s.tryRuns.id, run!.id));
    throw err;
  }

  try {
    if (image) {
      const out = await image.generate({
        prompt: p.promptText,
        negativePrompt: p.negativePrompt ?? undefined,
        seed: p.seed ?? undefined,
      });
      const [done] = await deps.db
        .update(s.tryRuns)
        .set({ status: "done", finishedAt: deps.now() })
        .where(eq(s.tryRuns.id, run!.id))
        .returning();
      return publicRun(done!, out);
    }
    const { providerJobId } = await deps.video.submit({
      prompt: p.promptText,
      negativePrompt: p.negativePrompt ?? undefined,
      seconds: 5,
      aspect: aspectOf(p),
      quality: "draft",
      seed: p.seed ?? undefined,
    });
    const [started] = await deps.db
      .update(s.tryRuns)
      .set({ providerJobId })
      .where(eq(s.tryRuns.id, run!.id))
      .returning();
    return publicRun(started!);
  } catch (err) {
    return publicRun(await failRun(deps, run!, err));
  }
}

async function failRun(deps: AppDeps, run: Run, err: unknown) {
  console.error("try-run failed", run.id, err instanceof Error ? err.message : err);
  await refundCredit(deps, {
    userId: run.userId,
    key: `tryrun:${run.id}`,
    reason: "try_run_failed",
  });
  const [failed] = await deps.db
    .update(s.tryRuns)
    .set({ status: "failed", errorMessage: "GENERATION_FAILED", finishedAt: deps.now() })
    .where(eq(s.tryRuns.id, run.id))
    .returning();
  return failed!;
}

/** GET /api/try-runs/:id: owner only; advances a running video job. */
export async function getTryRun(deps: AppDeps, user: SessionUser, id: string) {
  const [run] = await deps.db.select().from(s.tryRuns).where(eq(s.tryRuns.id, id)).limit(1);
  if (!run || run.userId !== user.id) throw new ApiError(404, "NOT_FOUND", "No such run");
  if (run.status !== "running" || !run.providerJobId) return publicRun(run);
  try {
    const r = await deps.video.check(run.providerJobId);
    if (r.status === "running") return { ...publicRun(run), progress: r.progress ?? null };
    if (r.status === "failed") return publicRun(await failRun(deps, run, new Error(r.error)));
    const [done] = await deps.db
      .update(s.tryRuns)
      .set({ status: "done", resultUrl: r.videoUrl, finishedAt: deps.now() })
      .where(eq(s.tryRuns.id, run.id))
      .returning();
    return publicRun(done!);
  } catch (err) {
    return publicRun(await failRun(deps, run, err));
  }
}

// ---------------------------------------------------------------------------
// Verification by the system LLM
// ---------------------------------------------------------------------------
type Verification = typeof s.promptVerifications.$inferSelect;
const publicVerification = (v: Verification) => ({
  verdict: v.verdict,
  reasons: v.reasons,
  summary: v.summary,
  model: v.model,
  checkedAt: v.createdAt.toISOString(),
});

export async function latestVerification(deps: AppDeps, promptId: string) {
  const [v] = await deps.db
    .select()
    .from(s.promptVerifications)
    .where(eq(s.promptVerifications.promptId, promptId))
    .orderBy(desc(s.promptVerifications.createdAt))
    .limit(1);
  return v ?? null;
}

const canManage = (p: Prompt, user: SessionUser) => p.authorId === user.id || user.role === "admin";

/** GET /api/prompts/:id/verification: the author's (or an admin's) latest result. */
export async function getVerification(deps: AppDeps, user: SessionUser, promptId: string) {
  const p = await loadPrompt(deps, user, promptId);
  if (!canManage(p, user)) throw new ApiError(403, "FORBIDDEN", "Only the author can see this");
  const v = await latestVerification(deps, p.id);
  return { verification: v ? publicVerification(v) : null };
}

/**
 * POST /api/prompts/:id/verify: asks the system LLM whether the shared prompt is valid.
 * A result newer than the prompt's last edit is reused, so repeat calls cost nothing.
 * After a stored verdict, the Credit module decides the share reward.
 */
export async function verifyPrompt(deps: AppDeps, user: SessionUser, promptId: string) {
  const p = await loadPrompt(deps, user, promptId);
  if (!canManage(p, user)) throw new ApiError(403, "FORBIDDEN", "Only the author can verify");
  return checkPrompt(deps, p, user.id);
}

/**
 * Right after a prompt goes live (POST /prompts, PATCH /prompts/:id): the system LLM checks that
 * it is a real, reusable prompt. "invalid" takes it off the feed into the review queue, and the
 * author sees the reasons on the page. Off with PUBLISH_VERIFY=0; a checker failure changes nothing.
 */
export async function reviewAfterPublish(deps: AppDeps, user: SessionUser, promptId: string) {
  if (!deps.env.PUBLISH_VERIFY) return null;
  const [p] = await deps.db.select().from(s.prompts).where(eq(s.prompts.id, promptId)).limit(1);
  if (!p || p.status !== "published" || p.authorId !== user.id) return null;
  return checkPrompt(deps, p, user.id);
}

async function checkPrompt(deps: AppDeps, p: Prompt, requestedBy: string) {
  const last = await latestVerification(deps, p.id);
  if (last && last.verdict !== "error" && last.promptUpdatedAt.getTime() === p.updatedAt.getTime())
    return { verification: publicVerification(last), cached: true, status: p.status };

  const tags = await deps.db
    .select({ name: s.tags.name })
    .from(s.promptTags)
    .innerJoin(s.tags, eq(s.tags.id, s.promptTags.tagId))
    .where(eq(s.promptTags.promptId, p.id))
    .orderBy(asc(s.tags.name));
  const started = Date.now();
  let result: { verdict: "valid" | "invalid" | "error"; reasons: string[]; summary: string };
  try {
    result = await deps.ai.verifier.verify({
      kind: p.kind,
      lang: p.lang,
      title: p.title,
      promptText: p.promptText,
      negativePrompt: p.negativePrompt,
      model: p.model,
      tags: tags.map((t) => t.name),
    });
  } catch (err) {
    console.error("verify failed", p.id, err instanceof Error ? err.message : err);
    const vi = p.lang === "vi";
    result = {
      verdict: "error",
      reasons: [
        vi
          ? "Hệ thống kiểm tra đang bận, hãy thử lại sau."
          : "The checker is busy, please try again later.",
      ],
      summary: "",
    };
  }
  const [v] = await deps.db
    .insert(s.promptVerifications)
    .values({
      promptId: p.id,
      requestedBy,
      verdict: result.verdict,
      reasons: result.reasons,
      summary: result.summary,
      model: deps.ai.verifier.model,
      promptUpdatedAt: p.updatedAt,
      latencyMs: Date.now() - started,
      createdAt: deps.now(),
    })
    .returning();
  // Not a real prompt: off the feed until the author fixes it or an admin approves it.
  let status = p.status;
  if (result.verdict === "invalid" && p.status === "published" && deps.env.PUBLISH_VERIFY) {
    await deps.db
      .update(s.prompts)
      .set({ status: "pending_review", publishedAt: null })
      .where(eq(s.prompts.id, p.id));
    status = "pending_review";
  }
  const reward = await rewardVerifiedShare(deps, {
    promptId: p.id,
    verdict: result.verdict,
    reason: result.summary || result.reasons[0],
    model: deps.ai.verifier.model,
  });
  return { verification: publicVerification(v!), cached: false, reward, status };
}

/** Runs of the viewer for one prompt, newest first (video results only; images are not kept). */
export async function myRuns(deps: AppDeps, user: SessionUser, promptId: string) {
  const rows = await deps.db
    .select()
    .from(s.tryRuns)
    .where(and(eq(s.tryRuns.userId, user.id), eq(s.tryRuns.promptId, promptId)))
    .orderBy(desc(s.tryRuns.createdAt))
    .limit(10);
  return { items: rows.map((r) => publicRun(r)) };
}
