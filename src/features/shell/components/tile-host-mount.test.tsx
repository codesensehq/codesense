// SPDX-License-Identifier: MIT
/**
 * The tile host's one mount site: with the tiles flag off it mounts nothing, so the team view
 * is today's; with it on it hosts the active team's foreground tree and mounts a viewer only
 * for a tile-ref leaf, once, in its tile's tab frame. A doc body resolves against the org its
 * key names, and a story body keeps the org root it mounted under across team and org switches.
 * A terminal moved into a tile mounts its one pane; a workspace leaf mounts its body only when the
 * host draws workspace leaves, and never reads as a terminal tab.
 */
import { act, fireEvent, render, screen } from "@/test-utils";
import { readFileSync } from "fs";
import { resolve } from "path";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerTileGrid } from "@/features/viewer/lib/tile-arrangement";
import { SheetOpen } from "@/shared/lib/open-sheets";
import { focusLandmark } from "@/shared/tiling/landmarks";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { FakeObserver, stubTileMeasure, type TestBox } from "@/shared/tiling/tile-host.test-util";

// A fresh read per call, unless a test holds one boot read (`boot`), as the app does.
const flag = vi.hoisted(() => ({ on: false, boot: null as Promise<boolean> | null }));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => flag.boot ?? Promise.resolve(flag.on),
}));
// The slots' sub-flags and the window they read in; off unless a test turns them on.
const slots = vi.hoisted(() => ({ bottom: false, main: false, mainWindow: true }));
vi.mock("@/shared/lib/tiles-bottom-slot", () => ({
  tilesBottomSlotEnabled: async () => slots.bottom,
}));
vi.mock("@/shared/lib/tiles-main-workspace", () => ({
  tilesMainWorkspaceEnabled: async () => slots.main,
}));
vi.mock("@/shared/lib/current-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => slots.mainWindow,
}));

/** Each viewer's file as it mounts and each render, by file. */
const viewers = vi.hoisted(() => ({
  mounts: [] as string[],
  renders: {} as Record<string, number>,
  badges: {} as Record<string, (badge: { count: number; severity: string } | null) => void>,
  problems: {} as Record<string, (problem: { kind: string; message: string }) => void>,
  /** Each viewer's handler for a key pressed inside its frame, by file. */
  shortcuts: {} as Record<
    string,
    (key: { key: string; code: string; metaKey?: boolean }) => boolean
  >,
}));
vi.mock("@/shared/hooks/use-team-pipeline-repo-path", () => ({
  useTeamPipelineRepoPath: () => "/repo",
}));
vi.mock("@/features/dashboard/components/story-aware-markdown", () => ({
  StoryAwareMarkdown: ({ filePath }: { filePath: string }) => <div data-markdown-of={filePath} />,
}));
// A file tile's editor is its own file's to test; here it is a marker of the tile it edits.
vi.mock("@/features/viewer/components/file-tile-editor", () => ({
  FileTileEditor: ({ tileKey }: { tileKey: string }) => <div data-editor-of={tileKey} />,
}));
// A file tile's panels are their own file's to test; here they mark the tile they wrap.
vi.mock("@/features/viewer/components/file-tile-panels", () => ({
  FileTilePanels: ({ tileKey, children }: { tileKey: string; children: ReactNode }) => (
    <div data-panels-of={tileKey}>{children}</div>
  ),
}));
vi.mock("@/features/dashboard/components/html-viewer", async () => {
  const { useEffect } = await import("react");
  const { useEffectiveRefreshKey } = await import("@/shared/hooks/use-effective-refresh-key");
  return {
    HtmlViewer: ({
      filePath,
      refreshKey,
      changedPaths,
      visible,
      onBadge,
      onDocProblem,
      onFrameElement,
      onFrameShortcut,
    }: {
      filePath: string;
      refreshKey?: number;
      changedPaths?: Set<string> | null;
      visible: boolean;
      onBadge(badge: { count: number; severity: string } | null): void;
      onDocProblem?(problem: { kind: string; message: string }): void;
      onFrameElement?(element: HTMLIFrameElement | null): void;
      onFrameShortcut?(key: { key: string; code: string; metaKey?: boolean }): boolean;
    }) => {
      viewers.renders[filePath] = (viewers.renders[filePath] ?? 0) + 1;
      viewers.badges[filePath] = onBadge;
      if (onDocProblem) viewers.problems[filePath] = onDocProblem;
      if (onFrameShortcut) viewers.shortcuts[filePath] = onFrameShortcut;
      useEffect(() => void viewers.mounts.push(filePath), [filePath]);
      // happy-dom gives an unloaded frame no window of its own: each frame here gets one.
      const frameRef = (el: HTMLIFrameElement | null) => {
        if (el && !el.contentWindow) Object.defineProperty(el, "contentWindow", { value: {} });
        onFrameElement?.(el);
      };
      // The frame's `?v=`: the real gate, so a doc body that feeds it nothing never moves it.
      const v = useEffectiveRefreshKey(refreshKey, changedPaths, filePath);
      return <iframe ref={frameRef} title={filePath} data-visible={String(visible)} data-v={v} />;
    },
  };
});

// The content kinds' bodies, each a marker: the mount test is about which body a key mounts.
// The story body also counts its renders and shows the org root it was given.
const stories = vi.hoisted(() => ({ renders: 0 }));
vi.mock("@/features/shell/slots/dashboard-tile-body", () => ({
  DashboardTileBody: ({ tileKey }: { tileKey: string }) => <div data-body-of={tileKey} />,
  InboxTileBody: ({ tileKey }: { tileKey: string }) => <div data-body-of={tileKey} />,
}));
vi.mock("@/features/shell/right-pane/builtin-panels", () => ({
  ScratchSlotBody: ({ panelId }: { panelId: string }) => <div data-body-of={panelId} />,
}));
vi.mock("@/features/viewer/components/story-tile-body", () => ({
  StoryTileBody: ({ tileKey, place }: { tileKey: string; place: { orgRoot: string } }) => {
    stories.renders += 1;
    return <div data-body-of={tileKey} data-org-root={place.orgRoot} />;
  },
}));
vi.mock("@/features/viewer/components/diff-tile-body", () => ({
  DiffTileBody: ({ tileKey }: { tileKey: string }) => <div data-body-of={tileKey} />,
  diffNavigatorOf: () => null,
}));
vi.mock("@/features/viewer/components/diff-worktrees", () => ({
  DiffWorktreesProvider: ({ children }: { children: unknown }) => children,
}));

// The terminal bodies, each a marker of the tab or workspace it draws.
vi.mock("@/features/viewer/components/workspace-terminal-panels", () => ({
  TerminalTabBody: ({
    teamKey,
    tabId,
    context,
  }: {
    teamKey: string;
    tabId: string;
    context: { visible: boolean };
  }) => <div data-terminal-of={tabId} data-team={teamKey} data-visible={String(context.visible)} />,
  WorkspaceLeafBody: ({ workspaceId }: { workspaceId: string }) => (
    <div data-workspace-of={workspaceId}>
      <button type="button">terminal</button>
    </div>
  ),
}));
// A workspace leaf's bar is its own file's to test; here it marks where it draws.
vi.mock("@/features/viewer/components/workspace-tile-tab-bar", () => ({
  WorkspaceTileTabBar: ({ teamKey, workspaceId }: { teamKey: string; workspaceId: string }) => (
    <div data-workspace-bar-of={workspaceId} data-team={teamKey} />
  ),
}));
// An agent tab's bar parts are their own file's to test; here the bar draws none.
vi.mock("@/features/viewer/components/agent-tile-parts", () => ({
  AgentTileSwitch: () => null,
  AgentTileMenu: () => null,
  AgentTileStopHost: () => null,
}));
// The agent tab's face reads stores this test mocks; `agent-tab-face.test.tsx` covers it.
vi.mock("@/features/viewer/components/agent-tab-face", () => ({ AgentTabIcon: () => null }));
// The agent tile's activity row reads them too; `agent-activity-row.test.tsx` covers it.
vi.mock("@/features/viewer/components/agent-activity-row", () => ({
  AgentActivityRow: () => null,
  CrashedComposer: () => null,
  useAgentCrashed: () => false,
}));
/** Each running session's team, and the session list. */
const terminals = vi.hoisted(() => ({
  teams: {} as Record<string, string>,
  rows: null as unknown[] | null,
  reconciles: 0,
}));
vi.mock("@/features/viewer/lib/cli-workspace/store/terminal-selectors", () => ({
  useSessionTeamKey: (id: string) => terminals.teams[id],
  // The terminal layout is read and holds each session's terminal: no agent is resuming.
  useTerminalLayoutHydrated: () => true,
  useSessionTab: (id: string) => (terminals.teams[id] ? { id } : undefined),
  // Each session's terminal is in its tile, none on a workspace strip.
  useSessionOnStrip: () => false,
  useSessionHomeWorkspace: () => undefined,
}));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", () => ({
  useInboxSessionsStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ sessions: terminals.rows }),
    { getState: () => ({ sessions: terminals.rows }) },
  ),
}));
vi.mock("@/features/viewer/hooks/use-tiled-terminal-reconcile", () => ({
  useTiledTerminalReconcile: () => void (terminals.reconciles += 1),
}));

/** Each team's foreground tree, by team key, and the store's state. */
const store = vi.hoisted(() => ({
  roots: {} as Record<string, unknown>,
  state: {} as Record<string, unknown>,
}));
vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: Object.assign((select: (s: unknown) => unknown) => select(store.state), {
    getState: () => store.state,
    subscribe: () => () => {},
  }),
  activeForegroundLayout: (_: unknown, teamKey: string) => ({ root: store.roots[teamKey] ?? null }),
  selectForegroundTileRoot: (_: unknown, teamKey: string) => store.roots[teamKey] ?? null,
  selectScopeTileRoot: (_: unknown, scopeId: string) => store.roots[scopeId] ?? null,
  terminalTabMirrorRows: () => [],
  activeRailKey: () => null,
  foregroundTarget: (_: unknown, teamKey: string) => ({
    kind: "foreground",
    teamKey,
    railKey: null,
  }),
}));
// A workspace's header reads the whole store, which this one mocks; its own tests cover it.
vi.mock("@/features/viewer/components/workspace-header", () => ({
  StoryWorkspaceHeader: ({ workspaceId }: { workspaceId: string }) => (
    <div data-testid="workspace-header" data-workspace={workspaceId} />
  ),
}));
// The name reads the whole store, which this one mocks; `tiles-landmark-label.test.ts` covers it.
vi.mock("@/features/viewer/lib/tiles-landmark-label", () => ({
  tilesLandmarkLabel: () => "Workspace: Core",
}));
const orgs = vi.hoisted(() => ({
  list: [
    { slug: "acme", org_root: "/orgs/acme" },
    { slug: "globex", org_root: "/orgs/globex" },
  ],
}));
vi.mock("@/shared/stores/org-store", () => ({
  // The owner gate reads it outside React too, to map a doc tile to its file's tab.
  useOrgStore: Object.assign((select: (s: unknown) => unknown) => select({ orgs: orgs.list }), {
    getState: () => ({ orgs: orgs.list }),
  }),
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { BAR_RAIL_PX, useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { resetTileProblemsFlagForTests } from "@/features/viewer/lib/tile-problems-flag";
import { isTileFileEditing, setTileFileEditing } from "@/features/viewer/lib/tile-file-edit";
import {
  resetTileFilePanelsForTests,
  useTileFilePanel,
} from "@/features/viewer/lib/tile-file-panels";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { renderHook } from "@testing-library/react";
import { RightBarColumn } from "./right-bar";
import { TileHostMount } from "./tile-host-mount";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [leaf("ws-1"), leaf("doc:acme:core/board.html")],
  sizes: [50, 50],
};

const BOARD = "/orgs/acme/core/content/board.html";

async function mount(teamKey: string | null = "acme:core") {
  const view = render(<TileHostMount teamKey={teamKey} />);
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

const frames = (container: HTMLElement) =>
  [...container.querySelectorAll("iframe")].map((frame) => frame.title);
const shownOf = (container: HTMLElement, key: string) =>
  container.querySelector(`[data-tile-body="${key}"]`)?.getAttribute("data-tile-shown");

beforeEach(() => {
  viewers.mounts = [];
  viewers.renders = {};
  viewers.badges = {};
  viewers.problems = {};
  resetTileProblemsFlagForTests();
  viewers.shortcuts = {};
  store.roots = { "acme:core": TREE };
  store.state = {
    workspaces: { "acme:core": [{ id: "ws-1" }] },
    workspaceTileLayout: {},
    applyLayout: vi.fn(),
    setForegroundNodeSizes: vi.fn(),
    navCollapsed: {},
    settings: {},
    setNavCollapsed: () => {},
  };
  terminals.teams = {};
  terminals.rows = null;
  terminals.reconciles = 0;
});

const treeOf = (...ids: string[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  children: ids.map(leaf),
  sizes: ids.map(() => 100 / ids.length),
});

describe("the tile host mount", () => {
  it("mounts nothing with the tiles flag off", async () => {
    flag.on = false;
    const { container } = await mount();
    expect(container.innerHTML).toBe("");
    expect(viewers.mounts).toEqual([]);
  });

  it("moves an HTML doc's frame version when its own file changes, and not for another file", async () => {
    flag.on = true;
    const { container } = await mount();
    const version = () =>
      container.querySelector(`iframe[title="${BOARD}"]`)?.getAttribute("data-v");
    const before = version();
    act(() => useFileRefreshStore.getState().bumpFileRefresh("/repo", new Set(["/other.html"])));
    expect(version()).toBe(before);
    act(() => useFileRefreshStore.getState().bumpFileRefresh("/repo", new Set([BOARD])));
    expect(version()).not.toBe(before);
  });

  it("shows a view's failure over its kept frame, and Reload mounts the frame again", async () => {
    flag.on = true;
    const { container } = await mount();
    await act(async () => {
      await Promise.resolve();
    });
    act(() => viewers.problems[BOARD]({ kind: "load", message: "The file couldn't be read." }));
    const body = container.querySelector('[data-tile-body="doc:acme:core/board.html"]')!;
    expect(body.querySelector('[data-tile-problem="view-failed"]')).toBeTruthy();
    expect(body.querySelector("iframe")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(body.querySelector("[data-tile-problem]")).toBeNull();
    expect(viewers.mounts).toEqual([BOARD, BOARD]);
  });

  it("with the flag on, mounts one viewer for the doc leaf and the workspace's own body", async () => {
    flag.on = true;
    const { container } = await mount();
    expect(container.querySelector("[data-tile-host]")).toBeTruthy();
    expect(viewers.mounts).toEqual([BOARD]);
    expect(
      container.querySelectorAll('[data-tile-body="ws-1"] [data-tile-kind] [data-workspace-of]'),
    ).toHaveLength(1);
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
  });

  it("is the window's main, named for what it shows, an F6 stop and inert under a sheet", async () => {
    flag.on = true;
    const { getByRole } = await mount();
    const main = getByRole("main", { name: "Workspace: Core" });
    expect(main.hasAttribute("data-tile-host-mount")).toBe(true);
    focusLandmark(1);
    expect(document.activeElement).toBe(main);
    const sheet = render(<SheetOpen />);
    expect(main.hasAttribute("inert")).toBe(true);
    sheet.unmount();
    expect(main.hasAttribute("inert")).toBe(false);
  });

  it("a remount after the boot read draws the host in its first render, never off first", async () => {
    flag.on = true;
    flag.boot = Promise.resolve(true);
    try {
      const first = await mount();
      expect(first.container.querySelector("[data-tile-host]")).toBeTruthy();
      first.unmount();
      // No flush: the first render already has the value read.
      const again = render(<TileHostMount teamKey="acme:core" />);
      expect(again.container.querySelector("[data-tile-host]")).toBeTruthy();
    } finally {
      flag.boot = null;
    }
  });

  it("not hosting workspace leaves, draws nothing for the workspace", async () => {
    flag.on = true;
    const view = render(<TileHostMount teamKey="acme:core" workspaceLeaves={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.container.querySelector('[data-tile-body="ws-1"] [data-tile-kind]')).toBeNull();
  });

  it("with the flag on, turns tiles on in the layout and leaves the orphan reconcile to the section", async () => {
    flag.on = true;
    await mount();
    expect(store.state.applyLayout).toHaveBeenCalledWith({ kind: "tiles", on: true });
    expect(terminals.reconciles).toBe(0);
  });

  it("mirrors each slot's sub-flag into the layout once, in the main window only", async () => {
    flag.on = true;
    const apply = vi.mocked(store.state.applyLayout as (input: { kind: string }) => void);
    const kinds = () => apply.mock.calls.map(([input]) => input.kind);
    try {
      slots.bottom = true;
      slots.main = true;
      const view = await mount();
      await vi.waitFor(() => expect(kinds()).toContain("mainSlot"));
      expect(apply).toHaveBeenCalledWith({ kind: "bottomSlot", on: true });
      expect(apply).toHaveBeenCalledWith({ kind: "mainSlot", on: true });
      expect(kinds().filter((kind) => kind === "mainSlot")).toHaveLength(1);
      view.unmount();
      apply.mockClear();
      slots.mainWindow = false;
      await mount();
      await vi.waitFor(() => expect(kinds()).toContain("tiles"));
      expect(kinds()).not.toContain("mainSlot");
      expect(kinds()).not.toContain("bottomSlot");
    } finally {
      Object.assign(slots, { bottom: false, main: false, mainWindow: true });
    }
  });

  it("with the flag off, leaves the layout's tiles off", async () => {
    flag.on = false;
    await mount();
    expect(store.state.applyLayout).not.toHaveBeenCalled();
    expect(terminals.reconciles).toBe(0);
  });

  it("hosting workspace leaves, mounts a workspace leaf's body in the host", async () => {
    flag.on = true;
    const view = render(<TileHostMount teamKey="acme:core" workspaceLeaves />);
    await act(async () => {
      await Promise.resolve();
    });
    const body = view.container.querySelector('[data-tile-body="ws-1"]');
    expect(body?.querySelectorAll('[data-tile-kind] [data-workspace-of="ws-1"]')).toHaveLength(1);
    expect(view.container.querySelector("[data-terminal-of]")).toBeNull();
  });

  it("draws the focus chrome on a workspace leaf focused, as on a tile ref", async () => {
    flag.on = true;
    const view = render(<TileHostMount teamKey="acme:core" workspaceLeaves />);
    await act(async () => {
      await Promise.resolve();
    });
    const frameOf = (cell: string) =>
      view.container.querySelector<HTMLElement>(`[data-tile-frame="${cell}"]`)!;
    const workspace = frameOf("ws-1");
    const doc = frameOf("doc:acme:core/board.html");
    expect(workspace.classList.contains("cs-tile-frame")).toBe(true);
    act(() => workspace.querySelector("button")!.focus());
    expect(workspace.hasAttribute("data-tile-focused")).toBe(true);
    expect(doc.hasAttribute("data-tile-focused")).toBe(false);
    act(() => doc.querySelector<HTMLElement>('[role="tab"]')!.focus());
    expect(workspace.hasAttribute("data-tile-focused")).toBe(false);
    expect(doc.hasAttribute("data-tile-focused")).toBe(true);
  });

  it("draws a workspace leaf's header in its own frame, above its terminals' bar, and no tile ref's", async () => {
    flag.on = true;
    const view = render(<TileHostMount teamKey="acme:core" workspaceLeaves />);
    await act(async () => {
      await Promise.resolve();
    });
    const frameOf = (cell: string) =>
      view.container.querySelector<HTMLElement>(`[data-tile-frame="${cell}"]`)!;
    const header = frameOf("ws-1").querySelector('[data-testid="workspace-header"]');
    expect(header?.getAttribute("data-workspace")).toBe("ws-1");
    expect(header?.nextElementSibling?.getAttribute("data-workspace-bar-of")).toBe("ws-1");
    expect(frameOf("doc:acme:core/board.html").querySelector("[data-workspace]")).toBeNull();
    expect(view.container.querySelectorAll('[data-testid="workspace-header"]')).toHaveLength(1);
  });

  it("never reads a workspace id as a terminal tab, hosted or not", async () => {
    flag.on = true;
    const fixture = JSON.parse(
      readFileSync(resolve(__dirname, "../../../../tests/fixtures/leaf-keys.json"), "utf8"),
    ) as { tiles: Array<{ key: string; layer: string }> };
    // The private keys no tile ref reads: workspace ids, and a tab id.
    const ids = fixture.tiles
      .filter(
        (tile) =>
          tile.layer === "private" &&
          !/^(doc|agent|story-page|diff|notes|inbox|dashboard):/.test(tile.key),
      )
      .map((tile) => tile.key);
    const workspaceIds = ids.filter((id) => id !== "tab_7F3e");
    expect(workspaceIds.length).toBeGreaterThan(2);
    store.state.workspaces = { "acme:core": workspaceIds.map((id) => ({ id })) };
    store.roots["acme:core"] = treeOf(...workspaceIds);
    terminals.teams = Object.fromEntries(workspaceIds.map((id) => [id, "acme:core"]));
    for (const hosted of [false, true]) {
      const view = render(<TileHostMount teamKey="acme:core" workspaceLeaves={hosted} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.container.querySelector("[data-terminal-of]")).toBeNull();
      expect(view.container.querySelectorAll("[data-workspace-of]")).toHaveLength(
        hosted ? workspaceIds.length : 0,
      );
      view.unmount();
    }
  });

  it("mounts a moved terminal tab's one pane in its tab frame, on its home's team", async () => {
    flag.on = true;
    terminals.teams = { tab_7F3e: "acme:core" };
    store.roots["acme:core"] = treeOf("ws-1", "tab_7F3e");
    const { container } = await mount();
    const body = container.querySelector('[data-tile-body="tab_7F3e"]');
    expect(body?.querySelector('[data-tile-tab="tab_7F3e"]')).toBeTruthy();
    const panes = body?.querySelectorAll('[data-tile-kind] [data-terminal-of="tab_7F3e"]');
    expect(panes).toHaveLength(1);
    expect(panes?.[0].getAttribute("data-team")).toBe("acme:core");
    expect(panes?.[0].getAttribute("data-visible")).toBe("true");
  });

  it("never mounts a terminal tab of another team than the tile's: it says where that one shows", async () => {
    flag.on = true;
    terminals.teams = { tab_7F3e: "globex:ops" };
    store.roots["acme:core"] = treeOf("ws-1", "tab_7F3e");
    const { container } = await mount();
    expect(container.querySelector('[data-tile-body="tab_7F3e"]')).toBeTruthy();
    expect(container.querySelector("[data-terminal-of]")).toBeNull();
    expect(container.querySelector('[data-terminal-shown-elsewhere="tab_7F3e"]')).toBeTruthy();
  });

  it("shows the terminal skeleton, never nothing, while a terminal tab's team is unknown", async () => {
    flag.on = true;
    terminals.teams = {};
    store.roots["acme:core"] = treeOf("ws-1", "tab_7F3e");
    const { container } = await mount();
    const body = container.querySelector('[data-tile-body="tab_7F3e"]');
    expect(body?.querySelector('[data-tile-skeleton="terminal"]')).toBeTruthy();
  });

  it("mounts nothing for an agent key before the session list is read", async () => {
    flag.on = true;
    terminals.teams = { "sess-dev": "acme:core" };
    store.roots["acme:core"] = treeOf("ws-1", "agent:acme:core/dev");
    const { container } = await mount();
    expect(container.querySelector("[data-terminal-of]")).toBeNull();
  });

  it("mounts an agent key's running session", async () => {
    flag.on = true;
    terminals.teams = { "sess-dev": "acme:core" };
    terminals.rows = [{ handle: "_worker/acme/core/dev", sessionId: "sess-dev", state: "running" }];
    store.roots["acme:core"] = treeOf("ws-1", "agent:acme:core/dev");
    const { container } = await mount();
    expect(
      container.querySelectorAll(
        '[data-tile-body="agent:acme:core/dev"] [data-terminal-of="sess-dev"]',
      ),
    ).toHaveLength(1);
  });

  it("mounts nothing for a tab id no workspace holds", async () => {
    flag.on = true;
    store.roots["acme:core"] = treeOf("ws-1", "tab_gone");
    const { container } = await mount();
    expect(container.querySelector("[data-terminal-of]")).toBeNull();
  });

  it("a team switch within the org keeps a doc both trees hold: no remount, no render", async () => {
    flag.on = true;
    store.roots["acme:ops"] = {
      kind: "split",
      axis: "row",
      children: [leaf("doc:acme:core/board.html"), leaf("doc:acme:ops/plan.html")],
      sizes: [50, 50],
    };
    const { container, rerender } = await mount();
    const board = container.querySelector(`iframe[title="${BOARD}"]`);
    viewers.renders = {};
    rerender(<TileHostMount teamKey="acme:ops" />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(viewers.mounts).toEqual([BOARD, "/orgs/acme/ops/content/plan.html"]);
    expect(viewers.renders).toEqual({ "/orgs/acme/ops/content/plan.html": 1 });
  });

  it("an org switch shows the other org's doc of one team and path as its own body", async () => {
    flag.on = true;
    // The other org has a team of the same name, holding a doc at the same path and one more.
    store.roots["globex:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("doc:globex:core/board.html"), leaf("doc:globex:core/plan.html")],
      sizes: [50, 50],
    };
    const { container, rerender } = await mount();
    const board = container.querySelector(`iframe[title="${BOARD}"]`);
    viewers.renders = {};
    rerender(<TileHostMount teamKey="globex:core" />);
    const theirs = ["/orgs/globex/core/content/board.html", "/orgs/globex/core/content/plan.html"];
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(frames(container)).toEqual([BOARD, ...theirs]);
    expect(shownOf(container, "doc:acme:core/board.html")).toBe("false");
    expect(viewers.mounts).toEqual([BOARD, ...theirs]);
    // Ours renders once, to hide; each of theirs once, to mount.
    expect(viewers.renders).toEqual({ [BOARD]: 1, [theirs[0]]: 1, [theirs[1]]: 1 });
    expect(board?.getAttribute("data-visible")).toBe("false");
    // Back again: each org's doc keeps its body; nothing remounts or re-resolves.
    rerender(<TileHostMount teamKey="acme:core" />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(shownOf(container, "doc:acme:core/board.html")).toBe("true");
    expect(shownOf(container, "doc:globex:core/board.html")).toBe("false");
    expect(viewers.mounts).toHaveLength(3);
  });

  it("shows no file for a doc of an org whose root is not loaded", async () => {
    flag.on = true;
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("doc:acme:core/board.html"), leaf("doc:initech:core/board.html")],
      sizes: [50, 50],
    };
    const { container } = await mount();
    expect(frames(container)).toEqual([BOARD]);
  });

  it("an org root not loaded yet, or no active team, hides kept bodies and unmounts none", async () => {
    flag.on = true;
    store.roots["initech:core"] = TREE;
    const { container, rerender } = await mount();
    const board = container.querySelector(`iframe[title="${BOARD}"]`);
    rerender(<TileHostMount teamKey="initech:core" />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    expect(shownOf(container, "doc:acme:core/board.html")).toBe("false");
    rerender(<TileHostMount teamKey={null} />);
    expect(container.querySelector(`iframe[title="${BOARD}"]`)).toBe(board);
    rerender(<TileHostMount teamKey="acme:core" />);
    expect(shownOf(container, "doc:acme:core/board.html")).toBe("true");
    expect(viewers.mounts).toEqual([BOARD]);
  });

  it("mounts a pin's body for the right bar only, in the main row's layer, shown while it is open", async () => {
    flag.on = true;
    const PINNED = "doc:acme:core/pinned.html";
    const layer = document.body.appendChild(document.createElement("div"));
    const slot = document.body.appendChild(document.createElement("div"));
    useRightBarDock.setState({ layer, slot });
    usePinnedEdge.setState({ pins: [PINNED] });
    await mount();
    const body = () => layer.querySelector<HTMLElement>(`[data-tile-body="${PINNED}"]`);
    expect(body()?.dataset.tileShown).toBe("false");
    const before = body();
    // The docked bar is open (this store's mock is read on each render): choosing the pin shows it.
    store.state.rightPaneOpen = true;
    act(() => usePinnedEdge.setState({ open: PINNED }));
    expect(body()?.dataset.tileShown).toBe("true");
    expect(body()?.dataset.tilePane).toBe("");
    act(() => usePinnedEdge.setState({ open: null }));
    expect(body()?.dataset.tileShown).toBe("false");
    expect(body()).toBe(before);
    expect(viewers.mounts).toEqual([BOARD, "/orgs/acme/core/content/pinned.html"]);
    usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
    useRightBarDock.setState(useRightBarDock.getInitialState(), true);
    layer.remove();
    slot.remove();
  });

  it("with the right slot on mounts none of the window's pins, hidden or shown", async () => {
    flag.on = true;
    const PINS = ["doc:acme:core/one.html", "doc:acme:core/two.html", "doc:acme:core/three.html"];
    const layer = document.body.appendChild(document.createElement("div"));
    useRightBarDock.setState({ layer });
    usePinnedEdge.setState({ pins: PINS });
    store.state.terminalLayout = { bottomSlot: true, rightSlot: true };
    try {
      await mount();
      for (const pin of PINS)
        expect(document.querySelector(`[data-tile-body="${pin}"]`), pin).toBeNull();
      expect(viewers.mounts).toEqual([BOARD]);
    } finally {
      delete store.state.terminalLayout;
      usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
      useRightBarDock.setState(useRightBarDock.getInitialState(), true);
      layer.remove();
    }
  });

  it("mounts no pin before its org root is known", async () => {
    flag.on = true;
    store.roots["initech:core"] = treeOf("ws-1");
    usePinnedEdge.setState({ pins: ["doc:acme:core/pinned.html"] });
    const { container } = await mount("initech:core");
    expect(container.querySelector('[data-tile-body="doc:acme:core/pinned.html"]')).toBeNull();
    usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
  });

  it("mounts no viewer for a doc ref the group store would refuse", async () => {
    flag.on = true;
    const refused = [
      "doc:core/x.html",
      "doc:a/b/c:core/x.html",
      "doc:..:core/x.html",
      "doc::core/x.html",
      "doc:acme:core/../../x.html",
      "doc:acme:../a/b.html",
      "doc:acme:core//x.html",
      "doc:acme:./x.html",
      "doc:acme:core/./x.html",
      "doc:acme:core/a\\b.html",
      "doc:acme:core/~/x.html",
      "doc:acme:core/c:/x.html",
      "doc:acme:Core/x.html",
    ];
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [...refused, "doc:acme:core/ok.html"].map(leaf),
      sizes: refused.map(() => 10).concat(10),
    };
    const { container } = await mount();
    expect(frames(container)).toEqual(["/orgs/acme/core/content/ok.html"]);
  });

  it("puts each tile-ref body under its tab bar, and a hosted workspace leaf under its terminals' bar", async () => {
    flag.on = true;
    const { container } = await mount();
    const doc = container.querySelector('[data-tile-body="doc:acme:core/board.html"]');
    expect(
      doc?.querySelector('[role="tablist"] [data-tile-tab="doc:acme:core/board.html"]'),
    ).toBeTruthy();
    expect(doc?.querySelector("[data-tile-tab-name]")?.textContent).toContain("board.html");
    const workspace = container.querySelector('[data-tile-body="ws-1"] [data-tile-frame="ws-1"]');
    // Its header heads the frame, then its terminals' bar.
    expect(workspace?.firstElementChild?.getAttribute("data-workspace")).toBe("ws-1");
    expect(
      workspace?.firstElementChild?.nextElementSibling?.getAttribute("data-workspace-bar-of"),
    ).toBe("ws-1");
    expect(workspace?.querySelector('[data-workspace-of="ws-1"]')).toBeTruthy();
  });

  it.each([
    ["dashboard:team:acme:core/board", "dashboard:team:acme:core/board"],
    ["story-page:DEMO-63", "story-page:DEMO-63"],
    ["diff:source:wt-demo-63", "diff:source:wt-demo-63"],
    ["notes:scratch", "tile:notes:scratch"],
    ["inbox:acme", "inbox:acme"],
  ])("mounts the %s body in its frame", async (key, marker) => {
    flag.on = true;
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf(key)],
      sizes: [50, 50],
    };
    const { container } = await mount();
    const body = container.querySelector(`[data-tile-body="${key}"]`);
    expect(body?.querySelector(`[data-tile-tab="${key}"]`)).toBeTruthy();
    expect(body?.querySelectorAll(`[data-body-of="${marker}"]`)).toHaveLength(1);
  });

  it("an org switch keeps a story body on the org root it mounted under, with no render", async () => {
    flag.on = true;
    const story = "story-page:DEMO-63";
    const tree: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf(story)],
      sizes: [50, 50],
    };
    store.roots = { "acme:core": tree, "globex:core": tree };
    const { container, rerender } = await mount();
    const body = container.querySelector(`[data-body-of="${story}"]`);
    expect(body?.getAttribute("data-org-root")).toBe("/orgs/acme");
    stories.renders = 0;
    rerender(<TileHostMount teamKey="globex:core" />);
    expect(container.querySelector(`[data-body-of="${story}"]`)).toBe(body);
    expect(body?.getAttribute("data-org-root")).toBe("/orgs/acme");
    expect(stories.renders).toBe(0);
  });

  it("puts a markdown doc in its frame, in the markdown viewer on its org's root", async () => {
    flag.on = true;
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf("doc:acme:core/notes/plan.md")],
      sizes: [50, 50],
    };
    const { container } = await mount();
    const body = container.querySelector('[data-tile-body="doc:acme:core/notes/plan.md"]');
    expect(body?.querySelector('[data-tile-tab="doc:acme:core/notes/plan.md"]')).toBeTruthy();
    expect(
      body?.querySelectorAll('[data-markdown-of="/orgs/acme/core/content/notes/plan.md"]'),
    ).toHaveLength(1);
  });

  it("draws a markdown doc's and an HTML doc's body inside its tile's panels", async () => {
    flag.on = true;
    const md = "doc:acme:core/notes/plan.md";
    const html = "doc:acme:core/board.html";
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf(md), leaf(html)],
      sizes: [50, 50],
    };
    const { container } = await mount();
    const mdPanels = container.querySelector(`[data-tile-body="${md}"] [data-panels-of="${md}"]`);
    expect(mdPanels?.querySelector("[data-markdown-of]")).toBeTruthy();
    const htmlPanels = container.querySelector(
      `[data-tile-body="${html}"] [data-panels-of="${html}"]`,
    );
    expect(htmlPanels?.querySelector("iframe")).toBeTruthy();
  });

  it("a click inside an HTML doc's frame focuses its tile through the host", async () => {
    flag.on = true;
    const html = "doc:acme:core/board.html";
    store.roots["acme:core"] = treeOf("doc:acme:core/notes/plan.md", html);
    useTileFocus.setState({ byTeam: {} });
    const { container } = await mount();
    const frame = container.querySelector<HTMLIFrameElement>(`iframe[title="${BOARD}"]`);
    const event = new Event("message");
    Object.defineProperties(event, {
      data: { value: { type: "codesense:frame-focus" } },
      source: { value: frame?.contentWindow },
    });
    act(() => void window.dispatchEvent(event));
    expect(focusOfTeam(useTileFocus.getState().byTeam, "acme:core").focused).toBe(html);
  });

  it("⌘F inside an HTML doc's frame docks find in its tile; other keys go on to the registry", async () => {
    flag.on = true;
    resetTileFilePanelsForTests();
    const html = "doc:acme:core/board.html";
    store.roots["acme:core"] = treeOf(html);
    await mount();
    const press = viewers.shortcuts[BOARD];
    expect(press({ key: "g", code: "KeyG", metaKey: true })).toBe(false);
    expect(renderHook(() => useTileFilePanel(html, "find")).result.current).toBe(false);
    let taken = false;
    act(() => void (taken = press({ key: "f", code: "KeyF", metaKey: true })));
    expect(taken).toBe(true);
    expect(renderHook(() => useTileFilePanel(html, "find")).result.current).toBe(true);
  });

  it("swaps a markdown doc's viewer for its editor while the tile edits, in the same body", async () => {
    flag.on = true;
    const key = "doc:acme:core/notes/plan.md";
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf(key)],
      sizes: [50, 50],
    };
    const { container, unmount } = await mount();
    const body = container.querySelector(`[data-tile-body="${key}"]`);
    act(() => setTileFileEditing(key, true));
    expect(body?.querySelector(`[data-editor-of="${key}"]`)).toBeTruthy();
    expect(body?.querySelector("[data-markdown-of]")).toBeNull();
    act(() => setTileFileEditing(key, false));
    expect(body?.querySelector("[data-editor-of]")).toBeNull();
    expect(body?.querySelector("[data-markdown-of]")).toBeTruthy();
    // A body that leaves takes its edit mode with it: a reopened file shows read-only.
    act(() => setTileFileEditing(key, true));
    unmount();
    expect(isTileFileEditing(key)).toBe(false);
  });

  it("draws an HTML doc's source in its body, not its bar, by its context repo, and its badge", async () => {
    flag.on = true;
    store.roots["acme:ops"] = TREE;
    const { container, rerender } = await mount();
    const doc = () => container.querySelector('[data-tile-body="doc:acme:core/board.html"]');
    // The source is the tile's own chrome (SV-TW-331): a line in the body, never in the bar.
    expect(doc()?.querySelector("[data-tile-identity]")).toBeNull();
    expect(doc()?.querySelector("[data-tile-source-line]")?.textContent).toContain("acme");
    expect(doc()?.querySelector("[data-tile-source-line]")?.textContent).not.toContain("core");
    expect(doc()?.querySelector("[data-tile-tab-badge]")).toBeNull();
    act(() => viewers.badges[BOARD]({ count: 3, severity: "info" }));
    expect(doc()?.querySelector("[data-tile-tab-badge]")?.textContent).toBe("3");
    // On another team of the same context repo, the doc's tab still wears no chip: a chip names
    // only another context repo, never a team.
    expect(doc()?.querySelector("[data-tile-tab-chip]")).toBeNull();
    rerender(<TileHostMount teamKey="acme:ops" />);
    expect(doc()?.querySelector("[data-tile-tab-chip]")).toBeNull();
    expect(viewers.mounts).toEqual([BOARD]);
  });

  it("draws a diff's worktree picker and ‹ › in its bar, and its ⋯", async () => {
    flag.on = true;
    store.roots["acme:core"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-1"), leaf("diff:source:wt-demo-63")],
      sizes: [50, 50],
    };
    const { container } = await mount();
    const body = container.querySelector('[data-tile-body="diff:source:wt-demo-63"]');
    expect(body?.querySelector("[data-tile-controls] [data-tile-diff-picker]")).toBeTruthy();
    expect(body?.querySelector('[aria-label="Previous change"]')).toBeTruthy();
    expect(body?.querySelector('[aria-label="Next change"]')).toBeTruthy();
    expect(
      body
        ?.querySelector('[data-tile-tab="diff:source:wt-demo-63"] [role="tab"]')
        ?.getAttribute("aria-haspopup"),
    ).toBe("menu");
  });

  it("reads the flag from a module listed among the tiles flag sites", () => {
    const sites = JSON.parse(
      readFileSync(resolve(__dirname, "../../../shared/lib/tiles-flag-sites.json"), "utf8"),
    ) as Array<{ file: string }>;
    expect(sites.map((site) => site.file)).toContain("src/features/shell/lib/use-tiles-flag.ts");
  });
});

describe("the mount's width floor", () => {
  const boxes = new Map<string, TestBox>();
  const root = { x: 0, y: 0, width: 600, height: 800 };
  // The host's own observer, the one watching its root.
  const fire = () =>
    FakeObserver.made
      .find((o) =>
        [...o.observed].some((el) => (el as HTMLElement).dataset.tileHost !== undefined),
      )!
      .fire();
  const setNavCollapsed = vi.fn();
  let ungrid = () => {};

  beforeEach(() => {
    stubTileMeasure(boxes, () => root);
    boxes.clear();
    root.width = 400;
    flag.on = true;
    store.state.navCollapsed = {};
    store.state.setNavCollapsed = setNavCollapsed;
    setNavCollapsed.mockClear();
  });
  afterEach(() => {
    ungrid();
    ungrid = () => {};
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("never folds the team's nav, under StrictMode: a tile folds to a rail, and widening unfolds it", async () => {
    const { container } = render(
      <StrictMode>
        <TileHostMount teamKey="acme:core" />
      </StrictMode>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    // A 400 px host holds two 200 px tiles: one folds, and the nav stays open.
    expect(container.querySelectorAll("[data-tile-host] [data-tile-rail]")).toHaveLength(1);
    root.width = 2000;
    fire();
    expect(container.querySelectorAll("[data-tile-host] [data-tile-rail]")).toHaveLength(0);
    expect(setNavCollapsed).not.toHaveBeenCalled();
  });

  it("a team switch solves the new team's tiles, folding neither team's nav", async () => {
    store.roots["acme:ops"] = {
      kind: "split",
      axis: "row",
      children: [leaf("ws-2"), leaf("doc:acme:ops/plan.html")],
      sizes: [50, 50],
    };
    const { container, rerender } = await mount("acme:core");
    rerender(<TileHostMount teamKey="acme:ops" />);
    expect(container.querySelectorAll("[data-tile-host] [data-tile-rail]")).toHaveLength(1);
    expect(setNavCollapsed).not.toHaveBeenCalled();
  });

  /** The team grid, registered with `box` as its laid-out area. */
  const addGrid = (box: TestBox) => {
    const grid = document.createElement("div");
    grid.dataset.tileCell = "grid";
    document.body.append(grid);
    boxes.set("grid", box);
    const unregister = registerTileGrid("acme:core", grid);
    ungrid = () => {
      unregister();
      grid.remove();
    };
    return grid;
  };
  const fireGrid = (grid: HTMLElement) =>
    FakeObserver.made.filter((o) => o.observed.has(grid)).forEach((o) => o.fire());
  const rails = (container: HTMLElement) =>
    container.querySelectorAll("[data-tile-host] [data-tile-rail]").length;
  const spacers = (container: HTMLElement) =>
    container.querySelectorAll("[data-tile-host] [data-tile-rail-spacer]").length;

  it("with no team grid drawn, the host draws its own rail", async () => {
    // A 400 px host: two 200 px tiles don't fit.
    const { container } = await mount("acme:core");
    expect(rails(container)).toBe(1);
    expect(spacers(container)).toBe(0);
    // The mount takes no pointer input; the rail opts back in, so a click unfolds it.
    const rail = container.querySelector<HTMLElement>("[data-tile-host] [data-tile-rail]")!;
    expect(rail.className).toMatch(/\bpointer-events-auto\b/);
    const id = rail.dataset.tileRail!;
    act(() => rail.click());
    expect(container.querySelector(`[data-tile-rail="${id}"]`)).toBeNull();
  });

  it("a rail shows its front tab's icon and its tab count, the tab's name its tooltip", async () => {
    const first = await mount("acme:core");
    const id = first.container.querySelector<HTMLElement>("[data-tile-rail]")!.dataset.tileRail!;
    first.unmount();
    const doc = "doc:acme:core/plan.md";
    act(() =>
      useTileCellTabs.getState().update("acme:core", (cells) => {
        const next = new Map(cells);
        next.set(id, { keys: ["doc:acme:core/notes.md", doc], active: doc });
        return next;
      }),
    );
    try {
      const { container } = await mount("acme:core");
      const rail = container.querySelector<HTMLElement>(`[data-tile-rail="${id}"]`)!;
      expect(rail).toHaveAccessibleName("Unfold plan.md");
      expect(rail.querySelector("[data-tile-rail-count]")?.textContent).toBe("2");
      expect(rail.textContent).toBe("2");
    } finally {
      act(() => useTileCellTabs.setState(useTileCellTabs.getInitialState(), true));
    }
  });

  it("a folded rail follows its cell's tabs as they arrive and change, with no remount", async () => {
    const { container } = await mount("acme:core");
    const rail = container.querySelector<HTMLElement>("[data-tile-rail]")!;
    const id = rail.dataset.tileRail!;
    const setTabs = (keys: string[], active: string) =>
      act(() =>
        useTileCellTabs.getState().update("acme:core", (cells) => {
          const next = new Map(cells);
          next.set(id, { keys, active });
          return next;
        }),
      );
    const count = () => rail.querySelector("[data-tile-rail-count]")?.textContent ?? null;
    try {
      // The tabs arrive after the fold.
      setTabs(["doc:acme:core/notes.md", "doc:acme:core/plan.md"], "doc:acme:core/plan.md");
      expect(container.querySelector(`[data-tile-rail="${id}"]`)).toBe(rail);
      expect(rail).toHaveAccessibleName("Unfold plan.md");
      expect(count()).toBe("2");
      // It gains a tab, and another comes to the front.
      setTabs(
        ["doc:acme:core/notes.md", "doc:acme:core/plan.md", "doc:acme:core/todo.md"],
        "doc:acme:core/todo.md",
      );
      expect(rail).toHaveAccessibleName("Unfold todo.md");
      expect(count()).toBe("3");
      // It loses all but one: no count.
      setTabs(["doc:acme:core/notes.md"], "doc:acme:core/notes.md");
      expect(rail).toHaveAccessibleName("Unfold notes.md");
      expect(count()).toBeNull();
    } finally {
      act(() => useTileCellTabs.setState(useTileCellTabs.getInitialState(), true));
    }
  });

  it("while the team grid is drawn, the host's rail is a spacer and its own comes back when the grid goes", async () => {
    root.width = 1000;
    addGrid({ x: 240, y: 0, width: 400, height: 800 });
    const { container } = await mount("acme:core");
    // The grid's 400 px holds two 200 px tiles; no nav shares it, so none folds.
    expect(spacers(container)).toBe(1);
    expect(rails(container)).toBe(0);
    act(() => ungrid());
    ungrid = () => {};
    expect(spacers(container)).toBe(0);
    expect(rails(container)).toBe(0);
  });

  it("a grid with no area (the terminal column collapsed) leaves the host its rails, until it shows", async () => {
    const grid = addGrid({ x: 240, y: 0, width: 400, height: 0 });
    const { container } = await mount("acme:core");
    expect(rails(container)).toBe(1);
    expect(spacers(container)).toBe(0);
    boxes.set("grid", { x: 240, y: 0, width: 400, height: 800 });
    fireGrid(grid);
    expect(spacers(container)).toBe(1);
    expect(rails(container)).toBe(0);
  });

  it("a grid that keeps its width as the person folds the nav gives the same arrangement before and after", async () => {
    root.width = 1000;
    // 600 px holds two 300 px tiles.
    addGrid({ x: 240, y: 0, width: 600, height: 800 });
    const { container, rerender } = await mount("acme:core");
    expect(spacers(container)).toBe(0);
    store.state.navCollapsed = { "acme:core": true };
    rerender(<TileHostMount teamKey="acme:core" />);
    fire();
    expect(spacers(container)).toBe(0);
    expect(rails(container)).toBe(0);
  });

  it("a team whose tiles can't keep the floor never asks for the nav, nor does the next team", async () => {
    // The old team's tiles fold; the new team has no tree.
    const { rerender } = await mount("acme:core");
    rerender(<TileHostMount teamKey="acme:ops" />);
    expect(setNavCollapsed).not.toHaveBeenCalled();
  });

  it("with tiles under the floor, a nav the person collapsed opens when they open it, and stays open", async () => {
    store.state.navCollapsed = { "acme:core": true };
    const { container, rerender } = await mount("acme:core");
    // The person opens it (the toggle or ⌘B writes the stored state, and the mount re-reads it).
    store.state.navCollapsed = { "acme:core": false };
    rerender(<TileHostMount teamKey="acme:core" />);
    await act(async () => {
      await Promise.resolve();
    });
    fire();
    expect(setNavCollapsed).not.toHaveBeenCalled();
    // The tiles make room instead: one folds to a rail.
    expect(container.querySelectorAll("[data-tile-host] [data-tile-rail]")).toHaveLength(1);
  });

  it("asks nothing of a nav the person collapsed", async () => {
    store.state.navCollapsed = { "acme:core": true };
    await mount("acme:core");
    expect(setNavCollapsed).not.toHaveBeenCalled();
  });

  /** Three doc tiles, about 253 px each in a 760 px host. */
  const three = () => treeOf("doc:acme:core/a.md", "doc:acme:core/b.md", "doc:acme:core/c.md");

  it.each([
    // Main's slot: the host is the nav's flex sibling, 760 px in a 1000 px window.
    { layout: "main's slot", terminalLayout: { bottomSlot: true, mainSlot: true } },
    // Without it: the host is in the terminal section, under the nav's row.
    { layout: "the terminal section", terminalLayout: undefined },
  ])(
    "in $layout the host doesn't count the open nav: three tiles of about 253 px keep the floor",
    async ({ terminalLayout }) => {
      store.state.terminalLayout = terminalLayout;
      store.roots["acme:core"] = three();
      root.width = 760;
      const { container } = await mount("acme:core");
      expect(rails(container)).toBe(0);
      // Narrower than three floors, one folds.
      root.width = 700;
      fire();
      expect(rails(container)).toBe(1);
    },
  );

  it("keeps the docked bar at its stored width when a workspace's tiles are short of room", async () => {
    // A 700 px bar row beside the 240 px nav, the bar stored at half of it: three tiles in the
    // 350 px host beside it fold two to rails, and the bar never narrows for them, even once the
    // person unfolds tiles that can't fit.
    store.state.rightPaneOpen = true;
    store.state.rightPaneRatio = 0.5;
    usePinnedEdge.setState({ open: "file:notes.md", folded: false });
    useRightBarDock.setState({ mainRow: 700 + BAR_RAIL_PX + 240, navPx: 240 });
    store.roots["acme:core"] = three();
    root.width = 350;
    try {
      const { container } = await mount("acme:core");
      render(<RightBarColumn />);
      const barPx = () => screen.getByTestId("right-bar").style.flex;
      fire();
      expect(rails(container)).toBe(2);
      expect(barPx()).toBe("0 0 350px");
      // The person unfolds two: their 500 px can't fit beside the bar, and nothing else folds.
      for (let i = 0; i < 2; i++)
        act(() =>
          container.querySelector<HTMLElement>("[data-tile-host] [data-tile-rail]")!.click(),
        );
      expect(rails(container)).toBe(1);
      expect(barPx()).toBe("0 0 350px");
    } finally {
      usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
      useRightBarDock.setState(useRightBarDock.getInitialState(), true);
    }
  });

  it("the bottom area's host solves over its own width: the nav isn't in its row", async () => {
    store.state.terminalLayout = { bottomSlot: true, mainSlot: true };
    store.roots["acme:core"] = three();
    root.width = 760;
    const { container } = render(
      <TileHostMount scope="acme:core" role="region" bodyLayer={null} edge={false} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(rails(container)).toBe(0);
  });
});
