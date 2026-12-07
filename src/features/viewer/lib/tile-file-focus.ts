// SPDX-License-Identifier: MIT
/**
 * The focused file tile, with the tiles flag on: the file its focused tile shows, which owns find
 * (⌘F docks find under that tile's bar), its Rendered · Source mode (⇧⌘V) and export (⌘⇧E). A click anywhere in a file
 * tile focuses it: outside a frame its body takes keyboard focus, which feeds the tile-focus
 * store; inside an HTML file's frame the frame reports its focus to the host
 * (`codesense:frame-focus`), and the host focuses the tile holding that frame. Window-local: no
 * kit op and no group-file change.
 */
import { useEffect } from "react";

import { isInHiddenTeam } from "@/shared/lib/warm-scopes/hidden-team";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { fileAppOf } from "@/shared/tiling/file-app";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { focusedFileAreaKey } from "@/features/shell/file-area/file-area";

import { canExportToPdf, exportViewerToPdf } from "./export-pdf";
import { readTileDocFile } from "./tile-doc-file";
import { isTileFileEditing, toggleTileFileMode } from "./tile-file-edit";
import { isTilePanelOpenNow, setTileFilePanel } from "./tile-file-panels";
import { focusedTabTileOf } from "./tile-key-actions";

/** The key of the file the file area shows with focus in it, else the focused tile of `teamKey`, or null: the flag is off, focus is
 *  outside the tiles or on a workspace, or the focused tile's shown tab is not a file. */
export function focusedFileTileKey(teamKey = getActiveTeamKey()): string | null {
  // Focus in the file area: the file it shows.
  const inArea = focusedFileAreaKey();
  if (inArea) return inArea;
  const cell = focusedTabTileOf(teamKey);
  if (!cell) return null;
  const key = tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell).active;
  return tileRefOfKey(key)?.kind === "file" ? key : null;
}

/** ⌘F with a file tile focused: docks find under its bar. False when no file tile is focused,
 *  so the caller keeps today's find. */
export function openFindInFocusedFileTile(teamKey = getActiveTeamKey()): boolean {
  const key = focusedFileTileKey(teamKey);
  if (!key) return false;
  setTileFilePanel(key, "find", true);
  return true;
}

/** The Metadata hotkey with a file tile focused: opens its band, or closes it while it is open (a
 *  tile that is editing has none). False when no file tile is focused. */
export function toggleMetadataInFocusedFileTile(teamKey = getActiveTeamKey()): boolean {
  const key = focusedFileTileKey(teamKey);
  if (!key) return false;
  const copy = focusedFileAreaKey() ? "area" : "tiles";
  if (isTileFileEditing(key, copy)) return true;
  setTileFilePanel(key, "metadata", !isTilePanelOpenNow(key, "metadata"));
  return true;
}

/** ⇧⌘V with a file tile focused: switches a Markdown or HTML tile between Rendered and Source,
 *  the same flag the tab bar's switch sets. A file with no modes (code, a drawing) takes the key
 *  and does nothing. False when no file tile is focused, so the caller keeps today's ⇧⌘V. */
export function toggleModeOfFocusedFileTile(teamKey = getActiveTeamKey()): boolean {
  const key = focusedFileTileKey(teamKey);
  if (!key) return false;
  const ref = tileRefOfKey(key);
  // Focus in the file area switches the area's copy; a file also in the tiles keeps its own mode.
  const copy = focusedFileAreaKey() ? "area" : "tiles";
  if (ref?.kind === "file" && fileAppOf(ref.path)?.modes) void toggleTileFileMode(key, copy);
  return true;
}

/** ⌘⇧E with a file tile focused: exports that tile's file, as its ⋯ Export to PDF does, or
 *  nothing when it can't be exported, never another file. False when no file tile is focused, so
 *  the caller keeps today's export. */
export function exportFocusedFileTile(teamKey = getActiveTeamKey()): boolean {
  const key = focusedFileTileKey(teamKey);
  if (!key) return false;
  const file = readTileDocFile(key);
  if (file && canExportToPdf(file.filePath))
    void exportViewerToPdf(file.filePath, file.teamContentPath);
  return true;
}

/** The cell of the tile frame holding `el`, or null outside the tiles. */
function cellOfElement(el: Element): string | null {
  if (!el.closest("[data-tile-host-mount], [data-tile-body-layer]")) return null;
  return el.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame ?? null;
}

/** Focuses `teamKey`'s tile holding `frame` each time focus moves inside the frame's document,
 *  which the host never hears as focus of its own. A frame in a warm team hidden behind the one
 *  on screen focuses nothing. */
export function useFrameFocusesTile(frame: HTMLIFrameElement | null, teamKey: string | null) {
  useEffect(() => {
    if (!frame || !teamKey) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.contentWindow) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      if ((data as { type?: unknown }).type !== "codesense:frame-focus") return;
      if (isInHiddenTeam(frame)) return;
      const cell = cellOfElement(frame);
      if (cell) useTileFocus.getState().focusTile(teamKey, cell);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frame, teamKey]);
}
