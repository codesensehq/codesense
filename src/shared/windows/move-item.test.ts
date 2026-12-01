// SPDX-License-Identifier: MIT
/**
 * Which item a move acts on (`move-item.ts`): a file tile's tab is the `tab` item of its
 * absolute content path, and back to the tile key the tiles (and their unsaved-edit guard)
 * hold it by; the palette's moves act on a satellite's item, or on `main`'s acting file tab,
 * else its active viewer tab.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ main: true, acting: null as string | null, tiles: true }));

vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => h.main,
  currentWebviewWindow: () => ({ listen: vi.fn(async () => () => {}) }),
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => h.tiles }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (importActual) => ({
  ...(await importActual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  actingTabTileOf: () => h.acting,
}));
vi.mock("@/tauri/commands", async (importActual) => ({
  ...(await importActual<typeof import("@/tauri/commands")>()),
  windowMoveItem: vi.fn(async () => ({ status: "started", moveId: "m1", target: "w2" })),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
import { windowMoveItem } from "@/tauri/commands";

import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";

import {
  focusedMoveItem,
  MOVE_ITEM_TO_MAIN_ACTION,
  MOVE_ITEM_TO_NEW_WINDOW_ACTION,
} from "./move-item";
import { resetMoveCommandsForTests } from "./move-commands";
import { installSliceSource } from "./slice";
import { itemKeyOfTileTab, tileKeyOfItem } from "./tile-tab-item";

const TEAM = "acme:docs";
const ROOT = "/home/me/work/acme/docs/content";
const PLAN = "doc:acme:docs/pages/plan.md";
const PLAN_ITEM = { kind: "tab", team: TEAM, id: `${ROOT}/pages/plan.md` };

beforeEach(async () => {
  h.main = true;
  h.acting = null;
  h.tiles = true;
  resetTileKeysForTests();
  await readTileKeysFlag();
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/home/me/work/acme", teams: [{ name: "docs" }] }] as never,
    activeOrgSlug: "acme",
    activeTeamName: "docs",
  });
});
afterEach(() => {
  vi.clearAllMocks();
  resetMoveCommandsForTests();
  useTileCellTabs.setState({ byTeam: {} });
  useViewerStore.setState({ activeTab: {} });
});

describe("a tile tab's item", () => {
  it("is a file tab's absolute content path, keyed by its team", () => {
    expect(itemKeyOfTileTab(TEAM, PLAN)).toEqual(PLAN_ITEM);
  });

  it("maps back to the tile key the tiles and their unsaved-edit guard hold it by", () => {
    // The guard keys a file tile by `tileKeyOf({kind:"file",...})`, its `doc:` leaf id.
    const guardKey = tileKeyOf({ kind: "file", org: "acme", team: "docs", path: "pages/plan.md" });
    expect(guardKey).toBe(PLAN);
    expect(tileKeyOfItem(itemKeyOfTileTab(TEAM, PLAN)!)).toBe(guardKey);
  });

  it.each([
    ["an agent", "agent:acme:docs/dev"],
    ["a shell", "term-1"],
    ["a dashboard", "dashboard:team:acme:docs/board"],
    ["another team's file", "doc:acme:ops/pages/plan.md"],
  ])("is none for %s", (_, key) => {
    expect(itemKeyOfTileTab(TEAM, key)).toBeNull();
  });

  it("is none before the team's org is loaded", () => {
    useOrgStore.setState({ orgs: [] });
    expect(itemKeyOfTileTab(TEAM, PLAN)).toBeNull();
  });

  it("has no tile key for a path outside the team's content, or a virtual tab", () => {
    expect(tileKeyOfItem({ ...PLAN_ITEM, id: "/elsewhere/plan.md" })).toBeNull();
    expect(tileKeyOfItem({ ...PLAN_ITEM, id: "virtual://inbox-message/acme/mail/7/Ada" })).toBe(
      null,
    );
  });
});

describe("the palette's moves", () => {
  it("act on main's acting tile's shown file tab", async () => {
    h.acting = "cell-1";
    useTileCellTabs.setState({
      byTeam: { [TEAM]: new Map([["cell-1", { keys: ["term-1", PLAN], active: PLAN }]]) },
    });
    expect(focusedMoveItem()).toEqual(PLAN_ITEM);
    expect(MOVE_ITEM_TO_NEW_WINDOW_ACTION.available?.()).toBe(true);
    expect(MOVE_ITEM_TO_NEW_WINDOW_ACTION.paletteLabel?.()).toBe("Move to New Window: plan.md");
    MOVE_ITEM_TO_NEW_WINDOW_ACTION.run();
    await vi.waitFor(() => expect(windowMoveItem).toHaveBeenCalledWith(PLAN_ITEM, "new"));
  });

  it("offer no Move to New Window with tiles off", async () => {
    h.tiles = false;
    resetTileKeysForTests();
    await readTileKeysFlag();
    useViewerStore.setState({ activeTab: { [TEAM]: PLAN_ITEM.id } });
    expect(MOVE_ITEM_TO_NEW_WINDOW_ACTION.available?.()).toBe(false);
  });

  it("offer nothing for an acting tile showing a shell", () => {
    h.acting = "cell-1";
    useTileCellTabs.setState({
      byTeam: { [TEAM]: new Map([["cell-1", { keys: ["term-1", PLAN], active: "term-1" }]]) },
    });
    expect(MOVE_ITEM_TO_NEW_WINDOW_ACTION.available?.()).toBe(false);
  });

  it("with no tile acting, act on the active viewer tab (an inbox message)", async () => {
    const message = "virtual://inbox-message/acme/mail/7/Ada";
    useViewerStore.setState({ activeTab: { [TEAM]: message } });
    expect(focusedMoveItem()).toEqual({ kind: "tab", team: TEAM, id: message });
    MOVE_ITEM_TO_NEW_WINDOW_ACTION.run();
    await vi.waitFor(() =>
      expect(windowMoveItem).toHaveBeenCalledWith({ kind: "tab", team: TEAM, id: message }, "new"),
    );
  });

  it("offer Move into Main Window only in a satellite, on its one item", async () => {
    expect(MOVE_ITEM_TO_MAIN_ACTION.available?.()).toBe(false);
    h.main = false;
    const uninstall = installSliceSource({
      current: () => ({ label: "w2", layoutRef: null, items: [PLAN_ITEM] }),
      subscribe: () => () => {},
    });
    try {
      expect(MOVE_ITEM_TO_MAIN_ACTION.available?.()).toBe(true);
      expect(MOVE_ITEM_TO_MAIN_ACTION.paletteLabel?.()).toBe("Move into Main Window: plan.md");
      MOVE_ITEM_TO_MAIN_ACTION.run();
      await vi.waitFor(() => expect(windowMoveItem).toHaveBeenCalledWith(PLAN_ITEM, "main"));
    } finally {
      uninstall();
    }
  });

  it("refuse a tab with an unsaved edit up front, with its reason, and ask nothing", async () => {
    h.acting = "cell-1";
    useTileCellTabs.setState({
      byTeam: { [TEAM]: new Map([["cell-1", { keys: [PLAN], active: PLAN }]]) },
    });
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: [PLAN_ITEM.id] } });
    const { toast } = await import("sonner");
    MOVE_ITEM_TO_NEW_WINDOW_ACTION.run();
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn’t move plan.md: it has an unsaved edit; finish or discard it first",
      ),
    );
    expect(windowMoveItem).not.toHaveBeenCalled();
    useViewerStore.setState({ editingDirtyPaths: {} });
  });
});
