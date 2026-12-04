// SPDX-License-Identifier: MIT
/**
 * What a slot area's label and empty states read about it, in one place: the workspace bound to
 * it, whether there is a context repo to pick from, and the team's open workspaces. The area
 * files (`WorkspaceSlot`, its frame) read the viewer store only through this hook, and nothing
 * here names an area: the id comes from the place that mounts it.
 *
 * A context-repo switch leaves the area: its workspace goes back to the foreground and the area
 * shows its label again, so a workspace never crosses repos.
 */
import { useEffect, useRef } from "react";

import { useOrgStore } from "@/shared/stores/org-store";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { workspaceKey } from "@/shared/lib/workspace-key";

import { unbindArea, useSlotAreas } from "./slot-areas";

const NO_WORKSPACES: readonly Workspace[] = [];

export interface AreaState {
  /** The workspace the area shows, or null with nothing bound (or its record gone). */
  bound: Workspace | null;
  /** No context repo is open: there is nothing to pick, so the area is an inert line. */
  noRepo: boolean;
  /** The team's open workspaces: what the area can be given. */
  open: readonly Workspace[];
}

/** Area `area`'s state for the team the window shows (`teamKey`, null with no context repo). The
 *  place that mounts the area reads it, once: a context-repo switch unbinds the area from here. */
export function useAreaState(area: string, teamKey: string | null): AreaState {
  const bound = useBoundWorkspace(area, teamKey);
  const open = useOpenWorkspaces(teamKey);
  useLeavesOnRepoSwitch(area);
  return { bound, noRepo: teamKey === null, open };
}

/** The workspace area `area` shows, or null; for readers beside the place (a slot's label). */
export function useBoundWorkspace(area: string, teamKey: string | null): Workspace | null {
  const key = useSlotAreas((s) => s.bindings[area] ?? null);
  const open = useOpenWorkspaces(teamKey);
  if (!teamKey || !key) return null;
  return open.find((ws) => workspaceKey(teamKey, ws) === key) ?? null;
}

/** The team's open workspaces; none with no team. */
export function useOpenWorkspaces(teamKey: string | null): readonly Workspace[] {
  return useViewerStore((s) => (teamKey ? s.workspaces[teamKey] : null) ?? NO_WORKSPACES);
}

/** Whether main is a slot area too (`tilesMainWorkspace`): areas then draw as columns. */
export function useMainIsSlot(): boolean {
  return useViewerStore(isMainSlot);
}

/** Unbinds `area` when the context repo changes, so it never shows another repo's workspace. */
function useLeavesOnRepoSwitch(area: string): void {
  const org = useOrgStore((s) => s.activeOrgSlug);
  const was = useRef(org);
  useEffect(() => {
    if (was.current === org) return;
    was.current = org;
    unbindArea(area);
  }, [area, org]);
}
