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

/** The folder a workspace's Files list shows, rooted there: the workspace's own folder when it
 *  sits inside the team's content, else the team's content root (Team home's folder). */
export function workspaceFolderOf(cwd: string | undefined, contentRoot: string): string {
  return cwd && contentRoot && isWithin(contentRoot, cwd) ? cwd : contentRoot;
}
