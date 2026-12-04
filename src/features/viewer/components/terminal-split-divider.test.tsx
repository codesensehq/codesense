// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup as cleanupRender } from "@/test-utils";
import { useRef, useState } from "react";
import {
  MAIN_FLOOR_VAR,
  SLOT_FLOOR_VAR,
  SlotEdge,
  TERM_SPLIT_VAR,
  TerminalSplitDivider,
  mainFloorFor,
  slotFloorFor,
} from "./terminal-split-divider";
import { rightRange } from "@/features/shell/lib/right-width";

const { mockSetTerminalSplitRatio, getStoreState, saved } = vi.hoisted(() => {
  const setter = vi.fn();
  const saved = { ratio: 0.55 };
  return {
    mockSetTerminalSplitRatio: setter,
    saved,
    getStoreState: () => ({
      terminalSplitRatio: saved.ratio,
      setTerminalSplitRatio: setter,
    }),
  };
});

vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: Object.assign((selector: (s: unknown) => unknown) => selector(getStoreState()), {
    subscribe: () => () => {},
    getState: getStoreState,
  }),
}));

// Mount harness: a parent <div> whose height is locked to 1000px so the
// hook's getContainerSize returns a stable, predictable value. The same
// parent receives the TERM_SPLIT_VAR writes (since `leftColumnRef` is
// what the divider component points at).
function Harness() {
  const leftColumnRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={leftColumnRef} style={{ height: 1000 }}>
      <TerminalSplitDivider
        leftColumnRef={leftColumnRef}
        viewerRatio={0.55}
        collapsed={false}
        onToggle={() => {}}
      />
    </div>
  );
}

let rafQueue: Array<() => void> = [];

// Save originals so afterEach can restore the prototype to its pristine
// happy-dom state — otherwise a later test that asserts real layout
// sees these canned values across the worker.
const originalSetPointerCapture = Element.prototype.setPointerCapture;
const originalReleasePointerCapture = Element.prototype.releasePointerCapture;

beforeEach(() => {
  mockSetTerminalSplitRatio.mockReset();
  saved.ratio = 0.55;
  rafQueue = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafQueue.push(() => cb(performance.now()));
    return rafQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    rafQueue.pop();
  });
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    height: 1000,
    width: 500,
    top: 0,
    left: 0,
    right: 500,
    bottom: 1000,
    x: 0,
    y: 0,
    toJSON: () => "",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Element.prototype.setPointerCapture = originalSetPointerCapture;
  Element.prototype.releasePointerCapture = originalReleasePointerCapture;
  document.documentElement.classList.remove("dragging");
});

function flushFrame() {
  const pending = rafQueue;
  rafQueue = [];
  for (const cb of pending) cb();
}

describe("TerminalSplitDivider", () => {
  it("renders with the canonical test id and a JS-armed resize cursor", () => {
    render(<Harness />);
    const divider = screen.getByTestId("terminal-drag-handle");
    // SW-FX-74: the resize cursor is armed on a genuine pointer-enter and applied
    // inline (the window-wide cursor during a drag comes from the global body
    // `dragCursor`), not a CSS `:hover` class a stranded capture can re-assert.
    expect(divider.style.cursor).toBe("");
    fireEvent.pointerEnter(divider);
    expect(divider.style.cursor).toBe("row-resize");
    fireEvent.pointerLeave(divider);
    expect(divider.style.cursor).toBe("");
  });

  it("does NOT call setTerminalSplitRatio during pointermove", () => {
    render(<Harness />);
    const divider = screen.getByTestId("terminal-drag-handle");

    fireEvent.pointerDown(divider, { pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 520 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 540 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 600 });
    flushFrame();

    expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
  });

  it("calls setTerminalSplitRatio exactly once on pointerup with the clamped final ratio", () => {
    render(<Harness />);
    const divider = screen.getByTestId("terminal-drag-handle");

    // startRatio=0.55, drag DOWN 100px on a 1000px container, no invertDelta
    // → 0.55 + 100/1000 = 0.65. Stays under the 0.9 ratio maximum.
    fireEvent.pointerDown(divider, { pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 600 });
    fireEvent.pointerUp(divider, { pointerId: 1, clientY: 600 });

    expect(mockSetTerminalSplitRatio).toHaveBeenCalledTimes(1);
    expect(mockSetTerminalSplitRatio).toHaveBeenCalledWith(0.65);
  });

  it("drags from the pane's bounds when the saved split is the bottom slot's, past them", () => {
    // The slot's saved split: main 97% of the column. The pane reads it as its 0.9 bound.
    saved.ratio = 0.97;
    render(<Harness />);
    const divider = screen.getByTestId("terminal-drag-handle");
    fireEvent.pointerDown(divider, { pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 450 });
    fireEvent.pointerUp(divider, { pointerId: 1, clientY: 450 });
    expect(mockSetTerminalSplitRatio).toHaveBeenCalledWith(0.85);
  });

  it("zero-movement pointerup does not call setTerminalSplitRatio", () => {
    render(<Harness />);
    const divider = screen.getByTestId("terminal-drag-handle");

    fireEvent.pointerDown(divider, { pointerId: 1, clientY: 500 });
    fireEvent.pointerUp(divider, { pointerId: 1, clientY: 500 });

    expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
  });

  it("adds and removes the global `.dragging` class around the drag", () => {
    render(<Harness />);
    const divider = screen.getByTestId("terminal-drag-handle");

    expect(document.documentElement.classList.contains("dragging")).toBe(false);

    // SW-FX-8: onDragStart (and the `.dragging` class) is deferred until
    // movement crosses the tap threshold — a bare pointer-down is a
    // potential tap, so the class must NOT appear yet.
    fireEvent.pointerDown(divider, { pointerId: 1, clientY: 500 });
    expect(document.documentElement.classList.contains("dragging")).toBe(false);

    // Crossing the threshold starts the drag → class appears.
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 540 });
    expect(document.documentElement.classList.contains("dragging")).toBe(true);

    fireEvent.pointerUp(divider, { pointerId: 1, clientY: 540 });
    expect(document.documentElement.classList.contains("dragging")).toBe(false);
  });

  it("measures the split without the workspace bar below it, so the divider tracks the pointer", () => {
    function WithBar() {
      const leftColumnRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={leftColumnRef}>
          <TerminalSplitDivider
            leftColumnRef={leftColumnRef}
            viewerRatio={0.55}
            collapsed={false}
            onToggle={() => {}}
          />
          <div data-workspace-bar="" />
        </div>
      );
    }
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const height = this.hasAttribute("data-workspace-bar") ? 200 : 1000;
      return {
        height,
        width: 500,
        top: 0,
        left: 0,
        right: 500,
        bottom: height,
        x: 0,
        y: 0,
      } as DOMRect;
    });
    render(<WithBar />);
    const divider = screen.getByTestId("terminal-drag-handle");
    // The viewer + terminal share 1000 − 200 = 800px: 100px down → 0.55 + 100/800.
    fireEvent.pointerDown(divider, { pointerId: 1, clientY: 500 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 600 });
    fireEvent.pointerUp(divider, { pointerId: 1, clientY: 600 });
    expect(mockSetTerminalSplitRatio).toHaveBeenCalledWith(0.675);
  });

  describe("keyboard + a11y (same handle as every pane divider)", () => {
    it("is a horizontal window splitter carrying the terminal's share", () => {
      render(<Harness />);
      const divider = screen.getByRole("separator", { name: "Resize terminal" });
      expect(divider).toHaveAttribute("aria-orientation", "horizontal");
      // viewer ratio 0.55 → the terminal holds 45%.
      expect(divider).toHaveAttribute("aria-valuenow", "45");
      expect(divider).toHaveAttribute("aria-valuemin", "10");
      expect(divider).toHaveAttribute("aria-valuemax", "90");
      expect(divider).toHaveAttribute("aria-valuetext", "Terminal 45% of the column");
    });

    it("ArrowUp grows the terminal, ArrowDown shrinks it, Home/End jump to the ends", () => {
      render(<Harness />);
      const divider = screen.getByRole("separator", { name: "Resize terminal" });
      fireEvent.keyDown(divider, { key: "ArrowUp" });
      expect(mockSetTerminalSplitRatio).toHaveBeenLastCalledWith(0.53);
      fireEvent.keyDown(divider, { key: "ArrowDown", shiftKey: true });
      expect(mockSetTerminalSplitRatio).toHaveBeenLastCalledWith(0.65);
      fireEvent.keyDown(divider, { key: "Home" });
      expect(mockSetTerminalSplitRatio).toHaveBeenLastCalledWith(0.9);
      fireEvent.keyDown(divider, { key: "End" });
      expect(mockSetTerminalSplitRatio).toHaveBeenLastCalledWith(0.1);
    });
  });

  describe("drag past the floor collapses the CLI", () => {
    function CollapsibleHarness({ onToggle }: { onToggle: () => void }) {
      const leftColumnRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={leftColumnRef} data-testid="column">
          <TerminalSplitDivider
            leftColumnRef={leftColumnRef}
            viewerRatio={0.55}
            collapsed={false}
            onToggle={onToggle}
          />
        </div>
      );
    }

    it("previews the collapse while dragged closed and collapses on release, keeping the saved height", () => {
      const onToggle = vi.fn();
      render(<CollapsibleHarness onToggle={onToggle} />);
      const divider = screen.getByTestId("terminal-drag-handle");
      // Terminal starts at 450px of 1000; 420px down leaves 30px — under the snap point.
      fireEvent.pointerDown(divider, { pointerId: 1, clientY: 550 });
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 970 });
      flushFrame();
      // The preview IS the closed state: the viewer takes the whole column.
      expect(screen.getByTestId("column").style.getPropertyValue("--cs-term-split")).toBe("1");
      fireEvent.pointerUp(divider, { pointerId: 1, clientY: 970 });
      expect(onToggle).toHaveBeenCalledTimes(1);
      // The last height is kept, so reopening restores it.
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
    });

    it("stops at the ratio limit without collapsing when not dragged past the snap point", () => {
      const onToggle = vi.fn();
      render(<CollapsibleHarness onToggle={onToggle} />);
      const divider = screen.getByTestId("terminal-drag-handle");
      // 390px down leaves 60px: below the 80px floor but above the snap point.
      fireEvent.pointerDown(divider, { pointerId: 1, clientY: 550 });
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 940 });
      fireEvent.pointerUp(divider, { pointerId: 1, clientY: 940 });
      expect(onToggle).not.toHaveBeenCalled();
      expect(mockSetTerminalSplitRatio).toHaveBeenCalledWith(0.9);
    });
  });

  describe("review hardening", () => {
    function Column({ height, onToggle = () => {} }: { height: number; onToggle?: () => void }) {
      const leftColumnRef = useRef<HTMLDivElement>(null);
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        height,
        width: 500,
        top: 0,
        left: 0,
        right: 500,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => "",
      });
      return (
        <div ref={leftColumnRef} data-testid="column">
          <TerminalSplitDivider
            leftColumnRef={leftColumnRef}
            viewerRatio={0.55}
            collapsed={false}
            onToggle={onToggle}
          />
        </div>
      );
    }

    it("an aborted drag (pointercancel) in the snap zone neither collapses nor saves", () => {
      const onToggle = vi.fn();
      render(<Column height={1000} onToggle={onToggle} />);
      const divider = screen.getByTestId("terminal-drag-handle");
      fireEvent.pointerDown(divider, { pointerId: 1, clientY: 550 });
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 970 });
      fireEvent.pointerCancel(divider, { pointerId: 1, clientY: 970 });
      expect(onToggle).not.toHaveBeenCalled();
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
    });

    it("keyboard keeps the 80px floor on a short column", () => {
      render(<Column height={300} />);
      const divider = screen.getByRole("separator", { name: "Resize terminal" });
      // End asks for a 90% terminal; the viewer keeps 80 of 300px.
      fireEvent.keyDown(divider, { key: "End" });
      const [ratio] = mockSetTerminalSplitRatio.mock.lastCall!;
      expect(ratio).toBeCloseTo(80 / 300, 4);
    });

    it("keyboard leaves a column too short for both floors alone", () => {
      render(<Column height={150} />);
      const divider = screen.getByRole("separator", { name: "Resize terminal" });
      fireEvent.keyDown(divider, { key: "ArrowUp" });
      fireEvent.keyDown(divider, { key: "Home" });
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
    });

    it("a terminal already under the snap point is not collapsed by a drag that grows it", () => {
      const onToggle = vi.fn();
      // 0.55 of a 60px column leaves the terminal 27px — already in the snap zone.
      render(<Column height={60} onToggle={onToggle} />);
      const divider = screen.getByTestId("terminal-drag-handle");
      fireEvent.pointerDown(divider, { pointerId: 1, clientY: 33 });
      // 5px up: still under the snap point, but growing — never a collapse.
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 28 });
      fireEvent.pointerUp(divider, { pointerId: 1, clientY: 28 });
      expect(onToggle).not.toHaveBeenCalled();
    });
  });

  describe("snap-closed release", () => {
    function Stateful({ onToggle }: { onToggle: () => void }) {
      const leftColumnRef = useRef<HTMLDivElement>(null);
      const [collapsed, setCollapsed] = useState(false);
      return (
        <div ref={leftColumnRef}>
          <TerminalSplitDivider
            leftColumnRef={leftColumnRef}
            viewerRatio={0.55}
            collapsed={collapsed}
            onToggle={() => {
              onToggle();
              setCollapsed((c) => !c);
            }}
          />
        </div>
      );
    }

    it("the browser's trailing click after a snap-closed release leaves the CLI collapsed", () => {
      const onToggle = vi.fn();
      render(<Stateful onToggle={onToggle} />);
      const divider = screen.getByTestId("terminal-drag-handle");
      fireEvent.pointerDown(divider, { pointerId: 1, clientY: 550 });
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 970 });
      fireEvent.pointerUp(divider, { pointerId: 1, clientY: 970 });
      fireEvent.click(divider);
      expect(onToggle).toHaveBeenCalledTimes(1);
      expect(divider).toHaveAttribute("aria-expanded", "false");
    });

    it("says 'Release to close' only while the drag is in the snap zone", () => {
      render(<Stateful onToggle={vi.fn()} />);
      const divider = screen.getByTestId("terminal-drag-handle");
      fireEvent.pointerDown(divider, { pointerId: 1, clientY: 550 });
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 700 });
      act(() => flushFrame());
      expect(screen.queryByText(/release to close/i)).toBeNull();
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 970 });
      act(() => flushFrame());
      expect(screen.getByRole("status")).toHaveTextContent(/release to close/i);
      // Back out of the zone: the hint goes.
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 700 });
      act(() => flushFrame());
      expect(screen.queryByText(/release to close/i)).toBeNull();
      fireEvent.pointerUp(divider, { pointerId: 1, clientY: 700 });
    });
  });
});

describe("the bottom slot's top edge", () => {
  interface SlotProps {
    viewerRatio?: number;
    collapsed?: boolean;
    onToggle?: () => void;
  }
  function Slot({ viewerRatio = 0.55, ...toggle }: SlotProps) {
    const leftColumnRef = useRef<HTMLDivElement>(null);
    return (
      <div ref={leftColumnRef} data-testid="column">
        <SlotEdge
          containerRef={leftColumnRef}
          axis="vertical"
          place="bottom"
          mainRatio={viewerRatio}
          setMainRatio={mockSetTerminalSplitRatio}
          dragVar={TERM_SPLIT_VAR}
          {...toggle}
        />
      </div>
    );
  }
  /** The bottom slot as the workbench draws it: collapsible, and hidden once toggled. */
  function Collapsible({ onToggle }: { onToggle: () => void }) {
    const [collapsed, setCollapsed] = useState(false);
    return (
      <Slot
        collapsed={collapsed}
        onToggle={() => {
          onToggle();
          setCollapsed((c) => !c);
        }}
      />
    );
  }
  const edge = () => screen.getByRole("separator", { name: "Resize bottom" });
  const lastRatio = () => mockSetTerminalSplitRatio.mock.lastCall?.[0];
  const column = () => screen.getByTestId("column");
  const columnOf = (height: number) =>
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height,
      width: 500,
      top: 0,
      left: 0,
      right: 500,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => "",
    });
  /** Drags the edge from 550 to `to` and leaves the pointer down. */
  const dragTo = (to: number) => {
    const handle = screen.getByTestId("terminal-drag-handle");
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 550 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: to });
    act(() => flushFrame());
    return handle;
  };

  beforeEach(() => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
  });

  it("is a separator sized in pixels, with a grip, between the slot's 160px floor and main's 80px", () => {
    render(<Slot />);
    // 0.55 of the 1000px column is main's; the slot holds 450px.
    expect(edge()).toHaveAttribute("aria-valuenow", "450");
    expect(edge()).toHaveAttribute("aria-valuemin", "160");
    expect(edge()).toHaveAttribute("aria-valuemax", "920");
    expect(edge()).toHaveAttribute("aria-valuetext", "Bottom 450 pixels");
    expect(edge()).not.toHaveAttribute("aria-expanded");
    expect(edge().querySelector("[data-slot-grip]")).not.toBeNull();
  });

  it("the band is 8px: 4 above the line and 3 below", () => {
    render(<Slot />);
    expect(edge().style.paddingTop).toBe("4px");
    expect(edge().style.paddingBottom).toBe("3px");
    expect(edge().style.height).toBe("1px");
  });

  it("↑/↓ move 16px (Shift 64), Page Up/Down a quarter of the window, Home the slot's floor, End main's", () => {
    render(<Slot />);
    fireEvent.keyDown(edge(), { key: "ArrowUp" });
    expect(lastRatio()).toBe(0.534);
    fireEvent.keyDown(edge(), { key: "ArrowDown", shiftKey: true });
    expect(lastRatio()).toBe(0.614);
    fireEvent.keyDown(edge(), { key: "PageUp" });
    expect(lastRatio()).toBe(0.35);
    fireEvent.keyDown(edge(), { key: "PageDown" });
    expect(lastRatio()).toBe(0.75);
    fireEvent.keyDown(edge(), { key: "Home" });
    expect(lastRatio()).toBe(0.84);
    fireEvent.keyDown(edge(), { key: "End" });
    expect(lastRatio()).toBe(0.08);
  });

  describe("with no toggle (a side slot's edge), it only resizes", () => {
    it("nothing collapses it: no click, Enter or Space toggle", () => {
      render(<Slot />);
      fireEvent.click(edge());
      fireEvent.keyDown(edge(), { key: "Enter" });
      fireEvent.keyDown(edge(), { key: " " });
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
      expect(edge()).not.toHaveAttribute("role", "button");
      expect(screen.getByText(/drag to resize/i, { selector: ".sr-only" })).not.toHaveTextContent(
        /collapse/i,
      );
    });

    it("a drag down stops at the slot's 160px floor, with no snap-closed, written once on release", () => {
      render(<Slot />);
      // 420px down would leave the slot 30px.
      const handle = dragTo(970);
      expect(column().style.getPropertyValue("--cs-term-split")).toBe("0.84");
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
      expect(screen.queryByText(/release to/i)).toBeNull();
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 970 });
      expect(mockSetTerminalSplitRatio).toHaveBeenCalledTimes(1);
      expect(lastRatio()).toBe(0.84);
    });
  });

  describe("with a toggle (the bottom slot), it collapses as the pane's border did", () => {
    it("a click, Enter or Space collapses it, and its tip says so with the shortcut", () => {
      const onToggle = vi.fn();
      render(<Slot onToggle={onToggle} />);
      fireEvent.click(edge());
      expect(onToggle).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(edge(), { key: "Enter" });
      fireEvent.keyDown(edge(), { key: " " });
      expect(onToggle).toHaveBeenCalledTimes(3);
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
      expect(
        screen.getByText(/click to collapse · drag to resize/i, { selector: ".sr-only" }),
      ).toHaveTextContent(/Enter collapses/);
    });

    it("collapsed, it is a button that opens the slot again", () => {
      const onToggle = vi.fn();
      render(<Slot collapsed onToggle={onToggle} />);
      const kept = screen.getByRole("button", { name: /^Expand bottom slot/ });
      expect(kept).toHaveAttribute("aria-expanded", "false");
      fireEvent.keyDown(kept, { key: "Enter" });
      fireEvent.click(kept);
      expect(onToggle).toHaveBeenCalledTimes(2);
    });

    it("a drag under 40px previews it collapsed with 'Release to collapse', and the release collapses it, keeping the saved height", () => {
      const onToggle = vi.fn();
      render(<Slot onToggle={onToggle} />);
      const handle = dragTo(970);
      // Main takes the whole column, and the slot's floor gives way so the preview shows it.
      expect(column().style.getPropertyValue("--cs-term-split")).toBe("1");
      expect(column().style.getPropertyValue(SLOT_FLOOR_VAR)).toBe("0px");
      expect(screen.getByRole("status")).toHaveTextContent("Release to collapse");
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 970 });
      expect(onToggle).toHaveBeenCalledTimes(1);
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
      expect(column().style.getPropertyValue(SLOT_FLOOR_VAR)).toBe("160px");
    });

    it("between the snap point and its floor it holds at 160px, with no hint", () => {
      const onToggle = vi.fn();
      render(<Slot onToggle={onToggle} />);
      // The slot would be 100px: over the snap point, under the floor.
      const handle = dragTo(900);
      expect(column().style.getPropertyValue("--cs-term-split")).toBe("0.84");
      expect(screen.getByRole("status")).toHaveTextContent("");
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 900 });
      expect(onToggle).not.toHaveBeenCalled();
      expect(lastRatio()).toBe(0.84);
    });

    it("an aborted drag (pointercancel) in the snap zone neither collapses nor saves", () => {
      const onToggle = vi.fn();
      render(<Slot onToggle={onToggle} />);
      const handle = dragTo(970);
      fireEvent.pointerCancel(handle, { pointerId: 1, clientY: 970 });
      expect(onToggle).not.toHaveBeenCalled();
      expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
      expect(column().style.getPropertyValue("--cs-term-split")).toBe("");
      expect(screen.getByRole("status")).toHaveTextContent("");
    });

    it("the browser's trailing click after a snap-closed release leaves it collapsed", () => {
      const onToggle = vi.fn();
      render(<Collapsible onToggle={onToggle} />);
      const handle = dragTo(970);
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 970 });
      fireEvent.click(screen.getByTestId("terminal-drag-handle"));
      expect(onToggle).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("terminal-drag-handle")).toHaveAttribute("aria-expanded", "false");
    });

    it("a slot already under the snap point is not collapsed by a drag", () => {
      // 70px: main's floor 34px, the slot's 35px, under the 40px snap point.
      columnOf(70);
      const onToggle = vi.fn();
      render(<Slot viewerRatio={0.5} onToggle={onToggle} />);
      const handle = screen.getByTestId("terminal-drag-handle");
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 35 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 60 });
      act(() => flushFrame());
      expect(screen.getByRole("status")).toHaveTextContent("");
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 60 });
      expect(onToggle).not.toHaveBeenCalled();
    });
  });

  it("a drag up stops where main keeps its 80px", () => {
    render(<Slot onToggle={() => {}} />);
    const handle = dragTo(20);
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 20 });
    expect(lastRatio()).toBe(0.08);
  });

  it("from a slot collapsed to its floor (ratio 1), a drag up starts at 1 − floor, not 1", () => {
    render(<Slot viewerRatio={1} />);
    const handle = screen.getByTestId("terminal-drag-handle");
    // 100px up from the floor's 0.84: 0.74. From 1 it would be 0.9, still clamped to 0.84.
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 840 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 740 });
    act(() => flushFrame());
    expect(column().style.getPropertyValue("--cs-term-split")).toBe("0.74");
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 740 });
    expect(lastRatio()).toBe(0.74);
  });

  it("a saved ratio under either floor reads at the floor", () => {
    render(<Slot viewerRatio={0.95} />);
    expect(edge()).toHaveAttribute("aria-valuenow", "160");
    cleanupRender();
    render(<Slot viewerRatio={0.02} />);
    expect(edge()).toHaveAttribute("aria-valuenow", "920");
  });

  it("a window too short for both floors leaves the keys and a drag nothing to move", () => {
    columnOf(230);
    render(<Slot onToggle={() => {}} />);
    fireEvent.keyDown(edge(), { key: "ArrowUp" });
    fireEvent.keyDown(edge(), { key: "End" });
    const handle = screen.getByTestId("terminal-drag-handle");
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 90 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 90 });
    expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
  });

  it("sets both floors on its column when the column holds both", () => {
    render(<Slot />);
    expect(column().style.getPropertyValue(SLOT_FLOOR_VAR)).toBe("160px");
    expect(column().style.getPropertyValue(MAIN_FLOOR_VAR)).toBe("80px");
  });

  it("in a column too short for both floors, main keeps min(80, half) and the slot the rest, so both fit", () => {
    columnOf(201);
    render(<Slot viewerRatio={0.95} />);
    // Main 80px, the slot 120px, and the edge's 1px line: 201px, nothing over the column.
    expect(column().style.getPropertyValue(MAIN_FLOOR_VAR)).toBe("80px");
    expect(column().style.getPropertyValue(SLOT_FLOOR_VAR)).toBe("120px");
    expect(edge()).toHaveAttribute("aria-valuemin", "120");
    expect(edge()).toHaveAttribute("aria-valuemax", "121");
    expect(edge()).toHaveAttribute("aria-valuenow", "120");
  });

  it("the floors it unmounts with leave the column", () => {
    const view = render(<Slot />);
    const col = column();
    view.unmount();
    expect(col.style.getPropertyValue(SLOT_FLOOR_VAR)).toBe("");
    expect(col.style.getPropertyValue(MAIN_FLOOR_VAR)).toBe("");
  });
});

describe("the right slot's left edge (horizontal, with the right width's range)", () => {
  function Right({
    mainRatio = 0.7,
    collapsed = false,
  }: {
    mainRatio?: number;
    collapsed?: boolean;
  }) {
    const rowRef = useRef<HTMLDivElement>(null);
    return (
      <div ref={rowRef} data-testid="row">
        <SlotEdge
          containerRef={rowRef}
          axis="horizontal"
          place="right"
          mainRatio={mainRatio}
          setMainRatio={mockSetTerminalSplitRatio}
          dragVar="--cs-right-split"
          collapsed={collapsed}
          // Only to reopen, as the workbench passes it: open, the edge only resizes.
          onToggle={collapsed ? () => {} : undefined}
          range={(row) => rightRange(row, 100)}
          format={(px, row) => `${px} px, ${Math.round((px / row) * 100)}%`}
          hiddenName="right area"
          data-testid="right-slot-edge"
        />
      </div>
    );
  }
  const edge = () => screen.getByRole("separator", { name: "Resize right" });
  const lastRatio = () => mockSetTerminalSplitRatio.mock.lastCall?.[0];

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height: 800,
      width: 1200,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => "",
    });
  });

  it("reads the right width in px and percent, between 240 and the row less nav and main's 320", () => {
    render(<Right />);
    expect(edge()).toHaveAttribute("aria-valuenow", "360");
    expect(edge()).toHaveAttribute("aria-valuemin", "240");
    expect(edge()).toHaveAttribute("aria-valuemax", "780");
    expect(edge()).toHaveAttribute("aria-valuetext", "360 px, 30%");
  });

  it("sets no slot floor on its row", () => {
    render(<Right />);
    expect(screen.getByTestId("row").style.getPropertyValue(SLOT_FLOOR_VAR)).toBe("");
  });

  it("a drag left stops at main's keep, a drag right at right's 240, each written once", () => {
    render(<Right />);
    const handle = screen.getByTestId("right-slot-edge");
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 840 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10 });
    act(() => flushFrame());
    expect(screen.getByTestId("row").style.getPropertyValue("--cs-right-split")).toBe("0.35");
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 10 });
    expect(mockSetTerminalSplitRatio).toHaveBeenCalledTimes(1);
    expect(lastRatio()).toBe(0.35);
    fireEvent.pointerDown(handle, { pointerId: 2, clientX: 840 });
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 1190 });
    fireEvent.pointerUp(handle, { pointerId: 2, clientX: 1190 });
    expect(lastRatio()).toBe(0.8);
  });

  it("Home and End go to the range's ends", () => {
    render(<Right />);
    fireEvent.keyDown(edge(), { key: "Home" });
    fireEvent.keyDown(edge(), { key: "End" });
    expect(mockSetTerminalSplitRatio.mock.calls.map((c) => c[0]).sort()).toEqual([0.35, 0.8]);
  });

  it("in a row with no size (hidden, mid-layout) a key or a drag writes no ratio", () => {
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({
      height: 0,
      width: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => "",
    });
    render(<Right />);
    fireEvent.keyDown(edge(), { key: "Home" });
    const handle = screen.getByTestId("right-slot-edge");
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 0 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 10 });
    expect(mockSetTerminalSplitRatio).not.toHaveBeenCalled();
  });

  it("hidden, it is the way back: a button named for the right area", () => {
    render(<Right collapsed />);
    expect(screen.getByRole("button", { name: /^Expand right area/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

describe("the slot edge's floors", () => {
  it("main's is 80px in a column that holds both, else half less the line", () => {
    expect(mainFloorFor(1000)).toBe(80);
    expect(mainFloorFor(161)).toBe(80);
    expect(mainFloorFor(160)).toBe(79);
    expect(mainFloorFor(100)).toBe(49);
    expect(mainFloorFor(1)).toBe(0);
    expect(mainFloorFor(0)).toBe(0);
  });

  it("the slot's is 160px in a column that holds both, else what main's floor and the line leave", () => {
    expect(slotFloorFor(1000)).toBe(160);
    expect(slotFloorFor(241)).toBe(160);
    expect(slotFloorFor(240)).toBe(159);
    expect(slotFloorFor(201)).toBe(120);
    expect(slotFloorFor(100)).toBe(50);
    expect(slotFloorFor(0)).toBe(0);
    for (const h of [0, 1, 57, 100, 200, 239, 240, 241, 900])
      expect(slotFloorFor(h) + mainFloorFor(h) + 1, String(h)).toBeLessThanOrEqual(Math.max(1, h));
  });
});
