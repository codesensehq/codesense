// SPDX-License-Identifier: MIT
/**
 * The pinned edge and the title-bar Inbox count are the main window's: a satellite draws neither,
 * reads no pins and writes none.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { backend, commandsMock, NOTES, resetWorld } from "./pinned-edge.test-util";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...(await import("./pinned-edge.test-backend")).commandsMock,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));
vi.mock("@/shared/lib/current-window", async (original) => ({
  ...(await original<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => false,
}));

import { InboxTitleCount, PinnedEdge } from "./pinned-edge";

beforeEach(() => {
  resetWorld();
  backend.pins = [NOTES];
});

it("a satellite draws no pinned edge and no title-bar count", async () => {
  const { container } = render(
    <>
      <PinnedEdge />
      <InboxTitleCount />
    </>,
  );
  await act(async () => {});
  expect(container.innerHTML).toBe("");
  expect(commandsMock.windowPinsRead).not.toHaveBeenCalled();
  expect(commandsMock.windowPinsWrite).not.toHaveBeenCalled();
});
