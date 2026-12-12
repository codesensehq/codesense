// SPDX-License-Identifier: MIT
/**
 * The Foreman workspace: made once over a load that worked, shown where a start lands and
 * wherever the Foreman is opened, and its agent started, resumed or left running as any saved
 * workspace's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flags.tiles }));
/** The launch's read of the tile layouts from their files: settled unless a test holds it. */
const tileRestore = vi.hoisted(() => ({ done: Promise.resolve() }));
vi.mock("@/shared/stores/viewer-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/viewer-store")>()),
  whenTileLayoutsRestored: () => tileRestore.done,
}));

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
const resumes = vi.hoisted(() => ({
  fn: vi.fn(async (_handles: string[]): Promise<unknown[]> => []),
}));
vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  dashboardAgentTabResumes: resumes.fn,
}));
const cli = vi.hoisted(() => ({
  connect: vi.fn(async (..._args: unknown[]) => ({ sessionId: "s-cli" })),
}));
vi.mock("@/shared/lib/agent-session-launcher", async (actual) => ({
  ...(await actual<typeof import("@/shared/lib/agent-session-launcher")>()),
  connectAgentSession: cli.connect,
}));

vi.mock("@/features/shell/slots/slot-areas", async (actual) => {
  const real = await actual<typeof import("@/features/shell/slots/slot-areas")>();
  return { ...real, sendWorkspaceToArea: vi.fn(real.sendWorkspaceToArea) };
});

import {
  registerSlotArea,
  sendWorkspaceToArea,
  useSlotAreas,
} from "@/features/shell/slots/slot-areas";
import { CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM } from "@/shared/lib/codesense-docs";
import {
  FOREMAN_AGENT_KEY,
  FOREMAN_WORKSPACE_ID,
  isForemanWorkspaceId,
} from "@/shared/lib/foreman-workspace";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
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
  isSavedAgentKey,
  landOnForeman,
  openSavedNamedWorkspace,
  openSavedWorkspaceAside,
  resetNamedWorkspacesBootForTests,
  showForemanWorkspace,
  whenSavedWorkspacesReady,
} from "./named-workspaces-app";

const TEAM = "acme:default";
const DOCS_TEAM = `${CODESENSE_DOCS_SLUG}:${CODESENSE_DOCS_TEAM}`;
const DOCS = {
  slug: CODESENSE_DOCS_SLUG,
  org_root: "/docs",
  teams: [{ name: CODESENSE_DOCS_TEAM }],
} as never;

const ACME = { slug: "acme", org_root: "/acme", teams: [{ name: "default" }] } as never;
const BETA = { slug: "beta", org_root: "/beta", teams: [{ name: "core" }] } as never;

/** The Foreman workspace's running tabs in `TEAM`, as the host's layout lists them. */
function foremanTabs(...sessions: string[]) {
  useViewerStore.setState((s) => ({
    terminalLayout: {
      ...s.terminalLayout,
      byKey: {
        [`${TEAM}|${FOREMAN_WORKSPACE_ID}`]: {
          tabs: sessions.map((sessionId) => ({ sessionId, name: "Foreman", cwd: "/docs" })),
          hiddenTabs: [],
        },
      },
    } as never,
  }));
}

const initialViewer = useViewerStore.getState();
const initialOrgs = useOrgStore.getState();
const initialProjection = useAgentListProjectionStore.getState();
const initialAgentState = useAgentStateStore.getState();
const openWorkspace = vi.fn();
const failAgentRun = vi.fn();

beforeEach(() => {
  flags.tiles = true;
  backend.records.clear();
  backend.failList = false;
  backend.puts = [];
  launches.named.mockClear();
  launches.named.mockImplementation(async () => ({ sessionId: "s-foreman" }));
  cli.connect.mockClear();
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
  useAgentStateStore.setState(initialAgentState, true);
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
      agents: [expect.objectContaining({ agentKey: FOREMAN_AGENT_KEY, cwd: "/docs" })],
    });
    expect(backend.records.has(FOREMAN_WORKSPACE_ID)).toBe(true);
  });

  it("is made once across boots and restarts, an existing one never rewritten", async () => {
    const running = { agentKey: FOREMAN_AGENT_KEY, cwd: "/docs", sessionId: "s-live" };
    const record = saved(FOREMAN_WORKSPACE_ID, { name: "Home", agents: [running] });
    backend.records.set(FOREMAN_WORKSPACE_ID, record);
    useAgentListProjectionStore.setState({
      sessions: [{ sessionId: "s-live", alive: true } as never],
    });
    await bootNamedWorkspaces();
    await bootNamedWorkspaces();
    await showForemanWorkspace();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({
      name: "Home",
      agents: [running],
    });
    // Only its open is saved (when it was last opened): nothing else of it is rewritten.
    expect(backend.puts).toEqual([FOREMAN_WORKSPACE_ID]);
    expect(backend.records.get(FOREMAN_WORKSPACE_ID)).toEqual({
      ...record,
      lastOpenedAtMs: expect.any(Number),
      lastUsedAtMs: expect.any(Number),
    });
  });

  it("is not made, nor shown, when the saved workspaces can't be read", async () => {
    backend.failList = true;
    expect(await showForemanWorkspace()).toEqual({
      shown: false,
      reason: "the saved workspaces couldn't be read",
    });
    expect(await landOnForeman()).toBe(false);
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
    expect(namedWorkspaceById("ws:sprint")).toMatchObject({ name: "Sprint" });
    expect(isForemanWorkspaceId("ws:sprint")).toBe(false);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toBeDefined();
  });

  it("is never read or written with tiles off", async () => {
    flags.tiles = false;
    expect(await landOnForeman()).toBe(false);
    expect(await showForemanWorkspace()).toEqual({ shown: false, reason: "tiles are off" });
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toBeUndefined();
    expect(backend.puts).toEqual([]);
  });
});

// The Foreman lands in the window's primary area, whichever registers as it: the bottom in the
// classic layout, main with main's slot on. The show reads only which area is primary.
describe.each([
  { layout: "the classic layout", areas: [{ id: "bottom", primary: true }] },
  {
    layout: "main's slot",
    areas: [
      { id: "main", primary: true },
      { id: "bottom", primary: false },
    ],
  },
])("landing on the Foreman workspace, in $layout", ({ areas }) => {
  const primary = areas.find((a) => a.primary)!.id;
  let unregister: Array<() => void> = [];
  beforeEach(() => {
    unregister = areas.map((a) => registerSlotArea(a));
    vi.mocked(sendWorkspaceToArea).mockClear();
  });
  afterEach(() => {
    for (const off of unregister) off();
    useSlotAreas.setState({ areas: [], bindings: {} });
  });

  it("shows it focused in the active team once the saved layout is back, sent to the primary area once", async () => {
    // The workspace the show opens, as the real open leaves it.
    openWorkspace.mockImplementation(({ teamKey, workspaceId }) =>
      useViewerStore.setState({
        workspaces: { [teamKey]: [{ id: workspaceId, kind: "named", cwd: "/docs" }] },
      } as never),
    );
    useViewerStore.setState({ persistedStateRestored: false });
    let tilesRead!: () => void;
    tileRestore.done = new Promise((resolve) => (tilesRead = resolve));
    const landing = landOnForeman();
    await new Promise((r) => setTimeout(r));
    expect(openWorkspace).not.toHaveBeenCalled();
    useViewerStore.setState({ persistedStateRestored: true });
    // Its save would be dropped while the tile layouts are read from their files: it waits.
    await new Promise((r) => setTimeout(r));
    expect(openWorkspace).not.toHaveBeenCalled();
    tilesRead();
    expect(await landing).toBe(true);
    tileRestore.done = Promise.resolve();
    expect(openWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        teamKey: TEAM,
        workspaceId: FOREMAN_WORKSPACE_ID,
        kind: "named",
        focus: true,
      }),
    );
    expect(vi.mocked(sendWorkspaceToArea).mock.calls).toEqual([
      [`${TEAM}|${FOREMAN_WORKSPACE_ID}`, primary],
    ]);
  });

  it("lands once per start: a later call (a repo attached) leaves the view alone", async () => {
    await landOnForeman();
    openWorkspace.mockClear();
    expect(await landOnForeman()).toBe(true);
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it("is one workspace in one team: shown from another team, it switches to the team holding it", async () => {
    useOrgStore.setState({
      orgs: [DOCS, ACME, BETA],
      activeOrgSlug: "beta",
      activeTeamName: "core",
    });
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: FOREMAN_WORKSPACE_ID, kind: "named" }] } as never,
    });
    await showForemanWorkspace();
    expect(getActiveTeamKey()).toBe(TEAM);
    expect(openWorkspace).toHaveBeenCalledWith(expect.objectContaining({ teamKey: TEAM }));
    expect(openWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ teamKey: "beta:core" }),
    );
  });

  it("with no team chosen, shows it in the docs repo's team", async () => {
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
    await landOnForeman();
    expect(getActiveTeamKey()).toBe(DOCS_TEAM);
    expect(openWorkspace).toHaveBeenCalledWith(expect.objectContaining({ teamKey: DOCS_TEAM }));
  });
});

describe("the Foreman workspace an area shows", () => {
  let unregister: Array<() => void> = [];
  beforeEach(() => {
    unregister = [
      registerSlotArea({ id: "main", primary: true }),
      registerSlotArea({ id: "side", primary: false }),
    ];
    vi.mocked(sendWorkspaceToArea).mockClear();
  });
  afterEach(() => {
    for (const off of unregister) off();
    useSlotAreas.setState({ areas: [], bindings: {} });
  });

  it("stays in that area on the landing and on Open Foreman, never moved to the primary one", async () => {
    const key = `${TEAM}|${FOREMAN_WORKSPACE_ID}`;
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: FOREMAN_WORKSPACE_ID, kind: "named", cwd: "/docs" }] },
      workspaceTileLayout: { [key]: { kind: "leaf", id: FOREMAN_WORKSPACE_ID } },
    } as never);
    useSlotAreas.setState({ bindings: { side: key } });
    expect(await landOnForeman()).toBe(true);
    expect(await showForemanWorkspace()).toEqual({ shown: true });
    expect(vi.mocked(sendWorkspaceToArea)).not.toHaveBeenCalled();
    expect(useSlotAreas.getState().bindings).toEqual({ side: key });
    // Shown focused, as any activation of a bound workspace is: that focuses its area.
    expect(openWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: FOREMAN_WORKSPACE_ID, focus: true }),
    );
  });
});

describe("showing the Foreman in a named area", () => {
  const key = `${TEAM}|${FOREMAN_WORKSPACE_ID}`;
  let unregister: Array<() => void> = [];
  beforeEach(() => {
    unregister = [
      registerSlotArea({ id: "main", primary: true }),
      registerSlotArea({ id: "side", primary: false }),
    ];
    vi.mocked(sendWorkspaceToArea).mockClear();
    // The open leaves the workspace open in its team, as the real one does.
    openWorkspace.mockImplementation(({ teamKey, workspaceId }) =>
      useViewerStore.setState({
        workspaces: { [teamKey]: [{ id: workspaceId, kind: "named", cwd: "/docs" }] },
      } as never),
    );
  });
  afterEach(() => {
    for (const off of unregister) off();
    useSlotAreas.setState({ areas: [], bindings: {} });
  });

  it("opens a Foreman shown nowhere in that area, never in the primary one", async () => {
    expect(await showForemanWorkspace("side")).toEqual({ shown: true });
    expect(vi.mocked(sendWorkspaceToArea).mock.calls).toEqual([[key, "side"]]);
    expect(useSlotAreas.getState().bindings).toEqual({ side: key });
  });

  it("focuses a Foreman another area shows and moves nothing", async () => {
    await showForemanWorkspace("side");
    vi.mocked(sendWorkspaceToArea).mockClear();
    openWorkspace.mockClear();
    expect(await showForemanWorkspace("side")).toEqual({ shown: true });
    expect(vi.mocked(sendWorkspaceToArea)).not.toHaveBeenCalled();
    expect(useSlotAreas.getState().bindings).toEqual({ side: key });
    expect(openWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: FOREMAN_WORKSPACE_ID, focus: true }),
    );
  });
});

describe("opening a saved workspace aside", () => {
  it("opens it in its team without making it the active workspace, or says it has no record", async () => {
    backend.records.set("ws:plain", saved("ws:plain", { cwd: "/repo" }));
    await bootNamedWorkspaces();
    expect(await whenSavedWorkspacesReady()).toBe(true);
    expect(await openSavedWorkspaceAside("ws:plain")).toBe(TEAM);
    expect(openWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ teamKey: TEAM, workspaceId: "ws:plain", focus: false }),
    );
    expect(await openSavedWorkspaceAside("ws:none")).toBeNull();
  });

  it("is never ready with tiles off", async () => {
    flags.tiles = false;
    expect(await whenSavedWorkspacesReady()).toBe(false);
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
        agents: [{ agentKey: FOREMAN_AGENT_KEY, cwd: "/docs", resumeArgs: ["--resume", "c1"] }],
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
    expect(await showForemanWorkspace()).toEqual({ shown: true });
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

describe("the Foreman's resume args", () => {
  it("a CLI that can't resume is asked once per conversation, not on every other agent's hook", async () => {
    await showForemanWorkspace();
    resumes.fn.mockClear();
    resumes.fn.mockResolvedValue([{ handle: "s-foreman", cantResume: true }]);
    useAgentStateStore.setState({
      askBySession: { "s-foreman": { cliSession: null } },
      launchBySession: { "s-foreman": { agent: "shell" } },
    } as never);
    foremanTabs("s-foreman");
    await vi.waitFor(() => expect(resumes.fn).toHaveBeenCalledTimes(1));
    // Another agent's hooks: nothing about the Foreman changed, so nothing is read again.
    for (const turn of ["t1", "t2", "t3"])
      useAgentStateStore.setState(
        (s) =>
          ({
            askBySession: { ...s.askBySession, "s-other": { cliSession: turn } },
          }) as never,
      );
    await Promise.resolve();
    expect(resumes.fn).toHaveBeenCalledTimes(1);
    // Its tab closed and came back under the same session: read afresh.
    foremanTabs();
    foremanTabs("s-foreman");
    await vi.waitFor(() => expect(resumes.fn).toHaveBeenCalledTimes(2));
    foremanTabs();
    resumes.fn.mockResolvedValue([]);
  });
});

describe("the Foreman's agent after it stops", () => {
  it("comes back, resuming its conversation, when its last tab has closed", async () => {
    await showForemanWorkspace();
    // While its tab runs, the workspace keeps the args its launch's record names.
    resumes.fn.mockResolvedValue([{ handle: "s-foreman", resumeArgs: ["--resume", "c9"] }]);
    useAgentStateStore.setState({
      askBySession: { "s-foreman": { cliSession: "c9" } },
      launchBySession: { "s-foreman": { agent: "claude" } },
    } as never);
    foremanTabs("s-foreman");
    await vi.waitFor(() =>
      expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents[0]?.resumeArgs).toEqual([
        "--resume",
        "c9",
      ]),
    );
    expect(resumes.fn).toHaveBeenCalledWith(["s-foreman"]);
    foremanTabs();
    // Its record stays, still the saved Foreman, not the CLI it ran.
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents).toEqual([
      expect.objectContaining({ agentKey: FOREMAN_AGENT_KEY, resumeArgs: ["--resume", "c9"] }),
    ]);
    launches.named.mockClear();
    launches.named.mockImplementation(async () => ({ sessionId: "s-again" }));
    expect(await showForemanWorkspace()).toEqual({ shown: true });
    expect(launches.named).toHaveBeenCalledTimes(1);
    const [p] = launches.named.mock.calls[0] as [{ resumeArgs?: (a: string) => string[] }];
    expect(p.resumeArgs?.("/bin/claude")).toEqual(["--resume", "c9"]);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents[0].sessionId).toBe("s-again");
    resumes.fn.mockResolvedValue([]);
  });

  it("is put back when the record has lost it, and started", async () => {
    await showForemanWorkspace();
    setNamedWorkspaceAgents(FOREMAN_WORKSPACE_ID, []);
    launches.named.mockClear();
    await showForemanWorkspace();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents).toEqual([
      expect.objectContaining({ agentKey: FOREMAN_AGENT_KEY, sessionId: "s-foreman" }),
    ]);
    expect(launches.named).toHaveBeenCalledTimes(1);
    expect(backend.records.get(FOREMAN_WORKSPACE_ID)).toMatchObject({
      agents: [expect.objectContaining({ agentKey: FOREMAN_AGENT_KEY })],
    });
  });

  it("starts once when it is shown twice at once", async () => {
    await showForemanWorkspace();
    setNamedWorkspaceAgents(FOREMAN_WORKSPACE_ID, []);
    launches.named.mockClear();
    await Promise.all([showForemanWorkspace(), showForemanWorkspace()]);
    expect(launches.named).toHaveBeenCalledTimes(1);
  });
});

describe("a saved workspace's agents relaunch by their kind", () => {
  it("a saved agent as itself, resumed; a CLI on the PATH; a terminal not at all", async () => {
    useOrgStore.setState({ orgs: [DOCS, ACME] });
    backend.records.set(
      "ws:review",
      saved("ws:review", {
        cwd: "/acme",
        agents: [
          {
            agentKey: "acme/default/reviewer",
            cwd: "/acme",
            name: "Reviewer",
            resumeArgs: ["--resume", "c1"],
          },
          { agentKey: "codex", cwd: "/acme", name: "Codex" },
          { agentKey: "terminal", cwd: "/acme" },
        ],
      }),
    );
    await bootNamedWorkspaces();
    await openSavedNamedWorkspace(TEAM, "ws:review");
    expect(launches.named).toHaveBeenCalledTimes(1);
    const [p, agent] = launches.named.mock.calls[0] as [
      { resumeArgs?: (a: string) => string[]; workspaceKey: string },
      unknown,
    ];
    expect(agent).toEqual({ agent: "acme/default/reviewer" });
    expect(p.workspaceKey).toBe("ws:review");
    expect(p.resumeArgs?.("/bin/claude")).toEqual(["--resume", "c1"]);
    expect(cli.connect).toHaveBeenCalledTimes(1);
    expect(cli.connect.mock.calls[0][0]).toMatchObject({ agentPath: "codex", orgRoot: "/acme" });
  });
});

describe("isSavedAgentKey", () => {
  it("is a connected org's <org>/<team>/<id>, never a CLI's path", () => {
    useOrgStore.setState({ orgs: [DOCS, ACME] });
    expect(isSavedAgentKey(FOREMAN_AGENT_KEY)).toBe(true);
    expect(isSavedAgentKey("acme/default/reviewer")).toBe(true);
    for (const key of [
      "claude",
      "bin/claude",
      "tools/bin/claude",
      "C:/tools/claude",
      "/usr/bin/claude",
      "./bin/claude",
      "~/bin/claude",
      "acme/default/nested/claude",
      "other/default/reviewer",
      undefined,
    ]) {
      expect(isSavedAgentKey(key)).toBe(false);
    }
  });
});
