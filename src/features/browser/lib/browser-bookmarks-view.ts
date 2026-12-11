// SPDX-License-Identifier: MIT
/**
 * What the Bookmarks page shows: the bookmarks that match the search, by folder. Bookmarks with no
 * folder come first, then each folder by name; within a group, newest first, as the store keeps them.
 */
import type { Bookmark } from "./bookmark-store";

/** One group of the page: a folder's bookmarks, or those in no folder (`folder` null). */
export interface BookmarkGroup {
  folder: string | null;
  label: string;
  bookmarks: Bookmark[];
}

/** The label of the group of bookmarks with no folder. */
export const UNFILED_LABEL = "Bookmarks";

/** The bookmarks whose title, address or folder holds `query`, case-insensitively; all of them
 *  for an empty query. */
export function searchBookmarks(bookmarks: readonly Bookmark[], query: string): Bookmark[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...bookmarks];
  return bookmarks.filter(
    (b) =>
      b.title.toLowerCase().includes(q) ||
      b.url.toLowerCase().includes(q) ||
      (b.folder ?? "").toLowerCase().includes(q),
  );
}

/** `bookmarks` by folder: no folder first, then folders by name. */
export function groupByFolder(bookmarks: readonly Bookmark[]): BookmarkGroup[] {
  const byFolder = new Map<string | null, Bookmark[]>();
  for (const b of bookmarks) {
    const list = byFolder.get(b.folder) ?? [];
    list.push(b);
    byFolder.set(b.folder, list);
  }
  const folders = [...byFolder.keys()]
    .filter((f): f is string => f !== null)
    .sort((a, b) => a.localeCompare(b));
  const groups: BookmarkGroup[] = [];
  const unfiled = byFolder.get(null);
  if (unfiled) groups.push({ folder: null, label: UNFILED_LABEL, bookmarks: unfiled });
  for (const folder of folders)
    groups.push({ folder, label: folder, bookmarks: byFolder.get(folder) ?? [] });
  return groups;
}

/** The folder names in use, by name: the choices the edit form offers. */
export function folderNames(bookmarks: readonly Bookmark[]): string[] {
  return [...new Set(bookmarks.flatMap((b) => (b.folder ? [b.folder] : [])))].sort((a, b) =>
    a.localeCompare(b),
  );
}
