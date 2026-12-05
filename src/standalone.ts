import { serve } from "@hono/node-server";
import { createApi } from "./http/app";

// Runs the backend on its own (default port 4000): local work, Docker, any self-hosting.
// Same app as the Vercel entry (src/index.ts).
try {
  process.loadEnvFile(".env"); // backend/.env, optional
} catch {
  // no .env: PGlite + dev sign-in defaults
}
const port = Number(process.env.PORT ?? 4000);
const app = createApi();
// Open the database (and seed PGlite) before taking traffic.
await app.ready();
serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "0.0.0.0" }, (info) => {
  // eslint-disable-next-line no-console -- startup line for the standalone server
  console.log(`Montaku backend on http://localhost:${info.port}/api/health`);
});
