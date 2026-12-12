// SPDX-License-Identifier: MIT
/**
 * With the tiles flag off, today's states show unchanged and none of the new bodies mount: an
 * empty story workspace shows today's CLI empty state, and a story workspace with no lead shows
 * its terminal body. With it on, the empty workspace cell shows instead, and the host draws the
 * no-lead story's cell. The real `GlobalCli` and store; the terminal bodies are markers.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));
vi.mock("@/shared/hooks/use-team-content-context", () => ({
  useTeamContentContext: () => ({ kind: "ready", source: { teamContentPath: "/team" } }),
}));
vi.mock("./workspace-terminal-panels", () => ({
  WorkspaceTerminalPanels: () => <div data-testid="panels" />,
  WorkspaceInitOverlay: () => null,
  WorkspaceLeafBody: ({ workspaceId }: { workspaceId: string }) => (
    <div data-workspace-of={workspaceId} />
  ),
  TerminalTabBody: () => null,
  useWorkspaceTileTabs: () => ({ tabs: [], activeTabId: null, actions: {} }),
}));
vi.mock("./agent-run-output-host", () => ({ AgentRunOutputHost: () => null }));
vi.mock("@/features/viewer/hooks/use-tiled-terminal-reconcile", () => ({
  useTiledTerminalReconcile: () => {},
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

import { GlobalCli } from "./global-cli";
import { SlotFrame } from "@/features/shell/slots/slot-frame";

const TEAM = "acme:alpha";
const story = {
  id: "story:DEMO-7",
  kind: "story" as const,
  cwd: "/wt/DEMO-7",
  status: "ready" as const,
  storyId: "DEMO-7",
  storyFilePath: "/stories/DEMO-7.md",
};

const mount = () =>
  render(
    <TooltipProvider>
      <SlotFrame area="bottom" label="Bottom" teamKey={TEAM} asSlot={false} strip={null}>
        <GlobalCli teamKey={TEAM} />
      </SlotFrame>
    </TooltipProvider>,
  );
const flush = () => act(async () => new Promise((r) => setTimeout(r)));

beforeEach(() => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  installMockBackend();
  useInboxSessionsStore.setState({ sessions: [] });
  useOrgStore.setState({
    activeOrgSlug: "acme",
    activeTeamName: "alpha",
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }] }] as never,
  });
  // The story workspace was kept when its last tile closed: no tile shows.
  useViewerStore.setState({
    openedTeams: [TEAM],
    workspaces: { [TEAM]: [] },
    activeWorkspace: { [TEAM]: story.id },
    softClosedWorkspaces: { [TEAM]: { [story.id]: { workspace: story } } },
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

describe("an empty story workspace", () => {
  it("flag off: today's CLI empty state, and no empty workspace cell", async () => {
    flag.on = false;
    mount();
    await flush();
    expect(screen.getByTestId("terminal-empty-state")).toBeInTheDocument();
    expect(screen.getByText("No workspace open")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-workspace-cell")).toBeNull();
  });

  it("flag on: the empty workspace cell in its place", async () => {
    flag.on = true;
    mount();
    await flush();
    expect(screen.getByTestId("empty-workspace-cell")).toBeInTheDocument();
    expect(screen.getByText("This workspace is empty.")).toBeInTheDocument();
    expect(screen.queryByTestId("terminal-empty-state")).toBeNull();
  });

  it("flag on, a generic workspace: today's empty state stays", async () => {
    flag.on = true;
    const generic = { id: "g", kind: "generic" as const, cwd: "/g", status: "ready" as const };
    useViewerStore.setState({
      activeWorkspace: { [TEAM]: "g" },
      softClosedWorkspaces: { [TEAM]: { g: { workspace: generic } } },
    });
    mount();
    await flush();
    expect(screen.getByTestId("terminal-empty-state")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-workspace-cell")).toBeNull();
  });
});

describe("a story workspace with no story lead", () => {
  beforeEach(() => {
    useViewerStore.setState({
      workspaces: { [TEAM]: [story] },
      softClosedWorkspaces: {},
    });
  });

  it("flag off: today's terminal panels, and no tile body mounts", async () => {
    flag.on = false;
    mount();
    await flush();
    expect(screen.getByTestId("panels")).toBeInTheDocument();
    expect(document.querySelector("[data-workspace-of]")).toBeNull();
    expect(screen.queryByTestId("empty-workspace-cell")).toBeNull();
  });

  it("flag on: the host draws the workspace's cell", async () => {
    flag.on = true;
    mount();
    await flush();
    expect(screen.queryByTestId("panels")).toBeNull();
    expect(document.querySelector(`[data-workspace-of="${story.id}"]`)).not.toBeNull();
  });
});
