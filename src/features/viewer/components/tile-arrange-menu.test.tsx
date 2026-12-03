// SPDX-License-Identifier: MIT
/** Arrange ▾: it names the layout the tiles show, Custom once a drag resized them, and each row
 *  runs its arrangement for the workspace's team; it is there only with two tiles or more. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@/test-utils";

vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));
const keys = vi.hoisted(() => ({ arrange: vi.fn(), even: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  arrangeTiles: keys.arrange,
  evenOutTiles: keys.even,
}));

import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { buildPresetTree, type MosaicNode } from "@/shared/tiling/mosaic-tree";

import { TileArrangeMenu } from "./tile-arrange-menu";

const TEAM = "acme:default";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const NOTES = "doc:acme:default/notes.md";
const PLAN = "doc:acme:default/plan.md";
const IDS = ["w1", NOTES, PLAN];

function seed(root: MosaicNode) {
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
  });
}

const trigger = () => screen.getByRole("button", { name: /^Arrange:/ });

async function openMenu() {
  fireEvent.keyDown(trigger(), { key: "Enter" });
  return screen.findByRole("menu");
}

beforeEach(() => {
  keys.arrange.mockClear();
  keys.even.mockClear();
});

describe("Arrange ▾", () => {
  it("names the layout the tiles show, and checks it in the menu", async () => {
    seed(buildPresetTree("rows", IDS)!);
    render(<TileArrangeMenu teamKey={TEAM} side="top" />);
    expect(trigger().textContent).toBe("Arrange: Stacked");
    await openMenu();
    expect(
      screen.getByRole("menuitemradio", { name: "Stacked" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("reads Custom after a drag resized the tiles, with no layout checked", async () => {
    seed(buildPresetTree("columns", IDS)!);
    render(<TileArrangeMenu teamKey={TEAM} side="top" />);
    expect(trigger().textContent).toBe("Arrange: Side by side");
    const dragged = { ...buildPresetTree("columns", IDS)!, sizes: [50, 25, 25] } as MosaicNode;
    useViewerStore
      .getState()
      .commitForegroundTileTree(TEAM, dragged, { gesture: "tile.resize" }, undefined, []);
    expect(await screen.findByText("Arrange: Custom")).toBeTruthy();
    await openMenu();
    for (const item of screen.getAllByRole("menuitemradio")) {
      expect(item.getAttribute("aria-checked")).toBe("false");
    }
  });

  it.each([
    ["Side by side", "columns"],
    ["Stacked", "rows"],
    ["Grid", "grid"],
  ])("%s arranges the team's tiles as %s", async (name, preset) => {
    seed({ ...buildPresetTree("columns", IDS)!, sizes: [50, 25, 25] } as MosaicNode);
    render(<TileArrangeMenu teamKey={TEAM} side="top" />);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
    expect(keys.arrange).toHaveBeenCalledWith(preset, TEAM);
  });

  it("Even out sizes evens the team's tiles, keeping the layout", async () => {
    seed({ ...buildPresetTree("columns", IDS)!, sizes: [50, 25, 25] } as MosaicNode);
    render(<TileArrangeMenu teamKey={TEAM} side="top" />);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Even out sizes/ }));
    expect(keys.even).toHaveBeenCalledWith(TEAM);
    expect(keys.arrange).not.toHaveBeenCalled();
  });

  it("heads the layouts with ⌘⇧L, and the button announces the key", async () => {
    seed(buildPresetTree("columns", IDS)!);
    render(<TileArrangeMenu teamKey={TEAM} side="top" />);
    expect(trigger().getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+L");
    await openMenu();
    expect(screen.getByTestId("tile-arrange-key").textContent).toBe("⌘⇧L");
  });

  it("offers Grid from three tiles only", async () => {
    seed(buildPresetTree("rows", ["w1", NOTES])!);
    render(<TileArrangeMenu teamKey={TEAM} side="top" />);
    await openMenu();
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "Side by side",
      "Stacked",
    ]);
  });

  it("is not there with one tile", () => {
    seed({ kind: "leaf", id: "w1" });
    render(<TileArrangeMenu teamKey={TEAM} side="top" />);
    expect(screen.queryByRole("button", { name: /^Arrange:/ })).toBeNull();
  });
});
