import {
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
}

export function createR2(cfg: R2Config) {
  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });

  return {
    /** Presigned PUT valid for 10 minutes; the browser uploads straight to R2 (ADR-05). */
    async presignPut(key: string, mime: string, size: number) {
      const expiresIn = 600;
      const uploadUrl = await getSignedUrl(
        s3,
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          ContentType: mime,
          ContentLength: size,
        }),
        { expiresIn },
      );
      return { uploadUrl, headers: { "Content-Type": mime }, expiresIn };
    },
    async put(key: string, mime: string, bytes: Uint8Array) {
      await s3.send(
        new PutObjectCommand({ Bucket: cfg.bucket, Key: key, ContentType: mime, Body: bytes }),
      );
    },
    async read(key: string): Promise<Uint8Array | null> {
      try {
        const file = await s3.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
        return (await file.Body?.transformToByteArray()) ?? null;
      } catch (err) {
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async size(key: string): Promise<number | null> {
      try {
        const head = await s3.send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: key }));
        return head.ContentLength ?? null;
      } catch (err) {
        if (err instanceof NotFound) return null;
        throw err;
      }
    },
    publicUrl: (key: string) => `${cfg.publicBaseUrl.replace(/\/$/, "")}/${key}`,
  };
}
