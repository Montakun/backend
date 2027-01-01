import { createHash, createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { VideoProviderError } from "./errors";

const JWKS_URL = "https://rest.fal.ai/.well-known/jwks.json";
/** fal asks not to keep the keys longer than 24 hours. */
const KEYS_TTL_MS = 24 * 3_600_000;
/** An unknown signature may mean new keys, but strangers must not make us ask fal every time. */
const REFRESH_AFTER_MS = 5 * 60_000;
const MAX_AGE_S = 300;

/**
 * Checks a webhook against fal's public Ed25519 keys. The signed text is the request id, user id,
 * timestamp and hex SHA-256 of the raw body, one per line. Returns the request id, or null when
 * the message is not from fal.
 */
export function falWebhookVerifier(fetcher: typeof fetch, now: () => number = Date.now) {
  let cache: { keys: KeyObject[]; at: number } | undefined;

  async function loadKeys(maxAgeMs: number): Promise<KeyObject[]> {
    if (cache && now() - cache.at < maxAgeMs) return cache.keys;
    const res = await fetcher(JWKS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new VideoProviderError("PROVIDER_UNAVAILABLE", `fal keys: ${res.status}`);
    const { keys } = (await res.json()) as { keys: { x: string }[] };
    cache = {
      at: now(),
      keys: keys.map(({ x }) =>
        createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x } as JsonWebKey }),
      ),
    };
    return cache.keys;
  }

  return async (headers: Headers, rawBody: Uint8Array): Promise<string | null> => {
    const [requestId, userId, timestamp, signature] = [
      "request-id",
      "user-id",
      "timestamp",
      "signature",
    ].map((h) => headers.get(`x-fal-webhook-${h}`));
    if (!requestId || !userId || !timestamp || !/^[0-9a-f]{128}$/i.test(signature ?? ""))
      return null;
    if (!(Math.abs(now() / 1000 - Number(timestamp)) <= MAX_AGE_S)) return null;
    const digest = createHash("sha256").update(rawBody).digest("hex");
    const signed = Buffer.from([requestId, userId, timestamp, digest].join("\n"));
    const matches = (keys: KeyObject[]) =>
      keys.some((k) => verify(null, signed, k, Buffer.from(signature!, "hex")));
    const ok = matches(await loadKeys(KEYS_TTL_MS)) || matches(await loadKeys(REFRESH_AFTER_MS));
    return ok ? requestId : null;
  };
}
