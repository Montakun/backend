import { sql } from "drizzle-orm";
import { rowsOf } from "../../db";
import type { AppDeps } from "../../http/types";
import { PROMPT_KINDS, PROMPT_STATUSES } from "../../shared/core";

const DAYS = 14;

/**
 * Numbers for the admin dashboard. "Members" leaves out deleted accounts and the curator account
 * imported prompts are posted under; "contributors" are members with at least one published prompt.
 */
export async function overview(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now().toISOString();
  const curators = sql`(${env.IMPORT_AUTHOR_HANDLE}, 'montakun_curator')`;
  const member = sql`(p.status <> 'deleted' and lower(p.handle) not in ${curators})`;
  const one = async (q: ReturnType<typeof sql>) =>
    Object.fromEntries(
      Object.entries((await rowsOf<Record<string, unknown>>(db, q))[0] ?? {}).map(([k, v]) => [
        k,
        Number(v ?? 0),
      ]),
    );

  const [users, byKind, imported, skills, activity, queues, tryRuns, daily] = await Promise.all([
    one(sql`
      select count(*) filter (where ${member}) as "total",
        count(*) filter (where ${member} and p.created_at > ${now}::timestamptz - interval '7 days') as "new7d",
        count(*) filter (where p.status = 'banned') as "banned",
        count(*) filter (where ${member} and exists (
          select 1 from prompts x where x.author_id = p.id and x.status = 'published' and x.deleted_at is null
        )) as "contributors",
        count(*) filter (where ${member} and p.video_news_at is not null) as "videoNews"
      from profiles p`),
    rowsOf<{ kind: string; status: string; n: string | number; skill: string | number }>(
      db,
      sql`select x.kind::text as kind, x.status::text as status, count(*) as n,
            count(*) filter (where exists (
              select 1 from prompt_skills ps join skills k on k.id = ps.skill_id
              where ps.prompt_id = x.id and k.kind = 'skill_md'
            )) as skill
          from prompts x where x.deleted_at is null group by 1, 2`,
    ),
    one(sql`
      select count(*) filter (where source_url is not null) as "imported",
        count(*) filter (where published_at > ${now}::timestamptz - interval '7 days') as "published7d"
      from prompts where status = 'published' and deleted_at is null`),
    one(sql`select count(*) as "total" from skills`),
    one(sql`
      select (select count(*) from likes) as "likes",
        (select count(*) from saves) as "saves",
        (select count(*) from comments where deleted_at is null) as "comments",
        (select coalesce(sum(copy_count), 0) from prompts where deleted_at is null) as "copies"`),
    one(sql`
      select (select count(distinct r.target_id) from reports r join prompts x on x.id = r.target_id
          where r.target_type = 'prompt' and r.status = 'open' and x.deleted_at is null) as "reports",
        (select count(*) from prompts where status = 'pending_review' and deleted_at is null) as "pending",
        (select count(*) from articles where status = 'pending_review' and deleted_at is null) as "articles",
        (select count(distinct r.target_id) from reports r join comments c on c.id = r.target_id
          where r.target_type = 'comment' and r.status = 'open' and c.deleted_at is null) as "comments"`),
    one(sql`select count(*) as "total" from try_runs`),
    rowsOf<{ day: string; users: string | number; prompts: string | number }>(
      db,
      sql`with d as (
            select generate_series(
              (${now}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date - ${DAYS - 1}::int,
              (${now}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date, interval '1 day')::date as day)
          select to_char(d.day, 'YYYY-MM-DD') as day,
            (select count(*) from profiles p where ${member}
              and (p.created_at at time zone 'Asia/Ho_Chi_Minh')::date = d.day) as users,
            (select count(*) from prompts x where x.status = 'published' and x.deleted_at is null
              and (x.published_at at time zone 'Asia/Ho_Chi_Minh')::date = d.day) as prompts
          from d order by d.day`,
    ),
  ]);

  const published = byKind.filter((r) => r.status === "published");
  const sum = (rows: { n: string | number }[]) => rows.reduce((a, r) => a + Number(r.n), 0);
  const skillPrompts = published
    .filter((r) => r.kind === "agent")
    .reduce((a, r) => a + Number(r.skill), 0);
  const ofKind = Object.fromEntries(
    PROMPT_KINDS.map((k) => [k, sum(published.filter((r) => r.kind === k))]),
  );
  return {
    generatedAt: now,
    users,
    prompts: {
      total: sum(published),
      imported: imported.imported ?? 0,
      byMembers: sum(published) - (imported.imported ?? 0),
      published7d: imported.published7d ?? 0,
      /** Published prompts. The site has one "Agent & Skill" kind; a SKILL.md link makes it a skill. */
      byKind: {
        image: ofKind.image,
        video: ofKind.video,
        app: ofKind.app,
        agent: (ofKind.agent ?? 0) - skillPrompts,
        skill: skillPrompts,
      },
      byStatus: Object.fromEntries(
        PROMPT_STATUSES.map((st) => [st, sum(byKind.filter((r) => r.status === st))]),
      ),
    },
    skills: skills.total,
    activity: { ...activity, tryRuns: tryRuns.total },
    queues,
    daily: daily.map((r) => ({ day: r.day, users: Number(r.users), prompts: Number(r.prompts) })),
    system: { host: env.host, database: deps.database.kind, storage: deps.storage.kind },
  };
}
