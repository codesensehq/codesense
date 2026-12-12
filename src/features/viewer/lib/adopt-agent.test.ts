// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import { FOREMAN_AGENT_KEY, FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import {
  createNamedWorkspace,
  ensureForemanWorkspace,
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
  setNamedWorkspaceAgents,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import {
  adoptedAgent,
  adoptionWorkspace,
  dropAdoption,
  namedWorkspaceOfSession,
  recordAdoption,
} from "./adopt-agent";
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

describe("adoptionWorkspace", () => {
  it("is the current named workspace", async () => {
    const id = current("Sprint");
    expect(await adoptionWorkspace(TEAM)).toBe(id);
    expect(namedWorkspaceById("ws:untitled-1")).toBeUndefined();
  });

  it("opens a new Untitled workspace when none is open", async () => {
    expect(await adoptionWorkspace(TEAM)).toBe("ws:untitled-1");
  });

  it("opens a new Untitled workspace when the current one is the Foreman's", async () => {
    await ensureForemanWorkspace({ agentKey: FOREMAN_AGENT_KEY, cwd: "/docs" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: FOREMAN_WORKSPACE_ID } });
    expect(await adoptionWorkspace(TEAM)).toBe("ws:untitled-1");
  });

  it("opens a new Untitled workspace when the current one is a story's", async () => {
    const id = createNamedWorkspace({ name: "Story", storyId: "story-1", createdBy: "person" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: id } });
    expect(await adoptionWorkspace(TEAM)).toBe("ws:untitled-1");
  });

  it("opens a new Untitled workspace when a story's worktree is current", async () => {
    const story = { id: "w-story", kind: "story", storyId: "story-1", cwd: "/wt", status: "ready" };
    useViewerStore.setState({
      workspaces: { [TEAM]: [story] as never },
      activeWorkspace: { [TEAM]: "w-story" },
    });
    expect(await adoptionWorkspace(TEAM)).toBe("ws:untitled-1");
  });

  it("joins a workspace the Foreman made: only the Foreman workspace is the Foreman's", async () => {
    const id = createNamedWorkspace({ name: "Plan", createdBy: { agentSession: "fs" } });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: id } });
    useAgentListProjectionStore.setState({
      sessions: [agent({ sessionId: "fs", agentRevision: "codesense/foreman-claude@2" })],
    });
    expect(await adoptionWorkspace(TEAM)).toBe(id);
  });
});

describe("recordAdoption", () => {
  it("records the agent as not launched there, and the record places its session", () => {
    const id = current("Sprint");
    recordAdoption(id, agent(), "s1");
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
    expect(namedWorkspaceOfSession("s1")).toBe(id);
    dropAdoption(id, "s1");
    expect(namedWorkspaceById(id)?.agents).toEqual([]);
    expect(namedWorkspaceOfSession("s1")).toBeUndefined();
  });

  it("places a session launched in one workspace there before one it was adopted into", () => {
    const adopted = current("Adopted");
    const launched = createNamedWorkspace({ name: "Launched", createdBy: "person" });
    recordAdoption(adopted, agent(), "s1");
    setNamedWorkspaceAgents(launched, [
      { agentKey: "acme/dev", cwd: "/r", sessionId: "s1", launchedHere: true },
    ]);
    expect(namedWorkspaceOfSession("s1")).toBe(launched);
  });
});

describe("adoptedAgent", () => {
  it("keeps an earlier record's names and clears launchedHere", () => {
    const prior = {
      agentKey: "acme/dev",
      cwd: "/a",
      name: "Mine",
      sessionId: "s1",
      resumeArgs: ["--resume", "c1"],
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
