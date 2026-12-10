// SPDX-License-Identifier: MIT
/**
 * The chip a covering tile group's header shows: the group its spans cover, newest first, by the
 * group's name (a span covers a whole group, whatever tabs it holds), and "+N" for more. Clicking
 * it uncovers that group: the spans that covered it are given back, as the opposite arrow would.
 */
import { coveredGroupsOf, uncoverGroup } from "@/features/viewer/lib/tile-key-actions";
import { useTileSpanStack } from "@/features/viewer/lib/tile-span-stack";

/** The chip's words: "covering ‹group›", and "+N" for the rest. */
export function coverChipText(name: string, more: number): string {
  return `covering ${name}${more > 0 ? ` +${more}` : ""}`;
}

export function TileCoverChip({ scopeId, cell }: { scopeId: string; cell: string }) {
  // Read again whenever a span is made or given back.
  useTileSpanStack((s) => s.byScope[scopeId]);
  const covered = coveredGroupsOf(scopeId, cell);
  const first = covered[0];
  if (!first) return null;
  const text = coverChipText(first.name, covered.length - 1);
  return (
    <button
      type="button"
      data-tile-cover-chip=""
      title={`Uncover ${first.name}`}
      aria-label={`${text}. Uncover ${first.name}`}
      className="flex h-5 min-w-0 items-center rounded-full border border-border px-2 text-[11px] text-muted-foreground hover:bg-foreground/[0.07]"
      onClick={() => uncoverGroup(scopeId, cell, first.cell)}
    >
      <span className="truncate">{text}</span>
    </button>
  );
}
