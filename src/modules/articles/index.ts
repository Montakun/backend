// Blog posts by members: thoughts and experience about AI, read by the system LLM before they go live.
import { registerCronJob } from "../credit";
import { recheckArticles } from "./check";

registerCronJob("recheck-articles", recheckArticles);

export { adminArticleRoutes, articleRoutes } from "./routes";
export { articleAddresses, hideArticlesByAuthor } from "./service";
