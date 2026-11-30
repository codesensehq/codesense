// SPDX-License-Identifier: MIT
/**
 * The tab menu's moves, with the tiles flag on: Split Right, Split Down and Move to ▸, which puts
 * the tab in another tile by name or in a new tile on a side of its own. Each is the drag's own
 * op (`dropAt`) on the layout as it is, so a menu move and its drag are one change, and the tab's
 * key, and so its session, never changes. A move commits once through `commitTileLayout`, which
 * records one layout undo step and none when nothing changed, then focuses what moved.
 */
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import type { LayoutCause } from "@/shared/tiling/gestures";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { dropAt, type TileDrop } from "@/shared/tiling/tile-drops";
import { tileNeighbour, type TileDirection, type TileLayout } from "@/shared/tiling/tile-keys";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import type { TileEdgeSide } from "@/shared/tiling/zones";

import { commitTileLayout, focusTileCell, tileNameOf } from "./tile-key-actions";

/** Where a move puts a tab: into a tile (`center`), or a new tile on a side of one. */
export interface MoveTarget {
  tileId: string;
  side: "center" | TileEdgeSide;
}

/** What a Move to ▸ menu moves: one tab of the tile. */
export type MoveWhat = { kind: "tab"; key: string };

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
  return dropAt(layout, { kind: "tab", cell, key: what.key }, to);
}

/** Where a move went, for the status line. */
function whereOf(teamKey: string, layout: TileLayout, to: MoveTarget): string {
  return to.side === "center"
    ? `${tileName(teamKey, layout, to.tileId)}'s tile`
    : `a new tile, ${SIDE_WORD[to.side]}`;
}

/** Runs one menu move on `teamKey`'s tiles: commits it once, then focuses `drop.cell`. */
function runMove(teamKey: string, drop: TileDrop | null, cause: LayoutCause): drop is TileDrop {
  if (!drop || !commitTileLayout(teamKey, drop.layout, cause)) return false;
  focusTileCell(teamKey, drop.cell);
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
  return runMove(teamKey, drop, cause);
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
 * The Move to ▸ rows for `what` in `cell`: every other tile by name (no workspace), then a new
 * tile on each side. A row shows the ⌥⇧⌘+arrow that does the same move: toward a tile beside, or
 * a new tile on a side with no tile beside. A row whose move would change nothing is disabled.
 */
export function moveRowsOf(teamKey: string, cell: string, what: MoveWhat): MoveRow[] {
  const layout = layoutOf(teamKey);
  const { tree } = layout;
  if (!tree) return [];
  const workspaces = workspacesOf(teamKey);
  const neighbour = (side: TileEdgeSide) => tileNeighbour(tree, cell, DIRECTION_OF[side]);
  const rows: MoveRow[] = [];
  for (const tile of leafWorkspaceIds(tree)) {
    if (tile === cell || workspaces.has(tile)) continue;
    const to: MoveTarget = { tileId: tile, side: "center" };
    const disabled = !dropOf(layout, workspaces, cell, what, to);
    const toward = SIDES.find((side) => neighbour(side) === tile);
    const key = !disabled && toward ? DIRECTION_OF[toward] : null;
    rows.push({ label: whereOf(teamKey, layout, to), to, key, disabled });
  }
  for (const side of SIDES) {
    const to: MoveTarget = { tileId: cell, side };
    const disabled = !dropOf(layout, workspaces, cell, what, to);
    const key = !disabled && !neighbour(side) ? DIRECTION_OF[side] : null;
    rows.push({ label: `New tile, ${SIDE_WORD[side]}`, to, key, disabled });
  }
  return rows;
}
