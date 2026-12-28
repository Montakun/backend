import { backendEnv } from "../../env";
import { createSystemAi } from "../tryrun";
import { parseClarify, systemPrompt } from "./service";

/**
 * pnpm eval:clarify
 * Sends clear and vague descriptions to the real chat model and checks that only the vague ones
 * and the ones that leave out where the data is get a question back. Run it after changing the assistant's prompt or model.
 * Needs CHAT_URL, or AI_PROVIDER=cloudflare with CF_ACCOUNT_ID + CF_AI_TOKEN (.env).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // no .env
}

const WHERE = /đâu|where|which (?:app|tool|software)|nào/i;
/** `data`: the question back must be about where the data is. */
const SAMPLES: { text: string; lang: "en" | "vi"; vague: boolean; data?: RegExp }[] = [
  { text: "mình cần làm gì đó cho công việc", lang: "vi", vague: true },
  { text: "giúp mình làm bài thuyết trình", lang: "vi", vague: true },
  { text: "làm ảnh đẹp", lang: "vi", vague: true },
  { text: "something cool with AI", lang: "en", vague: true },
  { text: "help me with my homework", lang: "en", vague: true },
  { text: "Video flycam ruộng bậc thang lúc bình minh", lang: "vi", vague: false },
  { text: "Poster lễ hội âm nhạc tối giản", lang: "vi", vague: false },
  { text: "Agent tự động review pull request", lang: "vi", vague: false },
  { text: "biến ảnh chân dung thành tranh màu nước", lang: "vi", vague: false },
  { text: "slide PowerPoint báo cáo doanh thu quý cho sếp", lang: "vi", vague: false },
  { text: "Drone video over rice terraces at sunrise", lang: "en", vague: false },
  { text: "logo for a small coffee shop", lang: "en", vague: false },
  { text: "mỗi sáng muốn biết đơn nào giao trễ", lang: "vi", vague: true, data: WHERE },
  { text: "tự động nhắc khách chưa trả tiền", lang: "vi", vague: true, data: WHERE },
  { text: "cuối ngày gửi mình báo cáo doanh thu của shop", lang: "vi", vague: true, data: WHERE },
  { text: "tell me every morning which orders are late", lang: "en", vague: true, data: WHERE },
  {
    text: "mỗi sáng đọc Google Sheets đơn hàng rồi báo đơn nào giao trễ",
    lang: "vi",
    vague: false,
  },
  { text: "summarise my unread Gmail every morning", lang: "en", vague: false },
  { text: "viết email xin lỗi khách vì giao hàng trễ", lang: "vi", vague: false },
];
const SOURCES = `[P1] image · Midjourney · "Minimal festival poster" · tags: poster
<<<Minimal poster for a music festival, two colours, large type>>>

[P2] video · Veo · "Drone over the terraces" · tags: drone, landscape
<<<Aerial drone shot over rice terraces at sunrise, slow push in>>>

[P3] agent · Claude · "Slides from an outline" · tags: pptx, work
<<<Turn an outline into a clean PowerPoint deck with one idea per slide>>>

[S1] agent · "Pull request reviewer" · used by 3 prompts
<<<Reads a diff and lists bugs by severity>>>`;

const { chat } = createSystemAi(backendEnv());
if (chat.provider === "mock") console.warn("No chat model is set: these are the mock's answers");
let wrong = 0;
const run = async (x: (typeof SAMPLES)[number]) => {
  try {
    const raw = await chat.reply({
      system: systemPrompt(x.lang, true),
      history: [],
      text: `What they want to make:\n<<<${x.text}>>>\n\nSOURCES:\n${SOURCES}`,
      images: [],
    });
    const back = parseClarify(raw);
    const ok = Boolean(back) === x.vague && (!x.data || x.data.test(back?.question ?? ""));
    if (!ok) wrong++;
    console.warn(
      `${ok ? "ok   " : "WRONG"} ${x.text}\n      ${back ? `${back.question} (${back.options.join(" / ")})` : "answered"}`,
    );
  } catch (err) {
    wrong++;
    console.warn(`ERROR ${x.text} · ${err instanceof Error ? err.message : err}`);
  }
};
// Three at a time, like eval:articles.
const queue = [...SAMPLES];
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let x = queue.shift(); x; x = queue.shift()) await run(x);
  }),
);
console.warn(`\n${SAMPLES.length - wrong}/${SAMPLES.length} as expected`);
process.exitCode = wrong ? 1 : 0;
