// SPDX-License-Identifier: MIT
/**
 * The width floor's arrangement, per team, from the tile host to the team view's grid. The host
 * solves it (it measures the tiles' space); the grid draws the same rails and held sizes over its
 * own dividers, so both lay the tree out alike and a divider release beside a rail commits only
 * the dragged pair. The grid lends the host its element, so the host solves over the width the
 * grid lays out (the host spans the nav and the pane beside the grid). Memory only: nothing here
 * is saved, and with the tiles flag off nothing is ever published, so the grid draws as it does
 * today.
 */
import { useSyncExternalStore } from "react";

import type { TileArrangement } from "@/shared/tiling/width-solver";

export interface TeamArrangement {
  drawn: TileArrangement;
  unfold(key: string): void;
}

const byTeam = new Map<string, TeamArrangement>();
const listeners = new Set<() => void>();

export function publishTileArrangement(teamKey: string, next: TeamArrangement | null) {
  const prev = byTeam.get(teamKey);
  if (next ? prev?.drawn === next.drawn && prev.unfold === next.unfold : !prev) return;
  if (next) byTeam.set(teamKey, next);
  else byTeam.delete(teamKey);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The team's arrangement, or undefined while no host draws one. */
export function useTileArrangement(teamKey: string): TeamArrangement | undefined {
  return useSyncExternalStore(subscribe, () => byTeam.get(teamKey));
}

const grids = new Map<string, HTMLElement>();

/** The team grid's element, until the returned call takes it back. */
export function registerTileGrid(teamKey: string, element: HTMLElement): () => void {
  grids.set(teamKey, element);
  return () => {
    if (grids.get(teamKey) === element) grids.delete(teamKey);
  };
}

/** The team grid's laid-out width, read when the host solves; null while no grid is drawn. */
export function tileGridWidth(teamKey: string): number | null {
  const grid = grids.get(teamKey);
  return grid?.isConnected ? grid.getBoundingClientRect().width : null;
}
