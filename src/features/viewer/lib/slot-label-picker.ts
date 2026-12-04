// SPDX-License-Identifier: MIT
/**
 * The seam between ⌘K's "Bottom slot: change workspace…" and the slot's label: the mounted label
 * registers how to open its picker, and the command is offered only while one is registered.
 */

let opener: (() => void) | null = null;

/** Registers the mounted label's opener until the returned unregister is called. */
export function registerSlotLabelOpener(open: () => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

/** Whether a slot label is mounted to open. */
export function slotLabelMounted(): boolean {
  return opener !== null;
}

/** Focuses the mounted label and opens its picker; false with no label mounted. */
export function openSlotLabelPicker(): boolean {
  if (!opener) return false;
  opener();
  return true;
}
