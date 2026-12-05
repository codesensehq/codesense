// SPDX-License-Identifier: MIT
/**
 * The diff tile's history view: a folder's commits drawn as a graph, the working tree on top.
 * Picking a row reports it through `onSelect`; the tile's diff pane shows that row's changes
 * (see `useDiffSelection`). Remote folders have no commit graph command yet.
 */
import type { SourceRepo } from "@/features/git-sync/lib/source-redline-source";

import { useSourceChangeset } from "../lib/use-source-diff";
import { CommitGraphRail, type WorkingSummary } from "./commit-graph-rail";

export interface DiffHistoryViewProps {
  repo: SourceRepo;
  /** The picked commit's sha; null is the working-tree row, the current changes. */
  selected: string | null;
  onSelect: (sha: string | null) => void;
  /** The tile is narrow: list only, the picked commit's diff full-width. */
  narrow: boolean;
  /** What the working changes are read against, and the tile's change counter. */
  baseRef?: string;
  worktreeNonce?: number;
}

/** The top row's totals; null while there are no working changes, undefined until they load. */
function useWorkingSummary(
  repo: SourceRepo,
  baseRef: string | undefined,
  nonce: number,
): WorkingSummary | null | undefined {
  const { files } = useSourceChangeset(repo, baseRef, repo.kind === "local", nonce);
  if (!files) return undefined;
  if (files.length === 0) return null;
  return {
    files: files.length,
    added: files.reduce((n, f) => n + (f.added ?? 0), 0),
    removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
  };
}

export function DiffHistoryView({
  repo,
  selected,
  onSelect,
  narrow,
  baseRef,
  worktreeNonce = 0,
}: DiffHistoryViewProps) {
  const working = useWorkingSummary(repo, baseRef, worktreeNonce);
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
        worktreeNonce={worktreeNonce}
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
