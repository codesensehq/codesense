// SPDX-License-Identifier: MIT
/**
 * An agent tab's tile body: over a running agent, its chat over the parked terminal through the
 * terminal tab body, showing the tile's view; over an exited or unknown agent, nothing; over a
 * headless agent, its run output with no composer and no switch. `agentTileSession` gives the
 * permission card the tile's running session.
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HubRow } from "@/features/dashboard/lib/live-hub";
import type { AgentSessionRow, SessionListRow } from "@/tauri/commands";

const seen = vi.hoisted(() => ({
  terminal: vi.fn((_props: unknown) => null),
  run: vi.fn((_props: unknown) => null),
  interrupted: vi.fn((_row: unknown, _runtime: unknown) => {}),
  status: {} as Record<string, string>,
  subs: new Set<() => void>(),
}));
vi.mock("./workspace-terminal-panels", async () => {
  const { memo, useContext } = await import("react");
  const { useAgentChatState } = await import("@/features/inbox/components/agent-chat-state");
  const { ChatOverlayExtrasContext } =
    await import("@/features/inbox/components/chat-overlay-extras");
  return {
    // Memoized as the real one is, so a render it is asked for counts. It draws what the chat
    // reads of its tile's state, and what the tile hands its chat, as the chat overlay would.
    TerminalTabBody: memo((props: { tabId: string; chatShown?: boolean }) => {
      seen.terminal(props);
      const state = useAgentChatState();
      const extras = useContext(ChatOverlayExtrasContext);
      return (
        <div
          data-testid="terminal"
          data-chat={String(props.chatShown)}
          data-waiting={state?.waiting ?? undefined}
          data-last={state?.lastMessages ?? undefined}
        >
          {state?.interrupt && <button onClick={state.interrupt}>Interrupt, Esc</button>}
          {extras?.activity}
          {extras?.composerClosed}
        </div>
      );
    }),
  };
});
vi.mock("@/shared/lib/interrupt-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/interrupt-agent")>()),
  interruptAgent: seen.interrupted,
}));
// Each session's turn status, as a store a test changes through `setTurn`.
vi.mock("../lib/cli-workspace/store/terminal-tab-selectors", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (on: () => void) => {
    seen.subs.add(on);
    return () => seen.subs.delete(on);
  };
  return {
    ...(await importOriginal<typeof import("../lib/cli-workspace/store/terminal-tab-selectors")>()),
    useSessionAiStatus: (sessionId: string) =>
      useSyncExternalStore(subscribe, () => seen.status[sessionId]),
  };
});
const crash = vi.hoisted(() => ({ crashed: false }));
vi.mock("./agent-activity-row", async (orig) => ({
  ...(await orig<typeof import("./agent-activity-row")>()),
  AgentActivityRow: (props: { tileKey: string; sessionId: string; live: boolean }) => (
    <div
      data-testid="activity"
      data-tile={props.tileKey}
      data-session={props.sessionId}
      data-live={String(props.live)}
    />
  ),
  useAgentCrashed: () => crash.crashed,
}));
vi.mock("./agent-result-panel", () => ({
  AgentRunOutputBody: (props: unknown) => {
    seen.run(props);
    return <div data-testid="run-output" />;
  },
}));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  storyTotals: async () => ({ stories: { "431": { totals: {}, prs: [{ number: 553 }] } } }),
}));
vi.mock("../hooks/use-cli-repo-path", () => ({ useCliRepoPath: () => "/repo" }));
// The resume state as a test sets it; the facts the body hands it are recorded.
const resume = vi.hoisted(() => ({
  value: null as import("../lib/agent-resume").AgentResume,
  facts: [] as { headless: boolean; running: string }[],
}));
vi.mock("../lib/agent-resume", async (orig) => ({
  ...(await orig<typeof import("../lib/agent-resume")>()),
  useAgentResume: (_key: string, facts: { headless: boolean; running: string }) => {
    resume.facts.push(facts);
    return resume.value;
  },
}));
// The sessions whose tab shows on a workspace strip; any other is in its tile.
const place = vi.hoisted(() => ({ onStrip: new Set<string>() }));
vi.mock("../lib/cli-workspace/store/terminal-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/cli-workspace/store/terminal-selectors")>()),
  useSessionTeamKey: (tabId: string) => (tabId ? "acme:default" : null),
  useSessionOnStrip: (tabId: string) => place.onStrip.has(tabId),
}));
const go = vi.hoisted(() => vi.fn(async (_handle: string) => true));
vi.mock("@/features/inbox/actions", async (orig) => ({
  ...(await orig<typeof import("@/features/inbox/actions")>()),
  goToSession: go,
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { useFirstNewLineReporter } from "../stores/held-output-store";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import {
  chooseAgentTileView,
  resetAgentTileViewsForTests,
  storeAgentTileView,
} from "../stores/agent-tile-view";
import { tileSizeClass } from "@/shared/tiling/size-class";
import { TileSizeClassContext } from "@/shared/tiling/use-tile-size-class";

import {
  resetNeedsYouSetForTests,
  setNeedsYouRowsForTests,
} from "@/features/weft/hooks/use-needs-you-set";
import { AgentTileBody, agentTileSession } from "./agent-tile-body";

const TEAM = "acme:default";
const DEV = "agent:acme:default/dev";
const HANDLE = "_worker/acme/default/dev";
const PLACE = { team: { org: "acme", team: "default" } };
const CONTEXT = { visible: true, reportLoading: () => {} };

const running = { handle: HANDLE, sessionId: "sid-dev", state: "running" } as SessionListRow;
const exited = { handle: HANDLE, sessionId: null, state: "exited" } as SessionListRow;

function seed(row: SessionListRow | null, projection: Partial<AgentSessionRow> | null = null) {
  useInboxSessionsStore.setState({ sessions: row ? [row] : [] });
  useAgentListProjectionStore.setState({
    sessions: projection ? [{ handle: HANDLE, alive: true, ...projection } as AgentSessionRow] : [],
  });
}

const body = (place: typeof PLACE = PLACE) =>
  render(<AgentTileBody tileKey={DEV} context={CONTEXT} place={place} />);

beforeEach(() => {
  resume.value = null;
  seen.terminal.mockClear();
  seen.run.mockClear();
  seen.interrupted.mockClear();
  seen.status = {};
  resetNeedsYouSetForTests();
  crash.crashed = false;
  resetAgentTileViewsForTests();
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { "sid-dev": "claude" },
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
});

describe("an agent tile's body", () => {
  it("over a running agent hosts its session's terminal with the chat over it, on the tile's view", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    body();
    expect(screen.getByTestId("terminal").dataset.chat).toBe("false");
    expect(seen.terminal).toHaveBeenLastCalledWith(
      expect.objectContaining({ teamKey: TEAM, tabId: "sid-dev" }),
    );
    act(() => chooseAgentTileView(DEV, "sid-dev", "chat", "keep"));
    expect(screen.getByTestId("terminal").dataset.chat).toBe("true");
    expect(screen.queryByTestId("run-output")).toBeNull();
  });

  it("over a session shown on a workspace strip says where it shows, with Go, never a blank pane", () => {
    seed(running);
    place.onStrip.add("sid-dev");
    try {
      body();
      expect(screen.queryByTestId("terminal")).toBeNull();
      expect(screen.getByText(/terminal shows in/)).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("agent-shown-elsewhere-go"));
      expect(go).toHaveBeenCalledWith(HANDLE);
    } finally {
      place.onStrip.clear();
    }
  });

  it("offers the first new line over its CLI, not under its chat", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    const report = renderHook(() => useFirstNewLineReporter("sid-dev", true));
    body();
    act(() => report.result.current!(vi.fn()));
    const pill = () => screen.queryByRole("button", { name: "Show first new line" });
    expect(pill()).not.toBeNull();
    act(() => chooseAgentTileView(DEV, "sid-dev", "chat", "keep"));
    expect(pill()).toBeNull();
  });

  it("mounts on its stored view: a reattached agent opens where its tile was left", () => {
    storeAgentTileView(DEV, "chat");
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    body();
    expect(screen.getByTestId("terminal").dataset.chat).toBe("true");
  });

  it("names its session, and says it is focused while its tile or the cell holding it is", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    body();
    const host = () => screen.getByTestId("terminal").parentElement!;
    expect(host().dataset.sessionId).toBe("sid-dev");
    expect(host().dataset.focused).toBeUndefined();
    act(() => useTileFocus.getState().focusTile(TEAM, DEV));
    expect(host().dataset.focused).toBe("true");
    act(() => {
      useTileCellTabs
        .getState()
        .update(TEAM, () => new Map([["c1", { keys: [DEV], active: DEV }]]));
      useTileFocus.getState().focusTile(TEAM, "c1");
    });
    expect(host().dataset.focused).toBe("true");
    act(() => useTileFocus.getState().focusTile(TEAM, "c2"));
    expect(host().dataset.focused).toBeUndefined();
  });

  it("in a slot area's workspace tree, is focused by that tree's focus, not the team's", () => {
    const own = `${TEAM}|w1`;
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: "w1", kind: "generic", cwd: "/w1", status: "ready" }] },
      workspaceTileLayout: {
        [own]: {
          kind: "split",
          axis: "row",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: DEV },
          ],
          sizes: [50, 50],
        },
      },
    } as never);
    try {
      seed(running, { sessionId: "sid-dev", kind: "interactive" });
      body();
      const host = () => screen.getByTestId("terminal").parentElement!;
      act(() => useTileFocus.getState().focusTile(TEAM, DEV));
      expect(host().dataset.focused).toBeUndefined();
      act(() => useTileFocus.getState().focusTile(own, DEV));
      expect(host().dataset.focused).toBe("true");
    } finally {
      useViewerStore.setState({ workspaceTileLayout: {} } as never);
    }
  });

  it("a session list or agents list update about another agent does not render its pane again", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    body();
    const renders = seen.terminal.mock.calls.length;
    const other = { handle: "_worker/acme/default/qa", sessionId: "sid-qa", state: "running" };
    act(() => {
      useInboxSessionsStore.setState({ sessions: [{ ...running }, other as SessionListRow] });
      useAgentListProjectionStore.setState({
        sessions: [
          { handle: HANDLE, alive: true, sessionId: "sid-dev", kind: "interactive" },
          { handle: other.handle, alive: true, sessionId: "sid-qa", kind: "interactive" },
        ] as AgentSessionRow[],
      });
    });
    expect(seen.terminal).toHaveBeenCalledTimes(renders);
  });

  it("over an exited agent shows its ended placeholder, and over an unknown one nothing", () => {
    seed(exited);
    const { unmount } = body();
    expect(screen.getByTestId("ended-agent-placeholder")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(seen.terminal).not.toHaveBeenCalled();
    unmount();
    seed(null);
    expect(body().container.textContent).toBe("");
    expect(seen.terminal).not.toHaveBeenCalled();
  });

  const storyAgent = { ...exited, story: "431" } as SessionListRow;
  const rosters: [string, Partial<{ rows: []; error: string }>][] = [
    ["while the worktree list loads", { rows: undefined, error: undefined }],
    ["after the worktree list failed", { rows: [], error: "roster down" }],
  ];
  it.each(rosters)("keeps Resume and claims nothing %s", async (_name, roster) => {
    useWorktreeRosterStore.setState({ rows: roster.rows ?? null, error: roster.error ?? null });
    seed(storyAgent);
    body();
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.queryByTestId("ended-agent-reason")).toBeNull();
  });

  it("names the merged PR once the loaded worktree list holds none for the story", async () => {
    useWorktreeRosterStore.setState({ rows: [], error: null });
    seed(storyAgent);
    body();
    await act(async () => {});
    expect(screen.getByTestId("ended-agent-reason").textContent).toBe(
      "Ended: the story merged in #553",
    );
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    useWorktreeRosterStore.setState({ rows: null, error: null });
  });

  it("never shows another team's agent: a tile placed in another team stays empty", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    body({ team: { org: "acme", team: "other" } });
    expect(seen.terminal).not.toHaveBeenCalled();
  });

  it("over a headless agent shows its run output, with no composer and no switch", () => {
    seed(running, {
      sessionId: "sid-dev",
      kind: "headless",
      provenance: { runId: "run-7", storyId: "S-7" } as AgentSessionRow["provenance"],
    });
    body();
    expect(screen.getByTestId("run-output")).toBeTruthy();
    expect(screen.queryByTestId("terminal")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(seen.run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teamKey: TEAM,
        run: { runId: "run-7", sessionId: "sid-dev", storyId: "S-7" },
      }),
    );
  });
});

describe("an agent tile coming back", () => {
  const mountBody = (reportLoading = vi.fn()) => ({
    reportLoading,
    view: render(
      <AgentTileBody tileKey={DEV} context={{ visible: true, reportLoading }} place={PLACE} />,
    ),
  });

  it("as the app starts: Reconnecting… over the host's skeleton, never nothing", () => {
    seed(null);
    useInboxSessionsStore.setState({ sessions: null });
    resume.value = "reconnecting";
    const { reportLoading } = mountBody();
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
    expect(reportLoading).toHaveBeenLastCalledWith(true);
  });

  it("as a workspace opens: Resuming over its pane, then the pane alone, loaded", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    resume.value = "resuming";
    const { reportLoading, view } = mountBody();
    expect(screen.getByRole("status")).toHaveTextContent("Resuming");
    expect(screen.getByTestId("terminal")).toBeInTheDocument();
    resume.value = null;
    view.rerender(
      <AgentTileBody tileKey={DEV} context={{ visible: true, reportLoading }} place={PLACE} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(reportLoading).toHaveBeenLastCalledWith(false);
  });

  it("a session list read with no row for it yet keeps its pane on the session it last showed", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    const { reportLoading, view } = mountBody();
    const pane = screen.getByTestId("terminal");
    // The list is read again as other agents start, and this agent's row is not in it yet.
    resume.value = "resuming";
    act(() => seed(null, { sessionId: "sid-dev", kind: "interactive" }));
    view.rerender(
      <AgentTileBody tileKey={DEV} context={{ visible: true, reportLoading }} place={PLACE} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Resuming");
    expect(screen.getByTestId("terminal")).toBe(pane);
    expect(seen.terminal).toHaveBeenLastCalledWith(expect.objectContaining({ tabId: "sid-dev" }));
    // The row is back: the same pane, loaded.
    resume.value = null;
    act(() => seed(running, { sessionId: "sid-dev", kind: "interactive" }));
    view.rerender(
      <AgentTileBody tileKey={DEV} context={{ visible: true, reportLoading }} place={PLACE} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("terminal")).toBe(pane);
  });

  it("an agent the session list never listed: a plain line naming it, not loading", () => {
    seed(null);
    resume.value = "missing";
    const { reportLoading } = mountBody();
    expect(screen.getByText("dev isn't running.")).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
    expect(reportLoading).toHaveBeenLastCalledWith(false);
  });

  it("hands the resume state the headless and running facts it reads itself", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive" });
    resume.facts.length = 0;
    mountBody();
    expect(resume.facts.at(-1)).toEqual({ headless: false, running: "sid-dev" });
    act(() => seed(running, { sessionId: "sid-dev", kind: "headless" }));
    expect(resume.facts.at(-1)).toEqual({ headless: true, running: "sid-dev" });
  });
});

describe("an agent tile's activity row and composer", () => {
  it("hands its chat one activity row for its own session, live only while the tile is focused", () => {
    seed(running, { sessionId: "sid-dev", kind: "interactive", displayName: "Dev" });
    body();
    const row = screen.getByTestId("activity");
    expect(screen.getAllByTestId("activity")).toHaveLength(1);
    expect(row.dataset).toMatchObject({ tile: DEV, session: "sid-dev", live: "false" });
    act(() => {
      screen
        .getByTestId("terminal")
        .parentElement!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(screen.getByTestId("activity").dataset.live).toBe("true");
    expect(screen.queryByTestId("agent-composer-closed")).toBeNull();
  });

  it("closes a crashed agent's composer, naming the way back", () => {
    crash.crashed = true;
    seed(running, { sessionId: "sid-dev", kind: "interactive", displayName: "Dev" });
    body();
    expect(screen.getByTestId("agent-composer-closed").textContent).toBe(
      "Dev crashed: Restart to continue",
    );
  });
});

describe("agentTileSession", () => {
  it("is the running session of an agent tile, by key or by its cell", () => {
    seed(running);
    expect(agentTileSession(DEV)).toBe("sid-dev");
    useTileCellTabs.getState().update(TEAM, () => new Map([["c1", { keys: [DEV], active: DEV }]]));
    expect(agentTileSession("c1")).toBe("sid-dev");
  });

  it("is null for an exited or an unknown agent, and for a shell tile", () => {
    seed(exited);
    expect(agentTileSession(DEV)).toBeNull();
    seed(null);
    expect(agentTileSession(DEV)).toBeNull();
    seed(running);
    expect(agentTileSession("term-1")).toBeNull();
  });
});

describe("an agent tile's states", () => {
  const LIVE = {
    sessionId: "sid-dev",
    kind: "interactive",
    hasAgent: true,
    agentRevision: "builtin/claude@13",
    detected: { cli: "claude" },
  } as Partial<AgentSessionRow>;
  const term = () => screen.getByTestId("terminal");
  const stop = () => screen.queryByRole("button", { name: "Interrupt, Esc" });
  /** Sets session `id`'s turn status and tells the tiles reading it. */
  const setTurn = (id: string, status: string) =>
    act(() => {
      seen.status = { ...seen.status, [id]: status };
      seen.subs.forEach((on) => on());
    });
  const waitOn = (rows: HubRow[]) => act(() => setNeedsYouRowsForTests(rows));
  const QUESTION = {
    id: "q",
    kind: "question",
    session: "sid-dev",
    question: "pins per window or per group?",
  };

  it("working: ■ Interrupt while a turn runs, and a click interrupts that agent once", () => {
    seed(running, LIVE);
    seen.status["sid-dev"] = "running";
    body();
    fireEvent.click(stop()!);
    expect(seen.interrupted).toHaveBeenCalledTimes(1);
    expect(seen.interrupted).toHaveBeenCalledWith(
      expect.objectContaining({ handle: HANDLE, sessionId: "sid-dev" }),
      "claude",
    );
  });

  it("idle, a remote agent, or one whose CLI has no interrupt key offers no Interrupt", () => {
    seed(running, LIVE);
    const { unmount } = body();
    expect(stop()).toBeNull();
    unmount();
    seen.status["sid-dev"] = "running";
    seed(running, LIVE);
    const local = body();
    // The same agent on this Mac with a turn running offers it, so the cases below can fail.
    expect(stop()).not.toBeNull();
    local.unmount();
    seed(running, { ...LIVE, machineId: "far-mac" });
    const remote = body();
    expect(stop()).toBeNull();
    remote.unmount();
    seed(running, { ...LIVE, agentRevision: null, detected: undefined });
    body();
    expect(stop()).toBeNull();
  });

  it("a headless agent offers no Interrupt and no Waiting line: it has no composer", () => {
    seed(running, { ...LIVE, kind: "headless" });
    seen.status["sid-dev"] = "running";
    body();
    waitOn([QUESTION]);
    expect(screen.queryByTestId("terminal")).toBeNull();
    expect(stop()).toBeNull();
  });

  it("waiting: Send in place of Interrupt, and no second Waiting line under the activity row; then back to working", () => {
    seed(running, LIVE);
    seen.status["sid-dev"] = "running";
    body();
    expect(stop()).not.toBeNull();
    waitOn([QUESTION]);
    expect(term().dataset.waiting).toBeUndefined();
    expect(term().parentElement!.dataset.waiting).toBe("true");
    expect(stop()).toBeNull();
    waitOn([]);
    expect(term().parentElement!.dataset.waiting).toBeUndefined();
    expect(stop()).not.toBeNull();
  });

  it("an item about another agent does not render its pane again", () => {
    seed(running, LIVE);
    body();
    const renders = seen.terminal.mock.calls.length;
    waitOn([{ id: "o", kind: "capped", session: "sid-qa" }]);
    waitOn([
      { id: "o", kind: "failed", session: "sid-qa" },
      { id: "p", kind: "merge", session: "sid-ux" },
    ]);
    expect(seen.terminal).toHaveBeenCalledTimes(renders);
  });

  it("per tile: the other agent's waiting or turn changes commit nothing in this tile, and its own commit only its own", () => {
    const QA = "agent:acme:default/qa";
    const QA_HANDLE = "_worker/acme/default/qa";
    useInboxSessionsStore.setState({
      sessions: [
        running,
        { handle: QA_HANDLE, sessionId: "sid-qa", state: "running" } as SessionListRow,
      ],
    });
    useAgentListProjectionStore.setState({
      sessions: [
        { handle: HANDLE, alive: true, ...LIVE } as AgentSessionRow,
        { handle: QA_HANDLE, alive: true, ...LIVE, sessionId: "sid-qa" } as AgentSessionRow,
      ],
    });
    useAgentStateStore.setState({
      processAgentBySession: { "sid-dev": "claude", "sid-qa": "claude" },
    });
    const commits = { dev: 0, qa: 0 };
    render(
      <>
        <Profiler id="tile:dev" onRender={() => (commits.dev += 1)}>
          <AgentTileBody tileKey={DEV} context={CONTEXT} place={PLACE} />
        </Profiler>
        <Profiler id="tile:qa" onRender={() => (commits.qa += 1)}>
          <AgentTileBody tileKey={QA} context={CONTEXT} place={PLACE} />
        </Profiler>
      </>,
    );
    const devNode = screen.getAllByTestId("terminal")[0];
    commits.dev = commits.qa = 0;
    waitOn([{ id: "q", kind: "question", session: "sid-qa", question: "which branch?" }]);
    expect(commits).toEqual({ dev: 0, qa: 1 });
    waitOn([]);
    commits.dev = commits.qa = 0;
    waitOn([QUESTION]);
    expect(commits).toEqual({ dev: 1, qa: 0 });
    waitOn([]);
    commits.dev = commits.qa = 0;
    setTurn("sid-qa", "running");
    expect(commits).toEqual({ dev: 0, qa: 1 });
    commits.dev = commits.qa = 0;
    setTurn("sid-dev", "thinking");
    expect(commits).toEqual({ dev: 1, qa: 0 });
    expect(screen.getAllByTestId("terminal")[0]).toBe(devNode);
  });

  describe("its forms by size", () => {
    const at = (width: number, height: number) =>
      render(
        <TileSizeClassContext.Provider value={tileSizeClass({ width, height })}>
          <AgentTileBody tileKey={DEV} context={CONTEXT} place={PLACE} />
        </TileSizeClassContext.Provider>,
      );
    const tree = (width: number, height: number) => (
      <TileSizeClassContext.Provider value={tileSizeClass({ width, height })}>
        <AgentTileBody tileKey={DEV} context={CONTEXT} place={PLACE} />
      </TileSizeClassContext.Provider>
    );

    it.each([
      [250, 600, undefined],
      [319, 600, undefined],
      [320, 600, undefined],
      [600, 359, "3"],
      [600, 360, undefined],
    ])("at %i × %i px its chat keeps %s of its newest messages", (width, height, kept) => {
      seed(running, LIVE);
      at(width, height);
      // Narrow, the agent keeps its whole chat; its Chat | CLI sits in the tile's one bar.
      expect(term().dataset.last).toBe(kept);
    });

    it("going full → short → narrow keeps the pane's node: no remount, only its chat's state", () => {
      seed(running, LIVE);
      const view = render(tree(600, 600));
      const node = term();
      view.rerender(tree(600, 359));
      expect(term()).toBe(node);
      expect(term().dataset.last).toBe("3");
      view.rerender(tree(250, 600));
      expect(term()).toBe(node);
      expect(term().dataset.last).toBeUndefined();
    });

    it("the short form's chat keeps the last three messages and its composer; a full tile keeps all", () => {
      seed(running, LIVE);
      const { unmount } = at(600, 359);
      expect(term().dataset.last).toBe("3");
      unmount();
      at(600, 360);
      expect(term().dataset.last).toBeUndefined();
    });
  });
});
