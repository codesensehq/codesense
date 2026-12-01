// SPDX-License-Identifier: MIT
/**
 * An agent tile's chat overlay switches between the agent's own chat (Dev) and its workspace's
 * Party room in its head. Without the rooms prop the overlay is as it was: the room opens on
 * ⌘⌥G and closes on Back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { invoke } from "@tauri-apps/api/core";
import type { AgentSessionRow } from "@/tauri/commands";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import {
  openAgentInboxRail,
  useAgentInboxRailStore,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useInboxSessionsStore } from "../hooks/use-inbox-sessions";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("sonner", () => ({ toast: vi.fn() }));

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
// What the room is shown with: its read mark goes to the person only while it shows.
const humanView = vi.hoisted(() => vi.fn((..._args: unknown[]) => undefined));
vi.mock("@/features/workspace-chat/hooks/use-chat-human-view", () => ({
  useChatHumanView: humanView,
}));
const paneProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock("./group-chat", async (orig) => {
  const actual = await orig<typeof import("./group-chat")>();
  return {
    ...actual,
    GroupChatPane: (props: Parameters<typeof actual.GroupChatPane>[0]) => {
      paneProps.last = props;
      return actual.GroupChatPane(props);
    },
  };
});

import { ChatOverlay } from "./chat-overlay";
import { clearInboxDrafts } from "./inbox-view-context";

const TEAM = { org: "acme", team: "widgets" };
const LEAD = "BUG-142#lead";
const SESSION = "sess-login-lead";
const ROOM = "ws-1";

beforeEach(() => {
  clearInboxDrafts();
  paneProps.last = null;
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

function overlay(props: { rooms?: boolean; size?: { width: number; height: number } } = {}) {
  act(() => openAgentInboxRail(SESSION));
  return render(
    <ChatOverlay
      tabId="tab-1"
      sessionId={SESSION}
      teamKey="acme:widgets"
      composeRequest={0}
      size={props.size ?? { width: 600, height: 700 }}
      rooms={props.rooms}
    />,
  );
}
const roomPane = () => document.querySelector(".ibx-group-pane");
const dev = () => screen.getByRole("radio", { name: "Dev" });
const party = () => screen.getByRole("radio", { name: "Party" });
const loaded = () => screen.findByTestId("chat-overlay-empty");

describe("the chat overlay's Dev | Party rooms", () => {
  it("without rooms, has no room switch: ⌘⌥G flips to the room and Back leaves it, as before", async () => {
    overlay();
    await loaded();
    expect(screen.queryByRole("radiogroup", { name: "Room" })).toBeNull();
    act(() => useAgentInboxRailStore.getState().openGroup(SESSION));
    await waitFor(() => expect(roomPane()).not.toBeNull());
    expect(paneProps.last?.team).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Back to the inbox" }));
    await waitFor(() => expect(roomPane()).toBeNull());
  });

  it("switches between the agent's chat and its workspace's Party room, shown with the agent's team", async () => {
    overlay({ rooms: true });
    await loaded();
    expect(screen.getByRole("radiogroup", { name: "Room" })).toBeTruthy();
    expect(dev().getAttribute("aria-checked")).toBe("true");
    expect(roomPane()).toBeNull();
    fireEvent.click(party());
    await waitFor(() => expect(roomPane()).not.toBeNull());
    expect(party().getAttribute("aria-checked")).toBe("true");
    // The switch is the way back: the room has no Back of its own here.
    expect(screen.queryByRole("button", { name: "Back to the inbox" })).toBeNull();
    expect(paneProps.last).toMatchObject({ team: TEAM, visible: true, human: true });
    fireEvent.click(dev());
    await waitFor(() => expect(roomPane()).toBeNull());
    expect(dev().getAttribute("aria-checked")).toBe("true");
  });

  it("opening Party reads the room as the person while it shows, which clears its badge", async () => {
    overlay({ rooms: true });
    await loaded();
    expect(humanView).not.toHaveBeenCalled();
    fireEvent.click(party());
    await waitFor(() => expect(roomPane()).not.toBeNull());
    expect(humanView).toHaveBeenLastCalledWith(ROOM, expect.anything(), expect.anything(), true);
  });

  it("keeps ⌘⌥G and Escape: the request opens Party, Escape goes back to Dev", async () => {
    overlay({ rooms: true });
    await loaded();
    act(() => useAgentInboxRailStore.getState().openGroup(SESSION));
    await waitFor(() => expect(party().getAttribute("aria-checked")).toBe("true"));
    fireEvent.keyDown(roomPane()!, { key: "Escape" });
    await waitFor(() => expect(dev().getAttribute("aria-checked")).toBe("true"));
    expect(roomPane()).toBeNull();
  });

  it("arrow keys move between the rooms", async () => {
    overlay({ rooms: true });
    await loaded();
    dev().focus();
    fireEvent.keyDown(dev(), { key: "ArrowRight" });
    await waitFor(() => expect(roomPane()).not.toBeNull());
    expect(document.activeElement).toBe(party());
    fireEvent.keyDown(party(), { key: "ArrowLeft" });
    await waitFor(() => expect(roomPane()).toBeNull());
    expect(document.activeElement).toBe(dev());
  });

  it("has no room switch for a session in no workspace's chat", async () => {
    useAgentListProjectionStore.setState((s) => ({
      sessions: s.sessions!.map((r) => ({ ...r, chatWorkspaceId: null })),
    }));
    api.loadInboxSessions.mockResolvedValue([{ handle: LEAD, state: "running", team: TEAM }]);
    overlay({ rooms: true });
    await loaded();
    expect(screen.queryByRole("radiogroup", { name: "Room" })).toBeNull();
  });

  it("at 250 × 250, both rooms are reachable and each keeps its composer", async () => {
    overlay({ rooms: true, size: { width: 250, height: 250 } });
    await loaded();
    expect(screen.getByTestId("chat-overlay").getAttribute("data-width")).toBe("XS");
    expect(dev().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(party());
    await waitFor(() => expect(roomPane()).not.toBeNull());
    expect(roomPane()!.querySelector("textarea")).not.toBeNull();
    fireEvent.click(dev());
    await waitFor(() => expect(roomPane()).toBeNull());
    expect(document.querySelector(".ibx-comp textarea")).not.toBeNull();
  });
});
