// SPDX-License-Identifier: MIT
/**
 * A new shell in a tile, with the tiles flag on: ⌘D opens one in a new tile right of the focused
 * tile, and + New tab's Terminal row opens one as a tile's front tab. The shell starts as a tab of
 * the team's active workspace, as ⌘T's does, then moves into the tile through the one open of a
 * terminal into a tile (`openTerminalInTile`), the same session. Once the tile shows it, the
 * change is recorded once for layout undo and keyboard focus goes to it.
 *
 * With the flag off, no tile on screen, or focus on a workspace's own terminals, nothing opens
 * here and its caller runs today's action (⌘D's split of the CLI workspace grid).
 */
import { activeWorkspaceIdForTeam, getActiveTeamKey } from "@/shared/lib/team-key";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  createTerminalTab,
  selectForegroundTileRoot,
  selectSessionHome,
  selectTerminalPlace,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import type { TileLayout } from "@/shared/tiling/tile-keys";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import {
  focusTileCell,
  focusedTabTileOf,
  recordTileLayoutChange,
  tileKeysOn,
} from "./tile-key-actions";
import { openTerminalInTile, type TileTarget } from "./tile-terminals";

/** How long a new shell may take to start, and then to show in its tile, before it is given up. */
const SHOWN_WITHIN_MS = 10_000;

function layoutOf(teamKey: string): TileLayout {
  return {
    tree: selectForegroundTileRoot(useViewerStore.getState(), teamKey),
    cells: cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey),
  };
}

/** Resolves true once `holds()` is true of the viewer store and the tile tabs, false if it isn't
 *  within `SHOWN_WITHIN_MS`. */
function when(holds: () => boolean): Promise<boolean> {
  if (holds()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const stop = (result: boolean) => {
      clearTimeout(timer);
      offViewer();
      offCells();
      resolve(result);
    };
    const timer = setTimeout(() => stop(false), SHOWN_WITHIN_MS);
    const check = () => {
      if (holds()) stop(true);
    };
    const offViewer = useViewerStore.subscribe(check);
    const offCells = useTileCellTabs.subscribe(check);
  });
}

/**
 * Opens a new shell in `teamKey`'s tiles at `target`: a tab of `{cell}`, shown in front, or a new
 * tile `{beside, axis, side}` of one. Once the tile shows it, the change is one layout undo step
 * and keyboard focus goes to it (its tile). Resolves true then; false with the flag off, no tile
 * on screen, no active workspace to start the shell in, or a start or move that was refused (the
 * status line says why a move was).
 */
export async function openNewShellInTile(teamKey: string, target: TileTarget): Promise<boolean> {
  if (!tileKeysOn() || !selectForegroundTileRoot(useViewerStore.getState(), teamKey)) return false;
  const s = useViewerStore.getState();
  const workspaceId = activeWorkspaceIdForTeam(teamKey, s.activeWorkspace, s.workspaces);
  if (!s.workspaces[teamKey]?.some((w) => w.id === workspaceId)) return false;
  const tab = createTerminalTab();
  try {
    await s.addTerminalTab(teamKey, tab, workspaceId);
  } catch {
    return false; // refused: the host's refusal is already logged
  }
  const session = tab.sessionId;
  if (!(await when(() => !!selectSessionHome(useViewerStore.getState(), session)))) return false;
  const before = layoutOf(teamKey);
  const opened = openTerminalInTile(teamKey, { kind: "shell", tabId: session }, target, null);
  if (opened.status === "refused") {
    postStatusLine({ kind: "info", text: opened.reason });
    return false;
  }
  const cell = "cell" in target ? target.cell : opened.key;
  const shown = () => {
    const layout = layoutOf(teamKey);
    const placed =
      "cell" in target
        ? tabsOf(layout.cells, cell).keys.includes(opened.key)
        : leafWorkspaceIds(layout.tree).includes(opened.key);
    return placed && selectTerminalPlace(useViewerStore.getState(), opened.key) === "tile";
  };
  if (!(await when(shown))) return false;
  recordTileLayoutChange(teamKey, before);
  focusTileCell(teamKey, cell);
  return true;
}

/**
 * ⌘D with tiles on: a new shell in a new tile right of the focused tile, focused, recorded once.
 * False, opening nothing, when the flag is off or no tile with tabs of its own is focused, so
 * today's split runs.
 */
export function splitFocusedTileWithShell(teamKey = getActiveTeamKey()): boolean {
  const cell = teamKey ? focusedTabTileOf(teamKey) : null;
  if (!teamKey || !cell) return false;
  void openNewShellInTile(teamKey, { beside: cell, axis: "row", side: "after" });
  return true;
}
