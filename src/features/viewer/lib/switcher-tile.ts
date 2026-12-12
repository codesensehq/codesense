// SPDX-License-Identifier: MIT
/**
 * The tile whose tab row starts with its area's workspace ▾: the tree's top-left leaf in reading
 * order. A split's first child is its top (a column) or its left (a row), so it is the first
 * child all the way down. One rule for every area: it takes the tree alone.
 */
import { leafId, type MosaicNode } from "@/shared/tiling/mosaic-tree";

export function switcherTileOf(tree: MosaicNode | null): string | null {
  let node = tree;
  while (node && node.kind === "split") node = node.children[0] ?? null;
  return node ? leafId(node) : null;
}
