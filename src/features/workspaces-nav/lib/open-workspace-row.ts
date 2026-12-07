// SPDX-License-Identifier: MIT
/**
 * The one way a workspace opens from a click: the Workspaces list's rows and the header
 * breadcrumb's crumbs both come here, so a crumb does what the row does.
 */
import { activateAndFocusTrayWorkspace } from "@/features/viewer/lib/focus-cascade";
import { leaveGroupFor } from "@/features/viewer/lib/group-menu";
import {
  openSavedNamedWorkspace,
  showInPrimaryArea,
} from "@/features/viewer/lib/named-workspaces-app";
import { withErrorToast } from "@/shared/lib/with-error-toast";

import type { WorkspaceListRow } from "./workspace-list-model";

/** Shows a workspace in the window's primary area, opening a saved one first; an open one
 *  another area shows moves there. */
export function openWorkspaceRow(
  teamKey: string,
  row: Pick<WorkspaceListRow, "id" | "named" | "open">,
): void {
  if (row.named && !row.open) {
    withErrorToast(openSavedNamedWorkspace(teamKey, row.id), "Couldn't open the workspace: ");
    return;
  }
  leaveGroupFor(teamKey, row.id);
  showInPrimaryArea(teamKey, row.id);
  activateAndFocusTrayWorkspace(teamKey, row.id);
}
