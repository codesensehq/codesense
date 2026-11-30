// SPDX-License-Identifier: MIT
/**
 * Escape on the GIF picker and stage inside the real chat overlay's room: it goes back to the
 * message and stops there, so the overlay neither flips to the CLI nor closes the room.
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
import type { GifAdapter } from "@/features/workspace-chat/lib/gif-act";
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
vi.mock("@/features/workspace-chat/hooks/use-chat-human-view", () => ({
  useChatHumanView: () => null,
}));

const still = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const adapter: GifAdapter = {
  act: async (verb: string) => {
    if (verb === "gifProvider") return { status: "ok", provider: "giphy" };
    if (verb === "gifSearch")
      return {
        status: "ok",
        provider: "giphy",
        candidates: [
          {
            id: "g1",
            title: "Ship it",
            url: "https://media.giphy.com/g1.gif",
            previewData: still,
            width: 4,
            height: 3,
          },
        ],
      };
    return { status: "ok" };
  },
  uiState: () => ({ consent: { giphy: true } }),
  openSettings: () => {},
};
// The overlay's room takes the composer's default adapter: the fake stands in for it.
vi.mock("@/features/workspace-chat/lib/gif-act", async (orig) => ({
  ...(await orig<typeof import("@/features/workspace-chat/lib/gif-act")>()),
  nativeGifAdapter: () => adapter,
}));

import { ChatOverlay } from "./chat-overlay";
import { clearInboxDrafts } from "./inbox-view-context";

const TEAM = { org: "acme", team: "widgets" };
const LEAD = "BUG-142#lead";
const SESSION = "sess-login-lead";
const ROOM = "ws-1";

beforeEach(() => {
  clearInboxDrafts();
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

async function openRoom() {
  act(() => openAgentInboxRail(SESSION));
  render(
    <ChatOverlay
      tabId="tab-1"
      sessionId={SESSION}
      teamKey="acme:widgets"
      composeRequest={0}
      size={{ width: 600, height: 700 }}
    />,
  );
  act(() => useAgentInboxRailStore.getState().openGroup(SESSION));
  await screen.findByTestId("workspace-chat-gif");
}
const room = () => document.querySelector(".wc");
const textarea = () => screen.getByLabelText("Compose message");
const picker = () => document.querySelector<HTMLElement>(".cs-gif.gp")!;
const searchInput = () => picker().querySelector<HTMLInputElement>(".gp-input")!;

async function stage() {
  fireEvent.click(screen.getByTestId("workspace-chat-gif"));
  await waitFor(() => expect(document.activeElement).toBe(searchInput()));
  act(() => {
    searchInput().value = "ship";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(() => expect(picker().querySelector(".gp-cell")).not.toBeNull());
  fireEvent.click(picker().querySelector(".gp-cell")!);
  await waitFor(() => expect(document.querySelector(".gs-thumb")).not.toBeNull());
}

/** Neither the CLI flip nor the room's close ran: the room is still shown, with its composer. */
function overlayUntouched() {
  expect(showAgentCli).not.toHaveBeenCalled();
  expect(room()).not.toBeNull();
  expect(screen.getByTestId("workspace-chat-gif")).toBeInTheDocument();
}

describe("Escape on the GIF picker and stage in the chat overlay", () => {
  it("on the picker's search, closes the picker, returns to the message and stops there", async () => {
    await openRoom();
    fireEvent.click(screen.getByTestId("workspace-chat-gif"));
    await waitFor(() => expect(document.activeElement).toBe(searchInput()));
    fireEvent.keyDown(searchInput(), { key: "Escape" });
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(textarea());
    overlayUntouched();
  });

  it.each([".gs-thumb", ".gs-x"])(
    "on the stage's %s, returns to the message, keeps the GIF and stops there",
    async (sel) => {
      await openRoom();
      await stage();
      const control = document.querySelector<HTMLElement>(sel)!;
      control.focus();
      fireEvent.keyDown(control, { key: "Escape" });
      expect(document.activeElement).toBe(textarea());
      expect(document.querySelector(".gs-thumb")).not.toBeNull();
      overlayUntouched();
    },
  );
});
