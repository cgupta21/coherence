const TIMELINE_DAY_MS = 24 * 60 * 60 * 1000;
const TIMELINE_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** All collaborators use the same Indian calendar day, independent of device timezone. */
export function timelineDayStart(timestamp: number) {
  return Math.floor((timestamp + TIMELINE_OFFSET_MS) / TIMELINE_DAY_MS) * TIMELINE_DAY_MS - TIMELINE_OFFSET_MS;
}

/** Keep today's complete timeline and only the latest three entries from earlier days. */
export function dailyTimeline<T extends { at: number; id?: number }>(entries: T[], dayStart: number) {
  let previous = 0;
  return [...entries].sort((a, b) => b.at - a.at || (b.id ?? 0) - (a.id ?? 0))
    .filter((entry) => entry.at >= dayStart || previous++ < 3);
}

export function relativeTime(ts: number, nowMs: number): string {
  if (!nowMs) return "";
  const diff = Math.max(0, nowMs - ts);
  const s = Math.floor(diff / 1000);
  if (s < 45) return "Just now";
  const m = Math.floor(s / 60);
  if (m < 60) return m <= 1 ? "1 min ago" : `${m} mins ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return "Yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
