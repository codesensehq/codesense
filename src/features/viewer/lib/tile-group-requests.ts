// SPDX-License-Identifier: MIT
/**
 * The MCP tile-group tools' side in the viewer: `tile.list` and `tile.rename`, run on the
 * focused scope's groups or, with `workspace`, a workspace's own;
 * `tile.move`, `tile.close` and `tile.openIn` rearrange them (`tile-group-moves.ts`), and
 * `tile.openSession` opens a running session here (`open-session-here.ts`). `handleNamedWorkspaceRequest` routes the
 * `tile.*` requests here, as the Rust tools send them. A group is named by its `tileId` or its
 * exact `name`; an unknown or ambiguous one throws a message the tool returns. A rename takes
 * no focus and is one undo step, by the agent that asked.
 */
import { leafRects, type UnitRect } from "@/shared/tiling/tile-keys";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import {
  findTileGroup,
  renameTileGroup,
  tileGroupsOf,
  tileLayoutOf,
  tileNameOf,
} from "./tile-key-actions";
import { openSessionHere } from "./open-session-here";
import {
  closeRequest,
  moveRequest,
  openInRequest,
  scopeForWorkspace,
  workspaceNameOf,
} from "./tile-group-moves";

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** A unit rect in percent of the tiles' area, to a tenth. */
const percentOf = (rect: UnitRect) => {
  const pct = (v: number) => Math.round(v * 1000) / 10;
  return { x: pct(rect.x), y: pct(rect.y), w: pct(rect.w), h: pct(rect.h) };
};

/** `tile_list`'s group rows with each group's tabs, in tab order, and an open group's `rect`. A
 *  covered group keeps its tabs while it is covered, and has no rect. */
function listOf(scope: string) {
  const layout = tileLayoutOf(scope);
  const rects = leafRects(layout.tree);
  const groups = (tileGroupsOf(scope) ?? []).map((group) => {
    const open = tabsOf(layout.cells, group.tileId);
    const tabs = open.keys.map((key) => ({
      key,
      title: tileNameOf(scope, key),
      active: key === open.active,
    }));
    const rect = rects.get(group.tileId);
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
    case "tile.openSession": {
      const handle = text(args.handle);
      if (!handle) throw new Error("give the session's handle: session:<handle>");
      const session = text(args.session);
      const opened = openSessionHere(
        handle,
        session ? { kind: "agent", id: session } : { kind: "person" },
      );
      if (opened.status === "refused") throw new Error(opened.reason);
      return { tileKey: opened.tab, tileId: opened.tileId, group: opened.group };
    }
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
    default:
      throw new Error(`Unknown tile request ${op}`);
  }
}
