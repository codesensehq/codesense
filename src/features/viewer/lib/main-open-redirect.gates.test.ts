// SPDX-License-Identifier: MIT
/**
 * The openers the main workspace gates rather than redirects: with it on, the team landing page
 * opens nothing (the hidden viewer always reads empty), and History's files open nothing (a file
 * tile shows no commit's change yet). With it off, both open as before.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { navGitCommitFiles, navGitHistory } from "@/app/mock/handlers/nav-git-history";
import { ContextHistoryView } from "@/features/git-sync/components/context-history-view";
import {
  resetContextGitStoreForTests,
  useContextGitStore,
} from "@/features/git-sync/store/use-context-git-store";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { ContextRepoStatus, HistoryBranches } from "@/tauri/commands";

import { invalidateLandingPages, openTeamLandingPage } from "./team-landing-page";

const flag = vi.hoisted(() => ({ mainWorkspace: false }));
vi.mock("@/shared/lib/tiles-main-workspace", () => ({
  tilesMainWorkspaceEnabled: async () => flag.mainWorkspace,
}));

const cmd = vi.hoisted(() => ({
  contextRepoHistory: vi.fn(),
  getPublishSet: vi.fn(),
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  ...cmd,
}));
vi.mock("@/shared/hooks/use-avatar-packs", () => ({
  useAvatarPacks: () => ({ faces: undefined }),
}));

const TEAM = "acme:default";
const ORG = { slug: "acme", org_root: "/org" };
const LANDING_TEAM = { name: "default", source_repos: [] };
const README = "/org/default/content/README.md";

const STATUS: ContextRepoStatus = {
  branch: "main",
  headSha: "5a7a83a",
  hasUpstream: true,
  upstream: "origin/main",
  remoteProvider: "github",
  ahead: 0,
  behind: 0,
  sync: { state: "ok", lastSyncedAt: Date.now() },
  conflicts: [],
};

beforeEach(() => {
  flag.mainWorkspace = false;
  invalidateLandingPages();
  resetContextGitStoreForTests();
  useOrgStore.setState({
    orgs: [
      {
        slug: ORG.slug,
        display_name: ORG.slug,
        created_at: "2026-01-01T00:00:00Z",
        remote_url: null,
        config_flags: {},
        people: [],
        teams: [LANDING_TEAM],
        org_root: ORG.org_root,
      },
    ],
    activeOrgSlug: ORG.slug,
    activeTeamName: LANDING_TEAM.name,
  });
  useViewerStore.setState({
    stateLoaded: true,
    persistedStateRestored: true,
    openTabs: {},
    activeTab: {},
    tabDiff: {},
    layoutMode: null,
  });
  cmd.contextRepoHistory.mockImplementation((_root: string, branches: HistoryBranches) =>
    Promise.resolve(navGitHistory(branches, null, false, Date.now())),
  );
  cmd.getPublishSet.mockImplementation((_root: string, _ws: unknown, _pr: unknown, sha?: string) =>
    Promise.resolve(
      sha ? navGitCommitFiles(sha, false) : { buckets: [], general: { count: 0, files: [] } },
    ),
  );
  useContextGitStore.getState().put(TEAM, {
    orgRoot: "/org",
    changes: [],
    byPath: new Map(),
    status: STATUS,
    loading: false,
    historyMoves: 0,
  });
});

describe("the team landing page", () => {
  const resolve = vi.fn(async () => ({ kind: "found" as const, path: README }));
  const land = () => openTeamLandingPage({ org: ORG, team: LANDING_TEAM, fresh: true, resolve });

  it("opens nothing with the main workspace on, and never looks for the page", async () => {
    flag.mainWorkspace = true;
    resolve.mockClear();
    await expect(land()).resolves.toBe("skipped");
    expect(resolve).not.toHaveBeenCalled();
    expect(useViewerStore.getState().openTabs[buildTeamKey(ORG.slug, "default")]).toBeUndefined();
  });

  it("opens as before with it off", async () => {
    await expect(land()).resolves.toBe("opened");
    expect(useViewerStore.getState().openTabs[TEAM]?.map((t) => t.path)).toEqual([README]);
  });
});

describe("History's files", () => {
  const renderHistory = () =>
    render(
      createElement(ContextHistoryView, {
        teamKey: TEAM,
        navRepoPath: "/ctx",
        orgRoot: "/org",
        teamPrefix: null,
        status: STATUS,
        query: "",
        branches: { kind: "all" },
        onBranchesChange: () => {},
      }),
    );

  async function unfoldAFile() {
    renderHistory();
    await waitFor(() => expect(screen.getAllByTestId("history-commit").length).toBeGreaterThan(0));
    const merged = screen
      .getAllByTestId("history-commit")
      .find((el) => el.getAttribute("aria-label")?.includes("#23 Migrate dashboards"))!;
    fireEvent.click(merged);
    await waitFor(() => expect(screen.getAllByTestId("history-file").length).toBeGreaterThan(0));
    return screen.getAllByTestId("history-file")[0];
  }

  it("open nothing with the main workspace on: no click, double-click or Enter", async () => {
    flag.mainWorkspace = true;
    const file = await unfoldAFile();
    // The flag's read settles before the row is acted on.
    await act(async () => {});
    fireEvent.click(file);
    fireEvent.doubleClick(file);
    fireEvent.focus(file);
    fireEvent.keyDown(file, { key: "Enter" });
    expect(useViewerStore.getState().openTabs[TEAM] ?? []).toEqual([]);
    expect(file.className).not.toContain("cs-sidebar-hover");
  });

  it("open that commit's change in a tab with it off", async () => {
    const file = await unfoldAFile();
    expect(file.className).toContain("cs-sidebar-hover");
    fireEvent.click(file);
    expect(useViewerStore.getState().openTabs[TEAM]?.length).toBe(1);
  });
});
