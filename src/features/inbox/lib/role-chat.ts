// SPDX-License-Identifier: MIT
import { invoke } from "@tauri-apps/api/core";

import {
  isCommandUnavailable,
  loadSessionInbox,
  loadThreadInbox,
  threadReadKey,
  type ConversationMessage,
  type InboxSource,
  type SessionInboxDto,
} from "../api";

/** One session of a role's handoff chain (mirror of Rust `RoleChatDto.sessions[]`). */
export type RoleSession = {
  sessionId: string;
  handle: string;
  startedAtMs: number;
  /** Null while it runs. */
  endedAtMs: number | null;
};

/** A role's conversation: every session of its handoff chain and their mail, oldest first. */
type RoleChatDto = { sessions: RoleSession[]; messages: ConversationMessage[] };

const listRoleChat = (sessionId: string) =>
  invoke<RoleChatDto | undefined>("list_role_chat", { sessionId });

/** An agent's chat: its seat's handle, the mail, and the role's sessions when the backend
 *  reads the role (empty: no chain known, today's per-session or per-thread chat). */
export type RoleChatRead = SessionInboxDto & {
  roleSessions: readonly RoleSession[];
  /** Every address whose mail with you is the chat's (the role's handles and session ids). */
  addresses?: string[];
};

const NO_SESSIONS: readonly RoleSession[] = [];

/** What a role read names: the seat, and the saved agent + story thread a backend without the
 *  role read falls back to. */
export const roleReadKey = (session: string, agentId: string, storyId: string | null) =>
  JSON.stringify([session, agentId, storyId ?? ""]);

/** The seat's handle in `sessions`: its own row, else the live one, else the newest. */
export function liveHandleOf(sessions: readonly RoleSession[], session: string): string {
  const own = sessions.find((s) => s.sessionId === session);
  if (own) return own.handle;
  const live = sessions.filter((s) => s.endedAtMs === null);
  return (live.at(-1) ?? sessions.at(-1))?.handle ?? "";
}

/** The role's conversation for the seat `key` names. A backend without the role read gives
 *  the saved agent + story thread, as before. */
export async function loadRoleChat(
  key: string,
): Promise<{ dto: RoleChatRead; source: InboxSource }> {
  const [session, agentId, storyId] = JSON.parse(key) as [string, string, string];
  try {
    const dto = await listRoleChat(session);
    if (dto && Array.isArray(dto.sessions)) {
      return {
        dto: {
          handle: liveHandleOf(dto.sessions, session),
          roles: [],
          messages: dto.messages,
          roleSessions: dto.sessions,
          addresses: dto.sessions.flatMap((s) => [s.handle, s.sessionId]),
        },
        source: "live",
      };
    }
  } catch (err) {
    if (!isCommandUnavailable(err, "list_role_chat")) throw err;
  }
  const { dto, source } = await loadThreadInbox(threadReadKey(agentId, storyId || null, session));
  return { dto: { ...dto, roleSessions: NO_SESSIONS }, source };
}

/** A seat's own conversation, with no role chain. */
export async function loadSeatChat(
  session: string,
): Promise<{ dto: RoleChatRead; source: InboxSource }> {
  const { dto, source } = await loadSessionInbox(session);
  return { dto: { ...dto, roleSessions: NO_SESSIONS }, source };
}
