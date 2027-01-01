// "Try it" on the system model and LLM verification of shared prompts (backlog 2026-12-07, items 1 + 3).
import { registerCronJob } from "../credit";
import { fillNeeds, resizePictures } from "../prompts";
import { recheckPrompts } from "./recheck";

registerCronJob("recheck-prompts", (deps) => recheckPrompts(deps));
// Registered here because the prompts module loads before the job list exists.
registerCronJob("fill-needs", fillNeeds);
registerCronJob("resize-pictures", (deps) => resizePictures(deps));

export { recheckPrompts } from "./recheck";
export { promptTryRoutes, tryChatRoutes, tryRunRoutes } from "./routes";
export { parseChatReply, TRY_CHAT_LIMITS } from "./chat";
export {
  AiQuotaError,
  cloudflareEmbedder,
  cloudflareRunner,
  cloudflareTranslator,
  createSystemAi,
  mockEmbedder,
  llmVerifier,
  parseVerdict,
  type ChatModel,
  type Embedder,
  type SystemAi,
} from "./ai";
export { latestVerification, tryRunSupport } from "./service";
