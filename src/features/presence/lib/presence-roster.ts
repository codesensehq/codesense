// SPDX-License-Identifier: MIT
/**
 * The presence roster: every running agent in every workspace, as a tree of **roles**. Pure;
 * `usePresenceRoster` feeds it from the agents list's rows.
 *
 * - **A node is a role**, not a session: the role a session claimed (`queueRole`), which a later
 *   session can take over, else its tab's handle, which a refresh in that tab keeps. Its sessions
 *   sit under it: the current one (the newest running), and the earlier ones still listed. A new
 *   session in the same role refreshes the node in place: same key, face, place in the tree and
 *   chat, with `freshContext` set once its session is newer than the first the roster saw.
 * - **Lineage by role.** A role's parent is the role of the session that launched its current
 *   one. Roots are leads; the tree goes as deep as the launches go. Each node rolls up its
 *   subtree's states and whether any of it waits on the person; the person's mark is a lead's.
 * - **Work groups** are a role's (`work_group_set`); a role with none is in its parent's.
 *   Leads are grouped by work group, then waiting first and by name; no group comes last.
 * - **Presence first.** Roles with presence on are listed by themselves, waiting ones first; the
 *   rest are a quiet count, by lead.
 *
 * Each entry's item is {@link presenceItemOf}'s, so every surface draws an agent the same way.
 */
import type { AgentSessionRow, SessionProgress } from "@/tauri/commands";

import type { AgentWaiting } from "@/features/viewer/lib/agent-waiting";
import { presenceItemOf, type PresenceItem } from "./presence-item";
import type { PresenceLocation } from "./presence-location";
import type { AgentPresence, PresenceBySession, PresenceState } from "./presence-model";

/** The role a session works as: its claimed role, else its tab's handle. */
export const roleKeyOfRow = (row: Pick<AgentSessionRow, "queueRole" | "handle">): string =>
  row.queueRole?.trim() || row.handle;

export interface RosterEntry {
  /** The role this entry is: its key is the entry's identity. Null parent for a lead. */
  role: { key: string; parentKey: string | null };
  /** The session that works the role now. */
  currentSession: string;
  /** Its sessions still listed, newest first (the current one first). */
  sessions: string[];
  /** Its current session is newer than the first the roster saw for the role. */
  freshContext: boolean;
  item: PresenceItem;
  location: PresenceLocation;
  /** The role's own group, else the nearest ancestor's that has one. */
  workGroup: string | null;
  presenceOn: boolean;
  /** Its own state waits on the person. The person's mark is a lead's `rollup.waiting`. */
  waiting: boolean;
  /** The key of the lead (root) it is under; its own for a lead. */
  lead: string;
}

interface RosterNode extends RosterEntry {
  children: RosterNode[];
  /** Its subtree below it: how many roles, in each state, and whether any (it included) waits. */
  rollup: { count: number; states: Partial<Record<PresenceState, number>>; waiting: boolean };
}

interface RosterGroup {
  workGroup: string | null;
  leads: RosterNode[];
}

export interface Roster {
  /** Roles with presence on, lead or not: waiting first, then by name. */
  presence: RosterEntry[];
  /** Every lead with its tree, by work group. */
  groups: RosterGroup[];
  /** The roles without presence on, counted under their lead (the lead included when its own
   *  presence is off). */
  quiet: { count: number; byLead: { lead: string; name: string; count: number }[] };
  /** Every role in the roster. */
  total: number;
}

export interface RosterInput {
  /** The agents list's rows, running or not: ended rows still name a launcher's role. */
  rows: readonly AgentSessionRow[];
  presence: PresenceBySession;
  progressOf?: (session: string) => SessionProgress | null;
  presenceOn: (roleKey: string) => boolean;
  locate: (row: AgentSessionRow, presence: AgentPresence | null) => PresenceLocation;
  /** The host's needs-you set by session (`useAgentWaitingStore`): who waits on the person. */
  waiting?: ReadonlyMap<string, AgentWaiting>;
  /** The first session the roster saw working `roleKey`, if it saw one before. */
  firstSessionOf?: (roleKey: string) => string | null;
}

const sessionOf = (row: AgentSessionRow) => row.sessionId ?? row.handle;
const newestFirst = (a: AgentSessionRow, b: AgentSessionRow) =>
  (b.startedAtMs ?? 0) - (a.startedAtMs ?? 0);
const byWaitingThenName = (a: RosterEntry, b: RosterEntry) =>
  Number(b.waiting) - Number(a.waiting) || a.item.persona.name.localeCompare(b.item.persona.name);

export function buildRoster(input: RosterInput): Roster {
  // Every handle's role, ended sessions included, to place a launcher that has gone.
  const roleOfHandle = new Map(input.rows.map((r) => [r.handle, roleKeyOfRow(r)]));
  const byRole = new Map<string, AgentSessionRow[]>();
  for (const row of input.rows) {
    if (!row.alive) continue;
    const key = roleKeyOfRow(row);
    byRole.set(key, [...(byRole.get(key) ?? []), row]);
  }

  const entries = new Map<string, RosterEntry>();
  for (const [key, rows] of byRole) {
    const sorted = [...rows].sort(newestFirst);
    const current = sorted[0]!;
    const session = sessionOf(current);
    const presence = input.presence[session] ?? null;
    const launcher = current.launcher;
    const parent = launcher ? (roleOfHandle.get(launcher) ?? launcher) : null;
    const first = input.firstSessionOf?.(key) ?? null;
    const item = presenceItemOf({
      row: { ...current, storyId: current.story ?? null },
      presence,
      progress: input.progressOf?.(session) ?? null,
      waiting: input.waiting?.get(session) ?? input.waiting?.get(current.handle) ?? null,
    });
    entries.set(key, {
      role: { key, parentKey: parent && parent !== key ? parent : null },
      currentSession: session,
      sessions: sorted.map(sessionOf),
      freshContext: first !== null && first !== session,
      item,
      location: input.locate(current, presence),
      workGroup: current.workGroup?.trim() || null,
      presenceOn: input.presenceOn(key),
      waiting: item.waiting !== null,
      lead: key,
    });
  }

  // A role whose parent is not running is a lead.
  const childrenOf = new Map<string, string[]>();
  const roots: string[] = [];
  for (const [key, entry] of entries) {
    const parent = entry.role.parentKey;
    if (parent && entries.has(parent))
      childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), key]);
    else {
      entry.role.parentKey = null;
      roots.push(key);
    }
  }

  const seen = new Set<string>();
  const nodeOf = (key: string, lead: string, inherited: string | null): RosterNode => {
    seen.add(key);
    const entry = entries.get(key)!;
    const workGroup = entry.workGroup ?? inherited;
    const children = (childrenOf.get(key) ?? [])
      .filter((child) => !seen.has(child))
      .map((child) => nodeOf(child, lead, workGroup))
      .sort(byWaitingThenName);
    const states: Partial<Record<PresenceState, number>> = {};
    let count = 0;
    for (const child of children) {
      count += 1 + child.rollup.count;
      states[child.item.state] = (states[child.item.state] ?? 0) + 1;
      for (const [state, n] of Object.entries(child.rollup.states)) {
        states[state as PresenceState] = (states[state as PresenceState] ?? 0) + n;
      }
    }
    const waiting = entry.waiting || children.some((child) => child.rollup.waiting);
    return { ...entry, workGroup, lead, children, rollup: { count, states, waiting } };
  };
  const leads = roots.map((key) => nodeOf(key, key, null));
  // Roles launched in a loop have no root: each is a lead of its own.
  for (const key of entries.keys()) {
    if (seen.has(key)) continue;
    entries.get(key)!.role.parentKey = null;
    leads.push(nodeOf(key, key, null));
  }

  const all: RosterEntry[] = [];
  const walk = (node: RosterNode) => {
    all.push(node);
    node.children.forEach(walk);
  };
  leads.forEach(walk);

  const grouped = new Map<string | null, RosterNode[]>();
  for (const lead of leads)
    grouped.set(lead.workGroup, [...(grouped.get(lead.workGroup) ?? []), lead]);
  const leadOrder = (a: RosterNode, b: RosterNode) =>
    Number(b.rollup.waiting) - Number(a.rollup.waiting) ||
    a.item.persona.name.localeCompare(b.item.persona.name);
  const groups = [...grouped.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([workGroup, list]) => ({ workGroup, leads: list.sort(leadOrder) }));

  const byLead = leads
    .map((lead) => ({
      lead: lead.role.key,
      name: lead.item.persona.name,
      count: all.filter((e) => e.lead === lead.role.key && !e.presenceOn).length,
    }))
    .filter((q) => q.count > 0);

  return {
    presence: all.filter((e) => e.presenceOn).sort(byWaitingThenName),
    groups,
    quiet: { count: byLead.reduce((n, q) => n + q.count, 0), byLead },
    total: all.length,
  };
}
