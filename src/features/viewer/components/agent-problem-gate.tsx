// SPDX-License-Identifier: MIT
/**
 * An agent tile's body, or its problem body while it has one and the tiles flag is on: the crash
 * body for an agent that crashed, the offline body for one whose machine is offline. Open CLI on
 * the crash body shows the agent's terminal again, until it crashes again. The body is told
 * whether its agent is coming back (`useAgentResume`).
 */
import { useState } from "react";

import { buildTeamKey } from "@/shared/lib/team-key";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import type { FrameTeam } from "@/tauri/commands";

import { useAgentResume } from "../lib/agent-resume";
import { useAgentTileProblem } from "../lib/agent-tile-problem";
import { useTileProblemsFlag } from "../lib/tile-problems-flag";
import { AgentFailedTile } from "./agent-failed-body";
import { AgentOfflineTile } from "./agent-offline-body";
import { AgentTileBody } from "./agent-tile-body";

export function AgentProblemGate({
  tileKey,
  context,
  place,
}: {
  tileKey: string;
  context: TileBodyContext;
  place: { team: FrameTeam | null };
}) {
  const on = useTileProblemsFlag();
  const facts = useAgentTileProblem(tileKey);
  const resume = useAgentResume(tileKey);
  // The session whose crash Open CLI set aside: its terminal shows until it crashes again.
  const [cliFor, setCliFor] = useState<string | null>(null);
  const teamKey = place.team ? buildTeamKey(place.team.org, place.team.team) : null;
  const { problem } = facts;
  const crashed = problem?.kind === "crashed";
  const [wasCrashed, setWasCrashed] = useState(crashed);
  if (crashed !== wasCrashed) {
    setWasCrashed(crashed);
    if (!crashed) setCliFor(null);
  }
  if (on && teamKey && crashed && cliFor !== facts.sessionId) {
    return (
      <AgentFailedTile
        tileKey={tileKey}
        teamKey={teamKey}
        sessionId={facts.sessionId}
        onShowCli={() => setCliFor(facts.sessionId)}
      />
    );
  }
  if (on && problem?.kind === "offline") {
    return (
      <AgentOfflineTile
        agent={facts.agent}
        machine={problem.machine}
        machineId={facts.machineId}
        sessionId={facts.sessionId}
      />
    );
  }
  return <AgentTileBody tileKey={tileKey} context={context} place={place} resume={resume} />;
}
