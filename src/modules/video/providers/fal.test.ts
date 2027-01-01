import { describe, expect, it, vi } from "vitest";
import { createFalProvider, toVideoProviderError, veo31Lite, wan22 } from "./index";

/** Answers like queue.fal.run; `routes` maps "METHOD path" to [status, body]. */
function fal(spec: typeof wan22, routes: Record<string, [number, unknown]>) {
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://queue.fal.run/", "");
    const [status, body] = routes[`${init!.method} ${path}`] ?? [404, { detail: `no ${path}` }];
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  });
  return { provider: createFalProvider(spec, "secret", { fetcher }), fetcher };
}
const WAN = "fal-ai/wan/v2.2-a14b/text-to-video";
const input = { prompt: "a cat", seconds: 5, aspect: "9:16", quality: "draft" } as const;
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (err) => toVideoProviderError(err).code,
  );

describe("fal queue", () => {
  it("submits with the key and returns the request id", async () => {
    const { provider, fetcher } = fal(wan22, { [`POST ${WAN}`]: [200, { request_id: "r1" }] });
    expect(await provider.submit(input)).toEqual({ externalId: "r1" });
    const init = fetcher.mock.calls[0]![1]!;
    expect(init.headers).toMatchObject({ Authorization: "Key secret" });
    expect(JSON.parse(init.body as string)).toEqual({
      prompt: "a cat",
      num_frames: 81,
      frames_per_second: 16,
      resolution: "480p",
      aspect_ratio: "9:16",
      enable_safety_checker: true,
      enable_output_safety_checker: true,
    });
  });

  it("polls below <owner>/<app>, then reads the clip from the result", async () => {
    const routes: Record<string, [number, unknown]> = {
      "GET fal-ai/wan/requests/r1/status": [202, { status: "IN_QUEUE", queue_position: 3 }],
      "GET fal-ai/wan/requests/r1": [200, { video: { url: "https://v3.fal.media/a.mp4" } }],
    };
    const { provider } = fal(wan22, routes);
    expect(await provider.check("r1")).toEqual({ status: "running" });
    routes["GET fal-ai/wan/requests/r1/status"] = [202, { status: "IN_PROGRESS" }];
    expect(await provider.check("r1")).toEqual({ status: "running" });
    routes["GET fal-ai/wan/requests/r1/status"] = [200, { status: "COMPLETED" }];
    expect(await provider.check("r1")).toEqual({
      status: "done",
      url: "https://v3.fal.media/a.mp4",
    });
  });

  it.each([
    ["IN_QUEUE", false, 2],
    ["IN_PROGRESS", true, 2],
    ["COMPLETED", true, 1], // too late to cancel
  ])("cancels a request that is %s (may cost money: %s)", async (status, charged, calls) => {
    const { provider, fetcher } = fal(wan22, {
      "GET fal-ai/wan/requests/r1/status": [200, { status }],
      "PUT fal-ai/wan/requests/r1/cancel": [202, { status: "CANCELLATION_REQUESTED" }],
    });
    expect(await provider.cancel!("r1")).toEqual({ charged });
    expect(fetcher).toHaveBeenCalledTimes(calls);
  });

  const blocked = {
    detail: [{ loc: ["body", "prompt"], msg: "flagged", type: "content_policy_violation" }],
  };
  it.each([
    ["a flagged prompt", 422, blocked, "PROMPT_BLOCKED"],
    ["a wrong field", 422, { detail: [{ msg: "bad", type: "value_error" }] }, "PROVIDER_ERROR"],
    ["a wrong key", 401, { detail: "No user" }, "PROVIDER_UNAVAILABLE"],
    ["an empty balance", 403, { detail: "Exhausted balance" }, "PROVIDER_UNAVAILABLE"],
    ["too many requests", 429, { detail: "slow down" }, "PROVIDER_UNAVAILABLE"],
    ["a gateway page", 503, "<html>busy</html>", "PROVIDER_UNAVAILABLE"],
    ["a runner timeout", 504, { detail: "timed out" }, "TIMEOUT"],
    ["a crash", 500, { detail: "oops" }, "PROVIDER_ERROR"],
  ])("maps %s, on submit and in the result", async (_, status, body, code) => {
    const { provider } = fal(wan22, {
      [`POST ${WAN}`]: [status, body],
      "GET fal-ai/wan/requests/r1/status": [200, { status: "COMPLETED" }],
      "GET fal-ai/wan/requests/r1": [status, body],
    });
    expect(await codeOf(provider.submit(input))).toBe(code);
    expect(await codeOf(provider.check("r1"))).toBe(code);
  });

  it("does not take a result without a video for a clip", async () => {
    const { provider } = fal(wan22, {
      "GET fal-ai/wan/requests/r1/status": [200, { status: "COMPLETED" }],
      "GET fal-ai/wan/requests/r1": [200, {}],
    });
    expect(await codeOf(provider.check("r1"))).toBe("PROVIDER_ERROR");
  });
});

describe("starting from a picture", () => {
  const png = new Uint8Array([1, 2, 3]);
  it.each([
    [wan22, "fal-ai/wan/v2.2-a14b/image-to-video"],
    [veo31Lite, "fal-ai/veo3.1/lite/image-to-video"],
  ])("uses the image model of %o", async (spec, model) => {
    const { provider, fetcher } = fal(spec, { [`POST ${model}`]: [200, { request_id: "r1" }] });
    expect(provider.imageModel).toBe(model);
    const sent = async (url: string) => {
      await provider.submit({ ...input, image: { url, mime: "image/png", bytes: png } });
      return JSON.parse(fetcher.mock.lastCall![1]!.body as string);
    };
    expect(await sent("https://media.example.com/a.png")).toMatchObject({
      prompt: "a cat",
      aspect_ratio: "9:16",
      image_url: "https://media.example.com/a.png",
    });
    // Local storage has no public address, so fal gets the bytes.
    expect((await sent("/api/uploads/local/a.png")).image_url).toBe("data:image/png;base64,AQID");
  });
});

describe("model inputs", () => {
  it("gives Wan the frames for the length, within its 161", () => {
    expect(wan22.input({ ...input, seconds: 8 })).toMatchObject({ num_frames: 129 });
    expect(wan22.input({ ...input, quality: "final" })).toMatchObject({ resolution: "720p" });
    expect(wan22.clipSeconds(5)).toBe(5);
  });

  it("asks Veo for a length it has, and says how long the clip will really be", () => {
    expect(veo31Lite.input(input)).toMatchObject({ duration: "6s", generate_audio: false });
    expect(veo31Lite.input({ ...input, seconds: 8 })).toMatchObject({ duration: "8s" });
    expect([5, 8].map(veo31Lite.clipSeconds)).toEqual([6, 8]);
  });
});
