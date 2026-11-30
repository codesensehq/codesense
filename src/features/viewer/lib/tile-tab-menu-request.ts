// SPDX-License-Identifier: MIT
/**
 * A request for a tile tab's right-click menu, from outside its bar (the command palette's Move
 * Tab to…). The bar that shows the tab takes the request once (`takeTileTabMenuRequest`) and opens
 * the menu under the tab itself, as the menu key would. A request no bar takes by the next task
 * is dropped, so it never opens a menu later, unasked.
 */
import { create } from "zustand";

/** A request for the right-click menu of the tab `key`. */
export interface TileTabMenuRequest {
  key: string;
  /** Rises with each request, so a repeat on the same tab is a new one. */
  nonce: number;
}

export const useTileTabMenuRequest = create<{ request: TileTabMenuRequest | null }>(() => ({
  request: null,
}));

let nonce = 0;

/** Asks the bar that shows the tab `key` to open its menu under it. A bar drawn now takes it at
 *  once; one that isn't by the next task, the request is dropped. */
export function requestTileTabMenu(key: string): void {
  nonce += 1;
  const request = { key, nonce };
  useTileTabMenuRequest.setState({ request });
  setTimeout(() => {
    if (useTileTabMenuRequest.getState().request === request)
      useTileTabMenuRequest.setState({ request: null });
  }, 0);
}

/** Takes the pending request when it is for one of `keys`, clearing it; its tab's key then. */
export function takeTileTabMenuRequest(keys: ReadonlySet<string>): string | null {
  const { request } = useTileTabMenuRequest.getState();
  if (!request || !keys.has(request.key)) return null;
  useTileTabMenuRequest.setState({ request: null });
  return request.key;
}
