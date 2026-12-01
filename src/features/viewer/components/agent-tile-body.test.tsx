// SPDX-License-Identifier: MIT
/**
 * An agent tab's tile body: over a running agent, its chat over the parked terminal through the
 * terminal tab body, showing the tile's view; over an exited or unknown agent, nothing; over a
 * headless agent, its run output with no composer and no switch. `agentTileSession` gives the
 * permission card the tile's running session.
 */
import { act, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionRow, SessionListRow } from "@/tauri/commands";

const seen = vi.hoisted(() => ({
  terminal: vi.fn((_props: unknown) => null),
  run: vi.fn((_props: unknown) => null),
}));
vi.mock("./workspace-terminal-panels", async () => {
  const { memo, useContext } = await import("react");
  const { ChatOverlayExtrasContext } =
    await import("@/features/inbox/components/chat-overlay-extras");
  return {
    // Memoized as the real one is, so a render it is asked for counts. It shows what the tile
    // hands its chat, as the chat overlay under it would.
    TerminalTabBody: memo((props: { tabId: string; chatShown?: boolean }) => {
      seen.terminal(props);
      const extras = useContext(ChatOverlayExtrasContext);
      return (
        <div data-testid="terminal" data-chat={String(props.chatShown)}>
          {extras?.activity}
          {extras?.composerClosed}
        </div>
      );
    }),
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
vi.mock("../lib/cli-workspace/store/terminal-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/cli-workspace/store/terminal-selectors")>()),
  useSessionTeamKey: (tabId: string) => (tabId ? "acme:default" : null),
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { useFirstNewLineReporter } from "../stores/held-output-store";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import {
  chooseAgentTileView,
  resetAgentTileViewsForTests,
  storeAgentTileView,
} from "../stores/agent-tile-view";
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
  seen.terminal.mockClear();
  seen.run.mockClear();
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
