// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";

const unread = vi.hoisted(() => ({ n: 0, rooms: [] as (string | null)[] }));
const acts = vi.hoisted(() => ({ open: vi.fn(() => true) }));

vi.mock("@/features/workspace-chat/hooks/use-room-unread-for-you", () => ({
  useRoomUnreadForYou: (room: string | null) => {
    unread.rooms.push(room);
    return room ? unread.n : 0;
  },
}));
vi.mock("../lib/tile-key-actions", () => ({ openKeyInTiles: acts.open }));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import {
  useAgentInboxRailStore,
  type AgentInboxRailTarget,
} from "../stores/agent-inbox-rail-store";

import { partyMember, WorkspacePartyButton } from "./workspace-party-button";

const TEAM = "acme:delivery";
const ROOM = "story:431";

function row(over: Partial<SessionListRow>): SessionListRow {
  return {
    sessionId: "tab-lead",
    handle: "_worker/acme/delivery/story-431",
    displayName: "story lead",
    state: "idle",
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
    story: "431",
    chatWorkspaceId: ROOM,
    ...over,
  } as SessionListRow;
}

// The rail's own openGroup and close, without its running-agent check.
const rail = {
  openGroup: vi.fn((sessionId: string, opts?: { show?: boolean }) =>
    useAgentInboxRailStore.setState((s) => {
      const cur = s.bySession[sessionId];
      const next: AgentInboxRailTarget = {
        composeRequest: 0,
        ...cur,
        shown: true,
        groupRequest: (cur?.groupRequest ?? 0) + 1,
        groupOpens: opts?.show === true || cur?.shown !== true,
      };
      return { bySession: { ...s.bySession, [sessionId]: next } };
    }),
  ),
  close: vi.fn((sessionId: string) =>
    useAgentInboxRailStore.setState((s) => {
      const cur = s.bySession[sessionId];
      return {
        bySession: { ...s.bySession, [sessionId]: { composeRequest: 0, ...cur, shown: false } },
      };
    }),
  ),
};

const button = () => screen.getByRole("button", { name: /^Party chat/ });

async function renderButton() {
  render(<WorkspacePartyButton teamKey={TEAM} storyId="431" />);
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  unread.n = 0;
  unread.rooms = [];
  useInboxSessionsStore.setState({ sessions: [row({})] });
  useAgentInboxRailStore.setState({ bySession: {}, ...rail });
});

describe("partyMember", () => {
  it("prefers the live story lead's room", () => {
    const rows = [row({}), row({ sessionId: "tab-dev", handle: "dev", launchedBy: "tab-lead" })];
    expect(partyMember("431", rows)).toEqual({
      handle: "_worker/acme/delivery/story-431",
      sessionId: "tab-lead",
      room: ROOM,
    });
  });

  it("falls back to another live member with a room", () => {
    const rows = [
      row({ chatWorkspaceId: null }),
      row({ sessionId: "tab-dev", handle: "dev", launchedBy: "tab-lead" }),
    ];
    expect(partyMember("431", rows)?.sessionId).toBe("tab-dev");
  });

  it("is null without a live member holding a room", () => {
    expect(partyMember("431", [row({ chatWorkspaceId: null })])).toBeNull();
    expect(partyMember("431", [row({ state: "exited" })])).toBeNull();
    expect(partyMember("431", [row({ story: "418" })])).toBeNull();
    expect(partyMember("431", null)).toBeNull();
  });

  it("finds a named workspace's member by its room, not by a story", () => {
    const rows = [
      row({}),
      row({
        sessionId: "tab-pip",
        handle: "pip",
        story: undefined,
        chatWorkspaceId: "ws:bug-hunt",
      }),
    ];
    expect(partyMember("ws:bug-hunt", rows)).toEqual({
      handle: "pip",
      sessionId: "tab-pip",
      room: "ws:bug-hunt",
    });
    expect(partyMember("ws:other", rows)).toBeNull();
  });
});

describe("WorkspacePartyButton", () => {
  it("is hidden while the workspace has no room", async () => {
    useInboxSessionsStore.setState({ sessions: [row({ chatWorkspaceId: null })] });
    await renderButton();
    expect(screen.queryByTestId("workspace-header-party")).toBeNull();
  });

  it("reads Party with no badge at 0", async () => {
    await renderButton();
    expect(button().getAttribute("aria-label")).toBe("Party chat");
    expect(button().getAttribute("title")).toBe("Party chat");
    expect(button().textContent).toBe("Party");
    expect(screen.queryByTestId("workspace-header-party-badge")).toBeNull();
    expect(unread.rooms).toContain(ROOM);
  });

  it("badges the person's unread in the room", async () => {
    unread.n = 3;
    await renderButton();
    expect(button().getAttribute("aria-label")).toBe("Party chat, 3 unread");
    expect(screen.getByTestId("workspace-header-party-badge").textContent).toBe("3");
  });

  it("caps the badge at 99+", async () => {
    unread.n = 120;
    await renderButton();
    expect(button().getAttribute("aria-label")).toBe("Party chat, 120 unread");
    expect(screen.getByTestId("workspace-header-party-badge").textContent).toBe("99+");
  });

  it("opens the room in the member's chat, pressed while open, and closes to the CLI", async () => {
    await renderButton();
    expect(button().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button());
    expect(acts.open).toHaveBeenCalledWith(TEAM, "agent:acme:delivery/story-431");
    expect(rail.openGroup).toHaveBeenCalledWith("tab-lead", { show: true });
    expect(button().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button());
    expect(rail.close).toHaveBeenCalledWith("tab-lead");
    expect(button().getAttribute("aria-pressed")).toBe("false");
  });

  it("puts a chat that was already showing back on its own thread", async () => {
    useAgentInboxRailStore.setState({
      bySession: { "tab-lead": { shown: true, composeRequest: 0 } },
    });
    await renderButton();
    fireEvent.click(button());
    expect(button().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button());
    expect(rail.close).not.toHaveBeenCalled();
    expect(rail.openGroup).toHaveBeenLastCalledWith("tab-lead");
    expect(button().getAttribute("aria-pressed")).toBe("false");
  });

  it("is not pressed once something else asks the chat for its room", async () => {
    await renderButton();
    fireEvent.click(button());
    act(() => useAgentInboxRailStore.getState().openGroup("tab-lead"));
    expect(button().getAttribute("aria-pressed")).toBe("false");
  });
});
