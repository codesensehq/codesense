// SPDX-License-Identifier: MIT
/**
 * The sessions of a role's chat, newest first, for the tile's ⋯ › Sessions rows. Reads
 * `list_role_chat` (RoleChatDto: sessions oldest first, each with its start and end, a null end
 * while it runs). The read takes a handle as well as a tab session id.
 */
import { useEffect, useState } from "react";

import { listRoleChat, type RoleChatSession } from "@/tauri/commands";

const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** The label under a session's row: the running one's start, a past one's span and its jump. */
export function sessionSub(s: RoleChatSession): string {
  return s.endedAtMs === null
    ? `running · since ${hhmm(s.startedAtMs)}`
    : `${hhmm(s.startedAtMs)} – ${hhmm(s.endedAtMs)} · jump to it`;
}

export function useRoleChatSessions(handle: string): RoleChatSession[] {
  const [sessions, setSessions] = useState<RoleChatSession[]>([]);
  useEffect(() => {
    if (!handle) return;
    let live = true;
    listRoleChat(handle)
      .then((dto) => {
        if (live) setSessions([...dto.sessions].sort((a, b) => b.startedAtMs - a.startedAtMs));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [handle]);
  return sessions;
}

/** Scroll to a session's divider in the chat; nothing when it has none yet. */
export function jumpToSessionDivider(sessionId: string) {
  document
    .querySelector(`[data-session-divider="${CSS.escape(sessionId)}"]`)
    ?.scrollIntoView({ block: "start" });
}
