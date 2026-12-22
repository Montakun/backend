import { backendEnv } from "../../env";
import { createSystemAi, llmVerifier } from "../tryrun";
import samples from "./eval-samples.json" with { type: "json" };

/**
 * pnpm eval:articles [--only <text in the name>] [--url http://localhost:11434/v1 --model gemma4]
 * Sends sample blog posts, workflows and skills (good ones and spam) to the real system LLM and
 * compares its verdicts with ours. Run it after changing the check's prompt or model.
 * Needs AI_PROVIDER=cloudflare with CF_ACCOUNT_ID + CF_AI_TOKEN (.env); spends free Neurons.
 * --url asks an OpenAI-compatible server (Ollama) instead: no keys, no cost.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // no .env
}
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};
const only = arg("only");
const url = arg("url");
const env = backendEnv();
if (!url && env.AI_PROVIDER !== "cloudflare")
  console.warn("AI_PROVIDER is not cloudflare: these are the mock's verdicts, not the LLM's");

/** The same check on a model that runs on this computer. */
function localVerifier(base: string, model: string) {
  return llmVerifier(model, async (messages) => {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, temperature: 0, max_tokens: 2000 }),
    });
    if (!res.ok) throw new Error(`${base}: ${res.status} ${await res.text()}`);
    const json = (await res.json()) as { choices: { message: { content: string } }[] };
    return json.choices[0]?.message.content ?? "";
  });
}
const model = arg("model") ?? "gemma4";
const verifier = url ? localVerifier(url, model) : createSystemAi(env).verifier;

const todo = samples.filter((x) => !only || x.name.includes(only));
let wrong = 0;
const run = async (x: (typeof samples)[number]) => {
  const started = Date.now();
  const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
  try {
    const r = await verifier.verify({
      kind: x.kind as "article" | "agent",
      lang: x.lang as "en" | "vi",
      title: x.title,
      promptText: x.text,
      model: x.kind === "article" ? "" : "Any LLM",
      tags: [],
      ...(x.skill
        ? { skill: { type: x.skill, description: x.description ?? "", file: x.file } }
        : {}),
    });
    const ok = r.verdict === x.expect;
    if (!ok) wrong++;
    console.warn(
      `${ok ? "ok   " : "WRONG"} ${r.verdict} · ${x.name} · ${seconds()}\n      ${r.reasons.join(" ")}`,
    );
  } catch (err) {
    wrong++;
    console.warn(`ERROR ${x.name} · ${seconds()} · ${err instanceof Error ? err.message : err}`);
  }
};
// Three at a time: quick, and far from the provider's rate limit.
const queue = [...todo];
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let x = queue.shift(); x; x = queue.shift()) await run(x);
  }),
);
console.warn(
  `\n${todo.length - wrong}/${todo.length} as expected (${url ? model : env.AI_PROVIDER === "cloudflare" ? "Workers AI" : "mock"})`,
);
process.exitCode = wrong ? 1 : 0;
