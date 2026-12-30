import { and, eq, sql } from "drizzle-orm";
import { schema as s } from "../../db";
import { limitRequest } from "../../http/limits";
import { ApiError, type AppDeps, type Ctx } from "../../http/types";
import type { PromptLang } from "../../shared/core";

/** Longer prompts (whole skill files, mostly) would use up a day's free AI allowance too fast. */
const MAX_CHARS = 6000;

export const otherLang = (lang: PromptLang): PromptLang => (lang === "vi" ? "en" : "vi");

/** Is it worth offering "Show translation" when there is none yet? */
export const canTranslate = (deps: AppDeps, p: { status: string; promptText: string }) =>
  p.status === "published" &&
  p.promptText.trim().length > 0 &&
  p.promptText.length <= MAX_CHARS &&
  (deps.ai.translator.provider !== "mock" || !deps.env.deployed);

/** Several people may open the same prompt at once: they wait for one answer of the LLM. */
const running = new Map<string, Promise<string>>();

/**
 * POST /api/prompts/:id/translation: the prompt in the other language. Guests too: each prompt is
 * translated once and kept, so all of them together cost no more than one reader.
 */
export async function translatePrompt(c: Ctx, id: string) {
  const deps = c.get("deps");
  const [p] = await deps.db
    .select()
    .from(s.prompts)
    .where(and(eq(s.prompts.id, id), sql`${s.prompts.deletedAt} is null`));
  if (p?.status !== "published") throw new ApiError(404, "NOT_FOUND", "No such prompt");
  const to = otherLang(p.lang);
  const kept = p.translations[to]?.prompt;
  if (kept) return { lang: to, text: kept };
  if (!canTranslate(deps, p))
    throw new ApiError(400, "BAD_REQUEST", "This prompt cannot be translated");
  if (deps.ai.quotaExhausted?.())
    throw new ApiError(503, "OVERLOADED", "No more translations today, please come back tomorrow");
  await limitRequest(c, "llm", c.get("user"));

  // Not the id alone: after an edit, a job for the old text must not answer for the new one.
  const key = `${id}:${p.updatedAt.getTime()}`;
  let work = running.get(key);
  if (!work) {
    work = translateAndKeep(deps, p, to).finally(() => running.delete(key));
    running.set(key, work);
  }
  try {
    return { lang: to, text: await work };
  } catch (err) {
    console.error("translation failed", id, err instanceof Error ? err.message : err);
    throw new ApiError(502, "UPSTREAM_FAILED", "The translation did not work, please try again");
  }
}

async function translateAndKeep(
  { ai, db }: AppDeps,
  p: typeof s.prompts.$inferSelect,
  to: PromptLang,
): Promise<string> {
  const text = await ai.translator.translate({ text: p.promptText, from: p.lang, to });
  // Only the prompt: cards everywhere would show a translated title as if the author wrote it.
  const kept = JSON.stringify({ [to]: { prompt: text } });
  await db
    .update(s.prompts)
    .set({
      translations: sql`${s.prompts.translations} || ${kept}::jsonb`,
      updatedAt: p.updatedAt,
    })
    // Not when the author changed the prompt in the meantime.
    .where(and(eq(s.prompts.id, p.id), eq(s.prompts.promptText, p.promptText)));
  return text;
}
