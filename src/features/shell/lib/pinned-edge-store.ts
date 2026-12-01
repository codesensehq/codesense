// SPDX-License-Identifier: MIT
/**
 * The pinned edge's state: this window's pins (at most three tile keys, kept by the group store
 * behind `window-pins.ts`), the one pin whose overlay is open, the pin used last (⌘J opens it
 * again) and where focus goes back when the overlay closes.
 *
 * Every pin change is one write of the whole list, and the edge shows a change only once the
 * store has kept it. Nothing here reads the tiles flag: the edge (`pinned-edge.tsx`) does, and
 * draws nothing with it off.
 */
import { create } from "zustand";

import { openKeyInTiles, tileNameOf } from "@/features/viewer/lib/tile-key-actions";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { getActiveTeamKey, parseTeamKey } from "@/shared/lib/team-key";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { readWindowPins, writeWindowPins } from "@/shared/stores/window-pins";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { WINDOW_PINS_CHANGED_EVENT, type WindowPinsChangedPayload } from "@/tauri/events";

/** The most pins a window holds. */
export const PIN_LIMIT = 3;

interface PinnedEdgeState {
  /** This window's pins, in order, as the store last kept them. */
  pins: string[];
  /** The pin whose overlay is open, or null. */
  open: string | null;
  /** The pin whose overlay opened last. */
  lastUsed: string | null;
  /** What held focus when the overlay opened. */
  returnFocus: HTMLElement | null;
  /** The "Pinned holds 3" chooser while it asks: the key to pin, and how it settles. */
  chooser: { key: string; settle(unpin: string | null): void } | null;
}

export const usePinnedEdge = create<PinnedEdgeState>(() => ({
  pins: [],
  open: null,
  lastUsed: null,
  returnFocus: null,
  chooser: null,
}));

/** Reads this window's pins into the edge. */
export async function loadPins(): Promise<string[]> {
  const pins = await readWindowPins();
  keep(pins);
  return pins;
}

/** Reads this window's pins again each time a rename rewrites `org`'s pins; returns the stop. */
export function followPinRewrites(org: string): () => void {
  // No event bus (a plain browser, a test): nothing to follow.
  const sub = listenScoped<WindowPinsChangedPayload>(
    WINDOW_PINS_CHANGED_EVENT,
    "every-window",
    (event) => {
      if (event.payload.org === org) void loadPins().catch(() => {});
    },
  ).catch(() => () => {});
  return () => void sub.then(safeUnlisten).catch(() => {});
}

/** Replaces this window's pins with `keys` in one write; false when the store refuses it. */
export async function replacePins(keys: string[]): Promise<boolean> {
  const result = await writeWindowPins(keys);
  if (!("ok" in result)) return false;
  keep(keys);
  return true;
}

function keep(pins: string[]) {
  const { open } = usePinnedEdge.getState();
  usePinnedEdge.setState({ pins });
  // An unpinned key's overlay closes with it.
  if (open !== null && !pins.includes(open)) closePinOverlay();
}

/** Opens `key`'s overlay, remembering where focus goes back to: `from`, else what holds focus. */
export function openPinOverlay(key: string, from?: HTMLElement) {
  const { open, returnFocus } = usePinnedEdge.getState();
  const active = from ?? document.activeElement;
  // Switching from one pin's overlay to another's keeps the focus to go back to.
  const back = open !== null ? returnFocus : active instanceof HTMLElement ? active : null;
  usePinnedEdge.setState({ open: key, lastUsed: key, returnFocus: back });
}

/** Closes the open overlay and puts focus back where it was; a click elsewhere passes
 *  `restoreFocus: false`, as focus is already where the person put it. */
export function closePinOverlay({ restoreFocus = true } = {}) {
  const { open, returnFocus } = usePinnedEdge.getState();
  if (open === null) return;
  usePinnedEdge.setState({ open: null, returnFocus: null });
  if (restoreFocus && returnFocus?.isConnected) returnFocus.focus();
}

/** Asks which pin to unpin so `key` can be pinned: the pin chosen, or null when cancelled. A
 *  second ask cancels the first. */
export function chooseUnpin(key: string): Promise<string | null> {
  usePinnedEdge.getState().chooser?.settle(null);
  return new Promise((resolve) => {
    const settle = (unpin: string | null) => {
      if (usePinnedEdge.getState().chooser?.settle === settle)
        usePinnedEdge.setState({ chooser: null });
      resolve(unpin);
    };
    usePinnedEdge.setState({ chooser: { key, settle } });
  });
}

/** The Move to ▸ "Pinned edge" row's text for `tileKey`, read before any click: what pinning
 *  does, with the edge full the hint that a pin has to go first, and the status line's hint once
 *  the pin lands. A pinned key is never full: pinning it again changes nothing. The tile menu
 *  reads it through the pin slot the edge registers. */
export function pinEdgeRow(
  tileKey: string,
  pins: readonly string[] = usePinnedEdge.getState().pins,
): { explanation: string; hint: string | null; full: boolean; pinned: string } {
  const full = !pins.includes(tileKey) && pins.length >= PIN_LIMIT;
  // Named as the tile menu names a tile, a workspace by its label.
  const name = tileNameOf(getActiveTeamKey(), tileKey);
  return {
    explanation: `Moves ${name} to the right edge, one click away; up to ${PIN_LIMIT} pins`,
    hint: full ? `Pinned holds ${PIN_LIMIT}: choose one to unpin` : null,
    full,
    pinned: `Pinned ${name} to the right edge`,
  };
}

/** Which of `keys` a team's tiles show, given the tree's tiles and the tabs its cells hold as
 *  `[cell, key]`: a key shows as a tile, or as a tab of a cell in the tree. The one placed rule,
 *  for the edge's render and for the keys. */
export function placedAmong(
  keys: readonly string[],
  leaves: ReadonlySet<string>,
  held: readonly (readonly [cell: string, key: string])[],
): string[] {
  return keys.filter(
    (key) => leaves.has(key) || held.some(([cell, tab]) => tab === key && leaves.has(cell)),
  );
}

/** Whether a team's tiles show `key`, now. */
function isPlaced(teamKey: string, key: string): boolean {
  const leaves = new Set(
    leafWorkspaceIds(selectForegroundTileRoot(useViewerStore.getState(), teamKey)),
  );
  const held = [...cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey)].flatMap(
    ([cell, tabs]) => tabs.keys.map((key) => [cell, key] as const),
  );
  return placedAmong([key], leaves, held).length > 0;
}

/** ⌘J with the tiles flag on: opens the last-used pin's overlay (the first pin before any is
 *  used), or closes the one open. A pin that is also placed focuses its tile instead. */
export function openLastPinOverlay() {
  const { pins, open, lastUsed } = usePinnedEdge.getState();
  if (open !== null) return closePinOverlay();
  const key = lastUsed !== null && pins.includes(lastUsed) ? lastUsed : pins[0];
  if (key === undefined) return;
  const teamKey = getActiveTeamKey();
  if (isPlaced(teamKey, key)) openKeyInTiles(teamKey, key);
  else openPinOverlay(key);
}

/** ⇧⌘I with the tiles flag on: the Inbox wherever it is. A placed Inbox is focused in its tile,
 *  a pinned one opens its overlay, and one in neither place (its count is in the title bar)
 *  opens in the tiles. */
export function openInboxWherever(teamKey: string) {
  const { orgSlug } = parseTeamKey(teamKey);
  if (!orgSlug) return;
  const inbox = `inbox:${orgSlug}`;
  if (isPlaced(teamKey, inbox)) openKeyInTiles(teamKey, inbox);
  else if (usePinnedEdge.getState().pins.includes(inbox)) openPinOverlay(inbox);
  else openKeyInTiles(teamKey, inbox);
}
