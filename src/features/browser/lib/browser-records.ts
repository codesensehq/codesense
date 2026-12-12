// SPDX-License-Identifier: MIT
/**
 * The Browser tile's records, in the person's Private content of the active org: its bookmarks
 * (a `BookmarkStore`) and its history (read and delete; the engine writes it). Everything goes
 * through `recordsNativeCall`, the person's own call on the collections a native tile keeps.
 */
import { useOrgStore } from "@/shared/stores/org-store";
import { recordsNativeCall } from "@/tauri/commands";

import {
  bookmarkKey,
  bookmarkTitle,
  fromBookmarkRecord,
  toBookmarkRecord,
  type Bookmark,
  type BookmarkStore,
} from "./bookmark-store";
import type { HistoryEntry } from "./browser-history-view";

/** One page of a list: the records engine answers at most 200 rows at a time. */
const PAGE = 200;

interface ListedRow {
  id: string;
  fields?: Record<string, unknown>;
}

/** Every row of a collection, page by page. */
async function listAll(orgSlug: string, collection: string): Promise<ListedRow[]> {
  const rows: ListedRow[] = [];
  for (let start = 0; ; start += PAGE) {
    const page = (await recordsNativeCall(orgSlug, "list", {
      collection,
      window: [start, start + PAGE],
    })) as { rows?: ListedRow[]; total?: number };
    rows.push(...(page.rows ?? []));
    if (!page.rows?.length || rows.length >= (page.total ?? 0)) return rows;
  }
}

const newestFirst = (a: Bookmark, b: Bookmark) => b.created - a.created;

/** The bookmarks of `orgSlug`'s Private content, as a `BookmarkStore`. */
export function createRecordsBookmarkStore(
  orgSlug: string,
  now: () => number = Date.now,
): BookmarkStore {
  const call = (operation: string, args: Record<string, unknown>) =>
    recordsNativeCall(orgSlug, operation, { collection: "bookmarks", ...args });
  const listeners = new Set<(bookmarks: readonly Bookmark[]) => void>();
  const list = async () =>
    (await listAll(orgSlug, "bookmarks"))
      .map(fromBookmarkRecord)
      .filter((b): b is Bookmark => b !== null)
      .sort(newestFirst);
  const changed = async () => {
    if (listeners.size === 0) return;
    const bookmarks = await list();
    for (const listener of listeners) listener(bookmarks);
  };
  const byUrl = async (url: string) =>
    (await list()).find((b) => bookmarkKey(b.url) === bookmarkKey(url)) ?? null;
  return {
    list,
    byUrl,
    async add(input) {
      const existing = await byUrl(input.url);
      if (existing) return existing;
      const draft: Bookmark = {
        id: "",
        url: bookmarkKey(input.url),
        title: bookmarkTitle(input.url, input.title),
        folder: input.folder ?? null,
        created: now(),
      };
      const made = (await call("create", { fields: toBookmarkRecord(draft).fields })) as {
        id?: string;
      };
      const bookmark = { ...draft, id: made?.id ?? "" };
      await changed();
      return bookmark;
    },
    async update(id, edit) {
      const current = (await list()).find((b) => b.id === id);
      if (!current) throw new Error(`no bookmark ${id}`);
      const next: Bookmark = {
        ...current,
        ...(edit.title !== undefined ? { title: bookmarkTitle(current.url, edit.title) } : {}),
        ...(edit.folder !== undefined ? { folder: edit.folder } : {}),
      };
      await call("setFields", { id, fields: { title: next.title, folder: next.folder } });
      await changed();
      return next;
    },
    async remove(id) {
      await call("delete", { id });
      await changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** A history row read back, or null when it isn't one (no address). */
export function fromHistoryRecord(row: ListedRow): HistoryEntry | null {
  const f = row.fields ?? {};
  if (typeof f.url !== "string" || !f.url) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    id: row.id,
    url: f.url,
    title: typeof f.title === "string" ? f.title : "",
    visitCount: Math.max(1, num(f.visitCount)),
    lastVisitedAt: num(f.lastVisitedAt) || num(f.visitedAt),
    by: typeof f.by === "string" && f.by ? f.by : null,
  };
}

/** Every history entry of `orgSlug`, most recent first. */
export async function listHistory(orgSlug: string): Promise<HistoryEntry[]> {
  return (await listAll(orgSlug, "history"))
    .map(fromHistoryRecord)
    .filter((e): e is HistoryEntry => e !== null)
    .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
}

/** Deletes these history entries, one by one; answers how many went. */
export async function deleteHistory(orgSlug: string, ids: readonly string[]): Promise<number> {
  let gone = 0;
  for (const id of ids) {
    await recordsNativeCall(orgSlug, "delete", { collection: "history", id });
    gone++;
  }
  return gone;
}

/** Clears every history entry of the active org (Clear browsing data's History); answers how many
 *  went. The History view and the suggestions read it again. */
export async function clearBrowserHistory(): Promise<number> {
  const org = useOrgStore.getState().activeOrgSlug;
  if (!org) return 0;
  const gone = await deleteHistory(
    org,
    (await listHistory(org)).map((e) => e.id),
  );
  // Read again by whatever shows it (lazily: the library imports this module).
  const { refreshHistory } = await import("./browser-library");
  await refreshHistory();
  return gone;
}
