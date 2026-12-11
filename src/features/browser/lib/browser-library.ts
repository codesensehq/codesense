// SPDX-License-Identifier: MIT
/**
 * The bookmarks and history the Browser tile's UI reads (the star, the suggestions, the History
 * view), for the active org, kept fresh: bookmarks after each change the store hears, history after
 * each page a tab finishes loading (the engine writes it then) and after each delete.
 */
import { useEffect } from "react";
import { create } from "zustand";

import { logger } from "@/shared/lib/logger";
import { useOrgStore } from "@/shared/stores/org-store";

import type { Bookmark, BookmarkStore } from "./bookmark-store";
import type { HistoryEntry } from "./browser-history-view";
import { useBrowserPages } from "./browser-pages";
import { createRecordsBookmarkStore, deleteHistory, listHistory } from "./browser-records";

interface LibraryState {
  org: string | null;
  bookmarks: readonly Bookmark[];
  history: readonly HistoryEntry[];
}

export const useBrowserLibrary = create<LibraryState>(() => ({
  org: null,
  bookmarks: [],
  history: [],
}));

const stores = new Map<string, BookmarkStore>();

/** The bookmark store of `org`, one per org. */
export function bookmarkStoreOf(org: string): BookmarkStore {
  let store = stores.get(org);
  if (!store) {
    store = createRecordsBookmarkStore(org);
    stores.set(org, store);
  }
  return store;
}

/** Reads the history of the library's org again. */
export async function refreshHistory(): Promise<void> {
  const org = useBrowserLibrary.getState().org;
  if (!org) return;
  try {
    const history = await listHistory(org);
    if (useBrowserLibrary.getState().org === org) useBrowserLibrary.setState({ history });
  } catch (e) {
    logger.warn("browser", `Cannot read history: ${String(e)}`);
  }
}

/** Deletes history entries, then reads it again. */
export async function forgetHistory(ids: readonly string[]): Promise<void> {
  const org = useBrowserLibrary.getState().org;
  if (!org || ids.length === 0) return;
  try {
    await deleteHistory(org, ids);
  } finally {
    await refreshHistory();
  }
}

let users = 0;
let stop: (() => void) | null = null;

/** Keeps the library on the active org while any Browser UI is mounted. */
export function useBrowserLibrarySync(): void {
  const org = useOrgStore((s) => s.activeOrgSlug) ?? null;
  useEffect(() => {
    users++;
    return () => {
      if (--users === 0) {
        stop?.();
        stop = null;
        useBrowserLibrary.setState({ org: null, bookmarks: [], history: [] });
      }
    };
  }, []);
  useEffect(() => {
    if (useBrowserLibrary.getState().org === org && stop) return;
    stop?.();
    stop = null;
    useBrowserLibrary.setState({ org, bookmarks: [], history: [] });
    if (!org) return;
    const store = bookmarkStoreOf(org);
    const unsubscribe = store.subscribe((bookmarks) => useBrowserLibrary.setState({ bookmarks }));
    void store
      .list()
      .then((bookmarks) => {
        if (useBrowserLibrary.getState().org === org) useBrowserLibrary.setState({ bookmarks });
      })
      .catch((e: unknown) => logger.warn("browser", `Cannot read bookmarks: ${String(e)}`));
    void refreshHistory();
    // A page that finished loading was just written to history: read it again, shortly after.
    let timer = 0;
    const loading = new Map<string, boolean>();
    const unwatch = useBrowserPages.subscribe((s) => {
      for (const [key, page] of Object.entries(s.pages)) {
        if (loading.get(key) && !page.loading) {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => void refreshHistory(), 1500);
        }
        loading.set(key, page.loading);
      }
    });
    stop = () => {
      unsubscribe();
      unwatch();
      window.clearTimeout(timer);
    };
  }, [org]);
}
