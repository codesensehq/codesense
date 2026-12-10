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
 *   body layer and no edge, its workspace ▾ starting its top-left tile's tab row; or, with nothing
 *   bound, a tab row holding only the ▾ over its empty state under its own stop, which offers the
 *   team's open workspaces to show here. With `picker="window"` (the bottom beside main) it offers
 *   the window's open and saved workspaces instead, all but the one main shows.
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
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TileHostMount } from "@/features/shell/components/tile-host-mount";
import { WindowCorner, windowCornerWidth } from "@/features/shell/components/window-corner";
import { useWindowCorner } from "@/features/shell/lib/no-top-bar";
import { TileTabBar } from "@/features/viewer/components/tile-tab-bar";
import { WorkspaceSwitcher } from "@/features/viewer/components/workspace-switcher";
import { openSavedInArea } from "@/features/viewer/lib/named-workspaces-app";
import { AppButton } from "@/shared/components/app-button";
import { withErrorToast } from "@/shared/lib/with-error-toast";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { workspaceDisplayLabel } from "@/shared/lib/worktree";
import { useNamedWorkspaces } from "@/shared/stores/named-workspaces";
import { useUiStore } from "@/shared/stores/ui-store";
import { useLandmark } from "@/shared/tiling/landmarks";

import { ForegroundChrome } from "./foreground-chrome";
import {
  areaLandmark,
  areaScope,
  leaveAreaFocus,
  registerSlotArea,
  sendWorkspaceToArea,
  useSlotAreas,
  type SlotArea,
} from "./slot-areas";
import { useFrameArea, useFrameLabel } from "./slot-frame";
import { useMainIsSlot, useMainWorkspaceId, useOpenWorkspaces } from "./use-area-state";

const NO_TABS: readonly never[] = [];
const noop = () => {};

export function WorkspaceSlot({
  primary = false,
  teamKey,
  shown = true,
  picker = "team",
  reveal,
}: {
  primary?: boolean;
  /** The team the window shows: the primary area draws its foreground. */
  teamKey: string | null;
  /** Whether its tile host mounts: while its place shows. */
  shown?: boolean;
  /** What its empty state offers: the team's open workspaces, or the window's open and saved
   *  ones but the foreground's. */
  picker?: "team" | "window";
  /** Shows its place when it is hidden: a stable function, as it is part of the registration. */
  reveal?: () => void;
}) {
  const area = useFrameArea();
  const label = useFrameLabel();
  const landmark = areaLandmark(area, primary);
  useLayoutEffect(() => registerSlotArea({ id: area, primary, reveal }), [area, primary, reveal]);
  // Hidden, it holds no focus: the tile keys go back to the foreground, whichever path hid it.
  useLayoutEffect(() => {
    if (!shown) leaveAreaFocus(area);
  }, [area, shown]);
  // The primary area's scope is the team's from its first draw; its registration lands after.
  const scope = useSlotAreas((s) => (primary ? teamKey : areaScope(s, area, teamKey)));
  const [bodyLayer, setBodyLayer] = useState<HTMLElement | null>(null);
  // With main's slot off, the bottom is the one area and draws as it always has: no area tag and
  // no column of its own.
  const areas = useMainIsSlot();
  // With the nav collapsed and no top bar, the window's corner sits over main's top-left tile.
  const corner = useWindowCorner() && primary;
  if (!primary && !shown) return null;
  // Every other area's workspace ▾: it starts its top-left tile's tab row, or heads its empty
  // state in a row of its own.
  const switcher =
    !primary && teamKey ? <WorkspaceSwitcher area={area} label={label} teamKey={teamKey} /> : null;
  if (!primary && !scope) {
    const empty =
      picker === "window" ? (
        <WindowPickerEmptyState area={area} landmark={landmark} teamKey={teamKey} />
      ) : (
        <AreaEmptyState area={area} landmark={landmark} teamKey={teamKey} />
      );
    if (!switcher) return empty;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TileTabBar leading={switcher} tabs={NO_TABS} activeKey="" onSelect={noop} onClose={noop} />
        {empty}
      </div>
    );
  }
  const host = (
    <TileHostMount
      scope={scope}
      landmark={landmark}
      {...(primary
        ? { corner: corner ? windowCornerWidth() : undefined }
        : { role: "region" as const, bodyLayer, edge: false, leading: switcher })}
    />
  );
  if (primary) {
    return (
      <ForegroundChrome teamKey={teamKey} shown={shown} column={areas}>
        {corner && <WindowCorner />}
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
  const open = useOpenWorkspaces(teamKey);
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

/** The empty state's copy beside main: with something to pick, and with nothing. */
export const WINDOW_PICKER_HINT = "Show another workspace here.";
export const WINDOW_PICKER_NONE = "No other workspace to show here.";

/**
 * An area beside main with nothing to show, its own F6 stop: one action, Open workspace here, a
 * picker of the window's open workspaces and its saved ones, all but the one main shows. The one
 * picked is shown here, a saved one opened first. With nothing to pick it says so, with no action.
 */
function WindowPickerEmptyState({
  area,
  landmark,
  teamKey,
}: {
  area: SlotArea["id"];
  landmark: SlotArea["landmark"];
  teamKey: string | null;
}) {
  const landmarkRef = useLandmark(landmark);
  const open = useOpenWorkspaces(teamKey);
  const inMain = useMainWorkspaceId(teamKey);
  const saved = useNamedWorkspaces();
  const openHere = open.filter((ws) => ws.id !== inMain);
  const savedHere = saved.filter((row) => !row.open && !open.some((ws) => ws.id === row.id));
  const any = teamKey !== null && openHere.length + savedHere.length > 0;
  return (
    <div
      ref={landmarkRef}
      data-slot-area-empty=""
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="max-w-xs text-xs text-muted-foreground">
        {any ? WINDOW_PICKER_HINT : WINDOW_PICKER_NONE}
      </p>
      {teamKey && any && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <AppButton size="sm" data-testid="slot-area-open-workspace">
              Open workspace here
              <ChevronDown size={12} aria-hidden />
            </AppButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            {openHere.length > 0 && <DropdownMenuLabel>Open</DropdownMenuLabel>}
            {openHere.map((ws) => (
              <DropdownMenuItem
                key={ws.id}
                onSelect={() => sendWorkspaceToArea(workspaceKey(teamKey, ws), area)}
              >
                {workspaceDisplayLabel(ws)}
              </DropdownMenuItem>
            ))}
            {savedHere.length > 0 && <DropdownMenuLabel>Saved</DropdownMenuLabel>}
            {savedHere.map((row) => (
              <DropdownMenuItem
                key={row.id}
                onSelect={() =>
                  withErrorToast(
                    openSavedInArea(teamKey, row.id, area),
                    "Couldn't open the workspace: ",
                  )
                }
              >
                {row.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
