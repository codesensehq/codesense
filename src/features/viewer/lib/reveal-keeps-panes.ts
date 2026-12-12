// SPDX-License-Identifier: MIT
/**
 * The one rule for a reveal (Show, Go to it, an attention or presence jump, a Hidden tab put back):
 * it never opens, closes or resizes the left, right or bottom pane. Those move only when the person
 * presses the pane's own button or shortcut.
 *
 * A revealed workspace the hidden bottom pane draws goes where it is visible instead: to main, when
 * main is a workspace slot. When the bottom pane is the only place it can show, a toast says so and
 * offers the pane's own toggle.
 */
import { toast } from "sonner";

import {
  areaOfWorkspace,
  sendWorkspaceToArea,
  slotAreas,
  workspaceScopeOf,
} from "@/features/shell/slots/slot-areas";
import { toggleTerminalWithFocus } from "@/features/viewer/lib/focus-cascade";
import {
  BOTTOM_AREA,
  isMainSlot,
  isTerminalColumnShown,
} from "@/features/viewer/lib/terminal-column";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

/** After a reveal of `teamKey`'s workspace `workspaceId` (the active one when omitted): the
 *  workspace in sight with the panes as they were, or a toast that offers the bottom pane. */
export function revealKeepingPanes(teamKey: string, workspaceId?: string, name?: string): void {
  if (teamKey !== getActiveTeamKey()) return;
  const st = useViewerStore.getState();
  if (isTerminalColumnShown(st)) return;
  const id = workspaceId ?? st.activeWorkspace?.[teamKey];
  if (isMainSlot(st)) {
    // Main draws every workspace no other area holds.
    if (!id || areaOfWorkspace(teamKey, id) !== BOTTOM_AREA) return;
    const key = workspaceScopeOf(teamKey, id);
    const primary = slotAreas().find((a) => a.primary);
    if (key && primary && sendWorkspaceToArea(key, primary.id)) return;
  }
  toast(
    `${name ? `${name}'s terminal` : "That terminal"} is in the bottom pane, which is hidden.`,
    {
      action: { label: "Open bottom pane", onClick: () => toggleTerminalWithFocus(teamKey) },
    },
  );
}
