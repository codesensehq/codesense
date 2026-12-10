// SPDX-License-Identifier: MIT
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ErrorBoundary } from "@/shared/components/error-boundary";
import { TeamCrashFallback } from "@/features/shell/components/root-crash-fallback";

import { areaShows, useSlotAreas } from "./slot-areas";

/** The area of the frame around, and its name: set only by `SlotFrame`, so no other frame can
 *  host an area. */
const FrameArea = createContext<{ id: string; label: string } | null>(null);

/** The id of the area whose frame draws around the caller. A `WorkspaceSlot` draws only inside a
 *  `SlotFrame`: outside one it throws. */
export function useFrameArea(): string {
  return useFrame().id;
}

/** The name of the area whose frame draws around the caller, as people read it ("Right"). */
export function useFrameLabel(): string {
  return useFrame().label;
}

function useFrame(): { id: string; label: string } {
  const frame = useContext(FrameArea);
  if (frame === null) throw new Error("a workspace slot draws inside a SlotFrame");
  return frame;
}

/** Each mounted frame's name, by its area's id: what another area's picker calls it. */
const frameLabels = new Map<string, string>();

/** The name of area `id`'s frame while it is mounted, else its id. */
export function frameLabelOf(id: string): string {
  return frameLabels.get(id) ?? id;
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
 * With no team it draws its one inert line in place of the strip, and hides what it hosts. With a
 * team and nothing bound, what it hosts draws the area's empty state, headed by its workspace ▾.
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
  stripAtFoot = false,
  children,
}: {
  /** The area's id, as it registers (`slot-areas.ts`). */
  area: string;
  /** The place's name, as its no-workspace line reads it. */
  label: string;
  teamKey: string | null;
  asSlot: boolean;
  /** The slot's top row: the strip of its workspaces' places, or none. */
  strip?: ReactNode;
  /** The strip sits at the slot's foot instead, so what it hosts starts at the slot's top (main
   *  with no top bar, `useNoTopBar`). */
  stripAtFoot?: boolean;
  children: ReactNode;
}) {
  const shows = useSlotAreas((s) => areaShows(s, area, teamKey));
  useLayoutEffect(() => {
    frameLabels.set(area, label);
    return () => void frameLabels.delete(area);
  }, [area, label]);
  const frame = useMemo(() => ({ id: area, label }), [area, label]);
  const top = teamKey !== null ? strip : <NoWorkspaceLine area={area} label={label} />;
  return (
    <div
      data-workspace-slot={asSlot ? area : undefined}
      data-slot-at-rest={asSlot && !shows ? "" : undefined}
      className={asSlot ? "flex min-w-0 flex-1 flex-col overflow-hidden" : "contents"}
    >
      {asSlot && !stripAtFoot && top}
      <div
        className={asSlot ? "flex min-h-0 flex-1 overflow-hidden" : "contents"}
        style={asSlot && teamKey === null ? { display: "none" } : undefined}
      >
        <FrameArea.Provider value={frame}>
          <HostBoundary>{children}</HostBoundary>
        </FrameArea.Provider>
      </div>
      {asSlot && stripAtFoot && top}
    </div>
  );
}

/** The slot with no team: one muted line, not a stop and not focusable. */
function NoWorkspaceLine({ area, label }: { area: string; label: string }) {
  return (
    <div
      data-testid={`${area}-slot-no-workspace`}
      className="flex shrink-0 items-center border-t border-border px-3 text-xs text-muted-foreground select-none"
      style={{ height: NO_WORKSPACE_LINE_PX }}
    >
      {label} · No workspace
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
