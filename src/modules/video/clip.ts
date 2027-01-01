import { LIMITS } from "../../shared/core";
import { readAtMost, sniffMatches } from "../../storage";
import { VideoProviderError } from "./providers";
import { readSample } from "./samples";

const DOWNLOAD_TIMEOUT_MS = 60_000;

async function fetchClip(url: string): Promise<Uint8Array> {
  if (!url.startsWith("https://"))
    throw new VideoProviderError("PROVIDER_ERROR", "The clip URL is not https");
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok)
    throw Object.assign(new Error(`Clip download: HTTP ${res.status}`), { status: res.status });
  const bytes = await readAtMost(res.body, LIMITS.videoMaxBytes);
  if (!bytes) throw new VideoProviderError("PROVIDER_ERROR", "The clip is too large");
  return bytes;
}

/** The finished clip a provider points at. Its type comes from the bytes, not from a header. */
export async function downloadClip(url: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const bytes = (await readSample(url)) ?? (await fetchClip(url));
  const mime = ["video/mp4", "video/webm"].find((m) => sniffMatches(m, bytes));
  if (!mime) throw new VideoProviderError("PROVIDER_ERROR", "The clip is not an MP4 or WebM file");
  return { bytes, mime };
}
