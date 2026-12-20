import { foldDiacritics } from "../../shared/core";
import type { Embedder } from "../tryrun";

/**
 * Embedding bake-off (Phúc 20/12: "thử cả 2 rồi chọn"): EmbeddingGemma vs bge-m3 on the same
 * documents and the same 50 questions. A question's relevant documents are the ones whose
 * folded text has one of its keywords (and the right kind, when given). Questions with no
 * relevant document in the corpus are skipped and listed, so the score is never inflated.
 */

export interface EvalQuestion {
  q: string;
  lang: "en" | "vi";
  /** Any of these words (folded, lower case) in a document makes it relevant. */
  any: string[];
  kind?: "image" | "video" | "app" | "agent" | "skill";
}

export interface EvalDoc {
  id: string;
  kind: "image" | "video" | "app" | "agent" | "skill";
  /** The text that gets embedded (same format as indexEmbeddings). */
  text: string;
}

export interface EvalReport {
  model: string;
  questions: number;
  skipped: string[];
  hitAt1: number;
  hitAt5: number;
  mrrAt10: number;
  /** Mean number of relevant documents in the top 5. */
  precisionAt5: number;
  embedMs: number;
  /** Characters embedded (documents + questions), to estimate Neurons. */
  chars: number;
  perQuestion: { q: string; rank: number | null; top: string[] }[];
}

const fold = (t: string) => foldDiacritics(t).toLowerCase();

export function relevant(q: EvalQuestion, d: EvalDoc) {
  if (q.kind && q.kind !== d.kind) return false;
  const text = fold(d.text);
  return q.any.some((w) => text.includes(fold(w)));
}

const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(na * nb) || 1);
};

export async function evaluate(
  embedder: Embedder,
  docs: EvalDoc[],
  questions: EvalQuestion[],
): Promise<EvalReport> {
  const usable = questions.filter((q) => docs.some((d) => relevant(q, d)));
  const skipped = questions.filter((q) => !usable.includes(q)).map((q) => q.q);
  const t0 = Date.now();
  const dv = await embedder.embed(
    docs.map((d) => d.text),
    "document",
  );
  const qv = await embedder.embed(
    usable.map((q) => q.q),
    "query",
  );
  const embedMs = Date.now() - t0;

  let h1 = 0;
  let h5 = 0;
  let mrr = 0;
  let p5 = 0;
  const perQuestion: EvalReport["perQuestion"] = [];
  usable.forEach((q, i) => {
    const ranked = docs
      .map((d, j) => ({ d, s: cosine(qv[i]!, dv[j]!) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.d);
    const idx = ranked.findIndex((d) => relevant(q, d));
    const rank = idx === -1 ? null : idx + 1;
    if (rank === 1) h1++;
    if (rank !== null && rank <= 5) h5++;
    if (rank !== null && rank <= 10) mrr += 1 / rank;
    p5 += ranked.slice(0, 5).filter((d) => relevant(q, d)).length / 5;
    perQuestion.push({
      q: q.q,
      rank,
      top: ranked.slice(0, 3).map((d) => d.text.split("\n")[0]!.slice(0, 60)),
    });
  });
  const n = usable.length || 1;
  const round = (x: number) => Math.round((x / n) * 1000) / 1000;
  return {
    model: embedder.model,
    questions: usable.length,
    skipped,
    hitAt1: round(h1),
    hitAt5: round(h5),
    mrrAt10: round(mrr),
    precisionAt5: round(p5),
    embedMs,
    chars: docs.reduce((a, d) => a + d.text.length, 0) + usable.reduce((a, q) => a + q.q.length, 0),
    perQuestion,
  };
}

/** Markdown table of several reports, best MRR first. */
export function reportMarkdown(reports: EvalReport[], neuronsPerMTokens: Record<string, number>) {
  const rows = [...reports].sort((a, b) => b.mrrAt10 - a.mrrAt10);
  const lines = [
    "| Model | Questions | Hit@1 | Hit@5 | MRR@10 | P@5 | Time | ~Neurons |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => {
      // About 4 characters per token for EN/VI text.
      const neurons = ((r.chars / 4) * (neuronsPerMTokens[r.model] ?? 0)) / 1e6;
      return `| ${r.model} | ${r.questions} | ${r.hitAt1} | ${r.hitAt5} | ${r.mrrAt10} | ${r.precisionAt5} | ${(r.embedMs / 1000).toFixed(1)} s | ${neurons.toFixed(1)} |`;
    }),
  ];
  const skipped = rows[0]?.skipped ?? [];
  if (skipped.length)
    lines.push("", `Skipped (no relevant document in the data): ${skipped.join("; ")}`);
  for (const r of rows) {
    lines.push("", `### ${r.model}: misses`);
    const misses = r.perQuestion.filter((p) => p.rank === null || p.rank > 5);
    lines.push(
      ...(misses.length
        ? misses.map((m) => `- ${m.q} → rank ${m.rank ?? "none"}; top: ${m.top.join(" / ")}`)
        : ["- none"]),
    );
  }
  return lines.join("\n");
}
