// SPDX-License-Identifier: MIT
/**
 * The left nav's Agents view: the Agents tab's list of agent definitions, unchanged. A click on
 * a running agent shows the workspace its session names with its live tab in the bottom pane
 * and focuses it, first adopting one whose session names none into the current named workspace;
 * on any other it opens the definition in the Agents tab. Launch is the row's button; a click never launches.
 */
import { Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { openAgents, openAgentsTab } from "@/features/agents/agents-virtual-tab";
import { AgentList } from "@/features/agents/components/agent-list";
import { AgentDeleteConfirm } from "@/features/agents/components/agents-tab";
import { showAgent as showDefinition } from "@/features/agents/components/agents-tab-nav";
import { NewAgentDialog } from "@/features/agents/components/new-agent-dialog";
import type { RunningInstance } from "@/features/agents/lib/agent-running";
import { useAgentsStore, watchAgentList } from "@/features/agents/stores/agents-store";
import { watchRoutineList } from "@/features/routines/stores/routines-store";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { showAgent as showSession } from "@/features/viewer/lib/show-agent";
import { AppButton as Button } from "@/shared/components/app-button";
import type { AgentRow } from "@/tauri/commands";

import { agentFilter } from "../lib/agent-filter";

/** The live session to show for a definition's click: its first instance (needs you first). */
function liveSessionOf(instances: readonly RunningInstance[]) {
  const sessions = useAgentListProjectionStore.getState().sessions ?? [];
  for (const instance of instances) {
    const row = sessions.find((s) => s.handle === instance.handle && s.alive);
    if (row) return row;
  }
  return null;
}

export function NavAgentsView({ teamKey }: { teamKey: string }) {
  useEffect(() => watchAgentList(), []);
  useEffect(() => watchRoutineList(), []);
  const creating = useAgentsStore((s) => s.creating);
  const [newAgentOpen, setNewAgentOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<AgentRow | null>(null);
  const [query, setQuery] = useState("");
  const filter = useMemo(() => agentFilter(query), [query]);
  const onOpen = useCallback(
    (row: AgentRow, instances: readonly RunningInstance[]) => {
      const live = liveSessionOf(instances);
      // Its own workspace, from its session, never the current one; one started by hand
      // outside any workspace is adopted into the current named workspace.
      if (live) void showSession(live, { teamKey });
      else openAgents(row.key);
    },
    [teamKey],
  );
  const onShow = useCallback((key: string, after?: () => void) => {
    showDefinition(key, false, after);
    openAgentsTab();
  }, []);
  return (
    <div data-testid="nav-agents-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-xs">
          <Search size={12} aria-hidden className="shrink-0 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder="Find an agent"
            aria-label="Find an agent (team:‹name› for a team)"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </label>
        <Button
          size="xs"
          variant="outline"
          disabled={creating}
          onClick={() => setNewAgentOpen(true)}
        >
          <Plus />
          New agent
        </Button>
      </div>
      <AgentList onDelete={setConfirmDelete} onOpen={onOpen} onShow={onShow} filter={filter} />
      <NewAgentDialog open={newAgentOpen} onClose={() => setNewAgentOpen(false)} />
      <AgentDeleteConfirm row={confirmDelete} onClose={() => setConfirmDelete(null)} />
    </div>
  );
}
