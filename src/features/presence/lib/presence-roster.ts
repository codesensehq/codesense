// SPDX-License-Identifier: MIT
/**
 * The presence roster: every running agent in every workspace, read from the launch tree the
 * agents list already has. Pure; `usePresenceRoster` feeds it.
 *
 * - **Leads by default.** A top-level agent is a lead; the agents it launched, at any depth, roll
 *   up under it with their states counted. A helper never raises its own waiting mark: its lead's
 *   carries it.
 * - **Work groups.** An agent sets its group (`work_group_set`); a helper without one is in its
 *   lead's. The roster groups leads by work group, then by lead; agents with no group come last.
 * - **Presence first.** Agents with presence on are listed by themselves, waiting ones first;
 *   the rest are a quiet count, by lead.
 *
 * Each entry's item is {@link presenceItemOf}'s, so every surface draws the same agent the same way.
 */
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import type { SessionProgress } from "@/tauri/commands";

import { presenceItemOf, type PresenceItem } from "./presence-item";
import type { PresenceLocation } from "./presence-location";
import type { AgentPresence, PresenceBySession, PresenceState } from "./presence-model";

export interface RosterEntry {
  item: PresenceItem;
  location: PresenceLocation;
  /** Its own group, else the nearest launcher's that has one. */
  workGroup: string | null;
  presenceOn: boolean;
  /** Whether this entry shows a waiting mark: a lead that waits on the person, or whose helper
   *  does. Always false on a helper, whose item still says why it waits. */
  waiting: boolean;
  /** The session of the lead it rolls up under; its own for a lead. */
  lead: string;
}

interface RosterLead extends RosterEntry {
  /** Every agent it launched, at any depth, depth first. */
  helpers: RosterEntry[];
  /** How many of its helpers are in each state. */
  helperStates: Partial<Record<PresenceState, number>>;
}

interface RosterGroup {
  /** Null for leads that set no group. */
  workGroup: string | null;
  leads: RosterLead[];
}

export interface Roster {
  /** Agents with presence on, lead or helper: waiting first, then by name. */
  presence: RosterEntry[];
  /** Every lead, by work group, then waiting first and by name. */
  groups: RosterGroup[];
  /** The agents without presence on, counted under their lead (the lead included when its own
   *  presence is off). */
  quiet: { count: number; byLead: { lead: string; name: string; count: number }[] };
  /** Every agent in the roster. */
  total: number;
}

export interface RosterInput {
  /** The launch tree of each team, as `useAgentListTrees` has it. */
  trees: ReadonlyMap<string, readonly AgentTreeNode[]>;
  presence: PresenceBySession;
  progressOf?: (session: string) => SessionProgress | null;
  /** The group the agent set itself, if any. */
  workGroupOf: (node: AgentTreeNode) => string | null;
  presenceOn: (session: string) => boolean;
  locate: (node: AgentTreeNode, presence: AgentPresence | null) => PresenceLocation;
}

const byWaitingThenName = (a: RosterEntry, b: RosterEntry) =>
  Number(b.waiting || b.item.state === "needs") - Number(a.waiting || a.item.state === "needs") ||
  a.item.persona.name.localeCompare(b.item.persona.name);

export function buildRoster(input: RosterInput): Roster {
  const leads: RosterLead[] = [];
  const all: RosterEntry[] = [];

  const entryOf = (node: AgentTreeNode, lead: string, inherited: string | null): RosterEntry => {
    const session = node.row.sessionId ?? node.row.handle;
    const presence = input.presence[session] ?? null;
    const item = presenceItemOf({
      row: { ...node.row, storyId: node.story?.storyId ?? node.row.story ?? null },
      presence,
      progress: input.progressOf?.(session) ?? null,
    });
    return {
      item,
      location: input.locate(node, presence),
      workGroup: input.workGroupOf(node) ?? inherited,
      presenceOn: input.presenceOn(item.session),
      waiting: false,
      lead,
    };
  };

  const helpersOf = (node: AgentTreeNode, lead: string, group: string | null): RosterEntry[] =>
    node.children
      .filter((child) => child.row.alive)
      .flatMap((child) => {
        const entry = entryOf(child, lead, group);
        return [entry, ...helpersOf(child, lead, entry.workGroup)];
      });

  for (const nodes of input.trees.values()) {
    for (const node of nodes) {
      if (!node.row.alive) continue;
      const own = entryOf(node, "", null);
      const session = own.item.session;
      const helpers = helpersOf(node, session, own.workGroup);
      const helperStates: RosterLead["helperStates"] = {};
      for (const h of helpers) helperStates[h.item.state] = (helperStates[h.item.state] ?? 0) + 1;
      const lead: RosterLead = {
        ...own,
        lead: session,
        waiting: own.item.state === "needs" || helpers.some((h) => h.item.state === "needs"),
        helpers,
        helperStates,
      };
      leads.push(lead);
      all.push(lead, ...helpers);
    }
  }

  const grouped = new Map<string | null, RosterLead[]>();
  for (const lead of leads) {
    const list = grouped.get(lead.workGroup) ?? [];
    list.push(lead);
    grouped.set(lead.workGroup, list);
  }
  const groups = [...grouped.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([workGroup, list]) => ({ workGroup, leads: list.sort(byWaitingThenName) }));

  const byLead = leads
    .map((lead) => ({
      lead: lead.item.session,
      name: lead.item.persona.name,
      count: [lead, ...lead.helpers].filter((e) => !e.presenceOn).length,
    }))
    .filter((q) => q.count > 0);

  return {
    presence: all.filter((e) => e.presenceOn).sort(byWaitingThenName),
    groups,
    quiet: { count: byLead.reduce((n, q) => n + q.count, 0), byLead },
    total: all.length,
  };
}
