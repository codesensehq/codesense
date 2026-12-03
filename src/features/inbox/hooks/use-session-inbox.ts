// SPDX-License-Identifier: MIT
import { useState } from "react";

import { SESSION_STATE_CHANGED_EVENT } from "@/features/viewer/lib/session-events";

import { loadSessionInbox, type SessionInboxDto } from "../api";
import {
  liveHandleOf,
  loadRoleChat,
  loadSeatChat,
  roleReadKey,
  type RoleChatRead,
} from "../lib/role-chat";
import { reuseMessages } from "../model";

import { useInboxRead, type InboxRead } from "./use-inbox-read";

const IDENTITY_EVENTS = [SESSION_STATE_CHANGED_EVENT] as const;
const keepMessages = reuseMessages<SessionInboxDto>;
const keepRoleMessages = reuseMessages<RoleChatRead>;

/** Everything `handle` sent, received, or holds via its roles — live, across its own and every synced team. */
export function useSessionInbox(handle: string | null): InboxRead<SessionInboxDto> {
  return useInboxRead(handle, loadSessionInbox, IDENTITY_EVENTS, keepMessages);
}

/** An agent session's conversation: its role's, every session of its handoff chain (a successor
 *  opens on its predecessors' mail, with where each session began), when it was launched as a
 *  saved agent; else its own. `session` is the seat: the thread's other running seats are left
 *  out. Across a handoff the role's last read stays shown until the successor's lands, so the
 *  chat never empties in between. */
export function useAgentInbox(
  session: string | null,
  thread: { agentId: string; storyId: string | null } | null,
): InboxRead<RoleChatRead> {
  const key = session && thread ? roleReadKey(session, thread.agentId, thread.storyId) : null;
  const byRole = useInboxRead(key, loadRoleChat, IDENTITY_EVENTS, keepRoleMessages);
  const bySession = useInboxRead(
    key ? null : session,
    loadSeatChat,
    IDENTITY_EVENTS,
    keepRoleMessages,
  );
  const read = key ? byRole : bySession;
  const [last, setLast] = useState<RoleChatRead | null>(null);
  if (read.data && read.data !== last) setLast(read.data);
  if (read.data || !session || !last?.roleSessions.some((s) => s.sessionId === session))
    return read;
  return { ...read, data: { ...last, handle: liveHandleOf(last.roleSessions, session) } };
}
