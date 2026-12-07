// SPDX-License-Identifier: MIT
/**
 * The MCP workspace-nesting requests over the real viewer and named-workspace stores: the
 * `workspace.move` verb, `open_workspace`'s `parentId` (the same request after the workspace is
 * made), and every deprecated `workspace_group_*` alias.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({ resolveNamedWorkspaceRequest: vi.fn() }));

import { handleNamedWorkspaceRequest } from "@/shared/hooks/use-named-workspace-requests";
import {
  createNamedWorkspace,
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

const TEAM = "acme/ctx:core";

interface Move {
  workspaceId: string;
  parentId: string | null;
  chain: string[];
}
interface Reply {
  status: string;
  message?: string;
  deprecated?: string;
  groups?: Array<{ id: string; name: string; workspaceIds: string[] }>;
  group?: { id: string; name: string; workspaceIds: string[] };
}

const move = (workspaceId: string, parentId: string | null) =>
  handleNamedWorkspaceRequest("workspace.move", {
    workspaceId,
    parentId,
    teamKey: TEAM,
  }) as Promise<Move>;
const group = (action: string, args: Record<string, unknown> = {}) =>
  handleNamedWorkspaceRequest(`workspace.group.${action}`, {
    teamKey: TEAM,
    ...args,
  }) as Promise<Reply>;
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
    customGroupsByTeam: {},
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

describe("the workspace_group_* aliases", () => {
  it("create makes a named workspace and moves the members under it", async () => {
    const [a, b] = [await openWorkspace("A"), await openWorkspace("B")];
    const made = await group("create", { name: "Checks", workspaceIds: [a, b] });
    expect(made).toMatchObject({
      status: "ok",
      deprecated: expect.stringContaining("open_workspace"),
    });
    const id = made.group?.id as string;
    expect(namedWorkspaceById(id)?.name).toBe("Checks");
    expect(parents()).toEqual({ [a]: id, [b]: id });
    expect(made.groups).toEqual([{ id, name: "Checks", workspaceIds: [a, b] }]);
  });

  it("create takes story ids, and refuses an empty, a long or a taken name", async () => {
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: "story:S-1", kind: "story", storyId: "S-1", cwd: "/x" }] },
    } as never);
    const made = await group("create", { name: "From stories", storyIds: ["S-1"] });
    expect(parents()).toEqual({ "story:S-1": made.group?.id });
    expect(await group("create", { name: " " })).toMatchObject({ status: "validation" });
    expect(await group("create", { name: "x".repeat(81) })).toMatchObject({ status: "validation" });
    expect(await group("create", { name: "from stories" })).toMatchObject({
      status: "validation",
      message: expect.stringContaining("already a group"),
    });
    expect(await group("create", { name: "Ghost", workspaceIds: ["ws:nope"] })).toMatchObject({
      status: "validation",
      message: "Unknown workspace.",
    });
    expect(namedWorkspaceById("ws:ghost")).toBeUndefined();
  });

  it("add moves into the parent, and remove moves to the top level", async () => {
    const [p, a, b] = [
      await openWorkspace("P"),
      await openWorkspace("A"),
      await openWorkspace("B"),
    ];
    const added = await group("add", { groupId: p, workspaceId: a });
    expect(added).toMatchObject({
      status: "ok",
      deprecated: expect.stringContaining("workspace_move"),
    });
    await group("add", { groupId: p, workspaceIds: [b] });
    expect(parents()).toEqual({ [a]: p, [b]: p });
    const removed = await group("remove", { groupId: p, workspaceId: a });
    expect(removed.group?.workspaceIds).toEqual([b]);
    expect(parents()).toEqual({ [b]: p });
    // A workspace that isn't a child is left where it is.
    await group("remove", { groupId: p, workspaceId: p });
    expect(parents()).toEqual({ [b]: p });
  });

  it("set_members makes exactly those the children", async () => {
    const [p, a, b, c] = [
      await openWorkspace("P"),
      await openWorkspace("A"),
      await openWorkspace("B"),
      await openWorkspace("C"),
    ];
    await group("set_members", { groupId: p, workspaceIds: [a, b] });
    expect(parents()).toEqual({ [a]: p, [b]: p });
    const set = await group("set_members", { groupId: p, workspaceIds: [b, c] });
    expect(set.group?.workspaceIds.sort()).toEqual([b, c].sort());
    expect(parents()).toEqual({ [b]: p, [c]: p });
    await group("set_members", { groupId: p, workspaceIds: [] });
    expect(parents()).toEqual({});
  });

  it("refuses a cycle atomically, with the reason", async () => {
    const [a, b, c] = [
      await openWorkspace("A"),
      await openWorkspace("B"),
      await openWorkspace("C"),
    ];
    await move(b, a);
    const refused = await group("set_members", { groupId: b, workspaceIds: [c, a] });
    expect(refused).toMatchObject({
      status: "validation",
      message: expect.stringContaining("own children"),
    });
    expect(parents()).toEqual({ [b]: a });
    expect(await group("add", { groupId: "ws:nope", workspaceId: a })).toMatchObject({
      status: "validation",
      message: "Unknown group.",
    });
  });

  it("rename renames the parent workspace", async () => {
    const [p, a] = [await openWorkspace("P"), await openWorkspace("A")];
    await group("add", { groupId: p, workspaceId: a });
    const renamed = await group("rename", { groupId: p, name: "Release" });
    expect(renamed.group).toMatchObject({ id: p, name: "Release", workspaceIds: [a] });
    expect(namedWorkspaceById(p)?.name).toBe("Release");
    expect(await group("rename", { groupId: p, name: "A" })).toMatchObject({
      status: "validation",
    });
  });

  it("delete removes the parent from the tree; the children move up and nothing is deleted", async () => {
    const [top, mid, leaf] = [
      await openWorkspace("Top"),
      await openWorkspace("Mid"),
      await openWorkspace("Leaf"),
    ];
    await move(mid, top);
    await move(leaf, mid);
    const deleted = await group("delete", { groupId: mid });
    expect(deleted).toMatchObject({ status: "ok", group: { id: mid, workspaceIds: [leaf] } });
    expect(parents()).toEqual({ [leaf]: top });
    for (const id of [top, mid, leaf]) expect(namedWorkspaceById(id)).toBeDefined();
  });

  it("list derives groups from the tree: every workspace with children, id the parent's id", async () => {
    expect(await group("list")).toMatchObject({ status: "ok", groups: [] });
    const [top, mid, leaf] = [
      await openWorkspace("Top"),
      await openWorkspace("Mid"),
      await openWorkspace("Leaf"),
    ];
    await move(mid, top);
    await move(leaf, mid);
    const listed = await group("list");
    expect(listed.groups).toEqual([
      { id: top, name: "Top", workspaceIds: [mid] },
      { id: mid, name: "Mid", workspaceIds: [leaf] },
    ]);
    expect(listed.deprecated).toContain("workspace_list");
  });

  it("never writes the old customGroupsByTeam", async () => {
    const before = { [TEAM]: [{ id: "g", name: "Old", workspaceIds: ["x"] }] };
    useViewerStore.setState({ customGroupsByTeam: before });
    const a = await openWorkspace("A");
    await group("create", { name: "New", workspaceIds: [a] });
    expect(useViewerStore.getState().customGroupsByTeam).toEqual(before);
  });
});

describe("routing", () => {
  it("an unknown workspace.* op is refused", async () => {
    await expect(handleNamedWorkspaceRequest("workspace.nope", {})).rejects.toThrow(
      "Unknown workspace request",
    );
    await expect(handleNamedWorkspaceRequest("workspace.group.nope", {})).rejects.toThrow(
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
