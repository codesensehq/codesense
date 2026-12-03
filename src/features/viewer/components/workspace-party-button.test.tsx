// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";

const unread = vi.hoisted(() => ({ n: 0, rooms: [] as (string | null)[] }));
const acts = vi.hoisted(() => ({ open: vi.fn(() => true), held: new Set<string>() }));

vi.mock("@/features/workspace-chat/hooks/use-room-unread-for-you", () => ({
  useRoomUnreadForYou: (room: string | null) => {
    unread.rooms.push(room);
    return room ? unread.n : 0;
  },
}));
vi.mock("../lib/tile-key-actions", () => ({
  isKeyInTiles: (_team: string, key: string) => acts.held.has(key),
}));
vi.mock("../lib/open-party-tab", () => ({ openPartyTab: acts.open }));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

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

const button = () => screen.getByRole("button", { name: /^Party chat/ });

async function renderButton() {
  render(<WorkspacePartyButton teamKey={TEAM} storyId="431" room={ROOM} />);
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  unread.n = 0;
  unread.rooms = [];
  acts.held.clear();
  useInboxSessionsStore.setState({ sessions: [row({})] });
});

describe("partyMember", () => {
  it("prefers the live story lead, whatever room it is bound to", () => {
    const rows = [row({}), row({ sessionId: "tab-dev", handle: "dev", launchedBy: "tab-lead" })];
    expect(partyMember("431", rows)).toEqual({
      handle: "_worker/acme/delivery/story-431",
      sessionId: "tab-lead",
    });
    // A lead bound elsewhere (adopted into a named workspace) still puts the button up; the
    // room is the workspace's, never read from the member.
    expect(partyMember("431", [row({ chatWorkspaceId: "ws:bug-hunt" }), rows[1]])?.sessionId).toBe(
      "tab-lead",
    );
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
    expect(partyMember("ws:bug-hunt", rows)).toEqual({ handle: "pip", sessionId: "tab-pip" });
    expect(partyMember("ws:other", rows)).toBeNull();
  });

  it("finds a folder or context worktree workspace's member by its room", () => {
    // A story seat whose tab sits in the folder: its room is the folder's, not its story's.
    const rows = [row({ chatWorkspaceId: "generic:/wt/one" })];
    expect(partyMember("generic:/wt/one", rows)).toEqual({
      handle: "_worker/acme/delivery/story-431",
      sessionId: "tab-lead",
    });
    expect(partyMember("generic:/wt/two", rows)).toBeNull();
    expect(
      partyMember("generic:/wt/one", [
        row({ chatWorkspaceId: "generic:/wt/one", state: "exited" }),
      ]),
    ).toBeNull();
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

  it("keys the workspace's room, not the lead's, so a reopen finds the same history", async () => {
    // The lead was launched into another room (adopted into a named workspace).
    useInboxSessionsStore.setState({ sessions: [row({ chatWorkspaceId: "ws:bug-hunt" })] });
    await renderButton();
    fireEvent.click(button());
    expect(acts.open).toHaveBeenCalledWith(TEAM, `party:${ROOM}`);
    expect(unread.rooms).toContain(ROOM);
    expect(unread.rooms).not.toContain("ws:bug-hunt");
    // The lead changes: a new lead with its own binding, then the old lead exits.
    act(() => {
      useInboxSessionsStore.setState({
        sessions: [
          row({ state: "exited" }),
          row({ sessionId: "tab-lead-2", handle: "lead-2", chatWorkspaceId: "generic:/wt/one" }),
        ],
      });
    });
    fireEvent.click(button());
    expect(acts.open).toHaveBeenLastCalledWith(TEAM, `party:${ROOM}`);
    expect(unread.rooms).not.toContain("generic:/wt/one");
    // Every live member gone: the button goes, and the room's unread is no longer read.
    act(() => {
      useInboxSessionsStore.setState({ sessions: [row({ state: "exited" })] });
    });
    expect(screen.queryByTestId("workspace-header-party")).toBeNull();
    expect(unread.rooms.at(-1)).toBeNull();
  });

  it("opens the room as a Party tab, pressed while that tab is open", async () => {
    await renderButton();
    expect(button().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button());
    expect(acts.open).toHaveBeenCalledWith(TEAM, `party:${ROOM}`);
    act(() => {
      acts.held.add(`party:${ROOM}`);
      useTileCellTabs.setState({ byTeam: { ...useTileCellTabs.getState().byTeam } });
    });
    expect(button().getAttribute("aria-pressed")).toBe("true");
    // A second click focuses the open tab: the same open, never a second tab.
    fireEvent.click(button());
    expect(acts.open).toHaveBeenLastCalledWith(TEAM, `party:${ROOM}`);
    act(() => {
      acts.held.clear();
      useTileCellTabs.setState({ byTeam: { ...useTileCellTabs.getState().byTeam } });
    });
    expect(button().getAttribute("aria-pressed")).toBe("false");
  });
});
