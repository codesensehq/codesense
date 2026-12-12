// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  active: "acme:core",
  opened: true,
  switches: [] as string[],
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => ({
  fileTileKeyOf: (await importOriginal<typeof import("./tile-key-actions")>()).fileTileKeyOf,
  openFileInTiles: vi.fn(() => h.opened),
  openKeyInTiles: vi.fn(() => h.opened),
}));
vi.mock("@/features/shell/file-area/file-area", () => ({
  openPageInFileArea: vi.fn(() => true),
}));
vi.mock("@/shared/lib/team-key", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/team-key")>()),
  getActiveTeamKey: () => h.active,
}));
vi.mock("@/features/viewer/lib/context-switch", () => ({
  switchContext: ({ teamKey }: { teamKey: string }) => h.switches.push(teamKey),
}));

import {
  NO_TEAM_OFF,
  NO_TILES_OFF,
  PRIVATE_FILE_OFF,
  UNKEYED_FILE_OFF,
  UNKEYED_PAGE_OFF,
  openInMain,
} from "./main-open-redirect";
import {
  fileTileKeyOf,
  openFileInTiles,
  openKeyInTiles,
} from "@/features/viewer/lib/tile-key-actions";
import { openPageInFileArea } from "@/features/shell/file-area/file-area";
import { openManagementTab } from "@/shared/lib/open-management-tab";
import { openFileInTeam } from "@/shared/lib/open-file-in-team";
import { useOrgStore } from "@/shared/stores/org-store";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { setMainOpenRedirect, useViewerStore } from "@/shared/stores/viewer-store";
import { pageTileKey } from "@/shared/tiling/tile-kinds";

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
const areaPages = vi.mocked(openPageInFileArea);

beforeEach(() => {
  setMainOpenRedirect(openInMain);
  useViewerStore.setState({ openTabs: {}, activeTab: {} });
  useOrgStore.setState({
    activeOrgSlug: "acme",
    activeTeamName: "core",
    orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never,
  });
});

afterEach(() => {
  setMainOpenRedirect(null);
  mainSlot(false);
  tiles.mockClear();
  pages.mockClear();
  areaPages.mockClear();
  Object.assign(h, { active: "acme:core", opened: true, switches: [] });
  resetStatusLineForTests();
});

describe("viewer opens with main's slot on", () => {
  it("open a file as a tile in main and add no viewer tab", () => {
    mainSlot(true);
    useViewerStore.getState().openFile("acme:core", "", DOC);
    useViewerStore.getState().openFilePreview("acme:core", "", DOC);
    expect(tiles.mock.calls).toEqual([
      ["acme:core", DOC, undefined, { preview: false, focus: true, keyTeam: "acme:core" }],
      ["acme:core", DOC, undefined, { preview: true, focus: true, keyTeam: "acme:core" }],
    ]);
    expect(tabs()).toEqual({});
  });

  it("drop the anchor, and leave the keyboard alone for an open the user did not ask for", () => {
    mainSlot(true);
    useViewerStore.getState().openFilePreview("acme:core", "", DOC, { hash: "goals" });
    useViewerStore.getState().openFile("acme:core", "", DOC, { keepLayout: true });
    expect(tiles.mock.calls).toEqual([
      ["acme:core", DOC, undefined, { preview: true, focus: true, keyTeam: "acme:core" }],
      ["acme:core", DOC, undefined, { preview: false, focus: false, keyTeam: "acme:core" }],
    ]);
    expect(useViewerStore.getState().fileHashRequests ?? {}).not.toHaveProperty("acme:core");
  });

  it("open another team's file in main's team as that team's file ref, with no team switch", () => {
    mainSlot(true);
    openFileInTeam({ org: "acme", team: "ops", path: OTHER });
    openFileInTeam({ org: "acme", team: "ops", path: OTHER }, { newTab: true });
    expect(h.switches).toEqual([]);
    expect(useOrgStore.getState().activeTeamName).toBe("core");
    expect(tiles.mock.calls.map(([team, path, , opts]) => [team, path, opts?.keyTeam])).toEqual([
      ["acme:core", OTHER, "acme:ops"],
      ["acme:core", OTHER, "acme:ops"],
    ]);
    // Keyed by its own team, it is a shareable `doc:` ref, not a machine path.
    expect(fileTileKeyOf("acme:ops", OTHER)).toBe("doc:acme:ops/runbook.md");
    expect(tabs()).toEqual({});
    expect(useViewerStore.getState().openedTeams).not.toContain("acme:ops");
  });

  it("start no workspace for an agent's open, and say why it opened nowhere", () => {
    mainSlot(true);
    h.opened = false;
    const by = { kind: "agent", id: "dev" } as const;
    useViewerStore.getState().openFile("acme:core", "", DOC, { keepLayout: true, by });
    expect(tiles.mock.calls).toEqual([
      ["acme:core", DOC, undefined, { preview: false, focus: false, keyTeam: "acme:core", by }],
    ]);
    expect(getStatusLineState().line?.text).toBe(NO_TILES_OFF);
    expect(tabs()).toEqual({});
  });

  it("open nowhere a private file the tiles refuse, and say why", () => {
    mainSlot(true);
    h.opened = false;
    useViewerStore.getState().openFile("acme:core", "", MINE);
    useViewerStore.getState().openFilePreview("acme:core", "", MINE);
    expect(tiles).toHaveBeenCalledTimes(2);
    expect(tabs()).toEqual({});
    expect(getStatusLineState().line?.text).toBe(PRIVATE_FILE_OFF);
    expect(PRIVATE_FILE_OFF).toBe(
      "Not yet available: a private file opens as a tile only when it replaces one of the team's files.",
    );
  });

  it("open nowhere, and say why, an open the tiles refuse", () => {
    mainSlot(true);
    h.opened = false;
    useViewerStore.getState().openFile("acme:core", "", DOC);
    expect(tiles).toHaveBeenCalledTimes(1);
    expect(getStatusLineState().line?.text).toBe(NO_TILES_OFF);
    // A path no tile key holds: a relative one, and one whose team hasn't loaded.
    tiles.mockClear();
    resetStatusLineForTests();
    useViewerStore.getState().openFile("acme:core", "", "notes/plan.md");
    useViewerStore.getState().openFile("zeta:ops", "", "/orgs/zeta/ops/content/a.md");
    expect(tiles).not.toHaveBeenCalled();
    expect(getStatusLineState().line?.text).toBe(UNKEYED_FILE_OFF);
    // A virtual page outside the page grammar.
    const odd = "virtual://agents/?x";
    expect(pageTileKey(odd)).toBeNull();
    resetStatusLineForTests();
    useViewerStore.getState().openFile("acme:core", "", odd);
    expect(pages).not.toHaveBeenCalled();
    expect(getStatusLineState().line?.text).toBe(UNKEYED_PAGE_OFF);
    // No team shows.
    resetStatusLineForTests();
    for (const none of ["_no_team:_none", "acme:_none"]) {
      resetStatusLineForTests();
      h.active = none;
      useViewerStore.getState().openFile("acme:core", "", OTHER);
      expect(tiles).not.toHaveBeenCalled();
      expect(getStatusLineState().line?.text).toBe(NO_TEAM_OFF);
    }
    expect(tabs()).toEqual({});
  });

  it("open a workspace for an open the user did not ask for when main has none, as their open does", () => {
    mainSlot(true);
    // The tiles take no unfocused open with no workspace in main; a focused one starts one.
    tiles.mockImplementation((_s, _p, _x, opts) => opts?.focus === true);
    useViewerStore.getState().openFile("acme:core", "", DOC, { keepLayout: true });
    expect(tiles.mock.calls.map(([, , , opts]) => opts?.focus)).toEqual([false, true]);
    expect(getStatusLineState().line).toBeNull();
    expect(tabs()).toEqual({});
    tiles.mockImplementation(() => h.opened);
  });
});

describe("virtual pages with main's slot on", () => {
  // The management pages' paths (Settings, Agents, Workspaces, Machines, Teams, Source repos,
  // Dashboards, Scratch, Routines), as their openers pass them to `openManagementTab`.
  const PAGES = ["workspaces", "manage-teams", "source-repos", "dashboards", "scratch", "routines"];

  it.each(PAGES)("virtual://%s opens as a page tile in main, with no viewer tab", (name) => {
    mainSlot(true);
    openManagementTab(`virtual://${name}`);
    expect(pages.mock.calls).toEqual([
      ["acme:core", `page:${name}`, { preview: false, focus: true }],
    ]);
    expect(tiles).not.toHaveBeenCalled();
    expect(tabs()).toEqual({});
  });

  it.each(["settings", "agents", "machines"])(
    "virtual://%s opens in the file area, not in main's tiles, with no viewer tab",
    (name) => {
      mainSlot(true);
      openManagementTab(`virtual://${name}`);
      expect(areaPages.mock.calls).toEqual([["acme:core", `page:${name}`, true]]);
      expect(pages).not.toHaveBeenCalled();
      expect(tabs()).toEqual({});
    },
  );

  it("a page with an argument keeps it in its key, and a keepLayout open leaves the keyboard alone", () => {
    mainSlot(true);
    useViewerStore.getState().openFile("acme:core", "", "virtual://settings", { keepLayout: true });
    useViewerStore.getState().openFilePreview("acme:core", "", "virtual://agents/scout");
    useViewerStore.getState().openFile("acme:core", "", "virtual://scratch", { keepLayout: true });
    expect(areaPages.mock.calls).toEqual([
      ["acme:core", "page:settings", false],
      ["acme:core", "page:agents/scout", true],
    ]);
    expect(pages.mock.calls).toEqual([
      ["acme:core", "page:scratch", { preview: false, focus: false }],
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
