// SPDX-License-Identifier: MIT
/**
 * The MCP workspace-nesting tools' side in the viewer: `workspace.move` (the `workspace_move`
 * verb, and the move behind `open_workspace`'s `parentId`). The tree lives in the viewer store
 * (`workspaceParentsByRepo`), so every edit goes through `workspace-placement`, the same seam the
 * list's own Move into action uses. `handleNamedWorkspaceRequest` routes `workspace.*` here.
 *
 * A move that is refused (a cycle, itself, an unknown id) throws the reason the tool returns.
 */
import { applyPlacements } from "@/features/workspaces-nav/lib/workspace-placement";
import { repoKeyOf } from "@/features/workspaces-nav/lib/workspace-group-migration";
import { ancestors } from "@/features/workspaces-nav/lib/workspace-parents";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { namedWorkspaceById, namedWorkspaceByName } from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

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

/** The team a workspace request acts in: its `teamKey`, else the active team. */
export function teamOf(args: Record<string, unknown>): string {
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

export async function handleWorkspaceRequest(
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (op === "workspace.move") return moveRequest(args);
  throw new Error(`Unknown workspace request ${op}`);
}
