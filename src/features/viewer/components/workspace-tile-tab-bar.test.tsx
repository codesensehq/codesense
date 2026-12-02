// SPDX-License-Identifier: MIT
/**
 * A workspace tile's tab bar: a tab per terminal of its workspace, the active one selected; a
 * press shows another, ✕ closes one, and + New tab opens a new terminal in the workspace.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@/test-utils";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  listMachines: vi.fn().mockResolvedValue([]),
  sessionsRunningProcesses: vi.fn(async (ids: string[]) =>
    ids.map(() => ({ foreground: null, background: [] })),
  ),
  sessionCwd: vi.fn().mockResolvedValue(null),
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import { selectActiveTerminalTab, useViewerStore } from "@/shared/stores/viewer-store";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";

import { WorkspaceTileTabBar } from "./workspace-tile-tab-bar";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const W = "w1";
const s = () => useViewerStore.getState();

beforeEach(() => {
  useViewerStore.setState({
    foregroundLayout: {},
    activeWorkspace: { [TEAM]: W },
    terminalVisible: true,
    workspaces: { [TEAM]: [{ id: W, kind: "generic", cwd: "/w", status: "ready" }] },
  });
  seedTerminalTabs(TEAM, W, [
    { session: "sid-a", name: "Alpha" },
    { session: "sid-b", name: "Beta" },
    { session: "sid-c", name: "Gamma" },
  ]);
  s().setActiveTerminalTab(TEAM, "sid-b", W);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderBar() {
  return render(
    <TooltipProvider>
      <WorkspaceTileTabBar teamKey={TEAM} workspaceId={W} />
    </TooltipProvider>,
  );
}

const tabs = () =>
  within(screen.getByRole("tablist", { name: "Tabs in this tile" })).getAllByRole("tab");
const activeTab = () => selectActiveTerminalTab(s(), TEAM, W);

describe("WorkspaceTileTabBar", () => {
  it("draws one tab per terminal of the workspace, in strip order", () => {
    renderBar();
    expect(tabs().map((t) => t.getAttribute("aria-label"))).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("selects the workspace's active terminal", () => {
    renderBar();
    expect(screen.getByRole("tab", { name: "Beta" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "false");
  });

  it("shows another terminal on a press of its tab", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("tab", { name: "Gamma" }));
    expect(activeTab()).toBe("sid-c");
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Gamma" })).toHaveAttribute("aria-selected", "true"),
    );
  });

  it("opens a new terminal in the workspace with + New tab", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(tabs()).toHaveLength(4));
  });

  it("closes a terminal with its ✕", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Close Beta" }));
    await waitFor(() => expect(tabs()).toHaveLength(2));
    expect(tabs().map((t) => t.getAttribute("aria-label"))).toEqual(["Alpha", "Gamma"]);
  });
});
