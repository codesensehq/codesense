// SPDX-License-Identifier: MIT
/**
 * Where the right bar docks, as the workbench draws it: the main row's width, the one body layer
 * the tiles and the bar share, and the bar's measured place. All drawn only; nothing here is
 * saved.
 *
 * The **bar row** is the main row less the rail and the nav as the person left it: the width the
 * tiles and the bar share. The bar's ratio is a share of it, and the bar folds when the row is
 * under 500 px. The bar is drawn at its stored width, never narrowed for the tiles, and nothing
 * folds the nav to keep it docked.
 */
import { create } from "zustand";

import { useViewerStore } from "@/shared/stores/viewer-store";
import { PANE_FOLD_BELOW_PX } from "@/shared/tiling/size-class";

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
  /** The nav's width as open, or 0 with no nav drawn: what the bar row leaves out. */
  navPx: number;
}

export const useRightBarDock = create<RightBarDockState>(() => ({
  mainRow: 0,
  layer: null,
  slot: null,
  navPx: 0,
}));

/** The bar row for a main row `mainRow` px wide and a nav that gives `navGives` px. */
export const barRowOf = (mainRow: number, navGives: number) =>
  Math.max(0, mainRow - BAR_RAIL_PX - navGives);

/** The bar's stored width at a bar row: the saved ratio, clamped as drawn. Never the folded
 *  width, so the fold can't feed back into what measures the row. */
export const storedBarPx = (ratio: number, row: number) => barWidth(ratio, row).px;

/** Whether the bar folds at this main row: its bar row, less the `navPx` px the nav is drawn at,
 *  under 500 px. */
export const barFoldsAt = (mainRow: number, navPx = 0) =>
  mainRow > 0 && barRowOf(mainRow, navPx) < PANE_FOLD_BELOW_PX;

/** Whether the docked bar shows a pin: open, a pin chosen, and the window wide enough. */
export function useBarDocked(): boolean {
  const open = useViewerStore((s) => s.rightPaneOpen);
  const pin = usePinnedEdge((s) => s.open);
  const folded = usePinnedEdge((s) => s.folded);
  return open && pin !== null && !folded;
}
