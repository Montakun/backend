// Public surface of the ask module (assistant: hybrid RAG over prompts and skills).
import { registerCronJob } from "../credit";
import { indexEmbeddings } from "./service";

registerCronJob("embed", (deps) => indexEmbeddings(deps));

export { askRoutes } from "./routes";
export {
  ask,
  askSchema,
  askUsage,
  finishAnswer,
  indexEmbeddings,
  parseAnswer,
  parseClarify,
} from "./service";
export { askedKind, questionKey, retrieve, words } from "./retrieve";
