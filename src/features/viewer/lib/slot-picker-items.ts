// SPDX-License-Identifier: MIT
/**
 * A slot's picker rows: every workspace the strip lists, in the strip's slot order, named as the
 * strip names it, with the strip's ⌘n slot where it has one and the slot shows keys. The workspace
 * this slot shows is marked `here`; the one the other slot shows says where it is (`elsewhere`,
 * "In Right"). Neither can be picked. A typed query narrows by name, ignoring case and surrounding
 * spaces.
 */

export interface SlotPickerRow {
  id: string;
  label: string;
  /** Its ⌘n slot, or null when it is folded past the numbered slots or the slot shows no keys. */
  slot: number | null;
  here: boolean;
  /** Where it shows instead ("In Bottom", "In Right"), or null. */
  elsewhere: string | null;
}

export interface SlotPickerInput {
  /** The strip's slots, as `syncStripSlots` returns them: null is an empty slot. */
  slots: readonly (string | null)[];
  /** Each workspace's name as its chip reads it. A workspace not read yet isn't listed. */
  labels: ReadonlyMap<string, string>;
  shownId: string | null;
  /** The workspace the other slot shows and that slot's name, if it shows one. */
  other?: { id: string; name: string } | null;
  /** How many slots have a ⌘n key: 0 for a slot whose picker shows none. */
  numbered: number;
  query: string;
}

export function slotPickerItems({
  slots,
  labels,
  shownId,
  other = null,
  numbered,
  query,
}: SlotPickerInput): SlotPickerRow[] {
  const needle = query.trim().toLowerCase();
  return slots.flatMap((id, i) => {
    const label = id === null ? undefined : labels.get(id);
    if (id === null || label === undefined) return [];
    if (needle && !label.toLowerCase().includes(needle)) return [];
    const here = id === shownId;
    return [
      {
        id,
        label,
        slot: i < numbered ? i + 1 : null,
        here,
        elsewhere: !here && other?.id === id ? `In ${other.name}` : null,
      },
    ];
  });
}

/** Whether `row` can be picked: it isn't shown here or in the other slot. */
export function isPickable(row: SlotPickerRow): boolean {
  return !row.here && row.elsewhere === null;
}
