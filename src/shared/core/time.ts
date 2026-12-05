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

const VN_OFFSET_MS = 7 * 3_600_000;

/** Start of the Vietnam business day containing `at` (00:00 in Hà Nội), as a UTC instant. */
export function vnDayStart(at: Date): Date {
  return new Date(Date.parse(`${vnDay(at)}T00:00:00Z`) - VN_OFFSET_MS);
}

/** Start of the ISO week (Monday 00:00 in Hà Nội) containing `at`, for "Top week". */
export function vnWeekStart(at: Date): Date {
  const local = new Date(at.getTime() + VN_OFFSET_MS);
  const dow = local.getUTCDay() || 7;
  return new Date(vnDayStart(at).getTime() - (dow - 1) * 86_400_000);
}

/** Calendar month in Hà Nội, "YYYY-MM", used for the monthly Credit cap. */
export function vnMonth(at: Date): string {
  return vnDay(at).slice(0, 7);
}
