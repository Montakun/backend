import { randomUUID } from "node:crypto";
import type { CheckResult, SubmitInput, VideoProvider } from "./types";

export interface MockProviderOptions {
  /** How long a fake job "runs" before it is done. */
  durationMs?: number;
  /** Prompts containing this marker fail, so the error path can be tested. */
  failMarker?: string;
  /** Sample clips served from the app's public folder. */
  sampleUrls?: readonly string[];
  now?: () => number;
}

interface MockJob {
  readyAt: number;
  startedAt: number;
  willFail: boolean;
  videoUrl: string;
}

/**
 * Free provider for development and tests: no network, no cost, deterministic.
 * Jobs live in memory; in production the mock_jobs table plays this role.
 */
export function createMockProvider(opts: MockProviderOptions = {}): VideoProvider {
  const jobs = new Map<string, MockJob>();
  const now = opts.now ?? Date.now;
  const durationMs = opts.durationMs ?? 6_000;
  const failMarker = opts.failMarker ?? "[fail]";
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
        readyAt: t + durationMs,
        willFail: input.prompt.includes(failMarker),
        videoUrl: (input.aspect === "9:16" ? samples[0] : samples[1]) ?? samples[0]!,
      });
      return { providerJobId: id };
    },
    async check(providerJobId: string): Promise<CheckResult> {
      const job = jobs.get(providerJobId);
      if (!job) return { status: "failed", error: "NOT_FOUND" };
      const t = now();
      if (t < job.readyAt) {
        const progress = Math.floor(((t - job.startedAt) / (job.readyAt - job.startedAt)) * 100);
        return { status: "running", progress };
      }
      return job.willFail
        ? { status: "failed", error: "MOCK_FAILURE" }
        : { status: "done", videoUrl: job.videoUrl };
    },
  };
}
