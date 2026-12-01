// SPDX-License-Identifier: MIT
/** The story's Diff state, as the workspace header's Diff button and the story page's Diff link
 *  both show it: its face, and the Diff tile a live state opens. */
import { useStoryWorktrees } from "@/features/git-sync/lib/use-story-worktrees";

import { diffFace, diffState, type DiffState } from "../lib/workspace-header-model";

export function useStoryDiff(
  storyId: string,
  merged: boolean,
): { diff: DiffState; face: ReturnType<typeof diffFace>; key: string | null } {
  const { rows } = useStoryWorktrees(storyId, true);
  const diff = diffState({ rows, merged, storyId });
  const face = diffFace(diff);
  const key = diff.state === "changes" || diff.state === "merged" ? diff.worktree : null;
  return { diff, face, key };
}
