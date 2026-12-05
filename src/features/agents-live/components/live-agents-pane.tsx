// SPDX-License-Identifier: MIT
/**
 * The nav's Live agents list: the built-in agent-list pane, mounted through the slot host the way
 * the dock mounts it, so the list and its connectors are one drawing in both places.
 */
import { useEffect, useState } from "react";

import { SlotDashboardHost } from "@/features/shell/slots/slot-dashboard-host";
import { usePaneStore } from "@/features/shell/right-pane/panes/pane-store";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { listBuiltinPanes, type PaneEntry, type PaneListing } from "@/tauri/commands";

/** Its own host id, so the nav's frame never answers for a dock frame of the same document. */
const NAV_PANEL_ID = "live-agents-nav";
const isBuiltinAgentList = (entry: PaneEntry) =>
  entry.id === "agent-list" && entry.dashboardRef?.scope === "built-in";

/** The built-in agent-list entry, from the team's pane listing or one built-in lookup. */
function useBuiltinAgentList(): { entry: PaneEntry; contentRoot: string } | null {
  const org = useOrgStore((s) => s.activeOrgSlug);
  const team = useOrgStore((s) => s.activeTeamName);
  const teamKey = org && team ? buildTeamKey(org, team) : null;
  const listing = usePaneStore((s) => (teamKey && s.teamKey === teamKey ? s.listing : null));
  const listed = listing?.panes.find(isBuiltinAgentList);
  const [fallback, setFallback] = useState<{ teamKey: string; listing: PaneListing } | null>(null);
  useEffect(() => {
    if (listed || !org || !team || !teamKey || fallback?.teamKey === teamKey) return;
    let current = true;
    void listBuiltinPanes(org, team)
      .then((next) => current && setFallback({ teamKey, listing: next }))
      .catch((error) => console.warn("Built-in agent list unavailable", error));
    return () => {
      current = false;
    };
  }, [listed, org, team, teamKey, fallback?.teamKey]);
  if (listed) return { entry: listed, contentRoot: listing?.contentRoot ?? "" };
  const held = fallback?.teamKey === teamKey ? fallback.listing : null;
  const entry = held?.panes.find(isBuiltinAgentList);
  return entry && held ? { entry, contentRoot: held.contentRoot } : null;
}

export function LiveAgentsPane({ active }: { teamKey: string; active: boolean }) {
  const builtin = useBuiltinAgentList();
  return (
    <div
      data-testid="live-agents"
      data-density="nav"
      className="relative flex min-h-0 w-full flex-1 flex-col"
    >
      {builtin ? (
        <SlotDashboardHost
          slotId="dock"
          panelId={NAV_PANEL_ID}
          entry={builtin.entry}
          contentRoot={builtin.contentRoot}
          visible={active}
          stripClassName="max-h-[60%] shrink-0 overflow-y-auto"
          headerless
        />
      ) : null}
    </div>
  );
}
