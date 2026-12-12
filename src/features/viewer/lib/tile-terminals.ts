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
 * every team's trees and the window's tile tabs. A terminal moves into a tile only once the tile
 * host draws workspace leaves (`terminal-tile-window.ts`).
 *
 * A window's tile tabs are each team's own (`tile-cell-tabs.ts`), and a tab counts as held only
 * while its cell is a tile of its team's trees. A terminal counts as held only by its own team's
 * tiles, as its tile body draws only its own team's terminal. Only this Mac's terminals move
 * into its tiles; a remote Machine's tab is never one of them.
 *
 * A terminal a satellite's tile holds is held too: the owner map names each satellite's tile
 * keys, which name no team (a shell's tab id and an agent's session are unique across teams). A
 * satellite never returns a terminal itself; it lets the key go and `main` returns it, so one
 * window's `returning` dedupes every return.
 */
import {
  checkTileOpen,
  parseTileRef,
  tileKeyOf,
  tileKindOf,
  tileRefOfKey,
  type TerminalPlace,
} from "@/shared/tiling/tile-kinds";
import { leafWorkspaceIds, type TilePlacementTarget } from "@/shared/tiling/mosaic-tree";
import { terminalTileRefusal } from "@/shared/tiling/terminal-tile-window";
import { closeTab, openTab } from "@/shared/tiling/tile-tabs";
import { TILE_TAG, USER_HIDDEN_TAG } from "@/shared/lib/terminal-layout-projection";
import { layoutsHydrating, minimizedTileKeys } from "@/shared/stores/layout-store-client";
import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { getErrorMessage } from "@/shared/lib/error-message";
import { parseWorkspaceKey } from "@/shared/lib/workspace-key";
import { buildTeamKey } from "@/shared/lib/team-key";
import { onOwnerMapChange, ownerMapRead, satelliteTileIds } from "@/shared/windows/owner-map";
import {
  cellHoldingTab,
  cellsOfTeam,
  heldCellTabKeys,
  restoredTerminalKeys,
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

import {
  liveKeyOfAgentKey,
  runningSessionOfAgentKey,
  sessionOfAgentKey,
  terminalTileKeyOf,
} from "./session-of-agent-key";
import { retargetAgentTab } from "./agent-tab-retarget";
import { coveredTileKeys } from "./tile-span-stack";

/** A terminal moved into a tile, by its team and session. */
export interface TiledTerminal {
  teamKey: string;
  tabId: string;
}

/** Every tiled terminal of this Mac the layout lists. */
function tiledTerminals(s: ViewerState): TiledTerminal[] {
  const out: TiledTerminal[] = [];
  for (const [key, layout] of Object.entries(s.terminalLayout.byKey)) {
    const teamKey = parseWorkspaceKey(key)?.teamKey;
    if (!teamKey) continue;
    for (const tab of layout.tiledTabs ?? []) if (!tab.origin) out.push({ teamKey, tabId: tab.id });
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

/** The keys this window's tiles hold, by team: each team's tree leaves, in every rail, and the
 *  tabs of each of those tiles. `elsewhere` holds the keys another window's tiles hold, which
 *  name no team. */
export interface HeldTileKeys {
  byTeam: ReadonlyMap<string, ReadonlySet<string>>;
  elsewhere: ReadonlySet<string>;
}

export function heldTileKeys(
  s: ViewerState,
  byTeam: TeamCellTabs,
  elsewhere: Iterable<string> = [],
): HeldTileKeys {
  const held = new Map<string, ReadonlySet<string>>();
  const teams = new Set([
    ...Object.keys(s.foregroundLayout),
    ...Object.keys(s.foregroundLayoutByRail),
  ]);
  for (const teamKey of teams) {
    const leaves = teamLeaves(s, teamKey);
    const keys = new Set(leaves);
    for (const key of heldCellTabKeys(cellsOfTeam(byTeam, teamKey), (cell) => leaves.has(cell)))
      keys.add(key);
    held.set(teamKey, keys);
  }
  return { byTeam: held, elsewhere: new Set(elsewhere) };
}

/** The sessions `keys` name, and the teams whose agent keys wait on the session list. */
function sessionsOfKeys(keys: Iterable<string>, rows: readonly SessionListRow[] | null) {
  const sessions = new Set<string>();
  const waiting = new Set<string>();
  for (const key of keys) {
    const ref = tileRefOfKey(key);
    if (ref?.kind === "shell") sessions.add(key);
    else if (ref?.kind === "agent") {
      const session = runningSessionOfAgentKey(key, rows);
      if (session) sessions.add(session);
      else if (!rows) waiting.add(buildTeamKey(ref.org, ref.team));
    }
  }
  return { sessions, waiting };
}

/**
 * The tiled terminals no key held for their own team names. While the session list is not read,
 * an agent key may name any running agent of the team it names, so that team's tiled terminals
 * wait; every other terminal is still called an orphan.
 */
export function orphanedTiledTerminals(
  s: ViewerState,
  held: HeldTileKeys,
  rows: readonly SessionListRow[] | null,
): TiledTerminal[] {
  const elsewhere = sessionsOfKeys(held.elsewhere, rows);
  const byTeam = new Map<string, ReturnType<typeof sessionsOfKeys>>();
  return tiledTerminals(s).filter(({ teamKey, tabId }) => {
    let team = byTeam.get(teamKey);
    if (!team) byTeam.set(teamKey, (team = sessionsOfKeys(held.byTeam.get(teamKey) ?? [], rows)));
    if (team.sessions.has(tabId) || elsewhere.sessions.has(tabId)) return false;
    return !team.waiting.has(teamKey) && !elsewhere.waiting.has(teamKey);
  });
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

/** The returns under way, by session: a second return of one waits on the first. */
const returning = new Map<string, Promise<void>>();

/** Tiled terminals a tile close is ending, by session: out of every tile while their kill runs,
 *  and never returned to a tray by the reconcile. One whose end fails the close returns itself. */
export const endingTileKeys = new Set<string>();

/** Returns `terminal` to its tray, or joins the return of it already running. Resolves once it
 *  is there, or once the failed return is logged. */
export function returnToTray(terminal: TiledTerminal): Promise<void> {
  const running = returning.get(terminal.tabId);
  if (running) return running;
  const returned = returnTiledTerminal(terminal)
    .catch((e) => logger.warn("terminal", `return tiled terminal failed: ${getErrorMessage(e)}`))
    .finally(() => returning.delete(terminal.tabId));
  returning.set(terminal.tabId, returned);
  return returned;
}

/** Terminal tile keys `main` is moving to another window: held from its tile side's let-go until
 *  the owner map names another owner, or the move aborts. So `main`'s hold and the new owner's
 *  overlap, and no reconcile lands between them. */
export const movingTileKeys = new Set<string>();

/** Keys other windows' tiles hold, by window label. */
const heldElsewhere = new Map<string, ReadonlySet<string>>();

/** Records the tile keys the window `label` holds (an empty set forgets them). */
export function setTileKeysHeldElsewhere(label: string, keys: ReadonlySet<string>): void {
  if (keys.size === 0) heldElsewhere.delete(label);
  else heldElsewhere.set(label, keys);
}

function keysHeldElsewhere(): string[] {
  return [...heldElsewhere.values()].flatMap((keys) => [...keys]);
}

const isTerminalKey = (key: string) => {
  const kind = tileKindOf(key);
  return kind === "shell" || kind === "agent";
};

/** Copies each satellite's terminal tile keys from the owner map, forgets a window that holds
 *  none, and ends the move of each key a satellite now holds. */
function feedTileKeysHeldElsewhere(): void {
  const bySatellite = satelliteTileIds();
  for (const label of [...heldElsewhere.keys()])
    if (!bySatellite.has(label)) setTileKeysHeldElsewhere(label, new Set());
  for (const [label, ids] of bySatellite) {
    setTileKeysHeldElsewhere(label, new Set([...ids].filter(isTerminalKey)));
    for (const id of ids) movingTileKeys.delete(id);
  }
}

/** Feeds the keys other windows' tiles hold from the owner map, now and on every change, until
 *  the returned call, which forgets them. Main window only, with tiles on. */
export function feedTileKeysFromOwnerMap(): () => void {
  feedTileKeysHeldElsewhere();
  const off = onOwnerMapChange(feedTileKeysHeldElsewhere);
  return () => {
    off();
    heldElsewhere.clear();
  };
}

/**
 * Settles each terminal or agent tab put back at launch (`restoredTerminalKeys`) in the cell that
 * holds it: a session in its workspace's terminal strip moves into that tile, once the tile is on
 * screen; one the tile shows already is settled. Only once the session list is read is a tab
 * found gone: a shell whose session ended closes, and an agent's tab stays, saying it ended or
 * isn't running, with Resume or Launch. `rows` is the session list, null while not read.
 *
 * A shell tab put back under its session id whose session runs an agent takes the agent's key,
 * or closes where another tile holds it: one session keeps one tab.
 *
 * Any other terminal or agent tab settles too while its session is Hidden (shown nowhere): an
 * agent's session that came after the one the tab was opened on (a relaunch, a restart or a
 * handoff under a new session id), or a shell whose move into its tile never finished, would
 * otherwise leave the tile with nothing to show. One on a strip stays there, and the tile says
 * where it shows (`TerminalShownElsewhere`).
 */
function settleRestoredTerminals(s: ViewerState, rows: readonly SessionListRow[] | null): void {
  if (!rows) return;
  const hidden = (session: string) =>
    Object.values(s.terminalLayout.byKey).some((layout) =>
      layout.hiddenTabs.some((t) => t.sessionId === session),
    );
  const byTeam = useTileCellTabs.getState().byTeam;
  for (const teamKey of Object.keys(byTeam)) {
    for (const [cell, tabs] of cellsOfTeam(byTeam, teamKey)) {
      for (const key of tabs.keys) {
        // One tab per session: a restored shell key whose session the list has under an agent
        // takes the agent's key, or closes where another tile holds that key already. Closing a
        // tab never ends its session.
        if (restoredTerminalKeys.has(key) && tileKindOf(key) === "shell") {
          const agentKey = terminalTileKeyOf(key, rows);
          // Only while that key shows this very session: an agent's other session, or one that
          // ended, keeps the tab it had.
          if (agentKey !== key && runningSessionOfAgentKey(agentKey, rows) === key) {
            restoredTerminalKeys.delete(key);
            if (retargetAgentTab(teamKey, key, agentKey)) restoredTerminalKeys.add(agentKey);
            else useTileCellTabs.getState().update(teamKey, (c) => closeTab(c, cell, key).cells);
            continue;
          }
        }
        const agent = tileKindOf(key) === "agent";
        if (!restoredTerminalKeys.has(key)) {
          const session = agent
            ? runningSessionOfAgentKey(key, rows)
            : tileKindOf(key) === "shell"
              ? key
              : null;
          if (session && hidden(session)) s.moveTerminalTabToTile(teamKey, session, cell, key);
          continue;
        }
        const session = agent ? runningSessionOfAgentKey(key, rows) : key;
        if (agent && (!session || sessionOfAgentKey(key, rows).state !== "running")) {
          restoredTerminalKeys.delete(key);
          continue;
        }
        const place = selectTerminalPlace(s, key, () => session);
        if (place === null && !agent) {
          restoredTerminalKeys.delete(key);
          useTileCellTabs.getState().update(teamKey, (c) => closeTab(c, cell, key).cells);
        } else if (
          place === "tile" ||
          (session && s.moveTerminalTabToTile(teamKey, session, cell, key))
        ) {
          restoredTerminalKeys.delete(key);
        }
      }
    }
  }
}

/** Returns every orphaned tiled terminal to its tray, once each. A no-op before the layout, the
 *  saved trees (and, with tiles on, the group files) and the owner map are read, and in a
 *  satellite window; a team's terminals wait while its agent key waits on the session list. A terminal or agent tab put back at launch is
 *  settled in its tile first (`settleRestoredTerminals`). */
export function reconcileTiledTerminals(rows: readonly SessionListRow[] | null): void {
  if (!isMainWindow()) return;
  const s = getViewerState();
  // Before the saved trees load, every leaf would read as gone; before the owner map is read,
  // every key a satellite holds would. So would a tile only the group files hold while a launch
  // still reads them: the store shows `app-state.json`'s trees until then.
  if (!s.stateLoaded || !s.terminalLayout.hydrated || !s.terminalLayout.tiles) return;
  if (layoutsHydrating()) return;
  if (!ownerMapRead()) return;
  settleRestoredTerminals(s, rows);
  const held = heldTileKeys(s, useTileCellTabs.getState().byTeam, [
    ...keysHeldElsewhere(),
    ...movingTileKeys,
    // A minimized group keeps its terminals running, parked in the bottom bar.
    ...minimizedTileKeys(),
    // So does a group a span covers, hidden under it.
    ...coveredTileKeys(),
  ]);
  for (const orphan of orphanedTiledTerminals(s, held, rows))
    if (!endingTileKeys.has(orphan.tabId)) void returnToTray(orphan);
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
 * leaf beside `target.beside`. Nothing moves while the team view covers the tiles.
 */
/** `ref`, or for an agent key no session has had, the key of the live session it points at, so
 *  the session opens under its own key and its one-live-copy check sees it. */
function ownRefOf(ref: unknown, rows: readonly SessionListRow[] | null): unknown {
  const parsed = parseTileRef(ref);
  if (!parsed.ok || parsed.ref.kind !== "agent") return ref;
  const own = liveKeyOfAgentKey(tileKeyOf(parsed.ref), rows);
  return own ? (tileRefOfKey(own) ?? ref) : ref;
}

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
  const check = checkTileOpen(ownRefOf(ref, rows), {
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
  // A new tile: its leaf is the key, which holds itself as its one tab. It is placed before the
  // move, as moving a workspace's only tab minimizes that workspace, which may be the leaf it
  // goes beside. A refused move puts the layout back as it was.
  const before = { layout: activeForegroundLayout(s, teamKey), cliExpanded: s.cliExpanded };
  s.placeWorkspaceTile(teamKey, check.key, {
    targetWorkspaceId: target.beside,
    axis: target.axis,
    side: target.side,
  });
  const moved = getViewerState().moveTerminalTabToTile(teamKey, session, check.key, check.key);
  if (!moved) {
    getViewerState().rollbackForegroundTile(teamKey, check.key, before);
    return { status: "refused", reason: "This terminal can't move into a tile." };
  }
  return { status: "opened", key: check.key };
}
