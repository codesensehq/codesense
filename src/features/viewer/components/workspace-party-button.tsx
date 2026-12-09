// SPDX-License-Identifier: MIT
/**
 * The title bar's Party button (`ActiveWorkspacePartyButton`): the active workspace's room (`chatIdForWorkspace`: `story:<id>`
 * for a story workspace), with the person's unread there as a violet square on the icon's corner.
 * It always shows with the room. Once an agent joins (a live member of the story holding a room,
 * the story lead first, or in any other workspace a live session whose room is the workspace's) it
 * opens the room; before that it is dimmed and its tooltip says why. The member only decides
 * whether it is live; the room, and so the Party tab's key and its history, is always the
 * workspace's own, so a lead that changes, exits or is rebound between a close and a reopen never
 * opens a different, empty room.
 *
 * A click opens the room as a Party tab in the focused tile, or selects the one already open, and
 * focuses its composer: never a second, and when every tile is full it splits off right
 * (`openPartyTab`). Shown, the tab marks the room read everywhere. The button is pressed while the tab is
 * open, and the tab's × closes it.
 */
import { PartyPopper } from "lucide-react";
import { memo } from "react";

import { countLabel } from "@/features/inbox/lib/count-label";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useRoomUnreadForYou } from "@/features/workspace-chat/hooks/use-room-unread-for-you";
import { chatIdForWorkspace } from "@/features/workspace-chat/lib/workspace-chat-id";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import type { Workspace } from "@/shared/stores/viewer-store";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
import "@/features/inbox/inbox.css";

import { openPartyTab } from "../lib/open-party-tab";
import { partyMember, partyReason } from "../lib/party-member";
import { isKeyInTiles } from "../lib/tile-key-actions";

/** `storyId` finds the member (`partyMember`); `room` is the workspace's room
 *  (`chatIdForWorkspace`), the one the Party tab opens and reads. */
export const WorkspacePartyButton = memo(function WorkspacePartyButton({
  teamKey,
  storyId,
  room,
}: {
  teamKey: string;
  storyId: string;
  room: string;
}) {
  const shown = useInboxSessionsStore((s) => partyMember(storyId, s.sessions) !== null);
  const unread = useRoomUnreadForYou(shown ? room : null);
  const key = tileKeyOf({ kind: "party", room });
  // Pressed while the room's tab is open in a tile; the tab's × closes it.
  const pressed = useTileCellTabs(() => shown && isKeyInTiles(teamKey, key));
  // Before any agent joins the button stays, dimmed, and its tooltip says why.
  const reason = shown ? null : partyReason({ kind: "no-member" });
  return (
    <button
      type="button"
      data-testid="workspace-header-party"
      aria-pressed={pressed}
      aria-disabled={reason ? "true" : undefined}
      aria-label={unread > 0 ? `Party chat, ${unread} unread` : "Party chat"}
      title={reason ?? "Party chat"}
      className={`flex shrink-0 items-center gap-1 rounded px-1.5 hover:bg-muted aria-pressed:bg-muted ${reason ? "opacity-50" : ""}`}
      onClick={() => {
        if (!reason) openPartyTab(teamKey, key);
      }}
    >
      <span className="relative flex">
        <PartyPopper
          className="size-3.5"
          style={{ color: "var(--theme-chat-party-bg)" }}
          aria-hidden
        />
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

/** Party is the workspace's, not a tile group's (SV-TW-331): the title bar draws one button for
 *  the active workspace's room, a story workspace's, beside the status line. Any other workspace
 *  has none; ⌥⌘G opens its room. */
export function ActiveWorkspacePartyButton({
  teamKey,
  workspace,
}: {
  teamKey: string;
  workspace: Workspace | null | undefined;
}) {
  if (!workspace || workspace.kind !== "story" || !workspace.storyId) return null;
  // The Party tab's room is the workspace's own, never the lead's binding.
  const room = chatIdForWorkspace(workspace);
  return room ? (
    <WorkspacePartyButton teamKey={teamKey} storyId={workspace.storyId} room={room} />
  ) : null;
}
