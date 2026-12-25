import { describe, expect, it } from "vitest";
import { cleanPurpose, frontMatterDescription, purposeOf, shortPurpose } from "./purpose";

const file = (description: string) =>
  `---\nname: x\n${description}\ntools: Read\n---\n\nBody: text`;

describe("frontMatterDescription", () => {
  it("reads plain, quoted and block values", () => {
    expect(frontMatterDescription(file("description: Reads a diff: finds bugs."))).toBe(
      "Reads a diff: finds bugs.",
    );
    expect(frontMatterDescription(file('description: "Says \\"hi\\" twice"'))).toBe(
      'Says "hi" twice',
    );
    expect(frontMatterDescription(file("description: 'It''s short'"))).toBe("It's short");
    expect(frontMatterDescription(file("description: >-\n  Builds pages\n  from a brief."))).toBe(
      "Builds pages from a brief.",
    );
    expect(frontMatterDescription(file("description: |\n  One.\n\n  Two."))).toBe("One.  Two.");
    expect(frontMatterDescription(file("description: Plain text\n  that goes on"))).toBe(
      "Plain text that goes on",
    );
  });
  it("copes with a text cut in the middle, and with no front matter", () => {
    expect(frontMatterDescription('---\nname: x\ndescription: "Reads a di')).toBe("Reads a di");
    expect(frontMatterDescription("---\nname: x\n---\ndescription: not this")).toBe("");
    expect(frontMatterDescription("A portrait. description: no")).toBe("");
  });
});

describe("shortPurpose", () => {
  it("keeps whole sentences, else whole words with an ellipsis", () => {
    const first = "Create diagrams for concepts, architecture and flows.";
    expect(shortPurpose(`${first} ${"Use it when somebody asks for a picture ".repeat(4)}`)).toBe(
      first,
    );
    const long = shortPurpose("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long).toMatch(/word…$/);
  });
});

describe("purposeOf", () => {
  const base = { lang: "en" as const, params: {}, promptText: file("description: From the file.") };
  it("prefers stored lines, then the source's description, then the file", () => {
    expect(purposeOf({ ...base, purpose: { vi: "Để thử." } })).toEqual({ vi: "Để thử." });
    expect(purposeOf({ ...base, purpose: {}, params: { description: "Given." } })).toEqual({
      en: "Given.",
    });
    expect(purposeOf({ ...base, purpose: {} })).toEqual({ en: "From the file." });
    expect(purposeOf({ ...base, purpose: {}, promptText: "A cat" })).toBeUndefined();
  });
});

describe("cleanPurpose", () => {
  it("drops links, markup and non-text", () => {
    expect(
      cleanPurpose({ en: "Visit https://spam.example now", vi: "Viết email\n lịch sự." }),
    ).toEqual({ vi: "Viết email lịch sự." });
    expect(cleanPurpose({ en: 3, vi: "<b>đậm</b> chữ" })).toEqual({});
  });
});
