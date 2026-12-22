import { detectPromptLang, type PromptKind } from "../shared/core";

/**
 * Seed tickets ported from prototype v3 (design/montakun-prompts/prototype-v3). Images are
 * real generations served by the frontend under /seed/*.jpg; video tickets also have a short
 * /seed/<img>.mp4 (the .jpg is its poster). Inserted by src/db/seed.ts.
 */
export interface SeedRow {
  kind: PromptKind;
  model: string;
  titleEn: string;
  titleVi: string;
  prompt: string;
  translation: string;
  author: string;
  handle: string;
  likes: number;
  img: string;
  width: number;
  height: number;
  spec: { aspect?: string; seconds?: number; label?: string };
  duration?: string;
  wide?: boolean;
  /** Extra result images after the cover (names under /seed, .jpg), shown as a gallery. */
  gallery?: string[];
  tags: string[];
}

/** Pixel size of every /seed/*.jpg, for gallery rows. */
export const SEED_IMAGE_SIZE: Record<string, { width: number; height: number }> = {
  agentfb: { width: 720, height: 540 },
  aodai: { width: 720, height: 401 },
  banhmi: { width: 720, height: 720 },
  cairang: { width: 720, height: 1290 },
  calo: { width: 720, height: 900 },
  clip: { width: 720, height: 540 },
  dalat: { width: 720, height: 964 },
  diorama: { width: 720, height: 720 },
  fisherman: { width: 720, height: 1073 },
  landing: { width: 720, height: 960 },
  lantern: { width: 720, height: 893 },
  lotus: { width: 720, height: 893 },
  pho: { width: 720, height: 1290 },
  terraces: { width: 720, height: 1290 },
  tiktok: { width: 720, height: 720 },
};

export const SEED: SeedRow[] = [
  {
    kind: "video",
    model: "veo 3.1 lite",
    titleEn: "Drone over the Mù Cang Chải terraces at dawn",
    titleVi: "Ruộng bậc thang Mù Cang Chải lúc bình minh",
    prompt:
      "Drone shot bay qua ruộng bậc thang Mù Cang Chải lúc bình minh, sương giăng, 8 giây, chuyển động chậm, màu phim Kodak",
    translation:
      "Drone shot flying over the Mù Cang Chải rice terraces at dawn, mist hanging, 8 seconds, slow motion, Kodak film colours",
    author: "Minh Thư",
    handle: "minhthu",
    likes: 2841,
    img: "terraces",
    tags: ["vietnam", "landscape", "drone"],
    width: 720,
    height: 1290,
    spec: { aspect: "9:16", seconds: 8 },
    duration: "0:08",
  },
  {
    kind: "image",
    model: "flux 1.1 pro",
    titleEn: "Hội An lantern seller at blue hour",
    titleVi: "Người bán đèn lồng Hội An lúc giờ xanh",
    prompt:
      "cinematic close-up of a Hội An lantern seller at blue hour, silk lanterns glowing vermilion, shallow depth of field, 35mm film grain",
    translation:
      "cận cảnh điện ảnh người bán đèn lồng Hội An lúc giờ xanh, đèn lụa đỏ son phát sáng, xoá phông, hạt phim 35mm",
    author: "Quang Huy",
    handle: "quanghuy",
    likes: 1932,
    img: "lantern",
    gallery: ["lotus", "dalat"],
    tags: ["vietnam", "portrait", "night"],
    width: 720,
    height: 893,
    spec: { aspect: "4:5" },
  },
  {
    kind: "agent",
    model: "claude",
    titleEn: "30-second TikTok script writer for a fashion shop",
    titleVi: "Trợ lý viết kịch bản TikTok 30 giây cho shop thời trang",
    prompt:
      "System prompt: Bạn là trợ lý viết kịch bản TikTok 30 giây cho shop thời trang, luôn có hook 3 giây đầu và CTA cuối",
    translation:
      "System prompt: You write 30-second TikTok scripts for a fashion shop, always with a 3-second hook and a closing CTA",
    author: "Lan Anh",
    handle: "lananh",
    likes: 1204,
    img: "tiktok",
    tags: ["marketing", "tiktok", "script"],
    width: 720,
    height: 720,
    spec: { label: "system prompt" },
  },
  {
    kind: "app",
    model: "v0",
    titleEn: "Landing page for a JLPT N5 course",
    titleVi: "Landing page bán khoá học tiếng Nhật",
    prompt:
      "Landing page bán khoá học tiếng Nhật, hero có countdown, bảng giá 3 gói, màu kem và đỏ son, responsive",
    translation:
      "Landing page selling a Japanese course, hero with a countdown, 3-tier pricing, cream and vermilion, responsive",
    author: "Đức Anh",
    handle: "ducanh",
    likes: 866,
    img: "landing",
    gallery: ["calo"],
    tags: ["landing-page", "education"],
    width: 720,
    height: 960,
    spec: { label: "next.js" },
  },
  {
    kind: "video",
    model: "grok imagine",
    titleEn: "Áo dài cyclist in Hà Nội's Old Quarter",
    titleVi: "Cô gái áo dài đạp xe qua phố cổ Hà Nội",
    prompt: "Cô gái áo dài đạp xe qua phố cổ Hà Nội, lá vàng rơi, góc máy tracking ngang, 5 giây",
    translation:
      "A girl in an áo dài cycling through Hà Nội's Old Quarter, yellow leaves falling, sideways tracking shot, 5 seconds",
    author: "Thu Hà",
    handle: "thuha",
    likes: 2096,
    img: "aodai",
    tags: ["vietnam", "street", "fashion"],
    width: 720,
    height: 401,
    spec: { aspect: "16:9", seconds: 5 },
    duration: "0:05",
    wide: true,
  },
  {
    kind: "image",
    model: "midjourney v7",
    titleEn: "Tiny Saigon alley café diorama",
    titleVi: "Quán cà phê hẻm Sài Gòn thu nhỏ",
    prompt:
      "isometric diorama of a Saigon alley café, tiny scooters, string lights, tilt-shift, pastel, octane render",
    translation:
      "diorama isometric quán cà phê hẻm Sài Gòn, xe máy tí hon, dây đèn, tilt-shift, màu pastel, octane render",
    author: "Khánh Vy",
    handle: "khanhvy",
    likes: 3310,
    img: "diorama",
    gallery: ["banhmi", "tiktok"],
    tags: ["vietnam", "isometric", "cafe"],
    width: 720,
    height: 720,
    spec: { aspect: "1:1" },
  },
  {
    kind: "video",
    model: "kling 2.5",
    titleEn: "Steaming bowl of phở, slow 360° turn",
    titleVi: "Bát phở bốc khói xoay chậm 360°",
    prompt:
      "Bát phở bốc khói xoay chậm 360 độ, ánh sáng studio ấm, macro, hơi nước rõ, 6 giây loop",
    translation:
      "A steaming bowl of phở turning slowly 360 degrees, warm studio light, macro, visible steam, 6-second loop",
    author: "Bảo Ngọc",
    handle: "baongoc",
    likes: 1577,
    img: "pho",
    tags: ["food", "vietnam", "loop"],
    width: 720,
    height: 1290,
    spec: { aspect: "9:16", seconds: 6 },
    duration: "0:06",
  },
  {
    kind: "image",
    model: "sdxl + comfyui",
    titleEn: "Portrait of a Phú Quốc fisherman",
    titleVi: "Chân dung ngư dân Phú Quốc",
    prompt:
      "portrait of an elderly fisherman, Phú Quốc, golden hour rim light, wrinkles detail, 85mm, f1.8",
    translation: "chân dung ông lão đánh cá, Phú Quốc, ánh viền giờ vàng, rõ nếp nhăn, 85mm, f1.8",
    author: "Tuấn Kiệt",
    handle: "tuankiet",
    likes: 742,
    img: "fisherman",
    gallery: ["cairang", "terraces"],
    tags: ["portrait", "vietnam"],
    width: 720,
    height: 1073,
    spec: { aspect: "2:3" },
  },
  {
    kind: "agent",
    model: "skill.md",
    titleEn: "Cut livestream highlights into clips",
    titleVi: "Tách clip highlight từ livestream",
    prompt:
      "Skill tách clip highlight từ livestream: phát hiện đoạn chat sôi động, cắt 15 giây, thêm phụ đề",
    translation:
      "Skill that cuts highlights from a livestream: finds the busiest chat moments, cuts 15 seconds, adds subtitles",
    author: "Hoàng Nam",
    handle: "hoangnam",
    likes: 538,
    img: "clip",
    tags: ["livestream", "video-editing"],
    width: 720,
    height: 540,
    spec: { label: "skill" },
  },
  {
    kind: "image",
    model: "flux 1.1 pro",
    titleEn: "Đà Lạt music festival poster",
    titleVi: "Poster lễ hội âm nhạc Đà Lạt",
    prompt:
      "poster minimal cho lễ hội âm nhạc Đà Lạt, sương mù, đồi thông, typography đậm, màu đỏ son và kem",
    translation:
      "Minimal poster for a Đà Lạt music festival, fog, pine hills, bold typography, vermilion and cream",
    author: "Gia Bảo",
    handle: "giabao",
    likes: 1120,
    img: "dalat",
    tags: ["poster", "music", "typography"],
    width: 720,
    height: 964,
    spec: { aspect: "3:4" },
  },
  {
    kind: "video",
    model: "veo 3.1 lite",
    titleEn: "Cái Răng floating market, night to dawn",
    titleVi: "Timelapse chợ nổi Cái Răng",
    prompt: "Timelapse chợ nổi Cái Răng từ đêm tới sáng, ghe chở dưa hấu, 8 giây",
    translation:
      "Timelapse of the Cái Răng floating market from night to morning, boats carrying watermelons, 8 seconds",
    author: "Văn Lộc",
    handle: "vanloc",
    likes: 987,
    img: "cairang",
    tags: ["vietnam", "timelapse", "market"],
    width: 720,
    height: 1290,
    spec: { aspect: "16:9", seconds: 8 },
    duration: "0:08",
    wide: true,
  },
  {
    kind: "app",
    model: "claude artifacts",
    titleEn: "Calorie counter for Vietnamese dishes",
    titleVi: "Ứng dụng tính calo món Việt",
    prompt: "Ứng dụng tính calo món Việt: nhập món, hiện calo, protein, biểu đồ tuần",
    translation:
      "Calorie app for Vietnamese food: enter a dish, see calories, protein and a weekly chart",
    author: "Mai Phương",
    handle: "maiphuong",
    likes: 455,
    img: "calo",
    tags: ["food", "health", "react"],
    width: 720,
    height: 900,
    spec: { label: "react" },
  },
  {
    kind: "image",
    model: "ideogram 3",
    titleEn: "Bánh mì mascot sticker set",
    titleVi: "Bộ sticker bánh mì đội nón lá",
    prompt: "mascot dễ thương hình bánh mì đội nón lá, sticker set 6 cảm xúc, nền trắng, nét dày",
    translation:
      "Cute bánh mì mascot wearing a nón lá, sticker set of 6 emotions, white background, thick lines",
    author: "Phương Linh",
    handle: "phuonglinh",
    likes: 2650,
    img: "banhmi",
    tags: ["food", "sticker", "mascot"],
    width: 720,
    height: 720,
    spec: { aspect: "1:1" },
  },
  {
    kind: "image",
    model: "midjourney v7",
    titleEn: "Dew on a lotus leaf, Đồng Tháp",
    titleVi: "Giọt sương trên lá sen Đồng Tháp",
    prompt: "macro shot of dew on a lotus leaf, Đồng Tháp, soft morning light, emerald tones",
    translation: "ảnh macro giọt sương trên lá sen, Đồng Tháp, nắng sớm dịu, tông xanh ngọc",
    author: "Ngọc Hân",
    handle: "ngochan",
    likes: 1349,
    img: "lotus",
    tags: ["macro", "nature"],
    width: 720,
    height: 893,
    spec: { aspect: "4:5" },
  },
  {
    kind: "agent",
    model: "gpt + n8n",
    titleEn: "Agent that posts a tech digest to Facebook each morning",
    titleVi: "Agent tự đăng bài Facebook mỗi sáng",
    prompt: "Agent tự đăng bài Facebook mỗi sáng từ RSS tin công nghệ, tóm tắt 3 ý, gắn hashtag",
    translation:
      "Agent that posts to Facebook every morning from a tech-news RSS feed, summarises 3 points, adds hashtags",
    author: "Trọng Tín",
    handle: "trongtin",
    likes: 612,
    img: "agentfb",
    tags: ["automation", "facebook", "rss"],
    width: 720,
    height: 540,
    spec: { label: "n8n" },
  },
];

export const SEED_LATEST_SERIAL = 482;

export const seedLang = (row: SeedRow) => detectPromptLang(row.prompt);

export function slugify(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}
