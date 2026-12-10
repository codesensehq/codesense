// SPDX-License-Identifier: MIT
/**
 * The window's corner while the nav is collapsed and there is no top bar (`useWindowCorner`): at
 * main's top-left, over the start of its top-left group's first row, which makes room for it
 * (`cornerCell`). On macOS it holds the Overlay traffic lights' clearance, so they never cover a
 * group's name or controls, and its empty space drags the window. Then one button opens the nav
 * again, as ⌘B and the nav's kept edge do. No bar is drawn: the corner is as tall as a group's
 * header row.
 */
import { PanelLeft } from "lucide-react";

import { TRAFFIC_LIGHT_WIDTH } from "@/features/shell/components/window-bar";
import { toggleNavCollapsed } from "@/features/viewer/lib/focus-cascade";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { hasOverlayTitleBar, startDragging } from "@/shared/lib/titlebar";
import { getEffectiveShortcut, useShortcutsStore } from "@/shared/stores/shortcuts-store";

/** The open-nav button's width, with its gap. */
const BUTTON_PX = 30;

/** How far main's top-left group's first row starts in, for the corner: a CSS length. */
export function windowCornerWidth(): string {
  return `${(hasOverlayTitleBar() ? TRAFFIC_LIGHT_WIDTH : 0) + BUTTON_PX}px`;
}

export function WindowCorner() {
  const teamKey = useActiveTeamKey();
  const trafficLights = hasOverlayTitleBar();
  // The live ⌘B binding, so a rebind shows.
  useShortcutsStore((s) => s.shortcuts["viewer.toggle-nav"]);
  const binding = getEffectiveShortcut("viewer.toggle-nav");
  const label = `Show sidebar${binding ? ` (${formatKeystrokeDisplay(binding)})` : ""}`;
  return (
    <div
      data-testid="window-corner"
      className="titlebar-drag absolute top-0 left-0 z-30 flex h-8 items-center"
      onMouseDown={(e) => {
        // The traffic lights' zone is the OS's: a drag there would steal their click.
        if (trafficLights && e.clientX < TRAFFIC_LIGHT_WIDTH) return;
        startDragging(e);
      }}
    >
      {trafficLights && (
        <div
          data-testid="window-corner-traffic-lights"
          style={{ width: TRAFFIC_LIGHT_WIDTH }}
          className="h-8 shrink-0"
          aria-hidden="true"
        />
      )}
      <button
        type="button"
        data-testid="window-corner-show-nav"
        aria-label={label}
        title={label}
        onClick={() => toggleNavCollapsed(teamKey)}
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring${trafficLights ? "" : " ml-1"}`}
      >
        <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
