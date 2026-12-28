import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { turnstileVerifier } from "./turnstile";
import { createTestApi, PNG, type TestApi } from "../test/api";

/** Uploads and the post flow (UC-PR-02). */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

async function upload(as: string, mime = "image/png", bytes: Uint8Array = PNG) {
  const signed = await t.call("POST", "/uploads", {
    as,
    body: { fileName: "result.png", mime, size: bytes.length, purpose: "prompt-media" },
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
    width: 800,
    height: 1000,
  };
}

const ticket = (media: unknown[], extra: Record<string, unknown> = {}) => ({
  kind: "image",
  title: "Phố cổ Hội An mưa đêm",
  promptText: "rainy night in Hội An old town, lanterns reflected in puddles, 35mm",
  model: "flux 1.1 pro",
  lang: "en",
  params: { aspect: "4:5", steps: 30 },
  seed: 42,
  tags: ["Vietnam", "night", "rain"],
  media,
  publish: true,
  ...extra,
});

describe("uploads", () => {
  it("checks limits before signing anything", async () => {
    const req = (body: object) => t.call("POST", "/uploads", { as: "quanghuy", body });
    expect(
      (await req({ fileName: "a.svg", mime: "image/svg+xml", size: 10, purpose: "prompt-media" }))
        .status,
    ).toBe(400);
    const big = await req({
      fileName: "a.png",
      mime: "image/png",
      size: 21 * 1024 * 1024,
      purpose: "prompt-media",
    });
    expect(big.status).toBe(413);
    expect(big.json.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(
      (
        await req({
          fileName: "a.png",
          mime: "image/png",
          size: 3 * 1024 * 1024,
          purpose: "avatar",
        })
      ).status,
    ).toBe(413);
    expect(
      (
        await req({
          fileName: "v.mp4",
          mime: "video/mp4",
          size: 99 * 1024 * 1024,
          purpose: "prompt-media",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await t.call("POST", "/uploads", {
          body: { fileName: "a.png", mime: "image/png", size: 10, purpose: "avatar" },
        })
      ).status,
    ).toBe(401);
  });

  it("stores the bytes behind a signed URL and serves them with the stored type", async () => {
    const m = await upload("quanghuy");
    const res = await t.app.request(`/api/uploads/local/${m.key}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it("refuses tampered links, wrong sizes and bytes that are not the declared type", async () => {
    const signed = await t.call("POST", "/uploads", {
      as: "quanghuy",
      body: { fileName: "x.png", mime: "image/png", size: PNG.length, purpose: "prompt-media" },
    });
    const url = signed.json.uploadUrl as string;
    const bad = url.replace(/sig=[^&]+/, "sig=AAAA");
    expect((await t.app.request(bad, { method: "PUT", body: PNG })).status).toBe(403);
    expect((await t.app.request(url, { method: "PUT", body: PNG.slice(0, 8) })).status).toBe(400);
    const html = new TextEncoder().encode("<script>alert(1)</script>").slice(0, PNG.length);
    expect((await t.app.request(url, { method: "PUT", body: html })).status).toBe(400);
    expect((await t.app.request(`/api/uploads/local/${signed.json.key}`)).status).toBe(404);
  });
});

describe("upload hardening", () => {
  const sign = async (size: number) =>
    (
      await t.call("POST", "/uploads", {
        as: "quanghuy",
        body: { fileName: "x.png", mime: "image/png", size, purpose: "prompt-media" },
      })
    ).json as { key: string; uploadUrl: string };

  it("writes a signed key once: replaying the link cannot replace the file", async () => {
    const first = await sign(PNG.length);
    expect((await t.app.request(first.uploadUrl, { method: "PUT", body: PNG })).status).toBe(204);
    // The link is still within its 10 minutes, but its key already holds a file.
    const replay = await t.app.request(first.uploadUrl, { method: "PUT", body: PNG });
    expect(replay.status).toBe(409);
    expect((await t.app.request(`/api/uploads/local/${first.key}`)).status).toBe(200);
  });

  it("stops reading a chunked body at the signed size", async () => {
    const signed = await sign(PNG.length);
    const stream = new ReadableStream<Uint8Array>({
      start(ctl) {
        ctl.enqueue(PNG);
        ctl.enqueue(new Uint8Array(1024 * 1024));
        ctl.close();
      },
    });
    const res = await t.app.request(signed.uploadUrl, {
      method: "PUT",
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  it("answers 404, not 500, for a malformed file path", async () => {
    expect((await t.app.request("/api/uploads/local/u/%E0%A4%A")).status).toBe(404);
  });

  it("refuses JSON bodies over 1 MB", async () => {
    const r = await t.call("POST", "/prompts", {
      as: "quanghuy",
      body: { kind: "image", title: "x".repeat(1024 * 1024 + 1) },
    });
    expect(r.status).toBe(413);
    expect(r.json.error.code).toBe("PAYLOAD_TOO_LARGE");
  });
});

describe("posting", () => {
  it("saves a draft with only a title and kind, without media or the daily count", async () => {
    const r = await t.call("POST", "/prompts", {
      as: "lananh",
      body: { kind: "image", title: "Half an idea" },
    });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ status: "draft", serial: 485, slug: "half-an-idea-485" });
    // Publishing it needs the rest of the ticket.
    const pub = await t.call("PATCH", `/prompts/${r.json.id}`, {
      as: "lananh",
      body: { publish: true },
    });
    expect(pub.status).toBe(400);
    expect(pub.json.error.details.missing).toEqual(["promptText", "model", "media"]);
  });

  it("publishes an agent prompt without media; the card shows the start of the prompt", async () => {
    // The test clock is fixed: step it so this post, and the next test's, sort first in the feed.
    t.advance(1000);
    const image = await t.call("POST", "/prompts", {
      as: "lananh",
      body: ticket([], { title: "No picture", promptText: "a red fox" }),
    });
    expect(image.status).toBe(400);
    expect(image.json.error.details.missing).toEqual(["media"]);

    const r = await t.call("POST", "/prompts", {
      as: "lananh",
      body: ticket([], {
        kind: "agent",
        model: "Claude",
        title: "Careful editor",
        promptText: "You are a careful editor. Rewrite my text in plain words and keep every fact.",
        params: {},
      }),
    });
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("published");
    const card = (await t.get("/prompts?limit=1")).json.items[0];
    expect(card.id).toBe(r.json.id);
    expect(card.media.src).toBe("");
    expect(card.excerpt).toMatch(/^You are a careful editor/);
    // Cards with a picture do not carry the excerpt.
    const withMedia = (await t.get("/prompts?limit=10")).json.items.find(
      (c: { media: { src: string } }) => c.media.src,
    );
    expect(withMedia.excerpt).toBeUndefined();
    t.advance(1000);
  });

  it("publishes a clean ticket and shows it at the top of the feed", async () => {
    const media = [await upload("quanghuy")];
    const r = await t.call("POST", "/prompts", { as: "quanghuy", body: ticket(media) });
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("published");
    const feed = await t.get("/prompts?limit=1");
    expect(feed.json.items[0].id).toBe(r.json.id);
    const d = await t.get(`/prompts/${r.json.slug}`);
    expect(d.json).toMatchObject({
      seed: 42,
      params: { aspect: "4:5", steps: 30 },
      tags: ["night", "rain", "vietnam"],
    });
    expect(d.json.media.src).toBe(`/api/uploads/local/${media[0]!.key}`);
    // Tags are searchable at once.
    expect((await t.get("/prompts?q=rain")).json.items[0].id).toBe(r.json.id);
  });

  it("refuses media that is not the viewer's upload, or does not match it", async () => {
    const theirs = await upload("khanhvy");
    expect(
      (await t.call("POST", "/prompts", { as: "quanghuy", body: ticket([theirs]) })).status,
    ).toBe(400);
    const mine = await upload("quanghuy");
    expect(
      (await t.call("POST", "/prompts", { as: "quanghuy", body: ticket([{ ...mine, size: 999 }]) }))
        .status,
    ).toBe(400);
    expect(
      (
        await t.call("POST", "/prompts", {
          as: "quanghuy",
          body: ticket([{ ...mine, kind: "video", durationS: 61 }]),
        })
      ).status,
    ).toBe(400);
    expect((await t.call("POST", "/prompts", { as: "quanghuy", body: ticket([]) })).status).toBe(
      400,
    );
    expect(
      (
        await t.call("POST", "/prompts", {
          as: "quanghuy",
          body: ticket([mine], { promptText: "x".repeat(20_001) }),
        })
      ).status,
    ).toBe(400);
  });

  it("sends flagged prompts to review instead of the feed", async () => {
    const media = [await upload("khanhvy")];
    const r = await t.call("POST", "/prompts", {
      as: "khanhvy",
      body: ticket(media, {
        title: "Celebrity face swap",
        promptText: "deepfake of a famous singer",
      }),
    });
    expect(r.json.status).toBe("pending_review");
    expect((await t.get(`/prompts/${r.json.slug}`)).status).toBe(404);
    const queue = await t.get("/admin/queue?type=flagged", "admin");
    expect(queue.json.items.map((i: { prompt: { id: string } }) => i.prompt.id)).toContain(
      r.json.id,
    );
  });

  it("edits, publishes a draft, counts copies and soft-deletes", async () => {
    const media = [await upload("thuha")];
    const draft = await t.call("POST", "/prompts", {
      as: "thuha",
      body: ticket(media, { publish: false }),
    });
    expect(draft.json.status).toBe("draft");
    expect(
      (
        await t.call("PATCH", `/prompts/${draft.json.id}`, {
          as: "quanghuy",
          body: { title: "Mine now" },
        })
      ).status,
    ).toBe(403);
    const pub = await t.call("PATCH", `/prompts/${draft.json.id}`, {
      as: "thuha",
      body: { title: "Hội An after rain", publish: true },
    });
    expect(pub.status).toBe(200);
    expect(pub.json).toMatchObject({ title: "Hội An after rain", status: "published" });
    expect(
      (await t.call("POST", `/prompts/${draft.json.id}/copy`, { body: { translated: false } }))
        .status,
    ).toBe(204);
    expect((await t.get(`/prompts/${draft.json.slug}`)).json.copyCount).toBe(1);
    expect((await t.call("DELETE", `/prompts/${draft.json.id}`, { as: "quanghuy" })).status).toBe(
      403,
    );
    expect((await t.call("DELETE", `/prompts/${draft.json.id}`, { as: "thuha" })).status).toBe(204);
    expect((await t.get(`/prompts/${draft.json.slug}`, "thuha")).status).toBe(404);
    expect((await t.call("POST", `/prompts/${draft.json.id}/copy`)).status).toBe(404);
  });

  it("creates a skill inline and as its own entity", async () => {
    const media = [await upload("tuankiet")];
    const r = await t.call("POST", "/prompts", {
      as: "tuankiet",
      body: ticket(media, {
        newSkill: { name: "Rainy night LoRA", type: "lora", description: "wet streets" },
      }),
    });
    const d = await t.get(`/prompts/${r.json.slug}`);
    expect(d.json.skills).toEqual([
      expect.objectContaining({ slug: "rainy-night-lora", type: "lora" }),
    ]);
    const sk = await t.call("POST", "/skills", {
      as: "tuankiet",
      body: { name: "Rainy night LoRA", type: "other", description: "" },
    });
    expect(sk.status).toBe(201);
    expect(sk.json).toMatchObject({ slug: "rainy-night-lora-2", type: "other" });
  });

  it("allows 20 published posts per Vietnam day, then 429 daily_post_limit", async () => {
    const author = await t.db.execute(sql`select id from profiles where handle = 'giabao'`);
    const id = ((author as unknown as { rows?: { id: string }[] }).rows ??
      (author as unknown as { id: string }[]))[0]!.id;
    // 20 tickets already submitted today (Hà Nội time).
    await t.db.insert(s.prompts).values(
      Array.from({ length: 20 }, (_, i) => ({
        slug: `bulk-${i}`,
        authorId: id,
        kind: "image" as const,
        title: `Bulk ${i}`,
        promptText: "x",
        lang: "en" as const,
        model: "m",
        status: "published" as const,
        submittedAt: new Date(t.now().getTime() - i * 60_000),
        publishedAt: t.now(),
      })),
    );
    const media = [await upload("giabao")];
    // Drafts still work.
    expect(
      (await t.call("POST", "/prompts", { as: "giabao", body: ticket(media, { publish: false }) }))
        .status,
    ).toBe(201);
    const r = await t.call("POST", "/prompts", { as: "giabao", body: ticket(media) });
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe("RATE_LIMITED");
    expect(r.json.error.details).toEqual({ reason: "daily_post_limit", limit: 20 });
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    // The next Vietnam day starts at 17:00 UTC.
    t.advance(9 * 3_600_000);
    expect((await t.call("POST", "/prompts", { as: "giabao", body: ticket(media) })).status).toBe(
      201,
    );
  });
});

describe("resuming a draft", () => {
  it("returns storage keys in mediaAll and accepts them back on PATCH without a new upload", async () => {
    const m = await upload("hoangnam");
    const draft = await t.call("POST", "/prompts", {
      as: "hoangnam",
      body: ticket([m], { publish: false }),
    });
    const d = await t.get(`/prompts/${draft.json.slug}`, "hoangnam");
    const item = d.json.mediaAll[0];
    expect(item).toMatchObject({ key: m.key, mime: "image/png", size: m.size, width: 800 });
    const resend = d.json.mediaAll.map(
      (x: {
        key: string;
        kind: string;
        mime: string;
        size: number;
        width: number;
        height: number;
      }) => ({
        key: x.key,
        kind: x.kind,
        mime: x.mime,
        size: x.size,
        width: x.width,
        height: x.height,
      }),
    );
    const extra = await upload("hoangnam");
    const pub = await t.call("PATCH", `/prompts/${draft.json.id}`, {
      as: "hoangnam",
      body: { media: [...resend, extra], publish: true },
    });
    expect(pub.status).toBe(200);
    expect(pub.json.status).toBe("published");
    expect(pub.json.mediaAll.map((x: { key: string }) => x.key)).toEqual([m.key, extra.key]);
    // A key that is neither attached nor the author's own upload is still refused.
    const theirs = await upload("vanloc");
    const bad = await t.call("PATCH", `/prompts/${draft.json.id}`, {
      as: "hoangnam",
      body: { media: [...resend, theirs] },
    });
    expect(bad.status).toBe(400);
    // Wrong type for a kept key is refused too.
    const wrong = await t.call("PATCH", `/prompts/${draft.json.id}`, {
      as: "hoangnam",
      body: { media: [{ ...resend[0], mime: "image/jpeg" }] },
    });
    expect(wrong.status).toBe(400);
  });

  it("keeps seed media (no upload row, no size) when the author resends it", async () => {
    const mine = await t.get("/me/prompts?status=pending_review", "minhthu");
    const d = await t.get(`/prompts/${mine.json.items[0].slug}`, "minhthu");
    const [kept] = d.json.mediaAll;
    expect(kept).toMatchObject({ key: "/seed/terraces.jpg", mime: "image/jpeg" });
    expect(kept).not.toHaveProperty("size");
    const r = await t.call("PATCH", `/prompts/${d.json.id}`, {
      as: "minhthu",
      body: {
        media: [{ key: kept.key, kind: kept.kind, mime: kept.mime, width: 720, height: 900 }],
      },
    });
    expect(r.status).toBe(200);
    expect(r.json.mediaAll[0]).toMatchObject({ key: "/seed/terraces.jpg", height: 900 });
  });
});

describe("Turnstile", () => {
  it("requires a valid token for posting, commenting and reporting when a secret is set", async () => {
    const fake = (async (_url: string, init: { body: URLSearchParams }) =>
      new Response(
        JSON.stringify({ success: init.body.get("response") === "good" }),
      )) as unknown as typeof fetch;
    const api = await createTestApi({ turnstile: turnstileVerifier("secret", fake) });
    const id = "00000000-0000-4000-8000-000000000476";
    const noToken = await api.call("POST", `/prompts/${id}/comments`, {
      as: "quanghuy",
      body: { body: "hi" },
    });
    expect(noToken.status).toBe(403);
    expect(noToken.json.error.details.reason).toBe("turnstile");
    expect(
      (
        await api.call("POST", `/prompts/${id}/comments`, {
          as: "quanghuy",
          body: { body: "hi", turnstileToken: "bad" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api.call("POST", `/prompts/${id}/comments`, {
          as: "quanghuy",
          body: { body: "hi", turnstileToken: "good" },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api.call("POST", `/prompts/${id}/report`, {
          as: "quanghuy",
          body: { reason: "spam" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await api.call("POST", "/prompts", { as: "quanghuy", body: { kind: "image", title: "x" } }))
        .status,
    ).toBe(403);
  }, 30_000);
});

describe("post flow · what it takes to use it", () => {
  const post = async (as: string, extra: Record<string, unknown>) => {
    const r = await t.call("POST", "/prompts", {
      as,
      body: ticket([], { kind: "agent", title: "Needs", model: "Claude", ...extra }),
    });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json as { id: string; slug: string };
  };
  const needsOf = async (slug: string, as?: string) =>
    (await t.call("GET", `/prompts/${slug}`, { as })).json.needs;
  const plain = "Rewrite the text I paste as a polite payment reminder.";

  it("guesses it when a post goes live, and again when the text changes", async () => {
    const p = await post("quanghuy", { promptText: plain });
    expect(await needsOf(p.slug)).toBe("chat");
    const patch = (body: unknown) => t.call("PATCH", `/prompts/${p.id}`, { as: "quanghuy", body });
    expect((await patch({ promptText: `${plain}\nGet an API key at exa.ai.` })).json.needs).toBe(
      "key",
    );
    expect((await patch({ needs: "tool" })).json.needs).toBe("tool");
    expect((await patch({ title: "Needs, renamed" })).json.needs).toBe("tool");
    expect((await patch({ needs: null })).json.needs).toBe("key");
  });

  it("keeps the author's choice, and leaves a draft open until it is published", async () => {
    const chosen = await post("quanghuy", { promptText: plain, needs: "key" });
    expect(await needsOf(chosen.slug)).toBe("key");
    const draft = await post("quanghuy", { promptText: plain, publish: false });
    expect(await needsOf(draft.slug, "quanghuy")).toBeUndefined();
    await t.call("PATCH", `/prompts/${draft.id}`, { as: "quanghuy", body: { publish: true } });
    expect(await needsOf(draft.slug)).toBe("chat");
  });

  it("refuses other values", async () => {
    const r = await t.call("POST", "/prompts", {
      as: "quanghuy",
      body: ticket([], { kind: "agent", needs: "unknown" }),
    });
    expect(r.status).toBe(400);
  });

  it("fills in older posts with the cron job, once", async () => {
    const p = await post("quanghuy", { promptText: plain });
    await t.db.update(s.prompts).set({ needs: null }).where(eq(s.prompts.id, p.id));
    const fill = async () =>
      (await t.call("POST", "/internal/cron/fill-needs")).json.processed as number;
    expect(await fill()).toBeGreaterThan(0);
    expect(await needsOf(p.slug)).toBe("chat");
    expect(await fill()).toBe(0);
  });
});
