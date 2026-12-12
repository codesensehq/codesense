// SPDX-License-Identifier: MIT
/**
 * Opening things beside a Browser tab: its History (⌘Y, the ⋯ menu) and its Bookmarks (the ⋯ menu)
 * in the same tile group, and a page from either back in the tab that opened it (or a new one).
 */
import { closeKeyInTiles, openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { heldTileKeys } from "@/features/viewer/lib/tile-terminals";
import { cellHoldingTab, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { pageTileKey } from "@/shared/tiling/tile-kinds";

import { browserNavigate, type BrowserPopup } from "./browser-commands";
import { newBrowserKey } from "./browser-engine";
import { rememberAddress } from "./browser-recent";
import { asAgent } from "@/shared/lib/unasked-focus";

export const HISTORY_VIRTUAL_PATH = "virtual://browser-history";
export const HISTORY_KEY = pageTileKey(HISTORY_VIRTUAL_PATH) ?? "page:browser-history";
export const BOOKMARKS_VIRTUAL_PATH = "virtual://browser-bookmarks";
const BOOKMARKS_KEY = pageTileKey(BOOKMARKS_VIRTUAL_PATH) ?? "page:browser-bookmarks";

/** The tree and cell holding tab `key` (a cell's tab, or a cell of its own), or null. */
export function placeOfTab(key: string): { scopeId: string; cell: string } | null {
  const byTeam = useTileCellTabs.getState().byTeam;
  for (const [scopeId, cells] of Object.entries(byTeam)) {
    const cell = cellHoldingTab(cells, key);
    if (cell) return { scopeId, cell };
  }
  for (const [scopeId, keys] of heldTileKeys(useViewerStore.getState(), byTeam).byTeam)
    if (keys.has(key)) return { scopeId, cell: key };
  return null;
}

/** The Browser tab History opens pages in: the one it was opened from, while it is still open. */
let opener: string | null = null;

/** Opens History as a tab of the group holding Browser tab `from`. */
export function openHistoryBeside(from: string): void {
  openPageBeside(from, HISTORY_KEY);
}

/** Opens Bookmarks as a tab of the group holding Browser tab `from`; a bookmark opens in `from`,
 *  as a History entry does. */
export function openBookmarksBeside(from: string): void {
  openPageBeside(from, BOOKMARKS_KEY);
}

/** Focuses the group holding tab `from`, so what opens next opens there; its place, or null. */
function focusGroupOf(from: string): { scopeId: string; cell: string } | null {
  const place = placeOfTab(from);
  if (place) useTileFocus.getState().focusTile(place.scopeId, place.cell);
  return place;
}

function openPageBeside(from: string, page: string): void {
  opener = from;
  const place = focusGroupOf(from);
  if (place) openKeyInTiles(place.scopeId, page);
}

/**
 * A page in Browser tab `opener` opened tab `key` as a popup (a sign-in window, `window.open`):
 * it opens in the opener's group and shows. Closing itself (a finished sign-in), its tab closes
 * and the opener shows again, as a change nobody pressed for: focus moves only where the
 * keyboard is free (`asAgent`). A window that holds no opener does nothing.
 */
export function routePopup({ key, opener, closed }: BrowserPopup): void {
  if (!closed) {
    const place = focusGroupOf(opener);
    if (place) openKeyInTiles(place.scopeId, key);
    return;
  }
  asAgent(() => {
    const popup = placeOfTab(key);
    if (popup) closeKeyInTiles(popup.scopeId, key);
    const back = placeOfTab(opener);
    if (back) openKeyInTiles(back.scopeId, opener);
  });
}

/** Opens `url` in the Browser tab History was opened from, else in a new one beside History. */
export function openFromHistory(url: string): void {
  const into = opener && placeOfTab(opener) ? opener : null;
  if (into) {
    const place = placeOfTab(into);
    if (place) openKeyInTiles(place.scopeId, into);
    void browserNavigate(into, url).catch(() => {});
    return;
  }
  const history = placeOfTab(HISTORY_KEY);
  if (!history) return;
  const key = newBrowserKey();
  // The new tab opens at this address (`lastAddressOf`).
  rememberAddress(key, url);
  opener = key;
  useTileFocus.getState().focusTile(history.scopeId, history.cell);
  openKeyInTiles(history.scopeId, key);
}
