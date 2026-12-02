// SPDX-License-Identifier: MIT
/**
 * With the tiles flag off the window is today's: no pinned edge, no right bar (docked or folded)
 * and no title-bar Inbox count, no Pinned edge row in the tile menu, and no pin is read or
 * written. The right pane keeps its open state and width, and ⌘J toggles it as before.
 */
import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { backend, commandsMock, INBOX, NOTES, resetWorld } from "./pinned-edge.test-util";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => false }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...(await import("./pinned-edge.test-backend")).commandsMock,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));
vi.mock("@/shared/hooks/use-active-workspace-context", () => ({
  getActiveWorkspaceContext: () => ({ teamKey: "acme:delivery", workspace: null }),
}));
const toggleRightPane = vi.hoisted(() => vi.fn());
vi.mock("@/features/viewer/lib/focus-cascade", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/focus-cascade")>()),
  toggleRightPaneWithFocus: toggleRightPane,
}));

import { InboxTitleCount, PinnedEdge, pinTile } from "./pinned-edge";
import { RightBarColumn, RightBarOverlaySlot, useMainRowWidth } from "./right-bar";
import { openPinOverlay, usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { pinEdgeSlot } from "@/features/viewer/lib/pin-edge-slot";
import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { useViewerStore } from "@/shared/stores/viewer-store";

const persistState = vi.fn();

beforeEach(() => {
  resetWorld();
  backend.pins = [INBOX, NOTES];
  persistState.mockClear();
  toggleRightPane.mockClear();
  useRightBarDock.setState(useRightBarDock.getInitialState(), true);
  useViewerStore.setState({ rightPaneOpen: true, rightPaneRatio: 0.4, persistState });
});

/** The bar's places and the main-row measure, on a row narrow enough to fold the bar. */
function Bar({ width }: { width: number }) {
  const row = document.createElement("div");
  row.getBoundingClientRect = () => ({ width }) as DOMRect;
  useMainRowWidth({ current: row }, true, 0);
  return (
    <>
      <RightBarColumn />
      <RightBarOverlaySlot />
    </>
  );
}

it("draws no edge, overlay, chooser, title-bar count or menu row, and reads no pins", async () => {
  const { container } = render(
    <>
      <PinnedEdge />
      <InboxTitleCount />
    </>,
  );
  await act(async () => {});
  act(() => openPinOverlay(INBOX));
  await expect(pinTile("story-page:DEMO-1")).resolves.toBe("cancelled");
  await act(async () => {});
  expect(container.innerHTML).toBe("");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(commandsMock.windowPinsRead).not.toHaveBeenCalled();
  expect(commandsMock.windowPinsWrite).not.toHaveBeenCalled();
  expect(commandsMock.agentReadNeedsYouCount).not.toHaveBeenCalled();
  expect(pinEdgeSlot()).toBeNull();
});

it("draws no right bar, docked or folded, and keeps the right pane as saved", async () => {
  // A pin chosen with the pane open would dock the bar at 1400 px and fold it at 520 px.
  usePinnedEdge.setState({ open: NOTES });
  const { container, rerender } = render(<Bar width={1400} />);
  await act(async () => {});
  rerender(<Bar width={520} />);
  await act(async () => {});
  expect(container.innerHTML).toBe("");
  expect(screen.queryByRole("separator")).toBeNull();
  expect(useRightBarDock.getState()).toMatchObject({ mainRow: 0, slot: null, solvedPx: null });
  expect(usePinnedEdge.getState()).toMatchObject({ folded: false, overlay: false });
  expect(useViewerStore.getState()).toMatchObject({ rightPaneOpen: true, rightPaneRatio: 0.4 });
  expect(persistState).not.toHaveBeenCalled();
});

it("⌘J toggles the right pane as today, under its old name, and opens no pin", async () => {
  const cmdJ = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-right-pane")!;
  expect(cmdJ.label).toBe("Toggle Right Pane");
  cmdJ.run();
  await vi.waitFor(() => expect(toggleRightPane).toHaveBeenCalledWith("acme:delivery"));
  expect(usePinnedEdge.getState()).toMatchObject({ open: null, overlay: false });
});
