// SPDX-License-Identifier: MIT
/**
 * The one pointer drag the tiles use, for a tab, a tile grabbed by its tab bar and a tab moved
 * along its bar. A press becomes a drag once it moves `DRAG_START_PX`; before that it is a click
 * and ends quietly. The caller hears the start, each move and the drop, and decides what the
 * point means (a zone, a gap in a bar).
 *
 * One cancel path: Esc, a cancelled pointer, the window losing focus or going hidden, a move with
 * no button down (the button came up where the window never heard it), an OS file drag entering
 * the window and the caller's own `cancel()` (a tile closed mid-drag) all end the drag through
 * `onCancel`, once, and no drop follows. Nothing here writes anything: the drop is the caller's.
 *
 * From the press until the drag ends the page carries `html.dragging`, as a divider drag does:
 * a frame stops taking the pointer (`index.css`), so a drag over a doc tile keeps its moves and
 * its drop instead of losing them to the frame.
 */

/** How far a press moves before it is a drag. */
export const DRAG_START_PX = 5;

export interface DragPoint {
  x: number;
  y: number;
}

export interface TileDragCallbacks {
  /** The press moved past the threshold: the drag is live. */
  onStart(point: DragPoint): void;
  onMove(point: DragPoint): void;
  onDrop(point: DragPoint): void;
  /** The drag ended with nothing dropped. Only a live drag cancels. */
  onCancel(): void;
}

export interface TileDragHandle {
  /** Ends the drag: a live one through `onCancel`, a press quietly. */
  cancel(): void;
  /** Whether the drag is past the threshold and not yet ended. */
  readonly live: boolean;
}

/** Follows the press at `start` by `start.pointerId` on `target` until it drops or cancels. */
export function beginTileDrag(
  start: DragPoint & { pointerId: number },
  callbacks: TileDragCallbacks,
  target: Window = window,
): TileDragHandle {
  let live = false;
  let ended = false;
  const doc = target.document;
  const pointOf = (e: PointerEvent): DragPoint => ({ x: e.clientX, y: e.clientY });
  const ours = (e: PointerEvent) => e.pointerId === start.pointerId;

  const end = (cancelled: boolean) => {
    if (ended) return;
    ended = true;
    doc.documentElement.classList.remove("dragging");
    target.removeEventListener("pointermove", onPointerMove, true);
    target.removeEventListener("pointerup", onPointerUp, true);
    target.removeEventListener("pointercancel", onPointerCancel, true);
    target.removeEventListener("keydown", onKeyDown, true);
    target.removeEventListener("dragenter", onFileDrag, true);
    target.removeEventListener("blur", onLost);
    doc.removeEventListener("visibilitychange", onVisibility);
    const wasLive = live;
    live = false;
    if (cancelled && wasLive) callbacks.onCancel();
  };

  function onPointerMove(e: PointerEvent) {
    if (!ours(e)) return;
    if (e.buttons === 0) return end(true);
    const point = pointOf(e);
    if (!live) {
      if (Math.hypot(point.x - start.x, point.y - start.y) < DRAG_START_PX) return;
      live = true;
      // A selection already running (begun by a press the chrome didn't stop) ends here, or it
      // would follow the pointer into each tile's text it crosses.
      target.getSelection()?.removeAllRanges();
      callbacks.onStart(point);
      return;
    }
    callbacks.onMove(point);
  }

  function onPointerUp(e: PointerEvent) {
    if (!ours(e)) return;
    const wasLive = live;
    end(false);
    if (wasLive) callbacks.onDrop(pointOf(e));
  }

  function onPointerCancel(e: PointerEvent) {
    if (ours(e)) end(true);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !live) return;
    // Esc during a drag is the drag's: no menu, dialog or focus move hears it.
    e.preventDefault();
    e.stopImmediatePropagation();
    end(true);
  }

  // A file dragged in from the OS is never a tile's to place: a drag whose release was
  // lost hears no pointer move under it, so its zones would stay lit until this ends it.
  function onFileDrag(e: DragEvent) {
    if (e.dataTransfer?.types.includes("Files")) end(true);
  }

  function onLost() {
    end(true);
  }

  function onVisibility() {
    if (doc.visibilityState === "hidden") end(true);
  }

  doc.documentElement.classList.add("dragging");
  target.addEventListener("pointermove", onPointerMove, true);
  target.addEventListener("pointerup", onPointerUp, true);
  target.addEventListener("pointercancel", onPointerCancel, true);
  target.addEventListener("keydown", onKeyDown, true);
  target.addEventListener("dragenter", onFileDrag, true);
  target.addEventListener("blur", onLost);
  doc.addEventListener("visibilitychange", onVisibility);

  return {
    cancel: () => end(true),
    get live() {
      return live;
    },
  };
}

/** The gap in a bar under `x`: before the first tab whose middle is past it, else after the
 *  last. `tabs` are the bar's tabs in order. */
export function reorderGap(x: number, tabs: readonly { left: number; right: number }[]): number {
  const at = tabs.findIndex((t) => x < (t.left + t.right) / 2);
  return at < 0 ? tabs.length : at;
}

/** The place a tab at `from` takes when dropped in `gap`, or null when that is where it sits. */
export function reorderIndex(from: number, gap: number): number | null {
  const to = gap > from ? gap - 1 : gap;
  return to === from ? null : to;
}
