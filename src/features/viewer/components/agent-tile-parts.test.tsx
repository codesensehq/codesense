// SPDX-License-Identifier: MIT
/**
 * An agent tab's parts in its tile's bar: the icon-only Chat | CLI switch, and its ⋯ rows
 * (Summary, Editor, Diff, Agent page, then Stop… last after a separator, which asks first). A
 * failed agent's ⋯ reads Close tile, as does one the tile shows crashed in a live shell; an offline
 * machine's keeps Stop… dimmed with its reason;
 * the Foreman's has no Stop…. A click on the switch hands the keyboard to the view, an arrow key
 * keeps it; under an override the switch takes no choice. Opening the ⋯ re-renders no other
 * tile.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionRow, SessionListRow } from "@/tauri/commands";

const stop = vi.hoisted(() => ({ end: vi.fn(async (_row: unknown) => {}) }));
vi.mock("@/features/viewer/lib/agent-stop-action", () => ({ endAgentSession: stop.end }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  wvRosterForSession: vi.fn(async () => null),
}));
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
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";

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
  stop.end.mockClear();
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

  it("draws nothing for an agent that is not running", () => {
    seed({ exited: true });
    const { container } = render(<AgentTileSwitch tileKey={DEV} />);
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("radiogroup")).toBeNull();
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
