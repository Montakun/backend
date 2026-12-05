import type { PromptLang } from "./kinds";

// Letters that only appear in Vietnamese (plain "đ" plus every tone-marked vowel).
const VI_CHARS = /[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i;

/**
 * Best-guess language of a prompt. The author confirms it in the post form
 * (SRS screen "Đăng prompt"), so this only pre-fills the field.
 */
export function detectPromptLang(text: string): PromptLang {
  const letters = text.normalize("NFC").match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return "en";
  const vi = letters.filter((c) => VI_CHARS.test(c)).length;
  return vi / letters.length >= 0.03 ? "vi" : "en";
}

/**
 * Same folding as Postgres unaccent(): "phở" → "pho", "Đà Lạt" → "Da Lat".
 * Search queries are folded so they match prompts.search_tsv.
 */
export function foldDiacritics(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
}
