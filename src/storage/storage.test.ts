import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backendEnv } from "../env";
import {
  checkUpload,
  checkUploadFor,
  createLocalStorage,
  createStorage,
  objectKey,
  sniffMatches,
} from "./index";

const U = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";

describe("upload limits", () => {
  it("enforces mime and size per kind", () => {
    expect(checkUpload("image", "image/png", 1_000)).toMatchObject({ ok: true });
    expect(checkUpload("image", "image/svg+xml", 1_000)).toEqual({
      ok: false,
      code: "MIME_NOT_ALLOWED",
    });
    expect(checkUpload("image", "image/png", 21 * 1024 * 1024)).toMatchObject({
      ok: false,
      code: "FILE_TOO_LARGE",
    });
  });
  it("has smaller limits for avatars and covers", () => {
    expect(checkUploadFor("avatar", "image/png", 3 * 1024 * 1024)).toMatchObject({ ok: false });
    expect(checkUploadFor("cover", "image/png", 3 * 1024 * 1024)).toMatchObject({ ok: true });
    expect(checkUploadFor("prompt-media", "video/mp4", 90 * 1024 * 1024)).toMatchObject({
      ok: true,
      kind: "video",
    });
  });
  it("scopes keys to the owner and derives the extension from the type", () => {
    expect(objectKey("u1", "a1", "Ảnh đẹp.PNG")).toBe("u/u1/a1.png");
    expect(objectKey("u1", "a1", "photo.png", "image/jpeg")).toBe("u/u1/a1.jpg");
    expect(objectKey("u1", "a1", "noext")).toBe("u/u1/a1.bin");
  });
  it("sniffs magic bytes", () => {
    expect(sniffMatches("image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0]))).toBe(true);
    expect(sniffMatches("image/png", new TextEncoder().encode("<svg onload=alert(1)>"))).toBe(
      false,
    );
  });
});

describe("storage", () => {
  it("uses local disk without R2 credentials and passes seed paths through", () => {
    const s = createStorage(backendEnv({}));
    expect(s.kind).toBe("local");
    expect(s.publicUrl("/seed/pho.jpg")).toBe("/seed/pho.jpg");
    expect(s.publicUrl(`u/${U}/${A}.png`)).toBe(`/api/uploads/local/u/${U}/${A}.png`);
  });
  it("signs short-lived local upload URLs and refuses tampering", async () => {
    let t = 1_000_000_000_000;
    const local = createLocalStorage(mkdtempSync(join(tmpdir(), "mtk-")), "s3cret", () => t);
    const key = `u/${U}/${A}.png`;
    const { uploadUrl } = await local.presignPut(key, "image/png", 10);
    const q = new URL(uploadUrl, "http://x").searchParams;
    expect(local.verify(key, q.get("exp")!, q.get("sig")!, "image/png", 10)).toBe(true);
    expect(local.verify(key, q.get("exp")!, q.get("sig")!, "image/png", 11)).toBe(false);
    t += 601_000;
    expect(local.verify(key, q.get("exp")!, q.get("sig")!, "image/png", 10)).toBe(false);
    await local.write(key, new Uint8Array([1, 2]));
    expect(await local.read(key)).toEqual(Buffer.from([1, 2]));
    await expect(local.write("../../etc/passwd", new Uint8Array())).rejects.toThrow();
  });
});
