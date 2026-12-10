// SPDX-License-Identifier: MIT
/**
 * Seam test: the terminal section with the tiles flag on, off and still being read. On, the tile
 * host owns every terminal body: the section mounts a host tree whose leaves are the CLI
 * workspaces and no `WorkspaceTerminalPanels`, and the empty state, the epic repos card, the
 * opening overlay and Start agent keep their places; while the section is hidden it mounts no
 * host, and its orphan reconcile stays mounted either way. Off, it renders as it always has. While
 * the flag is read it shows a skeleton and mounts neither, so no terminal ever mounts twice.
 * As the bottom slot (`SlotFrame` with the sub-flag on) the strip comes first, then exactly
 * one host; with the sub-flag or tiles off the section draws no slot box.
 * The real `GlobalCli`, store, tile host and its mount; the terminal bodies are markers.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { useUiStore } from "@/shared/stores/ui-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { workspaceGroupKey } from "@/shared/lib/workspace-key";
import { readEpicRepos } from "@/tauri/commands";

const flag = vi.hoisted(() => {
  let settle: (on: boolean) => void = () => {};
  return {
    read: Promise.resolve(false),
    pending() {
      this.read = new Promise<boolean>((resolve) => (settle = resolve));
    },
    settle: (on: boolean) => settle(on),
  };
});
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => flag.read,
}));
// Which window this is: null for the real answer, `main`.
const windowKind = vi.hoisted(() => ({ main: null as boolean | null }));
vi.mock("@/shared/lib/current-window", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/shared/lib/current-window")>();
  return { ...real, isMainWindow: () => windowKind.main ?? real.isMainWindow() };
});
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  readEpicRepos: vi.fn(async () => []),
  setEpicRepos: vi.fn(async (_path: string, repos: string[]) => repos),
}));
vi.mock("@/shared/hooks/use-team-content-context", () => ({
  useTeamContentContext: () => ({ kind: "ready", source: { teamContentPath: "/team" } }),
}));
vi.mock("./workspace-terminal-panels", () => ({
  WorkspaceTerminalPanels: () => <div data-testid="panels" />,
  WorkspaceInitOverlay: () => <div data-testid="init-overlay" />,
  WorkspaceLeafBody: ({ workspaceId }: { workspaceId: string }) => (
    <div data-workspace-of={workspaceId} />
  ),
  TerminalTabBody: ({ tabId }: { tabId: string }) => <div data-terminal-of={tabId} />,
}));
vi.mock("./workspace-tile-tab-bar", () => ({
  WorkspaceTileTabBar: ({ workspaceId }: { workspaceId: string }) => (
    <div data-workspace-bar-of={workspaceId} />
  ),
}));
vi.mock("./agent-run-output-host", () => ({ AgentRunOutputHost: () => null }));
/** The orphan reconcile's mounts and unmounts. */
const reconcile = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
vi.mock("@/features/viewer/hooks/use-tiled-terminal-reconcile", async () => {
  const { useEffect } = await import("react");
  return {
    useTiledTerminalReconcile: () =>
      useEffect(() => {
        reconcile.mounts += 1;
        return () => void (reconcile.unmounts += 1);
      }, []),
  };
});
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { SlotFrame } from "@/features/shell/slots/slot-frame";
import { GlobalCli } from "./global-cli";
import { SharedWorkspaceTray } from "./shared-workspace-tray";

const TEAM = "acme:alpha";
const ws = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "generic" as const,
  cwd: `/${id}`,
  status: "ready" as const,
  ...extra,
});

/** Two workspaces side by side: the tree the DOM baselines draw. */
const TWO_TILES = {
  kind: "split",
  axis: "row",
  children: [
    { kind: "leaf", id: "w1" },
    { kind: "leaf", id: "w2" },
  ],
  sizes: [50, 50],
};

const mount = (hostTiles?: boolean) =>
  render(
    <TooltipProvider>
      <SlotFrame area="bottom" label="Bottom" teamKey={TEAM} asSlot={false} strip={null}>
        <GlobalCli teamKey={TEAM} hostTiles={hostTiles} />
      </SlotFrame>
    </TooltipProvider>,
  );
const flush = () => act(async () => new Promise((r) => setTimeout(r)));
const host = () => document.querySelector("[data-tile-host-mount]");
const leaves = () =>
  [...document.querySelectorAll("[data-workspace-of]")].map((el) =>
    el.getAttribute("data-workspace-of"),
  );

beforeEach(() => {
  reconcile.mounts = 0;
  reconcile.unmounts = 0;
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  installMockBackend();
  flag.read = Promise.resolve(true);
  vi.mocked(readEpicRepos).mockReset().mockResolvedValue([]);
  useOrgStore.setState({
    activeOrgSlug: "acme",
    activeTeamName: "alpha",
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }] }] as never,
  });
  useViewerStore.setState({
    openedTeams: [TEAM],
    workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
    activeWorkspace: { [TEAM]: "w1" },
    softClosedWorkspaces: {},
    openingWorkspaces: {},
    foregroundLayout: {},
    foregroundLayoutByRail: {},
    trayMode: {},
    epicReposOpen: {},
    layoutMode: "console",
    terminalVisible: true,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the terminal section with tiles on", () => {
  it("mounts a host tree of the active workspace, not one tile per open workspace, and no WorkspaceTerminalPanels", async () => {
    mount();
    await flush();
    expect(screen.queryByTestId("panels")).toBeNull();
    const cli = screen.getByTestId("global-cli");
    expect(cli.contains(host())).toBe(true);
    expect(leaves()).toEqual(["w1"]);
    expect(screen.queryByTestId("terminal-empty-state")).toBeNull();
  });

  it("draws two tiles in one host: its DOM is the baseline one tile host per slot keeps", async () => {
    useViewerStore.setState({ foregroundLayout: { [TEAM]: { root: TWO_TILES } } } as never);
    mount();
    await flush();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(screen.getByTestId("global-cli").outerHTML).toMatchInlineSnapshot(
      `"<div role="group" aria-label="CLI workspace" data-xterm-host="true" data-repo-path="" data-testid="global-cli" class="flex flex-col h-full flex-1 min-w-0"><div class="relative flex flex-col flex-1 min-h-0"><div role="main" aria-label="Workspace: w1" data-tile-host-mount="" class="pointer-events-none absolute inset-x-0 top-0 bottom-0 [&amp;_[data-tile-body]:not(:has([data-tile-kind]))]:!pointer-events-none"><div role="status" aria-live="polite" class="sr-only" data-tile-expand-status=""></div><div data-tile-host="" class="relative isolate h-full w-full"><div data-testid="group"><div data-testid="panel-w1"><div class="h-full w-full"><div data-tile-cell="w1" class="h-full w-full"></div></div></div><div data-testid="handle" data-tile-divider="" data-lit="false"></div><div data-testid="panel-w2"><div class="h-full w-full"><div data-tile-cell="w2" class="h-full w-full"></div></div></div></div><div data-tile-layer="" class="pointer-events-none absolute inset-0 z-0"><div data-tile-body="w1" data-tile-shown="true" class="absolute isolate" style="visibility: visible; pointer-events: auto; left: 0px; top: 0px; width: 0px; height: 0px; --cs-tile-foot: 0px;"><div data-tile-content="" class="absolute inset-0"><div data-tile-frame="w1" class="cs-tile-frame flex h-full w-full flex-col"><div role="toolbar" aria-label="w1 group" data-tile-group-header="" data-cs-trusted="" data-testid="workspace-header" class="flex h-7 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border px-2 text-xs select-none"><span role="img" aria-label="Drag to move this group" title="Drag to move this group" data-tile-group-grip="" class="flex h-6 w-3 flex-shrink-0 cursor-grab items-center justify-center text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-grip-vertical" aria-hidden="true"><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg></span><span data-tile-group-name="" data-testid="workspace-header-name" class="min-w-0 shrink truncate font-medium cursor-grab" title="w1">w1</span><span class="ml-auto"></span><button type="button" aria-label="Minimize tile group" title="Minimize tile group" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-minus" aria-hidden="true"><path d="M5 12h14"></path></svg></button><button type="button" aria-label="Maximize tile group" title="Maximize tile group" aria-pressed="false" data-tile-group-expand="" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-maximize" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path></svg></button><button type="button" aria-label="Close" title="Close" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg></button></div><div data-workspace-bar-of="w1"></div><div class="relative min-h-0 flex-1"><div data-tile-kind="" class="h-full w-full"><div data-workspace-of="w1"></div></div></div></div></div></div><div data-tile-body="w2" data-tile-shown="true" class="absolute isolate" style="visibility: visible; pointer-events: auto; left: 0px; top: 0px; width: 0px; height: 0px; --cs-tile-foot: 0px;"><div data-tile-content="" class="absolute inset-0"><div data-tile-frame="w2" class="cs-tile-frame flex h-full w-full flex-col"><div role="toolbar" aria-label="w2 group" data-tile-group-header="" data-cs-trusted="" data-testid="workspace-header" class="flex h-7 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border px-2 text-xs select-none"><span role="img" aria-label="Drag to move this group" title="Drag to move this group" data-tile-group-grip="" class="flex h-6 w-3 flex-shrink-0 cursor-grab items-center justify-center text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-grip-vertical" aria-hidden="true"><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg></span><span data-tile-group-name="" data-testid="workspace-header-name" class="min-w-0 shrink truncate font-medium cursor-grab" title="w2">w2</span><span class="ml-auto"></span><button type="button" aria-label="Minimize tile group" title="Minimize tile group" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-minus" aria-hidden="true"><path d="M5 12h14"></path></svg></button><button type="button" aria-label="Maximize tile group" title="Maximize tile group" aria-pressed="false" data-tile-group-expand="" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-maximize" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path></svg></button><button type="button" aria-label="Close" title="Close" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg></button></div><div data-workspace-bar-of="w2"></div><div class="relative min-h-0 flex-1"><div data-tile-kind="" class="h-full w-full"><div data-workspace-of="w2"></div></div></div></div></div></div><span aria-hidden="true" data-divider-hit="" data-lit="false" class="pointer-events-auto absolute z-[5] cursor-col-resize [[data-tile-dragging]_&amp;]:pointer-events-none" style="left: -4.5px; top: 0px; width: 9px; height: 0px;"></span></div></div></div><div data-cli-team="acme:alpha" class="pointer-events-none relative flex flex-col flex-1 min-h-0 [&amp;>*]:pointer-events-auto"></div></div></div>"`,
    );
  });

  it("as the bottom slot, draws the same two tiles: the slot's DOM is the baseline too", async () => {
    useViewerStore.setState({ foregroundLayout: { [TEAM]: { root: TWO_TILES } } } as never);
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    try {
      render(
        <TooltipProvider>
          <SlotFrame
            area="bottom"
            label="Bottom"
            teamKey={TEAM}
            asSlot
            strip={<div data-testid="strip" />}
          >
            <GlobalCli teamKey={TEAM} hostTiles />
          </SlotFrame>
        </TooltipProvider>,
      );
      await flush();
      expect(leaves()).toEqual(["w1", "w2"]);
      expect(document.querySelector("[data-workspace-slot]")!.outerHTML).toMatchInlineSnapshot(
        `"<div data-workspace-slot="bottom" class="flex min-w-0 flex-1 flex-col overflow-hidden"><div data-testid="strip"></div><div class="flex min-h-0 flex-1 overflow-hidden"><div role="group" aria-label="CLI workspace" data-xterm-host="true" data-repo-path="" data-testid="global-cli" class="flex flex-col h-full flex-1 min-w-0"><div class="relative flex flex-col flex-1 min-h-0"><div role="main" aria-label="Workspace: w1" data-tile-host-mount="" class="pointer-events-none absolute inset-x-0 top-0 bottom-0 [&amp;_[data-tile-body]:not(:has([data-tile-kind]))]:!pointer-events-none"><div role="status" aria-live="polite" class="sr-only" data-tile-expand-status=""></div><div data-tile-host="" class="relative isolate h-full w-full"><div data-testid="group"><div data-testid="panel-w1"><div class="h-full w-full"><div data-tile-cell="w1" class="h-full w-full"></div></div></div><div data-testid="handle" data-tile-divider="" data-lit="false"></div><div data-testid="panel-w2"><div class="h-full w-full"><div data-tile-cell="w2" class="h-full w-full"></div></div></div></div><div data-tile-layer="" class="pointer-events-none absolute inset-0 z-0"><div data-tile-body="w1" data-tile-shown="true" class="absolute isolate" style="visibility: visible; pointer-events: auto; left: 0px; top: 0px; width: 0px; height: 0px; --cs-tile-foot: 0px;"><div data-tile-content="" class="absolute inset-0"><div data-tile-frame="w1" class="cs-tile-frame flex h-full w-full flex-col"><div role="toolbar" aria-label="w1 group" data-tile-group-header="" data-cs-trusted="" data-testid="workspace-header" class="flex h-7 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border px-2 text-xs select-none"><span role="img" aria-label="Drag to move this group" title="Drag to move this group" data-tile-group-grip="" class="flex h-6 w-3 flex-shrink-0 cursor-grab items-center justify-center text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-grip-vertical" aria-hidden="true"><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg></span><span data-tile-group-name="" data-testid="workspace-header-name" class="min-w-0 shrink truncate font-medium cursor-grab" title="w1">w1</span><span class="ml-auto"></span><button type="button" aria-label="Minimize tile group" title="Minimize tile group" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-minus" aria-hidden="true"><path d="M5 12h14"></path></svg></button><button type="button" aria-label="Maximize tile group" title="Maximize tile group" aria-pressed="false" data-tile-group-expand="" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-maximize" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path></svg></button><button type="button" aria-label="Close" title="Close" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg></button></div><div data-workspace-bar-of="w1"></div><div class="relative min-h-0 flex-1"><div data-tile-kind="" class="h-full w-full"><div data-workspace-of="w1"></div></div></div></div></div></div><div data-tile-body="w2" data-tile-shown="true" class="absolute isolate" style="visibility: visible; pointer-events: auto; left: 0px; top: 0px; width: 0px; height: 0px; --cs-tile-foot: 0px;"><div data-tile-content="" class="absolute inset-0"><div data-tile-frame="w2" class="cs-tile-frame flex h-full w-full flex-col"><div role="toolbar" aria-label="w2 group" data-tile-group-header="" data-cs-trusted="" data-testid="workspace-header" class="flex h-7 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border px-2 text-xs select-none"><span role="img" aria-label="Drag to move this group" title="Drag to move this group" data-tile-group-grip="" class="flex h-6 w-3 flex-shrink-0 cursor-grab items-center justify-center text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-grip-vertical" aria-hidden="true"><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg></span><span data-tile-group-name="" data-testid="workspace-header-name" class="min-w-0 shrink truncate font-medium cursor-grab" title="w2">w2</span><span class="ml-auto"></span><button type="button" aria-label="Minimize tile group" title="Minimize tile group" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-minus" aria-hidden="true"><path d="M5 12h14"></path></svg></button><button type="button" aria-label="Maximize tile group" title="Maximize tile group" aria-pressed="false" data-tile-group-expand="" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-maximize" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path></svg></button><button type="button" aria-label="Close" title="Close" class="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg></button></div><div data-workspace-bar-of="w2"></div><div class="relative min-h-0 flex-1"><div data-tile-kind="" class="h-full w-full"><div data-workspace-of="w2"></div></div></div></div></div></div><span aria-hidden="true" data-divider-hit="" data-lit="false" class="pointer-events-auto absolute z-[5] cursor-col-resize [[data-tile-dragging]_&amp;]:pointer-events-none" style="left: -4.5px; top: 0px; width: 9px; height: 0px;"></span></div></div></div><div data-cli-team="acme:alpha" class="pointer-events-none relative flex flex-col flex-1 min-h-0 [&amp;>*]:pointer-events-auto"></div></div></div></div></div>"`,
      );
    } finally {
      act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false }));
    }
  });

  it("keeps the empty state and Start agent when the team has no workspace", async () => {
    useViewerStore.setState({ workspaces: { [TEAM]: [] }, activeWorkspace: {} });
    mount();
    await flush();
    expect(screen.getByTestId("terminal-empty-state")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start an agent" })).toBeEnabled();
    expect(screen.queryByTestId("panels")).toBeNull();
    expect(leaves()).toEqual([]);
  });

  it("keeps the opening overlay over an empty section", async () => {
    useViewerStore.setState({
      workspaces: { [TEAM]: [] },
      activeWorkspace: {},
      openingWorkspaces: { [TEAM]: new Set(["opening"]) },
    });
    mount();
    await flush();
    expect(screen.getByTestId("init-overlay")).toBeInTheDocument();
  });

  it("keeps the epic repos card over the focused epic workspace", async () => {
    vi.mocked(readEpicRepos).mockResolvedValue(["alpha/repo"]);
    const epic = ws("w1", { epicDirPath: "epic", epicDocPath: "/alpha/epic.md" });
    useViewerStore.setState({
      workspaces: { [TEAM]: [epic] },
    });
    mount();
    // The card's own read finds repos and closes it; then it is opened by hand.
    await flush();
    act(() => useViewerStore.getState().setEpicReposOpen(workspaceGroupKey(TEAM, "w1"), true));
    expect(await screen.findByText("alpha/repo")).toBeInTheDocument();
    expect(leaves()).toEqual(["w1"]);
  });
});

describe("the terminal section while it is hidden", () => {
  it("mounts no host and no WorkspaceTerminalPanels", async () => {
    mount(false);
    await flush();
    expect(host()).toBeNull();
    expect(screen.queryByTestId("panels")).toBeNull();
    expect(leaves()).toEqual([]);
  });

  it("mounts the tiled terminal reconcile, with no host mounted", async () => {
    mount(false);
    await flush();
    expect(host()).toBeNull();
    expect(reconcile.mounts).toBe(1);
  });

  it("keeps its one reconcile while the section shows and hides", async () => {
    const view = mount(false);
    await flush();
    const at = (hostTiles: boolean) =>
      view.rerender(
        <TooltipProvider>
          <SlotFrame area="bottom" label="Bottom" teamKey={TEAM} asSlot={false} strip={null}>
            <GlobalCli teamKey={TEAM} hostTiles={hostTiles} />
          </SlotFrame>
        </TooltipProvider>,
      );
    at(true);
    await flush();
    expect(host()).not.toBeNull();
    at(false);
    await flush();
    expect(host()).toBeNull();
    expect(reconcile).toEqual({ mounts: 1, unmounts: 0 });
  });
});

describe("the terminal section while the flag is read", () => {
  it("shows its skeleton and mounts neither body, then the host", async () => {
    flag.pending();
    mount();
    await flush();
    expect(screen.getByTestId("global-cli-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("panels")).toBeNull();
    expect(host()).toBeNull();
    await act(async () => flag.settle(true));
    await flush();
    expect(screen.queryByTestId("global-cli-skeleton")).toBeNull();
    expect(leaves()).toEqual(["w1"]);
  });
});

describe("the terminal section with tiles off", () => {
  it("renders as it always has: WorkspaceTerminalPanels and no host", async () => {
    flag.read = Promise.resolve(false);
    mount();
    await flush();
    expect(screen.getByTestId("panels")).toBeInTheDocument();
    expect(host()).toBeNull();
    expect(screen.queryByTestId("global-cli-skeleton")).toBeNull();
    expect(reconcile.mounts).toBe(0);
  });
});

describe("the terminal section as the bottom slot, in each flag state", () => {
  const STRIP = <nav data-testid="strip-marker" />;
  const mountSlot = async () => {
    const asSlot = useViewerStore.getState().terminalLayout?.bottomSlot === true;
    render(
      <TooltipProvider>
        <SlotFrame area="bottom" label="Bottom" teamKey={TEAM} asSlot={asSlot} strip={STRIP}>
          <GlobalCli teamKey={TEAM} hostTiles />
        </SlotFrame>
      </TooltipProvider>,
    );
    await flush();
  };
  const slot = () => document.querySelector('[data-workspace-slot="bottom"]');
  afterEach(() => {
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false }));
  });

  it("tiles and the sub-flag on: the strip, then exactly one tile host, both inside the slot", async () => {
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mountSlot();
    const box = slot()!;
    expect(box).not.toBeNull();
    expect(box.querySelectorAll("[data-tile-host-mount]")).toHaveLength(1);
    expect(document.querySelectorAll("[data-tile-host-mount]")).toHaveLength(1);
    const strip = screen.getByTestId("strip-marker");
    expect(box.firstElementChild).toBe(strip);
    expect(strip.compareDocumentPosition(host()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("panels")).toBeNull();
    expect(leaves()).toEqual(["w1"]);
  });

  it("tiles on, the sub-flag off: no slot box and no strip, the host as today", async () => {
    await mountSlot();
    expect(slot()).toBeNull();
    expect(screen.queryByTestId("strip-marker")).toBeNull();
    expect(document.querySelectorAll("[data-tile-host-mount]")).toHaveLength(1);
    expect(screen.queryByTestId("panels")).toBeNull();
  });

  it("tiles off: no slot box, no host, WorkspaceTerminalPanels as always", async () => {
    flag.read = Promise.resolve(false);
    await mountSlot();
    expect(slot()).toBeNull();
    expect(host()).toBeNull();
    expect(screen.getByTestId("panels")).toBeInTheDocument();
  });
});

describe("the slot label in the workspace bar, in each flag state", () => {
  const mountTray = async () => {
    // Out of full screen, where the strip draws in the section rather than the title bar, and
    // with the agents list folded, so the Agents control draws.
    act(() =>
      useViewerStore.setState({ layoutMode: null, workspacePanelCollapsed: true } as never),
    );
    render(
      <TooltipProvider>
        <SharedWorkspaceTray teamKey={TEAM} />
      </TooltipProvider>,
    );
    await flush();
  };
  const label = () => screen.queryByRole("button", { name: /^Bottom slot:/ });
  afterEach(() => {
    act(() => {
      useViewerStore.getState().applyLayout({ kind: "mainSlot", on: false });
      useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    });
  });

  it("the sub-flag on: no label and no Agents control in the bar", async () => {
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mountTray();
    const strip = screen.getByTestId("workspace-bar-chrome");
    expect(label()).toBeNull();
    expect(strip).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Agents/ })).toBeNull();
  });

  it("the sub-flag off: the bar, with no label", async () => {
    await mountTray();
    expect(screen.getByTestId("workspace-bar-chrome")).toBeInTheDocument();
    expect(label()).toBeNull();
  });

  it("main's slot on: the bar is main's own with the nav drawn (no top bar), in the title bar's cell with it collapsed, with no bottom label", async () => {
    const cell = document.createElement("div");
    document.body.append(cell);
    act(() => {
      useUiStore.setState({ topRowWorkspaceSlot: cell });
      useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
      useViewerStore.getState().applyLayout({ kind: "mainSlot", on: true });
    });
    try {
      await mountTray();
      // No top bar: the strip is drawn where the tray is, main's foot, in its own row style.
      let strip = screen.getByTestId("workspace-bar-chrome");
      expect(cell.contains(strip)).toBe(false);
      expect(strip.dataset.topRow).toBeUndefined();
      // No workspace pills: the left nav's Workspaces list is the one list.
      expect(within(strip).queryByRole("tablist")).toBeNull();
      expect(label()).toBeNull();
      // With the nav collapsed the top bar is back, and the strip fills its cell over main.
      act(() => useViewerStore.setState({ navCollapsed: { [TEAM]: true } }));
      strip = screen.getByTestId("workspace-bar-chrome");
      expect(cell.contains(strip)).toBe(true);
    } finally {
      act(() => {
        useUiStore.setState({ topRowWorkspaceSlot: null });
        useViewerStore.setState({ navCollapsed: {} });
      });
      cell.remove();
    }
  });

  it("a satellite window: its bar, with no label even with the sub-flag on", async () => {
    windowKind.main = false;
    try {
      act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
      await mountTray();
      expect(screen.getByTestId("workspace-bar-chrome")).toBeInTheDocument();
      expect(label()).toBeNull();
    } finally {
      windowKind.main = null;
    }
  });

  it("tiles off: the classic tray, with no label even with the sub-flag on", async () => {
    flag.read = Promise.resolve(false);
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    await mountTray();
    expect(screen.queryByTestId("workspace-bar-chrome")).toBeNull();
    expect(label()).toBeNull();
  });
});
