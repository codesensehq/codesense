// SPDX-License-Identifier: MIT
/**
 * Feeds the tile-focus store from real keyboard focus: focus moving into a tile focuses its cell
 * (a tile ref's frame, or a workspace leaf's body), and focus moving anywhere outside the tiles
 * leaves none focused, the one it left kept as the last. Each tile host feeds its scope, and the
 * window has one listener for them all: focus in one scope's tile leaves every other scope with
 * none focused, so one tile in the window holds the focus. Focus inside a warm team hidden behind
 * the one on screen changes nothing.
 *
 * A click inside a tile's frame (an HTML file, a dashboard, an app) never reaches this document,
 * and WebKit does not always move focus to the frame for it either. The frame's shim posts
 * `codesense:frame-focus` on its focus and on each press; the feed treats it as focus moving into
 * the tile that holds that frame, for every frame-bodied tile alike.
 *
 * A press anywhere in a tile focuses it too, before any focus moves: a press on a spot that takes
 * no focus (a terminal's canvas, a tile's padding) still moves the focus edge, and the tile keys,
 * which read this store, act on the tile the person pressed. A press outside the tiles (a divider,
 * the nav) changes nothing; focus moving there still does.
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
  if (fed.size === 0) {
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPress, true);
    window.addEventListener("message", onFrameFocus);
  }
  fed.set(scopeId, (fed.get(scopeId) ?? 0) + 1);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const left = (fed.get(scopeId) ?? 1) - 1;
    if (left > 0) fed.set(scopeId, left);
    else fed.delete(scopeId);
    if (fed.size === 0) {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("message", onFrameFocus);
    }
  };
}

function onFocusIn(event: FocusEvent) {
  focusFrom(event.target instanceof Element ? event.target : null);
}

/** A primary press inside a tile: focus that tile. Presses outside every tile are left to focus. */
function onPress(event: PointerEvent) {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  if (cellOf(event.target) !== null) focusFrom(event.target);
}

/** Whether a frame's message says focus (`codesense:frame-focus`) or a press
 *  (`codesense:frame-press`) moved inside it. A press has its own type, so the frame's host
 *  sends no second focus-in for it: only the tile focus hears it. */
export function isFrameFocusMessage(data: unknown): boolean {
  if (typeof data !== "object" || data === null) return false;
  const type = (data as { type?: unknown }).type;
  return type === "codesense:frame-focus" || type === "codesense:frame-press";
}

/** A tile frame's shim saying focus or a press moved inside it: focus the tile holding it. */
function onFrameFocus(event: MessageEvent) {
  if (!isFrameFocusMessage(event.data) || event.source === null) return;
  const frame = [...document.querySelectorAll("iframe")].find(
    (f) => f.contentWindow === event.source,
  );
  if (frame && cellOf(frame) !== null) focusFrom(frame);
}

function focusFrom(target: Element | null) {
  if (target && isInHiddenTeam(target)) return;
  const cell = target ? cellOf(target) : null;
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
function scopeHoldingCell(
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
