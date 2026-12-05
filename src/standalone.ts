import { serve } from "@hono/node-server";
import { createApi } from "./http/app";

// Runs the backend on its own (default port 4000), for API work without a frontend
// or for hosting it apart from Vercel later. Same code as the /api mount in the frontends.
try {
  process.loadEnvFile(".env"); // backend/.env, optional
} catch {
  // no .env: mock defaults
}
const port = Number(process.env.PORT ?? 4000);
serve({ fetch: createApi().fetch, port }, (info) => {
  // eslint-disable-next-line no-console -- startup line for the standalone server
  console.log(`Montaku backend on http://localhost:${info.port}/api/health`);
});
