// SPDX-License-Identifier: MIT
/**
 * The diff tile's history view: a folder's commits, the working tree on top. This is the stub the
 * tile mounts, with the working-changes row only; the real view replaces its body and keeps its
 * props.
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

export function DiffHistoryView({ selected, onSelect }: DiffHistoryViewProps) {
  return (
    <div data-testid="diff-history-stub" className="flex h-full flex-col p-1 text-xs">
      <div className="px-1 pb-1 font-semibold text-muted-foreground">History</div>
      <button
        type="button"
        aria-current={selected === null ? "true" : undefined}
        onClick={() => onSelect(null)}
        className={`rounded px-2 py-1 text-left ${selected === null ? "bg-accent" : "hover:bg-foreground/5"}`}
      >
        Working changes
      </button>
    </div>
  );
}
