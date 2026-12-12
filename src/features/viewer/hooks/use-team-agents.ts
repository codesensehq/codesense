// SPDX-License-Identifier: MIT
import { useAgentListNodes } from "@/features/viewer/lib/agent-list-projection";
import { useMemo } from "react";

import { useAgentStatusOf } from "@/features/viewer/hooks/use-agent-status-of";
import {
  countNodes,
  flattenRows,
  needsYouHandles,
  waitsOn,
  type AgentTreeNode,
} from "@/features/viewer/lib/agent-list-view";
import { useWaitingSessions } from "@/features/viewer/hooks/use-waiting-set";
import type { AgentStatus } from "@/shared/lib/agent-status-config";
import type { AgentSessionRow } from "@/tauri/commands";

/**
 * Each listed agent's status ({@link useAgentStatusOf}) and which of them wait on the person,
 * from the host's needs-you set ({@link waitsOn}).
 */
export function useNeedsYou(nodes: readonly AgentTreeNode[]): {
  needs: ReadonlySet<string>;
  statusOf: (row: AgentSessionRow) => AgentStatus;
} {
  const rows = useMemo(() => flattenRows(nodes), [nodes]);
  const statusOf = useAgentStatusOf(rows);
  // The host's needs-you set, read as the agents list reads it, so the two counts agree.
  const waiting = useWaitingSessions("all");
  return useMemo(
    () => ({ needs: needsYouHandles(nodes, waitsOn(waiting)), statusOf }),
    [nodes, waiting, statusOf],
  );
}

/**
 * How many agents a team has running and how many of them wait on a person: the same crew
 * the agents list shows, counted for the control that opens it.
 */
export function useTeamAgentCounts(teamKey: string): { agents: number; needsYou: number } {
  const nodes = useAgentListNodes(teamKey);
  const { needs } = useNeedsYou(nodes);
  return { agents: countNodes(nodes), needsYou: needs.size };
}
