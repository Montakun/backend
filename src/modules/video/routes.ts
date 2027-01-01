import { Hono } from "hono";
import { body, noStore, requireUser, uuidParam } from "../../http/helpers";
import { ApiError, type AppEnv } from "../../http/types";
import { cancelJob, generateSchema, getJob, jobReported, newClipProvider, startJob } from "./jobs";
import type { VideoProvider } from "./providers";
import { quotaToday } from "./quota";

export const generateRoutes = new Hono<AppEnv>()
  /** GET /api/generate: what the Generate panel shows before anything is sent. */
  .get("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    const deps = c.get("deps");
    const provider = await newClipProvider(deps).catch(() => null);
    return c.json({
      quota: await quotaToday(deps, user),
      /** Show the first-frame picker only when the current model can use it. */
      imageToVideo: !!provider?.imageModel,
    });
  })
  /** POST /api/generate: a new AI clip. 201 with the job, even when the provider refused it. */
  .post("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await startJob(c.get("deps"), user, await body(c, generateSchema)), 201);
  });

export const jobRoutes = new Hono<AppEnv>()
  /** GET /api/jobs/:id: polled by the editor until the job is done, failed or canceled. */
  .get("/:id", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await getJob(c.get("deps"), user, uuidParam(c)));
  })
  .post("/:id/cancel", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await cancelJob(c.get("deps"), user, uuidParam(c)));
  });

/**
 * POST /api/webhooks/:provider: a provider reports a finished job, so the clip is saved even when
 * nobody is polling. Any answer but 2xx makes the provider send it again later.
 */
export const webhookRoutes = new Hono<AppEnv>().post("/:provider", async (c) => {
  noStore(c);
  const deps = c.get("deps");
  const name = c.req.param("provider");
  const raw = new Uint8Array(await c.req.arrayBuffer());
  let provider: VideoProvider | undefined;
  try {
    provider = deps.videoProviders.get(name);
  } catch {
    // unknown, or not set up here
  }
  if (!provider?.verifyWebhook) throw new ApiError(404, "NOT_FOUND", "No such webhook");
  let externalId: string | null;
  try {
    externalId = await provider.verifyWebhook(c.req.raw.headers, raw);
  } catch (err) {
    console.error("webhook", name, err instanceof Error ? err.message : err);
    throw new ApiError(503, "PROVIDER_UNAVAILABLE", "Cannot check the signature right now");
  }
  if (!externalId) throw new ApiError(401, "UNAUTHENTICATED", "Bad webhook signature");
  const job = await jobReported(deps, name, externalId);
  if (!job) throw new ApiError(404, "NOT_FOUND", "No such job");
  if (job.status === "running")
    throw new ApiError(503, "PROVIDER_UNAVAILABLE", "The clip is not saved yet");
  return c.json({ ok: true });
});
