// SPDX-License-Identifier: MIT
/**
 * The Inbox count never hides: with the Inbox neither placed nor pinned it is in the title bar,
 * and hiding and showing the Inbox's tile keeps it there while the tile is away. A pinned key that
 * is also placed shows as open, and its pin focuses the placed tile and opens no overlay.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { leaf, split } from "@/shared/tiling/tile-host.test-util";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { backend, INBOX, NOTES, resetWorld } from "./pinned-edge.test-util";

vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { backend } = await import("./pinned-edge.test-backend");
  return { tilesEnabled: async () => backend.flag };
});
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

import { InboxTitleCount, PinnedEdge } from "./pinned-edge";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";

const TEAM = "acme:delivery";
const DOC = "doc:acme:delivery/README.md";

/** The active team's tiles: `root`, or none. */
function tiles(root: MosaicNode | null) {
  act(() =>
    useViewerStore.setState({
      foregroundLayout: (root ? { [TEAM]: { preset: "custom", root } } : {}) as never,
      foregroundLayoutByRail: {},
    }),
  );
}

const titleCount = () => screen.queryByRole("button", { name: /^Inbox, \d+ wait on you$/ });

beforeEach(() => {
  resetWorld();
  useOrgStore.setState({ activeTeamName: "delivery" });
  // The rail draws only while the right pane is open (SV-TW-331).
  useViewerStore.setState({ rightPaneOpen: true });
  openKeyInTiles.mockClear();
  tiles(null);
});

describe("with the Inbox neither placed nor pinned", () => {
  beforeEach(() => {
    backend.pins = [NOTES];
  });

  it("shows its count in the title bar, named Inbox, 2 wait on you", async () => {
    render(<InboxTitleCount />);
    // The file's first render waits on the flag and count reads loading cold.
    const count = await screen.findByRole(
      "button",
      { name: "Inbox, 2 wait on you" },
      { timeout: 5000 },
    );
    expect(count).toBeTruthy();
  });

  it("keeps the count in the title bar as its tile hides and shows", async () => {
    render(
      <>
        <PinnedEdge />
        <InboxTitleCount />
      </>,
    );
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([NOTES]));
    expect(await screen.findByRole("button", { name: "Inbox, 2 wait on you" })).toBeTruthy();
    // Shown in a tile, the count is on the tile.
    tiles(split("row", [leaf(DOC), leaf(INBOX)]));
    await waitFor(() => expect(titleCount()).toBeNull());
    // Hidden again, it is back in the title bar; and again for a second round.
    tiles(leaf(DOC));
    expect(await screen.findByRole("button", { name: "Inbox, 2 wait on you" })).toBeTruthy();
    tiles(split("row", [leaf(DOC), leaf(INBOX)]));
    await waitFor(() => expect(titleCount()).toBeNull());
    tiles(null);
    expect(await screen.findByRole("button", { name: "Inbox, 2 wait on you" })).toBeTruthy();
  });

  it("carries a pinned Inbox's count on its pin, not in the title bar", async () => {
    backend.pins = [INBOX, NOTES];
    render(
      <>
        <PinnedEdge />
        <InboxTitleCount />
      </>,
    );
    // Pinned, the count is on the pin and not in the title bar.
    await screen.findByRole("button", { name: "Inbox, 2 wait on you, pinned" });
    expect(titleCount()).toBeNull();
  });
});

describe("a pinned key that is also placed", () => {
  beforeEach(() => {
    backend.pins = [INBOX, NOTES];
    tiles(split("row", [leaf(DOC), leaf(INBOX)]));
  });

  it("shows as open, and its pin focuses the placed tile and opens no overlay", async () => {
    render(<PinnedEdge />);
    const region = await screen.findByRole("complementary", { name: "Pinned" });
    const pin = await within(region).findByRole("button", {
      name: "Inbox, 2 wait on you, pinned, open",
    });
    fireEvent.click(pin);
    expect(openKeyInTiles).toHaveBeenCalledWith(TEAM, INBOX);
    expect(usePinnedEdge.getState().open).toBeNull();
    // Notes is not placed: its pin opens its overlay.
    fireEvent.click(within(region).getByRole("button", { name: "Notes, pinned" }));
    expect(usePinnedEdge.getState().open).toBe(NOTES);
  });
});
