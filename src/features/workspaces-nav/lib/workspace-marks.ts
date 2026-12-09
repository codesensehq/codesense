// SPDX-License-Identifier: MIT
/**
 * What a workspace's agents say about it, in the shared agent-activity vocabulary. The Workspaces
 * list shows it on the row and rolls it up under a collapsed parent, and the header breadcrumb's ▾
 * shows it per sibling, so all of them read it from here.
 */
import { projectedAgentStatus } from "@/features/viewer/hooks/use-agent-status-of";
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import {
  agentActivity,
  workspaceActivity,
  type AgentActivityState,
} from "@/shared/lib/agent-activity";
import type { AgentSessionRow } from "@/tauri/commands";

import type { PlacedAgent } from "./workspace-list-model";

/** Every running agent of the team with the workspace its tab sits in. */
export function placeAgents(nodes: readonly AgentTreeNode[]): PlacedAgent<AgentSessionRow>[] {
  const out: PlacedAgent<AgentSessionRow>[] = [];
  const walk = (list: readonly AgentTreeNode[]) => {
    for (const node of list) {
      if (node.row.alive && !node.scopeContext)
        out.push({ workspaceId: node.workspace?.id ?? null, agent: node.row });
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/** One agent's activity on a workspace's rows. `waiting` is the host's needs-you set (session ids). */
export function placedAgentActivity(
  agent: AgentSessionRow,
  waiting: ReadonlySet<string>,
): AgentActivityState {
  return agentActivity(projectedAgentStatus(agent), {
    waiting: !!agent.sessionId && waiting.has(agent.sessionId),
  });
}

/** One workspace's own activity from its agents, by the shared aggregate rule. */
export function workspaceActivityOf(
  agents: readonly AgentSessionRow[],
  waiting: ReadonlySet<string>,
): AgentActivityState | undefined {
  return workspaceActivity(agents.map((agent) => placedAgentActivity(agent, waiting)));
}
