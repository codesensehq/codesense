// SPDX-License-Identifier: MIT
/**
 * Whether a shell window (a satellite showing a workspace or group) holds an unsaved edit: the
 * one read the close round (`return-check.ts`) and the move check (`can-move-check.ts`) share.
 * It composes the dirty sources that exist and owns no state: a file tile's unsaved text
 * (`tile-dirty-guard`), and a tab the viewer store holds as unsaved. A frame's form state and a
 * coalesced `group_commit` are flushed by the caller first, so neither is pending here.
 */
import { isTileDirty } from "@/features/viewer/lib/tile-dirty-guard";
import { isItemDirty } from "@/shared/windows/hand-off";
import { TILE_ITEM_KIND, type ItemKey } from "@/shared/windows/item-key";
import { tabItemOfTile } from "@/shared/windows/tile-tab-item";

/** Whether `key`, one of the window's items, has an unsaved edit. */
function itemDirty(key: ItemKey): boolean {
  if (key.kind !== TILE_ITEM_KIND) return isItemDirty(key);
  if (isTileDirty(key.id)) return true;
  const tab = tabItemOfTile(key.id);
  return tab !== null && isItemDirty(tab);
}

/** Whether any of the window's `items` has an unsaved edit. */
export function windowDirty(items: readonly ItemKey[]): boolean {
  return items.some(itemDirty);
}
