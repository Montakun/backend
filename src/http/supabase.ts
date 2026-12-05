import { createServerClient } from "@supabase/ssr";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";

type SameSite = CookieOptions["sameSite"];

/** Supabase client bound to the request's session cookies; every query runs under RLS. */
export function supabaseFromRequest(c: Context, cfg: { url: string; key: string }) {
  return createServerClient(cfg.url, cfg.key, {
    cookies: {
      getAll: () => Object.entries(getCookie(c)).map(([name, value]) => ({ name, value })),
      setAll: (list) => {
        for (const { name, value, options: o } of list) {
          setCookie(c, name, value, {
            path: o.path ?? "/",
            domain: o.domain,
            maxAge: o.maxAge,
            expires: o.expires,
            httpOnly: o.httpOnly,
            secure: o.secure,
            sameSite: typeof o.sameSite === "string" ? (o.sameSite as SameSite) : undefined,
          });
        }
      },
    },
  });
}
