// SPDX-License-Identifier: MIT
/**
 * What the tile keys do with the tiles flag on: move focus to the tile beside, move the shown tab
 * into the tile beside or off into its own, pick, step and reorder tabs, close the shown tab
 * (⌘W) and reopen what closed last (⇧⌘T) where it was. Each runs one of the kit's pure ops
 * (`tile-keys.ts`) on the tree the tile host shows and the window's cell tabs, commits the result
 * in one place, and records the change once for layout undo.
 *
 * Each action returns whether it handled the key. False means the key is not a tile key here:
 * the flag is off, or the active team shows no tile, or focus is on a workspace's own tabs. Its
 * caller then runs today's action, so with the flag off every key does what it did before.
 */
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { workspaceDisplayLabel } from "@/shared/lib/worktree";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import {
  activeRailKey,
  selectForegroundTileRoot,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import type { LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import { recordLayoutChange, type LayoutSnapshot } from "@/shared/tiling/layout-undo";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { beforeClose } from "@/shared/tiling/tile-before-close";
import {
  closeTile,
  moveTabToward,
  pickTab,
  reopenTile,
  shiftTab,
  stepTab,
  tileNeighbour,
  type ClosedTile,
  type TileDirection,
  type TileLayout,
} from "@/shared/tiling/tile-keys";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { closeTab, openTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";

import { switchContext } from "./context-switch";
import { focusActiveWorkspaceTerminal } from "./focus-cascade";
import { confirmEnd } from "./terminal-close";
import { closeTileTab, isTerminalTileKey } from "./tile-terminal-close";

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

/** Forgets the read flag and what closed, so each test starts from off and empty. */
export function resetTileKeysForTests(): void {
  flag = false;
  read = null;
  closedTiles.clear();
}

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

function scopeOf(teamKey = getActiveTeamKey()): TileScope | null {
  if (!tileKeysOn() || !teamKey) return null;
  const s = useViewerStore.getState();
  const tree = selectForegroundTileRoot(s, teamKey);
  if (!tree) return null;
  const leaves = leafWorkspaceIds(tree);
  const workspaces = new Set((s.workspaces[teamKey] ?? []).map((w) => w.id));
  // Only a tree that holds a tile: a tree of workspaces alone keeps today's keys.
  if (leaves.every((leaf) => workspaces.has(leaf))) return null;
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const rail = activeRailKey(s, teamKey);
  const candidates = [
    focusedCellInDom(cells),
    focusOfTeam(useTileFocus.getState().byTeam, teamKey).focused,
    s.activeWorkspace[teamKey] ?? null,
  ];
  return {
    teamKey,
    layoutKey: rail === null ? `foreground:${teamKey}` : `foreground:${teamKey}:${rail}`,
    layout: { tree, cells },
    workspaces,
    focused: candidates.find((c): c is string => !!c && leaves.includes(c)) ?? null,
  };
}

/** `teamKey`'s tree and cells as they are now. */
function layoutOf(teamKey: string): TileLayout {
  return {
    tree: selectForegroundTileRoot(useViewerStore.getState(), teamKey),
    cells: cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey),
  };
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

/** Commits `next` over `scope`'s layout and records it once. False when nothing changed. */
function commit(scope: TileScope, next: TileLayout, cause: LayoutCause, gesture?: KitOp): boolean {
  const { layout, teamKey } = scope;
  if (next.tree === layout.tree && next.cells === layout.cells) return false;
  if (next.cells !== layout.cells) useTileCellTabs.getState().update(teamKey, () => next.cells);
  if (next.tree !== layout.tree)
    useViewerStore.getState().commitForegroundTileTree(teamKey, next.tree, cause, gesture);
  recordLayoutChange(snapshot(scope, layout), snapshot(scope, next), { kind: "person" });
  return true;
}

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
  const frame = document.querySelector<HTMLElement>(`[data-tile-frame="${CSS.escape(cell)}"]`);
  frame?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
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
  if (!moved || scope.workspaces.has(moved.cell === key ? cell : moved.cell)) return true;
  commit(scope, moved.layout, { gesture: "tile.joinSplit" });
  focusCell({ ...scope, layout: moved.layout }, moved.cell);
  return true;
}

/** ⌥⌘1…9: shows tab N of the focused tile; ⌥⌘9 the last. */
export function pickFocusedTab(n: number): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const cells = pickTab(scope.layout.cells, cell, n);
  if (cells !== scope.layout.cells) useTileCellTabs.getState().update(scope.teamKey, () => cells);
  return true;
}

/** ⇧⌘] and ⇧⌘[: shows the next or previous tab of the focused tile, wrapping at the ends. */
export function stepFocusedTab(way: "next" | "prev"): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const cells = stepTab(scope.layout.cells, cell, way);
  if (cells !== scope.layout.cells) useTileCellTabs.getState().update(scope.teamKey, () => cells);
  return true;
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

/** What closed, for ⇧⌘T: a tab of a tile still open, or a whole tile. */
type ClosedEntry =
  | { kind: "tab"; cell: string; key: string; index: number }
  | { kind: "tile"; memory: ClosedTile };

/** How many closes each workspace or group remembers. */
export const CLOSED_TILES_KEPT = 20;

/** Where closes are remembered, by layout key, newest last. */
const closedTiles = new Map<string, ClosedEntry[]>();

function remember(layoutKey: string, entry: ClosedEntry): void {
  const list = closedTiles.get(layoutKey) ?? [];
  list.push(entry);
  if (list.length > CLOSED_TILES_KEPT) list.shift();
  closedTiles.set(layoutKey, list);
}

/** A shell's tab ends its terminal when it closes, so it has nothing to come back to. */
const reopenable = (key: string) => tileKindOf(key) !== "shell";

/**
 * ⌘W in a tile: closes the focused tile's shown tab, after the close checks (`beforeClose`; a
 * shell asks before it ends). A terminal's goes through its tile close: an agent keeps running,
 * a shell ends. The last tab closes the tile, and its neighbour takes the space. Only with
 * keyboard focus in the tile: ⌘W anywhere else closes what it closes today.
 */
export function closeFocusedTab(): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell || focusedCellInDom(scope.layout.cells) !== cell) return false;
  void closeTabOf(scope, cell, tabsOf(scope.layout.cells, cell).active);
  return true;
}

async function closeTabOf(scope: TileScope, cell: string, key: string): Promise<void> {
  const before = scope.layout;
  const tabs = tabsOf(before.cells, cell);
  const index = tabs.keys.indexOf(key);
  const whole = tabs.keys.length === 1 ? closeTile(before, cell) : null;
  if (isTerminalTileKey(key)) {
    const result = await closeTileTab(scope.teamKey, cell, key, { ask: confirmEnd });
    if (!result.closed) return;
    // An ended shell has no terminal to bring back, so only an agent's close is undoable.
    if (tileKindOf(key) === "agent")
      recordLayoutChange(snapshot(scope, before), snapshot(scope, layoutOf(scope.teamKey)), {
        kind: "person",
      });
  } else {
    const asked = await beforeClose([key], { ask: confirmEnd });
    // The ask may have waited: read the tiles again, and close only a tab still there.
    const now = scopeOf(scope.teamKey);
    if (!asked.closed || !now || !tabsOf(now.layout.cells, cell).keys.includes(key)) return;
    const closed = closeTab(now.layout.cells, cell, key);
    const next = closed.emptied ? closeTile(now.layout, cell)?.layout : undefined;
    commit(
      now,
      next ?? { ...now.layout, cells: closed.cells },
      { gesture: "tile.closeKey" },
      next ? { op: "close", leafId: cell } : undefined,
    );
  }
  if (!reopenable(key)) return;
  remember(
    scope.layoutKey,
    whole ? { kind: "tile", memory: whole.memory } : { kind: "tab", cell, key, index },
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
 * tile at its place, a tile beside the tile it sat beside at its old size, and focuses it. An
 * agent's comes back on its live session. Pressed again it walks back through what closed. False
 * when nothing here is remembered, so today's reopen runs.
 */
export function reopenLastClosed(): boolean {
  const scope = scopeOf();
  if (!scope) return false;
  const list = closedTiles.get(scope.layoutKey);
  for (let entry = list?.pop(); entry; entry = list?.pop()) {
    const reopened = reopen(scope, entry);
    if (!reopened) continue;
    commit(scope, reopened.layout, { gesture: "tile.reopen" }, reopened.gesture);
    focusCell({ ...scope, layout: reopened.layout }, reopened.cell);
    postStatusLine({ kind: "announcement", text: reopened.text });
    return true;
  }
  return false;
}

function reopen(
  scope: TileScope,
  entry: ClosedEntry,
): { layout: TileLayout; cell: string; text: string; gesture?: KitOp } | null {
  const { layout } = scope;
  const leaves = leafWorkspaceIds(layout.tree);
  const held = leaves.some((leaf) => tabsOf(layout.cells, leaf).keys.includes(entryKey(entry)));
  if (held) return null;
  if (entry.kind === "tab" && leaves.includes(entry.cell)) {
    const cells = openTab(layout.cells, entry.cell, entry.key, { index: entry.index });
    if (cells === layout.cells) return null;
    const name = nameOf(scope, entry.key);
    return {
      layout: { ...layout, cells },
      cell: entry.cell,
      text: `Reopened ${name} where it was, in ${nameOf(scope, entry.cell)}`,
    };
  }
  const memory: ClosedTile =
    entry.kind === "tile"
      ? entry.memory
      : {
          cell: entry.key,
          tabs: { keys: [entry.key], active: entry.key },
          before: { kind: "leaf", id: entry.key },
          after: null,
          beside: null,
          size: 50,
        };
  const placed = reopenTile(layout, memory);
  if (!placed) return null;
  const name = nameOf(scope, memory.tabs.active);
  const where =
    placed.beside && placed.side ? `, ${placed.side} ${nameOf(scope, placed.beside)}` : "";
  return {
    layout: placed.layout,
    cell: memory.cell,
    text: `Reopened ${name} where it was${where}`,
  };
}

const entryKey = (entry: ClosedEntry) =>
  entry.kind === "tab" ? entry.key : entry.memory.tabs.active;
