import { beforeAll, describe, expect, it } from "vitest";
import { allKeys, createTestApi, type TestApi } from "../test/api";

/** Public reads: feed, search, detail, skills, profiles, leaderboard (PGlite + seed). */
let t: TestApi;
beforeAll(async () => {
  t = await createTestApi();
}, 60_000);

type Page = {
  items: { id: string; slug: string; serial: number; [k: string]: unknown }[];
  nextCursor: string | null;
};

const CREDIT_KEYS = ["credit", "creditEarned", "available", "pending", "amount"];
const expectNoCredit = (json: unknown) => {
  const keys = allKeys(json);
  for (const k of CREDIT_KEYS) expect(keys.has(k), `public payload has "${k}"`).toBe(false);
};

describe("health and errors", () => {
  it("reports the stack without secrets", async () => {
    const r = await t.get("/health");
    expect(r.json).toEqual({
      ok: true,
      host: "local",
      startedAt: expect.any(String),
      errors10m: 0,
      db: "pglite",
      auth: "dev",
      storage: "local",
      version: "0.1.0",
    });
  });
  it("answers unknown paths and bad queries with the SRS error shape", async () => {
    expect((await t.get("/nope")).json).toEqual({
      error: { code: "NOT_FOUND", message: "No such endpoint" },
    });
    const bad = await t.get("/prompts?kind=nope");
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("BAD_REQUEST");
    expect((await t.get("/prompts?cursor=garbage")).status).toBe(400);
  });
});

describe("feed", () => {
  it("pages the New tab by cursor without repeats, newest first, cached for anonymous visitors", async () => {
    const first = await t.get<Page>("/prompts?limit=6");
    expect(first.headers.get("cache-control")).toContain("public");
    expect(first.json.items.map((i) => i.serial)).toEqual([482, 481, 480, 479, 478, 477]);
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: { json: Page } = await t.get<Page>(
        `/prompts?limit=4${cursor ? `&cursor=${cursor}` : ""}`,
      );
      page.json.items.forEach((i) => seen.add(i.id));
      cursor = page.json.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(15); // drafts and pending tickets never show
  });

  it("gives a card its gallery only when the prompt has several results", async () => {
    const r = await t.get<Page>("/prompts?limit=60");
    const by = (slug: string) => r.json.items.find((i) => i.slug.startsWith(slug))!;
    const lantern = by("hoi-an-lantern-seller") as unknown as {
      media: { src: string };
      gallery: { src: string; width: number; height: number }[];
    };
    expect(lantern.gallery.map((m) => m.src)).toEqual([
      "/seed/lantern.jpg",
      "/seed/lotus.jpg",
      "/seed/dalat.jpg",
    ]);
    expect(lantern.gallery[0]!.src).toBe(lantern.media.src);
    expect(lantern.gallery.every((m) => m.width > 0 && m.height > 0)).toBe(true);
    const terraces = by("drone-over-the-mu-cang-chai") as unknown as {
      media: { kind: string; src: string; poster: string };
      gallery?: unknown;
    };
    expect(terraces.gallery).toBeUndefined();
    expect(terraces.media).toMatchObject({
      kind: "video",
      src: "/seed/terraces.mp4",
      poster: "/seed/terraces.jpg",
    });
  });

  it("filters by kind, model and language", async () => {
    const video = await t.get<Page>("/prompts?kind=video");
    expect(video.json.items.length).toBe(4);
    expect(video.json.items.every((i) => i.kind === "video")).toBe(true);
    const flux = await t.get<Page>("/prompts?model=FLUX%201.1%20pro");
    expect(flux.json.items.map((i) => i.model)).toEqual(["flux 1.1 pro", "flux 1.1 pro"]);
    const two = await t.get<Page>("/prompts?model=flux%201.1%20pro&model=Kling%202.5");
    expect(new Set(two.json.items.map((i) => i.model))).toEqual(
      new Set(["flux 1.1 pro", "kling 2.5"]),
    );
    const vi = await t.get<Page>("/prompts?lang=vi&kind=agent");
    expect(vi.json.items.every((i) => i.lang === "vi" && i.kind === "agent")).toBe(true);
  });

  it("searches Vietnamese without diacritics, English translations and tags", async () => {
    const slugs = async (q: string) =>
      (await t.get<Page>(`/prompts?q=${encodeURIComponent(q)}`)).json.items.map((i) => i.slug);
    expect(await slugs("bat pho boc khoi")).toEqual(["steaming-bowl-of-pho-slow-360-turn-476"]);
    expect(await slugs("Mù Cang Chải")).toContain(
      "drone-over-the-mu-cang-chai-terraces-at-dawn-482",
    );
    expect(await slugs("mu cang chai")).toContain(
      "drone-over-the-mu-cang-chai-terraces-at-dawn-482",
    );
    expect(await slugs("floating market")).toEqual(["cai-rang-floating-market-night-to-dawn-472"]);
    expect(await slugs("sticker")).toContain("banh-mi-mascot-sticker-set-470");
    expect(await slugs("isometric")).toContain("tiny-saigon-alley-cafe-diorama-477"); // tag + prompt
    expect(await slugs("zzzzqqq")).toEqual([]);
    expect(await slugs("pho video")).toEqual([]); // AND of words, "video" is not indexed text
  });

  it("finds a prompt by its number and prompts by their author", async () => {
    const serials = async (q: string) =>
      (await t.get<Page>(`/prompts?q=${encodeURIComponent(q)}`)).json.items.map((i) => i.serial);
    expect(await serials("#476")).toEqual([476]);
    expect(await serials("476")).toContain(476);
    expect(await serials("#999999")).toEqual([]);
    expect((await t.get("/prompts?q=%23476&tab=mix")).json.items).toHaveLength(1);
    const byAuthor = (await t.get<Page>("/prompts?q=bao%20ngoc")).json.items;
    expect(byAuthor.map((i) => i.serial)).toContain(476);
  });

  it("ranks Top week by the sum of like weights this ISO week", async () => {
    const top = await t.get<Page>("/prompts?tab=top-week&limit=60");
    expect(top.json.items).toHaveLength(15);
    const all = await t.get<Page>("/prompts?tab=top-week&limit=5");
    const next = await t.get<Page>(`/prompts?tab=top-week&limit=5&cursor=${all.json.nextCursor}`);
    expect(next.json.items[0]!.id).toBe(top.json.items[5]!.id);
  });

  it("needs a viewer for Following and shows only followed creators", async () => {
    expect((await t.get("/prompts?tab=following")).status).toBe(401);
    const r = await t.get<Page>("/prompts?tab=following", "minhthu");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    const handles = new Set(r.json.items.map((i) => (i.author as { handle: string }).handle));
    expect([...handles].sort()).toEqual(["khanhvy", "quanghuy"]);
  });

  it("marks the viewer's likes and saves", async () => {
    const r = await t.get<Page>("/prompts?limit=60", "minhthu");
    const lantern = r.json.items.find((i) => i.serial === 481)!;
    expect(lantern.savedByViewer).toBe(true);
    const terraces = r.json.items.find((i) => i.serial === 482)!;
    expect(terraces.likedByViewer).toBe(true); // seeded self-like
  });

  it("lists models and the latest serial", async () => {
    const m = await t.get<{ items: { model: string; count: number }[] }>("/prompts/models");
    expect(m.json.items[0]).toEqual({ model: "flux 1.1 pro", count: 2 });
    expect((await t.get("/prompts/latest-serial")).json).toEqual({ serial: 482 });
  });
});

describe("a search for signs only", () => {
  it.each(["???", "🔥", "!!! &", "..."])("finds nothing for %s, not everything", async (q) => {
    for (const tab of ["new", "mix"]) {
      const r = await t.get<Page>(`/prompts?tab=${tab}&q=${encodeURIComponent(q)}`);
      expect(r.status).toBe(200);
      expect(r.json.items).toEqual([]);
    }
  });
});

describe("detail", () => {
  const terraces = "drone-over-the-mu-cang-chai-terraces-at-dawn-482";

  it("serves the full ticket with translation, skills, tags and related", async () => {
    const r = await t.get(`/prompts/${terraces}`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      serial: 482,
      lang: "vi",
      translation: { lang: "en" },
      skills: [{ slug: "kodak-film-colour-lora", type: "lora" }],
      tags: ["drone", "landscape", "vietnam"],
      status: "published",
      license: "cc-by-4.0",
    });
    expect(r.json.mediaAll[0]).toMatchObject({
      kind: "video",
      src: "/seed/terraces.mp4",
      poster: "/seed/terraces.jpg",
      key: "/seed/terraces.mp4",
      mime: "video/mp4",
    });
    expect(r.json.related.length).toBeGreaterThan(0);
  });

  it("shows the remix chain", async () => {
    const r = await t.get("/prompts/banh-mi-mascot-sticker-set-470");
    expect(r.json.remixOf.serial).toBe(477);
    expect(r.json.remixChain.map((c: { serial: number }) => c.serial)).toEqual([481, 477, 470]);
  });

  it("adds creditEarned only for the owner, privately", async () => {
    const anon = await t.get(`/prompts/${terraces}`);
    expect(anon.json).not.toHaveProperty("creditEarned");
    const other = await t.get(`/prompts/${terraces}`, "quanghuy");
    expect(other.json).not.toHaveProperty("creditEarned");
    const owner = await t.get(`/prompts/${terraces}`, "minhthu");
    expect(owner.json.creditEarned).toBe(120);
    expect(owner.headers.get("cache-control")).toBe("private, no-store");
  });

  it("shows drafts and pending tickets only to their author (and admins)", async () => {
    const mine = await t.get<Page>("/me/prompts?status=draft", "minhthu");
    const slug = mine.json.items[0]!.slug;
    expect((await t.get(`/prompts/${slug}`)).status).toBe(404);
    expect((await t.get(`/prompts/${slug}`, "quanghuy")).status).toBe(404);
    expect((await t.get(`/prompts/${slug}`, "minhthu")).json.status).toBe("draft");
    expect((await t.get(`/prompts/${slug}`, "admin")).status).toBe(200);
    expect(
      (await t.get("/me/prompts", "minhthu")).json.items.map((i: { status: string }) => i.status),
    ).toEqual(["published", "pending_review", "draft"]);
    expect((await t.get("/me/prompts")).status).toBe(401);
  });
});

describe("skills, profiles, leaderboard", () => {
  it("lists and filters skills, and shows one with its prompts", async () => {
    const all = await t.get<{ items: { slug: string; promptCount: number; type: string }[] }>(
      "/skills",
    );
    expect(all.json.items).toHaveLength(4);
    const workflow = await t.get<{ items: { slug: string }[] }>("/skills?type=comfyui_workflow");
    expect(workflow.json.items.map((s) => s.slug)).toEqual(["comfyui-sdxl-portrait-workflow"]);
    expect((await t.get<{ items: unknown[] }>("/skills?q=kodak")).json.items).toHaveLength(1);
    const one = await t.get("/skills/kodak-film-colour-lora");
    expect(one.json.skill).toMatchObject({
      name: "Kodak film colour LoRA",
      promptCount: 2,
      url: "https://example.com/kodak-lora",
    });
    expect(one.json.prompts.items).toHaveLength(2);
    expect((await t.get("/skills/nope")).status).toBe(404);
  });

  it("names each skill's author and ranks by prompt count", async () => {
    const popular = await t.get<{ items: { slug: string; promptCount: number }[] }>(
      "/skills?sort=popular",
    );
    const counts = popular.json.items.map((k) => k.promptCount);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    const one = await t.get("/skills/kodak-film-colour-lora");
    expect(one.json.skill.author).toMatchObject({ name: expect.any(String) });
    expect(one.json.skill.source).toMatchObject({
      host: "example.com",
      url: "https://example.com/kodak-lora",
    });
  });

  it("shows a public profile and the creator's tabs", async () => {
    const p = await t.get("/users/minhthu");
    expect(p.json).toMatchObject({
      handle: "minhthu",
      followers: 4,
      following: 2,
      promptCount: 1,
      validLikes: 997.5,
    });
    expect((await t.get("/users/minhthu", "quanghuy")).json.followedByViewer).toBe(true);
    expect((await t.get("/users/minhthu/prompts")).json.items).toHaveLength(1);
    expect((await t.get("/users/minhthu/prompts?tab=saved")).status).toBe(403);
    expect((await t.get("/users/minhthu/prompts?tab=saved", "quanghuy")).status).toBe(403);
    expect((await t.get("/users/minhthu/prompts?tab=saved", "minhthu")).json.items).toHaveLength(2);
    expect((await t.get("/users/minhthu/prompts?tab=skills")).json.items[0].slug).toBe(
      "kodak-film-colour-lora",
    );
    expect((await t.get("/users/nobody")).status).toBe(404);
  });

  it("ranks creators by valid likes this week and month", async () => {
    const w = await t.get<{ items: { rank: number; validLikes: number }[] }>(
      "/leaderboard?period=week",
    );
    expect(w.json.items[0]!.rank).toBe(1);
    const m = await t.get<{ items: unknown[] }>("/leaderboard?period=month");
    expect(m.json.items.length).toBeGreaterThan(0); // the month began on Tuesday, after this ISO week
  });

  it("pages a skill's tickets", async () => {
    const first = await t.get("/skills/kodak-film-colour-lora/prompts?limit=1");
    expect(first.json.items).toHaveLength(1);
    expect(first.json.items[0]).not.toHaveProperty("status");
    const second = await t.get(
      `/skills/kodak-film-colour-lora/prompts?limit=1&cursor=${first.json.nextCursor}`,
    );
    expect(second.json.items).toHaveLength(1);
    expect(second.json.nextCursor).toBeNull();
    expect(new Set([first.json.items[0].id, second.json.items[0].id]).size).toBe(2);
    expect((await t.get("/skills/nope/prompts")).status).toBe(404);
  });

  it("never puts Credit numbers in public payloads", async () => {
    const paths = [
      "/prompts?limit=60",
      "/prompts?tab=top-week",
      "/prompts/drone-over-the-mu-cang-chai-terraces-at-dawn-482",
      "/users/minhthu",
      "/users/minhthu/prompts",
      "/leaderboard",
      "/skills",
      "/skills/kodak-film-colour-lora",
      "/prompts/00000000-0000-4000-8000-000000000482/comments",
      "/dev/users",
    ];
    for (const p of paths) {
      expectNoCredit((await t.get(p)).json);
      expectNoCredit((await t.get(p, "quanghuy")).json); // signed in, but not the owner
    }
  });
});

describe("forged cursors", () => {
  it("answer 400, not 500, when a cursor value cannot be cast", async () => {
    const two = Buffer.from(JSON.stringify(["not-a-date", "nope"])).toString("base64url");
    const three = Buffer.from(JSON.stringify(["x", "not-a-date", "nope"])).toString("base64url");
    for (const [path, as] of [
      [`/prompts?cursor=${two}`, undefined],
      [`/prompts?tab=top-week&cursor=${three}`, undefined],
      [`/notifications?cursor=${two}`, "minhthu"],
    ] as const) {
      const r = await t.get(path, as);
      expect(r.status, path).toBe(400);
      expect(r.json.error.code).toBe("BAD_REQUEST");
    }
  });
});
