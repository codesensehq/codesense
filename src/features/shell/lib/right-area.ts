// SPDX-License-Identifier: MIT
/**
 * Showing and hiding the right area under the right slot, the way ⌘\ shows and hides the bottom:
 * ⌘J, the kept edge's click, the ▾'s menu and an agent's `set_viewer_state` all come here.
 * Its hidden flag is the panel behaviour module's visibility for the right panel (`rightPaneOpen`,
 * through the store's one writer, `setRightPaneOpen`). Hidden, the area stays mounted and keeps its
 * workspace; only its tiles' bodies go. Full screen is the module's too: the area fills the window
 * over main and the bottom, which stay mounted.
 *
 * Focus moves with it: hiding with focus in right moves it to main, never to the page; showing
 * focuses right's active tile, else its stop (its workspace ▾), else, with no stop to take it (no
 * context repo), main.
 *
 * Placing a workspace in an area, opening an area's workspace ▾ and focusing an area take the
 * area's id, so any area uses them.
 */
import { openAreaSwitcherPicker } from "@/features/viewer/lib/area-switcher-opener";
import { focusTileCell, focusedTileOf } from "@/features/viewer/lib/tile-key-actions";
import { focusViewerContent } from "@/features/viewer/lib/focus-cascade";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import {
  getPanelVisible,
  setPanelFullscreen,
  setPanelVisible,
} from "@/shared/stores/panel-behaviour";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { nothingHasFocus } from "@/shared/lib/unasked-focus";
import { focusLandmarkStop, focusedLandmarkStop } from "@/shared/tiling/landmarks";

import {
  areaLandmark,
  sendWorkspaceToArea,
  slotAreas,
  useSlotAreas,
  workspaceScopeOf,
} from "../slots/slot-areas";

/** The right slot's area id, as its frame registers it. */
export const RIGHT_AREA = "right";

/** Shows (`true`) or hides the right area, moving focus as it goes. */
export function setRightAreaOpen(open: boolean): void {
  if (getPanelVisible("right") === open) return;
  const hadFocus = focusedLandmarkStop() === areaLandmark(RIGHT_AREA, false);
  setPanelVisible("right", open);
  // After the commit: the tiles' bodies mount, or the area's go.
  requestAnimationFrame(() => {
    if (open && focusArea(RIGHT_AREA)) return;
    if (hadFocus || nothingHasFocus()) focusMain();
  });
}

/** Shows the right area: its registration's `reveal`, so a workspace placed there is seen. */
export function revealRightArea(): void {
  setRightAreaOpen(true);
}

/** ⌘J: shows the right area while it is hidden, else hides it. */
export function toggleRightArea(): void {
  setRightAreaOpen(!getPanelVisible("right"));
}

/** Fills the window with the right area (showing it first while hidden) and focuses it, or gives
 *  the window back. */
export function setRightAreaFullscreen(on: boolean): void {
  // With no workspace in it there is nothing to fill the window with.
  if (on && !useSlotAreas.getState().bindings[RIGHT_AREA]) return;
  if (on && !getPanelVisible("right")) setRightAreaOpen(true);
  setPanelFullscreen("right", on);
  if (on) requestAnimationFrame(() => void focusArea(RIGHT_AREA));
}

/** Shows `teamKey`'s open workspace `workspaceId` in area `area`, as its picker's pick does: the
 *  area shows if it is hidden (its `reveal`) and takes focus. False, changing nothing, when it
 *  isn't open. */
export function placeInArea(area: string, teamKey: string, workspaceId: string): boolean {
  const key = workspaceScopeOf(teamKey, workspaceId);
  if (!key || !sendWorkspaceToArea(key, area)) return false;
  useSlotAreas
    .getState()
    .areas.find((a) => a.id === area)
    ?.reveal?.();
  requestAnimationFrame(() => void focusArea(area));
  return true;
}

/** Whether area `area` has a workspace ▾ to open: it is registered and not the primary area. */
export function hasAreaSwitcher(area: string): boolean {
  return slotAreas().some((a) => a.id === area && !a.primary);
}

/** ⌘K's change workspace: opens area `area`'s ▾. With none drawn (the area hidden) `show` shows
 *  the area first, so the ▾ has a place to draw. */
export function openAreaSwitcher(area: string, show: () => void): void {
  if (openAreaSwitcherPicker(area)) return;
  show();
  requestAnimationFrame(() => void openAreaSwitcherPicker(area));
}

/** Focuses area `area`'s active tile, else its stop; false when neither took focus. */
function focusArea(area: string): boolean {
  const scope = useSlotAreas.getState().bindings[area];
  const cell = scope ? focusedTileOf(scope) : null;
  if (scope && cell) {
    focusTileCell(scope, cell);
    return true;
  }
  return focusLandmarkStop(areaLandmark(area, false));
}

/** Focuses main: its tiles with main the slot, else the team view's document, else its nav. */
function focusMain(): void {
  if (isMainSlot(useViewerStore.getState()) && focusLandmarkStop("tiles")) return;
  const held = document.activeElement;
  focusViewerContent();
  // Nothing took it: focus is still where it was (the page, or right's hidden element before
  // the browser lets go of it).
  if (document.activeElement === held) focusLandmarkStop("nav");
}
