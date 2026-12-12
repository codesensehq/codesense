// SPDX-License-Identifier: MIT
/**
 * A Party tab's body: the workspace's chat room as a tab of its own, so it tiles like anything
 * else. It is the room the chat overlay shows (`GroupChatPane`), given the inbox view it reads
 * outside the overlay: the person speaks, the room's live sessions are its members. Shown, it
 * marks the room viewed, which clears the room's count wherever it is shown.
 */
import { useMemo } from "react";

import { useCurrentUser } from "@/shared/lib/get-current-user";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import { roomGifTeam } from "@/features/workspace-chat/hooks/use-room-gif-team";

import { goToSession } from "../actions";
import { useInboxSessions } from "../hooks/use-inbox-sessions";
import { buildDirectory, HUMAN } from "../model";
import { GroupChatPane, roomsForSessions, useRoomLabel, type GroupRoom } from "./group-chat";
import { InboxViewProvider, type InboxView } from "./inbox-view-context";

export function PartyTileBody({
  tileKey,
  context,
}: {
  tileKey: string;
  context: Pick<TileBodyContext, "visible">;
}) {
  const ref = tileRefOfKey(tileKey);
  const workspaceId = ref?.kind === "party" ? ref.room : "";
  const sessions = useInboxSessions();
  const user = useCurrentUser();
  const label = useRoomLabel(workspaceId);
  const room: GroupRoom = useMemo(
    () =>
      roomsForSessions(sessions ?? []).find((r) => r.workspaceId === workspaceId) ?? {
        workspaceId,
        sessions: [],
      },
    [sessions, workspaceId],
  );
  const team = useMemo(
    () => roomGifTeam(workspaceId, null, label.teamKey, sessions),
    [workspaceId, label.teamKey, sessions],
  );
  const view: InboxView = useMemo(() => {
    const members = (sessions ?? []).filter((s) => s.chatWorkspaceId === workspaceId);
    return {
      me: HUMAN,
      targets: [],
      dir: buildDirectory(members, [], { humanName: user?.display_name }),
      messages: [],
      roles: [],
      held: [],
      fallbackTeam: team,
      source: "live",
      replyTo: () => {},
      goTo: (key) => void goToSession(key),
    };
  }, [sessions, workspaceId, user?.display_name, team]);
  if (!workspaceId) return null;
  return (
    <InboxViewProvider value={view}>
      <div className="ibx ibx-party h-full w-full">
        <div className="ibx-body h-full">
          <GroupChatPane room={room} team={team} visible={context.visible} human party />
        </div>
      </div>
    </InboxViewProvider>
  );
}
