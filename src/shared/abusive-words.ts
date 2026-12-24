/**
 * Insults and swear words that stop a feedback message or a public model name before it is saved, so the
 * person can reword it. Vietnamese words are compared WITH their tone marks: without them "lồn" is "lon"
 * (can) and "ngữ" is "ngu". Only clear cases belong here; the LLM check catches the rest.
 */
const ABUSIVE = [
  // Vietnamese
  "địt",
  "đụ",
  "lồn",
  "cặc",
  "buồi",
  "đĩ",
  "đéo",
  "đm",
  "đ m",
  "đmm",
  "đcm",
  "đkm",
  "đ c m",
  "vcl",
  "vkl",
  "óc chó",
  "chó đẻ",
  "đồ chó",
  "đồ ngu",
  "thằng ngu",
  "con ngu",
  "lũ ngu",
  "bọn ngu",
  "ngu như",
  "ngu vậy",
  "ngu thế",
  "mất dạy",
  "khốn nạn",
  "súc vật",
  "câm mồm",
  "cút đi",
  // Vietnamese typed without tone marks, only where it cannot mean something else
  "dit me",
  "dit con me",
  "du ma",
  "du me",
  "oc cho",
  "thang ngu",
  // English
  "fuck",
  "fucks",
  "fucked",
  "fucker",
  "fuckers",
  "fucking",
  "motherfucker",
  "motherfuckers",
  "motherfucking",
  "bullshit",
  "piece of shit",
  "bitch",
  "bitches",
  "asshole",
  "assholes",
  "cunt",
  "cunts",
  "dickhead",
  "retard",
  "retarded",
  "faggot",
  "nigger",
  "nigga",
  "stfu",
  "kys",
  "kill yourself",
  "you idiot",
  "you idiots",
  "you moron",
  "you morons",
];

const normalize = (text: string) =>
  ` ${text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    // "fuuuuck" → "fuck". Only runs of three or more: "good" and "xoong" stay.
    .replace(/(\p{L})\1{2,}/gu, "$1")
    .trim()} `;

/** The insults and swear words found in a text, [] when it is fine. */
export function abusiveWords(text: string): string[] {
  const t = normalize(text);
  return ABUSIVE.filter((w) => t.includes(` ${w} `));
}
