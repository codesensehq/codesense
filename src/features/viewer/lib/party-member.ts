// SPDX-License-Identifier: MIT
/**
 * A workspace's party chat: its room (`chatIdForWorkspace`) and the live member that has joined
 * it. The header's Party button, its ⋯ "Party chat" item and ⌥⌘G all read it here, so each opens
 * the same room or says the same why.
 */
import { chatIdForWorkspace } from "@/features/workspace-chat/lib/workspace-chat-id";
import type { Workspace } from "@/shared/stores/viewer-store";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
import type { SessionListRow } from "@/tauri/commands";

import { ENDED, storyLead } from "./story-workspace";

interface PartyMember {
  handle: string;
  sessionId: string;
}

/** A workspace's room id, as `chatIdForWorkspace` names it for a workspace with no story: a
 *  named workspace's (`ws:<slug>`), a folder's (`generic:<path>`) or a remote one's. */
const ROOM_ID = /^(?:ws|generic|remote):./;

/** The live member that puts the Party button up: the story lead when it holds a room, else the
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
    return inRoom ? { handle: inRoom.handle, sessionId: inRoom.sessionId! } : null;
  }
  const lead = storyLead(storyId, rows);
  const row = holds(lead) ? lead : (rows ?? []).find((r) => r.story === storyId && holds(r));
  return row ? { handle: row.handle, sessionId: row.sessionId! } : null;
}

/** What opening `workspace`'s party chat does: open its room's Party tab (`key`), or say why not.
 *  While the sessions aren't loaded yet it is `loading`, which opens too, so a false "no member"
 *  never shows. */
export type PartyTarget =
  | { kind: "open"; key: string }
  | { kind: "loading"; key: string }
  | { kind: "no-member" }
  | { kind: "no-room" };

export function partyTarget(
  workspace: Workspace,
  sessions: readonly SessionListRow[] | null,
): PartyTarget {
  const room = chatIdForWorkspace(workspace);
  if (!room) return { kind: "no-room" };
  const key = tileKeyOf({ kind: "party", room });
  if (sessions === null) return { kind: "loading", key };
  const member = partyMember(
    workspace.kind === "story" && workspace.storyId ? workspace.storyId : room,
    sessions,
  );
  return member ? { kind: "open", key } : { kind: "no-member" };
}

/** Why `target`'s party chat can't open, one sentence; null when it opens. No live agent has
 *  joined its room yet, or it has no room (the root workspace). */
export function partyReason(target: Pick<PartyTarget, "kind">): string | null {
  if (target.kind === "no-member") return "No agent has joined this workspace's party chat yet.";
  if (target.kind === "no-room") return "This workspace has no party chat.";
  return null;
}
