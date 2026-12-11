// SPDX-License-Identifier: MIT
/**
 * The left nav's way to the classic Agents dock, with the bottom slot off: the dock's agents list
 * lives in the CLI column, and the bar that used to carry its Agents control is gone with tiles
 * on (D79). It shows only while that list is off screen, as the bar's control did, and opens it
 * with the same action as View → Show Agents Dock.
 */
import { PanelBottom } from "lucide-react";

import { useTeamAgentCounts } from "@/features/viewer/hooks/use-team-agents";
import { openAgentsDock } from "@/features/viewer/lib/open-agents-dock";
import { isBottomSlot, isTerminalColumnShown } from "@/features/viewer/lib/terminal-column";
import { useViewerStore } from "@/shared/stores/viewer-store";

export function ShowInDockButton({ teamKey }: { teamKey: string }): React.JSX.Element | null {
  const bottomSlot = useViewerStore(isBottomSlot);
  const columnShown = useViewerStore(isTerminalColumnShown);
  const collapsed = useViewerStore((s) => s.workspacePanelCollapsed);
  const { agents, needsYou } = useTeamAgentCounts(teamKey);
  // With the bottom slot on there is no dock; while the list shows there is nothing to bring back.
  if (bottomSlot || (columnShown && !collapsed)) return null;
  const counts = [
    `${agents} running`,
    ...(needsYou > 0 ? [`${needsYou} ${needsYou === 1 ? "needs" : "need"} you`] : []),
  ].join(", ");
  return (
    <button
      type="button"
      aria-label={`Show in dock, ${counts}`}
      title={`Show in dock · ${counts}`}
      className="ag-icon-btn"
      data-testid="nav-show-in-dock"
      onClick={() => openAgentsDock(teamKey)}
    >
      <PanelBottom className="size-3.5" aria-hidden />
    </button>
  );
}
