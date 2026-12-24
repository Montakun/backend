import { eq, sql } from "drizzle-orm";
import {
  crossedMilestones,
  DEFAULT_CREDIT_PARAMS,
  rewardIdempotencyKey,
  vnDay,
  type PromptLang,
} from "../shared/core";
import type { Db } from "./client";
import * as s from "./schema";
import {
  SEED,
  SEED_IMAGE_SIZE,
  SEED_LATEST_SERIAL,
  seedLang,
  slugify,
  type SeedRow,
} from "./seed-data";
import { publishTeamPosts } from "./team-posts";

/**
 * Demo and test data (ADR 0003 §4): the 15 seed tickets, their creators, an admin, a fresh
 * account, skills, tags, comments, follows, likes, saves, reports, notifications, blog
 * posts and Credit rows.
 * Everything is placed relative to `now`, so tests that pass a fixed date are deterministic.
 *
 * The cron jobs have work right after seeding:
 * - score-likes: 6 unscored likes on @minhthu's terraces ticket (one fast, one from a 2-day-old
 *   account, one self like);
 * - award-milestones: those likes push the ticket from 997.5 past 1,000 valid likes;
 * - release-credit: @minhthu's 200-like reward is pending and past its available date.
 */

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const seedUserId = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
export const seedPromptId = (serial: number) =>
  `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
const seedSkillId = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;

export const SEED_ADMIN_HANDLE = "admin";
export const SEED_NEW_HANDLE = "moinhat";

interface SeedUser {
  id: string;
  handle: string;
  displayName: string;
  createdAt: Date;
  verified: boolean;
  role?: "admin";
  bio?: string;
  badges?: string[];
  trustScore?: number;
}

export async function isSeeded(db: Db): Promise<boolean> {
  const rows = await db
    .select({ id: s.profiles.id })
    .from(s.profiles)
    .where(eq(s.profiles.handle, "minhthu"))
    .limit(1);
  return rows.length > 0;
}

export async function seedDatabase(db: Db, now = new Date()): Promise<boolean> {
  if (await isSeeded(db)) return false;
  const ago = (ms: number) => new Date(now.getTime() - ms);

  // ---------- users ----------
  const creators = [...new Map(SEED.map((r) => [r.handle, r.author])).entries()];
  const users: SeedUser[] = creators.map(([handle, displayName], i) => ({
    id: seedUserId(i + 1),
    handle,
    displayName,
    createdAt: ago((200 - i * 5) * DAY),
    verified: true,
    trustScore: 60 + ((i * 7) % 35),
    ...(handle === "minhthu"
      ? {
          bio: "Drone, rice terraces and film colours. Sharing prompts since the very first one.",
          badges: ["early-printer", "top-week"],
        }
      : {}),
  }));
  users.push(
    {
      id: seedUserId(90),
      handle: SEED_ADMIN_HANDLE,
      displayName: "Montakun Admin",
      createdAt: ago(300 * DAY),
      verified: true,
      role: "admin",
      trustScore: 100,
    },
    {
      id: seedUserId(91),
      handle: SEED_NEW_HANDLE,
      displayName: "Người Mới",
      createdAt: ago(2 * DAY),
      verified: false,
      trustScore: 10,
    },
  );
  const byHandle = new Map(users.map((u) => [u.handle, u]));
  const uid = (h: string) => byHandle.get(h)!.id;

  for (const u of users) {
    // auth.users first: the on_auth_user_created trigger makes the profile.
    await db.execute(sql`insert into auth.users (id, email, raw_user_meta_data, created_at)
      values (${u.id}, ${`${u.handle}@montakun.test`},
              ${JSON.stringify({ full_name: u.displayName })}::jsonb, ${u.createdAt.toISOString()})
      on conflict (id) do nothing`);
    await db
      .update(s.profiles)
      .set({
        handle: u.handle,
        displayName: u.displayName,
        role: u.role ?? "user",
        bio: u.bio ?? null,
        badges: u.badges ?? [],
        trustScore: u.trustScore ?? 50,
        verifiedAt: u.verified ? new Date(u.createdAt.getTime() + DAY) : null,
        locale: u.handle === "minhthu" ? "vi" : "en",
        createdAt: u.createdAt,
      })
      .where(eq(s.profiles.id, u.id));
    // The profiles trigger granted the signup Credit "now": date it at the seeded signup.
    await db
      .update(s.creditLedger)
      .set({ createdAt: u.createdAt })
      .where(eq(s.creditLedger.idempotencyKey, `signup:${u.id}`));
  }

  // ---------- prompts ----------
  const promptRows = SEED.map((r, i) => {
    const serial = SEED_LATEST_SERIAL - i;
    const lang = seedLang(r);
    const other: PromptLang = lang === "vi" ? "en" : "vi";
    const title = lang === "vi" ? r.titleVi : r.titleEn;
    const otherTitle = lang === "vi" ? r.titleEn : r.titleVi;
    const publishedAt = ago(i * 5 * HOUR);
    const validLikeScore = r.handle === "minhthu" ? 997.5 : Math.round(r.likes * 0.55);
    return {
      id: seedPromptId(serial),
      serial,
      slug: `${slugify(r.titleEn)}-${serial}`,
      authorId: uid(r.handle),
      kind: r.kind,
      title,
      promptText: r.prompt,
      lang,
      translations: { [other]: { title: otherTitle, prompt: r.translation } },
      model: r.model,
      params: {
        ...(r.spec.aspect ? { aspect: r.spec.aspect } : {}),
        ...(r.spec.seconds ? { seconds: r.spec.seconds } : {}),
        ...(r.spec.label ? { stack: r.spec.label } : {}),
      },
      seed: (i * 7919 + 1301) % 99_991,
      license: "cc-by-4.0" as const,
      status: "published" as const,
      likeCount: r.likes,
      validLikeScore,
      copyCount: Math.round(r.likes * 0.38),
      submittedAt: publishedAt,
      publishedAt,
      createdAt: publishedAt,
    };
  });
  await db.insert(s.prompts).values(promptRows);
  const pid = (img: string) => promptRows[SEED.findIndex((r) => r.img === img)]!.id;

  // Remix chain: lantern → diorama → banh mi stickers.
  await db
    .update(s.prompts)
    .set({ remixOf: pid("lantern") })
    .where(eq(s.prompts.id, pid("diorama")));
  await db
    .update(s.prompts)
    .set({ remixOf: pid("diorama") })
    .where(eq(s.prompts.id, pid("banhmi")));
  await db
    .update(s.prompts)
    .set({ remixCount: 1 })
    .where(eq(s.prompts.id, pid("lantern")));
  await db
    .update(s.prompts)
    .set({ remixCount: 1 })
    .where(eq(s.prompts.id, pid("diorama")));

  const kindOf = (k: SeedRow["kind"]) =>
    k === "video"
      ? ("video" as const)
      : k === "image"
        ? ("image" as const)
        : ("screenshot" as const);
  await db.insert(s.promptMedia).values(
    SEED.flatMap((r, i) => [
      r.kind === "video"
        ? {
            promptId: promptRows[i]!.id,
            position: 0,
            kind: "video" as const,
            storageKey: `/seed/${r.img}.mp4`,
            posterKey: `/seed/${r.img}.jpg`,
            mime: "video/mp4",
            width: r.width,
            height: r.height,
            durationSec: r.spec.seconds ?? null,
          }
        : {
            promptId: promptRows[i]!.id,
            position: 0,
            kind: kindOf(r.kind),
            storageKey: `/seed/${r.img}.jpg`,
            mime: "image/jpeg",
            width: r.width,
            height: r.height,
            durationSec: null,
          },
      ...(r.gallery ?? []).map((img, j) => ({
        promptId: promptRows[i]!.id,
        position: j + 1,
        kind: kindOf(r.kind),
        storageKey: `/seed/${img}.jpg`,
        mime: "image/jpeg",
        width: SEED_IMAGE_SIZE[img]!.width,
        height: SEED_IMAGE_SIZE[img]!.height,
        durationSec: null,
      })),
    ]),
  );

  // The serial sequence continues after the seed (the two unpublished tickets below take 483, 484).
  await db.execute(sql`select setval('ticket_serial_seq', ${SEED_LATEST_SERIAL})`);

  // @minhthu's unpublished work: a draft and a ticket waiting for review.
  const [draft] = await db
    .insert(s.prompts)
    .values({
      slug: "ha-long-kayak-at-sunrise-draft",
      authorId: uid("minhthu"),
      kind: "video",
      title: "Hạ Long kayak at sunrise",
      promptText: "Kayak trên vịnh Hạ Long lúc bình minh, sương mỏng, góc máy thấp, 6 giây",
      lang: "vi",
      model: "veo 3.1 lite",
      params: { aspect: "9:16", seconds: 6 },
      status: "draft",
      createdAt: ago(3 * HOUR),
    })
    .returning({ id: s.prompts.id, serial: s.prompts.serial });
  await db
    .update(s.prompts)
    .set({ slug: `ha-long-kayak-at-sunrise-${draft!.serial}` })
    .where(eq(s.prompts.id, draft!.id));
  const [pending] = await db
    .insert(s.prompts)
    .values({
      slug: "sa-pa-cloud-sea-pending",
      authorId: uid("minhthu"),
      kind: "image",
      title: "Sa Pa cloud sea from Fansipan",
      promptText: "biển mây Sa Pa nhìn từ đỉnh Fansipan, nắng sớm, ống kính 24mm",
      lang: "vi",
      model: "flux 1.1 pro",
      params: { aspect: "4:5" },
      status: "pending_review",
      moderationFlags: ["manual_review"],
      submittedAt: ago(1 * HOUR),
      createdAt: ago(1 * HOUR),
    })
    .returning({ id: s.prompts.id, serial: s.prompts.serial });
  await db
    .update(s.prompts)
    .set({ slug: `sa-pa-cloud-sea-from-fansipan-${pending!.serial}` })
    .where(eq(s.prompts.id, pending!.id));
  await db.insert(s.promptMedia).values({
    promptId: pending!.id,
    position: 0,
    kind: "image",
    storageKey: "/seed/terraces.jpg",
    mime: "image/jpeg",
    width: 720,
    height: 893,
  });

  // ---------- tags ----------
  const tagNames = [...new Set(SEED.flatMap((r) => r.tags))];
  const tagRows = await db
    .insert(s.tags)
    .values(tagNames.map((name) => ({ name })))
    .returning();
  const tagId = new Map(tagRows.map((t) => [t.name, t.id]));
  await db
    .insert(s.promptTags)
    .values(
      SEED.flatMap((r, i) =>
        r.tags.map((t) => ({ promptId: promptRows[i]!.id, tagId: tagId.get(t)! })),
      ),
    );

  // ---------- skills ----------
  const skillRows = [
    {
      id: seedSkillId(1),
      slug: "kodak-film-colour-lora",
      name: "Kodak film colour LoRA",
      kind: "lora" as const,
      description: "Warm Kodak Portra colours and soft grain for landscapes and street scenes.",
      url: "https://example.com/kodak-lora",
      createdBy: uid("minhthu"),
    },
    {
      id: seedSkillId(2),
      slug: "comfyui-sdxl-portrait-workflow",
      name: "ComfyUI SDXL portrait workflow",
      kind: "workflow" as const,
      description: "SDXL base + refiner with a face detailer pass, tuned for 85 mm portraits.",
      createdBy: uid("tuankiet"),
    },
    {
      id: seedSkillId(3),
      slug: "tiktok-script-skill-md",
      name: "TikTok script SKILL.md",
      kind: "skill_md" as const,
      description: "Hook in 3 seconds, one idea, CTA at the end. Works with Claude and GPT.",
      createdBy: uid("lananh"),
    },
    {
      id: seedSkillId(4),
      slug: "n8n-rss-autopost",
      name: "n8n RSS autopost",
      kind: "tool" as const,
      description: "n8n workflow: RSS → summary → Facebook page post on a schedule.",
      url: "https://example.com/n8n-rss",
      createdBy: uid("trongtin"),
    },
  ];
  await db.insert(s.skills).values(skillRows);
  await db.insert(s.promptSkills).values([
    { promptId: pid("terraces"), skillId: seedSkillId(1) },
    { promptId: pid("lantern"), skillId: seedSkillId(1) },
    { promptId: pid("fisherman"), skillId: seedSkillId(2) },
    { promptId: pid("tiktok"), skillId: seedSkillId(3) },
    { promptId: pid("clip"), skillId: seedSkillId(3) },
    { promptId: pid("agentfb"), skillId: seedSkillId(4) },
  ]);

  // ---------- follows ----------
  const follows: [string, string][] = [
    ["quanghuy", "minhthu"],
    ["lananh", "minhthu"],
    ["khanhvy", "minhthu"],
    [SEED_ADMIN_HANDLE, "minhthu"],
    ["minhthu", "khanhvy"],
    ["minhthu", "quanghuy"],
  ];
  await db.insert(s.follows).values(
    follows.map(([a, b], i) => ({
      followerId: uid(a),
      followeeId: uid(b),
      createdAt: ago((20 - i) * DAY),
    })),
  );

  // ---------- likes ----------
  // Scored likes from the last 7 days (Top week has real data). Weights are already part of
  // the seeded valid_like_score.
  const likers = users.filter((u) => u.verified && u.role !== "admin").map((u) => u.handle);
  const scored: (typeof s.likes.$inferInsert)[] = [];
  SEED.forEach((r, i) => {
    if (r.img === "terraces") return;
    const count = 1 + (((r.likes / 400) | 0) % 6);
    for (let k = 0; k < count; k++) {
      const liker = likers[(i * 3 + k * 5) % likers.length]!;
      if (
        liker === r.handle ||
        scored.some((l) => l.userId === uid(liker) && l.promptId === promptRows[i]!.id)
      )
        continue;
      scored.push({
        userId: uid(liker),
        promptId: promptRows[i]!.id,
        dwellMs: 6_000,
        weight: 1,
        createdAt: ago(((i + k) % 6) * DAY + 2 * HOUR),
      });
    }
  });
  await db.insert(s.likes).values(scored);
  // Unscored likes for the score-likes job (weights 1, 1, 1, 0.3 fast, 0 new account, 0 self).
  const fresh: [string, number][] = [
    ["quanghuy", 5_000],
    ["lananh", 8_000],
    ["khanhvy", 4_000],
    ["thuha", 1_200],
    [SEED_NEW_HANDLE, 9_000],
    ["minhthu", 3_000],
  ];
  await db.insert(s.likes).values(
    fresh.map(([h, dwell], k) => ({
      userId: uid(h),
      promptId: pid("terraces"),
      dwellMs: dwell,
      createdAt: ago((6 - k) * HOUR),
    })),
  );

  // ---------- saves ----------
  const saves: [string, string][] = [
    ["minhthu", "lantern"],
    ["minhthu", "diorama"],
    ["quanghuy", "terraces"],
  ];
  await db
    .insert(s.saves)
    .values(saves.map(([h, img]) => ({ userId: uid(h), promptId: pid(img) })));
  for (const img of ["lantern", "diorama", "terraces"])
    await db
      .update(s.prompts)
      .set({ saveCount: saves.filter((x) => x[1] === img).length })
      .where(eq(s.prompts.id, pid(img)));

  // ---------- comments ----------
  const comments: [string, string, string][] = [
    ["terraces", "quanghuy", "Sương đẹp quá. Bạn dùng LoRA Kodak ở strength bao nhiêu?"],
    ["terraces", "minhthu", "0.6 thôi, cao hơn là da trời bị vàng."],
    ["terraces", "lananh", "Saved for my next trip to Yên Bái."],
    ["pho", "khanhvy", "The steam looks real. Loop is seamless at 6 s?"],
    ["lantern", "minhthu", "Love the vermilion glow."],
  ];
  await db.insert(s.comments).values(
    comments.map(([img, h, body], i) => ({
      promptId: pid(img),
      authorId: uid(h),
      body,
      createdAt: ago((10 - i) * HOUR),
    })),
  );
  for (const img of ["terraces", "pho", "lantern"])
    await db
      .update(s.prompts)
      .set({ commentCount: comments.filter((c) => c[0] === img).length })
      .where(eq(s.prompts.id, pid(img)));

  // ---------- reports and moderation history ----------
  await db.insert(s.reports).values({
    reporterId: uid(SEED_NEW_HANDLE),
    targetType: "prompt",
    targetId: pid("banhmi"),
    reason: "spam",
    note: "Looks like an ad for a sticker shop",
    createdAt: ago(5 * HOUR),
  });
  await db.insert(s.moderationActions).values({
    actorId: uid(SEED_ADMIN_HANDLE),
    targetType: "prompt",
    targetId: pid("pho"),
    action: "approve",
    reason: "Checked: original work",
    createdAt: ago(3 * DAY),
  });

  // ---------- Credit ledger: milestones already crossed by the seeded scores ----------
  const ledger: (typeof s.creditLedger.$inferInsert)[] = [];
  for (const p of promptRows) {
    for (const m of crossedMilestones(0, p.validLikeScore, DEFAULT_CREDIT_PARAMS)) {
      const isMinhthuRecent = p.authorId === uid("minhthu") && m.validLikes === 200;
      const createdAt = isMinhthuRecent ? ago(15 * DAY) : ago(45 * DAY);
      ledger.push({
        userId: p.authorId,
        amount: m.credit,
        type: "reward",
        status: isMinhthuRecent ? "pending" : "available",
        availableAt: new Date(createdAt.getTime() + DEFAULT_CREDIT_PARAMS.holdDays * DAY),
        idempotencyKey: rewardIdempotencyKey(p.id, m.validLikes),
        source: {
          promptId: p.id,
          milestone: m.validLikes,
          month: vnDay(createdAt).slice(0, 7),
          reason: `Milestone ${m.validLikes} valid likes`,
        },
        createdAt,
        updatedAt: createdAt,
      });
    }
  }
  await db.insert(s.creditLedger).values(ledger);

  // ---------- notifications ----------
  await db.insert(s.notifications).values([
    {
      userId: uid("minhthu"),
      kind: "follow",
      actorId: uid("khanhvy"),
      createdAt: ago(18 * DAY),
      readAt: ago(17 * DAY),
    },
    {
      userId: uid("minhthu"),
      kind: "comment",
      actorId: uid("quanghuy"),
      promptId: pid("terraces"),
      payload: { excerpt: comments[0]![2].slice(0, 80) },
      createdAt: ago(10 * HOUR),
    },
    {
      userId: uid("minhthu"),
      kind: "like_milestone",
      promptId: pid("terraces"),
      payload: { milestone: 200 },
      createdAt: ago(15 * DAY),
    },
  ]);
  await publishTeamPosts(db, SEED_ADMIN_HANDLE, ago(2 * DAY));
  return true;
}
