// SPDX-License-Identifier: MIT
/**
 * The presence roster over a synthetic launch tree: each entry's location, state, group and
 * waiting mark; leads with their helpers rolled up; helpers in their lead's group unless they set
 * their own; presence agents first and the rest as a quiet count by lead.
 */
import { describe, expect, it } from "vitest";

import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import type { AgentSessionRow } from "@/tauri/commands";

import type { PresenceLocation } from "./presence-location";
import { applyActionEvent, type PresenceBySession } from "./presence-model";
import { buildRoster, type RosterInput } from "./presence-roster";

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
    avatar: null,
    agentRevision: null,
    ...over,
  }) as AgentSessionRow;

const node = (
  session: string,
  over: Partial<AgentSessionRow> = {},
  children: AgentTreeNode[] = [],
): AgentTreeNode => ({ row: row(session, over), story: null, workspace: null, children });

const at = (teamKey: string, workspaceId: string, tileKey: string): PresenceLocation => ({
  teamKey,
  workspaceId,
  tileKey,
  scopeId: teamKey,
  cell: tileKey,
  source: "session",
});

/** Every agent in workspace `ws-<team>`, its tile its own session. */
const byTeam = (n: AgentTreeNode) =>
  at(n.row.handle.split("/")[0]!, `ws-${n.row.sessionId}`, `agent:${n.row.sessionId}`);

function roster(trees: Record<string, AgentTreeNode[]>, over: Partial<RosterInput> = {}) {
  return buildRoster({
    trees: new Map(Object.entries(trees)),
    presence: {},
    workGroupOf: (n) => n.row.workGroup ?? null,
    presenceOn: () => false,
    locate: byTeam,
    ...over,
  });
}

describe("the presence roster", () => {
  it("gives each agent in three workspaces its place, state and group, and marks the waiting ones", () => {
    const r = roster({
      a: [node("ada", { workGroup: "launch" })],
      b: [node("bo", { effectiveStatus: "awaiting-answer", needsYouKind: "question" })],
      c: [node("cy", { effectiveStatus: "thinking" })],
    });
    const entries = r.groups.flatMap((g) => g.leads);
    const of = (s: string) => entries.find((e) => e.item.session === s)!;
    expect(of("ada").location).toMatchObject({ workspaceId: "ws-ada", tileKey: "agent:ada" });
    expect(of("ada").workGroup).toBe("launch");
    expect(of("bo").item.state).toBe("needs");
    expect(of("bo").waiting).toBe(true);
    expect(of("bo").item.waiting?.reason).toBe("question");
    expect(of("cy").item.state).toBe("thinking");
    expect(of("cy").waiting).toBe(false);
    expect(r.total).toBe(3);
  });

  it("lists leads only, with helpers rolled up and counted, and a helper's wait on its lead", () => {
    const r = roster({
      a: [
        node("lead", {}, [
          node("h1", {
            launcher: "team/lead",
            effectiveStatus: "awaiting-answer",
            needsYouKind: "permission",
          }),
          node("h2", { launcher: "team/lead" }, [node("h3", { launcher: "team/h2" })]),
          node("gone", { launcher: "team/lead", alive: false }),
        ]),
      ],
    });
    expect(r.groups.flatMap((g) => g.leads).map((l) => l.item.session)).toEqual(["lead"]);
    const lead = r.groups[0]!.leads[0]!;
    expect(lead.helpers.map((h) => h.item.session)).toEqual(["h1", "h2", "h3"]);
    expect(lead.helperStates).toEqual({ needs: 1, working: 2 });
    expect(lead.waiting).toBe(true);
    // The helper says why it waits, but shows no mark of its own.
    const h1 = lead.helpers[0]!;
    expect(h1.waiting).toBe(false);
    expect(h1.item.waiting?.reason).toBe("permission");
    expect(h1.lead).toBe("lead");
    expect(r.total).toBe(4);
  });

  it("puts an agent that set a group and the two helpers it launched in that group", () => {
    const r = roster({
      a: [
        node("lead", { workGroup: "venue" }, [
          node("h1", { launcher: "team/lead" }),
          node("h2", { launcher: "team/lead" }),
        ]),
        node("solo"),
      ],
    });
    const venue = r.groups.find((g) => g.workGroup === "venue")!;
    const lead = venue.leads[0]!;
    expect([lead, ...lead.helpers].map((e) => [e.item.session, e.workGroup])).toEqual([
      ["lead", "venue"],
      ["h1", "venue"],
      ["h2", "venue"],
    ]);
    // Groups come by name, and agents with none come last.
    expect(r.groups.map((g) => g.workGroup)).toEqual(["venue", null]);
  });

  it("keeps a helper's own group over its lead's", () => {
    const r = roster({
      a: [
        node("lead", { workGroup: "venue" }, [
          node("h1", { launcher: "team/lead", workGroup: "catering" }),
        ]),
      ],
    });
    expect(r.groups[0]!.leads[0]!.helpers[0]!.workGroup).toBe("catering");
  });

  it("at 50 agents with 3 on presence, lists the 3 and counts the rest quietly by lead", () => {
    const leads = Array.from({ length: 10 }, (_, i) =>
      node(
        `lead${i}`,
        {},
        Array.from({ length: 4 }, (_, j) => node(`lead${i}h${j}`, { launcher: `team/lead${i}` })),
      ),
    );
    const on = new Set(["lead0", "lead3h1", "lead7"]);
    const r = roster({ a: leads }, { presenceOn: (s) => on.has(s) });
    expect(r.total).toBe(50);
    expect(r.presence.map((e) => e.item.session).sort()).toEqual([...on].sort());
    expect(r.quiet.count).toBe(47);
    expect(r.quiet.byLead).toHaveLength(10);
    expect(r.quiet.byLead.find((q) => q.lead === "lead0")!.count).toBe(4);
    expect(r.quiet.byLead.find((q) => q.lead === "lead3")!.count).toBe(4);
    expect(r.quiet.byLead.find((q) => q.lead === "lead1")!.count).toBe(5);
  });

  it("lists waiting presence agents first", () => {
    const r = roster(
      {
        a: [
          node("amy"),
          node("zed", { effectiveStatus: "awaiting-answer", needsYouKind: "question" }),
        ],
      },
      { presenceOn: () => true },
    );
    expect(r.presence.map((e) => e.item.session)).toEqual(["zed", "amy"]);
  });

  it("takes the tile an agent last acted in from its presence", () => {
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
    const r = roster(
      { a: [node("ada")] },
      {
        presence,
        locate: (n, p) => ({
          ...byTeam(n),
          tileKey: p?.tile ?? null,
          source: p ? "action" : "session",
        }),
      },
    );
    expect(r.groups[0]!.leads[0]!.location).toMatchObject({ tileKey: "frame-7", source: "action" });
  });
});
