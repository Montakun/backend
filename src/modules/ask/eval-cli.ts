import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { openPglite, openPostgres, rowsOf, applyMigrations, seedDatabase } from "../../db";
import { backendEnv } from "../../env";
import { cloudflareEmbedder, cloudflareRunner, mockEmbedder, type Embedder } from "../tryrun";
import { evaluate, reportMarkdown, type EvalDoc, type EvalQuestion } from "./eval";
import questions from "./eval-questions.json" with { type: "json" };
import { promptDoc, skillDoc } from "./service";

/**
 * pnpm eval:embed [--mock] [--out report.md]
 * Compares the embedding candidates on the published prompts and skills of DATABASE_URL
 * (or the seed data in a throwaway PGlite). Needs CF_ACCOUNT_ID + CF_AI_TOKEN unless --mock.
 * Cost: both models together use well under 1 % of the 10,000 free Neurons a day.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // no .env
}
const args = process.argv.slice(2);
const mock = args.includes("--mock");
const out = args[args.indexOf("--out") + 1];
const env = backendEnv();

/** Workers AI prices (Neurons per 1M input tokens), developers.cloudflare.com, 2026-12. */
const PRICES: Record<string, number> = {
  "@cf/google/embeddinggemma-300m": 154,
  "@cf/baai/bge-m3": 1075,
};

const database = env.DATABASE_URL ? openPostgres(env.DATABASE_URL) : await openPglite();
if (!env.DATABASE_URL) {
  await applyMigrations(database);
  await seedDatabase(database.db);
}
try {
  const prompts = await rowsOf<{
    id: string;
    title: string;
    kind: EvalDoc["kind"];
    model: string;
    text: string;
    tags: string[] | null;
  }>(
    database.db,
    sql`select p.id, p.title, p.kind::text as kind, p.model, p.prompt_text as text,
        (select array_agg(t.name order by t.name) from prompt_tags pt join tags t on t.id = pt.tag_id
          where pt.prompt_id = p.id) as tags
      from prompts p where p.status = 'published' and p.deleted_at is null`,
  );
  const skills = await rowsOf<{
    id: string;
    name: string;
    kind: string;
    description: string | null;
  }>(database.db, sql`select id, name, kind::text as kind, description from skills`);
  const docs: EvalDoc[] = [
    ...prompts.map((r) => ({
      id: r.id,
      kind: r.kind,
      text: promptDoc({ ...r, tags: r.tags ?? [] }),
    })),
    ...skills.map((r) => ({ id: r.id, kind: "skill" as const, text: skillDoc(r) })),
  ];
  let embedders: Embedder[];
  if (mock) embedders = [mockEmbedder()];
  else {
    if (!env.CF_ACCOUNT_ID || !env.CF_AI_TOKEN)
      throw new Error("Set CF_ACCOUNT_ID and CF_AI_TOKEN");
    const run = cloudflareRunner(env.CF_ACCOUNT_ID, env.CF_AI_TOKEN);
    embedders = Object.keys(PRICES).map((m) => cloudflareEmbedder(run, m));
  }
  const reports = [];
  for (const e of embedders) {
    console.warn(
      `embedding ${docs.length} documents + ${questions.length} questions with ${e.model}…`,
    );
    reports.push(await evaluate(e, docs, questions as EvalQuestion[]));
  }
  const md = `# Embedding bake-off (${new Date().toISOString().slice(0, 10)})\n\nData: ${prompts.length} prompts, ${skills.length} skills.\n\n${reportMarkdown(reports, PRICES)}\n`;
  if (out) writeFileSync(out, md);
  process.stdout.write(md);
} finally {
  await database.close();
}
