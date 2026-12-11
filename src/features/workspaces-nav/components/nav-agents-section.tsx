// SPDX-License-Identifier: MIT
/**
 * The left nav's Agents view: the live list, by work. Its header's "＋ New agent" opens the Agents
 * app, which also manages agents: there is no other entry here.
 */
import { LiveAgents } from "@/features/agents-live/components/live-agents";

export function NavAgentsSection({ teamKey }: { teamKey: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="nav-agents-section">
      <div className="flex min-h-0 flex-1 flex-col pt-1.5">
        <LiveAgents teamKey={teamKey} density="nav" active />
      </div>
    </div>
  );
}
