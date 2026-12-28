import type { PromptKind } from "./core";

/**
 * What a newcomer has to have before a prompt or skill works:
 * - chat: paste it into a chat app (ChatGPT, Claude, Gemini…) and it runs;
 * - tool: it runs in another app or needs something installed (Midjourney, Claude Code, ComfyUI…);
 * - key: it needs an API key or token of a service, which may cost money.
 * "unknown" is stored when nothing can be said; it is never sent to clients.
 */
export const NEEDS = ["chat", "tool", "key"] as const;
export type Needs = (typeof NEEDS)[number];
export type StoredNeeds = Needs | "unknown";

/** The field as cards and skills carry it: left out when nothing can be said. */
export const publicNeeds = (n: StoredNeeds | null): { needs?: Needs } =>
  n && n !== "unknown" ? { needs: n } : {};

/** Image and video models people reach from a chat window. */
const CHAT_MODELS =
  /\b(chat ?gpt|gpt[- ]?image|gpt[- ]?\d|dall[·-]?e|nano ?banana|gemini|claude|copilot|grok|any llm)/i;
/** Models with an app, site or local install of their own. */
const TOOL_MODELS =
  /\b(midjourney|niji|kling|hailuo|minimax|seedance|seedream|veo|sora|runway|pika|luma|wan ?\d|hunyuan|flux|stable diffusion|sdxl|sd ?\d|comfyui|ideogram|recraft|leonardo|firefly|krea|n8n|cursor|claude code|codex|v0|lovable|bolt)/i;

const KEY_NAME =
  "[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_?KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|BOT_TOKEN|TOKEN|SECRET_KEY|SECRET|KEY)";
/** The text sets a key up or says it must be there; merely naming keys (security advice) is not enough. */
const KEY_NEEDED = [
  new RegExp(`(?:\\benv"?|environment_variables?|primaryEnv)"?\\s*:[^\\n]{0,40}\\b${KEY_NAME}\\b`),
  new RegExp(`environment_variables:\\s*\\n\\s*- name: ${KEY_NAME}\\b`),
  new RegExp(`\\benv:\\s*\\n(?:\\s*- [A-Z0-9_]+\\s*\\n)*\\s*- ${KEY_NAME}\\b`),
  new RegExp(`\\bexport ${KEY_NAME}=|\\b${KEY_NAME}=\\$`),
  new RegExp(
    `\\b${KEY_NAME}\\b[\`"']{0,2} (?:is |env(?:ironment)? var(?:iable)? )?(?:is )?required\\b`,
  ),
  new RegExp(
    `\\b(?:set|needs?|requires?|configure)\\s+(?:the |your |an? )?[\`"']?${KEY_NAME}\\b`,
    "i",
  ),
  /\b(?:get|create|grab|obtain|generate)\s+(?:an?|your|the)\s+(?:free\s+)?(?:api[ -]?key|access token|bot token)\b/i,
  /\b(?:needs?|requires?|enter|paste|add)\s+(?:an?|your)\s+(?:[\w.]+\s+){0,2}api[ -]?key\b/i,
  /\bapi[ -]?key\s+(?:is\s+)?required\b/i,
  /(?:cần|nhập|dán|lấy|tạo)\s+(?:có\s+)?api[ -]?key/i,
];
const KEY_NOT_NEEDED =
  /\b(?:no|without(?: any| an)?|zero) api[ -]?keys?\b|\bkeyless\b|không cần (?:api[ -]?)?key/i;

/** Signs that an agent file works on files or runs commands, which a chat window cannot do. */
const RUNS_THINGS = [
  /^(?:allowed-)?tools:[ \t]*(?:\[?[ \t]*["'\w]|\n\s*- )/im,
  /\b(?:sub-?agents?|codebase|work(?:ing )?tree|slash command|spec kit|claude code|openclaw)\b/i,
  /```(?:bash|sh|shell|zsh|console|powershell)\b/i,
  /["']?requires["']?\s*:\s*\{?[^}]{0,40}["']?(?:any)?bins["']?/i,
  /\b(?:scripts|references|templates|assets)\/[\w./-]+\.\w+/,
  /(?:^|[\s`(])(?:~\/|\.\/|\.claude\/|\.cursor\/|\.github\/)[\w./-]+/m,
  /\b(?:npx|npm|pnpm|pip3?|uvx?|brew|docker|git|gh|curl|python3?|cargo)\s+(?:-\w+\s+)*[a-z][\w@./-]+/,
  /\bMCP\b/,
];

/** Best guess from the post itself. The author's own choice always wins over it. */
export function guessNeeds(p: {
  kind: PromptKind;
  model: string;
  promptText: string;
  /** Type and start of the workflow or skill file shared with it. */
  skill?: { type: string; file?: string } | null;
}): StoredNeeds {
  if (p.skill?.type === "comfyui_workflow" || p.skill?.type === "workflow") return "tool";
  if (p.kind === "image" || p.kind === "video") {
    // "Video | Claude" is code that Claude writes; the named model decides.
    if (TOOL_MODELS.test(p.model)) return "tool";
    return CHAT_MODELS.test(p.model) ? "chat" : "unknown";
  }
  const text = p.skill?.file ? `${p.promptText}\n${p.skill.file}` : p.promptText;
  if (KEY_NEEDED.some((r) => r.test(text)) && !KEY_NOT_NEEDED.test(text)) return "key";
  if (TOOL_MODELS.test(p.model) || RUNS_THINGS.some((r) => r.test(text))) return "tool";
  return "chat";
}
