import { describe, expect, it } from "vitest";
import { guessNeeds, publicNeeds } from "./needs";

const agent = (promptText: string, model = "Claude") =>
  guessNeeds({ kind: "agent", model, promptText });

describe("guessNeeds", () => {
  it("goes by the model for images and videos", () => {
    const of = (model: string, kind: "image" | "video" = "image") =>
      guessNeeds({ kind, model, promptText: "a cat on a roof" });
    expect(of("Nano Banana (Gemini)")).toBe("chat");
    expect(of("GPT Image")).toBe("chat");
    expect(of("Midjourney v8.2")).toBe("tool");
    expect(of("Kling", "video")).toBe("tool");
    expect(of("Unknown image model")).toBe("unknown");
  });

  it("says chat for plain text instructions", () => {
    expect(agent("Rewrite the text I paste as a polite payment reminder.")).toBe("chat");
    expect(agent("Turn my notes into a table.", "Any LLM")).toBe("chat");
  });

  it("says key when the text sets one up or requires it", () => {
    for (const text of [
      "```bash\nexport REPLICATE_API_TOKEN=r8_...\n```",
      'metadata: {"openclaw":{"requires":{"env":["GOOGLE_PLACES_API_KEY"]}}}',
      "required_environment_variables:\n  - name: TRANSCRIPT_API_KEY",
      "requires:\n  env:\n    - WRITING_MODEL\n    - IMAGE_MODEL_API_KEY",
      "`GOOGLE_PLACES_API_KEY` required.",
      "Get an API key at exa.ai.",
      "Bước 1: nhập API key của bạn.",
    ])
      expect(agent(text), text).toBe("key");
  });

  it("does not say key when keys are only talked about", () => {
    expect(agent("Redact API keys and passwords from the summary.")).toBe("chat");
    expect(agent("Generate images. No API key needed. Get an API key only to go faster.")).toBe(
      "chat",
    );
  });

  it("says tool for files and commands", () => {
    expect(agent("---\nname: x\ntools: Read, Bash\n---\nReview the diff.")).toBe("tool");
    expect(agent("---\nname: x\ntools:\n  - WebSearch\n---\nSearch.")).toBe("tool");
    expect(agent("Run it:\n```bash\nmake test\n```")).toBe("tool");
    expect(agent("Follow references/style.md for the tone.")).toBe("tool");
    expect(agent("Write the plan.", "Cursor")).toBe("tool");
  });

  it("looks at the shared workflow or file too", () => {
    const p = { kind: "agent" as const, model: "n8n", promptText: "Steps" };
    expect(guessNeeds({ ...p, skill: { type: "workflow" } })).toBe("tool");
    const file = "export OPENAI_API_KEY=sk";
    expect(guessNeeds({ ...p, model: "Claude", skill: { type: "skill_md", file } })).toBe("key");
  });
});

it("never sends unknown", () => {
  expect(publicNeeds("unknown")).toEqual({});
  expect(publicNeeds(null)).toEqual({});
  expect(publicNeeds("key")).toEqual({ needs: "key" });
});
