// SPDX-License-Identifier: MIT
/**
 * The row the open-work strip used to fill, with tiles on, now that the left nav's Workspaces list
 * is the one list of workspaces: no workspace pills, only the controls the row carries. In the CLI
 * pane it is a thin bar with the Agents control at its left end and the CLI's controls at its
 * right; with main a slot it fills the title bar's cell over main's column, where its empty space
 * drags the window as the rest of the title bar does. It keeps the strip's F6 stop.
 */
import { useEffect, useMemo, type ReactNode } from "react";

import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { startDragging } from "@/shared/lib/titlebar";
import { useLandmark } from "@/shared/tiling/landmarks";

import { useBottomSlot } from "../lib/cli-workspace/store/terminal-selectors";
import { publishStripOrder, syncStripSlots } from "../stores/strip-slots-store";
import { NewWorkspaceButton } from "./new-workspace-button";

/**
 * Keeps ⌘1…9 pointed at team `teamKey`'s open workspaces in open order, each in its slot: an
 * open workspace keeps its number while it is open, and the next one opened takes the lowest free
 * number (`strip-slots-store`). Mounted once per window with tiles on; the Workspaces list shows
 * the numbers.
 */
function useWorkspaceSlotsPublisher(teamKey: string): void {
  const workspaces = useTeamWorkspaces(teamKey);
  const openIds = useMemo(() => workspaces.map((ws) => ws.id), [workspaces]);
  const slots = useMemo(() => syncStripSlots(teamKey, openIds), [teamKey, openIds]);
  useEffect(() => {
    void publishStripOrder(teamKey, slots);
  }, [teamKey, slots]);
}

/** Keeps ⌘1…9 working with no strip drawn: the window's workspace numbers, and nothing on screen. */
export function WorkspaceSlotsPublisher({ teamKey }: { teamKey: string }) {
  useWorkspaceSlotsPublisher(teamKey);
  return null;
}

export interface WorkspaceBarChromeProps {
  teamKey: string;
  /** A control pinned to the bar's left end (the Agents control). */
  leading?: ReactNode;
  /** Controls pinned to the bar's right end (the CLI's, in the pane). */
  trailing?: ReactNode;
  /** Main's cell in the title bar rather than the bar under the CLI. */
  topRow?: boolean;
}

export function WorkspaceBarChrome({
  teamKey,
  leading,
  trailing,
  topRow = false,
}: WorkspaceBarChromeProps) {
  const landmarkRef = useLandmark("strip");
  const bottomSlot = useBottomSlot();
  useWorkspaceSlotsPublisher(teamKey);
  if (topRow) {
    return (
      <div
        ref={landmarkRef}
        data-testid="workspace-bar-chrome"
        data-top-row=""
        className="flex h-10 min-w-0 flex-1 items-center gap-1 overflow-hidden px-1.5 text-xs"
        // Its empty space is the title bar's: it drags the window, as the rest of the row does.
        onMouseDown={startDragging}
      >
        {leading}
        {bottomSlot && <NewWorkspaceButton teamKey={teamKey} />}
        <span className="ml-auto flex shrink-0 items-center gap-1">{trailing}</span>
      </div>
    );
  }
  return (
    <div
      ref={landmarkRef}
      data-testid="workspace-bar-chrome"
      className="flex h-8 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-t border-border bg-muted/30 px-1 text-xs"
    >
      {leading}
      <span className="ml-auto flex items-center gap-1">
        {bottomSlot && <NewWorkspaceButton teamKey={teamKey} />}
        {trailing}
      </span>
    </div>
  );
}
