// SPDX-License-Identifier: MIT
/**
 * The thin bar a file tile shows when the file changed on disk under unsaved edits: who changed
 * it, Review changes (opens the merge view) and Keep mine (saves over it). Autosave waits while
 * it shows.
 */
import { OUTSIDE_WRITER } from "@/shared/tiling/file-save-state";

const BUTTON =
  "shrink-0 rounded border border-border px-1.5 py-0.5 text-[0.7rem] font-medium hover:bg-accent";

export function OutsideChangeBar({
  name,
  onReview,
  onKeepMine,
  reviewLabel = "Review changes",
}: {
  name: string;
  /** The first button's words; a file with no merge view says what it does instead. */
  reviewLabel?: string;
  onReview: () => void;
  onKeepMine: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid="outside-change-bar"
      className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--cs-warning-bg)] px-2.5 py-1 text-xs"
    >
      <span className="min-w-0 flex-1 truncate">
        {name === OUTSIDE_WRITER
          ? "This file changed outside CodeSense"
          : `${name} changed this file`}
      </span>
      <button type="button" className={BUTTON} onClick={onReview}>
        {reviewLabel}
      </button>
      <button type="button" className={BUTTON} onClick={onKeepMine}>
        Keep mine
      </button>
    </div>
  );
}
