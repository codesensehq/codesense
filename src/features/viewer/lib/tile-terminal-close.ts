// SPDX-License-Identifier: MIT
/**
 * A terminal tile tab's close, the one path a tab bar's × and a later tile verb share.
 *
 * The close asks first (`beforeClose`, where the terminal check here is registered): a shell
 * with a job running names it and waits for End, and a cancel, a failed check or a failed probe
 * keeps the tile, its tab and its PTY. Each refusal names its reason and the fix; a caller with
 * no asker (a verb) gets the refusal rather than a dialog, and confirms with `confirm`. Then
 * the tab leaves its cell, a cell it emptied leaves the tree, and the terminal goes: a shell
 * ends, its PTY killed; an agent goes back to its home's Hidden tabs, still running. The close
 * resolves once that is done. While a shell's kill runs it is in `endingTileKeys`, so the orphan
 * reconcile never returns it to a tray; one whose end fails the close returns there itself, and
 * refuses with `endFailed`.
 *
 * In a satellite the close returns nothing itself: `main` returns every terminal, so one
 * window's returns dedupe. A shell's key stays the satellite's in the owner map until its end
 * settles, so `main` counts it held while the kill runs, and is then let go; an agent's key is
 * let go at once. `main`'s reconcile returns whatever is still running, once.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { getErrorMessage } from "@/shared/lib/error-message";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  beforeClose,
  CLOSED,
  registerBeforeClose,
  type BeforeCloseScope,
  type CloseResult,
} from "@/shared/tiling/tile-before-close";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { closeTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { releaseTileKey } from "@/shared/windows/tile-key-release";

import {
  getViewerState,
  selectSessionHome,
  selectTerminalPlace,
} from "./cli-workspace/store/viewer-access";
import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { askEndTileTerminals, endTileTerminals } from "./terminal-close";
import { setTileFileDirty } from "./tile-dirty-guard";
import { endingTileKeys, returnToTray } from "./tile-terminals";

// A tile key names its terminal, so the check finds each shell's home itself: the close below
// only closes a key its team's cell holds.
registerBeforeClose((tileKeys, scope) => askEndTileTerminals(null, tileKeys, scope));

/** Whether `key` is a terminal's tile key, a shell's or an agent's. */
export function isTerminalTileKey(key: string): boolean {
  const kind = tileKindOf(key);
  return kind === "shell" || kind === "agent";
}

const heldIn = (teamKey: string, cell: string, key: string) =>
  tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell).keys.includes(key);

/** The tile no longer holds the tab, so nothing closed. */
export const NOT_HELD: CloseResult = {
  closed: false,
  reason: "notHeld",
  fix: "That tile no longer holds the tab; close it where it is now.",
};

const END_FAILED: CloseResult = {
  closed: false,
  reason: "endFailed",
  fix: "The shell could not be ended and is back in its workspace's tray, still running; end it from there.",
};

/**
 * Closes the tab `key` of `teamKey`'s tile `cell`. The checks ask through `ask` (the app passes
 * its End dialog); with none they refuse what would need asking, and `confirm` skips the ask.
 * Closed once the tab has left its cell and its terminal is gone: a shell ended, an agent in its
 * home's Hidden tabs. A shell whose end fails is back in its tray when this resolves, refused
 * with `endFailed`; any other refusal leaves everything as it was. `leave`, when given, takes the
 * tab out of its cell in the caller's own way (the tile keys hand the space to the neighbour);
 * false from it, or none given, closes it here and drops a tile it emptied.
 */
export async function closeTileTab(
  teamKey: string,
  cell: string,
  key: string,
  {
    ask,
    confirm,
    leave,
  }: Pick<BeforeCloseScope, "ask" | "confirm"> & { leave?: () => boolean } = {},
): Promise<CloseResult> {
  if (!heldIn(teamKey, cell, key)) return NOT_HELD;
  const asked = await beforeClose([key], { ask, confirm });
  if (!asked.closed) return asked;
  // The ask may have waited: closed meanwhile, there is nothing left to close.
  if (!heldIn(teamKey, cell, key)) return NOT_HELD;
  const kind = tileKindOf(key);
  const satellite = !isMainWindow();
  const agentSession =
    kind === "agent"
      ? runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions)
      : null;
  // A satellite never reconciles: `main` holds its shell by the owner map instead.
  if (kind === "shell" && !satellite) endingTileKeys.add(key);
  let endFailed = false;
  try {
    if (!leave?.()) {
      let emptied = false;
      useTileCellTabs.getState().update(teamKey, (cells) => {
        const closed = closeTab(cells, cell, key);
        emptied = closed.emptied;
        return closed.cells;
      });
      if (emptied) getViewerState().closeForegroundTile(teamKey, cell, { gesture: "tab.close" });
    }
    // Its edits were discarded at the ask: the mark goes now that the tab has left.
    if (kind === "file") setTileFileDirty(key, false);
    if (kind === "shell") {
      try {
        await endTileTerminals(teamKey, [key]);
      } catch (e) {
        logger.warn("terminal", `end tiled terminal failed: ${getErrorMessage(e)}`);
        endFailed = true;
      }
    } else if (agentSession && !satellite) {
      const s = getViewerState();
      const home = selectSessionHome(s, agentSession);
      if (home?.teamKey === teamKey && selectTerminalPlace(s, key, () => agentSession) === "tile")
        await returnToTray({ teamKey, tabId: agentSession });
    }
  } finally {
    // Whatever threw, the reconcile may return the shell to a tray again.
    if (kind === "shell") endingTileKeys.delete(key);
  }
  if (satellite && isTerminalTileKey(key)) await releaseTileKey(teamKey, key);
  if (!endFailed) return CLOSED;
  if (satellite) return END_FAILED;
  // Out of its cell and still running: straight back to its tray, not at the next reconcile.
  await returnToTray({ teamKey, tabId: key });
  return END_FAILED;
}
