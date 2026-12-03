// SPDX-License-Identifier: MIT
/**
 * The kit ops: one variant per tree function the group store applies, plus the window's pin
 * and unpin. A window saves a gesture as ops rather than as a tree, so the store can rebase it
 * onto a newer head (`src-tauri/src/groups/ops.rs` holds the Rust twins). Every tile ref is the
 * kit's opaque leaf id. Types only: `apply-kit-op.ts` checks and runs them.
 *
 * `remember`, `forget` and `reopen` keep the file's closed list beside the tree. The window
 * decides each from its tiles and their tabs; the store keeps the list and runs the tree half.
 * `tabs` keeps a tile's tabs on its leaf in the file; the window's tree holds none, so it runs
 * there as nothing.
 */
import type { ClosedEntry } from "./tile-keys";

/** `appendLeaf`: place a leaf opened without a drop. */
interface PlaceOp {
  op: "place";
  leafId: string;
}

/** `splitAt`: split the target's region, putting a new leaf on `side`. */
interface SplitAtOp {
  op: "splitAt";
  targetLeafId: string;
  axis: "row" | "column";
  side: "before" | "after";
  leafId: string;
}

/** `moveLeaf`: move a placed leaf next to `target` (the kit's `TilePlacementTarget`). */
interface MoveOp {
  op: "move";
  leafId: string;
  target: { targetWorkspaceId: string; axis: "row" | "column"; side: "before" | "after" };
}

/** `pruneLeaf`: close a leaf. */
interface CloseOp {
  op: "close";
  leafId: string;
}

/** `pruneLeafToNeighbour`: close a leaf, the sibling beside it taking its share. */
interface CloseToNeighbourOp {
  op: "closeToNeighbour";
  leafId: string;
}

/** `setNodeSizes`: new sizes for the split at `path` (`[]` is the root). */
interface ResizeOp {
  op: "resize";
  path: number[];
  sizes: number[];
}

/** `swapLeaves`: exchange two leaves' places. */
interface SwapOp {
  op: "swap";
  a: string;
  b: string;
}

/** `evenSizes`: even out the split at `path`, or every split. */
interface EvenOutOp {
  op: "evenOut";
  path?: number[];
}

/** `replaceLeafWorkspaceId`: put another leaf in a leaf's place. */
interface ReplaceOp {
  op: "replace";
  from: string;
  to: string;
}

/** Pin a tile to the window (at most 3); not a tree op. */
interface PinOp {
  op: "pin";
  leafId: string;
}

/** Unpin a tile from the window; not a tree op. */
interface UnpinOp {
  op: "unpin";
  leafId: string;
}

/** Remember `entry` as the newest close; the tree is unchanged. */
interface RememberOp {
  op: "remember";
  entry: ClosedEntry;
}

/** Drop the newest copy of `entry` from the closed list; the tree is unchanged. */
interface ForgetOp {
  op: "forget";
  entry: ClosedEntry;
}

/** Drop the newest copy of `entry` and put it back as `leafId`: a tile at its place
 *  (`restoreLeaf`), else beside the first leaf; a tab changes only an empty tree. */
interface ReopenOp {
  op: "reopen";
  entry: ClosedEntry;
  leafId: string;
}

/** Set a tile's tabs, in order, and the one it shows; no tabs (and an empty `active`) is the one
 *  tab, its own ref. */
interface TabsOp {
  op: "tabs";
  leafId: string;
  tabs: string[];
  active: string;
}

export type KitOp =
  | PlaceOp
  | SplitAtOp
  | MoveOp
  | CloseOp
  | CloseToNeighbourOp
  | ResizeOp
  | SwapOp
  | EvenOutOp
  | ReplaceOp
  | PinOp
  | UnpinOp
  | RememberOp
  | ForgetOp
  | ReopenOp
  | TabsOp;
