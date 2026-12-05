import { LIMITS } from "../shared/core";

export const ALLOWED_MIME = {
  image: ["image/png", "image/jpeg", "image/webp", "image/gif"],
  video: ["video/mp4", "video/webm", "video/quicktime"],
  skill: ["text/markdown", "application/json", "application/zip", "application/octet-stream"],
} as const;
export type UploadKind = keyof typeof ALLOWED_MIME;

export const UPLOAD_PURPOSES = ["prompt-media", "avatar", "cover", "skill-file"] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

const MAX_BYTES: Record<UploadKind, number> = {
  image: LIMITS.imageMaxBytes,
  video: LIMITS.videoMaxBytes,
  skill: LIMITS.skillFileMaxBytes,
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

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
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
    case "application/zip":
      return at(0, 0x50, 0x4b);
    default:
      return true;
  }
}
