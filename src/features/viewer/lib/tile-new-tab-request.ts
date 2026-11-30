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
import { create } from "zustand";

import { getActiveTeamKey } from "@/shared/lib/team-key";

import { focusedTabTileOf, tileKeysOn } from "./tile-key-actions";

/** A request for the + New tab menu of tile `cell` in `teamKey`'s tiles. */
export interface NewTabMenuRequest {
  teamKey: string;
  cell: string;
  /** Rises with each request, so a repeat on the same tile is a new one. */
  nonce: number;
}

export const useTileNewTabRequest = create<{ request: NewTabMenuRequest | null }>(() => ({
  request: null,
}));

let nonce = 0;

/** Asks the bar of tile `cell` in `teamKey`'s tiles to open its + New tab menu. A bar drawn now
 *  takes it at once; one that isn't by the next task, the request is dropped. */
export function requestNewTabMenu(teamKey: string, cell: string): void {
  nonce += 1;
  const request = { teamKey, cell, nonce };
  useTileNewTabRequest.setState({ request });
  setTimeout(() => {
    if (useTileNewTabRequest.getState().request === request)
      useTileNewTabRequest.setState({ request: null });
  }, 0);
}

/** Takes the pending request when it is for tile `cell` of `teamKey`, clearing it; true then. */
export function takeNewTabMenuRequest(teamKey: string, cell: string): boolean {
  const { request } = useTileNewTabRequest.getState();
  if (!request || request.teamKey !== teamKey || request.cell !== cell) return false;
  useTileNewTabRequest.setState({ request: null });
  return true;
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
