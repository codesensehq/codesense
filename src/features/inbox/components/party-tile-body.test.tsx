// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { SessionListRow } from "@/tauri/commands";

const seen = vi.hoisted(() => ({ rooms: [] as string[], viewed: [] as [string, boolean][] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@/features/workspace-chat/hooks/use-workspace-chat", () => ({
  useWorkspaceChat: (room: string) => {
    seen.rooms.push(room);
    return { messages: [], headId: 0, loading: false, error: null, archived: false };
  },
}));
// Shown, the room is marked viewed: that is what clears its count everywhere.
vi.mock("@/features/workspace-chat/hooks/use-chat-human-view", () => ({
  useChatHumanView: (room: string, _chat: unknown, _root: unknown, visible: boolean) => {
    seen.viewed.push([room, visible]);
    return null;
  },
}));
const row = (over: Partial<SessionListRow>): SessionListRow =>
  ({
    sessionId: "tab-1",
    handle: "scout",
    displayName: "Scout",
    state: "idle",
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
    chatWorkspaceId: "story:DEMO-63",
    ...over,
  }) as SessionListRow;
vi.mock("../hooks/use-inbox-sessions", () => ({
  useInboxSessions: () => [
    row({}),
    row({ sessionId: "tab-2", handle: "quill", displayName: "Quill" }),
    row({ sessionId: "tab-3", handle: "other", displayName: "Other", chatWorkspaceId: "story:X" }),
  ],
}));

import { PartyTileBody } from "./party-tile-body";

describe("PartyTileBody", () => {
  it("renders the workspace's room, its members and you, outside the chat overlay", () => {
    render(
      <TooltipProvider>
        <PartyTileBody tileKey="party:story:DEMO-63" context={{ visible: true }} />
      </TooltipProvider>,
    );
    expect(seen.rooms).toContain("story:DEMO-63");
    expect(screen.getByText(/'s Party chat$/)).toBeTruthy();
    expect(
      screen.getByText("Scout, Quill and you. Post to everyone; @mention an agent to wake it."),
    ).toBeTruthy();
    expect(screen.getByText("A room nobody has posted in yet")).toBeTruthy();
    expect(screen.getByPlaceholderText("Message everyone…")).toBeTruthy();
    expect(seen.viewed).toContainEqual(["story:DEMO-63", true]);
  });

  it("renders nothing for a key that names no room", () => {
    const { container } = render(
      <PartyTileBody tileKey="notes:scratch" context={{ visible: true }} />,
    );
    expect(container.textContent).toBe("");
  });
});
