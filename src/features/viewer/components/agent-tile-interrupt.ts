// SPDX-License-Identifier: MIT
/**
 * An agent tile's Interrupt: ■ in its composer, Esc there, and ⋯ Interrupt all run this one
 * action, which goes through the one interrupt path (`interruptAgent`). It is offered only while
 * `hasInterrupt` holds (a live agent on this Mac whose CLI has an interrupt key, so never a
 * headless one), a turn is running, and the agent is not waiting on the person: a waiting agent
 * gets Send. Interrupt stops the turn and never ends the agent; Stop… does that, and asks first.
 */
import { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";

import { useAllAgentRowsStore } from "@/features/agents/lib/agent-names";
import { namedRuntimeOf } from "@/shared/lib/agent-runtimes";
import { hasInterrupt, interruptAgent } from "@/shared/lib/interrupt-agent";
import type { AgentSessionRow } from "@/tauri/commands";

import { useSessionAiStatus } from "../lib/cli-workspace/store/terminal-tab-selectors";
import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { agentKeyOfRevision } from "../lib/agent-rows";
import { handleOfAgentKey } from "../lib/session-of-agent-key";

const rowOf = (rows: readonly AgentSessionRow[] | null | undefined, tileKey: string) => {
  const handle = handleOfAgentKey(tileKey);
  return handle ? rows?.find((row) => row.handle === handle) : undefined;
};

/** The agent tile `tileKey`'s Interrupt, or null while it offers none. `waiting`: the agent waits
 *  on the person. Its identity holds while it stays offered, so a holder does not render again. */
export function useAgentTileInterrupt(tileKey: string, waiting: boolean): (() => void) | null {
  const row = useAgentListProjectionStore(
    useShallow((s) => {
      const r = rowOf(s.sessions, tileKey);
      return r
        ? {
            kind: r.kind,
            sessionId: r.sessionId,
            alive: r.alive,
            hasAgent: r.hasAgent,
            machineId: r.machineId,
            agentKey: agentKeyOfRevision(r.agentRevision),
            cli: r.detected?.cli ?? null,
          }
        : null;
    }),
  );
  const agentKey = row?.agentKey ?? null;
  const defined = useAllAgentRowsStore(
    (s) => s.rows?.find((agent) => agent.key === agentKey)?.runtime,
  );
  // No Claude fallback, as the agents list's Interrupt: an unknown runtime has no interrupt key.
  const runtime = row ? (defined ?? namedRuntimeOf(agentKey, row.cli)) : undefined;
  const status = useSessionAiStatus(row?.sessionId ?? "");
  const turn = status === "running" || status === "thinking";
  const offered = !!row && !!runtime && hasInterrupt(row, runtime) && turn && !waiting;
  const interrupt = useCallback(() => {
    const listed = rowOf(useAgentListProjectionStore.getState().sessions, tileKey);
    if (listed && runtime) interruptAgent(listed, runtime);
  }, [tileKey, runtime]);
  return offered ? interrupt : null;
}
