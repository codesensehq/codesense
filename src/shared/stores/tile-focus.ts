// SPDX-License-Identifier: MIT
/**
 * The window's focused tile, by team: the one cell the tile keys act on, and the one focused
 * before it, where content with no place lands while focus is outside the tiles. A cell is a leaf
 * id, read against the team's tree on screen: a cell no longer in it is not focused.
 *
 * The tile keys set it, and keyboard focus feeds it (`tile-focus-feed.ts`, run by the window's
 * tile host); its focused cell's frames draw the focus edge. Focus that hasn't reached the store
 * yet still wins: read the focused tile through `focusedTileOf` (the tile keys' module).
 */
import { create } from "zustand";

/** A team's focused tile and the one focused last. */
export interface TileFocus {
  focused: string | null;
  last: string | null;
}

const NONE: TileFocus = { focused: null, last: null };

interface TileFocusState {
  byTeam: Readonly<Record<string, TileFocus>>;
  /** Focuses `cell` of `teamKey`; the cell focused before becomes the last one. */
  focusTile(teamKey: string, cell: string): void;
  /** Focus left `teamKey`'s tiles; the cell that had it stays the last one. */
  blurTiles(teamKey: string): void;
}

export const useTileFocus = create<TileFocusState>((set) => ({
  byTeam: {},
  focusTile: (teamKey, cell) =>
    set((s) => {
      const now = focusOfTeam(s.byTeam, teamKey);
      if (now.focused === cell) return s;
      const next = { focused: cell, last: now.focused ?? now.last };
      return { byTeam: { ...s.byTeam, [teamKey]: next } };
    }),
  blurTiles: (teamKey) =>
    set((s) => {
      const now = focusOfTeam(s.byTeam, teamKey);
      if (now.focused === null) return s;
      return { byTeam: { ...s.byTeam, [teamKey]: { focused: null, last: now.focused } } };
    }),
}));

/** `teamKey`'s focus. */
export function focusOfTeam(byTeam: TileFocusState["byTeam"], teamKey: string): TileFocus {
  return byTeam[teamKey] ?? NONE;
}
