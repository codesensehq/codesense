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
import { agentTabMark, agentTileProblem, type AgentTileProblem } from "./tile-problems";

export interface AgentTileProblemFacts {
  problem: AgentTileProblem | null;
  /** The session the agent runs (or last ran) as; "" while unknown. */
  sessionId: string;
  agent: string;
  machine: string | null;
  machineId: string | null;
}

const ENDED_IN_ERROR = new Set(["crashed", "failed", "errored"]);

type ProjectionRows = ReturnType<typeof useAgentListProjectionStore.getState>["sessions"];

/** Whether `handle`'s last run ended with an error. */
function endedInError(rows: ProjectionRows, handle: string): boolean {
  const row = rows?.find((r) => r.handle === handle);
  return !row?.alive && ENDED_IN_ERROR.has(row?.effectiveStatus ?? "");
}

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
  const ended = useAgentListProjectionStore((s) => endedInError(s.sessions, handle));
  const crashStands = useAgentStateStore((s) =>
    listed.sessionId ? selectAgentCrashStands(listed.sessionId)(s) : false,
  );
  const problem = agentTileProblem({
    crashed: ended || crashStands,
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

/** The tab mark of each of `keys` (one bar's tabs): its agent's problem, else null. Read per
 *  bar, as the waiting mark is, so only the bars that hold an agent's tab redraw. */
export function useAgentTabMarks(keys: readonly string[]): ReturnType<typeof agentTabMark>[] {
  const handles = keys.map((key) => handleOfAgentKey(key) ?? "");
  // Three primitives per key: its state, its session, its machine.
  const listed = useInboxSessionsStore(
    useShallow((s) =>
      handles.flatMap((handle) => {
        const row = handle ? s.sessions?.find((r) => r.handle === handle) : undefined;
        return [row?.state ?? null, row?.sessionId ?? "", row?.machine ?? null];
      }),
    ),
  );
  const ended = useAgentListProjectionStore(
    useShallow((s) => handles.map((handle) => !!handle && endedInError(s.sessions, handle))),
  );
  const stands = useAgentStateStore(
    useShallow((s) =>
      handles.map((_, i) => !!listed[i * 3 + 1] && selectAgentCrashStands(listed[i * 3 + 1]!)(s)),
    ),
  );
  return handles.map((handle, i) =>
    handle
      ? agentTabMark(
          agentTileProblem({
            crashed: ended[i] || stands[i],
            inboxState: listed[i * 3],
            machine: listed[i * 3 + 2],
          }),
        )
      : null,
  );
}
