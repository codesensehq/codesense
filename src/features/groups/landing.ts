// SPDX-License-Identifier: MIT
/**
 * Where an agent's `tile_open` lands in a group's tiles when it names no target. The Rust landing
 * module and this mirror run the same cases (`tests/fixtures/tile-landing.json`). In order:
 *
 * 1. a ref from another context repo than the group file's that the window has not pinned is
 *    refused, `pinFirst`: the person pins it before an agent may open it;
 * 2. a ref already a tile, or a tab of one, is `existing`: nothing is written;
 * 3. a pinned ref is placed, `pinned`;
 * 4. a ref opened by an agent whose tile is shown lands as a split after that tile,
 *    `besideAgent`;
 * 5. any other lands at the end of the arrangement, `backgroundTab`.
 */
import type { SavedNode } from "@/shared/tiling/group-file.generated";
import type { KitOp } from "@/shared/tiling/kit-op";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

type Landing = "existing" | "pinned" | "besideAgent" | "backgroundTab";

interface LandInput {
  tree: SavedNode | null;
  /** The tile key to open. */
  ref: string;
  /** The org the group file belongs to. */
  fileOrg: string;
  /** The calling agent's tile key, when it is one. */
  caller: string | null;
  /** The window's pins. */
  pins: string[];
}

/** The org a tile key names, or null for a kind that names none (a story, Notes, a shell). */
export function orgOfTileKey(key: string): string | null {
  const ref = tileRefOfKey(key);
  if (!ref) return null;
  switch (ref.kind) {
    case "dashboard":
      return ref.ref.org;
    case "file":
    case "path":
    case "inbox":
    case "agent":
      return ref.org;
    default:
      return null;
  }
}

/** The leaf of `tree` that is, or holds as a tab, `key`. */
function leafHolding(tree: SavedNode | null, key: string): string | null {
  if (!tree) return null;
  if (tree.kind === "split") {
    for (const child of tree.children) {
      const found = leafHolding(child, key);
      if (found !== null) return found;
    }
    return null;
  }
  return tree.id === key || tree.tabs?.includes(key) ? tree.id : null;
}

export function landTile(
  input: LandInput,
): { refused: "pinFirst" } | { landing: Landing; ops: KitOp[] } {
  const { tree, ref, fileOrg, caller, pins } = input;
  const pinned = pins.includes(ref);
  const org = orgOfTileKey(ref);
  if (org !== null && org !== fileOrg && !pinned) return { refused: "pinFirst" };
  if (leafHolding(tree, ref) !== null) return { landing: "existing", ops: [] };
  if (pinned) return { landing: "pinned", ops: [{ op: "place", leafId: ref }] };
  const beside = caller === null ? null : leafHolding(tree, caller);
  if (beside !== null) {
    const op: KitOp = {
      op: "splitAt",
      targetLeafId: beside,
      axis: "row",
      side: "after",
      leafId: ref,
    };
    return { landing: "besideAgent", ops: [op] };
  }
  return { landing: "backgroundTab", ops: [{ op: "place", leafId: ref }] };
}
