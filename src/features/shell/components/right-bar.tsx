// SPDX-License-Identifier: MIT
/**
 * The right bar's places in the main row, with the tiles flag on: the docked column beside the
 * tiles, with its handle, and the folded bar's place over the tiles. Neither draws a body: the
 * tile host draws the shown pin's body in the one body layer, over whichever place is drawn
 * (`useRightBarDock.slot`), so a body never remounts as the bar opens, closes, resizes or folds.
 *
 * The docked bar's open state is `rightPaneOpen` and its width `rightPaneRatio`, both shared with
 * the flag-off right pane; the 220 px floor is drawn only, and the tiles never narrow the bar. The
 * folded bar writes neither.
 */
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { navDrawnCollapsed } from "@/shared/stores/nav-drawn";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import {
  BAR_OVERLAY_LINE,
  openLastPinOverlay,
  pressPin,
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
  const personCollapsed = useViewerStore((s) => (team ? navDrawnCollapsed(s, team) : true));
  return consoleMode || personCollapsed ? 0 : navOpenPx;
}

/** The main row's width, measured for the dock, and the fold it decides, with the nav as drawn.
 *  With `fold` off (no bar, under the right slot) the width is still measured but nothing folds
 *  or says so. */
export function useMainRowWidth(
  mainRow: RefObject<HTMLElement | null>,
  on: boolean,
  navPx: number,
  fold = true,
) {
  // The bar is a tiles surface: with the flag off nothing is measured, so it never docks or folds.
  const [flag, setFlag] = useState(false);
  useEffect(() => {
    let live = true;
    void tilesEnabled().then((enabled) => live && setFlag(enabled));
    return () => {
      live = false;
    };
  }, []);
  // The nav is read at each measure, so a change in it re-decides the fold in place: only
  // teardown unfolds, and an unchanged fold leaves the overlay and the line.
  const navRef = useRef(navPx);
  const remeasure = useRef<(() => void) | null>(null);
  useEffect(() => {
    navRef.current = navPx;
    remeasure.current?.();
  }, [navPx]);
  useEffect(() => {
    const row = mainRow.current;
    if (!on || !flag || !row) return;
    const measure = () => {
      const width = row.getBoundingClientRect().width;
      const nav = navRef.current;
      useRightBarDock.setState({ mainRow: width, navPx: nav });
      if (fold) setBarFolded(barFoldsAt(width, nav));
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

/** The folded right bar's way back: a 1 px edge at the window's right with a grip on hover, the
 *  collapsed form the bottom pane uses. A click reopens the bar at its last width; a drag out opens
 *  it at the dragged width. ⌘J still toggles. */
export function RightBarEdgeHandle() {
  const row = useBarRow();
  const reopen = () => openLastPinOverlay();
  const resize: Omit<DragResizeOptions, "onTap"> = {
    getContainerSize: () => row,
    getStartRatio: () => 0,
    getPos: (e) => e.clientX,
    computeRatio: ({ startPos, currentPos, containerSize }) =>
      dragBarRatio(0, startPos, currentPos, containerSize),
    onVisualUpdate: () => {},
    onCommit: (r) => {
      useViewerStore.getState().setRightPaneRatio(barWidth(r, row).ratio);
      reopen();
    },
    tapThresholdPx: 3,
  };
  return (
    <PaneCollapseDivider
      edge="right"
      collapsed
      dragWhenCollapsed
      onToggle={reopen}
      hotkeyActionId="viewer.toggle-right-pane"
      paneLabel="the right bar"
      resize={resize}
      size={{ now: 0, min: 0, max: 100, step: 2, largeStep: 10, onChange: () => {} }}
      coarseHitPx={24}
      data-testid="right-edge-handle"
    />
  );
}

/** Registers `el` as the bar body's place while it is drawn. */
function useSlotRef() {
  return useCallback((el: HTMLDivElement | null) => {
    if (el) useRightBarDock.setState({ slot: el });
    else useRightBarDock.setState((s) => (s.slot?.isConnected ? s : { slot: null }));
  }, []);
}

/** The bar's header: the pin it shows, and an ✕ that closes the bar, as pressing that pin again
 *  does. It takes the pointer, which the rest of the bar's place leaves to the body. */
export function BarHeader() {
  const open = usePinnedEdge((s) => s.open);
  if (open === null) return null;
  // The Foreman's page is a doc of the CodeSense docs: its header names it, not its file.
  const name =
    open.startsWith("doc:codesense/docs:") && open.endsWith("/foreman/index.html")
      ? "Foreman"
      : tabFaceOfKey(open).name;
  return (
    <div
      data-testid="right-bar-header"
      className="pointer-events-auto flex h-7 flex-shrink-0 items-center justify-between gap-1 border-b border-border bg-background pr-1 pl-2.5 text-xs font-medium text-muted-foreground"
    >
      <span className="min-w-0 truncate">{name}</span>
      <button
        type="button"
        aria-label="Close right bar"
        title="Close right bar"
        onClick={(event) => pressPin(open, event.currentTarget)}
        className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** The docked bar: its handle and the place its body is drawn, beside the tiles. */
export function RightBarColumn() {
  const docked = useBarDocked();
  const ratio = useViewerStore((s) => s.rightPaneRatio);
  const row = useBarRow();
  const slotRef = useSlotRef();
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  // A drag that ends below half the bar's floor folds it ("Release to collapse").
  const [snapping, setSnapping] = useState(false);
  const snapRef = useRef(false);
  if (!docked || row <= 0) return null;

  // Drawn at its stored width (or the drag's), never narrowed for the tiles beside it.
  const drawn = barWidth(dragRatio ?? ratio, row);
  const size: PaneSize = {
    // The stored width as drawn, so at the floor one grow press or a small drag moves the bar.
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
    computeRatio: ({ startRatio, startPos, currentPos, containerSize }) => {
      const rawPx = startRatio * containerSize + (startPos - currentPos);
      const snap = rawPx < barWidth(0, containerSize).px / 2;
      if (snap !== snapRef.current) {
        snapRef.current = snap;
        setSnapping(snap);
      }
      return dragBarRatio(startRatio, startPos, currentPos, containerSize);
    },
    onVisualUpdate: setDragRatio,
    onCommit: (r) => {
      if (snapRef.current) setBarOpen(false);
      else useViewerStore.getState().setRightPaneRatio(r);
    },
    onCleanup: () => {
      setDragRatio(null);
      snapRef.current = false;
      setSnapping(false);
    },
    tapThresholdPx: 3,
  };
  const pill =
    dragRatio === null
      ? undefined
      : snapping
        ? "Release to collapse"
        : barDragPill(drawn.px, drawn.atMin, drawn.atMax);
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
        data-testid="right-bar"
        className="pointer-events-none relative flex flex-shrink-0 flex-col"
        style={{ flex: `0 0 ${drawn.px}px` }}
      >
        <BarHeader />
        <div
          ref={slotRef}
          data-right-bar=""
          aria-hidden="true"
          className="pointer-events-none relative min-h-0 w-full flex-1"
        />
      </div>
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
        className="pointer-events-none absolute inset-y-0 flex flex-col"
        style={{ right: 32, width: PANE_FLOOR_PX }}
      >
        <BarHeader />
        <div
          ref={slotRef}
          data-right-bar="over"
          aria-hidden="true"
          className="pointer-events-none relative min-h-0 flex-1"
          style={{ width: PANE_FLOOR_PX }}
        />
      </div>
      <div role="status" aria-live="polite" className="sr-only">
        {BAR_OVERLAY_LINE}
      </div>
    </>
  );
}
