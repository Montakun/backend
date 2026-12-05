import { formatSerial } from "../../shared/core";
import {
  decodeCursor,
  encodeCursor,
  FEED_PAGE_SIZE,
  type FeedPage,
  type FeedQuery,
  type PromptCard,
  type PromptDetail,
  type PromptRepository,
} from "./types";
import { SEED, SEED_LATEST_SERIAL, seedLang, slugify } from "./seed";

/** In-memory repository: zero setup, no network, deterministic. Default when DATA_SOURCE=mock. */
export function createMockRepository(now = new Date("2026-12-04T09:00:00Z")): PromptRepository {
  const rows = SEED.map((r, i) => {
    const serial = SEED_LATEST_SERIAL - i;
    const id = `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
    const lang = seedLang(r);
    const detail: PromptDetail = {
      id,
      serial,
      slug: `${slugify(r.titleEn)}-${serial}`,
      kind: r.kind,
      title: lang === "vi" ? r.titleVi : r.titleEn,
      titleTranslations: { en: r.titleEn, vi: r.titleVi },
      lang,
      model: r.model,
      spec: r.spec,
      author: { id: `author-${r.handle}`, handle: r.handle, displayName: r.author },
      likeCount: r.likes,
      likedByViewer: false,
      wide: Boolean(r.wide),
      media: {
        kind: r.kind === "video" ? "video" : r.kind === "image" ? "image" : "screenshot",
        src: `/seed/${r.img}.jpg`,
        width: r.width,
        height: r.height,
        ...(r.duration ? { duration: r.duration } : {}),
      },
      publishedAt: new Date(now.getTime() - i * 5 * 3_600_000).toISOString(),
      promptText: r.prompt,
      translation: { lang: lang === "vi" ? "en" : "vi", text: r.translation },
      params: {
        ...(r.spec.aspect ? { aspect: r.spec.aspect } : {}),
        ...(r.spec.seconds ? { seconds: r.spec.seconds } : {}),
        ...(r.spec.label ? { stack: r.spec.label } : {}),
      },
      seed: (i * 7919 + 1301) % 99_991,
      copyCount: Math.round(r.likes * 0.38),
      remixCount: (i % 5) + 2,
      license: "cc-by-4.0",
      remixChain: [],
    };
    return detail;
  });
  const likes = new Map<string, Set<string>>();
  const card = (d: PromptDetail, viewerId?: string): PromptCard => {
    const liked = viewerId ? (likes.get(d.id)?.has(viewerId) ?? false) : false;
    return {
      id: d.id,
      serial: d.serial,
      slug: d.slug,
      kind: d.kind,
      title: d.title,
      titleTranslations: d.titleTranslations,
      lang: d.lang,
      model: d.model,
      spec: d.spec,
      author: d.author,
      likeCount: d.likeCount,
      likedByViewer: liked,
      wide: d.wide,
      media: d.media,
      publishedAt: d.publishedAt,
    };
  };

  return {
    async feed({
      kind,
      q,
      cursor,
      limit = FEED_PAGE_SIZE,
      viewerId,
    }: FeedQuery): Promise<FeedPage> {
      const needle = q?.trim().toLowerCase();
      let list = rows.filter(
        (r) =>
          (!kind || r.kind === kind) &&
          (!needle ||
            [
              r.title,
              ...Object.values(r.titleTranslations),
              r.promptText,
              r.translation?.text,
              r.model,
              r.author.displayName,
              formatSerial(r.serial),
            ]
              .join(" ")
              .toLowerCase()
              .includes(needle)),
      );
      const after = cursor ? decodeCursor(cursor) : null;
      if (after) {
        const idx = list.findIndex((r) => r.id === after.id);
        list = idx >= 0 ? list.slice(idx + 1) : [];
      }
      const page = list.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((r) => card(r, viewerId)),
        nextCursor: list.length > limit && last ? encodeCursor(last) : null,
      };
    },
    async bySlug(slug, viewerId) {
      const i = rows.findIndex((r) => r.slug === slug);
      const d = rows[i];
      if (!d) return null;
      const pick = (o: number) => card(rows[(i + o) % rows.length]!, viewerId);
      return {
        ...d,
        ...card(d, viewerId),
        remixChain: [pick(3), card(d, viewerId), pick(5), pick(8)],
      };
    },
    async latestSerial() {
      return Math.max(...rows.map((r) => r.serial));
    },
    async toggleLike(promptId, viewerId) {
      const row = rows.find((r) => r.id === promptId);
      if (!row) throw new Error("NOT_FOUND");
      const set = likes.get(promptId) ?? new Set<string>();
      likes.set(promptId, set);
      const liked = !set.has(viewerId);
      if (liked) set.add(viewerId);
      else set.delete(viewerId);
      row.likeCount += liked ? 1 : -1;
      return { liked, likeCount: row.likeCount };
    },
    async recordCopy(promptId) {
      const row = rows.find((r) => r.id === promptId);
      if (row) row.copyCount += 1;
    },
    async creditEarnedBy(promptId, ownerId) {
      const row = rows.find((r) => r.id === promptId);
      return row && row.author.id === ownerId ? 120 : 0;
    },
  };
}
