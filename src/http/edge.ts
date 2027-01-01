import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { BackendEnv } from "../env";

/**
 * The website (Vercel) proves itself with EDGE_SECRET and says who the visitor is. Vercel absorbs
 * floods before they get here, so once the secret is set the public host names of Render and
 * Fly.io answer nobody else: calling them directly would skip that protection and could forge
 * the visitor's address.
 */
export const EDGE_SECRET_HEADER = "x-montakun-edge";
export const CLIENT_IP_HEADER = "x-montakun-client-ip";

/** Reached without the website: the uptime monitor, jobs with their own token, signed webhooks. */
const OPEN_PATHS = /^\/api\/(health$|internal\/|webhooks\/)/;

export function fromEdge(c: Context, env: BackendEnv): boolean {
  const got = c.req.header(EDGE_SECRET_HEADER);
  if (!env.EDGE_SECRET || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(env.EDGE_SECRET);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const blockedAtEdge = (c: Context, env: BackendEnv): boolean =>
  !!env.EDGE_SECRET && !OPEN_PATHS.test(c.req.path) && !fromEdge(c, env);

/** The visitor's address as the website saw it; null for calls the website makes for everybody. */
export function edgeClientIp(c: Context, env: BackendEnv): string | null {
  return (fromEdge(c, env) && c.req.header(CLIENT_IP_HEADER)?.trim()) || null;
}

/** One home or phone owns a whole IPv6 /64, so that is one caller. IPv4 stays as it is. */
export function ipBucket(ip: string): string {
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  const [head = "", tail] = ip.toLowerCase().split("%")[0]!.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(zeros).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}
