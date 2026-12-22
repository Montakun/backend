import { beforeAll, describe, expect, it } from "vitest";
import { createSystemAi } from "../modules/tryrun";
import { createTestApi, type TestApi } from "../test/api";

/** Sharing a skill or a workflow: its file is read before anything is public. */
let t: TestApi;
let verdict: "valid" | "invalid" = "valid";
let asked: { skill?: { type: string; description: string; file?: string } }[] = [];

beforeAll(async () => {
  const mock = createSystemAi({ AI_PROVIDER: "mock", CF_IMAGE_MODEL: "x", CF_LLM_MODEL: "x" });
  t = await createTestApi({
    env: { PUBLISH_VERIFY: "1" },
    ai: {
      ...mock,
      verifier: {
        model: "test",
        verify: async (input) => {
          asked.push(input);
          return { verdict, reasons: ["r"], summary: "s" };
        },
      },
    },
  });
}, 60_000);

const AS = "tuankiet";
async function upload(text: string, mime = "application/json", as = AS) {
  const bytes = new TextEncoder().encode(text);
  const ticket = await t.call("POST", "/uploads", {
    as,
    body: { fileName: "flow.json", mime, size: bytes.length, purpose: "skill-file" },
  });
  const put = await t.app.request(ticket.json.uploadUrl, { method: "PUT", body: bytes });
  expect(put.status).toBe(204);
  return ticket.json.key as string;
}
const share = (name: string, newSkill: Record<string, unknown>, text = "1. Import the file.") =>
  t.call("POST", "/prompts", {
    as: AS,
    body: {
      kind: "agent",
      title: name,
      promptText: text,
      model: "n8n",
      lang: "en",
      newSkill: { name, type: "comfyui_workflow", description: "RSS to Facebook", ...newSkill },
      publish: true,
    },
  });
const listed = async (q: string) =>
  (await t.get(`/skills?q=${encodeURIComponent(q)}`)).json.items.length as number;

describe("sharing a skill or workflow", () => {
  it("shows the LLM the workflow file and lists the skill once it is live", async () => {
    asked = [];
    const fileKey = await upload('{"nodes":[{"type":"rssFeedRead"}]}');
    const r = await share("RSS autopilot", { fileKey });
    expect(r.json.status).toBe("published");
    expect(asked[0]!.skill).toEqual({
      type: "workflow",
      description: "RSS to Facebook",
      file: '{"nodes":[{"type":"rssFeedRead"}]}',
    });
    const page = await t.get("/skills/rss-autopilot");
    expect(page.json.skill.fileUrl).toContain(fileKey);
    expect(await listed("RSS autopilot")).toBe(1);
    // The author's own check later sees the file too.
    await t.call("PATCH", `/prompts/${r.json.id}`, { as: AS, body: { title: "RSS autopilot 2" } });
    expect(asked[1]!.skill!.file).toContain("rssFeedRead");
  });

  it("keeps a skill out of sight while its post waits for review", async () => {
    verdict = "invalid";
    const r = await share("Shady flow", {});
    verdict = "valid";
    expect(r.json.status).toBe("pending_review");
    expect(await listed("Shady flow")).toBe(0);
    expect((await t.get("/skills/shady-flow")).status).toBe(404);
    expect((await t.get("/skills/shady-flow", AS)).status).toBe(200);
    expect((await t.get("/skills/shady-flow", "admin")).status).toBe(200);
    await t.call("POST", `/admin/prompts/${r.json.id}/action`, {
      as: "admin",
      body: { action: "approve", note: "ok" },
    });
    expect(await listed("Shady flow")).toBe(1);
  });

  it("refuses broken JSON, archives, other people's files and secret keys", async () => {
    const reason = async (newSkill: Record<string, unknown>, text?: string) => {
      const r = await share("Refused flow", newSkill, text);
      expect(r.status).toBe(400);
      return r.json.error.details.reason;
    };
    const key = `sk-proj-${"a1B2".repeat(8)}`;
    expect(await reason({ fileKey: await upload("{nope") })).toBe("file_json");
    expect(await reason({ fileKey: await upload("PK\u0003\u0004", "application/zip") })).toBe(
      "file_type",
    );
    expect(await reason({ fileKey: await upload("{}", "application/json", "minhthu") })).toBe(
      "file_unknown",
    );
    expect(await reason({ fileKey: await upload(JSON.stringify({ key })) })).toBe("secret");
    expect(await reason({}, `Call it with ${key}`)).toBe("secret");
    expect(await listed("Refused flow")).toBe(0);
  });
});
