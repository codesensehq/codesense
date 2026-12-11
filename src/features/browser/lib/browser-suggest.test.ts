// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { matchRanges, shownUrl, suggest, visitScore } from "./browser-suggest";

const NOW = Date.UTC(2026, 11, 10, 12);
const DAY = 86_400_000;

describe("suggest", () => {
  const bookmarks = [
    { url: "https://docs.example.com/tiles", title: "Tiles guide" },
    { url: "https://example.org/a", title: "Alpha" },
    { url: "https://example.org/b", title: "Beta tiles" },
    { url: "https://example.org/c", title: "Tiles c" },
  ];
  const history = [
    {
      url: "https://old.example.net/tiles",
      title: "Old tiles",
      visitCount: 9,
      lastVisitedAt: NOW - 60 * DAY,
    },
    {
      url: "https://new.example.net/tiles",
      title: "New tiles",
      visitCount: 2,
      lastVisitedAt: NOW - DAY,
    },
    {
      url: "https://docs.example.com/tiles",
      title: "Tiles guide",
      visitCount: 5,
      lastVisitedAt: NOW,
    },
  ];

  it("lists up to 3 bookmarks, then history, then the search", () => {
    const out = suggest("tiles", bookmarks, history, NOW);
    expect(out.map((s) => s.kind)).toEqual([
      "bookmark",
      "bookmark",
      "bookmark",
      "history",
      "history",
      "search",
    ]);
    // A bookmarked page isn't repeated from history; recent outranks many old visits.
    expect(out.slice(3, 5).map((s) => (s.kind === "search" ? "" : s.url))).toEqual([
      "https://new.example.net/tiles",
      "https://old.example.net/tiles",
    ]);
    expect(out.at(-1)).toEqual({ kind: "search", text: "tiles" });
  });

  it("needs every word in the title or the URL, and gives the bold ranges", () => {
    const out = suggest("guide docs", bookmarks, [], NOW);
    expect(out[0]).toMatchObject({
      kind: "bookmark",
      titleRanges: [[6, 11]],
      urlRanges: [[0, 4]],
    });
    expect(out).toHaveLength(2);
  });

  it("suggests nothing for nothing typed", () => {
    expect(suggest("  ", bookmarks, history, NOW)).toEqual([]);
  });
});

describe("the parts", () => {
  it("merges overlapping matches", () => {
    expect(matchRanges("aaaa", ["aa", "aaa"])).toEqual([[0, 4]]);
  });

  it("shows a URL without its scheme or www", () => {
    expect(shownUrl("https://www.example.com/x")).toBe("example.com/x");
  });

  it("ranks recent visits above old ones", () => {
    const fresh = { url: "", title: "", visitCount: 1, lastVisitedAt: NOW };
    const stale = { url: "", title: "", visitCount: 1, lastVisitedAt: NOW - 30 * DAY };
    expect(visitScore(fresh, NOW)).toBeGreaterThan(visitScore(stale, NOW));
  });
});
