// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/context-navigation", () => ({ beginContextNavigation: vi.fn() }));

const flags = vi.hoisted(() => ({ tiles: false }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flags.tiles }));

const foreman = vi.hoisted(() => ({
  land: vi.fn(async () => true),
  show: vi.fn(
    async (): Promise<{ shown: true } | { shown: false; reason: string }> => ({
      shown: true,
    }),
  ),
}));
vi.mock("@/features/viewer/lib/named-workspaces-app", () => ({
  landOnForeman: async () => (flags.tiles ? foreman.land() : false),
  showForemanWorkspace: foreman.show,
  // Settles false with tiles off, as the real one does.
  whenSavedWorkspacesReady: async () => flags.tiles,
}));

const defaults = vi.hoisted(() => ({ apply: vi.fn(async (_first: boolean) => false) }));
vi.mock("@/features/shell/slots/slot-defaults", () => ({
  applyFirstLaunchSlotDefaults: defaults.apply,
}));

const toasts = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

const opening = vi.hoisted(() => ({ fails: null as Error | null }));
vi.mock("@/shared/lib/open-file-in-team", async (actual) => {
  const real = await actual<typeof import("@/shared/lib/open-file-in-team")>();
  return {
    ...real,
    openFileInTeam: (...args: Parameters<typeof real.openFileInTeam>) => {
      if (opening.fails) throw opening.fails;
      return real.openFileInTeam(...args);
    },
  };
});

import {
  CODESENSE_DOCS_README,
  CODESENSE_DOCS_SETUP,
  CODESENSE_DOCS_SLUG,
  CODESENSE_DOCS_TEAM,
} from "@/shared/lib/codesense-docs";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { Org } from "@/shared/types/domain";

import { openForeman, openStartLanding, resetStartLanding } from "./open-foreman";

const DOCS_ROOT = "/home/u/CodeSense/docs";
const DOCS_TEAM_KEY = buildTeamKey(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM);
const FOREMAN = `${DOCS_ROOT}/getting-started/content/foreman/index.html`;
const README = `${DOCS_ROOT}/${CODESENSE_DOCS_README}`;

const org = (slug: string, root: string, team: string): Org =>
  ({ slug, display_name: slug, org_root: root, teams: [{ name: team }] }) as unknown as Org;
const docsOrg = org(CODESENSE_DOCS_SLUG, DOCS_ROOT, CODESENSE_DOCS_TEAM);
const acme = org("local/acme", "/home/u/acme", "core");

function connect(orgs: Org[], active: string | null, team: string | null) {
  useOrgStore.setState({ orgs, activeOrgSlug: active, activeTeamName: team });
}
function setting(on: boolean | undefined) {
  useViewerStore.setState({
    settings: { ...useViewerStore.getState().settings, openForemanOnStart: on },
  });
}
const paths = (teamKey: string) =>
  (useViewerStore.getState().openTabs[teamKey] ?? []).map((t) => t.path);

beforeEach(() => {
  flags.tiles = false;
  foreman.land.mockClear();
  foreman.show.mockClear();
  defaults.apply.mockClear();
  foreman.land.mockImplementation(async () => true);
  foreman.show.mockImplementation(async () => ({ shown: true }));
  toasts.info.mockClear();
  toasts.error.mockClear();
  opening.fails = null;
  resetStartLanding();
  useViewerStore.setState({ openTabs: {}, activeTab: {}, openedTeams: [] });
  setting(undefined);
});

describe("start-up routing", () => {
  it("zero user repos, setting on: opens the Foreman page, not the README", async () => {
    connect([docsOrg], null, null);
    await openStartLanding(README);
    expect(paths(DOCS_TEAM_KEY)).toEqual([FOREMAN]);
    expect(useViewerStore.getState().activeTab[DOCS_TEAM_KEY]).toBe(FOREMAN);
  });

  it("zero user repos, setting off: the README, as before", async () => {
    setting(false);
    connect([docsOrg], null, null);
    await openStartLanding(README);
    expect(paths(DOCS_TEAM_KEY)).toEqual([README]);
  });

  it("one user repo with restored tabs, setting on: the Foreman opens focused, the tabs stay", async () => {
    connect([docsOrg, acme], "local/acme", "core");
    const acmeKey = buildTeamKey("local/acme", "core");
    const acmeTabs = [{ path: "/home/u/acme/core/content/plan.md", name: "plan.md" }];
    useViewerStore.setState({
      openTabs: {
        [DOCS_TEAM_KEY]: [{ path: `${DOCS_ROOT}/restored.md`, name: "restored.md" }],
        [acmeKey]: acmeTabs,
      },
      activeTab: { [acmeKey]: acmeTabs[0].path },
    });
    await openStartLanding(README);
    expect(paths(DOCS_TEAM_KEY)).toEqual([`${DOCS_ROOT}/restored.md`, FOREMAN]);
    expect(useViewerStore.getState().activeTab[DOCS_TEAM_KEY]).toBe(FOREMAN);
    // The user's own team keeps its tabs and its active tab.
    expect(paths(acmeKey)).toEqual([acmeTabs[0].path]);
    expect(useViewerStore.getState().activeTab[acmeKey]).toBe(acmeTabs[0].path);
  });

  it("one user repo, setting off: nothing opens", async () => {
    setting(false);
    connect([docsOrg, acme], "local/acme", "core");
    await openStartLanding(README);
    expect(Object.values(useViewerStore.getState().openTabs).flat()).toEqual([]);
  });

  it("opens no setup tab on start, with the setting on or off", async () => {
    for (const on of [true, false]) {
      resetStartLanding();
      setting(on);
      useViewerStore.setState({ openTabs: {}, activeTab: {} });
      connect([docsOrg], null, null);
      await openStartLanding(README);
      const all = Object.values(useViewerStore.getState().openTabs).flat();
      expect(all.some((t) => t.path.includes("guide/index.html"))).toBe(false);
    }
  });

  it("a first launch opens the setup page instead, with the setting on or off", async () => {
    const setup = `${DOCS_ROOT}/getting-started/content/guide/index.html`;
    for (const on of [true, false]) {
      resetStartLanding();
      setting(on);
      useViewerStore.setState({ openTabs: {}, activeTab: {} });
      connect([docsOrg], null, null);
      await openStartLanding(README, true);
      expect(paths(DOCS_TEAM_KEY)).toEqual([setup]);
    }
  });

  it("lands once per start: a later org refresh does not reopen a closed tab", async () => {
    connect([docsOrg], null, null);
    await openStartLanding(README);
    useViewerStore.setState({ openTabs: {}, activeTab: {} });
    await openStartLanding(README);
    expect(paths(DOCS_TEAM_KEY)).toEqual([]);
  });

  it("does nothing until the docs repo is connected, then lands once it is", async () => {
    connect([acme], "local/acme", "core");
    await openStartLanding(README);
    expect(Object.values(useViewerStore.getState().openTabs).flat()).toEqual([]);
    connect([docsOrg, acme], "local/acme", "core");
    await openStartLanding(README);
    expect(paths(DOCS_TEAM_KEY)).toEqual([FOREMAN]);
  });
});

describe("one Foreman tab", () => {
  it("start, then the menu and the palette entries, focus the one tab", async () => {
    connect([docsOrg, acme], "local/acme", "core");
    await openStartLanding(README);
    useViewerStore.setState((s) => ({
      activeTab: { ...s.activeTab, [DOCS_TEAM_KEY]: `${DOCS_ROOT}/other.md` },
    }));
    await openForeman();
    await openForeman();
    expect(paths(DOCS_TEAM_KEY).filter((p) => p === FOREMAN)).toHaveLength(1);
    expect(useViewerStore.getState().activeTab[DOCS_TEAM_KEY]).toBe(FOREMAN);
    expect(useOrgStore.getState().activeOrgSlug).toBe(CODESENSE_DOCS_SLUG);
  });
});

describe("a Foreman entry that can't open says why", () => {
  it("while the docs repo isn't connected, with tiles on or off", async () => {
    for (const tiles of [false, true]) {
      flags.tiles = tiles;
      toasts.info.mockClear();
      connect([acme], "local/acme", "core");
      await openForeman();
      expect(toasts.info).toHaveBeenCalledWith(
        "The Foreman runs from the CodeSense docs, which aren't connected",
      );
      expect(foreman.show).not.toHaveBeenCalled();
      expect(Object.values(useViewerStore.getState().openTabs).flat()).toEqual([]);
    }
  });

  it("when its page fails to open", async () => {
    connect([docsOrg, acme], "local/acme", "core");
    opening.fails = new Error("the docs team isn't loaded");
    await openForeman();
    expect(toasts.error).toHaveBeenCalledWith(
      "Couldn't open the Foreman: the docs team isn't loaded",
    );
  });
});

// The show reads no slot: where the Foreman workspace draws, the bottom or main, is the window's
// primary area's (`foreman-workspace-app.test.ts`), and `foreman-workspace.spec.ts` in each tiles
// project.
describe("with tiles on, the Foreman workspace", () => {
  beforeEach(() => {
    flags.tiles = true;
  });

  it("is where a start lands, first launch included, and nothing opens a tab", async () => {
    for (const first of [false, true]) {
      resetStartLanding();
      foreman.land.mockClear();
      setting(false);
      connect([docsOrg, acme], "local/acme", "core");
      await openStartLanding(README, first);
      expect(foreman.land).toHaveBeenCalledTimes(1);
      expect(Object.values(useViewerStore.getState().openTabs).flat()).toEqual([]);
    }
  });

  it("places the first launch's slot defaults before landing, and main shows the setup page beside them", async () => {
    const order: string[] = [];
    defaults.apply.mockImplementationOnce(async (first) => {
      order.push(`defaults:${first}`);
      return true;
    });
    foreman.land.mockImplementationOnce(async () => {
      order.push("land");
      return true;
    });
    connect([docsOrg], null, null);
    await openStartLanding(README, true);
    expect(order).toEqual(["defaults:true", "land"]);
    expect(paths(DOCS_TEAM_KEY)).toEqual([`${DOCS_ROOT}/${CODESENSE_DOCS_SETUP}`]);
  });

  it("waits for the docs repo before landing", async () => {
    connect([acme], "local/acme", "core");
    await openStartLanding(README);
    expect(foreman.land).not.toHaveBeenCalled();
    connect([docsOrg, acme], "local/acme", "core");
    await openStartLanding(README);
    expect(foreman.land).toHaveBeenCalledTimes(1);
  });

  it("is what the identity menu, the palette and every other way to the Foreman show", async () => {
    connect([docsOrg, acme], "local/acme", "core");
    await openForeman();
    expect(foreman.show).toHaveBeenCalledTimes(1);
    expect(Object.values(useViewerStore.getState().openTabs).flat()).toEqual([]);
    expect(toasts.info).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("says why when it can't be shown", async () => {
    foreman.show.mockImplementation(async () => ({
      shown: false,
      reason: "the saved workspaces couldn't be read",
    }));
    connect([docsOrg, acme], "local/acme", "core");
    await openForeman();
    expect(toasts.error).toHaveBeenCalledWith(
      "Couldn't open the Foreman workspace: the saved workspaces couldn't be read",
    );
  });

  it("that couldn't be landed on leaves the start where it landed before", async () => {
    foreman.land.mockImplementation(async () => false);
    connect([docsOrg, acme], "local/acme", "core");
    await openStartLanding(README);
    expect(foreman.land).toHaveBeenCalledTimes(1);
    expect(Object.values(useViewerStore.getState().openTabs).flat()).not.toEqual([]);
  });
});
