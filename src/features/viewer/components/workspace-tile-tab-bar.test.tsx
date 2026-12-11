// SPDX-License-Identifier: MIT
/**
 * A workspace tile's tab bar: a tab per terminal of its workspace, the active one selected; a
 * press shows another, ✕ closes one (hiding it while its agent runs), a double-click reveals the
 * workspace in the nav, F2 renames one, and + New tab opens the tile menu: Terminal starts one in the workspace, Party opens its chat.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { requestTabRename } from "@/features/viewer/lib/terminal-tab-keys";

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
    single,
    agent,
  }: {
    tabId: string;
    single?: boolean;
    agent?: boolean;
  }) => (
    <span
      data-testid={`switch-${tabId}`}
      data-single={String(!!single)}
      data-agent={String(!!agent)}
    />
  ),
}));

vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  workspaceTileClosable: () => true,
}));

const party = vi.hoisted(() => ({ open: vi.fn() }));
const revealed = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/features/workspaces-nav/lib/workspace-reveal-request", () => ({
  revealWorkspaceInNav: (...args: unknown[]) => revealed.calls.push(args),
}));
vi.mock("@/features/viewer/lib/open-party-tab", () => ({ openPartyChat: party.open }));
const shell = vi.hoisted(() => ({ open: vi.fn(async () => true) }));
vi.mock("@/features/viewer/lib/tile-new-shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/tile-new-shell")>()),
  openNewShellInTile: shell.open,
}));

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

/** A tab's own ✕: the strip draws none of its own. */
const ownClose = (name: string) =>
  screen
    .getByRole("tab", { name })
    .parentElement!.querySelector<HTMLElement>("[data-tile-tab-close]")!;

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

  it("draws the shown terminal's Chat | CLI flip, one icon, among the tile's controls", async () => {
    renderBar();
    expect(screen.getByTestId("switch-sid-b")).toHaveAttribute("data-single", "true");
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

  it("opens a new shell as a tab of this tile from + New tab's Terminal row, not in the strip", async () => {
    shell.open.mockClear();
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const first = (await screen.findAllByRole("button", { name: /^(Terminal|Agent|Party)/ }))[0];
    expect(first).toHaveAttribute("data-new-tab-row", "Terminal");
    fireEvent.click(await screen.findByRole("button", { name: /^Terminal/ }));
    await waitFor(() => expect(shell.open).toHaveBeenCalledWith(TEAM, { cell: W }));
    // The workspace's terminals are as they were: the shell is the tile's tab.
    expect(tabs()).toHaveLength(3);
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
    fireEvent.click(ownClose("Beta"));
    await waitFor(() => expect(tabs()).toHaveLength(2));
    expect(tabs().map((t) => t.getAttribute("aria-label"))).toEqual(["Alpha", "Gamma"]);
  });

  it("hides a terminal whose agent is running on its ✕, rather than ending it", async () => {
    vi.mocked(sessionsRunningProcesses).mockImplementation(async (ids) =>
      ids.map((id) => ({ foreground: id === "sid-b" ? "claude" : null, background: [] })),
    );
    renderBar();
    fireEvent.click(ownClose("Beta"));
    await waitFor(() => expect(tabs()).toHaveLength(2));
    expect(selectHiddenTerminalTabs(s(), TEAM, W).map((t) => t.id)).toEqual(["sid-b"]);
  });

  it("a double-click on a tab reveals the workspace in the nav, and renames nothing", () => {
    revealed.calls = [];
    renderBar();
    fireEvent.doubleClick(within(screen.getByRole("tab", { name: "Beta" })).getByText("Beta"));
    expect(revealed.calls).toEqual([[TEAM, W]]);
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
  });

  it("renames a terminal from F2 on its tab", async () => {
    renderBar();
    const beta = screen.getByRole("tab", { name: "Beta" });
    act(() => requestTabRename(beta.closest<HTMLElement>("[data-tile-tab]")!.dataset.tileTab!));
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

describe("WorkspaceTileTabBar's chrome", () => {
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

  it.each([250, 1200])(
    "at %i px draws no –, □ or ×: those are the group header's (SV-TW-331)",
    (width) => {
      renderIn(width);
      expect(screen.queryByRole("button", { name: /tile group$/ })).toBeNull();
    },
  );

  it("drops the Chat | CLI switch under 420 px and shows it from 420 px", () => {
    renderIn(419);
    expect(screen.queryByTestId("switch-sid-b")).toBeNull();
    cleanup();
    renderIn(420);
    expect(screen.getByTestId("switch-sid-b")).toBeInTheDocument();
  });
});
