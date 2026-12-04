// SPDX-License-Identifier: MIT
/**
 * One slot area of the window: it registers itself (`slot-areas.ts`) while mounted and draws the
 * scope the registry gives it through the one tile host every window uses (`TileHostMount`).
 *
 * - The primary area draws the team's foreground with the host's defaults: the window's `main`
 *   region, the `tiles` stop, the pinned edge and the main row's body layer, inside the
 *   foreground's chrome (`ForegroundChrome`). With no team it still mounts the host, empty, as
 *   the window always has.
 * - Any other area draws its bound workspace's own tree in its own region and stop, with its own
 *   body layer and no edge, or, with nothing bound, its empty state under its own stop, which
 *   offers the team's open workspaces to show here.
 *
 * The code is the same for every area: nothing here names one, and every place that shows a
 * workspace mounts this component. Its frame (the strip, the no-workspace line) is `SlotFrame`'s,
 * which gives it its area's id: it draws only inside one. Its F6 stop follows from that id and
 * whether it is primary (`areaLandmark`).
 */
import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TileHostMount } from "@/features/shell/components/tile-host-mount";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { AppButton } from "@/shared/components/app-button";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { workspaceDisplayLabel } from "@/shared/lib/worktree";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";

import { ForegroundChrome } from "./foreground-chrome";
import {
  areaLandmark,
  areaScope,
  registerSlotArea,
  sendWorkspaceToArea,
  useSlotAreas,
  type SlotArea,
} from "./slot-areas";
import { useFrameArea } from "./slot-frame";

export function WorkspaceSlot({
  primary = false,
  teamKey,
  shown = true,
}: {
  primary?: boolean;
  /** The team the window shows: the primary area draws its foreground. */
  teamKey: string | null;
  /** Whether its tile host mounts: while its place shows. */
  shown?: boolean;
}) {
  const area = useFrameArea();
  const landmark = areaLandmark(area, primary);
  useLayoutEffect(() => registerSlotArea({ id: area, primary }), [area, primary]);
  // The primary area's scope is the team's from its first draw; its registration lands after.
  const scope = useSlotAreas((s) => (primary ? teamKey : areaScope(s, area, teamKey)));
  const [bodyLayer, setBodyLayer] = useState<HTMLElement | null>(null);
  // With main's slot off, the bottom is the one area and draws as it always has: no area tag and
  // no column of its own.
  const areas = useViewerStore(isMainSlot);
  if (!primary && !shown) return null;
  if (!primary && !scope)
    return <AreaEmptyState area={area} landmark={landmark} teamKey={teamKey} />;
  const host = (
    <TileHostMount
      scope={scope}
      landmark={landmark}
      {...(primary ? {} : { role: "region" as const, bodyLayer, edge: false })}
    />
  );
  if (primary) {
    return (
      <ForegroundChrome teamKey={teamKey} shown={shown} column={areas}>
        {areas ? (
          <div data-tile-area={area} className="contents">
            {host}
          </div>
        ) : (
          host
        )}
      </ForegroundChrome>
    );
  }
  return (
    <div data-tile-area={area} className="relative min-h-0 flex-1">
      {host}
      <div
        ref={setBodyLayer}
        data-tile-body-layer=""
        className="pointer-events-none absolute inset-0 z-0"
      />
    </div>
  );
}

const NO_WORKSPACES: Workspace[] = [];

/** An area with nothing to show, its own F6 stop: it offers the team's open workspaces, and the
 *  one picked opens here. With none open it opens the workspace palette, where one comes from;
 *  with no team there is no palette, so it says where a workspace comes from. */
function AreaEmptyState({
  area,
  landmark,
  teamKey,
}: {
  area: SlotArea["id"];
  landmark: SlotArea["landmark"];
  teamKey: string | null;
}) {
  const landmarkRef = useLandmark(landmark);
  const open = useViewerStore((s) => (teamKey ? s.workspaces[teamKey] : null) ?? NO_WORKSPACES);
  const openPalette = useUiStore((s) => s.setWorkspacePaletteOpen);
  return (
    <div
      ref={landmarkRef}
      data-slot-area-empty=""
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <div className="max-w-xs">
        <p className="text-sm text-foreground">No workspace here</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {!teamKey
            ? "Open a context repo, then open a workspace to show it here."
            : open.length > 0
              ? "Pick an open workspace to show it here."
              : "Open a workspace first, then show it here."}
        </p>
      </div>
      {teamKey && open.length === 0 && (
        <AppButton size="sm" data-testid="slot-area-open-palette" onClick={() => openPalette(true)}>
          Open a workspace
        </AppButton>
      )}
      {teamKey && open.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <AppButton size="sm" data-testid="slot-area-open-workspace">
              Open workspace here
              <ChevronDown size={12} aria-hidden />
            </AppButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            {open.map((ws) => (
              <DropdownMenuItem
                key={ws.id}
                onSelect={() => sendWorkspaceToArea(workspaceKey(teamKey, ws), area)}
              >
                {workspaceDisplayLabel(ws)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
