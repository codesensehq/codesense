// SPDX-License-Identifier: MIT
/**
 * The Foreman workspace: made once over a load that worked, shown where a start lands and
 * wherever the Foreman is opened, and its agent started, resumed or left running as any saved
 * workspace's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flags.tiles }));

const backend = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  failList: false,
  puts: [] as string[],
}));
vi.mock("@/tauri/named-workspaces", () => ({
  tauriNamedWorkspaces: {
    list: async () => {
      if (backend.failList) throw new Error("unreadable");
      return [...backend.records.values()].map((r) => structuredClone(r));
    },
    put: async (record: { id: string }) => {
      backend.puts.push(record.id);
      backend.records.set(record.id, structuredClone(record));
    },
    delete: async (id: string) => void backend.records.delete(id),
  },
}));

const launches = vi.hoisted(() => ({
  named: vi.fn(async (..._args: unknown[]) => ({ sessionId: "s-foreman" })),
}));
vi.mock("@/features/dashboard/components/dashboard-launch-controller", () => ({
  connectNamedAgent: launches.named,
}));

import { CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM } from "@/shared/lib/codesense-docs";
import {
  FOREMAN_AGENT_KEY,
  FOREMAN_WORKSPACE_ID,
  isForemanWorkspaceId,
} from "@/shared/lib/foreman-workspace";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import {
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
  setNamedWorkspaceAgents,
} from "@/shared/stores/named-workspaces";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { agentLaunchRetry } from "./agent-launch-retry";
import { useAgentListProjectionStore } from "./agent-list-projection";
import {
  bootNamedWorkspaces,
  landOnForeman,
  resetNamedWorkspacesBootForTests,
  showForemanWorkspace,
} from "./named-workspaces-app";

const TEAM = "acme:default";
const DOCS_TEAM = `${CODESENSE_DOCS_SLUG}:${CODESENSE_DOCS_TEAM}`;
const DOCS = {
  slug: CODESENSE_DOCS_SLUG,
  org_root: "/docs",
  teams: [{ name: CODESENSE_DOCS_TEAM }],
} as never;

const initialViewer = useViewerStore.getState();
const initialOrgs = useOrgStore.getState();
const initialProjection = useAgentListProjectionStore.getState();
const openWorkspace = vi.fn();
const failAgentRun = vi.fn();

beforeEach(() => {
  flags.tiles = true;
  backend.records.clear();
  backend.failList = false;
  backend.puts = [];
  launches.named.mockClear();
  launches.named.mockImplementation(async () => ({ sessionId: "s-foreman" }));
  openWorkspace.mockClear();
  failAgentRun.mockClear();
  resetNamedWorkspacesForTests();
  resetNamedWorkspacesBootForTests();
  useViewerStore.setState({ openWorkspace, failAgentRun, persistedStateRestored: true });
  useOrgStore.setState({ orgs: [DOCS], activeOrgSlug: "acme", activeTeamName: "default" });
});
afterEach(() => {
  resetNamedWorkspacesForTests();
  resetNamedWorkspacesBootForTests();
  useViewerStore.setState(initialViewer, true);
  useOrgStore.setState(initialOrgs, true);
  useAgentListProjectionStore.setState(initialProjection, true);
});

/** A saved record as the file holds it. */
function saved(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    createdAtMs: 1,
    savedAtMs: 1,
    lastOpenedAtMs: 1,
    createdBy: "person",
    agents: [],
    ...over,
  };
}

describe("the Foreman workspace's record", () => {
  it("is made over a load that worked, once the docs repo is connected", async () => {
    useOrgStore.setState({ orgs: [] });
    await bootNamedWorkspaces();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toBeUndefined();
    useOrgStore.setState({ orgs: [DOCS] });
    await showForemanWorkspace();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({
      name: "Foreman",
      cwd: "/docs",
      saved: true,
      agents: [expect.objectContaining({ agentKey: FOREMAN_AGENT_KEY, cwd: "/docs" })],
    });
    expect(backend.records.has(FOREMAN_WORKSPACE_ID)).toBe(true);
  });

  it("is made once across boots and restarts, an existing one never rewritten", async () => {
    backend.records.set(FOREMAN_WORKSPACE_ID, saved(FOREMAN_WORKSPACE_ID, { name: "Home" }));
    await bootNamedWorkspaces();
    await bootNamedWorkspaces();
    await showForemanWorkspace();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.name).toBe("Home");
    expect(backend.puts.filter((id) => id === FOREMAN_WORKSPACE_ID)).toHaveLength(1);
  });

  it("is not made, nor shown, when the saved workspaces can't be read", async () => {
    backend.failList = true;
    expect(await showForemanWorkspace()).toBe(false);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toBeUndefined();
    expect(backend.puts).toEqual([]);
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it("joins an upgrade's saved workspaces and leaves each as it was", async () => {
    const mine = saved("ws:sprint", { name: "Sprint", cwd: "/repo" });
    backend.records.set("ws:sprint", mine);
    await bootNamedWorkspaces();
    await showForemanWorkspace();
    expect(backend.records.get("ws:sprint")).toEqual(mine);
    expect(namedWorkspaceById("ws:sprint")).toMatchObject({ name: "Sprint", saved: true });
    expect(isForemanWorkspaceId("ws:sprint")).toBe(false);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toBeDefined();
  });

  it("is never read or written with tiles off", async () => {
    flags.tiles = false;
    expect(await landOnForeman()).toBe(false);
    expect(await showForemanWorkspace()).toBe(false);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toBeUndefined();
    expect(backend.puts).toEqual([]);
  });
});

describe("landing on the Foreman workspace", () => {
  it("shows it focused in the active team once the saved layout is back", async () => {
    useViewerStore.setState({ persistedStateRestored: false });
    const landing = landOnForeman();
    await new Promise((r) => setTimeout(r));
    expect(openWorkspace).not.toHaveBeenCalled();
    useViewerStore.setState({ persistedStateRestored: true });
    expect(await landing).toBe(true);
    expect(openWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        teamKey: TEAM,
        workspaceId: FOREMAN_WORKSPACE_ID,
        kind: "named",
        focus: true,
      }),
    );
  });

  it("lands once per start: a later call (a repo attached) leaves the view alone", async () => {
    await landOnForeman();
    openWorkspace.mockClear();
    expect(await landOnForeman()).toBe(true);
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it("with no team chosen, shows it in the docs repo's team", async () => {
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
    await landOnForeman();
    expect(getActiveTeamKey()).toBe(DOCS_TEAM);
    expect(openWorkspace).toHaveBeenCalledWith(expect.objectContaining({ teamKey: DOCS_TEAM }));
  });
});

describe("the Foreman's agent", () => {
  it("starts as the saved Foreman agent in the docs repo on first open", async () => {
    await showForemanWorkspace();
    expect(launches.named).toHaveBeenCalledTimes(1);
    const [p, agent] = launches.named.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(agent).toEqual({ agent: FOREMAN_AGENT_KEY });
    expect(p).toMatchObject({ teamKey: TEAM, cwd: "/docs", workspaceKey: FOREMAN_WORKSPACE_ID });
    expect(p.resumeArgs).toBeUndefined();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents[0].sessionId).toBe("s-foreman");
  });

  it("keeps one record, its saved key, when its tab arrives before the launch settles", async () => {
    launches.named.mockImplementation(async () => {
      // The tab sync records the new tab by the CLI it runs, before the launch returns.
      const row = namedWorkspaceById(FOREMAN_WORKSPACE_ID)!;
      setNamedWorkspaceAgents(FOREMAN_WORKSPACE_ID, [
        ...row.agents,
        { agentKey: "claude", cwd: "/docs", name: "Foreman", sessionId: "s-foreman" },
      ]);
      return { sessionId: "s-foreman" };
    });
    await showForemanWorkspace();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents).toEqual([
      expect.objectContaining({ agentKey: FOREMAN_AGENT_KEY, sessionId: "s-foreman" }),
    ]);
  });

  it("resumes its conversation when reopened after a restart", async () => {
    backend.records.set(
      FOREMAN_WORKSPACE_ID,
      saved(FOREMAN_WORKSPACE_ID, {
        cwd: "/docs",
        agents: [{ agentKey: FOREMAN_AGENT_KEY, cwd: "/docs", cliSessionId: "c1" }],
      }),
    );
    await showForemanWorkspace();
    const [p] = launches.named.mock.calls[0] as [{ resumeArgs?: (a: string) => string[] }];
    expect(p.resumeArgs?.("/bin/claude")).toEqual(["--resume", "c1"]);
  });

  it("is left alone while it still runs", async () => {
    await bootNamedWorkspaces();
    await showForemanWorkspace();
    launches.named.mockClear();
    resetNamedWorkspacesBootForTests();
    resetNamedWorkspacesForTests();
    backend.records.set(
      FOREMAN_WORKSPACE_ID,
      saved(FOREMAN_WORKSPACE_ID, {
        cwd: "/docs",
        agents: [{ agentKey: FOREMAN_AGENT_KEY, cwd: "/docs", sessionId: "s-live" }],
      }),
    );
    useAgentListProjectionStore.setState({
      sessions: [{ sessionId: "s-live", alive: true } as never],
    });
    await showForemanWorkspace();
    expect(launches.named).not.toHaveBeenCalled();
  });

  it("that fails to start says why on the workspace's setup line, with Retry", async () => {
    launches.named.mockImplementation(async () => {
      throw new Error("claude is not installed");
    });
    expect(await showForemanWorkspace()).toBe(true);
    expect(failAgentRun).toHaveBeenCalledWith(
      TEAM,
      FOREMAN_WORKSPACE_ID,
      "Foreman",
      "claude is not installed",
    );
    const retry = agentLaunchRetry(TEAM, FOREMAN_WORKSPACE_ID, "Foreman");
    expect(retry).toBeDefined();
    launches.named.mockImplementation(async () => ({ sessionId: "s-retried" }));
    await retry!();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents[0].sessionId).toBe("s-retried");
  });
});
