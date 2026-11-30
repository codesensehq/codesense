// SPDX-License-Identifier: MIT
/**
 * A request for a tile tab's right-click menu, from outside its bar (the command palette's Move
 * Tab to…). The bar that shows the tab takes the request once (`takeTileTabMenuRequest`) and opens
 * the menu under the tab itself, as the menu key would. A request no bar takes by the next task
 * is dropped, so it never opens a menu later, unasked.
 */
import { oneShotRequest } from "./one-shot-request";

/** A request for the right-click menu of the tab `key`. */
interface TileTabMenuRequest {
  key: string;
  /** Rises with each request, so a repeat on the same tab is a new one. */
  nonce: number;
}

const requests = oneShotRequest<Omit<TileTabMenuRequest, "nonce">>();

export const useTileTabMenuRequest = requests.store;

/** Asks the bar that shows the tab `key` to open its menu under it. A bar drawn now takes it at
 *  once; one that isn't by the next task, the request is dropped. */
export function requestTileTabMenu(key: string): void {
  requests.ask({ key });
}

/** Takes the pending request when it is for one of `keys`, clearing it; its tab's key then. */
export function takeTileTabMenuRequest(keys: ReadonlySet<string>): string | null {
  return requests.take((r) => keys.has(r.key))?.key ?? null;
}
