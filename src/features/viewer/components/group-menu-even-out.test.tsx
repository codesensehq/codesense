// SPDX-License-Identifier: MIT
/** The workspace menu's Even out sizes: with tiles on it runs the ⌥⌘= key's own handler, as the
 *  tile ⋯ menu's row does; with tiles off it is not there. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@/test-utils";

const flag = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.tiles }));
const keys = vi.hoisted(() => ({ even: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  evenOutTiles: keys.even,
}));

import { useViewerStore } from "@/shared/stores/viewer-store";

import { GroupMenuButton } from "./group-menu-button";
import { seedStrip, storyWs, TEAM } from "./test-utils/open-work-strip";

function setTiles(on: boolean) {
  flag.tiles = on;
  useViewerStore.setState((s) => ({ terminalLayout: { ...s.terminalLayout, tiles: on } }));
}

async function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Group menu/ }), { key: "Enter" });
  return screen.findByRole("menu");
}

beforeEach(() => {
  keys.even.mockClear();
  seedStrip([storyWs("1")]);
});

describe("the workspace menu's Even out sizes", () => {
  it("runs the key's handler, with ⌥⌘= shown", async () => {
    setTiles(true);
    render(<GroupMenuButton teamKey={TEAM} />);
    await openMenu();
    const even = screen.getByRole("menuitem", { name: "Even out sizes" });
    expect(even.getAttribute("aria-keyshortcuts")).toBeTruthy();
    fireEvent.click(even);
    expect(keys.even).toHaveBeenCalledWith(TEAM);
  });

  it("is not there with tiles off", async () => {
    setTiles(false);
    render(<GroupMenuButton teamKey={TEAM} />);
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "Even out sizes" })).toBeNull();
  });
});
