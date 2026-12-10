// SPDX-License-Identifier: MIT
import { currentWindow } from "@/shared/lib/current-window";
import { isMac } from "@/shared/lib/shortcuts/keystroke";
import type { MouseEvent } from "react";

const INTERACTIVE = "button, a, input, select, textarea, [role='button']";

/**
 * onMouseDown handler for titlebar drag regions.
 * Starts native window dragging unless the click target is an interactive element.
 */
export function startDragging(e: MouseEvent) {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement;
  // SW-EW-41: workspace-tray chips (the console switcher pills) are dnd-kit
  // draggables — drag one onto a terminal tile to split the mosaic. Let their
  // pointer-down reach dnd-kit instead of starting a window move. Empty strip
  // area still falls through to startDragging so the window stays draggable.
  if (target.closest(INTERACTIVE) || target.closest("[data-tray-chip]")) return;
  currentWindow().startDragging();
}

/** Whether the window's title bar is the app's own, drawn under the OS's window controls (macOS's
 *  traffic lights): the app then keeps their inset clear and its own empty chrome drags the window.
 *  Elsewhere the OS draws its native title bar above the app. */
export function hasOverlayTitleBar(): boolean {
  return isMac();
}
