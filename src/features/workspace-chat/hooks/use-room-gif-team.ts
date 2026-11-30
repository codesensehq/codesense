// SPDX-License-Identifier: MIT
import { useMemo, useState } from "react";
import { useInboxSessions } from "@/features/inbox/hooks/use-inbox-sessions";
import { NO_TEAM_SENTINEL, parseTeamKey } from "@/shared/lib/team-key";
import type { InboxTeam, SessionListRow } from "@/tauri/commands";

const sameTeam = (a: InboxTeam, b: InboxTeam) => a.org === b.org && a.team === b.team;
const sameOrNone = (a: InboxTeam | null, b: InboxTeam | null) =>
  a === b || (a !== null && b !== null && sameTeam(a, b));

/**
 * The team a room's GIF search and send use, or null when it has none (and so no GIF button):
 * 1. the host's `teamProp` (a tile's agent team, a story workspace's), unless a live session of the
 *    room names another team, in which case there is none;
 * 2. else the room's live sessions' team, when every one that names a team agrees (if they
 *    disagree there is none);
 * 3. else the team of the viewer-store workspace key the room matched (`teamKey`, null when it
 *    matched none or more than one key);
 * 4. else none. The viewer's active team is never used: it isn't the room's.
 */
export function roomGifTeam(
  workspaceId: string,
  teamProp: InboxTeam | null | undefined,
  teamKey: string | null,
  sessions: readonly SessionListRow[] | null,
): InboxTeam | null {
  const named = (sessions ?? [])
    .filter((s) => s.chatWorkspaceId === workspaceId && s.state !== "exited" && s.team)
    .map((s) => s.team as InboxTeam);
  if (teamProp) return named.every((t) => sameTeam(t, teamProp)) ? teamProp : null;
  if (named.length) return named.every((t) => sameTeam(t, named[0])) ? named[0] : null;
  if (!teamKey || teamKey === NO_TEAM_SENTINEL) return null;
  const { orgSlug, teamName } = parseTeamKey(teamKey);
  return orgSlug && teamName ? { org: orgSlug, team: teamName } : null;
}

/** {@link roomGifTeam}, recomputed as room data arrives and held while `locked` (the picker is
 *  open or a GIF is staged), so a search and its send use one team. */
export function useRoomGifTeam(
  workspaceId: string,
  teamProp: InboxTeam | null | undefined,
  teamKey: string | null,
  locked: boolean,
): InboxTeam | null {
  const sessions = useInboxSessions();
  const propOrg = teamProp?.org;
  const propTeam = teamProp?.team;
  const live = useMemo(
    () =>
      roomGifTeam(
        workspaceId,
        propOrg && propTeam ? { org: propOrg, team: propTeam } : null,
        teamKey,
        sessions,
      ),
    [workspaceId, propOrg, propTeam, teamKey, sessions],
  );
  // Only a team is held: with none yet (a restored draft before room data arrives), it follows.
  // Teams compare by value, so a recomputed but equal team keeps the one already returned.
  const [held, setHeld] = useState(live);
  const hold = locked && held !== null;
  if (!hold && !sameOrNone(held, live)) setHeld(live);
  return hold || sameOrNone(held, live) ? held : live;
}
