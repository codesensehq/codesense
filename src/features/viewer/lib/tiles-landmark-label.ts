// SPDX-License-Identifier: MIT
import { focusedWorkspaceOf } from "@/shared/hooks/use-active-workspace-context";
import { workspaceDisplayLabel } from "@/shared/lib/worktree/resolve";
import { activeRailKey, shownGroupsOf, type ViewerState } from "@/shared/stores/viewer-store";

import { railInfo } from "./group-workspaces-by-epic";

/** The tiles landmark's name: "Group: ‹name›" while a group's tiles show, else
 *  "Workspace: ‹name›" for the focused workspace, named as its tile is. */
export function tilesLandmarkLabel(s: ViewerState, teamKey: string | null): string {
  if (!teamKey) return "Workspace";
  const rail = activeRailKey(s, teamKey);
  if (rail !== null) return `Group: ${railInfo(teamKey, rail, shownGroupsOf(s, teamKey)).title}`;
  const ws = focusedWorkspaceOf(s, teamKey);
  return ws ? `Workspace: ${workspaceDisplayLabel(ws)}` : "Workspace";
}
