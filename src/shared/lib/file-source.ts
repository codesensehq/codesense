// SPDX-License-Identifier: MIT
import { useWorktreeRosterStore } from "@/features/viewer/stores/worktree-roster-store";
import type { NavSource } from "./nav-lens";
import type { ContentSource } from "./team-content-context";
import { privateFile } from "./private-file";
import { relative } from "@/shared/lib/path";

/** Whether `filePath` lies in a context worktree of the loaded roster. */
export function inContextWorktree(filePath: string): boolean {
  return contextWorktreeOf(filePath) !== undefined;
}

function contextWorktreeOf(filePath: string) {
  return useWorktreeRosterStore
    .getState()
    .rows?.find((row) => row.kind === "context" && !!relative(row.path, filePath));
}

/** An opened file keeps its source when the nav switches to another one. */
export function resolveFileSource(
  filePath: string,
  clone?: Partial<ContentSource>,
  cloneRoot?: string | null,
): { source: NavSource; contentRoot: string; orgRoot: string | null } {
  const worktree = contextWorktreeOf(filePath);
  if (worktree?.kind === "context")
    return {
      source: { kind: "worktree", id: worktree.id },
      contentRoot: worktree.launchCwd,
      orgRoot: worktree.path,
    };
  const privatePath = privateFile(filePath);
  return {
    source: { kind: privatePath ? "private" : "clone" },
    contentRoot: privatePath?.contentRoot ?? clone?.teamContentPath ?? "",
    orgRoot: privatePath?.repoRoot ?? cloneRoot ?? clone?.contextRepoPath ?? null,
  };
}
