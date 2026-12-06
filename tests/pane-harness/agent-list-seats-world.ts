// SPDX-License-Identifier: MIT
import type { PaneFixtures } from "./harness";

/** Seats with launch parents and workspaces, as the agent list's launch-tree specs mount them. */
export const TEAM = "fixture:dev";

export interface Seat {
  name: string;
  ws: string | null;
  parent?: string;
  status?: string;
  offline?: boolean;
}

export const SEATS: Seat[] = [
  { name: "Chief", ws: null },
  { name: "Lead A", ws: "wsA", parent: "Chief" },
  { name: "Lead B", ws: "wsB", parent: "Chief", status: "awaiting-answer" },
  { name: "Dev one", ws: "wsA", parent: "Lead A" },
  { name: "Dev two with a rather long name indeed", ws: "wsA", parent: "Dev one" },
  { name: "Dev three", ws: "wsA", parent: "Dev two with a rather long name indeed" },
  { name: "Dev four", ws: "wsA", parent: "Dev three", offline: true },
];

export interface WorldOptions {
  folds?: Record<string, boolean>;
  labels?: Record<string, string>;
}

export function world(
  seats: Seat[] = SEATS,
  width = 240,
  options: WorldOptions = {},
): PaneFixtures {
  const handle = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const wsIds = [...new Set(seats.map((s) => s.ws).filter(Boolean))] as string[];
  const sessions = seats.map((s, i) => ({
    id: `s${i}`,
    sessionId: `s${i}`,
    handle: handle(s.name),
    kind: "cli",
    alive: true,
    state: s.offline ? "offline" : "running",
    effectiveStatus: s.status ?? "running",
    needsYouKind: s.status === "awaiting-answer" ? "question" : null,
    pendingAsk: s.status === "awaiting-answer" ? "Which branch?" : null,
    team: { org: "fixture", team: "dev" },
    machine: s.offline ? "Build box" : "This Mac",
    machineId: s.offline ? "build-1" : "local",
    model: "opus",
    rowNames: { primary: s.name, secondary: "Developer", full: s.name },
    displayName: s.name,
    searchText: s.name,
    subagents: 0,
    launchedBy: s.parent ? handle(s.parent) : null,
  }));
  const idOf = (name?: string) => {
    const at = seats.findIndex((s) => s.name === name);
    return at < 0 ? null : `r${at}`;
  };
  const refs = seats.map((s, i) => {
    const parent = seats.find((p) => p.name === s.parent);
    return {
      id: `r${i}`,
      sessionRef: `s${i}`,
      inboxRef: "counts:team:fixture/dev",
      teamKey: TEAM,
      parentId: idOf(s.parent),
      parentSource: s.parent ? "launcher" : null,
      order: i,
      workspaceRef: s.ws,
      workspaceRank: s.ws ? wsIds.indexOf(s.ws) : 99,
      workspace: s.ws
        ? {
            id: s.ws,
            label: options.labels?.[s.ws] ?? `Work ${s.ws}`,
            kind: "story",
            storyStatus: "in-progress",
            stageLabel: "In progress",
            sourceRepoSlug: "fixture/repo",
          }
        : null,
      crewParentId: parent && parent.ws === s.ws ? idOf(s.parent) : null,
      crewOrder: i,
      crewLead: !parent || parent.ws !== s.ws,
    };
  });
  return {
    title: "Agents",
    slotId: "dock",
    width,
    height: 640,
    sessions,
    inbox: [
      {
        id: "counts:team:fixture/dev",
        rowType: "counts",
        team: { org: "fixture", team: "dev" },
        humanUnread: 0,
        recipients: {},
        sessions: {},
        needsYouBySender: {},
      },
    ],
    topics: {
      agentList: [
        ...refs,
        {
          id: "agentList:state",
          rowType: "state",
          order: Number.MAX_VALUE,
          ready: true,
          pane: { workspaceOrder: { [TEAM]: wsIds } },
          homeTeam: TEAM,
          teamOrder: [TEAM],
          teamNames: { [TEAM]: { org: "fixture", team: "dev" } },
        },
      ],
      "ui:dock": [{ id: "ui:dock", folds: options.folds ?? {}, selected: null, pins: {} }],
    },
  };
}
