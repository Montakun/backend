/** Business day in Asia/Ho_Chi_Minh (UTC+7, no DST), as YYYY-MM-DD. SRS "Cách tính" §4. */
export function vnDay(at: Date): string {
  const shifted = new Date(at.getTime() + 7 * 3_600_000);
  return shifted.toISOString().slice(0, 10);
}

/** ISO-8601 week number, used for "Week 49 tickets / Phiếu tuần 49". */
export function isoWeek(at: Date): number {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}
