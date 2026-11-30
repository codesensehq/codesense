// SPDX-License-Identifier: MIT
/**
 * The slot the tile menu's Pinned edge row reads and calls. The pinned edge (its pins, their
 * limit and its chooser) registers here when it ships; until then nothing is registered and the
 * tile menu draws no Pinned edge row.
 */

/** The Pinned edge row's text for a tile, read before any click. */
interface PinEdgeRow {
  /** What a pin does, shown while the edge has room. */
  explanation: string;
  /** What a click will ask, shown when the edge is full; null while it has room. */
  hint: string | null;
  /** True when the edge holds all it can: the click opens a chooser first. */
  full: boolean;
  /** What the status line says once the tile is pinned, in the edge's own words. */
  pinned?: string;
}

export interface PinEdgeSlot {
  row(tileKey: string): PinEdgeRow;
  /** Pins the tile, resolving after any chooser closes: `pinned`, or `cancelled` when nothing
   *  changed. */
  pin(tileKey: string): Promise<"pinned" | "cancelled">;
}

let slot: PinEdgeSlot | null = null;

/** Registers the pinned edge. Returns its unregister. */
export function registerPinEdge(next: PinEdgeSlot): () => void {
  slot = next;
  return () => {
    if (slot === next) slot = null;
  };
}

/** The registered pinned edge, or null when none is. */
export function pinEdgeSlot(): PinEdgeSlot | null {
  return slot;
}

/** Forgets the registered pinned edge, for tests. */
export function resetPinEdgeForTests(): void {
  slot = null;
}
