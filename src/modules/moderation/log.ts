import { schema as s, type Db } from "../../db";

type Action = (typeof s.moderationAction.enumValues)[number];
type Target = (typeof s.reportTarget.enumValues)[number];

/** One row in moderation_actions: the audit log admins export (actor null = automatic). */
export async function logModerationAction(
  db: Db,
  a: {
    actorId: string | null;
    targetType: Target;
    targetId: string;
    action: Action;
    reason?: string;
    meta?: Record<string, unknown>;
    at?: Date;
  },
) {
  await db.insert(s.moderationActions).values({
    actorId: a.actorId,
    targetType: a.targetType,
    targetId: a.targetId,
    action: a.action,
    reason: a.reason ?? null,
    meta: a.meta ?? {},
    ...(a.at ? { createdAt: a.at } : {}),
  });
}
