/**
 * Ticket serial "Nº 000482". Serials are never locale-formatted (DESIGN.md §0)
 * and are continuous across Prompts and Video (video DESIGN.md §4).
 */
export function formatSerial(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`Invalid serial: ${n}`);
  return `Nº ${String(n).padStart(6, "0")}`;
}

export function parseSerial(s: string): number | null {
  const m = /^Nº\s?(\d{6,})$/.exec(s.trim());
  return m ? Number(m[1]) : null;
}
