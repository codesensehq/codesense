// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { OwningScopeProvider, warmScopes } from "@/shared/lib/warm-scopes";
import { reconcileSizes, TILE_DRAGGING_ATTR, TileGroup } from "./tile-group";

// SW-EW-3 Task 2: the reusable tiling primitive. We test MY composition
// (N panels, reconciled sizes) by mocking the react-resizable-panels wrapper
// down to plain divs — the library's drag/ResizeObserver internals aren't
// available under happy-dom and aren't ours to test.
const resizeProbe = vi.hoisted(() => ({
  changed: null as ((layout: Record<string, number>) => void) | null,
  live: null as ((layout: Record<string, number>) => void) | null,
  targetMin: null as { fine: number; coarse: number } | null,
  // The group a test hands the component, for the double-click's even-out.
  group: null as {
    getLayout: () => Record<string, number>;
    setLayout: (layout: Record<string, number>) => Record<string, number>;
  } | null,
}));
vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({
    children,
    orientation,
    onLayoutChanged,
    onLayoutChange,
    resizeTargetMinimumSize,
    defaultLayout,
    onPointerDownCapture,
    onKeyDownCapture,
    groupRef,
  }: any) => {
    if (groupRef && resizeProbe.group) groupRef.current = resizeProbe.group;
    resizeProbe.changed = onLayoutChanged;
    resizeProbe.live = onLayoutChange ?? null;
    resizeProbe.targetMin = resizeTargetMinimumSize ?? null;
    return (
      <div
        onPointerDownCapture={onPointerDownCapture}
        onKeyDownCapture={onKeyDownCapture}
        data-testid="panel-group"
        data-direction={orientation}
        data-onlayout={!!onLayoutChanged}
        data-default-layout={JSON.stringify(defaultLayout)}
      >
        {children}
      </div>
    );
  },
  // Forward ...rest so the test sees `data-zoom` (the real lib spreads unknown
  // props onto the OUTER [data-panel] div). Drop `minSize` to avoid a DOM-attr
  // warning on the mock div.
  ResizablePanel: ({ children, id, className, minSize, ...rest }: any) => (
    <div data-testid={`panel-${id}`} data-min-size={minSize} className={className} {...rest}>
      {children}
    </div>
  ),
  // Forward what a handle is given (its own attributes, handlers and children), as the real
  // separator does; `withHandle` only picks the grip.
  ResizableHandle: ({ className, withHandle, children, elementRef, ...rest }: any) => (
    <div
      ref={elementRef}
      data-testid="handle"
      data-separator=""
      data-with-handle={withHandle ? "" : undefined}
      className={className}
      {...rest}
    >
      {children}
    </div>
  ),
}));

describe("reconcileSizes (R-3 — no stale/desynced sizes)", () => {
  it("even-splits when no persisted sizes", () => {
    expect(reconcileSizes([], 2)).toEqual([50, 50]);
    expect(reconcileSizes([], 4)).toEqual([25, 25, 25, 25]);
  });

  it("even-splits when persisted length != tile count (add/remove)", () => {
    // had 2 tiles persisted, now 3 → discard stale, even-split
    expect(reconcileSizes([60, 40], 3)).toEqual([100 / 3, 100 / 3, 100 / 3]);
    // had 3, now 2 (removed middle) → even-split, never a gap
    expect(reconcileSizes([33, 33, 34], 2)).toEqual([50, 50]);
  });

  it("normalizes persisted sizes to sum 100 when length matches", () => {
    expect(reconcileSizes([30, 30], 2)).toEqual([50, 50]);
    const r = reconcileSizes([60, 40], 2);
    expect(r[0]).toBeCloseTo(60);
    expect(r[1]).toBeCloseTo(40);
    expect(r[0] + r[1]).toBeCloseTo(100);
  });

  it("returns [] for zero tiles (no empty cell)", () => {
    expect(reconcileSizes([50, 50], 0)).toEqual([]);
  });
});

describe("TileGroup", () => {
  const tiles = [{ key: "ws-a" }, { key: "ws-b" }, { key: "ws-c" }];

  it("renders one panel per tile, the group seeded with the reconciled sizes", () => {
    render(
      <TileGroup
        tiles={tiles}
        direction="row"
        sizes={[]}
        onSizesCommit={vi.fn()}
        renderTile={(t) => <span>{t.key}</span>}
      />,
    );
    const third = 100 / 3;
    expect(
      JSON.parse(screen.getByTestId("panel-group").getAttribute("data-default-layout")!),
    ).toEqual({ "ws-a": third, "ws-b": third, "ws-c": third });
    // A percent floor is a "%" string (react-resizable-panels reads a bare number
    // as PIXELS); a pixel floor is a bare number.
    expect(screen.getByTestId("panel-ws-a")).toHaveAttribute("data-min-size", "10%");
    expect(screen.getByTestId("panel-ws-b")).toBeInTheDocument();
    expect(screen.getByTestId("panel-ws-c")).toBeInTheDocument();
    // N-1 handles between N tiles
    expect(screen.getAllByTestId("handle")).toHaveLength(2);
  });

  it("a pixel floor replaces the percent one", () => {
    render(
      <TileGroup
        tiles={tiles}
        direction="row"
        sizes={[]}
        onSizesCommit={vi.fn()}
        minSizePx={220}
        renderTile={(t) => <span>{t.key}</span>}
      />,
    );
    expect(screen.getByTestId("panel-ws-c")).toHaveAttribute("data-min-size", "220");
  });

  it("threads direction to the panel group", () => {
    render(
      <TileGroup
        tiles={tiles}
        direction="column"
        sizes={[]}
        onSizesCommit={vi.fn()}
        renderTile={(t) => <span>{t.key}</span>}
      />,
    );
    // public "column" maps to react-resizable-panels' "vertical" axis
    expect(screen.getByTestId("panel-group")).toHaveAttribute("data-direction", "vertical");
  });

  it("renders nothing-but-empty for zero tiles (no dead cell)", () => {
    render(
      <TileGroup
        tiles={[] as { key: string }[]}
        direction="row"
        sizes={[]}
        onSizesCommit={vi.fn()}
        renderTile={(t) => <span>{t.key}</span>}
      />,
    );
    expect(screen.queryAllByTestId("handle")).toHaveLength(0);
  });
});

describe("TileGroup — zoom (CSS promotion, never remount)", () => {
  const tiles = [{ key: "ws-a" }, { key: "ws-b" }, { key: "ws-c" }];

  it("does NOT remount tiles across a zoom toggle — DOM node identity persists (R-1/R-6)", () => {
    // The load-bearing no-remount guard: a real remount would tear down the
    // xterm/PTY and lose scrollback. We can't boot a real terminal headless, but
    // we CAN assert the structural invariant that makes a remount impossible —
    // React preserves the SAME DOM nodes across the zoom toggle (same component
    // tree + stable keys). If a future refactor swapped to a conditional single-
    // tile render (unmount siblings + remount the survivor), these identities
    // would change and this test fails.
    const renderTile = (t: { key: string }) => (
      <span data-testid={`content-${t.key}`}>{t.key}</span>
    );
    const props = {
      tiles,
      direction: "row" as const,
      sizes: [],
      onSizesCommit: vi.fn(),
      renderTile,
    };
    const { rerender } = render(<TileGroup {...props} zoomedKey={null} />);
    const zoomedBefore = screen.getByTestId("content-ws-b");
    const siblingBefore = screen.getByTestId("content-ws-a");

    rerender(<TileGroup {...props} zoomedKey="ws-b" />); // zoom ON
    expect(screen.getByTestId("content-ws-b")).toBe(zoomedBefore);
    expect(screen.getByTestId("content-ws-a")).toBe(siblingBefore); // sibling kept mounted

    rerender(<TileGroup {...props} zoomedKey={null} />); // zoom OFF
    expect(screen.getByTestId("content-ws-b")).toBe(zoomedBefore);
    expect(screen.getByTestId("content-ws-a")).toBe(siblingBefore);
  });

  it("promotes the zoomed panel (data-zoom=active), collapses siblings + hides handles, keeps ALL mounted", () => {
    render(
      <TileGroup
        tiles={tiles}
        direction="row"
        sizes={[]}
        onSizesCommit={vi.fn()}
        zoomedKey="ws-b"
        renderTile={(t) => <span data-testid={`content-${t.key}`}>{t.key}</span>}
      />,
    );
    // Zoom is driven by `data-zoom` on the OUTER [data-panel] div (the element
    // that owns flex sizing) — NOT className (which the lib puts on the inner
    // content div). The CSS rules promote active → flex:1 / collapsed →
    // display:none. Every panel + its content stays in the DOM (no unmount → no
    // PTY/scrollback loss, R-1).
    expect(screen.getByTestId("panel-ws-b").getAttribute("data-zoom")).toBe("active");
    expect(screen.getByTestId("panel-ws-a").getAttribute("data-zoom")).toBe("collapsed");
    expect(screen.getByTestId("panel-ws-c").getAttribute("data-zoom")).toBe("collapsed");
    expect(screen.getByTestId("content-ws-a")).toBeInTheDocument();
    expect(screen.getByTestId("content-ws-b")).toBeInTheDocument();
    expect(screen.getByTestId("content-ws-c")).toBeInTheDocument();
    // Handles hidden while zoomed (no resizing a single full-region tile).
    screen.getAllByTestId("handle").forEach((h) => expect(h.className).toContain("hidden"));
  });

  it("ignores a stale zoomedKey not in the live tile set (R-5)", () => {
    render(
      <TileGroup
        tiles={tiles}
        direction="row"
        sizes={[]}
        onSizesCommit={vi.fn()}
        zoomedKey="ghost-ws"
        renderTile={(t) => <span>{t.key}</span>}
      />,
    );
    // No promotion, nothing collapsed — falls back to the normal split.
    expect(screen.getByTestId("panel-ws-a").getAttribute("data-zoom")).toBeNull();
    expect(screen.getByTestId("panel-ws-b").getAttribute("data-zoom")).toBeNull();
  });

  it("no zoom classes when zoomedKey is null", () => {
    render(
      <TileGroup
        tiles={tiles}
        direction="row"
        sizes={[]}
        onSizesCommit={vi.fn()}
        zoomedKey={null}
        renderTile={(t) => <span>{t.key}</span>}
      />,
    );
    expect(screen.getByTestId("panel-ws-a").getAttribute("data-zoom")).toBeNull();
    screen
      .getAllByTestId("handle")
      .forEach((h) => expect(h.className ?? "").not.toContain("hidden"));
  });
});

it("cancels an in-flight resize when the persistent mosaic changes teams, even with the same panel IDs", () => {
  const commitA = vi.fn();
  const commitB = vi.fn();
  const props = {
    tiles: [{ key: "same-a" }, { key: "same-b" }],
    direction: "row" as const,
    renderTile: (tile: { key: string }) => <span data-testid={`live-${tile.key}`}>{tile.key}</span>,
  };
  const { rerender } = render(
    <TileGroup {...props} resizeIdentity="acme:alpha" sizes={[50, 50]} onSizesCommit={commitA} />,
  );
  const tile = screen.getByTestId("live-same-a");
  fireEvent.pointerDown(screen.getByTestId("panel-group"));
  rerender(
    <TileGroup {...props} resizeIdentity="acme:beta" sizes={[30, 70]} onSizesCommit={commitB} />,
  );
  act(() => resizeProbe.changed?.({ "same-a": 60, "same-b": 40 }));
  expect(commitA).not.toHaveBeenCalled();
  expect(commitB).not.toHaveBeenCalled();
  expect(screen.getByTestId("live-same-a")).toBe(tile);
  fireEvent.pointerDown(screen.getByTestId("panel-group"));
  act(() => resizeProbe.changed?.({ "same-a": 40, "same-b": 60 }));
  expect(commitB).toHaveBeenCalledWith([40, 60], "release");
});

describe("a rail and a floor-clamped tile", () => {
  const props = {
    direction: "row" as const,
    renderTile: (tile: { key: string }) => <span data-testid={`live-${tile.key}`}>{tile.key}</span>,
  };
  const abc = [{ key: "a" }, { key: "b" }, { key: "c" }];
  const drag = (divider: number, layout: Record<string, number>) => {
    fireEvent.pointerDown(screen.getAllByTestId("handle")[divider]);
    act(() => resizeProbe.changed?.(layout));
  };

  it("draws a rail at 30 px with its body still mounted, and the drawn sizes seed the group", () => {
    render(
      <TileGroup
        {...props}
        tiles={abc}
        sizes={[30, 30, 40]}
        drawnSizes={[45, 45, 10]}
        railKeys={new Set(["c"])}
        minSizePx={250}
        onSizesCommit={vi.fn()}
      />,
    );
    expect(screen.getByTestId("panel-c").getAttribute("data-min-size")).toBe("30");
    expect(screen.getByTestId("panel-a").getAttribute("data-min-size")).toBe("250");
    expect(screen.getByTestId("live-c")).toBeTruthy();
    expect(
      JSON.parse(screen.getByTestId("panel-group").getAttribute("data-default-layout")!),
    ).toEqual({ a: 45, b: 45, c: 10 });
  });

  it("a press on a rail is no resize: the layout its unfold draws commits nothing", () => {
    const commit = vi.fn();
    render(
      <TileGroup
        direction="row"
        renderTile={(tile) => (
          <button type="button" data-tile-rail={tile.key}>
            {tile.key}
          </button>
        )}
        tiles={abc}
        sizes={[30, 30, 40]}
        drawnSizes={[45, 45, 10]}
        railKeys={new Set(["c"])}
        onSizesCommit={commit}
      />,
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: "c" }));
    act(() => resizeProbe.changed?.({ a: 40, b: 30, c: 30 }));
    expect(commit).not.toHaveBeenCalled();
  });

  it("a divider drag beside a rail commits the two dragged shares only", () => {
    const commit = vi.fn();
    render(
      <TileGroup
        {...props}
        tiles={abc}
        sizes={[30, 30, 40]}
        drawnSizes={[45, 45, 10]}
        railKeys={new Set(["c"])}
        onSizesCommit={commit}
      />,
    );
    drag(0, { a: 55, b: 35, c: 10 });
    expect(commit).toHaveBeenCalledTimes(1);
    const [sizes] = commit.mock.calls[0] as [number[]];
    expect(sizes[0]).toBeCloseTo((60 * 55) / 90);
    expect(sizes[1]).toBeCloseTo((60 * 35) / 90);
    expect(sizes[2]).toBe(40);
  });

  it("a divider drag beside a floor-clamped tile keeps the clamped tile's stored share", () => {
    const commit = vi.fn();
    render(
      <TileGroup
        {...props}
        tiles={abc}
        sizes={[10, 45, 45]}
        drawnSizes={[25, 37.5, 37.5]}
        onSizesCommit={commit}
      />,
    );
    drag(1, { a: 25, b: 45, c: 30 });
    const [sizes] = commit.mock.calls[0] as [number[]];
    expect(sizes[0]).toBe(10);
    expect(sizes[1]).toBeCloseTo((90 * 45) / 75);
    expect(sizes[2]).toBeCloseTo((90 * 30) / 75);
  });

  it("dragging a rail back out unfolds it", () => {
    const commit = vi.fn();
    const unfold = vi.fn();
    render(
      <TileGroup
        {...props}
        tiles={abc}
        sizes={[30, 30, 40]}
        drawnSizes={[45, 45, 10]}
        railKeys={new Set(["c"])}
        onSizesCommit={commit}
        onUnfold={unfold}
      />,
    );
    drag(1, { a: 45, b: 30, c: 25 });
    expect(unfold).toHaveBeenCalledWith("c");
    const [sizes] = commit.mock.calls[0] as [number[]];
    expect(sizes[0]).toBe(30);
    expect(sizes[1] + sizes[2]).toBeCloseTo(70);
  });
});

describe("the tiles' divider (opt-in)", () => {
  const ab = [{ key: "a" }, { key: "b" }];
  const renderTile = (tile: { key: string }) => (
    <span data-testid={`live-${tile.key}`}>{tile.key}</span>
  );

  it("without the prop, today's handle: no hit area, no readout, the library's hit target", () => {
    render(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[50, 50]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
      />,
    );
    const handle = screen.getByTestId("handle");
    expect(handle.hasAttribute("data-with-handle")).toBe(true);
    expect(handle.hasAttribute("data-tile-divider")).toBe(false);
    expect(handle.querySelector("[data-divider-hit]")).toBeNull();
    expect(handle.querySelector("[data-divider-readout]")).toBeNull();
    expect(resizeProbe.live).toBeNull();
    expect(resizeProbe.targetMin).toBeNull();
  });

  it("draws a 9 px hit area over the gap with the resize pointer, lit on hover", () => {
    render(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[50, 50]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
        tileDivider={{}}
      />,
    );
    const handle = screen.getByTestId("handle");
    expect(handle.hasAttribute("data-tile-divider")).toBe(true);
    const hit = handle.querySelector<HTMLElement>("[data-divider-hit]")!;
    expect(hit.className).toContain("w-[9px]");
    expect(hit.className).toContain("cursor-col-resize");
    // The library hit-tests the same 9 px for a mouse.
    expect(resizeProbe.targetMin?.fine).toBe(9);
    expect(handle.getAttribute("data-lit")).toBe("false");
    fireEvent.pointerEnter(handle);
    expect(handle.getAttribute("data-lit")).toBe("true");
    fireEvent.pointerLeave(handle);
    expect(handle.getAttribute("data-lit")).toBe("false");
  });

  it("a column's divider is 9 px tall with the row-resize pointer", () => {
    render(
      <TileGroup
        tiles={ab}
        direction="column"
        sizes={[50, 50]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
        tileDivider={{}}
      />,
    );
    const hit = screen.getByTestId("handle").querySelector<HTMLElement>("[data-divider-hit]")!;
    expect(hit.className).toContain("h-[9px]");
    expect(hit.className).toContain("cursor-row-resize");
  });

  it("reads the split as percentages while held, commits once at the pointer's end, remounts no tile", () => {
    const commit = vi.fn();
    render(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[50, 50]}
        onSizesCommit={commit}
        renderTile={renderTile}
        tileDivider={{}}
      />,
    );
    const a = screen.getByTestId("live-a");
    const handle = screen.getByTestId("handle");
    expect(handle.querySelector("[data-divider-readout]")).toBeNull();
    fireEvent.pointerDown(handle);
    expect(handle.getAttribute("data-lit")).toBe("true");
    act(() => resizeProbe.live?.({ a: 55, b: 45 }));
    act(() => resizeProbe.live?.({ a: 62, b: 38 }));
    expect(handle.querySelector("[data-divider-readout]")?.textContent).toBe("62 / 38");
    // Moving commits nothing: the readout is the handle's own.
    expect(commit).not.toHaveBeenCalled();
    act(() => resizeProbe.changed?.({ a: 62, b: 38 }));
    fireEvent.pointerUp(window);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith([62, 38], "release");
    expect(handle.querySelector("[data-divider-readout]")).toBeNull();
    expect(handle.getAttribute("data-lit")).toBe("false");
    expect(screen.getByTestId("live-a")).toBe(a);
  });

  it("reads only the held divider's pair, as its own share", () => {
    render(
      <TileGroup
        tiles={[{ key: "a" }, { key: "b" }, { key: "c" }]}
        direction="row"
        sizes={[20, 30, 50]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
        tileDivider={{}}
      />,
    );
    const [first, second] = screen.getAllByTestId("handle");
    fireEvent.pointerDown(second);
    act(() => resizeProbe.live?.({ a: 20, b: 40, c: 40 }));
    expect(second.querySelector("[data-divider-readout]")?.textContent).toBe("50 / 50");
    expect(first.querySelector("[data-divider-readout]")).toBeNull();
    fireEvent.pointerCancel(window);
    expect(second.querySelector("[data-divider-readout]")).toBeNull();
  });

  it("keeps the double-click even-out and hands keys and the double-click to its props", () => {
    const commit = vi.fn();
    const onKeyDown = vi.fn();
    const onDoubleClick = vi.fn();
    render(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[70, 30]}
        onSizesCommit={commit}
        renderTile={renderTile}
        tileDivider={{ onKeyDown, onDoubleClick }}
      />,
    );
    const handle = screen.getByTestId("handle");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onKeyDown).toHaveBeenCalledWith(0, expect.objectContaining({ key: "ArrowLeft" }));
    fireEvent.doubleClick(handle);
    expect(onDoubleClick).toHaveBeenCalledWith(0);
  });

  it("tells its caller why the sizes changed: a release, a double-click's even-out or a key step", () => {
    let layout: Record<string, number> = { a: 70, b: 30 };
    resizeProbe.group = {
      getLayout: () => layout,
      setLayout: (next) => {
        layout = next;
        // The library reports a layout it was given, as it does one it was dragged to.
        resizeProbe.changed?.(next);
        return next;
      },
    };
    const commit = vi.fn();
    render(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[70, 30]}
        onSizesCommit={commit}
        renderTile={renderTile}
        tileDivider={{}}
      />,
    );
    const handle = screen.getByTestId("handle");
    fireEvent.doubleClick(handle);
    expect(commit.mock.calls).toEqual([[[50, 50], "even"]]);
    commit.mockClear();
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    act(() => resizeProbe.changed?.({ a: 45, b: 55 }));
    expect(commit.mock.calls).toEqual([[[45, 55], "key"]]);
    commit.mockClear();
    fireEvent.pointerDown(handle);
    act(() => resizeProbe.changed?.({ a: 60, b: 40 }));
    fireEvent.pointerUp(window);
    expect(commit.mock.calls).toEqual([[[60, 40], "release"]]);
    resizeProbe.group = null;
  });

  it("is hidden while a tile is zoomed", () => {
    render(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[50, 50]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
        zoomedKey="a"
        tileDivider={{}}
      />,
    );
    expect(screen.getByTestId("handle").className).toContain("hidden");
  });
});

describe("the tiles' divider over a body layer", () => {
  const ab = [{ key: "a" }, { key: "b" }];
  const renderTile = (tile: { key: string }) => <span>{tile.key}</span>;
  let seam = { left: 500, top: 0, width: 1, height: 600 };
  let layer: HTMLDivElement;

  beforeEach(() => {
    seam = { left: 500, top: 0, width: 1, height: 600 };
    layer = document.body.appendChild(document.createElement("div"));
    layer.dataset.layer = "";
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.testid === "handle")
        return new DOMRect(seam.left, seam.top, seam.width, seam.height);
      if (this === layer) return new DOMRect(0, 0, 1000, 600);
      return new DOMRect(0, 0, 0, 0);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    layer.remove();
  });

  const mount = (props: Partial<Parameters<typeof TileGroup>[0]> = {}, options = {}) =>
    render(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[50, 50]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
        tileDivider={{ hitLayer: layer, ...options }}
        {...props}
      />,
    );
  const strip = () => layer.querySelector<HTMLElement>("[data-divider-hit]");

  it("draws the 9 px strip in the layer, centred on the seam, and none in the separator", () => {
    mount();
    expect(screen.getByTestId("handle").querySelector("[data-divider-hit]")).toBeNull();
    expect(strip()!.style).toMatchObject({
      left: "496px",
      top: "0px",
      width: "9px",
      height: "600px",
    });
    expect(strip()!.className).toContain("cursor-col-resize");
    expect(strip()!.className).toContain("pointer-events-auto");
  });

  it("draws the strip above the bodies and under a pane open over the tiles (z-10)", () => {
    mount();
    expect(strip()!.className).toMatch(/(^| )z-\[5\]( |$)/);
  });

  it("draws the readout in the layer, at the strip's centre, while held", () => {
    mount();
    const handle = screen.getByTestId("handle");
    fireEvent.pointerDown(strip()!, { clientX: 503, clientY: 200, pointerId: 7 });
    act(() => resizeProbe.live?.({ a: 62, b: 38 }));
    const readout = strip()!.querySelector<HTMLElement>("[data-divider-readout]");
    expect(readout?.textContent).toBe("62 / 38");
    expect(readout!.className).toContain("top-1/2");
    expect(readout!.className).toContain("left-1/2");
    expect(readout!.className).not.toContain("pointer-events-none");
    expect(handle.querySelector("[data-divider-readout]")).toBeNull();
    // Held, the strip stacks over a crossing divider's, so nothing covers its readout.
    expect(strip()!.className).toMatch(/(^| )z-\[6\]( |$)/);
    fireEvent.pointerUp(window);
    expect(layer.querySelector("[data-divider-readout]")).toBeNull();
    expect(strip()!.className).toMatch(/(^| )z-\[5\]( |$)/);
  });

  it("places the strip again when its hidden team is shown, the seam moved meanwhile", () => {
    for (const k of ["tiles:a", "tiles:b"]) warmScopes.forget(k);
    act(() => warmScopes.activate("tiles:a"));
    render(
      <OwningScopeProvider scope="tiles:a">
        <TileGroup
          tiles={ab}
          direction="row"
          sizes={[50, 50]}
          onSizesCommit={vi.fn()}
          renderTile={renderTile}
          tileDivider={{ hitLayer: layer }}
        />
      </OwningScopeProvider>,
    );
    expect(strip()!.style.left).toBe("496px");
    act(() => warmScopes.activate("tiles:b"));
    expect(strip()).toBeNull();
    seam = { ...seam, left: 300 };
    act(() => warmScopes.activate("tiles:a"));
    expect(strip()!.style).toMatchObject({ left: "296px", width: "9px", height: "600px" });
    for (const k of ["tiles:a", "tiles:b"]) warmScopes.forget(k);
  });

  it("draws no strip while the group is disabled (hidden under a zoom elsewhere)", () => {
    mount({ disabled: true });
    expect(strip()).toBeNull();
  });

  it("goes inert while a tile or tab drag is live", () => {
    mount();
    expect(strip()!.className).toContain(`[[${TILE_DRAGGING_ATTR}]_&]:pointer-events-none`);
  });

  it("re-measures when the window resizes", () => {
    mount();
    seam = { ...seam, left: 600 };
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(strip()!.style.left).toBe("596px");
  });

  it("re-measures each time the host measures its tiles, and stops on unmount", () => {
    const listeners = new Set<() => void>();
    const subscribeLayout = (changed: () => void) => {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    };
    const view = mount({}, { subscribeLayout });
    expect(listeners.size).toBe(1);
    seam = { ...seam, left: 700 };
    act(() => listeners.forEach((changed) => changed()));
    expect(strip()!.style.left).toBe("696px");
    view.unmount();
    expect(listeners.size).toBe(0);
  });

  it("re-measures when the split's sizes change", () => {
    const view = mount();
    seam = { ...seam, left: 300 };
    view.rerender(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[30, 70]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
        tileDivider={{ hitLayer: layer }}
      />,
    );
    expect(strip()!.style.left).toBe("296px");
  });

  it("a press on the strip holds the divider and starts the library's drag on the separator", () => {
    mount();
    const handle = screen.getByTestId("handle");
    const pressed = vi.fn();
    handle.addEventListener("pointerdown", (e) => pressed((e as PointerEvent).clientX));
    const capture = vi.fn();
    strip()!.setPointerCapture = capture;
    fireEvent.pointerDown(strip()!, { clientX: 503, clientY: 200, pointerId: 7 });
    expect(capture).toHaveBeenCalledWith(7);
    expect(pressed).toHaveBeenCalledWith(503);
    expect(handle.getAttribute("data-lit")).toBe("true");
    expect(strip()!.dataset.lit).toBe("true");
  });

  it("lights on hover over the strip and evens the pair on its double-click", () => {
    const onDoubleClick = vi.fn();
    mount({}, { onDoubleClick });
    fireEvent.pointerEnter(strip()!);
    expect(screen.getByTestId("handle").getAttribute("data-lit")).toBe("true");
    fireEvent.pointerLeave(strip()!);
    expect(screen.getByTestId("handle").getAttribute("data-lit")).toBe("false");
    fireEvent.doubleClick(strip()!);
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
    expect(onDoubleClick).toHaveBeenCalledWith(0);
  });

  it("draws no strip while a tile is zoomed, and takes it away on unmount", () => {
    const view = mount({ zoomedKey: "a" });
    expect(strip()).toBeNull();
    view.rerender(
      <TileGroup
        tiles={ab}
        direction="row"
        sizes={[50, 50]}
        onSizesCommit={vi.fn()}
        renderTile={renderTile}
        tileDivider={{ hitLayer: layer }}
      />,
    );
    expect(strip()).not.toBeNull();
    view.unmount();
    expect(strip()).toBeNull();
  });
});
