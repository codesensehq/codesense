// SPDX-License-Identifier: MIT
/** A team deletion through the real org and viewer stores: in `main` the registry gives the
 *  team's satellite items back first (`window_team_removed`), then `closeTeam` runs. */
import "@/test/prefs-state-fixture";
import { renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

let main = true;
const listeners = new Map<string, (event: { payload: unknown }) => void>();

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn(() => Promise.resolve()),
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  pushViewerState: vi.fn(() => Promise.resolve()),
  checkPathExists: vi.fn(() => Promise.resolve(true)),
  getRepoPermissions: vi.fn(),
  parseGitRemote: vi.fn(),
  windowGetSlice: vi.fn(() => Promise.reject(new Error("no registry"))),
  windowFocusOwner: vi.fn(() => Promise.resolve("pane-1")),
  windowTeamRemoved: vi.fn(),
  windowReturning: vi.fn(),
  windowHandOffAck: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/shared/lib/commit-registry-edit", () => ({
  commitRegistryEdit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/shared/lib/get-current-user", () => ({
  getCurrentUser: vi.fn(() => ({ github_user_id: 42, github_username: "creator" })),
}));
vi.mock("@/shared/lib/current-window", async (orig) => ({
  ...(await orig<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => main,
  currentWebviewWindow: () => ({
    listen: (event: string, handler: (event: { payload: unknown }) => void) => {
      listeners.set(event, handler);
      return Promise.resolve(() => {});
    },
  }),
}));

import * as commands from "@/tauri/commands";
import { logger } from "@/shared/lib/logger";
import type { Org } from "@/shared/types/domain";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { resetBootReturnForTests, takeAppliedSeqs } from "./boot-return";
import { itemKeyForTab } from "./item-key";
import { receiveItemsReturned, resetWaitingItemsForTests } from "./items-returned";
import { resetOwnerMapForTests } from "./owner-map";
import { useMainWindowMoves } from "./use-main-window-moves";
import { ITEMS_RETURNED_EVENT, type ItemsReturned } from "./window-slice";

const removedCall = commands.windowTeamRemoved as ReturnType<typeof vi.fn>;
const journal = commands.windowReturning as ReturnType<typeof vi.fn>;
const notices = vi.spyOn(toast, "info").mockImplementation(() => "");
const warns = vi.spyOn(logger, "warn").mockImplementation(() => {});

const ROOT = "/fake/acme";
const DOC = `${ROOT}/docs/content/a.md`;
const DOC_B = `${ROOT}/docs/content/b.md`;

const realCloseTeam = useViewerStore.getState().closeTeam;
const closeTeam = vi.fn((...args: Parameters<typeof realCloseTeam>) => realCloseTeam(...args));

function org(teams: { name: string; archived?: boolean }[]): Org {
  return {
    slug: "acme",
    display_name: "acme",
    created_at: "2026-01-01T00:00:00Z",
    org_root: ROOT,
    remote_url: null,
    config_flags: {},
    teams: teams.map((t) => ({ source_repos: [], ...t })),
    people: [],
  };
}

const deleteEvent = (teams: string[]) =>
  useOrgStore.getState().applyOrgRegistryChange(org(teams.map((name) => ({ name }))), {
    orgSlug: "acme",
    edit: "DeleteTeam",
    team: "docs",
    principal: "A",
  });

const tabs = (teamKey: string) =>
  (useViewerStore.getState().openTabs[teamKey] ?? []).map((t) => t.path);

beforeEach(() => {
  main = true;
  listeners.clear();
  notices.mockClear();
  warns.mockClear();
  closeTeam.mockClear();
  removedCall.mockReset().mockResolvedValue([]);
  journal.mockReset().mockResolvedValue([]);
  resetOwnerMapForTests();
  resetWaitingItemsForTests();
  resetBootReturnForTests();
  useViewerStore.setState({ closeTeam, stateLoaded: true, openTabs: {}, activeTab: {} });
  useOrgStore.setState({
    orgs: [org([{ name: "general" }, { name: "docs" }])],
    discoveryComplete: true,
    activeOrgSlug: "acme",
    activeTeamName: "general",
    hasUserIntent: true,
    stateLoaded: true,
  });
});

describe("a team deletion in main @P1", () => {
  it("sends window_team_removed once, with the team, before closeTeam runs", async () => {
    await Promise.all([useOrgStore.getState().deleteTeam("docs"), deleteEvent(["general"])]);
    expect(removedCall).toHaveBeenCalledTimes(1);
    expect(removedCall).toHaveBeenCalledWith(["acme:docs"]);
    expect(closeTeam).toHaveBeenCalledWith("acme:docs");
    expect(removedCall.mock.invocationCallOrder[0]).toBeLessThan(
      closeTeam.mock.invocationCallOrder[0]!,
    );
  });

  it("a slow call is awaited before closeTeam", async () => {
    let answer: (keys: unknown[]) => void = () => {};
    removedCall.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const deletion = useOrgStore.getState().deleteTeam("docs");
    await vi.waitFor(() => expect(removedCall).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(closeTeam).not.toHaveBeenCalled();
    answer([]);
    await deletion;
    expect(closeTeam).toHaveBeenCalledWith("acme:docs");
  });

  it("a rejected call is logged and closeTeam still runs", async () => {
    removedCall.mockRejectedValueOnce(new Error("registry gone"));
    await useOrgStore.getState().deleteTeam("docs");
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("registry gone"));
    expect(closeTeam).toHaveBeenCalledWith("acme:docs");
    expect(useOrgStore.getState().orgs[0]!.teams.map((t) => t.name)).toEqual(["general"]);
  });

  it("a satellite sends nothing and closes its own state for the team", async () => {
    main = false;
    await deleteEvent(["general"]);
    expect(removedCall).not.toHaveBeenCalled();
    expect(closeTeam).toHaveBeenCalledWith("acme:docs");
  });

  it("the team's returned tab items do not open in main, and one notice lists them", async () => {
    removedCall.mockImplementationOnce(async (teams: string[]) => {
      const keys = [
        itemKeyForTab(teams[0]!, { path: DOC }),
        itemKeyForTab(teams[0]!, { path: DOC_B }),
      ];
      await receiveItemsReturned({ items: keys, reason: "removed_team", seqs: [null, null] });
      return keys;
    });
    await useOrgStore.getState().deleteTeam("docs");
    expect(tabs("acme:docs")).toEqual([]);
    expect(notices.mock.calls).toEqual([["Closed 2 items of docs: the team was removed"]]);
  });

  it("deleting an org's last team confirms its removed_team seq", async () => {
    useOrgStore.setState({ orgs: [org([{ name: "docs" }])], activeTeamName: "docs" });
    const returned = itemKeyForTab("acme:docs", { path: DOC });
    journal.mockResolvedValue([{ seq: 7, key: returned }]);
    removedCall.mockImplementationOnce(async () => {
      await receiveItemsReturned({ items: [returned], reason: "removed_team", seqs: [7] });
      return [returned];
    });
    await deleteEvent([]);
    expect(useOrgStore.getState().orgs[0]!.teams).toEqual([]);
    expect(takeAppliedSeqs()).toEqual([7]);
  });
});

describe("nothing else sends window_team_removed @P1", () => {
  it("a discovery drop of the team", () => {
    useOrgStore.getState().setOrgs([org([{ name: "general" }])]);
    expect(removedCall).not.toHaveBeenCalled();
  });

  it("a profile switch or a logout dropping every org", () => {
    useOrgStore.getState().setOrgs([]);
    useOrgStore.getState().clearActive();
    expect(removedCall).not.toHaveBeenCalled();
  });

  it("archiving the team", async () => {
    await useOrgStore.getState().setTeamArchived("docs", true);
    expect(removedCall).not.toHaveBeenCalled();
    expect(closeTeam).not.toHaveBeenCalled();
  });
});

describe("main's items-returned listener @P1", () => {
  it("a seq the journal does not hold confirms nothing, and events apply in the order they came", async () => {
    renderHook(() => useMainWindowMoves());
    const hear = listeners.get(ITEMS_RETURNED_EVENT);
    expect(hear).toBeDefined();
    let read: (entries: unknown[]) => void = () => {};
    journal.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
    const first: ItemsReturned = {
      items: [itemKeyForTab("acme:docs", { path: DOC })],
      reason: "close",
      seqs: [99],
    };
    const second: ItemsReturned = {
      items: [itemKeyForTab("acme:docs", { path: DOC_B })],
      reason: "close",
      seqs: [null],
    };
    hear!({ payload: first });
    hear!({ payload: second });
    await Promise.resolve();
    expect(tabs("acme:docs")).toEqual([]);
    read([{ seq: 98, key: itemKeyForTab("acme:docs", { path: DOC }) }]);
    await vi.waitFor(() => expect(tabs("acme:docs")).toEqual([DOC, DOC_B]));
    expect(takeAppliedSeqs()).toEqual([]);
  });
});
