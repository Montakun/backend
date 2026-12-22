// "Try it" on the system model and LLM verification of shared prompts (backlog 2026-12-07, items 1 + 3).
import { registerCronJob } from "../credit";
import { recheckPrompts } from "./recheck";

registerCronJob("recheck-prompts", (deps) => recheckPrompts(deps));

export { recheckPrompts } from "./recheck";
export { promptTryRoutes, tryChatRoutes, tryRunRoutes } from "./routes";
export { parseChatReply, TRY_CHAT_LIMITS } from "./chat";
export {
  AiQuotaError,
  cloudflareEmbedder,
  cloudflareRunner,
  createSystemAi,
  mockEmbedder,
  llmVerifier,
  parseVerdict,
  type ChatModel,
  type Embedder,
  type SystemAi,
} from "./ai";
export { latestVerification, tryRunSupport } from "./service";
