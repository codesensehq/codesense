// SPDX-License-Identifier: MIT
/**
 * Where the right bar docks, as the workbench draws it: the main row's width, the one body layer
 * the tiles and the bar share, the bar's measured place, and the width the solver drew it at.
 * All drawn only; nothing here is saved.
 *
 * The **bar row** is the main row less the rail and the nav as if open: the width the tiles and
 * the bar share. The bar's ratio is a share of it, and the bar folds when the row is under 500 px
 * once the nav has folded first. A view with no tile host to fold the nav (no team, console mode,
 * the grid) counts the nav as drawn instead, so the bar folds there too.
 */
import { create } from "zustand";

import { useViewerStore } from "@/shared/stores/viewer-store";
import { PANE_FLOOR_PX } from "@/shared/tiling/size-class";
import { solvePane } from "@/shared/tiling/width-solver";

import { usePinnedEdge } from "./pinned-edge-store";
import { barWidth } from "./right-bar-width";

/** The rail's width: the toggle and the pins, always drawn beside the bar. */
export const BAR_RAIL_PX = 32;

interface RightBarDockState {
  /** The main row's width, 0 until measured. */
  mainRow: number;
  /** The layer every tile body is drawn in, at the main row. */
  layer: HTMLElement | null;
  /** The bar body's place: the docked column, or the folded bar's place over the tiles. */
  slot: HTMLElement | null;
  /** The width the solver drew the bar at, when narrower than stored; null draws it as stored. */
  solvedPx: number | null;
  /** The nav's width as open, or 0 with no nav drawn: what the bar row leaves out. */
  navPx: number;
  /** Whether a tile host solves the row, folding the nav before the bar. */
  hosted: boolean;
}

export const useRightBarDock = create<RightBarDockState>(() => ({
  mainRow: 0,
  layer: null,
  slot: null,
  solvedPx: null,
  navPx: 0,
  hosted: false,
}));

let hostHolds = 0;

/** Marks the row as solved by a tile host until the returned release. The row stays hosted while
 *  any host holds it, so a remount whose new host lands before the old one leaves keeps it. */
export function holdHostedRow(): () => void {
  hostHolds += 1;
  useRightBarDock.setState({ hosted: true });
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    hostHolds -= 1;
    if (hostHolds === 0) useRightBarDock.setState({ hosted: false });
  };
}

/** The bar row for a main row `mainRow` px wide and a nav that gives `navGives` px. */
export const barRowOf = (mainRow: number, navGives: number) =>
  Math.max(0, mainRow - BAR_RAIL_PX - navGives);

/** The bar's stored width at a bar row: the saved ratio, clamped as drawn. Never the folded or
 *  solved width, so the fold can't feed back into the solver's input. */
export const storedBarPx = (ratio: number, row: number) => barWidth(ratio, row).px;

/** Whether the bar folds at this main row: its bar row under 500 px, with the nav folded first
 *  under a tile host (`navKept` 0), or less the `navKept` px the nav keeps with none. */
export const barFoldsAt = (mainRow: number, navKept = 0) =>
  mainRow > 0 && solvePane(barRowOf(mainRow, navKept), { size: 0, floor: PANE_FLOOR_PX }).folded;

/** Whether the docked bar shows a pin: open, a pin chosen, and the window wide enough. */
export function useBarDocked(): boolean {
  const open = useViewerStore((s) => s.rightPaneOpen);
  const pin = usePinnedEdge((s) => s.open);
  const folded = usePinnedEdge((s) => s.folded);
  return open && pin !== null && !folded;
}
