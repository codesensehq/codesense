// SPDX-License-Identifier: MIT
/**
 * The seam between ⌘K's "‹Area› pane: change workspace…" and that area's workspace ▾: each mounted
 * ▾ registers how to open its picker, by its area's id.
 */

const openers = new Map<string, () => void>();

/** Registers `area`'s mounted ▾ opener until the returned unregister is called. */
export function registerAreaSwitcherOpener(area: string, open: () => void): () => void {
  openers.set(area, open);
  return () => {
    if (openers.get(area) === open) openers.delete(area);
  };
}

/** Focuses `area`'s mounted ▾ and opens its picker; false with no ▾ mounted. */
export function openAreaSwitcherPicker(area: string): boolean {
  const open = openers.get(area);
  if (!open) return false;
  open();
  return true;
}
