// SPDX-License-Identifier: MIT
import { basename } from "@/shared/lib/path";
import { isRemoteWorkspace } from "@/shared/lib/workspace-location";
import type { Workspace } from "@/shared/stores/viewer-store";
import { isLocalId } from "@/shared/tiling/tile-ref-grammar";

/** The diff tile key of a workspace's worktree, for a workspace of any kind: a machine's by its
 *  id, a local one by its folder name. Null when it has no directory, or a folder name the tile
 *  store refuses (a space, a `+`). */
export function diffKeyOfWorkspace(
  ws: Pick<Workspace, "id" | "cwd" | "location"> | null | undefined,
): string | null {
  if (!ws) return null;
  const id = isRemoteWorkspace(ws) ? ws.id : ws.cwd ? basename(ws.cwd) : "";
  return id && isLocalId(id) ? `diff:source:${id}` : null;
}
