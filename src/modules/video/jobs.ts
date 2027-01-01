import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import { schema as s, type Db } from "../../db";
import { ApiError, type AppDeps, type SessionUser } from "../../http/types";
import { objectKey } from "../../storage";
import { ownPicture, publicAsset } from "../assets";
import { checkBudget, recordCost, warnOwner } from "./budget";
import { cachedClip, countCacheHit, rememberClip } from "./cache";
import { downloadClip } from "./clip";
import { quotaLimits, returnQuota, takeQuota } from "./quota";
import {
  estimateUsd,
  mayHaveArrived,
  promptHash,
  toVideoProviderError,
  VideoProviderError,
  type ProviderErrorCode,
  type VideoProvider,
} from "./providers";

type Job = typeof s.generationJobs.$inferSelect;
type JobStatus = Job["status"];

/** Every clip is a draft for now; "final" comes with regenerate (MON-100). */
const QUALITY = "draft";

/** A provider is asked about a job at most this often, however many tabs are polling. */
const CHECK_EVERY_MS = 3_000;

export const generateSchema = z.object({
  prompt: z.string().trim().min(3).max(500),
  duration: z.union([z.literal(5), z.literal(8)]),
  aspect: z.enum(["16:9", "9:16"]),
  /** A picture from the library to use as the first frame. */
  imageAssetId: z.uuid().optional(),
  /** "Generate again": make a new clip even when the same request already has one. */
  fresh: z.boolean().default(false),
});
export type GenerateInput = Omit<z.infer<typeof generateSchema>, "fresh">;

/** queued → failed: the provider refused the job, so it never ran. */
const NEXT: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["running", "failed", "canceled"],
  running: ["done", "failed", "canceled"],
  done: [],
  failed: [],
  canceled: [],
};
export const canMove = (from: JobStatus, to: JobStatus) => NEXT[from].includes(to);

/** Moves a job on, or returns null when it is no longer in the status it was read with. */
async function move(
  db: Db,
  job: Job,
  to: JobStatus,
  set: Partial<typeof s.generationJobs.$inferInsert>,
): Promise<Job | null> {
  if (!canMove(job.status, to)) throw new Error(`Job ${job.id}: ${job.status} → ${to}`);
  const [moved] = await db
    .update(s.generationJobs)
    .set({ ...set, status: to })
    .where(and(eq(s.generationJobs.id, job.id), eq(s.generationJobs.status, job.status)))
    .returning();
  return moved ?? null;
}

async function find(deps: AppDeps, id: string): Promise<Job | undefined> {
  const [job] = await deps.db.select().from(s.generationJobs).where(eq(s.generationJobs.id, id));
  return job;
}

const inTransaction = <T>(deps: AppDeps, run: (tx: Db) => Promise<T>) =>
  deps.db.transaction((tx) => run(tx as unknown as Db));

/**
 * Ends a job without a clip. The person gets the clip back in today's quota. `charged`: the
 * provider made a clip, or may be making one, so we pay for it although nobody can use it.
 */
async function fail(
  deps: AppDeps,
  job: Job,
  code: ProviderErrorCode,
  message: string,
  charged = false,
) {
  console.error("generation failed", job.id, code, message);
  const { moved: failed, crossed } = await inTransaction(deps, async (tx) => {
    const moved = await move(tx, job, "failed", {
      errorCode: code,
      errorMessage: message,
      countsQuota: false,
      finishedAt: deps.now(),
    });
    if (moved && job.countsQuota) await returnQuota(tx, job);
    // Canceled while it was on its way: nobody has booked it, because it had no id yet.
    const book = charged && (moved || !job.providerJobId);
    return { moved, crossed: book ? await bookCost(deps, tx, job) : null };
  });
  await warnOwner(deps, crossed);
  return failed ?? (await find(deps, job.id))!;
}

const clipSeconds = (deps: AppDeps, job: Job) =>
  deps.videoProviders.get(job.provider).clipSeconds((job.input as GenerateInput).duration);

const bookCost = (deps: AppDeps, tx: Db, job: Job) =>
  recordCost(tx, job, clipSeconds(deps, job), QUALITY, deps.now());

async function publicJob(deps: AppDeps, job: Job) {
  const input = job.input as GenerateInput;
  const [asset] = job.assetId
    ? await deps.db
        .select()
        .from(s.assets)
        .where(and(eq(s.assets.id, job.assetId), isNull(s.assets.deletedAt)))
    : [];
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    prompt: input.prompt,
    duration: input.duration,
    aspect: input.aspect,
    imageAssetId: input.imageAssetId ?? null,
    /** Reused from an earlier identical request: free, and not counted in the quota. */
    cached: job.status === "done" && !job.providerJobId,
    error: job.errorCode ? { code: job.errorCode } : null,
    asset: asset ? publicAsset(deps, asset) : null,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}

/**
 * The provider for a new clip. The mock only returns a sample, so on a deployed server people would
 * fill their library and the storage with test patterns. The Docker demo (ALLOW_DEV_AUTH) keeps it.
 */
export async function newClipProvider({ env, videoProviders }: AppDeps): Promise<VideoProvider> {
  const provider = await videoProviders.default();
  if (provider.name === "mock" && env.deployed && !env.ALLOW_DEV_AUTH)
    throw new VideoProviderError("PROVIDER_UNAVAILABLE", "The mock is refused on a real server");
  return provider;
}

/** A finished job that points the viewer's own copy of the library entry at an existing clip. */
async function reuseClip(
  deps: AppDeps,
  values: typeof s.generationJobs.$inferInsert,
  clip: typeof s.assets.$inferSelect,
): Promise<Job> {
  const now = deps.now();
  const id = randomUUID();
  return inTransaction(deps, async (tx) => {
    const [job] = await tx
      .insert(s.generationJobs)
      .values({
        ...values,
        id,
        assetId: id,
        status: "done",
        progress: 100,
        countsQuota: false,
        finishedAt: now,
      })
      .returning();
    await tx.insert(s.assets).values({
      ...clip,
      id,
      jobId: id,
      ownerId: values.ownerId,
      projectId: null,
      name: (values.input as GenerateInput).prompt.slice(0, 80),
      createdAt: now,
      updatedAt: now,
    });
    await countCacheHit(tx, values.promptHash, now);
    return job!;
  });
}

const unavailable = () =>
  new ApiError(503, "PROVIDER_UNAVAILABLE", "Generating video is not available right now");

/** POST /api/generate: counts and stores the job as queued, then hands it to the provider. */
export async function startJob(
  deps: AppDeps,
  user: SessionUser,
  { fresh, ...input }: z.infer<typeof generateSchema>,
) {
  const provider = await newClipProvider(deps).catch((err: unknown) => {
    if (!(err instanceof VideoProviderError)) throw err;
    console.error("no video provider", err.code, err.message);
    throw unavailable();
  });
  const [config] = await deps.db
    .select({ price: s.providerConfig.priceDraftUsd })
    .from(s.providerConfig)
    .where(eq(s.providerConfig.name, provider.name));
  if (input.imageAssetId && !provider.imageModel)
    throw new ApiError(400, "BAD_REQUEST", "The current model cannot start from a picture", {
      reason: "image_to_video_unavailable",
    });
  const image = input.imageAssetId ? await ownPicture(deps, user, input.imageAssetId) : undefined;
  const model = image ? provider.imageModel! : provider.model;
  const price = Number(config?.price ?? 0);
  // Without a price the budget could not stop it.
  if (provider.paid && price <= 0) {
    console.error("no price in provider_config for", provider.name);
    throw unavailable();
  }
  const estimate = estimateUsd(provider.clipSeconds(input.duration), price);
  const limits = await quotaLimits(deps.db, user.id);
  const values = {
    ownerId: user.id,
    teamId: limits.find((l) => l.scope === "team")?.id,
    provider: provider.name,
    model,
    input,
    promptHash: promptHash({
      prompt: input.prompt,
      provider: provider.name,
      model,
      seconds: input.duration,
      aspect: input.aspect,
      quality: QUALITY,
      imageSha256: image && createHash("sha256").update(image.bytes).digest("hex"),
    }),
    createdAt: deps.now(),
  };
  const clip = fresh ? null : await cachedClip(deps.db, values.promptHash);
  if (clip) return publicJob(deps, await reuseClip(deps, values, clip));

  const job = await inTransaction(deps, async (tx) => {
    await takeQuota(tx, limits, deps.now());
    await checkBudget(tx, estimate, deps.now());
    const [created] = await tx
      .insert(s.generationJobs)
      .values({ ...values, estimateUsd: String(estimate) })
      .returning();
    return created!;
  });

  let externalId: string;
  try {
    ({ externalId } = await provider.submit({
      prompt: input.prompt,
      seconds: input.duration,
      aspect: input.aspect,
      quality: QUALITY,
      image,
    }));
  } catch (err) {
    const refusal = toVideoProviderError(err);
    const { code, message } = refusal;
    // Without an answer the provider may still make the clip and bill it. We have no id to ask with,
    // so the budget counts it: too much is safer than too little.
    return publicJob(deps, await fail(deps, job, code, message, mayHaveArrived(refusal)));
  }
  const sent = { providerJobId: externalId, submittedAt: deps.now() };
  const running = await move(deps.db, job, "running", sent);
  if (running) return publicJob(deps, running);

  // Canceled while it was on its way: the provider does not know that yet.
  const charged = await stopAtProvider(deps, { ...job, ...sent });
  const { canceled, crossed } = await inTransaction(deps, async (tx) => {
    const [canceled] = await tx
      .update(s.generationJobs)
      .set(sent)
      .where(eq(s.generationJobs.id, job.id))
      .returning();
    return { canceled: canceled!, crossed: charged ? await bookCost(deps, tx, job) : null };
  });
  await warnOwner(deps, crossed);
  return publicJob(deps, canceled);
}

/** Tells the provider to stop. Returns whether the job may cost money all the same. */
async function stopAtProvider(deps: AppDeps, job: Job): Promise<boolean> {
  let paid = false;
  try {
    const provider = deps.videoProviders.get(job.provider);
    paid = provider.paid;
    if (!provider.cancel) return paid;
    return (await provider.cancel(job.providerJobId!)).charged && paid;
  } catch (err) {
    // The person's wish counts, so the job ends here. We may still get the bill.
    console.warn("cancel failed", job.id, err instanceof Error ? err.message : err);
    return paid;
  }
}

/**
 * POST /api/jobs/:id/cancel: owner only. Before the model has started, the clip goes back into
 * today's quota. After that it may cost money, so it stays counted: otherwise starting and
 * canceling again and again would use up the budget.
 */
export async function cancelJob(deps: AppDeps, user: SessionUser, id: string) {
  const job = await find(deps, id);
  if (!job || job.ownerId !== user.id) throw new ApiError(404, "NOT_FOUND", "No such job");
  if (job.status === "canceled") return publicJob(deps, job);
  if (!canMove(job.status, "canceled"))
    throw new ApiError(409, "CONFLICT", "This job has already ended", { status: job.status });

  // Polls must not take a stopped request for a failed one in the meantime.
  const mine = !busy.has(id);
  if (mine) busy.add(id);
  try {
    const charged = job.providerJobId ? await stopAtProvider(deps, job) : false;
    const { canceled, crossed } = await inTransaction(deps, async (tx) => {
      const canceled = await move(tx, job, "canceled", {
        countsQuota: job.countsQuota && charged,
        finishedAt: deps.now(),
      });
      if (canceled && job.countsQuota && !charged) await returnQuota(tx, job);
      return { canceled, crossed: canceled && charged ? await bookCost(deps, tx, job) : null };
    });
    await warnOwner(deps, crossed);
    if (canceled) return publicJob(deps, canceled);
  } finally {
    if (mine) busy.delete(id);
  }
  // It was sent, or it ended, while we were at it: look again.
  return cancelJob(deps, user, id);
}

/** GET /api/jobs/:id: owner only; a running job is brought up to date first. */
export async function getJob(deps: AppDeps, user: SessionUser, id: string) {
  const job = await find(deps, id);
  if (!job || job.ownerId !== user.id) throw new ApiError(404, "NOT_FOUND", "No such job");
  return publicJob(deps, job.status === "running" ? await refresh(deps, job) : job);
}

/**
 * A provider says that a job has ended. The message only tells us when to look: the result still
 * comes from asking the provider, so a repeated or late message changes nothing. Returns the job,
 * or null when there is none with this id (yet).
 */
export async function jobReported(deps: AppDeps, provider: string, externalId: string) {
  const j = s.generationJobs;
  const [job] = await deps.db
    .select()
    .from(j)
    .where(and(eq(j.provider, provider), eq(j.providerJobId, externalId)));
  if (!job) return null;
  return job.status === "running" ? refresh(deps, job, 0) : job;
}

/** Jobs this process is asking about or saving: a slow download outlasts CHECK_EVERY_MS. */
const busy = new Set<string>();

async function refresh(deps: AppDeps, job: Job, everyMs = CHECK_EVERY_MS): Promise<Job> {
  if (busy.has(job.id)) return job;
  busy.add(job.id);
  try {
    const claimed = await claimCheck(deps, job, everyMs);
    return claimed ? await advance(deps, claimed) : (await find(deps, job.id))!;
  } finally {
    busy.delete(job.id);
  }
}

/** Only one request gets to ask the provider per `everyMs`, across all servers. */
async function claimCheck(deps: AppDeps, job: Job, everyMs: number): Promise<Job | undefined> {
  const t = s.generationJobs;
  const now = deps.now();
  const [claimed] = await deps.db
    .update(t)
    .set({ lastCheckedAt: now })
    .where(
      and(
        eq(t.id, job.id),
        eq(t.status, "running"),
        or(isNull(t.lastCheckedAt), lte(t.lastCheckedAt, new Date(now.getTime() - everyMs))),
      ),
    )
    .returning();
  return claimed;
}

type Progress =
  | { status: "running"; progress?: number }
  | { status: "failed"; code: ProviderErrorCode; message: string; charged: boolean }
  | { status: "done"; clip: Awaited<ReturnType<typeof downloadClip>> };

async function askProvider(deps: AppDeps, job: Job): Promise<Progress> {
  let charged = false;
  try {
    const r = await deps.videoProviders.get(job.provider).check(job.providerJobId!);
    if (r.status === "failed")
      return { status: "failed", code: r.error, message: r.error, charged };
    if (r.status === "running") return r;
    charged = true;
    return { status: "done", clip: await downloadClip(r.url) };
  } catch (err) {
    const { code, message } = toVideoProviderError(err);
    // The job itself may be fine: ask again at the next poll instead of losing a paid clip.
    if (code === "PROVIDER_UNAVAILABLE" || code === "TIMEOUT") {
      console.warn("provider did not answer", job.id, code, message);
      return { status: "running" };
    }
    return { status: "failed", code, message, charged };
  }
}

async function advance(deps: AppDeps, job: Job): Promise<Job> {
  const r = await askProvider(deps, job);
  if (r.status === "failed") return fail(deps, job, r.code, r.message, r.charged);
  if (r.status === "running") {
    if (r.progress === undefined) return job;
    const [updated] = await deps.db
      .update(s.generationJobs)
      .set({ progress: r.progress })
      .where(and(eq(s.generationJobs.id, job.id), eq(s.generationJobs.status, "running")))
      .returning();
    return updated ?? (await find(deps, job.id))!;
  }
  return saveClip(deps, job, r.clip);
}

/**
 * Copies the clip to our storage (provider links expire) and adds it to the owner's library.
 * The asset id is the job id, so a repeated attempt writes the same file.
 */
async function saveClip(
  deps: AppDeps,
  job: Job,
  { bytes, mime }: { bytes: Uint8Array; mime: string },
): Promise<Job> {
  const input = job.input as GenerateInput;
  const storageKey = objectKey(job.ownerId, job.id, "clip", mime);
  await deps.storage.put(storageKey, mime, bytes);
  const { moved: done, crossed } = await inTransaction(deps, async (tx) => {
    const moved = await move(tx, job, "done", {
      assetId: job.id,
      progress: 100,
      finishedAt: deps.now(),
    });
    if (moved) {
      await tx.insert(s.assets).values({
        id: job.id,
        ownerId: job.ownerId,
        projectId: job.projectId,
        kind: "video",
        source: "ai",
        status: "ready",
        name: input.prompt.slice(0, 80),
        storageKey,
        mime,
        sizeBytes: bytes.length,
        durationSec: clipSeconds(deps, job),
        jobId: job.id,
        createdAt: deps.now(),
      });
      await rememberClip(tx, job.promptHash, job.id);
    }
    return { moved, crossed: moved && (await bookCost(deps, tx, job)) };
  });
  await warnOwner(deps, crossed);
  return done ?? (await find(deps, job.id))!;
}
