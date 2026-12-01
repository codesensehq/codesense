// SPDX-License-Identifier: MIT
/**
 * A returned `tab` whose key `main` already has open with an unsaved edit (an item renamed in
 * the satellite onto a path `main` was editing, the dirty-rekey exception): it leaves one tab,
 * active, and the edit stays. With tiles off that is `openFile`'s exact-path match; with tiles on
 * the item opens through the tiles, which place a key they hold once.
 */
import "@/test/prefs-state-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({ on: false, tryOpenKeyInTiles: vi.fn(() => "opened") }));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  tileKeysOn: () => tiles.on,
  tryOpenKeyInTiles: tiles.tryOpenKeyInTiles,
}));
vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  windowGetSlice: vi.fn().mockRejectedValue(new Error("no registry")),
  windowFocusOwner: vi.fn().mockResolvedValue(null),
}));

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { itemKeyForTab } from "./item-key";
import { resetBootReturnForTests } from "./boot-return";
import { applyReturnedItems, resetWaitingItemsForTests } from "./items-returned";
import { resetOwnerMapForTests } from "./owner-map";

const TEAM = "acme:docs";
const DOC = "/acme/docs/content/guide.md";
const OTHER = "/acme/docs/content/other.md";
const KEY = itemKeyForTab(TEAM, { path: DOC });

const team = (name: string) => ({ name, source_repos: [] });
const tabs = () => (useViewerStore.getState().openTabs[TEAM] ?? []).map((t) => t.path);

beforeEach(() => {
  tiles.on = false;
  tiles.tryOpenKeyInTiles.mockClear();
  resetOwnerMapForTests();
  resetWaitingItemsForTests();
  resetBootReturnForTests();
  useOrgStore.setState({
    orgs: [
      {
        slug: "acme",
        display_name: "Acme",
        created_at: new Date(0).toISOString(),
        remote_url: null,
        config_flags: {},
        people: [],
        teams: [team("docs")],
        org_root: "/acme",
      },
    ],
    discoveryComplete: true,
    activeOrgSlug: "acme",
    activeTeamName: "docs",
  });
  // `main` has the key open with an unsaved edit, and another tab active.
  useViewerStore.setState({
    openTabs: {
      [TEAM]: [
        { path: DOC, name: "guide.md" },
        { path: OTHER, name: "other.md" },
      ],
    },
    activeTab: { [TEAM]: OTHER },
    editingDirtyPaths: { [TEAM]: [DOC] },
    stateLoaded: true,
  });
});

describe("a returned tab main has open with an unsaved edit", () => {
  it("leaves one tab, active, with its edit, with tiles off", () => {
    applyReturnedItems({ items: [KEY], reason: "move", seqs: [null] });
    expect(tabs()).toEqual([DOC, OTHER]);
    expect(useViewerStore.getState().activeTab[TEAM]).toBe(DOC);
    expect(useViewerStore.getState().editingDirtyPaths[TEAM]).toEqual([DOC]);
  });

  it("opens through the tiles with tiles on, and adds no viewer tab", () => {
    tiles.on = true;
    applyReturnedItems({ items: [KEY], reason: "move", seqs: [null] });
    expect(tiles.tryOpenKeyInTiles).toHaveBeenCalledExactlyOnceWith(TEAM, "doc:acme:docs/guide.md");
    expect(tabs()).toEqual([DOC, OTHER]);
    expect(useViewerStore.getState().editingDirtyPaths[TEAM]).toEqual([DOC]);
  });
});
