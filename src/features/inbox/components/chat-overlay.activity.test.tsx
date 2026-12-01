// SPDX-License-Identifier: MIT
/**
 * The chat overlay's activity row (an agent tile's): above the composer, it takes the place of
 * the head's status word and the CLI's Input needed line, and a closed composer stands in the
 * composer's place. Without it the overlay is as it was.
 */
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@/test-utils";
import { invoke } from "@tauri-apps/api/core";
import type { AgentSessionRow } from "@/tauri/commands";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import {
  openAgentInboxRail,
  useAgentInboxRailStore,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useInboxProjectionStore } from "../hooks/use-inbox-projection";
import { useInboxSessionsStore } from "../hooks/use-inbox-sessions";
import type { InboxCounts } from "../projection";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("sonner", () => ({ toast: vi.fn() }));
const needs = vi.hoisted(() => ({ kind: null as "permission" | null }));
vi.mock("@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors", async (orig) => ({
  ...(await orig<
    typeof import("@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors")
  >()),
  useCliNeedsYou: () => needs.kind,
}));

const showAgentCli = vi.hoisted(() => vi.fn());
vi.mock("@/features/viewer/stores/agent-inbox-rail-store", async (orig) => ({
  ...(await orig<typeof import("@/features/viewer/stores/agent-inbox-rail-store")>()),
  showAgentCli,
}));

const api = vi.hoisted(() => ({
  loadSessionInbox: vi.fn(),
  loadThreadInbox: vi.fn(),
  loadInboxSessions: vi.fn(),
}));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), ...api }));

vi.mock("@/features/workspace-chat/hooks/use-workspace-chat", () => ({
  useWorkspaceChat: () => ({
    messages: [],
    headId: 0,
    loading: false,
    error: null,
    archived: false,
    reload: async () => {},
  }),
}));
vi.mock("@/features/workspace-chat/hooks/use-chat-human-view", () => ({
  useChatHumanView: () => null,
}));

import { ChatOverlay } from "./chat-overlay";
import { clearInboxDrafts } from "./inbox-view-context";

const TEAM = { org: "acme", team: "widgets" };
const LEAD = "BUG-142#lead";
const SESSION = "sess-login-lead";
const ROOM = "ws-1";

beforeEach(() => {
  clearInboxDrafts();
  needs.kind = "permission";
  vi.clearAllMocks();
  useAgentInboxRailStore.setState({ bySession: {} });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { [SESSION]: "claude" },
  });
  useAgentListProjectionStore.setState({
    sessions: [
      {
        handle: LEAD,
        sessionId: SESSION,
        kind: "claude",
        alive: true,
        displayName: "Login timeout lead",
        agentRevision: "builtin/claude@13",
        story: "BUG-142",
        role: "story lead",
        chatWorkspaceId: ROOM,
        effectiveStatus: "running",
        groupUnread: 0,
        groupReadId: 0,
      } as AgentSessionRow,
    ],
  });
  // The room's one live session names its team, so the room has one and offers GIFs.
  useInboxSessionsStore.setState({ sessions: null });
  api.loadInboxSessions.mockResolvedValue([
    { handle: LEAD, chatWorkspaceId: ROOM, state: "running", team: TEAM },
  ]);
  api.loadSessionInbox.mockResolvedValue({
    dto: { handle: LEAD, roles: [], messages: [] },
    source: "live",
  });
  api.loadThreadInbox.mockImplementation(() => api.loadSessionInbox());
  vi.mocked(invoke).mockResolvedValue(undefined);
});

function overlay(props: { activity?: React.ReactNode; composerClosed?: React.ReactNode } = {}) {
  act(() => openAgentInboxRail(SESSION));
  return render(
    <ChatOverlay
      tabId="tab-1"
      sessionId={SESSION}
      teamKey="acme:widgets"
      composeRequest={0}
      size={{ width: 600, height: 700 }}
      {...props}
    />,
  );
}
const loaded = () => screen.findByTestId("chat-overlay-empty");
const headNow = () => document.querySelector(".ibx-ov-head .ibx-ov-now");
const composer = () => document.querySelector(".ibx-ov-chat .ibx-comp");
const ROW = <div data-testid="activity">Input needed</div>;

describe("the chat overlay's activity row", () => {
  it("without one, keeps the head's status word and the CLI's Input needed line, as before", async () => {
    overlay();
    await loaded();
    expect(headNow()?.textContent).toBeTruthy();
    expect(screen.getByTestId("chat-overlay-needs")).toBeTruthy();
    expect(screen.queryByTestId("activity")).toBeNull();
    expect(composer()).not.toBeNull();
  });

  it("with one, shows it above the composer as the one state line: no head word, no needs line", async () => {
    overlay({ activity: ROW });
    await loaded();
    expect(screen.getAllByTestId("activity")).toHaveLength(1);
    expect(headNow()).toBeNull();
    expect(screen.queryByTestId("chat-overlay-needs")).toBeNull();
    const row = screen.getByTestId("activity");
    expect(
      row.compareDocumentPosition(composer()!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("puts what stands in the composer's place there, with no composer", async () => {
    overlay({ activity: ROW, composerClosed: <div data-testid="closed">Dev crashed</div> });
    await loaded();
    expect(screen.getByTestId("closed")).toBeTruthy();
    expect(composer()).toBeNull();
    expect(document.querySelector(".ibx-ov-chat textarea")).toBeNull();
  });
});

describe("the chat overlay in an agent tile", () => {
  // Another agent's row, and a fresh copy of this one's, as every roster update brings.
  const OTHER = { handle: "ops#dev", sessionId: "sess-other", effectiveStatus: "running" };
  const rebuilt = <T,>(rows: readonly T[] | null) => (rows ?? []).map((r) => ({ ...r }));

  it("reads its own row of the agent roster: another agent's change there commits nothing", async () => {
    let commits = 0;
    act(() => openAgentInboxRail(SESSION));
    render(
      <Profiler id="chat" onRender={() => void commits++}>
        <ChatOverlay
          tabId="tab-1"
          sessionId={SESSION}
          teamKey="acme:widgets"
          composeRequest={0}
          size={{ width: 600, height: 700 }}
          activity={ROW}
        />
      </Profiler>,
    );
    await loaded();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    commits = 0;
    act(() =>
      useAgentListProjectionStore.setState((s) => ({
        sessions: [...rebuilt(s.sessions), OTHER as AgentSessionRow],
      })),
    );
    expect(commits).toBe(0);

    act(() =>
      useAgentListProjectionStore.setState((s) => ({
        sessions: rebuilt(s.sessions).map((r) =>
          r.sessionId === SESSION ? { ...r, displayName: "Renamed lead" } : r,
        ),
      })),
    );
    expect(commits).toBeGreaterThan(0);
  });

  it("reads its own inbox counts: another agent's unread change commits nothing", async () => {
    // The team's counts row, with this session's and another's unread, as the hub sends it.
    const counts = (other: number, mine: number): InboxCounts[] => [
      {
        rowType: "counts",
        team: TEAM,
        humanUnread: 0,
        recipients: {},
        needsYouBySender: {},
        sessions: {
          [LEAD]: { groupUnread: mine, groupReadId: 0 },
          [OTHER.handle]: { groupUnread: other, groupReadId: 0 },
        },
      } as unknown as InboxCounts,
    ];
    act(() => useInboxProjectionStore.setState({ counts: counts(0, 0) }));
    let commits = 0;
    act(() => openAgentInboxRail(SESSION));
    render(
      <Profiler id="chat" onRender={() => void commits++}>
        <ChatOverlay
          tabId="tab-1"
          sessionId={SESSION}
          teamKey="acme:widgets"
          composeRequest={0}
          size={{ width: 600, height: 700 }}
          activity={ROW}
        />
      </Profiler>,
    );
    await loaded();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    commits = 0;
    act(() => useInboxProjectionStore.setState({ counts: counts(3, 0) }));
    act(() => useInboxProjectionStore.setState({ counts: counts(4, 0) }));
    expect(commits).toBe(0);

    act(() => useInboxProjectionStore.setState({ counts: counts(4, 2) }));
    expect(commits).toBeGreaterThan(0);
  });
});
