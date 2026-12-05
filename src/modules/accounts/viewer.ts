import type { SupabaseClient } from "@supabase/supabase-js";
import type { BackendEnv } from "../../env";

/** The signed-in person. Credit fields exist only here, for owner-only UI. */
export interface Viewer {
  id: string;
  handle: string;
  displayName: string;
  credit: { available: number; pending: number };
}

const MOCK_VIEWER: Viewer = {
  id: "author-minhthu",
  handle: "minhthu",
  displayName: "Minh Thư",
  credit: { available: 1240, pending: 120 },
};

export async function loadViewer(
  env: BackendEnv,
  db: SupabaseClient | null,
): Promise<Viewer | null> {
  if (env.DATA_SOURCE === "mock") return env.MOCK_VIEWER === "1" ? MOCK_VIEWER : null;
  if (!db) return null;
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return null;
  const [{ data: profile }, { data: bal }] = await Promise.all([
    db.from("profiles").select("handle, display_name").eq("id", user.id).maybeSingle(),
    db.from("credit_balances").select("available, pending").eq("user_id", user.id).maybeSingle(),
  ]);
  return {
    id: user.id,
    handle: profile?.handle ?? "",
    displayName: profile?.display_name ?? user.email ?? "",
    credit: { available: Number(bal?.available ?? 0), pending: Number(bal?.pending ?? 0) },
  };
}
