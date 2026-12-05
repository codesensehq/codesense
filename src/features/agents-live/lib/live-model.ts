// SPDX-License-Identifier: MIT
/**
 * What Live agents reads of the agent list that is not already the list's own: which sessions it
 * lists (the open context repo's only) and what a session's cost cell says. The grouping, the
 * order, the nesting and the needs-you set are the agents tree's (`planAgentsPane`, `needsYouKeys`),
 * so a row and its counts read the same here and in the dock.
 *
 * Nothing here carries a team: Live has no team grouping, chip or filter.
 */
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import type { SessionCostRow } from "@/features/viewer/lib/agent-list-projection";

/** A cost cell with no price: a session whose model has no rate, or that has no cost row yet. */
export const UNPRICED = "—";

/** Costs by session ref, as the topic's `sessionCost` rows publish them. */
export type LiveCosts = Readonly<Record<string, SessionCostRow>>;

/** A session's cost cell: its price to the cent, or {@link UNPRICED}. Never `$0.00` for a
 *  session with no price, and never an agent-wide figure. */
export function costTextOf(cost: SessionCostRow | undefined): string {
  return cost && cost.costUsd !== null ? `$${cost.costUsd.toFixed(2)}` : UNPRICED;
}

/** The sum over the sessions with a price; the unpriced are counted, not added. */
export function costTotals(
  sessionRefs: readonly string[],
  costs: LiveCosts,
): { usd: number; priced: number; unpriced: number } {
  let usd = 0;
  let priced = 0;
  for (const ref of sessionRefs) {
    const cost = costs[ref];
    if (cost && cost.costUsd !== null) {
      usd += cost.costUsd;
      priced += 1;
    }
  }
  return { usd, priced, unpriced: sessionRefs.length - priced };
}

/** The open context repo's launch trees, from the projection's trees by team: no other
 *  context repo's sessions are listed (direction rule 1). */
export function liveTrees(
  trees: ReadonlyMap<string, AgentTreeNode[]>,
  openTeamKey: string,
): AgentTreeNode[] {
  return trees.get(openTeamKey) ?? [];
}
