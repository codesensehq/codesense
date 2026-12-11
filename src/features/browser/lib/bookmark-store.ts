// SPDX-License-Identifier: MIT
/**
 * The Browser tile's bookmarks, behind one small store, so where they live can change without the
 * tile changing: records in the person's space (the `browser` app's owned `bookmarks`
 * collection, recommended) or the browser's own profile. The tile reads and writes only through
 * a `BookmarkStore`.
 *
 * A page is bookmarked by its URL without the fragment (`bookmarkKey`), so `#section` links to a
 * bookmarked page fill its star too. Bookmarks list newest first.
 */

/** One bookmark. */
export interface Bookmark {
  id: string;
  url: string;
  title: string;
  /** Its folder's name, or null at the top level. */
  folder: string | null;
  /** When it was made, in milliseconds since the epoch. */
  created: number;
}

/** A new bookmark: the page's address and title, and a folder when the person picked one. */
export interface NewBookmark {
  url: string;
  title: string;
  folder?: string | null;
}

/** What a second click on the star edits. */
export interface BookmarkEdit {
  title?: string;
  folder?: string | null;
}

/** Where the bookmarks live. Every write answers what it wrote, and `subscribe` hears each
 *  change with the whole list. */
export interface BookmarkStore {
  /** Every bookmark, newest first. */
  list(): Promise<Bookmark[]>;
  /** The bookmark of the page at `url` (fragment ignored), or null. */
  byUrl(url: string): Promise<Bookmark | null>;
  /** Bookmarks a page; a page already bookmarked answers its bookmark unchanged. */
  add(input: NewBookmark): Promise<Bookmark>;
  update(id: string, edit: BookmarkEdit): Promise<Bookmark>;
  remove(id: string): Promise<void>;
  /** Hears the whole list after each change; returns the unsubscribe. */
  subscribe(listener: (bookmarks: readonly Bookmark[]) => void): () => void;
}

/** The address a page is bookmarked by: its URL without the fragment. An address that does not
 *  parse is kept as it is, trimmed. */
export function bookmarkKey(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return trimmed;
  }
}

/** A title for a page with none: its host, else its address. */
export function bookmarkTitle(url: string, title: string): string {
  const named = title.trim();
  if (named) return named;
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** A bookmark's fields as a record of the `bookmarks` collection stores them. */
export interface BookmarkRecord {
  id: string;
  fields: { url: string; title: string; folder: string | null; created: number };
}

export const toBookmarkRecord = (b: Bookmark): BookmarkRecord => ({
  id: b.id,
  fields: { url: b.url, title: b.title, folder: b.folder, created: b.created },
});

/** A record read back as a bookmark, or null when it is not one (a row with no address). */
export function fromBookmarkRecord(record: {
  id: string;
  fields?: Record<string, unknown>;
}): Bookmark | null {
  const f = record.fields ?? {};
  if (typeof f.url !== "string" || !f.url.trim()) return null;
  return {
    id: record.id,
    url: f.url,
    title: bookmarkTitle(f.url, typeof f.title === "string" ? f.title : ""),
    folder: typeof f.folder === "string" && f.folder.trim() ? f.folder : null,
    created: typeof f.created === "number" ? f.created : 0,
  };
}

const newestFirst = (a: Bookmark, b: Bookmark) => b.created - a.created;

/** A store kept in memory: the tests' store, and the shape a backed store follows. */
export function createMemoryBookmarkStore(
  seed: readonly Bookmark[] = [],
  now: () => number = Date.now,
  newId: () => string = () => crypto.randomUUID(),
): BookmarkStore {
  let bookmarks = [...seed].sort(newestFirst);
  const listeners = new Set<(bookmarks: readonly Bookmark[]) => void>();
  const changed = () => {
    for (const listener of listeners) listener(bookmarks);
  };
  const find = (id: string) => {
    const found = bookmarks.find((b) => b.id === id);
    if (!found) throw new Error(`no bookmark ${id}`);
    return found;
  };
  return {
    list: async () => bookmarks,
    byUrl: async (url) => bookmarks.find((b) => b.url === bookmarkKey(url)) ?? null,
    add: async ({ url, title, folder = null }) => {
      const key = bookmarkKey(url);
      const existing = bookmarks.find((b) => b.url === key);
      if (existing) return existing;
      const made: Bookmark = {
        id: newId(),
        url: key,
        title: bookmarkTitle(key, title),
        folder: folder?.trim() || null,
        created: now(),
      };
      bookmarks = [made, ...bookmarks].sort(newestFirst);
      changed();
      return made;
    },
    update: async (id, edit) => {
      const was = find(id);
      const next: Bookmark = {
        ...was,
        ...(edit.title !== undefined ? { title: bookmarkTitle(was.url, edit.title) } : {}),
        ...(edit.folder !== undefined ? { folder: edit.folder?.trim() || null } : {}),
      };
      bookmarks = bookmarks.map((b) => (b.id === id ? next : b));
      changed();
      return next;
    },
    remove: async (id) => {
      if (!bookmarks.some((b) => b.id === id)) return;
      bookmarks = bookmarks.filter((b) => b.id !== id);
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The star's click: bookmarks the page when it is not, and otherwise answers its bookmark, which
 *  the tile then offers to edit or remove. */
export async function pressStar(
  store: BookmarkStore,
  page: { url: string; title: string },
): Promise<{ bookmark: Bookmark; added: boolean }> {
  const existing = await store.byUrl(page.url);
  if (existing) return { bookmark: existing, added: false };
  return { bookmark: await store.add(page), added: true };
}

/** The bookmarks that match what the person typed, for the first group of address-bar
 *  suggestions: by title or address, case-insensitively, newest first, at most `limit`. */
export function matchBookmarks(
  bookmarks: readonly Bookmark[],
  typed: string,
  limit = 5,
): Bookmark[] {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  return bookmarks
    .filter((b) => b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q))
    .slice(0, limit);
}
