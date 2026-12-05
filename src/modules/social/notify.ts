import { schema as s, type Db } from "../../db";

export const NOTIFICATION_TYPES = [
  "like_milestone",
  "comment",
  "follow",
  "credit_available",
  "report_result",
  "moderation",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** In-app notification (PR-SO-03). Never notifies people about their own actions. */
export async function notify(
  db: Db,
  n: {
    userId: string;
    type: NotificationType;
    actorId?: string | null;
    promptId?: string | null;
    data?: Record<string, unknown>;
    at?: Date;
  },
) {
  if (n.actorId && n.actorId === n.userId) return;
  await db.insert(s.notifications).values({
    userId: n.userId,
    kind: n.type,
    actorId: n.actorId ?? null,
    promptId: n.promptId ?? null,
    payload: n.data ?? {},
    ...(n.at ? { createdAt: n.at } : {}),
  });
}
