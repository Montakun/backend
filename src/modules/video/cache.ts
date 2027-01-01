import { and, eq, isNull, sql } from "drizzle-orm";
import { schema as s, type Db } from "../../db";

type Asset = typeof s.assets.$inferSelect;

/** The clip made earlier from the same request, unless its owner removed it. */
export async function cachedClip(db: Db, hash: string): Promise<Asset | null> {
  const [hit] = await db
    .select({ asset: s.assets })
    .from(s.promptCache)
    .innerJoin(s.assets, eq(s.assets.id, s.promptCache.assetId))
    .where(
      and(eq(s.promptCache.hash, hash), eq(s.assets.status, "ready"), isNull(s.assets.deletedAt)),
    );
  return hit?.asset ?? null;
}

export async function countCacheHit(db: Db, hash: string, now: Date): Promise<void> {
  await db
    .update(s.promptCache)
    .set({ hitCount: sql`${s.promptCache.hitCount} + 1`, lastHitAt: now })
    .where(eq(s.promptCache.hash, hash));
}

/** The newest clip wins, so "generate again" also changes what the next person gets. */
export async function rememberClip(db: Db, hash: string, assetId: string): Promise<void> {
  await db
    .insert(s.promptCache)
    .values({ hash, assetId })
    .onConflictDoUpdate({ target: s.promptCache.hash, set: { assetId } });
}
