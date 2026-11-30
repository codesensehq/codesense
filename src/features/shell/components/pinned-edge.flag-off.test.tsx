// SPDX-License-Identifier: MIT
/**
 * With the tiles flag off the window is today's: no pinned edge, no overlay, no chooser and no
 * title-bar Inbox count, no Pinned edge row in the tile menu, and no pin is read or written.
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

import { InboxTitleCount, PinnedEdge, pinTile } from "./pinned-edge";
import { openPinOverlay } from "@/features/shell/lib/pinned-edge-store";
import { pinEdgeSlot } from "@/features/viewer/lib/pin-edge-slot";

beforeEach(() => {
  resetWorld();
  backend.pins = [INBOX, NOTES];
});

it("draws no edge, overlay, chooser, title-bar count or menu row, and reads no pins", async () => {
  const { container } = render(
    <>
      <PinnedEdge />
      <InboxTitleCount />
    </>,
  );
  await act(async () => {});
  act(() => openPinOverlay(INBOX));
  await expect(pinTile("story-page:SV-1")).resolves.toBe("cancelled");
  await act(async () => {});
  expect(container.innerHTML).toBe("");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(commandsMock.windowPinsRead).not.toHaveBeenCalled();
  expect(commandsMock.windowPinsWrite).not.toHaveBeenCalled();
  expect(commandsMock.agentReadNeedsYouCount).not.toHaveBeenCalled();
  expect(pinEdgeSlot()).toBeNull();
});
