// SPDX-License-Identifier: MIT
/**
 * The one place that says which repo and which folder a workspace belongs to. The Workspaces
 * tree and Files ask here and nowhere else. A workspace owns the folder it is linked to
 * (`folder`, saved with it). One unlinked on purpose (`folder: ""`) owns none. One never
 * linked owns its working folder when that sits inside the team's root, and otherwise owns none;
 * a workspace that owns none shows the team's root. Roots are plain root paths,
 * whatever store holds them, so a new kind of root slots in here without touching the callers.
 */
import { isWithin, samePath } from "@/shared/lib/path";

/** A repo as this file needs it: its key (the org's slug) and its root on disk. */
export interface RepoRoot {
  key: string;
  root: string;
}

/** What this file reads of a workspace: its working folder and its linked folder ("" for
 *  unlinked on purpose, absent for never linked). */
export interface WorkspaceFolders {
  cwd?: string;
  folder?: string;
}

/** The repo whose root holds the workspace's folder (its link, else its working folder), the
 *  deepest when roots nest; `fallback` when none does, or the workspace has no folder. */
export function workspaceRepoOf(
  ws: WorkspaceFolders,
  repos: readonly RepoRoot[],
  fallback: string,
): string {
  const at = ws.folder || ws.cwd;
  if (!at) return fallback;
  let best: RepoRoot | undefined;
  for (const repo of repos)
    if (repo.root && isWithin(repo.root, at) && (!best || repo.root.length > best.root.length))
      best = repo;
  return best?.key ?? fallback;
}

/** A folder inside `root` and not `root` itself: the root is everyone's, so no one workspace
 *  owns it. */
function strictlyInside(root: string, path: string | undefined): path is string {
  return !!path && !!root && isWithin(root, path) && !samePath(root, path);
}

/** A workspace's own folder: its link; never linked, its working folder when that sits inside
 *  `root`; null when it owns none (it shows the root). */
export function ownFolderOf(ws: WorkspaceFolders, root: string): string | null {
  if (ws.folder !== undefined) return ws.folder || null;
  return strictlyInside(root, ws.cwd) ? ws.cwd : null;
}

/** The folder a workspace's Files list shows, rooted there: its own folder, else `root` (Team
 *  home's). */
export function workspaceFolderOf(ws: WorkspaceFolders, root: string): string {
  return ownFolderOf(ws, root) ?? root;
}

/** The folder to link a workspace saved before links existed to: the one it already mirrors,
 *  its working folder when that sits inside one of `roots`; null when it was ever linked or
 *  unlinked, or owns no folder. Nothing on disk moves. */
export function folderToLink(ws: WorkspaceFolders, roots: readonly string[]): string | null {
  if (ws.folder !== undefined) return null;
  return roots.some((root) => strictlyInside(root, ws.cwd)) ? ws.cwd! : null;
}

/** How many changed files sit in each workspace's own folder, by workspace id; a workspace
 *  with no folder of its own, or no changes, has no entry. Each file counts once, for the
 *  deepest folder holding it, so a parent rolled up with its children counts it once. */
export function changesByWorkspace(
  byId: ReadonlyMap<string, WorkspaceFolders>,
  root: string,
  changedPaths: Iterable<string>,
): Map<string, number> {
  const folders = [...byId].flatMap(([id, ws]) => {
    const folder = ownFolderOf(ws, root);
    return folder ? [{ id, folder }] : [];
  });
  const out = new Map<string, number>();
  for (const path of changedPaths) {
    let owner: { id: string; folder: string } | undefined;
    for (const f of folders)
      if (isWithin(f.folder, path) && (!owner || f.folder.length > owner.folder.length)) owner = f;
    if (owner) out.set(owner.id, (out.get(owner.id) ?? 0) + 1);
  }
  return out;
}
