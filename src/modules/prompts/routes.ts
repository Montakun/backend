import { promptKindSchema } from "../../shared/core";
import { Hono } from "hono";
import { z } from "zod";
import { apiError, type AppEnv } from "../../http/types";

const feedQuery = z.object({
  kind: promptKindSchema.optional(),
  q: z.string().trim().max(200).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});
const likeBody = z.object({ dwellMs: z.number().min(0).max(86_400_000).default(0) });

export const promptRoutes = new Hono<AppEnv>()
  /** GET /api/prompts: public feed page, cursor-paginated (infinite scroll). */
  .get("/", async (c) => {
    const parsed = feedQuery.safeParse(c.req.query());
    if (!parsed.success)
      return apiError(c, 400, "BAD_REQUEST", "Invalid query", z.treeifyError(parsed.error));
    const s = c.get("services");
    const viewer = await s.viewer();
    const page = await s.prompts.feed({ ...parsed.data, viewerId: viewer?.id });
    c.header("Cache-Control", viewer ? "private, no-store" : "public, s-maxage=30");
    return c.json(page);
  })
  /** GET /api/prompts/latest-serial: the newest ticket number, for the header lockup. */
  .get("/latest-serial", async (c) => {
    c.header("Cache-Control", "public, s-maxage=30");
    return c.json({ serial: await c.get("services").prompts.latestSerial() });
  })
  /**
   * GET /api/prompts/:slug: one ticket. The owner also gets `creditEarned`;
   * that response is private and never cached (NFR-UI-08).
   */
  .get("/:slug", async (c) => {
    const s = c.get("services");
    const viewer = await s.viewer();
    const ticket = await s.prompts.bySlug(c.req.param("slug"), viewer?.id);
    if (!ticket) return apiError(c, 404, "NOT_FOUND", "No such ticket");
    const isOwner = viewer?.id === ticket.author.id;
    c.header("Cache-Control", viewer ? "private, no-store" : "public, s-maxage=30");
    return c.json(
      isOwner
        ? { ...ticket, creditEarned: await s.prompts.creditEarnedBy(ticket.id, viewer.id) }
        : ticket,
    );
  })
  /** POST /api/prompts/:id/like toggles the viewer's like. Weight is scored later by a job. */
  .post("/:id/like", async (c) => {
    const s = c.get("services");
    const viewer = await s.viewer();
    if (!viewer) return apiError(c, 401, "UNAUTHENTICATED", "Sign in to like tickets");
    const parsed = likeBody.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return apiError(c, 400, "BAD_REQUEST", "Invalid body");
    try {
      return c.json(await s.prompts.toggleLike(c.req.param("id"), viewer.id, parsed.data.dwellMs));
    } catch (e) {
      if (e instanceof Error && e.message === "NOT_FOUND")
        return apiError(c, 404, "NOT_FOUND", "No such ticket");
      throw e;
    }
  })
  /** POST /api/prompts/:id/copy counts a copy (analytics event copy_prompt). Anonymous allowed. */
  .post("/:id/copy", async (c) => {
    await c.get("services").prompts.recordCopy(c.req.param("id"));
    return c.body(null, 204);
  });
