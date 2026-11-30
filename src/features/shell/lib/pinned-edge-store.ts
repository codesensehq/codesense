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

import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { readWindowPins, writeWindowPins } from "@/shared/stores/window-pins";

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
 *  does, and with the edge full the hint that a pin has to go first. A pinned key is never full:
 *  pinning it again changes nothing. */
export function pinEdgeRow(
  tileKey: string,
  pins: readonly string[] = usePinnedEdge.getState().pins,
): { explanation: string; hint: string | null; full: boolean } {
  const full = !pins.includes(tileKey) && pins.length >= PIN_LIMIT;
  return {
    explanation: `Keeps ${tabFaceOfKey(tileKey).name} one click away on the right edge; up to ${PIN_LIMIT} pins`,
    hint: full ? `Pinned holds ${PIN_LIMIT}: choose one to unpin` : null,
    full,
  };
}
