import { describe, expect, it } from "vitest";
import { checkUpload, objectKey, r2ConfigFromEnv } from "./index";

describe("upload limits", () => {
  it("enforces mime and size per kind", () => {
    expect(checkUpload("image", "image/png", 1_000)).toEqual({ ok: true });
    expect(checkUpload("image", "image/svg+xml", 1_000)).toEqual({
      ok: false,
      code: "MIME_NOT_ALLOWED",
    });
    expect(checkUpload("image", "image/png", 21 * 1024 * 1024)).toEqual({
      ok: false,
      code: "FILE_TOO_LARGE",
    });
  });
  it("scopes keys to the owner and keeps a safe extension", () => {
    expect(objectKey("u1", "a1", "Ảnh đẹp.PNG")).toBe("u/u1/a1.png");
    expect(objectKey("u1", "a1", "noext")).toBe("u/u1/a1.bin");
  });
  it("stays in mock mode without credentials", () => {
    expect(r2ConfigFromEnv({})).toBeNull();
  });
});
