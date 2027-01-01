import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { schema as s } from "../db";
import { createSystemAi } from "../modules/tryrun";
import { createTestApi, PNG, type TestApi } from "../test/api";

/** Content import for the data pipeline (/api/internal/import). */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function uploadAsCurator(bytes: Uint8Array = PNG, mime = "image/png") {
  const signed = await t.call("POST", "/internal/import/uploads", {
    body: { files: [{ fileName: "a.png", mime, size: bytes.length }] },
  });
  expect(signed.status).toBe(200);
  const f = signed.json.files[0];
  const put = await t.app.request(f.uploadUrl, { method: "PUT", body: bytes, headers: f.headers });
  expect(put.status).toBe(204);
  return f.key as string;
}

const item = (key: string, extra: Record<string, unknown> = {}) => {
  const promptText = "teal and pink diorama world --sref 3335957877 --s 200";
  return {
    source: {
      platform: "reddit",
      url: "https://www.reddit.com/r/midjourney/comments/1yctxyj/sref_teal_and_pink_diorama_world/",
      author: "Outside-Objective828",
      postedAt: "2026-12-04T09:25:00Z",
    },
    contentHash: sha(promptText),
    kind: "image",
    title: "Teal and pink diorama world",
    promptText,
    model: "Midjourney v8.2",
    params: { sref: "3335957877", stylize: 200 },
    tags: ["midjourney", "sref", "diorama"],
    skills: [{ name: "Midjourney sref", type: "tool" }],
    media: [
      {
        key,
        kind: "image",
        mime: "image/png",
        size: PNG.length,
        width: 1024,
        height: 1024,
        phash: "c3d1e0f0a1b2c3d4",
      },
    ],
    ...extra,
  };
};

describe("content import · skill authors", () => {
  it("keeps the GitHub owner as author and fills crawler facts", async () => {
    const promptText = "You review pull requests and list bugs by severity.";
    const r = await t.call("POST", "/internal/import/prompts", {
      body: {
        items: [
          {
            source: {
              platform: "github",
              url: "https://github.com/openclaw/openclaw/blob/main/skills/code-review/SKILL.md",
              author: "openclaw",
            },
            contentHash: sha(promptText),
            kind: "agent",
            title: "code-review",
            promptText,
            model: "Any LLM",
            skills: [
              {
                name: "code-review-gh",
                type: "skill_md",
                url: "https://github.com/openclaw/openclaw/blob/main/skills/code-review/SKILL.md",
                description: "Reads a diff and lists bugs by severity.",
                stars: 8400,
                license: "MIT",
              },
            ],
          },
        ],
      },
    });
    expect(r.status).toBe(200);
    const k = await t.get("/skills/code-review-gh");
    expect(k.json.skill).toMatchObject({
      description: "Reads a diff and lists bugs by severity.",
      author: { name: "openclaw", url: "https://github.com/openclaw" },
      source: { host: "github.com", repo: "openclaw/openclaw", stars: 8400, license: "MIT" },
    });
    const found = await t.get<{ items: { slug: string }[] }>("/skills?q=openclaw");
    expect(found.json.items.map((x) => x.slug)).toContain("code-review-gh");
  });
});

describe("content import · what a skill is for", () => {
  const url = "https://github.com/acme/skills/blob/main/diagram/SKILL.md";
  const item = (n: number, extra: Record<string, unknown> = {}) => {
    const promptText = `---\nname: diagram-${n}\ndescription: >-\n  Draw a flow chart\n  from notes.\n---\n\nAsk for the notes, then draw the chart.`;
    return {
      source: { platform: "github", url: `${url}?${n}`, author: "acme" },
      contentHash: sha(promptText),
      kind: "agent",
      title: `diagram ${n}`,
      promptText,
      model: "Claude",
      skills: [{ name: `diagram-${n}`, type: "skill_md", url: `${url}?${n}` }],
      ...extra,
    };
  };
  const add = async (i: unknown) =>
    (await t.call("POST", "/internal/import/prompts", { body: { items: [i] } })).json.results[0];

  it("shows the file's description until somebody writes a line", async () => {
    const r = await add(item(1));
    expect((await t.get(`/prompts/${r.slug}`)).json.purpose).toEqual({
      en: "Draw a flow chart from notes.",
    });
  });

  it("stores the lines the pipeline got from /check-prompts, on the skill as well", async () => {
    const purpose = { en: "Turn notes into a flow chart.", vi: "Biến ghi chú thành lưu đồ." };
    const r = await add(item(2, { check: { verdict: "valid", purpose } }));
    expect((await t.get(`/prompts/${r.slug}`)).json.purpose).toEqual(purpose);
    const { skill } = (await t.get("/skills/diagram-2")).json;
    expect(skill.purpose).toEqual(purpose);
    expect(skill.needs).toBe("chat");
  });
});

describe("content import · assistant search", () => {
  const agent = (name: string) => {
    const promptText = `You are ${name}. Build slide decks from an outline.`;
    const url = `https://github.com/acme/skills/blob/main/${name}/SKILL.md`;
    return {
      source: { platform: "github", url, author: "acme" },
      contentHash: sha(promptText),
      kind: "agent",
      title: name,
      promptText,
      model: "Claude",
      skills: [{ name, type: "skill_md", url }],
    };
  };
  const send = (name: string) =>
    t.call("POST", "/internal/import/prompts", { body: { items: [agent(name)] } });

  it("indexes the new prompt and its skill in the same request", async () => {
    const r = await send("deck-maker");
    expect(r.json.results[0]).toMatchObject({ result: "created", status: "published" });
    const [link] = await t.db
      .select()
      .from(s.promptSkills)
      .where(eq(s.promptSkills.promptId, r.json.results[0].id));
    const ids = (await t.db.select().from(s.embeddings)).map((e) => e.subjectId);
    expect(ids).toEqual(expect.arrayContaining([link!.promptId, link!.skillId]));
  });

  it("still imports when the embedding model fails, and leaves the prompt for the cron", async () => {
    const ai = createSystemAi(t.env);
    let down = true;
    const own = await createTestApi({
      ai: {
        ...ai,
        embed: {
          ...ai.embed,
          embed: (texts, as) =>
            down ? Promise.reject(new Error("model down")) : ai.embed.embed(texts, as),
        },
      },
    });
    const r = await own.call("POST", "/internal/import/prompts", {
      body: { items: [agent("deck-fixer")] },
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ created: 1, errors: 0 });
    const { id } = r.json.results[0];
    const find = () => own.db.select().from(s.embeddings).where(eq(s.embeddings.subjectId, id));
    expect(await find()).toHaveLength(0);
    down = false;
    await own.call("POST", "/internal/cron/embed");
    expect(await find()).toHaveLength(1);
  }, 30_000);
});

describe("content import", () => {
  it("creates the curator account and publishes with the source credited", async () => {
    const key = await uploadAsCurator();
    const res = await t.call("POST", "/internal/import/prompts", { body: { items: [item(key)] } });
    expect(res.status).toBe(200);
    expect(res.json.created).toBe(1);
    const r = res.json.results[0];
    expect(r).toMatchObject({ result: "created", status: "published" });

    const d = await t.get(`/prompts/${r.slug}`);
    expect(d.status).toBe(200);
    expect(d.json.author.handle).toBe("montakun_curator");
    expect(d.json.license).toBe("custom");
    expect(d.json.source).toEqual({
      platform: "reddit",
      url: item(key).source.url,
      author: "Outside-Objective828",
      postedAt: "2026-12-04T09:25:00.000Z",
    });
    expect(d.json.tags).toEqual(expect.arrayContaining(["midjourney", "sref"]));
    expect(d.json.skills.map((k: { name: string }) => k.name)).toEqual(["Midjourney sref"]);
    const [m] = await t.db.select().from(s.promptMedia).where(eq(s.promptMedia.promptId, r.id));
    expect(m!.phash).toBe("c3d1e0f0a1b2c3d4");
  });

  it("skips a post already imported, and the same prompt reposted elsewhere", async () => {
    const key = await uploadAsCurator();
    const again = await t.call("POST", "/internal/import/prompts", {
      body: { items: [item(key)] },
    });
    expect(again.json.results[0]).toMatchObject({ result: "duplicate", reason: "url" });

    const repost = item(key, {
      source: { platform: "tiktok", url: "https://www.tiktok.com/@x/video/1" },
    });
    const res = await t.call("POST", "/internal/import/prompts", { body: { items: [repost] } });
    expect(res.json.results[0]).toMatchObject({ result: "duplicate", reason: "content" });

    const check = await t.call("POST", "/internal/import/check", {
      body: {
        items: [
          { sourceUrl: item(key).source.url },
          { sourceUrl: "https://www.reddit.com/r/x/comments/new/", contentHash: sha("fresh") },
        ],
      },
    });
    expect(check.json.known).toEqual([{ sourceUrl: item(key).source.url, reason: "url" }]);
  });

  it("refuses files the curator did not upload", async () => {
    const signed = await t.call("POST", "/uploads", {
      as: "quanghuy",
      body: { fileName: "a.png", mime: "image/png", size: PNG.length, purpose: "prompt-media" },
    });
    const res = await t.call("POST", "/internal/import/prompts", {
      body: {
        items: [
          item(signed.json.key, {
            contentHash: sha("other"),
            source: { platform: "reddit", url: "https://www.reddit.com/r/a/comments/b/" },
          }),
        ],
      },
    });
    expect(res.json.results[0]).toMatchObject({ result: "error" });
  });

  it("can leave an item in the moderation queue", async () => {
    const key = await uploadAsCurator();
    const res = await t.call("POST", "/internal/import/prompts", {
      body: {
        items: [
          item(key, {
            status: "pending_review",
            contentHash: sha("queued"),
            source: { platform: "facebook", url: "https://www.facebook.com/reel/123" },
          }),
        ],
      },
    });
    expect(res.json.results[0]).toMatchObject({ result: "created", status: "pending_review" });
    const d = await t.get(`/prompts/${res.json.results[0].slug}`);
    expect(d.status).toBe(404);
  });

  it("imports text-only agent prompts, but not image prompts without a file", async () => {
    const text = "You are a careful editor. Keep every fact.";
    const agent = {
      ...item("unused", {
        kind: "agent",
        model: "Any LLM",
        promptText: text,
        contentHash: sha(text),
        source: {
          platform: "reddit",
          url: "https://www.reddit.com/r/PromptEngineering/comments/t1/",
        },
      }),
      media: [],
      params: {},
    };
    const ok = await t.call("POST", "/internal/import/prompts", { body: { items: [agent] } });
    expect(ok.json.results[0]).toMatchObject({ result: "created", status: "published" });

    const image = { ...agent, kind: "image", contentHash: sha("img") };
    const bad = await t.call("POST", "/internal/import/prompts", { body: { items: [image] } });
    expect(bad.status).toBe(400);
  });

  it("sends prompts the system check calls invalid to the review queue, with its reasons", async () => {
    const text = "results very satisfying";
    const junk = {
      ...item("unused", {
        kind: "agent",
        model: "Any LLM",
        title: "Using frontier models to train local models",
        promptText: text,
        contentHash: sha(text),
        source: { platform: "reddit", url: "https://www.reddit.com/r/ai/comments/junk1/" },
      }),
      media: [],
      params: {},
    };
    const r = await t.call("POST", "/internal/import/prompts", { body: { items: [junk] } });
    expect(r.json.results[0]).toMatchObject({
      result: "created",
      status: "pending_review",
      check: { verdict: "invalid" },
    });
    const [v] = await t.db
      .select()
      .from(s.promptVerifications)
      .where(eq(s.promptVerifications.promptId, r.json.results[0].id));
    expect(v).toMatchObject({ verdict: "invalid" });
    expect(v!.reasons.length).toBeGreaterThan(0);
  });

  it("holds what the system check could not judge, until the job asks again", async () => {
    let failing = true;
    const mock = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
    const own = await createTestApi({
      ai: {
        ...mock,
        verifier: {
          model: "x",
          verify: (i) => (failing ? Promise.reject(new Error("no JSON")) : mock.verifier.verify(i)),
        },
      },
    });
    const text = "You are a careful editor. Keep every fact and shorten the text by half.";
    const agent = (n: string, extra: object = {}) => ({
      ...item("unused", {
        kind: "agent",
        model: "Any LLM",
        promptText: `${text} ${n}`,
        contentHash: sha(text + n),
        source: { platform: "reddit", url: `https://www.reddit.com/r/ai/comments/${n}/` },
        ...extra,
      }),
      media: [],
      params: {},
    });
    const r = await own.call("POST", "/internal/import/prompts", {
      body: { items: [agent("e1"), agent("e2", { status: "pending_review" })] },
    });
    expect(r.json.results.map((x: { status: string }) => x.status)).toEqual([
      "pending_review",
      "pending_review",
    ]);
    // Judged by /check-prompts just before: not asked again.
    const judged = await own.call("POST", "/internal/import/prompts", {
      body: { items: [agent("e3", { check: { verdict: "valid", reasons: ["ok"] } })] },
    });
    expect(judged.json.results[0].status).toBe("published");
    failing = false;
    own.advance(3_600_000);
    for (let i = 0; i < 5; i++) await own.call("POST", "/internal/cron/recheck-prompts");
    const status = async (i: number) =>
      (await own.db.select().from(s.prompts).where(eq(s.prompts.id, r.json.results[i].id)))[0]!
        .status;
    expect(await status(0)).toBe("published");
    // The pipeline asked for a person to look at this one.
    expect(await status(1)).toBe("pending_review");
  }, 60_000);

  it("spot-checks prompts with the system models without saving them", async () => {
    const before = (await t.db.select({ id: s.prompts.id }).from(s.prompts)).length;
    const r = await t.call("POST", "/internal/import/check-prompts", {
      body: {
        items: [
          {
            ref: "a",
            kind: "image",
            model: "FLUX",
            title: "Fox",
            promptText: "a red fox in fresh snow, morning light",
            generate: true,
          },
          { ref: "b", kind: "agent", model: "Any LLM", title: "x", promptText: "very satisfying" },
        ],
      },
    });
    expect(r.status).toBe(200);
    const [a, b] = r.json.results;
    expect(a).toMatchObject({ ref: "a", verdict: "valid" });
    expect(a.image.url).toMatch(/\.svg$/);
    expect(b).toMatchObject({ ref: "b", verdict: "invalid" });
    expect(b.image).toBeUndefined();
    expect((await t.db.select({ id: s.prompts.id }).from(s.prompts)).length).toBe(before);
  });

  it("swaps the preview picture of a video prompt for the real video", async () => {
    const url = "https://www.reddit.com/r/aivideo/comments/vid1/";
    const text = "Slow dolly shot over a misty rice terrace at sunrise, 24 fps, cinematic";
    const made = await t.call("POST", "/internal/import/prompts", {
      body: {
        items: [
          item(await uploadAsCurator(), {
            kind: "video",
            model: "Veo 3",
            promptText: text,
            contentHash: sha(text),
            source: { platform: "reddit", url },
          }),
        ],
      },
    });
    const { slug } = made.json.results[0];
    const missing = async () =>
      (await t.get("/internal/import/missing-videos")).json.items.map(
        (i: { sourceUrl: string }) => i.sourceUrl,
      );
    expect(await missing()).toContain(url);

    const mp4 = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypmp42"), ...Array(12).fill(0)]);
    const video = {
      key: await uploadAsCurator(mp4, "video/mp4"),
      kind: "video",
      mime: "video/mp4",
      size: mp4.length,
      width: 1280,
      height: 720,
      durationS: 6,
      posterKey: await uploadAsCurator(),
    };
    const r = await t.call("POST", "/internal/import/media", {
      body: { sourceUrl: url, media: [video] },
    });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe("published");
    const shown = (await t.get(`/prompts/${slug}`)).json.media;
    expect(shown.kind).toBe("video");
    expect(await missing()).not.toContain(url);

    const unknown = await t.call("POST", "/internal/import/media", {
      body: { sourceUrl: "https://www.reddit.com/r/x/comments/none/", media: [video] },
    });
    expect(unknown.status).toBe(404);
  });

  it("needs IMPORT_TOKEN when one is set", async () => {
    const locked = await createTestApi({ env: { IMPORT_TOKEN: "x".repeat(32) } });
    const body = { items: [{ sourceUrl: "https://www.reddit.com/r/a/comments/b/" }] };
    expect((await locked.call("POST", "/internal/import/check", { body })).status).toBe(401);
    const ok = await locked.call("POST", "/internal/import/check", {
      body,
      headers: { authorization: `Bearer ${"x".repeat(32)}` },
    });
    expect(ok.status).toBe(200);
  }, 60_000);
});
