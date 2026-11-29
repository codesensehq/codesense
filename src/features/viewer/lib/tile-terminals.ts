// SPDX-License-Identifier: MIT
/**
 * Terminals in tiles, with tiles on: opening one into a tile, and making sure none is ever live
 * with nothing on screen to show and end it.
 *
 * A terminal moved into a tile carries `TILE_TAG` and is in no strip or tray, only its tile. The
 * tile holding it is a key in the window's tile tabs or a leaf of some team's foreground tree. If
 * no tile holds it any more (the app crashed with it tiled, a tree was replaced without closing
 * the tile, or the tab was closed from its tile), the reconcile here clears its tag and puts it
 * back in its home workspace's Hidden tabs, reopening a minimized home first. A home that is gone
 * hands the tab to the team's active workspace instead. Only the main window reconciles: it holds
 * every team's trees and the window's tile tabs. Only the main window moves a terminal into a
 * tile, too (`terminal-tile-window.ts`).
 *
 * A window's tile tabs are each team's own (`tile-cell-tabs.ts`), and a tab counts as held only
 * while its cell is a tile of its team's trees.
 */
import { checkTileOpen, tileKindOf, type TerminalPlace } from "@/shared/tiling/tile-kinds";
import { leafWorkspaceIds, type TilePlacementTarget } from "@/shared/tiling/mosaic-tree";
import { terminalTileRefusal } from "@/shared/tiling/terminal-tile-window";
import { openTab } from "@/shared/tiling/tile-tabs";
import { TILE_TAG, USER_HIDDEN_TAG } from "@/shared/lib/terminal-layout-projection";
import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { getErrorMessage } from "@/shared/lib/error-message";
import { parseWorkspaceKey } from "@/shared/lib/workspace-key";
import {
  cellHoldingTab,
  cellsOfTeam,
  heldCellTabKeys,
  useTileCellTabs,
  type TeamCellTabs,
} from "@/shared/stores/tile-cell-tabs";

import {
  activeForegroundLayout,
  getViewerState,
  selectSessionHome,
  selectTerminalPlace,
  selectWorkspaceKey,
  type ViewerState,
} from "./cli-workspace/store/viewer-access";
import {
  terminalPlaceTab,
  terminalSetTags,
} from "./cli-workspace/transport/terminal-layout-source";
import type { SessionListRow } from "./cli-workspace/transport/terminal-session-source";

import { runningSessionOfAgentKey } from "./session-of-agent-key";

/** A terminal moved into a tile, by its team and session. */
export interface TiledTerminal {
  teamKey: string;
  tabId: string;
}

/** Every tiled terminal the layout lists. */
function tiledTerminals(s: ViewerState): TiledTerminal[] {
  const out: TiledTerminal[] = [];
  for (const [key, layout] of Object.entries(s.terminalLayout.byKey)) {
    const teamKey = parseWorkspaceKey(key)?.teamKey;
    if (!teamKey) continue;
    for (const tab of layout.tiledTabs ?? []) out.push({ teamKey, tabId: tab.id });
  }
  return out;
}

/** `teamKey`'s tiles: the leaves of its trees, in every rail. */
function teamLeaves(s: ViewerState, teamKey: string): Set<string> {
  const roots = [
    s.foregroundLayout[teamKey],
    ...Object.values(s.foregroundLayoutByRail[teamKey] ?? {}),
  ];
  return new Set(roots.flatMap((layout) => leafWorkspaceIds(layout?.root ?? null)));
}

/** Every key a tile of this window holds: every team's tree leaves, in every rail, and the tabs
 *  of each of those tiles. `elsewhere` adds keys another window's tiles hold. */
export function heldTileKeys(
  s: ViewerState,
  byTeam: TeamCellTabs,
  elsewhere: Iterable<string> = [],
): Set<string> {
  const held = new Set<string>(elsewhere);
  const teams = new Set([
    ...Object.keys(s.foregroundLayout),
    ...Object.keys(s.foregroundLayoutByRail),
  ]);
  for (const teamKey of teams) {
    const leaves = teamLeaves(s, teamKey);
    for (const id of leaves) held.add(id);
    const tabs = heldCellTabKeys(cellsOfTeam(byTeam, teamKey), (cell) => leaves.has(cell));
    for (const key of tabs) held.add(key);
  }
  return held;
}

/**
 * The tiled terminals no held key names. Null while an agent key is held and the session list
 * is not read: that key may name any of them, so none is called an orphan yet.
 */
export function orphanedTiledTerminals(
  s: ViewerState,
  held: ReadonlySet<string>,
  rows: readonly SessionListRow[] | null,
): TiledTerminal[] | null {
  const sessions = new Set<string>();
  for (const key of held) {
    const kind = tileKindOf(key);
    if (kind === "shell") sessions.add(key);
    else if (kind === "agent") {
      if (!rows) return null;
      const session = runningSessionOfAgentKey(key, rows);
      if (session) sessions.add(session);
    }
  }
  return tiledTerminals(s).filter((t) => !sessions.has(t.tabId));
}

/** Returns a tiled terminal to its home's Hidden tabs (the tray), reopening a minimized home
 *  first; a home that is gone hands it to the team's active workspace. */
async function returnTiledTerminal({ teamKey, tabId }: TiledTerminal): Promise<void> {
  const store = getViewerState();
  const home = selectSessionHome(store, tabId);
  if (!home) return;
  if (home.minimized)
    store.reopenSoftClosedWorkspace(teamKey, home.workspaceId, undefined, {
      keepLayout: true,
    });
  await terminalSetTags(tabId, { [TILE_TAG]: null, [USER_HIDDEN_TAG]: "tab" });
  const s = getViewerState();
  if (home.workspace) {
    await terminalPlaceTab(tabId, selectWorkspaceKey(s, teamKey, home.workspaceId), "background");
  } else {
    await s.adoptTerminalSession(teamKey, tabId);
  }
}

const returning = new Set<string>();

/** Keys other windows' tiles hold, by window label. No window reports any yet. */
const heldElsewhere = new Map<string, ReadonlySet<string>>();

/** Records the tile keys the window `label` holds (an empty set forgets them). */
export function setTileKeysHeldElsewhere(label: string, keys: ReadonlySet<string>): void {
  if (keys.size === 0) heldElsewhere.delete(label);
  else heldElsewhere.set(label, keys);
}

function keysHeldElsewhere(): string[] {
  return [...heldElsewhere.values()].flatMap((keys) => [...keys]);
}

/** Returns every orphaned tiled terminal to its tray, once each. A no-op before the layout and
 *  the saved trees are read, in a satellite window, or while an agent key waits on the session
 *  list. */
export function reconcileTiledTerminals(rows: readonly SessionListRow[] | null): void {
  if (!isMainWindow()) return;
  const s = getViewerState();
  // Before the saved trees load, every leaf would read as gone.
  if (!s.stateLoaded || !s.terminalLayout.hydrated || !s.terminalLayout.tiles) return;
  const held = heldTileKeys(s, useTileCellTabs.getState().byTeam, keysHeldElsewhere());
  for (const orphan of orphanedTiledTerminals(s, held, rows) ?? []) {
    if (returning.has(orphan.tabId)) continue;
    returning.add(orphan.tabId);
    void returnTiledTerminal(orphan)
      .catch((e) => logger.warn("terminal", `return tiled terminal failed: ${getErrorMessage(e)}`))
      .finally(() => returning.delete(orphan.tabId));
  }
}

/** Where a terminal key is live, for `checkTileOpen`: the CLI workspace, or a tile, held by
 *  `cellHolding`'s cell when that is on screen. */
function terminalPlaceOf(
  s: ViewerState,
  key: string,
  rows: readonly SessionListRow[] | null,
  cellHolding: (key: string) => string | null,
): TerminalPlace | null {
  const place = selectTerminalPlace(s, key, (agentKey) => runningSessionOfAgentKey(agentKey, rows));
  if (place !== "tile") return place === null ? null : { where: "cli-workspace" };
  return { where: "tile", cell: cellHolding(key) ?? "" };
}

/** Where `openTerminalInTile` puts a terminal: a tab of an existing cell, or a new tile beside
 *  one. */
export type TileTarget =
  | { cell: string }
  | { beside: string; axis: TilePlacementTarget["axis"]; side: TilePlacementTarget["side"] };

export type OpenInTileResult =
  | { status: "opened"; key: string }
  | { status: "focused"; key: string; cell: string }
  | { status: "refused"; reason: string };

/**
 * Opens the terminal `ref` (a shell or agent tile ref) in a tile of `teamKey`'s tree. The one
 * check of a second live copy comes first (`checkTileOpen`): a tab a tile of the tree on screen
 * already holds is shown, one live in any other tile (another team's, another rail's, another
 * window's) is refused. A CLI-workspace terminal moves, the same PTY; a new tile is placed as a
 * leaf beside `target.beside`. Outside the main window nothing moves.
 */
export function openTerminalInTile(
  teamKey: string,
  ref: unknown,
  target: TileTarget,
  rows: readonly SessionListRow[] | null,
): OpenInTileResult {
  const refusal = terminalTileRefusal();
  if (refusal !== null) return { status: "refused", reason: refusal };
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const s = getViewerState();
  const cell = "cell" in target ? target.cell : target.beside;
  // Only a tile of the tree on screen holds it here; a leaf with no tabs of its own holds one,
  // its own key.
  const leaves = new Set(leafWorkspaceIds(activeForegroundLayout(s, teamKey)?.root ?? null));
  const cellHolding = (key: string) =>
    cellHoldingTab(cells, key, (c) => leaves.has(c)) ?? (leaves.has(key) ? key : null);
  const check = checkTileOpen(ref, {
    cell,
    cellHolding,
    terminalPlace: (key) => terminalPlaceOf(s, key, rows, cellHolding),
  });
  if (check.status === "refused") return check;
  if (check.status === "focus") {
    useTileCellTabs.getState().update(teamKey, (c) => openTab(c, check.cell, check.key));
    return { status: "focused", key: check.key, cell: check.cell };
  }
  if (check.ref.kind !== "shell" && check.ref.kind !== "agent") {
    return { status: "refused", reason: "Only a terminal opens here." };
  }
  if (!check.leavesCliWorkspace) {
    return { status: "refused", reason: "This terminal is not running." };
  }
  const session =
    check.ref.kind === "shell" ? check.ref.tabId : runningSessionOfAgentKey(check.key, rows);
  if (!session) return { status: "refused", reason: "This terminal is not running." };
  if ("cell" in target) {
    const moved = s.moveTerminalTabToTile(teamKey, session, target.cell, check.key);
    return moved
      ? { status: "opened", key: check.key }
      : { status: "refused", reason: "This terminal can't move into a tile." };
  }
  // A new tile: its leaf is the key, which holds itself as its one tab.
  const moved = s.moveTerminalTabToTile(teamKey, session, check.key, check.key);
  if (!moved) return { status: "refused", reason: "This terminal can't move into a tile." };
  s.placeWorkspaceTile(teamKey, check.key, {
    targetWorkspaceId: target.beside,
    axis: target.axis,
    side: target.side,
  });
  return { status: "opened", key: check.key };
}
