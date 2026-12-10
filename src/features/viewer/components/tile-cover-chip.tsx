// SPDX-License-Identifier: MIT
/**
 * The chip a covering tile group's header shows: what its spans cover, newest first, by the
 * covered group's name and its shown tab's icon, "+N" for more, and "· ‹agent› needs you" while an
 * agent there waits on the person. Clicking it uncovers the newest covered group: the spans that
 * covered it are given back, as the opposite arrow would.
 */
import { useWaitingAgentKeys } from "@/features/viewer/lib/agent-waiting";
import { tileLayoutOf, uncoverGroup } from "@/features/viewer/lib/tile-key-actions";
import { renamesOf } from "@/features/viewer/lib/tile-group-names";
import { coveredBy, useTileSpanStack } from "@/features/viewer/lib/tile-span-stack";

import { tabFaceOfKey } from "./tile-tab-faces";
import { TileRailFace } from "./tile-tab-bar";

/** The chip's words: "covering ‹name›", "+N" for the rest, then who waits, if anyone. */
export function coverChipText(name: string, more: number, waiter: string | null): string {
  return `covering ${name}${more > 0 ? ` +${more}` : ""}${waiter ? ` · ${waiter} needs you` : ""}`;
}

export function TileCoverChip({ scopeId, cell }: { scopeId: string; cell: string }) {
  // Read again whenever a span is made or given back.
  useTileSpanStack((s) => s.byScope[scopeId]);
  const covered = coveredBy(scopeId, tileLayoutOf(scopeId).tree, cell).map((c) => c.group);
  const waiting = useWaitingAgentKeys(covered.flatMap((group) => group.tabs.keys));
  const first = covered[0];
  if (!first) return null;
  const name = renamesOf(scopeId, [first.cell])[first.cell] ?? tabFaceOfKey(first.tabs.active).name;
  const waiter = waiting[0] ? tabFaceOfKey(waiting[0]).name : null;
  const text = coverChipText(name, covered.length - 1, waiter);
  return (
    <button
      type="button"
      data-tile-cover-chip=""
      title={`Uncover ${name}`}
      aria-label={`${text}. Uncover ${name}`}
      className={`flex h-5 min-w-0 items-center gap-1 rounded-full border border-border px-1.5 text-[11px] hover:bg-foreground/[0.07] ${
        waiter ? "text-needs-ink" : "text-muted-foreground"
      }`}
      onClick={() => uncoverGroup(scopeId, cell, first.cell)}
    >
      <TileRailFace tab={tabFaceOfKey(first.tabs.active)} />
      <span className="truncate">{text}</span>
    </button>
  );
}
