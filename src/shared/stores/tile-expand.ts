// SPDX-License-Identifier: MIT
/**
 * The tile each team has expanded, if any: one cell that fills the tiles' area while the rest
 * stay mounted, hidden. Window-local and not saved; a team's expand ends when its cell leaves
 * the tree (`ActiveTeamHost` reads it against the tree on screen).
 */
import { create } from "zustand";

interface TileExpandState {
  byTeam: Readonly<Record<string, string>>;
  /** Expands `cell` of `teamKey`, or restores when it is the one expanded. */
  toggle(teamKey: string, cell: string): void;
  restore(teamKey: string): void;
}

export const useTileExpand = create<TileExpandState>((set) => ({
  byTeam: {},
  toggle: (teamKey, cell) =>
    set((s) => {
      const { [teamKey]: now, ...rest } = s.byTeam;
      return { byTeam: now === cell ? rest : { ...rest, [teamKey]: cell } };
    }),
  restore: (teamKey) =>
    set((s) => {
      if (!(teamKey in s.byTeam)) return s;
      const { [teamKey]: _gone, ...rest } = s.byTeam;
      return { byTeam: rest };
    }),
}));

/** `teamKey`'s expanded cell, or null. */
export function expandedCellOf(byTeam: TileExpandState["byTeam"], teamKey: string): string | null {
  return byTeam[teamKey] ?? null;
}
