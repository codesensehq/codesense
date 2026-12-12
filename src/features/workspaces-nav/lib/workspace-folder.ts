// SPDX-License-Identifier: MIT
/**
 * The one place that says which context repo and which folder a workspace belongs to. The
 * Workspaces tree and Files ask here and nowhere else. Today there is no saved link from a
 * workspace to its folder, so the answer is read from the workspace's own folder (`cwd`): the
 * context repo whose root holds it, else the repo the window shows. When workspaces get a saved
 * folder link, only this file's bodies change; its callers stay as they are.
 */
import { isWithin } from "@/shared/lib/path";

/** A context repo as this file needs it: its key (the org's slug) and its root on disk. */
export interface RepoRoot {
  key: string;
  root: string;
}

/** The context repo whose root holds `cwd`, the deepest when roots nest; `fallback` when none
 *  does, or the workspace has no folder. */
export function workspaceRepoOf(
  cwd: string | undefined,
  repos: readonly RepoRoot[],
  fallback: string,
): string {
  if (!cwd) return fallback;
  let best: RepoRoot | undefined;
  for (const repo of repos)
    if (repo.root && isWithin(repo.root, cwd) && (!best || repo.root.length > best.root.length))
      best = repo;
  return best?.key ?? fallback;
}

/** A workspace's own folder: its folder when it sits inside the team's content, else null (it
 *  has none of its own, and shows the team's). */
export function ownFolderOf(cwd: string | undefined, contentRoot: string): string | null {
  return cwd && contentRoot && isWithin(contentRoot, cwd) ? cwd : null;
}

/** The folder a workspace's Files list shows, rooted there: its own folder, else the team's
 *  content root (Team home's folder). */
export function workspaceFolderOf(cwd: string | undefined, contentRoot: string): string {
  return ownFolderOf(cwd, contentRoot) ?? contentRoot;
}

/** How many changed files sit in each workspace's own folder, by workspace id; a workspace
 *  with no folder of its own, or no changes, has no entry. */
export function changesByWorkspace(
  cwdById: ReadonlyMap<string, string | undefined>,
  contentRoot: string,
  changedPaths: Iterable<string>,
): Map<string, number> {
  const out = new Map<string, number>();
  const paths = [...changedPaths];
  for (const [id, cwd] of cwdById) {
    const folder = ownFolderOf(cwd, contentRoot);
    if (!folder) continue;
    const n = paths.filter((p) => isWithin(folder, p)).length;
    if (n > 0) out.set(id, n);
  }
  return out;
}
