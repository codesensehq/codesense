// SPDX-License-Identifier: MIT
/**
 * Brings back the classic Agents dock (the agents list in the CLI column, with the bottom slot
 * off): the column comes back in place, never into full screen, the list unfolds, and focus goes
 * into it. One action for every way in: the bar's Agents control, the left nav's Show in dock,
 * and View → Show Agents Dock.
 */
import { requestAgentsFocus } from "@/features/viewer/lib/agents-list-focus";
import { revealCollapsedTerminal } from "@/features/viewer/lib/focus-cascade";
import { useViewerStore } from "@/shared/stores/viewer-store";

export function openAgentsDock(teamKey: string): void {
  revealCollapsedTerminal();
  requestAgentsFocus(teamKey, "list");
  useViewerStore.getState().setWorkspacePanelCollapsed(false);
}
