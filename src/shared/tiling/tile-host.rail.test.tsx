// SPDX-License-Identifier: MIT
/**
 * The 250 px floor in the host: when its tiles can't all keep the floor, the host asks for the
 * nav first, then folds the smallest tile to a 30 px rail showing what the caller draws. A
 * folded body stays mounted, hidden, and renders nothing; clicking its rail unfolds it, and in a
 * window still too narrow the next smallest tile folds instead. The stored tree is never
 * rewritten.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { TileHost, type TileBodyContext, type TileWidthFloor } from "./tile-host";
import { bodyCounts, FakeBody, row } from "./tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);

class FakeObserver {
  static made: FakeObserver[] = [];
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeObserver.made.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  fire() {
    act(() => this.callback([], this as unknown as ResizeObserver));
  }
}

const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
const root = { width: 600, height: 800 };
const counts = bodyCounts();
const renderBody = (key: string, context: TileBodyContext) => (
  <FakeBody tileKey={key} context={context} counts={counts} />
);

function floor(overrides: Partial<TileWidthFloor> = {}): TileWidthFloor {
  return {
    space: (width) => ({ width, navWidth: 0 }),
    onNavFold: vi.fn(),
    renderRail: (key) => <span data-testid={`rail-label-${key}`}>{key}</span>,
    ...overrides,
  };
}

function mount(node: MosaicNode, widthFloor: TileWidthFloor, onSizesCommit = vi.fn()) {
  const host = (f: TileWidthFloor) => (
    <TileHost
      node={node}
      renderBody={renderBody}
      onSizesCommit={onSizesCommit}
      renderProbe={counts.probe}
      widthFloor={f}
    />
  );
  const view = render(host(widthFloor));
  return { view, rerender: (f: TileWidthFloor) => act(() => view.rerender(host(f))) };
}
const fire = () => FakeObserver.made[0].fire();
const rail = (key: string) => document.querySelector<HTMLElement>(`[data-tile-rail="${key}"]`);
const wrapper = (key: string) => document.querySelector<HTMLElement>(`[data-tile-body="${key}"]`)!;

beforeEach(() => {
  FakeObserver.made = [];
  vi.stubGlobal("ResizeObserver", FakeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.tileHost !== undefined)
      return { left: 0, top: 0, width: root.width, height: root.height } as DOMRect;
    // A folded cell is hidden, so it measures no area.
    const cell = this.dataset.tileCell ?? "";
    const b = this.closest("[data-tile-folded]")
      ? { x: 0, y: 0, width: 0, height: 0 }
      : (boxes.get(cell) ?? { x: 0, y: 0, width: 0, height: 0 });
    return { left: b.x, top: b.y, width: b.width, height: b.height } as DOMRect;
  });
  root.width = 600;
  boxes.clear();
  boxes.set("a", { x: 0, y: 0, width: 200, height: 800 });
  boxes.set("b", { x: 200, y: 0, width: 200, height: 800 });
  boxes.set("c", { x: 400, y: 0, width: 200, height: 800 });
  counts.reset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the host's floor", () => {
  it("asks for the nav first, and folds nothing when that is enough", () => {
    const onNavFold = vi.fn();
    mount(row("a", "b", "c"), floor({ space: (width) => ({ width, navWidth: 240 }), onNavFold }));
    fire();
    expect(onNavFold).toHaveBeenLastCalledWith(true);
    expect(rail("a")).toBeNull();
  });

  it("folds the smallest tile to a rail with the caller's label, its body mounted and hidden", () => {
    const tree = row("a", "b", "c");
    const before = structuredClone(tree);
    mount(tree, floor());
    const body = screen.getByTestId("body-a");
    fire();
    expect(rail("a")).not.toBeNull();
    expect(screen.getByTestId("rail-label-a").textContent).toBe("a");
    expect(screen.getByTestId("body-a")).toBe(body);
    expect(wrapper("a").style.display).toBe("none");
    expect(counts.unmounts).toEqual({});
    expect(tree).toEqual(before);
  });

  it("a folded body renders nothing while it folds", () => {
    mount(row("a", "b", "c"), floor());
    counts.reset();
    fire();
    fire();
    expect(counts.renders).toEqual({});
  });

  it("clicking the rail unfolds it, and the next smallest folds in a still-narrow window", () => {
    const onSizesCommit = vi.fn();
    mount(row("a", "b", "c"), floor(), onSizesCommit);
    fire();
    fireEvent.click(rail("a")!);
    fire();
    expect(rail("a")).toBeNull();
    expect(rail("b")).not.toBeNull();
    expect(wrapper("a").style.display).toBe("");
    expect(onSizesCommit).not.toHaveBeenCalled();
  });

  it("widening restores the arrangement and gives the nav back", () => {
    const onNavFold = vi.fn();
    // The host spans the nav, so the tiles' width is the host's less the open nav.
    const space = (width: number) => ({ width: width - 100, navWidth: 100 });
    mount(row("a", "b", "c"), floor({ space, onNavFold }));
    fire();
    expect(onNavFold).toHaveBeenLastCalledWith(true);
    root.width = 1200;
    for (const [i, key] of ["a", "b", "c"].entries())
      boxes.set(key, { x: i * 400, y: 0, width: 400, height: 800 });
    fire();
    expect(rail("a")).toBeNull();
    expect(onNavFold).toHaveBeenLastCalledWith(false);
  });

  it("tells a view beside the host each arrangement, and its unfold opens the rail", () => {
    const onArrangement = vi.fn();
    mount(row("a", "b", "c"), floor({ onArrangement }));
    fire();
    const [drawn, unfold] = onArrangement.mock.lastCall!;
    expect([...drawn.rails]).toEqual(["a"]);
    act(() => unfold("a"));
    fire();
    expect(rail("a")).toBeNull();
    expect([...onArrangement.mock.lastCall![0].rails]).toEqual(["b"]);
  });

  it("without a floor the host draws no rail, however narrow", () => {
    render(<TileHost node={row("a", "b", "c")} renderBody={renderBody} onSizesCommit={vi.fn()} />);
    fire();
    expect(rail("a")).toBeNull();
  });
});
