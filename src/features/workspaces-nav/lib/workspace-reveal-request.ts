// SPDX-License-Identifier: MIT
/**
 * Asks the left nav's Workspaces list to bring a workspace's row into view: its parents open and
 * it scrolls to the row, as when the workspace becomes the main area's. Used when an agent opens
 * a workspace (`open_workspace`), which the person should see in the nav even when the open
 * leaves the main area as it is. Nothing else scrolls the nav.
 */
import { create } from "zustand";

import { workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { openNavOn } from "./left-nav-view";

export interface WorkspaceRevealRequest {
  teamKey: string;
  workspaceId: string;
  /** Bumps per request, so asking for the same workspace again shows it again. */
  n: number;
}

export const useWorkspaceRevealRequest = create<{ request: WorkspaceRevealRequest | null }>(() => ({
  request: null,
}));

/** Brings `workspaceId`'s row of `teamKey`'s Workspaces list into view. */
export function requestWorkspaceReveal(teamKey: string, workspaceId: string): void {
  const n = (useWorkspaceRevealRequest.getState().request?.n ?? 0) + 1;
  useWorkspaceRevealRequest.setState({ request: { teamKey, workspaceId, n } });
}

/** A double-click on a tab: opens a collapsed nav, puts it on Workspaces, and brings the row of
 *  `workspaceId`, the workspace holding the tab, into view. */
export function revealWorkspaceInNav(teamKey: string, workspaceId: string): void {
  openNavOn(teamKey, "workspaces");
  requestWorkspaceReveal(teamKey, workspaceId);
}

/** The workspace holding a tab of tile cell `cell` in scope `scopeId` of `teamKey`'s tiles: the
 *  cell itself when it is a workspace's tile, the workspace whose own tree the scope is, else the
 *  workspace the main area shows. */
export function workspaceOfTab(
  teamKey: string,
  scopeId: string | null,
  cell: string | null,
): string | null {
  const s = useViewerStore.getState();
  const workspaces = s.workspaces[teamKey] ?? [];
  if (cell && workspaces.some((w) => w.id === cell)) return cell;
  if (scopeId && scopeId !== teamKey) {
    const owner = workspaces.find((w) => workspaceScopeOf(teamKey, w.id) === scopeId);
    if (owner) return owner.id;
  }
  return s.activeWorkspace[teamKey] ?? null;
}
