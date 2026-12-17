import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { createTestApi, type TestApi } from "../test/api";

/** Publish with the real ONNX NSFW model switched on (MEDIA_SCAN=onnx). */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi({ env: { MEDIA_SCAN: "onnx" } });
}, 60_000);

async function upload(as: string, bytes: Uint8Array, mime: string) {
  const signed = await t.call("POST", "/uploads", {
    as,
    body: { fileName: "result.jpg", mime, size: bytes.length, purpose: "prompt-media" },
  });
  expect(signed.status).toBe(200);
  const put = await t.app.request(signed.json.uploadUrl, {
    method: "PUT",
    body: bytes,
    headers: signed.json.headers,
  });
  expect(put.status).toBe(204);
  return {
    key: signed.json.key as string,
    kind: "image" as const,
    mime,
    size: bytes.length,
    width: 640,
    height: 480,
  };
}

const post = (media: unknown[]) => ({
  kind: "image",
  title: "Đồng cỏ dưới trời xanh",
  promptText: "wide green meadow under a clear blue sky, soft morning sun, 35mm photo",
  model: "flux 1.1 pro",
  lang: "en",
  tags: ["landscape"],
  media,
  publish: true,
});

describe("NSFW scan at publish time", () => {
  it("publishes a safe image after the model checks it", { timeout: 30_000 }, async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="300" fill="#7fb3e6"/><rect y="300" width="640" height="180" fill="#4f8a3a"/></svg>`;
    const jpg = new Uint8Array(await sharp(Buffer.from(svg)).jpeg().toBuffer());
    const m = await upload("quanghuy", jpg, "image/jpeg");
    const res = await t.call("POST", "/prompts", { as: "quanghuy", body: post([m]) });
    expect(res.status).toBe(201);
    expect(res.json.status).toBe("published");
  });
  it("sends a post to review when its file cannot be decoded", { timeout: 30_000 }, async () => {
    // right magic bytes, broken body: passes the upload sniff, fails the decoder
    const broken = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 1, 2, 3, 4,
    ]);
    const m = await upload("quanghuy", broken, "image/jpeg");
    const res = await t.call("POST", "/prompts", { as: "quanghuy", body: post([m]) });
    expect(res.status).toBe(201);
    expect(res.json.status).toBe("pending_review");
  });
});
