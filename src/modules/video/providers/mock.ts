import { randomUUID } from "node:crypto";
import { VideoProviderError } from "./errors";
import type { CheckResult, SubmitInput, VideoProvider } from "./types";

export interface MockProviderOptions {
  /** How long a fake job "runs" before it is done. Default: a random 8–15 s per job. */
  durationMs?: number;
  /** Prompts containing this marker fail, so the error path can be tested. */
  failMarker?: string;
  /** Sample clips served from the app's public folder. */
  sampleUrls?: readonly string[];
  now?: () => number;
}

const MIN_DURATION_MS = 8_000;
const MAX_DURATION_MS = 15_000;

interface MockJob {
  readyAt: number;
  startedAt: number;
  willFail: boolean;
  url: string;
}

/**
 * Free provider for development and tests: no network, no cost.
 * Jobs live in memory, so a restart loses them.
 */
export function createMockProvider(opts: MockProviderOptions = {}): VideoProvider {
  const jobs = new Map<string, MockJob>();
  const now = opts.now ?? Date.now;
  const duration = () =>
    opts.durationMs ??
    MIN_DURATION_MS + Math.round(Math.random() * (MAX_DURATION_MS - MIN_DURATION_MS));
  const failMarker = opts.failMarker ?? "#fail";
  const samples = opts.sampleUrls ?? ["/samples/mock-9x16.mp4", "/samples/mock-16x9.mp4"];

  return {
    name: "mock",
    async submit(input: SubmitInput) {
      if (input.seconds < 1 || input.seconds > 8)
        throw new RangeError("seconds must be between 1 and 8");
      const id = `mock_${randomUUID()}`;
      const t = now();
      jobs.set(id, {
        startedAt: t,
        readyAt: t + duration(),
        willFail: input.prompt.includes(failMarker),
        url: (input.aspect === "9:16" ? samples[0] : samples[1]) ?? samples[0]!,
      });
      return { externalId: id };
    },
    async check(externalId: string): Promise<CheckResult> {
      const job = jobs.get(externalId);
      if (!job) throw new VideoProviderError("PROVIDER_ERROR", `No mock job "${externalId}"`);
      const t = now();
      if (t < job.readyAt) {
        const progress = Math.floor(((t - job.startedAt) / (job.readyAt - job.startedAt)) * 100);
        return { status: "running", progress };
      }
      return job.willFail
        ? { status: "failed", error: "PROVIDER_ERROR" }
        : { status: "done", url: job.url };
    },
    async cancel(externalId: string) {
      jobs.delete(externalId);
    },
  };
}
