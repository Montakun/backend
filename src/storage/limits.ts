import { LIMITS } from "../shared/core";

export const ALLOWED_MIME = {
  image: ["image/png", "image/jpeg", "image/webp", "image/gif"],
  video: ["video/mp4", "video/webm", "video/quicktime"],
  skill: ["text/markdown", "application/json", "application/zip", "application/octet-stream"],
  audio: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a"],
} as const;
export type UploadKind = keyof typeof ALLOWED_MIME;

export const UPLOAD_PURPOSES = [
  "prompt-media",
  "avatar",
  "cover",
  "skill-file",
  "library",
] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

const MB = 1024 * 1024;

/** Montakun Video library (design E06): its own types and sizes, not those of prompt results. */
const LIBRARY = {
  video: { mimes: ALLOWED_MIME.video, maxBytes: 200 * MB },
  image: { mimes: ["image/png", "image/jpeg", "image/webp"], maxBytes: 10 * MB },
  audio: { mimes: ALLOWED_MIME.audio, maxBytes: 30 * MB },
} as const satisfies Record<string, { mimes: readonly string[]; maxBytes: number }>;

/**
 * Library files one person may send within 24 hours: five of the largest videos. The limit by number
 * of files alone would allow 60 GB a day.
 */
export const LIBRARY_BYTES_PER_DAY = 1000 * MB;

const MAX_BYTES: Record<UploadKind, number> = {
  image: LIMITS.imageMaxBytes,
  video: LIMITS.videoMaxBytes,
  skill: LIMITS.skillFileMaxBytes,
  audio: LIBRARY.audio.maxBytes,
};

export type UploadCheck =
  | { ok: true; kind: UploadKind; maxBytes: number }
  | { ok: false; code: "MIME_NOT_ALLOWED" | "FILE_TOO_LARGE"; maxBytes?: number };

const has = (list: readonly string[], mime: string) => list.includes(mime);

/** Reject before we sign anything (UC-PR-02: "tệp quá giới hạn → báo lỗi trước khi tải"). */
export function checkUpload(kind: UploadKind, mime: string, size: number): UploadCheck {
  if (!has(ALLOWED_MIME[kind], mime)) return { ok: false, code: "MIME_NOT_ALLOWED" };
  if (size <= 0 || size > MAX_BYTES[kind])
    return { ok: false, code: "FILE_TOO_LARGE", maxBytes: MAX_BYTES[kind] };
  return { ok: true, kind, maxBytes: MAX_BYTES[kind] };
}

/** Same check by purpose: avatars 2 MB, covers 5 MB, prompt media image 20 MB / video 100 MB. */
export function checkUploadFor(purpose: UploadPurpose, mime: string, size: number): UploadCheck {
  switch (purpose) {
    case "prompt-media":
      return checkUpload(has(ALLOWED_MIME.video, mime) ? "video" : "image", mime, size);
    case "library": {
      const kind = libraryKind(mime);
      if (!kind) return { ok: false, code: "MIME_NOT_ALLOWED" };
      const { maxBytes } = LIBRARY[kind];
      if (size <= 0 || size > maxBytes) return { ok: false, code: "FILE_TOO_LARGE", maxBytes };
      return { ok: true, kind, maxBytes };
    }
    case "skill-file":
      return checkUpload("skill", mime, size);
    case "avatar":
    case "cover": {
      const max = purpose === "avatar" ? LIMITS.avatarMaxBytes : LIMITS.coverMaxBytes;
      if (!has(ALLOWED_MIME.image, mime)) return { ok: false, code: "MIME_NOT_ALLOWED" };
      if (size <= 0 || size > max) return { ok: false, code: "FILE_TOO_LARGE", maxBytes: max };
      return { ok: true, kind: "image", maxBytes: max };
    }
  }
}

/** What a library file is on the timeline, or null when the editor cannot use it. */
export function libraryKind(mime: string): "video" | "image" | "audio" | null {
  return (["video", "image", "audio"] as const).find((k) => has(LIBRARY[k].mimes, mime)) ?? null;
}

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "text/markdown": "md",
  "application/json": "json",
  "application/zip": "zip",
};

/** Owner-scoped keys so a signed URL can never overwrite someone else's file. */
export function objectKey(ownerId: string, id: string, fileName: string, mime?: string): string {
  const ext =
    (mime && EXT[mime]) ?? /\.([a-z0-9]{1,8})$/i.exec(fileName)?.[1]?.toLowerCase() ?? "bin";
  return `u/${ownerId}/${id}.${ext}`;
}

export const OBJECT_KEY_RE =
  /^u\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;

/** Do the first bytes look like the declared type? Text formats are not sniffed. */
export function sniffMatches(mime: string, bytes: Uint8Array): boolean {
  const at = (i: number, ...v: number[]) => v.every((b, k) => bytes[i + k] === b);
  const ascii = (i: number, s: string) => at(i, ...[...s].map((ch) => ch.charCodeAt(0)));
  switch (mime) {
    case "image/png":
      return at(0, 0x89, 0x50, 0x4e, 0x47);
    case "image/jpeg":
      return at(0, 0xff, 0xd8, 0xff);
    case "image/gif":
      return ascii(0, "GIF8");
    case "image/webp":
      return ascii(0, "RIFF") && ascii(8, "WEBP");
    case "video/mp4":
    case "video/quicktime":
      return ascii(4, "ftyp") || ascii(4, "moov") || ascii(4, "mdat") || ascii(4, "wide");
    case "video/webm":
      return at(0, 0x1a, 0x45, 0xdf, 0xa3);
    case "audio/mpeg":
      return ascii(0, "ID3") || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
    case "audio/mp4":
    case "audio/x-m4a":
      return ascii(4, "ftyp");
    case "audio/wav":
    case "audio/x-wav":
      return ascii(0, "RIFF") && ascii(8, "WAVE");
    case "application/zip":
      return at(0, 0x50, 0x4b);
    default:
      return true;
  }
}
