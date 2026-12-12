// SPDX-License-Identifier: MIT
/**
 * The one rule for a reveal (Show, Go to it, an attention or presence jump, a Hidden tab put back):
 * it never opens, closes or resizes the left, right or bottom pane. Those move only when the person
 * presses the pane's own button or shortcut.
 *
 * A revealed workspace the hidden bottom pane draws goes where it is visible instead: to main, when
 * main is a workspace slot and the person asked for the reveal. When the bottom pane is the only
 * place it can show, a toast says so and offers to open it; focus stays where it is.
 */
import { toast } from "sonner";

import { areaOfWorkspace } from "@/features/shell/slots/slot-areas";
import { toggleTerminalWithFocus } from "@/features/viewer/lib/focus-cascade";
import { showInPrimaryArea } from "@/features/viewer/lib/named-workspaces-app";
import {
  BOTTOM_AREA,
  isMainSlot,
  isTerminalColumnShown,
} from "@/features/viewer/lib/terminal-column";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

/**
 * After a reveal of `teamKey`'s workspace `workspaceId` (the active one when omitted): whether the
 * workspace is in sight with the panes as they were. When it is not, a toast offers the bottom
 * pane, and the caller moves no focus into it. `move: false` (a reveal nobody clicked) never moves a
 * workspace out of the hidden bottom pane.
 */
export function revealKeepingPanes(
  teamKey: string,
  workspaceId?: string,
  name?: string,
  { move = true }: { move?: boolean } = {},
): boolean {
  if (teamKey !== getActiveTeamKey()) return false;
  const st = useViewerStore.getState();
  if (isTerminalColumnShown(st)) return true;
  const id = workspaceId ?? st.activeWorkspace?.[teamKey];
  if (isMainSlot(st)) {
    // Main draws every workspace no other area holds.
    if (!id || areaOfWorkspace(teamKey, id) !== BOTTOM_AREA) return true;
    if (move && showInPrimaryArea(teamKey, id)) return true;
  }
  offerBottomPane(teamKey, name ? `${name}'s terminal` : "That terminal");
  return false;
}

/** Selects tab `tabId` of `teamKey`'s workspace `workspaceId`, the panes left as they are: a tab
 *  just launched or already open there, brought forward. */
export function focusTabKeepingPanes(teamKey: string, workspaceId: string, tabId: string): void {
  useViewerStore.getState().setActiveTerminalTab(teamKey, tabId, workspaceId);
  revealKeepingPanes(teamKey, workspaceId);
}

/** Says `what` is in the hidden bottom pane, and offers to open it. `focusTerminal: false` opens it
 *  without focusing a terminal, for what takes focus itself once shown (a run's output). */
export function offerBottomPane(
  teamKey: string,
  what: string,
  { focusTerminal = true }: { focusTerminal?: boolean } = {},
): void {
  toast(`${what} is in the bottom pane, which is hidden.`, {
    // One offer at a time: a repeated reveal replaces it.
    id: "reveal-bottom-pane-hidden",
    action: { label: "Open bottom pane", onClick: () => openBottomPane(teamKey, focusTerminal) },
  });
}

/** The toast's action: the bottom pane opened through its own toggle, only while it is still
 *  hidden and its team is still on screen; without `focusTerminal`, in its last mode, focus left to
 *  what it shows. */
function openBottomPane(teamKey: string, focusTerminal = true): void {
  const st = useViewerStore.getState();
  if (teamKey !== getActiveTeamKey() || isTerminalColumnShown(st)) return;
  // A column saved hidden in the shared layout reopens as the collapsed one does.
  if (st.layoutMode !== "viewer") st.setLayoutMode("viewer");
  if (focusTerminal) toggleTerminalWithFocus(teamKey);
  else st.setLayoutMode(st.lastTerminalMode);
}
