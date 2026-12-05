import type { SupabaseClient } from "@supabase/supabase-js";
import { backendEnv, type BackendEnv } from "./env";
import { loadViewer, type Viewer } from "./modules/accounts";
import { promptRepository } from "./modules/prompts";

export interface ServiceDeps {
  /** Supabase client bound to the caller's session (RLS applies), or null in mock mode. */
  supabase: SupabaseClient | null;
  env?: BackendEnv;
}

/**
 * Everything one request may use. Built once per request by the HTTP layer
 * or by a frontend's server code, so the viewer is looked up at most once.
 */
export function createServices({ supabase, env = backendEnv() }: ServiceDeps) {
  let viewer: Promise<Viewer | null> | undefined;
  return {
    dataSource: env.DATA_SOURCE,
    prompts: promptRepository(env, supabase),
    viewer: () => (viewer ??= loadViewer(env, supabase)),
  };
}

export type Services = ReturnType<typeof createServices>;
