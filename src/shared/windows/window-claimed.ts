// SPDX-License-Identifier: MIT
/**
 * This window's claimed set, from its newest slice: the tiles whose bodies it owns that another
 * window's claim waits on or is moving. The owner reports `window_body_movable` for these only,
 * so with one window nothing is sent.
 */
let claimed: readonly string[] = [];
const listeners = new Set<() => void>();

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tile, i) => tile === b[i]);

/** Takes the set from the slice (sorted by the registry); listeners hear a change only. */
export function applyWindowClaimed(next: readonly string[] | undefined): void {
  const value = next ?? [];
  if (same(value, claimed)) return;
  claimed = value;
  for (const listener of [...listeners]) listener();
}

export function windowClaimed(): readonly string[] {
  return claimed;
}

export function onWindowClaimed(changed: () => void): () => void {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
}
