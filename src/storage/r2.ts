import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
}

/** Reads R2 settings from the server environment; returns null when R2 is not set up (mock mode). */
export function r2ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): R2Config | null {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE_URL } =
    env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) return null;
  return {
    accountId: R2_ACCOUNT_ID,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    bucket: R2_BUCKET,
    publicBaseUrl: R2_PUBLIC_BASE_URL ?? "",
  };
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
      return {
        uploadUrl,
        headers: { "Content-Type": mime },
        expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
      };
    },
    publicUrl: (key: string) => `${cfg.publicBaseUrl.replace(/\/$/, "")}/${key}`,
  };
}
