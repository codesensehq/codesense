// SPDX-License-Identifier: MIT
import { useState } from "react";
import { Plus } from "lucide-react";

import { AppButton as Button } from "@/shared/components/app-button";
import type { AgentRow } from "@/tauri/commands";

import { useAgentsStore } from "../stores/agents-store";
import { AgentList } from "./agent-list";
import { AgentDeleteConfirm } from "./agents-tab";
import { NewAgentDialog } from "./new-agent-dialog";

/**
 * Stands in for the sidebar's Agents list in rendering tests: the list, its New agent button
 * and the delete confirm, wired as the nav wires them. The definition tab no longer has any
 * of these, so a test that picks or creates an agent through the list renders this beside it.
 */
export function SidebarAgentsListFixture() {
  const creating = useAgentsStore((s) => s.creating);
  const [newAgentOpen, setNewAgentOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<AgentRow | null>(null);
  return (
    <aside data-testid="sidebar-agents-list">
      <Button size="sm" variant="outline" disabled={creating} onClick={() => setNewAgentOpen(true)}>
        <Plus />
        New agent
      </Button>
      <AgentList onDelete={setConfirmDelete} />
      <NewAgentDialog open={newAgentOpen} onClose={() => setNewAgentOpen(false)} />
      <AgentDeleteConfirm row={confirmDelete} onClose={() => setConfirmDelete(null)} />
    </aside>
  );
}
