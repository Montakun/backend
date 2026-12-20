import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db";
import { schema as s } from "../../db";
import {
  DEFAULT_CREDIT_PARAMS,
  DEFAULT_LIKE_WEIGHT_PARAMS,
  LIMITS,
  type CreditParams,
} from "../../shared/core";

/**
 * app_settings (SRS "14" §2): defaults the admin page can change without a deploy.
 * Every key has a schema; unknown keys are refused.
 */
export const SETTING_SCHEMAS = {
  like_milestones: z
    .array(
      z.object({ validLikes: z.number().int().positive(), credit: z.number().int().positive() }),
    )
    .min(1)
    .max(10),
  credit_hold_days: z.number().int().min(0).max(90),
  credit_user_monthly_cap: z.number().int().min(0),
  credit_global_monthly_budget: z.number().int().min(0),
  like_min_account_age_days: z.number().int().min(0).max(365),
  report_hide_threshold: z.number().int().min(1).max(100),
  posts_per_day: z.number().int().min(1).max(1000),
  user_daily_quota: z.number().int().min(0),
  team_daily_quota: z.number().int().min(0),
  budget_usd: z.number().min(0),
  signup_credit: z.number().int().min(0).max(100),
  try_run_cost: z.number().int().min(1).max(100),
  share_reward_credit: z.number().int().min(0).max(100),
  share_reward_daily_cap: z.number().int().min(0).max(50),
  try_chat_messages: z.number().int().min(1).max(50),
  /** Assistant questions with an AI answer that are free each Vietnam day (Phúc 20/12: 10). */
  ask_free_daily: z.number().int().min(0).max(100),
  /** Credit for one more answer after the free ones, only after the person says yes. */
  ask_cost: z.number().int().min(1).max(100),
} as const;
export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type Settings = { [K in SettingKey]: z.infer<(typeof SETTING_SCHEMAS)[K]> };

export const DEFAULT_SETTINGS: Settings = {
  like_milestones: [...DEFAULT_CREDIT_PARAMS.milestones],
  credit_hold_days: DEFAULT_CREDIT_PARAMS.holdDays,
  credit_user_monthly_cap: DEFAULT_CREDIT_PARAMS.userMonthlyCap,
  credit_global_monthly_budget: DEFAULT_CREDIT_PARAMS.globalMonthlyBudget,
  like_min_account_age_days: DEFAULT_LIKE_WEIGHT_PARAMS.minAccountAgeDays,
  report_hide_threshold: 3,
  posts_per_day: LIMITS.postsPerDay,
  user_daily_quota: 10,
  team_daily_quota: 30,
  budget_usd: 20,
  signup_credit: 3,
  try_run_cost: 1,
  share_reward_credit: 1,
  share_reward_daily_cap: 3,
  try_chat_messages: 10,
  ask_free_daily: 10,
  ask_cost: 1,
};

export const settingsPatchSchema = z
  .object(
    Object.fromEntries(Object.entries(SETTING_SCHEMAS).map(([k, v]) => [k, v.optional()])) as {
      [K in SettingKey]: z.ZodOptional<(typeof SETTING_SCHEMAS)[K]>;
    },
  )
  .strict();

/** Stored values over defaults; a malformed stored value falls back to the default. */
export async function loadSettings(db: Db): Promise<Settings> {
  const rows = await db.select().from(s.appSettings);
  const out = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  for (const r of rows) {
    const schema = SETTING_SCHEMAS[r.key as SettingKey];
    if (!schema) continue;
    const parsed = schema.safeParse(r.value);
    if (parsed.success) out[r.key] = parsed.data;
  }
  return out as Settings;
}

export async function saveSettings(db: Db, patch: Partial<Settings>): Promise<void> {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (!entries.length) return;
  await db
    .insert(s.appSettings)
    .values(entries.map(([key, value]) => ({ key, value })))
    .onConflictDoUpdate({
      target: s.appSettings.key,
      set: { value: sql`excluded.value`, updatedAt: sql`now()` },
    });
}

export function creditParams(st: Settings): CreditParams {
  return {
    milestones: [...st.like_milestones].sort((a, b) => a.validLikes - b.validLikes),
    holdDays: st.credit_hold_days,
    userMonthlyCap: st.credit_user_monthly_cap,
    globalMonthlyBudget: st.credit_global_monthly_budget,
  };
}
