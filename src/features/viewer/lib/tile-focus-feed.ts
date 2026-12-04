// SPDX-License-Identifier: MIT
/**
 * Feeds the tile-focus store from real keyboard focus: focus moving into a tile focuses its cell
 * (a tile ref's frame, or a workspace leaf's body), and focus moving anywhere outside the tiles
 * leaves none focused, the one it left kept as the last. Each tile host feeds its scope, and the
 * window has one listener for them all: focus in one scope's tile leaves every other scope with
 * none focused, so one tile in the window holds the focus. Focus inside a warm team hidden behind
 * the one on screen changes nothing.
 */
import { findLeafPath } from "@/shared/tiling/mosaic-tree";
import { isInHiddenTeam } from "@/shared/lib/warm-scopes/hidden-team";
import { useTileFocus } from "@/shared/stores/tile-focus";
import {
  selectScopeTileRoot,
  useViewerStore,
  type ViewerState,
} from "@/shared/stores/viewer-store";

import type { TileScopeId } from "./tile-scope";

/** The scopes fed, each with how many hosts feed it. */
const fed = new Map<TileScopeId, number>();

/** Feeds `scopeId`'s tile focus until the returned stop is called. */
export function feedTileFocus(scopeId: TileScopeId): () => void {
  if (fed.size === 0) document.addEventListener("focusin", onFocusIn);
  fed.set(scopeId, (fed.get(scopeId) ?? 0) + 1);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const left = (fed.get(scopeId) ?? 1) - 1;
    if (left > 0) fed.set(scopeId, left);
    else fed.delete(scopeId);
    if (fed.size === 0) document.removeEventListener("focusin", onFocusIn);
  };
}

function onFocusIn(event: FocusEvent) {
  if (event.target instanceof Element && isInHiddenTeam(event.target)) return;
  const cell = event.target instanceof Element ? cellOf(event.target) : null;
  const ids = [...fed.keys()];
  const owner =
    cell === null
      ? null
      : ids.length === 1
        ? ids[0]!
        : scopeHoldingCell(useViewerStore.getState(), ids, cell);
  const store = useTileFocus.getState();
  for (const scopeId of fed.keys()) {
    if (scopeId === owner) store.focusTile(scopeId, cell!);
    else store.blurTiles(scopeId);
  }
}

/** The scope among `ids` whose tile tree holds `cell`, or null when none does. */
export function scopeHoldingCell(
  state: ViewerState,
  ids: readonly TileScopeId[],
  cell: string,
): TileScopeId | null {
  return ids.find((id) => findLeafPath(selectScopeTileRoot(state, id), cell) !== null) ?? null;
}

/** The cell of the tile holding `el`, or null outside the hosts' tiles. */
function cellOf(el: Element): string | null {
  if (!el.closest("[data-tile-host-mount], [data-tile-body-layer]")) return null;
  const frame = el.closest<HTMLElement>("[data-tile-frame]");
  if (frame) return frame.dataset.tileFrame ?? null;
  return el.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody ?? null;
}
