// SPDX-License-Identifier: MIT
/**
 * The pinned edge: the window's pins on the right, Inbox and Notes by default, each a 32 px strip
 * with its icon, its name as its tooltip and (the Inbox) its count; a pin past the third goes in at once and a
 * full bar says so; and the Move to row's text, read before any click.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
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

import { EMPTY_BAR_TOGGLE, PinnedEdge, pinTile } from "./pinned-edge";
import {
  BAR_FULL_LINE,
  BAR_RESTORE_REFUSED_LINE,
  emptiedByPerson,
  pinEdgeRow,
  placedAmong,
  replacePins,
  showPin,
  usePinnedEdge,
} from "@/features/shell/lib/pinned-edge-store";
import { pinEdgeSlot } from "@/features/viewer/lib/pin-edge-slot";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { WINDOW_PINS_MAX } from "@/shared/stores/window-pins";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";

const DASHBOARD = "dashboard:built-in:acme/usage";
const STORY = "story-page:DEMO-1";

const edge = () => screen.findByRole("complementary", { name: "Pinned" });

beforeEach(() => {
  resetWorld();
  resetStatusLineForTests();
  // The rail draws only while the right pane is open (SV-TW-331).
  useViewerStore.setState({ rightPaneOpen: true });
});

describe("the default edge", () => {
  it("seeds Inbox and Notes once at the first flag-on launch, on the right, in that order", async () => {
    render(<PinnedEdge />);
    const pins = within(await edge()).findAllByRole("button", { name: /pinned/ });
    expect((await pins).map((pin) => pin.dataset.pin)).toEqual([INBOX, NOTES]);
    expect(backend.writes).toEqual([[INBOX, NOTES]]);
  });

  it("seeds the defaults again when the pins read empty, whatever an older build recorded", async () => {
    // An older build recorded the first seed; the store now reads no pins (a lost or moved file).
    localStorage.setItem("codesense.pinned-edge.seeded:acme:main", "1");
    backend.pins = [];
    render(<PinnedEdge />);
    const pins = within(await edge()).findAllByRole("button", { name: /pinned/ });
    expect((await pins).map((pin) => pin.dataset.pin)).toEqual([INBOX, NOTES]);
    expect(backend.writes).toEqual([[INBOX, NOTES]]);
  });

  it("keeps a bar the person emptied empty, with its rail and toggle still drawn", async () => {
    backend.pins = [NOTES];
    const { unmount } = render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([NOTES]));
    await act(async () => {
      expect(await replacePins([])).toBe(true);
    });
    unmount();
    usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
    render(<PinnedEdge />);
    await waitFor(() => expect(commandsMock.windowPinsRead).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(backend.writes).toEqual([[]]);
    const rail = await edge();
    expect(within(rail).queryAllByRole("button", { name: /pinned/ })).toHaveLength(0);
    expect(within(rail).getByRole("button", { name: "Right bar" })).toHaveAttribute(
      "title",
      EMPTY_BAR_TOGGLE,
    );
  });

  it("an empty bar's toggle pins the defaults again and shows the first", async () => {
    backend.pins = [NOTES];
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([NOTES]));
    await act(async () => {
      await replacePins([]);
    });
    fireEvent.click(within(await edge()).getByRole("button", { name: "Right bar" }));
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([INBOX, NOTES]));
    expect(usePinnedEdge.getState().open).toBe(INBOX);
    // A pin again clears the record: a later empty read seeds the defaults.
    expect(emptiedByPerson("acme")).toBe(false);
  });

  it("says so on the status line when the store refuses an empty bar's defaults", async () => {
    backend.pins = [NOTES];
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([NOTES]));
    await act(async () => {
      await replacePins([]);
    });
    backend.refuse = "no-org";
    fireEvent.click(within(await edge()).getByRole("button", { name: "Right bar" }));
    await waitFor(() => expect(getStatusLineState().line?.text).toBe(BAR_RESTORE_REFUSED_LINE));
    expect(usePinnedEdge.getState().pins).toEqual([]);
    expect(usePinnedEdge.getState().open).toBeNull();
  });

  it("draws no rail and no toggle with no active org", async () => {
    useOrgStore.setState({ activeOrgSlug: null });
    render(<PinnedEdge />);
    await act(async () => {});
    expect(screen.queryByRole("complementary", { name: "Pinned" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Right bar" })).toBeNull();
    expect(commandsMock.windowPinsRead).not.toHaveBeenCalled();
  });

  it("draws each pin as a 32 px strip with its icon and no caption, the Inbox with its count", async () => {
    render(<PinnedEdge />);
    const region = await edge();
    expect(region.className).toMatch(/\bw-8\b/);
    const inbox = await within(region).findByRole("button", { name: /^Inbox/ });
    const notes = within(region).getByRole("button", { name: /^Notes/ });
    for (const pin of [inbox, notes]) {
      expect(pin.querySelector("svg")).not.toBeNull();
      expect(pin.querySelector("[data-pin-caption]")).toBeNull();
    }
    // The count loads the mock backend on first use, which can take past the default wait.
    await waitFor(() => expect(inbox.querySelector("[data-pin-badge]")?.textContent).toBe("2"), {
      timeout: 5000,
    });
    expect(inbox.textContent).toBe("2");
    expect(notes.textContent).toBe("");
    expect(notes.querySelector("[data-pin-badge]")).toBeNull();
  });

  it("shows a pin's name as its tooltip on focus", async () => {
    render(<PinnedEdge />);
    const notes = await within(await edge()).findByRole("button", { name: /^Notes/ });
    act(() => notes.focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe("Notes");
  });

  it("names the Inbox pin with its count at 14:02, and adds open while it shows", async () => {
    render(<PinnedEdge />);
    const region = await edge();
    const inbox = await within(region).findByRole("button", {
      name: "Inbox, 2 wait on you, pinned",
    });
    expect(within(region).getByRole("button", { name: "Notes, pinned" })).toBeTruthy();
    act(() => showPin(INBOX));
    expect(inbox).toHaveAccessibleName("Inbox, 2 wait on you, pinned, open");
  });
});

describe("past three pins", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `file:pin-${i}.md`);

  it("pins a fourth in one step, with no chooser", async () => {
    backend.pins = [INBOX, NOTES, DASHBOARD];
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toHaveLength(3));
    await expect(pinTile(STORY)).resolves.toBe("pinned");
    expect(backend.writes).toEqual([[INBOX, NOTES, DASHBOARD, STORY]]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("refuses a pin past the most the bar holds, and says so on the status line", async () => {
    backend.pins = many(WINDOW_PINS_MAX);
    backend.refuse = "full";
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toHaveLength(WINDOW_PINS_MAX));
    await expect(pinTile(STORY)).resolves.toBe("cancelled");
    expect(usePinnedEdge.getState().pins).toHaveLength(WINDOW_PINS_MAX);
    expect(getStatusLineState().line?.text).toBe(BAR_FULL_LINE);
    expect(BAR_FULL_LINE).toBe("The right bar holds 64 pins. Unpin one to add another.");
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
    render(<PinnedEdge />);
    await waitFor(() => expect(usePinnedEdge.getState().pins).toEqual([INBOX]));
    backend.refuse = "no-org";
    await expect(pinTile(STORY)).resolves.toBe("cancelled");
    expect(usePinnedEdge.getState().pins).toEqual([INBOX]);
  });
});

describe("pinEdgeRow", () => {
  it("explains the row with room, gives the full edge's hint and the status line's after a pin", () => {
    expect(pinEdgeRow(DASHBOARD, [INBOX, NOTES, STORY])).toEqual({
      explanation: "Moves usage to the right edge, one click away",
      hint: null,
      full: false,
      pinned: "Pinned usage to the right edge",
    });
    const full = Array.from({ length: WINDOW_PINS_MAX }, (_, i) => `file:pin-${i}.md`);
    expect(pinEdgeRow(STORY, full)).toEqual({
      explanation: "Moves DEMO-1 to the right edge, one click away",
      hint: "The right bar holds 64 pins. Unpin one to add another.",
      full: true,
      pinned: "Pinned DEMO-1 to the right edge",
    });
    expect(pinEdgeRow(STORY, full.slice(1)).full).toBe(false);
  });

  it("is never full for a key already pinned", () => {
    const full = [NOTES, ...Array.from({ length: WINDOW_PINS_MAX - 1 }, (_, i) => `file:${i}.md`)];
    expect(pinEdgeRow(NOTES, full).full).toBe(false);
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
