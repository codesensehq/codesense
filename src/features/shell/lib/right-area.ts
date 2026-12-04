// SPDX-License-Identifier: MIT
/**
 * Showing and hiding the right area under the right slot, the way ⌘\ shows and hides the bottom:
 * ⌘J, the kept edge's click, the label's menu and an agent's `set_viewer_state` all come here.
 * Its hidden flag is `rightPaneOpen`, written only through the store's one writer
 * (`setRightPaneOpen`). Hidden, the area stays mounted and keeps its workspace; only its tiles'
 * bodies go.
 *
 * Focus moves with it: hiding with focus in right moves it to main, never to the page; showing
 * focuses right's active tile, else its stop (its label), else, with no stop to take it (no
 * context repo), main.
 *
 * Placing a workspace in an area and focusing an area take the area's id, so any area uses them.
 */
import { focusTileCell, focusedTileOf } from "@/features/viewer/lib/tile-key-actions";
import { focusViewerContent } from "@/features/viewer/lib/focus-cascade";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { focusLandmarkStop, focusedLandmarkStop } from "@/shared/tiling/landmarks";

import {
  areaLandmark,
  sendWorkspaceToArea,
  useSlotAreas,
  workspaceScopeOf,
} from "../slots/slot-areas";

/** The right slot's area id, as its frame registers it. */
export const RIGHT_AREA = "right";

/** Shows (`true`) or hides the right area, moving focus as it goes. */
export function setRightAreaOpen(open: boolean): void {
  const viewer = useViewerStore.getState();
  if (viewer.rightPaneOpen === open) return;
  const hadFocus = focusedLandmarkStop() === areaLandmark(RIGHT_AREA, false);
  viewer.setRightPaneOpen(open);
  // After the commit: the tiles' bodies mount, or the area's go.
  requestAnimationFrame(() => {
    if (open && focusArea(RIGHT_AREA)) return;
    if (hadFocus || onPage()) focusMain();
  });
}

/** ⌘J: shows the right area while it is hidden, else hides it. */
export function toggleRightArea(): void {
  setRightAreaOpen(!useViewerStore.getState().rightPaneOpen);
}

/** Shows `teamKey`'s open workspace `workspaceId` in area `area`, as its picker's pick does, and
 *  focuses it; false, changing nothing, when it isn't open. */
function placeInArea(area: string, teamKey: string, workspaceId: string): boolean {
  const key = workspaceScopeOf(teamKey, workspaceId);
  if (!key || !sendWorkspaceToArea(key, area)) return false;
  requestAnimationFrame(() => void focusArea(area));
  return true;
}

/** Right's pick: the workspace shows in the right area, which shows if it is hidden. */
export function placeInRightSlot(teamKey: string, workspaceId: string): void {
  if (placeInArea(RIGHT_AREA, teamKey, workspaceId)) {
    useViewerStore.getState().setRightPaneOpen(true);
  }
}

/** Opens right's label picker from ⌘K: the area shows first, so the label has a place to draw. */
export function openRightPicker(open: () => boolean): void {
  if (useViewerStore.getState().rightPaneOpen) return void open();
  useViewerStore.getState().setRightPaneOpen(true);
  requestAnimationFrame(() => void open());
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

/** Focus is on the page: what held it went (an edge that hid, a tile that closed). */
const onPage = () => !document.activeElement || document.activeElement === document.body;

/** Focuses main: its tiles with main the slot, else the team view's document, else its nav. */
function focusMain(): void {
  if (isMainSlot(useViewerStore.getState()) && focusLandmarkStop("tiles")) return;
  const held = document.activeElement;
  focusViewerContent();
  // Nothing took it: focus is still where it was (the page, or right's hidden element before
  // the browser lets go of it).
  if (document.activeElement === held) focusLandmarkStop("nav");
}
