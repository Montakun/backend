import { z } from "zod";

/**
 * Backend environment, validated once. Secrets are read here and nowhere else
 * (ESLint blocks process.env.<SECRET> in every other file).
 */
const schema = z
  .object({
    DATA_SOURCE: z.enum(["mock", "supabase"]).default("mock"),
    /** Mock mode only: pretend the seed author "minhthu" is signed in, to preview owner-only UI. */
    MOCK_VIEWER: z.enum(["0", "1"]).default("0"),
    NEXT_PUBLIC_SUPABASE_URL: z.url().optional(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
    VIDEO_PROVIDER: z.string().default("mock"),
    CRON_SECRET: z.string().min(16).optional(),
  })
  .superRefine((env, ctx) => {
    if (
      env.DATA_SOURCE === "supabase" &&
      (!env.NEXT_PUBLIC_SUPABASE_URL || !env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "DATA_SOURCE=supabase needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY",
      });
  });

export type BackendEnv = z.infer<typeof schema>;

let cached: BackendEnv | undefined;
export function backendEnv(source: Record<string, string | undefined> = process.env): BackendEnv {
  if (source !== process.env) return schema.parse(source);
  cached ??= schema.parse(process.env);
  return cached;
}

/** Public Supabase settings, or null when Supabase is not set up (mock mode). */
export function supabaseConfig(env: BackendEnv = backendEnv()) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && key ? { url, key } : null;
}
