// SPDX-License-Identifier: MIT
/**
 * The History view's model: entries grouped by the day of their last visit, newest first, a search
 * over title and URL, and the deletes the person can make: one entry, the last hour, today, the
 * last 7 days, or everything.
 */

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  visitCount: number;
  lastVisitedAt: number;
  /** The agent that drove the visit, null for the person. */
  by: string | null;
}

export type DeleteRange = "hour" | "today" | "week" | "all";

export const DELETE_RANGE_LABELS: Record<DeleteRange, string> = {
  hour: "The last hour",
  today: "Today",
  week: "The last 7 days",
  all: "All time",
};

/** Local midnight of the day `ms` falls in. */
function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A day's heading: "Today", "Yesterday", else the weekday and date. */
export function dayLabel(start: number, now: number): string {
  const today = dayStart(now);
  if (start === today) return "Today";
  if (start === dayStart(today - 1)) return "Yesterday";
  return new Date(start).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

/** The entries matching every typed word in their title or URL. */
export function searchHistory(entries: readonly HistoryEntry[], query: string): HistoryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((e) => {
    const text = `${e.title}\n${e.url}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The entries by day of last visit, newest day and newest entry first. */
export function groupByDay(
  entries: readonly HistoryEntry[],
  now: number = Date.now(),
): { day: number; label: string; entries: HistoryEntry[] }[] {
  const days = new Map<number, HistoryEntry[]>();
  for (const e of [...entries].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)) {
    const day = dayStart(e.lastVisitedAt);
    const list = days.get(day);
    if (list) list.push(e);
    else days.set(day, [e]);
  }
  return [...days.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([day, list]) => ({ day, label: dayLabel(day, now), entries: list }));
}

/** The time a range starts at: entries last visited at or after it go. */
export function rangeStart(range: DeleteRange, now: number = Date.now()): number {
  switch (range) {
    case "hour":
      return now - 3_600_000;
    case "today":
      return dayStart(now);
    case "week":
      return now - 7 * 86_400_000;
    case "all":
      return Number.NEGATIVE_INFINITY;
  }
}

/** The ids a range deletes. */
export function idsInRange(
  entries: readonly HistoryEntry[],
  range: DeleteRange,
  now: number = Date.now(),
): string[] {
  const from = rangeStart(range, now);
  return entries.filter((e) => e.lastVisitedAt >= from).map((e) => e.id);
}
