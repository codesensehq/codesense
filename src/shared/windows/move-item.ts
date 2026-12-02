// SPDX-License-Identifier: MIT
/**
 * Which item a move acts on. A file tile's tab is its `tab` item (`tile-tab-item.ts`).
 *
 * The palette's Move to New Window acts on the focused item (`focusedMoveItem`): a satellite's
 * one item; in `main`, the acting tile's shown tab when it is a file, else, with no tile acting,
 * the active team's active viewer tab. Move into Main Window and Close are a satellite's only.
 * Close (`CLOSE_ITEM_ACTION`, unbound here) drops the item through `window_close_item`: it goes
 * nowhere, now or at the next boot. The caption bar's Close runs the same `closeItem`.
 */
import { isMainWindow } from "@/shared/lib/current-window";
import type { ShortcutAction } from "@/shared/lib/shortcuts/registry";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { logger } from "@/shared/lib/logger";
import { resolveVirtualTabTitle } from "@/shared/lib/virtual-viewer-registry";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { windowCloseItem } from "@/tauri/commands";
import { actingTabTileOf, tileKeysOn, tileLayoutOf } from "@/features/viewer/lib/tile-key-actions";

import { itemKeyForTab, itemName, type ItemKey } from "./item-key";
import {
  MOVE_INTO_MAIN_WINDOW,
  MOVE_TO_NEW_WINDOW,
  moveItemToMain,
  moveItemToNewWindow,
} from "./move-commands";
import { sliceSource } from "./slice";
import { itemKeyOfTileTab } from "./tile-tab-item";

/** The item a move from the palette acts on in this window, or null. */
export function focusedMoveItem(): ItemKey | null {
  if (!isMainWindow()) return sliceSource().current()?.items[0] ?? null;
  const team = getActiveTeamKey();
  const cell = actingTabTileOf(team);
  if (cell !== null) return itemKeyOfTileTab(team, tabsOf(tileLayoutOf(team).cells, cell).active);
  const path = useViewerStore.getState().activeTab[team];
  return path ? itemKeyForTab(team, { path }) : null;
}

/** The item's name as its tab shows it: a virtual tab's title, else the file name. */
export function tabItemName(key: ItemKey): string {
  return resolveVirtualTabTitle(key.id) ?? itemName(key);
}

/** `label` with the name of the item it would move: "Move to New Window: plan.md". */
function namingFocused(label: string): string {
  const key = focusedMoveItem();
  return key ? `${label}: ${tabItemName(key)}` : label;
}

function moveFocusedToNewWindow(): void {
  const key = focusedMoveItem();
  if (key) void moveItemToNewWindow(key);
}

function moveFocusedToMain(): void {
  const key = isMainWindow() ? null : focusedMoveItem();
  if (key) void moveItemToMain(key);
}

/** Drops this satellite's item; `main` has none to drop. */
export function closeFocusedItem(): void {
  const key = isMainWindow() ? null : focusedMoveItem();
  if (key) closeItem(key);
}

// The three act on the item of the window they run in, so a satellite runs them itself.
export const MOVE_ITEM_TO_NEW_WINDOW_ACTION: ShortcutAction = {
  id: "window.move-item-to-new-window",
  label: MOVE_TO_NEW_WINDOW,
  paletteLabel: () => namingFocused(MOVE_TO_NEW_WINDOW),
  menuPath: ["View", MOVE_TO_NEW_WINDOW],
  defaultKeystroke: "",
  scope: "global",
  palette: "Windows",
  // Windows come with tiles: with the flag off the palette offers no move.
  available: () => tileKeysOn() && focusedMoveItem() !== null,
  windowScope: "focused",
  satellite: () => {
    moveFocusedToNewWindow();
    return "done";
  },
  run: moveFocusedToNewWindow,
};

export const MOVE_ITEM_TO_MAIN_ACTION: ShortcutAction = {
  id: "window.move-item-to-main",
  label: MOVE_INTO_MAIN_WINDOW,
  paletteLabel: () => namingFocused(MOVE_INTO_MAIN_WINDOW),
  menuPath: ["View", MOVE_INTO_MAIN_WINDOW],
  defaultKeystroke: "",
  scope: "global",
  palette: "Windows",
  available: () => !isMainWindow() && focusedMoveItem() !== null,
  windowScope: "focused",
  satellite: () => {
    moveFocusedToMain();
    return "done";
  },
  run: moveFocusedToMain,
};

/** Drops `key` from this satellite: it goes nowhere, now or at the next boot. */
export function closeItem(key: ItemKey): void {
  windowCloseItem(key).catch((e: unknown) =>
    logger.warn("windows", `close item failed: ${String(e)}`),
  );
}

export const CLOSE_ITEM_ACTION: ShortcutAction = {
  id: "window.close-item",
  label: "Close",
  menuPath: ["View", "Close Item"],
  defaultKeystroke: "",
  scope: "global",
  palette: "Windows",
  available: () => !isMainWindow() && focusedMoveItem() !== null,
  windowScope: "focused",
  satellite: () => {
    closeFocusedItem();
    return "done";
  },
  run: closeFocusedItem,
};
