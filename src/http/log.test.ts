import { DrizzleQueryError } from "drizzle-orm/errors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApi } from "../test/api";
import { describeError } from "./log";

describe("error logging", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps the SQL and SQLSTATE but drops bound parameters", () => {
    const cause = Object.assign(new Error("duplicate key value"), { code: "23505" });
    const err = new DrizzleQueryError(
      "insert into profiles (email) values ($1)",
      ["secret.person@example.com"],
      cause,
    );
    const out = describeError(err);
    expect(out).toMatchObject({
      query: "insert into profiles (email) values ($1)",
      code: "23505",
      cause: "duplicate key value",
    });
    expect(JSON.stringify(out)).not.toContain("secret.person");
  });

  it("logs a 500 without the parameters of the failed query", async () => {
    const t = await createTestApi();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Break a table the feed reads with the viewer's id as a parameter.
    await t.database.exec("alter table saves rename to saves_gone");
    const r = await t.get("/prompts?limit=3", "minhthu");
    expect(r.status).toBe(500);
    expect(r.json.error.code).toBe("INTERNAL");
    const logged = JSON.stringify(spy.mock.calls);
    expect(logged).toContain("saves");
    expect(logged).not.toContain("00000000-0000-4000-a000-000000000001"); // viewer id param
  }, 30_000);
});
