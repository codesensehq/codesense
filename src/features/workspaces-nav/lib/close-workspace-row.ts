// SPDX-License-Identifier: MIT
import { closeNamedWorkspaceTile } from "@/features/viewer/lib/named-workspaces-app";
import { closeAndKeepInApp } from "@/features/viewer/lib/story-workspace-app";
import { hideWorkspace } from "@/features/viewer/lib/terminal-close";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import type { Workspace } from "@/shared/stores/viewer-store";

/** Closes `ws`'s tiles and keeps its agents: a story's workspace closes and keeps its
 *  arrangement, a named one closes and stays listed, any other hides with its terminals running.
 *  Tiles on only. */
export async function closeWorkspaceRow(teamKey: string, ws: Workspace): Promise<void> {
  if (!(await tilesEnabled())) return;
  if (ws.kind === "story" && ws.storyId) await closeAndKeepInApp(teamKey, ws.id, ws.storyId);
  else if (ws.kind === "named") await closeNamedWorkspaceTile(teamKey, ws.id);
  else hideWorkspace(teamKey, ws.id);
}
