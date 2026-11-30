// SPDX-License-Identifier: MIT
/** A team rename through the real org and viewer stores: one registry rekey per rename, and
 *  `main` then finds the satellite under the new key. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn(() => Promise.resolve()),
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  pushViewerState: vi.fn(() => Promise.resolve()),
  getRepoPermissions: vi.fn(),
  parseGitRemote: vi.fn(),
  windowGetSlice: vi.fn(() => Promise.reject(new Error("no registry"))),
  windowRekeyTeam: vi.fn(),
  windowFocusOwner: vi.fn(() => Promise.resolve("pane-1")),
}));
vi.mock("@/shared/lib/commit-registry-edit", () => ({
  commitRegistryEdit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/shared/lib/get-current-user", () => ({
  getCurrentUser: vi.fn(() => ({ github_user_id: 42, github_username: "creator" })),
}));

import * as commands from "@/tauri/commands";
import type { Org } from "@/shared/types/domain";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { canonicalItemKey, itemKeyForTab } from "./item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "./owner-map";
import type { WindowSlice } from "./window-slice";

const rekeyCall = commands.windowRekeyTeam as ReturnType<typeof vi.fn>;
const focusCall = commands.windowFocusOwner as ReturnType<typeof vi.fn>;

const ROOT = "/fake/acme";
const OLD_PATH = `${ROOT}/old/content/a.md`;
const NEW_PATH = `${ROOT}/new/content/a.md`;
const NEW_KEY = itemKeyForTab("acme:new", { path: NEW_PATH });

function org(teams: string[]): Org {
  return {
    slug: "acme",
    display_name: "acme",
    created_at: "2026-01-01T00:00:00Z",
    org_root: ROOT,
    remote_url: null,
    config_flags: {},
    teams: teams.map((name) => ({ name, source_repos: [] })),
    people: [],
  };
}

function mainSliceWith(owners: Record<string, string>): WindowSlice {
  return {
    label: "main",
    kind: "main",
    number: 1,
    version: 9,
    layoutRef: null,
    items: [],
    pending: false,
    owners,
  };
}

beforeEach(() => {
  resetOwnerMapForTests();
  rekeyCall.mockReset().mockResolvedValue(mainSliceWith({ [canonicalItemKey(NEW_KEY)]: "pane-1" }));
  focusCall.mockClear();
  applyOwnerMap({ [canonicalItemKey(itemKeyForTab("acme:old", { path: OLD_PATH }))]: "pane-1" });
  useOrgStore.setState({
    orgs: [org(["old", "other"])],
    activeOrgSlug: "acme",
    activeTeamName: "other",
    hasUserIntent: true,
    stateLoaded: true,
  });
});

describe("a team rename in main @P1", () => {
  it("the UI rename and the registry event rekey the registry once", async () => {
    await Promise.all([
      useOrgStore.getState().renameTeam("old", "new"),
      useOrgStore.getState().applyOrgRegistryChange(org(["new", "other"]), {
        orgSlug: "acme",
        edit: "RenameTeam",
        previousTeam: "old",
        team: "new",
        principal: "A",
      }),
    ]);
    expect(rekeyCall).toHaveBeenCalledTimes(1);
    expect(rekeyCall).toHaveBeenCalledWith("acme:old", "acme:new", "old", "new");
  });

  it("opening the renamed file in main focuses the satellite that holds it", async () => {
    useViewerStore.setState({ stateLoaded: true });
    await useOrgStore.getState().applyTeamRename("acme", "old", "new");
    useViewerStore.getState().openFile("acme:new", `${ROOT}/new`, NEW_PATH);
    expect(focusCall).toHaveBeenCalledWith(NEW_KEY);
    expect(useViewerStore.getState().openTabs["acme:new"]?.map((t) => t.path) ?? []).not.toContain(
      NEW_PATH,
    );
  });
});
