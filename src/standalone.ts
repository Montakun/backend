import { serve } from "@hono/node-server";
import { createApi, warmModels } from "./http/app";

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
const { database, env } = await app.ready();
await warmModels(env);
const server = serve(
  { fetch: app.fetch, port, hostname: process.env.HOST ?? "0.0.0.0" },
  (info) => {
    // eslint-disable-next-line no-console -- startup line for the standalone server
    console.log(`Montakun backend on http://localhost:${info.port}/api/health`);
  },
);
// A client that sends its request drop by drop must not hold a connection for minutes.
if ("requestTimeout" in server) {
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;
}

// docker stop / Ctrl-C: stop taking connections, close the database pool, then exit.
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    server.close(() => {
      void database.close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  });
