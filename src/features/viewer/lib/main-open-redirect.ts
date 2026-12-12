// SPDX-License-Identifier: MIT
/**
 * With main's slot on (`isMainSlot`), the per-team viewer is not drawn, so every viewer open
 * (`openFile`, `openFilePreview`: links, the inbox, the docs, Help, another team's doc) becomes a
 * tile in main's workspace instead. The viewer store asks this first (`setMainOpenRedirect`).
 */
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import {
  fileTileKeyOf,
  openFileInTiles,
  openKeyInTiles,
} from "@/features/viewer/lib/tile-key-actions";
import { openPageInFileArea } from "@/features/shell/file-area/file-area";
import { privateFile } from "@/shared/lib/private-file";
import { getActiveTeamKey, teamKeyHasTeam } from "@/shared/lib/team-key";
import { isVirtualTabPath } from "@/shared/lib/virtual-viewer-registry";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { isFileAreaPageKey, pageTileKey } from "@/shared/tiling/tile-kinds";
import { useViewerStore, type MainOpenRedirect } from "@/shared/stores/viewer-store";

/** Said when a private file can't open as a tile: the hidden viewer is no place to open it. */
export const PRIVATE_FILE_OFF =
  "Not yet available: a private file opens as a tile only when it replaces one of the team's files.";
/** Said when no tile key holds the path: a relative one, or one whose team hasn't loaded. */
export const UNKEYED_FILE_OFF =
  "Not yet available: a file opens as a tile only by its full path, once its team has loaded.";
/** Said when a virtual page has no tile of its own. */
export const UNKEYED_PAGE_OFF = "Not yet available: this page can't open as a tile.";
/** Said when no team shows, so main has no tiles to open it in. */
export const NO_TEAM_OFF = "Not yet available: open a team to open this.";
/** Said when main's tiles still take nothing, even as a new workspace. */
export const NO_TILES_OFF = "Not yet available: main has no tiles to open this in.";

/** Says why an open landed nowhere, and that it was handled: the hidden viewer opens nothing. */
function refused(text: string): true {
  postStatusLine({ kind: "info", text });
  return true;
}

/**
 * Opens `filePath` as a tile in main, the active team's foreground, and says whether it did: a
 * virtual page (a dashboard…) as a `page:` tile, Agents, Settings and a machine's settings in the
 * file area, a file as a file tile. A
 * file of another team opens there too, keyed by its own team's content (`doc:`), with no team
 * switch. An anchor is dropped: the file opens at its top. An open the user did not ask for
 * (`keepLayout`) leaves the keyboard where it is, unless main has no workspace to open it in:
 * then it opens one, as the user's own open does, but never for an agent's (`by`). `onScreenOnly`
 * as in `tryOpenKeyInTiles`. False with main's slot off, so the viewer opens it. With it on, an
 * open the tiles refuse opens nowhere, and the status line says why.
 */
export const openInMain: MainOpenRedirect = (
  teamKey,
  filePath,
  { preview, keepLayout, by, onScreenOnly },
) => {
  if (!isMainSlot(useViewerStore.getState())) return false;
  const active = getActiveTeamKey();
  if (!teamKeyHasTeam(active)) return refused(NO_TEAM_OFF);
  let open: (focus: boolean) => boolean;
  if (isVirtualTabPath(filePath)) {
    const key = pageTileKey(filePath);
    if (key === null) return refused(UNKEYED_PAGE_OFF);
    // Agents, Settings and a machine's settings open in the file area, beside nav files.
    open = isFileAreaPageKey(key)
      ? (focus) => openPageInFileArea(active, key, focus)
      : (focus) => openKeyInTiles(active, key, { preview, focus, by });
  } else {
    const keyTeam = teamKey || active;
    open = (focus) =>
      openFileInTiles(active, filePath, undefined, {
        preview,
        focus,
        keyTeam,
        by,
        onScreenOnly,
      });
    if (privateFile(filePath)) return open(!keepLayout) || refused(PRIVATE_FILE_OFF);
    if (fileTileKeyOf(keyTeam, filePath) === null) return refused(UNKEYED_FILE_OFF);
  }
  // With no workspace in main, only an open that focuses starts one, and an agent's never does.
  const agent = by?.kind === "agent";
  if (open(!keepLayout) || (keepLayout && !agent && open(true))) return true;
  return refused(NO_TILES_OFF);
};
