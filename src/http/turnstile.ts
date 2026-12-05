/** Cloudflare Turnstile check for posting, commenting and reporting (only when a secret is set). */
export interface TurnstileVerifier {
  readonly enabled: boolean;
  verify(token: string | undefined, ip: string): Promise<boolean>;
}

export function turnstileVerifier(
  secret: string | undefined,
  fetchFn: typeof fetch = fetch,
): TurnstileVerifier {
  if (!secret) return { enabled: false, verify: async () => true };
  return {
    enabled: true,
    async verify(token, ip) {
      if (!token) return false;
      const form = new URLSearchParams({ secret, response: token, remoteip: ip });
      try {
        const res = await fetchFn("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          body: form,
        });
        const data = (await res.json()) as { success?: boolean };
        return data.success === true;
      } catch {
        return false;
      }
    },
  };
}
