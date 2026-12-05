// SPDX-License-Identifier: MIT
/**
 * The diff tile's history view: a folder's commits drawn as a graph, the working tree on top.
 * Picking a row reports it through `onSelect`; the tile's diff pane shows that row's changes
 * (see `useDiffSelection`). Remote folders have no commit graph command yet.
 */
import type { SourceRepo } from "@/features/git-sync/lib/source-redline-source";

import { CommitGraphRail, type WorkingSummary } from "./commit-graph-rail";

export interface DiffHistoryViewProps {
  repo: SourceRepo;
  /** The picked commit's sha; null is the working-tree row, the current changes. */
  selected: string | null;
  onSelect: (sha: string | null) => void;
  /** The tile is narrow: list only, the picked commit's diff full-width. */
  narrow: boolean;
  /** The working changes' totals for the top row; null hides it (nothing uncommitted). Left
   *  out, the row shows without a summary. */
  working?: WorkingSummary | null;
}

export function DiffHistoryView({
  repo,
  selected,
  onSelect,
  narrow,
  working,
}: DiffHistoryViewProps) {
  if (repo.kind === "remote") {
    return (
      <div
        role="status"
        data-testid="diff-history-remote"
        className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground"
      >
        History isn&apos;t available for remote folders yet
      </div>
    );
  }
  return (
    <div
      data-testid="diff-history-view"
      data-narrow={narrow}
      className="flex h-full min-h-0 flex-col p-1"
    >
      <CommitGraphRail
        ws={{ id: repo.cwd, cwd: repo.cwd }}
        worktreeNonce={0}
        activeTabSessionId={undefined}
        selected={selected}
        onSelect={onSelect}
        compact={narrow}
        history
        working={working}
      />
    </div>
  );
}
