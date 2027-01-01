import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { OBJECT_KEY_RE } from "./limits";

/**
 * Local disk storage when R2 is not configured (dev, Docker demo). Upload URLs are
 * HMAC-signed and short-lived; files are served back by GET /api/uploads/local/<key>.
 */
export function createLocalStorage(dir: string, secret: string, now: () => number = Date.now) {
  const root = resolve(dir);
  const sign = (key: string, exp: number, mime: string, size: number) =>
    createHmac("sha256", secret).update(`${key}\n${exp}\n${mime}\n${size}`).digest("base64url");
  const pathOf = (key: string) => {
    if (!OBJECT_KEY_RE.test(key)) throw new Error("bad key");
    const p = resolve(root, key);
    if (!p.startsWith(root + sep)) throw new Error("bad key");
    return p;
  };
  return {
    async presignPut(key: string, mime: string, size: number) {
      const expiresIn = 600;
      const exp = Math.floor(now() / 1000) + expiresIn;
      const qs = new URLSearchParams({ exp: String(exp), sig: sign(key, exp, mime, size) });
      return {
        uploadUrl: `/api/uploads/local/${key}?${qs}`,
        headers: { "Content-Type": mime },
        expiresIn,
      };
    },
    verify(
      key: string,
      exp: string | undefined,
      sig: string | undefined,
      mime: string,
      size: number,
    ) {
      const e = Number(exp);
      if (!sig || !Number.isInteger(e) || e < Math.floor(now() / 1000)) return false;
      const want = Buffer.from(sign(key, e, mime, size));
      const got = Buffer.from(sig);
      return want.length === got.length && timingSafeEqual(want, got);
    },
    async write(key: string, bytes: Uint8Array) {
      const p = pathOf(key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, bytes);
    },
    async read(key: string): Promise<Uint8Array | null> {
      try {
        return await readFile(pathOf(key));
      } catch {
        return null;
      }
    },
    async size(key: string): Promise<number | null> {
      try {
        return (await stat(pathOf(key))).size;
      } catch {
        return null;
      }
    },
    publicUrl: (key: string) => `/api/uploads/local/${key}`,
  };
}
export type LocalStorage = ReturnType<typeof createLocalStorage>;
