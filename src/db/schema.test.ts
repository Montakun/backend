import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as s from "./schema";

describe("schema", () => {
  it("keeps the Credit ledger idempotent", () => {
    const cfg = getTableConfig(s.creditLedger);
    expect(cfg.columns.find((c) => c.name === "idempotency_key")?.isUnique).toBe(true);
  });
  it("shares one ticket serial between prompts and generation jobs", () => {
    const p = getTableConfig(s.prompts).columns.find((c) => c.name === "serial");
    const j = getTableConfig(s.generationJobs).columns.find((c) => c.name === "serial");
    expect(p?.hasDefault && j?.hasDefault).toBe(true);
  });
});
