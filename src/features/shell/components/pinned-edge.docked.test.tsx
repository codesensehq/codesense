// SPDX-License-Identifier: MIT
/**
 * The docked right bar: any number of pins go in at once and the rail scrolls; a pin shows in a
 * column beside the tiles at its share of the bar row; and its handle works on the drawn width,
 * so at the 220 px floor one grow press moves it.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import { render } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backend, resetWorld } from "./pinned-edge.test-util";

vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { backend } = await import("./pinned-edge.test-backend");
  return { tilesEnabled: async () => backend.flag };
});
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...(await import("./pinned-edge.test-backend")).commandsMock,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));

import { PinnedEdge, pinTile } from "./pinned-edge";
import { barDragPill, RightBarColumn } from "./right-bar";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { BAR_RAIL_PX, useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { useViewerStore } from "@/shared/stores/viewer-store";

/** A main row whose bar row (less the rail and the 240 px nav) is `row` px. */
const NAV = 240;
const mainRowFor = (row: number) => row + BAR_RAIL_PX + NAV;
const many = (n: number) => Array.from({ length: n }, (_, i) => `file:pin-${i}.md`);

beforeEach(() => {
  resetWorld();
  useViewerStore.setState({
    rightPaneOpen: false,
    rightPaneRatio: 0.33,
    navCollapsed: {},
    persistState: vi.fn(),
  });
  useRightBarDock.setState({ mainRow: mainRowFor(1030), navPx: NAV });
});
afterEach(() => {
  useRightBarDock.setState(useRightBarDock.getInitialState(), true);
  vi.restoreAllMocks();
});

const edge = () => screen.findByRole("complementary", { name: "Pinned" });

describe("the rail", () => {
  it("takes 12 pins with no chooser, and its pins scroll", async () => {
    backend.pins = many(11);
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toHaveLength(11));
    await expect(pinTile("file:twelfth.md")).resolves.toBe("pinned");
    const rail = await edge();
    await waitFor(() =>
      expect(within(rail).getAllByRole("button", { name: /pinned/ })).toHaveLength(12),
    );
    expect(screen.queryByRole("menu")).toBeNull();
    const list = rail.querySelector<HTMLElement>("[data-pin-list]")!;
    expect(list.className).toMatch(/\boverflow-y-auto\b/);
    // The toggle stays put above the list.
    expect(list.contains(within(rail).getByRole("button", { name: "Right bar" }))).toBe(false);
  });

  it("a pin's strip shows it in the docked bar, and again closes the bar", async () => {
    backend.pins = many(2);
    render(<PinnedEdge />);
    const rail = await edge();
    await waitFor(() => expect(rail.querySelector('[data-pin="file:pin-1.md"]')).not.toBeNull());
    const pin = rail.querySelector<HTMLElement>('[data-pin="file:pin-1.md"]')!;
    fireEvent.click(pin);
    expect(usePinnedEdge.getState().open).toBe("file:pin-1.md");
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    fireEvent.click(pin);
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });
});

describe("the docked column", () => {
  const dock = () => {
    usePinnedEdge.setState({ pins: ["notes:scratch"], open: "notes:scratch" });
    useViewerStore.setState({ rightPaneOpen: true });
    render(<RightBarColumn />);
    return screen.getByTestId("right-bar");
  };

  it("is drawn beside the tiles at its share of the bar row", () => {
    const column = dock();
    expect(column.style.flex).toBe("0 0 339.9px");
  });

  it("takes no pointer input: it paints over the body the tile host draws in its place", () => {
    const column = dock();
    expect(column.className.split(" ")).toContain("pointer-events-none");
  });

  it("draws nothing while closed", () => {
    usePinnedEdge.setState({ pins: ["notes:scratch"], open: "notes:scratch" });
    render(<RightBarColumn />);
    expect(screen.queryByTestId("right-bar")).toBeNull();
  });

  it("goes to its 220 px floor on Home, and one grow press moves it at a 1030 px row", () => {
    dock();
    const handle = screen.getByRole("separator", { name: "Resize the right bar" });
    fireEvent.keyDown(handle, { key: "Home" });
    expect(useViewerStore.getState().rightPaneRatio).toBeCloseTo(220 / 1030);
    expect(handle.getAttribute("aria-valuetext")).toBe("220 px, 21%, minimum");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(useViewerStore.getState().rightPaneRatio).toBeCloseTo(220 / 1030 + 0.02);
    expect(screen.getByTestId("right-bar").style.flex).toMatch(/^0 0 24\d\.\d+px$/);
  });

  it("goes no wider than half the row on End", () => {
    dock();
    fireEvent.keyDown(screen.getByRole("separator"), { key: "End" });
    expect(useViewerStore.getState().rightPaneRatio).toBe(0.5);
    expect(screen.getByRole("separator").getAttribute("aria-valuetext")).toBe(
      "515 px, 50%, maximum",
    );
  });

  it("draws the solver's narrower width, never under the floor", () => {
    const column = dock();
    act(() => useRightBarDock.setState({ solvedPx: 250 }));
    expect(column.style.flex).toBe("0 0 250px");
    act(() => useRightBarDock.setState({ solvedPx: 100 }));
    expect(column.style.flex).toBe("0 0 220px");
  });

  it("narrowed by the solver, a press or drag starts from the stored width and never lowers it", () => {
    dock();
    act(() => useRightBarDock.setState({ solvedPx: 250 }));
    const handle = screen.getByRole("separator", { name: "Resize the right bar" });
    expect(handle.getAttribute("aria-valuetext")).toBe("340 px, 33%");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(useViewerStore.getState().rightPaneRatio).toBeCloseTo(0.35);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(useViewerStore.getState().rightPaneRatio).toBeCloseTo(0.33);
    // A short grow drag commits a little over the stored width, not over the solved one.
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 500 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 490 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 490 });
    expect(useViewerStore.getState().rightPaneRatio).toBeCloseTo(0.33 + 10 / 1030);
    expect(screen.getByTestId("right-bar").style.flex).toBe("0 0 250px");
  });

  it("narrowed by the solver, a drag draws from the solved width and follows the pointer", () => {
    dock();
    act(() => useRightBarDock.setState({ solvedPx: 250 }));
    const handle = screen.getByRole("separator", { name: "Resize the right bar" });
    const drawnPx = () => parseFloat(screen.getByTestId("right-bar").style.flex.split(" ")[2]);
    // Run each move's frame here, so the width drawn mid-drag can be read.
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const moveTo = (clientX: number) => {
      fireEvent.pointerMove(handle, { pointerId: 1, clientX });
      act(() => frames.splice(0).forEach((cb) => cb(0)));
      return drawnPx();
    };
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 500 });
    // The first move draws 10 px wider than solved, not the stored width.
    expect(moveTo(490)).toBeCloseTo(260, 0);
    // A shrink drag never draws the bar wider than solved, and stops at the floor.
    expect(moveTo(520)).toBeCloseTo(230, 0);
    expect(moveTo(700)).toBe(220);
    moveTo(520);
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 520 });
    expect(useViewerStore.getState().rightPaneRatio).toBeCloseTo(0.33 - 20 / 1030);
    expect(screen.getByTestId("right-bar").style.flex).toBe("0 0 250px");
  });

  it("names the drag pill's width, and the floor as min", () => {
    expect(barDragPill(220, true, false)).toBe("220 px · min");
    expect(barDragPill(300.4, false, false)).toBe("300 px");
  });
});
