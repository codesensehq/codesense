// SPDX-License-Identifier: MIT
import type { ReactNode } from "react";
import { GlobalCli } from "@/features/viewer/components/global-cli";

/** A window place that shows a workspace: the bottom, and main with its slot on. */
export type WorkspaceSlotPlace = "main" | "bottom" | "right";

const PLACE_LABEL: Record<WorkspaceSlotPlace, string> = {
  main: "Main",
  bottom: "Bottom",
  right: "Right",
};

/** The slot's line with no team: its height, never 0. */
export const NO_WORKSPACE_LINE_PX = 28;

/**
 * One place of the window that shows a workspace: its strip across the top, then the workspace
 * through the one tile host every window uses (`TileHostMount`, inside the CLI host). Every place
 * is this component; it holds no tile tree, split, tab or dock of its own, and its size is the
 * window layout's.
 *
 * With `asSlot` off (the classic layout's terminal section) it draws no box and no strip, only the
 * host, so the CLI keeps its place (and its terminals) when the slot turns on at boot. With `hosts`
 * off (the bottom while main hosts the workspace) it draws its frame and no host: one tile host
 * per window.
 */
export function WorkspaceSlot({
  place,
  teamKey,
  asSlot,
  hostTiles,
  strip,
  hosts = true,
}: {
  place: WorkspaceSlotPlace;
  teamKey: string | null;
  asSlot: boolean;
  /** Whether the tile host mounts: while the place shows. */
  hostTiles: boolean;
  /** The slot's top row: the strip of its workspaces' places. */
  strip: ReactNode;
  /** Whether this place holds the window's workspace host (`GlobalCli`). */
  hosts?: boolean;
}) {
  const shows = hosts && teamKey !== null;
  return (
    <div
      data-workspace-slot={asSlot ? place : undefined}
      className={asSlot ? "flex min-w-0 flex-1 flex-col overflow-hidden" : "contents"}
    >
      {asSlot && (shows ? strip : <NoWorkspaceLine place={place} />)}
      {hosts && (
        <div
          className={asSlot ? "flex min-h-0 flex-1 overflow-hidden" : "contents"}
          style={asSlot && !teamKey ? { display: "none" } : undefined}
        >
          <GlobalCli teamKey={teamKey} hostTiles={hostTiles} />
        </div>
      )}
    </div>
  );
}

/** The slot with no team (nothing to show): one muted line, not a stop and not focusable. */
function NoWorkspaceLine({ place }: { place: WorkspaceSlotPlace }) {
  return (
    <div
      data-testid={`${place}-slot-no-workspace`}
      className="flex shrink-0 items-center border-t border-border px-3 text-xs text-muted-foreground select-none"
      style={{ height: NO_WORKSPACE_LINE_PX }}
    >
      {PLACE_LABEL[place]} · No workspace
    </div>
  );
}
