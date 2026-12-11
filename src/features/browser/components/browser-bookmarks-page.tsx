// SPDX-License-Identifier: MIT
/**
 * The Browser's Bookmarks, as a page in a tile (the ⋯ menu of a Browser tab): every bookmark, by
 * folder. Search filters by title, address and folder; a click opens the page in the tab the list
 * came from. The person renames a bookmark, moves it to a folder or deletes it; agents only read
 * bookmarks (records gate).
 */
import { useMemo, useState } from "react";
import { Check, Pencil, Search, Star, X } from "lucide-react";

import { logger } from "@/shared/lib/logger";

import type { Bookmark } from "../lib/bookmark-store";
import { folderNames, groupByFolder, searchBookmarks } from "../lib/browser-bookmarks-view";
import { bookmarkStoreOf, useBrowserLibrary, useBrowserLibrarySync } from "../lib/browser-library";
import { openFromHistory } from "../lib/browser-open";
import { shownUrl } from "../lib/browser-suggest";

const ICON_BUTTON =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground";

export function BrowserBookmarksPage() {
  useBrowserLibrarySync();
  const org = useBrowserLibrary((s) => s.org);
  const bookmarks = useBrowserLibrary((s) => s.bookmarks);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const groups = useMemo(
    () => groupByFolder(searchBookmarks(bookmarks, query)),
    [bookmarks, query],
  );
  const folders = useMemo(() => folderNames(bookmarks), [bookmarks]);

  const change = async (write: () => Promise<unknown>) => {
    try {
      await write();
    } catch (e) {
      logger.warn("browser", `The bookmark wasn't changed: ${String(e)}`);
    }
  };
  const remove = (b: Bookmark) => org && void change(() => bookmarkStoreOf(org).remove(b.id));
  const save = (b: Bookmark, title: string, folder: string) => {
    setEditing(null);
    if (org)
      void change(() => bookmarkStoreOf(org).update(b.id, { title, folder: folder || null }));
  };

  return (
    <div data-browser-bookmarks="" className="flex h-full min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-2">
        <div className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/60 px-2 focus-within:ring-1 focus-within:ring-ring">
          <Search size={12} className="shrink-0 text-muted-foreground" />
          <input
            aria-label="Search bookmarks"
            placeholder="Search bookmarks"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {!org ? (
          <p className="p-4 text-center text-xs text-muted-foreground">
            Bookmarks are kept per organisation. Pick one to see them.
          </p>
        ) : groups.length === 0 ? (
          <p className="p-4 text-center text-xs text-muted-foreground">
            {query ? "No bookmarks match." : "Pages you star in a Browser tab show here."}
          </p>
        ) : (
          groups.map((group) => (
            <section
              key={group.folder ?? ""}
              data-bookmark-folder={group.folder ?? ""}
              className="mb-3"
            >
              <h3 className="sticky top-0 bg-background py-1 text-[11px] font-semibold text-muted-foreground">
                {group.label}
              </h3>
              <ul>
                {group.bookmarks.map((b) =>
                  editing === b.id ? (
                    <BookmarkEditRow
                      key={b.id}
                      bookmark={b}
                      folders={folders}
                      onSave={(title, folder) => save(b, title, folder)}
                      onCancel={() => setEditing(null)}
                    />
                  ) : (
                    <li
                      key={b.id}
                      data-bookmark={b.id}
                      className="group flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-foreground/[0.05]"
                    >
                      <Star size={13} className="shrink-0 fill-current text-warning-ink" />
                      <button
                        type="button"
                        title={b.url}
                        className="flex min-w-0 flex-1 items-baseline gap-2 text-left text-xs"
                        onClick={() => openFromHistory(b.url)}
                      >
                        <span className="truncate">{b.title || shownUrl(b.url)}</span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {shownUrl(b.url)}
                        </span>
                      </button>
                      <span className="invisible flex shrink-0 gap-0.5 group-hover:visible group-focus-within:visible">
                        <button
                          type="button"
                          aria-label={`Edit ${b.title || b.url}`}
                          title="Rename or move to a folder"
                          className={ICON_BUTTON}
                          onClick={() => setEditing(b.id)}
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${b.title || b.url} from bookmarks`}
                          title="Delete bookmark"
                          className={ICON_BUTTON}
                          onClick={() => remove(b)}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    </li>
                  ),
                )}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

/** A bookmark's row while it is edited: its name and its folder (a name in use, or a new one). */
function BookmarkEditRow({
  bookmark,
  folders,
  onSave,
  onCancel,
}: {
  bookmark: Bookmark;
  folders: readonly string[];
  onSave: (title: string, folder: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(bookmark.title);
  const [folder, setFolder] = useState(bookmark.folder ?? "");
  const listId = `bookmark-folders-${bookmark.id}`;
  const field =
    "h-6 min-w-0 rounded-md bg-muted/60 px-2 text-xs outline-none focus:ring-1 focus:ring-ring";
  return (
    <li
      data-bookmark-edit={bookmark.id}
      className="flex items-center gap-1.5 rounded-md px-1.5 py-1"
    >
      <form
        className="flex min-w-0 flex-1 items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(title.trim(), folder.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
      >
        <input
          aria-label="Name"
          className={`${field} flex-1`}
          value={title}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
        />
        <input
          aria-label="Folder"
          placeholder="No folder"
          list={listId}
          className={`${field} w-32`}
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
        <datalist id={listId}>
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <button type="submit" aria-label="Save" title="Save" className={ICON_BUTTON}>
          <Check size={12} />
        </button>
        <button
          type="button"
          aria-label="Cancel"
          title="Cancel"
          className={ICON_BUTTON}
          onClick={onCancel}
        >
          <X size={12} />
        </button>
      </form>
    </li>
  );
}
