import { foldDiacritics, type PromptKind, type PromptLang } from "../../shared/core";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decodeCursor,
  encodeCursor,
  FEED_PAGE_SIZE,
  type PromptCard,
  type PromptDetail,
  type PromptRepository,
} from "./types";

/**
 * Supabase-backed repository. Every call goes through the visitor's session, so RLS decides
 * what is visible (published prompts for everyone, drafts for their author).
 */
interface PromptRow {
  id: string;
  serial: number;
  slug: string;
  kind: PromptKind;
  title: string;
  prompt_text: string;
  negative_prompt: string | null;
  lang: PromptLang;
  translations: Partial<Record<PromptLang, { title: string; prompt: string }>>;
  model: string;
  params: Record<string, string | number>;
  license: string;
  like_count: number;
  copy_count: number;
  remix_count: number;
  published_at: string;
  author: { id: string; handle: string; display_name: string } | null;
  media: {
    kind: "image" | "video" | "screenshot";
    storage_key: string;
    width: number;
    height: number;
    duration_sec: number | null;
    position: number;
  }[];
}

const SELECT = `id, serial, slug, kind, title, prompt_text, negative_prompt, lang, translations, model,
  params, license, like_count, copy_count, remix_count, published_at,
  author:profiles!prompts_author_id_profiles_id_fk(id, handle, display_name),
  media:prompt_media(kind, storage_key, width, height, duration_sec, position)`;

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export function createSupabaseRepository(
  db: SupabaseClient,
  publicUrl: (key: string) => string,
): PromptRepository {
  const toCard = (r: PromptRow, liked: Set<string>): PromptCard => {
    const m = [...r.media].sort((a, b) => a.position - b.position)[0];
    const other: PromptLang = r.lang === "vi" ? "en" : "vi";
    const aspect = typeof r.params.aspect === "string" ? r.params.aspect : undefined;
    const seconds = typeof r.params.seconds === "number" ? r.params.seconds : undefined;
    return {
      id: r.id,
      serial: r.serial,
      slug: r.slug,
      kind: r.kind,
      title: r.title,
      titleTranslations: {
        [r.lang]: r.title,
        ...(r.translations[other] ? { [other]: r.translations[other]!.title } : {}),
      },
      lang: r.lang,
      model: r.model,
      spec: { aspect, seconds, label: aspect ? undefined : String(r.params.stack ?? r.kind) },
      author: {
        id: r.author?.id ?? "",
        handle: r.author?.handle ?? "",
        displayName: r.author?.display_name ?? "",
      },
      likeCount: r.like_count,
      likedByViewer: liked.has(r.id),
      wide: aspect === "16:9" || aspect === "4:3",
      media: {
        kind: m?.kind ?? "image",
        src: m ? publicUrl(m.storage_key) : "",
        width: m?.width ?? 4,
        height: m?.height ?? 5,
        ...(m?.duration_sec ? { duration: mmss(m.duration_sec) } : {}),
      },
      publishedAt: r.published_at,
    };
  };

  async function likedSet(viewerId: string | undefined, ids: string[]) {
    if (!viewerId || ids.length === 0) return new Set<string>();
    const { data } = await db
      .from("likes")
      .select("prompt_id")
      .eq("user_id", viewerId)
      .in("prompt_id", ids);
    return new Set((data ?? []).map((d: { prompt_id: string }) => d.prompt_id));
  }

  return {
    async feed({ kind, q, cursor, limit = FEED_PAGE_SIZE, viewerId }) {
      let query = db
        .from("prompts")
        .select(SELECT)
        .eq("status", "published")
        .order("published_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit + 1);
      if (kind) query = query.eq("kind", kind);
      // search_tsv is built from unaccent(...), so fold the query the same way.
      if (q)
        query = query.textSearch("search_tsv", foldDiacritics(q), {
          type: "websearch",
          config: "simple",
        });
      const after = cursor ? decodeCursor(cursor) : null;
      if (after)
        query = query.or(
          `published_at.lt.${after.publishedAt},and(published_at.eq.${after.publishedAt},id.lt.${after.id})`,
        );
      const { data, error } = await query.returns<PromptRow[]>();
      if (error) throw error;
      const rows = data ?? [];
      const page = rows.slice(0, limit);
      const liked = await likedSet(
        viewerId,
        page.map((r) => r.id),
      );
      const items = page.map((r) => toCard(r, liked));
      const last = items.at(-1);
      return { items, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
    },
    async bySlug(slug, viewerId) {
      const { data, error } = await db
        .from("prompts")
        .select(SELECT)
        .eq("slug", slug)
        .maybeSingle<PromptRow>();
      if (error) throw error;
      if (!data) return null;
      const liked = await likedSet(viewerId, [data.id]);
      const other: PromptLang = data.lang === "vi" ? "en" : "vi";
      const tr = data.translations[other];
      const card = toCard(data, liked);
      const detail: PromptDetail = {
        ...card,
        promptText: data.prompt_text,
        ...(data.negative_prompt ? { negativePrompt: data.negative_prompt } : {}),
        ...(tr ? { translation: { lang: other, text: tr.prompt } } : {}),
        params: data.params,
        ...(typeof data.params.seed === "number" ? { seed: data.params.seed } : {}),
        copyCount: data.copy_count,
        remixCount: data.remix_count,
        license: data.license,
        remixChain: [],
      };
      return detail;
    },
    async latestSerial() {
      const { data } = await db.rpc("latest_ticket_serial");
      return typeof data === "number" ? data : 0;
    },
    async toggleLike(promptId, viewerId, dwellMs) {
      const { data, error } = await db.rpc("toggle_like", {
        p_prompt_id: promptId,
        p_dwell_ms: Math.round(dwellMs),
      });
      if (error) throw error;
      void viewerId; // the RPC reads auth.uid(); never trust a client-sent user id
      return data as { liked: boolean; likeCount: number };
    },
    async recordCopy(promptId) {
      await db.rpc("record_copy", { p_prompt_id: promptId });
    },
    async creditEarnedBy(promptId, ownerId) {
      // RLS lets a user read only their own ledger rows.
      const { data } = await db
        .from("credit_ledger")
        .select("amount")
        .eq("user_id", ownerId)
        .eq("source->>prompt_id", promptId)
        .neq("status", "revoked");
      return (data ?? []).reduce((s: number, r: { amount: number }) => s + r.amount, 0);
    },
  };
}
