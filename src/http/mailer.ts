import type { BackendEnv } from "../env";

/** Plain-text e-mail to the site owner (never to visitors). */
export interface AdminMailer {
  readonly enabled: boolean;
  send(mail: { subject: string; text: string }): Promise<void>;
}

/**
 * Cloudflare Email Sending over REST. Sending to a verified destination address is free. The token
 * needs the permission to send e-mail; FEEDBACK_EMAIL_TO unset = off.
 */
export function adminMailer(
  env: Pick<BackendEnv, "FEEDBACK_EMAIL_FROM"> &
    Partial<
      Pick<BackendEnv, "FEEDBACK_EMAIL_TO" | "CF_ACCOUNT_ID" | "CF_AI_TOKEN" | "CF_EMAIL_TOKEN">
    >,
  fetchFn: typeof fetch = fetch,
): AdminMailer {
  const to = env.FEEDBACK_EMAIL_TO;
  const token = env.CF_EMAIL_TOKEN ?? env.CF_AI_TOKEN;
  if (!to || !token || !env.CF_ACCOUNT_ID) return { enabled: false, send: async () => undefined };
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/email/sending/send`;
  return {
    enabled: true,
    async send({ subject, text }) {
      const res = await fetchFn(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ to, from: env.FEEDBACK_EMAIL_FROM, subject, text }),
        signal: AbortSignal.timeout(20_000),
      });
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        errors?: { code?: number; message?: string }[];
        result?: { permanent_bounces?: string[] };
      } | null;
      if (!res.ok || !json?.success || json.result?.permanent_bounces?.length)
        throw new Error(
          `Cloudflare Email: ${res.status} ${json?.errors?.map((e) => e.message).join("; ") ?? ""}`.trim(),
        );
    },
  };
}
