// SPDX-License-Identifier: MIT
/**
 * The bottom bar of minimized tile groups: 32px with a top border, drawn only while a group is
 * minimized. One chip each, oldest first, in the open-work strip's own chip (its class, its
 * "needs you" mark, its ×) with the dashed minimized edge; what doesn't fit folds into +N. A click,
 * Enter or Space restores the group to its old spot; × closes it as Close tile does, after the same
 * ask. The groups are the scope's closed list's minimized entries (`minimizedGroupsOf`), so they
 * come back on relaunch.
 */
import { X } from "lucide-react";
import { memo, useMemo, useSyncExternalStore } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { workspaceLabelOf } from "@/features/viewer/hooks/use-workspace-label";
import { useWaitingAgentKeys } from "@/features/viewer/lib/agent-waiting";
import { overflowLabel } from "@/features/viewer/lib/tile-chrome-fit";
import {
  closeMinimizedGroup,
  minimizedGroupsOf,
  restoreMinimizedGroup,
  type MinimizedGroup,
} from "@/features/viewer/lib/tile-key-actions";
import { cn } from "@/lib/utils";
import {
  SWITCH_SEGMENT,
  SWITCH_SEGMENT_OFF,
  SWITCH_TRACK,
} from "@/features/workspaces-nav/components/left-nav-toggle";
import { StatusMark } from "@/shared/components/status-mark";
import { closedVersionOf, subscribeClosed } from "@/shared/stores/layout-store-client";
import { namedWorkspaceById } from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { teamOfScope, type TileScopeId } from "@/features/viewer/lib/tile-scope";

/** A chip of the bar: a segment of the nav switch's track, text only. */
const SEGMENT_CLASS = cn(
  "flex min-w-0 items-center gap-1 whitespace-nowrap px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  SWITCH_SEGMENT,
);

/** The chips drawn before the rest fold into +N. */
const CHIPS_SHOWN = 6;

/** A minimized group's readable name, never a raw key (SV-TW-331): its set name, else for a
 *  workspace's group the workspace's label, else its front tab's face name. */
export function useMinimizedGroupName(scopeId: TileScopeId, group: MinimizedGroup): string {
  const workspace = useViewerStore((s) =>
    group.name
      ? undefined
      : s.workspaces[teamOfScope(scopeId)]?.find((w) => w.id === group.tileKey),
  );
  if (group.name) return group.name;
  if (workspace) {
    return workspaceLabelOf(workspace, { namedName: namedWorkspaceById(workspace.id)?.name });
  }
  const front = group.tabs[0] ?? group.tileKey;
  return tabFaceOfKey(front).name;
}

/** The minimized groups of `scopeId` that still wait: one whose tabs are all open in a tile
 *  again (an undo brought it back) is not a chip. Re-read on each closed-list change. */
export function useMinimizedGroups(
  scopeId: TileScopeId | null,
  openKeys: ReadonlySet<string>,
): MinimizedGroup[] {
  const version = useSyncExternalStore(subscribeClosed, closedVersionOf);
  return useMemo(
    () =>
      scopeId
        ? minimizedGroupsOf(scopeId).filter((g) => !g.tabs.every((key) => openKeys.has(key)))
        : [],
    // `version` is what makes the closed list read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopeId, openKeys, version],
  );
}

export function MinimizedTileBar({
  scopeId,
  groups,
}: {
  scopeId: TileScopeId;
  groups: readonly MinimizedGroup[];
}) {
  const shown = groups.slice(0, CHIPS_SHOWN);
  const folded = groups.slice(CHIPS_SHOWN);
  return (
    <nav
      aria-label="Minimized groups"
      data-testid="minimized-tile-bar"
      className="pointer-events-auto absolute inset-x-0 bottom-0 z-10 flex h-8 min-w-0 items-center gap-1 overflow-hidden border-t border-border bg-muted/30 px-1 text-xs"
    >
      <div className={cn("flex min-w-0 items-center", SWITCH_TRACK)}>
        {shown.map((group) => (
          <MinimizedChip
            key={`${group.tileKey}:${group.tabs.join()}`}
            scopeId={scopeId}
            group={group}
          />
        ))}
        {folded.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-strip-item="more"
                aria-label={overflowLabel(folded.length, ["minimized group", "minimized groups"])}
                className={cn(SEGMENT_CLASS, SWITCH_SEGMENT_OFF)}
              >
                {`+${folded.length}`}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {folded.map((group) => (
                <FoldedGroupItem key={group.tileKey} scopeId={scopeId} group={group} />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </nav>
  );
}

/** A folded group's row in +N's menu. */
function FoldedGroupItem({ scopeId, group }: { scopeId: TileScopeId; group: MinimizedGroup }) {
  const name = useMinimizedGroupName(scopeId, group);
  return (
    <DropdownMenuItem onSelect={() => restoreMinimizedGroup(scopeId, group)}>
      {name}
    </DropdownMenuItem>
  );
}

const MinimizedChip = memo(function MinimizedChip({
  scopeId,
  group,
}: {
  scopeId: TileScopeId;
  group: MinimizedGroup;
}) {
  const needs = useWaitingAgentKeys(group.tabs).length > 0;
  const name = useMinimizedGroupName(scopeId, group);
  const label = `${name}, minimized${needs ? ", needs you" : ""}. Click to restore it`;
  return (
    <span
      data-strip-item="chip"
      data-minimized-chip={group.tileKey}
      data-strip-label={name}
      // The pill's own chip, with the minimized card's dashed edge in the drop outline's accent.
      className="group cs-workspace-card-minimized relative flex shrink-0 items-center rounded border border-accent"
    >
      <button
        type="button"
        aria-label={label}
        title={label}
        className={cn(SEGMENT_CLASS, SWITCH_SEGMENT_OFF, "pr-5")}
        onClick={() => restoreMinimizedGroup(scopeId, group)}
      >
        <span className="min-w-0 truncate">{name}</span>
        {needs && <StatusMark mark="question" size="sm" />}
      </button>
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        title={`Close ${name}`}
        className="absolute right-0.5 flex h-4 w-4 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground"
        onClick={() => void closeMinimizedGroup(scopeId, group)}
      >
        <X size={10} aria-hidden />
      </button>
    </span>
  );
});
