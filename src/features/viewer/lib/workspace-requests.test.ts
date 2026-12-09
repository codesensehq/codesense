// SPDX-License-Identifier: MIT
/**
 * The MCP workspace-nesting requests over the real viewer and named-workspace stores: the
 * `workspace.move` verb, `open_workspace`'s `parentId` (the same request after the workspace is
 * made).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({ resolveNamedWorkspaceRequest: vi.fn() }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import { handleNamedWorkspaceRequest } from "@/shared/hooks/use-named-workspace-requests";
import {
  createNamedWorkspace,
  namedWorkspaceById,
  openNamedWorkspace,
  resetNamedWorkspacesForTests,
  setDiscardedAgentsStopper,
  setNamedWorkspaceAgents,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

const TEAM = "acme/ctx:core";

interface Move {
  workspaceId: string;
  parentId: string | null;
  chain: string[];
}

const move = (workspaceId: string, parentId: string | null) =>
  handleNamedWorkspaceRequest("workspace.move", {
    workspaceId,
    parentId,
    teamKey: TEAM,
  }) as Promise<Move>;
const parents = () => useViewerStore.getState().workspaceParentsByRepo["acme/ctx"] ?? {};

/** What `open_workspace {target:"workspace", name, parentId}` does: ensure, then move. */
async function openWorkspace(name: string, parentId?: string): Promise<string> {
  const row = (await handleNamedWorkspaceRequest("ensure", { name })) as { id: string };
  if (parentId) await move(row.id, parentId);
  return row.id;
}

beforeEach(() => {
  resetNamedWorkspacesForTests();
  useViewerStore.setState({
    workspaceParentsByRepo: {},
    workspaceParentsMigrated: {},
    workspaces: {},
  });
});

describe("workspace.move", () => {
  it("builds a three-level project with only open_workspace parentId and workspace_move", async () => {
    const project = await openWorkspace("Project");
    const phase = await openWorkspace("Phase", project);
    const task = await openWorkspace("Task");
    expect(await move(task, phase)).toEqual({
      workspaceId: task,
      parentId: phase,
      chain: [phase, project],
    });
    expect(parents()).toEqual({ [phase]: project, [task]: phase });
  });

  it("refuses a cycle, itself and unknown ids with the reason, and changes nothing", async () => {
    const [a, b, c] = [
      await openWorkspace("A"),
      await openWorkspace("B"),
      await openWorkspace("C"),
    ];
    await move(b, a);
    await move(c, b);
    await expect(move(a, c)).rejects.toThrow("one of its own children");
    await expect(move(a, a)).rejects.toThrow("into itself");
    await expect(move(a, "ws:nope")).rejects.toThrow("doesn't exist");
    await expect(move("ws:nope", a)).rejects.toThrow("No workspace");
    expect(parents()).toEqual({ [b]: a, [c]: b });
  });

  it("puts a workspace at the top level with a null parent, and is idempotent", async () => {
    const [a, b] = [await openWorkspace("A"), await openWorkspace("B")];
    await move(b, a);
    expect(await move(b, null)).toEqual({ workspaceId: b, parentId: null, chain: [] });
    expect(parents()).toEqual({});
    expect(await move(b, null)).toMatchObject({ chain: [] });
  });

  it("names workspaces by name and a story workspace by its story id", async () => {
    const a = await openWorkspace("Alpha");
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: "story:S-1", kind: "story", storyId: "S-1", cwd: "/x" }] },
    } as never);
    expect(await move("S-1", "alpha")).toMatchObject({ workspaceId: "story:S-1", parentId: a });
    expect(parents()).toEqual({ "story:S-1": a });
  });
});

describe("routing", () => {
  it("an unknown workspace.* op is refused", async () => {
    await expect(handleNamedWorkspaceRequest("workspace.nope", {})).rejects.toThrow(
      "Unknown workspace request",
    );
    await expect(handleNamedWorkspaceRequest("workspace.group.list", {})).rejects.toThrow(
      "Unknown workspace request",
    );
  });

  it("a person-made workspace is untouched by a move", async () => {
    const id = createNamedWorkspace({ name: "Mine", createdBy: "person" });
    const other = await openWorkspace("Other");
    await move(id, other);
    expect(namedWorkspaceById(id)).toMatchObject({ name: "Mine", createdBy: "person" });
  });
});

describe("delete", () => {
  it("closes an open workspace, stops its agents and moves its children up a level", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ requestCloseWorkspace: hide });
    const project = await openWorkspace("Project");
    const phase = await openWorkspace("Phase", project);
    const task = await openWorkspace("Task", phase);
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: phase, kind: "named" } as never] },
    });
    openNamedWorkspace(phase);
    setNamedWorkspaceAgents(phase, [
      { agentKey: "builtin/claude", cwd: "/ctx", sessionId: "s-1", launchedHere: true },
    ]);
    const stopped: string[] = [];
    setDiscardedAgentsStopper((agents) => stopped.push(...agents.map((a) => a.sessionId ?? "")));

    expect(await handleNamedWorkspaceRequest("delete", { id: phase, teamKey: TEAM })).toEqual({
      id: phase,
      status: "deleted",
    });
    expect(hide).toHaveBeenCalledWith(TEAM, phase);
    expect(namedWorkspaceById(phase)).toBeUndefined();
    expect(stopped).toEqual(["s-1"]);
    expect(parents()[task]).toBe(project);
    expect(parents()).not.toHaveProperty(phase);
  });
});
