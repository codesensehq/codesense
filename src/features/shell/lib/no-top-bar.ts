// SPDX-License-Identifier: MIT
/**
 * Whether the main window draws no app-wide top bar: with main a slot (tiles on) and out of console
 * mode. The row's items then live in the nav's window bar (`WindowBar`) and foot, and main starts
 * at the window's top edge. Tiles off and console mode keep the row, since their doc tabs and
 * workspace switcher live in it. A collapsed nav keeps no row either: the window's corner
 * (`useWindowCorner`) holds the traffic lights' clearance and the way back to the nav.
 */
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { useIsConsole } from "@/shared/hooks/use-is-console";
import { isMainWindow } from "@/shared/lib/current-window";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { navDrawnCollapsed } from "@/shared/stores/nav-drawn";
import { useViewerStore } from "@/shared/stores/viewer-store";

export function useNoTopBar(): boolean {
  const isConsole = useIsConsole();
  const mainSlot = useViewerStore(isMainSlot);
  return isMainWindow() && mainSlot && !isConsole;
}

/** Whether main's top-left tile starts with the window's corner (`WindowCorner`): no top bar and
 *  the nav collapsed, so nothing else holds the traffic lights' clearance. */
export function useWindowCorner(): boolean {
  const teamKey = useActiveTeamKey();
  const noTopBar = useNoTopBar();
  const collapsed = useViewerStore((s) => navDrawnCollapsed(s, teamKey));
  return noTopBar && collapsed;
}
