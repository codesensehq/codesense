// SPDX-License-Identifier: MIT
/**
 * The left nav's Agents view: the live list, one list. Managing, opening and creating agents is
 * the Agents app's (a tile from a + menu); one small "Manage agents" entry opens it.
 */
import { Settings2 } from "lucide-react";
import { openAgents } from "@/features/agents/agents-virtual-tab";
import { LiveAgents } from "@/features/agents-live/components/live-agents";

export function NavAgentsSection({ teamKey }: { teamKey: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="nav-agents-section">
      <div className="flex min-h-0 flex-1 flex-col pt-1.5">
        <LiveAgents teamKey={teamKey} density="nav" active />
      </div>
      <button
        type="button"
        data-testid="nav-manage-agents"
        onClick={() => openAgents()}
        className="flex h-7 shrink-0 items-center gap-1.5 border-t border-border px-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Settings2 size={12} aria-hidden="true" />
        Manage agents
      </button>
    </div>
  );
}
