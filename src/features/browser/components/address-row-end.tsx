// SPDX-License-Identifier: MIT
/**
 * The address row's right end: the bookmark star (filled when the page is bookmarked; a click adds
 * it, or removes it when it is) and the tab's ⋯ menu (History, ⌘Y; Bookmarks; Clear browsing
 * data…).
 */
import { Eraser, History, MoreHorizontal, Star } from "lucide-react";
import { useState } from "react";
import { ClearBrowsingDataDialog } from "./clear-browsing-data-dialog";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { logger } from "@/shared/lib/logger";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";

import { bookmarkKey, pressStar } from "../lib/bookmark-store";
import { bookmarkStoreOf, useBrowserLibrary, useBrowserLibrarySync } from "../lib/browser-library";
import { openBookmarksBeside, openHistoryBeside } from "../lib/browser-open";
import { useBrowserPages } from "../lib/browser-pages";

const BUTTON =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

export function AddressRowEnd({ tile }: { tile: string }) {
  useBrowserLibrarySync();
  const page = useBrowserPages((s) => s.pages[tile]);
  const org = useBrowserLibrary((s) => s.org);
  const url = page?.url && /^https?:/i.test(page.url) ? page.url : "";
  const bookmark = useBrowserLibrary((s) =>
    url ? (s.bookmarks.find((b) => bookmarkKey(b.url) === bookmarkKey(url)) ?? null) : null,
  );
  const star = async () => {
    if (!org || !url) return;
    const store = bookmarkStoreOf(org);
    try {
      if (bookmark) await store.remove(bookmark.id);
      else await pressStar(store, { url, title: page?.title ?? "" });
    } catch (e) {
      logger.warn("browser", `The bookmark wasn't saved: ${String(e)}`);
    }
  };
  const [clearing, setClearing] = useState(false);
  return (
    <>
      <button
        type="button"
        data-browser-star={bookmark ? "on" : "off"}
        aria-pressed={!!bookmark}
        aria-label={bookmark ? "Remove bookmark" : "Bookmark this page"}
        title={bookmark ? "Remove bookmark" : "Bookmark this page"}
        className={BUTTON}
        disabled={!org || !url}
        onClick={() => void star()}
      >
        <Star size={13} className={bookmark ? "fill-current text-warning-ink" : undefined} />
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="More" title="More" className={BUTTON}>
            <MoreHorizontal size={14} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => openHistoryBeside(tile)}>
            <History size={13} />
            History
            <DropdownMenuShortcut>{formatKeystrokeDisplay("CmdOrCtrl+Y")}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openBookmarksBeside(tile)}>
            <Star size={13} />
            Bookmarks
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setClearing(true)}>
            <Eraser size={13} />
            Clear browsing data…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ClearBrowsingDataDialog open={clearing} onOpenChange={setClearing} />
    </>
  );
}
