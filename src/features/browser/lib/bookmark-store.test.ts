// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

import {
  bookmarkKey,
  createMemoryBookmarkStore,
  fromBookmarkRecord,
  matchBookmarks,
  pressStar,
  toBookmarkRecord,
  type Bookmark,
} from "./bookmark-store";

const clock = () => {
  let t = 1_000;
  return () => (t += 1_000);
};
const ids = () => {
  let n = 0;
  return () => `b${++n}`;
};
const store = (seed: Bookmark[] = []) => createMemoryBookmarkStore(seed, clock(), ids());

describe("bookmarkKey", () => {
  it("drops the fragment, so a link into a bookmarked page fills its star", () => {
    expect(bookmarkKey("https://example.com/docs#install")).toBe("https://example.com/docs");
    expect(bookmarkKey(" https://example.com/a?b=1 ")).toBe("https://example.com/a?b=1");
  });

  it("keeps an address that does not parse as it is", () => {
    expect(bookmarkKey(" not a url ")).toBe("not a url");
  });
});

describe("the memory store", () => {
  it("adds a page once, newest first, and says so to subscribers", async () => {
    const s = store();
    const heard = vi.fn();
    s.subscribe(heard);
    const a = await s.add({ url: "https://a.example/", title: "A" });
    const b = await s.add({ url: "https://b.example/", title: "B", folder: " Work " });
    expect(await s.add({ url: "https://a.example/#top", title: "again" })).toBe(a);
    expect((await s.list()).map((x) => x.id)).toEqual([b.id, a.id]);
    expect(b.folder).toBe("Work");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("finds a page's bookmark by its address, fragment ignored", async () => {
    const s = store();
    const a = await s.add({ url: "https://a.example/page", title: "A" });
    expect(await s.byUrl("https://a.example/page#part")).toEqual(a);
    expect(await s.byUrl("https://other.example/")).toBeNull();
  });

  it("names a page with no title by its host", async () => {
    const s = store();
    expect((await s.add({ url: "https://docs.example/x", title: "  " })).title).toBe(
      "docs.example",
    );
  });

  it("edits a bookmark's title and folder, and removes it", async () => {
    const s = store();
    const a = await s.add({ url: "https://a.example/", title: "A" });
    const edited = await s.update(a.id, { title: "Renamed", folder: "Reading" });
    expect(edited).toMatchObject({ title: "Renamed", folder: "Reading", url: a.url });
    expect((await s.update(a.id, { folder: null })).folder).toBeNull();
    await s.remove(a.id);
    expect(await s.list()).toEqual([]);
    await expect(s.update(a.id, { title: "x" })).rejects.toThrow();
  });

  it("stops telling a subscriber once it unsubscribes", async () => {
    const s = store();
    const heard = vi.fn();
    const off = s.subscribe(heard);
    off();
    await s.add({ url: "https://a.example/", title: "A" });
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("the star", () => {
  it("bookmarks a page on the first click and answers its bookmark after that", async () => {
    const s = store();
    const page = { url: "https://a.example/", title: "A" };
    const first = await pressStar(s, page);
    expect(first.added).toBe(true);
    const second = await pressStar(s, page);
    expect(second).toEqual({ bookmark: first.bookmark, added: false });
  });
});

describe("records", () => {
  it("round-trips a bookmark through a record of the bookmarks collection", async () => {
    const b = await store().add({ url: "https://a.example/", title: "A", folder: "Work" });
    expect(fromBookmarkRecord(toBookmarkRecord(b))).toEqual(b);
  });

  it("reads a row with no address as no bookmark", () => {
    expect(fromBookmarkRecord({ id: "x", fields: { title: "no url" } })).toBeNull();
  });
});

describe("suggestions", () => {
  it("matches by title or address, case-insensitively, newest first, capped", async () => {
    const s = store();
    await s.add({ url: "https://docs.example/rust", title: "Rust book" });
    await s.add({ url: "https://news.example/", title: "News" });
    await s.add({ url: "https://rust-lang.example/", title: "Home" });
    const all = await s.list();
    expect(matchBookmarks(all, "RUST").map((b) => b.title)).toEqual(["Home", "Rust book"]);
    expect(matchBookmarks(all, "rust", 1)).toHaveLength(1);
    expect(matchBookmarks(all, "  ")).toEqual([]);
  });
});
