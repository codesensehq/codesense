// SPDX-License-Identifier: MIT
/**
 * What closing a workspace from the Workspaces list does, before it does it. Close is a deliberate
 * stop: the workspace's agents and terminals end and its row moves to the closed section. Closing
 * a parent closes its open descendants first, deepest first, then the parent, so no open row is
 * left under a closed one. The plan names every agent that will stop, grouped by workspace, and
 * which of them are working now, so the list can ask first when one is busy or a subtree closes.
 */
import type { AgentStatus } from "@/shared/lib/agent-status-config";

import { descendants, depth, type ParentMap } from "./workspace-parents";

/** The statuses of an agent at work: stopping it loses work in flight. */
const WORKING: ReadonlySet<AgentStatus> = new Set(["running", "thinking", "tool-running"]);

/** An agent the close stops. */
export interface ClosingAgent {
  handle: string;
  name: string;
  busy: boolean;
}

/** One workspace the close takes, with its agents. */
export interface ClosingWorkspace {
  id: string;
  agents: ClosingAgent[];
}

export interface WorkspaceClosePlan {
  /** The open workspaces to close, in order: the root's open descendants deepest first, then the
   *  root itself. */
  order: ClosingWorkspace[];
  /** Every agent the close stops. */
  agentCount: number;
  /** The ones working now. */
  busyCount: number;
  /** Whether to ask first: an agent is working, or open workspaces under the root close too. */
  confirm: boolean;
}

/** The agent a list row places in a workspace, as far as the plan reads it. */
export interface PlannedAgent {
  handle: string;
  name: string;
  status: AgentStatus;
}

/**
 * The close of `rootId`. `open` holds the open workspace ids; `agentsOf` the live agents placed in
 * a workspace. A closed root or descendant is left out; the root is always last.
 */
export function planWorkspaceClose(
  rootId: string,
  parents: ParentMap,
  open: ReadonlySet<string>,
  agentsOf: (id: string) => readonly PlannedAgent[],
): WorkspaceClosePlan {
  const below = descendants(parents, rootId)
    .filter((id) => open.has(id))
    .sort((a, b) => depth(parents, b) - depth(parents, a));
  const ids = open.has(rootId) ? [...below, rootId] : below;
  const order = ids.map((id) => ({
    id,
    agents: agentsOf(id).map((a) => ({
      handle: a.handle,
      name: a.name,
      busy: WORKING.has(a.status),
    })),
  }));
  const all = order.flatMap((ws) => ws.agents);
  const busyCount = all.filter((a) => a.busy).length;
  return { order, agentCount: all.length, busyCount, confirm: busyCount > 0 || below.length > 0 };
}
