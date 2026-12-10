// SPDX-License-Identifier: MIT
/**
 * The window's own strip where there is no app-wide top bar (`useNoTopBar`): the nav's header in
 * the main window, the whole top strip in a satellite. On macOS it starts with the clearance the
 * Overlay traffic lights sit in, then the identity menu (the org and context-repo switcher),
 * `children`, and, in a satellite, "Inbox N" at its end. The main window's nav has no Inbox entry:
 * the Inbox is an app, opened as a tile from a + menu like any other. Its empty space drags the
 * window. On Windows and Linux
 * the OS keeps its own title bar above, and the strip only holds the controls.
 */
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { IdentityMenu } from "@/features/shell/components/identity-menu";
import { useInboxWaiting } from "@/features/shell/lib/inbox-waiting";
import { openInboxWherever } from "@/features/shell/lib/pinned-edge-store";
import { KIND_ICONS } from "@/features/viewer/components/tile-tab-bar";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { hasOverlayTitleBar, startDragging } from "@/shared/lib/titlebar";
import { useOrgStore } from "@/shared/stores/org-store";

/** Width (CSS px) of the macOS traffic-light zone (close/minimize/zoom). */
export const TRAFFIC_LIGHT_WIDTH = 78;

export function WindowBar({
  children,
  testId,
  inbox = false,
}: {
  children?: ReactNode;
  testId: string;
  /** End with "Inbox N" (a satellite's top strip). The nav's header leaves it out. */
  inbox?: boolean;
}) {
  const trafficLights = hasOverlayTitleBar();
  return (
    <div
      data-testid={testId}
      className={`titlebar-drag flex h-10 min-w-0 shrink-0 items-center gap-1.5 pr-2${trafficLights ? "" : " pl-2"}`}
      onMouseDown={(e) => {
        // The traffic lights' zone is the OS's: a drag there would steal their click.
        if (trafficLights && e.clientX < TRAFFIC_LIGHT_WIDTH) return;
        startDragging(e);
      }}
    >
      {trafficLights && (
        <div
          data-testid="window-bar-traffic-lights"
          style={{ width: TRAFFIC_LIGHT_WIDTH }}
          className="h-10 shrink-0"
          aria-hidden="true"
        />
      )}
      <div className="flex h-10 min-w-0 shrink items-center">
        <IdentityMenu />
      </div>
      {children}
      <span className="ml-auto" />
      {inbox && <InboxCount />}
    </div>
  );
}

/** "Inbox N": always shown, N the items waiting on the person, amber, and none while nothing
 *  waits. A click opens the Inbox where it is, else in the tiles. */
function InboxCount() {
  const teamKey = useActiveTeamKey();
  const org = useOrgStore((s) => s.activeOrgSlug);
  const waiting = useInboxWaiting(org !== null);
  if (org === null) return null;
  const label = waiting ? `Inbox, ${waiting} wait on you` : "Inbox";
  return (
    <button
      type="button"
      data-testid="window-bar-inbox"
      aria-label={label}
      title={label}
      onClick={() => openInboxWherever(teamKey)}
      className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <KIND_ICONS.inbox className="h-3.5 w-3.5" aria-hidden="true" />
      <span>Inbox</span>
      {waiting ? (
        <Badge tone="needs" data-testid="window-bar-inbox-count">
          {waiting}
        </Badge>
      ) : null}
    </button>
  );
}
