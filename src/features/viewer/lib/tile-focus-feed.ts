// SPDX-License-Identifier: MIT
/**
 * Feeds the tile-focus store from real keyboard focus: focus moving into a tile focuses its cell
 * (a tile ref's frame, or a workspace leaf's body), and focus moving anywhere outside the tiles
 * leaves none focused, the one it left kept as the last. The window's tile host runs it for the
 * team on screen; focus inside a warm team hidden behind it changes nothing.
 */
import { isInHiddenTeam } from "@/shared/lib/warm-scopes/hidden-team";
import { useTileFocus } from "@/shared/stores/tile-focus";

/** Feeds `teamKey`'s tile focus until the returned stop is called. */
export function feedTileFocus(teamKey: string): () => void {
  const onFocusIn = (event: FocusEvent) => {
    if (event.target instanceof Element && isInHiddenTeam(event.target)) return;
    const cell = event.target instanceof Element ? cellOf(event.target) : null;
    const store = useTileFocus.getState();
    if (cell) store.focusTile(teamKey, cell);
    else store.blurTiles(teamKey);
  };
  document.addEventListener("focusin", onFocusIn);
  return () => document.removeEventListener("focusin", onFocusIn);
}

/** The cell of the tile holding `el`, or null outside the host's tiles. */
function cellOf(el: Element): string | null {
  if (!el.closest("[data-tile-host-mount], [data-tile-body-layer]")) return null;
  const frame = el.closest<HTMLElement>("[data-tile-frame]");
  if (frame) return frame.dataset.tileFrame ?? null;
  return el.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody ?? null;
}
