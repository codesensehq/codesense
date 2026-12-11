// SPDX-License-Identifier: MIT
/**
 * The Agents app's list of agent definitions, beside the selected one's definition: find, New
 * agent, launch and delete. A click on any agent, running or not, shows its definition here; it
 * never shows the bottom pane. Launch is the row's button; a click never launches.
 */
import { Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { openAgentsTab } from "@/features/agents/agents-virtual-tab";
import { AgentList } from "@/features/agents/components/agent-list";
import { AgentDeleteConfirm } from "./agents-tab";
import { showAgent as showDefinition } from "@/features/agents/components/agents-tab-nav";
import { NewAgentDialog } from "@/features/agents/components/new-agent-dialog";
import { takeNewAgentRequest, useNewAgentRequest } from "@/features/agents/lib/new-agent-request";
import { useAgentsStore, watchAgentList } from "@/features/agents/stores/agents-store";
import { useTilesFlag } from "@/features/shell/lib/use-tiles-flag";
import { watchRoutineList } from "@/features/routines/stores/routines-store";
import { AppButton as Button } from "@/shared/components/app-button";
import type { AgentRow } from "@/tauri/commands";

import { agentFilter } from "@/features/workspaces-nav/lib/agent-filter";

export function AgentListColumn() {
  // The list only: the tab keeps the selected detail live while it shows.
  useEffect(() => watchAgentList(false), []);
  useEffect(() => watchRoutineList(), []);
  const creating = useAgentsStore((s) => s.creating);
  const [newAgentOpen, setNewAgentOpen] = useState(false);
  // "＋ New agent" elsewhere (the nav's Agents header) opens this app with New agent ready.
  const newAgentPending = useNewAgentRequest((s) => s.pending);
  useEffect(() => {
    if (newAgentPending && takeNewAgentRequest()) setNewAgentOpen(true);
  }, [newAgentPending]);
  const [confirmDelete, setConfirmDelete] = useState<AgentRow | null>(null);
  const [query, setQuery] = useState("");
  // Tiles on, the search has no team word.
  const teamless = useTilesFlag() === true;
  const filter = useMemo(() => agentFilter(query, teamless), [query, teamless]);
  const onShow = useCallback((key: string, after?: () => void) => {
    showDefinition(key, false, after);
    openAgentsTab();
  }, []);
  return (
    <div data-testid="agent-list-column" className="flex min-h-0 flex-1 flex-col">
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
            aria-label={teamless ? "Find an agent" : "Find an agent (team:‹name› for a team)"}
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
      <AgentList onDelete={setConfirmDelete} onShow={onShow} filter={filter} />
      <NewAgentDialog open={newAgentOpen} onClose={() => setNewAgentOpen(false)} />
      <AgentDeleteConfirm row={confirmDelete} onClose={() => setConfirmDelete(null)} />
    </div>
  );
}
