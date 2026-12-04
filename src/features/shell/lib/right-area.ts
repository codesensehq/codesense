// SPDX-License-Identifier: MIT
/**
 * Showing and hiding the right area under the right slot, the way ⌘\ shows and hides the bottom:
 * ⌘J, the kept edge's click and the label's menu all come here. Its hidden flag is
 * `rightPaneOpen`, written only through the store's one writer (`setRightPaneOpen`). Hidden, the
 * area stays mounted and keeps its workspace; only its tiles' bodies go.
 *
 * Focus moves with it: hiding with focus in right moves it to main, never to the page; showing
 * focuses right's active tile, else its stop (its label).
 */
import { focusTileCell, focusedTileOf } from "@/features/viewer/lib/tile-key-actions";
import { focusViewerContent } from "@/features/viewer/lib/focus-cascade";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { RIGHT_SLOT_STOP, focusLandmarkStop, focusedLandmarkStop } from "@/shared/tiling/landmarks";

import { sendWorkspaceToArea, useSlotAreas, workspaceScopeOf } from "../slots/slot-areas";

/** The right slot's area id, as its frame registers it. */
export const RIGHT_AREA = "right";

/** Shows (`true`) or hides the right area, moving focus as it goes. */
export function setRightAreaOpen(open: boolean): void {
  const viewer = useViewerStore.getState();
  if (viewer.rightPaneOpen === open) return;
  const hadFocus = focusedLandmarkStop() === RIGHT_SLOT_STOP;
  viewer.setRightPaneOpen(open);
  // After the commit: the tiles' bodies mount, or the area's go.
  requestAnimationFrame(() => {
    if (open) focusRightArea();
    else if (hadFocus || document.activeElement === document.body) focusMain();
  });
}

/** ⌘J: shows the right area while it is hidden, else hides it. */
export function toggleRightArea(): void {
  setRightAreaOpen(!useViewerStore.getState().rightPaneOpen);
}

/** Shows `teamKey`'s open workspace `workspaceId` in the right area, as its picker's pick does,
 *  showing the area if it is hidden, and focuses it. */
export function placeInRightSlot(teamKey: string, workspaceId: string): void {
  const key = workspaceScopeOf(teamKey, workspaceId);
  if (!key || !sendWorkspaceToArea(key, RIGHT_AREA)) return;
  useViewerStore.getState().setRightPaneOpen(true);
  requestAnimationFrame(focusRightArea);
}

/** Opens right's label picker from ⌘K: the area shows first, so the label has a place to draw. */
export function openRightPicker(open: () => boolean): void {
  if (useViewerStore.getState().rightPaneOpen) return void open();
  useViewerStore.getState().setRightPaneOpen(true);
  requestAnimationFrame(() => void open());
}

/** Focuses right's active tile, else its stop. */
function focusRightArea(): void {
  const scope = useSlotAreas.getState().bindings[RIGHT_AREA];
  const cell = scope ? focusedTileOf(scope) : null;
  if (scope && cell) focusTileCell(scope, cell);
  else focusLandmarkStop(RIGHT_SLOT_STOP);
}

/** Focuses main: its tiles with main the slot, else the team view's document, else its nav. */
function focusMain(): void {
  if (isMainSlot(useViewerStore.getState()) && focusLandmarkStop("tiles")) return;
  focusViewerContent();
  if (focusedLandmarkStop() === null && document.activeElement === document.body) {
    focusLandmarkStop("nav");
  }
}
