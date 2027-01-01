import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { ApiError, type AppEnv } from "../../http/types";

/** samples/, looked up like supabase/ (src/db/migrate.ts). */
function samplesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), "samples"),
    resolve(here, "../../../samples"),
    resolve(here, "../samples"),
  ];
  const found = candidates.find((d) => existsSync(d));
  if (!found) throw new Error(`samples not found (looked in ${candidates.join(", ")})`);
  return found;
}

const SAMPLE_URL_RE = /^\/api\/samples\/(mock-(?:9x16|16x9)-[58]s\.mp4)$/;

/** Bytes of a clip the mock provider points at, or null when the URL is not one of them. */
export async function readSample(url: string): Promise<Uint8Array | null> {
  const file = SAMPLE_URL_RE.exec(url)?.[1];
  return file ? readFile(join(samplesDir(), file)) : null;
}

/** GET /api/samples/<file>: the mock clips, reachable from both frontends through /api. */
export const sampleRoutes = new Hono<AppEnv>().get("/:file", async (c) => {
  const bytes = await readSample(c.req.path);
  if (!bytes) throw new ApiError(404, "NOT_FOUND", "No such sample");
  return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": "video/mp4",
    "Content-Length": String(bytes.length),
    "Cache-Control": "public, max-age=86400",
  });
});
