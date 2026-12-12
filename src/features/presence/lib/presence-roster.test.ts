// SPDX-License-Identifier: MIT
/**
 * The presence roster over synthetic session rows: a tree of roles, not sessions. Each entry's
 * place, state, group and waiting; lineage by the launcher's role, n levels deep, with the
 * subtree rolled up; a new session in a role refreshing its entry in place; groups inherited from
 * the parent role; presence roles first and the rest as a quiet count by lead.
 */
import { describe, expect, it } from "vitest";

import type { AgentSessionRow } from "@/tauri/commands";

import type { PresenceLocation } from "./presence-location";
import { applyActionEvent, type PresenceBySession } from "./presence-model";
import { buildRoster, roleKeyOfRow, type RosterInput } from "./presence-roster";

const row = (session: string, over: Partial<AgentSessionRow> = {}): AgentSessionRow =>
  ({
    handle: `team/${session}`,
    sessionId: session,
    kind: "interactive",
    alive: true,
    displayName: session,
    effectiveStatus: "running",
    needsYouKind: null,
    launcher: null,
    startedWith: null,
    startedAtMs: 1,
    avatar: null,
    agentRevision: null,
    ...over,
  }) as AgentSessionRow;

const at = (r: AgentSessionRow): PresenceLocation => ({
  teamKey: "t",
  workspaceId: `ws-${r.sessionId}`,
  tileKey: `agent:${r.sessionId}`,
  scopeId: "t",
  cell: `ws-${r.sessionId}`,
  source: "session",
});

function roster(rows: AgentSessionRow[], over: Partial<RosterInput> = {}) {
  return buildRoster({
    rows,
    presence: {},
    presenceOn: () => false,
    locate: at,
    // The host's needs-you set for these fixtures: the rows awaiting an answer, as questions.
    waiting: new Map(
      rows
        .filter((r) => r.effectiveStatus === "awaiting-answer")
        .map((r) => [r.sessionId ?? r.handle, { kind: "question" as const, question: null }]),
    ),
    ...over,
  });
}
const leadsOf = (r: ReturnType<typeof roster>) => r.groups.flatMap((g) => g.leads);

describe("the presence roster", () => {
  it("gives each agent in three workspaces its place, state and group, and marks the waiting ones", () => {
    const r = roster([
      row("ada", { workGroup: "launch" }),
      row("bo", { effectiveStatus: "awaiting-answer", needsYouKind: "question" }),
      row("cy", { effectiveStatus: "thinking" }),
    ]);
    const of = (key: string) => leadsOf(r).find((e) => e.role.key === key)!;
    expect(of("team/ada").location).toMatchObject({ workspaceId: "ws-ada", tileKey: "agent:ada" });
    expect(of("team/ada").workGroup).toBe("launch");
    expect(of("team/bo").waiting).toBe(true);
    expect(of("team/bo").item.waiting?.reason).toBe("question");
    expect(of("team/cy").item.state).toBe("thinking");
    expect(of("team/cy").waiting).toBe(false);
    expect(r.total).toBe(3);
  });

  it("is a tree of roles by the launcher's role, n levels deep, each node rolling up its subtree", () => {
    const r = roster([
      row("lead"),
      row("dev", { launcher: "team/lead" }),
      row("helper", {
        launcher: "team/dev",
        effectiveStatus: "awaiting-answer",
        needsYouKind: "permission",
      }),
      row("gone", { launcher: "team/lead", alive: false }),
    ]);
    const [lead] = leadsOf(r);
    expect(leadsOf(r)).toHaveLength(1);
    expect(lead!.role).toEqual({ key: "team/lead", parentKey: null });
    const [dev] = lead!.children;
    expect(dev!.role).toEqual({ key: "team/dev", parentKey: "team/lead" });
    expect(dev!.children.map((c) => c.role.key)).toEqual(["team/helper"]);
    expect(lead!.rollup).toEqual({ count: 2, states: { working: 1, waiting: 1 }, waiting: true });
    expect(dev!.rollup.waiting).toBe(true);
    // The helper waits itself; the person's mark is the lead's rollup.
    expect(dev!.children[0]!.waiting).toBe(true);
    expect(lead!.waiting).toBe(false);
    expect(dev!.children[0]!.lead).toBe("team/lead");
    expect(r.total).toBe(3);
  });

  it("keys a role by its claimed role, refreshing the entry in place when a new session takes it", () => {
    const r = roster(
      [
        row("old", { queueRole: "reviewer", alive: false, startedAtMs: 1 }),
        row("new", { queueRole: "reviewer", startedAtMs: 5 }),
        // Launched by the reviewer's earlier session: still the reviewer's child.
        row("qa", { launcher: "team/old" }),
      ],
      { firstSessionOf: (role) => (role === "reviewer" ? "old" : null) },
    );
    const [reviewer] = leadsOf(r);
    expect(leadsOf(r)).toHaveLength(1);
    expect(reviewer!.role.key).toBe("reviewer");
    expect(reviewer!.currentSession).toBe("new");
    expect(reviewer!.freshContext).toBe(true);
    expect(reviewer!.children.map((c) => c.role)).toEqual([
      { key: "team/qa", parentKey: "reviewer" },
    ]);
    expect(roleKeyOfRow({ handle: "team/x", queueRole: "  " })).toBe("team/x");
  });

  it("lists a role's running sessions newest first, and no fresh context on its first", () => {
    const r = roster([
      row("a1", { handle: "team/a", startedAtMs: 1 }),
      row("a2", { handle: "team/a", startedAtMs: 9 }),
    ]);
    const [a] = leadsOf(r);
    expect(a!.sessions).toEqual(["a2", "a1"]);
    expect(a!.freshContext).toBe(false);
  });

  it("puts a role that set a group and the two roles it launched in that group", () => {
    const r = roster([
      row("lead", { workGroup: "venue" }),
      row("h1", { launcher: "team/lead" }),
      row("h2", { launcher: "team/lead", workGroup: "catering" }),
      row("solo"),
    ]);
    const venue = r.groups.find((g) => g.workGroup === "venue")!;
    const lead = venue.leads[0]!;
    expect([lead, ...lead.children].map((e) => [e.role.key, e.workGroup])).toEqual([
      ["team/lead", "venue"],
      ["team/h1", "venue"],
      ["team/h2", "catering"],
    ]);
    expect(r.groups.map((g) => g.workGroup)).toEqual(["venue", null]);
  });

  it("at 50 agents with 3 on presence, lists the 3 and counts the rest quietly by lead", () => {
    const rows = Array.from({ length: 10 }, (_, i) => [
      row(`lead${i}`),
      ...Array.from({ length: 4 }, (_, j) => row(`lead${i}h${j}`, { launcher: `team/lead${i}` })),
    ]).flat();
    const on = new Set(["team/lead0", "team/lead3h1", "team/lead7"]);
    const r = roster(rows, { presenceOn: (key) => on.has(key) });
    expect(r.total).toBe(50);
    expect(r.presence.map((e) => e.role.key).sort()).toEqual([...on].sort());
    expect(r.quiet.count).toBe(47);
    expect(r.quiet.byLead).toHaveLength(10);
    expect(r.quiet.byLead.find((q) => q.lead === "team/lead0")!.count).toBe(4);
    expect(r.quiet.byLead.find((q) => q.lead === "team/lead3")!.count).toBe(4);
    expect(r.quiet.byLead.find((q) => q.lead === "team/lead1")!.count).toBe(5);
  });

  it("lists waiting presence roles first", () => {
    const r = roster(
      [row("amy"), row("zed", { effectiveStatus: "awaiting-answer", needsYouKind: "question" })],
      { presenceOn: () => true },
    );
    expect(r.presence.map((e) => e.role.key)).toEqual(["team/zed", "team/amy"]);
  });

  it("takes the tile a role last acted in from its current session's presence", () => {
    const presence: PresenceBySession = applyActionEvent(
      {},
      {
        kind: "view-action",
        phase: "finished",
        tile: "frame-7",
        app: "mail",
        what: "open",
        by: { agent: "ada", session: "ada" },
        at: 1,
      },
    );
    const r = roster([row("ada")], {
      presence,
      locate: (n, p) => ({ ...at(n), tileKey: p?.tile ?? null, source: p ? "action" : "session" }),
    });
    expect(leadsOf(r)[0]!.location).toMatchObject({ tileKey: "frame-7", source: "action" });
  });

  it("makes each role a lead when launches loop", () => {
    const r = roster([row("a", { launcher: "team/b" }), row("b", { launcher: "team/a" })]);
    expect(r.total).toBe(2);
    expect(leadsOf(r).length + leadsOf(r).flatMap((l) => l.children).length).toBe(2);
  });
});
