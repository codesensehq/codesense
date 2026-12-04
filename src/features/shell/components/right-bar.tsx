// SPDX-License-Identifier: MIT
/**
 * The right bar's places in the main row, with the tiles flag on: the docked column beside the
 * tiles, with its handle, and the folded bar's place over the tiles. Neither draws a body: the
 * tile host draws the shown pin's body in the one body layer, over whichever place is drawn
 * (`useRightBarDock.slot`), so a body never remounts as the bar opens, closes, resizes or folds.
 *
 * The docked bar's open state is `rightPaneOpen` and its width `rightPaneRatio`, both shared with
 * the flag-off right pane; the 220 px floor and the solver's narrower width are drawn only. The
 * folded bar writes neither.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  BAR_OVERLAY_LINE,
  setBarFolded,
  setBarOpen,
  usePinnedEdge,
} from "@/features/shell/lib/pinned-edge-store";
import {
  barFoldsAt,
  barRowOf,
  useBarDocked,
  useRightBarDock,
} from "@/features/shell/lib/right-bar-dock";
import { barWidth, dragBarRatio } from "@/features/shell/lib/right-bar-width";
import {
  PaneCollapseDivider,
  type PaneSize,
} from "@/features/viewer/components/pane-collapse-divider";
import type { DragResizeOptions } from "@/features/viewer/views/use-drag-resize";
import { PANE_FLOOR_PX } from "@/shared/tiling/size-class";

/** The handle's spoken width: px and share, and which limit it is at. */
function barValueText(px: number, pct: number, atMin: boolean, atMax: boolean): string {
  const limit = atMin ? ", minimum" : atMax ? ", maximum" : "";
  return `${Math.round(px)} px, ${Math.round(pct)}%${limit}`;
}

/** The drag pill's width: "220 px · min" at the floor. */
export function barDragPill(px: number, atMin: boolean, atMax: boolean): string {
  return `${Math.round(px)} px${atMin ? " · min" : atMax ? " · max" : ""}`;
}

/** The nav's width as the bar row counts it: as open, or 0 with no team view drawn. */
export function useBarNavPx(team: string | null, consoleMode: boolean): number {
  const navOpenPx = useViewerStore((s) => s.settings?.sidebarWidth) ?? 240;
  const personCollapsed = useViewerStore((s) => (team ? (s.navCollapsed[team] ?? false) : true));
  return consoleMode || personCollapsed ? 0 : navOpenPx;
}

/** The main row's width, measured for the dock, and the fold it decides: with the nav folded
 *  first under a tile host, or with the nav as drawn in a view with none. With `fold` off (no
 *  bar, under the right slot) the width is still measured but nothing folds or says so. */
export function useMainRowWidth(
  mainRow: RefObject<HTMLElement | null>,
  on: boolean,
  navPx: number,
  fold = true,
) {
  const hosted = useRightBarDock((s) => s.hosted);
  // The bar is a tiles surface: with the flag off nothing is measured, so it never docks or folds.
  const [flag, setFlag] = useState(false);
  useEffect(() => {
    let live = true;
    void tilesEnabled().then((enabled) => live && setFlag(enabled));
    return () => {
      live = false;
    };
  }, []);
  // The nav and the tile host are read at each measure, so a change in either re-decides the
  // fold in place: only teardown unfolds, and an unchanged fold leaves the overlay and the line.
  const navRef = useRef(navPx);
  const hostedRef = useRef(hosted);
  const remeasure = useRef<(() => void) | null>(null);
  useEffect(() => {
    navRef.current = navPx;
    hostedRef.current = hosted;
    remeasure.current?.();
  }, [navPx, hosted]);
  useEffect(() => {
    const row = mainRow.current;
    if (!on || !flag || !row) return;
    const measure = () => {
      const width = row.getBoundingClientRect().width;
      const nav = navRef.current;
      useRightBarDock.setState({ mainRow: width, navPx: nav });
      if (fold) setBarFolded(barFoldsAt(width, hostedRef.current ? 0 : nav));
    };
    measure();
    remeasure.current = measure;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => {
      remeasure.current = null;
      observer.disconnect();
      useRightBarDock.setState({ mainRow: 0 });
      if (fold) setBarFolded(false);
    };
  }, [mainRow, on, flag, fold]);
}

/** The bar row as the dock sees it now: the main row less the rail and the nav as if open. */
function useBarRow(): number {
  return useRightBarDock((s) => barRowOf(s.mainRow, s.navPx));
}

/** Registers `el` as the bar body's place while it is drawn. */
function useSlotRef() {
  return useCallback((el: HTMLDivElement | null) => {
    if (el) useRightBarDock.setState({ slot: el });
    else useRightBarDock.setState((s) => (s.slot?.isConnected ? s : { slot: null }));
  }, []);
}

/** The docked bar: its handle and the place its body is drawn, beside the tiles. */
export function RightBarColumn() {
  const docked = useBarDocked();
  const ratio = useViewerStore((s) => s.rightPaneRatio);
  const solvedPx = useRightBarDock((s) => s.solvedPx);
  const row = useBarRow();
  const slotRef = useSlotRef();
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  if (!docked || row <= 0) return null;

  const drawn = barWidth(dragRatio ?? ratio, row);
  // The solver may draw the bar narrower than stored, down to its floor; never wider. A drag
  // moves the drawn width by its own delta from there, while it commits against the stored one.
  const delta = dragRatio === null ? 0 : drawn.px - barWidth(ratio, row).px;
  const px =
    solvedPx !== null ? Math.max(PANE_FLOOR_PX, Math.min(drawn.px, solvedPx + delta)) : drawn.px;
  const size: PaneSize = {
    // The stored width as drawn, so at the floor one grow press or a small drag moves the bar,
    // and with the solver narrowing it a press starts from, and commits against, the stored one.
    now: drawn.ratio * 100,
    min: drawn.min * 100,
    max: drawn.max * 100,
    step: 2,
    largeStep: 10,
    format: (pct) => {
      const at = barWidth(pct / 100, row);
      return barValueText(at.px, pct, at.atMin, at.atMax);
    },
    fromDrag: (r) => r * 100,
    onChange: (pct) => useViewerStore.getState().setRightPaneRatio(barWidth(pct / 100, row).ratio),
  };
  const resize: Omit<DragResizeOptions, "onTap"> = {
    getContainerSize: () => row,
    getStartRatio: () => drawn.ratio,
    getPos: (e) => e.clientX,
    computeRatio: ({ startRatio, startPos, currentPos, containerSize }) =>
      dragBarRatio(startRatio, startPos, currentPos, containerSize),
    onVisualUpdate: setDragRatio,
    onCommit: (r) => useViewerStore.getState().setRightPaneRatio(r),
    onCleanup: () => setDragRatio(null),
    tapThresholdPx: 3,
  };
  const pill = dragRatio === null ? undefined : barDragPill(drawn.px, drawn.atMin, drawn.atMax);
  return (
    <>
      <PaneCollapseDivider
        edge="right"
        collapsed={false}
        onToggle={() => setBarOpen(false)}
        hotkeyActionId="viewer.toggle-right-pane"
        paneLabel="the right bar"
        resize={resize}
        size={size}
        coarseHitPx={24}
        dragHint={pill}
        data-testid="right-bar-handle"
      />
      {/* Only a place: it comes after the body layer in the row, so it paints over the body the
        tile host draws here, and takes no pointer input or the body would get none. */}
      <div
        ref={slotRef}
        data-right-bar=""
        data-testid="right-bar"
        aria-hidden="true"
        className="pointer-events-none relative flex-shrink-0"
        style={{ flex: `0 0 ${px}px` }}
      />
    </>
  );
}

/** The folded bar's place over the right of the tiles, at its floor, while it is open. */
export function RightBarOverlaySlot() {
  const overlay = usePinnedEdge((s) => s.overlay && s.folded && s.open !== null);
  const slotRef = useSlotRef();
  if (!overlay) return null;
  return (
    <>
      <div
        ref={slotRef}
        data-right-bar="over"
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0"
        style={{ right: 32, width: PANE_FLOOR_PX }}
      />
      <div role="status" aria-live="polite" className="sr-only">
        {BAR_OVERLAY_LINE}
      </div>
    </>
  );
}
