// SPDX-License-Identifier: MIT
/**
 * With main's slot on (`isMainSlot`), the per-team viewer is not drawn, so every viewer open
 * (`openFile`, `openFilePreview`: links, the inbox, the docs, Help, another team's doc) becomes a
 * tile in main's workspace instead. The viewer store asks this first (`setMainOpenRedirect`).
 */
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { openFileInTiles, openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { privateFile } from "@/shared/lib/private-file";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { isVirtualTabPath } from "@/shared/lib/virtual-viewer-registry";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { pageTileKey } from "@/shared/tiling/tile-kinds";
import { useViewerStore, type MainOpenRedirect } from "@/shared/stores/viewer-store";

/** Said when a private file can't open as a tile: the hidden viewer is no place to open it. */
export const PRIVATE_FILE_OFF =
  "Not yet available: this private file can't open as a tile without a scratch folder.";

/**
 * Opens `filePath` as a tile in main, the active team's foreground, and says whether it did: a
 * virtual page (Settings, Agents, a dashboard…) as a `page:` tile, a file as a file tile. A
 * file of another team opens there too, keyed by its path, with no team switch. An anchor is
 * dropped: the file opens at its top. An open the user did not ask for (`keepLayout`) leaves the
 * keyboard where it is. False with main's slot off and with no team, so the viewer opens it. A
 * private file the tiles refuse opens nowhere, and the status line says why.
 */
export const openInMain: MainOpenRedirect = (_teamKey, filePath, { preview, keepLayout }) => {
  if (!isMainSlot(useViewerStore.getState())) return false;
  const active = getActiveTeamKey();
  if (!active) return false;
  if (isVirtualTabPath(filePath)) {
    const key = pageTileKey(filePath);
    return key !== null && openKeyInTiles(active, key, { preview, focus: !keepLayout });
  }
  if (openFileInTiles(active, filePath, undefined, { preview, focus: !keepLayout })) return true;
  if (!privateFile(filePath)) return false;
  postStatusLine({ kind: "info", text: PRIVATE_FILE_OFF });
  return true;
};
