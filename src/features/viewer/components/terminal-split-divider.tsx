// SPDX-License-Identifier: MIT
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { getViewerState } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { computeClampedRatio } from "@/features/viewer/views/drag-resize-utils";
import type { DragResizeOptions } from "@/features/viewer/views/use-drag-resize";
import { boundSplitRatio } from "@/shared/stores/cli-chrome";
import { PaneCollapseDivider, type PaneSize } from "./pane-collapse-divider";

export const TERM_SPLIT_VAR = "--cs-term-split";

/** The smallest the drag lets either side get. */
const FLOOR_PX = 80;
/** Dragged this short (half the floor), the terminal snaps closed: the preview
 *  shows it collapsed and releasing there collapses the CLI. */
const SNAP_CLOSED_PX = FLOOR_PX / 2;
/** A viewer ratio of 1 is the collapse sentinel the drag hands to `onCommit`. */
const COLLAPSED_RATIO = 1;
/** Keyboard range for the terminal's share, in percent. */
const MIN_PCT = 10;
const MAX_PCT = 90;
/** The bottom slot's own floor (px). */
export const SLOT_FLOOR_PX = 160;
/** Main's floor above a slot (px): the pane's {@link FLOOR_PX}, so the slot grows up over main. */
export const MAIN_FLOOR_PX = FLOOR_PX;
/** The slot's floor in this column, which the slot's edge sets (see {@link slotFloorFor}); read as
 *  `var(SLOT_FLOOR_VAR, SLOT_FLOOR_PX)`. */
export const SLOT_FLOOR_VAR = "--cs-slot-floor";
/** Main's floor in this column, which the slot's edge sets (see {@link mainFloorFor}); read as
 *  `var(MAIN_FLOOR_VAR, MAIN_FLOOR_PX)`. */
export const MAIN_FLOOR_VAR = "--cs-main-floor";
/** The column's length, which the slot's edge sets (px), for a slot over main to size itself in
 *  pixels (a margin's percentage is of the width, not the column's height). */
export const SLOT_COLUMN_VAR = "--cs-slot-column";

/** Main's floor beside a slot's edge in a column `px` tall: {@link MAIN_FLOOR_PX}, or, in a column
 *  too short for that and the slot's floor, half of it less the edge's 1px line. */
export function mainFloorFor(px: number): number {
  return Math.max(0, Math.min(MAIN_FLOOR_PX, Math.floor((px - 1) / 2)));
}
/** The slot's floor in a column `px` tall: {@link SLOT_FLOOR_PX}, or, in a column too short for
 *  both floors, what main's floor ({@link mainFloorFor}) and the edge's line leave, so main and the
 *  slot always fit and neither is clipped. */
export function slotFloorFor(px: number): number {
  return Math.max(0, Math.min(SLOT_FLOOR_PX, px - 1 - mainFloorFor(px)));
}
/** Whether a column `px` tall holds both floors, so the edge has something to move. */
function holdsBothFloors(px: number): boolean {
  return px >= SLOT_FLOOR_PX + MAIN_FLOOR_PX;
}
/** The bottom slot's arrow-key step (px); Shift moves four. */
const SLOT_STEP_PX = 16;

interface TerminalSplitDividerProps {
  /** Ref to the flex container whose height is the drag axis and on
   *  which the `--cs-term-split` CSS variable is written during drag. */
  leftColumnRef: RefObject<HTMLDivElement | null>;
  /** The committed viewer share (`terminalSplitRatio`: the VIEWER's share, the
   *  terminal holds the rest), read by the host; drives the keyboard value. */
  viewerRatio: number;
  /** SW-FX-8: whether the terminal is collapsed (hidden). */
  collapsed: boolean;
  /** SW-FX-8: toggle the terminal collapsed/expanded. */
  onToggle: () => void;
}

/** A slot's edge against main: the same split, sized in pixels. With `onToggle` it collapses as
 *  the pane's border did; without, it only resizes. */
interface SlotEdgeProps {
  /** The container main and the slot split, this edge's parent. */
  containerRef: RefObject<HTMLDivElement | null>;
  /** The axis the edge moves on: `vertical` for the bottom slot (its top edge), `horizontal` for
   *  a slot at the side (its left edge). */
  axis: "vertical" | "horizontal";
  /** The slot's name, spoken in the edge's label ("Resize bottom"). */
  place: string;
  /** Main's share of the container (0..1), the saved split. */
  mainRatio: number;
  /** Saves main's share. */
  setMainRatio: (ratio: number) => void;
  /** The CSS variable a drag moves before the release saves it. */
  dragVar: string;
  /** Hidden: the edge stays as the pane's kept border, a button that opens the slot again
   *  through `onToggle`. */
  collapsed?: boolean;
  /** Collapses and opens the slot: a click, Enter or Space on the edge, and a drag released under
   *  the snap point. Omitted ⇒ always open, only resizing (no click, no snap). */
  onToggle?: () => void;
  /** The shortcut action that toggles the slot, whose binding the hidden edge's label shows. */
  hotkeyActionId?: string;
  /** How far the open edge sits back from its place in the flow, over main (a CSS length): a slot
   *  that opens over main has its edge at its far side. */
  offset?: string;
  /** The edge's right-click menu (a `ContextMenuContent`), or none. */
  menu?: ReactNode;
  /** The px range the slot may take in a container `total` px long; unset, the floors
   *  ({@link slotFloorFor}, {@link mainFloorFor}). With it, the edge sets no floor on the container. */
  range?: (total: number) => { min: number; max: number };
  /** The size spoken as the separator's value; unset, "‹Place› ‹px› pixels". */
  format?: (px: number, total: number) => string;
  /** What the hidden edge's label names ("Expand ‹it›"); unset, "‹place› slot". */
  hiddenName?: string;
  /** The slot sits at the start of its container (a file area on the left): its edge is at the
   *  slot's far side, so dragging toward the end grows it. Default at the end. */
  slotOnStart?: boolean;
  /** A double-click on the edge, as a way back to the default size. */
  onReset?: () => void;
  "data-testid"?: string;
}

/**
 * SF-7 / SW-FX-8: terminal/viewer vertical-split divider, now expressed as a
 * top-edge {@link PaneCollapseDivider} — the border doubles as a resize handle
 * (drag) and a collapse toggle (click), and stays rendered as the kept bottom
 * border when the terminal is collapsed so it can be clicked to re-open.
 *
 * Visual-follow during drag via a CSS variable on `leftColumnRef.current`;
 * single store commit on pointerup. The global `.dragging` class and the
 * window-wide resize cursor (SLW-FX-9) are both owned by {@link useDragResize}
 * / {@link PaneCollapseDivider}, so this divider only manages its own CSS var.
 *
 * Snap closed: dragging the terminal below half its floor previews it collapsed
 * (the viewer takes the whole column) and releasing there collapses the CLI
 * through `onToggle` — the same closed state as a click or the hotkey — while
 * the saved height is kept for the reopen. Keyboard: ArrowUp grows the
 * terminal, ArrowDown shrinks it, Home/End jump to 10% / 90% of the column.
 */
export function TerminalSplitDivider({
  leftColumnRef,
  viewerRatio,
  collapsed,
  onToggle,
}: TerminalSplitDividerProps) {
  // True while the drag sits in the snap zone, so the border can say a release
  // there closes the CLI.
  const [snapping, setSnapping] = useState(false);
  // The viewer and terminal split what the column has left above the workspace
  // bar (a direct child at the column's bottom); counting the bar would make
  // the ratio drift away from the pointer.
  const splitHeight = () => columnSplitHeight(leftColumnRef.current);
  const pct = Math.round((1 - viewerRatio) * 100);
  const size: PaneSize = {
    now: pct,
    min: MIN_PCT,
    max: MAX_PCT,
    step: 2,
    largeStep: 10,
    format: (n) => `Terminal ${n}% of the column`,
    // The drag value is the VIEWER's share; the collapse sentinel reads as 0%.
    fromDrag: (r) => Math.round((1 - r) * 100),
    onChange: (next) => {
      const height = splitHeight();
      const ratio = Math.round((1 - next / 100) * 10000) / 10000;
      // Still honour the drag's pixel floor on a short column.
      const floor = height > 0 ? FLOOR_PX / height : 0;
      // Too short for both floors: the drag locks this column at 50/50, so the
      // keyboard has nothing to move.
      if (floor >= 0.5) return;
      getViewerState().setTerminalSplitRatio(Math.min(1 - floor, Math.max(floor, ratio)));
    },
  };
  const resize: Omit<DragResizeOptions, "onTap"> = {
    getContainerSize: splitHeight,
    // The saved split may be the bottom slot's, past the pane's bounds.
    getStartRatio: () => boundSplitRatio(getViewerState().terminalSplitRatio, false),
    getPos: (e) => e.clientY,
    computeRatio: ({ startRatio, startPos, currentPos, containerSize }) => {
      const startPx = (1 - startRatio) * containerSize;
      const terminalPx = startPx - (currentPos - startPos);
      // Only a terminal that started above the snap point can be dragged into it.
      if (startPx >= SNAP_CLOSED_PX && terminalPx < SNAP_CLOSED_PX) return COLLAPSED_RATIO;
      return Math.min(
        0.9,
        Math.max(
          0.1,
          computeClampedRatio(startRatio, startPos, currentPos, containerSize, FLOOR_PX),
        ),
      );
    },
    onVisualUpdate: (r) => {
      leftColumnRef.current?.style.setProperty(TERM_SPLIT_VAR, String(r));
      setSnapping(r >= COLLAPSED_RATIO);
    },
    onCommit: (r, { viaPointerUp }) => {
      // Released in the snap zone: collapse (the saved height is kept), never
      // persist the sentinel as a split. An aborted drag (pointercancel, window
      // blur) there does nothing: the terminal springs back.
      if (r < COLLAPSED_RATIO) getViewerState().setTerminalSplitRatio(r);
      else if (viaPointerUp) onToggle();
    },
    // SLW-FX-9: `.dragging` is managed by useDragResize itself (add on first
    // move, remove on every teardown path) and the resize cursor by its
    // `dragCursor` (via PaneCollapseDivider) — this cleanup only reverts the
    // consumer-specific CSS var. No global-state toggling to duplicate here.
    onCleanup: () => {
      leftColumnRef.current?.style.removeProperty(TERM_SPLIT_VAR);
      setSnapping(false);
    },
  };

  return (
    <PaneCollapseDivider
      edge="top"
      collapsed={collapsed}
      onToggle={onToggle}
      hotkeyActionId="viewer.toggle-terminal"
      paneLabel="terminal"
      resize={resize}
      size={size}
      dragHint={snapping ? "Release to close the terminal" : undefined}
      data-testid="terminal-drag-handle"
    />
  );
}

/** The height the viewer and the terminal split: the column's, less the workspace bar when it is a
 *  direct child at the column's bottom; counting the bar would make the ratio drift away from the
 *  pointer. */
function columnSplitHeight(column: HTMLElement | null): number {
  if (!column) return 0;
  const bar = column.querySelector(":scope > [data-workspace-bar]");
  return column.getBoundingClientRect().height - (bar?.getBoundingClientRect().height ?? 0);
}

/**
 * A slot's edge against main (the bottom slot's top edge). Dragging it resizes the slot (the ratio
 * is saved once, on release; the drag moves `dragVar`). Its keyboard steps are pixels: arrows 16px,
 * Page Up/Down a quarter of the window, Home the slot's floor and End main's. The slot keeps
 * {@link SLOT_FLOOR_PX} and main {@link MAIN_FLOOR_PX}, both scaled down in a column too short for
 * the two; the edge sets them on the column as {@link SLOT_FLOOR_VAR} and {@link MAIN_FLOOR_VAR},
 * which the workbench holds at render time.
 *
 * With `onToggle` it collapses as the pane's border ({@link TerminalSplitDivider}) did: a click,
 * Enter or Space, or a drag released under the snap point, which previews the slot collapsed ("Release
 * to collapse") and keeps the saved height. Hidden (`collapsed`), it is the pane's kept border: a
 * click, Enter or Space opens the slot. Without `onToggle` nothing collapses it.
 */
export function SlotEdge({
  containerRef,
  axis,
  place,
  mainRatio,
  setMainRatio,
  dragVar,
  collapsed = false,
  onToggle,
  hotkeyActionId,
  offset,
  menu,
  range,
  format,
  hiddenName,
  slotOnStart = false,
  onReset,
  "data-testid": testId = "terminal-drag-handle",
}: SlotEdgeProps) {
  const vertical = axis === "vertical";
  const extent = (el: HTMLElement | null) =>
    vertical ? columnSplitHeight(el) : (el?.getBoundingClientRect().width ?? 0);
  const [measured, setMeasured] = useState(0);
  // True while a drag sits in the snap zone: the slot previews collapsed, its floor given way.
  const [snapping, setSnapping] = useState(false);
  // A passive effect: the container is this edge's parent, whose ref attaches after a child's
  // layout effects have run.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () =>
      setMeasured(
        vertical ? columnSplitHeight(container) : container.getBoundingClientRect().width,
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, vertical]);
  const total = () => extent(containerRef.current) || measured;
  /** The slot's px range in a container `t` long: the caller's, else the floors on both sides. */
  const rangeOf = (t: number) => {
    if (range) return range(t);
    const min = slotFloorFor(t);
    return { min, max: Math.max(min, t - mainFloorFor(t)) };
  };
  const hasRange = range !== undefined;
  // Too short for both floors there is nothing to move; a caller's range always has room, in a
  // container that has a size (not hidden, not mid-layout), so no ratio is a division by 0.
  const movable = (t: number) => (hasRange ? t > 0 : holdsBothFloors(t));
  // Before the first measure, the full floors, as the workbench's fallbacks.
  const floor = measured > 0 ? slotFloorFor(measured) : SLOT_FLOOR_PX;
  const mainFloor = measured > 0 ? mainFloorFor(measured) : MAIN_FLOOR_PX;
  useEffect(() => {
    const container = containerRef.current;
    if (!container || hasRange) return;
    container.style.setProperty(SLOT_FLOOR_VAR, `${snapping ? 0 : floor}px`);
    container.style.setProperty(MAIN_FLOOR_VAR, `${mainFloor}px`);
    container.style.setProperty(SLOT_COLUMN_VAR, `${measured}px`);
    return () => {
      container.style.removeProperty(SLOT_FLOOR_VAR);
      container.style.removeProperty(MAIN_FLOOR_VAR);
      container.style.removeProperty(SLOT_COLUMN_VAR);
    };
  }, [containerRef, floor, mainFloor, measured, snapping, hasRange]);
  const { min, max } = measured > 0 ? rangeOf(measured) : { min: floor, max: floor };
  const toPx = (ratio: number) => Math.round((1 - ratio) * measured);
  /** Main's share in a container `t` long, held where the slot's range lets it. */
  const clampMain = (ratio: number, t: number) => {
    if (t <= 0) return ratio;
    const bounds = rangeOf(t);
    return Math.min(1 - bounds.min / t, Math.max(1 - bounds.max / t, ratio));
  };
  const windowExtent = vertical ? window.innerHeight : window.innerWidth;
  const size: PaneSize = {
    now: Math.min(max, Math.max(min, toPx(mainRatio))),
    min,
    max,
    step: SLOT_STEP_PX,
    largeStep: SLOT_STEP_PX * 4,
    pageStep: Math.max(SLOT_STEP_PX, Math.round(windowExtent / 4)),
    format: (px) =>
      format ? format(px, measured) : `${place[0]!.toUpperCase()}${place.slice(1)} ${px} pixels`,
    fromDrag: toPx,
    onChange: (px) => {
      const h = total();
      if (!movable(h)) return;
      const bounds = rangeOf(h);
      const clamped = Math.min(bounds.max, Math.max(bounds.min, px));
      setMainRatio(Math.round((1 - clamped / h) * 10000) / 10000);
    },
  };
  const resize: Omit<DragResizeOptions, "onTap"> = {
    getContainerSize: total,
    // From the size the range draws, not the saved ratio: a slot held at its floor drags from there.
    getStartRatio: () => clampMain(mainRatio, total()),
    getPos: (e) => (vertical ? e.clientY : slotOnStart ? -e.clientX : e.clientX),
    // The range is the only limit, as for the keys; a collapsible slot that started above the
    // snap point and is dragged under it previews collapsed.
    computeRatio: ({ startRatio, startPos, currentPos, containerSize }) => {
      const startPx = (1 - startRatio) * containerSize;
      const slotPx = startPx - (currentPos - startPos);
      if (onToggle && startPx >= SNAP_CLOSED_PX && slotPx < SNAP_CLOSED_PX) return COLLAPSED_RATIO;
      if (range)
        return clampMain(startRatio + (currentPos - startPos) / containerSize, containerSize);
      return computeClampedRatio(
        startRatio,
        startPos,
        currentPos,
        containerSize,
        mainFloorFor(containerSize),
        false,
        1 - slotFloorFor(containerSize) / containerSize,
      );
    },
    onVisualUpdate: (r) => {
      containerRef.current?.style.setProperty(dragVar, String(r));
      setSnapping(r >= COLLAPSED_RATIO);
    },
    // Released in the snap zone, it collapses (the saved height is kept); an aborted drag there
    // springs back. Too short for both floors, a drag saves nothing, as the keys change nothing.
    onCommit: (r, { viaPointerUp }) => {
      if (r >= COLLAPSED_RATIO) {
        if (viaPointerUp) onToggle?.();
      } else if (movable(total())) setMainRatio(r);
    },
    onCleanup: () => {
      containerRef.current?.style.removeProperty(dragVar);
      setSnapping(false);
    },
  };
  const edge = (
    <PaneCollapseDivider
      edge={vertical ? "top" : "left"}
      collapsed={collapsed}
      slotEdge={!collapsed}
      onToggle={onToggle}
      hotkeyActionId={hotkeyActionId}
      paneLabel={collapsed ? (hiddenName ?? `${place} slot`) : place}
      resize={resize}
      size={size}
      dragHint={snapping ? "Release to collapse" : undefined}
      offsetStart={collapsed ? undefined : offset}
      onDoubleClick={onReset}
      data-testid={testId}
    />
  );
  if (!menu) return edge;
  // A trigger that draws no box, so the edge stays the column's own flex item.
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="contents">{edge}</div>
      </ContextMenuTrigger>
      {menu}
    </ContextMenu>
  );
}
