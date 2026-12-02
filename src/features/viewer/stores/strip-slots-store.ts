// SPDX-License-Identifier: MIT
/**
 * The open-work strip's numbered slots, per window: slot N is what ⌘N opens. A slot keeps its item
 * while it is open; when it closes the slot stays empty until the next item opened takes the
 * lowest empty slot, so ⌘3 stays the same item after ⌘2 closes. The table lives in this window's
 * memory only, so a reopened window numbers from 1.
 *
 * With tiles on the strip publishes its slots as the tray order ⌘1…9 read
 * (`trayOrderByTeam`), in place of the tray's; with tiles off nothing here writes, and the tray
 * publishes its own order as before.
 */
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useViewerStore } from "@/shared/stores/viewer-store";

/** Slot N-1 holds the item ⌘N opens, or null while it is empty. */
export type StripSlots = readonly (string | null)[];

const EMPTY: StripSlots = [];

/** Each strip's slots in this window, by the strip's key. */
const table = new Map<string, StripSlots>();

/**
 * The slots after the open items became `open` (in open order): an item keeps its slot, a closed
 * one leaves its slot empty, a new one takes the lowest empty slot or the next one. Empty slots at
 * the end are dropped. `prev` itself comes back when nothing changed.
 */
export function nextSlots(prev: StripSlots, open: readonly string[]): StripSlots {
  const isOpen = new Set(open);
  const slots = prev.map((id) => (id !== null && isOpen.has(id) ? id : null));
  const held = new Set(slots);
  for (const id of open) {
    if (held.has(id)) continue;
    held.add(id);
    const free = slots.indexOf(null);
    if (free === -1) slots.push(id);
    else slots[free] = id;
  }
  while (slots.length > 0 && slots[slots.length - 1] === null) slots.pop();
  const same = slots.length === prev.length && slots.every((id, i) => id === prev[i]);
  return same ? prev : slots;
}

/**
 * Strip `key`'s slots for its open items `open`, kept for the next call. The same input gives the
 * same slots, so a render may ask more than once.
 */
export function syncStripSlots(key: string, open: readonly string[]): StripSlots {
  const prev = table.get(key) ?? EMPTY;
  const next = nextSlots(prev, open);
  if (next !== prev) table.set(key, next);
  return next;
}

/**
 * Points ⌘1…9 at team `teamKey`'s slots, with tiles on. An empty slot is published as a present
 * but undefined entry, so ⌘N finds no workspace there and the slots after it keep their numbers.
 * The open items in slot order, folded ones too, are the team's full order, which closing the
 * active item reads to pick its neighbour.
 */
export async function publishStripOrder(teamKey: string, slots: StripSlots): Promise<void> {
  if (!(await tilesEnabled())) return;
  const store = useViewerStore.getState();
  store.setTrayOrder(teamKey, slots.map((id) => id ?? undefined) as string[]);
  store.setTrayFullOrder(
    teamKey,
    slots.filter((id): id is string => id !== null),
  );
}

/** Forgets every slot, as a reopened window does. */
export function resetStripSlotsForTests(): void {
  table.clear();
}
