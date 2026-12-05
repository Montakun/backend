import { createApi } from "./http/app";

// Entry point for Vercel (zero-config Hono): every route lives under /api.
// Locally, `pnpm dev` runs the same app through src/standalone.ts on port 4000.
export default createApi();
