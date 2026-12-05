/**
 * What we log for an unexpected error. Drizzle's DrizzleQueryError puts the bound parameters in
 * its message ("Failed query: …\nparams: …"), and those can hold emails, prompt text or tokens.
 * Keep the SQL text, the SQLSTATE and the driver's message; drop the parameters.
 */
export function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { error: typeof err };
  const out: Record<string, unknown> = { name: err.name };
  const q = (err as { query?: unknown }).query;
  if (typeof q === "string") out.query = q;
  out.message = stripParams(err.message);
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    out.cause = stripParams(cause.message);
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string") out.code = code;
  }
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string") out.code ??= code;
  // The stack starts with the message (parameters included): keep only the frames.
  const frames = err.stack?.indexOf("\n    at ") ?? -1;
  if (err.stack && frames >= 0)
    out.stack = err.stack
      .slice(frames + 1)
      .split("\n")
      .slice(0, 5)
      .join("\n");
  return out;
}

const stripParams = (m: string) => m.replace(/\nparams:[\s\S]*$/, "").slice(0, 2000);
