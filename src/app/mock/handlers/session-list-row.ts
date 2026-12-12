// SPDX-License-Identifier: MIT
import type { AgentSessionRow, SessionListRow } from "@/tauri/commands";

/**
 * A launch-registry session as the shared session roster (`list_sessions`, the live hub's
 * `sessions` view) lists it: its saved agent is the key its revision names (`<key>@<rev>`), the
 * key the backend counts in an agent row's `running_now`.
 */
export function sessionListRow(s: AgentSessionRow, unread = 0): SessionListRow {
  return {
    handle: s.handle,
    displayName: s.displayName ?? s.handle,
    state: !s.alive ? "exited" : s.status === "paused" ? "idle" : "running",
    launchedBy: s.launchedBy ?? null,
    unread,
    oldestUnreadAt: null,
    ...(s.story ? { story: s.story } : {}),
    ...(s.role ? { role: s.role } : {}),
    ...(s.chatWorkspaceId ? { chatWorkspaceId: s.chatWorkspaceId } : {}),
    ...(s.agentRevision
      ? {
          agent: s.agentRevision.includes("@")
            ? s.agentRevision.slice(0, s.agentRevision.lastIndexOf("@"))
            : s.agentRevision,
        }
      : {}),
  };
}
