// SPDX-License-Identifier: MIT
/**
 * The pane state a person sets with each pane's own button or shortcut, for the tests that pin
 * "nothing else moves a pane": the bottom pane (mode, visibility, saved reopen mode, split), the
 * right pane (open, width) and the left nav (collapsed, width, view).
 */
import { useViewerStore } from "@/shared/stores/viewer-store";

export function paneState() {
  const s = useViewerStore.getState();
  return {
    layoutMode: s.layoutMode,
    terminalVisible: s.terminalVisible,
    lastTerminalMode: s.lastTerminalMode,
    terminalSplitRatio: s.terminalSplitRatio,
    rightPaneOpen: s.rightPaneOpen,
    rightPaneRatio: s.rightPaneRatio,
    navCollapsed: s.navCollapsed,
    navLens: s.navLens,
    sidebarWidth: s.settings?.sidebarWidth,
  };
}

/** The panes hidden, shown and full screen, as a person leaves them. */
export const PANE_STATES = [
  ["hidden", { layoutMode: "viewer", terminalVisible: false, rightPaneOpen: false }],
  ["shown", { layoutMode: "shared", terminalVisible: true, rightPaneOpen: true }],
  ["full screen", { layoutMode: "console", terminalVisible: true, rightPaneOpen: false }],
] as const;
