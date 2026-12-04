// SPDX-License-Identifier: MIT
/**
 * Seam test: with tiles on, the terminal section's empty state never covers the host's tiles.
 * A team whose foreground holds no workspace but whose host tree holds a tile (a shell moved
 * into a tile, its home minimized; a doc) shows that tile, in console and split layouts alike.
 * The real `GlobalCli`, store and tile host over the test terminal host; bodies are markers.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
} from "@/test/terminal-layout-harness";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  readEpicRepos: vi.fn(async () => []),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));
vi.mock("@/shared/hooks/use-team-content-context", () => ({
  useTeamContentContext: () => ({ kind: "ready", source: { teamContentPath: "/team" } }),
}));
vi.mock("@/features/dashboard/components/html-viewer", () => ({
  HtmlViewer: () => <div data-doc-body />,
}));
vi.mock("./workspace-terminal-panels", () => ({
  WorkspaceTerminalPanels: () => <div data-testid="panels" />,
  WorkspaceInitOverlay: () => <div data-testid="init-overlay" />,
  WorkspaceLeafBody: ({ workspaceId }: { workspaceId: string }) => (
    <div data-workspace-of={workspaceId} />
  ),
  TerminalTabBody: ({ tabId }: { tabId: string }) => <div data-terminal-of={tabId} />,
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

installTerminalLayoutHarness();

const TEAM = "acme:alpha";
const DOC = "doc:acme:alpha/board.html";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const flush = () => act(async () => new Promise((r) => setTimeout(r, 10)));

function seed(root: MosaicNode, layoutMode: "console" | "shared") {
  useOrgStore.setState({
    activeOrgSlug: "acme",
    activeTeamName: "alpha",
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }] }] as never,
  });
  // The shell's home is minimized: its only tab moved into a tile. No workspace is in the
  // foreground.
  useViewerStore.setState({
    openedTeams: [TEAM],
    workspaces: { [TEAM]: [] },
    activeWorkspace: {},
    softClosedWorkspaces: { [TEAM]: { w1: { workspace: ws("w1") } } } as never,
    openingWorkspaces: {},
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
    trayMode: {},
    epicReposOpen: {},
    aiStatusBySession: {},
    layoutMode,
    terminalVisible: true,
    stateLoaded: true,
  });
  seedTerminalTabs(TEAM, "w1", [
    { session: "t", name: "build", placement: "background", tags: { [TILE_TAG]: "w1" } },
  ]);
  refetchTestLayout();
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
}

const mount = () =>
  render(
    <TooltipProvider>
      <SlotFrame area="bottom" label="Bottom" teamKey={TEAM} asSlot={false} strip={null}>
        <GlobalCli teamKey={TEAM} />
      </SlotFrame>
    </TooltipProvider>,
  );

beforeEach(() => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe.each(["console", "shared"] as const)(
  "in the %s layout, with no foreground workspace",
  (mode) => {
    it("a tiled shell whose home is minimized shows, not the empty state", async () => {
      seed(leaf("t"), mode);
      mount();
      await flush();
      expect(screen.queryByTestId("terminal-empty-state")).toBeNull();
      expect(document.querySelector('[data-terminal-of="t"]')).not.toBeNull();
    });

    it("a doc tile shows, not the empty state", async () => {
      seed(leaf(DOC), mode);
      mount();
      await flush();
      expect(screen.queryByTestId("terminal-empty-state")).toBeNull();
      expect(document.querySelector(`[data-tile-frame="${DOC}"]`)).not.toBeNull();
    });

    it("an empty host tree still shows the empty state", async () => {
      seed({ kind: "split", axis: "row", sizes: [], children: [] }, mode);
      useViewerStore.setState({ foregroundLayout: {} });
      mount();
      await flush();
      expect(screen.getByTestId("terminal-empty-state")).toBeInTheDocument();
    });
  },
);
