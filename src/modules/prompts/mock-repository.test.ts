import { describe, expect, it } from "vitest";
import { createMockRepository } from "./mock-repository";

describe("mock prompt repository", () => {
  it("pages the feed with an opaque cursor", async () => {
    const repo = createMockRepository();
    const first = await repo.feed({ limit: 6 });
    expect(first.items).toHaveLength(6);
    expect(first.items[0]?.serial).toBe(482);
    const second = await repo.feed({ limit: 6, cursor: first.nextCursor! });
    expect(second.items[0]?.serial).toBe(476);
    const ids = new Set([...first.items, ...second.items].map((i) => i.id));
    expect(ids.size).toBe(12);
  });
  it("filters by kind and searches both languages", async () => {
    const repo = createMockRepository();
    const agents = await repo.feed({ kind: "agent" });
    expect(agents.items.every((i) => i.kind === "agent")).toBe(true);
    expect((await repo.feed({ q: "phở" })).items.length).toBeGreaterThan(0);
    expect((await repo.feed({ q: "lantern" })).items[0]?.model).toBe("flux 1.1 pro");
    expect((await repo.feed({ q: "zzzz" })).items).toEqual([]);
  });
  it("keeps the prompt in its original language", async () => {
    const repo = createMockRepository();
    const { items } = await repo.feed({ q: "phở" });
    const d = await repo.bySlug(items[0]!.slug);
    expect(d?.lang).toBe("vi");
    expect(d?.translation?.lang).toBe("en");
  });
  it("toggles a like once per viewer", async () => {
    const repo = createMockRepository();
    const { items } = await repo.feed({ limit: 1 });
    const p = items[0]!;
    expect(await repo.toggleLike(p.id, "u1", 5000)).toEqual({
      liked: true,
      likeCount: p.likeCount + 1,
    });
    expect(await repo.toggleLike(p.id, "u1", 5000)).toEqual({
      liked: false,
      likeCount: p.likeCount,
    });
  });
});
