// SPDX-License-Identifier: MIT
/**
 * An area's picker rows: every workspace the strip lists, in the strip's slot order, named as the
 * strip names it. The workspace this area shows is marked `here`; one another area shows says
 * where it is (`elsewhere`, "In Right"). Neither can be picked. No row shows a ⌘n key: those
 * activate main, not an area. A typed query narrows by name, ignoring case and surrounding spaces.
 */

export interface SlotPickerRow {
  id: string;
  label: string;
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
  /** The workspaces other areas show, each by the name of the area showing it. */
  elsewhere?: ReadonlyMap<string, string>;
  query: string;
}

const NOWHERE: ReadonlyMap<string, string> = new Map();

export function slotPickerItems({
  slots,
  labels,
  shownId,
  elsewhere = NOWHERE,
  query,
}: SlotPickerInput): SlotPickerRow[] {
  const needle = query.trim().toLowerCase();
  return slots.flatMap((id) => {
    const label = id === null ? undefined : labels.get(id);
    if (id === null || label === undefined) return [];
    if (needle && !label.toLowerCase().includes(needle)) return [];
    const here = id === shownId;
    const area = here ? undefined : elsewhere.get(id);
    return [{ id, label, here, elsewhere: area === undefined ? null : `In ${area}` }];
  });
}

/** Whether `row` can be picked: it isn't shown here or in another area. */
export function isPickable(row: SlotPickerRow): boolean {
  return !row.here && row.elsewhere === null;
}
