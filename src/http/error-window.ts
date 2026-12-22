/** Counts events in a sliding time window, in memory (one process). */
export function errorWindow(windowMs: number, now: () => number = Date.now) {
  const MAX = 1000;
  let at: number[] = [];
  const trim = () => {
    const from = now() - windowMs;
    at = at.filter((t) => t > from);
  };
  return {
    add() {
      trim();
      if (at.length < MAX) at.push(now());
    },
    count() {
      trim();
      return at.length;
    },
  };
}
