// SPDX-License-Identifier: MIT
/**
 * What a Live row's click does with a resolved {@link SessionPlace}. It focuses a tab where it
 * already is: it never moves a workspace between slots, never spawns a terminal, never switches
 * context repo, and never shows the dock or a collapsed terminal column. A tab in the bottom slot
 * while main holds workspaces too is the exception: the agent opens as a tab in the workspace it
 * belongs to, through Show (D67). No click opens a pane: a tab only the hidden bottom pane draws
 * says so and offers that pane's toggle ({@link revealKeepingPanes}).
 *
 * Otherwise `showAgent` is not used for a click; "Open tab here" uses it.
 */
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { activateAndFocusTrayWorkspace } from "@/features/viewer/lib/focus-cascade";
import { revealKeepingPanes } from "@/features/viewer/lib/reveal-keeps-panes";
import { showAgent } from "@/features/viewer/lib/show-agent";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { focusTileBodyOwner } from "@/shared/windows/bring-body";
import type { AgentSessionRow } from "@/tauri/commands";

import type { SessionPlace } from "./session-place";

/** `went`: its tab is shown and focused here. `raised`: another window holds it and was raised
 *  (it selects no tab there). `needs-view`: no tab to go to; the row opens its Quick view. */
export type GoOutcome = "went" | "raised" | "needs-view";

export function goToSession(place: SessionPlace): GoOutcome {
  if (place.kind === "window") {
    focusTileBodyOwner(place.tileKey);
    return "raised";
  }
  if (place.kind !== "tab") return "needs-view";
  if (place.inBottom) {
    const row = useAgentListProjectionStore
      .getState()
      .sessions?.find((r) => r.sessionId === place.sessionId);
    if (!row) return "needs-view";
    void showAgent(row, { inWorkspace: true });
    return "went";
  }
  const store = useViewerStore.getState();
  if (place.minimized) store.reopenSoftClosedWorkspace(place.teamKey, place.workspaceId);
  // Activating a workspace does not select a tab in it, so the tab is selected first.
  store.setActiveTerminalTab(place.teamKey, place.tabId, place.workspaceId);
  revealKeepingPanes(place.teamKey, place.workspaceId);
  activateAndFocusTrayWorkspace(place.teamKey, place.workspaceId);
  return "went";
}

/** Quick view's Open tab here: the session's tab joins the workspace main's focused tile shows
 *  (a new tile when main has none), in the open context repo. */
export function openTabHere(row: AgentSessionRow, teamKey: string) {
  const into = useViewerStore.getState().activeWorkspace?.[teamKey];
  return showAgent(row, {
    teamKey,
    stayInTeam: true,
    ...(into ? { into } : {}),
  });
}
