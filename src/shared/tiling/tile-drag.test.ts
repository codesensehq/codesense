// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { beginTileDrag, DRAG_START_PX, reorderGap, reorderIndex } from "./tile-drag";

const pointer = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
  new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, buttons: 1, ...init });

function callbacks() {
  return { onStart: vi.fn(), onMove: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn() };
}

/** A drag pressed at (100, 100) and moved past the threshold. */
function liveDrag() {
  const cb = callbacks();
  const drag = beginTileDrag({ x: 100, y: 100, pointerId: 1 }, cb);
  window.dispatchEvent(pointer("pointermove", 120, 100));
  return { cb, drag };
}

afterEach(() => {
  // A test that leaves a drag live would leak its listeners into the next.
  window.dispatchEvent(new Event("blur"));
});

describe("beginTileDrag", () => {
  it("starts only past the threshold, then reports each move and the drop", () => {
    const cb = callbacks();
    beginTileDrag({ x: 100, y: 100, pointerId: 1 }, cb);
    window.dispatchEvent(pointer("pointermove", 100 + DRAG_START_PX - 1, 100));
    expect(cb.onStart).not.toHaveBeenCalled();
    window.dispatchEvent(pointer("pointermove", 100 + DRAG_START_PX, 100));
    expect(cb.onStart).toHaveBeenCalledWith({ x: 105, y: 100 });
    window.dispatchEvent(pointer("pointermove", 140, 130));
    expect(cb.onMove).toHaveBeenLastCalledWith({ x: 140, y: 130 });
    window.dispatchEvent(pointer("pointerup", 150, 130, { buttons: 0 }));
    expect(cb.onDrop).toHaveBeenCalledWith({ x: 150, y: 130 });
    expect(cb.onCancel).not.toHaveBeenCalled();
  });

  it("clears a running text selection when the drag goes live, not on the press", () => {
    const text = document.body.appendChild(document.createElement("p"));
    text.textContent = "A note's text";
    const selectText = () => window.getSelection()!.selectAllChildren(text);
    selectText();
    beginTileDrag({ x: 100, y: 100, pointerId: 1 }, callbacks());
    window.dispatchEvent(pointer("pointermove", 101, 100));
    expect(window.getSelection()!.isCollapsed).toBe(false);
    window.dispatchEvent(pointer("pointermove", 120, 100));
    expect(window.getSelection()!.rangeCount).toBe(0);
    text.remove();
  });

  it("a press released before the threshold is a click: nothing starts, drops or cancels", () => {
    const cb = callbacks();
    const drag = beginTileDrag({ x: 100, y: 100, pointerId: 1 }, cb);
    window.dispatchEvent(pointer("pointerup", 102, 100, { buttons: 0 }));
    expect(drag.live).toBe(false);
    window.dispatchEvent(pointer("pointermove", 200, 100));
    expect(Object.values(cb).every((f) => f.mock.calls.length === 0)).toBe(true);
  });

  it("keeps frames off the pointer from the press until the drag ends, by any path", () => {
    const html = document.documentElement.classList;
    const ends: [string, () => void][] = [
      ["a drop", () => window.dispatchEvent(pointer("pointerup", 150, 100, { buttons: 0 }))],
      ["Esc", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
      ["a blur", () => window.dispatchEvent(new Event("blur"))],
      ["a lost pointer", () => window.dispatchEvent(pointer("pointercancel", 150, 100))],
    ];
    for (const [name, end] of ends) {
      liveDrag();
      expect(html.contains("dragging"), name).toBe(true);
      end();
      expect(html.contains("dragging"), name).toBe(false);
    }
    // A click carries it from the press, and drops it on release.
    beginTileDrag({ x: 100, y: 100, pointerId: 1 }, callbacks());
    expect(html.contains("dragging")).toBe(true);
    window.dispatchEvent(pointer("pointerup", 101, 100, { buttons: 0 }));
    expect(html.contains("dragging")).toBe(false);
    beginTileDrag({ x: 100, y: 100, pointerId: 1 }, callbacks()).cancel();
    expect(html.contains("dragging")).toBe(false);
  });

  it("ignores another pointer", () => {
    const cb = callbacks();
    beginTileDrag({ x: 100, y: 100, pointerId: 1 }, cb);
    window.dispatchEvent(pointer("pointermove", 200, 100, { pointerId: 2 }));
    expect(cb.onStart).not.toHaveBeenCalled();
  });

  const cancels: [string, () => void][] = [
    ["Esc", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
    ["window blur", () => window.dispatchEvent(new Event("blur"))],
    ["pointercancel", () => window.dispatchEvent(pointer("pointercancel", 120, 100))],
    // The button came up where the window never heard it (outside it, or under a frame).
    ["lost buttons", () => window.dispatchEvent(pointer("pointermove", 130, 100, { buttons: 0 }))],
    [
      "hidden window",
      () => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
        delete (document as { visibilityState?: unknown }).visibilityState;
      },
    ],
  ];

  it.each(cancels)("%s cancels the drag once and ends it: no drop follows", (_, cancel) => {
    const { cb, drag } = liveDrag();
    cancel();
    expect(cb.onCancel).toHaveBeenCalledTimes(1);
    expect(drag.live).toBe(false);
    window.dispatchEvent(pointer("pointermove", 200, 100));
    window.dispatchEvent(pointer("pointerup", 200, 100, { buttons: 0 }));
    expect(cb.onDrop).not.toHaveBeenCalled();
    expect(cb.onMove).not.toHaveBeenCalledWith({ x: 200, y: 100 });
    expect(cb.onCancel).toHaveBeenCalledTimes(1);
  });

  it("Esc during a drag belongs to the drag: no other handler hears it", () => {
    liveDrag();
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.removeEventListener("keydown", heard);
    expect(heard).not.toHaveBeenCalled();
  });

  it("an OS file drag entering the window ends a drag whose release was lost, and lights nothing", () => {
    const fileDrag = (types: string[]) => {
      const e = new Event("dragenter", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: { types } });
      return e;
    };
    const { cb } = liveDrag();
    // An in-app drag (no files) is not the OS's: the tile drag goes on.
    window.dispatchEvent(fileDrag(["text/plain"]));
    expect(cb.onCancel).not.toHaveBeenCalled();
    window.dispatchEvent(fileDrag(["Files"]));
    expect(cb.onCancel).toHaveBeenCalledTimes(1);
    expect(document.documentElement.classList.contains("dragging")).toBe(false);
    // Nothing follows: the file drag's moves start no tile drag.
    window.dispatchEvent(pointer("pointermove", 200, 200));
    expect(cb.onMove).not.toHaveBeenCalled();
    expect(cb.onDrop).not.toHaveBeenCalled();
  });

  it("cancel() is the one cancel path a caller uses, say for a tile closed mid-drag", () => {
    const { cb, drag } = liveDrag();
    drag.cancel();
    drag.cancel();
    expect(cb.onCancel).toHaveBeenCalledTimes(1);
  });

  it("cancel() before the threshold ends the press quietly", () => {
    const cb = callbacks();
    const drag = beginTileDrag({ x: 100, y: 100, pointerId: 1 }, cb);
    drag.cancel();
    window.dispatchEvent(pointer("pointermove", 200, 100));
    expect(cb.onStart).not.toHaveBeenCalled();
    expect(cb.onCancel).not.toHaveBeenCalled();
  });
});

describe("reorderGap and reorderIndex", () => {
  // Three tabs, 100 px each.
  const TABS = [
    { left: 0, right: 100 },
    { left: 100, right: 200 },
    { left: 200, right: 300 },
  ];

  it("the gap is before the first tab whose middle is past the pointer", () => {
    expect(reorderGap(10, TABS)).toBe(0);
    expect(reorderGap(49, TABS)).toBe(0);
    expect(reorderGap(51, TABS)).toBe(1);
    expect(reorderGap(160, TABS)).toBe(2);
    expect(reorderGap(290, TABS)).toBe(3);
  });

  it("turns a gap into the dragged tab's new place, null where it already sits", () => {
    // Tab 0 dropped in gap 2 (between tabs 1 and 2) lands at place 1.
    expect(reorderIndex(0, 2)).toBe(1);
    expect(reorderIndex(2, 0)).toBe(0);
    expect(reorderIndex(0, 3)).toBe(2);
    expect(reorderIndex(1, 1)).toBeNull();
    expect(reorderIndex(1, 2)).toBeNull();
  });
});
