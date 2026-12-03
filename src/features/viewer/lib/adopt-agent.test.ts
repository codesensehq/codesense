// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

const show = vi.hoisted(() => ({
  plan: { kind: "adopt" } as { kind: string },
  showAgent: vi.fn(),
}));
vi.mock("./show-agent", () => ({
  readShowInputs: () => ({}),
  resolveAgentShow: () => show.plan,
  showAgent: show.showAgent,
}));

import {
  createNamedWorkspace,
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
  setNamedWorkspaceAgents,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import { adoptAgentIntoWorkspace, adoptedAgent, isForemanWorkspace } from "./adopt-agent";
import { useAgentListProjectionStore } from "./agent-list-projection";

const TEAM = "acme:default";

function agent(over: Partial<AgentSessionRow> = {}): AgentSessionRow {
  return {
    handle: "dev-1",
    sessionId: "s1",
    kind: "claude",
    alive: true,
    agentRevision: "acme/dev@3",
    workspace: "/repo/wt",
    displayName: "Dev",
    ...over,
  } as AgentSessionRow;
}

const initial = useViewerStore.getState();
const initialProjection = useAgentListProjectionStore.getState();
beforeEach(() => {
  resetNamedWorkspacesForTests();
  show.plan = { kind: "adopt" };
  show.showAgent.mockReset().mockResolvedValue({ shown: "adopted" });
  useViewerStore.setState({ openWorkspace: vi.fn() });
});
afterEach(() => {
  resetNamedWorkspacesForTests();
  useViewerStore.setState(initial, true);
  useAgentListProjectionStore.setState(initialProjection, true);
});

function current(name: string): string {
  const id = createNamedWorkspace({ name, cwd: "/team", createdBy: "person" });
  useViewerStore.setState({ activeWorkspace: { [TEAM]: id } });
  return id;
}

describe("adoptAgentIntoWorkspace", () => {
  it("records the agent as not launched here before its tab moves into the current workspace", async () => {
    const id = current("Sprint");
    show.showAgent.mockImplementation(async () => {
      expect(namedWorkspaceById(id)?.agents).toEqual([
        expect.objectContaining({ sessionId: "s1", launchedHere: false }),
      ]);
      return { shown: "adopted" };
    });
    await adoptAgentIntoWorkspace(TEAM, agent());
    expect(show.showAgent).toHaveBeenCalledWith(expect.anything(), { teamKey: TEAM, into: id });
    expect(namedWorkspaceById(id)?.agents).toEqual([
      {
        agentKey: "acme/dev",
        cwd: "/repo/wt",
        name: "Dev",
        sessionId: "s1",
        handle: "dev-1",
        launchedHere: false,
      },
    ]);
  });

  it("opens a new Untitled workspace when none is open", async () => {
    await adoptAgentIntoWorkspace(TEAM, agent());
    expect(show.showAgent).toHaveBeenCalledWith(expect.anything(), {
      teamKey: TEAM,
      into: "ws:untitled-1",
    });
    expect(namedWorkspaceById("ws:untitled-1")?.agents[0]).toMatchObject({ launchedHere: false });
  });

  it("opens a new Untitled workspace when the current one is the Foreman's", async () => {
    const id = current("Foreman");
    setNamedWorkspaceAgents(id, [{ agentKey: "codesense/foreman-claude", cwd: "/team" }]);
    await adoptAgentIntoWorkspace(TEAM, agent());
    expect(show.showAgent).toHaveBeenCalledWith(expect.anything(), {
      teamKey: TEAM,
      into: "ws:untitled-1",
    });
    expect(namedWorkspaceById(id)?.agents).toHaveLength(1);
  });

  it("only shows an agent it can't adopt, recording nothing", async () => {
    const id = current("Sprint");
    show.plan = { kind: "remote-tabless" };
    show.showAgent.mockResolvedValue({ notShown: "remote" });
    await adoptAgentIntoWorkspace(TEAM, agent());
    expect(show.showAgent).toHaveBeenCalledWith(expect.anything(), { teamKey: TEAM });
    expect(namedWorkspaceById(id)?.agents).toEqual([]);
  });

  it("drops the record when the tab never came in", async () => {
    const id = current("Sprint");
    show.showAgent.mockResolvedValue({ notShown: "superseded" });
    await adoptAgentIntoWorkspace(TEAM, agent());
    expect(namedWorkspaceById(id)?.agents).toEqual([]);
  });
});

describe("adoptedAgent", () => {
  it("keeps an earlier record's names and clears launchedHere", () => {
    const prior = {
      agentKey: "acme/dev",
      cwd: "/a",
      name: "Mine",
      sessionId: "s1",
      cliSessionId: "c1",
      launchedHere: true,
    };
    expect(adoptedAgent(agent(), "s1", "/team", prior)).toEqual({
      ...prior,
      handle: "dev-1",
      launchedHere: false,
    });
  });

  it("records a plain terminal at the workspace's folder", () => {
    expect(
      adoptedAgent(agent({ agentRevision: null, workspace: null, displayName: null }), "s1", "/t"),
    ).toEqual({
      agentKey: "terminal",
      cwd: "/t",
      sessionId: "s1",
      handle: "dev-1",
      launchedHere: false,
    });
  });
});

describe("isForemanWorkspace", () => {
  it("is the Foreman's when the Foreman made it", () => {
    const id = createNamedWorkspace({ name: "Plan", createdBy: { agentSession: "fs" } });
    const foreman = agent({ sessionId: "fs", agentRevision: "codesense/foreman-claude@2" });
    expect(isForemanWorkspace(id, [foreman])).toBe(true);
    expect(isForemanWorkspace(id, [agent({ sessionId: "fs" })])).toBe(false);
  });
});
