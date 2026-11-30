// SPDX-License-Identifier: MIT
/**
 * A new shell or agent in a tile, with the tiles flag on: ⌘D opens a shell in a new tile right of
 * the focused tile, and + New tab's Terminal and Agent… rows open one as a tile's front tab. It
 * starts as a tab of the team's active workspace, as ⌘T's shell or the new terminal chooser's
 * agent does, then moves into the tile through the one open of a terminal into a tile
 * (`openTerminalInTile`), the same session. Once the tile shows it, the
 * change is recorded once for layout undo and keyboard focus goes to it.
 *
 * With the flag off, no tile on screen, or focus on a workspace's own terminals, nothing opens
 * here and its caller runs today's action (⌘D's split of the CLI workspace grid).
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { getErrorMessage } from "@/shared/lib/error-message";
import { logger } from "@/shared/lib/logger";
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
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import {
  focusTileCell,
  focusedTabTileOf,
  recordTileLayoutChange,
  tileKeysOn,
} from "./tile-key-actions";
import { terminalTileKeyOf } from "./session-of-agent-key";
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
export function openNewShellInTile(teamKey: string, target: TileTarget): Promise<boolean> {
  return openStartedInTile(teamKey, target, async (workspaceId) => {
    const tab = createTerminalTab();
    await useViewerStore.getState().addTerminalTab(teamKey, tab, workspaceId);
    return tab.sessionId;
  });
}

/**
 * Launches the saved agent `agentKey` in `teamKey`'s active workspace, as the new terminal
 * chooser's agent pick does, and opens its terminal in the tiles at `target` the same way as
 * `openNewShellInTile`. False, launching nothing, with the flag off or no tile on screen; false
 * too when the launch fails.
 */
export function openNewAgentInTile(
  teamKey: string,
  target: TileTarget,
  agentKey: string,
): Promise<boolean> {
  return openStartedInTile(teamKey, target, async (workspaceKey) => {
    // Loaded on demand: the launch pulls in the dashboard launch spine.
    const { launchAgentInWorkspace } = await import("@/features/story-launch/story-agent-launch");
    const result = await launchAgentInWorkspace({ teamKey, workspaceKey, agent: agentKey });
    for (const warning of result.warnings ?? [])
      postStatusLine({ kind: "info", text: warning.message });
    return result.sessionId;
  });
}

/** Starts a terminal with `start` in `teamKey`'s active workspace (it resolves the terminal's
 *  session), then opens it in the tiles at `target`, recorded once and focused once shown. */
async function openStartedInTile(
  teamKey: string,
  target: TileTarget,
  start: (workspaceId: string) => Promise<string>,
): Promise<boolean> {
  if (!tileKeysOn() || !selectForegroundTileRoot(useViewerStore.getState(), teamKey)) return false;
  const s = useViewerStore.getState();
  const workspaceId = activeWorkspaceIdForTeam(teamKey, s.activeWorkspace, s.workspaces);
  if (!s.workspaces[teamKey]?.some((w) => w.id === workspaceId)) return false;
  let session: string;
  try {
    session = await start(workspaceId);
  } catch (e) {
    logger.warn("tiles", `starting a terminal for a tile failed: ${getErrorMessage(e)}`);
    return false;
  }
  if (!(await when(() => !!selectSessionHome(useViewerStore.getState(), session)))) return false;
  const before = layoutOf(teamKey);
  // An agent's terminal is held by its agent's key when the session list names it, as a drag's is.
  const rows = useInboxSessionsStore.getState().sessions;
  const ref = tileRefOfKey(terminalTileKeyOf(session, rows)) ?? { kind: "shell", tabId: session };
  const opened = openTerminalInTile(teamKey, ref, target, rows);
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
    // By its session: an agent's key needs the session list to name its place.
    return placed && selectTerminalPlace(useViewerStore.getState(), session) === "tile";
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
