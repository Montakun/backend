import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { schema as s } from "../db";
import { createTestApi, type TestApi } from "../test/api";

/** Deleting an account takes the person out of everything others see (MON-135). */
let t: TestApi;
const gone = "lananh";
const other = "minhthu";
let promptId: string;

const idOf = async (handle: string) =>
  (await t.db.select().from(s.profiles).where(eq(s.profiles.handle, handle)))[0]!.id;
const comments = async () =>
  (await t.get(`/prompts/${promptId}/comments`)).json.items as { body: string }[];
const count = async () =>
  (await t.db.select().from(s.prompts).where(eq(s.prompts.id, promptId)))[0]!.commentCount;

beforeAll(async () => {
  t = await createTestApi();
  const [p] = await t.db
    .select()
    .from(s.prompts)
    .where(
      and(
        eq(s.prompts.authorId, await idOf(other)),
        eq(s.prompts.status, "published"),
        isNull(s.prompts.deletedAt),
      ),
    );
  promptId = p!.id;
}, 60_000);

it("takes away comments, follows, notifications and the name on skills", async () => {
  const post = (as: string, body: string) =>
    t.call("POST", `/prompts/${promptId}/comments`, { as, body: { body } });
  await post(gone, "first from Lan Anh");
  await post(gone, "second from Lan Anh");
  await post("quanghuy", "from somebody else");
  const me = await idOf(gone);
  await t.db.delete(s.follows);
  await t.call("POST", `/users/${other}/follow`, { as: gone });
  await t.call("POST", `/users/${gone}/follow`, { as: other });
  // A skill that somebody else's public prompt uses, and that only she is named on.
  const [skill] = await t.db
    .insert(s.skills)
    .values({ slug: "lan-anh-light", name: "Lan Anh light", kind: "other", createdBy: me })
    .returning();
  await t.db.insert(s.promptSkills).values({ promptId, skillId: skill!.id });

  const before = await count();
  // The seed has one of hers here already.
  const hers = await t.db
    .select()
    .from(s.comments)
    .where(and(eq(s.comments.promptId, promptId), eq(s.comments.authorId, me)));
  expect(hers).toHaveLength(3);
  expect((await comments()).filter((c) => c.body.includes("Lan Anh"))).toHaveLength(2);
  expect((await t.get("/skills/lan-anh-light")).json.skill.createdBy.handle).toBe(gone);
  expect((await t.get(`/users/${other}`)).json).toMatchObject({ followers: 1, following: 1 });
  expect((await t.get("/notifications", other)).text).toContain(`"handle":"${gone}"`);

  const r = await t.call("DELETE", "/me", { as: gone, body: { confirmHandle: gone } });
  expect(r.status).toBe(204);

  const left = await comments();
  expect(left.some((c) => c.body.includes("Lan Anh"))).toBe(false);
  expect(left.some((c) => c.body === "from somebody else")).toBe(true);
  expect(await count()).toBe(before - hers.length);
  expect((await t.get(`/users/${other}`)).json).toMatchObject({ followers: 0, following: 0 });
  const notes = (await t.get("/notifications", other)).text;
  expect(notes).not.toContain(gone);
  expect(notes).toContain('"handle":"quanghuy"');
  expect((await t.get("/skills/lan-anh-light")).json.skill).toMatchObject({
    name: "Lan Anh light",
    createdBy: null,
    author: null,
  });
});

it("hides the comments of accounts that were deleted before", async () => {
  await t.db.insert(s.comments).values({
    promptId,
    authorId: await idOf(gone),
    body: "left behind by Lan Anh",
  });
  expect((await comments()).some((c) => c.body.includes("left behind"))).toBe(false);
});

it("takes a handle of 3 to 30 characters", async () => {
  const set = async (handle: string) =>
    (await t.call("PATCH", "/me", { as: "quanghuy", body: { handle } })).status;
  expect(await set("ab")).toBe(400);
  expect(await set("a".repeat(31))).toBe(400);
  expect(await set("có_dấu")).toBe(400);
  expect(await set("a".repeat(30))).toBe(200);
  expect(await set("abc")).toBe(200);
});
