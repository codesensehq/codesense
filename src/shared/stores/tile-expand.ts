// SPDX-License-Identifier: MIT
/**
 * The tile each team has expanded, if any, and how: one cell that fills the tiles' area (Expand),
 * spans its row (full width) or its column (full height) while the tiles it hides stay mounted.
 * Window-local and not saved; a team's expand ends when its cell leaves the tree
 * (`ActiveTeamHost` reads it against the tree on screen).
 */
import { create } from "zustand";

import type { TileViewMode } from "@/shared/tiling/tile-view-zoom";

/** A team's expanded cell and how it is expanded. */
export interface TileView {
  cell: string;
  mode: TileViewMode;
}

interface TileExpandState {
  byTeam: Readonly<Record<string, TileView>>;
  /** Expands `cell` of `teamKey` by `mode` (Expand by default), or restores when it is already
   *  expanded that way. */
  toggle(teamKey: string, cell: string, mode?: TileViewMode): void;
  restore(teamKey: string): void;
  /** Shows `view` for `teamKey`, or restores with null: what a layout undo step held. */
  show(teamKey: string, view: TileView | null): void;
}

export const useTileExpand = create<TileExpandState>((set) => ({
  byTeam: {},
  toggle: (teamKey, cell, mode = "fill") =>
    set((s) => {
      const { [teamKey]: now, ...rest } = s.byTeam;
      const same = now?.cell === cell && now.mode === mode;
      return { byTeam: same ? rest : { ...rest, [teamKey]: { cell, mode } } };
    }),
  restore: (teamKey) =>
    set((s) => {
      if (!(teamKey in s.byTeam)) return s;
      const { [teamKey]: _gone, ...rest } = s.byTeam;
      return { byTeam: rest };
    }),
  show: (teamKey, view) =>
    set((s) => {
      const { [teamKey]: _now, ...rest } = s.byTeam;
      return { byTeam: view ? { ...rest, [teamKey]: { ...view } } : rest };
    }),
}));

/** `teamKey`'s expanded cell and how, or null. */
export function tileViewOf(byTeam: TileExpandState["byTeam"], teamKey: string): TileView | null {
  return byTeam[teamKey] ?? null;
}
