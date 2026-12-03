// SPDX-License-Identifier: MIT
/**
 * The workspace header's Party button: the workspace's room, with the person's unread there as a
 * violet square on the icon's corner. It shows once an agent joins the room: a live member of the
 * story holding a room, the story lead first, or in any other workspace a live session whose room
 * is the workspace's (`chatIdForWorkspace`).
 *
 * A click opens the room as a Party tab in the focused tile, or selects the one already open, and
 * focuses its composer: never a second, and when every tile is full it splits off right
 * (`openPartyTab`). Shown, the tab marks the room read everywhere. The button is pressed while the tab is
 * open, and the tab's × closes it.
 */
import { Users } from "lucide-react";
import { memo } from "react";
import { useShallow } from "zustand/react/shallow";

import { countLabel } from "@/features/inbox/lib/count-label";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useRoomUnreadForYou } from "@/features/workspace-chat/hooks/use-room-unread-for-you";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
import type { SessionListRow } from "@/tauri/commands";
import "@/features/inbox/inbox.css";

import { ENDED, storyLead } from "../lib/story-workspace";
import { openPartyTab } from "../lib/open-party-tab";
import { isKeyInTiles } from "../lib/tile-key-actions";

export interface PartyMember {
  handle: string;
  sessionId: string;
  room: string;
}

/** A workspace's room id, as `chatIdForWorkspace` names it for a workspace with no story: a
 *  named workspace's (`ws:<slug>`), a folder's (`generic:<path>`) or a remote one's. */
const ROOM_ID = /^(?:ws|generic|remote):./;

/** The live member whose room is the workspace's: the story lead when it holds one, else the
 *  first other live session on the story that does; null while none does. `storyId` is a story's
 *  id, or the room of a workspace with no story (a named, folder or context worktree workspace):
 *  its member is the first live session in that room. */
export function partyMember(
  storyId: string,
  rows: readonly SessionListRow[] | null,
): PartyMember | null {
  const holds = (r: SessionListRow | null | undefined): r is SessionListRow =>
    !!r && !!r.sessionId && !!r.chatWorkspaceId && !ENDED.has(r.state);
  if (ROOM_ID.test(storyId)) {
    const inRoom = (rows ?? []).find((r) => r.chatWorkspaceId === storyId && holds(r));
    return inRoom ? { handle: inRoom.handle, sessionId: inRoom.sessionId!, room: storyId } : null;
  }
  const lead = storyLead(storyId, rows);
  const row = holds(lead) ? lead : (rows ?? []).find((r) => r.story === storyId && holds(r));
  return row ? { handle: row.handle, sessionId: row.sessionId!, room: row.chatWorkspaceId! } : null;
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
  const key = member ? tileKeyOf({ kind: "party", room: member.room }) : null;
  // Pressed while the room's tab is open in a tile; the tab's × closes it.
  const pressed = useTileCellTabs(() => !!key && isKeyInTiles(teamKey, key));
  if (!member || !key) return null;
  return (
    <button
      type="button"
      data-testid="workspace-header-party"
      aria-pressed={pressed}
      aria-label={unread > 0 ? `Party chat, ${unread} unread` : "Party chat"}
      title="Party chat"
      className="flex shrink-0 items-center gap-1 rounded px-1.5 hover:bg-muted aria-pressed:bg-muted"
      onClick={() => openPartyTab(teamKey, key)}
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
