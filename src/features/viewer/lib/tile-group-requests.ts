// SPDX-License-Identifier: MIT
/**
 * The MCP tile-group tools' side in the viewer: `tile.list`, `tile.rename`, `tile.minimize` and
 * `tile.restore`, run on the focused scope's groups. `handleNamedWorkspaceRequest` routes the
 * `tile.*` requests here, as the Rust tools send them. A group is named by its `tileId` or its
 * exact `name`; an unknown or ambiguous one throws a message the tool returns. A rename takes
 * no focus and is one undo step, by the agent that asked.
 */
import {
  findTileGroup,
  minimizedGroupsOf,
  minimizeTileGroup,
  renameTileGroup,
  restoreMinimizedGroup,
  tileGroupsOf,
} from "./tile-key-actions";
import { focusedScopeId } from "./tile-scope";

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function groupOf(args: Record<string, unknown>) {
  const found = findTileGroup(focusedScopeId(), {
    tileId: text(args.tileId),
    name: text(args.name),
  });
  if (!found.ok) throw new Error(found.reason);
  return found.group;
}

export function handleTileGroupRequest(op: string, args: Record<string, unknown>): unknown {
  const scope = focusedScopeId();
  switch (op) {
    case "tile.list":
      return { groups: tileGroupsOf(scope) ?? [] };
    case "tile.rename": {
      const tileId = text(args.tileId);
      if (!tileId) throw new Error("give the tileId of the group to rename");
      const found = findTileGroup(scope, { tileId });
      if (!found.ok) throw new Error(found.reason);
      const session = text(args.session);
      const done = renameTileGroup(
        scope,
        tileId,
        text(args.name) ?? "",
        session ? { kind: "agent", id: session } : { kind: "person" },
      );
      if (!done.ok) throw new Error(done.reason);
      return { tileId, name: done.name, nameIsDefault: done.nameIsDefault };
    }
    case "tile.minimize": {
      const group = groupOf(args);
      if (group.minimized) return { ...group, changed: false };
      if (!minimizeTileGroup(scope, group.tileId)) {
        throw new Error(`${group.name} cannot be minimized`);
      }
      return { ...group, minimized: true, changed: true };
    }
    case "tile.restore": {
      const group = groupOf(args);
      if (!group.minimized) return { ...group, changed: false };
      const entry = minimizedGroupsOf(scope).find((g) => g.tileKey === group.tileId);
      if (!entry || !restoreMinimizedGroup(scope, entry)) {
        throw new Error(`${group.name} cannot be restored`);
      }
      return { ...group, minimized: false, changed: true };
    }
    default:
      throw new Error(`Unknown tile request ${op}`);
  }
}
