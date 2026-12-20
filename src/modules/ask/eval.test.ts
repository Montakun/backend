import { describe, expect, it } from "vitest";
import { mockEmbedder } from "../tryrun";
import { evaluate, relevant, reportMarkdown } from "./eval";

describe("embedding bake-off", () => {
  const docs = [
    {
      id: "1",
      kind: "image" as const,
      text: "Hội An lantern seller\nimage · flux\nlanterns at blue hour",
    },
    {
      id: "2",
      kind: "video" as const,
      text: "Drone over rice terraces\nvideo · veo\nruộng bậc thang",
    },
    { id: "3", kind: "skill" as const, text: "ComfyUI portrait workflow\nworkflow\nSDXL" },
  ];
  it("judges relevance by folded keywords and kind", () => {
    expect(relevant({ q: "x", lang: "vi", any: ["ruong"] }, docs[1]!)).toBe(true);
    expect(relevant({ q: "x", lang: "en", any: ["lantern"], kind: "video" }, docs[0]!)).toBe(false);
  });
  it("scores questions and skips those with no relevant document", async () => {
    const r = await evaluate(mockEmbedder(), docs, [
      { q: "lantern seller", lang: "en", any: ["lantern"] },
      { q: "drone terraces", lang: "en", any: ["terrace"], kind: "video" },
      { q: "pho noodles", lang: "en", any: ["pho"] },
    ]);
    expect(r.questions).toBe(2);
    expect(r.skipped).toEqual(["pho noodles"]);
    expect(r.hitAt1).toBe(1);
    expect(reportMarkdown([r], { "mock-embed": 0 })).toContain("| mock-embed | 2 | 1 | 1 | 1 |");
  });
});
