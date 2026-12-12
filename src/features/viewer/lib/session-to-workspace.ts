// SPDX-License-Identifier: MIT
/**
 * `tile_move` of a terminal to another workspace (`sessionId` with `to.workspace`, or a terminal's
 * tile tab with `tab` and `to.workspace`): the session moves into that workspace as its shown
 * terminal tab, as a person drops it on the workspace. The same session, the same PTY, its
 * scrollback, inbox and identity, never restarted: one in a tile leaves the tile, one in a strip
 * leaves its strip. A move between workspaces is not a layout undo step, so the reply says how to
 * move it back. Taking nobody's focus, it never changes the workspace the person is looking at.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { namedWorkspaceById, namedWorkspaceByName } from "@/shared/stores/named-workspaces";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  selectSessionHome,
  selectTerminalPlace,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { closeTab } from "@/shared/tiling/tile-tabs";

import { terminalSetTags } from "./cli-workspace/transport/terminal-layout-source";
import { terminalTileKeyOf } from "./session-of-agent-key";

export interface SessionMoved {
  moved: true;
  session: string;
  workspace: string;
  from: string;
  undoable: false;
  note: string;
}

/** A workspace of `teamKey` by its id or its name, as workspace_list shows it. */
function workspaceOf(teamKey: string, ref: string): { id: string; name: string } {
  const named = namedWorkspaceById(ref) ?? namedWorkspaceByName(ref);
  const id = named?.id ?? ref;
  const ws = (useViewerStore.getState().workspaces[teamKey] ?? []).find((w) => w.id === id);
  if (!ws) {
    throw new Error(
      named
        ? `${named.name} is not in the same team as the session; a move stays in one team`
        : `No workspace ${ref}`,
    );
  }
  return { id: ws.id, name: named?.name ?? ws.id };
}

/** The name a reply gives workspace `id` of `teamKey`. */
function nameOf(id: string): string {
  return namedWorkspaceById(id)?.name ?? id;
}

/** Moves the running session `session` into workspace `ref` of the team on screen, as its shown
 *  terminal tab. Throws the message the tool returns when it can't. */
export async function moveSessionToWorkspace(session: string, ref: string): Promise<SessionMoved> {
  const teamKey = getActiveTeamKey();
  const state = useViewerStore.getState();
  const home = selectSessionHome(state, session);
  if (!home || home.teamKey !== teamKey) {
    throw new Error(`no running session ${session} in this team's workspaces; see list_sessions`);
  }
  const target = workspaceOf(teamKey, ref);
  const tiled = selectTerminalPlace(state, session) === "tile";
  if (!tiled && home.workspaceId === target.id) {
    throw new Error(`${session} is in ${target.name} already`);
  }
  // Unmarked as tiled before its tile lets it go, so no reconcile reads it as an orphan between.
  if (tiled) await terminalSetTags(session, { [TILE_TAG]: null });
  await state.adoptTerminalSession(teamKey, session, target.id, { isCurrent: () => true });
  if (tiled) {
    const key = terminalTileKeyOf(session, useInboxSessionsStore.getState().sessions);
    useTileCellTabs.getState().update(teamKey, (cells) => {
      let next = cells;
      for (const [cell, tabs] of cells)
        if (tabs.keys.includes(key)) next = closeTab(next, cell, key).cells;
      return next;
    });
  }
  const from = nameOf(home.workspaceId);
  return {
    moved: true,
    session,
    workspace: target.name,
    from,
    undoable: false,
    note: `Not undoable: layout Undo can't reverse a move between workspaces. To move it back, call tile_move with sessionId ${JSON.stringify(session)} and to:{workspace:${JSON.stringify(from)}}.`,
  };
}
