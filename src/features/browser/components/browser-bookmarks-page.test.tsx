// SPDX-License-Identifier: MIT
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bookmark } from "../lib/bookmark-store";

const store = { remove: vi.fn(async () => {}), update: vi.fn(async () => ({})) };
const opened = vi.fn();

vi.mock("../lib/browser-library", async () => {
  const { create } = await import("zustand");
  const useBrowserLibrary = create(() => ({
    org: "acme",
    bookmarks: [] as Bookmark[],
    history: [],
  }));
  return {
    useBrowserLibrary,
    useBrowserLibrarySync: () => {},
    bookmarkStoreOf: () => store,
  };
});
vi.mock("../lib/browser-open", () => ({ openFromHistory: (url: string) => opened(url) }));

const { useBrowserLibrary } = await import("../lib/browser-library");
const { BrowserBookmarksPage } = await import("./browser-bookmarks-page");

const b = (id: string, title: string, url: string, folder: string | null = null): Bookmark => ({
  id,
  title,
  url,
  folder,
  created: 0,
});

beforeEach(() => {
  useBrowserLibrary.setState({
    org: "acme",
    bookmarks: [
      b("1", "Rust book", "https://docs.example/rust", "Reading"),
      b("2", "News", "https://news.example/"),
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the Bookmarks page", () => {
  it("lists bookmarks by folder, with no folder first", () => {
    const { container } = render(<BrowserBookmarksPage />);
    const folders = [...container.querySelectorAll("[data-bookmark-folder]")].map(
      (s) => s.querySelector("h3")?.textContent,
    );
    expect(folders).toEqual(["Bookmarks", "Reading"]);
  });

  it("filters by the search", () => {
    render(<BrowserBookmarksPage />);
    fireEvent.change(screen.getByLabelText("Search bookmarks"), { target: { value: "rust" } });
    expect(screen.queryByText("News")).toBeNull();
    expect(screen.getByText("Rust book")).toBeTruthy();
  });

  it("opens a bookmark in the Browser tab the list came from", () => {
    render(<BrowserBookmarksPage />);
    fireEvent.click(screen.getByText("News"));
    expect(opened).toHaveBeenCalledWith("https://news.example/");
  });

  it("deletes a bookmark", () => {
    render(<BrowserBookmarksPage />);
    fireEvent.click(screen.getByLabelText("Delete News from bookmarks"));
    expect(store.remove).toHaveBeenCalledWith("2");
  });

  it("renames a bookmark and moves it to a folder", () => {
    const { container } = render(<BrowserBookmarksPage />);
    fireEvent.click(screen.getByLabelText("Edit News"));
    const row = container.querySelector<HTMLElement>("[data-bookmark-edit='2']")!;
    fireEvent.change(within(row).getByLabelText("Name"), { target: { value: " Headlines " } });
    fireEvent.change(within(row).getByLabelText("Folder"), { target: { value: "Reading" } });
    fireEvent.click(within(row).getByLabelText("Save"));
    expect(store.update).toHaveBeenCalledWith("2", { title: "Headlines", folder: "Reading" });
  });

  it("asks for an organisation when none is active", () => {
    useBrowserLibrary.setState({ org: null, bookmarks: [] });
    render(<BrowserBookmarksPage />);
    expect(screen.getByText(/kept per organisation/)).toBeTruthy();
  });
});
