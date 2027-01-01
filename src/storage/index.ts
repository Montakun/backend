import { r2Config, uploadSecret, type BackendEnv } from "../env";
import { createLocalStorage, type LocalStorage } from "./local";
import { createR2 } from "./r2";

export * from "./limits";
export { readAtMost } from "./read";
export { createR2, type R2Config } from "./r2";
export { createLocalStorage, type LocalStorage } from "./local";

export interface Storage {
  kind: "local" | "r2";
  presignPut(
    key: string,
    mime: string,
    size: number,
  ): Promise<{ uploadUrl: string; headers: Record<string, string>; expiresIn: number }>;
  /** Stores a file the server itself has (a clip, a smaller picture). Replaces an existing one. */
  put(key: string, mime: string, bytes: Uint8Array): Promise<void>;
  /** A stored file, or null when it is not there. */
  read(key: string): Promise<Uint8Array | null>;
  /** Size of a stored file, or null when it is not there. */
  size(key: string): Promise<number | null>;
  /** Public URL of a stored key. Absolute paths (seed media under /seed) pass through. */
  publicUrl(key: string): string;
  /** Present only in local mode. */
  local?: LocalStorage;
}

const passThrough = (key: string) => key.startsWith("/") || /^https?:\/\//.test(key);

export function createStorage(env: BackendEnv): Storage {
  const r2 = r2Config(env);
  if (r2) {
    const client = createR2(r2);
    return {
      kind: "r2",
      presignPut: client.presignPut,
      put: client.put,
      size: client.size,
      read: client.read,
      publicUrl: (k) => (passThrough(k) ? k : client.publicUrl(k)),
    };
  }
  const local = createLocalStorage(env.UPLOAD_DIR, uploadSecret(env));
  return {
    kind: "local",
    presignPut: local.presignPut,
    put: (key, _mime, bytes) => local.write(key, bytes),
    size: local.size,
    read: local.read,
    publicUrl: (k) => (passThrough(k) ? k : local.publicUrl(k)),
    local,
  };
}
