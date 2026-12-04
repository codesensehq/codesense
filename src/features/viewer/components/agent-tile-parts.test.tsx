// SPDX-License-Identifier: MIT
/**
 * An agent tab's parts in its tile's bar: the icon-only Chat | CLI switch, and its ⋯ rows
 * (Summary, Editor, Diff, Agent page, then Stop… last after a separator, which asks first). A
 * failed agent's ⋯ reads Close tile, as does one the tile shows crashed in a live shell; an offline
 * machine's keeps Stop… dimmed with its reason;
 * the Foreman's has no Stop…. A click on the switch hands the keyboard to the view, an arrow key
 * keeps it; under an override the switch takes no choice. Opening the ⋯ re-renders no other
 * tile. Under 480 px the bar holds no Summary, Editor or Diff: they stay in ⋯.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionRow, SessionListRow } from "@/tauri/commands";

const stop = vi.hoisted(() => ({ end: vi.fn(async (_row: unknown) => {}) }));
const closes = vi.hoisted(() => ({ closeTileTab: vi.fn() }));
vi.mock("../lib/tile-terminal-close", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/tile-terminal-close")>()),
  closeTileTab: closes.closeTileTab,
}));
const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: toasts,
}));
vi.mock("@/features/viewer/lib/agent-stop-action", () => ({ endAgentSession: stop.end }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  wvRosterForSession: vi.fn(async () => null),
}));
const roleChat = vi.hoisted(() => ({ sessions: [] as unknown[] }));
vi.mock("../lib/role-chat-sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/role-chat-sessions")>();
  const { useState, useEffect } = await import("react");
  return {
    ...actual,
    useRoleChatSessions: () => {
      const [s, set] = useState<never[]>([]);
      useEffect(() => set([...roleChat.sessions].reverse() as never[]), []);
      return s;
    },
  };
});
const home = vi.hoisted(() => ({ offline: false }));
vi.mock("@/shared/stores/viewer-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/stores/viewer-store")>();
  const tab = { id: "sid-dev", sessionId: "sid-dev" };
  const offlineTab = { ...tab, origin: { machineId: "box", offlineSince: 1 } };
  const online = { "acme:default": { "w-dev": [tab] } };
  const offline = { "acme:default": { "w-dev": [offlineTab] } };
  return {
    ...actual,
    selectRunningTerminalTabIndex: () => (home.offline ? offline : online),
  };
});
const opened = vi.hoisted(() => ({ result: vi.fn(), page: vi.fn() }));
vi.mock("./agent-result-panel", () => ({
  openAgentResult: opened.result,
  AgentRunOutputBody: () => null,
}));
vi.mock("@/features/inbox/lib/agent-full-view", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/inbox/lib/agent-full-view")>()),
  teamAgentPage: () => "/ctx/acme/default/agent.md",
  openAgentFullView: opened.page,
}));
// The session list is the test's: a mounted switch's read gives it back as seeded.
vi.mock("@/features/inbox/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/inbox/api")>()),
  loadInboxSessions: async () =>
    (await import("@/features/inbox/hooks/use-inbox-sessions")).useInboxSessionsStore.getState()
      .sessions,
}));
// The host's needs-you set: the dev agent's item in it, or none.
const openItem = vi.hoisted(() => ({ kind: null as string | null }));
vi.mock("@/features/weft/hooks/use-needs-you-set", () => ({
  useOpenItemOf: (sessionId: string) => ({
    kind: sessionId === "sid-dev" ? openItem.kind : null,
    question: null,
  }),
}));
const room = vi.hoisted(() => ({
  unread: {} as Record<string, number>,
  listeners: new Set<() => void>(),
}));
vi.mock("@/features/workspace-chat/hooks/use-room-unread-for-you", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (l: () => void) => {
    room.listeners.add(l);
    return () => room.listeners.delete(l);
  };
  return {
    useRoomUnreadForYou: (workspace: string | null) =>
      useSyncExternalStore(subscribe, () => (workspace ? (room.unread[workspace] ?? 0) : 0)),
  };
});
const setRoomUnread = (unread: Record<string, number>) => {
  room.unread = unread;
  room.listeners.forEach((l) => l());
};
vi.mock("@/shared/hooks/use-detected-editors", () => ({ useDetectedEditors: () => [] }));
const tileProblem = vi.hoisted(() => ({ value: null as { kind: "crashed" } | null }));
vi.mock("../lib/agent-tile-problem", () => ({
  useAgentTileProblem: () => ({
    problem: tileProblem.value,
    sessionId: "sid-dev",
    agent: "dev",
    machine: null,
    machineId: null,
  }),
}));
const turn = vi.hoisted(() => ({ status: undefined as string | undefined, interrupted: vi.fn() }));
vi.mock("@/shared/lib/interrupt-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/interrupt-agent")>()),
  interruptAgent: turn.interrupted,
}));
vi.mock("../lib/cli-workspace/store/terminal-tab-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/cli-workspace/store/terminal-tab-selectors")>()),
  useSessionAiStatus: (sessionId: string) => (sessionId === "sid-dev" ? turn.status : undefined),
}));

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { AGENT_BAR_FOLD_BELOW_PX, TILE_FLOOR_PX, tabBarFit } from "@/shared/tiling/size-class";
import { TabBarFitContext } from "@/shared/tiling/use-tile-size-class";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { projectSessionStatus, resetSessionProjection } from "@/test/session-projection-fixture";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import {
  chooseAgentTileView,
  flipAgentTile,
  OVERRIDDEN_VIEW_REASON,
  resetAgentTileViewsForTests,
  setAgentTileViewOverride,
  storedAgentTileView,
} from "../stores/agent-tile-view";
import { useAgentWaitingStore, waitingBySession } from "../lib/agent-waiting";
import { AgentTileMenu, AgentTileStopHost, AgentTileSwitch } from "./agent-tile-parts";
import { TileTabBar } from "./tile-tab-bar";

const TEAM = "acme:default";
const DEV = "agent:acme:default/dev";
const QA = "agent:acme:default/qa";
const HANDLE = "_worker/acme/default/dev";

const agentRow = (over: Partial<AgentSessionRow> = {}) =>
  ({
    handle: HANDLE,
    sessionId: "sid-dev",
    kind: "interactive",
    alive: true,
    provenance: { runId: "run-1", storyId: "S-1" },
    ...over,
  }) as AgentSessionRow;

function seed({ exited = false } = {}) {
  useInboxSessionsStore.setState({
    sessions: [
      exited
        ? ({ handle: HANDLE, sessionId: null, state: "exited" } as SessionListRow)
        : ({ handle: HANDLE, sessionId: "sid-dev", state: "running" } as SessionListRow),
      {
        handle: "_worker/acme/default/qa",
        sessionId: "sid-qa",
        state: "running",
      } as SessionListRow,
    ],
  });
  useAgentListProjectionStore.setState({
    sessions: [agentRow(exited ? { alive: false, sessionId: null } : {})],
  });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { "sid-dev": "claude", "sid-qa": "claude" },
  });
  useViewerStore.setState((s) => ({
    workspaces: {
      [TEAM]: [{ id: "w-dev", kind: "story", cwd: "/src/wt-dev", status: "ready" }],
    } as never,
    settings: { ...s.settings, editor: "vscode" },
  }));
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs.getState().update(TEAM, () => new Map([["c1", { keys: [DEV], active: DEV }]]));
}

beforeEach(() => {
  home.offline = false;
  tileProblem.value = null;
  turn.status = undefined;
  turn.interrupted.mockClear();
  useAgentWaitingStore.setState({ bySession: new Map() });
  openItem.kind = null;
  stop.end.mockClear();
  closes.closeTileTab.mockReset().mockResolvedValue({ closed: true });
  toasts.error.mockClear();
  opened.result.mockClear();
  opened.page.mockClear();
  resetAgentTileViewsForTests();
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
  seed();
});

function menu(onSiblingRender?: () => void) {
  return render(
    <>
      <AgentTileStopHost />
      <Profiler id="sibling" onRender={() => onSiblingRender?.()}>
        <AgentTileSwitch tileKey={QA} />
      </Profiler>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">More</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <AgentTileMenu tileKey={DEV} teamKey={TEAM} />
        </DropdownMenuContent>
      </DropdownMenu>
    </>,
  );
}
async function openMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), {
    button: 0,
    ctrlKey: false,
  });
  return screen.findByRole("menu");
}

describe("an agent tile's Sessions rows", () => {
  const at = (h: number, m: number) => new Date(2026, 11, 2, h, m).getTime();
  it("lists newest first, marks the running one, and jumps a past one to its divider", async () => {
    roleChat.sessions = [
      { sessionId: "s1", handle: HANDLE, startedAtMs: at(9, 10), endedAtMs: at(12, 40) },
      { sessionId: "s2", handle: HANDLE, startedAtMs: at(12, 40), endedAtMs: null },
    ];
    const divider = document.createElement("div");
    divider.dataset.sessionDivider = "s1";
    divider.scrollIntoView = vi.fn();
    document.body.append(divider);
    menu();
    await openMenu();
    const items = await screen.findAllByTestId("role-session-item");
    expect(items.map((i) => i.textContent)).toEqual([
      "Session 2running · since 12:40",
      "Session 1" + "09:10 – 12:40 · jump to it",
    ]);
    expect(screen.queryByText("Start a fresh session")).toBeNull();
    fireEvent.click(items[1]!);
    expect(divider.scrollIntoView).toHaveBeenCalled();
    divider.remove();
    roleChat.sessions = [];
  });
});

describe("an agent tile's switch", () => {
  it("is an icon-only radio group with its state exposed, named Chat or CLI, titled with ⌘I", () => {
    render(<AgentTileSwitch tileKey={DEV} />);
    const group = screen.getByRole("radiogroup", { name: "Chat or CLI" });
    expect(group.dataset.iconOnly).toBe("true");
    const chat = within(group).getByRole("radio", { name: "Chat" });
    const cli = within(group).getByRole("radio", { name: "CLI" });
    expect(chat.getAttribute("aria-checked")).toBe("false");
    expect(cli.getAttribute("aria-checked")).toBe("true");
    expect(chat.title).toMatch(/^Chat, .*I$/);
    // No label at any width: only the icons draw.
    expect(group.textContent).toBe("");

    fireEvent.click(chat);
    expect(chat.getAttribute("aria-checked")).toBe("true");
    expect(storedAgentTileView(DEV)).toBe("chat");
  });

  it("a click hands the keyboard to the chosen view; an arrow key keeps it on the switch", () => {
    render(<AgentTileSwitch tileKey={DEV} />);
    const compose = () => useAgentInboxRailStore.getState().bySession["sid-dev"]?.composeRequest;
    const radio = (name: string) => screen.getByRole("radio", { name });
    fireEvent.keyDown(radio("CLI"), { key: "ArrowLeft" });
    expect(radio("Chat").getAttribute("aria-checked")).toBe("true");
    expect(compose() ?? 0).toBe(0);
    fireEvent.keyDown(radio("Chat"), { key: "ArrowRight" });
    expect(radio("CLI").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(radio("Chat"));
    expect(compose()).toBeGreaterThan(0);
  });

  it("under an override shows its view, takes no choice, and clearing it restores the view kept before", () => {
    chooseAgentTileView(DEV, "sid-dev", "chat", "keep");
    render(<AgentTileSwitch tileKey={DEV} />);
    act(() => setAgentTileViewOverride(DEV, "cli"));
    const chat = screen.getByRole("radio", { name: "Chat" });
    const cli = screen.getByRole("radio", { name: "CLI" });
    expect(cli.getAttribute("aria-checked")).toBe("true");
    expect((chat as HTMLButtonElement).disabled).toBe(true);
    expect(chat.title).toContain(OVERRIDDEN_VIEW_REASON);
    fireEvent.click(chat);
    act(() => flipAgentTile(DEV, "sid-dev"));
    act(() => chooseAgentTileView(DEV, "sid-dev", "cli", "keep"));
    expect(storedAgentTileView(DEV)).toBe("chat");
    expect(useAgentInboxRailStore.getState().bySession["sid-dev"]?.shown).toBe(true);
    act(() => setAgentTileViewOverride(DEV, null));
    expect(chat.getAttribute("aria-checked")).toBe("true");
    expect((chat as HTMLButtonElement).disabled).toBe(false);
  });

  it("flags its covered CLI from the needs-you set, as the activity row reads it", () => {
    chooseAgentTileView(DEV, "sid-dev", "chat", "keep");
    const view = render(<AgentTileSwitch tileKey={DEV} />);
    const cli = () => screen.getByRole("radio", { name: /^CLI/ });
    expect(cli()).not.toHaveAttribute("data-needs");
    // A permission ask: the row's Input needed, answered only in the CLI.
    openItem.kind = "permission";
    view.rerender(<AgentTileSwitch tileKey={DEV} />);
    expect(cli()).toHaveAttribute("data-needs", "true");
    // A question is answered in the chat: the CLI is not flagged.
    openItem.kind = "question";
    view.rerender(<AgentTileSwitch tileKey={DEV} />);
    expect(cli()).not.toHaveAttribute("data-needs");
  });

  it("is not flagged by what the viewer alone says the CLI needs", () => {
    chooseAgentTileView(DEV, "sid-dev", "chat", "keep");
    act(() => {
      projectSessionStatus("sid-dev", "paused", { needsYouKind: "permission" });
    });
    render(<AgentTileSwitch tileKey={DEV} />);
    expect(screen.getByRole("radio", { name: /^CLI/ })).not.toHaveAttribute("data-needs");
    resetSessionProjection();
  });

  it("flags a CLI the host lists as stuck on a startup screen, which the needs-you set leaves out", () => {
    chooseAgentTileView(DEV, "sid-dev", "chat", "keep");
    act(() => {
      projectSessionStatus("sid-dev", "dropped", { needsYouKind: "startup" });
    });
    render(<AgentTileSwitch tileKey={DEV} />);
    expect(screen.getByRole("radio", { name: /^CLI/ })).toHaveAttribute("data-needs", "true");
    resetSessionProjection();
  });

  it("draws nothing for an agent that is not running", () => {
    seed({ exited: true });
    const { container } = render(<AgentTileSwitch tileKey={DEV} />);
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });
});

describe("an agent tile's Chat count", () => {
  const withMail = (row: Partial<SessionListRow>) =>
    useInboxSessionsStore.setState((s) => ({
      sessions: s.sessions!.map((r) =>
        r.sessionId === "sid-dev" ? ({ ...r, ...row } as SessionListRow) : r,
      ),
    }));
  const chat = () => screen.getByRole("radio", { name: /^Chat/ });

  it("has no Party badge: the room's count is on the workspace header alone", () => {
    withMail({ chatWorkspaceId: "story:S-1", unread: 1, groupUnread: 0 });
    setRoomUnread({ "story:S-1": 4 });
    render(<AgentTileSwitch tileKey={DEV} />);
    expect(chat().querySelector("[data-party-count]")).toBeNull();
    expect(chat().getAttribute("aria-label")).toBe("Chat, 1 unread");
  });

  it("counts the mail to the agent alone, not its group chat", () => {
    withMail({ chatWorkspaceId: "story:S-1", unread: 1, groupUnread: 7 });
    render(<AgentTileSwitch tileKey={DEV} />);
    expect(chat().getAttribute("aria-label")).toBe("Chat, 1 unread");
  });
});

describe("an agent tile's ⋯", () => {
  it("lists Summary, Editor, Diff and Agent page, then Stop… last after a separator", async () => {
    menu();
    const list = await openMenu();
    const items = within(list)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual(["Summary", expect.any(String), "Diff", "Agent page", "Stop…"]);
    const children = [...list.children];
    const separator = children.findIndex((el) => el.getAttribute("role") === "separator");
    expect(separator).toBe(children.length - 2);
  });

  it("while a turn runs, lists Interrupt first, before Summary; it interrupts and never stops", async () => {
    useAgentListProjectionStore.setState({
      sessions: [agentRow({ hasAgent: true, agentRevision: "builtin/claude@13" })],
    });
    turn.status = "thinking";
    menu();
    const list = await openMenu();
    const items = within(list)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items.slice(0, 2)).toEqual(["Interrupt", "Summary"]);
    fireEvent.click(within(list).getByRole("menuitem", { name: "Interrupt" }));
    expect(turn.interrupted).toHaveBeenCalledTimes(1);
    expect(turn.interrupted.mock.calls[0]?.[0]).toMatchObject({ handle: HANDLE });
    expect(stop.end).not.toHaveBeenCalled();
  });

  it("has no Interrupt while the agent waits on you", async () => {
    useAgentListProjectionStore.setState({
      sessions: [agentRow({ hasAgent: true, agentRevision: "builtin/claude@13" })],
    });
    turn.status = "running";
    useAgentWaitingStore.setState({
      bySession: waitingBySession([{ id: "p", kind: "permission", session: "sid-dev" }]),
    });
    menu();
    const list = await openMenu();
    expect(within(list).queryByRole("menuitem", { name: "Interrupt" })).toBeNull();
  });

  it("Summary opens the run's result; Agent page opens the team's page; Diff opens beside", async () => {
    menu();
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Summary" }));
    expect(opened.result).toHaveBeenCalledWith({
      run_id: "run-1",
      sessionId: "sid-dev",
      story_id: "S-1",
    });
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Agent page" }));
    expect(opened.page).toHaveBeenCalledWith({
      org: "acme",
      team: "default",
      handle: HANDLE,
      page: "/ctx/acme/default/agent.md",
    });
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Diff" }));
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get("c1")).toEqual({
      keys: [DEV, "diff:source:wt-dev"],
      active: "diff:source:wt-dev",
    });
  });

  it("Stop… asks first: nothing stops until the dialog is confirmed", async () => {
    menu();
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Stop…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(stop.end).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(stop.end).toHaveBeenCalledTimes(1));
    expect(stop.end.mock.calls[0]?.[0]).toMatchObject({ handle: HANDLE });
  });

  it("a failed agent's ⋯ has no Stop…: it reads Close tile", async () => {
    seed({ exited: true });
    menu();
    const list = await openMenu();
    expect(within(list).queryByRole("menuitem", { name: /Stop/ })).toBeNull();
    expect(within(list).getByRole("menuitem", { name: "Close tile" })).toBeTruthy();
  });

  it("an agent that crashed in a shell that still runs has no Stop… either: it reads Close tile", async () => {
    tileProblem.value = { kind: "crashed" };
    menu();
    const list = await openMenu();
    expect(within(list).queryByRole("menuitem", { name: /Stop/ })).toBeNull();
    expect(within(list).getByRole("menuitem", { name: "Close tile" })).toBeTruthy();
  });

  it("the Foreman's ⋯ has no Stop… and no separator before it", async () => {
    useInboxSessionsStore.setState({
      sessions: [
        {
          handle: HANDLE,
          sessionId: "sid-dev",
          state: "running",
          agent: "foreman-claude",
        } as SessionListRow,
      ],
    });
    menu();
    const list = await openMenu();
    expect(within(list).queryByRole("menuitem", { name: /Stop/ })).toBeNull();
    expect(within(list).queryByRole("separator")).toBeNull();
    expect(within(list).getByRole("menuitem", { name: "Agent page" })).toBeTruthy();
  });

  it("on an offline machine keeps Stop… dimmed, naming the machine", async () => {
    home.offline = true;
    useInboxSessionsStore.setState((st) => ({
      sessions: st.sessions?.map((r) => (r.handle === HANDLE ? { ...r, machine: "studio" } : r)),
    }));
    menu();
    const list = await openMenu();
    const item = within(list).getByRole("menuitem", { name: /Stop…/ });
    const reason = "studio is offline: it can be stopped once it reconnects.";
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain(reason);
    expect(item.title).toBe(reason);
  });

  it("opening it re-renders no other tile", async () => {
    let renders = 0;
    menu(() => renders++);
    const before = renders;
    await act(async () => {
      await openMenu();
    });
    expect(renders).toBe(before);
  });
});

describe("an agent tile's bar under 480 px", () => {
  // Summary, Editor and Diff fold into the tab's ⋯. In a tile they live there at every width, so a
  // narrow bar holds only the tab, the switch, ⋯ and ✕.
  it.each([AGENT_BAR_FOLD_BELOW_PX - 1, TILE_FLOOR_PX])(
    "at %i px keeps Summary, Editor and Diff in ⋯ and none in the bar",
    async (width) => {
      render(
        <TooltipProvider>
          <TabBarFitContext.Provider value={tabBarFit(width)}>
            <TileTabBar
              tabs={[{ key: DEV, kind: "agent", name: "dev" }]}
              activeKey={DEV}
              onSelect={vi.fn()}
              onClose={vi.fn()}
              controls={<AgentTileSwitch tileKey={DEV} />}
              menuOf={(key) => <AgentTileMenu tileKey={key} teamKey={TEAM} />}
            />
          </TabBarFitContext.Provider>
        </TooltipProvider>,
      );
      const inBar = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
      expect(inBar.filter((name) => /Summary|Editor|Diff|Code/i.test(name ?? ""))).toEqual([]);
      expect(screen.getByRole("radiogroup", { name: "Chat or CLI" })).toBeTruthy();

      fireEvent.pointerDown(screen.getByRole("button", { name: "More for dev" }), {
        button: 0,
        ctrlKey: false,
      });
      const items = within(await screen.findByRole("menu"))
        .getAllByRole("menuitem")
        .map((item) => item.textContent);
      expect(items.slice(0, 3)).toEqual(["Summary", expect.any(String), "Diff"]);
    },
  );
});

describe("an agent tile's Close tile that doesn't close", () => {
  const refused = (reason: string) => ({ closed: false, reason, fix: `fix for ${reason}` });
  async function closeTile() {
    seed({ exited: true });
    menu();
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Close tile" }));
    await waitFor(() =>
      expect(closes.closeTileTab).toHaveBeenCalledWith(TEAM, "c1", DEV, expect.anything()),
    );
    await act(() => new Promise((r) => setTimeout(r, 0)));
  }

  it.each(["checkFailed", "probeFailed"])(
    "a %s close says so, naming the agent",
    async (reason) => {
      closes.closeTileTab.mockResolvedValueOnce(refused(reason));
      await closeTile();
      expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “dev”", {
        description: `fix for ${reason}`,
      });
    },
  );

  it("an endFailed close says it is still in the tray", async () => {
    closes.closeTileTab.mockResolvedValueOnce(refused("endFailed"));
    await closeTile();
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “dev”", {
      description: "It’s still running in this workspace’s tray.",
    });
  });

  it("a rejected close says so", async () => {
    closes.closeTileTab.mockRejectedValueOnce(new Error("The host has gone."));
    await closeTile();
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “dev”", {
      description: "The host has gone. The tab is still open.",
    });
  });

  it("names the tab by its rename", async () => {
    useViewerStore.setState({
      agentIdentity: { [TEAM]: { "sid-dev": { name: "Builder" } } },
    } as never);
    useInboxSessionsStore.setState({
      sessions: [{ handle: HANDLE, sessionId: "sid-dev", state: "running" } as SessionListRow],
    });
    tileProblem.value = { kind: "crashed" };
    closes.closeTileTab.mockResolvedValueOnce(refused("checkFailed"));
    menu();
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Close tile" }));
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Builder”", expect.anything()),
    );
  });

  it.each(["cancelled", "notHeld"])("a %s close stays silent", async (reason) => {
    closes.closeTileTab.mockResolvedValueOnce(refused(reason));
    await closeTile();
    expect(toasts.error).not.toHaveBeenCalled();
  });
});
