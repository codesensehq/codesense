// SPDX-License-Identifier: MIT
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { useDashboardStreamStore } from "@/shared/stores/dashboard-stream-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import packets from "../../../../tests/fixtures/effective-status-seam.json";
import { describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() => ({
  callbacks: new Map<string, (value: any) => void>(),
  watch: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("@/features/dashboard/lib/live-hub", () => ({
  liveHub: {
    watch: (topic: string, _key: string, callback: (value: any) => void) => {
      transport.watch(topic);
      transport.callbacks.set(topic, callback);
      return transport.stop;
    },
  },
}));
import {
  agentListUpdate,
  joinAgentList,
  watchAgentList,
  useAgentListProjectionStore,
} from "./agent-list-projection";
import type { AgentSessionRow } from "@/tauri/commands";

const session = (handle: string): AgentSessionRow => ({
  handle,
  sessionId: `sid-${handle}`,
  kind: "registered",
  alive: true,
  backgrounded: false,
  startedWith: null,
  startedAtMs: 1,
  launcher: null,
  lastOutputMs: null,
});
describe("agentList owner joins", () => {
  it("follows server parent references and order even when names and unread change", () => {
    const refs = [
      {
        id: "worker",
        sessionRef: "worker",
        inboxRef: "counts:team:acme/dev",
        teamKey: "acme:dev",
        parentId: "lead",
        parentSource: "chosen",
        order: 1,
        workspaceRef: null,
        storyRef: null,
        workspaceRank: 0,
      },
      {
        id: "lead",
        sessionRef: "lead",
        inboxRef: "counts:team:acme/dev",
        teamKey: "acme:dev",
        parentId: null,
        parentSource: null,
        order: 0,
        workspaceRef: null,
        storyRef: null,
        workspaceRank: 0,
      },
    ];
    const rows = [session("worker"), session("lead")];
    const first = joinAgentList(refs, rows, {}, {});
    expect(first.get("acme:dev")?.[0].row.handle).toBe("lead");
    expect(first.get("acme:dev")?.[0].children[0].row.handle).toBe("worker");
    const next = joinAgentList(refs, [{ ...rows[0], displayName: "Changed" }, rows[1]], {}, {});
    expect(next.get("acme:dev")?.[0].children[0].row.displayName).toBe("Changed");
    expect(next.get("acme:dev")?.[0].children[0].parentSource).toBe("chosen");
  });
  it("joins a workspace by the server reference rather than guessing from the tab", () => {
    const refs = [
      {
        id: "row",
        sessionRef: "worker",
        inboxRef: "counts:team:acme/dev",
        teamKey: "acme:dev",
        parentId: null,
        parentSource: null,
        order: 0,
        workspaceRef: "canonical",
        storyRef: null,
        workspaceRank: 0,
      },
    ];
    const nodes = joinAgentList(
      refs,
      [session("worker")],
      { "acme:dev": [{ id: "canonical", kind: "generic", cwd: "/wt/right", status: "ready" }] },
      {},
    );
    expect(nodes.get("acme:dev")?.[0].workspace?.id).toBe("canonical");
  });
});

it("joins two teams' same handle by distinct process references", () => {
  const refs = [
    {
      id: "a",
      sessionRef: "sid-a",
      inboxRef: "a",
      teamKey: "org:a",
      parentId: null,
      parentSource: null,
      order: 0,
      workspaceRef: null,
      storyRef: null,
      workspaceRank: 0,
    },
    {
      id: "b",
      sessionRef: "sid-b",
      inboxRef: "b",
      teamKey: "org:b",
      parentId: null,
      parentSource: null,
      order: 1,
      workspaceRef: null,
      storyRef: null,
      workspaceRank: 0,
    },
  ];
  const owners = [
    { ...session("twin"), sessionId: "sid-a", displayName: "Alpha" },
    { ...session("twin"), sessionId: "sid-b", displayName: "Beta" },
  ];
  const joined = joinAgentList(refs, owners, {}, {});
  expect(joined.get("org:a")?.[0].row.displayName).toBe("Alpha");
  expect(joined.get("org:b")?.[0].row.displayName).toBe("Beta");
});

it("shares subscriptions and joins inbox changes into the existing process owners", () => {
  transport.watch.mockClear();
  transport.stop.mockClear();
  useAgentListProjectionStore.setState({ sessions: null, references: [], partial: true });
  const first = watchAgentList();
  const second = watchAgentList();
  try {
    expect(transport.watch).toHaveBeenCalledTimes(3);
    transport.callbacks.get("sessions")!({
      snapshot: [{ ...session("worker"), id: "sid-worker", team: { org: "org", team: "a" } }],
    });
    const original = useAgentListProjectionStore.getState().sessions![0];
    transport.callbacks.get("inbox")!({
      snapshot: [
        {
          id: "counts:team:org/a",
          rowType: "counts",
          team: { org: "org", team: "a" },
          humanUnread: 0,
          recipients: { worker: 3 },
          needsYouBySender: {},
          sessions: {
            worker: { team: { org: "org", team: "a" }, unread: 3, groupUnread: 2, groupReadId: 7 },
          },
        },
      ],
    });
    const changed = useAgentListProjectionStore.getState().sessions![0];
    expect(changed).not.toBe(original);
    expect(changed).toMatchObject({
      id: "sid-worker",
      handle: "worker",
      unread: 3,
      groupUnread: 2,
      groupReadId: 7,
    });
    transport.callbacks.get("sessions")!({ snapshot: [{ ...original }] });
    expect(useAgentListProjectionStore.getState().sessions![0]).toBe(changed);
    first();
    expect(transport.stop).not.toHaveBeenCalled();
  } finally {
    second();
  }
  expect(transport.stop).toHaveBeenCalledTimes(3);
});

it("receives Rust supervision outcomes into existing managed consumers and dashboard subscribers", () => {
  const owner = packets.steps[0].sessionDeltas
    .flatMap((delta) => delta.upserts as unknown as AgentSessionRow[])
    .find((row) => row.id === "scale-49")!;
  expect(owner.managedState).toBe("needs-attention");
  useManagedSessionStore.setState({ states: { "scale-49": "running" } });
  const receive = vi.fn((..._args: unknown[]) => {
    expect(useManagedSessionStore.getState().states["scale-49"]).toBe("needs-attention");
  });
  const stop = useDashboardStreamStore
    .getState()
    .subscribe({ kind: "session", sessionId: "scale-49" }, receive);
  useAgentListProjectionStore.setState({ sessions: [owner] });
  expect(useManagedSessionStore.getState().states["scale-49"]).toBe("needs-attention");
  expect(receive).toHaveBeenCalledOnce();
  expect(receive.mock.calls[0][0]).toEqual([
    { origin: "session", kind: "session", sessionId: "scale-49", status: "needs-attention" },
  ]);
  useAgentListProjectionStore.setState({ sessions: [{ ...owner, lastOutputMs: 123 }] });
  expect(receive).toHaveBeenCalledOnce();
  useManagedSessionStore
    .getState()
    .addPendingAsk({ sessionId: "scale-49", correlationId: "new-ask", question: "Which target?" });
  useAgentListProjectionStore.setState({ sessions: [{ ...owner, unread: 2 }] });
  expect(useManagedSessionStore.getState().states["scale-49"]).toBe("awaiting-answer");
  expect(receive).toHaveBeenCalledOnce();
  stop();
});

it("records provider output timestamps as the source of session activity", () => {
  const recordOutput = vi.spyOn(useAgentStateStore.getState(), "recordOutput");
  useAgentListProjectionStore.setState({ sessions: null });
  useAgentListProjectionStore.setState({
    sessions: [{ ...session("worker"), lastOutputMs: 1234 }],
  });
  expect(recordOutput).toHaveBeenCalledWith("sid-worker", 1234);
  recordOutput.mockRestore();
  useAgentListProjectionStore.setState({ sessions: null });
});

it("uses a session map when reconciling large owner snapshots", () => {
  const rows = Array.from({ length: 220 }, (_, index) => ({
    ...session(`worker-${index}`),
    sessionId: `sid-${index}`,
    id: `id-${index}`,
    managedState: "running" as const,
  }));
  const previous = new Proxy(rows, {
    get(target, key, receiver) {
      if (key === "find") throw new Error("previous sessions must be indexed once");
      const value = Reflect.get(target, key, receiver);
      return key === Symbol.iterator && typeof value === "function" ? value.bind(target) : value;
    },
  }) as typeof rows;
  useAgentListProjectionStore.setState({ sessions: null });
  useAgentListProjectionStore.setState({ sessions: previous });
  expect(() => useAgentListProjectionStore.setState({ sessions: rows })).not.toThrow();
  useAgentListProjectionStore.setState({ sessions: null });
});

it("logs, once, the first references and how many are the home team's", async () => {
  const { logger } = await import("@/shared/lib/logger");
  const info = vi.spyOn(logger, "info");
  const stop = watchAgentList();
  try {
    const state = { rowType: "state", ready: false, homeTeam: "org:a", teamOrder: ["org:a"] };
    const rows = [
      state,
      { sessionRef: "s1", teamKey: "org:a" },
      { sessionRef: "s2", teamKey: "org:b" },
    ];
    transport.callbacks.get("agentList")!({ snapshot: rows });
    transport.callbacks.get("agentList")!({ snapshot: rows });
    const lines = info.mock.calls.filter(([, line]) => String(line).includes("first references"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([
      "boot",
      expect.stringMatching(
        /^agents list first references: \d+ ms after the window loaded \(2, 1 in home team org:a\)$/,
      ),
    ]);
  } finally {
    stop();
    info.mockRestore();
  }
});

describe("an agent-list change keeps what it did not change", () => {
  const state = { rowType: "state", ready: true, homeTeam: "acme:dev", teamOrder: ["acme:dev"] };
  const ref = { sessionRef: "s1", teamKey: "acme:dev" };
  const spend = { rowType: "spend", scopeKind: "team", key: "acme:dev", spend: { capUsd: 5 } };
  const cost = (costUsd: number) => ({ rowType: "sessionCost", sessionRef: "s1", costUsd });
  const empty = { spend: {}, sessionCost: {}, homeTeam: null, teamOrder: [], references: [] };

  it("a new cost leaves the references, order and spend as they were", () => {
    const first = agentListUpdate(empty, [state, ref, spend, cost(1)] as never);
    // The hub keeps the rows a change did not touch: only the cost row is new.
    const second = agentListUpdate(first as never, [state, ref, spend, cost(2)] as never);
    expect(second.references).toBe(first.references);
    expect(second.teamOrder).toBe(first.teamOrder);
    expect(second.spend).toBe(first.spend);
    expect(second.sessionCost).not.toBe(first.sessionCost);
    expect(second.sessionCost).toEqual({ s1: { costUsd: 2, unpricedModels: undefined } });
  });

  it("carries why the roster couldn't be read, and clears it on a full read", () => {
    const failed = { ...state, ready: false, rosterError: "team state is busy" };
    const first = agentListUpdate(empty, [failed, ref] as never);
    expect(first.error).toBe("team state is busy");
    expect(first.partial).toBe(true);
    const second = agentListUpdate(first as never, [state, ref] as never);
    expect(second.error).toBeNull();
    expect(second.partial).toBe(false);
  });

  it("the same rows again keep every fact as it was", () => {
    const rows = [state, ref, spend, cost(1)] as never;
    const first = agentListUpdate(empty, rows);
    const second = agentListUpdate(first as never, rows);
    for (const key of ["spend", "sessionCost", "teamOrder", "references"] as const)
      expect(second[key]).toBe(first[key]);
  });
});
