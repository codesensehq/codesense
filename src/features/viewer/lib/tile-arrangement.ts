// SPDX-License-Identifier: MIT
/**
 * The width floor's arrangement, per team, from the tile host to the team view's grid. The host
 * solves it (it measures the tiles' space); the grid draws the same rails and held sizes over its
 * own dividers, so both lay the tree out alike and a divider release beside a rail commits only
 * the dragged pair. The grid lends the host its element: while it has area the host solves over
 * its width and leaves the rails to it; with no grid drawn (no workspace tile, or the terminal
 * column collapsed) the host draws its own. Memory only: nothing here is saved, and with the
 * tiles flag off nothing is ever published, so the grid draws as it does today.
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

interface Grid {
  element: HTMLElement;
  /** It has area: a collapsed terminal column leaves it none. */
  drawn: boolean;
  observer: ResizeObserver | null;
}

const grids = new Map<string, Grid>();
const gridListeners = new Set<() => void>();
const hasArea = (element: HTMLElement) => {
  const rect = element.getBoundingClientRect();
  return element.isConnected && rect.width > 0 && rect.height > 0;
};
const gridsChanged = () => {
  for (const listener of gridListeners) listener();
};

/** The team grid's element, until the returned call takes it back. Its readers hear when it
 *  comes, goes, gains area or loses it. */
export function registerTileGrid(teamKey: string, element: HTMLElement): () => void {
  grids.get(teamKey)?.observer?.disconnect();
  const grid: Grid = { element, drawn: hasArea(element), observer: null };
  if (typeof ResizeObserver !== "undefined") {
    grid.observer = new ResizeObserver(() => {
      const drawn = hasArea(element);
      if (drawn === grid.drawn) return;
      grid.drawn = drawn;
      gridsChanged();
    });
    grid.observer.observe(element);
  }
  grids.set(teamKey, grid);
  gridsChanged();
  return () => {
    grid.observer?.disconnect();
    if (grids.get(teamKey) !== grid) return;
    grids.delete(teamKey);
    gridsChanged();
  };
}

const subscribeGrids = (listener: () => void) => {
  gridListeners.add(listener);
  return () => gridListeners.delete(listener);
};

/** A team grid is registered and has area, so it draws the rails. */
export function useTileGridDrawn(teamKey: string | null): boolean {
  return useSyncExternalStore(subscribeGrids, () =>
    teamKey ? (grids.get(teamKey)?.drawn ?? false) : false,
  );
}

/** The team grid's laid-out width, read when the host solves; null while no grid is drawn. */
export function tileGridWidth(teamKey: string): number | null {
  const grid = grids.get(teamKey);
  return grid?.drawn && grid.element.isConnected
    ? grid.element.getBoundingClientRect().width
    : null;
}
