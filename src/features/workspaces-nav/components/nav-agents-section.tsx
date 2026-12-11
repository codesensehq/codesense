// SPDX-License-Identifier: MIT
/**
 * The left nav's Agents view: the live list, by work. Its header's "＋ New agent" opens the Agents
 * app, which also manages agents. With the bottom slot off, "Show in dock" brings back the classic
 * Agents dock while it is off screen.
 */
import { LiveAgents } from "@/features/agents-live/components/live-agents";
import { ShowInDockButton } from "./show-in-dock-button";

export function NavAgentsSection({ teamKey }: { teamKey: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="nav-agents-section">
      <div className="flex min-h-0 flex-1 flex-col pt-1.5">
        <LiveAgents
          teamKey={teamKey}
          density="nav"
          active
          headerExtra={<ShowInDockButton teamKey={teamKey} />}
        />
      </div>
    </div>
  );
}
