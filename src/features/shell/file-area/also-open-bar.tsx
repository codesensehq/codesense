// SPDX-License-Identifier: MIT
/**
 * The one-line bar at the top of a file area tab whose file a workspace off screen holds too:
 * "Also open in ‹workspace› · Show". It is the find bar's strip (`FIND_BAR_STRIP_CLASS`), drawn
 * above it when find is open, and it has no ×: it goes when the other copy closes or comes on
 * screen. Its line is a status, said once as the tab opens; Show switches main to the workspace
 * and focuses the file's tab there (`showInWorkspace`).
 */
import { useEffect, useState } from "react";

import { FIND_BAR_STRIP_CLASS } from "@/features/viewer/components/find-bar";
import { usePillLabel } from "@/features/viewer/components/workspace-pill";
import { hiddenWorkspaceHolding } from "@/features/viewer/lib/tile-key-actions";
import { AppButton as Button } from "@/shared/components/app-button";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { showInWorkspace } from "./file-area";

type Holder = Workspace | null;

/** The workspace off screen that holds `key` too, followed as workspaces and their tabs change. */
function useHiddenHolder(teamKey: string | null, key: string): Holder {
  const read = (): Holder => (teamKey ? hiddenWorkspaceHolding(teamKey, key) : null);
  const [holder, setHolder] = useState<Holder>(read);
  useEffect(() => {
    const follow = () => setHolder(teamKey ? hiddenWorkspaceHolding(teamKey, key) : null);
    follow();
    const viewer = useViewerStore.subscribe(follow);
    const cells = useTileCellTabs.subscribe(follow);
    return () => {
      viewer();
      cells();
    };
  }, [teamKey, key]);
  return holder;
}

export function AlsoOpenBar({ teamKey, tileKey }: { teamKey: string | null; tileKey: string }) {
  const holder = useHiddenHolder(teamKey, tileKey);
  if (!teamKey || !holder) return null;
  return <AlsoOpenLine teamKey={teamKey} tileKey={tileKey} holder={holder} />;
}

/** The bar's line: the workspace named as its pill names it, and Show. */
function AlsoOpenLine({
  teamKey,
  tileKey,
  holder,
}: {
  teamKey: string;
  tileKey: string;
  holder: Workspace;
}) {
  const name = usePillLabel(holder);
  return (
    <div data-testid="file-area-also-open" className={`${FIND_BAR_STRIP_CLASS} shrink-0`}>
      <div className="flex h-7 min-w-0 items-center gap-1.5 text-xs">
        <p role="status" className="min-w-0 truncate text-muted-foreground">
          Also open in <span className="font-medium text-foreground">{name}</span>
        </p>
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs"
          aria-label={`Show in ${name}`}
          onClick={() => showInWorkspace(teamKey, holder.id, tileKey)}
        >
          Show
        </Button>
      </div>
    </div>
  );
}
