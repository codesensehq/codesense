// SPDX-License-Identifier: MIT
/**
 * The left nav's Agents view: the Agents tab's list of agent definitions, unchanged. A click on
 * a running agent shows its live tab in the bottom pane and focuses it; on any other it opens
 * the definition in the Agents tab. Launch is the row's button; a click never launches.
 */
import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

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

/** The live session to show for a definition's click: its first instance (needs you first). */
export function liveSessionOf(instances: readonly RunningInstance[]) {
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
  const onOpen = useCallback(
    (row: AgentRow, instances: readonly RunningInstance[]) => {
      const live = liveSessionOf(instances);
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
      <div className="flex shrink-0 justify-end px-2 pb-1">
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
      <AgentList onDelete={setConfirmDelete} onOpen={onOpen} onShow={onShow} />
      <NewAgentDialog open={newAgentOpen} onClose={() => setNewAgentOpen(false)} />
      <AgentDeleteConfirm row={confirmDelete} onClose={() => setConfirmDelete(null)} />
    </div>
  );
}
