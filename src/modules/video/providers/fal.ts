import { VideoProviderError } from "./errors";
import { falWebhookVerifier } from "./fal-webhook";
import type { CheckResult, ProviderName, SubmitInput, VideoProvider } from "./types";

/**
 * Models on fal.ai's queue: POST queue.fal.run/<model>, then poll by request id. fal also hosts
 * Veo 3.1 Lite, which Google removed from the Gemini API on 2026-10-22, so one key serves both.
 */
interface FalModel {
  name: ProviderName;
  model: string;
  imageModel: string;
  /** Length of the clip the model really makes, and bills, for a requested length. */
  clipSeconds: (seconds: number) => number;
  input: (input: SubmitInput) => Record<string, unknown>;
}

const WAN_FPS = 16;

/** 480p for drafts (0.04 USD/s), 720p for finals (0.08 USD/s). Billed at 16 frames per second. */
export const wan22: FalModel = {
  name: "fal",
  model: "fal-ai/wan/v2.2-a14b/text-to-video",
  imageModel: "fal-ai/wan/v2.2-a14b/image-to-video",
  clipSeconds: (seconds) => seconds,
  input: (i) => ({
    prompt: i.prompt,
    negative_prompt: i.negativePrompt,
    num_frames: i.seconds * WAN_FPS + 1,
    frames_per_second: WAN_FPS,
    resolution: i.quality === "final" ? "720p" : "480p",
    aspect_ratio: i.aspect,
    seed: i.seed,
    enable_safety_checker: true,
    enable_output_safety_checker: true,
  }),
};

/** Veo only makes clips of 4, 6 or 8 s, so 5 s becomes 6. */
const veoSeconds = (seconds: number) => [4, 6, 8].find((s) => s >= seconds) ?? 8;

/** 720p without sound: 0.03 USD/s. Sound would cost 0.05. */
export const veo31Lite: FalModel = {
  name: "veo",
  model: "fal-ai/veo3.1/lite",
  imageModel: "fal-ai/veo3.1/lite/image-to-video",
  clipSeconds: veoSeconds,
  input: (i) => ({
    prompt: i.prompt,
    negative_prompt: i.negativePrompt,
    duration: `${veoSeconds(i.seconds)}s`,
    resolution: "720p",
    aspect_ratio: i.aspect,
    seed: i.seed,
    generate_audio: false,
  }),
};

/** fal fetches the picture itself. One that is only on this machine goes along as a data URI. */
const publicUrl = ({ url, mime, bytes }: NonNullable<SubmitInput["image"]>) =>
  url.startsWith("https://") ? url : `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;

const TIMEOUT_MS = 30_000;

/** Validation errors come as { detail: [{ type, msg }] }, others as { detail: "…" }. */
async function failure(res: Response): Promise<Error> {
  const text = await res.text();
  let detail: unknown;
  try {
    detail = (JSON.parse(text) as { detail?: unknown }).detail;
  } catch {
    // not JSON
  }
  const first = Array.isArray(detail) ? (detail[0] as { type?: string; msg?: string }) : undefined;
  const reason = first?.msg ?? (typeof detail === "string" ? detail : text);
  const message = `fal: HTTP ${res.status} ${reason}`.slice(0, 500);
  if (first?.type === "content_policy_violation")
    return new VideoProviderError("PROMPT_BLOCKED", message);
  // A wrong key or an empty fal balance: nobody can generate until the owner fixes it.
  if (res.status === 401 || res.status === 402 || res.status === 403)
    return new VideoProviderError("PROVIDER_UNAVAILABLE", message);
  return Object.assign(new Error(message), { status: res.status });
}

export function createFalProvider(
  spec: FalModel,
  key: string,
  opts: { webhookBaseUrl?: string; fetcher?: typeof fetch } = {},
): VideoProvider {
  const fetcher: typeof fetch = opts.fetcher ?? ((...a) => fetch(...a));
  const webhook = opts.webhookBaseUrl
    ? `?${new URLSearchParams({ fal_webhook: `${opts.webhookBaseUrl}/api/webhooks/${spec.name}` })}`
    : "";
  // Requests are addressed by <owner>/<app>, without the rest of the model path.
  const app = spec.model.split("/").slice(0, 2).join("/");

  async function call<T>(method: string, path: string, body?: object): Promise<T> {
    const res = await fetcher(`https://queue.fal.run/${path}`, {
      method,
      headers: {
        Authorization: `Key ${key}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as T;
  }

  return {
    name: spec.name,
    model: spec.model,
    imageModel: spec.imageModel,
    paid: true,
    clipSeconds: spec.clipSeconds,
    async submit(input) {
      const { image } = input;
      const r = await call<{ request_id?: string }>(
        "POST",
        (image ? spec.imageModel : spec.model) + webhook,
        { ...spec.input(input), ...(image ? { image_url: publicUrl(image) } : {}) },
      );
      if (!r.request_id) throw new VideoProviderError("PROVIDER_ERROR", "fal: no request_id");
      return { externalId: r.request_id };
    },
    async check(externalId): Promise<CheckResult> {
      const request = `${app}/requests/${encodeURIComponent(externalId)}`;
      const { status } = await call<{ status: string }>("GET", `${request}/status`);
      if (status !== "COMPLETED") return { status: "running" };
      // A request that failed is COMPLETED too; its result then answers with the error.
      const { video } = await call<{ video?: { url?: string } }>("GET", request);
      if (!video?.url) throw new VideoProviderError("PROVIDER_ERROR", "fal: no video in result");
      return { status: "done", url: video.url };
    },
    verifyWebhook: falWebhookVerifier(fetcher),
    async cancel(externalId) {
      const request = `${app}/requests/${encodeURIComponent(externalId)}`;
      const { status } = await call<{ status: string }>("GET", `${request}/status`);
      if (status !== "COMPLETED") await call("PUT", `${request}/cancel`);
      return { charged: status !== "IN_QUEUE" };
    },
  };
}
