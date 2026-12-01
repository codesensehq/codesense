// SPDX-License-Identifier: MIT
/**
 * Which problem the agent a tile names has, read from the session list and the agent states:
 * its machine is offline, or the agent crashed (its run ended with an error, or it exited with an
 * error in a shell that still runs). Each field is a primitive, so an update about another agent
 * re-renders nothing here.
 */
import { useShallow } from "zustand/react/shallow";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { selectAgentCrashStands, useAgentStateStore } from "@/shared/stores/agent-state-store";

import { useAgentListProjectionStore } from "./agent-list-projection";
import { handleOfAgentKey } from "./session-of-agent-key";
import { agentTileProblem, type AgentTileProblem } from "./tile-problems";

export interface AgentTileProblemFacts {
  problem: AgentTileProblem | null;
  /** The session the agent runs (or last ran) as; "" while unknown. */
  sessionId: string;
  agent: string;
  machine: string | null;
  machineId: string | null;
}

const ENDED_IN_ERROR = new Set(["crashed", "failed", "errored"]);

export function useAgentTileProblem(tileKey: string): AgentTileProblemFacts {
  const handle = handleOfAgentKey(tileKey) ?? "";
  const listed = useInboxSessionsStore(
    useShallow((s) => {
      const row = s.sessions?.find((r) => r.handle === handle);
      return {
        state: row?.state ?? null,
        sessionId: row?.sessionId ?? "",
        agent: row?.displayName ?? handle.split("/").pop() ?? "",
        machine: row?.machine ?? null,
        machineId: row?.machineId ?? null,
      };
    }),
  );
  const run = useAgentListProjectionStore(
    useShallow((s) => {
      const row = s.sessions?.find((r) => r.handle === handle);
      return {
        alive: row?.alive === true,
        endedInError: !row?.alive && ENDED_IN_ERROR.has(row?.effectiveStatus ?? ""),
      };
    }),
  );
  const crashStands = useAgentStateStore((s) =>
    listed.sessionId ? selectAgentCrashStands(listed.sessionId)(s) : false,
  );
  const problem = agentTileProblem({
    alive: run.alive,
    crashed: run.endedInError || crashStands,
    inboxState: listed.state,
    machine: listed.machine,
  });
  return {
    problem,
    sessionId: listed.sessionId,
    agent: listed.agent,
    machine: listed.machine,
    machineId: listed.machineId,
  };
}
