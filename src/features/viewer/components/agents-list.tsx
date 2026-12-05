// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";

import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";
import { AgentsTreeView, Identity } from "@/features/viewer/components/agents-tree-view";
import { RunsView, useRunHistory } from "@/features/viewer/components/runs-view";
import { useAgentsPane } from "@/features/viewer/hooks/use-agents-pane";
import {
  focusAgentsList,
  hideAgentsDock,
  takeAgentsFocus,
} from "@/features/viewer/lib/agents-list-focus";
import {
  openPaneRunHistory,
  takePaneRunsRequest,
  usePaneRunsRequest,
} from "@/features/viewer/lib/agents-pane-runs";
import { setRunHistoryOpener } from "@/features/viewer/lib/show-agent";
import { StatusMark } from "@/shared/components/status-mark";
import { useTilesFlag } from "@/features/shell/lib/use-tiles-flag";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { History, PanelLeftClose, Plus } from "lucide-react";

interface AgentsListProps {
  teamKey: string;
  /** False while the terminal column is collapsed: the list then renders nothing,
   *  so no hidden control takes focus and no clock ticks. */
  visible: boolean;
  /** Narrow layout, decided by the dock that holds the list (`DockSlotHost`). */
  narrow?: boolean;
}

/**
 * The left of the bottom CLI workspace: every visible team's live agents, as team ›
 * workspace › agent, with the header count, the find field and its filter menu, and `+`.
 * Selecting an agent shows its tab in the CLI and focuses its terminal; nothing here starts a
 * process. The dock that holds it (`DockSlotHost`) owns its fold, width and border.
 */
export function AgentsList({
  teamKey,
  visible,
  narrow = false,
}: AgentsListProps): React.JSX.Element | null {
  const collapsed = useViewerStore((s) => s.workspacePanelCollapsed);
  const open = visible && !collapsed;
  const teamless = useTilesFlag() === true;
  const {
    identity,
    navRef,
    needs,
    countText,
    treeProps,
    stopDialog,
    workspaceReveal,
    clearWorkspaceReveal,
  } = useAgentsPane({ teamKey, open, narrow });
  // The header's Run history button swaps the agents for the finished runs and back. The history
  // is fetched only while it shows.
  const [showRuns, setShowRuns] = useState(false);
  const runs = useRunHistory(open && showRuns);
  // A Show that finds only a finished run opens the history here. The opener goes through the
  // pane's store, so it works while this list is unmounted too, and no list that goes away
  // takes it from another. With tiles on, Live's history is the one it opens.
  useEffect(() => (teamless ? undefined : setRunHistoryOpener(openPaneRunHistory)), [teamless]);
  // Adjusted while rendering, so the agents never draw once more first; the request is spent once
  // drawn.
  const runsAsked = usePaneRunsRequest((s) => s.pending);
  if (runsAsked && !showRuns) setShowRuns(true);
  useEffect(() => {
    if (runsAsked) takePaneRunsRequest();
  }, [runsAsked]);
  // A pill click asks for its workspace's agents: the agents come back to show it (adjusted
  // while rendering, so the runs never draw once more first).
  const [seenReveal, setSeenReveal] = useState(workspaceReveal);
  if (workspaceReveal !== seenReveal) {
    setSeenReveal(workspaceReveal);
    if (workspaceReveal) setShowRuns(false);
  }
  useEffect(() => {
    if (!open && workspaceReveal) clearWorkspaceReveal();
  }, [open, workspaceReveal, clearWorkspaceReveal]);
  // Opened from the tray's Agents control: focus moves into the list.
  useEffect(() => {
    if (open && takeAgentsFocus(teamKey, "list")) focusAgentsList(teamKey);
  }, [open, teamKey]);

  // With the CLI column closed, or the dock folded, there is nothing here at all; the dock
  // keeps the border that brings it back.
  if (!visible || collapsed) return null;

  return (
    <Identity.Provider value={identity}>
      <div
        ref={navRef as React.RefObject<HTMLDivElement>}
        data-narrow={narrow || undefined}
        className="cs-agents relative flex min-h-0 w-full flex-1 flex-col"
      >
        <div className="ag-head">
          <span className="ag-pane-title">{showRuns ? "Run history" : "Agents"}</span>
          {/* Plain text after the title, so it reads "Agents 3" (or "Agents 2/5"), or how many
              runs the history lists once it has read them. */}
          <span className="ag-pane-count" data-testid="agents-count">
            {showRuns ? (runs ? `${runs.length}` : "") : countText}
          </span>
          {showRuns && needs.size > 0 && (
            // The agents are out of sight: the header still says some wait on you.
            <span
              role="img"
              className="ag-team-need"
              data-testid="agents-runs-needs"
              aria-label={`${needs.size} ${needs.size === 1 ? "agent needs" : "agents need"} you`}
            >
              <StatusMark mark="question" size={6} />
              {needs.size}
            </span>
          )}
          <span className="flex-1" />
          {!showRuns && !teamless && (
            <div className="ag-view-switch" role="group" aria-label="Agents view">
              <button
                type="button"
                aria-pressed={treeProps.arrange === "teams"}
                onClick={() => treeProps.onArrangeChange("teams")}
              >
                Workspace
              </button>
              <button
                type="button"
                aria-pressed={treeProps.arrange === "manager"}
                onClick={() => treeProps.onArrangeChange("manager")}
              >
                Manager
              </button>
            </div>
          )}
          <button
            type="button"
            aria-label={showRuns ? "Back to agents" : "Run history"}
            aria-pressed={showRuns}
            title={showRuns ? "Back to agents" : "Run history: finished runs and their output"}
            data-testid="agents-run-history"
            className="ag-icon-btn"
            onClick={() => setShowRuns((on) => !on)}
          >
            <History className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Launch agent"
            title="Launch agent"
            data-testid="agents-launch"
            className="ag-icon-btn"
            onClick={() => openLaunchSheet({ teamKey })}
          >
            <Plus className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Hide agents"
            title="Hide agents"
            className="ag-icon-btn"
            onClick={() => hideAgentsDock(teamKey)}
          >
            <PanelLeftClose className="size-3.5" />
          </button>
        </div>
        {showRuns ? <RunsView teamKey={teamKey} runs={runs} /> : <AgentsTreeView {...treeProps} />}
        {stopDialog}
      </div>
    </Identity.Provider>
  );
}
