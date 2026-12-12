// SPDX-License-Identifier: MIT
/**
 * Where a team's running agents sit. The Workspaces list places each agent under its workspace
 * row and its tile group; what a workspace's agents say about it is the shared scope mark
 * (`useScopeMark` over the workspace's tabs), the same roll-up every other surface draws.
 */
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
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
