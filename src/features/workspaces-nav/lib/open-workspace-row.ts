// SPDX-License-Identifier: MIT
/**
 * The one way a workspace opens from a click: the Workspaces list's rows and the header
 * breadcrumb's crumbs both come here, so a crumb does what the row does.
 */
import { areaOfWorkspace } from "@/features/shell/slots/slot-areas";
import { activateAndFocusTrayWorkspace } from "@/features/viewer/lib/focus-cascade";
import {
  openSavedNamedWorkspace,
  showInPrimaryArea,
} from "@/features/viewer/lib/named-workspaces-app";
import { openStoryWorkspaceInApp } from "@/features/viewer/lib/story-workspace-app";
import { getActiveTeamKey, parseTeamKey } from "@/shared/lib/team-key";
import { withErrorToast } from "@/shared/lib/with-error-toast";
import { useOrgStore } from "@/shared/stores/org-store";

import type { WorkspaceListRow } from "./workspace-list-model";

/** Shows a workspace, opening a saved one first. One another area shows stays there with its
 *  own tiles and that area takes focus; any other shows in the window's primary area. Moving it
 *  to main would fold its tiles into one. A workspace of another team (another context repo's,
 *  in the Workspaces tree) switches the window to that team first. */
export function openWorkspaceRow(
  teamKey: string,
  row: Pick<WorkspaceListRow, "id" | "named" | "open"> & Partial<Pick<WorkspaceListRow, "storyId">>,
): void {
  if (teamKey !== getActiveTeamKey()) {
    const { orgSlug, teamName } = parseTeamKey(teamKey);
    if (teamName) useOrgStore.getState().setActiveTeamIn(orgSlug, teamName);
  }
  if (row.named && !row.open) {
    withErrorToast(openSavedNamedWorkspace(teamKey, row.id), "Couldn't open the workspace: ");
    return;
  }
  // A story's workspace closed from the list opens again from its story, with its arrangement.
  if (!row.named && !row.open && row.storyId) {
    withErrorToast(openStoryWorkspaceInApp(row.storyId), "Couldn't open the workspace: ");
    return;
  }
  if (!areaOfWorkspace(teamKey, row.id)) showInPrimaryArea(teamKey, row.id);
  activateAndFocusTrayWorkspace(teamKey, row.id);
}
