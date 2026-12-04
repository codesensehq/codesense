// SPDX-License-Identifier: MIT
/**
 * Seam test: the terminal section with the tiles flag on, off and still being read. On, the tile
 * host owns every terminal body: the section mounts a host tree whose leaves are the CLI
 * workspaces and no `WorkspaceTerminalPanels`, and the empty state, the epic repos card, the
 * opening overlay and Start agent keep their places; while the section is hidden it mounts no
 * host, and its orphan reconcile stays mounted either way. Off, it renders as it always has. While
 * the flag is read it shows a skeleton and mounts neither, so no terminal ever mounts twice.
 * As the bottom slot (`WorkspaceSlot` with the sub-flag on) the strip comes first, then exactly
 * one host; with the sub-flag or tiles off the section draws no slot box.
 * The real `GlobalCli`, store, tile host and its mount; the terminal bodies are markers.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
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

import { WorkspaceSlot } from "@/features/shell/components/workspace-slot";
import { GlobalCli } from "./global-cli";

const TEAM = "acme:alpha";
const ws = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "generic" as const,
  cwd: `/${id}`,
  status: "ready" as const,
  ...extra,
});

const mount = (hostTiles?: boolean) =>
  render(
    <TooltipProvider>
      <GlobalCli teamKey={TEAM} hostTiles={hostTiles} />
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
          <GlobalCli teamKey={TEAM} hostTiles={hostTiles} />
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
        <WorkspaceSlot place="bottom" teamKey={TEAM} asSlot={asSlot} hostTiles strip={STRIP} />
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
