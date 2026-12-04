// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  active: "acme:core" as string | null,
  opened: true,
  switches: [] as string[],
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  openFileInTiles: vi.fn(() => h.opened),
  openKeyInTiles: vi.fn(() => h.opened),
}));
vi.mock("@/shared/lib/team-key", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/team-key")>()),
  getActiveTeamKey: () => h.active,
}));
vi.mock("@/features/viewer/lib/context-switch", () => ({
  switchContext: ({ teamKey }: { teamKey: string }) => h.switches.push(teamKey),
}));

import { PRIVATE_FILE_OFF, openInMain } from "./main-open-redirect";
import { openFileInTiles, openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { openManagementTab } from "@/shared/lib/open-management-tab";
import { openFileInTeam } from "@/shared/lib/open-file-in-team";
import { useOrgStore } from "@/shared/stores/org-store";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { setMainOpenRedirect, useViewerStore } from "@/shared/stores/viewer-store";

const DOC = "/orgs/acme/core/content/notes/plan.md";
const OTHER = "/orgs/acme/ops/content/runbook.md";
const MINE = "/home/me/.codesense/users/7/scratch/all-orgs/draft.md";

/** Main's slot on (both flags mirrored) or off. */
function mainSlot(on: boolean, bottom = on) {
  useViewerStore.setState((s) => ({
    terminalLayout: { ...s.terminalLayout, bottomSlot: bottom, mainSlot: on },
  }));
}
const tabs = () => useViewerStore.getState().openTabs;
const tiles = vi.mocked(openFileInTiles);
const pages = vi.mocked(openKeyInTiles);

beforeEach(() => {
  setMainOpenRedirect(openInMain);
  useViewerStore.setState({ openTabs: {}, activeTab: {} });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "core" });
});

afterEach(() => {
  setMainOpenRedirect(null);
  mainSlot(false);
  tiles.mockClear();
  pages.mockClear();
  Object.assign(h, { active: "acme:core", opened: true, switches: [] });
  resetStatusLineForTests();
});

describe("viewer opens with main's slot on", () => {
  it("open a file as a tile in main and add no viewer tab", () => {
    mainSlot(true);
    useViewerStore.getState().openFile("acme:core", "", DOC);
    useViewerStore.getState().openFilePreview("acme:core", "", DOC);
    expect(tiles.mock.calls).toEqual([
      ["acme:core", DOC, undefined, { preview: false, focus: true }],
      ["acme:core", DOC, undefined, { preview: true, focus: true }],
    ]);
    expect(tabs()).toEqual({});
  });

  it("drop the anchor, and leave the keyboard alone for an open the user did not ask for", () => {
    mainSlot(true);
    useViewerStore.getState().openFilePreview("acme:core", "", DOC, { hash: "goals" });
    useViewerStore.getState().openFile("acme:core", "", DOC, { keepLayout: true });
    expect(tiles.mock.calls).toEqual([
      ["acme:core", DOC, undefined, { preview: true, focus: true }],
      ["acme:core", DOC, undefined, { preview: false, focus: false }],
    ]);
    expect(useViewerStore.getState().fileHashRequests ?? {}).not.toHaveProperty("acme:core");
  });

  it("open another team's file in main's team, with no team switch", () => {
    mainSlot(true);
    openFileInTeam({ org: "acme", team: "ops", path: OTHER });
    openFileInTeam({ org: "acme", team: "ops", path: OTHER }, { newTab: true });
    expect(h.switches).toEqual([]);
    expect(useOrgStore.getState().activeTeamName).toBe("core");
    expect(tiles.mock.calls.map(([team, path]) => [team, path])).toEqual([
      ["acme:core", OTHER],
      ["acme:core", OTHER],
    ]);
    expect(tabs()).toEqual({});
    expect(useViewerStore.getState().openedTeams).not.toContain("acme:ops");
  });

  it("open nowhere a private file the tiles refuse, and say why", () => {
    mainSlot(true);
    h.opened = false;
    useViewerStore.getState().openFile("acme:core", "", MINE);
    useViewerStore.getState().openFilePreview("acme:core", "", MINE);
    expect(tiles).toHaveBeenCalledTimes(2);
    expect(tabs()).toEqual({});
    expect(getStatusLineState().line?.text).toBe(PRIVATE_FILE_OFF);
  });

  it("leave an open the tiles refuse, and an open with no team, to the viewer", () => {
    mainSlot(true);
    h.opened = false;
    useViewerStore.getState().openFile("acme:core", "", DOC);
    expect(tabs()["acme:core"]?.map((t) => t.path)).toEqual([DOC]);
    h.opened = true;
    h.active = null;
    tiles.mockClear();
    useViewerStore.getState().openFile("acme:core", "", OTHER);
    expect(tiles).not.toHaveBeenCalled();
  });
});

describe("virtual pages with main's slot on", () => {
  // The management pages' paths (Settings, Agents, Workspaces, Machines, Teams, Source repos,
  // Dashboards, Scratch, Routines), as their openers pass them to `openManagementTab`.
  const PAGES = [
    "settings",
    "agents",
    "workspaces",
    "machines",
    "manage-teams",
    "source-repos",
    "dashboards",
    "scratch",
    "routines",
  ];

  it.each(PAGES)("virtual://%s opens as a page tile in main, with no viewer tab", (name) => {
    mainSlot(true);
    openManagementTab(`virtual://${name}`);
    expect(pages.mock.calls).toEqual([
      ["acme:core", `page:${name}`, { preview: false, focus: true }],
    ]);
    expect(tiles).not.toHaveBeenCalled();
    expect(tabs()).toEqual({});
  });

  it("a page with an argument keeps it in its key, and a keepLayout open leaves the keyboard alone", () => {
    mainSlot(true);
    useViewerStore.getState().openFile("acme:core", "", "virtual://settings", { keepLayout: true });
    useViewerStore.getState().openFilePreview("acme:core", "", "virtual://agents/scout");
    expect(pages.mock.calls).toEqual([
      ["acme:core", "page:settings", { preview: false, focus: false }],
      ["acme:core", "page:agents/scout", { preview: true, focus: true }],
    ]);
    expect(tabs()).toEqual({});
  });
});

describe("viewer opens with main's slot off", () => {
  it("open in the viewer as today, whatever the bottom slot says", () => {
    for (const [on, bottom] of [
      [false, false],
      [false, true],
      [true, false],
    ] as const) {
      mainSlot(on, bottom);
      useViewerStore.setState({ openTabs: {} });
      useViewerStore.getState().openFile("acme:core", "", DOC);
      expect(
        tabs()["acme:core"]?.map((t) => t.path),
        `${on}/${bottom}`,
      ).toEqual([DOC]);
    }
    expect(tiles).not.toHaveBeenCalled();
  });

  it("switch team for another team's file, as today", () => {
    mainSlot(false);
    try {
      openFileInTeam({ org: "acme", team: "ops", path: OTHER });
    } catch {
      // The switch is mocked, so the team does not change and the open says so.
    }
    expect(h.switches).toEqual(["acme:ops"]);
  });
});
