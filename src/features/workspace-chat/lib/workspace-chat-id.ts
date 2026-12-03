// SPDX-License-Identifier: MIT
import type { Workspace } from "@/shared/stores/viewer-store";

/** The room of `workspace`: the one an agent whose tab sits in it chats in, as the session
 *  binding resolves its tab's workspace. A story's is its story's, a named workspace's is its
 *  own id, a remote one's is its machine's workspace, and a folder workspace's (a plain
 *  directory or a context worktree) is its folder's, whatever story an agent in it works on. */
export function chatIdForWorkspace(workspace: Workspace): string | null {
  if (workspace.kind === "root") return null;
  if (workspace.kind === "named") return workspace.id;
  if (workspace.kind === "story" && workspace.storyId) return `story:${workspace.storyId}`;
  if (workspace.location?.kind === "machine") return `remote:${workspace.id}`;
  return workspace.cwd ? `generic:${workspace.cwd}` : null;
}
