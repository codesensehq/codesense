// SPDX-License-Identifier: MIT
/**
 * The tab and tile menus' moves, with the tiles flag on. A tab's Split Right, Split Down and
 * Move to ▸ put it in another tile by name or in a new tile on a side of its own; a tile's Move
 * to ▸ moves the whole tile, its tabs into another tile or the tile beside one. Each is the
 * drag's own op (`dropAt`) on the layout as it is, so a menu move and its drag are one change, and
 * no tab's key, and so no session, changes. A move commits once through `commitTileLayout`, which
 * records one layout undo step and none when nothing changed, then focuses what moved and says
 * where it went as the status line's hint ("Moved notes.md to a new tile, right").
 *
 * The tile menu's Pinned edge row pins the tile through the registered slot (`pin-edge-slot.ts`)
 * and, once it is pinned, closes it out of the tree as one recorded `close` and says so.
 */
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import type { LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import { leafWorkspaceIds, pruneLeaf } from "@/shared/tiling/mosaic-tree";
import { dropAt, type TileDrop } from "@/shared/tiling/tile-drops";
import {
  joinTaken,
  takeTab,
  tileNeighbour,
  type TileDirection,
  type TileLayout,
} from "@/shared/tiling/tile-keys";
import { activateTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { EDGE_SPLIT, type TileEdgeSide } from "@/shared/tiling/zones";

import { pinEdgeSlot } from "./pin-edge-slot";
import { commitTileLayout, focusTileCell, tileNameOf } from "./tile-key-actions";
import { postMoveHint } from "./tile-move-hint";

/** Where a move puts a tab or a tile: into a tile (`center`), or a new tile on a side of one. */
export interface MoveTarget {
  tileId: string;
  side: "center" | TileEdgeSide;
}

/** What a Move to ▸ menu moves: one tab of the tile, or the whole tile. */
export type MoveWhat = { kind: "tab"; key: string } | { kind: "tile" };

/** One row of a Move to ▸ menu. */
export interface MoveRow {
  label: string;
  to: MoveTarget;
  /** The ⌥⇧⌘+arrow that does the same move, when one does. */
  key: TileDirection | null;
  /** True when the move would change nothing. */
  disabled: boolean;
}

/** The new-tile sides, in the menu's order. */
const SIDES: readonly TileEdgeSide[] = ["left", "top", "right", "bottom"];
const DIRECTION_OF: Record<TileEdgeSide, TileDirection> = {
  left: "left",
  top: "up",
  right: "right",
  bottom: "down",
};
const SIDE_WORD: Record<TileEdgeSide, string> = {
  left: "left",
  top: "above",
  right: "right",
  bottom: "below",
};

/** `teamKey`'s tiles as they are now. */
function layoutOf(teamKey: string): TileLayout {
  return {
    tree: selectForegroundTileRoot(useViewerStore.getState(), teamKey),
    cells: cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey),
  };
}

/** The workspace leaves: their tabs are the workspace's own, so no tab joins one. */
function workspacesOf(teamKey: string): ReadonlySet<string> {
  return new Set((useViewerStore.getState().workspaces[teamKey] ?? []).map((w) => w.id));
}

/** A tile's name: its shown tab's, or a workspace's own. */
function tileName(teamKey: string, layout: TileLayout, cell: string): string {
  return tileNameOf(teamKey, tabsOf(layout.cells, cell).active);
}

/** What moving `what` out of `cell` to `to` does, or null when it is refused or changes
 *  nothing. */
function dropOf(
  layout: TileLayout,
  workspaces: ReadonlySet<string>,
  cell: string,
  what: MoveWhat,
  to: MoveTarget,
): TileDrop | null {
  if (to.side === "center" && workspaces.has(to.tileId)) return null;
  if (what.kind === "tab") return dropAt(layout, { kind: "tab", cell, key: what.key }, to);
  if (to.side === "center") return joinAll(layout, cell, to.tileId);
  return dropAt(layout, { kind: "tile", cell }, to);
}

/** Every tab of `cell` joins `into` in order, the one `cell` showed shown there, and `cell`
 *  closes. Null when `into` takes none of them. */
function joinAll(layout: TileLayout, cell: string, into: string): TileDrop | null {
  if (cell === into) return null;
  const { keys, active } = tabsOf(layout.cells, cell);
  let now = layout;
  // A tab named for its tile renames the tile as it leaves, so follow the tile's name.
  let from = cell;
  for (const key of keys) {
    const taken = takeTab(now, from, key);
    const joined = taken && joinTaken(taken, key, into);
    if (!taken || !joined) return null;
    now = joined.layout;
    from = taken.source;
  }
  const cells = activateTab(now.cells, into, active);
  return { layout: { ...now, cells }, cell: into, closed: from, renamed: null };
}

/** The tile beside `cell` on `side`: a whole tile's new-tile rows move it past that one. */
function besideOf(layout: TileLayout, cell: string, side: TileEdgeSide): string | null {
  return tileNeighbour(layout.tree, cell, DIRECTION_OF[side]);
}

/** Where a move went, for the status line. */
function whereOf(teamKey: string, layout: TileLayout, to: MoveTarget): string {
  return to.side === "center"
    ? `${tileName(teamKey, layout, to.tileId)}'s tile`
    : `a new tile, ${SIDE_WORD[to.side]}`;
}

/** Runs one menu move of `name` to `to` on `teamKey`'s tiles: commits it once, then focuses
 *  `drop.cell` and posts the hint. */
function runMove(
  teamKey: string,
  layout: TileLayout,
  name: string,
  to: MoveTarget,
  drop: TileDrop | null,
  cause: LayoutCause,
  gesture?: KitOp,
): boolean {
  if (!drop) return false;
  // Named before the commit: a tile joined shows the moved tab after it.
  const where = whereOf(teamKey, layout, to);
  if (!commitTileLayout(teamKey, drop.layout, cause, gesture)) return false;
  focusTileCell(teamKey, drop.cell);
  postMoveHint(`Moved ${name} to ${where}`);
  return true;
}

/**
 * Moves the tab `key` of `cell` to `to`: into another tile, shown there, or off into a new tile
 * on a side of `cell`. False when the flag is off, the move is refused (a workspace never takes
 * a tab) or it changes nothing (a one-tab tile's own tab), and nothing is recorded then.
 */
export function moveTileTab(
  teamKey: string,
  cell: string,
  key: string,
  to: MoveTarget,
  cause: LayoutCause = { gesture: "tile.moveTo" },
): boolean {
  const layout = layoutOf(teamKey);
  const drop = dropOf(layout, workspacesOf(teamKey), cell, { kind: "tab", key }, to);
  return runMove(teamKey, layout, tileNameOf(teamKey, key), to, drop, cause);
}

/** Split Right and Split Down: the tab `key` of `cell` off into a new tile right of or below
 *  its own. */
export function splitTileTab(
  teamKey: string,
  cell: string,
  key: string,
  way: "right" | "down",
): boolean {
  const right = way === "right";
  return moveTileTab(
    teamKey,
    cell,
    key,
    { tileId: cell, side: right ? "right" : "bottom" },
    { gesture: right ? "tile.splitRight" : "tile.splitDown" },
  );
}

/**
 * Moves the whole tile `cell` to `to`: its tabs into another tile (`center`), the one it showed
 * shown there, or the tile itself to a side of another, as one `move` kit op that keeps its tabs
 * and sizes. False when the flag is off or the move is refused or changes nothing.
 */
export function moveWholeTile(teamKey: string, cell: string, to: MoveTarget): boolean {
  const layout = layoutOf(teamKey);
  const drop = dropOf(layout, workspacesOf(teamKey), cell, { kind: "tile" }, to);
  const gesture: KitOp | undefined =
    to.side === "center"
      ? undefined
      : {
          op: "move",
          leafId: cell,
          target: { targetWorkspaceId: to.tileId, ...EDGE_SPLIT[to.side] },
        };
  const name = tileName(teamKey, layout, cell);
  return runMove(teamKey, layout, name, to, drop, { gesture: "tile.moveTo" }, gesture);
}

/**
 * The tile menu's Pinned edge row, clicked: awaits the registered pin of `cell`. Once it is
 * pinned the tile leaves the tree as one `close`, recorded once; cancelled, nothing changes.
 * False with no pin slot registered, the flag off, or the pin cancelled.
 */
export async function pinTileToEdge(teamKey: string, cell: string): Promise<boolean> {
  const slot = pinEdgeSlot();
  if (!slot) return false;
  const name = tileName(teamKey, layoutOf(teamKey), cell);
  if ((await slot.pin(cell)) !== "pinned") return false;
  const layout = layoutOf(teamKey);
  if (!leafWorkspaceIds(layout.tree).includes(cell)) return false;
  const tree = layout.tree && pruneLeaf(layout.tree, cell);
  const gesture: KitOp = { op: "close", leafId: cell };
  if (!commitTileLayout(teamKey, { ...layout, tree }, { gesture: "tile.pinnedEdge" }, gesture))
    return false;
  postMoveHint(`Pinned ${name} to the right edge`);
  return true;
}

/**
 * The Move to ▸ rows for `what` in `cell`: every other tile by name (no workspace), then a new
 * tile on each side: beside its own tile for a tab, past the tile beside it for a whole tile. A
 * row shows the ⌥⇧⌘+arrow that does the same move (toward a tile beside, or a new tile on a side
 * with no tile beside), on a tab's menu and on a one-tab tile's; that key moves a tab, so a tile
 * of more tabs shows none. A row whose move would change nothing is disabled.
 */
export function moveRowsOf(teamKey: string, cell: string, what: MoveWhat): MoveRow[] {
  const layout = layoutOf(teamKey);
  const { tree } = layout;
  if (!tree) return [];
  const workspaces = workspacesOf(teamKey);
  const neighbour = (side: TileEdgeSide) => besideOf(layout, cell, side);
  const keyed = what.kind === "tab" || tabsOf(layout.cells, cell).keys.length < 2;
  const rows: MoveRow[] = [];
  for (const tile of leafWorkspaceIds(tree)) {
    if (tile === cell || workspaces.has(tile)) continue;
    const to: MoveTarget = { tileId: tile, side: "center" };
    const disabled = !dropOf(layout, workspaces, cell, what, to);
    const toward = SIDES.find((side) => neighbour(side) === tile);
    const key = keyed && !disabled && toward ? DIRECTION_OF[toward] : null;
    rows.push({ label: whereOf(teamKey, layout, to), to, key, disabled });
  }
  for (const side of SIDES) {
    const beside = what.kind === "tab" ? cell : (neighbour(side) ?? cell);
    const to: MoveTarget = { tileId: beside, side };
    const disabled = !dropOf(layout, workspaces, cell, what, to);
    const key = keyed && !disabled && !neighbour(side) ? DIRECTION_OF[side] : null;
    rows.push({ label: `New tile, ${SIDE_WORD[side]}`, to, key, disabled });
  }
  return rows;
}
