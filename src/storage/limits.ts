import { LIMITS } from "../shared/core";

export const ALLOWED_MIME = {
  image: ["image/png", "image/jpeg", "image/webp", "image/gif"],
  video: ["video/mp4", "video/webm", "video/quicktime"],
  skill: ["text/markdown", "application/json", "application/zip", "application/octet-stream"],
} as const;
export type UploadKind = keyof typeof ALLOWED_MIME;

const MAX_BYTES: Record<UploadKind, number> = {
  image: LIMITS.imageMaxBytes,
  video: LIMITS.videoMaxBytes,
  skill: LIMITS.skillFileMaxBytes,
};

export type UploadCheck = { ok: true } | { ok: false; code: "MIME_NOT_ALLOWED" | "FILE_TOO_LARGE" };

/** Reject before we sign anything (UC-PR-02: "tệp quá giới hạn → báo lỗi trước khi tải"). */
export function checkUpload(kind: UploadKind, mime: string, size: number): UploadCheck {
  if (!(ALLOWED_MIME[kind] as readonly string[]).includes(mime))
    return { ok: false, code: "MIME_NOT_ALLOWED" };
  if (size <= 0 || size > MAX_BYTES[kind]) return { ok: false, code: "FILE_TOO_LARGE" };
  return { ok: true };
}

/** Owner-scoped keys so a signed URL can never overwrite someone else's file. */
export function objectKey(ownerId: string, id: string, fileName: string): string {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(fileName)?.[1]?.toLowerCase() ?? "bin";
  return `u/${ownerId}/${id}.${ext}`;
}
