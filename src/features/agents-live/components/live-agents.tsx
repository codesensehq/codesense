// SPDX-License-Identifier: MIT
/**
 * Live agents: the open context repo's running sessions. In the nav they are listed by work: one
 * group per lead and what it works on, its helpers folded inside, never a workspace (SV-APPS-37);
 * a tile lists them as workspace cards, each lead's seats nested under it. It is the agents tree (`AgentsTreeView`) over the agents pane's model
 * (`useAgentsPane`) in its teamless, Live scope, so a row is the dock's row: same status, needs-you
 * mark, hover actions and menu. What Live changes is a cost cell on each row, no Pin or Hide tab,
 * and a click that goes to the session's tab where it is (never a dock, a pane or a new terminal).
 * A foot row swaps the list for the finished runs, grouped by day.
 */
import { useCallback, useEffect, useState } from "react";

import { openAgentsTab } from "@/features/agents/agents-virtual-tab";
import { showAgent as showDefinition } from "@/features/agents/components/agents-tab-nav";
import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";
import { openNewAgent } from "@/features/agents/lib/new-agent-request";
import { AppButton } from "@/shared/components/app-button";
import { AgentsTreeView, Identity } from "@/features/viewer/components/agents-tree-view";
import { RunsView, useRunHistory } from "@/features/viewer/components/runs-view";
import { useAgentsPane } from "@/features/viewer/hooks/use-agents-pane";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { agentKeyOfRevision } from "@/features/viewer/lib/agent-rows";
import { setRunHistoryOpener } from "@/features/viewer/lib/show-agent";
import { openLiveAgents, useAgentsNavTabStore } from "@/features/workspaces-nav/lib/agents-nav-tab";
import { StatusMark } from "@/shared/components/status-mark";
import type { AgentSessionRow } from "@/tauri/commands";
import { History, Plus, Search } from "lucide-react";

import { goToSession } from "../lib/go-to-session";
import { costTextOf } from "../lib/live-model";
import { readPlaceInput, selectSessionPlace } from "../lib/session-place";

interface LiveAgentsProps {
  /** The open context repo: the only one Live lists. */
  teamKey: string;
  density?: "nav" | "tile";
  /** False while its host hides it: its clocks and watchers stop. */
  active?: boolean;
  /** Extra header controls the nav puts before its search (Show in dock). */
  headerExtra?: React.ReactNode;
}

const rowCostKey = (row: AgentSessionRow) => row.id ?? row.sessionId ?? row.handle;

/** The nav and a tile both draw the agents tree: the nav by work, a tile by workspace card. */
export function LiveAgents(props: LiveAgentsProps): React.JSX.Element {
  return <LiveAgentsTree {...props} />;
}

function LiveAgentsTree({
  teamKey,
  density = "nav",
  active = true,
  headerExtra,
}: LiveAgentsProps): React.JSX.Element {
  const goToRow = useCallback(
    (row: AgentSessionRow) => {
      goToSession(selectSessionPlace(readPlaceInput(row, teamKey, null)));
    },
    [teamKey],
  );
  const { identity, navRef, needs, countText, treeProps, stopDialog } = useAgentsPane({
    teamKey,
    open: active,
    scope: "live",
    onReveal: goToRow,
    initialArrange: density === "nav" ? "work" : "teams",
  });
  // The menu's "Show in Agents": the agent's saved definition, in the Agents app.
  const showInManagement = useCallback((row: AgentSessionRow) => {
    const key = agentKeyOfRevision(row.agentRevision);
    if (!key) return;
    showDefinition(key, false);
    openAgentsTab();
  }, []);
  const sessionCost = useAgentListProjectionStore((s) => s.sessionCost);
  const costOf = useCallback(
    (row: AgentSessionRow) => costTextOf(sessionCost[rowCostKey(row)]),
    [sessionCost],
  );
  // By work's search over the work and what the agents are doing (not their names).
  const [searchOpen, setSearchOpen] = useState(false);
  const [workQuery, setWorkQuery] = useState("");
  const showRuns = useAgentsNavTabStore((s) => s.history);
  const setShowRuns = (on: boolean) => useAgentsNavTabStore.setState({ history: on });
  const runs = useRunHistory(active);
  // A Show that finds only a finished run opens this history.
  useEffect(() => setRunHistoryOpener(() => openLiveAgents({ history: true })), []);
  const today = (runs ?? []).filter(
    (r) => new Date(r.outcome.ended_at).toDateString() === new Date().toDateString(),
  ).length;

  return (
    <Identity.Provider value={identity}>
      <div
        ref={navRef as React.RefObject<HTMLDivElement>}
        data-testid="live-agents"
        data-density={density}
        className="cs-agents relative flex min-h-0 w-full flex-1 flex-col"
        onKeyDown={(e) => {
          if (e.key === "Escape" && showRuns) setShowRuns(false);
        }}
      >
        <div className="ag-head">
          {/* The nav's view switch names the view: no heading repeats it under the switch. */}
          {(density !== "nav" || showRuns) && (
            <span className="ag-pane-title">{showRuns ? "Run history" : "Live agents"}</span>
          )}
          <span className="ag-pane-count" data-testid="agents-count">
            {showRuns ? (runs ? `${runs.length}` : "") : countText}
          </span>
          {showRuns && needs.size > 0 && (
            <span
              role="img"
              className="ag-team-need"
              aria-label={`${needs.size} ${needs.size === 1 ? "agent needs" : "agents need"} you`}
            >
              <StatusMark mark="question" size={6} />
              {needs.size}
            </span>
          )}
          <span className="flex-1" />
          {density === "nav" && !showRuns && headerExtra}
          {density === "nav" && !showRuns && (
            <button
              type="button"
              aria-label="Search the work"
              aria-pressed={searchOpen}
              title="Search the work and what the agents are doing"
              className="ag-icon-btn"
              data-testid="nav-work-search-toggle"
              onClick={() => {
                if (searchOpen) setWorkQuery("");
                setSearchOpen(!searchOpen);
              }}
            >
              <Search className="size-3.5" />
            </button>
          )}
          {density === "nav" ? (
            // The view's one entry for agents: the Agents app, beside the current work, with
            // New agent ready (it also manages agents).
            <AppButton
              size="xs"
              variant="outline"
              data-testid="nav-new-agent"
              title="Opens the Agents app beside your current work"
              onClick={() => openNewAgent()}
            >
              <Plus />
              New agent
            </AppButton>
          ) : (
            <button
              type="button"
              aria-label="Launch agent"
              title="Launch agent"
              className="ag-icon-btn"
              onClick={() => openLaunchSheet({ teamKey })}
            >
              <Plus className="size-3.5" />
            </button>
          )}
        </div>
        {density === "nav" && searchOpen && !showRuns && (
          <div className="flex shrink-0 items-center px-2 pb-1">
            <input
              type="search"
              autoFocus
              value={workQuery}
              onChange={(e) => setWorkQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                // Esc clears the search, and a second Esc closes it.
                if (workQuery) setWorkQuery("");
                else setSearchOpen(false);
              }}
              placeholder="Search the work"
              aria-label="Search the work"
              data-testid="nav-work-search"
              className="h-6 min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 text-xs outline-none placeholder:text-muted-foreground"
            />
          </div>
        )}
        {showRuns ? (
          <RunsView teamKey={teamKey} runs={runs} byDay />
        ) : (
          <AgentsTreeView
            {...treeProps}
            workQuery={density === "nav" ? workQuery : undefined}
            costOf={costOf}
            quickViewWhenTabless
            onShowInManagement={showInManagement}
          />
        )}
        <button
          type="button"
          data-testid="live-history-foot"
          className="ag-link flex shrink-0 items-center gap-1.5 border-t border-border px-3 py-1.5 text-left text-xs"
          onClick={() => setShowRuns(!showRuns)}
        >
          <History className="size-3.5" aria-hidden />
          {showRuns ? "‹ Live agents" : `Run history · ${today} today ›`}
        </button>
        {stopDialog}
      </div>
    </Identity.Provider>
  );
}
