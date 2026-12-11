// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

import { createPortal } from "react-dom";

import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { MOCK_ORG_SLUG } from "@/app/mock/fixtures";
import type { DerivedPipelineTree } from "@/shared/lib/pipeline-graph/types";
import { liveInstanceCount } from "@/shared/lib/fe-instance-registry";
import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { useOrgStore } from "@/shared/stores/org-store";
import { registerVirtualTab } from "@/shared/lib/virtual-viewer-registry";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useRightBarDock } from "@/features/shell/lib/right-bar-dock";

// The team views stand in as plain boxes: this file is about what the workbench itself owns
// (the CLI, the split divider, the terminal section, the tray and the drag context).
vi.mock("@/features/viewer/views/team-workspace-view", () => ({
  TeamWorkspaceView: ({ teamKey }: { teamKey: string }) => <div data-team-view={teamKey} />,
}));
// Tiles off unless a test turns them on. One promise per value, as the real read keeps one.
const tilesFlag = vi.hoisted(() => ({
  on: false,
  reads: { on: Promise.resolve(true), off: Promise.resolve(false) },
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => (tilesFlag.on ? tilesFlag.reads.on : tilesFlag.reads.off),
}));
// The right slot off unless a test turns it on.
const rightFlag = vi.hoisted(() => ({ on: false }));
vi.mock("@/shared/lib/tiles-right-slot", () => ({
  tilesRightSlotEnabled: async () => rightFlag.on,
}));
// The launch's tile layouts restore when a test says, and the pin return is only watched.
const launch = vi.hoisted(() => {
  const state = { restore: () => {}, restored: Promise.resolve() };
  return {
    state,
    reset() {
      state.restored = new Promise<void>((resolve) => (state.restore = resolve));
    },
    returnPinnedTiles: vi.fn(async (_org: string, _scope: string) => {}),
  };
});
vi.mock("@/shared/stores/viewer-store", async (original) => ({
  ...(await original<typeof import("@/shared/stores/viewer-store")>()),
  whenTileLayoutsRestored: () => launch.state.restored,
}));
vi.mock("@/features/shell/lib/pinned-edge-store", async (original) => ({
  ...(await original<typeof import("@/features/shell/lib/pinned-edge-store")>()),
  returnPinnedTiles: launch.returnPinnedTiles,
}));
const cliCrash = vi.hoisted(() => ({ active: false }));
// The tiles say which team they were given.
vi.mock("@/features/viewer/components/workspace-terminal-panels", () => ({
  WorkspaceTerminalPanels: ({ teamKey, teamHidden }: { teamKey: string; teamHidden?: boolean }) => {
    if (cliCrash.active) throw new Error("CLI tile crashed");
    // A warm team's grid stays mounted, hidden: only the shown team's is "cli-panels".
    return (
      <div data-testid={teamHidden ? "cli-panels-hidden" : "cli-panels"} data-team={teamKey} />
    );
  },
  WorkspaceInitOverlay: () => null,
}));

const trayCrash = vi.hoisted(() => ({ active: false }));
// The real tray, unless a test makes it throw.
vi.mock("@/features/viewer/components/shared-workspace-tray", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/features/viewer/components/shared-workspace-tray")>();
  return {
    ...real,
    SharedWorkspaceTray: (props: { teamKey: string }) => {
      if (trayCrash.active) throw new Error("tray crashed");
      return <real.SharedWorkspaceTray {...props} />;
    },
  };
});

// The workbench's DndContext as drawn: a test drives a drag through its own handlers.
const dnd = vi.hoisted(() => ({
  onDragStart: null as ((event: { active: { id: string } }) => void) | null,
  onDragEnd: null as
    | ((event: { active: { id: string }; over: { id: string } | null }) => void)
    | null,
}));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...core,
    DndContext: (props: React.ComponentProps<typeof core.DndContext>) => {
      if (props.collisionDetection?.name === "tileZonePriorityCollision") {
        dnd.onDragStart = props.onDragStart as typeof dnd.onDragStart;
        dnd.onDragEnd = props.onDragEnd as typeof dnd.onDragEnd;
      }
      return <core.DndContext {...props} />;
    },
  };
});

import { publishTeamTree, useTeamSurfaceStore } from "@/features/viewer/lib/team-surface-store";
import { useTerminalSectionRegistry } from "@/features/viewer/lib/terminal-section-registry";
import { tileZoneId } from "@/features/viewer/lib/terminal-drag";
import { Workbench } from "./workbench";
import {
  PanelMaximizeBoundary,
  PanelMaximizeButton,
} from "@/features/shell/right-pane/panel-maximize-boundary";
import { registerBuiltinPanels } from "@/features/shell/right-pane/builtin-panels";
import { revealSlot } from "@/features/shell/slots/reveal-slot";
import { useSlotAreas, workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { MAIN_FLOOR_VAR } from "@/features/viewer/components/terminal-split-divider";
import { INBOX_PANEL_ID, SCRATCH_PANEL_ID } from "@/features/shell/right-pane/right-pane-layout";

const A = `${MOCK_ORG_SLUG}:default`;
const B = `${MOCK_ORG_SLUG}:other`;
const story = (id: string, storyFilePath?: string): Workspace => ({
  id,
  kind: "story",
  cwd: `/${id}`,
  status: "ready",
  ...(storyFilePath ? { storyFilePath } : {}),
});

function seed(over: Partial<ReturnType<typeof useViewerStore.getState>> = {}) {
  useViewerStore.setState({
    openedTeams: [A, B],
    workspaces: { [A]: [story("a-1"), story("a-2")], [B]: [story("b-1"), story("b-2")] },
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
    ...over,
  });
}

async function mount() {
  const view = render(
    <TooltipProvider>
      <Workbench />
    </TooltipProvider>,
  );
  await act(async () => {});
  return view;
}

const switchTo = async (team: string) => {
  act(() => useOrgStore.setState({ activeTeamName: team }));
  await act(async () => {});
};
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const all = (selector: string) => document.querySelectorAll<HTMLElement>(selector);
const chips = () =>
  Array.from(all("[data-workspace-bar] [data-tray-chip]")).map((c) =>
    c.getAttribute("data-tray-chip"),
  );

// Happy DOM drops calc(var(...)) flex values; capture what React assigns instead.
// A style is a Proxy that forwards `style.flex = v` to setProperty on the unwrapped
// declaration, so a probe write finds which unwrapped declaration is the column's.
function captureRightColumnFlex() {
  const writes = vi.spyOn(CSSStyleDeclaration.prototype, "setProperty");
  return () => {
    const style = q("[data-testid='right-pane-column']")?.style;
    if (!style) return undefined;
    style.setProperty("--flex-probe", "1");
    const column = writes.mock.contexts.at(-1);
    style.removeProperty("--flex-probe");
    return writes.mock.calls
      .filter((call, i) => writes.mock.contexts[i] === column && call[0] === "flex")
      .at(-1)?.[1];
  };
}

describe("Workbench: one CLI, one divider, one tray, one drag context", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    installMockBackend();
    registerBuiltinPanels();
    useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
    useTeamSurfaceStore.setState({ trees: {} });
  });

  afterEach(() => {
    cliCrash.active = false;
    trayCrash.active = false;
    cleanup();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    useUiStore.setState({ consoleSwitcherSlot: null });
    useViewerStore.setState({
      openedTeams: [],
      layoutMode: null,
      terminalVisible: false,
      trayMode: {},
      workspaces: {},
      activeWorkspace: {},
    });
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("mounts each CLI part once, outside the team views, and none of them remounts on a switch", async () => {
    seed();
    await mount();
    const parts = () => ({
      host: all("[data-xterm-host]"),
      section: all("[data-testid='terminal-section']"),
      divider: all("[data-testid='terminal-drag-handle']"),
      tray: all("[data-workspace-bar]"),
    });
    const before = parts();
    for (const list of Object.values(before)) expect(list).toHaveLength(1);
    for (const list of Object.values(before))
      expect(list[0].closest("[data-team-view]")).toBeNull();
    expect(liveInstanceCount("cli")).toBe(1);
    expect(q("[data-testid='cli-panels']")).toHaveAttribute("data-team", A);
    expect(chips()).toEqual(["a-1", "a-2"]);

    await switchTo("other");
    expect(q("[data-testid='cli-panels']")).toHaveAttribute("data-team", B);
    expect(chips()).toEqual(["b-1", "b-2"]);
    await switchTo("default");
    const after = parts();
    for (const key of Object.keys(before) as (keyof typeof before)[]) {
      expect(after[key]).toHaveLength(1);
      expect(after[key][0]).toBe(before[key][0]);
    }
    expect(liveInstanceCount("cli")).toBe(1);
  });

  it("settles an unsaved first-run layout through the Workbench only once", async () => {
    seed({ layoutMode: null, terminalVisible: false });
    await mount();
    expect(useViewerStore.getState().layoutMode).toBe("shared");
    expect(useViewerStore.getState().terminalVisible).toBe(true);
    act(() => useViewerStore.getState().setLayoutMode("console"));
    await switchTo("other");
    expect(useViewerStore.getState().layoutMode).toBe("console");
  });

  it("settles a first-run team without tiles to the viewer", async () => {
    seed({ layoutMode: null, terminalVisible: true, workspaces: {}, activeWorkspace: {} });
    await mount();
    expect(useViewerStore.getState().layoutMode).toBe("viewer");
    expect(useViewerStore.getState().terminalVisible).toBe(false);
  });

  it("an unopened active team keeps the empty-state ladder reachable and the CLI on that team", async () => {
    seed({ openedTeams: [B], layoutMode: "console", terminalVisible: true });
    await mount();
    expect(q("[data-testid='workbench-viewer-region']")!.style.display).not.toBe("none");
    expect(q("[data-testid='cli-panels']")!.getAttribute("data-team")).toBe(A);
    expect(q("[data-workspace-bar]")).not.toBeNull();
  });

  it("keeps no-team Settings tabs visible when the settings-open flag is set", async () => {
    seed({ openedTeams: [], layoutMode: "console" });
    useOrgStore.setState({ activeTeamName: null });
    registerVirtualTab("virtual://sv3-settings-probe", "Settings", () => (
      <div data-testid="settings-probe" />
    ));
    useUiStore.setState({
      settingsPanelOpen: true,
      noTeamTabs: ["virtual://sv3-settings-probe"],
      noTeamActiveTab: "virtual://sv3-settings-probe",
    });
    await mount();
    const host = q("[data-testid='no-team-tab-host']")!;
    expect(host).not.toBeNull();
    expect(q("[data-testid='settings-probe']")).not.toBeNull();
    expect(host.parentElement!.style.display).not.toBe("none");
    expect(q("[data-testid='workbench-viewer-region']")!.style.display).not.toBe("none");
  });

  it("the pane's divider steps from its bound when the saved split is past it (the bottom slot's)", async () => {
    seed({ layoutMode: "shared", lastTerminalMode: "shared", terminalSplitRatio: 0.97 });
    await mount();
    const handle = q("[data-testid='terminal-drag-handle']")!;
    expect(handle).toHaveAttribute("aria-valuenow", "10");
    // One step up from the pane's 10%, not from the slot's 3%.
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(useViewerStore.getState().terminalSplitRatio).toBe(0.88);
  });

  it("a CLI render failure leaves the shell and team view available and retries locally", async () => {
    seed({ layoutMode: "console" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    cliCrash.active = true;
    await mount();
    expect(q("[data-testid='workbench']")).not.toBeNull();
    expect(q(`[data-team-view='${A}']`)).not.toBeNull();
    expect(q("[data-crashed-team='global-cli']")).not.toBeNull();
    cliCrash.active = false;
    const retry = q("[data-crashed-team='global-cli'] button")!;
    act(() => retry.click());
    expect(q("[data-testid='cli-panels']")).not.toBeNull();
    expect(q("[data-crashed-team='global-cli']")).toBeNull();
  });

  it("a tray render failure shows its own retry card and leaves the CLI running", async () => {
    seed();
    vi.spyOn(console, "error").mockImplementation(() => {});
    trayCrash.active = true;
    await mount();
    expect(q("[data-testid='cli-panels']")).not.toBeNull();
    expect(q("[data-workspace-bar]")).toBeNull();
    expect(document.querySelectorAll("[data-crashed-team='global-cli']")).toHaveLength(1);
    trayCrash.active = false;
    act(() => q("[data-crashed-team='global-cli'] button")!.click());
    await act(async () => {});
    expect(q("[data-workspace-bar]")).not.toBeNull();
    expect(q("[data-testid='cli-panels']")).not.toBeNull();
    expect(q("[data-crashed-team='global-cli']")).toBeNull();
  });

  it("registers the one terminal section, with the split divider right above it", async () => {
    seed();
    const { unmount } = await mount();
    const section = useTerminalSectionRegistry.getState().section;
    expect(section).toBe(q("[data-testid='terminal-section']"));
    expect(section!.querySelector("[data-xterm-host]")).not.toBeNull();
    const divider = section!.parentElement!.querySelector(
      ":scope > [data-testid='terminal-drag-handle']",
    );
    expect(divider).not.toBeNull();
    // Above it in the same column (its screen-reader label may sit between them).
    expect(
      divider!.compareDocumentPosition(section!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await switchTo("other");
    expect(useTerminalSectionRegistry.getState().section).toBe(section);
    unmount();
    expect(useTerminalSectionRegistry.getState().section).toBeUndefined();
  });

  it("in the pane layout the tray spans the column under the CLI; collapsed, it stays on screen", async () => {
    seed();
    await mount();
    const bar = q("[data-workspace-bar]")!;
    const host = q("[data-xterm-host]")!;
    // A sibling of the terminal band, the column's last child, never inside the CLI.
    expect(host.contains(bar)).toBe(false);
    expect(bar.parentElement!.lastElementChild).toBe(bar);
    expect(bar.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    act(() => useViewerStore.getState().setLayoutMode("viewer"));
    expect(q("[data-workspace-bar]")).toBe(bar);
    expect(bar.querySelector("[data-agents-toggle]")).not.toBeNull();
    expect(q("[data-testid='terminal-section']")!.style.flex).toBe("0 0 0px");
    // The divider stays as the click-to-open target.
    expect(q("[data-testid='terminal-drag-handle']")).not.toBeNull();
  });

  it("full screen hides the viewer, fills the column with the CLI and portals the tray's top into the title bar", async () => {
    seed();
    const slot = document.body.appendChild(document.createElement("div"));
    useUiStore.setState({ consoleSwitcherSlot: slot });
    await mount();
    const host = q("[data-xterm-host]");
    act(() => useViewerStore.getState().setLayoutMode("console"));
    expect(q("[data-testid='workbench-viewer-region']")!.style.display).toBe("none");
    expect(q("[data-testid='terminal-section']")!.style.flex).toMatch(/^1/);
    expect(q("[data-testid='terminal-drag-handle']")).toBeNull();
    expect(slot.querySelector("[data-tray-chip='a-1']")).not.toBeNull();
    // The same CLI, only laid out again.
    expect(q("[data-xterm-host]")).toBe(host);
    await switchTo("other");
    expect(slot.querySelector("[data-tray-chip='b-1']")).not.toBeNull();
    expect(slot.querySelector("[data-tray-chip='a-1']")).toBeNull();
  });

  it.each([
    ["shared", "maximize"],
    ["console", "maximize"],
    ["shared", "overlay"],
    ["console", "overlay"],
  ] as const)(
    "%s releases the right-pane width for Inbox %s and restores it on Esc, close and reopen",
    async (layoutMode, presentation) => {
      seed({ layoutMode });
      const columnFlex = captureRightColumnFlex();
      await mount();
      const repoPath = `workspace:${MOCK_ORG_SLUG}:default:owner/repo`;
      render(
        createPortal(
          <TooltipProvider>
            <PanelMaximizeButton panelId={INBOX_PANEL_ID} repoPath={repoPath} />
            <PanelMaximizeBoundary panelId={INBOX_PANEL_ID} repoPath={repoPath} title="Inbox">
              <div>Inbox body</div>
            </PanelMaximizeBoundary>
          </TooltipProvider>,
          q(`[data-right-pane-host="${A}"]`)!,
        ),
      );
      const column = q("[data-testid='right-pane-column']")!;
      const section = q("[data-testid='terminal-section']")!;
      const cliColumn = section.parentElement!;
      const dockedFlex = columnFlex();
      expect(dockedFlex).toContain("0.3");
      expect(column.style.display).not.toBe("none");
      expect(useViewerStore.getState().rightPaneRatio).toBe(0.3);
      expect(cliColumn).toHaveClass("flex-1", "min-w-0");
      const shell = q(`[data-testid='${INBOX_PANEL_ID}-fullscreen-shell']`)!;
      const assertClosed = () => {
        expect(useViewerStore.getState().rightPaneOpen).toBe(false);
        expect(column.style.display).toBe("none");
        expect(column.style.flex).toBe("0 0 0px");
        expect(section.parentElement).toBe(cliColumn);
        expect(cliColumn).toHaveClass("flex-1");
      };
      const assertReopened = () => {
        expect(column.style.display).not.toBe("none");
        expect(useViewerStore.getState().rightPaneRatio).toBe(0.3);
      };

      if (presentation === "overlay") {
        act(() => revealSlot("right-pane", { surface: "inbox", presentation: "overlay" }));
      } else {
        fireEvent.click(document.querySelector('[aria-label="Maximize panel"]')!);
      }
      expect(shell).toHaveAttribute("data-fullscreen", "true");
      expect(columnFlex()).toBe("0 0 0px");
      expect(shell).toBeVisible();
      fireEvent.click(q("[data-testid='scratch-note-width-divider']")!);
      assertClosed();
      fireEvent.click(q("[data-testid='scratch-note-width-divider']")!);
      assertReopened();
      expect(shell).toHaveAttribute("data-fullscreen", "true");

      fireEvent.keyDown(document, { key: "Escape" });
      expect(shell).toHaveAttribute("data-fullscreen", "false");
      expect(useViewerStore.getState().maximizedPanel[A]).toBeUndefined();
      expect(columnFlex()).toBe(dockedFlex);
      fireEvent.click(q("[data-testid='scratch-note-width-divider']")!);
      assertClosed();
      fireEvent.click(q("[data-testid='scratch-note-width-divider']")!);
      assertReopened();
      expect(columnFlex()).toBe(dockedFlex);
      expect(q("[data-testid='workbench-viewer-region']")!.style.display).toBe(
        layoutMode === "console" ? "none" : "",
      );
      expect(q("[data-testid='terminal-drag-handle']") !== null).toBe(layoutMode === "shared");
    },
  );

  it("keeps classic Notes docked when the pane full-screen command sets maximize state", async () => {
    seed({
      rightPaneLayout: {
        sections: [
          {
            id: "notes",
            group: { panelIds: [SCRATCH_PANEL_ID], activePanelId: SCRATCH_PANEL_ID },
            collapsed: false,
            size: 1,
          },
        ],
      },
    });
    const columnFlex = captureRightColumnFlex();
    await mount();
    const dockedFlex = columnFlex();
    expect(dockedFlex).toContain("0.3");
    const toggle = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-pane-full-screen")!;
    act(() => toggle.run());
    expect(useViewerStore.getState().maximizedPanel[A]).toBe(SCRATCH_PANEL_ID);
    expect(columnFlex()).toBe(dockedFlex);
    expect(q("[data-testid='right-pane-column']")!.style.display).not.toBe("none");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(columnFlex()).toBe(dockedFlex);
    act(() => toggle.run());
    expect(useViewerStore.getState().maximizedPanel[A]).toBeUndefined();
    expect(columnFlex()).toBe(dockedFlex);
  });

  it("keeps a fallback tab docked and follows the shown team's maximize state", async () => {
    const absent = "pane:other:team/dashboard";
    seed({
      maximizedPanel: { [A]: INBOX_PANEL_ID },
      rightPaneLayout: {
        sections: [
          {
            id: "inbox",
            group: { panelIds: [absent, INBOX_PANEL_ID], activePanelId: absent },
            collapsed: false,
            size: 1,
          },
        ],
      },
    });
    const columnFlex = captureRightColumnFlex();
    await mount();
    expect(columnFlex()).toContain("0.3");
    act(() =>
      useViewerStore.getState().setRightPaneLayout({
        sections: [
          {
            id: "inbox",
            group: { panelIds: [INBOX_PANEL_ID], activePanelId: INBOX_PANEL_ID },
            collapsed: false,
            size: 1,
          },
        ],
      }),
    );
    expect(columnFlex()).toBe("0 0 0px");
    await switchTo("other");
    expect(columnFlex()).toContain("0.3");
    await switchTo("default");
    expect(columnFlex()).toBe("0 0 0px");
  });

  it("keeps the split when Notes still has docked content beside the maximized Inbox", async () => {
    seed();
    useViewerStore.setState((s) => ({
      rightPaneLayout: {
        sections: [
          ...s.rightPaneLayout.sections,
          {
            id: "notes",
            group: { panelIds: [SCRATCH_PANEL_ID], activePanelId: SCRATCH_PANEL_ID },
            collapsed: false,
            size: 1,
          },
        ],
      },
    }));
    const columnFlex = captureRightColumnFlex();
    await mount();
    act(() => useViewerStore.getState().setMaximized(A, INBOX_PANEL_ID));
    const column = q("[data-testid='right-pane-column']")!;
    expect(columnFlex()).toContain("0.3");
    expect(column.style.display).not.toBe("none");

    act(() =>
      useViewerStore.setState((s) => ({
        rightPaneLayout: {
          sections: s.rightPaneLayout.sections.map((section) =>
            section.id === "notes" ? { ...section, collapsed: true } : section,
          ),
        },
      })),
    );
    expect(columnFlex()).toContain("0.3");
    act(() =>
      useViewerStore.setState((s) => ({
        rightPaneLayout: { sections: s.rightPaneLayout.sections.filter((s) => s.id !== "notes") },
      })),
    );
    expect(columnFlex()).toBe("0 0 0px");
    act(() => useViewerStore.getState().setMaximized(A, null));
    expect(columnFlex()).toContain("0.3");

    act(() => useViewerStore.getState().toggleRightPane());
    expect(columnFlex()).toBe("0 0 0px");
    expect(column.style.display).toBe("none");
  });

  describe("⌘\\ with focus in the Agents pane, which hides with the CLI", () => {
    const toggle = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-terminal")!;
    const dockRoot = () => q("[data-testid='agents-dock'] .cs-agents")!;

    it.each(["a pane control", "a row popup chat"])(
      "hides the CLI from %s and does not strand focus on the page body",
      async (where) => {
        seed({ rightPaneOpen: false });
        await mount();
        // The team views are stand-ins here, so give the focus cascade its viewer to land in.
        const viewer = document.createElement("div");
        viewer.setAttribute("data-viewer-content", "");
        viewer.tabIndex = -1;
        document.body.append(viewer);
        let target: HTMLElement;
        if (where === "a pane control") {
          target = q("[data-testid='agents-launch']")!;
        } else {
          const popup = document.createElement("div");
          popup.setAttribute("data-row-popup", "");
          popup.innerHTML = "<textarea>chat draft</textarea>";
          dockRoot().append(popup);
          target = popup.querySelector("textarea")!;
        }
        act(() => target.focus());
        expect(document.activeElement).toBe(target);
        act(() => toggle.run());
        await act(async () => {
          await new Promise((r) => requestAnimationFrame(r));
        });
        expect(useViewerStore.getState().layoutMode).toBe("viewer");
        expect(q("[data-testid='agents-dock']")).toBeNull();
        expect(document.activeElement).toBe(viewer);
      },
    );
  });

  it("Cmd+1..9 jumps to the pill at that place in the active team's tray", async () => {
    seed();
    await mount();
    await switchTo("other");
    expect(useViewerStore.getState().trayOrderByTeam[B]).toEqual(["b-1", "b-2"]);
    const jump2 = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.jump-workspace-2")!;
    act(() => jump2.run());
    expect(useViewerStore.getState().activeWorkspace[B]).toBe("b-2");
    expect(useViewerStore.getState().activeWorkspace[A]).toBe("a-1");
  });

  it("the tray shows each team in its own mode: flat for one, grouped from its published tree for the other", async () => {
    const sref = (filePath: string) => ({
      fileName: filePath.split("/").pop()!,
      filePath,
      dependsOn: null,
      status: null,
      documentType: null,
      supportingDocs: null,
      sourceRepo: null,
      team: null,
    });
    const epic = (dirName: string, paths: string[]): DerivedPipelineTree => ({
      dirPath: dirName,
      dirName,
      absoluteDirPath: "",
      stories: paths.map(sref),
      subEpics: [],
      orderError: null,
      mainDoc: null,
    });
    const tree: DerivedPipelineTree = {
      dirPath: "",
      dirName: "",
      absoluteDirPath: "",
      stories: [],
      subEpics: [epic("alpha", ["/r/alpha/B-1.md"]), epic("beta", ["/r/beta/B-2.md"])],
      orderError: null,
      mainDoc: null,
    };
    seed({
      workspaces: {
        [A]: [story("a-1"), story("a-2")],
        [B]: [story("b-1", "/r/alpha/B-1.md"), story("b-2", "/r/beta/B-2.md")],
      },
      trayMode: { [B]: "grouped" },
    });
    publishTeamTree(B, tree);
    await mount();
    expect(q("[data-testid='workspace-epic-rail']")).toBeNull();
    await switchTo("other");
    const rails = Array.from(all("[data-epic-rail-pill]")).map((el) =>
      el.getAttribute("data-epic-rail-pill"),
    );
    expect(rails).toEqual(expect.arrayContaining(["alpha", "beta"]));
    await switchTo("default");
    expect(q("[data-testid='workspace-epic-rail']")).toBeNull();
    expect(chips()).toEqual(["a-1", "a-2"]);
  });

  it("a team switch mid-drag cancels the drag, and its release drops nothing", async () => {
    seed({
      workspaces: { [A]: [story("a-1")], [B]: [story("b-1")] },
      softClosedWorkspaces: { [A]: { "a-2": { workspace: story("a-2") } } },
    });
    await mount();
    const resize = vi.fn();
    window.addEventListener("resize", resize);
    act(() => dnd.onDragStart?.({ active: { id: "tray:a-2" } }));

    await switchTo("other");
    // Cancelling the old team's sensor never broadcasts a fake window resize.
    expect(resize).not.toHaveBeenCalled();
    act(() =>
      dnd.onDragEnd?.({ active: { id: "tray:a-2" }, over: { id: tileZoneId("a-1", "right") } }),
    );
    const s = useViewerStore.getState();
    expect(s.softClosedWorkspaces[A]?.["a-2"]).toBeDefined();
    expect(s.workspaces[A]?.map((w) => w.id)).toEqual(["a-1"]);
    expect(s.workspaces[B]?.map((w) => w.id)).toEqual(["b-1"]);
    window.removeEventListener("resize", resize);
  });

  it("with no active team the CLI stays mounted and the tray and divider draw nothing", async () => {
    seed();
    await mount();
    const host = q("[data-xterm-host]");
    act(() => useOrgStore.setState({ activeTeamName: null }));
    expect(q("[data-xterm-host]")).toBe(host);
    expect(q("[data-testid='cli-panels']")).toBeNull();
    expect(q("[data-workspace-bar]")).toBeNull();
    expect(q("[data-testid='terminal-drag-handle']")).toBeNull();
    expect(liveInstanceCount("cli")).toBe(1);
  });
});

/** Sets the bottom panel's mode, as its Settings row does; unset, its default (pushing main up). */
const bottomMode = (mode: "over" | "push" | undefined) =>
  useViewerStore.setState((s) => ({
    settings: { ...s.settings, panels: mode ? { bottom: { mode } } : undefined },
  }));

describe("Workbench: the bottom slot", () => {
  beforeEach(() => {
    // These rows read the split main and the slot share: the slot pushing main up. Opened over
    // main, below, main keeps the column.
    bottomMode("push");
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    installMockBackend();
    registerBuiltinPanels();
    useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
    useTeamSurfaceStore.setState({ trees: {} });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    useViewerStore.setState({
      openedTeams: [],
      layoutMode: null,
      terminalVisible: false,
      trayMode: {},
      workspaces: {},
      activeWorkspace: {},
    });
    bottomMode(undefined);
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
  });

  const slotOn = () =>
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
  const section = () => q("[data-testid='terminal-section']")!;

  it("is one workspace slot: its strip across its top, then the one CLI, with the dock beside it", async () => {
    seed();
    slotOn();
    await mount();
    expect(section()).toHaveAttribute("data-bottom-slot");
    const slot = q("[data-workspace-slot='bottom']")!;
    const bar = q("[data-workspace-bar]")!;
    const host = q("[data-xterm-host]")!;
    expect(slot.parentElement).toBe(section());
    expect(slot.firstElementChild!.contains(bar)).toBe(true);
    expect(bar.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.contains(host)).toBe(true);
    expect(all("[data-workspace-bar]")).toHaveLength(1);
    expect(liveInstanceCount("cli")).toBe(1);
    // No Agents column sits beside the slot (Live agents is the list), and the slot holds none.
    expect(q("[data-testid='agents-dock']")).toBeNull();
    expect(
      slot.querySelector("[data-testid='agents-dock'], [data-testid='agents-width-divider']"),
    ).toBeNull();
  });

  it("shows as a split, with its edge, unless hidden; full screen fills the column, hiding main and the edge", async () => {
    for (const saved of [
      { layoutMode: "shared" as const, terminalVisible: false },
      { layoutMode: "console" as const, terminalVisible: true },
    ]) {
      const full = saved.layoutMode === "console";
      seed(saved);
      slotOn();
      await mount();
      const display = q("[data-testid='workbench-viewer-region']")!.style.display;
      if (full) expect(display, saved.layoutMode).toBe("none");
      else expect(display, saved.layoutMode).not.toBe("none");
      expect(section().style.flex, saved.layoutMode).not.toBe("0 0 0px");
      if (full) {
        // The whole column, as the classic pane's full screen: no floor, and no edge to drag.
        expect(section().style.flex).toBe("1 1 0%");
        expect(q("[data-testid='terminal-drag-handle']")).toBeNull();
      } else {
        // The 160px floor, which the slot's edge scales down in a column too short for two.
        expect(section().style.minHeight).toBe("var(--cs-slot-floor, 160px)");
        const edge = q("[data-testid='terminal-drag-handle']")!;
        expect(edge).toHaveAttribute("role", "separator");
        expect(edge).toHaveAttribute("aria-label", "Resize bottom");
      }
      // The saved fields are untouched, so turning the slot off gives them back.
      expect(useViewerStore.getState().layoutMode).toBe(saved.layoutMode);
      expect(useViewerStore.getState().terminalVisible).toBe(saved.terminalVisible);
      cleanup();
    }
  });

  it("⌘\\ hides the slot, giving main the column, then shows it again (tiles on)", async () => {
    tilesFlag.on = true;
    try {
      seed({
        layoutMode: "shared",
        terminalVisible: true,
        lastTerminalMode: "shared",
        rightPaneOpen: false,
      });
      slotOn();
      await mount();
      const toggle = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-terminal")!;
      const region = () => q("[data-testid='workbench-viewer-region']")!;
      expect(toggle.available?.() ?? true).toBe(true);
      expect(section().style.flex).not.toBe("0 0 0px");

      act(() => toggle.run());
      expect(useViewerStore.getState().layoutMode).toBe("viewer");
      // Hidden: nothing of the slot keeps height, and main takes the whole column.
      expect(section().style.flex).toBe("0 0 0px");
      expect(section().style.minHeight).toBe("");
      // jsdom keeps a var() flex beside the longhands written after it, so read the grow.
      expect(region().style.flexGrow).toBe("1");
      // The strip hides with the slot, so its top edge stays as the pane's kept border: a
      // collapsed button that opens it again.
      const kept = q("[data-testid='terminal-drag-handle']")!;
      expect(kept).toHaveAttribute("role", "button");
      expect(kept).toHaveAttribute("aria-expanded", "false");
      expect(kept.getAttribute("aria-label")).toMatch(/^Expand bottom slot/);

      act(() => toggle.run());
      expect(useViewerStore.getState().layoutMode).toBe("shared");
      expect(section().style.flex).not.toBe("0 0 0px");
      expect(section().style.minHeight).toBe("var(--cs-slot-floor, 160px)");
      expect(q("[data-testid='terminal-drag-handle']")).toHaveAttribute("role", "separator");
    } finally {
      tilesFlag.on = false;
    }
  });

  it("a saved hidden slot starts hidden, and its kept edge opens it at the saved size", async () => {
    for (const open of ["click", "Enter"] as const) {
      seed({
        layoutMode: "viewer",
        terminalVisible: false,
        lastTerminalMode: "shared",
        terminalSplitRatio: 0.6,
      });
      slotOn();
      await mount();
      expect(section().style.flex, open).toBe("0 0 0px");
      const kept = q("[data-testid='terminal-drag-handle']")!;
      expect(kept, open).toHaveAttribute("aria-expanded", "false");
      if (open === "click") fireEvent.click(kept);
      else fireEvent.keyDown(kept, { key: "Enter" });
      expect(useViewerStore.getState().layoutMode, open).toBe("shared");
      expect(useViewerStore.getState().terminalSplitRatio, open).toBe(0.6);
      expect(section().style.flex, open).toContain("0.6");
      expect(q("[data-testid='terminal-drag-handle']"), open).toHaveAttribute("role", "separator");
      cleanup();
    }
  });

  it("a click, Enter or Space on its edge collapses it, as ⌘\\ does: one hidden state", async () => {
    const toggle = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-terminal")!;
    const edge = () => q("[data-testid='terminal-drag-handle']")!;
    for (const collapse of ["click", "Enter", " "] as const) {
      seed({ lastTerminalMode: "shared", terminalSplitRatio: 0.6 });
      slotOn();
      await mount();
      expect(edge(), collapse).toHaveAttribute("role", "separator");
      if (collapse === "click") fireEvent.click(edge());
      else fireEvent.keyDown(edge(), { key: collapse });
      expect(useViewerStore.getState().layoutMode, collapse).toBe("viewer");
      expect(section().style.flex, collapse).toBe("0 0 0px");
      expect(edge(), collapse).toHaveAttribute("aria-expanded", "false");
      // ⌘\ opens what the edge collapsed, at the saved height.
      act(() => toggle.run());
      expect(useViewerStore.getState().layoutMode, collapse).toBe("shared");
      expect(useViewerStore.getState().terminalSplitRatio, collapse).toBe(0.6);
      expect(edge(), collapse).toHaveAttribute("role", "separator");
      // And the edge opens what ⌘\ collapsed.
      act(() => toggle.run());
      expect(useViewerStore.getState().layoutMode, collapse).toBe("viewer");
      fireEvent.click(edge());
      expect(useViewerStore.getState().layoutMode, collapse).toBe("shared");
      expect(section().style.flex, collapse).toContain("0.6");
      cleanup();
    }
  });

  it("pushes main up by default", async () => {
    bottomMode(undefined);
    seed({ lastTerminalMode: "shared", terminalSplitRatio: 0.6 });
    slotOn();
    await mount();
    expect(section()).toHaveAttribute("data-panel-mode", "push");
    expect(section().style.zIndex).toBe("");
  });

  describe("opened over main, as chosen", () => {
    beforeEach(() => bottomMode("over"));
    afterEach(() => {
      tilesFlag.on = false;
    });
    const region = () => q("[data-testid='workbench-viewer-region']")!;
    const edge = () => q("[data-testid='terminal-drag-handle']")!;

    it("main keeps the whole column and the slot draws over its foot; hidden, as pushing", async () => {
      tilesFlag.on = true;
      seed({ lastTerminalMode: "shared", terminalSplitRatio: 0.6 });
      slotOn();
      await mount();
      expect(section()).toHaveAttribute("data-panel-mode", "over");
      expect(region().style.flex).toBe("1 1 0px");
      expect(region().style.minHeight).toBe("var(--cs-main-floor, 80px)");
      // Main is its own stacking context, so nothing it layers draws out over the slot; the slot,
      // positioned and opaque on a layer above main's, paints over its foot.
      expect(region().style.isolation).toBe("isolate");
      expect(section().style.position).toBe("relative");
      expect(section().style.zIndex).toBe("1");
      expect(section()).toHaveClass("bg-background");
      // The bottom's own tile bodies, in the main row's layer, draw with it.
      const layer = await waitFor(() => {
        const el = q("[data-tile-body-layer]");
        expect(el).not.toBeNull();
        return el!;
      });
      expect(layer).toHaveClass("z-[1]");
      // They are the bottom's, not main's: nothing of them is under the bottom.
      expect(layer.style.getPropertyValue("--cs-under-bottom")).toBe("");
      expect(section().style.minHeight).toBe("var(--cs-slot-floor, 160px)");
      expect(edge()).toHaveAttribute("role", "separator");
      // Hidden, nothing of it keeps height, its kept edge at the column's foot, as pushing.
      fireEvent.click(edge());
      expect(useViewerStore.getState().layoutMode).toBe("viewer");
      expect(section()).not.toHaveAttribute("data-panel-mode");
      expect(section().style.flex).toBe("0 0 0px");
      expect(section().style.position).toBe("");
      expect(section().style.zIndex).toBe("");
      expect(region().style.isolation).toBe("");
      expect(edge()).toHaveAttribute("aria-expanded", "false");
      expect(edge().style.marginTop).toBe("0px");
    });

    it("its edge's right-click menu switches it to pushing main up and back, as Settings does", async () => {
      seed({ lastTerminalMode: "shared", terminalSplitRatio: 0.6 });
      slotOn();
      await mount();
      fireEvent.contextMenu(edge());
      const push = await waitFor(() => {
        const item = [...document.querySelectorAll("[role='menuitemradio']")].find(
          (el) => el.textContent === "Pushes main up",
        );
        expect(item).toBeDefined();
        return item as HTMLElement;
      });
      const over = [...document.querySelectorAll("[role='menuitemradio']")].find(
        (el) => el.textContent === "Opens over main",
      )!;
      expect(over).toHaveAttribute("aria-checked", "true");
      fireEvent.click(push);
      expect(useViewerStore.getState().settings.panels).toEqual({ bottom: { mode: "push" } });
      expect(section()).toHaveAttribute("data-panel-mode", "push");
      expect(section().style.flex).toContain("calc(1 - var(--cs-term-split, 0.6))");
      expect(region().getAttribute("style")).toContain("flex: var(--cs-term-split, 0.6)");
      expect(section()).not.toHaveClass("bg-background");
      // ⌘K's switch takes it back over main.
      const palette = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.panel-mode-bottom")!;
      expect(palette.available?.()).toBe(true);
      expect(palette.paletteLabel?.()).toBe("Bottom slot: Opens over main");
      act(() => palette.run());
      expect(section()).toHaveAttribute("data-panel-mode", "over");
      // jsdom keeps a var() flex beside the longhands written after it, so read the grow.
      expect(region().style.flexGrow).toBe("1");
    });
  });

  it("main keeps an 80px floor while the slot shows, and none while it is hidden", async () => {
    seed();
    slotOn();
    await mount();
    const region = () => q("[data-testid='workbench-viewer-region']")!;
    expect(region().style.minHeight).toBe("var(--cs-main-floor, 80px)");
    expect(region().getAttribute("style")).not.toContain("160px");
    expect(section().style.minHeight).toBe("var(--cs-slot-floor, 160px)");
    act(() => useViewerStore.getState().setLayoutMode("viewer"));
    expect(region().style.minHeight).toBe("");
  });

  it("hidden by its edge, the slot keeps its workspace, and its CLI stays mounted without tiles", async () => {
    seed();
    slotOn();
    await mount();
    const host = q("[data-xterm-host]");
    const before = {
      active: useViewerStore.getState().activeWorkspace,
      tiles: useViewerStore.getState().workspaceTileLayout,
    };
    fireEvent.click(q("[data-testid='terminal-drag-handle']")!);
    expect(useViewerStore.getState().layoutMode).toBe("viewer");
    expect(q("[data-xterm-host]")).toBe(host);
    expect(useViewerStore.getState().activeWorkspace).toEqual(before.active);
    expect(useViewerStore.getState().workspaceTileLayout).toEqual(before.tiles);
  });

  describe("focus as it hides and shows", () => {
    const toggle = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-terminal")!;
    const frame = () =>
      act(async () => {
        await new Promise((r) => requestAnimationFrame(r));
      });
    /** The team views are stand-ins here: the viewer the hide lands in. */
    const viewerContent = () => {
      const viewer = document.createElement("div");
      viewer.setAttribute("data-viewer-content", "");
      viewer.tabIndex = -1;
      document.body.append(viewer);
      return viewer;
    };

    it("hidden with focus in the slot, focus goes to the viewer, not the page body", async () => {
      seed({ rightPaneOpen: false });
      slotOn();
      await mount();
      const viewer = viewerContent();
      const inSlot = q("[data-workspace-slot='bottom']")!;
      inSlot.tabIndex = -1;
      act(() => inSlot.focus());
      act(() => toggle.run());
      await frame();
      expect(useViewerStore.getState().layoutMode).toBe("viewer");
      expect(document.activeElement).toBe(viewer);
    });

    it("hidden by its edge, focus stays on the edge, the way back", async () => {
      seed({ rightPaneOpen: false });
      slotOn();
      await mount();
      viewerContent();
      const edge = q("[data-testid='terminal-drag-handle']")!;
      act(() => edge.focus());
      fireEvent.keyDown(edge, { key: "Enter" });
      await frame();
      expect(useViewerStore.getState().layoutMode).toBe("viewer");
      expect(document.activeElement).toBe(q("[data-testid='terminal-drag-handle']"));
    });

    it("hidden with focus elsewhere, focus stays there", async () => {
      seed({ rightPaneOpen: false });
      slotOn();
      await mount();
      viewerContent();
      const elsewhere = document.createElement("textarea");
      document.body.append(elsewhere);
      act(() => elsewhere.focus());
      act(() => toggle.run());
      await frame();
      expect(useViewerStore.getState().layoutMode).toBe("viewer");
      expect(document.activeElement).toBe(elsewhere);
    });
  });

  it("with no team it is a 28px line, with the CLI kept mounted and no edge", async () => {
    seed();
    slotOn();
    await mount();
    const host = q("[data-xterm-host]");
    act(() => useOrgStore.setState({ activeTeamName: null }));
    expect(q("[data-testid='bottom-slot-no-workspace']")).toHaveTextContent(
      "Bottom · No workspace",
    );
    expect(section().style.flex).toBe("0 0 28px");
    expect(q("[data-testid='terminal-drag-handle']")).toBeNull();
    expect(q("[data-workspace-bar]")).toBeNull();
    expect(q("[data-xterm-host]")).toBe(host);
  });

  it("with tiles on draws no slot label, and no ▾ while the bottom is the one area", async () => {
    tilesFlag.on = true;
    try {
      seed({ layoutMode: null });
      slotOn();
      await mount();
      // With tiles on there is no strip at all (D79): the classic tray goes, and nothing replaces it.
      await waitFor(() => expect(q("[data-workspace-bar]")).toBeNull());
      expect(q("[data-testid=workspace-bar-chrome]")).toBeNull();
      expect(document.querySelector("[data-slot-label]")).toBeNull();
      expect(document.querySelector("[data-area-switcher]")).toBeNull();
    } finally {
      tilesFlag.on = false;
    }
  });

  it("draws no slot label with tiles off or with no context repo open", async () => {
    seed();
    slotOn();
    await mount();
    const label = () => document.querySelector("[data-slot-label]");
    // Tiles off: the classic tray, with no label.
    expect(q("[data-workspace-bar]")).not.toBeNull();
    expect(label()).toBeNull();
    act(() => useOrgStore.setState({ activeTeamName: null }));
    expect(label()).toBeNull();
  });

  it("turning on keeps the same CLI: it is only laid out again", async () => {
    seed();
    await mount();
    const host = q("[data-xterm-host]");
    slotOn();
    expect(q("[data-xterm-host]")).toBe(host);
    expect(liveInstanceCount("cli")).toBe(1);
  });
});

describe("Workbench: the right edge across the four flag states", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    installMockBackend();
    registerBuiltinPanels();
    useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
    useTeamSurfaceStore.setState({ trees: {} });
  });

  afterEach(() => {
    tilesFlag.on = false;
    rightFlag.on = false;
    cleanup();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    useViewerStore.setState({
      openedTeams: [],
      layoutMode: null,
      terminalVisible: false,
      trayMode: {},
      workspaces: {},
      activeWorkspace: {},
    });
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
  });

  const edge = () => ({
    pane: q("[data-testid='right-pane-column']") !== null,
    divider: q("[data-testid='scratch-note-width-divider']") !== null,
    rail: q("[data-testid='pinned-edge']") !== null,
    layer: q("[data-tile-body-layer]") !== null,
  });

  it("tiles off: the right pane and its divider, and no tile layer", async () => {
    seed();
    await mount();
    await waitFor(() => expect(q("[data-testid='right-pane-column']")).not.toBeNull());
    expect(edge()).toEqual({ pane: true, divider: true, rail: false, layer: false });
  });

  it("tiles on: the right bar's rail over the tile layer, no right pane", async () => {
    tilesFlag.on = true;
    seed({ layoutMode: null });
    await mount();
    await waitFor(() => expect(q("[data-testid='pinned-edge']")).not.toBeNull());
    expect(edge()).toEqual({ pane: false, divider: false, rail: true, layer: true });
  });

  it("tiles and the bottom slot on: the right bar still, over the tile layer", async () => {
    tilesFlag.on = true;
    seed({ layoutMode: null });
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mount();
    await waitFor(() => expect(q("[data-testid='pinned-edge']")).not.toBeNull());
    expect(edge()).toEqual({ pane: false, divider: false, rail: true, layer: true });
  });

  it("with the right slot on too: an empty right edge, and the bottom's tile layer still registered", async () => {
    tilesFlag.on = true;
    rightFlag.on = true;
    seed({ layoutMode: null });
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mount();
    const layer = await waitFor(() => {
      const el = q("[data-tile-body-layer]");
      expect(el).not.toBeNull();
      return el!;
    });
    await act(async () => {});
    // The right edge is the slim Notes rail: no bar, no pane, no divider.
    expect(edge()).toEqual({ pane: false, divider: false, rail: true, layer: true });
    expect(q("[data-right-bar]")).toBeNull();
    expect(layer).toHaveAttribute("data-tile-area", "bottom");
    expect(useRightBarDock.getState().layer).toBe(layer);
  });

  /** Each child of `el`: its test id (else its tag) and the styles that place it. */
  const shape = (el: Element) =>
    [...el.children].map((child) => {
      const { flex, display, minHeight } = (child as HTMLElement).style;
      return [
        child.getAttribute("data-testid") ?? child.tagName.toLowerCase(),
        flex,
        display,
        minHeight,
      ]
        .filter(Boolean)
        .join(" | ");
    });

  it.each([
    ["shown at rest", true],
    ["hidden", false],
  ])(
    "with the right slot on, %s: the upper row holds main, then right (the edge between while hidden); bottom is under it",
    async (_name, open) => {
      tilesFlag.on = true;
      rightFlag.on = true;
      seed({ layoutMode: null, rightPaneOpen: open, rightAreaSeeded: true });
      act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
      await mount();
      const upper = await waitFor(() => {
        const el = q("[data-testid='workbench-upper-row']");
        expect(el).not.toBeNull();
        return el!;
      });
      await act(async () => {});
      // The right area is registered, so a context-repo or team switch unbinds it.
      expect(useSlotAreas.getState().areas.map((a) => a.id)).toContain("right");
      // The bottom's layout over main and main's floor are on the upper row, not on main inside it.
      expect(upper.style.flex).not.toBe("");
      expect(upper.style.minHeight).toContain(MAIN_FLOOR_VAR);
      const region = q("[data-testid='workbench-viewer-region']")!;
      expect(region.style.minHeight).toBe("");
      expect(region.style.flex).toBe("1 1 0px");
      expect({
        column: shape(upper.parentElement!),
        upper: shape(upper),
      }).toMatchSnapshot();
    },
  );

  it("with the right slot on and the bottom opened over main, the bottom stops at right's left edge; pushing, it spans under both", async () => {
    tilesFlag.on = true;
    rightFlag.on = true;
    bottomMode("over");
    seed({ layoutMode: null, rightPaneOpen: true, rightAreaSeeded: true });
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mount();
    const column = await waitFor(() => {
      const el = q("[data-testid='right-slot-column']");
      expect(el).not.toBeNull();
      return el!;
    });
    const section = q("[data-testid='terminal-section']")!;
    expect(section).toHaveAttribute("data-panel-mode", "over");
    // Unbound, right is at its kept width, and the bottom is the rest of the row's width.
    expect(column).toBeVisible();
    expect(section.style.width).toMatch(/^calc\(100% - calc\(\(1 - var\(/);
    // Hidden, right draws nothing, so the bottom has the whole width.
    act(() => useViewerStore.setState({ rightPaneOpen: false }));
    expect(section.style.width).toBe("");
    act(() => useViewerStore.setState({ rightPaneOpen: true }));
    act(() => bottomMode("push"));
    expect(section).toHaveAttribute("data-panel-mode", "push");
    expect(section.style.width).toBe("");
    bottomMode(undefined);
  });
});

describe("Workbench: the right panel's mode, with a workspace in right", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    installMockBackend();
    registerBuiltinPanels();
    useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
    useTeamSurfaceStore.setState({ trees: {} });
  });
  afterEach(() => {
    tilesFlag.on = false;
    rightFlag.on = false;
    cleanup();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    useSlotAreas.setState({ bindings: {} });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    useViewerStore.setState((s) => ({
      settings: { ...s.settings, panels: undefined },
      openedTeams: [],
      layoutMode: null,
      workspaces: {},
      activeWorkspace: {},
    }));
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
  });

  async function mountBound(panels: "push" | "over" | "full") {
    tilesFlag.on = true;
    rightFlag.on = true;
    seed({ layoutMode: null, rightPaneOpen: true, rightAreaSeeded: true });
    useViewerStore.setState((s) => ({
      settings: {
        ...s.settings,
        panels: { right: panels === "full" ? { fullscreen: true } : { mode: panels } } as never,
      },
    }));
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mount();
    await waitFor(() => expect(q("[data-testid='right-slot-column']")).not.toBeNull());
    act(() => useSlotAreas.setState({ bindings: { right: workspaceScopeOf(A, "a-2")! } }));
    await act(async () => {});
  }
  const column = () => q("[data-testid='right-slot-column']")!;
  const region = () => q("[data-testid='workbench-viewer-region']")!;

  it("pushing: right sits beside main in the flow, over nothing", async () => {
    await mountBound("push");
    expect(column().style.position).toBe("");
    expect(region().style.isolation).toBe("");
    expect(q("[data-testid='right-slot-fullscreen']")).toHaveAttribute("data-fullscreen", "false");
  });

  it("over main: right is drawn on its own layer over main, which keeps the whole row", async () => {
    await mountBound("over");
    expect(column().style.position).toBe("relative");
    expect(column().style.zIndex).toBe("1");
    expect(region().style.isolation).toBe("isolate");
    expect(region().style.flex).toBe("1 1 0px");
  });

  it("full screen: right fills the window through the shared overlay, in the flow", async () => {
    await mountBound("full");
    expect(q("[data-testid='right-slot-fullscreen']")).toHaveAttribute("data-fullscreen", "true");
    expect(column().style.position).toBe("");
  });
});

describe("Workbench: the pinned tiles' return at launch", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    installMockBackend();
    registerBuiltinPanels();
    useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
    useTeamSurfaceStore.setState({ trees: {} });
    launch.reset();
    launch.returnPinnedTiles.mockClear();
    tilesFlag.on = true;
    seed({ layoutMode: null });
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
  });

  afterEach(() => {
    tilesFlag.on = false;
    rightFlag.on = false;
    cleanup();
    document.body.innerHTML = "";
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    useViewerStore.setState({
      openedTeams: [],
      layoutMode: null,
      workspaces: {},
      activeWorkspace: {},
    });
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
    launch.state.restored = Promise.resolve();
  });

  const slotShown = () =>
    waitFor(() => expect(useViewerStore.getState().terminalLayout.rightSlot).toBe(true));

  it("under the right slot, returns the org's pins once the tile layouts are restored", async () => {
    rightFlag.on = true;
    await mount();
    await slotShown();
    await act(async () => {});
    expect(launch.returnPinnedTiles).not.toHaveBeenCalled();
    await act(async () => launch.state.restore());
    await waitFor(() =>
      expect(launch.returnPinnedTiles).toHaveBeenCalledWith(
        MOCK_ORG_SLUG,
        `${MOCK_ORG_SLUG}:default`,
      ),
    );
    expect(launch.returnPinnedTiles).toHaveBeenCalledTimes(1);
  });

  it("returns nothing for an org the window left before the layouts were restored", async () => {
    rightFlag.on = true;
    await mount();
    await slotShown();
    act(() => useOrgStore.setState({ activeOrgSlug: "elsewhere", activeTeamName: "default" }));
    await act(async () => launch.state.restore());
    await waitFor(() => expect(launch.returnPinnedTiles).toHaveBeenCalled());
    expect(launch.returnPinnedTiles.mock.calls.map(([org]) => org)).toEqual(["elsewhere"]);
  });

  it("with the right bar, never returns the pins", async () => {
    await mount();
    await waitFor(() => expect(q("[data-testid='pinned-edge']")).not.toBeNull());
    await act(async () => launch.state.restore());
    await act(async () => {});
    expect(launch.returnPinnedTiles).not.toHaveBeenCalled();
  });
});
