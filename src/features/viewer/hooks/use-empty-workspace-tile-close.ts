// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";

import {
  selectForegroundTileRoot,
  selectWorkspaceTabs,
  useViewerStore,
  type ViewerState,
} from "@/shared/stores/viewer-store";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tileNeighbour, type TileDirection } from "@/shared/tiling/tile-keys";

import { focusTileBeside } from "../lib/tile-key-actions";

/** Where a closing tile's focus goes, in the order tried. */
const BESIDE: readonly TileDirection[] = ["left", "right", "up", "down"];

/** The open tabs of each workspace tile `teamKey` draws, by leaf id; none while tiles are off or
 *  the terminal hosts have not answered. */
function openTabCounts(s: ViewerState, teamKey: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (s.terminalLayout.tiles !== true || !s.terminalLayout.hydrated) return counts;
  const open = new Set((s.workspaces[teamKey] ?? []).map((w) => w.id));
  for (const id of leafWorkspaceIds(selectForegroundTileRoot(s, teamKey))) {
    if (open.has(id)) counts.set(id, selectWorkspaceTabs(s, teamKey, id).length);
  }
  return counts;
}

/** The terminal hosts' lifetimes: a host that came back (a restart, a re-admission) is a new
 *  one, whose tabs are not the old ones ended. */
function hostLifetimes(s: ViewerState): string {
  return Object.entries(s.terminalLayout.members)
    .map(([key, m]) => `${key}:${m.target.admissionRevision}:${m.target.namespace.epoch}`)
    .sort()
    .join("\n");
}

/** Whether the person is in `leaf`'s tile: keyboard focus in its body or frame, the tile focus
 *  store's cell, or, with neither, the team's active workspace. */
function holdsFocus(s: ViewerState, teamKey: string, leaf: string): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const body = active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
  const frame = active?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame;
  if (body || frame) return body === leaf || frame === leaf;
  const focused = focusOfTeam(useTileFocus.getState().byTeam, teamKey).focused;
  return focused ? focused === leaf : s.activeWorkspace[teamKey] === leaf;
}

/**
 * With tiles on, a workspace tile its last open tab left closes, as a tile of tabs does when its
 * last tab leaves (`tile-terminal-close.ts`): the tab's ×, an agent's `close_terminal_tab` and
 * an ended tab's Close all end in the host dropping the tab, so the one rule here, run on every
 * change to the tab lists, covers them all. The only tile on screen stays: a whole empty
 * workspace shows its own empty state, a tile never does. A workspace opened with no terminal
 * yet (a story before its lead starts) is not one whose tab left, and stays. Focus, when it was
 * in the closing tile, goes to the tile beside it.
 */
export function useEmptyWorkspaceTileClose(teamKey: string | null): void {
  const byKey = useViewerStore((s) => s.terminalLayout.byKey);
  const tiles = useViewerStore((s) => s.terminalLayout.tiles);
  const hydrated = useViewerStore((s) => s.terminalLayout.hydrated);
  const members = useViewerStore((s) => s.terminalLayout.members);
  const before = useRef<{ teamKey: string; hosts: string; counts: Map<string, number> } | null>(
    null,
  );
  useEffect(() => {
    if (!teamKey) {
      before.current = null;
      return;
    }
    const hosts = hostLifetimes(useViewerStore.getState());
    const counts = openTabCounts(useViewerStore.getState(), teamKey);
    const prev = before.current;
    const same = prev !== null && prev.teamKey === teamKey && prev.hosts === hosts;
    const emptied = same
      ? [...counts].filter(([leaf, n]) => n === 0 && (prev.counts.get(leaf) ?? 0) > 0)
      : [];
    for (const [leaf] of emptied) {
      const s = useViewerStore.getState();
      const tree = selectForegroundTileRoot(s, teamKey);
      const leaves = leafWorkspaceIds(tree);
      // The only tile on screen stays.
      if (leaves.length < 2) break;
      const beside = BESIDE.map((d) => tileNeighbour(tree, leaf, d)).find((n) => n) ?? null;
      const focused = holdsFocus(s, teamKey, leaf);
      // The active workspace moves to the tile beside, else another workspace tile on screen,
      // before the close: a close of the active workspace draws the next one in the strip's
      // order in the gap, and that is not a tile the person opened.
      if (s.activeWorkspace[teamKey] === leaf) {
        const open = new Set((s.workspaces[teamKey] ?? []).map((w) => w.id));
        const next = [beside, ...leaves].find((id) => id && id !== leaf && open.has(id));
        if (next) s.switchWorkspace(teamKey, next);
      }
      s.requestCloseWorkspace(teamKey, leaf);
      if (focused && beside) focusTileBeside(teamKey, beside);
    }
    before.current = {
      teamKey,
      hosts,
      counts: emptied.length > 0 ? openTabCounts(useViewerStore.getState(), teamKey) : counts,
    };
  }, [teamKey, byKey, tiles, hydrated, members]);
}
