import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { schema as s, type Db } from "../../db";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { abusiveWords } from "../../shared/abusive-words";
import { findPublicPrompt } from "../prompts";

type Verdict = (typeof s.trialVerdict.enumValues)[number];

export interface TrialSummary {
  /** The newest real run. Absent when nobody has run it: never filled with the posting date. */
  lastTried?: { at: string; model: string; source: "member" | "site"; verdict?: Verdict };
  /** How many people last said each. */
  works: number;
  outdated: number;
  /** The viewer's own report. */
  mine?: { verdict: Verdict; model: string; at: string };
}

export const reportTrialSchema = z.object({
  verdict: z.enum(s.trialVerdict.enumValues),
  /** Everybody sees this, so it has to look like a model name: no links, no insults. */
  model: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[\p{L}\p{M}\p{N} ._+\-/:()@]+$/u, "Write a model name")
    .refine((m) => !/\/\/|www\./i.test(m) && !abusiveWords(m).length, "Write a model name"),
});
export type ReportTrialInput = z.infer<typeof reportTrialSchema>;

export async function trialSummary(
  db: Db,
  promptId: string,
  viewerId?: string,
): Promise<TrialSummary> {
  const rows = await db
    .select({
      userId: s.promptTrials.userId,
      source: s.promptTrials.source,
      verdict: s.promptTrials.verdict,
      model: s.promptTrials.model,
      triedAt: s.promptTrials.triedAt,
    })
    .from(s.promptTrials)
    .innerJoin(s.profiles, eq(s.profiles.id, s.promptTrials.userId))
    .where(and(eq(s.promptTrials.promptId, promptId), eq(s.profiles.status, "active")))
    .orderBy(desc(s.promptTrials.triedAt));
  const last = rows[0];
  const mine = rows.find((r) => r.userId === viewerId && r.source === "member");
  return {
    ...(last
      ? {
          lastTried: {
            at: last.triedAt.toISOString(),
            model: last.model,
            source: last.source,
            ...(last.verdict ? { verdict: last.verdict } : {}),
          },
        }
      : {}),
    works: rows.filter((r) => r.verdict === "works").length,
    outdated: rows.filter((r) => r.verdict === "outdated").length,
    ...(mine?.verdict
      ? { mine: { verdict: mine.verdict, model: mine.model, at: mine.triedAt.toISOString() } }
      : {}),
  };
}

type Trial = Pick<
  typeof s.promptTrials.$inferInsert,
  "promptId" | "userId" | "source" | "verdict" | "model"
>;
async function save(deps: AppDeps, trial: Trial) {
  const triedAt = deps.now();
  await deps.db
    .insert(s.promptTrials)
    .values({ ...trial, triedAt })
    .onConflictDoUpdate({
      target: [s.promptTrials.promptId, s.promptTrials.userId, s.promptTrials.source],
      set: { verdict: trial.verdict, model: trial.model, triedAt },
    });
}

/** Our own model just ran this prompt. A failure here must not lose the answer it gave. */
export async function recordSiteTrial(
  deps: AppDeps,
  run: { promptId: string; userId: string; model: string },
) {
  try {
    await save(deps, { ...run, source: "site" });
  } catch (err) {
    console.error("site trial not saved", run.promptId, err instanceof Error ? err.message : err);
  }
}

async function publicPrompt(deps: AppDeps, promptId: string) {
  const p = await findPublicPrompt(deps.db, promptId);
  if (!p) throw new ApiError(404, "NOT_FOUND", "No such prompt");
  return p;
}

/** POST /api/prompts/:id/trial: "I ran it with this model, and it still works / no longer does". */
export async function reportTrial(
  deps: AppDeps,
  user: SessionUser,
  promptId: string,
  input: ReportTrialInput,
) {
  const p = await publicPrompt(deps, promptId);
  await save(deps, { promptId: p.id, userId: user.id, source: "member", ...input });
  return trialSummary(deps.db, p.id, user.id);
}

/** DELETE /api/prompts/:id/trial: takes the viewer's own report back. */
export async function withdrawTrial(deps: AppDeps, user: SessionUser, promptId: string) {
  const p = await publicPrompt(deps, promptId);
  await deps.db
    .delete(s.promptTrials)
    .where(
      and(
        eq(s.promptTrials.promptId, p.id),
        eq(s.promptTrials.userId, user.id),
        eq(s.promptTrials.source, "member"),
      ),
    );
  return trialSummary(deps.db, p.id, user.id);
}
