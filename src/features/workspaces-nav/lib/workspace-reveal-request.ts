// SPDX-License-Identifier: MIT
/**
 * Asks the left nav's Workspaces list to bring a workspace's row into view: its parents open and
 * it scrolls to the row, as when the workspace becomes the main area's. Used when an agent opens
 * a workspace (`open_workspace`), which the person should see in the nav even when the open
 * leaves the main area as it is. Nothing else scrolls the nav.
 */
import { create } from "zustand";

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
