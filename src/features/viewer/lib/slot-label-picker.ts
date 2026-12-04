// SPDX-License-Identifier: MIT
/**
 * The seam between ⌘K's "‹Slot› slot: change workspace…" and that slot's label: each mounted label
 * registers how to open its picker, and a slot's command is offered only while its label is
 * registered.
 */

/** The slots that draw a label: each has its own ⌘K command. */
export type LabelledSlot = "bottom" | "right";

const openers = new Map<LabelledSlot, () => void>();

/** Registers `slot`'s mounted label opener until the returned unregister is called. */
export function registerSlotLabelOpener(slot: LabelledSlot, open: () => void): () => void {
  openers.set(slot, open);
  return () => {
    if (openers.get(slot) === open) openers.delete(slot);
  };
}

/** Whether `slot`'s label is mounted to open. */
export function slotLabelMounted(slot: LabelledSlot): boolean {
  return openers.has(slot);
}

/** Focuses `slot`'s mounted label and opens its picker; false with no label mounted. */
export function openSlotLabelPicker(slot: LabelledSlot): boolean {
  const open = openers.get(slot);
  if (!open) return false;
  open();
  return true;
}
