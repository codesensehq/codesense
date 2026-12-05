// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM } from "@/shared/lib/codesense-docs";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { setMainOpenRedirect, useViewerStore } from "@/shared/stores/viewer-store";

import {
  openCodesenseDocs,
  openCodesenseDocsLanding,
  openCodesenseSetup,
} from "./codesense-docs-landing";

const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock("sonner", () => ({ toast: { info: toastInfo } }));
const tiles = vi.hoisted(() => ({
  openFileInTiles: vi.fn((..._: unknown[]) => false),
  openKeyInTiles: vi.fn((..._: unknown[]) => true),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openFileInTiles: tiles.openFileInTiles,
  openKeyInTiles: tiles.openKeyInTiles,
}));

const ROOT = "/home/.codesense/users/guest/codesense-docs";
const SETUP = `${ROOT}/getting-started/content/guide/index.html`;
const KEY = buildTeamKey(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM);
const docs = {
  slug: CODESENSE_DOCS_SLUG,
  display_name: "CodeSense Docs",
  org_root: ROOT,
  teams: [{ name: CODESENSE_DOCS_TEAM, source_repos: [] }],
};

describe("openCodesenseSetup", () => {
  beforeEach(() => {
    toastInfo.mockClear();
    useOrgStore.setState({
      orgs: [docs] as never,
      activeOrgSlug: null,
      activeTeamName: null,
      lastTeamByOrgSlug: {},
    });
    useViewerStore.setState({ openedTeams: [], activeTab: {}, openTabs: {}, layoutMode: null });
  });

  it("opens the setup page in the docs team and makes it the active tab", () => {
    expect(openCodesenseSetup()).toBe(true);
    expect(useOrgStore.getState().activeOrgSlug).toBe(CODESENSE_DOCS_SLUG);
    expect(useViewerStore.getState().activeTab[KEY]).toBe(SETUP);
  });

  it("reuses the tab it opened: a second open does not add another", () => {
    openCodesenseSetup();
    openCodesenseSetup({ resume: true });
    const tabs = useViewerStore.getState().openTabs[KEY] ?? [];
    expect(tabs.filter((tab) => tab.path === SETUP)).toHaveLength(1);
  });

  it("a resume carries the #resume route so a fresh launch says resume", () => {
    openCodesenseSetup({ resume: true });
    expect(useViewerStore.getState().fileHashRequests[KEY]).toEqual({
      path: SETUP,
      hash: "#resume",
    });
  });

  it("a landing keeps a full-screen CLI on; a person's open leaves it", () => {
    useViewerStore.setState({ layoutMode: "console", terminalVisible: true });
    openCodesenseSetup({ landing: true });
    expect(useViewerStore.getState().layoutMode).toBe("console");
    openCodesenseSetup();
    expect(useViewerStore.getState().layoutMode).not.toBe("console");
  });

  it("does nothing without the docs repo, and says so", () => {
    useOrgStore.setState({ orgs: [] });
    expect(openCodesenseSetup({ resume: true })).toBe(false);
    expect(useViewerStore.getState().activeTab[KEY]).toBeUndefined();
    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining("docs aren't connected"));
  });

  it("with the docs connected but their team not selectable, it says that, not that the docs are missing", () => {
    const real = useOrgStore.getState().setActiveTeamIn;
    useOrgStore.setState({ setActiveTeamIn: () => {} } as never);
    expect(openCodesenseSetup({ resume: true })).toBe(false);
    useOrgStore.setState({ setActiveTeamIn: real });
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo).toHaveBeenCalledWith("Couldn't open the setup page");
  });

  it("a landing without the docs repo stays quiet", () => {
    useOrgStore.setState({ orgs: [] });
    expect(openCodesenseSetup({ landing: true })).toBe(false);
    expect(toastInfo).not.toHaveBeenCalled();
  });
});

describe("openCodesenseDocsLanding", () => {
  it("opens the page as a landing, in the docs team", () => {
    useOrgStore.setState({ orgs: [docs] as never, activeOrgSlug: null, activeTeamName: null });
    useViewerStore.setState({
      openedTeams: [],
      activeTab: {},
      openTabs: {},
      layoutMode: "console",
      terminalVisible: true,
    });
    openCodesenseDocsLanding(`${ROOT}/getting-started/content/README.html`);
    expect(useViewerStore.getState().activeTab[KEY]).toBe(
      `${ROOT}/getting-started/content/README.html`,
    );
    expect(useViewerStore.getState().layoutMode).toBe("console");
  });
});

describe("openCodesenseDocs", () => {
  beforeEach(() => {
    toastInfo.mockClear();
    useOrgStore.setState({
      orgs: [docs] as never,
      activeOrgSlug: "acme",
      activeTeamName: "widgets",
      lastTeamByOrgSlug: {},
    });
    useViewerStore.setState({ openedTeams: [], activeTab: {}, openTabs: {}, layoutMode: null });
  });

  it("opens the docs README in the docs team, switching the window to the docs repo", () => {
    expect(openCodesenseDocs()).toBe(true);
    expect(useOrgStore.getState().activeOrgSlug).toBe(CODESENSE_DOCS_SLUG);
    expect(useViewerStore.getState().activeTab[KEY]).toBe(
      `${ROOT}/getting-started/content/README.html`,
    );
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("with no docs placed, opens nothing and says the docs aren't installed", () => {
    useOrgStore.setState({ orgs: [] });
    expect(openCodesenseDocs()).toBe(false);
    expect(useOrgStore.getState().activeOrgSlug).toBe("acme");
    expect(useViewerStore.getState().activeTab[KEY]).toBeUndefined();
    expect(toastInfo).toHaveBeenCalledWith("CodeSense docs aren't installed");
  });
});

describe("with main's slot on", () => {
  const redirected: [string, string][] = [];
  beforeEach(() => {
    toastInfo.mockClear();
    redirected.length = 0;
    setMainOpenRedirect((teamKey, path) => {
      redirected.push([teamKey, path]);
      return true;
    });
    useOrgStore.setState({
      orgs: [docs, { slug: "acme", org_root: "/orgs/acme", teams: [{ name: "core" }] }] as never,
      activeOrgSlug: "acme",
      activeTeamName: "core",
      lastTeamByOrgSlug: {},
    });
    useViewerStore.setState((s) => ({
      openedTeams: [],
      activeTab: {},
      openTabs: {},
      terminalLayout: { ...s.terminalLayout, bottomSlot: true, mainSlot: true },
    }));
  });
  afterEach(() => {
    setMainOpenRedirect(null);
    useViewerStore.setState((s) => ({
      terminalLayout: { ...s.terminalLayout, bottomSlot: false, mainSlot: false },
    }));
  });

  it("Help docs, setup and the landing open as the docs team's pages in main, with no team switch", () => {
    expect(openCodesenseDocs()).toBe(true);
    expect(openCodesenseSetup()).toBe(true);
    openCodesenseDocsLanding(SETUP);
    expect(useOrgStore.getState()).toMatchObject({ activeOrgSlug: "acme", activeTeamName: "core" });
    expect(redirected.map(([team]) => team)).toEqual([KEY, KEY, KEY]);
    expect(redirected[1]![1]).toBe(SETUP);
    expect(useViewerStore.getState().openTabs).toEqual({});
  });

  it("with no team showing yet, the first launch selects the docs team as today", () => {
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
    openCodesenseDocsLanding(SETUP);
    expect(useOrgStore.getState().activeOrgSlug).toBe(CODESENSE_DOCS_SLUG);
    expect(redirected).toEqual([[KEY, SETUP]]);
  });
});

describe("openCodesenseDocs with the tiles on", () => {
  const README = `${ROOT}/getting-started/content/README.html`;
  const OPEN = `doc:${KEY}/getting-started/content/guide/index.html`;
  beforeEach(() => {
    toastInfo.mockClear();
    tiles.openFileInTiles.mockReset().mockReturnValue(true);
    tiles.openKeyInTiles.mockReset().mockReturnValue(true);
    useTileCellTabs.setState({ byTeam: {} });
    useOrgStore.setState({
      orgs: [docs, { slug: "acme", org_root: "/orgs/acme", teams: [{ name: "core" }] }] as never,
      activeOrgSlug: "acme",
      activeTeamName: "core",
      lastTeamByOrgSlug: {},
    });
    useViewerStore.setState({ openedTeams: [], activeTab: {}, openTabs: {} });
  });

  it("opens the README as a file tab keyed by the docs team, without switching the window", () => {
    const setActiveTeamIn = vi.spyOn(useOrgStore.getState(), "setActiveTeamIn");
    expect(openCodesenseDocs()).toBe(true);
    expect(tiles.openFileInTiles).toHaveBeenCalledWith("acme:core", README, undefined, {
      keyTeam: KEY,
    });
    expect(setActiveTeamIn).not.toHaveBeenCalled();
    expect(useOrgStore.getState()).toMatchObject({ activeOrgSlug: "acme", activeTeamName: "core" });
    expect(useViewerStore.getState().openTabs).toEqual({});
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("focuses a docs tab already open, at the page it is on, and opens no second one", () => {
    useTileCellTabs
      .getState()
      .update(
        "acme:core",
        () => new Map([["a", { keys: ["doc:acme:core/x.md", OPEN], active: OPEN }]]),
      );
    expect(openCodesenseDocs()).toBe(true);
    expect(tiles.openKeyInTiles).toHaveBeenCalledWith("acme:core", OPEN);
    expect(tiles.openFileInTiles).not.toHaveBeenCalled();
  });

  it("falls back to the docs team's own tab when no tile takes it", () => {
    tiles.openFileInTiles.mockReturnValue(false);
    expect(openCodesenseDocs()).toBe(true);
    expect(useOrgStore.getState().activeOrgSlug).toBe(CODESENSE_DOCS_SLUG);
    expect(useViewerStore.getState().activeTab[KEY]).toBe(README);
  });

  it("still says the docs aren't installed when there are none", () => {
    useOrgStore.setState({ orgs: [] });
    expect(openCodesenseDocs()).toBe(false);
    expect(tiles.openFileInTiles).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledWith("CodeSense docs aren't installed");
  });
});
