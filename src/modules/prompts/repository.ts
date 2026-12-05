import type { SupabaseClient } from "@supabase/supabase-js";
import { createR2, r2ConfigFromEnv } from "../../storage";
import type { BackendEnv } from "../../env";
import { createMockRepository } from "./mock-repository";
import { createSupabaseRepository } from "./supabase-repository";
import type { PromptRepository } from "./types";

// One mock store per process so likes persist across requests in dev.
const globalMock = globalThis as unknown as { __montakuMock?: PromptRepository };

/** Picks the data source from DATA_SOURCE (default "mock"). */
export function promptRepository(
  env: BackendEnv,
  supabase: SupabaseClient | null,
): PromptRepository {
  if (env.DATA_SOURCE === "mock") {
    globalMock.__montakuMock ??= createMockRepository();
    return globalMock.__montakuMock;
  }
  if (!supabase) throw new Error("DATA_SOURCE=supabase but no Supabase client was given");
  const r2 = r2ConfigFromEnv();
  const publicUrl = r2 ? createR2(r2).publicUrl : (key: string) => `/${key}`;
  return createSupabaseRepository(supabase, publicUrl);
}
