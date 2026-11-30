// SPDX-License-Identifier: MIT
/**
 * ⌥⇧⌘N with the tiles flag on: the focused tile's bar opens its + New tab menu. The key only asks
 * (`requestNewTabMenu`); the bar of that tile takes the request once (`takeNewTabMenuRequest`) and
 * opens the menu itself, as a click on its + would. A request no bar takes by the next task (the
 * tile's bar is not drawn: folded to a rail, or its team not on screen) is dropped, so it never
 * opens a menu later, unasked.
 *
 * With the flag off, or focus on a workspace's own terminals, nothing is asked.
 */
import { getActiveTeamKey } from "@/shared/lib/team-key";

import { oneShotRequest } from "./one-shot-request";
import { focusedTabTileOf, tileKeysOn } from "./tile-key-actions";

/** A request for the + New tab menu of tile `cell` in `teamKey`'s tiles. */
interface NewTabMenuRequest {
  teamKey: string;
  cell: string;
  /** Rises with each request, so a repeat on the same tile is a new one. */
  nonce: number;
}

const requests = oneShotRequest<Omit<NewTabMenuRequest, "nonce">>();

export const useTileNewTabRequest = requests.store;

/** Asks the bar of tile `cell` in `teamKey`'s tiles to open its + New tab menu. A bar drawn now
 *  takes it at once; one that isn't by the next task, the request is dropped. */
export function requestNewTabMenu(teamKey: string, cell: string): void {
  requests.ask({ teamKey, cell });
}

/** Takes the pending request when it is for tile `cell` of `teamKey`, clearing it; true then. */
export function takeNewTabMenuRequest(teamKey: string, cell: string): boolean {
  return requests.take((r) => r.teamKey === teamKey && r.cell === cell) !== null;
}

/**
 * ⌥⇧⌘N: asks the focused tile's bar for its + New tab menu. False, asking nothing, with the flag
 * off or no tile with tabs of its own focused.
 */
export function openFocusedTileNewTab(teamKey = getActiveTeamKey()): boolean {
  if (!tileKeysOn() || !teamKey) return false;
  const cell = focusedTabTileOf(teamKey);
  if (!cell) return false;
  requestNewTabMenu(teamKey, cell);
  return true;
}
