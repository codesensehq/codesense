// SPDX-License-Identifier: MIT
/**
 * The workspace header's Party button: the workspace's room, with the person's unread there as a
 * violet square on the icon's corner. It shows once an agent joins the room: a live member of the
 * story holding a room, the story lead first.
 *
 * A click shows that member's tile and opens the room in its chat, which marks the room read
 * everywhere. It is pressed while that open stands; a click then puts the chat back where it was:
 * on the agent's own thread when the chat was showing before, else closed to the CLI.
 */
import { Users } from "lucide-react";
import { memo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { countLabel } from "@/features/inbox/lib/count-label";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useRoomUnreadForYou } from "@/features/workspace-chat/hooks/use-room-unread-for-you";
import type { SessionListRow } from "@/tauri/commands";
import "@/features/inbox/inbox.css";

import { agentKeyOfHandle } from "../lib/session-of-agent-key";
import { ENDED, storyLead } from "../lib/story-workspace";
import { openKeyInTiles } from "../lib/tile-key-actions";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";

export interface PartyMember {
  handle: string;
  sessionId: string;
  room: string;
}

/** The live member whose room is the workspace's: the story lead when it holds one, else the
 *  first other live session on the story that does; null while none does. A named workspace
 *  (`ws:<slug>`) has no story: its member is the first live session in its room. */
export function partyMember(
  storyId: string,
  rows: readonly SessionListRow[] | null,
): PartyMember | null {
  const holds = (r: SessionListRow | null | undefined): r is SessionListRow =>
    !!r && !!r.sessionId && !!r.chatWorkspaceId && !ENDED.has(r.state);
  if (storyId.startsWith("ws:")) {
    const inRoom = (rows ?? []).find((r) => r.chatWorkspaceId === storyId && holds(r));
    return inRoom ? { handle: inRoom.handle, sessionId: inRoom.sessionId!, room: storyId } : null;
  }
  const lead = storyLead(storyId, rows);
  const row = holds(lead) ? lead : (rows ?? []).find((r) => r.story === storyId && holds(r));
  return row ? { handle: row.handle, sessionId: row.sessionId!, room: row.chatWorkspaceId! } : null;
}

/** The open this button made: whose chat, the rail request it was, and whether the chat was
 *  already showing then. */
interface PartyOpen {
  sessionId: string;
  request: number;
  wasShown: boolean;
}

export const WorkspacePartyButton = memo(function WorkspacePartyButton({
  teamKey,
  storyId,
}: {
  teamKey: string;
  storyId: string;
}) {
  const member = useInboxSessionsStore(useShallow((s) => partyMember(storyId, s.sessions)));
  const unread = useRoomUnreadForYou(member?.room ?? null);
  const [opened, setOpened] = useState<PartyOpen | null>(null);
  // Pressed while the chat shows the room this button asked for; any later ask ends it.
  const pressed = useAgentInboxRailStore((s) => {
    const target = opened && s.bySession[opened.sessionId];
    return (
      !!target &&
      target.shown &&
      target.groupOpens === true &&
      target.groupRequest === opened.request
    );
  });
  if (!member) return null;
  const toggle = () => {
    const rail = useAgentInboxRailStore.getState();
    if (pressed && opened) {
      // Asked again while the chat covers the tab, the rail flips back to the agent's thread.
      if (opened.wasShown) rail.openGroup(opened.sessionId);
      else rail.close(opened.sessionId);
      setOpened(null);
      return;
    }
    const key = agentKeyOfHandle(member.handle);
    if (key) openKeyInTiles(teamKey, key);
    const wasShown = rail.bySession[member.sessionId]?.shown === true;
    rail.openGroup(member.sessionId, { show: true });
    const request = useAgentInboxRailStore.getState().bySession[member.sessionId]?.groupRequest;
    setOpened(request === undefined ? null : { sessionId: member.sessionId, request, wasShown });
  };
  return (
    <button
      type="button"
      data-testid="workspace-header-party"
      aria-pressed={pressed}
      aria-label={unread > 0 ? `Party chat, ${unread} unread` : "Party chat"}
      title="Party chat"
      className="flex shrink-0 items-center gap-1 rounded px-1.5 hover:bg-muted aria-pressed:bg-muted"
      onClick={toggle}
    >
      <span className="relative flex">
        <Users className="size-3.5" style={{ color: "var(--theme-chat-party-bg)" }} aria-hidden />
        {unread > 0 && (
          <span
            className="ibx-sw-party absolute -right-2.5 -top-2"
            data-testid="workspace-header-party-badge"
            aria-hidden
          >
            {countLabel(unread)}
          </span>
        )}
      </span>
      <span>Party</span>
    </button>
  );
});
