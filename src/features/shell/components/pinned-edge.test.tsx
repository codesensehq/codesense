// SPDX-License-Identifier: MIT
/**
 * The pinned edge: the window's pins on the right, Inbox and Notes by default, each a 32 px strip
 * with its icon, caption and (the Inbox) its count; a fourth pin asks which to unpin; and the
 * Move to row's text, read before any click.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { backend, commandsMock, INBOX, NOTES, resetWorld } from "./pinned-edge.test-util";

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
import {
  openPinOverlay,
  pinEdgeRow,
  placedAmong,
  usePinnedEdge,
} from "@/features/shell/lib/pinned-edge-store";
import { pinEdgeSlot } from "@/features/viewer/lib/pin-edge-slot";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

const DASHBOARD = "dashboard:built-in:acme/usage";
const STORY = "story-page:SV-1";

const edge = () => screen.findByRole("complementary", { name: "Pinned" });

beforeEach(resetWorld);

describe("the default edge", () => {
  it("seeds Inbox and Notes once at the first flag-on launch, on the right, in that order", async () => {
    render(<PinnedEdge />);
    const pins = within(await edge()).findAllByRole("button");
    expect((await pins).map((pin) => pin.dataset.pin)).toEqual([INBOX, NOTES]);
    expect(backend.writes).toEqual([[INBOX, NOTES]]);
  });

  it("keeps an existing entry, even an empty one", async () => {
    backend.pins = [NOTES];
    localStorage.setItem("codesense.pinned-edge.seeded:acme:main", "1");
    const { unmount } = render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([NOTES]));
    unmount();
    backend.pins = [];
    usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
    render(<PinnedEdge />);
    await waitFor(() => expect(commandsMock.windowPinsRead).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(backend.writes).toEqual([]);
    expect(screen.queryByRole("complementary", { name: "Pinned" })).toBeNull();
  });

  it("draws each pin as a 32 px strip with its icon and caption, the Inbox with its count", async () => {
    render(<PinnedEdge />);
    const region = await edge();
    expect(region.className).toMatch(/\bw-8\b/);
    const inbox = await within(region).findByRole("button", { name: /^Inbox/ });
    const notes = within(region).getByRole("button", { name: /^Notes/ });
    for (const pin of [inbox, notes]) {
      expect(pin.querySelector("svg")).not.toBeNull();
      expect(pin.querySelector("[data-pin-caption]")).not.toBeNull();
    }
    expect(inbox.querySelector("[data-pin-caption]")?.textContent).toBe("Inbox");
    await waitFor(() => expect(inbox.querySelector("[data-pin-badge]")?.textContent).toBe("2"));
    expect(notes.querySelector("[data-pin-badge]")).toBeNull();
  });

  it("names the Inbox pin with its count at 14:02, and adds open while it shows", async () => {
    render(<PinnedEdge />);
    const region = await edge();
    const inbox = await within(region).findByRole("button", {
      name: "Inbox, 2 wait on you, pinned",
    });
    expect(within(region).getByRole("button", { name: "Notes, pinned" })).toBeTruthy();
    act(() => openPinOverlay(INBOX));
    expect(inbox).toHaveAccessibleName("Inbox, 2 wait on you, pinned, open");
  });
});

describe("a fourth pin", () => {
  beforeEach(() => {
    backend.pins = [INBOX, NOTES, DASHBOARD];
    localStorage.setItem("codesense.pinned-edge.seeded:acme:main", "1");
  });

  async function chooser() {
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toHaveLength(3));
    let result!: Promise<"pinned" | "cancelled">;
    act(() => {
      result = pinTile(STORY);
    });
    const menu = await screen.findByRole("menu", { name: "Pinned holds 3" });
    return { menu, result };
  }

  it("asks which to unpin: its rows are menu items named Unpin ‹pin›", async () => {
    const { menu } = await chooser();
    expect(within(menu).getByText("Unpin one to pin SV-1:")).toBeTruthy();
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining("Unpin"),
      expect.stringContaining("Unpin"),
      expect.stringContaining("Unpin"),
      "Cancel",
    ]);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label") ?? item.textContent),
    ).toEqual(["Unpin Inbox", "Unpin Notes", "Unpin usage", "Cancel"]);
  });

  it("is keyboard operable: the arrows move and Enter unpins that one, in one write", async () => {
    const { menu, result } = await chooser();
    const items = within(menu).getAllByRole("menuitem");
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    fireEvent.keyDown(items[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: "Enter" });
    await expect(result).resolves.toBe("pinned");
    expect(backend.writes).toEqual([[INBOX, DASHBOARD, STORY]]);
    expect(usePinnedEdge.getState().pins).toEqual([INBOX, DASHBOARD, STORY]);
    expect(screen.queryByRole("menu", { name: "Pinned holds 3" })).toBeNull();
  });

  it("cancels on Esc, writing nothing", async () => {
    const { menu, result } = await chooser();
    fireEvent.keyDown(within(menu).getAllByRole("menuitem")[0], { key: "Escape" });
    await expect(result).resolves.toBe("cancelled");
    expect(backend.writes).toEqual([]);
    expect(usePinnedEdge.getState().pins).toEqual([INBOX, NOTES, DASHBOARD]);
  });

  it("cancels from its Cancel row", async () => {
    const { menu, result } = await chooser();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Cancel" }));
    await expect(result).resolves.toBe("cancelled");
    expect(backend.writes).toEqual([]);
  });
});

describe("re-renders", () => {
  it("draws nothing again for a tab change that places no pin", async () => {
    let commits = 0;
    render(
      <Profiler id="edge" onRender={() => (commits += 1)}>
        <PinnedEdge />
      </Profiler>,
    );
    await within(await edge()).findByRole("button", { name: /^Inbox, 2 wait on you/ });
    await act(async () => {});
    const before = commits;
    act(() =>
      useTileCellTabs
        .getState()
        .update(
          getActiveTeamKey(),
          () => new Map([["cell-a", { keys: ["file:a.md", "file:b.md"], active: "file:a.md" }]]),
        ),
    );
    expect(commits).toBe(before);
  });
});

describe("pinTile", () => {
  it("pins a key with room in one write, and a pinned key again writes nothing", async () => {
    backend.pins = [INBOX];
    localStorage.setItem("codesense.pinned-edge.seeded:acme:main", "1");
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([INBOX]));
    await expect(pinTile(STORY)).resolves.toBe("pinned");
    expect(backend.writes).toEqual([[INBOX, STORY]]);
    await expect(pinTile(STORY)).resolves.toBe("pinned");
    expect(backend.writes).toHaveLength(1);
  });

  it("builds the list on the stored pins, even before the edge has read them", async () => {
    backend.pins = [INBOX, NOTES];
    expect(usePinnedEdge.getState().pins).toEqual([]);
    await expect(pinTile(STORY)).resolves.toBe("pinned");
    expect(backend.writes).toEqual([[INBOX, NOTES, STORY]]);
  });

  it("a refused write pins nothing", async () => {
    backend.pins = [INBOX];
    localStorage.setItem("codesense.pinned-edge.seeded:acme:main", "1");
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([INBOX]));
    backend.refuse = "no-org";
    await expect(pinTile(STORY)).resolves.toBe("cancelled");
    expect(usePinnedEdge.getState().pins).toEqual([INBOX]);
  });
});

describe("pinEdgeRow", () => {
  it("explains the row with room, gives the full edge's hint and the status line's after a pin", () => {
    expect(pinEdgeRow(DASHBOARD, [INBOX, NOTES])).toEqual({
      explanation: "Moves usage to the right edge, one click away; up to 3 pins",
      hint: null,
      full: false,
      pinned: "Pinned usage to the right edge",
    });
    expect(pinEdgeRow(STORY, [INBOX, NOTES, DASHBOARD])).toEqual({
      explanation: "Moves SV-1 to the right edge, one click away; up to 3 pins",
      hint: "Pinned holds 3: choose one to unpin",
      full: true,
      pinned: "Pinned SV-1 to the right edge",
    });
  });

  it("is never full for a key already pinned", () => {
    expect(pinEdgeRow(NOTES, [INBOX, NOTES, DASHBOARD]).full).toBe(false);
  });

  it("is the tile menu's Pinned edge row while the edge shows, and is gone once it unmounts", async () => {
    const { unmount } = render(<PinnedEdge />);
    await edge();
    const slot = pinEdgeSlot();
    expect(slot?.row(DASHBOARD)).toEqual(pinEdgeRow(DASHBOARD));
    expect(slot?.pin).toBe(pinTile);
    unmount();
    expect(pinEdgeSlot()).toBeNull();
  });
});

describe("placedAmong", () => {
  it("places a key that is a tile, or a tab of a cell in the tree, and no other", () => {
    const leaves = new Set([DASHBOARD, "cell:a"]);
    const held = [
      ["cell:a", STORY],
      ["cell:gone", NOTES],
    ] as const;
    expect(placedAmong([DASHBOARD, STORY, NOTES, INBOX], leaves, held)).toEqual([DASHBOARD, STORY]);
  });
});
