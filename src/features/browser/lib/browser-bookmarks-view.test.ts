// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { Bookmark } from "./bookmark-store";
import {
  UNFILED_LABEL,
  folderNames,
  groupByFolder,
  searchBookmarks,
} from "./browser-bookmarks-view";

const b = (id: string, title: string, url: string, folder: string | null = null): Bookmark => ({
  id,
  title,
  url,
  folder,
  created: 0,
});

const all = [
  b("1", "Rust book", "https://docs.example/rust", "Reading"),
  b("2", "News", "https://news.example/"),
  b("3", "Crates", "https://crates.example/", "Code"),
  b("4", "Mail", "https://mail.example/"),
];

describe("searchBookmarks", () => {
  it("matches title, address or folder, case-insensitively", () => {
    expect(searchBookmarks(all, "RUST").map((x) => x.id)).toEqual(["1"]);
    expect(searchBookmarks(all, "mail.example").map((x) => x.id)).toEqual(["4"]);
    expect(searchBookmarks(all, "code").map((x) => x.id)).toEqual(["3"]);
  });

  it("keeps every bookmark for an empty query", () => {
    expect(searchBookmarks(all, "  ")).toHaveLength(4);
  });
});

describe("groupByFolder", () => {
  it("puts bookmarks with no folder first, then folders by name, keeping the order within", () => {
    const groups = groupByFolder(all);
    expect(groups.map((g) => g.label)).toEqual([UNFILED_LABEL, "Code", "Reading"]);
    expect(groups[0]!.bookmarks.map((x) => x.id)).toEqual(["2", "4"]);
    expect(groups[0]!.folder).toBeNull();
  });

  it("draws no unfiled group when every bookmark has a folder", () => {
    expect(groupByFolder([all[0]!]).map((g) => g.label)).toEqual(["Reading"]);
  });
});

describe("folderNames", () => {
  it("lists each folder once, by name", () => {
    expect(folderNames([...all, b("5", "More", "https://x.example/", "Code")])).toEqual([
      "Code",
      "Reading",
    ]);
  });
});
