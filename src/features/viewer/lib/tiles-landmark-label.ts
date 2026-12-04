// SPDX-License-Identifier: MIT
import { focusedWorkspaceOf } from "@/shared/hooks/use-active-workspace-context";
import { workspaceDisplayLabel } from "@/shared/lib/worktree/resolve";
import { activeRailKey, shownGroupsOf, type ViewerState } from "@/shared/stores/viewer-store";

import { railInfo } from "./group-workspaces-by-epic";
import { isWorkspaceScopeId, resolveScope } from "./tile-scope";

/** The tiles landmark's name: "Group: ‹name›" while a group's tiles show, else
 *  "Workspace: ‹name›" for the focused workspace, named as its tile is. A workspace scope is
 *  named for its own workspace. */
export function tilesLandmarkLabel(s: ViewerState, teamKey: string | null): string {
  if (!teamKey) return "Workspace";
  if (isWorkspaceScopeId(teamKey)) {
    const scope = resolveScope(s, teamKey);
    const ws = scope && (s.workspaces[scope.teamKey] ?? []).find((w) => w.id === scope.workspaceId);
    return ws ? `Workspace: ${workspaceDisplayLabel(ws)}` : "Workspace";
  }
  const rail = activeRailKey(s, teamKey);
  if (rail !== null) return `Group: ${railInfo(teamKey, rail, shownGroupsOf(s, teamKey)).title}`;
  const ws = focusedWorkspaceOf(s, teamKey);
  return ws ? `Workspace: ${workspaceDisplayLabel(ws)}` : "Workspace";
}
