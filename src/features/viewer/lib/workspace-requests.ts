// SPDX-License-Identifier: MIT
/**
 * The MCP workspace-nesting tools' side in the viewer: `workspace.move` (the `workspace_move`
 * verb, and the move behind `open_workspace`'s `parentId`) and the `workspace.group.*` requests
 * the deprecated `workspace_group_*` verbs now send. The tree lives in the viewer store
 * (`workspaceParentsByRepo`), so every edit goes through `workspace-placement`, the same seam the
 * list's own Move into action uses. `handleNamedWorkspaceRequest` routes `workspace.*` here.
 *
 * A move that is refused (a cycle, itself, an unknown id) throws the reason the tool returns. The
 * group aliases answer with the old verbs' reply shape instead: `{status:"validation", message}`
 * for a refusal, else `{status:"ok", teamKey, groups, group?}`, plus a `deprecated` note.
 */
import {
  applyPlacements,
  createClosedParent,
  parentMapOf,
  removeFromTree,
} from "@/features/workspaces-nav/lib/workspace-placement";
import { repoKeyOf } from "@/features/workspaces-nav/lib/workspace-group-migration";
import { ancestors, childrenOf } from "@/features/workspaces-nav/lib/workspace-parents";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import {
  namedWorkspaceById,
  namedWorkspaceByName,
  namedWorkspaceNameTaken,
  renameNamedWorkspace,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

/** A group as the old verbs showed it: the parent workspace and its direct children. */
interface GroupRow {
  id: string;
  name: string;
  workspaceIds: string[];
}

/** An alias's refusal, in the shape the old verbs answered with. */
class Refusal extends Error {}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** The open workspaces of `teamKey`'s repo. */
function openWorkspacesOf(teamKey: string) {
  const repo = repoKeyOf(teamKey);
  const { workspaces } = useViewerStore.getState();
  return Object.entries(workspaces)
    .filter(([key]) => repoKeyOf(key) === repo)
    .flatMap(([, rows]) => rows);
}

/** The id `ref` names: a named workspace by id or name, or a story workspace by its id or its
 *  story id. Undefined when none matches. */
function resolveRef(teamKey: string, ref: string): string | undefined {
  const named = namedWorkspaceById(ref) ?? namedWorkspaceByName(ref);
  if (named) return named.id;
  return openWorkspacesOf(teamKey).find(
    (ws) => ws.id === ref || ws.id === `story:${ref}` || ws.storyId === ref,
  )?.id;
}

function nameOf(teamKey: string, id: string): string {
  const named = namedWorkspaceById(id);
  if (named) return named.name;
  const open = openWorkspacesOf(teamKey).find((ws) => ws.id === id);
  return open?.storyId ?? id;
}

/** Every workspace with children, as a group: its id is the parent workspace's id. */
function groupsOf(teamKey: string): GroupRow[] {
  const parents = parentMapOf(teamKey);
  return [...new Set(Object.values(parents))].map((id) => ({
    id,
    name: nameOf(teamKey, id),
    workspaceIds: childrenOf(parents, id),
  }));
}

function groupRow(teamKey: string, id: string): GroupRow {
  return {
    id,
    name: nameOf(teamKey, id),
    workspaceIds: childrenOf(parentMapOf(teamKey), id),
  };
}

function teamOf(args: Record<string, unknown>): string {
  return text(args.teamKey) ?? getActiveTeamKey();
}

/** `workspace.move`: `workspaceId` under `parentId`, or at the top level when it is null. */
function moveRequest(args: Record<string, unknown>): unknown {
  const teamKey = teamOf(args);
  const ref = text(args.workspaceId);
  if (!ref) throw new Error("workspace_move needs a workspaceId");
  const id = resolveRef(teamKey, ref);
  if (!id) throw new Error(`No workspace ${ref}`);
  const parentRef = text(args.parentId);
  const parentId = parentRef === undefined ? null : (resolveRef(teamKey, parentRef) ?? null);
  if (parentRef !== undefined && parentId === null)
    throw new Error(`The workspace to move into doesn't exist: ${parentRef}`);
  const result = applyPlacements(teamKey, [{ id, parentId }]);
  if (!result.ok) throw new Error(result.reason);
  return {
    workspaceId: id,
    parentId,
    // The new parent chain, nearest parent first, ending at the top-level workspace.
    chain: ancestors(result.parents, id),
  };
}

function deprecated(verb: string, use: string): string {
  return `${verb} is deprecated and goes away next release: ${use}`;
}

const MOVE_HINT = "nest with workspace_move {workspaceId, parentId}";

const DEPRECATED = {
  list: deprecated(
    "workspace_group_list",
    "a workspace with children is a group; read the tree with workspace_list",
  ),
  create: deprecated(
    "workspace_group_create",
    `make the parent with open_workspace {target:"workspace", name}, then ${MOVE_HINT}, or pass parentId to open_workspace`,
  ),
  rename: deprecated("workspace_group_rename", "rename the parent workspace with rename_workspace"),
  add: deprecated("workspace_group_add", MOVE_HINT),
  remove: deprecated(
    "workspace_group_remove",
    "workspace_move {workspaceId, parentId: null} puts it at the top level",
  ),
  set_members: deprecated("workspace_group_set_members", `${MOVE_HINT} for each child`),
  delete: deprecated(
    "workspace_group_delete",
    "workspace_move each child to the parent's own parent, or to null",
  ),
} as const;

/** The workspace ids a group edit names: `workspaceIds`, `workspaceId`, `storyIds`, `storyId`. */
function membersOf(teamKey: string, args: Record<string, unknown>): string[] {
  const refs = [
    ...list(args.workspaceIds),
    ...(text(args.workspaceId) ? [text(args.workspaceId) as string] : []),
    ...list(args.storyIds),
    ...(text(args.storyId) ? [text(args.storyId) as string] : []),
  ];
  const ids = refs.map((ref) => {
    const id = resolveRef(teamKey, ref);
    if (!id) throw new Refusal("Unknown workspace.");
    return id;
  });
  return [...new Set(ids)];
}

function groupIdOf(teamKey: string, args: Record<string, unknown>): string {
  const ref = text(args.groupId);
  const id = ref === undefined ? undefined : resolveRef(teamKey, ref);
  if (!id) throw new Refusal("Unknown group.");
  return id;
}

function place(teamKey: string, edits: Array<{ id: string; parentId: string | null }>): void {
  const result = applyPlacements(teamKey, edits);
  if (!result.ok) throw new Refusal(result.reason);
}

async function groupEdit(
  action: keyof typeof DEPRECATED,
  args: Record<string, unknown>,
): Promise<{ group?: GroupRow }> {
  const teamKey = teamOf(args);
  switch (action) {
    case "list":
      return {};
    case "create": {
      const name = text(args.name);
      if (!name) throw new Refusal("Type a name, or press Esc to cancel.");
      if (name.length > 80) throw new Refusal("Keep the name under 80 characters.");
      if (namedWorkspaceNameTaken(name))
        throw new Refusal(`There's already a group called "${name}".`);
      const members = membersOf(teamKey, args);
      const id = await createClosedParent(name);
      place(
        teamKey,
        members.map((member) => ({ id: member, parentId: id })),
      );
      return { group: groupRow(teamKey, id) };
    }
    case "rename": {
      const id = groupIdOf(teamKey, args);
      const name = text(args.name);
      if (!name) throw new Refusal("Type a name, or press Esc to cancel.");
      if (name.length > 80) throw new Refusal("Keep the name under 80 characters.");
      if (!namedWorkspaceById(id)) throw new Refusal("That workspace can't be renamed here.");
      if (namedWorkspaceNameTaken(name, id))
        throw new Refusal(`There's already a group called "${name}".`);
      await renameNamedWorkspace(id, name);
      return { group: groupRow(teamKey, id) };
    }
    case "add": {
      const id = groupIdOf(teamKey, args);
      place(
        teamKey,
        membersOf(teamKey, args).map((member) => ({ id: member, parentId: id })),
      );
      return { group: groupRow(teamKey, id) };
    }
    case "remove": {
      const id = groupIdOf(teamKey, args);
      const here = childrenOf(parentMapOf(teamKey), id);
      place(
        teamKey,
        membersOf(teamKey, args)
          .filter((member) => here.includes(member))
          .map((member) => ({ id: member, parentId: null })),
      );
      return { group: groupRow(teamKey, id) };
    }
    case "set_members": {
      const id = groupIdOf(teamKey, args);
      const members = membersOf(teamKey, args);
      const out = childrenOf(parentMapOf(teamKey), id).filter((child) => !members.includes(child));
      place(teamKey, [
        ...out.map((child) => ({ id: child, parentId: null })),
        ...members.map((member) => ({ id: member, parentId: id })),
      ]);
      return { group: groupRow(teamKey, id) };
    }
    case "delete": {
      const id = groupIdOf(teamKey, args);
      const group = groupRow(teamKey, id);
      // The children move up to the parent's place; none is deleted, nor the workspace itself.
      removeFromTree(teamKey, id);
      return { group };
    }
  }
}

/** `workspace.group.<action>`: an old group verb, answered from the tree. */
async function groupRequest(action: string, args: Record<string, unknown>): Promise<unknown> {
  if (!(action in DEPRECATED))
    throw new Error(`Unknown workspace request workspace.group.${action}`);
  const verb = action as keyof typeof DEPRECATED;
  const teamKey = teamOf(args);
  try {
    const { group } = await groupEdit(verb, args);
    return {
      status: "ok",
      teamKey,
      groups: groupsOf(teamKey),
      ...(group ? { group } : {}),
      deprecated: DEPRECATED[verb],
    };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { status: "validation", message: error.message, deprecated: DEPRECATED[verb] };
  }
}

export async function handleWorkspaceRequest(
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (op === "workspace.move") return moveRequest(args);
  if (op.startsWith("workspace.group."))
    return groupRequest(op.slice("workspace.group.".length), args);
  throw new Error(`Unknown workspace request ${op}`);
}
