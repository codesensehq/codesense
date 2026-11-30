// SPDX-License-Identifier: MIT
/** A file-nav rename of an item while a move carries it into `main`, through the real stores:
 *  the registry rekeys the move (`window_remap_item` answers `remapped`), so the item comes
 *  back at the new path. */
import "@/test/prefs-state-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn(() => Promise.resolve()),
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  pushViewerState: vi.fn(() => Promise.resolve()),
  checkPathExists: vi.fn(() => Promise.resolve(true)),
  windowGetSlice: vi.fn(() => Promise.reject(new Error("no registry"))),
  windowFocusOwner: vi.fn(() => Promise.resolve("pane-1")),
  windowRemapItem: vi.fn(),
  windowCloseItem: vi.fn(),
  windowReturning: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/shared/lib/current-window", async (orig) => ({
  ...(await orig<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => true,
}));

import * as commands from "@/tauri/commands";
import type { Org } from "@/shared/types/domain";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { canonicalItemKey, itemKeyForTab } from "./item-key";
import { receiveItemsReturned, resetWaitingItemsForTests } from "./items-returned";
import { applyOwnerMap, resetOwnerMapForTests } from "./owner-map";
import { remapItem } from "./remap";

const remapCall = commands.windowRemapItem as ReturnType<typeof vi.fn>;

const ROOT = "/fake/acme";
const TEAM = "acme:docs";
const OLD = `${ROOT}/docs/content/a.md`;
const NEW = `${ROOT}/docs/content/b.md`;

const org: Org = {
  slug: "acme",
  display_name: "acme",
  created_at: "2026-01-01T00:00:00Z",
  org_root: ROOT,
  remote_url: null,
  config_flags: {},
  teams: [{ name: "docs", source_repos: [] }],
  people: [],
};

const tabs = () => (useViewerStore.getState().openTabs[TEAM] ?? []).map((t) => t.path);

beforeEach(() => {
  resetOwnerMapForTests();
  resetWaitingItemsForTests();
  remapCall.mockReset().mockResolvedValue({ status: "remapped" });
  useViewerStore.setState({ stateLoaded: true, openTabs: {}, activeTab: {} });
  useOrgStore.setState({
    orgs: [org],
    discoveryComplete: true,
    activeOrgSlug: "acme",
    activeTeamName: "docs",
    hasUserIntent: true,
    stateLoaded: true,
  });
});

describe("a rename during a move into main @P1", () => {
  it("ends with main's tab at the new path", async () => {
    applyOwnerMap({ [canonicalItemKey(itemKeyForTab(TEAM, { path: OLD }))]: "pane-1" });
    await remapItem(TEAM, OLD, NEW);
    expect(remapCall).toHaveBeenCalledWith(TEAM, OLD, NEW);
    // The move commits: main's owner map drops the key, then the item comes back.
    applyOwnerMap({});
    await receiveItemsReturned({
      items: [itemKeyForTab(TEAM, { path: NEW })],
      reason: "move",
      seqs: [null],
    });
    await vi.waitFor(() => expect(tabs()).toEqual([NEW]));
  });
});
