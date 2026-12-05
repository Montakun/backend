import { describe, expect, it } from "vitest";
import { toCsv } from "./service";

describe("audit CSV", () => {
  it("quotes cells and neutralises spreadsheet formulas", () => {
    const csv = toCsv([
      {
        id: "1",
        createdAt: "2026-12-04T09:00:00.000Z",
        actor: "admin",
        action: "remove",
        targetType: "prompt",
        targetId: "p1",
        reason: '=HYPERLINK("x") "quoted"',
        meta: { a: 1 },
      },
    ]);
    const line = csv.split("\r\n")[1]!;
    expect(line).toContain(`"'=HYPERLINK(""x"") ""quoted"""`);
    expect(line).toContain(`"{""a"":1}"`);
  });
});
