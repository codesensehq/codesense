// SPDX-License-Identifier: MIT
/**
 * When a terminal may move into a tile: once the tile host draws workspace leaves, and only in
 * the main window.
 *
 * Until the host draws workspace leaves (`HOST_DRAWS_WORKSPACE_LEAVES`, the tile host mount's
 * `workspaceLeaves`), the team view draws its own mosaic over the host. A terminal moved into a
 * tile there would be out of its strip and tray and under the team view: running where no one
 * can see or end it. Turning the switch on lifts this refusal in the main window; a satellite
 * still refuses, since a terminal does not yet move across windows.
 */
import { isMainWindow } from "@/shared/lib/current-window";

/** The tile host draws workspace leaves' bodies, and the team view draws none. Off until the
 *  host owns the CLI terminals. */
export const HOST_DRAWS_WORKSPACE_LEAVES = false;

/** Why a terminal does not move into a tile while the team view covers the tiles. */
export const TERMINAL_TILE_COVERED_REASON =
  "A terminal moves into a tile once tiles draw beside workspaces.";

/** Why a terminal does not move into a tile in a satellite window. */
export const TERMINAL_TILE_SATELLITE_REASON =
  "A terminal moves into a tile only in the main window, until terminals move across windows. Move it from the main window.";

let hostDrawsWorkspaceLeaves = HOST_DRAWS_WORKSPACE_LEAVES;

/** Why a terminal may not move into a tile, or null when it may. */
export function terminalTileRefusal(): string | null {
  if (!hostDrawsWorkspaceLeaves) return TERMINAL_TILE_COVERED_REASON;
  if (!isMainWindow()) return TERMINAL_TILE_SATELLITE_REASON;
  return null;
}

/** Tests of the move itself: whether the host draws workspace leaves, for the refusal only. */
export function __setHostDrawsWorkspaceLeavesForTest(on: boolean): void {
  hostDrawsWorkspaceLeaves = on;
}
