import type { PromptLang } from "./core";

/** One line per language: what a prompt or skill is for. Shown on cards. */
export type Purpose = Partial<Record<PromptLang, string>>;

/** Longest line kept, whoever wrote it. The LLM is asked for shorter ones. */
export const PURPOSE_MAX = 140;

/** One tidy line of at most PURPOSE_MAX characters: whole sentences if they fit, else whole words. */
export function shortPurpose(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= PURPOSE_MAX) return line;
  const start = line.slice(0, PURPOSE_MAX + 1);
  const sentence = start.search(/[.!?。！？](?=\s[^.!?]*$)/);
  if (sentence >= 30) return line.slice(0, sentence + 1);
  const cut = line.slice(0, PURPOSE_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > 30 ? space : undefined).replace(/[\s,;:.–—-]+$/, "")}…`;
}

/**
 * The `description` of a skill or agent file (YAML front matter), or "". Reads the forms these
 * files use: plain, quoted, and block (`>` or `|`) scalars, over one or more lines. The text may be
 * cut anywhere (cards only load the start of a prompt).
 */
export function frontMatterDescription(text: string): string {
  if (!/^---\r?\n/.test(text)) return "";
  const lines = text.split(/\r?\n/).slice(1);
  const end = lines.findIndex((l) => /^---\s*$/.test(l));
  const head = end === -1 ? lines : lines.slice(0, end);
  const at = head.findIndex((l) => /^description:/i.test(l));
  if (at === -1) return "";
  const first = head[at]!.replace(/^description:\s*/i, "");
  const rest: string[] = [];
  for (const l of head.slice(at + 1)) {
    if (l.trim() && !/^\s/.test(l)) break; // the next key
    rest.push(l.trim());
  }
  const block = /^[>|][+-]?\d*\s*$/.test(first);
  const value = (block ? rest : [first, ...rest]).join(" ").trim();
  const quote = block ? "" : value[0];
  if (quote === '"')
    return value
      .slice(1)
      .replace(/"\s*$/, "")
      .replace(/\\(["\\])/g, "$1");
  if (quote === "'") return value.slice(1).replace(/'\s*$/, "").replaceAll("''", "'");
  return value;
}

/** Lines from outside (LLM, pipeline) made safe to store: short, one line, no links, no markup. */
export function cleanPurpose(raw: { en?: unknown; vi?: unknown }): Purpose {
  const out: Purpose = {};
  for (const lang of ["en", "vi"] as const) {
    const v = raw[lang];
    if (typeof v !== "string" || /https?:|www\.|<[a-z/]/i.test(v)) continue;
    const line = shortPurpose(v);
    if (line.length >= 8) out[lang] = line;
  }
  return out;
}

/**
 * What a card says the prompt is for: the stored lines, else the description that came with the
 * skill file, in the language of the prompt.
 */
export function purposeOf(p: {
  purpose: Purpose;
  lang: PromptLang;
  params: Record<string, unknown>;
  promptText: string;
}): Purpose | undefined {
  if (p.purpose.en || p.purpose.vi) return p.purpose;
  const given = p.params.description;
  const text = shortPurpose(
    typeof given === "string" && given.trim() ? given : frontMatterDescription(p.promptText),
  );
  return text ? { [p.lang]: text } : undefined;
}
