// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { groupByDay, idsInRange, searchHistory, type HistoryEntry } from "./browser-history-view";

const NOW = new Date(2026, 11, 10, 15, 0).getTime();
const at = (daysAgo: number, hour: number) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
};
const entry = (id: string, lastVisitedAt: number, title = id): HistoryEntry => ({
  id,
  url: `https://example.com/${id}`,
  title,
  visitCount: 1,
  lastVisitedAt,
  by: null,
});

const entries = [
  entry("now", NOW - 10 * 60_000, "Tiles now"),
  entry("morning", at(0, 8)),
  entry("yesterday", at(1, 20), "Tiles yesterday"),
  entry("lastweek", at(5, 9)),
  entry("old", at(30, 9)),
];

describe("the History view", () => {
  it("groups by day, newest first, naming today and yesterday", () => {
    const days = groupByDay(entries, NOW);
    expect(days).toHaveLength(4);
    expect(days.slice(0, 2).map((d) => d.label)).toEqual(["Today", "Yesterday"]);
    expect(days[0]?.entries.map((e) => e.id)).toEqual(["now", "morning"]);
  });

  it("searches title and URL", () => {
    expect(searchHistory(entries, "tiles").map((e) => e.id)).toEqual(["now", "yesterday"]);
    expect(searchHistory(entries, "example.com/old").map((e) => e.id)).toEqual(["old"]);
  });

  it("deletes exactly the range asked for", () => {
    expect(idsInRange(entries, "hour", NOW)).toEqual(["now"]);
    expect(idsInRange(entries, "today", NOW)).toEqual(["now", "morning"]);
    expect(idsInRange(entries, "week", NOW)).toEqual(["now", "morning", "yesterday", "lastweek"]);
    expect(idsInRange(entries, "all", NOW)).toHaveLength(5);
  });
});
