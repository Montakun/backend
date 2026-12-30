import type { VideoProvider } from "./types";

/** The only error codes job logic sees, whichever provider is behind it. */
export type ProviderErrorCode =
  "PROMPT_BLOCKED" | "PROVIDER_UNAVAILABLE" | "PROVIDER_ERROR" | "TIMEOUT";

export class VideoProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string = code,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "VideoProviderError";
  }
}

const HTTP_CODES: Record<number, ProviderErrorCode> = {
  408: "TIMEOUT",
  429: "PROVIDER_UNAVAILABLE",
  502: "PROVIDER_UNAVAILABLE",
  503: "PROVIDER_UNAVAILABLE",
  504: "TIMEOUT",
};

function codeOf(err: unknown): ProviderErrorCode {
  if (!(err instanceof Error)) return "PROVIDER_ERROR";
  if (err.name === "TimeoutError" || err.name === "AbortError") return "TIMEOUT";
  // Node's fetch hides the network error (ECONNREFUSED, UND_ERR_CONNECT_TIMEOUT…) in `cause`.
  if (err instanceof TypeError && err.message === "fetch failed") {
    const cause = (err.cause as { code?: unknown } | undefined)?.code;
    return /TIMEOUT|TIMEDOUT/.test(String(cause)) ? "TIMEOUT" : "PROVIDER_UNAVAILABLE";
  }
  const status = (err as { status?: unknown }).status;
  return (typeof status === "number" && HTTP_CODES[status]) || "PROVIDER_ERROR";
}

/**
 * Any thrown value as a standard error. PROMPT_BLOCKED has no common signal, so each adapter
 * throws it itself from its provider's own response.
 */
export function toVideoProviderError(err: unknown): VideoProviderError {
  if (err instanceof VideoProviderError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new VideoProviderError(codeOf(err), message, { cause: err });
}

async function standard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw toVideoProviderError(err);
  }
}

/** The same provider, but everything it throws is a VideoProviderError. */
export function withStandardErrors(p: VideoProvider): VideoProvider {
  return {
    ...p,
    submit: (input) => standard(() => p.submit(input)),
    check: (externalId) => standard(() => p.check(externalId)),
    ...(p.verifyWebhook
      ? { verifyWebhook: (headers, raw) => standard(() => p.verifyWebhook!(headers, raw)) }
      : {}),
    ...(p.cancel ? { cancel: (externalId) => standard(() => p.cancel!(externalId)) } : {}),
  };
}
