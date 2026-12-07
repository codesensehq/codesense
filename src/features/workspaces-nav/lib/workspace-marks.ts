// SPDX-License-Identifier: MIT
/**
 * What a workspace's agents say about it: one needs the person, or one is working. The Workspaces
 * list rolls this up under a collapsed parent, and the header breadcrumb's ▾ shows it per sibling,
 * so both read it from here.
 */
import { projectedAgentStatus } from "@/features/viewer/hooks/use-agent-status-of";
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import { markOfAgentStatus } from "@/shared/lib/status-mark";
import type { AgentSessionRow } from "@/tauri/commands";

import type { PlacedAgent } from "./workspace-list-model";
import type { RollMark } from "./workspace-parents";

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

/** One workspace's own mark from its agents: needs-you beats working. `waiting` is the set of
 *  sessions with a question open. */
export function ownMarkOf(
  agents: readonly AgentSessionRow[],
  waiting: ReadonlySet<string>,
): RollMark | undefined {
  let mark: RollMark | undefined;
  for (const agent of agents) {
    if (agent.sessionId && waiting.has(agent.sessionId)) return "needs";
    const kind = markOfAgentStatus(projectedAgentStatus(agent));
    if (kind === "thinking" || kind === "tool") mark = "working";
  }
  return mark;
}
