// SPDX-License-Identifier: MIT
/**
 * The two global panes, the bottom and the right, as one state machine. Each is Hidden, Shown (in
 * its mode, Cover or Split) or Full screen; there is no other state. One pane fills the window at
 * a time, and Esc is never a key of this module.
 *
 * - Show / hide: ⌘\ is the bottom's and ⌘J the right's, fixed to their pane whatever has focus.
 * - Full screen / back: ⌘⇧\ is the bottom's and ⌥⌘J the right's.
 * - A full screen never changes a pane's saved size, so back returns to the old size.
 * - Full screen is one pane's: the other pane's full-screen key moves it there, and the other
 *   pane's show / hide key gives the window back (the full-screen pane returns to Shown), showing
 *   the pane it was pressed for if it was hidden.
 * - Hiding a full-screen pane hides it; its next show is Shown, never full screen again.
 *
 * Where each state is saved, all of it restored by a restart:
 * - bottom: Hidden is the `viewer` layout, Full screen the `console` layout, Shown the `shared`
 *   one (the saved CLI chrome); its mode and size are `settings.panels.bottom` and
 *   `terminalSplitRatio`.
 * - right: Hidden is `rightPaneOpen` off, Full screen is `settings.panels.right.fullscreen` while
 *   it shows; its mode and size are `settings.panels.right` and `rightPaneRatio`.
 */
import { revealOrToggleTerminal } from "@/features/viewer/lib/focus-cascade";
import {
  isBottomSlot,
  isConsoleLayout,
  isTerminalColumnShown,
} from "@/features/viewer/lib/terminal-column";
import { getPanelFullscreen, getPanelVisible } from "@/shared/stores/panel-behaviour";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { useSlotAreas } from "../slots/slot-areas";

import { RIGHT_AREA, setRightAreaFullscreen, toggleRightArea } from "./right-area";

export type GlobalPane = "bottom" | "right";
export type GlobalPaneState = "hidden" | "shown" | "fullscreen";

const other = (pane: GlobalPane): GlobalPane => (pane === "bottom" ? "right" : "bottom");

/** `pane`'s state now. */
export function globalPaneState(pane: GlobalPane): GlobalPaneState {
  if (pane === "right") {
    if (!getPanelVisible("right")) return "hidden";
    return getPanelFullscreen("right") ? "fullscreen" : "shown";
  }
  const viewer = useViewerStore.getState();
  if (isConsoleLayout(viewer)) return "fullscreen";
  return isTerminalColumnShown(viewer) ? "shown" : "hidden";
}

/** `pane`'s state, live. */
export function useGlobalPaneState(pane: GlobalPane): GlobalPaneState {
  return useViewerStore((s) => {
    if (pane === "right") {
      if (!getPanelVisible("right")) return "hidden";
      return getPanelFullscreen("right") ? "fullscreen" : "shown";
    }
    if (isConsoleLayout(s)) return "fullscreen";
    return isTerminalColumnShown(s) ? "shown" : "hidden";
  });
}

/** Whether `pane` can fill the window now: the right needs a workspace in it. */
export function canFullscreenGlobalPane(pane: GlobalPane): boolean {
  return pane === "bottom" || useSlotAreas.getState().bindings[RIGHT_AREA] != null;
}

/** Gives the window back from `pane`'s full screen, leaving it Shown. */
function leaveFullscreen(pane: GlobalPane): void {
  if (globalPaneState(pane) !== "fullscreen") return;
  if (pane === "right") return setRightAreaFullscreen(false);
  // `shared`, not the last terminal mode, which a full screen records as `console`.
  useViewerStore.getState().setLayoutMode("shared");
}

/** ⌘\ and ⌘J: shows `pane` while it is hidden, else hides it. While the other pane fills the
 *  window it gives the window back instead, and shows `pane` if it was hidden. */
export function toggleGlobalPane(pane: GlobalPane, teamKey: string): void {
  const away = other(pane);
  if (globalPaneState(away) === "fullscreen") {
    leaveFullscreen(away);
    if (globalPaneState(pane) !== "hidden") return;
  } else if (globalPaneState(pane) === "fullscreen") {
    // Hidden from a full screen, it comes back Shown.
    leaveFullscreen(pane);
  }
  if (pane === "right") return toggleRightArea();
  // A hidden slot opens Shown, even when its last layout was a full screen.
  if (isBottomSlot(useViewerStore.getState()) && globalPaneState("bottom") === "hidden") {
    useViewerStore.setState({ lastTerminalMode: "shared" });
  }
  revealOrToggleTerminal(teamKey);
}

/** ⌘⇧\ and ⌥⌘J: `pane` fills the window below the title bar, or gives it back. A hidden pane
 *  shows full screen. The other pane's full screen moves to this one. */
export function toggleGlobalPaneFullscreen(pane: GlobalPane): void {
  if (globalPaneState(pane) === "fullscreen") return leaveFullscreen(pane);
  // With no workspace in the right area there is nothing to fill the window with.
  if (!canFullscreenGlobalPane(pane)) return;
  leaveFullscreen(other(pane));
  if (pane === "right") return setRightAreaFullscreen(true);
  useViewerStore.getState().setLayoutMode("console");
}
