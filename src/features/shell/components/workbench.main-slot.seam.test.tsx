// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { MOCK_ORG_SLUG } from "@/app/mock/fixtures";
import { liveInstanceCount } from "@/shared/lib/fe-instance-registry";
import { useOrgStore } from "@/shared/stores/org-store";
import { useUiStore } from "@/shared/stores/ui-store";
import { setMainOpenRedirect, useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

// The team views stand in as boxes that say whether they were asked for their viewer: this file is
// about main's slot, which the workbench draws beside them.
vi.mock("@/features/viewer/views/team-workspace-view", () => ({
  TeamWorkspaceView: ({ teamKey, viewer = true }: { teamKey: string; viewer?: boolean }) => (
    <div data-team-view={teamKey} data-viewer={String(viewer)} />
  ),
}));
vi.mock("@/features/viewer/components/workspace-terminal-panels", () => ({
  WorkspaceTerminalPanels: ({ teamKey, teamHidden }: { teamKey: string; teamHidden?: boolean }) => (
    <div data-testid={teamHidden ? "cli-panels-hidden" : "cli-panels"} data-team={teamKey} />
  ),
  WorkspaceInitOverlay: () => null,
}));

/** The tiles flag the tile keys read: on for the opens that must land in main's tiles. */
const tiles = vi.hoisted(() => ({ on: false }));
vi.mock("@/shared/lib/tiles-enabled", async (original) => ({
  ...(await original<typeof import("@/shared/lib/tiles-enabled")>()),
  tilesEnabled: async () => tiles.on,
}));

// Tiles are on, as main's slot needs; the tile host stands in as a box naming its scope and stop.
vi.mock("@/features/shell/components/tile-host-mount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/shell/components/tile-host-mount")>()),
  useTilesFlag: () => true,
  TileHostMount: ({ scope, landmark }: { scope: string | null; landmark: string }) => (
    <div data-tile-host-mount="" data-scope={scope ?? ""} data-landmark={landmark} />
  ),
  TiledTerminalReconcile: () => null,
  WorkspaceTileCloseRule: () => null,
}));

import { useTeamSurfaceStore } from "@/features/viewer/lib/team-surface-store";
import { registerBuiltinPanels } from "@/features/shell/right-pane/builtin-panels";
import { INBOX_PANEL_ID } from "@/features/shell/right-pane/right-pane-layout";
import { openInMain } from "@/features/viewer/lib/main-open-redirect";
import {
  fileTileKeyOf,
  openKeyInTiles,
  readTileKeysFlag,
  resetTileKeysForTests,
  tileLayoutOf,
} from "@/features/viewer/lib/tile-key-actions";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { cellHoldingTab, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import {
  sendWorkspaceToArea,
  slotAreas,
  unbindArea,
  useSlotAreas,
  workspaceScopeOf,
} from "@/features/shell/slots/slot-areas";
import { activateAndFocusTrayWorkspace } from "@/features/viewer/lib/focus-cascade";
import { showInPrimaryArea } from "@/features/viewer/lib/named-workspaces-app";
import {
  MAIN_FLOOR_VAR,
  SLOT_FLOOR_VAR,
  TERM_SPLIT_VAR,
} from "@/features/viewer/components/terminal-split-divider";
import { Workbench } from "./workbench";

const A = `${MOCK_ORG_SLUG}:default`;
const B = `${MOCK_ORG_SLUG}:other`;
const ROOT = "/orgs/mock";
const BOTTOM = "bottom";
const story = (id: string): Workspace => ({ id, kind: "story", cwd: `/${id}`, status: "ready" });

function seed() {
  useViewerStore.setState({
    openedTeams: [A, B],
    workspaces: { [A]: [story("a-1"), story("a-2")], [B]: [story("b-1")] },
    activeWorkspace: { [A]: "a-1", [B]: "b-1" },
    softClosedWorkspaces: {},
    trayMode: {},
    selectedEpicDirName: {},
    trayOrderByTeam: {},
    rightPaneOpen: true,
    rightPaneRatio: 0.3,
    maximizedPanel: {},
    rightPaneLayout: {
      sections: [
        {
          id: "inbox",
          group: { panelIds: [INBOX_PANEL_ID], activePanelId: INBOX_PANEL_ID },
          collapsed: false,
          size: 1,
        },
      ],
    },
    layoutMode: "shared",
    terminalVisible: true,
    workspaceTraySeenCoachmark: true,
  });
}

async function mount() {
  render(
    <TooltipProvider>
      <Workbench />
    </TooltipProvider>,
  );
  await act(async () => {});
}

const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const all = (selector: string) => document.querySelectorAll<HTMLElement>(selector);
const region = () => q("[data-testid='workbench-viewer-region']")!;
const mainFrame = () => q("[data-workspace-slot='main']");

const slotsOn = () =>
  act(() => {
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "mainSlot", on: true });
  });

/** The backend's commands, as called: a publish from main's frame would show here. */
const invoked: string[] = [];

/** Sets the bottom panel's mode, as its Settings row does; unset, its default (pushing main up). */
const bottomMode = (mode: "over" | "push" | undefined) =>
  useViewerStore.setState((s) => ({
    settings: { ...s.settings, panels: mode ? { bottom: { mode } } : undefined },
  }));

beforeEach(() => {
  // The rows read the split main and the bottom share: the bottom pushing main up.
  bottomMode("push");
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  installMockBackend();
  const internals = (
    window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> };
    }
  ).__TAURI_INTERNALS__;
  const invoke = internals.invoke.bind(internals);
  invoked.length = 0;
  internals.invoke = (cmd, ...rest) => {
    invoked.push(cmd);
    return invoke(cmd, ...rest);
  };
  registerBuiltinPanels();
  setMainOpenRedirect(openInMain);
  useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
  useTeamSurfaceStore.setState({ trees: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  tiles.on = false;
  resetTileKeysForTests();
  useTileCellTabs.setState({ byTeam: {} });
  setMainOpenRedirect(null);
  useViewerStore.getState().applyLayout({ kind: "mainSlot", on: false });
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  useViewerStore.setState({
    openedTeams: [],
    layoutMode: null,
    terminalVisible: false,
    trayMode: {},
    workspaces: {},
    activeWorkspace: {},
    openTabs: {},
    activeTab: {},
  });
  bottomMode(undefined);
  useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
});

/** The title bar's cell over main's column, which main's pills portal into. */
let topRowCell: HTMLElement;
beforeEach(() => {
  topRowCell = document.createElement("div");
  document.body.append(topRowCell);
  useUiStore.setState({ topRowWorkspaceSlot: topRowCell });
});
afterEach(() => useUiStore.setState({ topRowWorkspaceSlot: null }));

describe("Workbench: main's slot", () => {
  it("main is the primary area, with the foreground and the strip, beside the team's nav; the empty bottom keeps its split and offers its picker, its Agents list kept", async () => {
    seed();
    slotsOn();
    await mount();
    const main = mainFrame()!;
    expect(region().contains(main)).toBe(true);
    expect(region().className).toContain("flex-row");
    expect(slotAreas()).toEqual([
      { id: "main", primary: true, landmark: "tiles" },
      { id: "bottom", primary: false, landmark: "area:bottom" },
    ]);
    // The one tile host draws the team in main; the bottom, bound to nothing, draws none.
    expect(all("[data-tile-host-mount]")).toHaveLength(1);
    expect(main.contains(q("[data-tile-host-mount]"))).toBe(true);
    expect(q("[data-tile-host-mount]")!.dataset).toMatchObject({ scope: A, landmark: "tiles" });
    // The foreground's grids are main's, once each; the bottom draws none.
    expect([...all("[data-cli-team]")].map((grid) => grid.dataset.cliTeam)).toEqual([A]);
    expect(main.contains(q(`[data-cli-team='${A}']`))).toBe(true);
    // With tiles on and the nav drawn there is no top bar: the row's controls (no workspace pills:
    // the left nav lists the workspaces) are main's own strip, at its foot, so main starts at
    // the window's top edge.
    expect(all("[data-testid='workspace-bar-chrome']")).toHaveLength(1);
    expect(topRowCell.contains(q("[data-testid='workspace-bar-chrome']"))).toBe(false);
    expect(main.lastElementChild).toBe(q("[data-testid='workspace-bar-chrome']"));
    // With the nav collapsed there is still no top bar: the strip stays at main's foot, and the
    // window's corner sits over main's top-left tile instead.
    expect(q("[data-testid='window-corner']")).toBeNull();
    act(() => useViewerStore.setState({ navCollapsed: { [A]: true } }));
    expect(topRowCell.contains(q("[data-testid='workspace-bar-chrome']"))).toBe(false);
    expect(main.lastElementChild).toBe(q("[data-testid='workspace-bar-chrome']"));
    expect(main.contains(q("[data-testid='window-corner']"))).toBe(true);
    act(() => useViewerStore.setState({ navCollapsed: {} }));
    expect(q("[data-testid='window-corner']")).toBeNull();
    // The one CLI host stays in the bottom, for the window's terminal keys, holding its empty state.
    expect(all("[data-xterm-host]")).toHaveLength(1);
    expect(liveInstanceCount("cli")).toBe(1);
    const bottom = q("[data-workspace-slot='bottom']")!;
    expect(bottom.contains(q("[data-xterm-host]"))).toBe(true);
    expect(q("[data-xterm-host]")!.checkVisibility()).toBe(true);
    // No label bar: a row holding only its workspace ▾ heads its empty state.
    expect(q("[data-testid='bottom-slot-no-workspace']")).toBeNull();
    expect(
      bottom.querySelector("[data-testid='tile-tab-bar']")!.firstElementChild,
    ).toHaveAccessibleName("Bottom pane: no workspace. Pick a workspace");
    // "Start agent" is hidden there: only main's foreground offers it.
    for (const id of ["terminal-empty-state-start-agent", "workspace-terminal-empty-start-agent"])
      expect(bottom.querySelector(`[data-testid='${id}']`)).toBeNull();
    expect(bottom.textContent).not.toMatch(/start an agent/i);
    // Under its row, its picker: the team's other open workspace, main's left out.
    expect(bottom.querySelector("[data-testid='slot-area-open-workspace']")).toHaveTextContent(
      "Open workspace here",
    );
    // It keeps the saved split, its floor under it, with its edge.
    const section = q("[data-testid='terminal-section']")!;
    expect(section.style.flex).toMatch(
      new RegExp(`calc\\(1 - var\\(${TERM_SPLIT_VAR}, 0\\.\\d+\\)\\)`),
    );
    expect(section.style.minHeight).toContain(SLOT_FLOOR_VAR);
    expect(q("[data-testid='terminal-drag-handle']")).not.toBeNull();
    expect(q("[data-testid='agents-dock']")).toBeNull();
    // Main takes the rest, above its own floor.
    expect(region().style.flex).toMatch(new RegExp(`var\\(${TERM_SPLIT_VAR}, 0\\.\\d+\\)`));
  });

  describe("moving the bottom's workspace to main keeps the bottom's height", () => {
    /** Both slots on, the split saved at 0.6, and the bottom showing a-2. */
    async function bottomShowsA2() {
      seed();
      useViewerStore.setState({ terminalSplitRatio: 0.6 });
      slotsOn();
      await mount();
      act(() => void sendWorkspaceToArea(workspaceScopeOf(A, "a-2")!, BOTTOM));
      expect(useSlotAreas.getState().bindings).toEqual({ [BOTTOM]: workspaceScopeOf(A, "a-2") });
      expectBottomOpen();
    }
    /** The bottom is drawn at the saved split, not collapsed to its edge. */
    const expectBottomOpen = () => {
      const section = q("[data-testid='terminal-section']")!;
      expect(section.style.flex).toContain(`calc(1 - var(${TERM_SPLIT_VAR}, 0.6))`);
      expect(region().style.flex).toContain(`var(${TERM_SPLIT_VAR}, 0.6)`);
    };

    it("by a Workspaces row's click or Open", async () => {
      await bottomShowsA2();
      // What a row's click and its Open both do (`openRow`).
      act(() => {
        showInPrimaryArea(A, "a-2");
        activateAndFocusTrayWorkspace(A, "a-2");
      });
      expect(useSlotAreas.getState().bindings).toEqual({});
      expect(useViewerStore.getState().activeWorkspace[A]).toBe("a-2");
      expectBottomOpen();
    });

    it("by the bottom's own menu sending it to main", async () => {
      await bottomShowsA2();
      act(() => void sendWorkspaceToArea(workspaceScopeOf(A, "a-2")!, "main"));
      expect(useSlotAreas.getState().bindings).toEqual({});
      expectBottomOpen();
    });

    it("by a strip chip or ⌘1–9, which focus the bottom for its own workspace and switch main otherwise", async () => {
      await bottomShowsA2();
      act(() => void useViewerStore.getState().activateTrayWorkspace(A, "a-2"));
      act(() => void useViewerStore.getState().activateTrayWorkspace(A, "a-1"));
      act(() => useViewerStore.setState({ trayOrderByTeam: { [A]: ["a-1", "a-2"] } }));
      act(() => void useViewerStore.getState().jumpToTrayIndex(A, 1));
      act(() => void useViewerStore.getState().jumpToTrayIndex(A, 0));
      // The bottom kept its workspace throughout: none of these move it.
      expect(useSlotAreas.getState().bindings).toEqual({ [BOTTOM]: workspaceScopeOf(A, "a-2") });
      expectBottomOpen();
      // Emptied afterwards, it still keeps its height.
      act(() => unbindArea(BOTTOM));
      expectBottomOpen();
    });
  });

  it("the team views draw their nav only: main's slot is the content area", async () => {
    seed();
    slotsOn();
    await mount();
    expect(all("[data-team-view]").length).toBeGreaterThan(0);
    for (const view of all("[data-team-view]"))
      expect(view).toHaveAttribute("data-viewer", "false");
  });

  it("main keeps an 80px floor over the shown bottom, and none while it is hidden", async () => {
    seed();
    slotsOn();
    await mount();
    expect(region().style.minHeight).toBe(`var(${MAIN_FLOOR_VAR}, 80px)`);
    expect(region().getAttribute("style")).not.toContain("160px");
    act(() => useViewerStore.getState().setLayoutMode("viewer"));
    expect(region().style.minHeight).toBe("");
  });

  it("opened over main, as chosen, the bottom covers main and its tile bodies; pushing, it doesn't", async () => {
    tiles.on = true;
    bottomMode("over");
    seed();
    slotsOn();
    await mount();
    const section = () => q("[data-testid='terminal-section']")!;
    expect(section()).toHaveAttribute("data-panel-mode", "over");
    const layer = await waitFor(() => {
      const el = q("[data-tile-body-layer]");
      expect(el).not.toBeNull();
      return el!;
    });
    // Main is its own stacking context, so nothing it layers draws out over the bottom. Main's
    // tile bodies draw in the main row's layer, which stays under the bottom.
    expect(region().style.isolation).toBe("isolate");
    expect(section().style.zIndex).toBe("1");
    expect(layer).toHaveClass("z-0");
    // Main's tile bodies draw outside main, so the layer tells their scrollers what main's style
    // does: how much of main the bottom covers, without main's isolation.
    const covered = region().style.getPropertyValue("--cs-under-bottom");
    expect(covered).not.toBe("");
    expect(layer.style.getPropertyValue("--cs-under-bottom")).toBe(covered);
    expect(layer.style.isolation).toBe("");
    expect(region().style.flexGrow).toBe("1");
    act(() => bottomMode("push"));
    expect(section()).toHaveAttribute("data-panel-mode", "push");
    expect(section().style.zIndex).toBe("");
    expect(section().style.position).toBe("");
    expect(region().style.isolation).toBe("");
    expect(layer.style.getPropertyValue("--cs-under-bottom")).toBe("");
  });

  it("hidden, the bottom keeps its edge as the way back, and main keeps its strip", async () => {
    seed();
    slotsOn();
    await mount();
    act(() => useViewerStore.getState().setLayoutMode("viewer"));
    expect(q("[data-testid='terminal-section']")!.style.flex).toBe("0 0 0px");
    const kept = q("[data-testid='terminal-drag-handle']")!;
    expect(kept).toHaveAttribute("aria-expanded", "false");
    expect(mainFrame()!.contains(q("[data-testid='workspace-bar-chrome']"))).toBe(true);
    fireEvent.click(kept);
    expect(useViewerStore.getState().layoutMode).not.toBe("viewer");
    expect(q("[data-testid='terminal-drag-handle']")).toHaveAttribute("role", "separator");
  });

  it("with no team, main's slot hides and the CLI stays mounted", async () => {
    seed();
    slotsOn();
    await mount();
    const frame = mainFrame();
    const host = q("[data-xterm-host]");
    act(() => useOrgStore.setState({ activeTeamName: null }));
    expect(mainFrame()!.parentElement!.style.display).toBe("none");
    expect(mainFrame()).toBe(frame);
    expect(q("[data-xterm-host]")).toBe(host);
  });

  it("with only the bottom slot on, the bottom hosts the CLI and each team draws its viewer", async () => {
    seed();
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mount();
    expect(mainFrame()).toBeNull();
    expect(q("[data-workspace-slot='bottom']")!.contains(q("[data-xterm-host]"))).toBe(true);
    expect(q("[data-workspace-slot='bottom']")!.contains(q(`[data-cli-team='${A}']`))).toBe(true);
    expect(slotAreas()).toEqual([{ id: "bottom", primary: true, landmark: "tiles" }]);
    expect(region().className).toContain("flex-col");
    for (const view of all("[data-team-view]")) expect(view).toHaveAttribute("data-viewer", "true");
  });
});

describe("Workbench: main's slot mounts once", () => {
  /** Mounts with both slots on and returns main's frame, the active team's grid in it and the
   *  CLI host, held by reference. */
  async function held() {
    seed();
    slotsOn();
    await mount();
    return {
      frame: mainFrame()!,
      grid: q(`[data-cli-team='${A}']`)!,
      host: q("[data-xterm-host]")!,
    };
  }
  const same = (nodes: { frame: HTMLElement; grid: HTMLElement; host: HTMLElement }) => {
    expect(mainFrame()).toBe(nodes.frame);
    expect(q("[data-xterm-host]")).toBe(nodes.host);
    // A warm team's grid stays mounted (hidden) while another team shows.
    expect(q(`[data-cli-team='${A}']`)).toBe(nodes.grid);
    expect(nodes.frame.contains(nodes.grid)).toBe(true);
    expect(liveInstanceCount("cli")).toBe(1);
  };

  it("across a workspace switch, with no nav publish", async () => {
    const nodes = await held();
    invoked.length = 0;
    await act(async () => useViewerStore.getState().activateTrayWorkspace(A, "a-2"));
    expect(useViewerStore.getState().activeWorkspace[A]).toBe("a-2");
    same(nodes);
    expect(invoked).not.toContain("nav_model_publish");
  });

  it("across a team switch", async () => {
    const nodes = await held();
    await act(async () => useOrgStore.setState({ activeTeamName: "other" }));
    same(nodes);
  });

  it("across a context repo switch", async () => {
    const nodes = await held();
    await act(async () => useOrgStore.setState({ activeOrgSlug: "elsewhere" }));
    await act(async () =>
      useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" }),
    );
    same(nodes);
  });

  it("across opening a doc of the active team", async () => {
    const nodes = await held();
    await act(async () => useViewerStore.getState().openFile(A, "", "/notes/plan.md"));
    same(nodes);
  });

  /** The tile keys on, and the mock org's root known, so opens key and land in main's tiles. */
  async function keysOn() {
    tiles.on = true;
    resetTileKeysForTests();
    await readTileKeysFlag();
    useOrgStore.setState({
      orgs: [{ slug: MOCK_ORG_SLUG, org_root: ROOT, teams: [{ name: "default" }] }] as never,
    });
  }
  /** The cell of main's scope holding `key`: the current workspace, which the open joins. */
  const holder = (key: string) => cellHoldingTab(tileLayoutOf(A).cells, key);

  it("across opening an agent in main", async () => {
    const nodes = await held();
    await keysOn();
    const agent = `agent:${MOCK_ORG_SLUG}:default/dev`;
    let opened = false;
    await act(async () => void (opened = openKeyInTiles(A, agent, { focus: true })));
    expect(opened).toBe(true);
    expect(holder(agent)).toBe("a-1");
    expect(useSlotAreas.getState().bindings).toEqual({});
    same(nodes);
  });

  it("a nav open while the bottom has focus lands in main, never in the bottom", async () => {
    const nodes = await held();
    await keysOn();
    const dock = q("[data-workspace-slot='bottom']")!;
    dock.tabIndex = -1;
    act(() => dock.focus());
    expect(document.activeElement).toBe(dock);
    resetStatusLineForTests();
    const path = `${pathToTeamContentDirSync(ROOT, "default")}/plan.md`;
    await act(async () => useViewerStore.getState().openFile(A, "", path));
    // Main's tiles took it, keyed by the team: no refusal said why it opened nowhere.
    expect(getStatusLineState().line).toBeNull();
    expect(holder(fileTileKeyOf(A, path)!)).toBe("a-1");
    // The bottom is bound to nothing still, and no viewer tab opened.
    expect(useSlotAreas.getState().bindings).toEqual({});
    expect(q("[data-workspace-slot='bottom'] [data-tile-host-mount]")).toBeNull();
    expect(useViewerStore.getState().openTabs[A] ?? []).toEqual([]);
    same(nodes);
  });
});
