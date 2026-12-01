// SPDX-License-Identifier: MIT
/** The story's Diff state, as the workspace header's Diff button and the story page's Diff link
 *  both show it: its face, and the Diff tile a live state opens. */
import { useEffect, useState } from "react";

import { getLeadDiff } from "@/features/git-sync/lib/publish-set-source";
import type { LeadDiff } from "@/features/git-sync/lib/types";
import { useStoryWorktrees } from "@/features/git-sync/lib/use-story-worktrees";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { sessionRecord } from "@/tauri/commands";

import { storyLead } from "../lib/story-workspace";
import { diffFace, diffState, type DiffState } from "../lib/workspace-header-model";

export function useStoryDiff(
  storyId: string,
  merged: boolean,
): { diff: DiffState; face: ReturnType<typeof diffFace>; key: string | null } {
  const { rows } = useStoryWorktrees(storyId, true);
  // The lead's diff tells (c) from (e), so it is read only when the story has no worktree.
  const lead = useStoryLeadDiff(storyId, !merged && rows.length === 0);
  const diff = diffState({ rows, merged, storyId, lead });
  const face = diffFace(diff);
  const key = diff.state === "changes" || diff.state === "merged" ? diff.worktree : null;
  return { diff, face, key };
}

/** The combined diff of the work item the story's lead belongs to, from its session record, or
 *  null when the lead, its work item or the diff is not known. */
export async function leadDiffOfHandle(handle: string): Promise<LeadDiff | null> {
  const record = await sessionRecord({ handle }).catch(() => null);
  const workItem = (record as { workItem?: unknown } | null)?.workItem;
  if (typeof workItem !== "string" || !workItem) return null;
  return getLeadDiff(workItem).catch(() => null);
}

/** {@link leadDiffOfHandle} for the story's lead, read while `wanted` and again when the lead
 *  changes. */
function useStoryLeadDiff(storyId: string, wanted: boolean): LeadDiff | null {
  const handle = useInboxSessionsStore((s) =>
    wanted ? (storyLead(storyId, s.sessions)?.handle ?? null) : null,
  );
  const [read, setRead] = useState<{ handle: string; diff: LeadDiff | null } | null>(null);
  useEffect(() => {
    if (!handle) return;
    let live = true;
    void leadDiffOfHandle(handle).then((diff) => {
      if (live) setRead({ handle, diff });
    });
    return () => {
      live = false;
    };
  }, [handle]);
  return read && read.handle === handle ? read.diff : null;
}
