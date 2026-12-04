// SPDX-License-Identifier: MIT
/**
 * `main`'s side of a move with tiles on (`hand-off.ts`, `items-returned.ts`): a file tile's tab
 * lets go through the tiles' close, an abort puts it back in its cell (or, with its place gone,
 * where a tab opens now), and an item coming back opens as a tile tab. With tiles off, or for a
 * tab no tile holds, the viewer tab path runs as before. The tile ops themselves are pinned in
 * `tile-key-actions.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({
  on: true,
  held: true,
  entry: {
    scopeId: "acme:docs|w1",
    entry: { kind: "tab", tab: "doc:acme:docs/pages/plan.md", tileKey: "cell-1" },
  } as unknown,
  backFits: true,
  letTileTabGo: vi.fn(),
  takeTileTabBack: vi.fn(),
  tryOpenKeyInTiles: vi.fn(),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  tileKeysOn: () => tiles.on,
  holdsTileTab: () => tiles.held,
  letTileTabGo: tiles.letTileTabGo,
  takeTileTabBack: tiles.takeTileTabBack,
  tryOpenKeyInTiles: tiles.tryOpenKeyInTiles,
}));
vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  windowReturning: vi.fn().mockResolvedValue([]),
}));

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { createHandOff, mainTabSide } from "./hand-off";
import { openItemTab } from "./items-returned";

const TEAM = "acme:docs";
const PLAN = "doc:acme:docs/pages/plan.md";
const ITEM = { kind: "tab", team: TEAM, id: "/home/me/work/acme/docs/content/pages/plan.md" };

/** `main`'s tab side, whose `record` always runs. */
const mainSide = () => mainTabSide() as Required<ReturnType<typeof mainTabSide>>;

beforeEach(() => {
  tiles.on = true;
  tiles.held = true;
  tiles.backFits = true;
  tiles.letTileTabGo.mockImplementation(() => tiles.entry);
  tiles.takeTileTabBack.mockImplementation(() => tiles.backFits);
  tiles.tryOpenKeyInTiles.mockImplementation(() => "opened");
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/home/me/work/acme", teams: [{ name: "docs" }] }] as never,
  });
});
afterEach(() => {
  vi.clearAllMocks();
  useViewerStore.setState({ openTabs: {}, activeTab: {}, editingDirtyPaths: {} });
});

describe("main lets a file tile's tab go", () => {
  it("through the tiles' close, and an abort takes it back in its cell", () => {
    const close = vi.spyOn(useViewerStore.getState(), "closeTab");
    const side = mainSide();
    const place = side.record(ITEM);
    expect(side.letGo(ITEM, place)).toBe(true);
    expect(tiles.letTileTabGo).toHaveBeenCalledWith(TEAM, PLAN);
    expect(close).not.toHaveBeenCalled();
    side.takeBack(ITEM, place);
    // It goes back to the scope that let it go, a workspace's own tree here.
    expect(tiles.takeTileTabBack).toHaveBeenCalledWith(tiles.entry);
    expect(tiles.tryOpenKeyInTiles).not.toHaveBeenCalled();
  });

  it("opens it where a tab opens now when its place is gone", () => {
    tiles.backFits = false;
    const side = mainSide();
    const place = side.record(ITEM);
    side.letGo(ITEM, place);
    side.takeBack(ITEM, place);
    expect(tiles.tryOpenKeyInTiles).toHaveBeenCalledWith(TEAM, PLAN);
  });

  it.each([
    ["every tile is full", () => tiles.tryOpenKeyInTiles.mockImplementation(() => "full")],
    ["the tiles were turned off after it let go", () => (tiles.on = false)],
  ])("opens it as a viewer tab when its place is gone and %s", (_, arrange) => {
    tiles.backFits = false;
    const open = vi.spyOn(useViewerStore.getState(), "openFile");
    const side = mainSide();
    const place = side.record(ITEM);
    side.letGo(ITEM, place);
    arrange();
    side.takeBack(ITEM, place);
    expect(open).toHaveBeenCalledWith(TEAM, expect.any(String), ITEM.id, { keepLayout: true });
  });

  it("says the tab was closed, not that it has an unsaved edit, when no tile holds it any more", async () => {
    tiles.letTileTabGo.mockImplementation(() => null);
    const side = mainSide();
    expect(side.letGo(ITEM, side.record(ITEM))).toBe("gone");
    const ack = vi.fn(async () => "aborted" as const);
    await createHandOff(mainTabSide(), ack).onHandOff({
      key: ITEM,
      moveId: "m1",
      budgetMs: 0,
      origin: "push",
    });
    expect(ack).toHaveBeenCalledWith({ moveId: "m1", ok: false, reason: "gone" });
  });

  it("keeps a tab whose edit began during the flush, and says why", () => {
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: [ITEM.id] } });
    const side = mainSide();
    expect(side.letGo(ITEM, side.record(ITEM))).toBe("dirty");
    expect(tiles.letTileTabGo).not.toHaveBeenCalled();
  });

  it.each([
    ["with tiles off", () => (tiles.on = false)],
    ["for a tab no tile holds", () => (tiles.held = false)],
  ])("closes the viewer tab as before %s", (_, arrange) => {
    arrange();
    const close = vi.spyOn(useViewerStore.getState(), "closeTab");
    const side = mainSide();
    side.letGo(ITEM, side.record(ITEM));
    expect(tiles.letTileTabGo).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(TEAM, expect.any(String), ITEM.id);
  });
});

describe("an item coming back to main", () => {
  it("opens as a tile tab with tiles on", () => {
    const open = vi.spyOn(useViewerStore.getState(), "openFile");
    openItemTab(ITEM, "repo");
    expect(tiles.tryOpenKeyInTiles).toHaveBeenCalledWith(TEAM, PLAN);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ["with tiles off", () => (tiles.on = false)],
    ["with no tiles shown", () => tiles.tryOpenKeyInTiles.mockImplementation(() => "off")],
    ["with every tile full", () => tiles.tryOpenKeyInTiles.mockImplementation(() => "full")],
  ])("opens as a viewer tab %s", (_, arrange) => {
    arrange();
    const open = vi.spyOn(useViewerStore.getState(), "openFile");
    openItemTab(ITEM, "repo");
    expect(open).toHaveBeenCalledWith(TEAM, "repo", ITEM.id, { keepLayout: true });
  });
});
