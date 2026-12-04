// SPDX-License-Identifier: MIT
import { useEffect, useState, type RefObject } from "react";
import { getViewerState } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { computeClampedRatio } from "@/features/viewer/views/drag-resize-utils";
import type { DragResizeOptions } from "@/features/viewer/views/use-drag-resize";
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
/** The bottom slot's floor, and main's above it (px). */
export const SLOT_FLOOR_PX = 160;
/** The floor both sides hold in this column, which the slot's edge sets (see {@link slotFloorFor});
 *  read as `var(SLOT_FLOOR_VAR, SLOT_FLOOR_PX)`. */
export const SLOT_FLOOR_VAR = "--cs-slot-floor";

/** The floor each side of a slot's edge keeps in a column `px` tall: {@link SLOT_FLOOR_PX}, or, in
 *  a column too short for both, half of it less the edge's 1px line, so main and the slot always
 *  fit and neither is clipped. */
export function slotFloorFor(px: number): number {
  return Math.max(0, Math.min(SLOT_FLOOR_PX, Math.floor((px - 1) / 2)));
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

/** A slot's edge against main: the same split, sized in pixels, that only resizes. */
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
  /** Hidden (⌘\): the edge stays as the pane's kept border, a button that opens the slot again
   *  through `onToggle`. Omitted ⇒ always open, only resizing. */
  collapsed?: boolean;
  onToggle?: () => void;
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
    getStartRatio: () => getViewerState().terminalSplitRatio,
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
 * is saved once, on release; the drag moves `dragVar`), and nothing collapses it: no snap-closed,
 * no click, no Enter. Its keyboard steps are pixels: arrows 16px, Page Up/Down a quarter of the
 * window, Home/End the slot's floor and main's. Neither side goes under {@link SLOT_FLOOR_PX}, or
 * under half the column when it is shorter than both floors; the edge sets that floor on the column
 * as {@link SLOT_FLOOR_VAR}, which the workbench holds at render time.
 *
 * Hidden (`collapsed`), it is the pane's kept border: a click, Enter or Space opens the slot.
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
}: SlotEdgeProps) {
  const vertical = axis === "vertical";
  const extent = (el: HTMLElement | null) =>
    vertical ? columnSplitHeight(el) : (el?.getBoundingClientRect().width ?? 0);
  const [measured, setMeasured] = useState(0);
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
  // Before the first measure, the full floor, as the workbench's fallback.
  const floor = measured > 0 ? slotFloorFor(measured) : SLOT_FLOOR_PX;
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.style.setProperty(SLOT_FLOOR_VAR, `${floor}px`);
    return () => void container.style.removeProperty(SLOT_FLOOR_VAR);
  }, [containerRef, floor]);
  const max = Math.max(floor, measured - floor);
  const toPx = (ratio: number) => Math.round((1 - ratio) * measured);
  const windowExtent = vertical ? window.innerHeight : window.innerWidth;
  const size: PaneSize = {
    now: Math.min(max, Math.max(floor, toPx(mainRatio))),
    min: floor,
    max,
    step: SLOT_STEP_PX,
    largeStep: SLOT_STEP_PX * 4,
    pageStep: Math.max(SLOT_STEP_PX, Math.round(windowExtent / 4)),
    format: (px) => `${place[0]!.toUpperCase()}${place.slice(1)} ${px} pixels`,
    fromDrag: toPx,
    onChange: (px) => {
      const h = total();
      // Too short for both floors: there is nothing to move.
      if (h < SLOT_FLOOR_PX * 2) return;
      const f = slotFloorFor(h);
      const clamped = Math.min(h - f, Math.max(f, px));
      setMainRatio(Math.round((1 - clamped / h) * 10000) / 10000);
    },
  };
  const resize: Omit<DragResizeOptions, "onTap"> = {
    getContainerSize: total,
    // From the size the floors draw, not the saved ratio: a slot held at its floor drags from there.
    getStartRatio: () => {
      const h = total();
      if (h <= 0) return mainRatio;
      const f = slotFloorFor(h) / h;
      return Math.min(1 - f, Math.max(f, mainRatio));
    },
    getPos: (e) => (vertical ? e.clientY : e.clientX),
    // The floors are the only limits, as for the keys.
    computeRatio: ({ startRatio, startPos, currentPos, containerSize }) =>
      computeClampedRatio(
        startRatio,
        startPos,
        currentPos,
        containerSize,
        slotFloorFor(containerSize),
      ),
    onVisualUpdate: (r) => containerRef.current?.style.setProperty(dragVar, String(r)),
    // Too short for both floors, a drag saves nothing, as the keys change nothing.
    onCommit: (r) => {
      if (total() >= SLOT_FLOOR_PX * 2) setMainRatio(r);
    },
    onCleanup: () => containerRef.current?.style.removeProperty(dragVar),
  };
  if (collapsed)
    return (
      <PaneCollapseDivider
        edge={vertical ? "top" : "left"}
        collapsed
        onToggle={onToggle}
        hotkeyActionId="viewer.toggle-terminal"
        paneLabel={`${place} slot`}
        resize={resize}
        size={size}
        data-testid="terminal-drag-handle"
      />
    );
  return (
    <PaneCollapseDivider
      edge={vertical ? "top" : "left"}
      collapsed={false}
      slotEdge
      paneLabel={place}
      resize={resize}
      size={size}
      data-testid="terminal-drag-handle"
    />
  );
}
