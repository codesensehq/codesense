// SPDX-License-Identifier: MIT
/**
 * The sessions of a role's chat, newest first, for the tile's ⋯ › Sessions rows. Reads
 * `list_role_chat` (RoleChatDto: sessions oldest first, each with its start and end, a null end
 * while it runs). Local stub of the contract until the shared wrapper lands; then swap `fetchRoleChat`.
 */
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export type RoleChatSession = {
  sessionId: string;
  handle: string;
  startedAtMs: number;
  endedAtMs: number | null;
};

const fetchRoleChat = (handle: string) =>
  invoke<{ sessions: RoleChatSession[] }>("list_role_chat", { handle });

export const hhmm = (ms: number) =>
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
    fetchRoleChat(handle)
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
