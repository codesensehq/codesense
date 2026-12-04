// SPDX-License-Identifier: MIT
import { useState, type ReactNode } from "react";
import { ErrorBoundary } from "@/shared/components/error-boundary";
import { TeamCrashFallback } from "@/features/shell/components/root-crash-fallback";

import { areaShows, useSlotAreas } from "./slot-areas";

/** The slot's line with no team: its height, never 0. */
export const NO_WORKSPACE_LINE_PX = 28;

/**
 * The frame of one place of the window that shows a workspace: its strip across the top, then
 * what it hosts, which draws the workspace through `WorkspaceSlot` and the one tile host every
 * window uses. It holds no tile tree, split, tab or dock of its own, and its size is the window
 * layout's. The bottom draws one, and main with its slot on; right reuses it, never a frame of
 * its own.
 *
 * With nothing for its area to show (no team, or a place nothing is bound to) it draws its one
 * line in place of the strip, and hides what it hosts.
 *
 * With `asSlot` off (the classic layout's terminal section) it draws no box and no strip, only
 * what it hosts, so that keeps its place (and its terminals) when the slot turns on at boot.
 *
 * What it hosts has its own error boundary, so a crash in it or its tiles leaves the strip (the
 * way to switch workspaces, with its own boundary) on screen.
 */
export function SlotFrame({
  area,
  teamKey,
  asSlot,
  strip,
  children,
}: {
  /** The area's id, as it registers (`slot-areas.ts`): its label is drawn from it. */
  area: string;
  teamKey: string | null;
  asSlot: boolean;
  /** The slot's top row: the strip of its workspaces' places. */
  strip: ReactNode;
  children: ReactNode;
}) {
  const shows = useSlotAreas((s) => areaShows(s, area, teamKey));
  return (
    <div
      data-workspace-slot={asSlot ? area : undefined}
      className={asSlot ? "flex min-w-0 flex-1 flex-col overflow-hidden" : "contents"}
    >
      {asSlot && (shows ? strip : <NoWorkspaceLine area={area} />)}
      <div
        className={asSlot ? "flex min-h-0 flex-1 overflow-hidden" : "contents"}
        style={asSlot && !shows ? { display: "none" } : undefined}
      >
        <HostBoundary>{children}</HostBoundary>
      </div>
    </div>
  );
}

/** The slot with nothing to show: one muted line, not a stop and not focusable. */
function NoWorkspaceLine({ area }: { area: string }) {
  return (
    <div
      data-testid={`${area}-slot-no-workspace`}
      className="flex shrink-0 items-center border-t border-border px-3 text-xs text-muted-foreground select-none"
      style={{ height: NO_WORKSPACE_LINE_PX }}
    >
      {area.charAt(0).toUpperCase() + area.slice(1)} · No workspace
    </div>
  );
}

/** The workspace's own boundary: its retry rebuilds what the frame hosts, not the strip. */
function HostBoundary({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <ErrorBoundary
      key={attempt}
      scope="global-cli"
      fallback={<TeamCrashFallback teamKey="global-cli" onRetry={() => setAttempt((n) => n + 1)} />}
    >
      {children}
    </ErrorBoundary>
  );
}
