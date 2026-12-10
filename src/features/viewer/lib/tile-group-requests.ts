// SPDX-License-Identifier: MIT
/**
 * The MCP tile-group tools' side in the viewer: `tile.list`, `tile.rename`, `tile.minimize` and
 * `tile.restore`, run on the focused scope's groups or, with `workspace`, a workspace's own;
 * `tile.move`, `tile.close` and `tile.openIn` rearrange them (`tile-group-moves.ts`). `handleNamedWorkspaceRequest` routes the
 * `tile.*` requests here, as the Rust tools send them. A group is named by its `tileId` or its
 * exact `name`; an unknown or ambiguous one throws a message the tool returns. A rename takes
 * no focus and is one undo step, by the agent that asked.
 */
import { leafRects, type UnitRect } from "@/shared/tiling/tile-keys";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import {
  findTileGroup,
  minimizedGroupsOf,
  minimizeTileGroup,
  renameTileGroup,
  restoreMinimizedGroup,
  tileGroupsOf,
  tileLayoutOf,
  tileNameOf,
} from "./tile-key-actions";
import {
  closeRequest,
  moveRequest,
  openInRequest,
  scopeForWorkspace,
  workspaceNameOf,
} from "./tile-group-moves";

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function groupOf(scope: string, args: Record<string, unknown>) {
  const found = findTileGroup(scope, {
    tileId: text(args.tileId),
    name: text(args.name),
  });
  if (!found.ok) throw new Error(found.reason);
  return found.group;
}

/** A unit rect in percent of the tiles' area, to a tenth. */
const percentOf = (rect: UnitRect) => {
  const pct = (v: number) => Math.round(v * 1000) / 10;
  return { x: pct(rect.x), y: pct(rect.y), w: pct(rect.w), h: pct(rect.h) };
};

/** `tile_list`'s group rows with each group's tabs, in tab order, and an open group's `rect`. A
 *  minimized group's tabs are the ones it keeps. */
function listOf(scope: string) {
  const layout = tileLayoutOf(scope);
  const rects = leafRects(layout.tree);
  const parked = new Map(minimizedGroupsOf(scope).map((g) => [g.tileKey, g.tabs]));
  const groups = (tileGroupsOf(scope) ?? []).map((group) => {
    const open = tabsOf(layout.cells, group.tileId);
    const keys = group.minimized ? (parked.get(group.tileId) ?? []) : open.keys;
    const tabs = keys.map((key) => ({
      key,
      title: tileNameOf(scope, key),
      ...(group.minimized ? {} : { active: key === open.active }),
    }));
    const rect = group.minimized ? undefined : rects.get(group.tileId);
    return { ...group, ...(rect ? { rect: percentOf(rect) } : {}), tabs };
  });
  const workspace = workspaceNameOf(scope);
  return { ...(workspace ? { workspace } : {}), groups };
}

export function handleTileGroupRequest(
  op: string,
  args: Record<string, unknown>,
): unknown | Promise<unknown> {
  switch (op) {
    case "tile.move":
      return moveRequest(args);
    case "tile.close":
      return closeRequest(args);
    case "tile.openIn":
      return openInRequest(args);
  }
  const scope = scopeForWorkspace(args.workspace);
  switch (op) {
    case "tile.list":
      return listOf(scope);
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
      const group = groupOf(scope, args);
      if (group.minimized) return { ...group, changed: false };
      if (!minimizeTileGroup(scope, group.tileId, { keepFocus: true })) {
        throw new Error(`${group.name} cannot be minimized`);
      }
      return { ...group, minimized: true, changed: true };
    }
    case "tile.restore": {
      const group = groupOf(scope, args);
      if (!group.minimized) return { ...group, changed: false };
      const entry = minimizedGroupsOf(scope).find((g) => g.tileKey === group.tileId);
      if (!entry || !restoreMinimizedGroup(scope, entry, { keepFocus: true })) {
        throw new Error(`${group.name} cannot be restored`);
      }
      return { ...group, minimized: false, changed: true };
    }
    default:
      throw new Error(`Unknown tile request ${op}`);
  }
}
