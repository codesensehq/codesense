// SPDX-License-Identifier: MIT
/**
 * One tile, one live place: the tile host over the real owner gate (`ownerOfBody(key) ===
 * thisWindow`), the registry's owner map, the window list and the "Showing in window ‹n›"
 * surface. A frame tile is held through its content's `tab` key, any tile through its own
 * `tile` key.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderShowingElsewhere } from "@/features/viewer/components/showing-elsewhere";
import { usePaneStore } from "@/features/shell/right-pane/panes/pane-store";
import { useTeamSurfaceStore } from "@/features/viewer/lib/team-surface-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { canonicalItemKey, itemKeyForTab, itemKeyForTile } from "@/shared/windows/item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import {
  releaseTileBody,
  resetTileOwnersForTests,
  TILE_OWNER_GATE,
} from "@/shared/windows/tile-body-owner";
import { applyWindowList, resetWindowListForTests } from "@/shared/windows/window-list";
import type { PaneListing, WindowRow } from "@/tauri/commands";

import { TileHost, type TileBodyContext } from "./tile-host";
import { bodyCounts, FakeBody, row } from "./tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);
const io = vi.hoisted(() => ({
  bring: vi.fn(),
  focusOwner: vi.fn(),
  openKeyInTiles: vi.fn(),
  toastError: vi.fn(),
  rows: [] as { id: string; team: string }[],
}));
vi.mock("@/shared/stores/viewer-store", async (original) => ({
  ...(await original<object>()),
  terminalTabMirrorRows: () => io.rows,
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<object>()),
  windowBringItem: io.bring,
  windowFocusBodyOwner: io.focusOwner,
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<object>()),
  openKeyInTiles: io.openKeyInTiles,
}));
vi.mock("sonner", async (original) => ({
  ...(await original<object>()),
  toast: { error: io.toastError },
}));
vi.mock("@/shared/lib/pipeline-graph/resolve-story-file-path", () => ({
  storyFilePathFromTree: (_tree: unknown, storyId: string) =>
    storyId === "DEMO-63" ? "/r/acme/core/content/stories/DEMO-63.md" : null,
}));

const TEAM = "acme:core";
const FILE = "doc:acme:core/notes/plan.md";
const DASHBOARD = "dashboard:team:acme:core/board";
const STORY = "story-page:DEMO-63";
const AGENT = "agent:acme:core/dev";
const tab = (path: string) => canonicalItemKey(itemKeyForTab(TEAM, { path }));
const TABS: Record<string, string> = {
  [FILE]: tab("/r/acme/core/content/notes/plan.md"),
  [DASHBOARD]: tab("/r/acme/core/content/dashboards/board.html"),
  [STORY]: tab("/r/acme/core/content/stories/DEMO-63.md"),
};

const counts = bodyCounts();
const renderBody = (key: string, context: TileBodyContext) => (
  <FakeBody tileKey={key} context={context} counts={counts} />
);

const windows = (...rows: [string, number][]): WindowRow[] =>
  rows.map(([label, number]) => ({
    label,
    kind: label === "main" ? "main" : "satellite",
    title: "Window",
    number,
  }));

function mount(...keys: string[]) {
  return render(
    <TileHost
      node={row(...keys)}
      renderBody={renderBody}
      renderSurface={renderShowingElsewhere}
      onSizesCommit={() => {}}
      ownerGate={TILE_OWNER_GATE}
      renderProbe={counts.probe}
    />,
  );
}

const hold = (owners: Record<string, string>) => act(() => applyOwnerMap(owners));
const surfaceOf = (key: string) =>
  document.querySelector(`[data-tile-body="${CSS.escape(key)}"] [aria-label^="Showing in"]`);

beforeEach(() => {
  counts.reset();
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/r/acme" }],
    activeOrgSlug: "acme",
    activeTeamName: "core",
  } as unknown as Parameters<typeof useOrgStore.setState>[0]);
  usePaneStore.setState({
    teamKey: TEAM,
    listing: {
      panes: [
        {
          dashboardRef: { scope: "team", org: "acme", team: "core", id: "board" },
          path: "/r/acme/core/content/dashboards/board.html",
        },
      ],
    } as unknown as PaneListing,
  });
  useTeamSurfaceStore.setState({ trees: { [TEAM]: {} as never } });
  applyWindowList(windows(["main", 1], ["sat-2", 2], ["sat-3", 3]));
});

afterEach(() => {
  vi.clearAllMocks();
  io.rows = [];
  resetOwnerMapForTests();
  resetTileOwnersForTests();
  resetWindowListForTests();
});

describe("main and a satellite that holds a frame tile's tab", () => {
  it.each([
    ["file", FILE],
    ["dashboard", DASHBOARD],
    ["story page", STORY],
  ])("main mounts no body for a %s tile and draws the surface naming window 3", async (_, key) => {
    hold({ [TABS[key]]: "sat-3" });
    mount("other", key);
    expect(counts.mounts).toEqual({ other: 1 });
    expect(screen.queryByTestId(`body-${key}`)).toBeNull();
    expect(await screen.findByText("Showing in window 3")).toBeTruthy();
  });

  it("a tile held by its own tile key is held elsewhere too", async () => {
    hold({ [canonicalItemKey(itemKeyForTile(AGENT, new Map())!)]: "sat-2" });
    mount(AGENT);
    expect(counts.mounts).toEqual({});
    expect(await screen.findByText("Showing in window 2")).toBeTruthy();
  });

  it("a shell tile is held by its tile key under the team its mirror row gives", async () => {
    io.rows = [{ id: "tab-7", team: TEAM }];
    hold({ [canonicalItemKey(itemKeyForTile("tab-7", new Map([["tab-7", TEAM]]))!)]: "sat-2" });
    mount("tab-7");
    expect(counts.mounts).toEqual({});
    expect(await screen.findByText("Showing in window 2")).toBeTruthy();
  });

  it("with the map changed back, main mounts the body once and the surface goes", async () => {
    hold({ [TABS[FILE]]: "sat-3" });
    mount("other", FILE);
    await screen.findByText("Showing in window 3");
    counts.reset();
    hold({});
    expect(counts.mounts).toEqual({ [FILE]: 1 });
    expect(counts.renders).toEqual({ [FILE]: 1 });
    expect(surfaceOf(FILE)).toBeNull();
    hold({});
    expect(counts.mounts).toEqual({ [FILE]: 1 });
  });

  it("a change to another tile's owner renders no body of this one", () => {
    mount(FILE, DASHBOARD);
    counts.reset();
    hold({ [TABS[DASHBOARD]]: "sat-2" });
    expect(counts.renders).toEqual({ [DASHBOARD]: 1 });
    expect(counts.unmounts).toEqual({ [DASHBOARD]: 1 });
  });
});

describe("a tile let go before any host mounted it", () => {
  it("committed elsewhere, then brought back, mounts its body exactly once", async () => {
    const agent = canonicalItemKey(itemKeyForTile(AGENT, new Map())!);
    mount("other");
    act(() => releaseTileBody(AGENT));
    hold({ [agent]: "sat-2" });
    mount(AGENT);
    await screen.findByText("Showing in window 2");
    counts.reset();

    hold({});

    expect(counts.mounts).toEqual({ [AGENT]: 1 });
  });
});

describe("window numbers", () => {
  it("names the owner window 3, still after window 2 closes; a new window takes the free 2", async () => {
    hold({ [TABS[FILE]]: "sat-3" });
    const view = mount(FILE);
    expect(await screen.findByText("Showing in window 3")).toBeTruthy();
    act(() => applyWindowList(windows(["main", 1], ["sat-3", 3])));
    view.unmount();
    resetTileOwnersForTests();
    mount(FILE);
    expect(await screen.findByText("Showing in window 3")).toBeTruthy();

    act(() => applyWindowList(windows(["main", 1], ["sat-4", 2], ["sat-3", 3])));
    hold({ [TABS[FILE]]: "sat-4" });
    expect(await screen.findByText("Showing in window 2")).toBeTruthy();
  });
});

describe("a satellite", () => {
  it("mounts the body it holds, and main's tile is the one shown elsewhere", async () => {
    vi.resetModules();
    vi.doMock("@/shared/lib/current-window", async (importActual) => ({
      ...(await importActual<typeof import("@/shared/lib/current-window")>()),
      currentWindowLabel: () => "sat-3",
    }));
    const owner = await import("@/shared/windows/owner-map");
    const gate = await import("@/shared/windows/tile-body-owner");
    owner.applyOwnerMap({ [canonicalItemKey(itemKeyForTile(AGENT, new Map())!)]: "sat-3" });
    expect(gate.TILE_OWNER_GATE.owns(AGENT)).toBe(true);
    expect(gate.TILE_OWNER_GATE.owns(FILE)).toBe(false);
    vi.doUnmock("@/shared/lib/current-window");
  });
});

describe("Bring here", () => {
  it("refused, writes no group commit, goes to the body's window and shows the reason", async () => {
    io.bring.mockResolvedValue({ status: "refused", reason: "dirty" });
    io.focusOwner.mockResolvedValue(undefined);
    hold({ [TABS[FILE]]: "sat-2" });
    mount(FILE);
    fireEvent.click(await screen.findByRole("button", { name: "Bring here" }));

    const key = { kind: "tile", team: TEAM, id: FILE };
    const held = { kind: "tab", team: TEAM, id: "/r/acme/core/content/notes/plan.md" };
    await waitFor(() => expect(io.focusOwner).toHaveBeenCalledWith(key, held));
    expect(io.bring).toHaveBeenCalledWith(key, held);
    expect(io.openKeyInTiles).not.toHaveBeenCalled();
    expect(io.toastError).toHaveBeenCalledWith(
      expect.stringContaining("has an unsaved edit; finish or discard it first"),
    );
  });

  it("committed, places the tile here and shows nothing", async () => {
    io.bring.mockResolvedValue({ status: "committed" });
    hold({ [TABS[FILE]]: "sat-2" });
    mount(FILE);
    fireEvent.click(await screen.findByRole("button", { name: "Bring here" }));

    await waitFor(() => expect(io.openKeyInTiles).toHaveBeenCalledWith(TEAM, FILE));
    expect(io.focusOwner).not.toHaveBeenCalled();
    expect(io.toastError).not.toHaveBeenCalled();
  });
});
