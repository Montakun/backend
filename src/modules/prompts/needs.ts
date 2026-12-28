import { and, eq, isNull } from "drizzle-orm";
import { schema as s } from "../../db";
import type { AppDeps } from "../../http/types";
import { guessNeeds } from "../../shared/needs";
import type { JobResult } from "../credit";
import { isPublic } from "./cards";

const BATCH = 200;

/**
 * Cron job fill-needs: says what it takes to use the live posts nobody has said it for, which are
 * the ones published before the field existed. New posts get it when they are published.
 */
export async function fillNeeds(deps: AppDeps): Promise<JobResult> {
  const rows = await deps.db
    .select({
      id: s.prompts.id,
      kind: s.prompts.kind,
      model: s.prompts.model,
      promptText: s.prompts.promptText,
    })
    .from(s.prompts)
    .where(and(isPublic(), isNull(s.prompts.needs)))
    .limit(BATCH);
  for (const p of rows)
    await deps.db
      .update(s.prompts)
      .set({ needs: guessNeeds(p) })
      // Unless its author has chosen in the meantime.
      .where(and(eq(s.prompts.id, p.id), isNull(s.prompts.needs)));
  return { job: "fill-needs", processed: rows.length, details: {} };
}
