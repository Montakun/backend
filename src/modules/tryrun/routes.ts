import { Hono } from "hono";
import { body, noStore, requireUser, uuidParam } from "../../http/helpers";
import type { AppEnv } from "../../http/types";
import { getTryChat, sendMessageSchema, sendTryChatMessage, startTryChat } from "./chat";
import {
  getTryRun,
  getVerification,
  myRuns,
  startTryRun,
  tryRunSupport,
  verifyPrompt,
} from "./service";

/** Mounted under /api/prompts: try-it runs and LLM verification of one prompt. */
export const promptTryRoutes = new Hono<AppEnv>()
  .post("/:id/try-run", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await startTryRun(c.get("deps"), user, uuidParam(c)), 201);
  })
  .get("/:id/try-chat", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await getTryChat(c.get("deps"), user, uuidParam(c)));
  })
  .post("/:id/try-chat", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await startTryChat(c.get("deps"), user, uuidParam(c)), 201);
  })
  .get("/:id/try-runs", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await myRuns(c.get("deps"), user, uuidParam(c)));
  })
  .post("/:id/verify", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await verifyPrompt(c.get("deps"), user, uuidParam(c)));
  })
  .get("/:id/verification", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await getVerification(c.get("deps"), user, uuidParam(c)));
  });

/** Mounted under /api/try-runs: which kinds can be tried, and polling a video run. */
export const tryRunRoutes = new Hono<AppEnv>()
  .get("/support", async (c) => {
    noStore(c);
    return c.json(await tryRunSupport(c.get("deps")));
  })
  .get("/:id", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await getTryRun(c.get("deps"), user, uuidParam(c)));
  });

/** Mounted under /api/try-chats: one message of a try-it chat (pictures inline, ≤ 8 MB body). */
export const tryChatRoutes = new Hono<AppEnv>().post("/:id/messages", async (c) => {
  const user = requireUser(c);
  noStore(c);
  const input = await body(c, sendMessageSchema);
  return c.json(await sendTryChatMessage(c.get("deps"), user, uuidParam(c), input));
});
