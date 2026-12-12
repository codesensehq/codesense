// SPDX-License-Identifier: MIT
/**
 * The person gestures that change a tile layout, and the saves the app makes on its own. Every
 * layout save names one as its cause (`saveLayout` in `layout-store-client.ts`), and every gesture
 * has a row in `tests/fixtures/tile-gestures.json` naming the agent verb that does the same thing.
 * A gesture joins `GESTURE_IDS` when it ships; until then its row names the work that ships it.
 */

/** The shipped person gestures that save a layout. */
export const GESTURE_IDS = [
  "tab.close",
  "tile.resize",
  "tile.drop",
  "tile.replaceFocused",
  "tabGrid.resize",
  "layout.preset",
  "tile.reopen",
  "tile.focusArrow",
  "tile.joinSplit",
  "tab.pick",
  "tab.reorder",
  "tile.closeKey",
  "tile.dragJoin",
  "tile.dragSplit",
  "tile.dragReorder",
  "layout.undo",
  "layout.redo",
  "tile.open",
  "tile.pin",
  "tile.unpin",
  "overlay.open",
  "tile.splitRight",
  "tile.splitDown",
  "tile.moveTo",
  "tile.pinnedEdge",
  "notFound.openMatch",
  "notFound.remove",
  "docTile.openSide",
  "group.saveAs",
  "tile.moveKey",
  "tile.spanKey",
  "sizes.evenOut",
  "sizes.divider",
  "sizes.closeTile",
] as const;

type GestureId = (typeof GESTURE_IDS)[number];

/**
 * The layout saves no person gesture makes: a key moves, so the layout is saved under the new one,
 * a terminal's move into a new tile fails and the tile is taken back out, or a launch finds no
 * group file and saves the one tile it shows, or a workspace drawn only as the active one is kept
 * when another tile's workspace becomes active, or a workspace leaving a slot area folds its tree
 * into its own leaf.
 */
export const SYSTEM_SAVES = [
  "rekey.workspace",
  "rekey.team",
  "rollback.tileMove",
  "launch.oneTile",
  "focus.keepTiles",
  "workspace.flatten",
] as const;

type SystemSave = (typeof SYSTEM_SAVES)[number];

/** Why a layout is saved: a person's gesture, or a save the app makes on its own. */
export type LayoutCause = { gesture: GestureId } | { system: SystemSave };

/** True when `value` is a {@link LayoutCause} with a registered id. */
export function isLayoutCause(value: unknown): value is LayoutCause {
  if (typeof value !== "object" || value === null) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const v = value as Record<string, unknown>;
  if (keys[0] === "gesture") return (GESTURE_IDS as readonly unknown[]).includes(v.gesture);
  if (keys[0] === "system") return (SYSTEM_SAVES as readonly unknown[]).includes(v.system);
  return false;
}

/** One row of the golden gesture table. */
export type GestureRow = {
  id: string;
  gesture: string;
  verb: string | null;
  owner: string | null;
  pending: boolean;
  gestureWork?: string;
  exempt?: string;
};

/**
 * What is wrong between the gesture table and the registered ids, one line per problem; empty
 * when they agree. Each row needs a verb, or is pending with an owner, or is exempt with no verb.
 * Each registered id needs a row, and a row whose id isn't registered names its gesture work.
 */
export function gestureTableProblems(
  rows: readonly GestureRow[],
  registry: readonly string[],
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) problems.push(`${row.id}: more than one row`);
    seen.add(row.id);
    if (row.exempt !== undefined) {
      if (row.verb !== null) problems.push(`${row.id}: exempt but names a verb`);
    } else if (row.verb === null && !(row.pending && row.owner)) {
      problems.push(`${row.id}: no verb, and neither pending with an owner nor exempt`);
    } else if (row.pending && !row.owner) {
      problems.push(`${row.id}: pending with no owner`);
    }
    if (!registry.includes(row.id) && !row.gestureWork) {
      problems.push(`${row.id}: not registered and names no gesture work`);
    }
  }
  for (const id of registry) {
    if (!seen.has(id)) problems.push(`${id}: registered but has no row`);
  }
  return problems;
}
