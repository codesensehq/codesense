// SPDX-License-Identifier: MIT
/**
 * The tab and tile menus' moves, with the tiles flag on. A tab's Split Right, Split Down and
 * Move to ▸ put it in another tile by name or in a new tile on a side of its own; a tile's Move
 * to ▸ moves the whole tile, its tabs into another tile or the tile beside one. Each is the
 * drag's own op (`dropAt`) on the layout as it is, so a menu move and its drag are one change, and
 * no tab's key, and so no session, changes. A move commits once through `commitTileLayout`, which
 * records one layout undo step and none when nothing changed, then focuses what moved and says
 * where it went as the status line's hint in the drag's words ("Moved notes.md to board.html,
 * right").
 *
 * A tile's Swap with ▸ lists the other tiles by name (`swapRowsOf`); choosing one swaps the two
 * through `swapTiles`, as ⌃⌥⌘+arrow does with a neighbour.
 *
 * The tile menu's Pinned edge row pins the tile through the registered slot (`pin-edge-slot.ts`)
 * and, once it is pinned, closes it out of the tree as one recorded `close` and says so.
 *
 * A move's `teamKey` is the scope whose tree holds the tile: a team key, or the key of a
 * workspace a slot area shows, whose own tree the move then changes.
 */
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import type { LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import { leafWorkspaceIds, pruneLeaf } from "@/shared/tiling/mosaic-tree";
import type { TileDrop } from "@/shared/tiling/tile-drops";
import { tileNeighbour, type TileDirection, type TileLayout } from "@/shared/tiling/tile-keys";
import { openTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { EDGE_SPLIT, type TileEdgeSide } from "@/shared/tiling/zones";
import { moveTileToWindow, type MoveOutcome } from "@/shared/windows/cross-window-move";
import { windowMoveTargets } from "@/tauri/commands";

import { pinEdgeSlot } from "./pin-edge-slot";
import { menuDropOf, type MoveTarget, type MoveWhat } from "./tile-menu-drop";
import {
  commitTileLayout,
  focusedTabTileOf,
  focusTileCell,
  forgetFileTileState,
  openKeyInTiles,
  tileLayoutOf,
  tileNameOf,
  workspaceLeavesOf,
} from "./tile-key-actions";
import { droppedBeside, movedText, postMoveHint, SIDE_WORD } from "./tile-move-hint";
import { teamOfScope } from "./tile-scope";

export type { MoveTarget, MoveWhat };

/** One row of a Move to ▸ menu. */
export interface MoveRow {
  label: string;
  to: MoveTarget;
  /** The ⌥⇧⌘+arrow that does the same move, when one does. */
  key: TileDirection | null;
  /** True when the move would change nothing. */
  disabled: boolean;
}

/** One row of a Swap with ▸ menu. */
export interface SwapRow {
  label: string;
  /** The tile the row swaps with. */
  tileId: string;
  /** The ⌃⌥⌘+arrow that does the same swap, when the tile is a neighbour. */
  key: TileDirection | null;
}

/** The new-tile sides, in the menu's order. */
const SIDES: readonly TileEdgeSide[] = ["left", "top", "right", "bottom"];
const DIRECTION_OF: Record<TileEdgeSide, TileDirection> = {
  left: "left",
  top: "up",
  right: "right",
  bottom: "down",
};
/** A tile's name: its shown tab's, or a workspace's own. */
function tileName(teamKey: string, layout: TileLayout, cell: string): string {
  return tileNameOf(teamKey, tabsOf(layout.cells, cell).active);
}

/** The tile beside `cell` on `side`: a whole tile's new-tile rows move it past that one. */
function besideOf(layout: TileLayout, cell: string, side: TileEdgeSide): string | null {
  return tileNeighbour(layout.tree, cell, DIRECTION_OF[side]);
}

/** Runs one menu move of `name` to `to` on `teamKey`'s tiles: commits it once, then focuses
 *  `drop.cell` and posts the hint, worded as the drag's. */
function runMove(
  teamKey: string,
  name: string,
  to: MoveTarget,
  drop: TileDrop | null,
  cause: LayoutCause,
  gesture?: KitOp,
): boolean {
  if (!drop) return false;
  if (!commitTileLayout(teamKey, drop.layout, cause, gesture)) return false;
  focusTileCell(teamKey, drop.cell);
  postMoveHint(movedText(name, tileNameOf(teamKey, droppedBeside(drop, to.tileId)), to.side));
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
  const drop = menuDropOf(
    tileLayoutOf(teamKey),
    workspaceLeavesOf(teamOfScope(teamKey)),
    cell,
    { kind: "tab", key },
    to,
  );
  return runMove(teamKey, tileNameOf(teamKey, key), to, drop, cause);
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

/** `key` joined to `cell` unshown, so `cell` still shows what it showed, then split off right of
 *  it. Null when `cell` takes no more tabs. */
function sideDropOf(
  teamKey: string,
  layout: TileLayout,
  cell: string,
  key: string,
): TileDrop | null {
  const cells = openTab(layout.cells, cell, key, { activate: false });
  if (cells === layout.cells) return null;
  const joined = { ...layout, cells };
  const to: MoveTarget = { tileId: cell, side: "right" };
  return menuDropOf(
    joined,
    workspaceLeavesOf(teamOfScope(teamKey)),
    cell,
    { kind: "tab", key },
    to,
  );
}

/**
 * Open to the side: `key` in a new tile right of the focused tile, focused there, by Split
 * Right's own split. The open and the split are one commit, so one layout undo step takes both
 * back. A key already open in the tiles is focused where it is and never copied; with no tile
 * with tabs focused, or a focused tile that takes no more tabs, it opens as any key does
 * (`openKeyInTiles`). A file opened anew starts clean (`forgetFileTileState`). False with the
 * flag off or no tile on screen, so today's open runs.
 */
export function openToTheSide(teamKey: string, key: string): boolean {
  const layout = tileLayoutOf(teamKey);
  const open = leafWorkspaceIds(layout.tree).some((c) =>
    tabsOf(layout.cells, c).keys.includes(key),
  );
  const cell = open ? null : focusedTabTileOf(teamKey);
  const drop = cell ? sideDropOf(teamKey, layout, cell, key) : null;
  if (!drop) return openKeyInTiles(teamKey, key);
  forgetFileTileState(key);
  if (!commitTileLayout(teamKey, drop.layout, { gesture: "docTile.openSide" })) return false;
  focusTileCell(teamKey, drop.cell);
  return true;
}

/**
 * Moves the whole tile `cell` to `to`: its tabs into another tile (`center`), the one it showed
 * shown there, or the tile itself to a side of another, as one `move` kit op that keeps its tabs
 * and sizes. False when the flag is off or the move is refused or changes nothing.
 */
export function moveWholeTile(teamKey: string, cell: string, to: MoveTarget): boolean {
  const layout = tileLayoutOf(teamKey);
  const drop = menuDropOf(
    layout,
    workspaceLeavesOf(teamOfScope(teamKey)),
    cell,
    { kind: "tile" },
    to,
  );
  const gesture: KitOp | undefined =
    to.side === "center"
      ? undefined
      : {
          op: "move",
          leafId: cell,
          target: { targetWorkspaceId: to.tileId, ...EDGE_SPLIT[to.side] },
        };
  const name = tileName(teamKey, layout, cell);
  return runMove(teamKey, name, to, drop, { gesture: "tile.moveTo" }, gesture);
}

/** One Window ‹n›: ‹title› row of a tile's Move to ▸: another window of the tile's context repo
 *  that shows a workspace or group. `label` is the row's text, `windowLabel` the window's label
 *  and `fileId` the file it shows, where the tile lands. */
export interface WindowMoveRow {
  label: string;
  windowLabel: string;
  fileId: string;
}

/**
 * The Window ‹n›: ‹title› rows for a tile of `teamKey`, read from `window_move_targets` when the
 * menu opens: each other window on the team's context repo that shows a workspace or group,
 * minimized ones included. A window's number is the registry's, so it stays after another closes.
 * None with the flag off, which calls nothing.
 */
export async function windowMoveRowsOf(teamKey: string): Promise<WindowMoveRow[]> {
  if (!(await tilesEnabled())) return [];
  const repo = parseTeamKey(teamKey).orgSlug;
  const prefix = `${repo}:`;
  const targets = await windowMoveTargets(repo);
  return targets.flatMap((target) =>
    target.shows.startsWith(prefix)
      ? [
          {
            label: `Window ${target.number}: ${target.title}`,
            windowLabel: target.label,
            fileId: target.shows.slice(prefix.length),
          },
        ]
      : [],
  );
}

/** Moves the whole tile `cell` to the window of `row`, through the one cross-window move
 *  (`cross-window-move.ts`): nothing is copied, and no layout undo step is recorded. */
export function moveTileToWindowRow(
  teamKey: string,
  cell: string,
  row: WindowMoveRow,
): Promise<MoveOutcome> {
  return moveTileToWindow({ teamKey, id: cell }, row.windowLabel, { fileId: row.fileId });
}

/** The one tab the Pinned edge row pins for `cell`, or null for a tile of more tabs: what pinning a
 *  tile of several tabs means is not settled, so the row is offered for a one-tab tile only. The
 *  tab's key, not the cell id: a cell keeps its id after its first tab closes or moves off. */
export function pinKeyOf(teamKey: string, cell: string): string | null {
  const { keys } = tabsOf(tileLayoutOf(teamKey).cells, cell);
  return keys.length === 1 ? keys[0] : null;
}

/**
 * The tile menu's Pinned edge row, clicked: awaits the registered pin of `cell`'s one tab. Once it
 * is pinned the tile leaves the tree as one `close`, recorded once; cancelled, nothing changes.
 * False with no pin slot registered, the flag off, a tile of more tabs, or the pin cancelled.
 */
export async function pinTileToEdge(teamKey: string, cell: string): Promise<boolean> {
  const slot = pinEdgeSlot();
  const key = pinKeyOf(teamKey, cell);
  if (!slot || key === null) return false;
  // The edge's own words when it gives them, read before the pin; ours otherwise.
  const pinned = slot.row(key).pinned ?? `Pinned ${tileNameOf(teamKey, key)} to the right edge`;
  if ((await slot.pin(key)) !== "pinned") return false;
  const layout = tileLayoutOf(teamKey);
  if (!leafWorkspaceIds(layout.tree).includes(cell)) return false;
  const tree = layout.tree && pruneLeaf(layout.tree, cell);
  const gesture: KitOp = { op: "close", leafId: cell };
  if (!commitTileLayout(teamKey, { ...layout, tree }, { gesture: "tile.pinnedEdge" }, gesture))
    return false;
  postMoveHint(pinned);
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
  const layout = tileLayoutOf(teamKey);
  const { tree } = layout;
  if (!tree) return [];
  const workspaces = workspaceLeavesOf(teamOfScope(teamKey));
  const neighbour = (side: TileEdgeSide) => besideOf(layout, cell, side);
  const keyed = what.kind === "tab" || tabsOf(layout.cells, cell).keys.length < 2;
  const rows: MoveRow[] = [];
  for (const tile of leafWorkspaceIds(tree)) {
    if (tile === cell || workspaces.has(tile)) continue;
    const to: MoveTarget = { tileId: tile, side: "center" };
    const disabled = !menuDropOf(layout, workspaces, cell, what, to);
    const toward = SIDES.find((side) => neighbour(side) === tile);
    const key = keyed && !disabled && toward ? DIRECTION_OF[toward] : null;
    rows.push({ label: `${tileName(teamKey, layout, tile)}'s tile`, to, key, disabled });
  }
  for (const side of SIDES) {
    const beside = what.kind === "tab" ? cell : (neighbour(side) ?? cell);
    const to: MoveTarget = { tileId: beside, side };
    const disabled = !menuDropOf(layout, workspaces, cell, what, to);
    const key = keyed && !disabled && !neighbour(side) ? DIRECTION_OF[side] : null;
    rows.push({ label: `New tile, ${SIDE_WORD[side]}`, to, key, disabled });
  }
  return rows;
}

/**
 * The Swap with ▸ rows for `cell`: every other tile by name, workspaces too, in the tree's order.
 * A row shows the ⌃⌥⌘+arrow that does the same swap when its tile is the one beside `cell` that
 * way; a tile further off is reached only here.
 */
export function swapRowsOf(teamKey: string, cell: string): SwapRow[] {
  const layout = tileLayoutOf(teamKey);
  if (!layout.tree) return [];
  return leafWorkspaceIds(layout.tree)
    .filter((tile) => tile !== cell)
    .map((tile) => {
      const toward = SIDES.find((side) => besideOf(layout, cell, side) === tile);
      const label = `${tileName(teamKey, layout, tile)}'s tile`;
      return { label, tileId: tile, key: toward ? DIRECTION_OF[toward] : null };
    });
}
