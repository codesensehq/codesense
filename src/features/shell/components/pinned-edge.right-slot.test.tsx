// SPDX-License-Identifier: MIT
/**
 * With the right slot on, the right bar is absent: no rail, no overlay, no pin row in the tile
 * menu and no pin band for a drag, and a narrow window folds nothing and says nothing. The title
 * bar's Inbox count still draws, as the Inbox's way back into the tiles. Turned off again, the bar
 * is back with its pins, and a pin that is also placed focuses its tile.
 */
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";

import { render } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backend, INBOX, NOTES, resetWorld } from "./pinned-edge.test-util";

vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { backend } = await import("./pinned-edge.test-backend");
  return { tilesEnabled: async () => backend.flag };
});
const right = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/lib/tiles-right-slot", () => ({
  tilesRightSlotEnabled: async () => right.on,
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...(await import("./pinned-edge.test-backend")).commandsMock,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));
const openKeyInTiles = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openKeyInTiles,
}));

vi.mock("@/features/foreman/open-foreman", async (original) => ({
  ...(await original<typeof import("@/features/foreman/open-foreman")>()),
  openForemanIn: vi.fn(async () => {}),
}));
import { openForemanIn } from "@/features/foreman/open-foreman";

import { InboxTitleCount, PinnedEdge, usePinnedEdgeShown } from "./pinned-edge";
import { RightBarColumn, RightBarOverlaySlot, useMainRowWidth } from "./right-bar";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { pinEdgeSlot, resetPinEdgeForTests } from "@/features/viewer/lib/pin-edge-slot";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { setPanelVisible } from "@/shared/stores/panel-behaviour";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

const TEAM = "acme:delivery";
const DOC = "doc:acme:delivery/README.md";

beforeEach(() => {
  resetWorld();
  resetStatusLineForTests();
  resetPinEdgeForTests();
  right.on = true;
  openKeyInTiles.mockClear();
  useOrgStore.setState({ activeTeamName: "delivery" });
  useViewerStore.setState({ foregroundLayout: {} as never, foregroundLayoutByRail: {} });
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
  // The rail draws while the right area shows; folded, only its edge handle does.
  setPanelVisible("right", true);
});
afterEach(() => {
  useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  useRightBarDock.setState(useRightBarDock.getInitialState(), true);
});

describe("with the right slot on", () => {
  it("reads as the slot once the flags are read", async () => {
    const { result } = renderHook(() => usePinnedEdgeShown());
    await waitFor(() => expect(result.current).toBe("slot"));
  });

  it("never reads as the bar on the way, with no other flag reader mounted first", async () => {
    const seen: unknown[] = [];
    const { result } = renderHook(() => {
      const shown = usePinnedEdgeShown();
      seen.push(shown);
      return shown;
    });
    await waitFor(() => expect(result.current).toBe("slot"));
    expect(seen).not.toContain(true);
  });

  it("draws no bar and no overlay, registers no pin edge, and never reads or seeds the pins; its rail holds the Notes, Inbox and Foreman buttons", async () => {
    backend.pins = [];
    const { container } = render(
      <>
        <RightBarColumn />
        <RightBarOverlaySlot />
        <PinnedEdge />
      </>,
    );
    await act(async () => {});
    await act(async () => {});
    const rail = screen.getByRole("complementary", { name: "Pinned" });
    expect(
      within(rail)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual([
      "Notes, open in right area",
      "Inbox, open in right area",
      "Foreman, open in right area",
    ]);
    expect(container.querySelector("[data-right-bar]")).toBeNull();
    expect(container.querySelector("[data-right-bar-toggle]")).toBeNull();
    // No tile-menu row and no drag band: both read the registered edge.
    expect(pinEdgeSlot()).toBeNull();
    expect(backend.writes).toEqual([]);
  });

  it("the Notes button opens Notes wherever it goes, and names the right area whatever its state", async () => {
    // It opens the note it would show as its own tab: the active one here.
    useViewerStore.setState({
      notes: [{ id: "n1", title: "One", pinned: false, lastOpenedAt: 1 }],
      activeNoteId: "n1",
    });
    render(<PinnedEdge />);
    const button = await screen.findByRole("button", { name: "Notes, open in right area" });
    expect(button).toHaveAttribute("data-notes-state", "closed");
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button).toHaveAttribute("aria-description", "Not open");
    fireEvent.click(button);
    expect(openKeyInTiles).toHaveBeenCalledWith(TEAM, "notes:n1");
    useViewerStore.setState({ notes: [], activeNoteId: null });
  });

  it("the Inbox button opens the Inbox in the tiles, and the Foreman button asks for the Foreman in the right area", async () => {
    render(<PinnedEdge />);
    fireEvent.click(await screen.findByRole("button", { name: "Inbox, open in right area" }));
    expect(openKeyInTiles).toHaveBeenCalledWith(TEAM, INBOX);
    fireEvent.click(screen.getByRole("button", { name: "Foreman, open in right area" }));
    expect(openForemanIn).toHaveBeenCalledWith("right");
  });

  it("draws the title bar's Inbox count, pinned or not, and a click opens the Inbox in the tiles", async () => {
    backend.pins = [INBOX, NOTES];
    usePinnedEdge.setState({ pins: [INBOX, NOTES] });
    render(<InboxTitleCount />);
    const count = await screen.findByRole(
      "button",
      { name: "Inbox, 2 wait on you" },
      { timeout: 5000 },
    );
    fireEvent.click(count);
    expect(openKeyInTiles).toHaveBeenCalledWith(TEAM, INBOX);
  });

  it("measures the main row in a 500 px window and folds nothing: no fold, no line", async () => {
    const row = document.createElement("div");
    row.getBoundingClientRect = () => ({ width: 500 }) as DOMRect;
    const ref = { current: row };
    renderHook(() => useMainRowWidth(ref, true, 240, false));
    await act(async () => {});
    expect(useRightBarDock.getState().mainRow).toBe(500);
    expect(usePinnedEdge.getState().folded).toBe(false);
    expect(getStatusLineState().line).toBeNull();
  });
});

describe("with the right slot turned off again", () => {
  it("shows the bar with its pins, and a placed pin focuses its tile", async () => {
    backend.pins = [NOTES, DOC];
    const root: MosaicNode = { kind: "leaf", id: DOC };
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    });
    render(<PinnedEdge />);
    await act(async () => {});
    await act(async () => {});
    // Under the slot the rail holds the Notes button, not the bar's toggle and pins.
    expect(document.querySelector("[data-right-bar-toggle]")).toBeNull();
    expect(document.querySelector("[data-pin]")).toBeNull();
    right.on = false;
    act(() => useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false }));
    // The rail draws only while the right pane is open (SV-TW-331).
    act(() => useViewerStore.setState({ rightPaneOpen: true }));
    await waitFor(() => expect(document.querySelector("[data-right-bar-toggle]")).not.toBeNull());
    const rail = await screen.findByRole("complementary", { name: "Pinned" });
    const placed = await within(rail).findByRole("button", { name: /README\.md, pinned, open/ });
    fireEvent.click(placed);
    expect(openKeyInTiles).toHaveBeenCalledWith(TEAM, DOC);
    expect(usePinnedEdge.getState().overlay).toBe(false);
  });
});

describe("the right area folded", () => {
  it("draws no rail icons: the right slot's own edge is the way back", async () => {
    useOrgStore.setState({ activeOrgSlug: "acme" });
    act(() => setPanelVisible("right", false));
    render(<PinnedEdge />);
    await waitFor(() => expect(screen.queryByTestId("pinned-edge")).toBeNull());
    act(() => setPanelVisible("right", true));
    expect(await screen.findByTestId("pinned-edge")).toBeTruthy();
  });
});
