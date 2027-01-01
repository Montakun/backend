import { describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db";
import {
  creditParams,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  settingsPatchSchema,
} from "./index";

describe("app settings", () => {
  it("reads the migration defaults, saves changes, and sorts milestones", async () => {
    const { db } = await createTestDb({ seed: false });
    expect(await loadSettings(db)).toEqual(DEFAULT_SETTINGS);
    await saveSettings(db, {
      like_milestones: [
        { validLikes: 200, credit: 9 },
        { validLikes: 10, credit: 1 },
      ],
    });
    const st = await loadSettings(db);
    expect(creditParams(st).milestones.map((m) => m.validLikes)).toEqual([10, 200]);
  }, 30_000);
  it("refuses unknown keys", () => {
    expect(settingsPatchSchema.safeParse({ nope: 1 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ posts_per_day: 5 }).success).toBe(true);
  });
});
