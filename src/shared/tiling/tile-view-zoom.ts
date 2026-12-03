// SPDX-License-Identifier: MIT
/**
 * What an expanded tile hides, by how it is expanded. Expand (`fill`) zooms the tile at every
 * split up to the root, so it fills the tiles' area. Full width zooms it at its nearest row split
 * only: it spans its row, the tiles beside it hide, and the rows above and below stay. Full height
 * does the same at its nearest column split. A zoom is the index trail to the node that fills
 * (`path`) and the depth of the first split that zooms (`from`); the splits above `from` draw as
 * they are. Hidden tiles stay mounted: this only says which to hide.
 */
import { findLeafPath, leafWorkspaceIds, type Axis, type MosaicNode } from "./mosaic-tree";

/** How a tile is expanded: over the whole area, across its row or down its column. */
export type TileViewMode = "fill" | "width" | "height";

/** The trail to the node that fills, and the depth of the first split that zooms. */
export interface TileViewZoom {
  path: number[];
  from: number;
}

const AXIS_OF: Record<Exclude<TileViewMode, "fill">, Axis> = { width: "row", height: "column" };

/** The zoom that expands `cell` of `root` by `mode`, or null when it hides nothing: `cell` is
 *  not in the tree, alone, or has no split of that axis above it. */
export function tileViewZoomOf(
  root: MosaicNode | null,
  cell: string,
  mode: TileViewMode,
): TileViewZoom | null {
  const path = findLeafPath(root, cell);
  if (!root || !path?.length) return null;
  if (mode === "fill") return { path, from: 0 };
  const nodes: MosaicNode[] = [root];
  for (const i of path.slice(0, -1)) {
    const at = nodes[nodes.length - 1];
    if (at.kind !== "split") return null;
    nodes.push(at.children[i]);
  }
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const at = nodes[depth];
    if (at.kind === "split" && at.axis === AXIS_OF[mode]) {
      return { path: path.slice(0, depth + 1), from: depth };
    }
  }
  return null;
}

/** The leaves `zoom` hides: those beside the trail at each split from `zoom.from` down. */
export function hiddenLeavesOf(root: MosaicNode | null, zoom: TileViewZoom | null): string[] {
  if (!root || !zoom) return [];
  const hidden: string[] = [];
  let at: MosaicNode = root;
  for (const [depth, i] of zoom.path.entries()) {
    if (at.kind !== "split" || !at.children[i]) return [];
    if (depth >= zoom.from) {
      at.children.forEach((child, j) => {
        if (j !== i) hidden.push(...leafWorkspaceIds(child));
      });
    }
    at = at.children[i];
  }
  return hidden;
}
