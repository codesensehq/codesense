// SPDX-License-Identifier: MIT
/**
 * A request one taker takes once, from outside it: the tiles' asks for a bar to open one of its
 * menus. `ask` sets it; `take` clears it for the taker it matches. A request nobody takes by the
 * next task (its taker not drawn: folded to a rail, or its team not on screen) is dropped, so it
 * never acts later, unasked. Each request carries a rising `nonce`, so a repeat of the same ask is
 * a new one.
 */
import { create } from "zustand";

/** A one-shot request store for requests of shape `T`. */
export function oneShotRequest<T extends object>() {
  type Request = T & { nonce: number };
  const store = create<{ request: Request | null }>(() => ({ request: null }));
  let nonce = 0;
  return {
    store,
    /** Sets the request; one not taken by the next task is dropped. */
    ask(fields: T): void {
      nonce += 1;
      const request: Request = { ...fields, nonce };
      store.setState({ request });
      setTimeout(() => {
        if (store.getState().request === request) store.setState({ request: null });
      }, 0);
    },
    /** Takes the pending request when `matches` holds for it, clearing it; the request then. */
    take(matches: (request: Request) => boolean): Request | null {
      const { request } = store.getState();
      if (!request || !matches(request)) return null;
      store.setState({ request: null });
      return request;
    },
  };
}
