import { describe, expect, it } from "vitest";
import {
  applyMonthlyCap,
  availableAt,
  balances,
  canSpend,
  crossedMilestones,
  detectPromptLang,
  foldDiacritics,
  formatSerial,
  isoWeek,
  likeWeight,
  parseSerial,
  rewardIdempotencyKey,
  vnDay,
  vnDayStart,
  vnMonth,
  vnWeekStart,
} from "./index";

describe("serial", () => {
  it("pads to six digits and round-trips", () => {
    expect(formatSerial(482)).toBe("Nº 000482");
    expect(parseSerial("Nº 000482")).toBe(482);
    expect(() => formatSerial(-1)).toThrow();
  });
});

describe("detectPromptLang", () => {
  it("spots Vietnamese by its letters", () => {
    expect(detectPromptLang("Bát phở bốc khói xoay chậm 360 độ")).toBe("vi");
    expect(detectPromptLang("cinematic close-up of a Hội An lantern seller at blue hour")).toBe(
      "en",
    );
    expect(detectPromptLang("")).toBe("en");
  });
  it("folds diacritics like unaccent()", () => {
    expect(foldDiacritics("Bát phở Đà Lạt")).toBe("Bat pho Da Lat");
  });
});

describe("likeWeight (Cách tính §9)", () => {
  const base = {
    likerAccountAgeDays: 30,
    likerVerified: true,
    likerBanned: false,
    isSelfLike: false,
    dwellMs: 10_000,
    pairIndex: 1,
  };
  it("gives A's three likes for one creator 1, 0.5, 0.3333", () => {
    const sum = [1, 2, 3]
      .map((n) => likeWeight({ ...base, pairIndex: n }).weight)
      .reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.8333, 3);
  });
  it("zeroes a 3-day-old account and self likes", () => {
    expect(likeWeight({ ...base, likerAccountAgeDays: 3 })).toEqual({
      weight: 0,
      reason: "new_account",
    });
    expect(likeWeight({ ...base, isSelfLike: true }).weight).toBe(0);
  });
  it("weights a like after 1.2 s at 0.3", () => {
    expect(likeWeight({ ...base, dwellMs: 1_200 })).toEqual({ weight: 0.3, reason: "fast_like" });
  });
});

describe("credit (Cách tính §10)", () => {
  it("rewards each milestone once", () => {
    expect(crossedMilestones(40, 60).map((m) => m.credit)).toEqual([20]);
    expect(crossedMilestones(60, 210).map((m) => m.credit)).toEqual([100]);
    expect(crossedMilestones(0, 1_000).map((m) => m.credit)).toEqual([20, 100, 500]);
    expect(crossedMilestones(210, 220)).toEqual([]);
    expect(rewardIdempotencyKey("p1", 200)).toBe("reward:p1:200");
  });
  it("holds rewards for 14 days", () => {
    expect(availableAt(new Date("2027-02-01T00:00:00Z")).toISOString()).toBe(
      "2027-02-15T00:00:00.000Z",
    );
  });
  it("defers what exceeds the monthly caps", () => {
    expect(applyMonthlyCap(500, 900, 0)).toEqual({ grantNow: 100, deferred: 400 });
    expect(applyMonthlyCap(100, 0, 49_980)).toEqual({ grantNow: 20, deferred: 80 });
  });
  it("lets a clawback push the balance negative and blocks spending", () => {
    const b = balances([
      { amount: 20, type: "reward", status: "available" },
      { amount: 100, type: "reward", status: "revoked" },
      { amount: -40, type: "clawback", status: "available" },
      { amount: 500, type: "reward", status: "pending" },
    ]);
    expect(b).toEqual({ available: -20, pending: 500 });
    expect(canSpend(b.available, 16)).toBe(false);
  });
});

describe("time", () => {
  it("uses the Vietnam day boundary (17:00 UTC)", () => {
    expect(vnDay(new Date("2026-12-07T16:59:00Z"))).toBe("2026-12-07");
    expect(vnDay(new Date("2026-12-07T17:00:00Z"))).toBe("2026-12-08");
  });
  it("starts days, weeks and months in Hà Nội time", () => {
    expect(vnDayStart(new Date("2026-12-04T09:00:00Z")).toISOString()).toBe(
      "2026-12-03T17:00:00.000Z",
    );
    // Friday 4 Dec 2026 → Monday 30 Nov 00:00 +07
    expect(vnWeekStart(new Date("2026-12-04T09:00:00Z")).toISOString()).toBe(
      "2026-11-29T17:00:00.000Z",
    );
    // Sunday 23:30 in Hà Nội still belongs to that week
    expect(vnWeekStart(new Date("2026-12-06T16:30:00Z")).toISOString()).toBe(
      "2026-11-29T17:00:00.000Z",
    );
    expect(vnMonth(new Date("2026-11-30T18:00:00Z"))).toBe("2026-12");
  });
  it("numbers ISO weeks", () => {
    expect(isoWeek(new Date("2026-12-04T12:00:00Z"))).toBe(49);
  });
});
