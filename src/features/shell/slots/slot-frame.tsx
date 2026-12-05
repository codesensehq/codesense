// SPDX-License-Identifier: MIT
import { createContext, useContext, useState, type ReactNode } from "react";
import { ErrorBoundary } from "@/shared/components/error-boundary";
import { TeamCrashFallback } from "@/features/shell/components/root-crash-fallback";

import { areaShows, useSlotAreas } from "./slot-areas";

/** The area of the frame around: set only by `SlotFrame`, so no other frame can host an area. */
const FrameArea = createContext<string | null>(null);

/** The id of the area whose frame draws around the caller. A `WorkspaceSlot` draws only inside a
 *  `SlotFrame`: outside one it throws. */
export function useFrameArea(): string {
  const area = useContext(FrameArea);
  if (area === null) throw new Error("a workspace slot draws inside a SlotFrame");
  return area;
}

/** The slot's line with no team: its height, never 0. */
export const NO_WORKSPACE_LINE_PX = 28;

/**
 * The frame of one place of the window that shows a workspace: its strip across the top, then
 * what it hosts, which draws the workspace through `WorkspaceSlot` and the one tile host every
 * window uses. It holds no tile tree, split, tab or dock of its own, and its size is the window
 * layout's. The bottom draws one, and main with its slot on; right reuses it, never a frame of
 * its own.
 *
 * The area's id is written once, here, where its place mounts: the `WorkspaceSlot` inside reads it
 * from the frame. Its label is the place's name as people read it, never derived from the id.
 *
 * With nothing for its area to show (no team, or a place nothing is bound to) it draws its one
 * line in place of the strip. With no team that line is all it draws: it hides what it hosts.
 * With a team, what it hosts draws under the line: the area's empty state, with its picker. A
 * place that offers a pick at rest (`rest`, a side slot's upright label) draws that instead of
 * the line and the empty state while there is a team; with no team it keeps the inert line, at
 * the side (`upright`) its name only as its tooltip and accessible name, since no text is drawn
 * sideways.
 *
 * With `asSlot` off (the classic layout's terminal section) it draws no box and no strip, only
 * what it hosts, so that keeps its place (and its terminals) when the slot turns on at boot.
 *
 * What it hosts has its own error boundary, so a crash in it or its tiles leaves the strip (the
 * way to switch workspaces, with its own boundary) on screen.
 */
export function SlotFrame({
  area,
  label,
  teamKey,
  asSlot,
  strip,
  rest,
  upright = false,
  children,
}: {
  /** The area's id, as it registers (`slot-areas.ts`). */
  area: string;
  /** The place's name, as its no-workspace line reads it. */
  label: string;
  teamKey: string | null;
  asSlot: boolean;
  /** The slot's top row: the strip of its workspaces' places. */
  strip: ReactNode;
  /** Drawn in place of the line while there is a team and nothing to show: the pick at rest. */
  rest?: ReactNode;
  /** The line reads top to bottom, for a slot at the side. */
  upright?: boolean;
  children: ReactNode;
}) {
  const shows = useSlotAreas((s) => areaShows(s, area, teamKey));
  const top = shows ? (
    strip
  ) : rest && teamKey !== null ? (
    rest
  ) : (
    <NoWorkspaceLine area={area} label={label} upright={upright} />
  );
  return (
    <div
      data-workspace-slot={asSlot ? area : undefined}
      data-slot-at-rest={asSlot && !shows ? "" : undefined}
      className={asSlot ? "flex min-w-0 flex-1 flex-col overflow-hidden" : "contents"}
    >
      {asSlot && top}
      <div
        className={asSlot ? "flex min-h-0 flex-1 overflow-hidden" : "contents"}
        style={asSlot && (!teamKey || (rest && !shows)) ? { display: "none" } : undefined}
      >
        <FrameArea.Provider value={area}>
          <HostBoundary>{children}</HostBoundary>
        </FrameArea.Provider>
      </div>
    </div>
  );
}

/** The slot with nothing to show: one muted line, not a stop and not focusable. At the side
 *  (`upright`) the column is too narrow for the line, so it is a muted dash, named. */
function NoWorkspaceLine({
  area,
  label,
  upright,
}: {
  area: string;
  label: string;
  upright: boolean;
}) {
  const text = `${label} · No workspace`;
  if (upright)
    return (
      <div
        data-testid={`${area}-slot-no-workspace`}
        role="note"
        aria-label={text}
        title={text}
        className="flex flex-1 justify-center border-l border-border py-3 text-xs text-muted-foreground select-none"
      >
        <span aria-hidden>–</span>
      </div>
    );
  return (
    <div
      data-testid={`${area}-slot-no-workspace`}
      className="flex shrink-0 items-center border-t border-border px-3 text-xs text-muted-foreground select-none"
      style={{ height: NO_WORKSPACE_LINE_PX }}
    >
      {text}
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
