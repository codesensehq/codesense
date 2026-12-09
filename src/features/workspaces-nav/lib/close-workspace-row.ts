// SPDX-License-Identifier: MIT
import { stopNamedWorkspace } from "@/features/viewer/lib/named-workspaces-app";
import { closeAndKeepInApp } from "@/features/viewer/lib/story-workspace-app";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { namedWorkspaceById } from "@/shared/stores/named-workspaces";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { rememberClosedStory } from "./closed-stories";

/**
 * Closes `ws` from the Workspaces list, as a deliberate stop: its agents and terminals end and it
 * moves to the closed section. A story's workspace saves its arrangement for the next open and
 * ends the story's agents, busy ones included (the list asked first); a named one stays listed,
 * closed; any other closes. Its worktree, files and nesting are kept. The Foreman workspace never
 * closes. Tiles on only.
 */
export async function closeWorkspaceRow(
  teamKey: string,
  ws: Workspace,
  /** The name its row shows, kept for its closed row. */
  name?: string,
): Promise<void> {
  if (isForemanWorkspaceId(ws.id) || !(await tilesEnabled())) return;
  if (ws.kind === "story" && ws.storyId) {
    const result = await closeAndKeepInApp(teamKey, ws.id, ws.storyId, {
      merged: true,
      endBusy: true,
    });
    if (!result.closed) throw new Error(closeRefusal(result));
    rememberClosedStory(teamKey, {
      id: ws.id,
      name: name ?? ws.storyId,
      storyId: ws.storyId,
      storyFilePath: ws.storyFilePath,
      closedAtMs: Date.now(),
    });
    return;
  }
  // A named one stops by the one rule the MCP workspace_close shares.
  if (namedWorkspaceById(ws.id)) stopNamedWorkspace(ws.id);
  else
    useViewerStore
      .getState()
      .closeWorkspace(teamKey, ws.id, { killTerminals: true, endRemote: true });
}

/** Why a story's close stopped short, in words. */
function closeRefusal(
  result: Exclude<Awaited<ReturnType<typeof closeAndKeepInApp>>, { closed: true }>,
) {
  if (result.reason === "sessionsUnknown") return "the agent list hasn't loaded yet; try again";
  if (result.reason === "notEnded")
    return `${result.failed.map((f) => f.name).join(", ")} would not stop`;
  return `${result.busy.map((b) => b.name).join(", ")} is still working`;
}
