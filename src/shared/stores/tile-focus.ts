// SPDX-License-Identifier: MIT
/**
 * The window's focused tile, by team: the one cell the tile keys act on, the one focused before
 * it, and the last few focused, which content with no place reads for where to land while focus
 * is outside the tiles. A cell is a leaf id, read against the team's tree on screen: a cell no
 * longer in it is not focused.
 *
 * The tile keys set it, and keyboard focus feeds it (`tile-focus-feed.ts`, run by the window's
 * tile host); its focused cell's frames draw the focus edge. Focus that hasn't reached the store
 * yet still wins: read the focused tile through `focusedTileOf` (the tile keys' module).
 */
import { create } from "zustand";

/** How many of a team's last focused tiles it keeps. */
export const RECENT_KEPT = 8;

/** A team's focused tile, the one focused last, and the last few focused, newest first. */
export interface TileFocus {
  focused: string | null;
  last: string | null;
  /** Each tile focused, newest first and once; the last `RECENT_KEPT`. Content with no place
   *  reads it for the last tile that takes tabs, past a workspace focused since. */
  recent: readonly string[];
}

const NONE: TileFocus = { focused: null, last: null, recent: [] };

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
      const recent = [cell, ...now.recent.filter((c) => c !== cell)].slice(0, RECENT_KEPT);
      const next = { focused: cell, last: now.focused ?? now.last, recent };
      return { byTeam: { ...s.byTeam, [teamKey]: next } };
    }),
  blurTiles: (teamKey) =>
    set((s) => {
      const now = focusOfTeam(s.byTeam, teamKey);
      if (now.focused === null) return s;
      return { byTeam: { ...s.byTeam, [teamKey]: { ...now, focused: null, last: now.focused } } };
    }),
}));

/** `teamKey`'s focus. */
export function focusOfTeam(byTeam: TileFocusState["byTeam"], teamKey: string): TileFocus {
  return byTeam[teamKey] ?? NONE;
}
