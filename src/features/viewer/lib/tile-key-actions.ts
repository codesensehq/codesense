// SPDX-License-Identifier: MIT
/**
 * What the tile keys do with the tiles flag on: move focus to the tile beside, move the shown tab
 * into the tile beside or off into its own, pick, step and reorder tabs, close the shown tab
 * (⌘W) and reopen what closed last (⇧⌘T) where it was. Each runs one of the kit's pure ops
 * (`tile-keys.ts`) on the tree the tile host shows and the window's cell tabs, commits the result
 * in one place, and records the change once for layout undo. What closed is kept in the layout's
 * group file (`closedOf`), saved in the same commit as the close and its reopen.
 *
 * Each action returns whether it handled the key. False means the key is not a tile key here:
 * the flag is off, or the active team shows no tile, or focus is on a workspace's own tabs. Its
 * caller then runs today's action, so with the flag off every key does what it did before.
 */
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { workspaceDisplayLabel } from "@/shared/lib/worktree";
import { closedOf, saveLayout, whenPlaced } from "@/shared/stores/layout-store-client";
import { useOrgStore } from "@/shared/stores/org-store";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import {
  activeRailKey,
  focusSatelliteHolding,
  foregroundTarget,
  selectForegroundTileRoot,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import type { LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import { restoreLayout } from "@/shared/tiling/layout-restore";
import {
  recordLayoutChange,
  undoLayoutChange,
  type LayoutSnapshot,
} from "@/shared/tiling/layout-undo";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { beforeClose } from "@/shared/tiling/tile-before-close";
import {
  closeKey,
  moveTabToward,
  pickTab,
  placeKey,
  reopenClosed,
  shiftTab,
  stepTab,
  tileNeighbour,
  type ClosedEntry,
  type TileClose,
  type TileDirection,
  type TileLayout,
} from "@/shared/tiling/tile-keys";
import { parseTileRef, tileKeyOf, tileKindOf } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { itemKeyOfTileTab } from "@/shared/windows/tile-tab-item";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";

import { switchContext } from "./context-switch";
import { focusActiveWorkspaceTerminal } from "./focus-cascade";
import { confirmEnd } from "./terminal-close";
import { closeTileTab, isTerminalTileKey } from "./tile-terminal-close";

// The keys read the flag themselves rather than through `hosted-frame`'s read: every module that
// records layout undo awaits `tilesEnabled()` in its own code (`tiles-flag.guard.test.ts`).
let flag = false;
let read: Promise<boolean> | null = null;

/** Reads the tiles flag for the tile keys. The tile host mount awaits this before it mounts, so
 *  no key reaches a tile with the flag unread. */
export function readTileKeysFlag(): Promise<boolean> {
  read ??= (async () => {
    try {
      flag = await tilesEnabled();
    } catch {
      flag = false;
    }
    return flag;
  })();
  return read;
}

/** Whether the tile keys are on: the flag as read, off until then. */
export function tileKeysOn(): boolean {
  void readTileKeysFlag();
  return flag;
}

/** Forgets the read flag, so each test starts from off. */
export function resetTileKeysForTests(): void {
  flag = false;
  read = null;
}

type Cells = TileLayout["cells"];

/** The active team's tiles as the keys see them. */
interface TileScope {
  teamKey: string;
  /** The key layout undo and the closed list hold the layout by. */
  layoutKey: string;
  layout: TileLayout;
  /** The workspace leaves: their tabs are the workspace's own, not the tile's. */
  workspaces: ReadonlySet<string>;
  /** The focused tile, or null when focus is not on one of the tree. */
  focused: string | null;
}

/** The key layout undo and the closed list hold `teamKey`'s foreground layout by: its rail's
 *  when a rail is active. A drop or any other tile op records its step under this key. */
export function layoutUndoKeyOf(teamKey: string): string {
  const rail = activeRailKey(useViewerStore.getState(), teamKey);
  return rail === null ? `foreground:${teamKey}` : `foreground:${teamKey}:${rail}`;
}

/** `teamKey`'s tiles as they are now: the foreground tree the tile host shows and the window's
 *  cell tabs. */
export function tileLayoutOf(teamKey: string): TileLayout {
  return {
    tree: selectForegroundTileRoot(useViewerStore.getState(), teamKey),
    cells: cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey),
  };
}

/** `teamKey`'s workspace leaves: their tabs are the workspace's own, so no tile tab joins one. */
export function workspaceLeavesOf(teamKey: string): ReadonlySet<string> {
  return new Set((useViewerStore.getState().workspaces[teamKey] ?? []).map((w) => w.id));
}

/** The layout the keys act on, or null when they don't. Only a tree that holds a tile: a tree of
 *  workspaces alone, or none, keeps today's keys; `anyTree` lifts that for ⇧⌘T, which can reopen
 *  the last tile closed into either. */
function scopeOf(teamKey = getActiveTeamKey(), { anyTree = false } = {}): TileScope | null {
  if (!tileKeysOn() || !teamKey) return null;
  const s = useViewerStore.getState();
  const tree = selectForegroundTileRoot(s, teamKey);
  if (!tree && !anyTree) return null;
  const leaves = leafWorkspaceIds(tree);
  const workspaces = workspaceLeavesOf(teamKey);
  if (!anyTree && leaves.every((leaf) => workspaces.has(leaf))) return null;
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  // Keyboard focus first: the tile-focus store is not yet fed by clicks or focusin, and it
  // becomes the one source of truth once it is.
  const candidates = [
    focusedCellInDom(cells),
    focusOfTeam(useTileFocus.getState().byTeam, teamKey).focused,
    s.activeWorkspace[teamKey] ?? null,
  ];
  return {
    teamKey,
    layoutKey: layoutUndoKeyOf(teamKey),
    layout: { tree, cells },
    workspaces,
    focused: candidates.find((c): c is string => !!c && leaves.includes(c)) ?? null,
  };
}

/** The tile the keys act on in `teamKey` (the active team by default): the one holding keyboard
 *  focus, else the tile-focus store's, else the active workspace's leaf. A workspace leaf can be
 *  it. Null with the flag off, no tile on screen, or none of those in the tree. */
export function focusedTileOf(teamKey = getActiveTeamKey()): string | null {
  return scopeOf(teamKey)?.focused ?? null;
}

/** The focused tile of `teamKey` (the active team by default) when it is a tile with tabs of its
 *  own, not a workspace: where ⌘D splits and ⌥⇧⌘N opens + New tab. Null with the flag off, no
 *  tile on screen, or focus on a workspace. */
export function focusedTabTileOf(teamKey = getActiveTeamKey()): string | null {
  return focusedTile(scopeOf(teamKey));
}

/** The tile with tabs of its own that an action run from outside the tiles (the command palette)
 *  acts on: the focused one, else the newest focused before focus left the tiles that is still
 *  such a tile. Null with the flag off, no tile on screen, or no such tile focused yet. */
export function actingTabTileOf(teamKey = getActiveTeamKey()): string | null {
  const scope = scopeOf(teamKey);
  if (!scope) return null;
  const focused = focusedTile(scope);
  if (focused) return focused;
  const leaves = leafWorkspaceIds(scope.layout.tree);
  const { recent } = focusOfTeam(useTileFocus.getState().byTeam, scope.teamKey);
  return recent.find((c) => leaves.includes(c) && !scope.workspaces.has(c)) ?? null;
}

/** The cell of the tile frame or body that holds keyboard focus, or null. */
function focusedCellInDom(cells: TileLayout["cells"]): string | null {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const frame = active?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame;
  if (frame) return frame;
  const body = active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
  if (!body) return null;
  for (const [cell, tabs] of cells) if (tabs.keys.includes(body)) return cell;
  return body;
}

/** The focused tile when it is a tile with tabs of its own (not a workspace). */
function focusedTile(scope: TileScope | null): string | null {
  return scope?.focused && !scope.workspaces.has(scope.focused) ? scope.focused : null;
}

function snapshot(scope: TileScope, layout: TileLayout): LayoutSnapshot {
  const tabs: Record<string, readonly string[]> = {};
  for (const leaf of leafWorkspaceIds(layout.tree)) tabs[leaf] = tabsOf(layout.cells, leaf).keys;
  return { key: scope.layoutKey, tree: layout.tree, tabs };
}

/** Commits `next` over `scope`'s layout, with `closes` (closed-list ops) in the same commit,
 *  and unless `record` is false records it once for undo. False when the layout didn't change. */
function commit(
  scope: TileScope,
  next: TileLayout,
  cause: LayoutCause,
  gesture?: KitOp,
  { record = true, closes = [] }: { record?: boolean; closes?: readonly KitOp[] } = {},
): boolean {
  const { layout, teamKey } = scope;
  const store = useViewerStore.getState();
  if (next.tree !== layout.tree) {
    store.commitForegroundTileTree(teamKey, next.tree, cause, gesture, closes);
  } else if (closes.length > 0) {
    saveLayout(foregroundTarget(store, teamKey), layout.tree, cause, undefined, closes);
  }
  if (next.tree === layout.tree && next.cells === layout.cells) return false;
  if (next.cells !== layout.cells) useTileCellTabs.getState().update(teamKey, () => next.cells);
  if (record)
    recordLayoutChange(snapshot(scope, layout), snapshot(scope, next), { kind: "person" });
  return true;
}

/**
 * Commits `next` as `teamKey`'s tiles, the cells and the tree in one step, and records it once
 * for layout undo under `layoutUndoKeyOf(teamKey)`. `gesture` is the one kit op the change is,
 * when it is one; the group file then gets that op, not a rebuild. Every tile op outside these
 * keys (a drop, a menu) commits through here. False with the flag off, no tile on screen, or
 * nothing changed.
 */
export function commitTileLayout(
  teamKey: string,
  next: TileLayout,
  cause: LayoutCause,
  gesture?: KitOp,
): boolean {
  const scope = scopeOf(teamKey);
  return !!scope && commit(scope, next, cause, gesture);
}

/** Records the change from `before` to `teamKey`'s tiles as they are now as one layout undo
 *  step, for a change committed elsewhere (a terminal opened into a tile). A tree of workspaces
 *  alone counts. False with the flag off or nothing changed. */
export function recordTileLayoutChange(teamKey: string, before: TileLayout): boolean {
  const scope = scopeOf(teamKey, { anyTree: true });
  if (!scope) return false;
  return recordLayoutChange(snapshot(scope, before), snapshot(scope, scope.layout), {
    kind: "person",
  });
}

/**
 * Undoes `teamKey`'s last recorded tile layout change: the step's layout before goes back
 * through the same commit a drop or a key makes, with nothing recorded (the step moves to redo).
 * The one place a layout step is applied, for the status line's Undo and the undo key. When the
 * layout drifted from what the step left, or nothing is recorded, nothing changes and the status
 * line says so. False when nothing was undone, and with the flag off or no tile on screen.
 */
export function undoTileLayout(teamKey: string): boolean {
  const scope = scopeOf(teamKey);
  if (!scope) return false;
  const before = undoLayoutChange(snapshot(scope, scope.layout));
  if (!before) {
    postStatusLine({ kind: "info", text: "Nothing to undo" });
    return false;
  }
  const back = restoreLayout(before, scope.layout);
  return commit(scope, back, { gesture: "layout.undo" }, undefined, { record: false });
}

/** Moves keyboard focus to `cell` of `teamKey`'s tiles, after the commit that put it there
 *  renders: a workspace through today's switch, a tile onto its shown tab. */
export function focusTileCell(teamKey: string, cell: string): void {
  const scope = scopeOf(teamKey);
  if (scope) focusCell(scope, cell);
}

/** A tile key's name for the status line: a workspace's own name, else its tab's. */
export function tileNameOf(teamKey: string, key: string): string {
  const scope = scopeOf(teamKey);
  return scope ? nameOf(scope, key) : tabFaceOfKey(key).name;
}

/**
 * Opens `key` in `teamKey`'s tiles: a thing already open is shown and focused where it is, never
 * copied, and like a tab pick records nothing; anything else opens as a tab of the focused tile,
 * else of the tile focused last (focus is outside the tiles, or in a workspace), else of the
 * first with room, never in a workspace, and records once for layout undo. Keyboard focus goes to
 * it. A file another window holds focuses that window instead. When every tile is full the status
 * line says so. False with the flag off, no tile on screen or a tree of workspaces alone, so
 * today's open runs.
 */
export function openKeyInTiles(teamKey: string, key: string): boolean {
  const opened = tryOpenKeyInTiles(teamKey, key);
  if (opened === "full") {
    const text = `Every tile is full. Close a tab to open ${tabFaceOfKey(key).name}.`;
    postStatusLine({ kind: "info", text });
  }
  return opened !== "off";
}

/** What `tryOpenKeyInTiles` did: opened it, focused the window that holds it, found every tile
 *  full, or had no tiles to open in. */
export type TileOpen = "opened" | "held" | "full" | "off";

/** `openKeyInTiles` that says nothing when every tile is full, for a caller with somewhere else
 *  to open the key. */
export function tryOpenKeyInTiles(teamKey: string, key: string): TileOpen {
  const scope = scopeOf(teamKey);
  if (!scope) return "off";
  // A file another window holds opens there, as a viewer tab's open does (`guardSatelliteItems`).
  const item = itemKeyOfTileTab(teamKey, key);
  if (item && focusSatelliteHolding(teamKey, item.id)) return "held";
  const { layout, workspaces } = scope;
  const leaves = leafWorkspaceIds(layout.tree);
  const { recent } = focusOfTeam(useTileFocus.getState().byTeam, teamKey);
  // The last tile that takes tabs: a workspace focused since is passed over.
  const lastFocused = recent.find((c) => leaves.includes(c) && !workspaces.has(c)) ?? null;
  const placed = placeKey(layout, key, { focused: focusedTile(scope), lastFocused }, workspaces);
  if (!placed) return "full";
  const open = leaves.some((cell) => tabsOf(layout.cells, cell).keys.includes(key));
  commit(scope, placed.layout, { gesture: "tile.open" }, undefined, { record: !open });
  focusCell({ ...scope, layout: placed.layout }, placed.cell);
  return "opened";
}

/** A tile shows an HTML or Markdown file of its team's content; any other file opens as today. */
const TILE_FILE = /\.(html?|md|markdown)$/i;

/**
 * Opens the file at `filePath` in `teamKey`'s tiles (`openKeyInTiles`), when it is an HTML or
 * Markdown file in that team's content. False for any other file, so today's open runs.
 */
export function openFileInTiles(teamKey: string, filePath: string): boolean {
  const key = fileTileKeyOf(teamKey, filePath);
  return key !== null && openKeyInTiles(teamKey, key);
}

/** The tile key of an HTML or Markdown file in `teamKey`'s content; null for any other file. */
function fileTileKeyOf(teamKey: string, filePath: string): string | null {
  const { orgSlug: org, teamName: team } = parseTeamKey(teamKey);
  const orgRoot = useOrgStore.getState().orgs.find((o) => o.slug === org)?.org_root;
  if (!team || !orgRoot || !TILE_FILE.test(filePath)) return null;
  const root = `${pathToTeamContentDirSync(orgRoot, team)}/`;
  if (!filePath.startsWith(root)) return null;
  const parsed = parseTileRef({ kind: "file", org, team, path: filePath.slice(root.length) });
  return parsed.ok ? tileKeyOf(parsed.ref) : null;
}

/** How many frames a focus move waits for a new tile's frame to mount. */
const FOCUS_FRAMES = 3;

/** Moves keyboard focus to `cell` of `scope`'s team: a workspace through today's switch, a tile
 *  onto its shown tab. */
function focusCell(scope: TileScope, cell: string): void {
  if (scope.workspaces.has(cell)) {
    useTileFocus.getState().blurTiles(scope.teamKey);
    switchContext({ teamKey: scope.teamKey, workspaceId: cell }, "nav");
    focusActiveWorkspaceTerminal(scope.teamKey);
    return;
  }
  useTileFocus.getState().focusTile(scope.teamKey, cell);
  focusShownTab(cell, FOCUS_FRAMES);
}

/**
 * Focuses the selected tab of `cell`'s shown body, after the commit renders: every tab body
 * draws a frame of its own and the hidden ones can't take focus, and a tile just opened has no
 * frame until it mounts. A warm team hidden behind this one may hold a tile of the same key, so
 * the lookup skips hidden teams. Tries again each frame, `frames` times, then gives up.
 */
function focusShownTab(cell: string, frames: number): void {
  requestAnimationFrame(() => {
    const frame = `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${CSS.escape(cell)}"]`;
    const tab = queryShown(`${frame} [role="tab"][aria-selected="true"]`);
    if (tab) tab.focus();
    else if (frames > 1) focusShownTab(cell, frames - 1);
  });
}

/** ⌥⌘+arrow: focus moves to the tile beside; at an edge nothing happens. */
export function focusTileToward(direction: TileDirection): boolean {
  const scope = scopeOf();
  if (!scope?.focused) return false;
  const neighbour = tileNeighbour(scope.layout.tree, scope.focused, direction);
  if (neighbour) focusCell(scope, neighbour);
  return true;
}

/** ⌥⇧⌘+arrow: the focused tile's shown tab joins the tile beside, or splits off into its own. */
export function moveFocusedTabToward(direction: TileDirection): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const key = tabsOf(scope.layout.cells, cell).active;
  const moved = moveTabToward(scope.layout, cell, key, direction);
  // A move into a workspace would put a tile tab among a workspace's own terminals.
  if (!moved || scope.workspaces.has(moved.cell)) return true;
  commit(scope, moved.layout, { gesture: "tile.joinSplit" });
  focusCell({ ...scope, layout: moved.layout }, moved.cell);
  return true;
}

/** Shows another tab of the focused tile (`show` picks it), recording nothing, and keyboard
 *  focus follows onto it when it was in the tile. */
function showFocusedTab(show: (cells: Cells, cell: string) => Cells): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const cells = show(scope.layout.cells, cell);
  if (cells === scope.layout.cells) return true;
  const inTile = focusedCellInDom(scope.layout.cells) === cell;
  useTileCellTabs.getState().update(scope.teamKey, () => cells);
  if (inTile) focusCell(scope, cell);
  return true;
}

/** ⌥⌘1…9: shows tab N of the focused tile; ⌥⌘9 the last. */
export function pickFocusedTab(n: number): boolean {
  return showFocusedTab((cells, cell) => pickTab(cells, cell, n));
}

/** ⇧⌘] and ⇧⌘[: shows the next or previous tab of the focused tile, wrapping at the ends. */
export function stepFocusedTab(way: "next" | "prev"): boolean {
  return showFocusedTab((cells, cell) => stepTab(cells, cell, way));
}

/** ⌥⇧⌘, and ⌥⇧⌘.: moves the focused tile's shown tab one place left or right in its bar. */
export function shiftFocusedTab(by: -1 | 1): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const { cells } = scope.layout;
  const next = shiftTab(cells, cell, tabsOf(cells, cell).active, by);
  commit(scope, { ...scope.layout, cells: next }, { gesture: "tab.reorder" });
  return true;
}

/** A shell's tab ends its terminal when it closes, so it has nothing to come back to. */
const reopenable = (key: string) => tileKindOf(key) !== "shell";

/**
 * ⌘W in a tile: closes the focused tile's shown tab, after the close checks (`beforeClose`; a
 * shell asks before it ends). Every tab leaves by the kit's close: the last tab closes the tile,
 * its neighbour takes the space and focus. A terminal's then ends through its tile close: an
 * agent keeps running, a shell ends. Only with keyboard focus in the tile: ⌘W anywhere else
 * closes what it closes today.
 */
export function closeFocusedTab(): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell || focusedCellInDom(scope.layout.cells) !== cell) return false;
  void closeTabOf(scope, cell, tabsOf(scope.layout.cells, cell).active);
  return true;
}

/**
 * Closes `key`'s tab in `teamKey`'s tile `cell` as ⌘W closes the shown tab: the close checks, a
 * remembered entry for ⇧⌘T, and focus to the tile that took its space, recorded under `cause`.
 * Resolves false when the tiles don't hold it or the close was declined.
 */
export async function closeTabIn(
  teamKey: string,
  cell: string,
  key: string,
  cause: LayoutCause,
): Promise<boolean> {
  const scope = scopeOf(teamKey);
  return !!scope && closeTabOf(scope, cell, key, cause);
}

/** Whether `key` is open in a tile of `teamKey`'s tiles. */
export function isKeyInTiles(teamKey: string, key: string): boolean {
  const scope = scopeOf(teamKey, { anyTree: true });
  if (!scope) return false;
  const { tree, cells } = scope.layout;
  return leafWorkspaceIds(tree).some((leaf) => tabsOf(cells, leaf).keys.includes(key));
}

/** Closes `key` wherever it is in `teamKey`'s tiles, after the same close checks as ⌘W. False
 *  when no tile holds it. */
export function closeKeyInTiles(teamKey: string, key: string): boolean {
  const scope = scopeOf(teamKey, { anyTree: true });
  if (!scope) return false;
  const { tree, cells } = scope.layout;
  const cell = leafWorkspaceIds(tree).find((leaf) => tabsOf(cells, leaf).keys.includes(key));
  if (!cell) return false;
  void closeTabOf(scope, cell, key);
  return true;
}

async function closeTabOf(
  scope: TileScope,
  cell: string,
  key: string,
  cause: LayoutCause = { gesture: "tile.closeKey" },
): Promise<boolean> {
  if (!closeKey(scope.layout, cell, key)) return false;
  // The ask may wait: the close reads the tiles again after it, and closes only a tab still there.
  let left = null as { scope: TileScope; closed: TileClose } | null;
  const leave = (record: boolean) => {
    const now = scopeOf(scope.teamKey);
    const closed = now ? closeKey(now.layout, cell, key) : null;
    if (!now || !closed) return false;
    const gesture: KitOp | undefined =
      closed.entry.kind === "tile" ? { op: "closeToNeighbour", leafId: cell } : undefined;
    const closes: KitOp[] = reopenable(key) ? [{ op: "remember", entry: closed.entry }] : [];
    commit(now, closed.layout, cause, gesture, { record, closes });
    left = { scope: now, closed };
    return true;
  };
  if (isTerminalTileKey(key)) {
    // An ended shell has no terminal to bring back, so only an agent's close is undoable.
    const record = tileKindOf(key) === "agent";
    const result = await closeTileTab(scope.teamKey, cell, key, {
      ask: confirmEnd,
      leave: () => leave(record),
    });
    if (!result.closed) return false;
  } else {
    const asked = await beforeClose([key], { ask: confirmEnd });
    if (!asked.closed || !leave(true)) return false;
  }
  if (!left) return false;
  const { scope: now, closed } = left;
  // Focus stays in the tile, or passes to the one that took its space.
  const next = closed.entry.kind === "tile" ? closed.focus : closed.entry.tileKey;
  if (next) focusCell({ ...now, layout: closed.layout }, next);
  return true;
}

/** Whether a tile of `teamKey`'s tiles holds `key` as a tab, with tiles on. */
export function holdsTileTab(teamKey: string, key: string): boolean {
  const scope = scopeOf(teamKey);
  return scope !== null && cellHoldingKey(scope.layout, key) !== null;
}

/**
 * Lets the tab `key` go from `teamKey`'s tiles as it moves to another window: closed with no ask
 * (the move refused an unsaved edit before it got here), and neither recorded for undo nor
 * remembered for ⇧⌘T (it moved; it did not close). Returns what puts it back where it was, or
 * null when no tile holds it.
 */
export function letTileTabGo(teamKey: string, key: string): ClosedEntry | null {
  const scope = scopeOf(teamKey);
  const cell = scope && cellHoldingKey(scope.layout, key);
  const closed = cell ? closeKey(scope.layout, cell, key) : null;
  if (!scope || !cell || !closed) return null;
  const gesture: KitOp | undefined =
    closed.entry.kind === "tile" ? { op: "closeToNeighbour", leafId: cell } : undefined;
  commit(scope, closed.layout, { gesture: "tab.close" }, gesture, { record: false });
  return closed.entry;
}

/** Puts back a tab `letTileTabGo` let go, where it was when it fits, with focus left as it is.
 *  False when it can't come back (it is open again, or the tiles are off). */
export function takeTileTabBack(teamKey: string, entry: ClosedEntry): boolean {
  const scope = scopeOf(teamKey, { anyTree: true });
  const reopened = scope && reopenClosed(scope.layout, entry, null, scope.workspaces);
  if (!scope || !reopened) return false;
  const leafId = entry.kind === "tab" ? entry.tab : reopened.cell;
  const moves = reopened.layout.tree !== scope.layout.tree;
  const gesture: KitOp | undefined = moves ? { op: "reopen", entry, leafId } : undefined;
  commit(scope, reopened.layout, { gesture: "tile.reopen" }, gesture, { record: false });
  return true;
}

/** The leaf of `layout` whose cell holds `key` as a tab, or null. */
function cellHoldingKey(layout: TileLayout, key: string): string | null {
  return (
    leafWorkspaceIds(layout.tree).find((leaf) => tabsOf(layout.cells, leaf).keys.includes(key)) ??
    null
  );
}

/** A tile key's name for the status line: a workspace's own name, else its tab's. */
function nameOf(scope: TileScope, key: string): string {
  const workspace = useViewerStore.getState().workspaces[scope.teamKey]?.find((w) => w.id === key);
  if (!workspace) return tabFaceOfKey(key).name;
  if (workspace.kind === "generic") return workspaceDisplayLabel(workspace);
  return workspace.storyId?.trim() || workspace.storyTitle?.trim() || key;
}

/**
 * ⇧⌘T with tiles: reopens what closed last in this workspace or group where it was, a tab in its
 * tile at its place, a tile at its place and size in the split it left, and focuses it. A tab whose
 * tile is gone opens in the focused tile; a tile whose place no longer fits opens beside the first.
 * An agent's comes back on its live session. Pressed again it walks back through what closed,
 * with no tile left on screen too. False when nothing here is remembered, so today's reopen runs.
 */
export function reopenLastClosed(): boolean {
  const scope = scopeOf(undefined, { anyTree: true });
  if (!scope) return false;
  const cause: LayoutCause = { gesture: "tile.reopen" };
  const list = closedOf(foregroundTarget(useViewerStore.getState(), scope.teamKey));
  // What can't reopen (all of it open again, or no room) is skipped and forgotten.
  const skipped: KitOp[] = [];
  for (const entry of [...list].reverse()) {
    const reopened = reopenClosed(scope.layout, entry, focusedTile(scope), scope.workspaces);
    if (!reopened) {
      skipped.push({ op: "forget", entry });
      continue;
    }
    // The ref it puts back: a tab's own, or the tile's it comes back named for.
    const leafId = entry.kind === "tab" ? entry.tab : reopened.cell;
    const op: KitOp = { op: "reopen", entry, leafId };
    // A tab back in a tile changes no tree, so its reopen rides with the forgets.
    const moves = reopened.layout.tree !== scope.layout.tree;
    commit(scope, reopened.layout, cause, moves ? op : undefined, {
      closes: moves ? skipped : [...skipped, op],
    });
    focusCell({ ...scope, layout: reopened.layout }, reopened.cell);
    announceReopen(op, scope, entry, reopened);
    return true;
  }
  if (skipped.length > 0) commit(scope, scope.layout, cause, undefined, { closes: skipped });
  return false;
}

/**
 * Says what came back once the store has the reopen: where it is when the file took it as sent;
 * only its name when it was replayed on a newer head, where the head decides its place; that it
 * couldn't when the save was dropped.
 */
function announceReopen(
  op: KitOp,
  scope: TileScope,
  entry: ClosedEntry,
  reopened: NonNullable<ReturnType<typeof reopenClosed>>,
): void {
  const say = (text: string) => {
    postStatusLine({ kind: "announcement", text });
  };
  const name = nameOf(
    scope,
    entry.kind === "tab" ? entry.tab : tabsOf(reopened.layout.cells, reopened.cell).active,
  );
  const placed = whenPlaced(op);
  if (!placed) return say(reopenedText(scope, entry, reopened));
  void placed.then((outcome) => {
    if (outcome === "placed") say(reopenedText(scope, entry, reopened));
    else if (outcome === "replayed") say(`Reopened ${name}`);
    else say(`Couldn't reopen ${name}`);
  });
}

function reopenedText(
  scope: TileScope,
  entry: ClosedEntry,
  reopened: NonNullable<ReturnType<typeof reopenClosed>>,
): string {
  const where = reopened.exact ? " where it was" : "";
  if (entry.kind === "tab")
    return `Reopened ${nameOf(scope, entry.tab)}${where}, in ${nameOf(scope, reopened.cell)}`;
  const name = nameOf(scope, tabsOf(reopened.layout.cells, reopened.cell).active);
  const [first, ...more] = reopened.beside;
  if (!first || !reopened.side) return `Reopened ${name}${where}`;
  const beside = more.length
    ? `${nameOf(scope, first)} and the tiles with it`
    : nameOf(scope, first);
  return `Reopened ${name}${where}, ${reopened.side} ${beside}`;
}
