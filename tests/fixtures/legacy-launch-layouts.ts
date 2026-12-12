// SPDX-License-Identifier: MIT
/**
 * Saved state a flag-off build left behind, in the shape a long-used install holds it: a custom
 * foreground row tree of 34 leaves, most naming workspaces that are long gone, and a workspace
 * with 42 open terminal tabs. Synthetic ids only. Read by the store tests and the tiles e2e spec.
 */

/** Leaves in the stale foreground tree. */
export const STALE_LEAF_COUNT = 34;

/** Open terminal tabs in the crowded workspace. */
export const CROWDED_TAB_COUNT = 42;

const two = (n: number) => String(n).padStart(2, "0");

/** A saved leaf, both keys set, as app-state holds one. */
const savedLeaf = (id: string) => ({ kind: "leaf", id, workspaceId: id });

/** A saved foreground layout whose row tree holds `live` first, then stale ids up to 34 leaves. */
export function staleForegroundLayout(live: readonly string[] = []) {
  const ids = [
    ...live,
    ...Array.from({ length: STALE_LEAF_COUNT - live.length }, (_, i) => `ws-stale-${two(i + 1)}`),
  ];
  return {
    sizes: [],
    direction: "row",
    preset: "custom",
    root: {
      kind: "split",
      axis: "row",
      children: ids.map(savedLeaf),
      sizes: ids.map(() => 100 / ids.length),
    },
  };
}

/** The ids of the crowded workspace's tabs, `tab-01` to `tab-42`. */
export const crowdedTabIds = (): string[] =>
  Array.from({ length: CROWDED_TAB_COUNT }, (_, i) => `tab-${two(i + 1)}`);
