// SPDX-License-Identifier: MIT
/**
 * A workspace tile's tab bar: a tab per terminal of its workspace, the active one selected; a
 * press shows another, ✕ closes one (hiding it while its agent runs), a double-click renames
 * one, and + New tab opens the tile menu: Terminal starts one in the workspace, Party opens its chat.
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
  sessionsRunningProcesses: vi.fn(),
  sessionCwd: vi.fn().mockResolvedValue(null),
}));

// The switch itself (its agent CLI detection, its counts) is its own file's; here only where it is drawn.
vi.mock("./session-chat-cli-switch", () => ({
  SessionChatCliSwitch: ({
    tabId,
    iconOnly,
    agent,
  }: {
    tabId: string;
    iconOnly?: boolean;
    agent?: boolean;
  }) => (
    <span
      data-testid={`switch-${tabId}`}
      data-icon-only={String(!!iconOnly)}
      data-agent={String(!!agent)}
    />
  ),
}));

const minimize = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  minimizeTileGroup: minimize.run,
  workspaceTileClosable: () => true,
}));

const party = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/viewer/lib/open-party-tab", () => ({ openPartyChat: party.open }));

import { TooltipProvider } from "@/components/ui/tooltip";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { sessionsRunningProcesses, type RuntimeSessionReference } from "@/tauri/commands";
import {
  selectActiveTerminalTab,
  selectHiddenTerminalTabs,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";
import { useSessionTimersStore } from "@/features/viewer/stores/session-timers-store";
import { timerTargetKey } from "@/features/viewer/lib/session-timers";

import { tabBarFit } from "@/shared/tiling/size-class";
import { TabBarFitContext } from "@/shared/tiling/use-tile-size-class";

import { TileTabsContext, type TileTabsView } from "./tile-tab-frame";
import { WorkspaceTileTabBar } from "./workspace-tile-tab-bar";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const W = "w1";
const s = () => useViewerStore.getState();

/** Every terminal idle at a prompt, unless a test runs a command in one. */
const idle = async (ids: RuntimeSessionReference[]) =>
  ids.map(() => ({ foreground: null, background: [] }));

beforeEach(() => {
  vi.mocked(sessionsRunningProcesses).mockImplementation(idle);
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
  it("draws the – Minimize tile group button, which minimizes this workspace's tile", () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Minimize tile group" }));
    expect(minimize.run).toHaveBeenCalledWith(TEAM, W);
  });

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

  it("draws the shown terminal's Chat | CLI switch, icon only, among the tile's controls", async () => {
    renderBar();
    expect(screen.getByTestId("switch-sid-b")).toHaveAttribute("data-icon-only", "true");
    expect(screen.queryByTestId("switch-sid-a")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Gamma" }));
    await waitFor(() => expect(screen.getByTestId("switch-sid-c")).toBeInTheDocument());
    expect(screen.queryByTestId("switch-sid-b")).toBeNull();
  });

  it("keeps the switch on an agent's tab once the agent ended, and on no shell's", async () => {
    const ended = { sessionId: "sid-b", alive: false, kind: "registered", agentRevision: "a@1" };
    useAgentListProjectionStore.setState({ sessions: [ended] } as never);
    renderBar();
    expect(screen.getByTestId("switch-sid-b")).toHaveAttribute("data-agent", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Gamma" }));
    await waitFor(() =>
      expect(screen.getByTestId("switch-sid-c")).toHaveAttribute("data-agent", "false"),
    );
    useAgentListProjectionStore.setState({ sessions: null } as never);
  });

  it("opens a new terminal in the workspace from + New tab's Terminal row", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(tabs()).toHaveLength(3);
    const first = (await screen.findAllByRole("button", { name: /^(Terminal|Agent|Party)/ }))[0];
    expect(first).toHaveAttribute("data-new-tab-row", "Terminal");
    fireEvent.click(await screen.findByRole("button", { name: /^Terminal/ }));
    await waitFor(() => expect(tabs()).toHaveLength(4));
  });

  it("offers Party in + New tab, dimmed with its reason while no agent has joined", async () => {
    party.open.mockClear();
    useInboxSessionsStore.setState({ sessions: [] });
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const row = await screen.findByRole("button", { name: /^Party/ });
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveAttribute("title", expect.stringContaining("No agent has joined"));
    fireEvent.click(row);
    expect(party.open).not.toHaveBeenCalled();
  });

  it("opens the workspace's party chat from the Party row, with ⌥⌘G shown", async () => {
    party.open.mockClear();
    useInboxSessionsStore.setState({ sessions: null });
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const row = await screen.findByRole("button", { name: /^Party/ });
    expect(row).not.toHaveAttribute("aria-disabled");
    expect(row).toHaveTextContent("⌘⌥G");
    fireEvent.click(row);
    expect(party.open).toHaveBeenCalledWith(TEAM, expect.objectContaining({ id: W }));
  });

  it("closes a terminal with its ✕", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Close Beta" }));
    await waitFor(() => expect(tabs()).toHaveLength(2));
    expect(tabs().map((t) => t.getAttribute("aria-label"))).toEqual(["Alpha", "Gamma"]);
  });

  it("hides a terminal whose agent is running on its ✕, rather than ending it", async () => {
    vi.mocked(sessionsRunningProcesses).mockImplementation(async (ids) =>
      ids.map((id) => ({ foreground: id === "sid-b" ? "claude" : null, background: [] })),
    );
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Close Beta" }));
    await waitFor(() => expect(tabs()).toHaveLength(2));
    expect(selectHiddenTerminalTabs(s(), TEAM, W).map((t) => t.id)).toEqual(["sid-b"]);
  });

  it("renames a terminal from a double-click on its tab", async () => {
    renderBar();
    fireEvent.doubleClick(within(screen.getByRole("tab", { name: "Beta" })).getByText("Beta"));
    const edit = await screen.findByRole("textbox", { name: "Tab name" });
    fireEvent.change(edit, { target: { value: "Build" } });
    fireEvent.keyDown(edit, { key: "Enter" });
    await waitFor(() =>
      expect(tabs().map((t) => t.getAttribute("aria-label"))).toEqual(["Alpha", "Build", "Gamma"]),
    );
  });

  it("opens the Timers popover from a tab's alarm glyph, without selecting the tab", async () => {
    const key = timerTargetKey({ sessionId: "sid-a" });
    useSessionTimersStore.setState((st) => ({
      bySession: {
        ...st.bySession,
        [key]: {
          rows: [
            {
              timerId: "t1",
              name: "check CI",
              prompt: "check CI",
              nextAt: new Date(Date.now() + 600_000).toISOString(),
              every: null,
              until: null,
              count: null,
              remaining: null,
              fires: 0,
              createdBy: "agent",
              machineId: "",
              sessionId: "sid-a",
            },
          ],
          error: null,
          loading: false,
          oldServer: false,
        },
      },
    }));
    renderBar();
    const glyph = screen
      .getByRole("tab", { name: "Alpha" })
      .querySelector("[data-tile-tab-timers]");
    expect(glyph).not.toBeNull();
    fireEvent.pointerDown(glyph!, { button: 0 });
    fireEvent.click(glyph!);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(activeTab()).toBe("sid-b");
  });
});

describe("WorkspaceTileTabBar's group controls", () => {
  /** The bar in a tile `width` px wide, in a tree whose view expands its groups. */
  function renderIn(width: number, view: Partial<TileTabsView> = {}) {
    const full: TileTabsView = {
      cells: new Map([[W, { keys: [W], active: W }]]),
      describe: (key) => ({ key, kind: "file", name: key }),
      onSelect: vi.fn(),
      onClose: vi.fn(),
      onMaximize: vi.fn(),
      maximizedOf: () => false,
      canMaximize: () => true,
      ...view,
    };
    render(
      <TooltipProvider>
        <TileTabsContext.Provider value={full}>
          <TabBarFitContext.Provider value={tabBarFit(width)}>
            <WorkspaceTileTabBar teamKey={TEAM} workspaceId={W} />
          </TabBarFitContext.Provider>
        </TileTabsContext.Provider>
      </TooltipProvider>,
    );
    return full;
  }
  const NAMES = ["Minimize tile group", "Maximize tile group", /^Close /];

  it.each([250, 300, 419])(
    "at %i px shows –, □ and × and drops the Chat | CLI switch first",
    (width) => {
      renderIn(width);
      for (const name of NAMES) expect(screen.getByRole("button", { name })).toBeTruthy();
      expect(screen.queryByTestId("switch-sid-b")).toBeNull();
    },
  );

  it.each([420, 1200])("at %i px shows the Chat | CLI switch beside –, □ and ×", (width) => {
    renderIn(width);
    for (const name of NAMES) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(screen.getByTestId("switch-sid-b")).toBeInTheDocument();
  });

  it("□ expands this workspace's group, and reads ⧉ Restore tile group while it fills", () => {
    const view = renderIn(1200);
    fireEvent.click(screen.getByRole("button", { name: "Maximize tile group" }));
    expect(view.onMaximize).toHaveBeenCalledWith(W);
    cleanup();
    renderIn(1200, { maximizedOf: (cell) => cell === W });
    expect(screen.getByRole("button", { name: "Restore tile group" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("draws □ disabled where the group can't expand, never dropped", () => {
    renderIn(250, { canMaximize: () => false });
    expect(screen.getByRole("button", { name: "Maximize tile group" })).toBeDisabled();
  });
});
