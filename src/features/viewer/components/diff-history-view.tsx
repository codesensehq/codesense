// SPDX-License-Identifier: MIT
/**
 * The diff tile's history view: a folder's commits, the working tree on top. This is the stub the
 * tile mounts; the real view replaces its body and keeps its props.
 */
import type { SourceRepo } from "@/features/git-sync/lib/source-redline-source";

export interface DiffHistoryViewProps {
  repo: SourceRepo;
  /** The picked commit's sha; null is the working-tree row, the current changes. */
  selected: string | null;
  onSelect: (sha: string | null) => void;
  /** The tile is narrow: list only, the picked commit's diff full-width. */
  narrow: boolean;
}

export function DiffHistoryView(_props: DiffHistoryViewProps) {
  return (
    <div
      role="status"
      className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground"
    >
      History
    </div>
  );
}
