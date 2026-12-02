// SPDX-License-Identifier: MIT
/** The `satellite` runners the built-ins share. This module imports nothing at run time, so the
 *  window modules whose actions the registry lists can use it without an import cycle. */
import type { SatelliteRunContext } from "./registry";

/** The runner of a key that needs `main`'s workspace: a `tab` or empty satellite shows none, so
 *  it forwards; any kind it does not name does nothing, so a kind added later never runs the key
 *  on `main`'s workspace until its story writes that branch. */
export function forwardFromTabOrEmpty({ kind }: SatelliteRunContext): "done" | "forward" {
  return kind === "tab" || kind === "empty" ? "forward" : "done";
}

/** The runner of a key that acts on the window it is pressed in: it runs `fn` there, in any
 *  window kind, and never forwards. */
export function runsHere(fn: () => void): () => "done" {
  return () => {
    fn();
    return "done";
  };
}
