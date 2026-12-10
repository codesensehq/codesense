// SPDX-License-Identifier: MIT
/**
 * Whether the main window draws no app-wide top bar: with main a slot (tiles on), out of console
 * mode, and with the nav drawn. The row's items then live in the nav's window bar (`WindowBar`)
 * and foot, and main starts at the window's top edge. Tiles off and console mode keep the row,
 * since their doc tabs and workspace switcher live in it, and so does a collapsed nav, which
 * leaves nowhere for the traffic lights, the identity menu and the Inbox.
 */
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { useIsConsole } from "@/shared/hooks/use-is-console";
import { isMainWindow } from "@/shared/lib/current-window";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { navDrawnCollapsed } from "@/shared/stores/nav-drawn";
import { useViewerStore } from "@/shared/stores/viewer-store";

export function useNoTopBar(): boolean {
  const teamKey = useActiveTeamKey();
  const isConsole = useIsConsole();
  const drawn = useViewerStore((s) => isMainSlot(s) && !navDrawnCollapsed(s, teamKey));
  return isMainWindow() && drawn && !isConsole;
}
