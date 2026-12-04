// SPDX-License-Identifier: MIT
/**
 * The bottom slot's picker rows: every workspace the strip lists, in the strip's slot order,
 * named as the strip names it, with the strip's ⌘n slot where it has one. The shown workspace is
 * marked `here`. A typed query narrows by name, ignoring case and surrounding spaces.
 */

export interface SlotPickerRow {
  id: string;
  label: string;
  /** Its ⌘n slot, or null when it is folded past the numbered slots. */
  slot: number | null;
  here: boolean;
}

export interface SlotPickerInput {
  /** The strip's slots, as `syncStripSlots` returns them: null is an empty slot. */
  slots: readonly (string | null)[];
  /** Each workspace's name as its chip reads it. A workspace not read yet isn't listed. */
  labels: ReadonlyMap<string, string>;
  shownId: string | null;
  /** How many slots have a ⌘n key. */
  numbered: number;
  query: string;
}

export function slotPickerItems({
  slots,
  labels,
  shownId,
  numbered,
  query,
}: SlotPickerInput): SlotPickerRow[] {
  const needle = query.trim().toLowerCase();
  return slots.flatMap((id, i) => {
    const label = id === null ? undefined : labels.get(id);
    if (id === null || label === undefined) return [];
    if (needle && !label.toLowerCase().includes(needle)) return [];
    return [{ id, label, slot: i < numbered ? i + 1 : null, here: id === shownId }];
  });
}
